import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain Node script, tested here on its own.
import { badShapes, encryptedFile, firstWorkerCall, fromVarlock, KEYS_SCHEMA, loadKeys, parseKeysArgs, plainFile, pushCall, valuesFound } from "../../scripts/keys-steps.mjs";
// @ts-expect-error: a plain Node script, tested here on its own.
import { encryptKeys } from "../../scripts/keys-encrypt.mjs";
// @ts-expect-error: a plain Node script, tested here on its own.
import { declaredSecrets } from "../../scripts/worker-secrets.mjs";

const CONFIG = readFileSync("cloudflare.config.ts", "utf8");
const SCHEMA = readFileSync(KEYS_SCHEMA, "utf8");
const hex = (n: number, seed = "0a9f3e71") => seed.repeat(8).slice(0, n);
const jwk = (kid: string) => Buffer.from(JSON.stringify({ kty: "RSA", kid, n: "n", e: "AQAB", ["d"]: "x" })).toString("base64");
const LIVE: Record<string, string> = {
	STREAM_KEY_ID: hex(32), STREAM_KEY_JWK: jwk(hex(32)), STREAM_API_TOKEN: "t".repeat(40), CF_INSIGHTS_TOKEN: "i".repeat(40),
	R2_ACCESS_KEY_ID: hex(32), R2_SECRET_ACCESS_KEY: hex(64), TURNSTILE_SECRET: `0x${"T".repeat(33)}`,
};
const OWN = { R2_ACCESS_KEY_ID: hex(32, "1b2c3d4e"), R2_SECRET_ACCESS_KEY: hex(64, "1b2c3d4e"), TURNSTILE_SECRET: `0x${"S".repeat(33)}` };

