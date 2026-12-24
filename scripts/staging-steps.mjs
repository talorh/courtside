import { profileArgs, readDeploy } from "./deploy-config.mjs";
import { firstAdminSql } from "./first-admin.mjs";
import { pushCall } from "./keys-steps.mjs";
import { declaredSecrets, missingSecrets } from "./worker-secrets.mjs";

// npm run staging's workings (scripts/staging.mjs), as plain functions (tests/scripts/staging.test.ts): what it runs, and
// when it gives staging its keys (scripts/keys-steps.mjs reads them).

export function parseArgs(argv) {
	const dryRun = argv.includes("--dry-run");
	const rest = argv.filter((a) => a !== "--dry-run");
	if (rest.length === 0) return { command: "deploy", dryRun };
	if (rest.length === 1 && rest[0] === "setup") return { command: "setup", dryRun };
	return { error: `Unknown ${rest.join(" ")}: npm run staging [-- --dry-run], or npm run staging -- setup [--dry-run].` };
}

/** Staging's own Worker (staging-<worker>), its address and database, the live Worker's name and the first admins'
 * emails, from deploy.config.ts (as text). */
export function stagingFromConfig(text) {
	const d = readDeploy(text);
	if (!d.staging.host) throw new Error("couldn't read staging's address (staging.host) from deploy.config.ts");
	return { d1Id: d.staging.d1Id, worker: `staging-${d.worker}`, host: d.staging.host, liveWorker: d.worker, firstAdmins: d.firstAdmins };
}

/**
 * Deploying to staging: the checks, staging's migrations, the first admins (`firstAdmins`, while staging has never had
 * an admin, so a new install can sign in), then staging's own Worker (the config in staging mode). It sends no
 * keys, as cf deploy keeps the Worker's; only the first deploy has a `secretsFile`, as a Worker that doesn't exist yet
 * can't be given them any other way. A dry run checks, then
 * dry-runs the rest: cf's D1 query has no dry run, so it leaves the first admins out.
 */
export function deployPlan({ d1Id, dryRun, firstAdmins, now, secretsFile }) {
	const dry = dryRun ? ["--dry-run"] : [];
	const keys = secretsFile ? ["--secrets-file", secretsFile] : [];
	const admins = () => ({ what: "the first admins, while staging has none", cmd: "npx", args: ["cf", "d1", "query", d1Id, "--sql", firstAdminSql(firstAdmins, now, "npm run staging"), ...profileArgs()] });
	return [
		{ what: "npm run check", cmd: "npm", args: ["run", "check"] },
		{ what: "staging's migrations", cmd: "npx", args: ["cf", "d1", "migrations", "apply", d1Id, "--dir", "migrations", ...profileArgs(), ...dry] },
		...(dryRun ? [] : [admins()]),
		{ what: "the code on staging", cmd: "npx", args: ["cf", "deploy", "--mode", "staging", ...keys, ...profileArgs(), ...dry] },
	];
}

// Cloudflare's own code for a Worker that isn't there: any other 404 mustn't make a deploy send the keys.
export const NO_SUCH_WORKER = 10007;

/** Whether a deploy must send staging's keys (only when its Worker isn't there yet), or why it can't go. `reply`: Cloudflare's list of staging's secrets, by name. */
export function stagingKeysPlan(config, reply) {
	if (reply.status === 404 && reply.errors?.some((e) => e.code === NO_SUCH_WORKER)) return { send: true };
	if (!reply.ok || !Array.isArray(reply.result)) return { refusal: `couldn't read which secrets staging has (Cloudflare said ${reply.status}).` };
	const missing = missingSecrets(config, reply.result);
	return missing.length ? { refusal: `Staging's Worker hasn't got ${missing.join(", ")}. The admin runs npm run staging -- setup first (docs/runbooks/staging.md).` } : { send: false };
}

/** The environment for npm run staging's steps: the caller's, less the secrets' names, so a shell's export
 * can't put another value in. */
export function deployEnv(env, config) {
	const out = { ...env };
	for (const name of declaredSecrets(config)) delete out[name];
	return out;
}

/** Runs `remove` (the keys file's folder) when the process exits, and on Ctrl-C (SIGINT) or a stop (SIGTERM), then stops. */
export function removeOnExit(proc, remove) {
	proc.on("exit", remove);
	for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]]) {
		proc.on(signal, () => {
			remove();
			proc.exit(code);
		});
	}
}

/** The live Worker's old Preview, which staging was before it became its own Worker: it holds staging's address. */
export const OLD_PREVIEW = "staging";

/**
 * The Cloudflare API calls setup makes, in this order: the live Worker's workers.dev and preview URLs off (so no version
 * of it answers on a workers.dev address), its old staging Preview deleted (it holds staging's address), then staging's
 * keys onto staging's own Worker at once, without a deploy (after a key changes). A call with `ifMissing` is done when
 * Cloudflare answers 404: the live Worker not made yet (a new install), the Preview already gone (or never made), or
 * staging's Worker not made yet (its first deploy sends the keys).
 */
export function setupCalls(accountId, liveWorker, stagingWorker, keys) {
	return [
		{ what: "the live Worker's workers.dev and preview URLs off", method: "POST", path: `/accounts/${accountId}/workers/scripts/${liveWorker}/subdomain`,
			contentType: "application/json", body: { enabled: false, previews_enabled: false },
			ifMissing: `${liveWorker} isn't there yet (a new install): its first release makes it with them off` },
		{ what: `the live Worker's old Preview, ${OLD_PREVIEW}, deleted`, method: "DELETE",
			path: `/accounts/${accountId}/workers/workers/${liveWorker}/previews/${OLD_PREVIEW}`, ifMissing: "already gone" },
		{ ...pushCall(accountId, stagingWorker, keys), what: `staging's keys on ${stagingWorker}`,
			ifMissing: `${stagingWorker} isn't there yet: its first npm run staging makes it and sends them` },
	];
}

/** What a deploy reads first (GET only): the live Worker's workers.dev and preview URL settings, and its Previews. */
export function liveWorkerChecks(accountId, liveWorker) {
	return { subdomain: `/accounts/${accountId}/workers/scripts/${liveWorker}/subdomain`, previews: `/accounts/${accountId}/workers/workers/${liveWorker}/previews` };
}

/**
 * Why a deploy mustn't go yet, or null. While the live Worker's previews are on, or its old Preview still holds staging's
 * address, a live version would answer beside staging's own Worker. `subdomain` is "missing" when there's no live Worker
 * yet (a new install, before its first release): nothing of it can answer anywhere.
 */
export function switchRefusal(subdomain, previews) {
	if (subdomain === "missing") return null;
	const setup = "Run npm run staging -- setup first (docs/runbooks/staging.md).";
	if (!subdomain || !Array.isArray(previews)) return `couldn't read the live Worker's settings and Previews. ${setup}`;
	if (subdomain.enabled) return `The live Worker answers on workers.dev. ${setup}`;
	if (subdomain.previews_enabled) return `The live Worker's preview URLs are on. ${setup}`;
	if (previews.length) return `The live Worker still has a Preview, ${previews.map((p) => p.name).join(", ")}. ${setup}`;
	return null;
}

/** Whether staging's Worker has a deployment made since the deploy began (a minute's grace for this computer's clock). */
export function deployedSince(reply, sinceMs) {
	const newest = Math.max(...(reply?.deployments ?? []).map((d) => Date.parse(d.created_on)));
	return newest >= sinceMs - 60_000;
}
