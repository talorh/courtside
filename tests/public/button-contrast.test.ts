import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buttonFills, clubCss, whiteContrast } from "../../src/app/club-files.ts";
import { CLUB } from "../../src/club.ts";

// White words on the club's buttons and the red ones, in both themes: WCAG's 4.5:1 for text. The club's fills are
// made from its colours in /club.css; the red is the same for every club, in public/app.css.
const css = readFileSync("public/app.css", "utf8");
const club = clubCss();

/** A token's value in a sheet's light `:root` block and in its dark theme's block. */
function token(sheet: string, name: string): { light: string; dark: string } {
	const light = new RegExp(`:root\\{[^}]*?--${name}:(#[0-9A-Fa-f]{6})`).exec(sheet)?.[1];
	const dark = new RegExp(`:root\\[data-theme="dark"\\]\\{[^}]*?--${name}:(#[0-9A-Fa-f]{6})`).exec(sheet)?.[1];
	const auto = new RegExp(`prefers-color-scheme:dark\\)\\{:root:not\\(\\[data-theme="light"\\]\\)\\{[^}]*?--${name}:(#[0-9A-Fa-f]{6})`).exec(sheet)?.[1];
	expect(dark, `--${name} is the same in both dark blocks`).toBe(auto);
	return { light: light ?? "", dark: dark ?? "" };
}

describe("buttons with white words", () => {
	it("keep them at 4.5:1 or better on the club's fill, its hover and the red fill, in light and dark", () => {
		for (const [sheet, name] of [[club, "btn-fill"], [club, "btn-fill-hover"], [css, "live-fill"]] as const) {
			const { light, dark } = token(sheet, name);
			expect([name, whiteContrast(light) >= 4.5, whiteContrast(dark) >= 4.5]).toEqual([name, true, true]);
		}
	});
	it("use the club's button colour as it is when white reads well on it, and a darker shade of it when not", () => {
		expect(buttonFills("#14274E").fill).toBe("#14274E");
		for (const colour of ["#FFFFFF", "#FFE600", "#F2B705", "#4B86E8", "#2F9E45", "#E31B23", "#7FD3F7", "#FF69B4"]) {
			const { fill, hover } = buttonFills(colour);
			expect([colour, whiteContrast(fill) >= 4.5, whiteContrast(hover) > whiteContrast(fill)]).toEqual([colour, true, true]);
		}
		const { light, dark } = CLUB.colors;
		expect(token(club, "btn-fill")).toEqual({ light: buttonFills(light.button).fill, dark: buttonFills(dark.button).fill });
	});
	it("hover a shade darker than the fill, never the lighter ink, and only on a device that really hovers", () => {
		for (const theme of ["light", "dark"] as const) expect(whiteContrast(token(club, "btn-fill-hover")[theme])).toBeGreaterThan(whiteContrast(token(club, "btn-fill")[theme]));
		expect(css).toContain(".btn.primary{background:var(--btn-fill);border-color:var(--btn-fill);color:#fff}");
		expect(css).not.toMatch(/^\.btn\.primary:hover/m);
		expect(css).not.toMatch(/^\.btn\.livebtn:hover/m);
		expect(css).toMatch(/@media \(hover:hover\)\{[^\n]*\.btn\.primary:hover\{background:var\(--btn-fill-hover\)/);
	});
	it("no white words on the club's own colour or the bright red, in any stylesheet", () => {
		for (const file of readdirSync("public").filter((name) => name.endsWith(".css")).map((name) => `public/${name}`)) {
			const sheet = readFileSync(file, "utf8");
			const old = [...sheet.matchAll(/([^{}\n]+)\{([^{}]*)\}/g)]
				.filter(([, , decls]) => /(^|;)color:#fff\b/i.test(decls!) && /background:var\(--(club|live)\)/.test(decls!)).map(([, sel]) => sel!.trim());
			expect([file, old]).toEqual([file, []]);
		}
		const docs = readFileSync("public/docs.css", "utf8");
		expect(docs).toContain(".k-done rect{fill:var(--btn-fill);stroke:var(--btn-fill)}");
		expect(docs).toContain(".k-done .dg-t{fill:#fff}");
	});
	it("the club's buttons and tags and the red ones take the fills", () => {
		for (const rule of [".t.new{background:var(--btn-fill)", ".btn.danger{background:var(--live-fill)", ".btn.livebtn{background:var(--live-fill)",
			".livego{background:var(--live-fill)", ".s-live .gstate{background:var(--live-fill)", "a.big.live[aria-current=\"page\"]{background:var(--live-fill)",
			"a.big.up[aria-current=\"page\"]{background:var(--btn-fill)"]) expect(css).toContain(rule);
	});
});
