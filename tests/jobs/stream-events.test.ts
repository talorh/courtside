import { describe, expect, it, vi } from "vitest";
import { getVideo } from "../../src/features/videos/videos-repository.ts";
import { FetchBudgetSpent } from "../../src/platform/fetch-budget.ts";
import { handleStreamEvents, streamEventUid } from "../../src/jobs/stream-events.ts";
import { createTestDeps } from "../helpers/fakes.ts";
import { seedGame, seedVideo } from "../helpers/seed.ts";
import { addTeam, G14_5 } from "../helpers/two-teams.ts";

// Stream's events through a queue (src/jobs/stream-events.ts): an event names a video; its team's media steps do the
// rest, as the 5-minute job would.
const UID = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const ready = (uid: string, key: "uid" | "id" = "uid") => ({ type: "cf.stream.video_state.ready", source: { type: "stream" }, payload: { [key]: uid, readyToStream: true }, metadata: { eventTimestamp: "2026-12-12T00:00:00Z" } });

describe("which video a Stream event is about", () => {
	it("a video ready or failed: the video it carries (uid, or id)", () => {
		expect(streamEventUid(ready(UID))).toBe(UID);
		expect(streamEventUid(ready(UID, "id"))).toBe(UID);
		expect(streamEventUid({ type: "cf.stream.video_state.errored", payload: { uid: UID } })).toBe(UID);
	});
	it("an HD MP4 made: its videoId", () => {
		expect(streamEventUid({ type: "cf.stream.download.ready", payload: { videoId: UID, status: "ready" } })).toBe(UID);
	});
	it("anything else, or anything that isn't a Stream id, is passed over", () => {
		for (const body of [{ type: "cf.stream.live_input.connected", payload: { uid: UID } }, { type: "cf.stream.video_state.updated", payload: { uid: UID } },
			{ type: "cf.stream.video_state.ready", payload: { uid: "'; DROP TABLE videos" } }, { type: "cf.stream.video_state.ready" }, null, "ready", 7]) {
			expect(streamEventUid(body)).toBeNull();
		}
	});
});

