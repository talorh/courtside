import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error: a plain Node script, tested here on its own.
import { devEnv, devRefusal, runUntilStopped, standIns } from "../../scripts/dev-steps.mjs";
// @ts-expect-error: a plain Node script, tested here on its own.
import { declaredSecrets } from "../../scripts/worker-secrets.mjs";

const CONFIG = readFileSync("cloudflare.config.ts", "utf8");

describe("npm run dev: the local site's keys, held in memory", () => {
	it("gives every secret the Worker declares a stand-in, so it starts with no keys file", () => {
		const keys = standIns();
		expect(Object.keys(keys).sort()).toEqual(declaredSecrets(CONFIG).sort());
		expect(Object.values(keys).every(Boolean)).toBe(true);
	});
	it("makes a new signing key each time", () => {
		const [a, b] = [standIns(), standIns()];
		const key = JSON.parse(Buffer.from(a.STREAM_KEY_JWK, "base64").toString());
		expect([key.kty, key.alg, key.kid]).toEqual(["RSA", "RS256", a.STREAM_KEY_ID]);
		expect(a.STREAM_KEY_JWK).not.toBe(b.STREAM_KEY_JWK);
	});
	it("puts them over the shell's own, and keeps cf's login in its file", () => {
		expect(devEnv({ PATH: "/bin", STREAM_API_TOKEN: "from-the-shell" }, { STREAM_API_TOKEN: "dev" }))
			.toEqual({ PATH: "/bin", STREAM_API_TOKEN: "dev", CLOUDFLARE_AUTH_USE_KEYRING: "false" });
	});
	it("won't start with a keys file there, which the dev server would read instead, or with an argument it doesn't know", () => {
		for (const file of [".dev.vars", ".dev.vars.development"]) expect(devRefusal([], (f: string) => f === file)).toContain(`${file} is here`);
		expect(devRefusal([], () => false)).toBeUndefined();
		expect(devRefusal(["--live"], () => false)).toMatch(/Unknown --live:/);
	});
	it("stops the server when it's stopped itself, so it never runs on with the keys", async () => {
		const script = `import { runUntilStopped } from "./scripts/dev-steps.mjs";
			runUntilStopped(process.execPath, ["-e", "console.log(process.pid); setInterval(() => {}, 1000)"], { stdio: "inherit" });`;
		const wrapper = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
		const server = Number(await new Promise((r) => wrapper.stdout.once("data", (d) => r(String(d)))));
		const code = new Promise((r) => wrapper.once("exit", r));
		wrapper.kill("SIGTERM");
		expect(await code).toBe(143);
		expect(() => process.kill(server, 0)).toThrow(/ESRCH/);
	});
	it("ends with the server's own exit code", async () => {
		const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
		await new Promise((r) => runUntilStopped(process.execPath, ["-e", "process.exit(3)"], {}).once("exit", r));
		expect(exit).toHaveBeenCalledWith(3);
	});
});
