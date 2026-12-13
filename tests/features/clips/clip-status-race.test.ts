import { describe, expect, it } from "vitest";
import { advanceClips } from "../../../src/features/clips/clips-service.ts";
import { form, makeClient } from "../../helpers/app.ts";
import { createTestDeps, type TestDeps } from "../../helpers/fakes.ts";
import { seedGame, seedVideo } from "../../helpers/seed.ts";

// The 5-minute job and a Stream event can be on the same clip at once, and a clip can be deleted while either reads
// Stream: only the run that moves a processing clip on counts it and asks for its HD MP4.
async function processingClip() {
	const deps = createTestDeps();
	const videoId = await seedVideo(deps, { gameId: await seedGame(deps), streamUid: "u1" });
	await makeClient(deps)(`/videos/${videoId}/clips`, form({ start: "1:00", end: "1:20" }));
	return deps;
}
const clip = (deps: TestDeps) => deps.db.prepare("SELECT status, failure_reason AS reason FROM clips WHERE team_id = ?").bind(deps.team.id).first();
/** While the run reads Stream, `sql` happens to the clip (another run, or a delete). */
function meanwhile(deps: TestDeps, sql: string, state: { readyToStream: boolean; state: "ready" | "error"; errorReason: string }) {
	deps.stream.videos.set("clip-1", { ...state, durationSeconds: 20 });
	const details = deps.stream.details.bind(deps.stream);
	deps.stream.details = async (uid: string) => {
		await deps.db.prepare(sql).bind(deps.team.id).run();
		return details(uid);
	};
}
const asks = (deps: TestDeps) => {
	const asked: string[] = [];
	deps.stream.generateDownload = async (uid: string) => void asked.push(uid);
	return asked;
};

describe("a clip moved on by two runs at once, or deleted meanwhile", () => {
	it("one ready by another run first isn't counted again or asked for its HD MP4 twice", async () => {
		const deps = await processingClip();
		meanwhile(deps, "UPDATE clips SET status = 'ready' WHERE team_id = ?", { readyToStream: true, state: "ready", errorReason: "" });
		const asked = asks(deps);
		expect(await advanceClips(deps)).toMatchObject({ clipsReady: 0 });
		expect(asked).toEqual([]);
	});
	it("one deleted while Stream was read stays deleted: not ready, not counted, no HD MP4 asked for", async () => {
		const deps = await processingClip();
		meanwhile(deps, "UPDATE clips SET deleted_at = '2026-10-15T00:00:00.000Z' WHERE team_id = ?", { readyToStream: true, state: "ready", errorReason: "" });
		const asked = asks(deps);
		expect(await advanceClips(deps)).toMatchObject({ clipsReady: 0 });
		expect(asked).toEqual([]);
		expect(await clip(deps)).toMatchObject({ status: "processing" });
	});
	it("one ready by another run isn't then failed by Stream's later answer, or counted as failed", async () => {
		const deps = await processingClip();
		meanwhile(deps, "UPDATE clips SET status = 'ready' WHERE team_id = ?", { readyToStream: false, state: "error", errorReason: "bad" });
		expect(await advanceClips(deps)).toMatchObject({ clipsFailed: 0 });
		expect(await clip(deps)).toEqual({ status: "ready", reason: null });
	});
	it("one Stream no longer has, deleted meanwhile, isn't counted as failed", async () => {
		const deps = await processingClip();
		deps.stream.videos.delete("clip-1");
		const details = deps.stream.details.bind(deps.stream);
		deps.stream.details = async (uid: string) => {
			await deps.db.prepare("UPDATE clips SET deleted_at = '2026-10-15T00:00:00.000Z' WHERE team_id = ?").bind(deps.team.id).run();
			return details(uid);
		};
		expect(await advanceClips(deps)).toMatchObject({ clipsFailed: 0 });
		expect(await clip(deps)).toMatchObject({ status: "processing" });
	});
});
