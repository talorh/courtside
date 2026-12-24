import { readDeploy } from "./deploy-config.mjs";

// npm run release's checks, as plain functions (tests/scripts/release-checks.test.ts): which site the config deploys
// to, whether anything is uploading or streaming on it, and whether the changelog has a line for this deploy.

// Go live asks where to send each part as it's ready, about every 25 seconds, and the 5-minute run notes a live picture:
// this long with neither means nothing is going on.
export const QUIET_MINUTES = 15;
// A file upload asks for 24 parts of 16 MB at a time (public/upload-run.js), which take about 51 minutes to send at 1 Mbps.
// A slower one can be missed: nothing's lost, as its parts go straight to R2 on links that last 6 hours, whatever the
// Worker does.
export const FILE_QUIET_MINUTES = 60;
// Behind the maintenance page (npm run release -- --maintenance) nobody can start an upload or a stream, or ask for more
// parts. A file's last batch may still be going to R2, but a release there is an urgent one, so it doesn't wait for it.
export const MAINTENANCE_QUIET_MINUTES = 2;

// What the quiet check reads, in every team (several teams use the site; one team's filter would let a
// release go out in the middle of another team's game). A stopped stream (its input switched off) is left out: Stream
// can go on calling it connected, and its recording's upload is what's left, which the uploads check watches.
export const OPEN_STREAMS_SQL = "SELECT game_id AS gameId, last_live_at AS lastLiveAt, created_at AS createdAt FROM live_streams WHERE status = 'open' AND end_requested_at IS NULL";
// Each unfinished upload, with when its phone last asked where to send a part (any segment of a carried-on recording) and
// whether it's a live recording (1) or a file (0).
export const UPLOADING_SQL = `SELECT v.id, v.game_id AS gameId, v.created_at AS createdAt, v.parts_asked_at AS partsAskedAt,
	EXISTS (SELECT 1 FROM live_streams l WHERE l.team_id = v.team_id AND l.recording_video_id = v.id) AS live
	FROM videos v WHERE v.status = 'uploading' AND v.deleted_at IS NULL AND v.r2_upload_id IS NOT NULL ORDER BY v.id`;
// A carried-on recording whose parts are being joined (the 5-minute job and the joiner): a deploy mid-join would be
// tried again, but it's left to finish.
export const JOINING_SQL = `SELECT v.id, v.game_id AS gameId, v.join_tried_at AS triedAt FROM videos v
	WHERE v.status = 'processing' AND v.stream_uid IS NULL AND v.deleted_at IS NULL
	AND EXISTS (SELECT 1 FROM recording_segments s WHERE s.team_id = v.team_id AND s.video_id = v.id)`;

/** The account, database, bucket and Worker the site deploys to (deploy.config.ts, as text). */
export function siteFromConfig(text) {
	const d = readDeploy(text);
	return { name: d.worker, accountId: d.accountId, d1Id: d.d1Id, bucket: d.bucket, firstAdmins: d.firstAdmins };
}

/** Every database a deploy must have migrated first: the live site's (staging's is migrated by npm run staging). */
export function databasesFromConfig(text) {
	const d = readDeploy(text);
	return [{ name: d.worker, accountId: d.accountId, d1Id: d.d1Id }];
}

const ago = (iso, now) => `${Math.round((now.getTime() - Date.parse(iso)) / 60_000)} min ago`;

/**
 * What a deploy mustn't cut into: a live recording whose phone asked to send a part in the last `quietMinutes` (15; 2
 * behind the maintenance page), a file upload that asked in the last hour (2 minutes behind the page), either started that
 * recently with nothing asked yet, or a live picture the 5-minute run saw
 * in that time (or a stream set up in that time with no picture seen yet), or a join of a recording's parts tried in
 * that time. `streams`: open live streams ({ gameId, lastLiveAt, createdAt });
 * `uploads`: uploading videos ({ id, gameId, createdAt, partsAskedAt, live }); `joins`: videos with parts to join ({ id, gameId,
 * triedAt }). The reasons; none: quiet.
 */
export function busyOnSite({ streams, uploads, joins = [], now, quietMinutes = QUIET_MINUTES }) {
	const recent = (iso, minutes = quietMinutes) => typeof iso === "string" && now.getTime() - Date.parse(iso) < minutes * 60_000;
	const uploadMinutes = (u) => (u.live || quietMinutes < QUIET_MINUTES ? quietMinutes : FILE_QUIET_MINUTES);
	return [
		...streams.filter((s) => recent(s.lastLiveAt ?? s.createdAt))
			.map((s) => (s.lastLiveAt ? `game ${s.gameId} was live ${ago(s.lastLiveAt, now)}` : `game ${s.gameId}'s stream was set up ${ago(s.createdAt, now)}`)),
		...uploads.filter((u) => recent(u.partsAskedAt ?? u.createdAt, uploadMinutes(u)))
			.map((u) => `video ${u.id} (game ${u.gameId}) ${u.partsAskedAt ? "asked to send a part" : "started uploading"} ${ago(u.partsAskedAt ?? u.createdAt, now)}`),
		...joins.filter((j) => recent(j.triedAt)).map((j) => `video ${j.id} (game ${j.gameId}) is being joined (tried ${ago(j.triedAt, now)})`),
	];
}

