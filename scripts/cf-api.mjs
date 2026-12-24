// Cloudflare's API with cf's own login, for npm run staging and npm run secrets:push.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { cfToken, profileArgs } from "./deploy-config.mjs";

/** Calls Cloudflare's API, refreshing the login first; the token and any keys only ever go to Cloudflare. */
export function cfApi(env, fail) {
	let token = null;
	return async (method, path, { contentType, body } = {}) => {
		if (!token) {
			try { execFileSync("npx", ["cf", "auth", "whoami", ...profileArgs()], { stdio: "ignore", env }); } catch {
				return fail("cf's login didn't work, so nothing was sent. If the internet is up, log in again (npx cf auth whoami says which login it uses).");
			}
			try { token = cfToken(homedir()); } catch (e) { return fail(e.message); }
		}
		const headers = { Authorization: `Bearer ${token}`, ...(contentType ? { "Content-Type": contentType } : {}) };
		let res;
		try { res = await fetch(`https://api.cloudflare.com/client/v4${path}`, { method, headers, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body) }); } catch {
			return fail(`couldn't reach Cloudflare.${method === "GET" ? "" : " The change may or may not have gone through."} Run it again.`);
		}
		const reply = await res.json().catch(() => ({}));
		return { status: res.status, ok: res.ok && reply.success === true, result: reply.result, errors: reply.errors ?? [] };
	};
}
