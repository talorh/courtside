// npm run secrets:encrypt -- production|staging   |   npm run secrets:push -- production|staging [--dry-run]
// npm run secrets:values   (docs/runbooks/keys.md)
// encrypt: a site's plain keys file into one only this computer can open, through Varlock. push: a site's keys onto its
// Worker, after one changes, or a new club's live Worker made with them (a dry run reads and checks them, and sends nothing). values: whether any key's real value is
// in a file of the repo that isn't git-ignored. They say names, never values.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { cfApi } from "./cf-api.mjs";
import { keepLoginInFile } from "./deploy-config.mjs";
import { encryptKeys } from "./keys-encrypt.mjs";
import { badShapes, encryptedFile, firstWorkerCall, fromVarlock, keysFolder, loadKeys, parseKeysArgs, plainFile, pushCall, valuesFound } from "./keys-steps.mjs";
import { siteFromConfig } from "./release-checks.mjs";
import { NO_SUCH_WORKER, stagingFromConfig } from "./staging-steps.mjs";

keepLoginInFile();
const say = (text) => console.log(`secrets: ${text}`);
const fail = (text) => {
	console.error(`secrets: STOPPED. ${text}`);
	process.exit(1);
};
const args = parseKeysArgs(process.argv.slice(2));
if (args.error) fail(args.error);
const config = readFileSync("cloudflare.config.ts", "utf8");
let dir;
try { dir = keysFolder(); } catch (e) { fail(`${e.message}.`); }
const load = (target) => {
	try { return loadKeys(target, config, process.env, dir); } catch (e) { return fail(`${e.message}.`); }
};

if (args.command === "encrypt") {
	let done;
	try { done = encryptKeys(args.target, config, process.env, dir); } catch (e) { fail(`${e.message}.`); }
	say(`${done.names.join(", ")}: encrypted in ${encryptedFile(args.target)}, and read back the same${done.held ? ` (${done.held})` : ""}.`);
	if (done.missing.length) {
		say(`not all of them: ${args.target} still needs ${done.missing.join(", ")}. Add them to ${plainFile(args.target)} and run it again.`);
		process.exit(0);
	}
	say(`now delete ${dir}/${plainFile(args.target)}, once the values are safe somewhere else too (a password manager): only this computer can open the new file.`);
	process.exit(0);
}

if (args.command === "values") {
	const sets = [load("production"), load("staging")];
	const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64e6 }).split("\0");
	const there = [...new Set(files)].filter((f) => f && lstatSync(f, { throwIfNoEntry: false }));
	const read = (f) => (lstatSync(f).isFile() ? readFileSync(f) : lstatSync(f).isSymbolicLink() ? Buffer.from(readlinkSync(f)) : Buffer.alloc(0));
	const found = valuesFound(sets, there, read);
	if (found.length) fail(`A key's value is in:\n${found.join("\n")}\nIf it was ever pushed, replace the key first (docs/runbooks/incident.md §6).`);
	say(`no key's value is in the ${there.length} files checked.`);
	process.exit(0);
}

const deploy = readFileSync("deploy.config.ts", "utf8");
const site = siteFromConfig(deploy);
const keys = load(args.target);
const bad = badShapes(keys);
if (bad.length) fail(`${bad.join(", ")} can't be right (cut short, a space copied too, or a signing key that isn't its id's). Nothing was sent.`);
if (!fromVarlock(args.target, dir)) say(`${plainFile(args.target)} is in plain text: npm run secrets:encrypt -- ${args.target} (docs/runbooks/keys.md).`);
const call = pushCall(site.accountId, args.target === "production" ? site.name : stagingFromConfig(deploy).worker, keys);
if (args.dryRun) {
	say(`dry run done: every key read and looks right. It would put ${call.what}: ${Object.keys(keys).join(", ")}.`);
	process.exit(0);
}
const api = cfApi({ ...process.env, CLOUDFLARE_ACCOUNT_ID: site.accountId }, fail);
let reply = await api(call.method, call.path, call);
if (reply.status === 404 && reply.errors.some((e) => e.code === NO_SUCH_WORKER)) {
	if (args.target === "staging") fail("Staging's Worker isn't there yet: its first npm run staging makes it, with its keys.");
	const first = firstWorkerCall(site.accountId, site.name, keys);
	reply = await api(first.method, first.path, first);
	if (reply.ok) {
		say(`done: ${first.what}. The first npm run release puts the site on it.`);
		process.exit(0);
	}
}
if (!reply.ok) fail(`${call.what}: Cloudflare said ${reply.status} ${JSON.stringify(reply.errors.map((e) => e.code))}.`);
say(`done: ${call.what}. Check the site now: sign in, play a video, upload a photo.`);
