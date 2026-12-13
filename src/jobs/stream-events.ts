// Stream's events, through the live site's queue (the account's one Stream event subscription; cloudflare.config.ts):
// a video or clip ready or failed, or its HD MP4 made, is acted on within seconds, not at the next 5-minute run. Each
// event only says which video; its team's own media steps then read Stream and the database as the 5-minute job does,
// so an event that comes twice, late or out of order changes nothing, and the 5-minute job stays the backstop for any
// that never come. Stream is shared with staging, which has no queue, so an event for a video this site's database
// doesn't hold (staging's) is passed over.
import type { AppDeps, TeamDeps } from "../app/deps.ts";
import { advanceClips } from "../features/clips/clips-service.ts";
import { getTeam } from "../features/teams/teams-repository.ts";
import { isBeingDeleted, type Team } from "../features/teams/team.ts";
import { trackHdDownloads } from "../features/videos/hd-downloads.ts";
import { advanceProcessing } from "../features/videos/processing-service.ts";
import { FetchBudgetSpent } from "../platform/fetch-budget.ts";
import { tagFailure } from "../shared/failure-ids.ts";
import { teamsWithStreamUids } from "./all-teams-repository.ts";
import { runTeams } from "./teams.ts";

// The events subscribed to; any other is passed over.
const WANTED = /^cf\.stream\.(video_state\.(ready|errored)|download\.ready)$/;
const UID = /^[0-9a-f]{32}$/;
const STEPS: Array<[string, (deps: TeamDeps) => Promise<{ errors: unknown[] }>]> = [
	["processing", advanceProcessing], ["hd_downloads", trackHdDownloads], ["clips", advanceClips],
];

/** The Stream video an event is about, or null for an event this site doesn't act on. `video_state.*` carries the video
 * (its `uid`, or `id`), `download.ready` its `videoId`. */
export function streamEventUid(body: unknown): string | null {
	if (!body || typeof body !== "object") return null;
	const { type, payload } = body as { type?: unknown; payload?: Record<string, unknown> };
	if (typeof type !== "string" || !WANTED.test(type) || !payload || typeof payload !== "object") return null;
	const uid = type.endsWith("download.ready") ? payload.videoId : payload.uid ?? payload.id;
	return typeof uid === "string" && UID.test(uid) ? uid : null;
}

/** A batch of events: each team they name runs its media steps once. Throws only when the teams can't be found (the
 * database), so the queue sends the batch again; a step that fails is logged and left to the 5-minute job. */
export async function handleStreamEvents(deps: AppDeps, bodies: unknown[]): Promise<{ events: number; teams: number; deferred: number; errors: unknown[] }> {
	const named = bodies.map(streamEventUid).filter((uid): uid is string => uid !== null), known = named.length;
	const uids = [...new Set(named)];
	const teamIds = [...new Set(await teamsWithStreamUids(deps.db, uids))];
	// A team deleted, or being deleted (its Stream copies going), is left alone, as the 5-minute job leaves it.
	const teams = (await Promise.all(teamIds.map((id) => getTeam(deps.db, id))))
		.filter((t): t is Team => t !== null && t.status !== "deleted" && !isBeingDeleted(t, deps.now()));
	const errors: unknown[] = [];
	let deferred = 0;
	const failed = (teamId: string, step: string, err: unknown) => {
		// Past the batch's outside calls: not a failure, the 5-minute job does the rest.
		if (err instanceof FetchBudgetSpent) return void deferred++;
		errors.push(tagFailure(err, { step, teamId }));
		console.error(JSON.stringify({ event: "stream_event_failed", teamId, step, error: String(err) }));
	};
	const runs = await runTeams(deps, teams, async (teamDeps) => {
		for (const [step, run] of STEPS) {
			const result = await run(teamDeps).catch((err: unknown) => ({ errors: [err] }));
			for (const err of result.errors) failed(teamDeps.team.id, step, err);
		}
	});
	for (const run of runs) if ("error" in run) failed(run.team.id, "team", run.error);
	// `skipped`: events this site doesn't act on, or couldn't read (a type it didn't expect shows here).
	console.log(JSON.stringify({ event: "stream_events", events: bodies.length, skipped: bodies.length - known, videos: uids.length, teams: teams.length, deferred, errorCount: errors.length }));
	return { events: bodies.length, teams: teams.length, deferred, errors };
}
