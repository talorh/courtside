// Go live's Save what was recorded and Carry on streaming (golive-recover.js): the site can answer "wait" while the
// last of a recording arrives or Stream lets go of the old page; the page asks again until it's ready, counting down.
import { api, HttpError, keepTrying } from "./upload-net.js";

// The site's "wait" answers (Save, Carry on): a part arrived in the last two minutes, or Stream still sees a phone.
const WAITING = {
	sending: "The last of the recording is still arriving (the site waits two minutes after the last part, in case the old page is still sending). Keep this page open.",
	streaming: "The stream from the closed page is still finishing: this takes a minute or two. Keep this page open. (If someone else is now filming this game from another phone, don't carry on.)",
};
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Errors from the site itself, one after another, before the filmer is told: about a minute's worth. */
const SITE_ERRORS = 8;
/** The ask, again and again while the signal is what's wrong. The site answering with an error several times running ends
 * it, so the buttons come back (its maintenance page doesn't: that says when it'll be back). */
function askAgain(path, body, tell) {
	let errors = 0;
	return keepTrying(async () => {
		try {
			return await api(path, body);
		} catch (err) {
			if (!(err instanceof HttpError) || err.status < 500 || err.code === "maintenance") errors = 0;
			else if (++errors >= SITE_ERRORS) return { failed: err };
			throw err;
		}
	}, tell).then((answer) => { if (answer?.failed) throw answer.failed; return answer; });
}

/** Asks the site until it's no longer "wait": the answer. Meanwhile the button counts the wait down ("Carrying on in 1:20…")
 * or says it's getting ready (`readying`), and the panel says why. `tick(text)` hears each count (the Saving screen,
 * over the button). An ask lost on the way is asked again once the wait has begun (or `away`: this phone has just been
 * sending, for minutes maybe), as the filmer may have put the phone down; a first tap that's lost says so at once. */
export async function askUntilReady(path, body, button, doing, readying, tell, tick = () => {}, away = false) {
	const was = button.textContent;
	let waited = away;
	try {
		for (;;) {
			const answer = await (waited ? askAgain(path, body, tell) : api(path, body));
			if (!(answer.status in WAITING)) return answer;
			waited = true;
			tell(WAITING[answer.status]);
			let left = answer.waitLeft ?? answer.retryIn;
			for (let i = 0; i < answer.retryIn; i++) {
				button.textContent = answer.status === "sending" ? `${doing} in ${clock(Math.max(1, left - i))}…` : readying;
				tick(button.textContent);
				await sleep(1);
			}
		}
	} finally {
		button.textContent = was;
	}
}

/** The site's answer to a Save from a page that didn't film the game, when End game left minutes on the phone that did:
 * says where they are, and `button` now offers to save without them. True if that was the answer. */
export function keptElsewhere(answer, button, tell) {
	if (answer?.status !== "elsewhere") return false;
	const n = answer.keptMinutes;
	tell(`Nothing has been saved yet. End game left about ${n} ${n === 1 ? "minute" : "minutes"} of this game on the phone that filmed it, in the browser it filmed in (usually Safari on an iPhone, Chrome on Android). If that phone hasn't sent them, open Go live there and tap Save what was recorded. If this is that phone and browser, they're no longer on it: tap Save without those minutes.`);
	button.textContent = "Save without those minutes";
	return true;
}
