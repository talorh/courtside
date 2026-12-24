import { afterEach, describe, expect, it, vi } from "vitest";

// Go live's streaming (public/golive-stream.js): what the phone's watch reports is what the camera screen says.
type Watch = Record<"onSoundLost" | "onSoundBack" | "onRecordingQuiet" | "onRecordingBack", () => void>;
type Recorder = { onStopped: () => void };

async function started() {
	const heard = {} as { watch: Watch; rec: Recorder };
	const nothing = { useMedia() {}, note() {}, carded: () => false, lost() {} };
	vi.stubGlobal("document", { querySelector: () => null, documentElement: { dataset: {} }, addEventListener() {} });
	vi.doMock("../../public/golive-mixer.js", () => ({ mixer: () => ({ ...nothing, stream: { getTracks: () => [] } }) }));
	vi.doMock("../../public/golive-whip.js", () => ({ publish: () => nothing }));
	vi.doMock("../../public/golive-rec.js", () => ({ record: (_s: unknown, _o: unknown, on: Recorder) => { heard.rec = on; return nothing; } }));
	vi.doMock("../../public/golive-pause.js", () => ({ pauseControls: () => nothing }));
	vi.doMock("../../public/golive-recam.js", () => ({ cameraComeback: () => nothing }));
	vi.doMock("../../public/golive-watch.js", () => ({ watchPhone: (_m: unknown, _g: unknown, on: Watch) => { heard.watch = on; return nothing; } }));
	// @ts-expect-error: a browser script (plain JS), tested here on its own.
	const { streaming } = await import("../../public/golive-stream.js");
	const buttons: Record<string, { hidden: boolean }> = {};
	const s = streaming({ gameId: 7, btn: (a: string) => (buttons[a] ??= { hidden: true }), show() {}, say() {}, saving: {}, media: () => ({}), sound: () => ({ sound: { addEventListener() {} } }) });
	s.start({ videoId: 41, partSize: 1, whipUrl: "x" });
	return { s, ...heard, reload: () => !buttons.reload!.hidden };
}

afterEach(() => {
	vi.doUnmock("../../public/golive-watch.js");
	vi.resetModules();
	vi.unstubAllGlobals();
});

describe("what the camera screen says is wrong", () => {
	it("No sound goes once the sound is back, and shows again if it's lost again", async () => {
		const { s, watch } = await started();
		watch.onSoundLost();
		expect(s.trouble).toContain("No sound");
		watch.onSoundBack();
		expect(s.trouble).toBe("");
		watch.onSoundLost();
		expect(s.trouble).toContain("No sound");
	});
	it("Reload and carry on goes when a quiet recording carries on, but stays once it has stopped for good", async () => {
		const { s, watch, rec, reload } = await started();
		watch.onRecordingQuiet();
		expect([s.trouble.includes("isn't saving"), reload()]).toEqual([true, true]);
		watch.onRecordingBack();
		expect([s.trouble, reload()]).toEqual(["", false]);
		watch.onRecordingQuiet();
		rec.onStopped();
		watch.onRecordingBack();
		expect([s.trouble.includes("The recording has stopped"), reload()]).toEqual([true, true]);
	});
});
