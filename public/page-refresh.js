// A page that checks by itself (layout.ts's refreshSeconds: a game's video on its way, Notifications) reloads on its
// timer, as the browser's own refresh did, but never under someone part way through a form on it (form-busy.js), and
// not while nobody's looking: once a reload is due, it waits, and happens as soon as the page is looked at again and
// nobody's mid form. With scripts off, the page's <noscript> refresh does it.
import { midForm } from "./form-busy.js";

const seconds = Number(document.querySelector('meta[name="refresh-seconds"]')?.content);
let due = false;
const tryReload = () => { if (due && !document.hidden && !midForm()) location.reload(); };
if (seconds > 0) {
	setInterval(() => { due = true; tryReload(); }, seconds * 1000);
	document.addEventListener("visibilitychange", tryReload);
}
