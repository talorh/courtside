// What a name in a file's SQL is where it's used, as the code scopes it: its nearest const, let or var, or a parameter
// of the function it's in (scripts/sql-rules.mjs, the team_id rule). Only a const holding a literal is read; anything
// else is for the rule to treat as SQL it can't read.
import { argsAt, closeOf, literalAt, NAME, scan } from "./sql-scan.mjs";

/** Every function with its parameters and the stretch of code they hold for: named (`function F<T>(…)`, `const F = (…)
 * =>`) or not (a callback's), and whether the file exports it. */
function functions(code, inLiteral) {
	const found = [];
	const add = (at, params, body, before) => {
		const named = /(?:\bfunction\s*\*?\s*([\w$]+)|\bconst\s+([\w$]+)\s*(?::[^=]*)?=\s*(?:async\s*)?)\s*(?:<[^()]*>)?\s*(?:async\s*)?$/d.exec(before);
		const name = named ? named[1] ?? named[2] : null, nameIn = named ? (named.indices[1] ?? named.indices[2])[0] : -1;
		const word = name && name.replace(/\$/g, "\\$");
		const exported = Boolean(name) && (/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|const)\s*\*?\s*$/.test(before.slice(0, nameIn))
			|| new RegExp(`\\bexport\\s*\\{[^}]*(?<![\\w$])${word}(?![\\w$])|\\bexport\\s+default\\s+${word}(?![\\w$])`).test(code));
		found.push({ at, params, body, name, nameAt: name ? at - before.length + nameIn : -1, exported });
	};
	for (let i = 0; i < code.length; i++) {
		const lit = literalAt(code, i);
		if (lit) { i = lit.end - 1; continue; }
		if (code[i] !== "(") continue;
		const before = code.slice(Math.max(0, i - 120), i), close = closeOf(code, i + 1, "(", ")");
		const isDecl = /\bfunction\s*\*?\s*[\w$]*\s*(?:<[^()]*>)?\s*$/.test(before);
		const body = bodyAfter(code, close, isDecl);
		if (body) add(i, argsAt(code, i).map((p) => NAME.exec(p.text)?.[0]), body, before);
	}
	for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) {
		if (!inLiteral(m.index)) found.push({ at: m.index, params: [m[1]], body: arrowBody(code, m.index + m[0].length), name: null, nameAt: -1, exported: false });
	}
	return found;
}

/** Where an arrow's body is, from just after its `=>`: its block, or its expression up to the end of the statement. */
function arrowBody(code, i) {
	while (/\s/.test(code[i] ?? "")) i++;
	if (code[i] === "{") return [i, closeOf(code, i + 1, "{", "}")];
	for (let j = i, depth = 0; j < code.length; j++) {
		const lit = literalAt(code, j);
		if (lit) { j = lit.end - 1; continue; }
		if ("([{".includes(code[j])) depth++;
		else if (")]}".includes(code[j]) && --depth < 0) return [i, j];
		else if (depth === 0 && (code[j] === ";" || code[j] === ",")) return [i, j];
	}
	return [i, code.length];
}

/** The body of a function whose parameters close at `close`: a declaration's block, or an arrow's; null when the
 * brackets weren't a function's parameters. A return type between them is skipped. */
function bodyAfter(code, close, isDecl) {
	let angle = 0, typed = false;
	for (let i = close + 1; i < code.length; i++) {
		const c = code[i];
		if (/\s/.test(c)) continue;
		if (c === "=" && code[i + 1] === ">") {
			if (angle > 0) { i++; continue; }
			return isDecl ? null : arrowBody(code, i + 2);
		}
		if (!typed) {
			if (c === ":") { typed = true; continue; }
			return isDecl && c === "{" ? [i, closeOf(code, i + 1, "{", "}")] : null;
		}
		if (c === "<") angle++;
		else if (c === ">") angle--;
		else if (c === "{" && angle === 0 && isDecl) return [i, closeOf(code, i + 1, "{", "}")];
		else if ("({[".includes(c)) i = closeOf(code, i + 1, c, { "(": ")", "{": "}", "[": "]" }[c]);
		else if (angle === 0 && ";,)=".includes(c)) return null;
	}
	return null;
}

/** Every const, let and var: its names, and for a const of one name, the literal it holds (a string, a template, or
 * an arrow that returns one), with where that literal is. */
