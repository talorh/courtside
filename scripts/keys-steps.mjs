// The site's keys, as plain functions (tests/scripts/keys.test.ts): read through Varlock (infra/keys/.env.schema), or from
// the plain .secrets.*.json files until they've been encrypted. Values are held in memory and never printed: errors say
// names only.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "./secret-rules.mjs";
import { declaredSecrets } from "./worker-secrets.mjs";

/** Every key's name, and where Varlock finds it. */
export const KEYS_SCHEMA = "infra/keys/.env.schema";
const TARGETS = ["production", "staging"];
export const plainFile = (target) => `.secrets.${target}.json`;
export const encryptedFile = (target) => `infra/keys/.env.${target}.local`;

/** The one folder that holds the keys: the repository's own (courtside-prod), from any of its worktrees. */
export function keysFolder() {
	const dir = dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim());
	if (!existsSync(join(dir, KEYS_SCHEMA))) throw new Error(`${dir} has no ${KEYS_SCHEMA}: it's on a version from before it`);
	return dir;
}

const USAGE = "npm run secrets:encrypt -- production|staging, npm run secrets:push -- production|staging [--dry-run], or npm run secrets:values";
export function parseKeysArgs([command, ...rest]) {
	const dryRun = command === "push" && rest.includes("--dry-run");
	const args = dryRun ? rest.filter((a) => a !== "--dry-run") : rest;
	if (command === "values" && !rest.length) return { command };
	if (["push", "encrypt"].includes(command) && args.length === 1 && TARGETS.includes(args[0])) return { command, target: args[0], dryRun };
	return { error: `Use ${USAGE}.` };
}

/** Whether a site's keys come from Varlock: they've been encrypted here, or the schema says where a password manager has
 * them. Not both: Varlock would read the encrypted ones, and the password manager's would never be tried. */
export function fromVarlock(target, dir = ".") {
	const encrypted = existsSync(join(dir, encryptedFile(target)));
	const managed = /^(?!KEYS_FOR=)\w+=\S/m.test(readFileSync(join(dir, KEYS_SCHEMA), "utf8"));
	if (encrypted && managed) throw new Error(`${KEYS_SCHEMA} reads a password manager, but ${encryptedFile(target)} is there too and would be read instead: move it out of the folder`);
	return encrypted || managed;
}

/** Runs Varlock with the keys' names taken out of the environment, so a shell's export can't take a key's place, and its
 * usage reporting off. */
