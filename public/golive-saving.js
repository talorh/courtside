// Go live, after End game or a reopened page's Save: the Saving screen. It fills the phone (people closed the small
// panel it was before, mid-save), says not to close the page, how much is left and roughly how long, and turns to a
// big Saved before Done lets the page show again.
import { BEHIND_MINUTES, onPhoneMinutes } from "./golive-status.js";
import { askNameHtml } from "./team.js";

const mb = (bytes) => `${Math.ceil(bytes / 1e6).toLocaleString("en-AU")} MB`;
const minutesWord = (n) => `${n} ${n === 1 ? "minute" : "minutes"}`;
// The speed comes from the last few parts to land (one at a time, 8 MB each: on a weak signal a part can take minutes),
// over at least this long.
const RATE_PARTS = 4, RATE_MIN_MS = 10_000;

/** Minutes left at the speed `samples` ({ at, sent }, one a part landing, in time order) show, or null while there's
 * too little to go on. */
export function minutesLeft(samples, toGo) {
	const first = samples[0], last = samples.at(-1);
	if (!first || last.at - first.at < RATE_MIN_MS || last.sent <= first.sent) return null;
	return Math.max(1, Math.ceil(toGo / ((last.sent - first.sent) / (last.at - first.at)) / 60_000));
}

/** The words for the progress of End game's save (golive-rec.js's progress): { nums, body }, as HTML. `ended`: End
 * game has reached the site, so it waits for what's still on the phone and the filmer may go. */
export function savingWords(p, minutes, ended = false) {
	const toGo = p.waitingBytes + (p.earlierBytes ?? 0);
	const nums = toGo > 0 ? `${mb(toGo)} to go${minutes ? `, about ${minutesWord(minutes)} at this speed` : ""}.` : "Finishing…";
	// What's still to send is only on this phone (kept there if the page closes). End game told the site so, and it
	// waits 24 hours for them before saving what reached it by itself (recording-save-service.ts).
	const behind = onPhoneMinutes({ waitingBytes: p.waitingBytes, earlierBytes: p.earlierBytes, bytesPerMinute: p.bytesPerMinute });
	const left = `About ${minutesWord(behind)} of the game are still only on this phone. On Wi-Fi it's quicker.`;
	const body = behind < BEHIND_MINUTES ? "Nearly there. Keep the phone unlocked until it says Saved."
		: ended ? `${left} <b>Have to go?</b> They stay on this phone: within 24 hours of End game, open Go live on this phone, in this browser, and tap <b>Save what was recorded</b>. They're sent first.`
			: `${left} End game hasn't reached the site yet: keep this page open until it says Saved.`;
	return { nums, body };
}

export function savingScreen(card) {
	// Found when first needed: a page that never saves needn't have it.
	let box, title, lead, nums, text, tick, done, bar;
	const find = () => {
		if (box) return;
		box = card.querySelector("[data-saving]");
		const q = (name) => box.querySelector(`[data-saving-${name}]`);
		[title, lead, nums, text, tick, done, bar] = [q("title"), q("lead"), q("nums"), q("text"), q("tick"), q("done"), box.querySelector("progress")];
	};
	const up = () => {
		box.hidden = false;
		document.documentElement.classList.add("savefull");
	};
	// Saved, failed or a test is the last word: nothing after it (a progress update, or show() from a camera slow to
	// leave full screen) puts "Saving the video" back.
	let finished = false, samples = [], lastSent = null, ended = false, last = null;
	const finish = (heading, leadText, button, onDone) => {
		find(); up();
		finished = true;
		title.textContent = heading;
		lead.textContent = leadText;
		nums.textContent = "";
		box.classList.add("over");
		done.textContent = button;
		done.hidden = false;
		done.onclick = onDone;
	};
	const screen = {
		/** Fills the screen, saying it's saving: the page behind stays where it was. Already up: changes nothing. */
		show() {
			find();
			if (!box.hidden) return;
			finished = false; samples = []; lastSent = null;
			title.textContent = "Saving the video";
			lead.textContent = "Don't close this page or lock the phone.";
			nums.textContent = text.textContent = "";
			tick.hidden = done.hidden = true;
			bar.hidden = false;
			bar.removeAttribute("value"); // moving, with no amount, until there's progress to show
			box.classList.remove("over", "good");
			up();
			title.focus({ preventScroll: true });
		},
		close() {
			if (!box || box.hidden) return;
			box.hidden = true;
			document.documentElement.classList.remove("savefull");
		},
		/** End game's upload progress from golive-rec.js, once the recording has stopped (totalParts known). */
		progress(p) {
			if (!box || box.hidden || finished || !p?.totalParts) return;
			bar.max = p.totalParts;
			bar.value = p.uploadedParts;
			// The first figure seen is where it stood: a part already part way up when it ended mustn't count as fast.
			const sent = p.sentBytes ?? 0;
			if (lastSent !== null && sent > lastSent) samples = samples.concat({ at: Date.now(), sent }).slice(-RATE_PARTS);
			if (lastSent === null || sent > lastSent) lastSent = sent;
			last = p;
			const words = savingWords(p, minutesLeft(samples, p.waitingBytes + (p.earlierBytes ?? 0)), ended);
			nums.textContent = words.nums;
			text.innerHTML = words.body;
		},
		/** End game has reached the site: the words say the filmer may go, now and from here on. */
		ended() { ended = true; if (last) screen.progress(last); },
		/** A reopened page's Save: with `p` ({ sent, count }), sending what the phone kept (golive-kept.js); without,
		 * why the site is waiting (golive-ask.js). */
		sending(words, p) {
			if (!box || finished) return;
			if (!p) return void (text.textContent = words);
			nums.textContent = words;
			bar.max = p.count; bar.value = p.sent;
			text.textContent = "On Wi-Fi it's quicker. Keep the phone unlocked until it says Saved.";
		},
		/** The site's wait counting down ("Saving in 1:20…"). */
		waiting(words) {
			if (box && !finished) nums.textContent = words;
		},
		saved(more = "") {
			finish("Saved", "You can close this page now.", "Done", () => screen.close());
			bar.hidden = false;
			bar.max = bar.max || 1; bar.value = bar.max;
			tick.hidden = false;
			box.classList.add("good");
			text.innerHTML = `Saved! The game will be ready in Watch games in about 20 to 25 minutes.${more}`;
			// Done gets the focus without the screen scrolling to it: Saved and its tick stay at the top.
			done.focus({ preventScroll: true });
			box.scrollTop = 0;
		},
		failed(err) {
			finish("Not saved", "Read what to do below.", "Reload the page", () => location.reload());
			bar.hidden = true; // not still moving under Not saved
			// Signed out mid-game, the parts recorded since couldn't be sent; what reached the site can still be saved.
			text.textContent = err.status === 401
				? "You've been signed out, so the rest of the video couldn't be sent. Reload the page, sign in with the code from your email, then tap Save what was recorded."
				: `The video couldn't be saved: ${err.message.replace(/\.$/, "")}. Reload the page, then tap Save what was recorded.`;
		},
		test(seconds) {
			finish("Not saved", "It was a test.", "Reload the page", () => location.reload());
			bar.hidden = true;
			text.innerHTML = `That was only ${seconds} seconds, so it was treated as a test and not saved. The game can still be streamed: reload the page when you're ready.`;
		},
	};
	return screen;
}

/** End game's Saved: the line for a game ended before the final buzzer. */
export const endedEarly = () => ` Ended before the final buzzer? Record the rest with the phone's Camera app and send it to ${askNameHtml()} afterwards.`;
