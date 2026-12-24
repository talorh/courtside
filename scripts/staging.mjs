// npm run staging [-- --dry-run]   |   npm run staging -- setup [--dry-run]   (docs/runbooks/staging.md)
// Staging: the site as its own Worker, staging-<worker> (cloudflare.config.ts in staging mode), on its own database and
// bucket, behind the same sign-in, with test data only: for trying a change on real phones before npm run release.
// Deploying: the staging branch, committed, the live Worker's previews off and its old Preview gone, npm run check,
// staging's migrations, the first admins, cf deploy --mode staging (no keys, as staging's Worker keeps its own: only its
// first deploy sends them), then its new deployment confirmed before it's recorded. setup (first): the live Worker's
// workers.dev and preview URLs off, its old staging Preview deleted, then staging's keys put on at once, through the API
// and never printed (after a key changes, npm run secrets:push -- staging). It never touches the live site's database or bucket.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cfApi } from "./cf-api.mjs";
import { keepLoginInFile } from "./deploy-config.mjs";
import { firstAdminEmails } from "./first-admin.mjs";
import { keysFolder, loadKeys } from "./keys-steps.mjs";
import { headMoved, siteFromConfig, STAGING_REF } from "./release-checks.mjs";
import { deployedSince, deployEnv, deployPlan, liveWorkerChecks, parseArgs, removeOnExit, setupCalls, stagingFromConfig, stagingKeysPlan, switchRefusal } from "./staging-steps.mjs";

// Every cf command below keeps the login in its plaintext file, out of the keyring.
keepLoginInFile();

const say = (text) => console.log(`staging: ${text}`);
const fail = (text) => {
	console.error(`staging: STOPPED. ${text}`);
	process.exit(1);
};

const args = parseArgs(process.argv.slice(2));
if (args.error) fail(args.error);
const config = readFileSync("deploy.config.ts", "utf8");
const site = siteFromConfig(config);
let staging;
try {
	staging = stagingFromConfig(config);
} catch (err) {
	fail(err.message);
}
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: site.accountId };
// Staging's keys (docs/runbooks/keys.md): only setup and staging's first deploy read them.
const keys = () => {
	try { return loadKeys("staging", readFileSync("cloudflare.config.ts", "utf8"), process.env, keysFolder()); } catch (e) { return fail(`${e.message}.`); }
};
const api = cfApi(env, fail);

if (args.command === "setup") {
	const calls = setupCalls(site.accountId, staging.liveWorker, staging.worker, args.dryRun ? {} : keys());
	if (args.dryRun) {
		for (const c of calls) say(`would ${c.method} ${c.path}: ${c.what}`);
		process.exit(0);
	}
	for (const c of calls) {
		const reply = await api(c.method, c.path, c);
		if (!reply.ok && reply.status === 404 && c.ifMissing) say(`${c.what}: ${c.ifMissing}`);
		else if (!reply.ok) fail(`${c.what}: Cloudflare said ${reply.status} ${JSON.stringify(reply.errors.map((e) => e.code))}.`);
		else say(`done: ${c.what}`);
	}
	say("set up. Deploy the code with: npm run staging");
	process.exit(0);
}

if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) fail("Commit (or put away) the changes first, so it's clear what staging runs.");
// Staging runs the staging branch only (a fix/feature branching model): a change is merged into it
// from its feature/ or fix/ branch, then put here, then main is fast-forwarded to it for the release.
const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
if (branch !== "staging") fail(`Staging deploys the staging branch, not "${branch}": merge the change into staging first.`);
// Staging's address is its own only once the live Worker has no preview URLs and no Preview (read only; a dry run too).
const checks = liveWorkerChecks(site.accountId, staging.liveWorker);
const [subdomain, previews] = await Promise.all([api("GET", checks.subdomain), api("GET", checks.previews)]);
const refusal = switchRefusal(subdomain.status === 404 ? "missing" : subdomain.ok ? subdomain.result : null, previews.ok ? previews.result : null);
if (refusal) fail(refusal);
const secretsConfig = readFileSync("cloudflare.config.ts", "utf8");
const keysPlan = stagingKeysPlan(secretsConfig, await api("GET", `/accounts/${site.accountId}/workers/scripts/${staging.worker}/secrets`));
if (keysPlan.refusal) fail(keysPlan.refusal);
const head = () => execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
// The commit being deployed, taken before the deploy: it's the one recorded, and only while HEAD is still on it.
const deployed = head();
const commit = deployed.slice(0, 7);
let firstAdmins;
try {
	firstAdmins = firstAdminEmails(staging);
} catch (err) {
	fail(err.message);
}
// The first deploy's keys go with it, in a file only this user can read, written just before the deploy step and removed
// as soon as it's done, or when the command ends or is stopped. Any other deploy reads no keys. The steps run without
// those names in their environment.
const stagingKeys = keysPlan.send ? keys() : null;
const keysDir = stagingKeys && mkdtempSync(join(tmpdir(), "courtside-staging-"));
const secretsFile = keysDir && join(keysDir, "keys.json");
const removeKeys = () => { if (keysDir) rmSync(keysDir, { recursive: true, force: true }); };
removeOnExit(process, removeKeys);
const stepEnv = deployEnv(env, secretsConfig);
let failed = null;
let deployStarted = 0;
for (const step of deployPlan({ d1Id: staging.d1Id, dryRun: args.dryRun, firstAdmins, now: new Date().toISOString(), secretsFile })) {
	say(step.what);
	if (step.args.includes("deploy")) {
		if (secretsFile) writeFileSync(secretsFile, JSON.stringify(stagingKeys), { mode: 0o600 });
		deployStarted = Date.now();
	}
	if (spawnSync(step.cmd, step.args, { stdio: "inherit", env: stepEnv }).status !== 0) {
		failed = step.what;
		break;
	}
}
removeKeys();
if (failed) fail(`${failed} failed.`);
if (args.dryRun) {
	say(`dry run done: nothing changed (${commit}).`);
	process.exit(0);
}
// The deploy said it worked: staging's own Worker must show it before anything is recorded.
const deployments = await api("GET", `/accounts/${site.accountId}/workers/scripts/${staging.worker}/deployments`);
if (!deployments.ok || !deployedSince(deployments.result, deployStarted)) {
	fail(`${staging.worker} has no deployment from just now (Cloudflare said ${deployments.status}). Nothing is recorded as on staging.`);
}
// What's on staging now, for npm run release's staging check (a ref the worktree and main share; no push sends it).
const movedOn = headMoved(deployed, head());
if (movedOn) fail(`${movedOn}. Nothing is recorded as on staging, as it may run either commit's code.`);
execFileSync("git", ["update-ref", STAGING_REF, deployed]);
say(`${commit} is on staging: https://${staging.host} (test data). Try it there, then release it.`);
