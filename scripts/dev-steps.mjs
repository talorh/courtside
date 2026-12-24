// npm run dev's workings (scripts/dev.mjs), as plain functions (tests/scripts/dev.test.ts): the keys the local site runs
// with, which are only ever in memory.
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { constants } from "node:os";

/** A value for every secret the Worker declares, as it won't start without one: a signing key made now, Cloudflare's
 * always-passes Turnstile test secret, and "dev" for the rest (calls to Stream and R2 fail, and the pages carry on). */
export function standIns() {
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const jwk = { ...privateKey.export({ format: "jwk" }), alg: "RS256", kid: "dev" };
	return {
		STREAM_KEY_ID: jwk.kid, STREAM_KEY_JWK: Buffer.from(JSON.stringify(jwk)).toString("base64"), STREAM_API_TOKEN: "dev",
		CF_INSIGHTS_TOKEN: "dev", R2_ACCESS_KEY_ID: "dev", R2_SECRET_ACCESS_KEY: "dev", TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
	};
}

/** The dev server's environment: with no .dev.vars, cf dev takes the Worker's secrets from it. */
export const devEnv = (env, keys) => ({ ...env, ...keys, CLOUDFLARE_AUTH_USE_KEYRING: "false" });

/** Why it can't start, or undefined. A keys file in the folder would be read instead of the environment. */
export function devRefusal(argv, exists) {
	if (argv.length) return `Unknown ${argv.join(" ")}: npm run dev.`;
	const file = [".dev.vars.development", ".dev.vars"].find(exists);
	return file && `${file} is here, and the dev server would read it. Nothing needs it: delete it.`;
}

/** Runs the server until it ends, and passes on a stop sent to this process alone, so the server never outlives it. */
export function runUntilStopped(cmd, args, options) {
	const child = spawn(cmd, args, options);
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
	child.on("exit", (code, signal) => process.exit(code ?? 128 + constants.signals[signal]));
	return child;
}
