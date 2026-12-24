import { describe, expect, it } from "vitest";
import { getVideo } from "../../../src/features/videos/videos-repository.ts";
import { runSync } from "../../../src/jobs/sync-videos.ts";
import { jsonBody, makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";
import { seedGame } from "../../helpers/seed.ts";

const ATTEMPT = "4a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";

// Test clock: 2026-10-15T00:00Z = 11am Thursday 15 Oct in the club's time zone; the game is tonight. Sam films it.
async function filmed(attempt?: string) {
	let now = new Date("2026-10-15T00:00:00Z");
	const deps = createTestDeps();
	(deps as { now: () => Date }).now = () => now;
	const team = deps.team.id;
	await deps.db.prepare("INSERT INTO members (team_id, email, role) VALUES (?, 'sam@x.com', 'filmer'), (?, 'alex@x.com', 'filmer'), (?, 'coach@x.com', 'coach')")
		.bind(team, team, team).run();
	const gameId = await seedGame(deps, { startsAt: "2026-10-15T18:40" });
	const sam = makeClient(deps, "sam@x.com");
	const start = (body: object) => sam(`/api/live/${gameId}/browser`, jsonBody({ mimeType: "video/mp4", ...body }));
	const res = await start(attempt ? { attempt } : {});
	const { videoId } = ((await res.json()) as { data: { videoId: number } }).data;
	const video = async () => (await getVideo(deps.db, team, videoId))!;
	const uploadId = (await video()).r2UploadId!;
	const later = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
	/** Parts that reached R2, `minutesAgo` before now. */
	const reached = (numbers: number[], minutesAgo = 10) => deps.presigner.parts.set(uploadId, numbers.map((partNumber) =>
		({ partNumber, etag: `"e${partNumber}"`, uploaded: new Date(now.getTime() - minutesAgo * 60_000).toISOString() })));
	const row = () => deps.db.prepare("SELECT status, cancel_reason FROM live_streams").first<{ status: string; cancel_reason: string | null }>();
	return { deps, gameId, videoId, sam, start, video, uploadId, later, reached, row };
}

const save = (client: ReturnType<typeof makeClient>, gameId: number) => client(`/api/live/${gameId}/save`, jsonBody({}));
const statusOf = async (res: Response) => ((await res.json()) as { data?: { status: string } }).data?.status;

describe("asking Go live to start again after a lost answer", () => {
	it("the same attempt after its recording was deleted elsewhere starts a new recording, not an error at tip-off", async () => {
		const { deps, start, videoId } = await filmed(ATTEMPT);
		await deps.db.prepare("UPDATE videos SET status = 'failed', deleted_at = ?, deleted_reason = 'replaced' WHERE id = ?").bind(deps.now().toISOString(), videoId).run();
		await deps.db.prepare("UPDATE live_streams SET recording_video_id = NULL").run();
		const again = await start({ attempt: ATTEMPT });
		expect(again.status).toBe(201);
		expect(((await again.json()) as { data: { videoId: number } }).data.videoId).not.toBe(videoId);
		// That answer lost as well: the same new recording back.
		expect((await start({ attempt: ATTEMPT })).status).toBe(201);
	});
	it("the same attempt gets the same recording back; anything else is told the game is being filmed", async () => {
		const { deps, gameId, videoId, start } = await filmed(ATTEMPT);
		const again = await start({ attempt: ATTEMPT });
		expect(again.status).toBe(201);
		expect(((await again.json()) as { data: { videoId: number } }).data.videoId).toBe(videoId);
		expect((await start({ attempt: "0a5b6c7d-1e2f-4a3b-8c4d-5e6f7a8b9c0d" })).status).toBe(409);
		expect((await start({})).status).toBe(409);
		expect((await makeClient(deps, "alex@x.com")(`/api/live/${gameId}/browser`, jsonBody({ mimeType: "video/mp4", attempt: ATTEMPT }))).status).toBe(409);
		expect([...deps.originals.created.keys()]).toEqual([expect.stringContaining(`/${ATTEMPT}/live-2026-10-15.mp4`)]);
	});
	it("a reload on a phone without the recording offers the filmer their own recording, and no one else", async () => {
		const { deps, videoId, sam } = await filmed(ATTEMPT);
		const mine = await (await sam("/live")).text();
		expect(mine).toContain(`data-recording="${videoId}" data-mine="1"`);
		expect(mine).toContain("<b>Your recording of this game isn't in this browser</b>");
		for (const other of ["alex@x.com", "coach@x.com"]) {
			const page = await (await makeClient(deps, other)("/live")).text();
			expect(page).toContain(`data-recording="${videoId}"`);
			expect(page).not.toContain('data-mine="1"');
		}
	});
});

describe("saving what was recorded when the phone stopped", () => {
	it("from any phone of the filmer's: R2's parts become the game video, and asking twice is fine", async () => {
		const { deps, gameId, sam, video, reached, row, later } = await filmed();
		later(15);
		reached([1, 2, 3]);
		expect(await statusOf(await save(sam, gameId))).toBe("saved");
		expect(await video()).toMatchObject({ status: "processing", streamUid: "uid-1", r2UploadId: null });
		expect(deps.originals.completed[0]?.parts).toEqual([1, 2, 3].map((n) => ({ partNumber: n, etag: `e${n}` })));
		expect(await row()).toMatchObject({ status: "saved" });
		expect(await statusOf(await save(sam, gameId))).toBe("saved");
		expect(deps.originals.completed).toHaveLength(1);
	});
	it("keeps only the run of parts from the start: a video needs its beginning", async () => {
		const { deps, gameId, sam, reached, later } = await filmed();
		later(15);
		reached([1, 2, 4, 5]);
		await save(sam, gameId);
		expect(deps.originals.completed[0]?.parts.map((p) => p.partNumber)).toEqual([1, 2]);
	});
	it("a recording R2 already made whole (the save that marks it got lost) is saved, by hand or by itself, never deleted", async () => {
		for (const how of ["by hand", "by itself"]) {
			const { deps, gameId, sam, video, uploadId, row, later } = await filmed();
			// R2 finished the upload, so its list of parts is gone, but the site never marked the video uploaded.
			deps.originals.completed.push({ key: (await video()).r2Key!, parts: [1, 2].map((n) => ({ partNumber: n, etag: `e${n}` })) });
			deps.presigner.gone.add(uploadId);
			if (how === "by hand") expect(await statusOf(await save(sam, gameId))).toBe("saved");
			else {
				later(25 * 60);
				await runSync(deps);
			}
			expect(await video(), how).toMatchObject({ status: "processing", streamUid: "uid-1" });
			expect(await row(), how).toMatchObject({ status: "saved" });
			expect(deps.originals.aborted, how).toEqual([]);
		}
	});
	it("a recording under two minutes old with nothing in R2 yet waits: its first part may still be going up on a weak signal", async () => {
		const { deps, gameId, videoId, sam, later } = await filmed();
		later(1);
		expect(((await (await save(sam, gameId)).json()) as { data: object }).data).toEqual({ status: "sending", retryIn: 20, waitLeft: 60 });
		expect((await sam(`/api/uploads/${videoId}/abort`, jsonBody({}))).status).toBe(409);
		expect(await getVideo(deps.db, deps.team.id, videoId)).toMatchObject({ status: "uploading" });
		expect(deps.originals.aborted).toEqual([]);
	});
	it("nothing reached the site: the recording goes and the game is free again", async () => {
		const { deps, gameId, videoId, sam, reached, row, later } = await filmed();
		later(3);
		reached([2, 3]);
		expect(await statusOf(await save(sam, gameId))).toBe("nothing");
		expect(await getVideo(deps.db, deps.team.id, videoId)).toBeNull();
		expect(await row()).toMatchObject({ status: "cancelled", cancel_reason: expect.stringContaining("Nothing from the phone reached the site") });
		expect(deps.originals.aborted).toHaveLength(1);
		expect(await (await sam("/live")).text()).not.toContain(`data-recording="${videoId}"`);
	});
	it("asks the page to wait while a phone is still streaming it or still sending parts; refuses another filmer; a coach can", async () => {
		const { deps, gameId, sam, reached, later } = await filmed();
		later(30);
		reached([1], 1);
		const sending = await save(sam, gameId);
		expect(sending.status).toBe(200);
		expect(((await sending.json()) as { data: object }).data).toEqual({ status: "sending", retryIn: 20, waitLeft: 60 });
		reached([1], 10);
		deps.live.connected.add("live-1");
		expect(((await (await save(sam, gameId)).json()) as { data: object }).data).toEqual({ status: "streaming", retryIn: 20 });
		deps.live.connected.clear();
		expect((await save(makeClient(deps, "alex@x.com"), gameId)).status).toBe(403);
		expect(await statusOf(await save(makeClient(deps, "coach@x.com"), gameId))).toBe("saved");
	});
	it("a recording nothing has come from for 12 hours saves itself; one quiet for less doesn't, so a phone has the night to find Wi-Fi", async () => {
		const { deps, video, later, reached } = await filmed();
		later(10 * 60);
		reached([1, 2], 8 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("uploading");
		// 13 hours old now, but its last part came 11 hours ago.
		later(3 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("uploading");
		later(2 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("processing");
	});
	it("after End game with nothing left on the phone (or a page that doesn't say): 30 quiet minutes and it saves itself", async () => {
		for (const said of [{ keptMinutes: 0 }, {}]) {
			const { deps, gameId, sam, video, later, reached, row } = await filmed();
			later(60);
			expect((await sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 3600, cause: "tapped", ...said }))).status).toBe(200);
			reached([1, 2], 1);
			later(10);
			await runSync(deps);
			expect((await video()).status).toBe("uploading");
			// Half an hour since End game, but the last part arrived 22 minutes ago: still sending.
			reached([1, 2, 3], 1);
			later(21);
			await runSync(deps);
			expect((await video()).status).toBe("uploading");
			later(12);
			await runSync(deps);
			expect(await video()).toMatchObject({ status: "processing", streamUid: "uid-1" });
			expect(deps.originals.completed[0]?.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
			expect(await row()).toMatchObject({ status: "saved" });
		}
	});
	it("after End game with minutes of the game still on the phone, it waits 24 quiet hours, not 12, so the phone has a day to send them", async () => {
		const { deps, gameId, sam, video, later, reached, row } = await filmed();
		later(60);
		expect((await sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 3600, cause: "tapped", keptMinutes: 10 }))).status).toBe(200);
		reached([1, 2], 1);
		// The parent locked the phone and went home: nothing for 23 hours, past the 12 a recording with no End game gets.
		later(23 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("uploading");
		// Back on Wi-Fi the next evening, Go live sends what the phone kept, then the page is closed before it saves.
		reached([1, 2, 3, 4], 0);
		later(24 * 60 - 1);
		await runSync(deps);
		expect((await video()).status).toBe("uploading");
		later(2);
		await runSync(deps);
		expect(await video()).toMatchObject({ status: "processing", streamUid: "uid-1" });
		expect(deps.originals.completed[0]?.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4]);
		expect(await row()).toMatchObject({ status: "saved" });
	});
	it("End game says how many minutes were still on the phone: in the Log, and only the first End game counts", async () => {
		const { deps, gameId, sam, later } = await filmed();
		const end = (body: object) => sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 3600, cause: "tapped", ...body }));
		later(60);
		expect((await end({ keptMinutes: -1 })).status).toBe(400);
		expect((await end({ keptMinutes: 10 })).status).toBe(200);
		expect((await end({ keptMinutes: 0 })).status).toBe(200);
		expect(await deps.db.prepare("SELECT end_kept_minutes AS kept FROM live_streams").first<{ kept: number }>()).toEqual({ kept: 10 });
		const line = await deps.db.prepare("SELECT detail FROM admin_log WHERE action = 'live_ended'").first<{ detail: string }>();
		expect(line?.detail).toMatch(/: End game tapped, with about 10 minutes of the game still on the phone$/);
	});
	it("once stopped, a stream Stream still calls connected isn't live: the game isn't shown live and its recording still saves itself", async () => {
		const { deps, gameId, sam, video, later, reached } = await filmed();
		later(5);
		expect((await sam(`/api/live/${gameId}/end`, jsonBody({}))).status).toBe(200);
		deps.live.connected.add("live-1");
		const lastLive = () => deps.db.prepare("SELECT last_live_at AS at FROM live_streams").first<{ at: string | null }>();
		await runSync(deps);
		expect((await lastLive())?.at).toBeNull();
		later(25 * 60);
		reached([1, 2], 25 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("processing");
	});
	it("saves itself the same once the team's season is closed, which stops nothing on its way", async () => {
		const { deps, video, later, reached, row } = await filmed();
		reached([1, 2], 25 * 60);
		await deps.db.prepare("UPDATE teams SET status = 'closed', closed_at = ?, delete_after = '2027-12-31T13:00:00.000Z' WHERE id = ?").bind(deps.now().toISOString(), deps.team.id).run();
		later(25 * 60);
		await runSync(deps);
		expect((await video()).status).toBe("processing");
		expect(await row()).toMatchObject({ status: "saved" });
	});
	it("Delete it and start again won't delete a recording a phone is still streaming", async () => {
		const { deps, videoId, sam, later } = await filmed();
		later(3);
		deps.live.connected.add("live-1");
		expect((await sam(`/api/uploads/${videoId}/abort`, jsonBody({}))).status).toBe(409);
		deps.live.connected.clear();
		expect((await sam(`/api/uploads/${videoId}/abort`, jsonBody({}))).status).toBe(200);
		expect(await getVideo(deps.db, deps.team.id, videoId)).toBeNull();
	});
});

