import type { TeamDeps } from "../../app/deps.ts";
import { conflict, notFound } from "../../app/errors.ts";
import { type Game, listGamesWithVideoStatus } from "../games/games-repository.ts";
import { isFree, requireGame } from "../games/games-service.ts";
import { listOpenLive, wasStreamed } from "../live/live-repository.ts";
import { closeUnusedLive } from "../live/live-service.ts";
import { deleteVideo } from "./video-removal-service.ts";
import { moveVideo } from "./video-writes-repository.ts";
import { getActiveVideoForGame, getVideo, type Video } from "./videos-repository.ts";

export async function requireVideo(db: D1Database, teamId: string, id: number): Promise<Video> {
	const video = await getVideo(db, teamId, id);
	if (!video) throw notFound("Video");
	return video;
}

export async function loadWatch(db: D1Database, teamId: string, gameId: number): Promise<{ game: Game; video: Video | null }> {
	const game = await requireGame(db, teamId, gameId);
	return { game, video: await getActiveVideoForGame(db, teamId, gameId) };
}

/** Where a video can be moved: another of its team's games, not marked No video, without a video (or only a failed one)
 * or a live stream whose video is on its way.
 * Its deletion date is its team's, wherever it goes. */
export async function moveTargets(db: D1Database, teamId: string, from: Game): Promise<Game[]> {
	const streamed = new Set((await listOpenLive(db, teamId)).filter(wasStreamed).map((l) => l.gameId));
	return (await listGamesWithVideoStatus(db, teamId))
		.filter((r) => r.game.id !== from.id && !r.game.noVideo && isFree(r) && !streamed.has(r.game.id)).map((r) => r.game);
}

/** Fixes a video uploaded to the wrong game. The target must not already have a video (one per game); one that failed
 * is cleared out of the way, as an upload does, so the game shows the moved one. */
export async function moveToGame(deps: TeamDeps, videoId: number, targetGameId: number): Promise<void> {
	const { db } = deps, teamId = deps.team.id;
	const video = await requireVideo(db, teamId, videoId);
	// Only a finished video moves: one still uploading (a live recording, say) or processing stays put until it's ready.
	if (video.status !== "ready") throw conflict("The video can be moved once it's ready to watch.");
	const target = await requireGame(db, teamId, targetGameId);
	if (target.noVideo) throw conflict("That game is set to No video. Change that on the Fixture first.");
	const existing = await getActiveVideoForGame(db, teamId, targetGameId);
	if (existing && existing.status !== "failed") throw conflict("That game already has a video. Delete it first.");
	// An external app's stream has no video until it's saved: another one here would make it a clip of that one.
	await closeUnusedLive(deps, targetGameId, "given another video");
	if (existing) await deleteVideo(deps, existing, "replaced");
	await moveVideo(db, teamId, video.id, targetGameId);
}
