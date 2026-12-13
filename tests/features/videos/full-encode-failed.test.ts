import { describe, expect, it } from "vitest";
import { getVideo } from "../../../src/features/videos/videos-repository.ts";
import { trackHdDownloads } from "../../../src/features/videos/hd-downloads.ts";
import type { StreamVideoState } from "../../../src/platform/stream-client.ts";
import { runSync } from "../../../src/jobs/sync-videos.ts";
import { createTestDeps, type TestDeps } from "../../helpers/fakes.ts";
import { seedGame, seedVideo } from "../../helpers/seed.ts";

// Every copy is preview first, so a video is ready (families can watch it) before Stream's full encode is done. That
// encode can still fail; the HD downloads step is what notices, as the video isn't processing any more.

const FAILED: StreamVideoState = { readyToStream: false, state: "error", errorReason: "The video was corrupt.", durationSeconds: -1 };
const PREVIEW: StreamVideoState = { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2400, encoded: false };

/** A ready video on Stream copy u1, with its original; a Go live recording if `live`. Processing began `minutes` ago. */
async function readyVideo(o: { live?: boolean; minutes?: number } = {}) {
	const deps = createTestDeps();
	const gameId = await seedGame(deps);
	const id = await seedVideo(deps, { gameId, streamUid: "u1", r2Key: "originals/b12.1-2026/att-1/game.mp4" });
	const began = new Date(deps.now().getTime() - (o.minutes ?? 10) * 60_000).toISOString();
	await deps.db.prepare("UPDATE videos SET processing_at = ? WHERE team_id = ? AND id = ?").bind(began, deps.team.id, id).run();
	if (o.live) {
		await deps.db.prepare(`INSERT INTO live_streams (team_id, game_id, live_input_uid, status, created_at, recording_video_id, source)
			VALUES (?, ?, 'input-1', 'saved', ?, ?, 'camera')`).bind(deps.team.id, gameId, began, id).run();
	}
	return { deps, id };
}
const count = async (deps: TestDeps, sql: string) => (await deps.db.prepare(sql).bind(deps.team.id).first<number>("n")) ?? 0;
const failedLines = (deps: TestDeps) => count(deps, "SELECT COUNT(*) AS n FROM activity WHERE team_id = ? AND kind = 'video_failed'");
const tickets = (deps: TestDeps) => count(deps, "SELECT COUNT(*) AS n FROM support_requests WHERE ? IS NOT NULL");
/** Runs `run` with console.error and console.warn caught; the video_failed lines it logged. */
async function quietly<T>(run: () => Promise<T>): Promise<{ result: T; failed: unknown[] }> {
	const errors: string[] = [];
	const error = console.error, warn = console.warn;
	console.error = (line: string) => void errors.push(line);
	console.warn = () => {};
	try {
		return { result: await run(), failed: errors.map((l) => JSON.parse(l)).filter((l) => l.event === "video_failed") };
	} finally {
		console.error = error;
		console.warn = warn;
	}
}

