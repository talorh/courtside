import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain Node script, tested here on its own.
import { scanMessage, scanPush, scanRange, scanStaged, scanTracked } from "../../scripts/secret-git.mjs";
// @ts-expect-error: a plain Node script, tested here on its own.
import { forbiddenFile } from "../../scripts/secret-rules.mjs";

// The secret guard against real git repositories, made in a temporary folder for each test. Every fake key here is
// built at run time, so this file has none of its own for the scan to find.
const fake = (...parts: string[]) => parts.join("");
const long = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const cfToken = () => fake("cf", "ut_", long("aB3dE9xYz7", 48));
const SCAN = resolve("scripts/secret-scan.mjs");

let dirs: string[] = [];
afterEach(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
	dirs = [];
});
const repo = () => {
	const cwd = mkdtempSync(join(tmpdir(), "secret-scan-"));
	dirs.push(cwd);
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
		"-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	git("init", "-q", "-b", "main");
	const write = (file: string, text: string | Buffer) => {
		mkdirSync(join(cwd, file, ".."), { recursive: true });
		writeFileSync(join(cwd, file), text);
	};
	const commit = (message: string) => {
		git("add", "-A");
		git("commit", "-q", "--allow-empty", "-m", message);
		return git("rev-parse", "HEAD");
	};
	return { cwd, git, write, commit };
};
const cli = (cwd: string, args: string[], input = "") => spawnSync("node", [SCAN, ...args], { cwd, input, encoding: "utf8" });

describe("the keys' list Varlock reads", () => {
	it("is stopped at the commit, in the check and at the push when a line in it holds a value", () => {
		const r = repo();
		const list = "infra/keys/.env.schema", reference = 'X_TOKEN=op("op://Club/production/X_TOKEN")\n';
		r.write(list, reference);
		const start = r.commit("the list");
		expect(scanTracked({ cwd: r.cwd }).problems).toEqual([]);
		r.write(list, `${reference}Y_TOKEN=short\n`);
		r.git("add", "-A");
		expect(scanStaged({ cwd: r.cwd }).problems).toEqual([`${list}:2: not a comment, or a name and where Varlock finds it`]);
		for (const setting of ["diff.mnemonicPrefix=true", "diff.dstPrefix=new/", "diff.noprefix=true"]) {
			r.git("config", ...setting.split("="));
			expect(scanStaged({ cwd: r.cwd }).problems, setting).toHaveLength(1); // the computer's own diff settings change nothing
			r.git("config", "--unset", setting.split("=")[0]!);
		}
		const tip = r.commit("a value");
		expect(scanTracked({ cwd: r.cwd }).problems.join()).toContain(`${list}:2`);
		expect(scanRange([`${start}..${tip}`], { cwd: r.cwd }).problems.join()).toContain(`${list}:2`);
	});
});

describe("files with a NUL byte in them", () => {
	it("are scanned for keys in their printable runs, not skipped as binary", () => {
		const r = repo();
		r.write("blob.bin", Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(`x ${cfToken()} y`), Buffer.from([0, 0])]));
		r.commit("a binary file");
		expect(scanTracked({ cwd: r.cwd }).problems.join("\n")).toContain("blob.bin");
		expect(scanRange(["HEAD"], { cwd: r.cwd }).problems.join("\n")).toContain("blob.bin");
	});
	it("are scanned when staged", () => {
		const r = repo();
		r.commit("start");
		r.write("blob.bin", Buffer.concat([Buffer.from([0, 0]), Buffer.from(cfToken())]));
		r.git("add", "blob.bin");
		expect(scanStaged({ cwd: r.cwd }).problems.join("\n")).toContain("blob.bin");
	});
});