describe("a batch of Stream events", () => {
	it("a video ready: its team's steps mark it ready and ask for the HD MP4 at once", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(UID)])).toMatchObject({ events: 1, teams: 1, errors: [] });
		log.mockRestore();
		expect(await getVideo(deps.db, deps.team.id, id)).toMatchObject({ status: "ready", durationSeconds: 2830 });
		expect(deps.stream.downloads.get(UID)).toBe("inprogress");
	});
	it("the same event twice (Stream may send one again): the video is marked ready once", async () => {
		const deps = createTestDeps();
		const gameId = await seedGame(deps);
		await seedVideo(deps, { gameId, status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		vi.spyOn(console, "log").mockImplementation(() => {});
		await handleStreamEvents(deps, [ready(UID), ready(UID)]);
		await handleStreamEvents(deps, [ready(UID)]);
		vi.restoreAllMocks();
		const { n } = (await deps.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'video_ready'").first<{ n: number }>())!;
		expect(n).toBe(1);
	});
	it("a video this site doesn't hold (staging's, on the shared Stream): nothing runs", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(OTHER), { type: "cf.stream.live_input.connected", payload: { uid: UID } }])).toMatchObject({ teams: 0 });
		vi.restoreAllMocks();
		expect((await getVideo(deps.db, deps.team.id, id))?.status).toBe("processing");
	});
	it("a step that fails is logged and left to the 5-minute job; the batch still counts as handled", async () => {
		const deps = createTestDeps();
		await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.details = async () => { throw new Error("Stream is down"); };
		vi.spyOn(console, "log").mockImplementation(() => {});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const result = await handleStreamEvents(deps, [ready(UID)]);
		expect(result.errors.length).toBeGreaterThan(0);
		expect(errors.mock.calls.some(([line]) => String(line).includes('"event":"stream_event_failed"'))).toBe(true);
		vi.restoreAllMocks();
	});
	it("an HD MP4 made: noted at once", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "ready", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.downloads.set(UID, "ready");
		vi.spyOn(console, "log").mockImplementation(() => {});
		await handleStreamEvents(deps, [{ type: "cf.stream.download.ready", payload: { videoId: UID, status: "ready" } }]);
		vi.restoreAllMocks();
		expect((await getVideo(deps.db, deps.team.id, id))?.hdReadyAt).toBe("2026-10-15T00:00:00.000Z");
	});
	it("a clip ready: marked ready", async () => {
		const deps = createTestDeps();
		const videoId = await seedVideo(deps, { gameId: await seedGame(deps), streamUid: OTHER });
		const clip = await deps.db.prepare(`INSERT INTO clips (team_id, video_id, label, start_seconds, end_seconds, status, stream_uid)
			VALUES (?, ?, 'Steph from deep', 100, 112, 'processing', ?)`).bind(deps.team.id, videoId, UID).run();
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 12 });
		vi.spyOn(console, "log").mockImplementation(() => {});
		await handleStreamEvents(deps, [ready(UID)]);
		vi.restoreAllMocks();
		expect((await deps.db.prepare("SELECT status FROM clips WHERE id = ?").bind(clip.meta.last_row_id).first<{ status: string }>())?.status).toBe("ready");
	});
	it("two teams: an event for one team's video runs that team's steps, not the other's", async () => {
		const deps = createTestDeps();
		const mine = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: OTHER, r2Key: "originals/a.mov" });
		deps.stream.videos.set(OTHER, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		await addTeam(deps.db, G14_5);
		await deps.db.prepare(`INSERT INTO games (team_id, starts_at, competition) VALUES (?, '2026-10-09T18:40', 'VJBL')`).bind(G14_5.id).run();
		const theirs = (await deps.db.prepare(`INSERT INTO videos (team_id, game_id, status, stream_uid, r2_key, original_bytes, uploaded_by, delete_after, created_at)
			VALUES (?, last_insert_rowid(), 'processing', ?, 'originals/b.mov', 1, NULL, '2028-10-14T00:00:00.000Z', '2026-10-11T03:00:00.000Z')`).bind(G14_5.id, UID).run()).meta.last_row_id;
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(UID)])).toMatchObject({ teams: 1, errors: [] });
		vi.restoreAllMocks();
		expect((await getVideo(deps.db, G14_5.id, theirs))?.status).toBe("ready");
		expect((await getVideo(deps.db, deps.team.id, mine))?.status).toBe("processing"); // its own event, or the 5-minute job
	});
	it("a team being deleted (its Stream copies going) is left alone, as the 5-minute job leaves it", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		await deps.db.prepare("UPDATE teams SET status = 'closed', closed_at = '2026-10-01T00:00:00.000Z', delete_after = '2026-10-14T00:00:00.000Z' WHERE id = ?").bind(deps.team.id).run();
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(UID)])).toMatchObject({ teams: 0 });
		vi.restoreAllMocks();
		expect((await getVideo(deps.db, deps.team.id, id))?.status).toBe("processing");
	});
	it("past the batch's outside calls: deferred to the 5-minute job, not a failure", async () => {
		const deps = createTestDeps();
		await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.details = async () => { throw new FetchBudgetSpent(); };
		vi.spyOn(console, "log").mockImplementation(() => {});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(UID)])).toMatchObject({ errors: [], deferred: 1 });
		expect(errors).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});
	it("the 5-minute job marking it ready first (both on it at once): no failure, and it's said once", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		const real = deps.stream.details.bind(deps.stream);
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 2830 });
		// The other run marks it ready between this run's list and its own write.
		deps.stream.details = async (uid: string) => {
			await deps.db.prepare("UPDATE videos SET status = 'ready' WHERE id = ?").bind(id).run();
			return real(uid);
		};
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handleStreamEvents(deps, [ready(UID)])).toMatchObject({ errors: [] });
		vi.restoreAllMocks();
		const { n } = (await deps.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'video_ready'").first<{ n: number }>())!;
		expect(n).toBe(0); // the run that changed it said so
	});
	it("a short upload ready at its preview is ready at once: only a Go live recording waits for the full encode (live-log.test.ts)", async () => {
		const deps = createTestDeps();
		const id = await seedVideo(deps, { gameId: await seedGame(deps), status: "processing", streamUid: UID, r2Key: "originals/a.mov" });
		deps.stream.videos.set(UID, { readyToStream: true, state: "ready", errorReason: "", durationSeconds: 30, encoded: false });
		vi.spyOn(console, "log").mockImplementation(() => {});
		await handleStreamEvents(deps, [ready(UID)]);
		vi.restoreAllMocks();
		expect((await getVideo(deps.db, deps.team.id, id))?.status).toBe("ready");
	});
});
