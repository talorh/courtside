// The team_id rule (docs/development-standards.md §5), read the way the code builds its SQL: a prepare(…)'s SQL and its
// fragments (`${ACTIVE}`, `${COUNTS("?1")}`) are read from what each name is where it's used (scripts/sql-scope.mjs),
// and a helper that takes its WHERE clause or statement (`many(db, where)`, `update(db, sql)`) is checked at every
// call in the file. SQL the check can't read is flagged: a let, a function's result, a choice between two statements,
// a helper reached other than by a direct call, a prepare not called straight away, and a database's exec().
import { argsAt, lineOf, literalAt, NAME, scan } from "./sql-scan.mjs";
import { reader } from "./sql-scope.mjs";

const PREPARE = /\.\s*prepare\b/g;
const DB_EXEC = /\b(?:db|DB|database)\s*\.\s*exec\b/g;
const UNREAD = "a query the check can't read (write its SQL in this file, or list the file in scripts/rules.mjs with why)";

/** Problems with the file's queries, each "<line>: <what>": SQL without team_id, or SQL the check can't read (unless
 * `unreadOk`). `read`: another file's text by its path, or null, for the constants a file imports. */
export function teamIdProblems(path, text, unreadOk, read) {
	const problems = new Set(), file = reader(text, path, read), { code, inLiteral } = file;
	const unread = (at) => { if (!unreadOk) problems.add(`${lineOf(code, at)}: ${UNREAD}`); };
	const lacking = (at) => problems.add(`${lineOf(code, at)}: query without team_id`);

	/** What an argument holds: its SQL ({ sql, open }), a helper's parameter ({ param, fn }), or null: unreadable. */
	function argSql(arg, at) {
		const lit = literalAt(arg, 0);
		if (lit && lit.end === arg.length) return file.fill(lit, at);
		if (NAME.exec(arg)?.[0] !== arg) return null;
		const named = file.resolve(arg, at);
		return named?.lit ? named.fill(named.lit, named.at) : named?.param ? named : null;
	}
	function judge(got, at, seen) {
		if (!got) return unread(at);
		if (got.param) return calls(got.fn, got.param, at, seen);
		if (/team_id/.test(got.sql)) return;
		if (got.open.length > 0 && got.open.every((o) => o.param)) got.open.forEach((o) => calls(o.fn, o.param, at, seen));
		else lacking(at);
	}
	/** A helper's `name` parameter at every use of the helper in the file: each a direct call bringing team_id. An
	 * exported helper's callers are out of sight, and an anonymous one's can't be found. */
	function calls(fn, name, at, seen = new Set()) {
		if (!fn.name) return unread(at);
		if (fn.exported) return lacking(at);
		if (seen.has(fn)) return;
		seen.add(fn);
		const index = fn.params.indexOf(name);
		for (const m of code.matchAll(new RegExp(`(?<![\\w$])${fn.name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))) {
			if (m.index === fn.nameAt || inLiteral(m.index)) continue;
			// Only a direct call can be read: not an alias, q.many(…), many.call(…) or many.bind(…).
			const call = /^\s*(?:<[^()]*>)?\s*\(/.exec(code.slice(m.index + fn.name.length));
			if (!call || /\.\s*$/.test(code.slice(Math.max(0, m.index - 8), m.index))) { unread(m.index); continue; }
			const arg = argsAt(code, m.index + fn.name.length + call[0].length - 1)[index];
			judge(arg ? argSql(arg.text, arg.at) : null, m.index, seen);
		}
	}

	for (const m of code.matchAll(PREPARE)) {
		if (inLiteral(m.index)) continue;
		const open = /^\s*\(/.exec(code.slice(m.index + m[0].length));
		if (!open) { unread(m.index); continue; }
		const first = argsAt(code, m.index + m[0].length + open[0].length - 1)[0];
		judge(first ? argSql(first.text, first.at) : null, m.index);
	}
	for (const m of code.matchAll(DB_EXEC)) if (!inLiteral(m.index)) unread(m.index);
	return [...problems];
}

/** Each line that runs SQL (a prepare, a database's exec), for the files SQL isn't allowed in. */
export function prepareLines(text) {
	const { code, inLiteral } = scan(text);
	return [...code.matchAll(PREPARE), ...code.matchAll(DB_EXEC)].filter((m) => !inLiteral(m.index)).map((m) => lineOf(code, m.index)).sort((a, b) => a - b);
}