describe("a push", () => {
	it("whose remote commit isn't here checks every commit not on a remote, so a key added then removed is still found", () => {
		const r = repo();
		r.write("a.txt", `STREAM_API_TOKEN=${cfToken()}\n`);
		r.commit("add it");
		r.write("a.txt", "gone\n");
		const tip = r.commit("take it out");
		const found = scanPush(`refs/heads/main ${tip} refs/heads/main ${"1".repeat(40)}\n`, { cwd: r.cwd });
		expect(found.problems.join("\n")).toMatch(/a\.txt:1 \(commit [0-9a-f]{8}\)/);
	});
	it("checks each commit's message too", () => {
		const r = repo();
		const tip = r.commit(`a note\n\nthe token is ${cfToken()}`);
		const found = scanPush(`refs/heads/main ${tip} refs/heads/main ${"0".repeat(40)}\n`, { cwd: r.cwd });
		expect(found.problems.join("\n")).toMatch(/message/);
	});
	it("lists each new line where the allow marker lets a finding through, by file and line, never its content", () => {
		const r = repo();
		const token = cfToken();
		r.write("x.ts", `ok\nconst sample = "${token}"; // ${fake("secret-scan", ": allow")} checked by hand\n`);
		r.write("docs.md", `Never add \`${fake("secret-scan", ": allow")}\` yourself.\n`);
		const tip = r.commit("marked");
		const found = scanPush(`refs/heads/main ${tip} refs/heads/main ${"0".repeat(40)}\n`, { cwd: r.cwd });
		expect(found.problems).toEqual([]);
		expect(found.notices.join("\n")).toContain("x.ts:2");
		expect(found.notices.join("\n")).not.toContain("docs.md");
		expect(found.notices.join("\n")).not.toContain(token);
	});
	it("checks the whole message, below a scissors line too", () => {
		const r = repo();
		const tip = r.commit(`a note\n# ------------------------ >8 ------------------------\ntoken ${cfToken()}`);
		const found = scanPush(`refs/heads/main ${tip} refs/heads/main ${"0".repeat(40)}\n`, { cwd: r.cwd });
		expect(found.problems.join("\n")).toMatch(/message/);
	});
	it("a key added while resolving a merge is found", () => {
		const r = repo();
		r.write("m.txt", "base\n");
		r.commit("base");
		r.git("checkout", "-q", "-b", "side");
		r.write("m.txt", "side\n");
		r.commit("side");
		const side = r.git("rev-parse", "HEAD");
		r.git("checkout", "-q", "main");
		r.write("m.txt", "main\n");
		const main = r.commit("main");
		// The merge is made with git's plumbing (two parents, the resolved file), so it's the same on every machine:
		// a porcelain merge depends on the machine's git settings and identity.
		r.write("m.txt", `resolved STREAM_API_TOKEN=${cfToken()}\n`);
		r.git("add", "-A");
		const merge = r.git("commit-tree", r.git("write-tree"), "-p", main, "-p", side, "-m", "merge side");
		expect(scanRange([merge, "--not", `${merge}^1`, `${merge}^2`], { cwd: r.cwd }).problems.join("\n")).toContain("m.txt");
	});
});

describe("the allow marker before a commit", () => {
	const marked = () => `const sample = "${cfToken()}"; // ${fake("secret-scan", ": allow")}\n`;
	it("a newly added marker that lets a finding through is refused", () => {
		const r = repo();
		r.commit("start");
		r.write("x.ts", marked());
		r.git("add", "x.ts");
		expect(scanStaged({ cwd: r.cwd }).problems.join("\n")).toContain("x.ts:1");
		expect(cli(r.cwd, ["--staged"]).status).toBe(1);
	});
	it("is let through only when the admin sets SECRET_SCAN_ALLOW=1", () => {
		const r = repo();
		r.commit("start");
		r.write("x.ts", marked());
		r.git("add", "x.ts");
		expect(scanStaged({ cwd: r.cwd, allowMarker: true }).problems).toEqual([]);
		const run = spawnSync("node", [SCAN, "--staged"], { cwd: r.cwd, encoding: "utf8", env: { ...process.env, SECRET_SCAN_ALLOW: "1" } });
		expect(run.status).toBe(0);
	});
	it("a line that only mentions the marker is fine", () => {
		const r = repo();
		r.commit("start");
		r.write("x.md", `Never add \`${fake("secret-scan", ": allow")}\` yourself.\n`);
		r.git("add", "x.md");
		expect(scanStaged({ cwd: r.cwd })).toEqual({ problems: [], notices: [] });
	});
});

describe("UTF-16 files", () => {
	const utf16 = (text: string, big: boolean) => {
		const le = Buffer.from(text, "utf16le");
		if (big) for (let i = 0; i < le.length; i += 2) [le[i], le[i + 1]] = [le[i + 1], le[i]];
		return Buffer.concat([Buffer.from(big ? [0xfe, 0xff] : [0xff, 0xfe]), le]);
	};
	it("are read as UTF-16, little- or big-endian, before they're scanned", () => {
		const r = repo();
		r.write("le.txt", utf16(`first\nSTREAM_API_TOKEN=${cfToken()}\n`, false));
		r.write("be.txt", Buffer.concat([utf16(`STREAM_API_TOKEN=${cfToken()}\n`, true), Buffer.from([0x41])])); // an odd byte at the end
		r.commit("utf-16");
		const found = scanTracked({ cwd: r.cwd }).problems.join("\n");
		expect(found).toContain("le.txt:2");
		expect(found).toContain("be.txt:1");
	});
	it("without a byte order mark are still read, with their NULs taken out", () => {
		const r = repo();
		r.write("nobom.txt", Buffer.from(`STREAM_API_TOKEN=${cfToken()}\n`, "utf16le"));
		r.commit("utf-16, no mark");
		expect(scanTracked({ cwd: r.cwd }).problems.join("\n")).toContain("nobom.txt");
	});
	it("are scanned when staged", () => {
		const r = repo();
		r.commit("start");
		r.write("le.txt", utf16(`STREAM_API_TOKEN=${cfToken()}\n`, false));
		r.git("add", "le.txt");
		expect(scanStaged({ cwd: r.cwd }).problems.join("\n")).toContain("le.txt");
	});
});

