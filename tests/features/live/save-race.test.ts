import { describe, expect, it } from "vitest";
import { insertSegment, listSegments, segmentKey } from "../../../src/features/live/recording-segments-repository.ts";
import { getVideo } from "../../../src/features/videos/videos-repository.ts";
import { jsonBody, makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";
import { seedGame } from "../../helpers/seed.ts";

// Two saves of the same carried-on recording at once (Save what was recorded tapped on two phones, or a tap as the
// cron saves it): the second one read the recording before the first moved it on, and must leave the first's save as
// it is. The recording's first segment had nothing in it, so the first whole segment becomes the video's own file.
async function carriedOn(segments: Record<number, number[]>) {
	let now = new Date("2026-10-15T00:00:00Z");
	const deps = createTestDeps();
	(deps as { now: () => Date }).now = () => now;
	const team = deps.team.id;
	await deps.db.prepare("INSERT INTO members (team_id, email, role) VALUES (?, 'sam@x.com', 'filmer'), (?, 'coach@x.com', 'coach')").bind(team, team).run();
	const gameId = await seedGame(deps, { startsAt: "2026-10-15T18:40" });
	const sam = makeClient(deps, "sam@x.com");
	const start = ((await (await sam(`/api/live/${gameId}/browser`, jsonBody({ mimeType: "video/mp4" }))).json()) as { data: { videoId: number } }).data;
	const video = (await getVideo(deps.db, team, start.videoId))!;
	const keys: Record<number, string> = {};
	for (const [n, parts] of Object.entries(segments).map(([n, p]) => [Number(n), p] as const)) {
		keys[n] = segmentKey(video.r2Key!, n);
		const uploadId = await deps.originals.createMultipart(keys[n]!, "video/mp4");
		await insertSegment(deps.db, { teamId: team, videoId: video.id, n, r2Key: keys[n]!, r2UploadId: uploadId, nowIso: now.toISOString() });
		deps.presigner.parts.set(uploadId, parts.map((partNumber) => ({ partNumber, etag: `"e${partNumber}"`, uploaded: now.toISOString() })));
	}
	await deps.db.prepare("UPDATE live_streams SET end_requested_at = ?").bind(now.toISOString()).run();
	now = new Date(now.getTime() + 10 * 60_000);
	/** The first save runs whole the moment the second first asks R2 for a list: the second has read the recording by then. */
	const twoAtOnce = async () => {
		const listParts = deps.presigner.listParts.bind(deps.presigner);
		let first: Promise<Response> | null = null;
		deps.presigner.listParts = async (key, uploadId) => {
			if (!first) { first = makeClient(deps, "coach@x.com")(`/api/live/${gameId}/save`, jsonBody({})); await first; }
			return listParts(key, uploadId);
		};
		const second = await sam(`/api/live/${gameId}/save`, jsonBody({}));
		return { first: await first!, second };
	};
	const status = async (res: Response) => ((await res.json()) as { data?: { status: string } }).data?.status;
	return { deps, video, keys, twoAtOnce, status };
}

describe("two saves of a carried-on recording at once", () => {
	it("the second doesn't make a later segment the video's file over the one the first chose", async () => {
		const { deps, video, keys, twoAtOnce, status } = await carriedOn({ 2: [1], 3: [1] });
		const { first, second } = await twoAtOnce();
		expect(await status(first)).toBe("saved");
		expect(await status(second)).toBe("saved");
		expect(await getVideo(deps.db, deps.team.id, video.id)).toMatchObject({ status: "processing", r2Key: keys[2] });
		expect(await deps.db.prepare("SELECT deleted_at FROM videos").first("deleted_at")).toBeNull();
		expect((await listSegments(deps.db, deps.team.id, video.id)).map((s) => s.r2Key)).toEqual([keys[3]]);
	});
	it("the second, finding nothing left, doesn't delete the video the first saved", async () => {
		const { deps, video, keys, twoAtOnce, status } = await carriedOn({ 2: [1] });
		const { first, second } = await twoAtOnce();
		expect(await status(first)).toBe("saved");
		expect(await status(second)).toBe("saved");
		expect(await getVideo(deps.db, deps.team.id, video.id)).toMatchObject({ status: "processing", r2Key: keys[2] });
		expect(await deps.db.prepare("SELECT deleted_at FROM videos").first("deleted_at")).toBeNull();
		expect(deps.originals.removed).not.toContain(keys[2]);
		expect(await deps.db.prepare("SELECT status FROM live_streams").first("status")).toBe("saved");
	});
	it("both finding nothing: the second says nothing was saved too, not saved", async () => {
		const { deps, video, twoAtOnce, status } = await carriedOn({ 2: [] });
		const { first, second } = await twoAtOnce();
		expect(await status(first)).toBe("nothing");
		expect(await status(second)).toBe("nothing");
		expect(await getVideo(deps.db, deps.team.id, video.id)).toBeNull();
	});
});