export function varlock(args, { env, names, dir = ".", input }) {
	const cli = fileURLToPath(new URL("../node_modules/varlock/bin/cli.js", import.meta.url));
	if (!existsSync(cli)) throw new Error("Varlock isn't installed in this folder: run npm install");
	const rest = Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));
	return spawnSync(process.execPath, [cli, ...args], { cwd: resolve(dir), encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"],
		env: { ...rest, VARLOCK_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" } });
}

/** What Varlock reads for a site, by name. */
export function readVarlock(target, names, env, dir = ".") {
	const run = varlock(["load", "--path", "infra/keys/", "--format", "json", "--skip-cache"], { env: { ...env, KEYS_FOR: target }, names, dir });
	// What Varlock said isn't passed on, as it could quote a value.
	const failed = new Error(`Varlock couldn't read ${target}'s keys. See why with: KEYS_FOR=${target} npx varlock load --path infra/keys/ (it hides the values)`);
	if (run.status !== 0) throw failed;
	try { return JSON.parse(run.stdout); } catch { throw failed; }
}

/** A plain keys file. Never quoted when it isn't valid JSON, as the error would show part of a key. */
export function readPlain(target, dir = ".") {
	const file = join(dir, plainFile(target));
	if (!existsSync(file)) throw new Error(`there are no keys for ${target} on this computer (docs/runbooks/keys.md)`);
	let keys;
	try { keys = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${plainFile(target)} isn't valid JSON`); }
	if (!keys || typeof keys !== "object") throw new Error(`${plainFile(target)} isn't a list of names and values`);
	return keys;
}

// Staging's keys: the live site's Stream ones (Stream is the account's, shared) and Insights' read-only token (the
// account's figures), and its own R2 key, for its own bucket, and its own Turnstile widget's secret.
const FROM_LIVE = ["STREAM_KEY_ID", "STREAM_KEY_JWK", "STREAM_API_TOKEN", "CF_INSIGHTS_TOKEN"];
/** The names each site's own keys have: staging's others are the live site's. */
export const ownNames = (target, names) => (target === "staging" ? names.filter((name) => !FROM_LIVE.includes(name)) : names);

/** Every key a site's Worker needs, by name. */
export function loadKeys(target, config, env, dir = ".") {
	const names = declaredSecrets(config);
	const read = (t) => {
		if (!fromVarlock(t, dir)) return readPlain(t, dir);
		const keys = readVarlock(t, names, env, dir);
		// A plain file left behind, or written since (Terraform, a changed key): the newer value mustn't be passed over.
		const plain = existsSync(join(dir, plainFile(t))) ? readPlain(t, dir) : {};
		const other = ownNames(t, names).filter((name) => plain[name] && plain[name] !== keys[name]);
		if (other.length) throw new Error(`${plainFile(t)} has another ${other.join(", ")}: npm run secrets:encrypt -- ${t} if it's the newer (or save it in the password manager), then delete the file`);
		return keys;
	};
	const own = read(target);
	const live = target === "staging" ? read("production") : own;
	const keys = Object.fromEntries(names.map((name) => [name, (ownNames(target, names).includes(name) ? own : live)[name]]));
	const missing = names.filter((name) => typeof keys[name] !== "string" || !keys[name]);
	if (missing.length) throw new Error(`${target} has no ${missing.join(", ")} (docs/runbooks/keys.md)`);
	return keys;
}

const keyIdIn = (jwk) => {
	try { return JSON.parse(Buffer.from(jwk, "base64").toString("utf8")).kid; } catch { return null; }
};
const TOKEN = /^[A-Za-z0-9_-]{40,}$/;
const SHAPES = {
	STREAM_KEY_ID: (v) => /^[0-9a-f]{32}$/.test(v),
	STREAM_KEY_JWK: (v, keys) => /^[A-Za-z0-9+/=_-]+$/.test(v) && keyIdIn(v) === keys.STREAM_KEY_ID,
	STREAM_API_TOKEN: (v) => TOKEN.test(v),
	CF_INSIGHTS_TOKEN: (v) => TOKEN.test(v),
	R2_ACCESS_KEY_ID: (v) => /^[0-9a-f]{32}$/.test(v),
	R2_SECRET_ACCESS_KEY: (v) => /^[0-9a-f]{64}$/.test(v),
	TURNSTILE_SECRET: (v) => /^0x[A-Za-z0-9_-]{20,}$/.test(v),
};
/** The names whose value can't be right: cut short, a space or line end copied too, or a signing key that isn't its id's. */
export const badShapes = (keys) => Object.keys(SHAPES).filter((name) => !SHAPES[name](keys[name] ?? "", keys));

/** The Cloudflare API call that puts a Worker's keys on at once, all in one new version, without a deploy of the code. */
export function pushCall(accountId, worker, keys) {
	const secrets = Object.fromEntries(Object.entries(keys).map(([name, text]) => [name, { type: "secret_text", text }]));
	return { what: `${Object.keys(keys).length} keys on ${worker}`, method: "PATCH", path: `/accounts/${accountId}/workers/scripts/${worker}/secrets-bulk`,
		contentType: "application/merge-patch+json", body: { secrets } };
}

/** The call that makes a Worker that isn't there yet, with its keys and no site: a new club's live one, which the first
 * release then deploys over (a deploy sends no keys, and keeps these). */
export function firstWorkerCall(accountId, worker, keys) {
	const body = new FormData();
	const bindings = Object.entries(keys).map(([name, text]) => ({ type: "secret_text", name, text }));
	body.set("metadata", new Blob([JSON.stringify({ main_module: "index.js", compatibility_date: "2026-01-01", bindings })], { type: "application/json" }));
	body.set("index.js", new Blob(['export default { fetch: () => new Response("Not set up yet.", { status: 503 }) };\n'], { type: "application/javascript+module" }), "index.js");
	return { what: `${worker}, made with its ${bindings.length} keys and nothing else yet`, method: "PUT", path: `/accounts/${accountId}/workers/scripts/${worker}`, body };
}

// An id says which key it is: it opens nothing without its secret.
const IDS = new Set(["STREAM_KEY_ID", "R2_ACCESS_KEY_ID"]);
/** Where any of the keys' values is in the files: file, line and the key's name. `read`: a file's bytes. */
export function valuesFound(sets, files, read) {
	const values = sets.flatMap((keys) => Object.entries(keys)).filter(([name, value]) => !IDS.has(name) && value.length >= 16);
	const found = new Set();
	for (const file of files) {
		const bytes = read(file);
		const text = textOf(bytes) ?? bytes.toString("latin1").replace(/\0/g, ""); // UTF-16 with no mark too
		text.split("\n").forEach((line, i) => { for (const [name, value] of values) if (line.includes(value)) found.add(`${file}:${i + 1}: ${name}`); });
	}
	return [...found];
}
