import { describe, expect, it } from "vitest";
import { listClipsForVideo } from "../../../src/features/clips/clips-repository.ts";
import { clipMaker } from "../../../src/features/clips/views/clips-panel.ts";
import { form, makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";
import { seedGame, seedVideo } from "../../helpers/seed.ts";

// Save clip tapped twice: one clip, and the second tap answers as the first did. Times typed on a phone.
const NOW = new Date("2026-10-15T00:00:00.000Z");
async function setup(now = NOW) {
	const deps = createTestDeps(now);
	await deps.db.prepare("INSERT INTO members (team_id, email, name, role) VALUES (?, 'p@x.com', 'Pat', 'watcher')").bind(deps.team.id).run();
	const gameId = await seedGame(deps);
	const videoId = await seedVideo(deps, { gameId, streamUid: "u1" });
	return { deps, gameId, videoId, pat: makeClient(deps, "p@x.com") };
}

describe("a clip saved twice", () => {
	it("is made once: the second post within a minute answers as if it saved", async () => {
		const { deps, gameId, videoId, pat } = await setup();
		const clip = () => pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:15", label: "Steal" }));
		for (const res of [await clip(), await clip()]) {
			expect(res.status).toBe(303);
			expect(res.headers.get("Location")).toBe(`/games/${gameId}?done=clip`);
		}
		expect(deps.clipper.requests).toHaveLength(1);
		expect(await listClipsForVideo(deps.db, deps.team.id, videoId)).toHaveLength(1);
	});
	it("the same times with another label inside the minute is a second clip, not a repeat", async () => {
		const { deps, videoId, pat } = await setup();
		await pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:15", label: "Steal" }));
		await pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:15", label: "Steal, from the bench" }));
		expect(deps.clipper.requests.map((r) => r.name)).toEqual(["Steal", "Steal, from the bench"]);
		// Unlabelled twice is the same clip: both are named by their start time.
		await pat(`/videos/${videoId}/clips`, form({ start: "2:00", end: "2:15", label: "" }));
		await pat(`/videos/${videoId}/clips`, form({ start: "2:00", end: "2:15", label: " " }));
		expect(deps.clipper.requests).toHaveLength(3);
	});
	it("other times, or the same clip a minute on, are new clips", async () => {
		const { deps, videoId, pat } = await setup();
		await pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:15", label: "" }));
		await pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:20", label: "" }));
		expect(deps.clipper.requests).toHaveLength(2);
		deps.now = () => new Date(NOW.getTime() + 61_000);
		await pat(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:15", label: "" }));
		expect(deps.clipper.requests).toHaveLength(3);
	});
	it("the form posts once however many taps, and its times take a colon on a phone's keyboard", () => {
		const out = clipMaker(1, []).__html;
		expect(out).toContain('<form method="post" action="/videos/1/clips" class="clipmaker" data-once>');
		expect(out).not.toContain('inputmode="numeric"');
		expect(out).toContain("Or type the times, like 3:42, or in seconds, like 222.");
	});
});
