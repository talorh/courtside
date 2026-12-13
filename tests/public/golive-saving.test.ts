import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { webLiveCard } from "../../src/features/live/views/web-live-card.ts";
// @ts-expect-error: a browser script (plain JS), tested here on its own.
import { minutesLeft, savingScreen, savingWords } from "../../public/golive-saving.js";

// Go live's Saving screen (public/golive-saving.js), after End game or a reopened page's Save, on a stand-in card: it
// fills the phone while the last of the recording goes up, says what's left and roughly how long, then Saved and Done.
function screen() {
	const part = () => ({ textContent: "", innerHTML: "", hidden: false, focus() {}, onclick: null as null | (() => void) });
	const parts: Record<string, ReturnType<typeof part>> = { title: part(), lead: part(), nums: part(), text: part(), tick: part(), done: part() };
	const bar = { max: 0, value: 0 as number | undefined, hidden: false, removeAttribute(name: string) { if (name === "value") this.value = undefined; } };
	const classes = new Set<string>();
	const box = {
		hidden: true, querySelector: (sel: string) => (sel === "progress" ? bar : parts[sel.slice(13, -1)]),
		classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)), remove: (...c: string[]) => c.forEach((x) => classes.delete(x)) },
	};
	const html = new Set<string>();
	(globalThis as { document?: unknown }).document = { documentElement: { classList: { add: (c: string) => html.add(c), remove: (c: string) => html.delete(c) } } };
	const card = { querySelector: () => box };
	return { saving: savingScreen(card), parts, bar, box, classes, html };
}

describe("the Saving screen's words", () => {
	it("minutes still on this phone: how much is left, and if they have to go, Go live on this phone within 24 hours sends them", () => {
		const words = savingWords({ totalParts: 40, uploadedParts: 20, waitingBytes: 200_000_000 }, 6, true);
		expect(words.nums).toBe("200 MB to go, about 6 minutes at this speed.");
		expect(words.body).toBe("About 10 minutes of the game are still only on this phone. On Wi-Fi it's quicker. <b>Have to go?</b> They stay on this phone: within 24 hours of End game, open Go live on this phone, in this browser, and tap <b>Save what was recorded</b>. They're sent first.");
	});
	it("until End game has reached the site, no Have to go: the site isn't waiting for them yet, so keep the page open", () => {
		const words = savingWords({ totalParts: 40, uploadedParts: 20, waitingBytes: 200_000_000 }, 6);
		expect(words.body).toBe("About 10 minutes of the game are still only on this phone. On Wi-Fi it's quicker. End game hasn't reached the site yet: keep this page open until it says Saved.");
	});
	it("counts those minutes at the phone's own rate when it's known", () => {
		expect(savingWords({ totalParts: 40, uploadedParts: 20, waitingBytes: 200_000_000, bytesPerMinute: 34_000_000 }, null).body).toContain("About 5 minutes of the game");
	});
	it("sending keeping up: nearly there, no time until the speed is known", () => {
		expect(savingWords({ totalParts: 40, uploadedParts: 39, waitingBytes: 8_000_000 }, null)).toEqual({ nums: "8 MB to go.", body: "Nearly there. Keep the phone unlocked until it says Saved." });
	});
	it("after Carry on: what an earlier part still has to send counts in what's to go; thousands get a comma", () => {
		expect(savingWords({ totalParts: 40, uploadedParts: 40, waitingBytes: 0, earlierBytes: 12_000_000 }, null).nums).toBe("12 MB to go.");
		expect(savingWords({ totalParts: 40, uploadedParts: 1, waitingBytes: 1_228_000_000 }, null).nums).toBe("1,228 MB to go.");
	});
	it("nothing left to send: finishing", () => {
		expect(savingWords({ totalParts: 40, uploadedParts: 40, waitingBytes: 0 }, null).nums).toBe("Finishing…");
	});
});

