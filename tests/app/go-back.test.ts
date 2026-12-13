import { afterEach, describe, expect, it, vi } from "vitest";
import { form, makeClient } from "../helpers/app.ts";
import { createTestDeps } from "../helpers/fakes.ts";
import { addTeam } from "../helpers/two-teams.ts";

// A form the site refused: its error page has Go back, to the form as it was typed (public/go-back.js), or without
// scripts to the page it came from on this site.
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

const BACK = '<a class="btn primary" href="/manage?tab=players" data-go-back>Go back</a>';
const refused = (referer?: string) => makeClient(createTestDeps())("/players", { ...form({ number: "100", name: "Sam" }), ...(referer ? { headers: { Referer: referer } } : {}) });

describe("a refused form's error page", () => {
	it("offers Go back to the page the form was on, as well as the start", async () => {
		const res = await refused("https://saints.example/manage?tab=players");
		expect(res.status).toBe(400);
		const page = await res.text();
		expect(page).toContain("Numbers are 0 to 99.");
		expect(page).toContain(BACK);
		expect(page).toContain('<script type="module" src="/go-back.js"></script>');
		expect(page).toContain("Back to the start");
	});
	it("not for a page on another site, or with no page to go back to", async () => {
		for (const referer of ["https://evil.example/manage", "https://saints.example//evil.example/x", "not a link", undefined]) {
			expect([referer, (await (await refused(referer)).text()).includes("data-go-back")]).toEqual([referer, false]);
		}
	});
	it("not when the answer is to reload the page (switched team in another window, or a page from before an update)", async () => {
		const deps = createTestDeps();
		const other = (await addTeam(deps.db)).id;
		const headers = { Referer: "https://saints.example/manage?tab=players" };
		for (const writeTeam of [other, null]) {
			const res = await makeClient(deps, { writeTeam })("/players", { ...form({ number: "7", name: "Sam" }), headers });
			const page = await res.text();
			expect([writeTeam, res.status, page.includes("Reload"), page.includes("data-go-back")]).toEqual([writeTeam, 409, true, false]);
		}
	});
	it("not on a page that wasn't a form's (a link to something not there)", async () => {
		const page = await (await makeClient(createTestDeps())("/games/999", { headers: { Referer: "https://saints.example/games" } })).text();
		expect(page).not.toContain("data-go-back");
	});
	it("Go back goes back in the browser, so the form keeps what was typed; with nothing to go back to, it follows its link", async () => {
		let click: (e: { preventDefault: () => void }) => void = () => {};
		const back = vi.fn();
		vi.stubGlobal("document", { querySelector: () => ({ addEventListener: (_: string, fn: typeof click) => { click = fn; } }) });
		vi.stubGlobal("history", { length: 2, back });
		// @ts-expect-error: a browser script (plain JS), run here with a stand-in page.
		await import("../../public/go-back.js");
		const preventDefault = vi.fn();
		click({ preventDefault });
		expect([back.mock.calls.length, preventDefault.mock.calls.length]).toEqual([1, 1]);
		vi.stubGlobal("history", { length: 1, back });
		click({ preventDefault });
		expect([back.mock.calls.length, preventDefault.mock.calls.length]).toEqual([1, 1]);
	});
});
