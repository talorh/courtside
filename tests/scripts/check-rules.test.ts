import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a Node script (plain JS), tested here on its own.
import { COMMENT_DIRS, COMMENT_FILES, commentProblems, isCodeFile, LOC_ROOTS, scriptProblems, sourceProblems } from "../../scripts/rules.mjs";

describe("the rules npm run check enforces", () => {
	it("covers the video joiner's folder too: its plain Node .mjs files keep to the line caps and the comment rules", () => {
		expect(LOC_ROOTS).toEqual(expect.arrayContaining(["src", "public", "maintenance", "join"]));
		expect(COMMENT_DIRS).toContain("join");
		expect(["pipeline.mjs", "index.ts", "watch.js"].map(isCodeFile)).toEqual([true, true, true]);
		expect(["worker.d.ts", "test-a.mp4", "Dockerfile"].map(isCodeFile)).toEqual([false, false, false]);
	});
	it("covers the Terraform config too: its .tf files keep to the line caps, and its # comments to the comment rules", () => {
		expect(LOC_ROOTS).toContain("infra");
		expect(COMMENT_DIRS).toContain("infra");
		expect(["r2.tf", "r2-cors.json", "setup.tftest.hcl"].map(isCodeFile)).toEqual([true, false, false]);
		expect(commentProblems("infra/terraform/r2.tf", "# Magic, 3 Nov 2026: keep the backups\n")).toEqual(["infra/terraform/r2.tf:1: a comment or test name says who asked or when (development standards §1)"]);
		expect(commentProblems("infra/terraform/r2.tf", "# The backups are locked for 14 days.\n")).toEqual([]);
		expect(commentProblems("src/a.ts", "const tag = '# Magic, 3 Nov 2026: x';\n")).toEqual([]);
	});
	it("reads the config files at the repo's root for the comment rules too, and they keep to them", () => {
		expect(COMMENT_FILES).toEqual(["cloudflare.config.ts", "vite.config.ts", "vitest.config.ts"]);
		for (const file of COMMENT_FILES) expect(commentProblems(file, readFileSync(file, "utf8")), file).toEqual([]);
	});
	it("keeps the ones it had: no barrels, no import * as, SQL in repositories with its team", () => {
		expect(sourceProblems("src/a.ts", 'export { x } from "./b.ts";\n')).toEqual(["src/a.ts: re-exports from another file (no barrel files)"]);
		expect(sourceProblems("src/a.ts", 'import * as b from "./b.ts";\n')).toEqual(["src/a.ts: uses import * as"]);
		expect(sourceProblems("src/a.ts", 'db.prepare("SELECT 1 FROM games")')).toEqual(["src/a.ts:1: SQL outside a *-repository.ts or src/jobs/", "src/a.ts:1: query without team_id"]);
		expect(sourceProblems("src/features/teams/teams-repository.ts", 'db.prepare("SELECT id FROM teams")')).toEqual([]);
	});

	it("reads a query's shared fragments where they're written in its file, and finds team_id there or flags it", () => {
		const repo = "src/features/x/x-repository.ts";
		const active = 'const ACTIVE = "team_id = ? AND deleted_at IS NULL";\n';
		expect(sourceProblems(repo, `${active}db.prepare(\`SELECT id FROM photos WHERE \${ACTIVE} AND id = ?\`)`)).toEqual([]);
		const counts = "const COUNTS = (t: string) => `(SELECT COUNT(*) FROM players WHERE team_id = ${t})`;\n";
		expect(sourceProblems(repo, `${counts}db.prepare(\`SELECT \${COUNTS("?1")} AS n\`)`)).toEqual([]);
		const nested = 'const BASE = "team_id = ?1";\nconst LIVE = `${BASE} AND deleted_at IS NULL`;\n';
		expect(sourceProblems(repo, `${nested}db.prepare(\`SELECT id FROM games WHERE \${LIVE}\`)`)).toEqual([]);
		// A fragment without team_id, or one the file doesn't write, no longer passes for one that has it.
		expect(sourceProblems(repo, 'const COLUMNS = "id, name";\ndb.prepare(`SELECT ${COLUMNS} FROM photos`)')).toEqual([`${repo}:2: query without team_id`]);
		expect(sourceProblems(repo, "db.prepare(`SELECT id FROM photos WHERE ${elsewhere}`)")).toEqual([`${repo}:1: query without team_id`]);
	});

	it("reads a fragment imported from another file in that file, and flags it when that file can't be read", () => {
		const repo = "src/features/x/x-paging-repository.ts";
		const text = 'import { ACTIVE, type X } from "./x-repository.ts";\ndb.prepare(`SELECT COUNT(*) FROM photos WHERE ${ACTIVE}`)';
		const files: Record<string, string> = { "src/features/x/x-repository.ts": 'export const ACTIVE = "team_id = ?1 AND deleted_at IS NULL";' };
		expect(sourceProblems(repo, text, (path: string) => files[path] ?? null)).toEqual([]);
		files["src/features/x/x-repository.ts"] = 'export const ACTIVE = "deleted_at IS NULL";';
		expect(sourceProblems(repo, text, (path: string) => files[path] ?? null)).toEqual([`${repo}:2: query without team_id`]);
		expect(sourceProblems(repo, text)).toEqual([`${repo}:2: query without team_id`]);
	});

	it("checks a helper's WHERE clause at every call in its file, and flags one exported where it can't see the calls", () => {
		const repo = "src/features/x/x-repository.ts";
		const helper = 'const ACTIVE = "team_id = ? AND deleted_at IS NULL";\nasync function many(db: D1Database, where: string, ...params: unknown[]) {\n\treturn db.prepare(`SELECT id FROM clips WHERE ${where}`).bind(...params).all();\n}\n';
		expect(sourceProblems(repo, `${helper}export const list = (db, t) => many(db, \`\${ACTIVE} ORDER BY id\`, t);\n`)).toEqual([]);
		expect(sourceProblems(repo, `${helper}export const list = (db, t) => many(db, \`\${ACTIVE}\`, t);\nexport const any = (db, id) => many(db, "id = ?", id);\n`))
			.toEqual([`${repo}:6: query without team_id`]);
		expect(sourceProblems(repo, helper.replace("async function", "export async function"))).toEqual([`${repo}:3: query without team_id`]);
		const update = 'const changed = async (db: D1Database, sql: string, params: unknown[]) => (await db.prepare(sql).bind(...params).run()).meta.changes > 0;\n';
		expect(sourceProblems(repo, `${update}export const a = (db, t) => changed(db, "UPDATE videos SET x = 1 WHERE team_id = ?", [t]);\n`)).toEqual([]);
		expect(sourceProblems(repo, `${update}export const a = (db) => changed(db, "UPDATE videos SET x = 1", []);\n`)).toEqual([`${repo}:2: query without team_id`]);
	});

	it("reads prepare(name) from the name's own SQL in the file, and flags SQL it can't read outside the CROSS_TEAM files", () => {
		const repo = "src/features/x/x-repository.ts";
		expect(sourceProblems(repo, "const sql = `UPDATE members SET name = ? WHERE team_id = ?`;\ndb.prepare(sql)")).toEqual([]);
		expect(sourceProblems(repo, 'const KEPT = "SELECT SUM(s) FROM clips";\ndb.prepare(KEPT)')).toEqual([`${repo}:2: query without team_id`]);
		const unread = `${repo}:1: a query the check can't read (write its SQL in this file, or list the file in scripts/rules.mjs with why)`;
		expect(sourceProblems(repo, "db.prepare(build(kind))")).toEqual([unread]);
		expect(sourceProblems(repo, 'db.prepare(late ? "SELECT 1 FROM a" : "SELECT 2 FROM b")')).toEqual([unread]);
		expect(sourceProblems("src/features/x/x-service.ts", "const sql = `SELECT 1 FROM games WHERE team_id = ?`;\ndb.prepare(sql)"))
			.toEqual(["src/features/x/x-service.ts:2: SQL outside a *-repository.ts or src/jobs/"]);
		expect(sourceProblems("src/features/teams/owner-repository.ts", "db.prepare(SQL[kind])")).toEqual([]);
	});

	it("reads a name as the code scopes it: its nearest declaration of any kind, or a parameter of the function it's in", () => {
		const repo = "src/features/x/x-repository.ts";
		const unread = (line: number) => `${repo}:${line}: a query the check can't read (write its SQL in this file, or list the file in scripts/rules.mjs with why)`;
		// Another function's sql is no guide to this one's.
		const two = 'function a(db, t) {\n\tconst sql = "SELECT 1 FROM x WHERE team_id = ?";\n\treturn db.prepare(sql).bind(t).all();\n}\n'
			+ 'function b(db, late) {\n\tconst sql = late ? "SELECT 1 FROM a" : "SELECT 2 FROM b";\n\treturn db.prepare(sql).all();\n}\n';
		expect(sourceProblems(repo, two)).toEqual([unread(7)]);
		// A let can change before it's used.
		expect(sourceProblems(repo, 'function c(db) {\n\tlet sql = "SELECT 1 FROM games WHERE team_id = ?";\n\treturn db.prepare(sql).all();\n}\n')).toEqual([unread(3)]);
		// A function's own ACTIVE hides the file's.
		const shadowed = 'const ACTIVE = "team_id = ? AND deleted_at IS NULL";\nfunction d(db) {\n\tconst ACTIVE = "deleted_at IS NULL";\n\treturn db.prepare(`SELECT id FROM photos WHERE ${ACTIVE}`).all();\n}\n';
		expect(sourceProblems(repo, shadowed)).toEqual([`${repo}:4: query without team_id`]);
		// A function's parameter counts only inside it.
		expect(sourceProblems(repo, "function e(db, sql: string) {\n\treturn 1;\n}\ndb.prepare(sql).all();\n")).toEqual([unread(4)]);
	});

	it("knows a helper however it's written: with a type parameter, exported by name or as the default, or reached some other way", () => {
		const repo = "src/features/x/x-repository.ts";
		const helper = "async function many<T>(db: D1Database, where: string, ...params: unknown[]) {\n\treturn db.prepare(`SELECT id FROM clips WHERE ${where}`).bind(...params).all<T>();\n}\n";
		expect(sourceProblems(repo, `${helper}export const a = (db, t) => many<Clip>(db, "team_id = ?", t);\n`)).toEqual([]);
		expect(sourceProblems(repo, `${helper}export const a = (db) => many<Clip>(db, "id = ?");\n`)).toEqual([`${repo}:4: query without team_id`]);
		for (const exported of ["export { many };\n", "export { many as list };\n", "export default many;\n"]) {
			expect(sourceProblems(repo, `${helper}${exported}`), exported).toEqual([`${repo}:2: query without team_id`]);
		}
		const unread = (line: number) => `${repo}:${line}: a query the check can't read (write its SQL in this file, or list the file in scripts/rules.mjs with why)`;
		expect(sourceProblems(repo, `${helper}const q = many;\n`)).toEqual([unread(4)]);
		expect(sourceProblems(repo, `${helper}export const a = (db, x) => x.many(db, "id = ?");\n`)).toEqual([unread(4)]);
		for (const other of ["many.call(null, db, \"id = ?\");\n", "const bound = many.bind(null, db);\n"]) expect(sourceProblems(repo, `${helper}${other}`), other).toEqual([unread(4)]);
	});

	it("flags SQL run any way but a prepare called straight away: a prepare passed on, or a database's exec", () => {
		const repo = "src/features/x/x-repository.ts";
		const unread = (line: number) => `${repo}:${line}: a query the check can't read (write its SQL in this file, or list the file in scripts/rules.mjs with why)`;
		expect(sourceProblems(repo, "const run = db.prepare.bind(db);\nrun(\"SELECT 1 FROM games\");")).toEqual([unread(1)]);
		expect(sourceProblems(repo, 'await db.exec("DELETE FROM games");\nawait deps.db.exec(sql);\nawait env.DB.exec(sql);')).toEqual([unread(1), unread(2), unread(3)]);
		expect(sourceProblems(repo, 'const m = /x/.exec(text);\nconst n = NAME.exec(text);')).toEqual([]);
		expect(sourceProblems("src/features/x/x-service.ts", 'await db.exec("DELETE FROM games WHERE team_id = 1");'))
			.toEqual(["src/features/x/x-service.ts:1: SQL outside a *-repository.ts or src/jobs/", unread(1).replace(repo, "src/features/x/x-service.ts")]);
	});

	it("names Workers AI's model only in platform/workers-ai.ts, so staging and the live site run the same one", () => {
		expect(sourceProblems("src/features/x.ts", 'ai.run("@cf/meta/some-model", {})')).toEqual(["src/features/x.ts:1: names a Workers AI model (only platform/workers-ai.ts may: import MODEL)"]);
		expect(sourceProblems("src/platform/workers-ai.ts", 'const MODEL = "@cf/google/gemma-4-26b-a4b-it";')).toEqual([]);
	});

	it("spells every post form method=\"post\", so the layout puts the team on it", () => {
		expect(sourceProblems("src/v.ts", 'html`<form method="post" action="/a"><form method="get"><form class="x">`')).toEqual([]);
		for (const form of [`<form METHOD='POST' action="/a">`, '<form method="POST">', "<form method=post>", '<form action="/a" method="${m}">']) {
			expect(sourceProblems("src/v.ts", `html\`${form}\``), form).toEqual([`src/v.ts:1: a form's method must be written method="post" or method="get"`]);
		}
		expect(sourceProblems("src/v.ts", 'html`<button formmethod="post">`')).toEqual(["src/v.ts:1: formmethod (a post must come from its form, which carries the team)"]);
	});

	it("has every log line from a team's work say which team, except the site-wide ones", () => {
		const line = 'console.error(JSON.stringify({ event: "video_failed", videoId: 1, error: String(err) }));';
		expect(sourceProblems("src/features/videos/processing-service.ts", line)).toEqual(["src/features/videos/processing-service.ts:1: a log line without teamId (video_failed)"]);
		expect(sourceProblems("src/features/videos/processing-service.ts", line.replace("videoId: 1", "teamId: deps.team.id, videoId: 1"))).toEqual([]);
		for (const siteWide of ["src/jobs/backup-db.ts", "src/jobs/sweep-orphans.ts"]) expect(sourceProblems(siteWide, line)).toEqual([]);
		expect(sourceProblems("src/jobs/sync-videos.ts", 'console.log(JSON.stringify({ event: "sync_videos", teams: 3 }));')).toEqual([]);
	});

	it("lets only the admins' mail use the email port, so the site can't email anyone else", () => {
		const imports = 'import { createEmail } from "../../platform/email.ts";\n';
		expect(sourceProblems("src/features/support/support-service.ts", imports)).toEqual(["src/features/support/support-service.ts: uses the email port (only features/admin/admin-mail.ts may)"]);
		expect(sourceProblems("src/features/support/support-service.ts", "await deps.email.send({ to, subject, text });")).toEqual(["src/features/support/support-service.ts:1: uses the email port (only features/admin/admin-mail.ts may)"]);
		expect(sourceProblems("src/features/admin/admin-mail.ts", `${imports}await deps.email.send({ to, subject, text });`)).toEqual([]);
		expect(sourceProblems("src/app/deps.ts", 'import { createEmail } from "../platform/email.ts";\n')).toEqual([]);
	});

	it("catches the email port however it's reached: aliased, split across lines, by its binding or by Cloudflare's own module", () => {
		const path = "src/features/support/support-service.ts";
		const port = `${path}:1: uses the email port (only features/admin/admin-mail.ts may)`;
		for (const use of [
			"const mail = deps.email;", "deps.email\n\t.send(m);", "deps.email?.send(m);", 'deps.email["send"](m);', "const { db, email } = deps;",
			"function f({ db, email }: AppDeps) {}", "await env.ADMIN_MAIL.send(m);", 'import { EmailMessage } from "cloudflare:email";',
			'function f(d: Pick<AppDeps, "db" | "email">) {}', 'const port = deps["email"];', "const port = deps[`email`];",
		]) expect(sourceProblems(path, use), use).toEqual([port]);
		for (const use of ["import { createEmail } from '../../platform/email.ts';", 'const { createEmail } = await import("../../platform/email.ts");']) {
			expect(sourceProblems(path, use), use).toEqual([`${path}: uses the email port (only features/admin/admin-mail.ts may)`]);
		}
		for (const fine of ["const to = member.email;", "viewer.email.toLowerCase()", "isEmail(email)", "addToTeam(deps, { email: f.email })", "const { email } = await parseForm(req, F);",
			'const page = (deps: AppDeps, step: "email" | "code", email: string) => 1;']) {
			expect(sourceProblems(path, fine), fine).toEqual([]);
		}
	});

	it("lets page scripts post only through the helpers that send the team (and Go live's and the player's posts to Stream)", () => {
		for (const ok of ["public/upload-net.js", "public/ask.js", "public/golive-whip.js", "public/whep.js"]) {
			expect(scriptProblems(ok, 'fetch(u, { method: "POST" })')).toEqual([]);
		}
		expect(scriptProblems("public/photos.js", "fetch(u, { method: 'post', body })")).toEqual(["public/photos.js:1: posts without the team: use api() or apiForm() (upload-net.js)"]);
		expect(scriptProblems("public/x.js", "navigator.sendBeacon('/api/x', b)")).toEqual(["public/x.js:1: posts without the team: use api() or apiForm() (upload-net.js)"]);
		expect(scriptProblems("public/x.js", "new XMLHttpRequest()")).toEqual(["public/x.js:1: posts without the team: use api() or apiForm() (upload-net.js)"]);
		expect(scriptProblems("public/stream-sdk.js", 'new XMLHttpRequest();x={method:"POST"}')).toEqual([]);
	});
});

describe("comments say only what the code needs (development standards §1)", () => {
	it("flags a comment or test name that says who asked or when, and leaves what the code needs alone", () => {
		const flagged = [
			'// The Log (Sam, 1 Nov 2026: "more entries")', '/** Hide scores (spoilers, backlog B9). */', "// Every write (multi-team, Phase 2)",
			"-- Kept two days until 1 Nov 2026.", '\tit("adds members (review R7)", () => {', "// One a run (sweep 3).", "// Members, since 28 Oct 2026.",
		];
		const fine = [
			"// Ask Virtual Team Manager: one question in, one answer out.", '\tit("reads right with no name to ask: no Sam, no B12.1", () => {',
			"// Test clock: Thu 15 Oct 2026, 11am local.", "/** 31/10/2026, Sat 31 Oct 2026 → '2026-10-31'. */", "// The reviews are in docs/reviews/.",
		];
		expect(commentProblems("x.ts", flagged.join("\n"))).toHaveLength(flagged.length);
		expect(commentProblems("x.ts", fine.join("\n"))).toEqual([]);
	});
});
