import { afterEach, describe, expect, it, vi } from "vitest";

// Go live's End game (public/golive-stop.js) on a stand-in page: what it tells the site. Minutes of the game still only
// on this phone (a weak signal) make the site wait for them before it saves what reached it by itself.
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

async function endGame(progress: object | null, recordedSeconds = 3600) {
	const posted: { path: string; body: unknown }[] = [];
	vi.stubGlobal("document", { documentElement: { classList: { toggle() {} } }, fullscreenElement: null });
	vi.stubGlobal("fetch", async (path: string, init: { body: string }) => {
		posted.push({ path, body: JSON.parse(init.body) });
		return Response.json({ ok: true, data: { status: "ended" } });
	});
	const saving = { show() {}, progress() {}, saved: vi.fn(), failed() {}, test() {}, ended() {} };
	const s = {
		phone: { stop() {} }, pause: { end() {} }, live: { stop() {} }, mix: { stop() {} },
		media: { getTracks: () => [] }, cam: { hidden: false, classList: { toggle() {} } }, saving, gameId: 7,
		rec: { recordedSeconds: () => recordedSeconds, stop: async (onRecorded: () => Promise<void>) => onRecorded(), cancel() {} },
		progress: () => progress,
	};
	// @ts-expect-error: a browser script (plain JS), tested here on its own.
	const { stopStream } = await import("../../public/golive-stop.js");
	await stopStream(s);
	await vi.waitFor(() => expect(posted).toHaveLength(1));
	expect(saving.saved).toHaveBeenCalledTimes(1);
	return posted[0]!;
}

describe("End game tells the site what's still on this phone", () => {
	it("about 10 minutes recorded but not sent: keptMinutes 10, with how long was recorded and that End game was tapped", async () => {
		expect(await endGame({ recordedBytes: 900_000_000, sentBytes: 700_000_000, waitingBytes: 150_000_000 })).toEqual({
			path: "/api/live/7/end", body: { recordedSeconds: 3600, cause: "tapped", keptMinutes: 10 },
		});
	});
	it("counted at 2.5 Mbps for the site, whatever the phone's own rate, so a few parts left still has it wait", async () => {
		expect((await endGame({ recordedBytes: 900_000_000, sentBytes: 870_000_000, waitingBytes: 30_000_000, bytesPerMinute: 34_000_000 })).body).toMatchObject({ keptMinutes: 1 });
	});
	it("any part still waiting to go counts as a minute, so the site waits a day for it, not half an hour", async () => {
		expect((await endGame({ recordedBytes: 900_000_000, sentBytes: 885_000_000, waitingBytes: 5_000_000 })).body).toMatchObject({ keptMinutes: 1 });
	});
	it("the last bytes not yet cut into a part count as a minute too: a phone locked at the buzzer still has them", async () => {
		expect((await endGame({ recordedBytes: 900_000_000, sentBytes: 895_000_000, waitingBytes: 0 })).body).toMatchObject({ keptMinutes: 1 });
	});
	it("every part sent, or nothing reported yet: keptMinutes 0, so the site keeps its half hour", async () => {
		expect((await endGame({ recordedBytes: 900_000_000, sentBytes: 900_000_000, waitingBytes: 0 })).body).toMatchObject({ keptMinutes: 0 });
		expect((await endGame(null, 30)).body).toEqual({ recordedSeconds: 30, cause: "tapped", keptMinutes: 0 });
	});
});

describe("End game's save failing", () => {
	it("is a problem in the site's Log, sent straight away (the phone's own watch has stopped by then)", async () => {
		const posted: { path: string; body: { events?: Array<{ what: string; p?: boolean }> } }[] = [];
		vi.stubGlobal("document", { documentElement: { classList: { toggle() {} } }, fullscreenElement: null });
		vi.stubGlobal("fetch", async (path: string, init: { body: string }) => {
			posted.push({ path, body: JSON.parse(init.body) });
			return Response.json({ ok: true, data: { status: "ended" } });
		});
		const s = {
			phone: { stop() {} }, pause: { end() {} }, live: { stop() {} }, mix: { stop() {} },
			media: { getTracks: () => [] }, cam: { hidden: false, classList: { toggle() {} } }, gameId: 7,
			saving: { show() {}, progress() {}, saved() {}, failed() {}, test() {}, ended() {} },
			rec: { recordedSeconds: () => 3600, stop: async () => { throw new Error("the recording's last part didn't upload"); }, cancel() {} },
			progress: () => null,
		};
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await expect(stopStream(s)).rejects.toThrow("last part");
		await vi.waitFor(() => expect(posted.find((p) => p.path === "/api/live/7/events")).toBeTruthy());
		expect(posted.find((p) => p.path === "/api/live/7/events")!.body.events).toEqual([{ s: 0, what: "End game's save failed: the recording's last part didn't upload", p: true }]);
	});
});

