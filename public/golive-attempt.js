// Go live's attempt id: asking to start again after a lost answer gets the same recording back (the site finds it by
// this id). It's kept for the game in the tab's sessionStorage from the Go live tap until its answer, so a page reloaded
// after a lost answer asks with the same one, and goes on with the recording that answer would have given, not one the
// site says another tab is filming.
import { stateKey } from "./golive-rec.js";
import { newId } from "./upload-net.js";
import { load } from "./upload-state.js";

const keyFor = (gameId) => `courtside-attempt:${gameId}`;

/** This tab's attempt for the game: the one kept, or a new one, kept for a reload. */
function attemptFor(gameId) {
	try {
		const kept = sessionStorage.getItem(keyFor(gameId));
		if (kept) return kept;
		const fresh = newId();
		sessionStorage.setItem(keyFor(gameId), fresh);
		return fresh;
	} catch (err) {
		console.warn("go live: the attempt can't be kept for a reload", err);
		return newId();
	}
}

function forgetAttempt(gameId) {
	try {
		sessionStorage.removeItem(keyFor(gameId));
	} catch (err) {
		console.warn("go live: the attempt can't be forgotten", err);
	}
}

/**
 * The card's game's attempts. On load a kept id stays only for this tab's own lost start (`lost`): a duplicated tab has
 * a copy of the other's sessionStorage, and mustn't join its recording. `next()`: the id for a Go live tap, kept until
 * `done()`, when its answer has come; a Go live after that (after a test thrown away, say) gets a new one.
 */
export function attempts(card) {
	const gameId = card.dataset.game, lost = ownLostStart(card);
	if (!lost) forgetAttempt(gameId);
	return { lost, next: () => attemptFor(gameId), done: () => forgetAttempt(gameId) };
}

/** The game's recording is this tab's own Go live whose answer was lost before a reload: started with this tab's
 * attempt (the card's data-attempt, given only to its filmer), never recorded here (no note of it), and not ended. Go
 * live then asks again with the same attempt and gets that recording back. */
export function ownLostStart(card) {
	const { game, recording, attempt, ended } = card.dataset;
	if (!attempt || ended === "1" || String(load(stateKey(game))?.videoId) === recording) return false;
	try {
		return sessionStorage.getItem(keyFor(game)) === attempt;
	} catch (err) {
		console.warn("go live: the attempt can't be read", err);
		return false;
	}
}