describe("the keys' list (infra/keys/.env.schema)", () => {
	it("names exactly the config's secrets, with no values, and needs no password manager", () => {
		const lines = SCHEMA.split("\n").filter((l) => /^\w+=/.test(l) && l !== "KEYS_FOR=");
		expect(lines.map((l) => l.slice(0, -1)).sort()).toEqual(declaredSecrets(CONFIG).sort());
		expect(lines.every((l) => l.endsWith("="))).toBe(true);
		expect(SCHEMA).not.toMatch(/@plugin\(/);
		expect(Object.keys(JSON.parse(readFileSync("package.json", "utf8")).devDependencies).filter((d) => d.startsWith("@varlock/"))).toEqual([]);
	});
});

// Varlock for real, in a folder and a home of its own.
describe("reading and encrypting the keys", () => {
	const root = mkdtempSync(join(tmpdir(), "courtside-keys-test-"));
	const dir = join(root, "site");
	const env = { PATH: process.env.PATH, HOME: join(root, "home"), STREAM_API_TOKEN: "from-the-shell" };
	const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
	const plain = (target: string, keys: unknown) => write(plainFile(target), JSON.stringify(keys));
	beforeAll(() => mkdirSync(join(root, "home")));
	beforeEach(() => {
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(join(dir, "infra/keys"), { recursive: true });
		cpSync(KEYS_SCHEMA, join(dir, KEYS_SCHEMA));
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	it("reads the plain files until they're encrypted: staging's own R2 key and Turnstile secret, the live site's for the rest", () => {
		plain("production", LIVE);
		plain("staging", OWN);
		expect(loadKeys("production", CONFIG, env, dir)).toEqual(LIVE);
		expect(loadKeys("staging", CONFIG, env, dir)).toEqual({ ...LIVE, ...OWN });
		expect(() => loadKeys("staging", CONFIG, env, join(dir, "infra"))).toThrow();
	});
	it("encrypts them so no value is in the file, and reads the same back with the plain files gone, never a shell's value", () => {
		plain("production", LIVE);
		plain("staging", { ...OWN, STREAM_API_TOKEN: "not staging's to have" });
		expect(encryptKeys("production", CONFIG, env, dir).names.sort()).toEqual(declaredSecrets(CONFIG).sort());
		expect(encryptKeys("staging", CONFIG, env, dir).names.sort()).toEqual(Object.keys(OWN).sort());
		for (const target of ["production", "staging"]) {
			const file = join(dir, encryptedFile(target));
			for (const value of [...Object.values(LIVE), ...Object.values(OWN)]) expect(readFileSync(file, "utf8")).not.toContain(value);
			expect(statSync(file).mode & 0o777).toBe(0o600);
			rmSync(join(dir, plainFile(target)));
		}
		expect(loadKeys("production", CONFIG, env, dir)).toEqual(LIVE);
		expect(loadKeys("staging", CONFIG, env, dir)).toEqual({ ...LIVE, ...OWN });
	}, 60_000);
	it("a changed key replaces its old one and leaves the others", () => {
		plain("staging", OWN);
		encryptKeys("staging", CONFIG, env, dir);
		plain("staging", { TURNSTILE_SECRET: `0x${"N".repeat(33)}` });
		plain("production", LIVE);
		expect(() => loadKeys("staging", CONFIG, env, dir)).toThrow(/has another TURNSTILE_SECRET: npm run secrets:encrypt -- staging/); // never the old one passed off as the newest
		expect(encryptKeys("staging", CONFIG, env, dir)).toMatchObject({ names: ["TURNSTILE_SECRET"], missing: [] });
		expect(loadKeys("staging", CONFIG, env, dir)).toEqual({ ...LIVE, ...OWN, TURNSTILE_SECRET: `0x${"N".repeat(33)}` });
		expect(readdirSync(join(dir, "infra/keys")).sort()).toEqual([".env.schema", ".env.staging.local"]);
	}, 60_000);
	it("changes the file a link points to, not the link, and says which keys a site still needs", () => {
		plain("staging", { TURNSTILE_SECRET: OWN.TURNSTILE_SECRET });
		const real = join(root, "kept.local"), link = join(dir, encryptedFile("staging"));
		writeFileSync(real, "");
		symlinkSync(real, link);
		expect(encryptKeys("staging", CONFIG, env, dir).missing.sort()).toEqual(["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(real, "utf8")).toMatch(/^TURNSTILE_SECRET=varlock\(/);
	}, 60_000);
	it("leaves the old file as it was when a value doesn't read back the same", () => {
		plain("staging", OWN);
		encryptKeys("staging", CONFIG, env, dir);
		const before = readFileSync(join(dir, encryptedFile("staging")), "utf8");
		plain("staging", { TURNSTILE_SECRET: `0x${"N".repeat(33)}` });
		write(KEYS_SCHEMA, SCHEMA.replace("@currentEnv=$KEYS_FOR", "")); // Varlock no longer finds the file
		expect(() => encryptKeys("staging", CONFIG, env, dir)).toThrow(/nothing was changed|couldn't read/);
		expect(readFileSync(join(dir, encryptedFile("staging")), "utf8")).toBe(before);
	}, 60_000);
	it("uses a password manager once the list says where it has them", () => {
		expect(fromVarlock("production", dir)).toBe(false);
		write(KEYS_SCHEMA, SCHEMA.replace("STREAM_API_TOKEN=", 'STREAM_API_TOKEN=op("op://Club/${KEYS_FOR}/STREAM_API_TOKEN")'));
		expect(fromVarlock("production", dir)).toBe(true);
		write(encryptedFile("production"), "");
		expect(() => fromVarlock("production", dir)).toThrow(/would be read instead: move it out/);
	});
	it("names what's missing, and never quotes a file that isn't valid JSON", () => {
		expect(() => loadKeys("production", CONFIG, env, dir)).toThrow(/no keys for production.*keys.md/);
		plain("production", { ...LIVE, TURNSTILE_SECRET: "" });
		expect(() => loadKeys("production", CONFIG, env, dir)).toThrow(/production has no TURNSTILE_SECRET/);
		write(plainFile("production"), '{"A": FAKEVALUE1"}');
		write(plainFile("staging"), "null");
		expect(() => loadKeys("staging", CONFIG, env, dir)).toThrow(/isn't a list of names and values/);
		let message = "";
		try { loadKeys("production", CONFIG, env, dir); } catch (e) { message = String(e); }
		expect(message).toContain("isn't valid JSON");
		expect(message).not.toContain("FAKE");
	});
});

describe("npm run secrets:encrypt, secrets:push and secrets:values", () => {
	it("take a site and, to push, a dry run, and nothing else", () => {
		expect(parseKeysArgs(["push", "staging", "--dry-run"])).toEqual({ command: "push", target: "staging", dryRun: true });
		expect(parseKeysArgs(["encrypt", "production"])).toEqual({ command: "encrypt", target: "production", dryRun: false });
		expect(parseKeysArgs(["values"])).toEqual({ command: "values" });
		for (const bad of [[], ["push"], ["push", "live"], ["push", "staging", "--dry"], ["encrypt", "staging", "--dry-run"], ["values", "x"]]) expect(parseKeysArgs(bad)).toHaveProperty("error");
	});
	it("names a key that can't be right, so a slip in copying never reaches a site", () => {
		expect(badShapes(LIVE)).toEqual([]);
		expect(badShapes({ ...LIVE, R2_SECRET_ACCESS_KEY: `${hex(64)}\n`, STREAM_API_TOKEN: "Bearer token" })).toEqual(["STREAM_API_TOKEN", "R2_SECRET_ACCESS_KEY"]);
		expect(badShapes({ ...LIVE, STREAM_KEY_JWK: jwk("another") })).toEqual(["STREAM_KEY_JWK"]); // not that id's key
		expect(badShapes({})).toHaveLength(7);
	});
	it("sends every key to that site's own Worker in one request", () => {
		const call = pushCall("acct", "courtside", LIVE);
		expect([call.method, call.path, call.what]).toEqual(["PATCH", "/accounts/acct/workers/scripts/courtside/secrets-bulk", "7 keys on courtside"]);
		expect(call.body.secrets.TURNSTILE_SECRET).toEqual({ type: "secret_text", text: LIVE.TURNSTILE_SECRET });
	});
	it("makes a new club's live Worker with its keys and no site, for the first release to deploy over", async () => {
		const call = firstWorkerCall("acct", "courtside", LIVE);
		expect([call.method, call.path]).toEqual(["PUT", "/accounts/acct/workers/scripts/courtside"]);
		const metadata = JSON.parse(await (call.body.get("metadata") as Blob).text());
		expect(metadata.main_module).toBe("index.js");
		expect(metadata.bindings).toContainEqual({ type: "secret_text", name: "TURNSTILE_SECRET", text: LIVE.TURNSTILE_SECRET });
		expect(metadata.bindings).toHaveLength(7);
		expect(await (call.body.get("index.js") as Blob).text()).toContain("status: 503");
		expect(call.what).not.toContain(LIVE.TURNSTILE_SECRET);
	});
	it("finds a key's value in a file by line and name, never showing it, and passes over the key ids", () => {
		const read = (file: string) => Buffer.from(file === "a.md" ? `one\nkey ${LIVE.STREAM_API_TOKEN}\n${LIVE.STREAM_KEY_ID}` : "nothing");
		expect(valuesFound([LIVE], ["a.md", "b.md"], read)).toEqual(["a.md:2: STREAM_API_TOKEN"]);
	});
});
