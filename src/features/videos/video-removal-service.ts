import type { TeamDeps } from "../../app/deps.ts";
import { addDays } from "../../shared/time.ts";
import { deleteClipsForVideo } from "../clips/clips-service.ts";
import { joinDealtWith } from "../live/join-alert.ts";
import { deleteSegmentRows, listSegments } from "../live/recording-segments-repository.ts";
import { refusedKey } from "../live/repair-service.ts";
import { markPurged, softDeleteUnsaved, softDeleteVideo } from "./video-writes-repository.ts";
import type { Video } from "./videos-repository.ts";

export type DeleteReason = "admin" | "removal_request" | "retention" | "upload_cancelled" | "replaced" | "live_test";

// Deleted by a person: gone from the site at once, but the media stays a day in case it was a mistake.
// Undo by clearing deleted_at, deleted_reason and purge_after on the row before then.
const KEPT_A_DAY: ReadonlySet<DeleteReason> = new Set(["admin", "removal_request"]);

/** Takes the video off the site; its media goes now, or a day later for a person's delete (the cron calls purgeMedia).
 * A failed video moved out of the way (replaced, say) keeps its original, the only copy of the game: R2 lets it go 30
 * days after its upload (infra/r2-lifecycle.json), time to save what it can. False if another run had already deleted
 * it: it stops there, quietly. */
export async function deleteVideo(deps: TeamDeps, video: Video, reason: DeleteReason): Promise<boolean> {
	const now = deps.now();
	let deleted: boolean;
	if (KEPT_A_DAY.has(reason)) deleted = await softDeleteVideo(deps.db, deps.team.id, video.id, now.toISOString(), reason, addDays(now, 1).toISOString());
	else {
		await purgeMedia(deps, video, { keepOriginal: video.status === "failed" && reason !== "retention" });
		deleted = await softDeleteVideo(deps.db, deps.team.id, video.id, now.toISOString(), reason);
	}
	// Its parts couldn't be joined and the admins were alerted: deleting it deals with that, as Keep the first part does.
	if (deleted && video.joinFailedAt) await joinDealtWith(deps, "The game waiting on it was dealt with: its video was deleted");
	return deleted;
}

/** A recording that turned out to hold nothing (live/recording-save-service.ts), deleted only while it's still that
 * unsaved recording: one another save got to first (saved, or moved on to a later segment's file) is left alone. It's
 * claimed before its media goes. False if it was left alone. */
export async function deleteUnsaved(deps: TeamDeps, video: Video): Promise<boolean> {
	if (!video.r2Key || !(await softDeleteUnsaved(deps.db, deps.team.id, video.id, video.r2Key, deps.now().toISOString()))) return false;
	await purgeMedia(deps, video);
	await markPurged(deps.db, deps.team.id, video.id);
	return true;
}

/** Deletes the clips and the media (Stream copy, R2 original or unfinished multipart, a carried-on recording's
 * segments; `keepOriginal`: all but what's in R2). Media failures abort. */
export async function purgeMedia(deps: TeamDeps, video: Video, o: { keepOriginal?: boolean } = {}): Promise<void> {
	await deleteClipsForVideo(deps, video.id);
	if (o.keepOriginal) {
		await deleteSegmentRows(deps.db, deps.team.id, video.id);
		if (video.streamUid) await deps.stream.deleteVideo(video.streamUid);
		return;
	}
	for (const s of await listSegments(deps.db, deps.team.id, video.id)) {
		if (s.r2UploadId) await deps.originals.abort(s.r2Key, s.r2UploadId);
		else await deps.originals.remove(s.r2Key);
	}
	await deleteSegmentRows(deps.db, deps.team.id, video.id);
	if (video.streamUid) await deps.stream.deleteVideo(video.streamUid);
	if (video.r2Key && video.r2UploadId) await deps.originals.abort(video.r2Key, video.r2UploadId);
	else if (video.r2Key) await deps.originals.remove(video.r2Key);
	// A repaired recording: the file Stream refused, kept beside it until it played, goes too.
	if (video.repairTriedAt && video.r2Key?.includes(".repaired.")) await deps.originals.remove(refusedKey(video.r2Key));
}