/** Why the browser suite shouldn't run now, or null: the pretend camera's timings (WebKit) slip when the computer is busy
 * with something else, so a release waits for a quiet one. `load`: the 1-minute load average; `cores`: how many. */
export const busyComputer = (load, cores) => (load > cores
	? `the computer is busy (load ${load.toFixed(1)} on ${cores} cores): the browser suite's camera timings need it quiet, so wait for whatever's running to finish`
	: null);

/** What npm run staging last put on staging (scripts/staging.mjs writes it once the deploy has worked): a ref in the
 * repo the worktree and main share, which release reads and no push sends. */
export const STAGING_REF = "refs/courtside/staging";

// What changes nothing the site runs, so needn't go to staging again (AGENTS.md): docs and notes, tests, provisioning
// bodies, and the maintenance Worker (deployed by its own script). The changelog does: the site shows it. The agent's
// instructions (docs/agent-setup.md) reach the site through src/features/admin/views/agent-setup-text.ts (npm run docs).
const SKIPS_STAGING = [/^docs\//, /^tests\//, /^infra\//, /^maintenance\//, /^(README|AGENTS|INSTALL|LICENSE|todo)(\.md)?$/];
export const skipsStaging = (path) => SKIPS_STAGING.some((re) => re.test(path));

/** Why the commit that was checked (or deployed) can't be the one recorded or pushed, or null: HEAD has moved since. */
export const headMoved = (checked, head) => (checked === head ? null
	: `HEAD moved from ${checked.slice(0, 7)} to ${head.slice(0, 7)} while this ran: run it again for the commit that's there now`);

/** The release's browser suite runs every phone: a PHONES left in the shell (npm run e2e's way to pick some) is dropped. */
export const e2eEnv = (env) => {
	const { PHONES: _, ...rest } = env;
	return rest;
};

/** What changed since staging's commit: a file moved is listed under both names, as the site lost the old one. */
export const stagingDiffArgs = (staged, commit) => ["diff", "--name-only", "--no-renames", staged, commit];

/** Building main again by hand, when it's on Cloudflare already: by the Worker's tag (cf workers scripts search). */
export const rebuildHint = (scriptId) => `cf builds create ${scriptId} --branch main`;

/**
 * Why this commit can't go live yet, staging-wise, or null (everything goes to staging
 * and is tried there before it goes live). `staged`: the commit on staging (null: none recorded); `inHistory`: it's this
 * commit or one before it; `changed`: the files changed between them.
 */
export function stagingProblem({ staged, head, inHistory, changed }) {
	if (!staged) return "nothing is recorded as on staging: npm run staging first, and try it there";
	if (!inHistory) return `staging runs ${staged.slice(0, 7)}, which isn't part of this commit's history: put ${head.slice(0, 7)} on staging (npm run staging) and try it there`;
	const site = changed.filter((path) => !skipsStaging(path));
	if (!site.length) return null;
	const shown = `${site.slice(0, 5).join(", ")}${site.length > 5 ? ", ..." : ""}`;
	return `${site.length} ${site.length === 1 ? "file" : "files"} the site runs changed since staging (${shown}): put ${head.slice(0, 7)} on staging (npm run staging) and try it there`;
}

/** The newest changelog line is what the live site already runs, so this deploy has no line of its own yet. */
export const sameAsLive = (newest, liveMessage) => newest !== null && newest === liveMessage;

/**
 * Workers Builds' deploy (scripts/deploy-from-builds.mjs): only a push to main, which only npm run release makes, with
 * the newest changelog line as the message and the commit as the tag. `cf` args; throws instead of deploying anything else.
 */
export function buildsDeployArgs({ newest, commit, branch }) {
	if (branch !== "main") throw new Error(`Builds deploys only main, not "${branch}"`);
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`no commit to tag the deploy with ("${commit}")`);
	if (!newest) throw new Error("CHANGELOG.md has no lines");
	return ["deploy", "--message", newest, "--tag", commit.slice(0, 7)];
}

const WAITING = new Set(["queued", "initializing"]);

/** The newest build of `commit` started since `pushedAt` (ms; a retry builds afresh), and how far it has got. */
export function buildFor(builds, commit, pushedAt) {
	const b = builds
		.filter((x) => x.build_trigger_metadata?.commit_hash === commit && Date.parse(x.created_on) >= pushedAt)
		.sort((x, y) => Date.parse(y.created_on) - Date.parse(x.created_on))[0];
	if (!b) return { state: "waiting" };
	if (b.status !== "stopped") return { state: WAITING.has(b.status) ? "waiting" : "running", uuid: b.build_uuid };
	return b.build_outcome === "success" ? { state: "deployed", uuid: b.build_uuid } : { state: "failed", uuid: b.build_uuid, outcome: b.build_outcome };
}
