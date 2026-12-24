import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain browser module, no types
import { askUntilReady } from "../../public/golive-ask.js";

// Save what was recorded and Carry on streaming ask the site until it's ready (public/golive-ask.js).
describe("asking the site until a recording is ready", () => {
	let answers: Array<() => Response>;
	let asked: number;
	const say = (data: unknown) => () => Response.json({ ok: true, data });
	const wait = say({ status: "sending", retryIn: 20, waitLeft: 100 });
	const lost = () => { throw new TypeError("Load failed"); };
	const refused = () => Response.json({ ok: false, error: { code: "conflict", message: "Already saved." } }, { status: 409 });
	beforeEach(() => {
		vi.useFakeTimers();
		asked = 0;
		vi.stubGlobal("document", { querySelector: () => null, documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {} });
		vi.stubGlobal("navigator", { onLine: true });
		vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
		vi.stubGlobal("addEventListener", () => {});
		vi.stubGlobal("removeEventListener", () => {});
		vi.stubGlobal("fetch", async () => answers[asked++]!());
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	async function ask(sent = false) {
		const button = { textContent: "Save what was recorded" };
		const end = askUntilReady("/api/live/7/save", {}, button, "Saving", "Getting ready", () => {}, undefined, sent)
			.then((a: { status: string }) => a.status, (err: Error) => `gave up: ${err.message}`);
		await vi.advanceTimersByTimeAsync(300_000);
		return end;
	}

	it("a request lost part way through the wait is asked again: the filmer may have put the phone down", async () => {
		answers = [wait, wait, lost, lost, wait, say({ status: "saved" })];
		expect([await ask(), asked]).toEqual(["saved", 6]);
	});
	it("a first ask that's lost says so at once, unless this phone has just been sending what it kept", async () => {
		answers = [lost, say({ status: "saved" })];
		expect([await ask(), asked]).toEqual([expect.stringMatching(/^gave up/), 1]);
		asked = 0;
		expect([await ask(true), asked]).toEqual(["saved", 2]);
	});
	it("a site that keeps answering with an error gives the buttons back; one that recovers doesn't", async () => {
		const down = () => Response.json({ ok: false, error: { code: "internal", message: "Something went wrong." } }, { status: 500 });
		answers = [wait, ...Array.from({ length: 50 }, () => down)];
		expect(await ask()).toBe("gave up: Something went wrong.");
		asked = 0;
		answers = [wait, down, down, wait, down, down, say({ status: "saved" })];
		expect(await ask()).toBe("saved");
	});
	it("a refusal ends it, whenever it comes", async () => {
		answers = [wait, refused];
		expect([await ask(), asked]).toEqual(["gave up: Already saved.", 2]);
	});
});
