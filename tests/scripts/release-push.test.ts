import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error: a plain JS script (scripts/), tested here on its own.
import { buildsListArgs, parseCfJson, pushArgs, recordPushed, releaseScanRange, secretsBeforeRelease } from "../../scripts/release-push.mjs";

// The release follows Workers Builds through the cf CLI, so it must read what cf prints as cf prints it.

describe("reading cf's answers", () => {
	it("reads the JSON after a summary line cf prints first, not the summary", () => {
		const printed = 'result_info: {"next_page":true,"page":1,"per_page":10}\n[\n  {"build_uuid": "b1", "status": "running"}\n]\n';
		expect(parseCfJson(printed)).toEqual([{ build_uuid: "b1", status: "running" }]);
		expect(parseCfJson('{"id": "t1"}\n')).toEqual({ id: "t1" });
		expect(parseCfJson('  [{"id": 1}]')).toEqual([{ id: 1 }]);
	});

	it("asks for the Worker's builds the way cf names it (--worker, its tag)", () => {
		expect(buildsListArgs("abc123")).toEqual(["builds", "list", "--worker", "abc123", "--per-page", "10"]);
	});
});

describe("pushing the release", () => {
	it("pushes the commit the checks ran on, not whatever HEAD is by then", () => {
		const commit = "e".repeat(40);
		expect(pushArgs("https://r.example/git/saints/saints.git", commit)).toEqual(["push", "--porcelain", "https://r.example/git/saints/saints.git", `${commit}:refs/heads/main`]);
		expect(() => pushArgs("https://r.example/x.git", "HEAD")).toThrow("no commit to push");
	});
});

describe("the release's own secret scan", () => {
	it("scans from what Artifacts' main has, or from what's on no remote when that isn't known", () => {
		const commit = "e".repeat(40);
		expect(releaseScanRange(commit, true)).toEqual([commit, "--not", "refs/remotes/cloudflare/main"]);
		expect(releaseScanRange(commit, false)).toEqual([commit, "--not", "--remotes"]);
	});

	it("refuses the release when the scan finds anything, naming where, never the value", () => {
		const cwd = mkdtempSync(join(tmpdir(), "release-scan-"));
		try {
			const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
				"-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();
			git("init", "-q", "-b", "main");
			const token = ["cf", "ut_", "aB3dE9xYz7".repeat(5)].join("");
			writeFileSync(join(cwd, "a.txt"), `STREAM_API_TOKEN=${token}\n`);
			git("add", "a.txt");
			git("commit", "-q", "-m", "a key");
			const commit = git("rev-parse", "HEAD");
			let said = "";
			try {
				secretsBeforeRelease(commit, { cwd });
			} catch (err) {
				said = (err as Error).message;
			}
			expect(said).toContain("a.txt:1");
			expect(said).not.toContain(token);
			writeFileSync(join(cwd, "a.txt"), "fine\n");
			git("commit", "-q", "-am", "gone");
			git("update-ref", "refs/remotes/cloudflare/main", "HEAD");
			writeFileSync(join(cwd, "b.txt"), "fine\n");
			git("add", "b.txt");
			git("commit", "-q", "-m", "next");
			const next = git("rev-parse", "HEAD");
			expect(() => secretsBeforeRelease(next, { cwd })).not.toThrow();
			recordPushed(next, { cwd });
			expect(git("rev-parse", "refs/remotes/cloudflare/main")).toBe(next); // the next release scans only what's new
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			expect(recordPushed("f".repeat(40), { cwd })).toBe(false); // a failed update only warns: the deploy went ahead
			expect(warn.mock.calls.join(" ")).toContain("the next release scans a little more");
			warn.mockRestore();
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});
});
