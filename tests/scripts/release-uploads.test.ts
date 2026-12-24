import { describe, expect, it } from "vitest";
import { insertSegment } from "../../src/features/live/recording-segments-repository.ts";
import { jsonBody, makeClient } from "../helpers/app.ts";
import { createTestDeps } from "../helpers/fakes.ts";
import { seedGame } from "../helpers/seed.ts";
// @ts-expect-error: a plain JS script (scripts/), tested here on its own.
import { busyOnSite, MAINTENANCE_QUIET_MINUTES, UPLOADING_SQL } from "../../scripts/release-checks.mjs";

// The site's own upload code writes what the release reads: when a phone last asked to send a part is all the release
// has to go on, so it must be noted for every kind of upload.
async function phone() {
	let now = new Date("2026-10-15T08:40:00Z");
	const deps = createTestDeps();
	(deps as { now: () => Date }).now = () => now;
	await deps.db.prepare("INSERT INTO members (team_id, email, role) VALUES (?, 'sam@x.com', 'filmer')").bind(deps.team.id).run();
	const gameId = await seedGame(deps, { startsAt: "2026-10-15T18:40" });
	const sam = makeClient(deps, "sam@x.com");
	const post = async (path: string, body: object) => ((await (await sam(path, jsonBody(body))).json()) as { data: { videoId: number } }).data;
	const later = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
	const busy = async (quietMinutes?: number) => busyOnSite({ streams: [], uploads: (await deps.db.prepare(UPLOADING_SQL).all()).results, now, quietMinutes });
	return { deps, gameId, post, later, busy };
}

describe("a release waits for a phone that's sending a video", () => {
	it("a file: for an hour from its last ask, but 2 minutes behind the maintenance page", async () => {
		const { gameId, post, later, busy } = await phone();
		const { videoId } = await post("/api/uploads", { gameId, fileName: "game.mov", fileSize: 900 * 1024 * 1024, contentType: "video/quicktime" });
		later(90);
		expect(await busy()).toEqual([]);
		await post(`/api/uploads/${videoId}/part-urls`, { partNumbers: [1, 2, 3] });
		later(50);
		expect(await busy()).toEqual([`video ${videoId} (game ${gameId}) asked to send a part 50 min ago`]);
		expect(await busy(MAINTENANCE_QUIET_MINUTES)).toEqual([]);
		later(11);
		expect(await busy()).toEqual([]);
	});

	it("a live recording carried on after its page closed: for 15 minutes from any segment's last ask", async () => {
		const { deps, gameId, post, later, busy } = await phone();
		const { videoId } = await post(`/api/live/${gameId}/browser`, { mimeType: "video/mp4" });
		await insertSegment(deps.db, { teamId: deps.team.id, videoId, n: 2, r2Key: "k.2.mp4", r2UploadId: "up-2", nowIso: deps.now().toISOString() });
		later(40);
		expect(await busy()).toEqual([]);
		await post(`/api/uploads/${videoId}/part-urls`, { partNumbers: [1], segment: 2 });
		later(10);
		expect(await busy()).toEqual([`video ${videoId} (game ${gameId}) asked to send a part 10 min ago`]);
		later(6);
		expect(await busy()).toEqual([]);
	});
});
