import { describe, expect, it } from "vitest";
import { dropShortTest } from "../../../src/features/live/browser-live-stop.ts";
import { getVideo } from "../../../src/features/videos/videos-repository.ts";
import { runSync } from "../../../src/jobs/sync-videos.ts";
import { jsonBody, makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";
import { seedGame } from "../../helpers/seed.ts";

// A Go live recording Stream says is under a minute, once processed: a test that slipped past End game, dropped for
// good, unless storage holds more than a test could (End game's own rule, live-test-rule.ts).
async function processedShort(storedBytes: number) {
	const deps = createTestDeps();
	await deps.db.prepare("INSERT INTO members (team_id, email, role) VALUES (?, 'sam@x.com', 'filmer')").bind(deps.team.id).run();
	const gameId = await seedGame(deps, { startsAt: "2026-10-15T18:40" });
	const sam = makeClient(deps, "sam@x.com");
	const { videoId } = ((await (await sam(`/api/live/${gameId}/browser`, jsonBody({ mimeType: "video/mp4" }))).json()) as { data: { videoId: number } }).data;
	await sam(`/api/uploads/${videoId}/complete`, jsonBody({ parts: [{ partNumber: 1, etag: "a" }] }));
	const video = (await getVideo(deps.db, deps.team.id, videoId))!;
	deps.originals.sizes.set(video.r2Key!, storedBytes);
	deps.stream.videos.set(video.streamUid!, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 20, encoded: true });
	const deleted = async () => deps.db.prepare("SELECT deleted_at FROM videos WHERE id = ?").bind(videoId).first<string | null>("deleted_at");
	const tests = async () => (await deps.db.prepare("SELECT COUNT(*) AS n FROM admin_log WHERE action = 'live_test'").first<number>("n"));
	return { deps, video, deleted, tests };
}

describe("a Go live recording Stream says is short, once processed", () => {
	it("is kept when storage holds more than two parts' worth: Stream's length alone doesn't delete a game", async () => {
		const { deps, video, deleted } = await processedShort(2 * 8 * 1024 * 1024 + 1);
		await runSync(deps);
		expect(await deleted()).toBeNull();
		expect((await getVideo(deps.db, deps.team.id, video.id))?.status).toBe("ready");
	});
	it("is dropped as a test when storage holds no more than a test would", async () => {
		const { deps, deleted } = await processedShort(2 * 8 * 1024 * 1024);
		await runSync(deps);
		expect(await deleted()).not.toBeNull();
	});
	it("is kept when its file isn't in storage at all: Stream's length alone never deletes a game", async () => {
		const { deps, video, deleted } = await processedShort(1000);
		deps.originals.completed.length = 0;
		await runSync(deps);
		expect(await deleted()).toBeNull();
		expect((await getVideo(deps.db, deps.team.id, video.id))?.status).toBe("ready");
	});
	it("dropped by the queue and the cron at once: the second stops quietly, and the Log has it once", async () => {
		const { deps, video, deleted, tests } = await processedShort(1000);
		expect(await dropShortTest(deps, video, 20)).toBe(true);
		expect(await dropShortTest(deps, video, 20)).toBe(true);
		expect(await deleted()).not.toBeNull();
		expect(await tests()).toBe(1);
	});
});
