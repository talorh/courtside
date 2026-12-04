// A game filmed from Go live, for the kept-minutes tests: Sam films it, End game says what's still on the phone.
import { getVideo } from "../../src/features/videos/videos-repository.ts";
import { jsonBody, makeClient } from "./app.ts";
import { createTestDeps } from "./fakes.ts";
import { seedGame } from "./seed.ts";

// Test clock: 2026-10-15T08:00Z = 7pm Thursday 15 Oct in Melbourne; the game tipped off at 6:40pm. Sam films it.
export async function filmed(o: { staging?: boolean } = {}) {
	let now = new Date("2026-10-15T08:00:00Z");
	const deps = createTestDeps();
	(deps as { now: () => Date }).now = () => now;
	if (o.staging) (deps as { config: object }).config = { ...deps.config, staging: true };
	const team = deps.team.id;
	await deps.db.prepare("INSERT INTO members (team_id, email, name, role) VALUES (?, 'sam@x.com', 'Sam Jones', 'filmer'), (?, 'coach@x.com', '', 'coach')")
		.bind(team, team).run();
	const gameId = await seedGame(deps, { startsAt: "2026-10-15T18:40" });
	const sam = makeClient(deps, "sam@x.com");
	const res = await sam(`/api/live/${gameId}/browser`, jsonBody({ mimeType: "video/mp4" }));
	const { videoId } = ((await res.json()) as { data: { videoId: number } }).data;
	const uploadId = (await getVideo(deps.db, team, videoId))!.r2UploadId!;
	const later = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
	const reached = (numbers: number[], minutesAgo = 0) => deps.presigner.parts.set(uploadId, numbers.map((partNumber) =>
		({ partNumber, etag: `"e${partNumber}"`, uploaded: new Date(now.getTime() - minutesAgo * 60_000).toISOString() })));
	const end = (keptMinutes?: number) => sam(`/api/live/${gameId}/end`, jsonBody({ recordedSeconds: 3600, cause: "tapped", ...(keptMinutes === undefined ? {} : { keptMinutes }) }));
	const logged = () => deps.db.prepare("SELECT admin_email AS who, detail FROM admin_log WHERE action = 'kept_emailed'").all<{ who: string; detail: string }>().then((r) => r.results);
	const video = async () => (await getVideo(deps.db, team, videoId))!;
	const save = (client: ReturnType<typeof makeClient>, body: object = {}) => client(`/api/live/${gameId}/save`, jsonBody(body))
		.then(async (r) => ((await r.json()) as { data?: { status: string; keptMinutes?: number } }).data);
	return { deps, gameId, videoId, sam, later, reached, end, logged, video, save };
}
