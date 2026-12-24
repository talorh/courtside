import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain Node script, tested here on its own.
import { addedLines, allowHonoured, forbiddenFile, keysListProblem, secretsIn } from "../../scripts/secret-rules.mjs";

// The secret guard (scripts/secret-rules.mjs, run by scripts/secret-scan.mjs from npm run check and the git hooks):
// no key, token or secret file is ever committed or pushed. Every fake key here is built at run time, so this file has
// none of its own for the scan to find.
const fake = (...parts: string[]) => parts.join("");
const long = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
// Shaped like the real ones: a Cloudflare token of today (cf, two letters, _), an older 40-character one (a letter
// first, digits in it, no dash), an R2 secret (64 hex, a letter first) and a private JWK in base64.
const cfToken = () => fake("cf", "ut_", long("aB3dE9xYz7", 48));
const oldToken = () => fake("k", long("aB3dE9xY", 38), "7");
const hex64 = () => fake("c", long("0a9f3e", 63));
const jwk = (d = long("aZ09-_", 60)) => ({ kty: "RSA", [fake("d")]: d, n: long("Nq7", 80), e: "AQAB" });
const jwkBase64 = () => Buffer.from(JSON.stringify(jwk())).toString("base64");

describe("files that must never be committed", () => {
	it("the keys files, local variables, Terraform state and variables, and private keys", () => {
		for (const path of [".secrets.production.json", ".secrets.staging.json", ".dev.vars", ".dev.vars.staging", ".env", ".env.local",
			"infra/terraform/terraform.tfstate", "infra/terraform/terraform.tfstate.backup", "infra/terraform/courtside.auto.tfvars.json",
			"infra/terraform/prod.tfvars", "certs/site.pem", "keys/stream.key", "id_rsa", "id_ed25519", ".npmrc"]) {
			expect(forbiddenFile(path), path).toBeTruthy();
		}
	});
	it("Terraform's saved plan, which holds the same secrets as its state", () => {
		for (const path of ["infra/terraform/courtside.tfplan", "infra/terraform/other.tfplan"]) expect(forbiddenFile(path), path).toBeTruthy();
		expect(forbiddenFile("docs/runbooks/terraform.md")).toBe(false);
	});
	it("keys files under any other name or folder", () => {
		for (const path of ["secrets.production.json", "production.secrets.json", "config/.secrets.production.json", "backup/secrets-prod.json",
			"secret.json", ".secrets.production.json.bak", ".secrets.example.json.real", ".secrets/production.json", ".secrets/notes.txt",
			"old/.secrets/.secrets.example.json", "dev.vars", "config/dev.vars.production"]) {
			expect(forbiddenFile(path), path).toBeTruthy();
		}
	});
	it("their examples, and ordinary files with similar names, are fine", () => {
		for (const path of [".dev.vars.example", ".env.example", ".secrets.example.json", "src/auth/session.ts", "docs/runbooks/keys.md",
			"infra/terraform/variables.tf", "infra/terraform/.terraform.lock.hcl", "src/platform/stream-tokens.ts", "public/key-art.png",
			"scripts/secret-rules.mjs", "docs/secrets.md", "src/features/secrets-page.json.ts"]) {
			expect(forbiddenFile(path), path).toBe(false);
		}
	});
});

describe("the keys' list Varlock reads (infra/keys/.env.schema)", () => {
	const LIST = "infra/keys/.env.schema";
	it("is the one .env file that may be committed", () => {
		expect(forbiddenFile(LIST)).toBe(false);
		for (const path of [".env.schema", "infra/keys/.env", "infra/keys/.env.production.local", "infra/keys/.env.schema.local", `x/${LIST}`]) expect(forbiddenFile(path), path).toBeTruthy();
	});
	it("holds only comments, names, and where a password manager has each", () => {
		for (const line of ["", "# a note", "KEYS_FOR=", "STREAM_API_TOKEN=", 'STREAM_API_TOKEN=op("op://Club/${KEYS_FOR}/STREAM_API_TOKEN")',
			'R2_SECRET_ACCESS_KEY=op("op://Club/production/R2_SECRET_ACCESS_KEY")', 'X_A=bitwarden("0a1b2c3d-0a1b-4c3d-8e9f-0a1b2c3d4e5f")']) expect(keysListProblem(LIST, line), line).toBe(false);
		for (const line of ["STREAM_API_TOKEN=abc", "KEYS_FOR=x", `X_A=op("${long("Ab9_x", 40)}")`, `# old: ${long("Ab9_x", 40)}`, 'X_A=op("op://Club/x") abc',
			`X_A=varlock("local:${long("Ab9", 60)}")`]) expect(keysListProblem(LIST, line), line).toBe(true);
		expect(readFileSync(LIST, "utf8").split("\n").filter((line) => keysListProblem(LIST, line))).toEqual([]);
		expect(keysListProblem("README.md", "STREAM_API_TOKEN=abc")).toBe(false); // any other file has the rules below
	});
});