describe("the filming phone coming back after the site saved the recording by itself", () => {
	it("its next part is refused with upload_done, so the page can say Saved, not Not saved", async () => {
		const { gameId, videoId, sam, reached, later } = await filmed();
		later(15);
		reached([1, 2]);
		expect(await statusOf(await save(sam, gameId))).toBe("saved");
		const res = await sam(`/api/uploads/${videoId}/part-urls`, jsonBody({ partNumbers: [3] }));
		expect(res.status).toBe(409);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe("upload_done");
	});
});

describe("End game arriving after the recording was saved", () => {
	it("End game's background request landing after the phone's own save answers that it's ended, not not found", async () => {
		const { gameId, videoId, sam, row, later } = await filmed();
		later(30);
		expect((await sam(`/api/uploads/${videoId}/complete`, jsonBody({ parts: [{ partNumber: 1, etag: "a" }] }))).status).toBe(200);
		expect(await row()).toMatchObject({ status: "saved" });
		const res = await sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 1700, cause: "tapped" }));
		expect(res.status).toBe(200);
		expect(await statusOf(res)).toBe("ended");
	});
});

describe("a Go live whose answer was lost, then the page reloaded", () => {
	it("the filmer's page names the recording's attempt, so the tab that asked can carry on with it; no one else's does", async () => {
		const { deps, sam } = await filmed(ATTEMPT);
		expect(await (await sam("/live")).text()).toContain(`data-mine="1" data-attempt="${ATTEMPT}"`);
		expect(await (await makeClient(deps, "coach@x.com")("/live")).text()).not.toContain("data-attempt");
	});
});

