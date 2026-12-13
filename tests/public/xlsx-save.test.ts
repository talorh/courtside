import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { notesPanel } from "../../src/features/notes/views/notes-panel.ts";
import { makeClient } from "../helpers/app.ts";
import { createTestDeps } from "../helpers/fakes.ts";

// The Excel downloads in an iPhone's Home Screen app, where a download opens over the app with no way back
// (public/xlsx-save.js): the page gets the file and hands it to the share menu. Safari and computers keep the link.
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const NAME = "saints-b12-1-2026-10-11-round-9-vs-knox-raiders-coaches-notes.xlsx";
type Click = (e: { preventDefault: () => void }) => Promise<void>;

async function open({ app = true, canShare = true, userAgent = IPHONE } = {}) {
	type Hint = { hidden: boolean; textContent: string; className: string; setAttribute: () => void; hasAttribute: () => boolean };
	const link = { href: "/games/1/notes.xlsx", target: "", rel: "", click: null as Click | null, nextElementSibling: null as Hint | null,
		addEventListener: (_: string, fn: Click) => { link.click = fn; }, after: (hint: Hint) => { link.nextElementSibling = hint; } };
	const share = vi.fn(async (): Promise<void> => {});
	vi.stubGlobal("navigator", { userAgent, standalone: app, maxTouchPoints: 5, canShare: () => canShare, share });
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
	vi.stubGlobal("window", { addEventListener: () => {} });
	const createElement = (): Hint => ({ hidden: false, textContent: "", className: "", setAttribute: () => {}, hasAttribute: () => true });
	vi.stubGlobal("document", { getElementById: () => null, querySelectorAll: () => [link], createElement });
	vi.stubGlobal("fetch", vi.fn(async () => new Response("PK", { headers: { "Content-Disposition": `attachment; filename="${NAME}"` } })));
	// @ts-expect-error: a browser script (plain JS), run here with a stand-in page.
	await import("../../public/xlsx-save.js");
	return { link, share };
}

describe("Download for Excel in the iPhone app", () => {
	it("hands the spreadsheet to the share menu, named as the site names it, rather than opening it over the app", async () => {
		const { link, share } = await open();
		const preventDefault = vi.fn();
		await link.click!({ preventDefault });
		expect(preventDefault).toHaveBeenCalled();
		const [[{ files }]] = share.mock.calls as unknown as [[{ files: File[] }]];
		expect(files.map((f) => [f.name, f.type])).toEqual([[NAME, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]]);
	});
	it("says to tap again when the menu needs it, on a line of its own, and clears that once it's shared or closed", async () => {
		const { link, share } = await open();
		share.mockRejectedValueOnce(new DOMException("too slow", "NotAllowedError"));
		await link.click!({ preventDefault: () => {} });
		expect(link.nextElementSibling).toMatchObject({ hidden: false, textContent: "It's ready now: tap it again." });
		share.mockRejectedValueOnce(new DOMException("closed", "AbortError"));
		await link.click!({ preventDefault: () => {} });
		expect(link.nextElementSibling).toMatchObject({ hidden: true, textContent: "" });
		expect(readFileSync("public/app.css", "utf8")).toContain("[data-xlsx-hint]{display:block}");
	});
	it("opens it in a window of its own where the share menu can't take it", async () => {
		const { link } = await open({ canShare: false });
		expect([link.target, link.rel, link.click]).toEqual(["_blank", "noopener", null]);
	});
	it("leaves the plain download in Safari and on a computer", async () => {
		expect((await open({ app: false })).link.click).toBeNull();
		vi.resetModules();
		expect((await open({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).link.click).toBeNull();
	});
	it("the notes' and the Roster's links are marked for it, and Manage team (the season pack's roster) has it", async () => {
		const note = { id: 1, gameId: 1, atSeconds: null, body: "Press", authorName: "Ben", createdAt: "" };
		expect(notesPanel(1, [note], { gamePlayer: false, canAdd: true }).__html).toContain('<a class="btn cbexport" href="/games/1/notes.xlsx" data-xlsx>');
		expect(await (await makeClient(createTestDeps())("/manage")).text()).toContain('<script type="module" src="/xlsx-save.js"></script>');
	});
});