describe("secrets in what's written", () => {
	it("finds each kind of key", () => {
		const cases: Array<[string, string]> = [
			["a GitHub token", `const t = "${fake("gh", "p_")}${long("aB3", 36)}";`],
			["a GitHub fine-grained token", `${fake("github", "_pat_")}${long("aB3_", 60)}`],
			["a private key", `${fake("-----BEGIN ", "PRIVATE KEY-----")}`],
			["a private JWK", `{"kty":"EC","${fake("d")}":"${long("aZ09-_", 43)}","crv":"P-256"}`],
			["an AWS-style key id", `key = ${fake("AK", "IA")}${long("ABC234", 16)}`],
			["a Slack token", `${fake("xo", "xb-")}${long("12345-", 30)}`],
			["an R2 secret (64 hex) by name", `R2_SECRET_ACCESS_KEY="${long("0a9f", 64)}"`],
			["a token by name", `STREAM_API_TOKEN: "${long("Ab9_x-", 40)}",`],
			["an API key by name", `const apiKey = '${long("Qw7Er9", 32)}';`],
			["a password by name", `"password": "${long("Hu7#kP2q", 24)}"`],
			["a Cloudflare token in a cf command", `cf --api-token ${long("Ab9_x-", 40)} d1 list`],
			["a bearer token", `Authorization: Bearer ${long("Ab9_x-", 40)}`],
		];
		for (const [what, line] of cases) expect(secretsIn(line).length, what).toBeGreaterThan(0);
	});
	it("finds a key given without quotes: env files, shell, YAML and log lines", () => {
		const cases = [
			`CLOUDFLARE_API_TOKEN=${oldToken()}`,
			`export X_TOKEN=${oldToken()}`,
			`CLOUDFLARE_API_TOKEN=${oldToken()} npx something deploy`,
			`api_token: ${oldToken()}`,
			`[info] got token=${oldToken()}`,
			`R2_SECRET_ACCESS_KEY=${hex64()}`,
			`aws_secret_access_key = ${hex64()}`,
			`STREAM_KEY_JWK=${jwkBase64()}`,
			`SESSION_TOKEN=${fake("eyJ", long("hbGc9", 20), ".eyJ", long("zdWI7", 30), ".", long("Sf1K", 40))}`, // a JWT: dots, but not code
		];
		for (const line of cases) expect(secretsIn(line).length, line.slice(0, 24)).toBeGreaterThan(0);
	});
	it("finds Cloudflare's tokens of today by their shape, wherever they are", () => {
		for (const line of [cfToken(), `use ${cfToken()} here`, `{"cloudflare": "${cfToken()}"}`, `${fake("cf", "at_")}${long("Zx9", 50)}`]) {
			expect(secretsIn(line), line.slice(0, 8)).toContain("a Cloudflare token");
		}
	});
	it("finds values named auth, signing key or pass", () => {
		for (const line of [`CF_AUTH="${oldToken()}"`, `signingKey: "${oldToken()}"`, `STREAM_SIGNING_KEY=${oldToken()}`, `db_pass = "${oldToken()}"`]) {
			expect(secretsIn(line).length, line.slice(0, 16)).toBeGreaterThan(0);
		}
	});
	it("finds a private JWK however it's written: escaped in JSON, unquoted names, single quotes, or base64", () => {
		const d = long("aZ09-_", 60);
		for (const line of [
			JSON.stringify({ STREAM_KEY: JSON.stringify(jwk(d)) }),
			`{kty:'RSA', ${fake("d")}:'${d}'}`,
			`{ kty: "RSA", ${fake("d")}: "${d}" }`,
			jwkBase64(),
			`  "STREAM_KEY_JWK": "${jwkBase64()}",`,
			Buffer.from(JSON.stringify(jwk(d))).toString("base64url"),
		]) {
			expect(secretsIn(line).length, line.slice(0, 20)).toBeGreaterThan(0);
		}
	});
	it("finds a bare 64-hex value, as an R2 secret is, unless the line is about a hash", () => {
		expect(secretsIn(hex64()).length).toBeGreaterThan(0);
		expect(secretsIn(`"${hex64()}",`).length).toBeGreaterThan(0);
		expect(secretsIn(`{"R2_SECRET_ACCESS_KEY":"${hex64()}","note":"rotate after the hash change"}`).length).toBeGreaterThan(0);
		expect(secretsIn(`const digest = "${hex64()}";`)).toEqual([]);
		expect(secretsIn(`accessAud: "${hex64()}",`)).toEqual([]); // an Access audience tag, public
		expect(secretsIn(`ACCESS_AUD: bindings.text("${hex64()}"),`)).toEqual([]);
		expect(secretsIn(`"${long("e81f", 32)}",`)).toEqual([]); // a 32-hex id
		expect(secretsIn(long("0a9f", 70))).toEqual([]); // not exactly 64
	});
	it("leaves ids, hashes, placeholders and code alone", () => {
		const fine = [
			`accountId: "${long("e81f", 32)}",`, // an account or database id isn't a secret
			`"computedHash": "${long("0a9f", 64)}"`,
			`sha256 \`${long("0a9f", 64)}\``,
			`"zh:${long("0a9f", 64)}",`,
			`expect(await sha256Hex("abc")).toBe("${long("ba78", 64)}");`,
			`STREAM_API_TOKEN: bindings.secret(),`,
			`apiToken: config.apiToken,`,
			`const token = await signToken(deps, uid);`,
			`"password": "REPLACE_WITH_THE_PASSWORD"`,
			`R2_SECRET_ACCESS_KEY=<the secret from the dashboard>`,
			`headers: { Authorization: \`Bearer \${token}\` }`,
			`api_token = "\${var.token}"`,
			`STREAM_API_TOKEN="your-token-here"`,
			`TURNSTILE_SECRET=1x${long("0", 30)}AA`, // Cloudflare's published Turnstile test key
			`r2AccessKeyId: "R2_ACCESS_KEY_ID",`, // the name of a variable, not its value
			`const STAGING = { R2_SECRET_ACCESS_KEY: "staging-r2-secret-key" };`, // words, not a key
			`const token = makeSessionToken;`,
			`token => tokenFor(user)`,
			`const secret = deps.secrets.streamSigningKey;`,
			`if (passes === 3) return;`,
			`api_token_id: "${fake("3f2504e0", "-4f89-11d3-9a0c-0305e82c3301")}",`, // a UUID
			`TOKEN_URL=https://example.com/oauth/${long("ab12", 24)}`,
			`SECRETS_FILE=../courtside-prod/.secrets.production.json`,
			`secretPath: "/var/lib/courtside/${long("ab12", 20)}",`,
			`"author": "${long("Ab1", 20)}"`.replace("author", "authority"), // auth as part of another word, a word value
		];
		for (const line of fine) expect(secretsIn(line), line).toEqual([]);
	});
	it("finds a 40-character token wherever it is, in a link, a path or an X-Auth-Key header", () => {
		const t = oldToken();
		for (const line of [`{"cloudflare": "${t}"}`, `{"name": "CLOUDFLARE_API_TOKEN", "value": "${t}"}`, t, `const cfg = \`${t}\`;`,
			`https://x-token:${long("aB3dE9", 24)}@example.com/git/a/b.git`, `https://hooks.example.com/services/${t}`,
			`curl -H "X-Auth-Key: ${long("0a9f3e", 37)}"`, `X-Auth-Key=${long("0a9f3e", 37)}`]) {
			expect(secretsIn(line).length, line.replace(t, "<T>").slice(0, 30)).toBeGreaterThan(0);
		}
	});
	it("finds a 40-letter token with no digits when it has plenty of capitals and small letters", () => {
		expect(secretsIn(`"${long("QwErTyUiOpAsDfGhJkLzXc", 40)}"`).length).toBeGreaterThan(0);
		expect(secretsIn(`"${long("abcdefghijklmnopqrstuvwxyzABC", 40)}"`)).toEqual([]); // 3 capitals: a word run, not a key
	});
	it("finds a key given with --text, or named plaintext, value, or with dashes in its name", () => {
		for (const line of [`cf workers secrets update X --text ${oldToken()}`, `"plaintext": "${oldToken()}"`,
			`value: "${long("Hu7kP2qZ", 24)}"`, `api-key: ${long("Hu7kP2qZ", 24)}`, `X-Api-Token = "${long("Hu7kP2qZ", 24)}"`]) {
			expect(secretsIn(line).length, line.slice(0, 30)).toBeGreaterThan(0);
		}
	});
	it("leaves a 40-hex commit and long base64 alone", () => {
		expect(secretsIn(`commit ${long("0a9f3e", 40)}`)).toEqual([]);
		expect(secretsIn(`"integrity": "sha512-${long("Qw7Er9+/", 88)}=="`)).toEqual([]);
		expect(secretsIn(`<input name="team" value="${long("ab", 20)}">`)).toEqual([]);
		expect(secretsIn(`{ "id": 3, "value": "${long("e81f", 32)}" }`)).toEqual([]); // a hex id
		expect(secretsIn(`value="rtmps://live.example.com:443/live/"`)).toEqual([]); // a link of any scheme
	});
	it("leaves dates, labels, words that contain pass, and indexed code alone", () => {
		for (const line of [`<input name="date" value="2026-12-14T10:30">`, `value: "2026-12-14T10:30:00Z",`, `value="U14-2026-finals-wk7"`,
			`passedChecks: "12of12checks2026"`, `const bypassKey = sessionStorage[key2].v;`, `const token = rows[0].token_hash;`]) {
			expect(secretsIn(line), line).toEqual([]);
		}
	});
	it("still finds a long value, a pass, a password or a passphrase", () => {
		for (const line of [`value: "${long("Hu7kP2qZ", 24)}"`, `pass = "${long("Hu7kP2qZ", 20)}"`, `passphrase: "${long("Hu7kP2qZ", 20)}"`,
			`DB_PASSWORD=${long("Hu7kP2qZ", 20)}`]) {
			expect(secretsIn(line).length, line.slice(0, 14)).toBeGreaterThan(0);
		}
	});
	it("honours the allow marker only on a line that would otherwise be flagged", () => {
		const marker = fake("secret-scan", ": allow");
		const keyLine = `const sample = "${fake("gh", "p_")}${long("aB3", 36)}"; // ${marker} (a revoked sample)`;
		expect(allowHonoured(keyLine)).toBe(true);
		expect(allowHonoured(`never add \`${marker}\` yourself`)).toBe(false);
		expect(allowHonoured(`const sample = "${fake("gh", "p_")}${long("aB3", 36)}";`)).toBe(false);
	});
	it("a line marked as checked by hand is left alone", () => {
		expect(secretsIn(`const sample = "${fake("gh", "p_")}${long("aB3", 36)}"; // ${fake("secret-scan", ": allow")} (a revoked sample)`)).toEqual([]);
	});
	it("says what it found and where, never the value", () => {
		const value = long("Ab9_x-", 40);
		const found = secretsIn(`STREAM_API_TOKEN: "${value}",`);
		expect(found[0]).toMatch(/token/i);
		expect(found.join(" ")).not.toContain(value);
	});
});

