// "Are you sure" before every delete (every delete and remove): Delete opens the
// question in place; Keep it closes it and posts nothing; Yes posts once, however many taps.
import { photoPageManager, PHOTO } from "./pages.mjs";

const ALL = ["android", "iphone", "firefox"];
const DELETE = `POST /photos/${PHOTO.id}/delete`;

export const scenarios = [
	{
		name: "confirm: Delete asks, Keep it closes the question and deletes nothing",
		phones: ALL,
		async run(t) {
			t.harness.page("/photo", () => photoPageManager());
			await t.page.goto(`${t.harness.url}/photo`);
			await t.page.click("details.confirm > summary");
			await t.until(() => t.page.locator(".confirmpanel").isVisible(), "the question");
			t.check((await t.text(".confirmpanel p")).startsWith("Delete this photo?"), "the question and what it means");
			await t.page.click(".confirmpanel [data-keep]");
			await t.until(async () => !(await t.page.locator(".confirmpanel").isVisible()), "the question to close");
			t.check(t.harness.calls(DELETE).length === 0, "nothing posted");
		},
	},
	{
		name: "confirm: Yes deletes, once, however many taps",
		phones: ALL,
		async run(t) {
			t.harness.page("/photo", () => photoPageManager());
			t.harness.page("/photos", () => "<!doctype html><h1>Photos</h1>");
			// The site is slow to answer (a weak signal), and the second tap comes while the first is on its way.
			t.harness.answer(DELETE, () => ({ delayMs: 1500, then: { status: 303, location: "/photos" } }));
			await t.page.goto(`${t.harness.url}/photo`);
			await t.page.click("details.confirm > summary");
			await t.page.evaluate(async () => {
				const yes = document.querySelector(".confirmpanel .btn.danger");
				yes.click();
				await new Promise((resolve) => setTimeout(resolve, 200));
				yes.click();
			});
			await t.until(async () => (await t.text("h1")) === "Photos", "the Photos page after the delete");
			t.check(t.harness.calls(DELETE).length === 1, `one post (${t.harness.calls(DELETE).length})`);
			t.check(new URLSearchParams(t.harness.calls(DELETE)[0].body.toString()).get("confirm") === "yes", "sent with confirm=yes");
		},
	},
	{
		name: "confirm: a question put on the page after it loaded (a photo swiped to) asks, closes and posts once the same",
		phones: ALL,
		async run(t) {
			t.harness.page("/photo", () => photoPageManager());
			t.harness.page("/photos", () => "<!doctype html><h1>Photos</h1>");
			t.harness.answer(DELETE, () => ({ delayMs: 1500, then: { status: 303, location: "/photos" } }));
			await t.page.goto(`${t.harness.url}/photo`);
			// As a swipe does: the side panel, Delete photo and all, replaced by a fresh copy.
			await t.page.evaluate(() => { const side = document.querySelector(".side"); side.replaceWith(side.cloneNode(true)); });
			await t.page.click("details.confirm > summary");
			await t.until(() => t.page.locator(".confirmpanel").isVisible(), "the question");
			await t.page.click(".confirmpanel [data-keep]");
			await t.until(async () => !(await t.page.locator(".confirmpanel").isVisible()), "Keep it to close the question");
			t.check(t.harness.calls(DELETE).length === 0, "nothing posted");
			await t.page.click("details.confirm > summary");
			await t.page.evaluate(async () => {
				const yes = document.querySelector(".confirmpanel .btn.danger");
				yes.click();
				await new Promise((resolve) => setTimeout(resolve, 200));
				yes.click();
			});
			await t.until(async () => (await t.text("h1")) === "Photos", "the Photos page after the delete");
			t.check(t.harness.calls(DELETE).length === 1, `one post (${t.harness.calls(DELETE).length})`);
		},
	},
	{
		name: "confirm: a post stopped on a weak signal leaves the question working again after 20 seconds",
		phones: ALL,
		async run(t) {
			t.harness.page("/photo", () => photoPageManager());
			t.harness.page("/photos", () => "<!doctype html><h1>Photos</h1>");
			t.harness.answer(DELETE, () => ({ delayMs: 60_000, then: { status: 303, location: "/photos" } }));
			await t.page.clock.install();
			await t.page.goto(`${t.harness.url}/photo`);
			await t.page.click("details.confirm > summary");
			// Stopped by the page itself, in the same step: with a post under way, Chromium's test driver waits for its answer.
			await t.page.evaluate(() => {
				document.querySelector(".confirmpanel .btn.danger").click();
				return new Promise((resolve) => { setTimeout(() => { window.stop(); resolve(); }, 500); });
			});
			t.check(t.harness.calls(DELETE).length === 1 && t.page.url().endsWith("/photo"), "the first post started, and the page still there after Stop");
			t.check(await t.page.locator(".confirmpanel .btn.danger").isDisabled(), "Yes greyed out at first");
			await t.page.clock.fastForward(21_000);
			t.harness.answer(DELETE, () => ({ status: 303, location: "/photos" }));
			await Promise.all([t.page.waitForURL("**/photos", { timeout: 10_000 }), t.page.locator(".confirmpanel .btn.danger").click({ noWaitAfter: true })]);
			t.check(t.harness.calls(DELETE).length === 2, "the second tap posted");
		},
	},
];
