// The Worker's secrets by name, never their values: what npm run release and npm run staging check before a deploy, which
// sends no keys (cf deploy keeps those the Worker has).

/** The names cloudflare.config.ts declares with `bindings.secret()`. */
export function declaredSecrets(config) {
	const names = [...config.matchAll(/(\w+): bindings\.secret\(/g)].map(([, name]) => name);
	if (!names.length) throw new Error("found no secrets in cloudflare.config.ts");
	return names;
}

/** The declared names that aren't on the Worker. `listed`: Cloudflare's list of its secrets ({ name }). */
export function missingSecrets(config, listed) {
	const has = new Set(listed.map((s) => s.name));
	return declaredSecrets(config).filter((name) => !has.has(name));
}
