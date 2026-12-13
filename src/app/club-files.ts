// The two files that are made from the club's config rather than kept in public/: the club's colours as a
// stylesheet (every page links /club.css before app.css, whose other tokens are the same for every club) and the
// Home Screen manifest (the site's name and colours). Open to anyone, like the sign-in page's own files.
import { CLUB, type ClubColors } from "../club.ts";
import { BASE_HEADERS } from "./respond.ts";

// White words on a fill (buttons, tags, badges) need 4.5:1 (WCAG AA). A club's own button colour is used as it is when
// white reads well enough on it, and otherwise darkened just until it does, so any club's colours work.
const MIN_CONTRAST = 4.5;
const channel = (hex: string, at: number) => {
	const v = parseInt(hex.slice(at, at + 2), 16) / 255;
	return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
/** How well white words read on `hex` (#RRGGBB): 1 (not at all) to 21. */
export const whiteContrast = (hex: string) => 1.05 / (0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5) + 0.05);
/** `hex` mixed towards black: 0 leaves it, 1 is black. */
const darker = (hex: string, by: number) => `#${[1, 3, 5].map((at) => Math.round(parseInt(hex.slice(at, at + 2), 16) * (1 - by)).toString(16).padStart(2, "0")).join("")}`;

/** The fill under white words, from the club's button colour, and its hover a shade darker (never the lighter ink). */
export function buttonFills(button: string): { fill: string; hover: string } {
	let fill = button;
	for (let by = 0.02; whiteContrast(fill) < MIN_CONTRAST; by += 0.02) fill = darker(button, by);
	return { fill, hover: darker(fill, 0.13) };
}

const tokens = (c: ClubColors) => {
	const { fill, hover } = buttonFills(c.button);
	return `--bar:${c.bar};--bar-line:${c.bar};--club:${c.button};--club-ink:${c.buttonInk};--club-soft:${c.soft};--btn-fill:${fill};--btn-fill-hover:${hover}`;
};

/** The club's colour tokens, light and dark, in the shape app.css expects (an explicit theme choice wins both ways). */
export function clubCss(): string {
	const { light, dark } = CLUB.colors;
	return `:root{${tokens(light)}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${tokens(dark)}}}
:root[data-theme="dark"]{${tokens(dark)}}
`;
}

/** The web app manifest: the site's name, its deep colour behind the launch screen, the icons in public/. */
export function manifest(): string {
	return JSON.stringify({
		id: "/", name: CLUB.siteName, short_name: CLUB.siteName, start_url: "/?app", scope: "/", display: "standalone",
		background_color: CLUB.colors.light.bar, theme_color: CLUB.colors.light.bar,
		icons: [
			{ src: "/icon-192.png", sizes: "192x192", type: "image/png" },
			{ src: "/icon-512.png", sizes: "512x512", type: "image/png" },
			{ src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
		],
	}, null, 2);
}

const FILES: Record<string, () => { body: string; type: string }> = {
	"/club.css": () => ({ body: clubCss(), type: "text/css; charset=utf-8" }),
	"/manifest.webmanifest": () => ({ body: manifest(), type: "application/manifest+json" }),
};

/** The response for a GET or HEAD of one of these files; null for anything else. Cached a day: a colour change is a deploy. */
export function clubFile(req: Request, url: URL): Response | null {
	const file = FILES[url.pathname];
	if (!file || (req.method !== "GET" && req.method !== "HEAD")) return null;
	const { body, type } = file();
	return new Response(body, { headers: { ...BASE_HEADERS, "Content-Type": type, "Cache-Control": "public, max-age=86400" } });
}
