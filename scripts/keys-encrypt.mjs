// npm run secrets:encrypt's work (scripts/keys.mjs): a plain keys file's values, each encrypted by Varlock for this computer
// alone, into infra/keys/.env.<target>.local (git-ignored). Tested in tests/scripts/keys.test.ts.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encryptedFile, ownNames, readPlain, readVarlock, varlock } from "./keys-steps.mjs";
import { declaredSecrets } from "./worker-secrets.mjs";

const LINE = /^(\w+)=(varlock\("local:[^"]+"\))$/;

/**
 * Encrypts what the plain file has, beside any key encrypted before, and reads every one back before the new file takes the
 * old one's place. The names it encrypted, and what holds the key that opens them (Varlock's words, "linux-tpm" say).
 */
export function encryptKeys(target, config, env, dir = ".") {
	const declared = declaredSecrets(config);
	const plain = readPlain(target, dir);
	const names = ownNames(target, declared).filter((name) => typeof plain[name] === "string" && plain[name]);
	if (!names.length) throw new Error(`${target}'s plain file has none of the site's keys in it`);
	const file = join(dir, encryptedFile(target)), before = `${file}.before`;
	const lines = new Map((existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").map((l) => LINE.exec(l)).filter(Boolean).map(([, name, value]) => [name, value]));
	let held = "";
	for (const name of names) {
		const run = varlock(["encrypt"], { env, names: declared, dir, input: plain[name] });
		const value = /varlock\("local:[^"]+"\)/.exec(run.stdout)?.[0];
		if (run.status !== 0 || !value) throw new Error(`Varlock couldn't encrypt ${name}`);
		held = /Using ([\w-]+) backend/.exec(run.stderr)?.[1] ?? held;
		lines.set(name, value);
	}
	if (existsSync(file)) renameSync(file, before);
	try {
		writeFileSync(file, `${[...lines].map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
		const back = readVarlock(target, declared, env, dir);
		const wrong = names.filter((name) => back[name] !== plain[name]);
		if (wrong.length) throw new Error(`${wrong.join(", ")} didn't read back the same, so nothing was changed`);
	} catch (e) {
		rmSync(file, { force: true });
		if (existsSync(before)) renameSync(before, file);
		throw e;
	}
	rmSync(before, { force: true });
	return { names, held };
}