describe("a video whose full encode Stream fails after its preview was ready", () => {
	for (const download of ["error", "none"] as const) {
		it(`a Go live recording is sent to be repaired, not failed (HD MP4 ${download})`, async () => {
			const { deps, id } = await readyVideo({ live: true });
			deps.stream.videos.set("u1", FAILED);
			if (download === "error") deps.stream.downloads.set("u1", "error");
			const { result } = await quietly(() => runSync(deps));
			expect(result).toMatchObject({ failed: 0 });
			const video = await getVideo(deps.db, deps.team.id, id);
			expect(video).toMatchObject({ status: "processing", streamUid: null, failureReason: "The video was corrupt.", hdFailedAt: null });
			expect(video?.repairTriedAt).not.toBeNull();
			expect(deps.stream.deleted).toContain("u1");
			expect(await failedLines(deps)).toBe(0);
			expect(await tickets(deps)).toBe(0);
		});

		it(`an upload, which has no repair, fails once: counted, logged and ticketed (HD MP4 ${download})`, async () => {
			const { deps, id } = await readyVideo();
			deps.stream.videos.set("u1", FAILED);
			if (download === "error") deps.stream.downloads.set("u1", "error");
			const first = await quietly(() => runSync(deps));
			const second = await quietly(() => runSync(deps));
			expect(first.result).toMatchObject({ failed: 1 });
			expect(second.result).toMatchObject({ failed: 0 });
			expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "failed", failureReason: "The video was corrupt.", repairTriedAt: null });
			expect([...first.failed, ...second.failed]).toEqual([expect.objectContaining({ videoId: id, streamUid: "u1" })]);
			expect(await failedLines(deps)).toBe(1);
			expect(await tickets(deps)).toBe(1);
			expect(deps.stream.deleted).not.toContain("u1");
		});
	}

	it("an HD MP4 that fails while the full encode is still going waits for the encode, so its failure isn't missed", async () => {
		const { deps, id } = await readyVideo();
		deps.stream.videos.set("u1", PREVIEW);
		deps.stream.downloads.set("u1", "error");
		await quietly(() => runSync(deps));
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "ready", hdFailedAt: null });
		deps.stream.videos.set("u1", FAILED);
		await quietly(() => runSync(deps));
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "failed", hdFailedAt: null });
	});

	it("waits no more than an hour from processing for the encode: then the HD MP4 is taken as failed, as before", async () => {
		const { deps, id } = await readyVideo({ minutes: 61 });
		deps.stream.videos.set("u1", PREVIEW);
		deps.stream.downloads.set("u1", "error");
		await quietly(() => runSync(deps));
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "ready", hdFailedAt: deps.now().toISOString() });
	});

	it("a video with no processing time waits from when it was added, so not for ever", async () => {
		const { deps, id } = await readyVideo();
		await deps.db.prepare("UPDATE videos SET processing_at = NULL, created_at = '2026-10-14T23:00:00.000Z' WHERE team_id = ? AND id = ?").bind(deps.team.id, id).run();
		deps.stream.videos.set("u1", PREVIEW);
		deps.stream.downloads.set("u1", "error");
		await quietly(() => runSync(deps));
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "ready", hdFailedAt: deps.now().toISOString() });
	});

	it("a Go live recording repaired hours after it began isn't judged a test on its repaired copy's preview", async () => {
		let now = new Date("2026-10-15T00:00:00Z");
		const { deps, id } = await readyVideo({ live: true, minutes: 120 });
		(deps as { now: () => Date }).now = () => now;
		deps.stream.videos.set("u1", FAILED);
		deps.stream.downloads.set("u1", "error");
		await quietly(() => runSync(deps));
		await quietly(() => runSync(deps));
		now = new Date(now.getTime() + 5 * 60_000);
		const key = (await getVideo(deps.db, deps.team.id, id))!.r2Key!.replace(/\.mp4$/, ".repaired.mp4");
		deps.originals.puts.set(key, { body: "repaired", contentType: "video/mp4", custom: {}, uploaded: now.toISOString() });
		await quietly(() => runSync(deps));
		const sent = (await getVideo(deps.db, deps.team.id, id))!;
		expect(sent).toMatchObject({ status: "processing", r2Key: key });
		deps.stream.videos.set(sent.streamUid!, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 30, encoded: false });
		now = new Date(now.getTime() + 5 * 60_000);
		await quietly(() => runSync(deps));
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "processing" });
	});

	it("a video waiting on its encode doesn't hold up the others for more than the hour", async () => {
		const deps = createTestDeps();
		const ids: number[] = [];
		for (let i = 0; i < 6; i++) {
			const id = await seedVideo(deps, { gameId: await seedGame(deps, { startsAt: `2026-10-0${i + 1}T11:40` }), streamUid: `u${i}` });
			ids.push(id);
			deps.stream.videos.set(`u${i}`, i < 5 ? PREVIEW : { ...PREVIEW, encoded: true });
			deps.stream.downloads.set(`u${i}`, i < 5 ? "error" : "ready");
		}
		const began = new Date(deps.now().getTime() - 61 * 60_000).toISOString();
		await deps.db.prepare("UPDATE videos SET processing_at = ? WHERE team_id = ?").bind(began, deps.team.id).run();
		await quietly(() => runSync(deps));
		await quietly(() => runSync(deps));
		expect((await getVideo(deps.db, deps.team.id, ids[5]!))?.hdReadyAt).not.toBeNull();
	});
});

describe("a video failed after its preview by one run only", () => {
	const cases: Array<[string, string]> = [
		["deleted meanwhile", "UPDATE videos SET deleted_at = '2026-10-15T00:00:00.000Z' WHERE team_id = ?"],
		["moved to another Stream copy meanwhile", "UPDATE videos SET stream_uid = 'u2' WHERE team_id = ?"],
		["failed by another run meanwhile", "UPDATE videos SET status = 'failed', failure_reason = 'Another run' WHERE team_id = ?"],
	];
	for (const [what, sql] of cases) {
		it(`isn't failed again, logged, counted or ticketed when ${what}`, async () => {
			const { deps, id } = await readyVideo();
			deps.stream.videos.set("u1", FAILED);
			deps.stream.downloads.set("u1", "error");
			const details = deps.stream.details.bind(deps.stream);
			deps.stream.details = async (uid: string) => {
				await deps.db.prepare(sql).bind(deps.team.id).run();
				return details(uid);
			};
			const before = { ...(await deps.db.prepare("SELECT status, failure_reason FROM videos WHERE id = ?").bind(id).first()) };
			const { result, failed } = await quietly(() => trackHdDownloads(deps));
			expect(result).toMatchObject({ failed: 0, errors: [] });
			expect(failed).toEqual([]);
			expect(await failedLines(deps)).toBe(0);
			expect(await tickets(deps)).toBe(0);
			const after = await deps.db.prepare("SELECT status, failure_reason FROM videos WHERE id = ?").bind(id).first();
			expect(after?.failure_reason).toBe(sql.includes("Another run") ? "Another run" : before.failure_reason);
			if (!sql.includes("'failed'")) expect(after?.status).toBe("ready");
		});
	}
});
