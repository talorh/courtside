import type { TeamDeps } from "../../app/deps.ts";
import { conflict } from "../../app/errors.ts";
import { softDeleteGame } from "../games/games-repository.ts";
import { requireGame } from "../games/games-service.ts";
import { getOpenLiveForGame } from "../live/live-repository.ts";
import { closeLiveForGame, isBroadcasting } from "../live/live-service.ts";
import { refuseWhileStillComing } from "./upload-abort-service.ts";
import { deleteVideo } from "./video-removal-service.ts";
import { listVideosForGame } from "./videos-repository.ts";

/**
 * Team managers only: deletes a game together with all its footage (Stream copies, originals, unfinished uploads, clips).
 * Refused while it's still being filmed; its live stream is closed, so nothing more can stream to it.
 * Like any video a person deletes, the footage is kept a day in case it was a mistake, then the cron removes it.
 */
export async function deleteGameWithFootage(deps: TeamDeps, gameId: number): Promise<void> {
	const { db } = deps;
	await requireGame(db, deps.team.id, gameId);
	const videos = await listVideosForGame(db, deps.team.id, gameId);
	for (const video of videos) await refuseWhileStillComing(deps, video);
	const live = await getOpenLiveForGame(db, deps.team.id, gameId);
	if (live?.source === "app" && await isBroadcasting(deps, live)) {
		throw conflict("This game is still being streamed from an external app, so it can't be deleted. End the game on Go live first.");
	}
	await closeLiveForGame(deps, gameId);
	for (const video of videos) await deleteVideo(deps, video, "admin");
	await softDeleteGame(db, deps.team.id, gameId, deps.now().toISOString());
}
