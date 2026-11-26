import { describe, expect, it } from "vitest";
import { insertPartClipWrite } from "../../../src/features/clips/clips-repository.ts";
import { gameName } from "../../../src/features/games/game-log.ts";
import { getGame } from "../../../src/features/games/games-repository.ts";
import { form, makeClient, MANAGER } from "../../helpers/app.ts";
import { createTestDeps, type TestDeps } from "../../helpers/fakes.ts";
import { aDayLater } from "../../helpers/purge.ts";
import { seedGame, seedVideo } from "../../helpers/seed.ts";

// Deleting or keeping a clip or a game's video in the admin Log: who did it, to which game, and whether it was for a
// family's removal request (with the team manager's note when they kept it).

const log = async (deps: TestDeps) =>
	(await deps.db.prepare("SELECT admin_email, action, detail FROM admin_log ORDER BY id").all<{ admin_email: string; action: string; detail: string }>()).results;

async function setup() {
	const deps = createTestDeps();
	for (const email of ["p@x.com", "q@x.com"]) {
		await deps.db.prepare("INSERT INTO members (team_id, email, name, role) VALUES (?, ?, '', 'watcher')").bind(deps.team.id, email).run();
	}
	const gameId = await seedGame(deps);
	const videoId = await seedVideo(deps, { gameId, streamUid: "u1", r2Key: "originals/a.mov" });
	const p = makeClient(deps, "p@x.com");
	await p(`/videos/${videoId}/clips`, form({ start: "0:10", end: "0:20", label: "My lad's three" }));
	await p(`/videos/${videoId}/clips`, form({ start: "0:30", end: "0:40", label: "The block" }));
	const game = gameName((await getGame(deps.db, deps.team.id, gameId))!);
	return { deps, videoId, game, p, q: makeClient(deps, "q@x.com"), admin: makeClient(deps) };
}

describe("the Log for deletes and removal requests", () => {
	it("logs a clip deleted by its maker, and one deleted by a team manager", async () => {
		const { deps, game, p, admin } = await setup();
		await p("/clips/1/delete", form({ confirm: "yes" }));
		await admin("/clips/2/delete", form({ confirm: "yes" }));
		expect(await log(deps)).toEqual([
			{ admin_email: "p@x.com", action: "clip_deleted", detail: `${game}: “My lad's three”` },
			{ admin_email: MANAGER, action: "clip_deleted", detail: `${game}: “The block”` },
		]);
		const page = await (await admin("/admin/log?show=videos")).text();
		expect(page).toContain("deleted a highlight clip of Saints B12.1&#39;s game");
		expect(page).toContain("Clip deleted");
	});
	it("logs a clip deleted, or kept, for a removal request, with the note", async () => {
		const { deps, game, q, admin } = await setup();
		await q("/clips/1/removal-requests", form({}));
		await q("/clips/2/removal-requests", form({}));
		await admin("/clip-removal-requests/1/delete-clip", form({ confirm: "yes" }));
		await admin("/clip-removal-requests/2/keep", form({ note: "Spoke to Q, all fine" }));
		expect(await log(deps)).toEqual([
			{ admin_email: MANAGER, action: "clip_deleted", detail: `${game}: “My lad's three” after a removal request` },
			{ admin_email: MANAGER, action: "clip_kept", detail: `${game}: “The block” after a removal request, with the note “Spoke to Q, all fine”` },
		]);
		const page = await (await admin("/admin/log?show=videos")).text();
		expect(page).toContain("kept a clip of Saints B12.1&#39;s game");
		expect(page).toContain("Clip kept");
	});
	it("logs a video deleted, or kept, for a removal request", async () => {
		const { deps, videoId, game, q, admin } = await setup();
		await q(`/videos/${videoId}/removal-requests`, form({}));
		await admin("/removal-requests/1/keep", form({ note: "" }));
		await q(`/videos/${videoId}/removal-requests`, form({}));
		await admin("/removal-requests/2/delete-video", form({ confirm: "yes" }));
		expect(await log(deps)).toEqual([
			{ admin_email: MANAGER, action: "video_kept", detail: `${game} after a removal request` },
			{ admin_email: MANAGER, action: "video_deleted", detail: `${game} after a removal request` },
		]);
		expect(await deps.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'video_deleted'").first<number>("n")).toBe(1);
		const page = await (await admin("/admin/log?show=videos")).text();
		expect(page).toContain("kept Saints B12.1&#39;s video of");
		expect(page).toContain("Video kept");
	});
	it("an external app's further part is logged as the stream's, not a highlight clip", async () => {
		const { deps, game, admin } = await setup();
		await insertPartClipWrite(deps.db, deps.team.id, { videoStreamUid: "u1", label: "Live stream, more from 7:10pm", endSeconds: 2400, streamUid: "part-0", createdBy: null }).run();
		await admin("/clips/3/delete", form({ confirm: "yes" }));
		expect(await log(deps)).toEqual([{ admin_email: MANAGER, action: "clip_part_deleted", detail: `${game}: “Live stream, more from 7:10pm”` }]);
		const page = await (await admin("/admin/log?show=videos")).text();
		expect(page).toContain("deleted part of the external app&#39;s stream of Saints B12.1&#39;s game");
		expect(page).toContain("Stream part deleted");
	});
	it("a clip that goes with its deleted video adds no line of its own: the video's line says it", async () => {
		const { deps, videoId, admin } = await setup();
		await admin(`/videos/${videoId}/delete`, form({ confirm: "yes" }));
		await aDayLater(deps);
		expect(await deps.db.prepare("SELECT COUNT(*) AS n FROM clips WHERE deleted_at IS NULL").first<number>("n")).toBe(0);
		expect((await log(deps)).map((l) => l.action)).toEqual(["video_deleted"]);
	});
});