describe("End game, with the site's answer", () => {
	const stand = (stop: (onRecorded?: unknown, onAllSent?: () => void) => Promise<void>, answer: () => Promise<Response>) => {
		const posted: string[] = [];
		vi.stubGlobal("document", { documentElement: { classList: { toggle() {} } }, fullscreenElement: null });
		vi.stubGlobal("fetch", async (path: string) => { posted.push(path); return answer(); });
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const saving = { show() {}, progress() {}, saved: vi.fn(), failed: vi.fn(), test() {}, ended: vi.fn() };
		const s = {
			phone: { stop() {} }, pause: { end() {} }, live: { stop() {} }, mix: { stop() {} },
			media: { getTracks: () => [] }, cam: { hidden: false, classList: { toggle() {} } }, gameId: 7, saving,
			rec: { recordedSeconds: () => 3600, stop, cancel() {} }, progress: () => null,
		};
		return { s, saving, posted };
	};
	afterEach(() => vi.restoreAllMocks());
	it("the site saved it by itself while the page was away (a locked phone): Saved, saying the last moments may not be in it", async () => {
		const done = Object.assign(new Error("This upload has already finished."), { status: 409, code: "upload_done" });
		const { s, saving, posted } = stand(async () => { throw done; }, async () => Response.json({ ok: true, data: { status: "ended" } }));
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await stopStream(s);
		expect(saving.failed).not.toHaveBeenCalled();
		expect(saving.saved).toHaveBeenCalledWith(expect.stringContaining("the last moments of the game may not be in it"));
		expect(posted).not.toContain("/api/live/7/events");
	});
	it("the site saved it by itself: what this phone kept of it goes too, not left on the phone for good", async () => {
		const done = Object.assign(new Error("This upload has already finished."), { status: 409, code: "upload_done" });
		const notes = new Map<string, string>([["courtside-live:7", JSON.stringify({ videoId: 41, segment: 1 })]]);
		vi.stubGlobal("localStorage", { getItem: (k: string) => notes.get(k) ?? null, setItem: (k: string, v: string) => notes.set(k, v), removeItem: (k: string) => notes.delete(k) });
		const { s, saving } = stand(async () => { throw done; }, async () => Response.json({ ok: true, data: { status: "ended" } }));
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await stopStream(s);
		expect(notes.has("courtside-live:7")).toBe(false);
		expect(saving.saved).toHaveBeenCalled();
	});
	it("End game refused (the stream cancelled meanwhile): it stops trying and says so in the site's Log", async () => {
		const { s, posted } = stand(async () => {}, async () => Response.json({ ok: false, error: { code: "not_found", message: "Live stream not found." } }, { status: 404 }));
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await stopStream(s);
		await vi.waitFor(() => expect(posted).toContain("/api/live/7/events"));
		expect(posted.filter((p) => p === "/api/live/7/end")).toHaveLength(1);
	});
	it("End game keeps trying through a long outage, not giving up after a set number of tries", async () => {
		vi.stubGlobal("navigator", { onLine: true });
		vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
		let tries = 0;
		const { s, saving, posted } = stand(async () => {}, async () => { if (++tries <= 45) throw new TypeError("Load failed"); return Response.json({ ok: true, data: { status: "ended" } }); });
		Object.assign((globalThis as unknown as { document: object }).document, { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			// @ts-expect-error: a browser script (plain JS), tested here on its own.
			const { stopStream } = await import("../../public/golive-stop.js");
			await stopStream(s);
			await vi.runAllTimersAsync();
			await vi.waitFor(() => expect(saving.ended).toHaveBeenCalled());
			expect(posted).not.toContain("/api/live/7/events");
		} finally {
			vi.useRealTimers();
		}
	});
	it("tells the site nothing is left on the phone once every part has gone, and only after End game has reached it", async () => {
		let reach = () => {};
		const reached = new Promise<void>((resolve) => { reach = resolve; });
		const sent: Array<{ path: string; keepalive?: boolean }> = [];
		const { s } = stand(async () => {}, async () => Response.json({ ok: true, data: { status: "ended" } }));
		let allSent = () => {};
		s.rec.stop = async (_onRecorded: unknown, onAllSent?: () => void) => { allSent = onAllSent ?? (() => {}); };
		vi.stubGlobal("fetch", async (path: string, init: { keepalive?: boolean }) => {
			sent.push({ path, keepalive: init.keepalive });
			if (path.endsWith("/end")) await reached;
			return Response.json({ ok: true, data: { status: "ended", cleared: true } });
		});
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await stopStream(s);
		allSent();
		await new Promise((r) => setTimeout(r, 20));
		expect(sent.map((x) => x.path)).not.toContain("/api/live/7/all-sent");
		reach();
		await vi.waitFor(() => expect(sent.find((x) => x.path === "/api/live/7/all-sent")).toEqual({ path: "/api/live/7/all-sent", keepalive: true }));
	});
	it("the Saving screen hears once End game has reached the site, and not before", async () => {
		let reach = () => {};
		const reached = new Promise<void>((resolve) => { reach = resolve; });
		const { s, saving } = stand(async () => {}, async () => { await reached; return Response.json({ ok: true, data: { status: "ended" } }); });
		// @ts-expect-error: a browser script (plain JS), tested here on its own.
		const { stopStream } = await import("../../public/golive-stop.js");
		await stopStream(s);
		expect(saving.ended).not.toHaveBeenCalled();
		reach();
		await vi.waitFor(() => expect(saving.ended).toHaveBeenCalledTimes(1));
	});
});