function declarations(code, inLiteral) {
	const found = [];
	for (const m of code.matchAll(/\b(const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]*\}|\[[^\]]*\])\s*(?::[^=;]*)?=?\s*/g)) {
		if (inLiteral(m.index)) continue;
		if (!/^[{[]/.test(m[2])) {
			const value = m.index + m[0].length, arrow = /^(?:async\s*)?\([^()]*\)\s*(?::\s*string\s*)?=>\s*/.exec(code.slice(value));
			const at = value + (arrow ? arrow[0].length : 0), lit = m[1] === "const" ? literalAt(code, at) : null;
			const whole = lit && /^[ \t]*(?:[;,)}\n]|$)/.test(code.slice(lit.end));
			found.push({ name: m[2], at: m.index, lit: whole ? lit : null, litAt: at });
		} else {
			for (const part of m[2].slice(1, -1).split(",")) {
				const name = NAME.exec(part.split(":").pop().split("=")[0].trim().replace(/^\.\.\./, ""))?.[0];
				if (name) found.push({ name, at: m.index, lit: null, litAt: -1 });
			}
		}
	}
	return found;
}

/** A file's names, scoped: `resolve(name, at)` is what `name` is at `at`, its nearest declaration or a parameter of the
 * function `at` is in ({ lit, at, fill } for a constant literal, { param, fn }, { other }), or undefined when the file
 * doesn't declare it. A constant imported from another file is read there, when `read` (a path's text, or null) is
 * given. `fill` gives a literal's SQL with its fragments filled in, and the fragments it couldn't fill. */
export function reader(text, path = "", read = () => null, depth = 0) {
	const { code, inLiteral, blocks } = scan(text);
	const fns = functions(code, inLiteral), decls = declarations(code, inLiteral);
	const scopeOf = (at) => blocks.filter(([o, c]) => o < at && at < c).reduce((a, b) => (b[1] - b[0] < a[1] - a[0] ? b : a), [-1, code.length + 1]);
	const holds = ([o, c], at) => o < at && at <= c;
	function resolve(name, at) {
		const own = decls.filter((d) => d.name === name && holds(scopeOf(d.at), at)).map((d) => ({ d, scope: scopeOf(d.at) }));
		const params = fns.filter((f) => f.params.includes(name) && holds(f.body, at)).map((fn) => ({ fn, scope: fn.body }));
		const size = (c) => c.scope[1] - c.scope[0];
		const inner = [...own, ...params].sort((a, b) => size(a) - size(b))[0];
		if (!inner) return depth < 3 ? imported(name) : undefined;
		if (inner.fn) return { param: name, fn: inner.fn };
		const same = own.filter((c) => size(c) === size(inner));
		const d = (same.filter((c) => c.d.at < at).at(-1) ?? same[0]).d;
		return d.lit ? { lit: d.lit, at: d.litAt, fill } : { other: name };
	}
	function imported(name) {
		for (const m of code.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*["'](\.{1,2}\/[^"']+)["']/g)) {
			const asked = m[1].split(",").map((n) => n.trim().replace(/^type\s+/, "").split(/\s+as\s+/)).find((n) => (n[1] ?? n[0]) === name);
			const other = asked ? read(besides(path, m[2])) : null;
			if (other !== null && other !== undefined) return reader(other, besides(path, m[2]), read, depth + 1).resolve(asked[0], other.length);
		}
		return undefined;
	}
	function fill(lit, at, nest = 0) {
		if (lit.quote !== "`" || nest > 5) return { sql: lit.body, open: [] };
		let sql = "", open = [], i = 0;
		for (let j = lit.body.indexOf("${"); j >= 0; j = lit.body.indexOf("${", i)) {
			const end = closeOf(lit.body, j + 2, "{", "}"), expr = lit.body.slice(j + 2, end).trim(), name = NAME.exec(expr)?.[0];
			const named = name && /^[\w$]+\s*(\(.*\))?$/s.test(expr) ? resolve(name, at + 1 + j) : undefined;
			const part = named?.lit ? named.fill(named.lit, named.at, nest + 1) : { sql: "", open: [named?.param ? named : { other: expr }] };
			sql += lit.body.slice(i, j) + part.sql;
			open = open.concat(part.open);
			i = end + 1;
		}
		return { sql: sql + lit.body.slice(i), open };
	}
	return { code, fns, inLiteral, resolve, fill };
}

/** The file `spec` names, from `path`'s folder: "./photos-repository.ts" beside it, "../x/y.ts" up one. */
function besides(path, spec) {
	const parts = path.split("/").slice(0, -1);
	for (const step of spec.split("/")) {
		if (step === "..") parts.pop();
		else if (step !== ".") parts.push(step);
	}
	return parts.join("/");
}