describe("what a diff adds", () => {
	it("only the added lines, with their files and line numbers, so a removed secret doesn't block the commit that removes it", () => {
		const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -1 +1 @@", "-old line", "+new line",
			"diff --git a/y.ts b/y.ts", "--- a/y.ts", "+++ b/y.ts", "@@ -4,0 +5,2 @@", "+another", "+and one more"].join("\n");
		expect(addedLines(diff)).toEqual([{ file: "x.ts", line: 1, text: "new line" }, { file: "y.ts", line: 5, text: "another" },
			{ file: "y.ts", line: 6, text: "and one more" }]);
	});
	it("an added line that starts with ++ is content, not a file header", () => {
		const secretLine = `++ STREAM_API_TOKEN=${oldToken()}`;
		const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -0,0 +1,2 @@", "+first", `+${secretLine}`].join("\n");
		expect(addedLines(diff)).toEqual([{ file: "x.ts", line: 1, text: "first" }, { file: "x.ts", line: 2, text: secretLine }]);
	});
	it("a removed line that starts with -- doesn't turn the next added line into a header", () => {
		const diff = ["diff --git a/q.sql b/q.sql", "--- a/q.sql", "+++ b/q.sql", "@@ -1 +1 @@", "--- a comment", "+++ STREAM_API_TOKEN=x"].join("\n");
		expect(addedLines(diff)).toEqual([{ file: "q.sql", line: 1, text: "++ STREAM_API_TOKEN=x" }]);
	});
	it("reads quoted file names, as git writes ones with unusual characters", () => {
		const diff = ["diff --git \"a/sp\\303\\251cial\\tname\" \"b/sp\\303\\251cial\\tname\"", "--- /dev/null",
			"+++ \"b/sp\\303\\251cial\\tname\"", "@@ -0,0 +1 @@", "+x"].join("\n");
		expect(addedLines(diff)).toEqual([{ file: "spécial\tname", line: 1, text: "x" }]);
	});
});
