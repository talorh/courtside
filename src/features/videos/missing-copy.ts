import type { TeamDeps } from "../../app/deps.ts";
import { logProblem } from "../admin/problem-log.ts";
import { ticketFailedVideo } from "./failed-video-ticket.ts";
import { dropStreamCopy, markCopyGone } from "./video-writes-repository.ts";
import type { Video } from "./videos-repository.ts";

/**
 * Stream no longer has the video's copy (deleted there by hand, say): nothing would ever move it on, and every run
 * would fail. A new copy from the original (`retryStreamCopies`, next run), or failed if there's no original.
 */
export async function replaceMissingCopy(deps: TeamDeps, video: Video, uid: string): Promise<void> {
	const reason = "it no longer has this video, and there's no original to copy it from again";
	// Another run (a Stream event, the 5-minute job) already dropped or failed it: said once.
	if (!(await (video.r2Key ? dropStreamCopy(deps.db, deps.team.id, video.id, uid) : markCopyGone(deps.db, deps.team.id, video.id, uid, reason)))) return;
	console.warn(JSON.stringify({ event: "stream_copy_missing", teamId: deps.team.id, videoId: video.id, uid }));
	await logProblem(deps, { kind: "stream_problem", teamId: deps.team.id, what: `Stream no longer had a video's copy: ${video.r2Key ? "making it again from the original" : "there's no original, so it's failed"}` });
	if (!video.r2Key) await ticketFailedVideo(deps, video, `Stream ${reason}`);
}
