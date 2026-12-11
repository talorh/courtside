// Bringing a panel into view on a phone, clear of the bar at the top of the page.

/** Scrolls the least that puts the panel on screen, clear of the bar that stays at the top of a phone's page. Where the
 * screen is too short for all of it, its top goes just under the bar, or lower if that's what keeps `first`, its first
 * button, on screen. */
export function bringOnScreen(panel, first) {
	const bar = document.querySelector(".appbar")?.getBoundingClientRect();
	// On a computer the bar runs down the side: nothing covers the top.
	const under = bar && bar.bottom < innerHeight ? Math.max(0, bar.bottom) : 0;
	const box = panel.getBoundingClientRect();
	const top = box.top - under - 8, bottom = box.bottom + 8 - innerHeight;
	const button = first.getBoundingClientRect().bottom + 8 - innerHeight;
	scrollBy(0, bottom > top ? Math.max(top, button) : Math.min(top, Math.max(bottom, 0)));
}
