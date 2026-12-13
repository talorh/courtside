// Ready videos' HD MP4s, and what the HD step finds out about the video itself: every copy is preview first, so a video
// is ready (and watched) before Stream's full encode is done, and an encode that fails then shows up here.
import type { TeamDeps } from "../../app/deps.ts";
import { runEach } from "../../shared/run-each.ts";
import { record } from "../activity/activity-service.ts";
import { logProblem } from "../admin/problem-log.ts";
import { tryRepair } from "../live/repair-service.ts";
import { reportFailedVideo } from "./failed-video-ticket.ts";
import { replaceMissingCopy } from "./missing-copy.ts";
import { minutesSinceProcessing, requestHd, SLOW_MINUTES } from "./processing-service.ts";
import { markHdFailed, markHdReady, markReadyCopyFailed } from "./video-writes-repository.ts";
import { listVideosAwaitingHd, type Video } from "./videos-repository.ts";

// HD checks are 1 to 3 calls each and can wait a run; keep them small so a busy run stays under the limit.
const HD_BATCH = 5;

type Counts = { hdReady: number; failed: number };

/** Stream couldn't make the MP4: noted on the video so the job stops asking (the game page's download still asks Stream
 * itself), one problem in the Log, and one more request in case it was a hiccup. Never fails the run. */
async function hdFailed(deps: TeamDeps, video: Video, uid: string): Promise<void> {
	if (!(await markHdFailed(deps.db, deps.team.id, video.id, deps.now().toISOString()))) return;
	console.warn(JSON.stringify({ event: "hd_failed", teamId: deps.team.id, videoId: video.id, uid }));
	await logProblem(deps, { kind: "stream_problem", teamId: deps.team.id, what: "Stream couldn't make a video's HD MP4 (asked once more; the video plays as usual)" });
	await requestHd(deps, uid, { videoId: video.id });
}

/** Stream's full encode of a ready video failed: a Go live recording is repaired first, as one still processing would be;
 * anything else fails, said once by the run whose guarded write failed it. */
async function fullEncodeFailed(deps: TeamDeps, video: Video, uid: string, errorReason: string, counts: Counts): Promise<void> {
	const reason = errorReason || "Stream could not process this video";
	if (await tryRepair(deps, video, uid, reason)) return;
	if (!(await markReadyCopyFailed(deps.db, deps.team.id, video.id, uid, reason))) return;
	counts.failed++;
	await reportFailedVideo(deps, video, uid, errorReason);
}

async function track(deps: TeamDeps, video: Video, counts: Counts): Promise<void> {
	const uid = video.streamUid as string;
	const state = await deps.stream.downloadStatus(uid);
	if (state === "ready") {
		if (!(await markHdReady(deps.db, deps.team.id, video.id, deps.now().toISOString()))) return;
		counts.hdReady++;
		await record(deps, { kind: "hd_ready", gameId: video.gameId });
	} else if (state === "none") {
		// No MP4 asked for yet, or no video at all any more (Stream answers both the same way).
		const full = await deps.stream.details(uid);
		if (!full) await replaceMissingCopy(deps, video, uid);
		else if (full.state === "error") await fullEncodeFailed(deps, video, uid, full.errorReason, counts);
		else await requestHd(deps, uid, { videoId: video.id });
	} else if (state === "error") {
		const full = await deps.stream.details(uid);
		if (full?.state === "error") return fullEncodeFailed(deps, video, uid, full.errorReason, counts);
		// The MP4 failed while the full encode is still going: that encode may fail too, which this step must still see,
		// so it's checked again next run. An hour from processing at most, so it can't hold the batch up for long.
		if (full?.encoded === false && minutesSinceProcessing(deps, video) < SLOW_MINUTES) return;
		await hdFailed(deps, video, uid);
	}
}

/**
 * Ready videos whose HD MP4 isn't confirmed: note when it's done (Notifications shows it), ask again if Stream has no
 * download for it (the request after markReady failed, say), stop asking once Stream says it can't make it, and fail
 * (or repair) a video whose full encode failed.
 */
export async function trackHdDownloads(deps: TeamDeps) {
	const waiting = (await listVideosAwaitingHd(deps.db, deps.team.id)).slice(0, HD_BATCH);
	const counts: Counts = { hdReady: 0, failed: 0 };
	const result = await runEach(waiting, (video) => track(deps, video, counts), (v) => ({ videoId: v.id, gameId: v.gameId }));
	return { ...counts, errors: result.errors };
}
