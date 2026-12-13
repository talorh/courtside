import { afterEach, describe, expect, it, vi } from "vitest";
import { html } from "../../src/shared/html.ts";
import { layout } from "../../src/ui/layout.ts";

// A page that checks by itself (a game's video on its way) reloads on its timer, but not while someone is part way
// through a form on it: a coach's note, a clip, a team manager's score (public/page-refresh.js, public/form-busy.js).
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.resetModules();
});

type Field = { tagName: string; type?: string; value?: string; defaultValue?: string; checked?: boolean; defaultChecked?: boolean;
	selectedIndex?: number; options?: Array<{ defaultSelected: boolean }> };
const text = (value = "", defaultValue = ""): Field => ({ tagName: "INPUT", type: "text", value, defaultValue });

function page(fields: Field[], focused: Field | null = null, { asking = false, hidden = false } = {}) {
	const on: Record<string, () => void> = {};
	const doc = { activeElement: focused, hidden, on, addEventListener: (type: string, fn: () => void) => { on[type] = fn; },
		querySelectorAll: () => fields, querySelector: (sel: string) => (sel.startsWith("meta") ? { content: "60" } : asking ? {} : null) };
	vi.stubGlobal("document", doc);
	return doc;
}

describe("a page that reloads itself", () => {
	it("reloads on its timer while nobody's in a form", async () => {
		vi.useFakeTimers();
		page([text(), { tagName: "INPUT", type: "hidden", value: "b12-1", defaultValue: "b12-1" }]);
		const reload = vi.fn();
		vi.stubGlobal("location", { reload });
		// @ts-expect-error: a browser script (plain JS), run here with a stand-in page.
		await import("../../public/page-refresh.js");
		await vi.advanceTimersByTimeAsync(59_000);
		expect(reload).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(reload).toHaveBeenCalledTimes(1);
	});
	it("waits while nobody's looking, and reloads as soon as the page is looked at again", async () => {
		vi.useFakeTimers();
		const doc = page([], null, { hidden: true });
		const reload = vi.fn();
		vi.stubGlobal("location", { reload });
		// @ts-expect-error: a browser script (plain JS), run here with a stand-in page.
		await import("../../public/page-refresh.js");
		await vi.advanceTimersByTimeAsync(120_000);
		doc.on.visibilitychange!();
		expect(reload).not.toHaveBeenCalled();
		doc.hidden = false;
		doc.on.visibilitychange!();
		expect(reload).toHaveBeenCalledTimes(1);
	});
	it("doesn't reload on looking again when it isn't due yet", async () => {
		vi.useFakeTimers();
		const doc = page([]);
		const reload = vi.fn();
		vi.stubGlobal("location", { reload });
		// @ts-expect-error: a browser script (plain JS), run here with a stand-in page.
		await import("../../public/page-refresh.js");
		doc.on.visibilitychange!();
		expect(reload).not.toHaveBeenCalled();
	});
	it("waits while a field has the focus or has been changed", async () => {
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { midForm } = await import("../../public/form-busy.js") as { midForm: (doc: unknown) => boolean };
		const note = text();
		expect(midForm(page([note]))).toBe(false);
		expect(midForm(page([note], note))).toBe(true);
		expect(midForm(page([text("Box out")]))).toBe(true);
		expect(midForm(page([{ tagName: "INPUT", type: "checkbox", checked: true, defaultChecked: false }]))).toBe(true);
		expect(midForm(page([{ tagName: "INPUT", type: "checkbox", checked: false, defaultChecked: false }]))).toBe(false);
		// A dropdown on its first choice, as the page drew it, isn't a change; another choice is.
		const options = [{ defaultSelected: false }, { defaultSelected: false }];
		expect(midForm(page([{ tagName: "SELECT", selectedIndex: 0, options }]))).toBe(false);
		expect(midForm(page([{ tagName: "SELECT", selectedIndex: 1, options }]))).toBe(true);
		// Against the choice the page marked, wherever it is; a dropdown with nothing in it never counts.
		const marked = [{ defaultSelected: false }, { defaultSelected: true }];
		expect(midForm(page([{ tagName: "SELECT", selectedIndex: 1, options: marked }]))).toBe(false);
		expect(midForm(page([{ tagName: "SELECT", selectedIndex: 0, options: marked }]))).toBe(true);
		expect(midForm(page([{ tagName: "SELECT", selectedIndex: -1, options: [] }]))).toBe(false);
		// A delete's "are you sure" open on the page.
		expect(midForm(page([], null, { asking: true }))).toBe(true);
	});
	it("the page says how often in a meta tag for the script, with the browser's own refresh only when scripts are off", () => {
		const out = layout({ title: "Game", frame: null, refreshSeconds: 60 }, html`x`).__html;
		expect(out).toContain('<meta name="refresh-seconds" content="60"><noscript><meta http-equiv="refresh" content="60"></noscript>');
		expect(out.replace(/<noscript>.*?<\/noscript>/g, "")).not.toContain("http-equiv");
		expect(out).toContain('<script type="module" src="/page-refresh.js"></script>');
		expect(layout({ title: "Game", frame: null }, html`x`).__html).not.toContain("page-refresh.js");
	});
});
