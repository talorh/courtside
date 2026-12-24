// The secret guard: no key, token or secret file is committed or pushed (rules in scripts/secret-rules.mjs, git's side
// in scripts/secret-git.mjs).
//   node scripts/secret-scan.mjs                 every tracked file (npm run check, so Workers Builds too)
//   node scripts/secret-scan.mjs --staged        what's about to be committed (.githooks/pre-commit)
//   node scripts/secret-scan.mjs --message <f>   the commit message being written (.githooks/commit-msg)
//   node scripts/secret-scan.mjs --push          every commit about to be pushed, refs on stdin (.githooks/pre-push)
// It names the file, the line and the kind of secret, never the value.
import { readFileSync } from "node:fs";
import { scanMessage, scanPush, scanStaged, scanTracked } from "./secret-git.mjs";

const REFUSAL = "Stopped: that looks like a key, token or secret file. Keys live only in Worker secrets and,"
	+ " on the owner's computer, git-ignored (docs/runbooks/keys.md). Take it out (git rm --cached for a file). If it was ever pushed, tell the admin"
	+ " straight away: the key is rotated first, as deleting it from git doesn't make it safe. If you think it isn't a"
	+ " secret, ask the admin: never add `secret-scan: allow` or set SECRET_SCAN_ALLOW yourself, and never edit scripts/secret-rules.mjs to get past"
	+ " a finding. Never skip this with --no-verify.";

const [mode = "--all", file] = process.argv.slice(2);
let found;
try {
	if (mode === "--staged") found = scanStaged({ allowMarker: process.env.SECRET_SCAN_ALLOW === "1" });
	else if (mode === "--push") found = scanPush(readFileSync(0, "utf8"));
	else if (mode === "--message") found = { problems: scanMessage(readFileSync(file, "utf8"), "", { scissors: true }), notices: [] };
	else if (mode === "--all") found = scanTracked();
	else throw new Error(`no such mode: ${mode}`);
} catch (err) {
	console.error(`secret-scan: ${err.message}`);
	process.exit(1);
}

for (const n of found.notices) console.error(`secret-scan: notice: ${n}`);
if (found.problems.length) {
	for (const p of found.problems) console.error(`SECRET ${p}`);
	console.error(`\n${REFUSAL}`);
	process.exit(1);
}
console.log(`secret-scan: clean (${mode.replace(/^--/, "")})`);
