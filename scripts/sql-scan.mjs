// Reading TypeScript well enough for the team_id rule (scripts/sql-rules.mjs), without a parser: string and template
// literals, matching brackets, a call's arguments, and the file with its comments blanked out.

export const NAME = /^[A-Za-z_$][\w$]*/;
export const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** The string or template literal starting at `i`: its quote, its text between the quotes, and where it ends. A quote
 * with no partner on its line (an apostrophe in a regular expression) is no literal. */
export function literalAt(text, i) {
	const quote = text[i];
	if (quote !== '"' && quote !== "'" && quote !== "`") return null;
	for (let j = i + 1; j < text.length; j++) {
		if (text[j] === "\\") j++;
		else if (quote === "`" && text[j] === "$" && text[j + 1] === "{") j = closeOf(text, j + 2, "{", "}");
		else if (text[j] === quote) return { quote, body: text.slice(i + 1, j), end: j + 1 };
		else if (text[j] === "\n" && quote !== "`") return null;
	}
	return null;
}

/** Where the bracket opened just before `i` closes: the index of its partner. Literals inside are skipped. */
export function closeOf(text, i, open, close) {
	for (let depth = 1; i < text.length; i++) {
		const lit = literalAt(text, i);
		if (lit) { i = lit.end - 1; continue; }
		if (text[i] === open) depth++;
		else if (text[i] === close && --depth === 0) return i;
	}
	return text.length;
}

/** The arguments (or parameters) of the call opened at `open`, each trimmed, with where it starts. */
export function argsAt(text, open) {
	const args = [];
	let start = open + 1;
	for (let i = open + 1, depth = 0; i < text.length; i++) {
		const lit = literalAt(text, i);
		if (lit) { i = lit.end - 1; continue; }
		const c = text[i];
		if ("([{".includes(c)) depth++;
		else if (depth > 0 && ")]}".includes(c)) depth--;
		else if (depth === 0 && (c === "," || c === ")")) {
			const raw = text.slice(start, i);
			if (raw.trim()) args.push({ text: raw.trim(), at: start + raw.length - raw.trimStart().length });
			if (c === ")") return args;
			start = i + 1;
		}
	}
	return args;
}

/** The file with its comments blanked (same length, same lines, so positions and line numbers hold), whether a
 * position is inside a literal, and every { … } block, for scopes. */
export function scan(text) {
	let code = "";
	const literals = [], blocks = [], open = [];
	for (let i = 0; i < text.length;) {
		const lit = literalAt(text, i);
		if (lit) { literals.push([i, lit.end]); code += text.slice(i, lit.end); i = lit.end; continue; }
		const ends = (at, add) => (at < 0 ? text.length : at + add);
		const comment = text.startsWith("/*", i) ? ends(text.indexOf("*/", i + 2), 2)
			: text.startsWith("//", i) && (i === 0 || /\s/.test(text[i - 1])) ? ends(text.indexOf("\n", i), 0) : -1;
		if (comment > i) { code += text.slice(i, comment).replace(/[^\n]/g, " "); i = comment; continue; }
		if (text[i] === "{") open.push(i);
		else if (text[i] === "}" && open.length) blocks.push([open.pop(), i]);
		code += text[i++];
	}
	const inLiteral = (at) => literals.some(([o, c]) => o <= at && at < c);
	return { code, inLiteral, blocks };
}
