// A clip deleted or kept, a line in the admin Log naming its game and its label; an external app's further part of a
// stream is the game's footage, so its delete says so. The change is made first; a line that can't be written is
// logged and never undoes it. A clip that goes with its video has no line of its own: the video's says it.
import type { TeamDeps } from "../../app/deps.ts";
import type { Member } from "../members/members-repository.ts";
import { logTeamChange } from "../admin/team-log.ts";
import { gameName } from "../games/game-log.ts";
import { getGame } from "../games/games-repository.ts";
import { afterRequest } from "../removals/removal-log.ts";
import { getVideo } from "../videos/videos-repository.ts";
import type { Clip } from "./clips-repository.ts";

/** "Round 6 · vs Riverton Wolves, Fri 20 Nov: “My lad's three”": a clip as the Log names it. */
async function clipName(deps: TeamDeps, clip: Pick<Clip, "videoId" | "label">): Promise<string> {
	const video = await getVideo(deps.db, deps.team.id, clip.videoId);
	const game = video ? await getGame(deps.db, deps.team.id, video.gameId) : null;
	return `${game ? gameName(game) : "that's no longer on the fixture"}: “${clip.label}”`;
}

/** `request`: it answered a removal request (`note`: any sent with a keep). */
export async function logClip(deps: TeamDeps, member: Member, action: "clip_deleted" | "clip_kept", clip: Pick<Clip, "videoId" | "label" | "part">, request?: { note: string }): Promise<void> {
	try {
		const name = await clipName(deps, clip);
		const line = action === "clip_deleted" && clip.part ? "clip_part_deleted" : action;
		await logTeamChange(deps, member.email, line, request ? afterRequest(name, request.note) : name);
	} catch (err) {
		console.error(JSON.stringify({ event: "team_log_failed", teamId: deps.team.id, action, error: String(err) }));
	}
}