describe("file names", () => {
	it("a file with a non-ASCII name is scanned, not skipped", () => {
		const r = repo();
		r.write("clés/ñame.txt", `STREAM_API_TOKEN=${cfToken()}\n`);
		r.commit("non-ASCII");
		expect(scanTracked({ cwd: r.cwd }).problems.join("\n")).toContain("clés/ñame.txt:1");
	});
	it("a tracked file that can't be read is a problem, but one deleted from the working tree isn't", () => {
		const r = repo();
		r.write("locked.txt", "fine\n");
		r.write("gone.txt", "fine\n");
		r.commit("two files");
		rmSync(join(r.cwd, "gone.txt"));
		chmodSync(join(r.cwd, "locked.txt"), 0o000);
		const found = scanTracked({ cwd: r.cwd }).problems.join("\n");
		chmodSync(join(r.cwd, "locked.txt"), 0o644);
		if (process.getuid?.() !== 0) expect(found).toContain("locked.txt");
		expect(found).not.toContain("gone.txt");
	});
	it("a keys file is refused by name in a commit, even empty", () => {
		const r = repo();
		r.write("backup/secrets-prod.json", "");
		const tip = r.commit("oops");
		expect(scanRange([tip], { cwd: r.cwd }).problems.join("\n")).toContain("backup/secrets-prod.json");
	});
});

describe("commit messages", () => {
	it("a key in a message is found; the commit-msg hook skips only the diff git itself adds below its scissors lines", () => {
		expect(scanMessage(`fix it\n\ntoken ${cfToken()}\n`).length).toBeGreaterThan(0);
		const scissors = "# ------------------------ >8 ------------------------";
		const below = `-STREAM_API_TOKEN=${cfToken()}`;
		const gitsOwn = `${scissors}\n# Do not modify or remove the line above.\n# Everything below it will be ignored.`;
		expect(scanMessage(`fix it\n${gitsOwn}\n${below}\n`, "", { scissors: true })).toEqual([]);
		expect(scanMessage(`fix it\n${scissors}\n${below}\n`, "", { scissors: true }).length).toBeGreaterThan(0); // written by hand: kept by git
		expect(scanMessage(`fix it\n${gitsOwn}\n${below}\n`).length).toBeGreaterThan(0); // a push reads it all
	});
	it("the commit-msg hook's command refuses it, naming the line, never the value", () => {
		const r = repo();
		const token = cfToken();
		r.write("MSG", `fix it\n\ntoken ${token}\n`);
		const run = cli(r.cwd, ["--message", join(r.cwd, "MSG")]);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("commit message:3");
		expect(run.stderr + run.stdout).not.toContain(token);
	});
});

describe("when it goes wrong", () => {
	it("a failed git call says the command and why, never what git printed", () => {
		const r = repo();
		const run = cli(r.cwd, ["--push"], `refs/heads/main ${"2".repeat(40)} refs/heads/main ${"0".repeat(40)}\n`);
		expect(run.status).toBe(1);
		expect(run.stderr).toMatch(/secret-scan: git .*rev-list/);
		expect(run.stderr).not.toMatch(/stdout/);
	});
	it("the refusal says to ask the admin, and never to add the marker or change the rules", () => {
		const r = repo();
		r.write("a.txt", `STREAM_API_TOKEN=${cfToken()}\n`);
		r.commit("a key");
		const run = cli(r.cwd, []);
		expect(run.status).toBe(1);
		expect(run.stderr).toMatch(/ask the admin/i);
		expect(run.stderr).toMatch(/never add .*secret-scan:\s?allow/i);
		expect(run.stderr).toContain("scripts/secret-rules.mjs");
	});
});

describe("this repository's .gitignore", () => {
	it("ignores every keys file the guard refuses, so git add never picks one up", () => {
		const paths = [".secrets.production.json", ".secrets.staging.json", ".secrets/production.json", "backup/secrets-prod.json", ".dev.vars",
			"dev.vars", ".env.local", "infra/keys/.env.production.local", "infra/keys/.env.staging.local", "infra/terraform/terraform.tfstate", "infra/terraform/terraform.tfstate.backup",
			"infra/terraform/courtside.auto.tfvars.json", "infra/terraform/prod.tfvars", "infra/terraform/courtside.tfplan", "certs/site.pem",
			"keys/stream.key", "id_ed25519", ".npmrc"];
		for (const path of paths) {
			expect(forbiddenFile(path), path).toBeTruthy();
			const run = spawnSync("git", ["check-ignore", "--no-index", "-q", path], { encoding: "utf8" });
			expect(run.status, path).toBe(0);
		}
		expect(spawnSync("git", ["check-ignore", "--no-index", "-q", ".secrets.example.json"]).status).toBe(1);
	});
});
