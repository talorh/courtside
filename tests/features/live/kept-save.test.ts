import { describe, expect, it } from "vitest";
import { closeTeam } from "../../../src/features/admin/team-lifecycle-service.ts";
import { runSync } from "../../../src/jobs/sync-videos.ts";
import { jsonBody, makeClient } from "../../helpers/app.ts";
import { filmed } from "../../helpers/kept-recording.ts";

describe("saving a recording when End game left minutes on the phone that filmed it", () => {
	it("from anywhere else, Save says where they are and saves nothing; it saves only when asked to without them", async () => {
		const { deps, sam, later, reached, end, video, save } = await filmed();
		later(60);
		reached([1, 2], 5);
		expect((await end(41)).status).toBe(200);
		later(14 * 60);
		expect(await save(sam)).toEqual({ status: "elsewhere", keptMinutes: 41 });
		expect(await save(makeClient(deps, "coach@x.com"))).toEqual({ status: "elsewhere", keptMinutes: 41 });
		expect((await video()).status).toBe("uploading");
		expect(await save(sam, { without: true })).toEqual({ status: "saved" });
		expect((await video()).status).toBe("processing");
	});
	it("from the page that filmed it (it has sent what it kept first), Save saves", async () => {
		const { sam, later, reached, end, save } = await filmed();
		later(60);
		expect((await end(41)).status).toBe(200);
		reached([1, 2, 3], 0);
		later(3);
		expect(await save(sam, { here: true })).toEqual({ status: "saved" });
	});
	it("once the page that filmed it has sent what it kept, nothing is left on the phone: a Save anywhere else saves", async () => {
		const { deps, sam, later, reached, end, save, video } = await filmed();
		later(60);
		expect((await end(41)).status).toBe(200);
		reached([1, 2, 3], 0);
		// The phone's Save after sending: the site waits for the last part, and the page is closed meanwhile.
		expect(await save(sam, { here: true })).toMatchObject({ status: "sending" });
		expect(await deps.db.prepare("SELECT end_kept_minutes AS kept FROM live_streams").first()).toEqual({ kept: 0 });
		later(3);
		expect(await save(makeClient(deps, "coach@x.com"))).toEqual({ status: "saved" });
		expect((await video()).status).toBe("processing");
	});
	it("with nothing left on the phone, Save saves from anywhere, as before", async () => {
		const { sam, later, reached, end, save } = await filmed();
		later(60);
		reached([1, 2], 5);
		expect((await end(0)).status).toBe(200);
		later(10);
		expect(await save(sam)).toEqual({ status: "saved" });
	});
	it("the cron doesn't save once the phone has asked where to send a part, even at its 24 hours: that counts as the phone sending", async () => {
		const { deps, videoId, sam, later, reached, end, video } = await filmed();
		later(60);
		reached([1, 2], 5);
		expect((await end(41)).status).toBe(200);
		later(24 * 60 - 2);
		expect((await sam(`/api/uploads/${videoId}/part-urls`, jsonBody({ partNumbers: [3] }))).status).toBe(200);
		later(3);
		await runSync(deps);
		expect((await video()).status).toBe("uploading");
		// As with a part that arrived: a day's quiet again from then.
		later(24 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("processing");
	});
	it("End season waits while End game's minutes are still on the phone, until the site saves it by itself", async () => {
		const { deps, later, end } = await filmed();
		later(60);
		expect((await end(41)).status).toBe(200);
		later(60);
		await expect(closeTeam(deps, "sam@saints.example", deps.team, { when: "due", confirmCode: "" })).rejects.toThrow(/a recording still to come from a phone/);
		later(24 * 60);
		await runSync(deps);
		await closeTeam(deps, "sam@saints.example", deps.team, { when: "due", confirmCode: "" });
		expect(await deps.db.prepare("SELECT status FROM teams WHERE id = ?").bind(deps.team.id).first()).toEqual({ status: "closed" });
	});
});
