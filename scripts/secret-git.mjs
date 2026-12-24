// The secret guard's reading of git (secret-scan.mjs; release-push.mjs runs scanRange). Each scan returns { problems,
// notices }: where a secret is and what kind, never the value.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { addedLines, allowHonoured, forbiddenFile, keysListProblem, secretsIn, textOf } from "./secret-rules.mjs";

// Every byte as text: binary files too, no filters or outside diff programs, a renamed file as a new one.
const DIFF = ["--text", "--no-textconv", "--no-ext-diff", "--no-renames", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "-U0", "--diff-filter=ACMRT"];
const ZERO = /^0+$/;
// git's own scissors in `commit -v`: the line and the two that always follow it. Anything else is kept by git.
const SCISSORS = /^# -+ >8 -+$/;
const SCISSORS_NOTE = ["# Do not modify or remove the line above.", "# Everything below it will be ignored."];
// A binary file's text, as `strings` reads it: runs of 16 or more printable characters.
const PRINTABLE = /[\x20-\x7e\t]{16,}/g;

/** git in `cwd`. A failure says the command and git's reason, never what it printed to stdout. */
export const gitIn = (cwd) => (...args) => {
	try {
		return execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
	} catch (err) {
		throw new Error(`git ${args.join(" ")} failed: ${String(err.message).trim()}`);
	}
};
const names = (out) => out.split("\0").map((n) => n.replace(/^\n+/, "")).filter(Boolean);
const result = () => ({ problems: [], notices: [] });
const done = ({ problems, notices }) => ({ problems: [...new Set(problems)], notices: [...new Set(notices)] });
const checkNames = (found, files, at = "") => {
	for (const file of files) {
		const why = forbiddenFile(file);
		if (why) found.problems.push(`${file}${at}: ${why}`);
	}
};
// A line with NUL bytes in it (UTF-16 in a diff) is read with them taken out too.
const checkLine = (found, where, text, file) => {
	if (keysListProblem(file, text)) found.problems.push(`${where}: not a comment, or a name and where Varlock finds it`);
	const kinds = text.includes("\0") ? [...secretsIn(text), ...secretsIn(text.replace(/\0/g, ""))] : secretsIn(text);
	for (const what of kinds) found.problems.push(`${where}: ${what}`);
};
/** A file's bytes: lines when it's text; when it's binary, printable runs, then again without NULs (UTF-16 with no mark). */
const checkBytes = (found, file, bytes) => {
	const text = textOf(bytes);
	if (text !== null) return text.split("\n").forEach((line, i) => checkLine(found, `${file}:${i + 1}`, line, file));
	const latin1 = bytes.toString("latin1");
	for (const runs of [latin1, latin1.replace(/\0/g, "")]) for (const [run] of runs.matchAll(PRINTABLE)) checkLine(found, `${file} (binary)`, run, file);
};

/** A commit message's lines; with `scissors` (commit-msg), up to git's own scissors lines, as git drops what follows. */
export function scanMessage(text, at = "", { scissors = false } = {}) {
	const found = result();
	const lines = text.split("\n");
	const end = scissors ? lines.findIndex((l, i) => SCISSORS.test(l) && lines[i + 1] === SCISSORS_NOTE[0] && lines[i + 2] === SCISSORS_NOTE[1]) : -1;
	lines.slice(0, end < 0 ? lines.length : end).forEach((line, i) => checkLine(found, `commit message:${i + 1}${at}`, line));
	return found.problems;
}

/** Every tracked file in the working tree (npm run check). A file that can't be read is a problem, unless it's deleted. */
export function scanTracked({ cwd = process.cwd() } = {}) {
	const git = gitIn(cwd);
	const found = result();
	const files = names(git("ls-files", "-z"));
	const deleted = new Set(names(git("ls-files", "-z", "--deleted")));
	checkNames(found, files);
	for (const file of files) {
		let bytes;
		try {
			const path = join(cwd, file);
			bytes = lstatSync(path).isSymbolicLink() ? Buffer.from(readlinkSync(path)) : readFileSync(path);
		} catch (err) {
			if (!deleted.has(file)) found.problems.push(`${file}: couldn't be read to check it (${err.code ?? err.message})`);
			continue;
		}
		checkBytes(found, file, bytes);
	}
	return done(found);
}

/**
 * What's staged for the next commit (.githooks/pre-commit). A new allow marker that lets a finding through is refused,
 * unless the admin says so (`allowMarker`: SECRET_SCAN_ALLOW=1, never set by an agent).
 */
export function scanStaged({ cwd = process.cwd(), allowMarker = false } = {}) {
	const git = gitIn(cwd);
	const found = result();
	checkNames(found, names(git("diff", "--cached", "--name-only", "-z", "--no-renames", "--diff-filter=ACMRT")));
	for (const { file, line, text } of addedLines(git("diff", "--cached", ...DIFF))) {
		checkLine(found, `${file}:${line}`, text, file);
		if (!allowHonoured(text)) continue;
		if (allowMarker) found.notices.push(`${file}:${line} is let through by the admin's allow marker`);
		else found.problems.push(`${file}:${line}: an allow marker only the admin adds (SECRET_SCAN_ALLOW=1)`);
	}
	return done(found);
}

/**
 * Every commit `git rev-list <revArgs>` lists: the files each adds (a merge against its first parent, so what was
 * written resolving it counts), the lines it adds and its message. A line marked as checked by hand is a notice.
 */
export function scanRange(revArgs, { cwd = process.cwd(), seen = new Set() } = {}) {
	const git = gitIn(cwd);
	const found = result();
	for (const commit of git("rev-list", ...revArgs).split("\n").filter(Boolean)) {
		if (seen.has(commit)) continue;
		seen.add(commit);
		const at = ` (commit ${commit.slice(0, 8)})`;
		checkNames(found, names(git("show", "--name-only", "-z", "--format=", "--no-renames", "--diff-merges=first-parent", "--diff-filter=ACMRT", commit)), at);
		for (const { file, line, text } of addedLines(git("show", ...DIFF, "--format=", "--diff-merges=first-parent", commit))) {
			checkLine(found, `${file}:${line}${at}`, text, file);
			if (allowHonoured(text)) found.notices.push(`${file}:${line}${at} is let through by the admin's allow marker`);
		}
		found.problems.push(...scanMessage(git("log", "--format=%B", "-1", commit), at));
	}
	return done(found);
}

/**
 * The commits a push sends (.githooks/pre-push; stdin: <local ref> <local sha> <remote ref> <remote sha> a line). From
 * the remote's commit when it's here; otherwise every commit on no remote (all of them when there are no remotes).
 */
export function scanPush(input, { cwd = process.cwd() } = {}) {
	const git = gitIn(cwd);
	const found = result();
	const seen = new Set();
	for (const line of input.split("\n").filter(Boolean)) {
		const [, local, , remote] = line.split(" ");
		if (!local || ZERO.test(local)) continue; // a deletion sends nothing
		let known = false;
		if (remote && !ZERO.test(remote)) {
			try {
				git("cat-file", "-e", `${remote}^{commit}`);
				known = true;
			} catch {
				known = false; // not here: scanned from what's on no remote instead
			}
		}
		const { problems, notices } = scanRange([local, "--not", known ? remote : "--remotes"], { cwd, seen });
		found.problems.push(...problems);
		found.notices.push(...notices);
	}
	return done(found);
}
