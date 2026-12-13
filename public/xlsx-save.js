// The spreadsheets (the Roster's Export to Excel, a game's coaches' notes) in an iPhone or iPad's Home Screen app, where a
// download opens over the app with no way back to it. There the page gets the file itself and hands it to the share
// menu (share-file.js): Save to Files, or open it in Excel or Numbers. Where the share menu can't take it, the link
// opens in a window of its own, which the app can close. Safari, Android phones and computers keep the plain download.
import { share, shareable } from "./share-file.js";
import { inWebApp, isApple } from "./webapp.js";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The spreadsheet the link gives, named as the site names it (its Content-Disposition). */
async function sheet(href) {
	const res = await fetch(href, { redirect: "manual" });
	// An expired sign-in answers with a redirect to the sign-in page.
	if (res.type === "opaqueredirect") throw Object.assign(new Error("You've been signed out. Reload the page and sign in."), { show: true });
	if (!res.ok) throw new Error(`spreadsheet HTTP ${res.status}`);
	const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "export.xlsx";
	return new File([await res.blob()], name, { type: XLSX });
}

/** A line under the link saying what happened. */
function say(link, text) {
	let hint = link.nextElementSibling;
	if (!hint?.hasAttribute("data-xlsx-hint")) {
		hint = Object.assign(document.createElement("span"), { className: "small" });
		hint.setAttribute("data-xlsx-hint", "");
		hint.setAttribute("role", "status");
		link.after(hint);
	}
	hint.textContent = text;
	hint.hidden = false;
}

/** Shared or closed: the last "tap it again" or trouble no longer applies. */
function clear(link) {
	const hint = link.nextElementSibling;
	if (hint?.hasAttribute("data-xlsx-hint")) Object.assign(hint, { textContent: "", hidden: true });
}

export function setUpSheets() {
	if (!isApple || !inWebApp()) return;
	for (const link of document.querySelectorAll("a[data-xlsx]")) {
		if (!shareable("export.xlsx", XLSX)) {
			Object.assign(link, { target: "_blank", rel: "noopener" });
			continue;
		}
		// One at a time: a second tap while the file is coming does nothing.
		let file = null, busy = false;
		link.addEventListener("click", async (e) => {
			e.preventDefault();
			if (busy) return;
			busy = true;
			try {
				file ??= await sheet(link.href);
				if (await share(file) === "tap again") say(link, "It's ready now: tap it again.");
				else clear(link);
			} catch (err) {
				console.warn(`spreadsheet: ${err}`);
				say(link, err.show ? err.message : "Couldn't get the spreadsheet just now. Check your connection and try again.");
			} finally {
				busy = false;
			}
		});
	}
}

setUpSheets();
