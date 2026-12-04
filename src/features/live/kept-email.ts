// The email to the parent who filmed, when End game left minutes of the game on their phone (a weak signal) and they
// haven't reached the site an hour later: what to do to send them, and when the site saves what it has without them.
import type { TeamDeps } from "../../app/deps.ts";
import { mailFilmer } from "../admin/admin-mail.ts";
import { logProblem } from "../admin/problem-log.ts";
import { gameName } from "../games/game-log.ts";
import { getGame } from "../games/games-repository.ts";
import { getVideo } from "../videos/videos-repository.ts";
import { keptEmail } from "./kept-email-message.ts";
import { claimKeptEmail, releaseKeptEmail } from "./kept-email-repository.ts";
import type { LiveStream } from "./live-repository.ts";
import { logLive } from "./live-log.ts";
import { quietSecondsFor } from "./recording-save-service.ts";
import { lastPartAt } from "./recording-segments-service.ts";

// Long enough for the phone to finish at the venue or on the way home, soon enough to reach the parent that night.
export const KEPT_EMAIL_MINUTES = 60;

/** Cron, for an open stream its phone isn't streaming: the email, once, when End game said minutes were still on the
 * phone, and nothing has come from it for KEPT_EMAIL_MINUTES since. A failed email is a problem in the Log, tried again
 * on the next run while there's time; one the parent can't get (left the team, locked) is never sent. Not on a closed
 * team (nothing can be sent to it), nor once the site saves it within the hour. */
export async function emailIfKept(deps: TeamDeps, stream: LiveStream): Promise<void> {
	const kept = stream.endKeptMinutes ?? 0, now = deps.now().getTime();
	if (!stream.endRequestedAt || kept <= 0 || stream.recordingVideoId === null || stream.keptEmailAt !== null || deps.team.status !== "active") return;
	const quietSince = now - KEPT_EMAIL_MINUTES * 60_000;
	if (Date.parse(stream.endRequestedAt) > quietSince) return;
	const video = await getVideo(deps.db, deps.team.id, stream.recordingVideoId);
	if (video?.status !== "uploading" || video.uploadedBy === null) return;
	const lastPart = Date.parse(await lastPartAt(deps, video));
	if (lastPart > quietSince) return;
	// R2 already has the whole recording (its last Complete reached R2, not the site): nothing is left on the phone.
	if (video.r2Key && video.r2UploadId && (await deps.presigner.listParts(video.r2Key, video.r2UploadId)) === null && await deps.originals.exists(video.r2Key)) return;
	// When the cron saves it (saveIfStopped): this long after End game, and after the last part.
	const savesAt = new Date(Math.max(Date.parse(stream.endRequestedAt), lastPart) + quietSecondsFor(stream) * 1000);
	if (savesAt.getTime() - now < KEPT_EMAIL_MINUTES * 60_000) return;
	const game = await getGame(deps.db, deps.team.id, stream.gameId);
	const nowIso = deps.now().toISOString();
	if (!(await claimKeptEmail(deps.db, deps.team.id, stream.id, nowIso))) return;
	try {
		const filmer = await mailFilmer(deps, deps.team.id, video.uploadedBy, (to) => keptEmail({ team: deps.team, filmer: to, game, kept, host: deps.config.siteHost, savesAt }));
		if (filmer) await logLive(deps, null, "kept_emailed", stream.gameId, `${filmer.email}, about the ${kept} minutes still on their phone`);
	} catch (err) {
		await releaseKeptEmail(deps.db, deps.team.id, stream.id, nowIso);
		console.error(JSON.stringify({ event: "kept_email_failed", teamId: deps.team.id, liveStreamId: stream.id, error: String(err) }));
		await logProblem(deps, { kind: "email_failed", teamId: deps.team.id, what: `The email to the parent who filmed ${game ? gameName(game) : `game ${stream.gameId}`} didn't send: the minutes still on their phone`, error: err });
	}
}