describe("End game's page saying every part has gone", () => {
	it("clears the minutes End game said were on the phone, so there's no email and no day's wait; only the phone that filmed it, after End game", async () => {
		const { deps, gameId, sam, later } = await filmed();
		const kept = () => deps.db.prepare("SELECT end_kept_minutes FROM live_streams").first<number | null>("end_kept_minutes");
		const allSent = (client: ReturnType<typeof makeClient>) => client(`/api/live/${gameId}/all-sent`, jsonBody({}));
		expect((await allSent(sam)).status).toBe(200); // before End game: nothing to clear, and End game's own count still goes in
		later(30);
		await sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 1700, cause: "tapped", keptMinutes: 3 }));
		expect(await kept()).toBe(3);
		expect((await allSent(makeClient(deps, "alex@x.com"))).status).toBe(403);
		expect(await kept()).toBe(3);
		expect((await allSent(sam)).status).toBe(200);
		expect(await kept()).toBe(0);
	});
	it("a recording R2 already has whole after End game is saved on the next run, not after the day's wait", async () => {
		const { deps, gameId, sam, video, uploadId, row, later } = await filmed();
		later(30);
		await sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 1700, cause: "tapped", keptMinutes: 3 }));
		deps.originals.completed.push({ key: (await video()).r2Key!, parts: [{ partNumber: 1, etag: "e1" }] });
		deps.presigner.gone.add(uploadId);
		later(6);
		await runSync(deps);
		expect(await video()).toMatchObject({ status: "processing" });
		expect(await row()).toMatchObject({ status: "saved" });
	});
});
