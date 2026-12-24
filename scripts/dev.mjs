// npm run dev   The local dev server, with no keys file: it gets stand-ins, made as it starts and held in memory.
import { existsSync } from "node:fs";
import { devEnv, devRefusal, runUntilStopped, standIns } from "./dev-steps.mjs";

const refusal = devRefusal(process.argv.slice(2), existsSync);
if (refusal) {
	console.error(`dev: STOPPED. ${refusal}`);
	process.exit(1);
}
runUntilStopped("node_modules/.bin/cf", ["dev"], { stdio: "inherit", env: devEnv(process.env, standIns()) });
