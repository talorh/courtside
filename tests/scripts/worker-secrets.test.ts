import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain JS script (scripts/), tested here on its own.
import { declaredSecrets, missingSecrets } from "../../scripts/worker-secrets.mjs";

const CONFIG = readFileSync("cloudflare.config.ts", "utf8");

describe("the Worker's secrets, by name only", () => {
	it("reads every secret the config declares", () => {
		expect(declaredSecrets(CONFIG).sort()).toEqual(["CF_INSIGHTS_TOKEN", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "STREAM_API_TOKEN", "STREAM_KEY_ID", "STREAM_KEY_JWK", "TURNSTILE_SECRET"]);
		expect(declaredSecrets(CONFIG)).toHaveLength(CONFIG.match(/bindings\.secret\(/g)!.length);
		expect(() => declaredSecrets("env: {}")).toThrow(/no secrets/);
	});

	it("names those the Worker hasn't got, and passes over any it has besides", () => {
		const config = "A_KEY: bindings.secret(),\nB_KEY: bindings.secret(),";
		expect(missingSecrets(config, [{ name: "A_KEY" }, { name: "B_KEY" }, { name: "OLD" }])).toEqual([]);
		expect(missingSecrets(config, [{ name: "B_KEY" }])).toEqual(["A_KEY"]);
		expect(missingSecrets(config, [])).toEqual(["A_KEY", "B_KEY"]);
	});
});
