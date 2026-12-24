// What counts as a secret, for scripts/secret-scan.mjs (npm run check, and the git hooks in .githooks/). Keys live only
// in Worker secrets and, on the owner's computer, git-ignored (docs/runbooks/keys.md); nothing here may ever be committed or pushed. It says
// what kind of secret it found and where, never the value. Only the admin marks a line checked by hand (ALLOW).

export const ALLOW = /secret-scan:\s*allow/;

// Files that hold keys, by name: keys files under any name, local variables, Terraform's state, saved plans and
// variables, and private keys. Anything in a .secrets/ folder too.
const FILES = [
	/(^|\/)\.secrets\//,
	/(^|\/)\.secrets\.[^/]*$/,
	/(^|\/)\.?secrets?([./_-][^/]*)?\.json$/,
	/(^|\/)[^/]*[._-]secrets?\.json$/,
	/(^|\/)\.?dev\.vars(?!\.example$)[^/]*$/,
	/(^|\/)\.env(?!\.example$)[^/]*$/,
	/\.tfstate(\.[^/]*)?$/,
	/\.tfvars(\.json)?$/,
	/\.tfplan$/,
	/\.(pem|key|p12|pfx)$/,
	/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
	/(^|\/)\.npmrc$/,
];
const EXAMPLE = /(^|\/)\.secrets\.example\.json$/;
// The keys' list Varlock reads: names and references, so it may be committed, but only while every line is one (below).
const KEYS_LIST = "infra/keys/.env.schema";
/** Why a file must never be committed, or false. */
export const forbiddenFile = (path) =>
	(path !== KEYS_LIST && FILES.some((re) => re.test(path)) && !(EXAMPLE.test(path) && !FILES[0].test(path)) ? "a file that holds keys (keep it git-ignored)" : false);

