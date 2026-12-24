import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain Node script, tested here on its own.
import { unknownArg } from "../../scripts/args.mjs";
// @ts-expect-error: a plain Node script, tested here on its own.
import { parseArgs } from "../../scripts/maintenance-steps.mjs";

describe("commands that change the live site", () => {
	it("refuse an argument they don't know, so a mistyped dry run is never the real thing", () => {
		expect(unknownArg([], ["--check-only"])).toBeUndefined();
		expect(unknownArg(["--check-only"], ["--check-only", "--maintenance"])).toBeUndefined();
		expect(unknownArg(["--dry-run"], ["--check-only", "--maintenance"])).toBe("--dry-run");
		expect(unknownArg(["deploy", "--dry-run"].slice(1), [])).toBe("--dry-run");
	});
	it("the maintenance switch too", () => {
		expect(parseArgs(["on"])).toEqual({ command: "on" });
		expect(parseArgs(["on", "--dry-run"]).error).toMatch(/Unknown --dry-run/);
	});
	it("restoring a backup too: nothing is read or sent", () => {
		const run = spawnSync(process.execPath, ["scripts/restore-d1.mjs", "no-such.sql", "a-database", "--dry-run"], { encoding: "utf8" });
		expect([run.status, run.stderr]).toEqual([1, expect.stringMatching(/^Usage: npm run restore-d1/)]);
	});
	it("check before they do anything: the release and the joiner", () => {
		for (const [file, first] of [["scripts/release.mjs", 'step("the code is committed'], ["scripts/join.mjs", "execFileSync("]] as const) {
			const code = readFileSync(file, "utf8").replace(/^import.*$/gm, "");
			expect(code.indexOf("unknownArg("), file).toBeGreaterThan(-1);
			expect(code.indexOf("unknownArg("), file).toBeLessThan(code.indexOf(first));
		}
	});
});
