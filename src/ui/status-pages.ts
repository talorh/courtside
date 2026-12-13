import { CLUB } from "../club.ts";
import { html, type SafeHtml } from "../shared/html.ts";
import { layout } from "./layout.ts";

/** The entry card: on a page in the club's deep colour, a white card with the logo and the site's name small at the top,
 * the heading, the body, and a grey footer band when there's one. */
export function card(title: string, body: SafeHtml, footer?: string | SafeHtml): SafeHtml {
	return html`<section class="signin"><div class="card"><div class="pad"><div class="brandrow"><img src="/logo.png" alt="" width="40" height="40"><span>${CLUB.siteName}</span></div>
<h1>${title}</h1>${body}</div>${footer ? html`<div class="foot">${footer}</div>` : ""}</div></section>`;
}

/** A page that's no team's and has no app bar (the sign-in, sign out, errors, Which team?): the card alone on the green page. */
export function entryPage(o: { title: string; scripts?: string[]; preview?: boolean }, heading: string, body: SafeHtml, footer?: string | SafeHtml): SafeHtml {
	return layout({ title: o.title, frame: null, bodyClass: "entry", preview: o.preview, ...(o.scripts ? { scripts: o.scripts } : {}) }, card(heading, body, footer));
}

/** A 401 (a page script's call while signed out gets JSON; a page is sent to /signin by handle-request.ts) offers the sign-in page. */
/** `ray`: the request's Ray ID, a reference to quote that finds its line in the Worker's logs. `back`: a refused form's page
 * on this site, for Go back (public/go-back.js goes back in the browser, so what was typed is still there). */
export function errorPage(status: number, message: string, ray: string | null = null, back: string | null = null): SafeHtml {
	const goBack = back ? html`<a class="btn primary" href="${back}" data-go-back>Go back</a> ` : "";
	return entryPage({ title: `Error ${status}`, ...(back ? { scripts: ["/go-back.js"] } : {}) }, status === 404 ? "Out of bounds" : "Air ball!", html`
<p>${message}</p>${ray ? html`<p><small>Reference ${ray}</small></p>` : ""}<p>${goBack}<a class="btn" href="${status === 401 ? "/signin" : "/"}">${status === 401 ? "Sign in again" : "Back to the start"}</a></p>`);
}