describe("minutes left at this speed", () => {
	it("from what was sent over the time sampled, rounded up", () => {
		// 80 MB in 40 seconds is 2 MB a second: 300 MB is 150 seconds, so 3 minutes.
		expect(minutesLeft([{ at: 0, sent: 0 }, { at: 40_000, sent: 80_000_000 }], 300_000_000)).toBe(3);
	});
	it("never less than a minute", () => {
		expect(minutesLeft([{ at: 0, sent: 0 }, { at: 20_000, sent: 80_000_000 }], 1_000_000)).toBe(1);
	});
	it("no guess under 10 seconds of sending, or with nothing sent in that time", () => {
		expect(minutesLeft([{ at: 0, sent: 0 }, { at: 9_000, sent: 8_000_000 }], 100_000_000)).toBeNull();
		expect(minutesLeft([{ at: 0, sent: 8_000_000 }, { at: 30_000, sent: 8_000_000 }], 100_000_000)).toBeNull();
		expect(minutesLeft([], 100_000_000)).toBeNull();
	});
});

describe("the Saving screen", () => {
	it("fills the phone saying not to close it, and the page can't be pulled to refresh behind it", () => {
		const { saving, parts, box, html } = screen();
		saving.show();
		expect(box.hidden).toBe(false);
		expect(html.has("savefull")).toBe(true);
		expect(parts.title.textContent).toBe("Saving the video");
		expect(parts.lead.textContent).toBe("Don't close this page or lock the phone.");
		expect(parts.done.hidden).toBe(true);
	});
	it("moves the bar and says what's to go as End game's parts go", () => {
		const { saving, parts, bar } = screen();
		saving.show();
		expect(bar.value).toBeUndefined(); // moving, with no amount, until there's progress
		saving.progress({ totalParts: 40, uploadedParts: 20, waitingBytes: 8_000_000, sentBytes: 160_000_000 });
		expect([bar.max, bar.value]).toEqual([40, 20]);
		expect(parts.nums.textContent).toBe("8 MB to go.");
	});
	it("times from the first part to land after it went up, not from a part already part way up when it ended", () => {
		const { saving, parts } = screen();
		let now = 1_000_000;
		const real = Date.now;
		Date.now = () => now;
		try {
			saving.show();
			const p = (sent: number) => ({ totalParts: 40, uploadedParts: 20, waitingBytes: 80_000_000, sentBytes: sent });
			saving.progress(p(100_000_000)); // where it stood
			now += 5_000;
			saving.progress(p(108_000_000)); // the part already going lands soon after: no time from that alone
			expect(parts.nums.textContent).toBe("80 MB to go.");
			now += 60_000;
			saving.progress(p(116_000_000)); // 8 MB a minute: 80 MB is 10 minutes
			expect(parts.nums.textContent).toBe("80 MB to go, about 10 minutes at this speed.");
			now += 128_000; // a weak signal: two minutes a part still gives a time
			saving.progress(p(124_000_000));
			expect(parts.nums.textContent).toMatch(/about \d+ minutes at this speed/);
		} finally {
			Date.now = real;
		}
	});
	it("says Have to go once End game has reached the site, without waiting for the next part", () => {
		const { saving, parts } = screen();
		saving.show();
		saving.progress({ totalParts: 40, uploadedParts: 20, waitingBytes: 200_000_000, sentBytes: 160_000_000 });
		expect(parts.text.innerHTML).not.toContain("Have to go?");
		saving.ended();
		expect(parts.text.innerHTML).toContain("<b>Have to go?</b>");
	});
	it("Saved or a failure stays: show() from a camera slow to leave full screen doesn't put Saving back", () => {
		const { saving, parts } = screen();
		saving.show();
		saving.failed(Object.assign(new Error("x"), { status: 401 }));
		saving.show();
		saving.progress({ totalParts: 40, uploadedParts: 39, waitingBytes: 8_000_000 });
		expect(parts.title.textContent).toBe("Not saved");
		expect(parts.done.hidden).toBe(false);
		expect(parts.text.textContent).toMatch(/signed out/);
	});
	it("Saved shows even when nothing showed the screen first (a reopened page's Save answered at once)", () => {
		const { saving, parts, box } = screen();
		saving.saved();
		expect(box.hidden).toBe(false);
		expect(parts.title.textContent).toBe("Saved");
	});
	it("Saved: a big tick, close it now, and Done hands the page back", () => {
		const { saving, parts, box, classes, html } = screen();
		saving.show();
		saving.saved(" More.");
		expect(parts.title.textContent).toBe("Saved");
		expect(parts.lead.textContent).toBe("You can close this page now.");
		expect(parts.text.innerHTML).toBe("Saved! The game will be ready in Watch games in about 20 to 25 minutes. More.");
		expect(parts.tick.hidden).toBe(false);
		expect(parts.done.hidden).toBe(false);
		expect(classes.has("good")).toBe(true);
		parts.done.onclick?.();
		expect(box.hidden).toBe(true);
		expect(html.has("savefull")).toBe(false);
	});
	it("a progress update after Saved doesn't put Saving back", () => {
		const { saving, parts } = screen();
		saving.show();
		saving.saved();
		saving.progress({ totalParts: 40, uploadedParts: 39, waitingBytes: 8_000_000 });
		expect(parts.title.textContent).toBe("Saved");
		expect(parts.nums.textContent).toBe("");
	});
	it("a reopened page's Save: what it's sending, with the bar", () => {
		const { saving, parts, bar } = screen();
		saving.show();
		saving.sending("Sending what was still on this phone: part 3 of 40, 300 MB to go.", { sent: 2, count: 40 });
		expect(parts.nums.textContent).toBe("Sending what was still on this phone: part 3 of 40, 300 MB to go.");
		expect([bar.max, bar.value]).toEqual([40, 2]);
	});
	it("failed or a test: says so, with Done", () => {
		const { saving, parts } = screen();
		saving.show();
		saving.failed(Object.assign(new Error("Storage refused it."), { status: 500 }));
		expect(parts.title.textContent).toBe("Not saved");
		expect(parts.text.textContent).toBe("The video couldn't be saved: Storage refused it. Reload the page, then tap Save what was recorded.");
		expect(parts.done.hidden).toBe(false);
		expect(parts.done.textContent).toBe("Reload the page"); // Done would leave a page with nothing on it
		const fresh = screen();
		fresh.saving.show();
		fresh.saving.test(9);
		expect(fresh.parts.text.innerHTML).toContain("only 9 seconds");
	});
	it("a reopened page's Save: why the site waits, and its countdown", () => {
		const { saving, parts } = screen();
		saving.show();
		saving.sending("The last of the recording is still arriving.");
		saving.waiting("Saving in 1:20…");
		expect([parts.text.textContent, parts.nums.textContent]).toEqual(["The last of the recording is still arriving.", "Saving in 1:20…"]);
	});
});

describe("the Saving screen on the Go live card", () => {
	it("its tick is in a span the script can show (an SVG has no hidden property)", () => {
		const card = webLiveCard(7, null, false, false, "your team manager").__html;
		expect(card).toContain('<span class="savetick" data-saving-tick hidden><svg');
		expect(card).toMatch(/data-saving role="dialog" aria-modal="true" aria-labelledby="saving-title" hidden/);
	});
});

describe("the Saving screen's styles", () => {
	it("a pull down on it can't make the browser reload the page mid-save, on the screen or the page behind", () => {
		const css = readFileSync("public/app.css", "utf8");
		expect(/\.savescreen\{([^}]*)\}/.exec(css)?.[1]).toContain("overscroll-behavior:none");
		expect(/html\.savefull,html\.savefull body\{([^}]*)\}/.exec(css)?.[1]).toContain("overscroll-behavior:none");
	});
});