// Keys with a shape of their own, wherever they are.
const SHAPED = [
	["a Cloudflare token", /\bcf[a-z]{2}_[A-Za-z0-9]{40,}/],
	["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
	["a GitHub fine-grained token", /\bgithub_pat_[A-Za-z0-9_]{40,}/],
	["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	// "d": "…", \"d\":\"…\" (inside a JSON string), d: '…' (code)
	["a private JWK", /\\?"?\bd\\?"?\s*:\s*\\?["'][A-Za-z0-9_-]{40,}/],
	["an AWS-style key id", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
	["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
	["an OpenAI-style key", /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/],
	["a key in a command", /--(api-(token|key)|text)[ =]+["']?[A-Za-z0-9_-]{30,}/],
	["a password in a link", /:\/\/[^/\s:@]+:(?![$<{])[^@\s/]{12,}@/],
	["a token in a link", /https?:\/\/[^\s"'`]*?\/(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{40}(?=[/?#\s"'`)]|$)/],
	["a Cloudflare global API key", /\bX-Auth-Key\b["']?\s*[:=,]\s*["']?[0-9a-f]{37}\b/i],
	// An older Cloudflare token, or any like it: exactly 40 URL-safe characters, with capitals, small letters and digits.
	["a 40-character token", /(?<![A-Za-z0-9_+/=.-])(?=[A-Za-z0-9_-]{40}(?![A-Za-z0-9_+/=.-]))(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{40}/],
	["a bearer token", /\bBearer\s+[A-Za-z0-9_.-]{30,}(?![A-Za-z0-9_.}-])/],
];
// The same with letters alone: one with at least 10 capitals and 10 small letters isn't a word run.
const LETTERS40 = /(?<![A-Za-z0-9_+/=.-])[A-Za-z_-]{40}(?![A-Za-z0-9_+/=.-])/g;
const letters40 = (line) => [...line.matchAll(LETTERS40)]
	.some(([run]) => (run.match(/[A-Z]/g) ?? []).length >= 10 && (run.match(/[a-z]/g) ?? []).length >= 10);
// A value given to something named as a secret: a token, secret, password, key, credential, auth or plain value.
const NAMED = /\b([A-Za-z0-9_-]*(?:token|secret|passw(?:or)?d|passphrase|(?<![a-z])pass(?![a-z])|api[_-]?key|apikey|private[_-]?key|access[_-]?key|signing[_-]?key|auth[_-]?key|credential|jwk|plaintext|value|auth(?!or))[A-Za-z0-9_-]*)["']?\s*[:=]\s*(["'`]?)([^\s"'`,;)}]{16,})/gi;
// What isn't a secret however it's named: references, placeholders, links, paths and ids.
const NOT_A_VALUE = /^(?:\$\{|<|REPLACE_WITH|your[-_]|example|xxx+|\*+$|process\.env|env\.|config\.|deps\.|bindings\.|await |new |true$|false$|null$|undefined$|\/|\.{1,2}\/|~\/|[a-z][a-z0-9+.-]*:\/\/|\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH = /^[\w.-]+(\/[\w.-]+)*\/[\w.-]*\.[a-z]{1,5}$/;
// Not keys either: a variable's name (R2_ACCESS_KEY_ID), plain words joined up (staging-r2-secret-key), and Cloudflare's
// published Turnstile test keys (1x000…AA).
const NAME_OR_WORDS = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[a-z]+(?:[-_][a-z0-9]+)+|[123]x0{20,}A{2})$/;
// Code, when not in quotes: a property path (indexes too), a call, an arrow, or a name of letters alone. A name with digits in it
// could be a key, so it's checked.
const CODE_LIKE = /^[A-Za-z_$][\w$]*(\[[^\]]*\])?(\.[\w$]+(\[[^\]]*\])?)+|\(|=>|^[A-Za-z_$][a-zA-Z_$]*$/;
// Hashes and checksums: long hex that's a fingerprint, not a key.
const HASH_LINE = /sha(1|256|384|512)|hash|checksum|integrity|digest|fingerprint|"zh:|"h1:|\.tar\.gz"|\.zip"/i;
const HEX64 = /(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])/;
// An Access application's audience tag (64 hex): public, in every token it signs.
const AUD_LINE = /aud(ience)?\b/i;

/** A base64 run that decodes to JSON with a private "d" in it: a JWK, encoded. */
const base64Jwk = (line) => [...line.matchAll(/eyJ[A-Za-z0-9+/_-]{37,}/g)]
	.some(([run]) => /"d"\s*:/.test(Buffer.from(run, "base64").toString("latin1")));

// The keys' list may hold only comments, names with nothing after them, and names with a call to a Varlock plugin (its
// reference in quotes), with nothing long enough to be a key: an item's UUID is fine.
const KEYS_LIST_LINE = /^\s*$|^#|^[A-Z][A-Z0-9_]*=$|^[A-Z][A-Z0-9_]*=[A-Za-z]\w*\([^()]*\)$/;
const LONG_RUN = /(?=[\w+=-]*\d)[\w+=-]{20,}/;
const UUIDS = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/** A line of the keys' list that isn't one of those: a value could be in it. The line's own name may be in its reference. */
export function keysListProblem(file, line) {
	if (file !== KEYS_LIST) return false;
	const name = /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
	return !KEYS_LIST_LINE.test(line) || LONG_RUN.test((name ? line.replaceAll(name, "") : line).replace(UUIDS, ""));
}

/** Each kind of secret on the line, as words (never the value), or none. The admin's marker lets a finding through. */
export function secretsIn(line) {
	return ALLOW.test(line) ? [] : findings(line);
}
/** Whether the line's allow marker lets something through: it would be flagged without it. */
export const allowHonoured = (line) => ALLOW.test(line) && findings(line.replace(ALLOW_ALL, "")).length > 0;
const ALLOW_ALL = new RegExp(ALLOW.source, "g");

function findings(line) {
	const found = SHAPED.filter(([, re]) => re.test(line)).map(([what]) => what);
	if (letters40(line)) found.push("a 40-letter token");
	if (base64Jwk(line)) found.push("a private JWK");
	if (HEX64.test(line) && !HASH_LINE.test(line) && !AUD_LINE.test(line)) found.push("a 64-hex key");
	for (const m of line.matchAll(NAMED)) {
		const [, name, quote, value] = m;
		if (NOT_A_VALUE.test(value) || UUID.test(value) || PATH.test(value) || NAME_OR_WORDS.test(value)) continue;
		if (!quote && CODE_LIKE.test(value) && !value.startsWith("eyJ")) continue; // a JWT has dots but isn't code
		// A value with letters and digits, or all hex, at least 16 long: a real key, not a word.
		const mixed = /[A-Za-z]/.test(value) && /\d/.test(value);
		if (!mixed && !/^[0-9a-f]{16,}$/i.test(value)) continue;
		if (/^[0-9a-f]+$/i.test(value) && HASH_LINE.test(name)) continue;
		// A plain value or plaintext is a key only when it's long and key-like; 64 hex is caught above.
		if (/(value|plaintext)$/i.test(name) && (/^[0-9a-f]+$/i.test(value) || !/^[A-Za-z0-9_+/=-]{24,}$/.test(value))) continue;
		found.push(`a value for ${name}`);
	}
	return [...new Set(found)];
}

/** A file's text: UTF-16 by its byte order mark, UTF-8 when it has no NUL byte, or null when it's binary. */
export function textOf(bytes) {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString("utf16le");
	return bytes.includes(0) ? null : bytes.toString("utf8");
}

/** A file name as git writes it in a diff header: "b/…" in C-style quotes when it has unusual characters. */
const unquote = (name) => {
	if (!name.startsWith('"')) return name;
	const bytes = [];
	const body = name.slice(1, -1);
	for (let i = 0; i < body.length; i++) {
		if (body[i] !== "\\") { bytes.push(...Buffer.from(body[i])); continue; }
		const next = body[++i];
		if (/[0-7]/.test(next)) { bytes.push(parseInt(body.slice(i, i + 3), 8)); i += 2; }
		else bytes.push(({ t: 9, n: 10, r: 13, a: 7, b: 8, f: 12, v: 11 })[next] ?? next.charCodeAt(0));
	}
	return Buffer.from(bytes).toString("utf8");
};

/** The lines a unified diff adds, with their files and line numbers. Headers are only read before a file's first hunk. */
export function addedLines(diff) {
	const lines = [];
	let file = "", header = false, afterMinus = false, at = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("diff --git ") || line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) header = true;
		else if (header && line.startsWith("+++ ") && afterMinus) file = unquote(line.slice(4)).replace(/^b\//, "");
		else if (line.startsWith("@@")) { header = false; at = Number(/\+(\d+)/.exec(line)?.[1] ?? 0); }
		else if (!header && line.startsWith("+")) lines.push({ file, line: at++, text: line.slice(1) });
		else if (!header && line.startsWith(" ")) at++;
		afterMinus = header && line.startsWith("--- ");
	}
	return lines;
}
