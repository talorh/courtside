// Go live, End game: the live picture ends, the site is told, and the recording either finishes uploading and becomes
// the game video, or (under a minute, the site's call) is thrown away as a test. The camera closes once it's recorded.
import { endedEarly } from "./golive-saving.js";
import { fillScreen } from "./golive-screen.js";
import { keptAtEnd } from "./golive-status.js";
import { dropKept } from "./golive-kept.js";
import { api, keepTrying } from "./upload-net.js";

/**
 * `s`: the stream's pieces from golive.js ({ live, rec, phone, pause, media, mix, cam, saving, gameId,
 * progress() }).
 */
export async function stopStream(s) {
	s.phone.stop();
	s.pause.end();
	s.live.stop();
	// The Saving screen goes up before the camera leaves full screen (up to 1.5 seconds on Android): over the camera, so
	// nothing shows between them, and before Saved or a failure can arrive.
	let closed = null;
	const closeCamera = () => closed ??= (async () => { s.mix.stop(); s.media.getTracks().forEach((t) => t.stop()); s.saving.show(); await fillScreen(s.cam, false); s.cam.hidden = true; })();
	// Under a minute recorded (pauses left out) the site may call it a test (thrown away, the game free again), so wait
	// for its answer.
	const warn = (err) => console.warn(`stop stream: ${err.message ?? err}`);
	// The phone's watch (golive-watch.js) has stopped, so a failure from here on goes to the site's Log straight away.
	const tell = (what) => api(`/api/live/${s.gameId}/events`, { events: [{ s: 0, what: what.slice(0, 160), p: true }] }, undefined, { keepalive: true }).catch(warn);
	// How it ended goes in the site's Log: End game tapped (the only way it ends; the site also takes "camera" from older
	// pages). keptMinutes: what's still only on this phone, so the site waits for it before saving by itself.
	const body = { recordedSeconds: s.rec.recordedSeconds(), cause: "tapped", keptMinutes: keptAtEnd(s.progress()) };
	const answer = body.recordedSeconds < 60 ? await api(`/api/live/${s.gameId}/end`, body).catch((err) => warn(err) ?? null) : null;
	// Once the site has End game, the Saving screen can say the phone may go: the site waits for what's still on it. It's
	// tried through any outage, as the recording's parts are, and stops only on the site's refusal.
	const ended = answer ? Promise.resolve() : keepTrying(() => api(`/api/live/${s.gameId}/end`, body), warn);
	ended.then(() => s.saving.ended(), (err) => { warn(err); tell(`End game didn't reach the site: ${err.message ?? err}`); });
	// Every part in storage: the site is told nothing is left on the phone (no email, no day's wait), once it has End
	// game, whose own count would otherwise land over it.
	const allSent = () => ended.then(() => api(`/api/live/${s.gameId}/all-sent`, {}, undefined, { keepalive: true })).catch(warn);
	try {
		if (answer?.status === "test") {
			s.rec.cancel();
			await closeCamera();
			return s.saving.test(answer.seconds);
		}
		await s.rec.stop(async () => {
			await closeCamera();
			s.saving.progress(s.progress());
		}, allSent);
		s.saving.saved(endedEarly());
	} catch (err) {
		// Failed before the recording stopped: the camera still closes, or it would cover what to do (Android full screen).
		await closeCamera().catch((e) => warn(e));
		// The site saved it by itself while this page was away (a locked phone): saved, maybe without its last moments.
		if (err.code === "upload_done") {
			await dropKept(s.gameId).catch(warn); // what this phone kept of it can't go up now
			return void s.saving.saved(" The site saved it while this page was away, so the last moments of the game may not be in it.");
		}
		s.saving.failed(err);
		tell(`End game's save failed: ${err.message ?? err}`);
		throw err;
	}
}

/** End game asks first, so a bump can't end the game early: ending it is final (the site won't take this game again). */
export function endGameButtons({ btn, ask, run, pause, end }) {
	btn("stop").onclick = () => { btn("stop").hidden = true; pause().buttons(false); ask.hidden = false; btn("stopno").focus(); };
	btn("stopno").onclick = () => { ask.hidden = true; btn("stop").hidden = false; pause().buttons(true); };
	btn("stopyes").onclick = () => run(btn("stopyes"), async () => { ask.hidden = btn("stop").hidden = true; await end(); }, () => "");
}
