// The words of the email to the parent who filmed, about the minutes still on their phone (kept-email.ts): plain text,
// and the same in the site's style (ui/email-layout.ts).
import { CLUB } from "../../club.ts";
import { html } from "../../shared/html.ts";
import { formatClock, formatShortDate, localTime } from "../../shared/time.ts";
import { EMAIL, emailCard, emailShell } from "../../ui/email-layout.ts";
import { firstName } from "../admin/welcome-message.ts";
import type { Game } from "../games/games-repository.ts";
import type { Member } from "../members/members-repository.ts";
import { teamLabel } from "../teams/team-code.ts";
import type { Team } from "../teams/team.ts";

export interface KeptFor { team: Pick<Team, "code" | "seasonStart">; filmer: Pick<Member, "name">; game: Game | null; kept: number; host: string; savesAt: Date }

export const KEPT_SUBJECT = "Part of your game video is still on your phone";

// Only the browser that filmed has those minutes, and a Save tapped anywhere else saves the game without them, for
// good. So there's no link: an email app opens links in a browser of its own (Gmail on an iPhone, in Chrome).
const STEPS = (host: string, label: string) => [
	"Use the same phone you filmed with, and get on Wi-Fi.",
	"Open the browser you filmed in yourself, not from this email (usually Safari on an iPhone, Chrome on Android).",
	`Type ${host} into the address bar at the top (don't tap it here), and sign in if it asks. Check the team at the top is ${label}: if not, tap Switch team and choose it.`,
	"Tap Go live: your game is the one shown. Tap Save what was recorded, and keep the page open until it says the video is saved.",
];

/** "8:00pm Fri 16 Oct", in the club's time zone. */
const when = (at: Date) => { const local = localTime(at); return `${formatClock(local.slice(11, 16))} ${formatShortDate(local)}`; };

function lines(k: KeptFor) {
	const game = !k.game ? "your game" : `the game${k.game.opponent ? ` against ${k.game.opponent}` : ""} on ${formatShortDate(k.game.startsAt)}`;
	return {
		hi: `Hi${firstName(k.filmer.name) ? ` ${firstName(k.filmer.name)}` : ""},`,
		what: `When you filmed ${game}, about ${k.kept} ${k.kept === 1 ? "minute" : "minutes"} of it were still on your phone when you tapped End game. They haven't reached the site yet.`,
		deadline: `If they haven't arrived by ${when(k.savesAt)}, the site saves the part it already has, and the rest is lost.`,
		help: "Need a hand? Ask your team manager: replies to this email aren't read.",
	};
}

/** The email: subject, plain text and HTML. */
export function keptEmail(k: KeptFor): { subject: string; text: string; html: string } {
	const label = teamLabel(k.team), l = lines(k), steps = STEPS(k.host, label);
	const text = [l.hi, "", l.what, "", "To send them:", ...steps.map((s, i) => `${i + 1}. ${s}`), "", l.deadline, "", l.help, ""].join("\n");
	const body = emailCard(html`<p style="${EMAIL.p}">${l.hi}</p><p style="${EMAIL.p}">${l.what}</p>
<ol style="${EMAIL.list}">${steps.map((s) => html`<li style="${EMAIL.item}">${s}</li>`)}</ol>
<p style="${EMAIL.p}"><b>${l.deadline}</b></p><p style="${EMAIL.p}">${l.help}</p>`, "To send them");
	return { subject: KEPT_SUBJECT, text, html: emailShell({ title: KEPT_SUBJECT, heading: CLUB.siteName, sub: label, rows: body, footer: `From ${CLUB.siteName}. Private to your team.` }) };
}
