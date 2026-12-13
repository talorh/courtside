import { afterEach, describe, expect, it, vi } from "vitest";
import { webLiveCard } from "../../src/features/live/views/web-live-card.ts";

// Go live's attempt id (public/golive-attempt.js): asking to start again after a lost answer gets the same recording
// back. Kept for the game in the tab's sessionStorage from the Go live tap until its answer, so a reload after a lost
// answer asks with the same one; a tab that's duplicated (its sessionStorage copied) never joins another's recording.
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

const storage = (items = new Map<string, string>()) => ({ getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) });
type Attempts = { lost: boolean; next(): string; done(): void };
// @ts-expect-error: a browser script (plain JS), tested here on its own.
const load = async () => (await import("../../public/golive-attempt.js")) as { attempts(card: unknown): Attempts; ownLostStart(card: unknown): boolean };
const card = (dataset: Record<string, string> = {}) => ({ dataset: { game: "7", recording: "", ...dataset } });

describe("Go live's attempt id", () => {
	it("nothing is kept until Go live is tapped; then the same id each tap, and a reload whose answer was lost keeps it", async () => {
		const items = new Map<string, string>();
		vi.stubGlobal("sessionStorage", storage(items));
		vi.stubGlobal("localStorage", storage());
		const page = (await load()).attempts(card());
		expect(items.size).toBe(0);
		const first = page.next();
		expect(page.next()).toBe(first);
		vi.resetModules();
		const reloaded = (await load()).attempts(card({ recording: "41", attempt: first }));
		expect(reloaded.lost).toBe(true);
		expect(reloaded.next()).toBe(first);
		reloaded.done();
		expect(reloaded.next()).not.toBe(first); // a Go live after a test thrown away
	});
	it("a duplicated tab, its sessionStorage copied, starts afresh: it never joins the other tab's recording", async () => {
		const items = new Map<string, string>([["courtside-attempt:7", "4a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d"]]);
		vi.stubGlobal("sessionStorage", storage(items));
		vi.stubGlobal("localStorage", storage());
		const page = (await load()).attempts(card({ recording: "41", attempt: "0a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d" }));
		expect(page.lost).toBe(false);
		expect(items.size).toBe(0);
		expect(page.next()).not.toBe("4a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d");
	});
	it("storage that throws still gives an id (Go live works, a reload just can't reuse it)", async () => {
		vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } });
		vi.stubGlobal("localStorage", storage());
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect((await load()).attempts(card()).next()).toMatch(/^[0-9a-f-]{36}$/);
		vi.restoreAllMocks();
	});
	it("a reloaded page whose own Go live's answer was lost: the recording is its own start, so Go live carries on", async () => {
		const items = new Map<string, string>();
		vi.stubGlobal("sessionStorage", storage(items));
		const notes = new Map<string, string>();
		vi.stubGlobal("localStorage", storage(notes));
		const { attempts, ownLostStart } = await load();
		const attempt = attempts(card()).next();
		const mine = (dataset: Record<string, string>) => card({ recording: "41", ...dataset });
		expect(ownLostStart(mine({ attempt }))).toBe(true);
		expect(ownLostStart(mine({ attempt: "0a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d" }))).toBe(false); // another tab or phone's
		expect(ownLostStart(mine({}))).toBe(false);
		expect(ownLostStart(mine({ attempt, ended: "1" }))).toBe(false);
		notes.set("courtside-live:7", JSON.stringify({ videoId: 41 })); // it recorded here: the recover card's
		expect(ownLostStart(mine({ attempt }))).toBe(false);
	});
	it("the card names the recording's attempt for its filmer", () => {
		const attempt = "4a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
		expect(webLiveCard(7, 41, false, true, "your team manager", 0, attempt).__html).toContain(`data-mine="1" data-attempt="${attempt}"`);
		expect(webLiveCard(7, 41, false, false, "your team manager").__html).not.toContain("data-attempt");
	});
});
