// npm run secrets:encrypt's work (scripts/keys.mjs): a plain keys file's values, each encrypted by Varlock for this computer
// alone, into infra/keys/.env.<target>.local (git-ignored). Tested in tests/scripts/keys.test.ts.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encryptedFile, KEYS_SCHEMA, ownNames, readPlain, readVarlock, varlock } from "./keys-steps.mjs";
import { declaredSecrets } from "./worker-secrets.mjs";

const LINE = /^(\w+)=(varlock\("local:[^"]+"\))$/;

/** Which of `names` Varlock doesn't read back from `text` as the plain file has them, tried in a folder of its own. */
function notTheSame(text, { target, names, declared, plain, env, dir }) {
	const trial = mkdtempSync(join(tmpdir(), "courtside-keys-"));
	try {
		mkdirSync(join(trial, "infra/keys"), { recursive: true });
		copyFileSync(join(dir, KEYS_SCHEMA), join(trial, KEYS_SCHEMA));
		writeFileSync(join(trial, encryptedFile(target)), text, { mode: 0o600 });
		const back = readVarlock(target, declared, env, trial);
		return names.filter((name) => back[name] !== plain[name]);
	} finally {
		rmSync(trial, { recursive: true, force: true });
	}
}

/**
 * Encrypts what the plain file has, beside any key encrypted before, and reads each back before the new file takes the old
 * one's place in one step, so stopping it part way loses nothing. The names it encrypted, those the site still has none
 * of, and what holds the key that opens them (Varlock's words, "linux-tpm" say).
 */
export function encryptKeys(target, config, env, dir = ".") {
	const declared = declaredSecrets(config), own = ownNames(target, declared);
	const plain = readPlain(target, dir);
	const names = own.filter((name) => typeof plain[name] === "string" && plain[name]);
	if (!names.length) throw new Error(`${target}'s plain file has none of the site's keys in it`);
	const at = join(dir, encryptedFile(target)), file = existsSync(at) ? realpathSync(at) : at;
	const lines = new Map((existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").map((l) => LINE.exec(l)).filter(Boolean).map(([, name, value]) => [name, value]));
	let held = "";
	for (const name of names) {
		const run = varlock(["encrypt"], { env, names: declared, dir, input: plain[name] });
		const value = /varlock\("local:[^"]+"\)/.exec(run.stdout)?.[0];
		if (run.status !== 0 || !value) throw new Error(`Varlock couldn't encrypt ${name}`);
		held = /Using ([\w-]+) backend/.exec(run.stderr)?.[1] ?? held;
		lines.set(name, value);
	}
	const text = `${[...lines].map(([name, value]) => `${name}=${value}`).join("\n")}\n`;
	const wrong = notTheSame(text, { target, names, declared, plain, env, dir });
	if (wrong.length) throw new Error(`${wrong.join(", ")} didn't read back the same, so nothing was changed`);
	writeFileSync(`${file}.new`, text, { mode: 0o600 });
	renameSync(`${file}.new`, file);
	return { names, missing: own.filter((name) => !lines.has(name)), held };
}
