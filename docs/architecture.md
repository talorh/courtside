# How the site works

This is for anyone changing the code. `docs/spec.md` says what the site does; this says how. It's kept current: a
change to how something works changes this file in the same commit.

The whole site is one Cloudflare Worker. It renders the pages on the server and answers a small JSON API for the
upload, Go live and Photos pages and Ask Virtual Team Manager. The data lives in D1, uploaded originals in R2, playback copies
in Stream, and photos in Cloudflare Images. Everything sits behind the site's own sign-in on saints.example, with the zone's
DDoS protection, WAF and rate limiting in front, and all of it runs in one Cloudflare account, Courtside.

It serves several teams: one Worker and one database, every row with its team,
and the same addresses for every team, with the site remembering which team each person is looking at.

```mermaid
flowchart TD
 B["Browser"] -->|"email code, then a session cookie"| A["WAF, rate limits"]
 A --> W["Worker: courtside"]
 C["Cron: every 5 minutes, and 3am"] --> W
 W -->|"binding"| D[("D1: courtside")]
 W -->|"binding: starts and finishes uploads"| R[("R2: courtside-originals")]
 W -->|"REST API: copies, clips, live inputs"| S["Stream"]
 W -->|"binding: stores photos, signs links"| I["Images"]
 W -->|"binding"| AI["Workers AI"]
 W -->|"binding"| E["Email Sending"]
 S -->|"pulls the original"| R
 S -->|"events: ready, failed, HD MP4 made"| Q["Queues: Stream's events"]
 Q -->|"a batch to the queue handler"| W
 B -.->|"pre-signed upload parts"| R
 B -.->|"live picture, watching, downloads"| S
 B -.->|"signed links"| I
```

Solid lines are the Worker's own calls. Dotted ones are the browser going straight to R2, Stream or Images, on links
the Worker hands out (pre-signed or signed, and short-lived), so big files never pass through the Worker.

A few ideas hold the whole thing together:

- **Pages are plain.** Server-rendered HTML and small page scripts, no framework, no build step for the browser.
- **The site signs people in, and the teams' lists decide what they can do.** A code by email, only for an address on
 a team's list, then a 30-day session per device (`src/auth/`). The Worker checks the team's list on every request, so
 removing someone works straight away, and roles come only from D1.
- **One database, every row with its team.** Every query names `team_id`, apart from a short list of site-wide ones
 in `scripts/rules.mjs`, each with its reason.
- **Big media never passes through the Worker.** Phones upload straight to R2 on pre-signed links; Stream pulls the
 original from there. Photos are the one exception: a few megabytes each, checked on the way in.
- **Events through a queue, polling as the backstop.** Stream's events (a video or clip ready or failed, an HD MP4
 made) come to the Worker through a queue in the account, and a job every 5 minutes asks Stream how things are going
 in case one never comes. Nothing outside needs a public way in.
- **Everything is safe to run twice.** Jobs read the current state each time, and the phone's retries are answered as
 done when they already worked. So is a double tap: the same form from the same person again within a minute (Add
 game, Support's Send, a reply on a ticket, an admin's reply or note, Email it again for a team's welcome, Add a
 person) is answered as done, with no second game, ticket, reply, email or Log line, each checked in the statement
 that writes it (`teams.welcome_sent_at` for the welcome). Add a person for someone already on the list just as asked
 is done too; any other role is still refused. On the page, `public/confirm.js` posts a question's Yes, and every form
 marked `data-once`, once, however many taps.

## What happens on a request

```mermaid
flowchart TD
 R["A request"] --> E["The edge: DDoS, WAF, human check, rate limits"]
 E --> O{"A write from another site?"}
 O -->|"yes"| X["Refused"]
 O -->|"no"| L{"The spinner, the sign-in pages, or their files?"}
 L -->|"yes"| SP["Answered before any sign-in"]
 L -->|"no"| J["The session cookie looked up, the email read"]
 J -->|"none"| SI["A page: to /signin, and back after the code. A script's call: 401"]
 J --> F{"A static file?"}
 F -->|"yes"| AS["Served from the ASSETS binding"]
 F -->|"no"| V["Who's asking: their teams, and whether they're an admin"]
 V --> CT["Their current team, from a cookie"]
 CT --> AD{"/admin?"}
 AD -->|"yes"| AA["The admin area: site admins only"]
 AD -->|"no"| S{"Which team?, switching, or View as?"}
 S -->|"yes"| SO["The site's own pages"]
 S -->|"no"| T{"Do they have a team?"}
 T -->|"no"| NT["Which team?, the admin area, or not on a list"]
 T -->|"yes"| G["A write must say its team"]
 G --> M["Their membership, and a closed team's read-only rule"]
 M --> H["The route: role check, then its handler"]
```

1. **The edge.** DDoS protection, the WAF's managed rules, a list of allowed methods, a human check (Turnstile's
 managed challenge on page loads until someone's signed in, told by the `courtside_session` cookie; never on `/api/*`,
 static files or WhatsApp's link previews, which get the sign-in page's preview card), and rate limiting.
2. **The Worker's first checks.** The Worker answers only on its own address (`siteHost` in `app/config.ts`, from
 `SITE_HOST`: the club's domain, staging's on staging, localhost in `cf dev`): any other name that reaches it, such
 as a version's workers.dev preview URL, is outside the zone's WAF, rate limit, human check and maintenance page, so
 it gets a bare 404 with no page and no cookie. Then a write (anything but GET or HEAD) from another site is refused
 before anything else. The spinner (below), `security.txt` (`app/security-txt.ts`: where to report a security problem, the one page
 anyone can read), the sign-in's own pages (`/signin`, `/signin/code`, `/signout`, `/signin/whoami`:
 `features/signin/`) and the few files they need (`app/static-files.ts`) are answered without a sign-in. Then the
 session cookie is hashed and looked up (`auth/session.ts`), and the email read from its row; without a live session
 a page is sent to `/signin?next=…` (and comes back after the code), and a page script's call gets 401 JSON, which it
 shows as its own sign-in note. Static files come next, from the `ASSETS` binding: the Worker runs before them, so
 they need the sign-in too. See **Signing in**, below.
3. **Opening the site** (`/?app`, the Home Screen app's start address, or `/` opened from outside the site) gets the
 spinner page at once, before any sign-in or lookup (`src/app/landing.ts`). It then opens Home in its own place, so
 the app never shows a white screen (and Home asks for the sign-in if there's none).
4. **Who's asking** (`src/auth/viewer.ts`): their memberships in every team that isn't deleted, and whether they're a
 site admin, in one D1 round trip. An admin's hidden memberships count only while they're still an admin.
5. **The current team** (`src/app/current-team.ts`). For an admin, `admin_team` (a visit to a team they aren't in, for
 this browser session only) comes first. Otherwise the `team` cookie (kept a year) when it names a team they're in;
 else their only team, or their only current one when their other teams' seasons are over; else they choose.
6. **The admin area** (`/admin` and everything under it, and `/changelog`, its old address) is for site admins only,
 and comes before anything of a team's: anyone else gets "Page not found", whether they asked for a page or posted
 a form. It has its own router (`src/app/admin-router.ts`) and its own frame, made once a request: who's asking,
 their current team, and the counts beside Insights and Support.
7. **The site's own pages**: Which team? (`/teams`) and switching (`POST /teams/switch`, back to a page on this site
 with `next`), and View as (`POST /view-as` and `/view-as/stop`, admins only). Which team? opens the team straight
 away when there's only one to choose, and gives an admin Open Admin beneath every team.
8. **No team?** Someone in several teams goes to Which team?, an admin in none to the admin area (Which team? too, when
 the site has no team to pick: a new install), and anyone else gets the "not on a team's list" page (403). The first
 admins come from the first deploy: `npm run staging` and `npm run release` make `deploy.config.ts` `firstAdmins`
 admins while the admins table has no row at all (`scripts/first-admin.mjs`), so a removed admin stays removed.
9. **A write must say its team** (`src/app/team-guard.ts`). Every post form carries `_team` (`layout` adds it to
 every form written `method="post"`) and every page script call sends `X-Courtside-Team` (`upload-net.js`, `ask.js`).
 A form for a team other than the current one is refused (409, "reload"). A page script's write runs as its page's
 team when the person can open it, so an upload or a live stream survives switching team in another window. A write
 that names no team (a page from before multi-team) asks for a reload. Every form or JSON body is read up to 2 MB
 (`MAX_BODY_BYTES` in `src/shared/validation.ts`, well above the biggest a page sends) and refused (413) by its
 `Content-Length`, or once that much has been read (sent in chunks, or with a wrong one). A form's `_team` is read
 the same way, from a copy of the body. A photo post with no `Content-Length` is read only up to its 10 MB limit
 (`photos-routes.ts`).
10. **The membership** (`src/app/team-context.ts`): the person's own in that team, or for an admin a hidden team
 manager one, made on their first visit (logged as `team_opened`) and shown as Site admin. An admin viewing the team
 as another role (the `viewas` cookie, naming the team and the role, for the browser session) gets that role, still
 as their own membership; anyone else's cookie counts for nothing. A closed team is read-only: only writes marked
 `closedTeams` get through. A team being deleted is nobody's any more, so nobody lands on a team half deleted (an
 admin can still open it from Teams while it goes).
11. **The route.** The router checks the route's lowest role and calls the handler with the team, the membership,
 who's asking, View as, and `deps` for that team. Handlers stay thin: parse and check the input with zod, call a
 service, then render a page or redirect. A page that finds nothing in the current team, but is another of the
 person's teams' game, video, clip or photo, offers to switch (`src/app/other-team.ts`).
12. **Errors** are typed `HttpError`s, turned into an error page (or the JSON envelope under `/api/`) in one place and
 logged with the team. Every 5xx the site answers is also counted by the hour (`server_errors`), for Platform's
 "the site is failing" alert.

## Signing in

The site's own sign-in. Like for like with the Access page it replaced: type your
email, get a six-digit code, type it, and you're in for 30 days on that device.

```mermaid
flowchart TD
 E["/signin: the email"] --> R{"Turnstile: a person, not a script?"}
 R -->|"no"| RB["Told to wait a moment and try again. Nothing sent"]
 R -->|"yes, or Cloudflare can't be reached"| K{"On a team's list, or an admin?"}
 K -->|"no"| U["Told it isn't on a team's list, ask your team manager. Nothing sent"]
 K -->|"yes"| L{"Within the limits?"}
 L -->|"no"| W["Told too many codes were asked for, try again later. Nothing sent"]
 L -->|"yes"| C["A six-digit code emailed from alerts@saints.example; its hash kept 10 minutes"]
 C --> T["/signin/code: the code typed (an iPhone offers it from Mail)"]
 T -->|"right"| S["A session: 256-bit token in the cookie, its SHA-256 in D1, 30 days"]
 T -->|"wrong"| X["Wrong, until the fifth try voids the code"]
 S --> N["Back to the page they wanted"]
```

- **A person, not a script**: every form that sends a code (the email
 step, and the code step's Send a new code) carries a Turnstile widget, managed and seen only if Cloudflare wants a
 tap. `public/signin.js` loads its script and waits for its token before the form posts; the Worker checks the token
 with Cloudflare (`siteverify`: the secret, the person's IP address; the token must be for action `signin` on this
 site's address) before anything else. Failed (a missing token, one over 2,048 characters, the longest Cloudflare
 makes, refused without asking; a 4xx other than 429; or Cloudflare saying it isn't good): no code, "couldn't confirm
 you're a person". Failed because Cloudflare refused the site's own secret (a 401, 403 or 404, or an `*-input-secret`
 error code: the key wrong or revoked, or the widget gone) is refused the same way, as every sign-in would be, so it's
 logged (`turnstile_key_refused`) and a Site problem goes in the Log. Cloudflare's own trouble (no answer in 10 seconds, a network error, a 5xx or 429, an answer that
 isn't JSON, or `internal-error`): the code still goes and `turnstile_unreachable` is logged, so an outage there
 doesn't stop families signing in; the limits hold. Only the sign-in pages' CSP allows `challenges.cloudflare.com`
 (script and frame). The live site and staging each have their own widget and secret (`TURNSTILE_SITE_KEY`,
 `TURNSTILE_SECRET`); `cf dev` uses Cloudflare's always-passes test keys.
- **Who gets a code** (`auth/sign-in-service.ts` `requestCode`): an address on any team's list that isn't deleted (a
 closed team's too, for its videos) or in the admins table, and not locked: `locked_people` (the admin Users page,
  `auth/locks-repository.ts`) makes `loadViewer` give a locked address no teams and no admin, so it gets no code and
  no page, and locking ends its sessions and voids its codes in the same batch. Anyone else is told it isn't on a list and gets nothing. The limits (`auth/sign-in-limits.ts`) make that slow to probe: 10 codes an
 hour for one address, then none for 15 minutes, and again while the hour still has 10; 20 codes a day, and 15 wrong
 codes a day from any IP addresses, then none for a day, 30 in 15 minutes from one IP address (a
 gym's Wi-Fi, or a phone company's shared address, is many families), 10 addresses on no list in 15 minutes from one
 IP address, 200 an hour for the whole site (past which codes pause and a
 **Sign-in flood** ticket is raised for the admins, once while it's open), and 30 wrong codes an hour from one IP
 address. An address already held is refused before anything is counted, so its taps never count against others
 sharing its IP address. A code's `code_sent` row is written before the limits are looked at, and its counts take in only the rows up
 to its own, so requests sent at the same moment are counted in turn and no more than a limit's worth go; a code
 that's refused, or whose email doesn't go, has its row taken back, so it doesn't count. Every request, code and check is a row in `sign_in_events` (a month, 31 days; the admin Log shows them; anything
 typed that isn't an address is stored masked, as `n…`) and a log line with the address
 masked (`signin_code_sent`, `signin_checked`, `signin_refused`); Platform's Sign-ins row sums the last 24 hours.
- **Request access** (`/signin/access`, `features/signin/access-service.ts`): the sign-in page's footer ("Can't get in?
 Ask your team manager, or raise an access request here") opens a form for a name, a team and an email, behind the
 same Turnstile check. It opens one of the support desk's own tickets (`source` 'site', `alert_kind`
 `access:<email>`, topic members, title "Access request: <name>, <team>", `contact` the address), emailed to the
 admins as every ticket is. The email never carries what a stranger typed in its subject ("<site name>: Access request
 (#<id>)", `support-emails.ts` `mailTitle`, for its later emails too), and its text says the name and team were typed
 by someone not signed in, quoted, with `://` and a dot before a letter broken (`https[:]//x[.]example`), and the
 address too, so a mail app makes no link of them. The ticket's page shows them whole again, escaped, and Copy email
 gives the real address. The form takes only a plain address (`PLAIN_EMAIL`, stricter than the members' `isEmail`).
 The unique index on open site tickets makes it one open request an address; an address on
 a list is told to sign in; ten an hour for the whole site, then a 429 (counted in the statement that makes the
 ticket, so requests sent together can't all pass it). Every try is a row in `sign_in_events` of its
 own kind, `access` (the address as the sign-in stores it, masked if it isn't one; the admin Log shows them), and past
 10 tries in 15 minutes from one IP address the form answers the same 429, whatever the address, before any list is
 looked at, so it can't be used to find out who is on a list faster than the sign-in allows. No sign-in limit or
 Platform figure counts these rows. Nothing is emailed to the address typed: an admin adds it to the team's list and
 resolves the ticket. Logged as `access_requested` (and `access_refused` over the limit).
- **An address that bounces** (`features/signin/bounced-service.ts`): Email Sending puts an address whose emails
 bounce, or that marks one as spam, on its suppression list (a soft bounce for a day), and the binding refuses it
 with `E_RECIPIENT_SUPPRESSED` (`platform/email.ts` keeps the code on its `EmailFailed`). A code to it then says the
 address is bouncing and to ask the team manager for another (not "try again in a minute"), logs an `email_failed`
 problem, and opens one site ticket (`alert_kind` `bounced:<email>`, topic members, "Emails to <email> are
 bouncing"), emailed to the admins, one open an address. Hotmail and Outlook soft-bounce a new sender's mail at times.
- **The code** (`sign_in_codes`): six digits, hashed with the email (so a code is good for its own address only),
 10 minutes, five wrong tries, and voided once a newer one's email has gone (a new code is pending until then, so the
  code in the inbox keeps working while it's on its way, and if it never arrives; one still pending a minute on counts
  as sent, as its email can't take longer). The page's Send a new code waits a minute
 (`public/signin.js`). The email (`auth/sign-in-mail.ts`, the one email to an address a visitor typed, after the check
 above) carries the code in its subject, so a phone shows it without opening the email, and large in the email itself
 (`auth/sign-in-email.ts`, in the site's style like the welcome).
- **The session** (`sessions`, `auth/session.ts`): the cookie `courtside_session` holds a random token (HttpOnly, Secure,
 SameSite=Lax, 30 days); the row holds its SHA-256, the email, a device label ("iPhone, Safari") and when it ends. A
 fixed 30 days from the code, per device, several devices at once. The code is marked used, the
 session written and its `signed_in` event logged in one batch, the session only if that request used the code: a
 session that can't be saved leaves the code working, and a code sent twice at once signs in one device. Each request looks the row up and
 then the viewer from the teams' lists, as before; last seen is written at most hourly, after the response has gone
 (`ctx.waitUntil`, cloudflare-standards.md). Which view the device uses
 (`view.js` sets the `courtside_view` cookie from desktop.css's media query, or the chosen mobile view) is noted on the row
 when it's first seen or changes, with a `desktop_view`/`mobile_view` event for the Log, and the device is counted once
 a local week in `view_weeks` (`auth/session-view.ts`, `device-view-repository.ts`). Signing out ends that row;
 the 3am job deletes ended and expired rows. Go live ends a session with under four hours left and asks for a new code
 first, so the recording's saving isn't cut off mid-game.
- **Everything behind it**: the Worker runs before static files (`runWorkerFirst`), so they're served through the
 `ASSETS` binding only once the session is checked; the sign-in page's own files are the exceptions
 (`app/static-files.ts`). The maintenance Worker asks `/signin/whoami` (with the request's cookies) who an admin is.
- **Local dev** keeps `DEV_AUTH_EMAIL` on localhost; the browser suite plays the sign-in page from its own harness.

## On the Home Screen

The site can be added to a phone's Home Screen and opens full screen like an app (Help: "How to install as an app").
It's the same pages, with nothing from an app store and no service worker, and it has to keep working both ways: in
the app, and in Safari or Chrome.

- **Except Go live**: in the app, an iPhone locked for a moment
 loses its microphone for good (a new one gives nothing either), and the recording breaks with it; in Safari it carries
 on. So in the app the Go live page says to go live from Safari or Chrome, with an Open in Safari
 (`x-safari-https://`) or Open in Chrome button, and offers no Start camera (`golive-check.js`). Tried and taken out
 that day: the microphone through a Web Audio mixer, and a new recorder after the lock in the same upload.

- **The manifest** (`public/manifest.webmanifest`): "Courtside", opening `/?app` (the spinner, then Home) full
 screen with a the club's deep colour launch screen. The spinner's look is in the page itself (`ui/launch-style.ts`, allowed by
 its hash in that page's CSP), as is the club's mark, so it needs no file to look right. Its `id` stays `/`, so apps installed before the spinner carry on. It never
 locks the phone upright, as Go live needs it sideways. The logo comes at 192 and 512 px, plus a padded one Android
 crops to its own shape. `layout.ts` links it with `crossorigin="use-credentials"`: every file is behind the
 sign-in, so it's fetched with the site's cookies; the human check leaves `webmanifest` files alone too (review, 31 Oct
 2026), for a phone adding the sign-in page itself to its Home Screen. iPhones use `apple-mobile-web-app-title` and `apple-touch-icon.png` (also served as `apple-touch-icon-precomposed.png`, the name iOS asks for first for a link preview).
- **Installing** (`public/webapp.js`, on every page): the install banner Chrome, Edge and Samsung Internet pop up by
 themselves is held back, as it could cover Go live's buttons, and Help shows an Install button while the browser
 offers one. A page can't offer it on an iPhone, so Help shows Safari's Share steps with mock screens
 (`faq-install.ts`, `faq-mock.ts`; Virtual Team Manager skips the mocks).
- **Pull down to refresh** (`public/pull-refresh.js`): Safari and Chrome do it, an iPhone's Home Screen app doesn't. In
 the app, a drag down from the top of a page shows "Pull down to refresh", then "Let go to refresh" past 80 px, and
 letting go reloads. Never while a reload would cut a job short: `awake.js` marks the page busy while anything keeps
 the screen on (Go live from Start camera to Saved, an upload, photos being added), and never while the camera fills
 the screen. With no address bar, back or reload button in the app, this is what makes "Reload the page" messages
 work. The not-a-member page, which has no top bar, has a Try again button.
- **Pages that check by themselves** (a game whose video is on its way, Notifications: `refreshSeconds` in
 `ui/layout.ts`) reload from `public/page-refresh.js`, never while someone is part way through a form on the page (a
 field has the focus or has been changed: `public/form-busy.js`), so a coach's note isn't wiped out. The live player's
 reload at the end of a stream (`whep-wait.js`) waits the same way. With scripts off, a `<noscript>` refresh does it.
- **Cookies**: on an iPhone the app keeps its cookies and storage apart from Safari's (iOS copies Safari's cookies once,
 when it's added). It may ask for a code the first time, and keeps its own "carry on" positions and upload progress.
 The sign-in page is the site's own, so the app stays where it is.
- **Go live in the app**: an iPhone app's browser name can lack Safari's "Safari/", so `golive-check.js` doesn't count
 it as another app's browser. A blocked camera can't be fixed from the app (there's no web address to tap), so the
 page says to go live from Safari or Chrome.
- **Sign out** (`public/signout.js`, every page): an exit door furthest right of the top bar, and the `data-signout`
 link on the not-a-member page. A page that went away would strand the app, so after asking "Sign out?" the page posts
 `/signout` in the background (the site ends this device's session and clears the cookie) and stays, showing Signed
 out with Sign in again, which opens the sign-in page. Without JavaScript the door is a plain page with the one
 button. The session lasts 30 days, in the app and out of it.

## Uploading a video

```mermaid
sequenceDiagram
 participant P as Phone
 participant W as Worker
 participant R as R2
 participant S as Stream
 P->>W: POST /api/uploads (which game, the file's size)
 W->>R: start a multipart upload
 W-->>P: the video's id
 loop every 16 MiB part, up to six at a time
 P->>W: part links, 24 at a time
 P->>R: the part, on its pre-signed link
 end
 P->>W: POST /api/uploads/:id/complete
 W->>R: complete the upload
 W->>S: copy it, from a pre-signed link
 S->>W: ready, an event through a queue
 Note over W,S: the 5-minute job asks Stream too, in case an event never comes
```

1. `POST /api/uploads` checks the game has no video yet, starts an R2 multipart upload (through the binding) and adds
 the video's row as `uploading`. A failed video, the same person's own unfinished upload, or anyone else's upload
 started more than 24 hours ago (however recently a part arrived) is cleared out of the way first; another filmer
 can't take over a newer one. A failed video cleared that way (or by Go live or an app's stream) keeps its R2
 original, the only copy of the game, until R2's lifecycle takes it 30 days after its upload.
2. The browser asks for pre-signed part links 24 at a time and puts 16 MiB parts straight into R2, up to six at once
  (fewer after a dropped connection). It remembers finished parts in `localStorage`, so choosing the same file again
  carries on where it stopped. A dropped connection, a timeout, a server error, throttling or storage's own 403 (a
  part's signed link run out: a `StorageError` from `putPart`) is waited out and tried again (`upload-net.js`); any
  other refusal from the site, its 403 included ("This upload belongs to someone else", or the not-on-a-team page,
  served as a web page even at an `/api/` address), isn't, there or in Go live. The site's own calls give up after 30
  seconds and are tried again (`net-timeout.js`; a phone with `AbortSignal.timeout` but not `AbortSignal.any`, iOS
  16.4 to 17.3, joins the timeout and the upload's cancel by hand); a file's parts have no timeout, as they can take a
  while.
3. `POST /api/uploads/:id/complete` completes the upload (now `processing`), then asks Stream to copy the file from a
 pre-signed R2 link. If Stream can't take it just then, the 5-minute job tries again. Every copy
 (`uploadFromUrl`) asks for `encodingMode: "previewFirst"`: an H.264 MP4 or MOV up to 1080p and 10 Mbps plays from a
 single-quality preview first, and anything else is encoded the usual way. The copy's `stream_copy` log line has
 Stream's `previewStatus` (`not-eligible-bitrate` and so on). Stream's ready event, through the queue, then marks the
 video ready (Stream's events, below).

## Live streaming

`src/features/live/`, `public/golive*.js`. Every stream comes from the Go live page, the same on every phone. `/live`
(Watch and film people and team managers) makes or reuses one Stream live input per game, through Stream's REST API, with
signed links only, so only members can watch. Each stream has a row in `live_streams`: `open`, then `saved` or
`cancelled`. Stream can't record a WebRTC stream, so the phone records the game itself.

```mermaid
sequenceDiagram
 participant P as Filming phone
 participant W as Worker
 participant S as Stream
 participant R as R2
 participant F as Families
 P->>W: Go live
 W-->>P: the live input's address, and a recording upload
 P->>S: the live picture (WHIP)
 S-->>F: about a second behind (WHEP)
 loop while it's live
 P->>R: the phone's own recording, 8 MiB at a time
 end
 P->>W: End game, then Yes, end game
 W->>S: the input switched off
 P->>W: the last part, and the upload completed
 W->>S: the recording copied: it's the game's video
```

- **Go live:** `POST /api/live/:gameId/browser` opens the input and starts a recording upload (an ordinary `uploading`
 video, `Live <date>.mp4|webm`), linked on `live_streams.recording_video_id`, one at a time per game. The page sends a
 one-off `attempt` id (it's in the R2 key), so asking again after a lost answer gets the same recording. It's kept for
 the game in the tab's sessionStorage until the answer comes (`golive-attempt.js`), and the filmer's card names its
 recording's attempt (`data-attempt`), so a page reloaded after a lost answer goes on with Go live, not the recover
 card. The browser
 sends the live picture by WHIP to the input's `webRTC.url` (capped at 1.5 Mbps) and records with `MediaRecorder`
 (MP4/H.264, or WebM; 2.5 Mbps) not the camera itself but a mix of it (`golive-mixer.js`): the preview drawn onto a
 canvas each frame (`requestVideoFrameCallback`, else each screen refresh) and the microphone through Web Audio, whose
 tracks never end, so a new camera can carry on in the same recording. The canvas is always landscape, the camera's
 longer side across: a camera started while the phone was upright (Carry on tapped before turning it) would otherwise
 record a tall segment that plays squashed once joined to a wide one. The recording is cut into 8 MiB parts (R2 wants equal parts) and uploaded through the
 normal part link and complete endpoints, retrying through any outage (`keepTrying`: storage's 403, a part's link run
 out, is sent again on a fresh link; the site's own refusal, a 403 included, stops the saving and the camera screen
 says why). Safari can hold on to recorded data, so
 `golive-rec.js` calls `requestData` when nothing has arrived for 4 seconds.
 Safari can write a frame with a length below zero (a number near 2^32, so the file reads as 82 days and Stream
 refuses it with ERR_DURATION_TOO_LONG) when its recorder is paused or stopped as the camera stops: every piece the
 phone hands over goes through `golive-frames.js` first: in each fragment, track by track, a default length below zero
 (Safari stores one when a run's frames share a length) becomes the shortest good length the track has (else its last
 good default), and each frame below zero takes the default, else that, the size unchanged, before it's kept on the
 phone or sent. A box split across two pieces waits for the rest (16 MB at most); anything it can't read goes on
 unchanged, and a piece that fails never stops the ones after it.
 A Go live recording Stream still refuses is repaired once (`live/repair-service.ts`): `repair_tried_at` is set, its
 refused copy deleted and the video is processing again with no Stream copy, so the 5-minute job's join step asks the
 joiner for it as one part into `<key>.repaired.mp4` (the transport stream's copy gives it one clock again), then asks
 Stream for that; the refused file stays in R2 until the repaired copy plays or the video is deleted. Both writes are
 guarded (`startRepairWrite`, `markCopyFailed`, `markRepairFailed`), so two runs at once can't fail it and repair it
 too. Refused again, or the repair given up after its six tries, it fails with Stream's reason, its ticket and its
 `video_failed` line (no Keep the first part: there's no first part).
- **Pause** (`golive-pause.js`): `MediaRecorder.pause`, so the break is left out of the file. The live picture
 switches to a canvas card (`golive-slate.js`, redrawn each second so viewers' players don't think it has stalled) and
 silence.
- **End game** (it asks Yes, end game or Keep streaming) calls `POST /api/live/:gameId/end` (`stopBrowserLive`), with
 how long the phone recorded, pauses left out (`recordedSeconds`). Under 60 seconds since Go live, or under 60 seconds
 recorded while R2 holds no more than two parts (`live-test-rule.ts`: a minute is about 20 MB; R2 not answering counts as more, so the recording is kept), it's a test: the upload is aborted and deleted (`live_test`), the input disabled and the row
 cancelled with the reason, nothing is processed, and the game is free again (the next Go live reuses the input). A
 recording carried on with Carry on streaming (it has `recording_segments`) is never a test. A stream with no
 recording at all (Go live opened, the camera never started) is cancelled the same way, with nothing to
 throw away.
 Otherwise `endLive` sets `end_requested_at` and switches the input off (`switchOff`: the database first, Stream
 best-effort), so the game can't be streamed again. The phone finishes uploading, and completing it closes the row as
 saved (`closeBrowserLive`, `live_saved`). A recording under 60 seconds that slipped past (Stop didn't reach the server,
 or a pause) is dropped after processing instead (`dropShortTest`), but only once Stream has made every quality level
 (`pctComplete` 100) or an hour has passed, so a preview's length never deletes a recording; until then it stays
 processing. Nor is one whose file in R2 is over two 8 MiB parts, or missing (`originals.size`), End game's own
 storage rule, so Stream's length alone never deletes a game; and the queue and the cron both dropping it delete it
 once (the second stops quietly). A carried-on recording never is: its segments' rows are
 gone by then (joined, or the first part kept), so `videos.carried_on_at`, set with its first later segment
 (`insertSegment`), says so, and a first part kept that's under a minute stays the game video. The site still takes `cause: "camera"` from pages
 older than Resume camera.
- **The camera stopping** (`golive-recam.js`; the phone locks, a call comes, another app takes it: an iPhone ends the
 camera's track, Android may only mute it) ends nothing. While the page is hidden or the camera's track is ended or
 muted, the recording is held (`rec.pause("away")`, apart from a break's own hold) and the live picture shows the Game
 Break card; a camera that comes back lets go by itself (on a laptop, another tab holds it the same way). A camera
 ended, or still muted 3 seconds after the page shows (`whenCameraLost`), is let go of (an Android camera only muted
 still holds the device) and held for (`"camera"`) until **Resume camera**, which asks for the camera
 again (a tap on every phone: an iPhone starts a camera only from one), and the new one goes to the preview, the mix,
 the live picture (`useMedia`, `replaceTrack`) and the phone's watch. The recording carries on in the same file, the
 gap left out; a break under way carries on.
- **A weak signal:** the recording is sent behind the game when the phone's upload is slower than 2.6 Mbps (it shares it
 with the live picture), and the rest waits in the page. Once 2 minutes or more of the game are only on the phone, the
 camera screen and the Saving screen (`golive-saving.js`: it fills the phone, with MB to go and minutes left at the speed of the last parts) say how many, and that leaving the page loses them.
- **A phone that stopped part way** (the page closed, a flat battery, a start that didn't finish): reopening Go live on
 that phone (it remembers the recording, `courtside-live:<game>`), or any phone of the same person, offers Save
 what was recorded, or delete and start again (unless it was stopped). Saving is the server's job:
 `POST /api/live/:gameId/save` (`recording-save-service.ts`) completes the upload from R2's own list of the parts that
 reached it (S3 ListParts, `r2-presigner.ts`), as a run from part 1. While a phone is still streaming (Stream says so for up to 2
 minutes after one has gone), or a part came in during the last 2 minutes, it answers wait (`streaming`, `sending`,
 with `retryIn`, and for `sending` the seconds left in `waitLeft`, which the button counts down) and the page asks
 again every 20 seconds, saying so beside the button, until it's saved; every
 answer is a `live_save` log line. A part counts from when a phone asks where to send it (`videos.parts_asked_at`),
 so neither this nor the cron saves while one is on its way. After an End game that left minutes on the phone, only
 the page that filmed it saves straight away (`here`, after sending what it kept): anywhere else it answers
 `elsewhere` with `keptMinutes`, the page says where they are, and a second tap saves without them (`without`).
 Go live opens on the filmer's own game still to save, whatever day it was filmed. If nothing reached R2, the recording is deleted and the game is free. The
 5-minute job does the same by itself: half an hour after End game with no part since (the phone had only its last
 parts to send, so its page has gone), or 24 quiet hours after an End game that said minutes of the game were still
 only on the phone (`KEPT_QUIET_HOURS`; End game's `keptMinutes`, `live_streams.end_kept_minutes`: on a weak signal
 the parent may lock the phone and go home, and reopening Go live there up to the next evening sends them; an hour
 after that End game with no part since, `live/kept-email.ts` emails the parent who filmed it the steps (no link: a
 mail app opens links in its own browser, without the minutes) and the time it saves without them, once, claimed by `live_streams.kept_email_at` and logged as `kept_emailed`; a failed send is
 released and logged as a problem, and tried again on the next run; on staging it goes to the admins), or, with
 no End game, once a recording is 12 hours old and has been quiet that long (the night for the phone to reach Wi-Fi
 or better signal and send the rest).
- **Carrying on after the page closed** (`browser-live-continue.ts`, `recording-segments-*.ts`, `join-service.ts`,
 `public/golive-recover.js`, `golive-stream.js`; design: the design notes): the same
 phone, reopening Go live while the stream is open and not ended, is offered **Carry on streaming** (the panel sits
 above the page's steps and is brought on screen, clear of the bar that stays at the top of a phone's page, so there's
 nothing to scroll for mid-game; on a screen too short for all of it, the button is what stays on screen). `POST
 /api/live/:gameId/continue` ({ videoId, mimeType }) checks it's the filmer's own recording, the same container (mp4
 with mp4, webm with webm), the input still exists, and that nothing is still arriving (Stream not seeing a phone, no
 part in the last 2 minutes; else it answers wait, as Save does); then it opens a new multipart upload beside the
 recording (`recording_segments`: `live-<date>.2.mp4`, `.3.mp4`…), re-enables the input and logs `live_continued` with
 the minutes lost (while it answers wait, the button counts the server's `waitLeft` down). The page then starts the
 camera (iPhone asks for it again) and shows the red button as Carry on: that tap makes the Web Audio context and
 starts the mix, the live picture and the recording into the segment, as Go live does. The context starts itself again whenever the phone says it has stopped (`statechange`), and
 at any tap (`soundForTaps` in `golive-mixer.js`); each change is a `sound <state>` line in the phone's notes. A
 recording that hands nothing over for 20 seconds while live says so on the camera screen (`golive-watch.js`
 `onRecordingQuiet`) and logs a problem, and the camera screen offers **Reload and carry on** (which takes the
 streaming page's "leave this page?" question off first, so Android doesn't ask "Reload site?"); only real data counts
 (an empty piece, which Safari can answer `requestData` with, isn't recording), the count starts again when a hold
 ends, and a recording that carries on by itself takes the warning back (`onRecordingBack`). While it's quiet, the
 10-second check's line also says what the recording is made of (the recorder's state, the sound context's, and each
 recorded track).
 `part-urls` and `complete` take `segment`, 1 by default. **The recording is kept on the phone** meanwhile
 (`public/golive-store.js`, IndexedDB; design: the design notes): each part
 cut until storage confirms it, and the tail since the last cut piece by piece (every write and clear in the order
 asked, so a tail cleared after a piece was kept never keeps that piece twice); the next page sends what a dead page
 left (the parts never confirmed, then the tail as the segment's last part) before Save what was recorded asks the
 site to save, or alongside Carry on streaming, which End game waits for (`public/golive-kept.js`). The game's note
 on the phone (`courtside-live:<game>` in localStorage) holds one segment, the one being recorded, so a segment still
 going up when the page carries on is noted beside it (`courtside-live:<game>:kept`) with each part as it lands. A page
 closed again part way, or at the camera's prompt before the next segment starts, still knows which parts went, so
 the rest goes up under its own segment and the tail is numbered after the parts already sent, never over one.
 **What a reopened page sends is never passed over.**
 On a slow signal the parts waiting to go can be most of a game. The reopened page lists the kept parts by number and
 reads each one as it's sent, never all at once (`listParts`, `getPart`). Storage that won't open or can't be read is
 an error, not an empty phone (`openStore({ strict })`). Save tries it three times (`public/golive-kept-read.js`), then
 saves nothing, says so, and keeps the note and the footage, unless nothing could be on the phone: the note says its
 storage never opened while this segment recorded (`keeps: false`, written by `golive-rec.js`) and no earlier segment
 is noted. A storage failure reading a part while sending does the same, and the next tap reads it afresh; one clearing a part
 that has landed is only logged, so nothing is read again and sent twice. Carry on reads
 it before asking the site, carries on even if it can't be read or fails part way, and says those minutes are lost. Each failure goes to
 the site's log as a `golive_events` problem, as does a store that fails while recording and a kept part found gone.
 Save says "Checking what's on this phone…" at once, then "Saving…" with a progress bar, and asks before the page is
 left where the browser allows it (`beforeunload`; iPhone Safari doesn't ask). Minutes still on the phone are shown at
 the phone's own rate (`bytesPerMinute`, in the progress and the note, after a minute's recording; an iPhone records at
 about 4.5 Mbps whatever the 2.5 Mbps asked), but End game's `keptMinutes` stays at 2.5 Mbps, and any part still
 waiting to go, or the last bytes not yet cut into one, counts as at least a minute (`keptAtEnd`), so the site waits
 its 24 hours, not half an hour, for anything left on the phone. Once every part is in storage, and End game has
 landed (it writes its count only once), the page posts `/api/live/:gameId/all-sent` (keepalive; the filmer only),
 which clears `end_kept_minutes`: no email and no day's wait. A recording R2 already has whole is saved on the next
 run, whatever the wait. End game itself is retried with `keepTrying`, through any outage, stopping only on a
 refusal. The Saving screen offers Have to go? only once End game has reached the site. A phone locked while it
 saved, whose recording the site has since saved by itself, has its next part refused as `upload_done` (409) and says
 Saved, noting the last moments may not be in it; End game's background request landing after the save is answered
 `ended`, not 404.
 Families' player (`whep.js`, `whep-wait.js`) asks the game's page whether the stream is over once no frame has come
 for 3 seconds, and again every 5 seconds for the first 20 (and every minute, and when the page is looked at
 again): End game reloads it to the Full time card within seconds. Otherwise, from 5 seconds
 frozen, it shows "Live stream will resume shortly" over the last frame, as a dead page can't send the Game break
 card. The player gets the picture back by itself: Stream keeps a player's connection up with nothing on it once the
 phone has gone, and a phone that carries on comes back over a new connection of its own, so the player counts the
 frames decoded on its connection (`getStats`; the video's clock runs on with no picture in Firefox) and starts over
 once a picture that was arriving has stopped for 10 seconds, then every 15 to 20 seconds until it has one (not while
 the page is out of sight). The card still says to refresh the page if it hasn't come back after 5 minutes, as a last
 resort. End game completes the current segment and every earlier one from R2's
 part lists (`finishSegments`; one nothing reached is dropped); with two or more whole, the video is `processing` with
 no Stream copy and waits for the **join** (`join-service.ts`), which no request waits for. Each 5-minute run, for
 every waiting video, the Stream copies step first looks in R2 for `live-<date>.joined.mp4`: that file is the only
 proof trusted (R2 shows a PUT whole or not at all), so a joiner that restarts or forgets loses nothing. If it's
 there, one D1 batch points the video at it and deletes its segments' rows (`replaceSegmentsWith`), the segment
 objects go, the Log gets `video_joined` and Stream is asked for the copy as for any upload. A copy is kept only while
 the video's `r2_key` is still the file it was made from (`setStreamUid`), so an overlapping run that read the video
 before the join can't send segment 1 alone: its copy is deleted (`stream_copy_doubled`). If the joined file isn't
 there, the run asks
 the joiner (`platform/joiner.ts`: the `JOINER` Durable Object binding into the `courtside-join` Worker, `join/`),
 handing it the segments' two-hour links and a PUT link for the joined file, and is answered at once: `running` (begun
 by this ask, `started`, or still going), `done` or `failed` (told once, then forgotten), or `none`. An ask may begin a
 join (`start`) only when none has been tried or ten minutes have passed since the last began, and fewer than six have
 been; a try is counted when a join begins, or when a due ask is refused or not answered. In the container
 (`server.mjs`), `jobs.mjs` keeps the jobs by the output link's path, runs one at a time and stops one at 90 minutes (a re-encode is x264 superfast, VP9 realtime),
 taking the waiting ones one team at a time in turn (the team, and the bucket, so staging's are their own, from the
 output's key), each with the links of the latest ask for it, as the first ask's may have run out by its turn;
 ffmpeg (`pipeline.mjs`) re-wraps each MP4 segment by stream copy into one transport stream (a cut-off last frame
 dropped, each segment's own decoder settings carried in-band, every timestamp in the one clock), which is then
 wrapped into the MP4; ffmpeg's concat demuxer, which stops at a segment a dead page left mid-frame and needs every
 segment's clock to match, is used only for WebM, and for an MP4 whose picture isn't H.264 (a browser without that
 encoder records VP9, which a transport stream can't carry: staging's test browser does). Every segment is read
 only as the recording's own container (`-f mov` per MP4 segment; for the concat demuxer a format whitelist, on the
 command and on each segment's line in its list, of `mov` or `matroska`), never as whatever its bytes look like: a
 filmer uploads the segments, and one holding a DASH or HLS manifest or an ffconcat list would otherwise have ffmpeg
 open the links and files it names. Such a segment fails the join instead. A run that stopped reading part way counts as failed whatever its
 exit code, and a copy far smaller than its segments is refused rather than saved; a re-encode is the fallback when
 the streams don't line up. A WebM whose picture is H.264 (Chrome's `webm;codecs=h264`), which ffmpeg's WebM muxer
 refuses, is copied into Matroska instead, still under the `.webm` key and sent as `video/webm` (Stream takes
 Matroska; the WebM Chrome records is Matroska with H.264 in it already), never re-encoded; a VP9 re-encode runs at
 libvpx's realtime settings (`-deadline realtime -cpu-used 8 -row-mt 1`), as its defaults cost about 4 CPU-seconds a
 recorded second, hours for a game on half a vCPU. The joiner logs `join_done` with how long the read, the join and the store took. After the
 sixth try fails (or is lost), the site sets `join_failed_at`, writes a Problems line, logs `join_failed` and raises
 the `joiner` alert, and the game page offers team managers **Keep the first part** (`keep-first-service.ts`: segment
 1 becomes the video, the rest deleted, `first_part_kept`); keeping it, or deleting the video, clears the alert. An
 End game that found the first upload empty makes the next whole segment the video's own file in one batch
 (`promoteSegment`). The joiner is tried every night (`joiner-checks.ts`). Another phone or browser of the filmer's
 still gets Save what was recorded or delete and start again (the API also takes a coach's or team manager's Save). A release counts a join in progress as busy.
- **Watching:** WHEP (`public/whep.js`, muted until Turn the sound on) with a signed token in place of the input's id
 (the bare id is refused, as the input needs signed links). "Live" means the input says `connected` and Stream last saw
 it in the last 2 minutes (`isConnected`: Stream keeps saying connected after the phone has gone, for good on a
 switched-off input), and the stream hasn't been stopped (Home and Watch games ask Stream; a failure reads as not live).
 Once End game is tapped the game's page shows the Full time card in the player's place (`live-player.ts`: the Game
 break card's look as a page, court lines, the club head, "The live stream has ended" and when the video is due,
 sized by the player's width) until the video is ready, reloading itself every minute. A lost connection's "Live
 stream will resume shortly" stays a plain green card: understated, as something's wrong.
- **The live bar** (`live-bar.ts`, `ui/page-slots.ts`): every team page's layout leaves `<!--live-->` at the top of
 `<main>`, filled after the page is built, as the team manager's alerts are. A stream counts when it's open, not ended
 and `last_live_at` (set by the 5-minute job while Stream says connected) is under 8 minutes old: a database read, no
 call to Stream. Not on `/`, `/games` (their Live now cards), `/live` or the live game's own page. A failed read
 leaves the bar off (`live_bar_failed`).
- **The 5-minute job** (`live-sync.ts`, its first step): connected, once the recording has started and until Stop, logs
 `live_started` once and bumps `last_live_at`; a recording quiet for half an hour after End game, or 12 hours without one, or 24 after one that left minutes on the phone, is saved; one that was deleted closes its
 row; an input nobody used closes after a day.

### From an external app (RTMPS)

`app-live-service.ts`, `app-live-sync.ts`, `app-live-routes.ts`, `views/app-live-card.ts`, `public/golive-app.js`,
`platform/stream-live-app.ts`. For an AI tracking camera, whose own app has to hold the camera (XbotGo and Trackd are two examples
of many, as they stood at the time of writing: XbotGo's app can stream to a custom RTMPS server, Trackd's can't yet).
Design and plan: the design notes.

- **Choosing it:** Go live's green Use an external app instead (`POST /live/:gameId/app`, the same checks as Go
 live's start) sets `live_streams.source` to `app` and the input's `recording.timeoutSeconds` to 600, so a drop or a
 restart within 10 minutes carries on the same recording. The card then shows the input's `rtmps.url` and
 `rtmps.streamKey` (read from Stream for that page only, never logged). `POST /live/:gameId/camera` goes back while
 nothing has streamed. Go live's own start is refused for an app game.
- **Live:** `appConnected` is Stream's `status.current.state` `connected` with an `ingestProtocol` that isn't `webrtc`
 and a `statusLastSeen` in the last 2 minutes (Stream keeps saying connected after a sender has gone). The card asks
 `POST /api/live/:gameId/app-status` every 10 seconds, which notes the game live the first time (`last_live_at`,
 the Log's Right now); the job does the same. An app game has streamed once `last_live_at` is set (`wasStreamed`).
- **Watching:** RTMPS in can't be played by WHEP, so the game's page shows Stream's own player (the iframe saved videos
 use) with a signed token for the input: HLS, about half a minute behind. Until it's live the page shows the court and
 reloads every 30 seconds.
- **Saving** (`advanceAppLive`, from the 5-minute job): Stream records each broadcast as a video under the input
 (`GET live_inputs/<uid>/videos`), `live-inprogress` until 10 minutes after the app stops sending, then `ready`. Once none is still live or processing, it saves at once
 if End game was tapped (`POST /live/:gameId/app-stop`, final), else 20 minutes after it was last seen sending.
 The longest part of a minute or more becomes the game's `videos` row (`processing`, its `stream_uid`, no R2 key), the
 other parts clips ("Live stream, more from 8:05pm"), the stream `saved` with `recording_video_id`, all in one batch;
 shorter parts are deleted from Stream. Nothing of a minute or more is a test: cancelled with why, the game free again.
 Only recordings made since the app was chosen count (a reused input keeps an earlier try's). A video uploaded before
 the app was seen sending stays the game's video, and the parts become its clips once it's in Stream.
- **Labels:** Stream gives a recording only a name, so the save puts the team on each part kept (`stream.label`, with
 staging's label on staging), and the nightly clean-up treats a recording as staging's when the input it came from is
 (Stream lists each recording's `liveInput`).
- **Logs:** `live_app_chosen`, `live_app_camera`, `live_app_live`, `live_app_stopped`, `live_app_saved` (parts, seconds),
 `live_app_not_saved` (why), `live_app_leftovers`; the admin Log has who chose it, went back, or stopped it.

Phone streaming apps (Moblin, Streamlabs, IRL Pro) were tried first, with the same recording, reconnect
window and wait. Those went when the page's camera became the way to stream; the external app is the same machinery
back, for the one case the page's camera can't cover.

## Highlight clips

`src/features/clips/`, `src/platform/stream-clips.ts`. `POST /videos/:id/clips` (any member) checks the times (3 seconds
to 5 minutes, inside the video) and the players ticked, then:

1. **Takes the clip's place** (`clip-limits.ts`, `takeClipPlace`; `clip-limits-repository.ts`, `reserveClip`): one
 `INSERT … SELECT … WHERE … RETURNING id` that adds the row, with no `stream_uid` yet, only when the video has fewer
 than 50 clips (places being made count, failed ones don't), the member's clips made in the last 24 hours plus this one come to an hour
 at most, the team's to 5 hours at most, and the team's kept clips (not deleted or failed, on a video not deleted,
 places being made included) plus this one to 5 hours at most, whenever they were made: the day's limits are a rate,
 this one a ceiling. Each clip is a Stream video of its own, and Stream's storage is shared by
 every team, so this keeps one member or team from filling it; being one statement, posts sent together can't all
 pass a count read before any is saved. Clips made count by `created_at`, deleted ones too; failed ones (Stream
 couldn't make them, so they hold no storage) and an external app's other parts (`part = 1`, made by the site) don't. Refused, it reads why: 409 "This game already has 50 clips.", or 429
 (`clip_limit`) naming the hour or the 5 hours, what's been made, when the oldest clips turning a day old make room,
 and how long a clip fits now; or, for the 5 hours kept, what the team's clips come to and that deleting some
 (whoever made them, or a team manager) makes room.
2. **Asks Stream** for the clip (`clipper.clip`, REST, with the team in its metadata). If Stream refuses, the place is
 given back (the row deleted) and the page says so (`stream_storage_full` 503, or `clip_failed` 502).
3. **Fills the place** (`fillClip`): the Stream uid and who's in it, in one batch. If that fails, the row goes and
 Stream's clip is deleted.

A place has no `stream_uid`, so every clip read leaves it out (`clips-repository.ts`'s `ACTIVE`): it isn't on the game
page and the 5-minute run doesn't ask Stream about it. One the Worker stopped before filling is given back by the run's
Clips step after ten minutes. The run then takes clips from processing to ready or failed (`advanceClips`).

## Photos

`src/features/photos/`, `src/platform/hosted-images.ts`, `public/photos.js`. Everyone on a team adds them, Watch only
too; everyone sees and downloads them. They aren't linked to games.

1. **On the phone or computer** (`photos.js`; chosen, or dropped on Add photos on a computer, `upload-drop.js`), each
  photo drawn one at a time and sent up to three at once (`photo-queue.js`), the first on its own so a refusal that
  would stop the rest stops before any more go, then three at once only if the first was in within 5 seconds, and
  one at a time after any dropped connection (`uploadLanes`: on a weak signal three share it and none may finish);
  a page left part way says how many weren't sent the next time Photos opens (`photo-unsent.js`, localStorage): when it was taken, from its EXIF DateTimeOriginal
  (`photo-date.js`, reading only the start of the file); then an `<img>` from the file's `blob:` address (so the phone
  turns it upright) drawn on a canvas at most 2560 px along its longer side and saved as a JPEG (quality 0.88), which
  leaves off all the camera's metadata, its location included. `POST /api/photos` sends the JPEG, `takenAt` and `key`
  (a UUID made on the phone for that photo, `newId`, the same each time it's sent) as a form (`apiForm`). Only trouble
  reaching the site is tried again (`isNetworkTrouble`; the site's own 429, with its code, is a refusal); a refusal
  skips that photo and lists it, and being signed out or not allowed, or the day's limit, stops the rest
  (`stopsTheRest` in `photo-queue.js`). The screen stays on and the page busy from the tap that opens the picker
  until they've all gone (`awakeOnTap` in `awake.js`: a touch that turns into a scroll, `pointercancel`, lets it go
  again, as no picker opens). Once they're all in, `location.replace` puts Photos with its thank-you in the page's
  place, so Back never brings back a page still adding them (from the browser's back/forward cache).
2. **In the Worker** (`photos-service.ts`, `addPhoto`): the body must be 10 MB or less (Images' limit), and is checked
 as a whole JPEG, with its size read and any metadata segments taken out (`jpeg.ts`: APP1 to APP15 except the ICC
 colour profile, and comments). `taken_at` is the phone's date if it's a real one and not still to come, otherwise
 now. The photo goes with its team's season, whenever it was taken (`footageDue`), and once the team's photos are
 gone no more are taken. Then its row, reserved out of sight (`reservePhoto`: a `pending-` image id and `deleted_at`
 set, and the phone's key in `upload_key`, one a key in each team) so the photo has its number. The same
 `INSERT … SELECT … WHERE` reserves it only while the member has added fewer than 500 photos in the last 24 hours and
 the team fewer than 2,000 (`photo-limits.ts`; rows by `created_at`, deleted and waiting ones too), so photos sent
 together can't pass them: Images' allowance (100,000) is shared by every team. Refused for a limit, the answer is
 429 `photo_limit`, naming it and when the oldest photo counted turns a day old. A key the team has
 already is that photo sent again after its answer was lost: its id is the answer, and nothing more is added or sent
 to Images. A key whose row is still waiting (an earlier try that stopped) has that row dropped for this one; should
 the earlier try still finish, its row has gone, so its image is deleted, and the photo is added once. A post with no
 key (a page opened before keys) is added as it comes. Then `images.upload` (private, `requireSignedURLs`, metadata `{ teamId }`, the
 member as creator, named as it downloads: `saints-b12-1-<date>-photo-<id>.jpg`); then the row is filled in and shows.
 If Images refuses, the reserved row goes; if the row has gone meanwhile, the image is deleted again
 (`photo_cleanup_failed` is logged if that fails too, and the nightly sweep gets it). A row left reserved (the Worker
 stopped part way) is a deleted row to the pages, and the tombstone clean-up takes it.
3. **On the pages:** `/photos` lists them newest first by `taken_at` (then the newest added), 60 a page, under each
 day, read a page at a time (`photos-paging-repository.ts`): the count and the page in one batch, a page past the end
 being the last, worked out in the query from that count, so a delete meanwhile can't leave it empty. A photo's page
 reads it, its newer and older neighbours (the next `(taken_at, id)` either way, so photos taken in the same second
 keep their order) and how many come before it (for All photos' page) in one batch, from the partial index
 `photos_team_shown`; a zip reads its chosen photos by id. Each thumbnail's link is signed by the binding (the `thumb` variant, 512 px square), and a photo's page shows
 `large` (1600 px). Links last 6 hours, and the same one is given for an hour per Worker instance (`imageUrlCache`),
 so a phone keeps them cached. If Images can't sign them, the page still opens and says so (`photo_links_failed`).
 `/photos/:id/download` streams the stored JPEG through the Worker as an attachment. **Select photos**
 (`photos-pick.js`) ticks several on a page: `GET /photos/download?id=…` sends them as one stored zip, written a
 photo at a time (`zip-stream.ts`), up to a page's 60; on an iPhone or iPad the page fetches each and opens the share
 menu with them all (Save Images). `POST /photos/delete` deletes them together, all or none: every one must be the
 member's to delete (`photos-pick-routes.ts`).
4. **Removal:** whoever added a photo, or a team manager, deletes it (Images first, then the row, closing its requests;
 it's final; `deleted_reason` 'admin' either way). Anyone else asks for it to be removed.
 Anyone else asks (`photo_removal_requests`, as for clips); requests show on Manage team with the photo and count in
 Notifications.
5. **Retention:** the 5-minute job deletes photos past `delete_after`, 50 a run. The nightly sweep removes images no
 team's live row points to, once they're two days old.

## Saving on an iPhone or iPad

On an iPhone a download lands in Files rather than Photos, and in the Home Screen app it opens a page with no way back.
So the page fetches the file itself and hands it to the share menu, whose Save Image or Save Video puts it in Photos
(`public/share-file.js`): a photo (`photo-save.js`, from `/photos/:id/download`) and a highlight clip (`video-save.js`:
`/api/clips/:id/download` gives the clip's signed Stream link as JSON, and Stream lets a page fetch it). Each button
saves one at a time (Select photos' Save to Photos too): a second tap while the file is coming does nothing, and the
share menu asked again while it's open (Safari's `InvalidStateError`) is left be rather than shown as trouble.

A whole game's HD MP4 is 1 to 3 GB (1.67 GB for a 41-minute game), more than a phone can hold for the share menu, so
it still goes to Files and the page says how to move it to Photos. In the Home Screen app,
`/api/videos/:id/download/hd` gives its link (logged as a download, like the link's own route), and the button becomes
Open in Safari: a real link a tap opens there, with no sign-in needed as the link is signed. Computers and Android
phones keep plain downloads.

The spreadsheets (the Roster's Export to Excel, a game's coaches' notes, the season pack's roster) are behind the
sign-in, so Safari couldn't open them for the app. In the Home Screen app on an iPhone or iPad, `public/xlsx-save.js`
fetches the file with the app's own sign-in and hands it to the share menu (Save to Files, or open it in Excel or
Numbers); where the share menu can't take a file, the link opens in a window of its own. Safari, Android phones and
computers keep the plain download.

## The 5-minute job

`src/jobs/sync-videos.ts`, every 5 minutes. Which teams a run works on: one trip reads which teams are busy (a game today, a live stream
open, a video or clip being processed, an HD copy awaited: `jobs/all-teams-repository.ts`) and every one of those runs
every run; the quiet teams take turns, 12 a run, each reached within the hour for its retention, PlayHQ check and the
rest. With 12 teams or fewer every team runs every five minutes. Each team's steps run with that team's deps
(`runTeams`, `src/jobs/teams.ts`), a different team goes first each run (so one busy team can't use up every run's
outside calls), and one team's or one step's failure never stops the rest. Stream's events usually move a video or clip
along first (Stream's events, below); the job's own processing, HD MP4 and clip steps are then the backstop.

```mermaid
flowchart TD
 subgraph each["Each team in turn"]
 L["Live streams"] --> V["Stream copies, processing, HD MP4s"]
 V --> K["Clips"]
 K --> T["Retention: what's past its date"]
 T --> Q["PlayHQ fixtures and final scores"]
 end
 Q --> X["A slice of any closed team due to go"]
 X --> M["Ticket emails that didn't go"]
 M --> Z["Checks: Stream's minutes, server errors, emails waiting"]
```

A running team gets every step. A closed team's live streams, videos and clips still finish (a recording whose phone
stopped is saved, an unused input closed) and its retention runs, but there's no PlayHQ or scores. A closed team being
deleted has no steps of its own (see Deleting a team). A deleted team has its download log purged after two years, then
the videos, games and people only that log named.

1. **Live streams** (`live-sync.ts`): see Live streaming.
2. **Stream copies** retried for `processing` videos without a `stream_uid`; one whose segments aren't joined yet is
 looked for in R2 as a joined file, or the joiner is asked about it, instead (every one, every run: an ask is
 answered at once, `join-service.ts`).
3. **Processing to ready.** Read Stream's details, store the duration, and ask Stream to build the MP4 download. A
  Stream error marks the video `failed`; uploading the game again replaces it (`clearSlot`), nothing needs deleting. A
  team manager's Delete video or Move video, a removal request's Delete video included, gives the game another week
  from then (`waitAgain`, `waiting_since`).
4. **HD MP4s.** For ready videos without `hd_ready_at`, check the download: ready means store the time and log it for
 Notifications; none means ask Stream again (which covers a failed request in step 3). Stream saying it can't make
 it sets `hd_failed_at`, which takes the video out of this step (and out of "busy" and Right now), writes one
 Problems line and asks Stream once more; the game page's Download HD video still asks Stream itself.
5. **Clips.** Processing clips become ready (and get their MP4 started) or failed. A clip's place taken over ten minutes
 ago and never filled (the Worker stopped between taking it and saving Stream's clip) is given back (deleted).
6. **Retention and clean-up.** Delete videos past `delete_after` (the Stream copy, the R2 original if R2's 30-day rule
 hasn't already, then the row, softly). Cancel uploads abandoned for 7 days. Delete download log rows older than 2
 years, activity older than 90 days and `video_views` older than 30 days. A video a person deleted (a team manager,
 or a removal request) leaves the site at once, but its Stream copy, clips and R2 original are kept until
 `purge_after` (a day later), then deleted here. To bring one back before then, clear `deleted_at`, `deleted_reason`
 and `purge_after` on its row (and `deleted_at` on the game, if the whole game was deleted), as long as the game has
 no other video. Photos past `delete_after` go too, 50 a run (`enforcePhotoRetention`), Images first. Then the
 tombstones (`tombstones-service.ts`): a video, clip, game or photo deleted over 90 days ago, its media long gone,
 goes for good with its own child rows, a few a run, unless something kept names it: the download log (two years) or
 a removal request keeps a video, a request or a favourite keeps a clip, a kept video keeps its game. A deleted game
 from PlayHQ stays while its PlayHQ fixture is on the site, so the next check doesn't add it again.
7. **PlayHQ fixtures.** Each added fixture still being checked is read again once its last check is 8 hours old
 (`playhq-service.ts`). Each league game's phase of the season comes from its grade's name in the feed (the game's,
 else its round's, else the team's). Games are matched by PlayHQ's game id (deleted games too, so a deleted game stays deleted), or
 else to a hand-added game on the same day and competition, the one at the same time first, so two games on one day (a
 tournament) each take their own (`playhq-adopt.ts`). New games are added, changed ones updated, and ones
 PlayHQ dropped get `playhq_gone_at` (never deleted). When a fixture is checked, and stops, is in one place
 (`playhq-checks.ts`), for the checks and Fixture's words alike. A tournament is read every hour from its first
 game's day to the end of its fourth (its last game's, if later), as it runs Friday to Monday and its finals appear
 as they're made, and isn't read after that night. Checks stop six weeks after a VJBL fixture's last game (2025/26
 had a four-week break, and finals came a week at a time), and 60 days after a fixture with no games was added. A
 fixture that keeps failing stops on the same days. PlayHQ is read from the public feed its own team pages use (`api.playhq.com/graphql`,
 `discoverTeamFixture`, sent with `Origin: https://www.playhq.com` and a `tenant` header). It isn't the official API
 (that needs a key from PlayHQ), so it may change; a failed read is shown on the fixture and the games stay as they
 were.
8. **Final scores** (`scores-service.ts`). A PlayHQ game with no score is asked about from half an hour after
 tip-off (`discoverGame`: status and both sides' scores) every run until 3 hours after it, then about hourly
 (`games.score_checked_at`) until 3 days after tip-off, then never; at most 4 a run. Only status `FINAL` with both
 scores enters it (ours is the side whose team id is the fixture's). A score already there is never replaced, even
 one a team manager typed while PlayHQ was being asked, and a game with a score is never asked about again. A failed
 read is only logged (`playhq_score_failed`), as the team manager can always enter the score on the game page. Only
 a typed score can be cleared (PlayHQ would put its own straight back); PlayHQ's is fixed by saving over it.

After every team's steps, the run sets games nobody filmed to No video (`no-video-after.ts`): one read of every active
team's games (`unfilmedGames`, all-teams-repository.ts) that started over a week ago, with no undeleted video row of any
kind (failed included; a deleted one, a lost recording say, doesn't hold the game), no open live stream
that was used (noted live, ended, or with a recording), and not set back to Video by a team manager in the last week
(`games.waiting_since`, stamped by `BACK_TO_VIDEO` whenever a game goes from No video to Video, so footage that turned
up late gets a week to be uploaded). `games.no_video_auto_at` marks a No video as the site's until the game is set back:
a week's or a PlayHQ fixture's Video switch leaves the site's No video alone, `clearNoVideoUnlessSite`. Each is set to No video and stamped as the site's (`setNoVideoBySite`), a Go live that was only opened is closed
(`closeUnusedLive`), and a `game_changed` Log line by `site` says why. Then it deletes a slice of any closed team whose
date has passed (Deleting a team), sends
any ticket email that didn't go (a few a run; one that fails again is logged as `ticket_email_failed` and never fails
the run), and checks Stream's minutes (at most hourly), the site's server errors and emails waiting (Emails, the
support desk and monitoring).

Every record is processed even if one fails. Failures are thrown at the end as an `AggregateError`, so the run shows
as failed in Workers Observability, and six failed runs in a row raise a ticket. Each failure is noted with its step
(`live`, `processing`, `clips`, …, named in `jobs/sync-team.ts`) and its record's ids (`runEach`'s `idOf`), and becomes
a `job_failed` line naming them and a problem naming the step. Batches are capped to stay inside the
run's 200 outside calls; work past that
waits for the next run and is logged as `deferred`.

## Stream's events, through a queue

`src/jobs/stream-events.ts`, the Worker's `queue` handler in `src/index.ts`. A Stream event subscription sends
`video_state.ready`, `video_state.errored` and `download.ready` to a queue. Stream allows one subscription an account,
so there's one queue, the live site's: `courtside-stream-events` (named from `deploy.config.ts` `worker`), read by
`courtside`. Staging has none. The subscription covers the whole account and can't be filtered, and Stream is shared by
staging and the live site, so staging's videos' events reach the live Worker too and are passed over.

1. Each event's Stream uid is read (`streamEventUid`: a video event's `payload.uid` or `payload.id`, `download.ready`'s
 `payload.videoId`). Any other event, or one it can't read, is skipped.
2. One query finds the teams holding those uids in this site's own database (`teamsWithStreamUids`,
 `jobs/all-teams-repository.ts`, a `CROSS_TEAM` file). Staging's videos match nothing and are passed over. A
 team deleted, or being deleted, is left alone, as the 5-minute job leaves it.
3. Each team runs its processing, HD MP4 and clip steps once for the batch (`runTeams`), the same steps as the
 5-minute job's, with a budget of 60 outside calls a batch (`EVENTS_FETCH_BUDGET`).

The steps read Stream and the database afresh, so an event that comes twice, late or out of order changes nothing. A
batch and the 5-minute job can reach the same video at once: `markReady`, `markHdReady`, `markHdFailed`,
`dropStreamCopy` and `markCopyGone` say whether they changed the row, and only the run that did goes on and logs it. A
step that fails is a `stream_event_failed` line (with `teamId` and `step`) and is left to the 5-minute job; work past
the budget counts as deferred, not failed. Every message is acked once its teams have run. Only a database that can't
be read throws, and the queue sends the batch again a minute later (`retryDelay` 60, up to 3 retries). Each batch logs
one `stream_events` line: events, skipped, videos, teams, deferred and errors.

Trigger settings (`cloudflare.config.ts`): batches of up to 10 events or 5 seconds, one batch at a time
(`maxConcurrency` 1, as the 5-minute job may be on the same team). None in `cf dev` or on staging, as there's one subscription
an account: on staging a test video turns ready with Platform's Run the 5-minute job now. The queue must exist before
the first deploy that names it, and the subscription is made after that release (`docs/runbooks/cloudflare-setup.md`
§3, Stream's events).

Live input events aren't subscribed: saving a live recording isn't built to run beside the 5-minute job, so live
streams stay with it. Clips stay on the REST API too (`platform/stream-clips.ts`): the Stream binding's `clip()` takes
only the start and end, with no signed-URLs-only and no metadata.

## The 3am job: the backup, the sweep, the sign-in's leftovers, seasons that are over and the nightly checks

Cron triggers are UTC only, so two fire, 16:00 UTC (3am in daylight saving) and 17:00 UTC (3am in winter), and the
job runs on whichever one is 3am in the club's time zone (`dailyDue` in `src/jobs/daily.ts`).

**The backup** (`src/jobs/backup-db.ts`) writes a plain-SQL copy of the whole database (every table, then every row,
parents first, then the indexes; the sign-in's four tables go without their rows, so a copy holds no session or code
hashes and no addresses or IP addresses from the limits, and a restored site starts everyone with a fresh code) to `backups/d1/courtside-YYYY-MM-DD.sql` (the local date) in the originals bucket.
An R2 lifecycle rule deletes each file after 14 days, so two weeks of copies are kept. Each backup is checked: the dump
holds one row line for every row read, R2 stores exactly those bytes (a SHA-256 R2 checks on the way in, then the size
read back), and no key table (teams, members, games, players) has emptied, and no more than half the rows have gone,
since the last backup. The row counts per table, the checksum and any problems are saved on the file. A failed check
fails the run, and Platform shows the last backup, warning when it's missing, more than a day old or failed its checks.

**The sweep** (`src/jobs/sweep-orphans.ts`) then removes what's left behind:

- Stream videos and clips no team's rows point to any more. Stream and Images hold every team's things, so it reads
 every team's records first, and deletes nothing if any team's can't be read. A recording made from a stream that's
 still open is kept however old: an external app's save can wait (on another upload of the game still uploading, say),
 and no row points at its recordings until it's saved.
- Live inputs of streams that are no longer open (a test stream's, say), once they're two days old.
- Images no live photo row points to (a photo whose save failed), also two days on. One whose upload time isn't known
 is kept.

If most of Stream or Images looks unused (an empty or wrong database), it deletes nothing and fails loudly. The 20
deletes a night are shared by all three. How it went (when, what it found and removed, or why it failed) is written
over `backups/sweep.json` each night, and Platform shows it under the backup line: Workers Logs dropped the whole
24 Oct 2026 run, so the logs alone can't say. R2 needs no sweep, as its lifecycle rules delete every object after 30
days and unfinished uploads after 7.

**The sign-in's leftovers** (`src/jobs/daily.ts` `purgeSignIn`): sessions that are over (signed out, or past their 30
days), codes older than a day and sign-in events older than a month (31 days) are deleted, and the count logged
(`sign_in_purged`).

**Seasons that are over** (`src/jobs/close-seasons.ts`): a team's site stays open and everything is kept until the end
of 31 December of the year its season ends, in the club's time zone (`seasonEndDeadline`). The first night after that,
each running team past it is closed by `closeSeasonOver` (`team-lifecycle-service.ts`), the same close as End season's
"When they're due": read-only, `delete_after` its due date, and a `team_closed` line in the Log by `site`. That date has
passed, so the 5-minute job starts deleting it that night (Deleting a team, below). A team still uploading or streaming
is refused, as End season refuses it, and left running for the next night (`season_close_waits` in the logs; the night
doesn't fail). An admin can end a season earlier on Teams.

**The nightly checks**: photos against Images' 100,000 (from the sweep's own list), the database's size, and each
running team's costs against its season's budget (`budget-checks.ts`, reading Cloudflare's minutes watched and the day's
exchange rate as Costs does; a team onboarded for next season from its season's first month). Then Costs' months over
a week ago are saved in `cost_months` (`costs-saved.ts`), as Costs shows them, unless Cloudflare's minutes watched or
bill couldn't be read. The server error counts older than two days are forgotten, and how the night went
is recorded (the 3am job's own alert).

**Restoring.** Time Travel (built into D1: restore to any minute in the last 30 days on Workers Paid) is for "undo a
bad change"; the nightly files are for "the database itself is gone", or a copy to download. Restore a file into a new,
empty database with `npm run restore-d1 -- courtside-YYYY-MM-DD.sql <NEW_DB_ID>` (`scripts/restore-d1.mjs`, see the
runbook). `cf` has no import, so it goes in through `cf d1 query`, a request at a time, each its own transaction on D1,
which is why rows go in parents first. `--sqlite <file>` runs the same restore into a local SQLite file, to drill it.

## The game check: is each coming game good to go

Every 5-minute run, `checkComingGames` (`src/features/admin/game-day-checks.ts`) reads every running team's live games
in the next `HOURS_AHEAD` (8) hours in one trip (`game-day-repository.ts`, a `CROSS_TEAM` read). When any of them has no
`games.ready_checked_at` yet (so 8 hours before each tip-off), or the alert isn't ok and was last checked an hour ago, it
checks them and stamps them; Platform's **Run the game check now** (`checkGames`) checks the next 7 days' at once. It
asks: does Stream answer, with `MINUTES_A_GAME` (60, a game) free for each
game; is each game's open Go live input still in Stream (gone is a warning: `openLive` sets up a new one); does the
joiner's self-test join; did the 5-minute job run in the last 15 minutes (not asked on staging); is any other alert up.
`gameDayReadiness` turns that into the `game_day` alert's level and words, and `setAlert` raises or resolves its ticket
as for every alert. The button's answer on the week stands until a game's 8-hour check, or for a week: while it isn't
ok, `checkComingGames` checks the week's games again every hour, and it's set to ok once they're fine or the week has
no live game left. A 5-minute run whose outside calls are used up (`FetchBudgetSpent`) judges nothing and leaves the
check to the next run. `NOT_A_GAME` lists the alerts that don't touch a game: Team budgets, AI models, photos in Images, the 3am job's
own alert (`daily_job`) and video storage (whose minutes it checks itself). It never throws: a failure is a problem in the Log (`alertFailed`).

## Manage team: the setup checklist and the end-of-season pack

**The setup checklist** (`teams/team-setup.ts`, `team-setup-repository.ts`, `views/setup-card.ts`) is at the top of
Manage team while the season's on, until every step's done: the squad entered (`MIN_PLAYERS`, 7); someone set to Watch
and film, the coach and a team manager added (current, unhidden members by role); the fixture in; the roster made. One
query counts them (`SETUP_COUNTS`, shared with admin Teams' Setup column).

**The end-of-season pack** (`features/season/`) is at the bottom, folded until it's opened (open straight after its
button), for running and closed teams: when the footage goes (`lastDayKept`: the team's own `delete_after` once it's
closed, its season's end otherwise), every game's newest ready video with its HD download link, **Get every HD copy
ready** (`POST /season-pack/hd`, team managers, allowed once the season's over: asks Stream for each game's HD MP4 not
made yet, six at a time, carrying on past any Stream refuses), each player in the squad's ready clips under their name
(and those with no one in the squad tagged), and the photos' count and the roster's spreadsheet. Home's notice of when
the season's footage goes points team managers to it.

## Deleting a team

A closed team is deleted once its `delete_after` has passed: the end of 31 December of the year its season ends (what
Help tells families), or 3am on the night an admin chose, with the team's code typed (`src/jobs/delete-teams.ts`). A
team nobody closed is closed by the 3am job once that date has passed, so it's deleted that night too. The
5-minute run does it a slice at a time, after every team's own steps, with at most 20 calls to Images, Stream and R2 a
run (Stream's also come out of the run's 200 outside calls), so a big team's deletion never holds up a game night:

1. Its photos' images, each photo's row marked deleted as it goes.
2. Every Stream copy its videos and clips have, deleted ones too, each row's `stream_uid` cleared as it goes and kept
   with its team in `stream_uid_teams` (its live inputs' too, as its rows go), for Costs' minutes watched.
3. Every original or unfinished upload its videos have in R2, then anything else under `originals/<team id>/` (the
 whole folder, every page of R2's list followed to its end, as a page can be short while more remain).
4. Once nothing of it is left in Images, Stream or R2: its rows, child first, in one batch (all or nothing). The team
 becomes `deleted`, a tombstone kept for the download log, and the Log says what went (`team_deleted`, by "site").

The download log (kept two years) keeps the videos, games and people it names, with no media, marked deleted and
removed. After two years the log's rows go (retention), and then those rows too. Once nothing of the team is left
(straight away for a team nobody downloaded from, a test team say), its own row goes in the deleted team's next step,
so its id is free for a new team (no `-2`): its Log lines keep its code and season (`admin_log.team_code`,
`team_season`), and Costs' figures for it go. A call that fails leaves what's done
done and fails the run loudly, but the rest carry on: one failing item, or one team's failure, holds up nothing else,
and the team's rows wait for a run that leaves nothing of it in Images, Stream or R2. Only the run's 20 calls, or its
outside calls used up, end its deleting; the next run carries on. Something Images or Stream says is gone already
counts as deleted. Live inputs are
left to the nightly sweep, as always. While it's being deleted, a team has no steps of its own (no new Stream copies),
can't be reopened, and is gone from its members' teams.

## Emails, the support desk and monitoring

The site emails its admins, a new team's team manager their welcome, a support ticket's own team manager, and a
game's filmer about minutes still on their phone (`live/kept-email.ts`), and nobody else. Emails go through Cloudflare Email Sending (the `ADMIN_MAIL` binding, from `alerts@saints.example` only).
`features/admin/admin-mail.ts` is the only code that sends, and it takes the recipients from the `admins` table or the
team's members list when it sends, never from its caller, and never someone locked (`locked_people`): a locked admin
gets no admins' email and can't be given a ticket, a locked team manager gets no welcome or ticket reply, and someone
locked can't be made an admin until they're unlocked. On staging, an email meant for a team manager goes to the
admin who wrote it instead. Emails are plain text, but for the welcome and the sign-in code: they go in the site's style too, their HTML beside their plain text (`ui/email-layout.ts` is the shared top bar, cards and footer;
`welcome-message.ts` and `views/welcome-email.ts` build the welcome from the same sections, `auth/sign-in-email.ts`
the code's). They carry no images. The code email, the welcome, the sign-in page
and Help tell Hotmail and Outlook users to mark it Not junk and add alerts@saints.example to their contacts: Microsoft
learns a new sender's reputation from that.

### The support desk

`features/support/` (the team manager's side), `features/admin/support-desk-*.ts` (the admins'), and the
`support_requests` and `support_messages` tables.

A team manager's question (`/support`, closed seasons too, at most five a day) is a ticket with an owner (an admin)
and a status. The admins' queue (`/admin/support`) has a view for what needs an answer (new and open), yours, waiting
on the team manager, resolved, and all. A ticket's page (`/admin/support/:id`) has the conversation, one box to
reply, reply and resolve, or add a private note, and beside it the status, owner, who asked and their team. The team
manager sees their own tickets on Support (`/support/:id`), never the private notes.

A ticket is one of two types (`kind`, migration 0052): a support question, or a **feature request** (Feature request
in the form's dropdown; saved as about something else). Each type has its own queue, as a tab with how many need an
answer (`?type=feature`). A feature request has a stage instead of a status (`feature-requests-service.ts`): under
consideration, planned, shipped or not planned, each emailed to the team manager; setting one leaves the next word to
them (status waiting), and shipped and not planned close it (resolved). A reply keeps its stage; the team manager's
reply needs an answer again. An admin can move a team's ticket to the other type, which starts its stage again; the
site's own are always support. Each queue has its figures (`desk-figures-repository.ts`: how many need an answer and are
nobody's, the oldest waiting, waiting on team managers, closed this week, the median first reply over 30 days), views
with counts, a filter bar (team, owner or nobody's, words: all in the query), and a table flagging one that has waited
a day for an answer.

```mermaid
stateDiagram-v2
 [*] --> New: a team manager asks, or an alert starts
 New --> Open: an admin takes it, gives it, or adds a note
 New --> Waiting: an admin replies
 Open --> Waiting: an admin replies
 Waiting --> Open: the team manager replies
 New --> Resolved: an admin resolves it, or its alert clears
 Open --> Resolved: an admin resolves it, or its alert clears
 Waiting --> Resolved: an admin resolves it
 Resolved --> Open: the team manager replies, or an admin reopens it
```

Everything is saved first, with who it's for (`email_to`), then emailed:

- a new ticket, and a team manager's reply, to every admin (Reply-To the team manager);
- an admin's reply, and a ticket marked resolved, to its team manager (Reply-To the admin);
- a ticket given to another admin, to them.

Any email that didn't go is sent by the 5-minute job, a few a run for the whole site. One that fails again is logged
(`ticket_email_failed`) and never fails the job; the email alert raises it after an hour. Someone no longer there (a
team manager off the list, or an admin removed since they wrote it) is skipped and logged (`ticket_email_skipped`). A
ticket resolved before its first email could go never sends it. Each email is claimed before it's sent (`emailed_at`
set only where it's still empty, `support-email-repository.ts`), so the page and the 5-minute job trying the same one
at once send it once; a send that fails clears its claim for the next run.

The site's own tickets (below) have no team and nobody to reply to: they're open or resolved, never waiting on
anyone, and an old one can't reopen while a newer one about the same thing is open (a unique index allows one open
ticket a kind). Access requests from the sign-in page are site tickets too (kind `access:<email>`, Signing in), and so are sign-in
codes to an address that bounces (kind `bounced:<email>`).

### Monitoring

`alerts-service.ts`, `usage-checks.ts`, the `platform_alerts` table. the site owner wanted "only actionable tickets": something
to buy or something to fix, and no spam. Two checks of one kind at once (a job's run and Check again) tell its news
once: a level is saved only while it still stands as that check read it, and a ticket the other check opened at the
same moment (the unique index refusing a second) counts as opened.

| What's watched | Checked | Warns | Urgent | Clears |
| --- | --- | --- | --- | --- |
| Stream's minutes left | 5-minute job, at most hourly; and from Stream's own figure whenever Insights or Platform opens (so Check again checks it) | under 2 games (120 minutes) a running team | under 1 game (60) a team (one game night won't fit, as the game check) | 50 above the warning |
| Photos in Images (of 100,000) | 3am job, from the sweep's list | 80,000 | 95,000 | under 78,000 |
| The database's size (of D1's 10 GB) | 3am job, D1's own answer | 4 GB | 9 GB | under 3.8 GB |
| Server errors (this hour and last) | every 5-minute run | | 10 or more | under 3 |
| Emails waiting more than an hour | every 5-minute run | | any | none |
| The 3am job | each night; and every 5-minute run checks it ran (not on staging) | | a failed night, or no night for 26 hours | a good night |
| The 5-minute job | each run; and the 3am job checks it ran (not on staging) | | six failed runs in a row, or none for 15 minutes | a good run |
| The month's emails | each run | 2,400 of the 3,000 Workers Paid includes | 2,850 | under 2,300, or a new month |
| AI models (Workers AI) | the 3am job, and whenever Platform opens | a model with a planned retirement date | two weeks before it, or a model gone from the catalog | every model current |
| Team budgets (Costs) | the 3am job, and whenever Costs or Insights opens | a running team's season estimated over its budget | a running team's costs so far over it | every running team within its budget |
| The video joiner | the 3am job, joining its own test files | it doesn't answer, or can't join them | a game's video couldn't be joined after 6 tries | a good night's join; after an urgent one, only once every such game is dealt with (Keep the first part, or its video deleted) |
| The game check | the 5-minute job, for each live game 8 hours before tip-off, then hourly while it isn't ok; Platform's button for the week's | a Go live input gone, the joiner not ready, or another alert's warning that touches a game (not video storage's: it checks the games' minutes itself) | Stream not answering or short of minutes (60 a game), the 5-minute job stopped, or another urgent alert that touches a game | a fine check, or no live game left in the next 8 hours |

Each level is saved, and Platform and Insights' Alerts section show it with its ticket. A level only drops once its figure is past the clearing
point, so one sitting on a line doesn't flap.

```mermaid
stateDiagram-v2
 direction LR
 [*] --> Ok
 Ok --> Warn: past the warning point
 Ok --> Urgent: past the urgent point
 Warn --> Urgent: worse
 Urgent --> Warn: better
 Warn --> Ok: cleared
 Urgent --> Ok: cleared
```

- **Leaving ok** opens a ticket from the site, saying what's wrong and what to do, emailed to the admins once.
- **Worse** renames the ticket for how it stands now, moves it up the queue, and sends one more email.
- **Better, but still on** adds a line to the ticket, with no email.
- **Back to ok** resolves the ticket by itself, with no email.
- **No reminders.** A ticket an admin resolved while its alert stays on is left alone until things get worse.

A check never fails its job: the level is saved first, and a ticket's email that doesn't go is sent later.
Admins being added or removed, and Platform's **Send a test email**, are emailed to every admin (the one added or
removed too) and logged.

## The admin area

Site admins only (`src/features/admin/`), on a computer or a phone. Each page sits in `views/admin-layout.ts`: a
sidebar in the club's colour on a computer, one row of sections that scrolls sideways on a phone, with counts beside
Insights (alerts that aren't ok, red when one is urgent) and Support (tickets waiting for an answer). `public/admin.css` is
loaded on admin pages only, on the site's colour tokens, and `public/admin.js` scrolls the phone's row to the current
section and keeps one More menu open at a time.

- **Insights** (`/admin`, the landing page; `insights-*.ts`, `views/insights-*.ts`) reads the database for its
 figures; only its Alerts ask outside it (Stream, Cloudflare and R2, below). First the Alerts, with what needs an
 admin (`insights-attention.ts`: alerts, support tickets waiting, feature requests waiting on a line of their own, families'
 removal requests in any team, a running team with no team manager), worst first. Then a scoreboard of the whole site
 with each figure's last 12 weeks, first views week by week, when families watch (a heatmap of days and hours,
 local time), the rest as small charts (`insights-chart.ts`), the teams side by side, and what stands out. Every
 team's figures come from one query; the weeks come from hourly counts put into the club's weeks in code. Clips count
 only the ones people make (`part = 0`, with a Stream video), never an app stream's further parts (migration 0014). With no
 team on the site (a new install), Get started takes the numbers' place.
 `/admin/insights` redirects here.
- **Teams** (`/admin/teams`): every team that isn't deleted, running ones first (season as its label, 2026/27, as on
 Edit; status, with when a running team closes by itself, "Closes by itself after Fri 31 Dec 2027"; people,
 team managers, setup (`teams/team-setup.ts`: "3 of 4" and what's left, as Manage team's checklist), last used, open
 tickets), each with Open (it becomes the admin's current team, as its team manager)
 and a More menu: View as Watch only, Watch and film, coach or team manager, Edit, and End season and close team; or, its season over,
 Edit, Reopen and Delete tonight (Cancel tonight's delete once that's set; just Edit once its footage date has passed,
 when it goes tonight).
 - **Onboard a team** asks only for the code, the season (this or next), the team manager's name and email, and who
 to ask. The site then emails the team manager a welcome (Reply-To the admin), and the welcome page says whether it
 went, with the message to copy and **Email it again**.
 - **Edit**: who to ask, any time; the code and season only until the team's first game (to fix a typo; the id stays).
 - **End season** closes the team: read-only at once, and refused while a phone is sending the team an upload, a
 recording or a live picture (in the last 15 minutes), or while End game's minutes are still on a phone and the site hasn't saved the recording by itself yet. **Reopen** works until deleting starts, unless an open
 team has its code by then, and never once its footage date has passed: the 3am job would close it again with that
 date and it would be deleted that night, so Reopen and Cancel tonight's delete each say so and offer nothing.
- **Support** (`/admin/support`): the ticket desk (Emails, the support desk and monitoring); its menu link counts
 tickets waiting for an answer.
- **Alerts**, at the top of Insights (`health-load.ts`, `health-*.ts`, `views/alerts-section.ts`; `/admin/support/alerts`,
 its old address, lands there): is the site all right, in one answer: "All green" when it is, else how many urgent and
 warnings. Then what needs an admin (Insights' list without the alerts), and every check as a light, worst first: the
 twelve alerts as they stand (the team budgets checked as it opens, which reads Costs' figures), and what it checks
 itself, asking Stream, Cloudflare's figures and R2's list of backups (the nightly backup and clean-up, older than 36
 hours; Stream answering; videos processing over 4 hours since their processing began (`processing_at`, so a recording
 the site saved late isn't stuck the moment it starts); uploads failed
 in 7 days; the Worker's errors in the last 24 hours, 1% warns and 5% is urgent; over 100 sign-ins refused in a day),
 then what's going on now (live streams open, uploads under way (a live stream's own recording counts as live, not an upload), devices signed in). Grey for what hasn't been checked
 yet (staging's jobs). Insights' menu link counts the alerts that aren't ok.
- **Platform** (`/admin/platform`): the site's health, each thing once. A row for each thing watched, with its figure
 against its limit and its alert: Stream's minutes, the sign-ins (devices signed in, and the last 24 hours' codes), photos against Images'
 100,000, D1's size against 10 GB (from D1's own answer, or Cloudflare's), server errors, emails, the 3am job with the
 backup and the sweep, and the 5-minute job. Cloudflare's own last 30 days come from
 `platform/cloudflare-insights.ts`, with the read-only account token `CF_INSIGHTS_TOKEN`: one GraphQL query for the
 Worker's (the one `WORKER_NAME` names, `staging-courtside` on staging, so staging's are its own) requests, CPU and errors, D1's rows, the originals in R2, Stream's minutes watched, Workers AI's neurons, and
 the zone's requests and threats. The page waits 4 seconds for Cloudflare and 3 for
 Stream, then shows itself without them.
- **Costs** (`/admin/costs`; `costs-*.ts`, `budget-checks.ts`, `views/costs-*.ts`): what each team costs on Cloudflare,
 this month, its season so far and its season estimated, against its season's budget, laid out as a dashboard as
 cloud cost tools do (server-side SVG; `views/costs-widgets.ts` for the smaller widgets): the figures as a row of
 tiles (this month with its months as a sparkline and the change on last month, the season so far against its
 estimate, the season estimated, the budgets, a player a season (with a month and this month), Stream's storage now, by Stream's own count, against what's bought), every team's
 months stacked by kind of cost (estimated months shaded) beside where the money goes (this month and the season) and
 what the teams used this month, the running teams' total against their budgets beside every team's season on one
 scale, Team by team (`views/costs-team-months.ts`: every team month by month in one grid, shaded by cost, with every
 team's total), and each team's months, budget used and cost a player a season and a month (over the players in its squad). A team onboarded
 this month or partway through last says it's its first, or first full, month. A season is past (`seasonStanding`,
 `costs-summary.ts`: its last month stands as this month) only once its footage's kept months are over too; until
 then the month under way is this month, and a team whose season is over has its kept months to come estimated at what
 it stores now (`costs-estimate.ts`). Every team's budget counts once the season's own twelve months are. The widgets sit in a grid (admin.css,
 `.costdash`) so no chart is drawn much bigger than it's made. Each team has its own page (`/admin/costs/:id`), laid
 out the same way (its months against a twelfth of its budget, dashed), with what a player and a game cost, its budget
 (set there) beside its running total, and its months as a table. Download for Excel (`/admin/costs/report.xlsx`,
 `costs-report.ts`) is the season and currency the page shows as a workbook of five sheets (Summary, Teams, Months,
 Team by team, Cloudflare bill), numbers kept as numbers (`shared/xlsx.ts`: several sheets, dollars, counts, percentages).
 - **Actual and estimated**: Cloudflare's
 billable usage (`platform/cloudflare-billing.ts`, `features/admin/costs-bill*.ts`) is read every night and when Costs's
 copy is 20 hours old, into `billed_usage`. For the days it covers, its charges for watching and R2 replace the model's
 (`costs-reconcile.ts`, shared out by minutes watched and GB of originals) and its other charges join the shared costs;
 the plan's free watching it shows comes off the estimate. Every figure carries an Actual or Estimated pill; the chart
 says each month's; the Cloudflare's bill widget shows the period's charges, fees and each product's free allowance.
 - **Currency**: the club's (`CLUB.currency`), or Cloudflare's own US dollars (`?cur=usd`). The model counts in US dollars
 (`costs-prices.ts`); a page turns them into the currency asked for (`costs-currency.ts`) at the day's rate: the
 European Central Bank's, from Frankfurter (`platform/exchange-rates.ts`), saved in `exchange_rates` and read again
 after six hours, the last saved when it doesn't answer (asked again 15 minutes later, not on every page), a set
 $1.42 before any's been read (`costs-rate.ts`).
 - **Who pays what**: a team's own Stream storage bought past the bundle's 1,000 minutes (by the minutes each team
 stores), minutes watched (US$1 a thousand) and R2 past its free 10 GB (by each team's share of the originals, each
 kept 30 days; a clip is stored until it or its video goes), in any month: last season's footage, kept to the end
 of December (`keptMonths`), is its team's, and so is an upload before a team's season; such a month shows on the
 team's page and its season's. Workers Paid, the Images and Stream bundle, the domain and minutes watched no team has are shared
 between the teams running that month in their own season, by the days each ran in it, so every month's teams add
 up to the month's costs. A month over a week is saved by the 3am job in `cost_months` and read from there after
 (`costs-saved.ts`): a video or team deleted later changes nothing in it (a team onboarded after a saved month, even
 with a deleted team's id, has nothing in it). Minutes watched come from Cloudflare's analytics
 by video (`minutesByVideo`), each put to its team and saved by month in `cost_views` (read again when over an hour
 old; kept when a team is deleted, and a deleted team's videos still put to it by `stream_uid_teams`). The estimate: 30 games a season spread over the months left, each 60 minutes of
 video, three clips and 9 families each watching it twice, until the team has three games still on the site; till then
 the other teams' own figures, averaged game for game, stand in, and the baseline only while no team has any
 (`costs-estimate.ts`). Each month to come counts at least the Stream storage bought now (billed until it's lowered),
 more once the minutes stored need it.
 - **Budgets**: every team's season budget is $200 until one's set on its Costs page
 (the club's currency; logged; empty goes back to the default). Over budget so far is the `budget` alert's urgent,
 estimated to go over its warning (one alert for every team, the worst first; checked when Costs or Alerts opens
 and by the 3am job; a team onboarded for next season is left out until its season's first month, as till then its
 estimate carries a whole season's fixed costs alone). Cloudflare's bill is the true figure.
- **Admins**: add (the email typed twice) and remove (it asks first; never yourself, never the last admin, checked in
 the same statement; a removed admin's hidden memberships go in the same batch).
- **Changelog** (from `CHANGELOG.md`; `changelog-weeks.ts` counts each day's changes into the 53 weeks ending this week, and `views/changelog-heatmap.ts` draws them as Insights' heatmap does) and **Log** (`log-routes.ts`). First its **Right now** (`views/log-now.ts`, from
 `listSiteInProgress` and `listSiteWaiting` in `activity-admin-repository.ts`): every team's live streams, uploads,
 processing and HD downloads, and removal requests waiting, each with Open through the team switch; it follows the
 Team filter alone. Then every line of the local days asked for (the last 7 days unless today, yesterday, the last
 month or any two dates are chosen), from four sources merged newest first (`log-entries.ts`, the newest 5,000 of each):
 the admin log (admins', team managers' and the site's changes, Go live, photos, clips deleted, and a video, clip or
 photo deleted or kept for a removal request), the sign-in's events, the teams'
 activity (`listActivityLog`, leaving out live_started, live_saved, video_deleted and game_deleted, which the admin log
 has with who did it) and problems. Each event's name, tone and group (Admins, Teams, Videos, Photos, Sign-ins,
 Problems) is in `log-events.ts`; a run of one person's photos within 30 minutes is one line (`log-photos.ts`). Every
 line from a person carries its device (`AppDeps.device`, "iPhone, Safari" from the User-Agent in `handleRequest`,
 `shared/device.ts`; "" for the jobs and anything that isn't a browser, and for the site's own lines). A table a day
 at a time, 100 lines a page, filtered in the address (`log-filter.ts`: which group, who, team, event, kind of device,
 words, only warnings, device views hidden, all combined), each filter offering what the others leave with how many
 lines; a person, team, event, device or address in the table filters to it; `/admin/log.xlsx` is the lines the
 filters show.
- **Problems** (`problem-log.ts`, `problems-repository.ts`, migration 0062): anything that failed, a line each,
 written beside the Worker log line where it happens: a request answered 5xx (`app/request-errors.ts`, with who and
 their device), each job failure (`jobs/job-problems.ts`, under its team, its detail starting with its step, as `processing: …`; the 5-minute run's closing checks are
 wrapped like its steps, so a check that fails never loses the others), an email that didn't send, an alert that
 couldn't be updated, Stream, PlayHQ, Images, Cloudflare, Frankfurter or Workers AI not answering, and what the phones
 report: Go live's notes marked as problems (`p: true`: the camera or sound lost, the connection dropping, Go live
 refused, Resume camera failing) and `/api/problems` from the upload and photo pages (`public/problems.js`; not for a
 5xx, which the site has already; 30 a person an hour, past which a report is answered ok and writes nothing). The same problem (kind, team, person, words) again within 30 minutes, the same day,
 counts on its line (`times`, `first_at` to `at`), so an outage is a line. Kept a month (the 3am job), and a deleted
 team's go with it. Writing one never fails what it's about. Left out: the Log's own writes failing
 (`team_log_failed`, `activity_log_failed`, `live_log_failed`, `problem_log_failed`) and bookkeeping that can't log
 itself (`last_seen_failed`, `server_error_count_failed`).
- **Documentation** (`/admin/docs`; `views/docs-*.ts`, `public/docs.css`, `public/docs.js` and `docs-search.js`: laid
 out as a documentation site, the contents in groups with a search box down the left (behind a button on a phone),
 one section at a time with a breadcrumb and cards to its neighbours, "On this page" down the right on a wide screen;
 the search indexes every heading, paragraph, row and caption off the page itself, and a plural finds its singular,
 `search-words.js`, shared with Help's search): this file and the Cloudflare runbook's
 current state, written for people, with diagrams drawn as server-side SVG and coloured by classes (light and
 dark, no inline styles). Nothing is read from the database. A change to how the site works or is set up changes
 that page too, in the same commit. Its sections are listed once, in `views/docs-groups.ts`. "Working with an AI
 coding agent" shows `docs/agent-setup.md` as it is in the repository (through `agent-setup-text.ts`, which `npm run docs` writes), with a Copy button, so the
 page and the file can't differ; `AGENTS.md` points other agents to `AGENTS.md` and that file.
 - **The Documentation AI assistant**, at the top of the page (`docs-assistant.ts`, `docs-knowledge.ts`,
 `public/docs-ask.js`; `POST /admin/docs/ask`): each section as plain text (a table's rows kept as rows, a diagram
 as its description and caption), the sections a question is about picked by their words (a word counts more the
 fewer sections have it, and more in a title; four at most, about 40,000 characters), and those alone sent to
 Workers AI's Gemma 4, the site's one model (`ai.explain`, thinking off, temperature 0.2, 700 tokens) with the
 question. The answer comes back as
 plain text with the sections it used, linked. 50 questions an admin a day (`docs_ask_counts`); a question nothing
 covers gets "the documentation doesn't cover that" without asking the AI; the AI failing says so.

Every change an admin makes is logged in `admin_log`, and each is made only from the state it applies to, so a change
someone else made first is refused and logs nothing.

## The data

### Tables

All timestamps are ISO-8601 UTC strings, except `games.starts_at`, which is local wall time (`YYYY-MM-DDTHH:MM`),
as fixtures are published, and `photos.taken_at` (local, to the second).

```mermaid
erDiagram
 teams ||--o{ members: "has"
 teams ||--o{ games: "plays"
 teams ||--o{ players: "squad"
 teams ||--o{ photos: "keeps"
 games ||--o| videos: "one video"
 games ||--o| game_scores: "final score"
 games ||--o{ win_seen: "win pop-up had"
 teams ||--o{ game_lines: "own lines"
 games ||--o{ live_streams: "streamed"
 live_streams |o--o| videos: "recording"
 videos ||--o{ clips: "cut from"
 clips ||--o{ clip_players: "tagged"
 players ||--o{ clip_players: "in"
 videos ||--o{ downloads: "logged"
 videos ||--o{ removal_requests: "asked about"
 clips ||--o{ clip_removal_requests: "asked about"
 photos ||--o{ photo_removal_requests: "asked about"
 members ||--o{ support_requests: "asks"
 support_requests ||--o{ support_messages: "conversation"
 platform_alerts |o--o| support_requests: "its ticket"
```

| Table | Key columns | Lifecycle |
| --- | --- | --- |
| teams | id (`<code>-<season>`: `b12.1-2026`), name, code (`b12.1`; one active team per code), season_start, ask_name (who members are told to ask; null: "your team manager"), status (active/closed/deleted), closed_at, delete_after, deleted_at, budget (its season's, in the club's currency; null: the default, $200), welcome_sent_at (when its welcome last went, for a second tap of Email it again; null if it failed) | Closed, then deleted; the row stays as a tombstone |
| admins | email (case-insensitive), added_by, added_at, removed_at | The site's admins, managed in the admin area; site-wide |
| members | team_id, email (unique per team, case-insensitive), name, role (watcher/filmer/coach/manager: Watch only, Watch and film, Coach, Team manager), last_seen_at, hide_scores, hidden (an admin's own way into a team: never listed or counted, no Last seen), removed_at | Soft delete; adding them again brings them back. A person has a row in each team they're in |
| games | team_id, starts_at, competition, round_label, phase (the league season's: grading1, crossover, grading2, championship; null otherwise, `games/season-phase.ts`), opponent, venue, live_stream (1, or 0: record and upload after), no_video_at (set: No video, which wins), no_video_auto_at (when the site set it, a week on with nothing filmed; cleared when it's set back to Video, or PlayHQ moves the game later), waiting_since (when it was last set from No video back to Video, or a team manager deleted or moved its video: it waits a week from then), playhq_game_id, playhq_fixture_id, playhq_gone_at, score_checked_at, deleted_at | Soft delete, only when the game has no video; the row goes 90 days after, once its last video has |
| game_scores | team_id, game_id (one row per game), ours, opponent (0 to 300), source (playhq/manual), entered_by, entered_at | The final score; Clear score hard-deletes a typed one. Never replaced by PlayHQ |
| game_lines | team_id, kind (upcoming, away, rivals_upcoming, playing, rivals_playing, played, rivals_played, won, won_by_one, lost, drew; one row each), lines (one a row, up to 20), updated_at | A team's own lines for a group its team manager changed on Manage team, Game lines; a group with no row uses the club's (`games/game-lines-club.ts`). Saving the club's lines, or an empty box, deletes the row. Deleted with the team |
| playhq_fixtures | team_id, competition (the league or Tournament), playhq_team_id, url, name, auto_check, game_count, checked_at, last_error, no_video | Hard delete on Remove (its games stay) |
| recording_segments | team_id, video_id, n (2 up), r2_key, r2_upload_id (NULL once complete), created_at, completed_at: a carried-on recording's later segments; videos also carry join_tries, join_tried_at, join_failed_at |
| live_streams | team_id, game_id, live_input_uid, started_by, status (open/saved/cancelled), source (camera/app), last_live_at, end_requested_at, end_kept_minutes (minutes still only on the phone at End game, as its page said), kept_email_at (when its filmer was emailed about them), recording_video_id, cancel_reason, created_at, finished_at | One open per game (unique index); a test's row is reopened for the next Go live, with its input; closed rows are kept. started_by is whoever's phone is streaming (set when it starts; until then whoever opened Go live for the game) |
| videos | team_id, game_id, status, stream_uid, r2_key, r2_upload_id, original_name, original_bytes, duration_seconds, failure_reason, uploaded_by, delete_after, deleted_at, deleted_reason, purge_after, hd_ready_at, hd_failed_at, processing_at, join_tries, join_tried_at, join_failed_at, repair_tried_at (a Go live recording Stream refused, sent to be repaired once), carried_on_at (a Go live recording carried on after its page closed: never a test), parts_asked_at (when a phone last asked where to send a part) | One active (not failed) video per game; soft delete (a person's delete keeps the media a day, until `purge_after`; `status` stays as it was when deleted); the row goes 90 days after, unless the download log or a removal request names it |
| downloads | team_id, video_id, member_id, kind (hd/original), created_at | Audit log, hard-deleted after 2 years |
| media_downloads | team_id, member_id, kind (photo/clip), item_id (no foreign key: the log outlives the photo or clip), name (the file it came as), created_at | The download log's other half: every photo (each in a zip too) and clip downloaded, with who took it; kept two years, and its people with it when the team is deleted, as `downloads` keeps its own |
| removal_requests | team_id, video_id, member_id, reason, status (open/video_deleted/kept), note, resolved_by, resolved_at | Kept |
| roster_families | team_id, surname (unique among current families, any case), removed_at, created_at, away (JSON list of [from week, back week], back null while it's off) | Soft delete; their upcoming duties are cleared and filled again. Added back by the same surname, the row comes back and its time away closes. Weeks before created_at and weeks away count as the family's share of those weeks (`roster-away.ts`), so it isn't caught up |
| roster_slots | team_id, week (Monday), duty (scoring/lollies/video), position, game_id (the game the duty is at), family_id, by_hand | Every game has its own duties. Filled by Generate roster and when the roster is opened (never at a game that has started); cleared when a week's games go, or a game does, and at a game still to come when it no longer wants the duty (No video, Scorers only, a duty switched off), while a started game keeps its slots (`syncRoster`); Save week keeps every slot a game that's been played holds (every game of an earlier week), whatever its No video or the team's duties say since, unless a pick replaces it or puts that family on another duty at that game (`wantedFor`), and fills only games still to come; one slot per family per game (unique index), and the roster gives a family one duty a week unless a weekend has more duties than families; by_hand: the team manager picked the family, so Generate keeps it |
| roster_weeks | team_id, week, extra_off (1: Scorers only this week; 0: All duties this week) | A week's own say over its extra duty; no row: the extra duty is on, except a weekend whose games are all a tournament's, which starts as scorers only |
| roster_duties | team_id (one row), lollies (on or off), lollies_label (the extra duty's name), lollies_family_id, video, video_family_id (a family who does that duty every week, and no other) | The team's duties beyond its two scorers, set on the Roster page; no row means Lollies and video, shared out |
| players | team_id, number (one current player each, 0 to 99), name, removed_at | The squad (at most 10), kept on Manage team; shown on Home and in the clip picker; a removed player stays on clips already tagged |
| clip_players | team_id, clip_id, player_id | Who's in each clip |
| clips | team_id, video_id, label, start_seconds, end_seconds, status (processing/ready/failed), stream_uid (none while its place waits for Stream), created_by, created_at, part (1: an external app's other part, which the site makes), deleted_at | Deleted with their video (the Stream copy first); the row goes 90 days after, unless a removal request or a favourite names it |
| clip_removal_requests | team_id, clip_id, member_id, reason, status (open/clip_deleted/kept), note, resolved_by, resolved_at | Kept |
| coach_notes | team_id, game_id, at_seconds, body, created_by, deleted_at | Coaches only; soft-deleted with the game |
| activity | team_id, kind, game_id, member_id, detail, device (the browser it came from, "" for the site's own), created_at | Notifications' feed, and the admin Log's Videos and Photos lines: uploads, live streams, processing, clips, removal requests, and a video or game deleted (with who); hard-deleted after 90 days |
| photos | team_id, image_id (its Cloudflare Images id, unique), taken_at, width, height, bytes, uploaded_by, delete_after, created_at, deleted_at, deleted_reason (admin/removal_request/retention), upload_key (the phone's key for it, unique in a team; none for older photos) | Not linked to games; soft delete once Images no longer has it; the row goes 90 days after, unless a removal request names it |
| photo_removal_requests | team_id, photo_id, member_id, reason, status (open/photo_deleted/kept), note, resolved_by, resolved_at | Kept; deleting the photo closes its requests |
| video_views | team_id, video_id, member_id, opened_at (first opening only) | Drives the New tag (a video is New for 21 days until you open it); hard-deleted after 30 days |
| favourites | team_id, member_id, game_id or clip_id (exactly one; once each per member), created_at | A member's starred games and clips; unstarring hard-deletes the row |
| win_seen | team_id, game_id, member_id (one row each), seen_at | Who has had a game's win pop-up, so it shows once per member per game: the game page inserts the row and shows the pop-up only when the insert took (`win-seen-repository.ts`, `win-pop.ts`, `public/win.js`); goes with the game's row |
| ask_counts | team_id, member_id, day, n | Ask Virtual Team Manager's questions per member per local day (20 at most); kept a week; the questions are never stored |
| docs_ask_counts | email (the admin's), day, n | The Documentation AI assistant's questions per admin per local day (50 at most); kept a week; the questions are never stored |
| admin_log | admin_email (who: an admin, a team manager, or "site" for the jobs), team_id (null when it's no team's, or its team's row has gone), team_code and team_season (a deleted team's, once its row has gone), action, detail, created_at, device (the browser it came from, "" for the site's own) | What admins, team managers (people and players added, changed or removed, letting someone sign in, games added, changed or deleted, and videos deleted or moved), clips deleted by whoever made them or a team manager, a video, clip or photo deleted or kept for a removal request (`clip-log.ts`, `removal-log.ts`: the game and the clip; an external app's further part is `clip_part_deleted`), Go live (who went live, the game ending with End game, a stream thrown away as a test, its recording saved; `live-log.ts`) and the site did; the admin area's Log shows it with the sign-in's events, the teams' activity and problems, filtered, 100 lines a page from the newest 5,000 of each; kept for good |
| support_requests | source (team/site), team_id and member_id (a team's), alert_kind and title (the site's own), kind (support/feature), stage (a feature request's: considering/planned/shipped/declined), topic, message, contact, status (new/open/waiting/resolved), assigned_to, emailed_at, created_at, updated_at, resolved_at, resolved_by | Support tickets; the site's own, at most one open a kind |
| support_messages | request_id, team_id (the ticket's; null for the site's own), kind (reply/note/event), member_id or admin_email (neither: the site), body, email_to (admins, manager, an admin's email, or none), emailed_at, created_at | A ticket's conversation after its first message; private notes only by admins |
| sessions | id (the cookie token's SHA-256), email, device, created_at, expires_at (30 days), last_seen_at, ended_at, view (desktop/mobile, from the `courtside_view` cookie `public/view.js` sets), counted_week | One row a signed-in device (the site's own sign-in) |
| view_weeks | week (its Monday), view, devices | The devices that opened the site in each view each week, each session counted once a week (`auth/session-view.ts`); Insights' Mobile and desktop; 12 weeks |
| sign_in_codes | email, code_hash (of email and code), ip, created_at, expires_at (10 minutes), tries, used_at, voided_at, pending | A code sent by email; the newest live one whose email has gone is the one that counts |
| sign_in_events | kind (code_sent/unknown_email/limited/wrong/signed_in/robot/desktop_view/mobile_view/access), email, ip, device, at | What happened at the sign-in page, for its limits, Platform's Sign-ins row and the admin Log, and which view a device uses when first seen or changed; a month (31 days, the 3am job) |
| problems | team_id (no foreign key; null when it's no team's), kind (server_error/job_failed/email_failed/golive_problem/upload_problem/photo_problem/stream_problem/ai_failed/site_problem), who (an email, or "site"), what, detail, device, times, first_at, at | Anything that failed, for the admin Log's Problems; the same one again within 30 minutes counts on its line. A month (the 3am job); a deleted team's go with it |
| cost_views | month (UTC), team_id ('' for no team's, shared; 'gone' for a deleted team's once nothing of it is left, off the page and not shared), minutes (Stream's minutes watched), saved_at | Costs' minutes watched, from Cloudflare by video; kept when a team is deleted |
| stream_uid_teams | uid, team_id (no foreign key; 'gone' once nothing of the team is left) | Which team each Stream video, clip and live input of a deleted team was, kept as its copies and rows go, so Costs' re-read of a month still puts its minutes watched on it; once nothing of the team is left they're marked 'gone': kept as a deleted team's, off every team and not shared, so its minutes watched never land on the running teams and a new team with its id inherits none |
| cost_months | month (UTC), team_id, storage, viewing, uploads, shared (US$), billed (0 to 1), billed_days, stored, gb_months, watched, saved_at | Each team's spent month as Costs showed it, saved by the 3am job a week after the month ends (`costs-saved.ts`) and read in place of working it out again; kept when a team is deleted |
| billed_usage | day (UTC), service, family, quantity, billable, unit, billed (US$), period_start, saved_at | Cloudflare's own bill, day by day (its billable usage): read every night and when Costs's copy is 20 hours old, each read replacing the days it returns; kept 400 days. The days it covers are actual on Costs (`costs-bill.ts`, `costs-reconcile.ts`) |
| stream_bought | month (UTC), minutes, seen_at | Stream's storage bought as Costs saw it each month, the most it saw: a month that's over is priced by it, or by the most Stream held at once if that was more (`costs-model.ts`) |
| locked_people | email, locked_by, locked_at | People a site admin has locked on the Users page: no code and no page on any team until unlocked (`auth/locks-repository.ts`) |
| exchange_rates | pair ('USD/<the club's currency code>'), rate, rate_date (the European Central Bank's day), fetched_at | Costs' club currency; read again after six hours |
| platform_alerts | kind (stream_storage/images/daily_job/sync_job/database/site_errors/email/email_allowance/budget/ai_models/joiner/game_day), level (ok/warn/urgent), detail, since, failures, checked_at, ticket_id (its latest) | One row a kind: where it stands, and its ticket |
| server_errors | hour (UTC, `YYYY-MM-DDTHH`), n | The 5xx answers the site gave, for the "site failing" alert; kept two days |

Every repository query filters by `team_id`, except the site-wide ones `scripts/rules.mjs` lists as `CROSS_TEAM`,
each with its reason: teams, admins, a person's memberships, which team owns an id, the nightly backup, and the admin
area (Insights, the Log and its problems, Platform, the support desk, its navigation's counts and the server error count). Foreign keys
are restrictive, with no cascades: a team's rows are deleted child first.

### Migrations

`migrations/0001_init.sql` onwards, numbered, never edited once applied, each starting with a comment saying what and
why. A change to a `CHECK` rebuilds the table. Each one goes on the live database before the release that needs it, and
`npm run release` checks they're all there. Each is additive (`docs/development-standards.md` §5): the live Worker runs
on the database between the migration and the release, so a migration adds the new beside the old, the release reads
either, and a later migration drops the old.

## Configuration

Plain values and secrets are declared in `cloudflare.config.ts`. `src/app/config.ts` reads them into a typed
`AppConfig` and throws on any empty required value, so a half-set-up Worker fails at startup rather than misbehaving.
There's no team in the config: each request and job step gets its team (`TeamDeps`).

- **Secrets:** `STREAM_KEY_ID`, `STREAM_KEY_JWK`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `STREAM_API_TOKEN`
 (Stream Edit, for every Stream call, as Stream is reached over its REST API), `CF_INSIGHTS_TOKEN` and `TURNSTILE_SECRET` (the sign-in's
 robot check). The exchange rate for Costs needs none: Frankfurter is free and open.
- **Triggers:** crons (every 5 minutes, and 3am; none on staging) and the Stream events queue
 (`courtside-stream-events`; none on staging or in `cf dev`).
- **Bindings, no secret needed:** `DB` (D1), `ORIGINALS` (R2), `AI` (Workers AI), `IMAGES` (Cloudflare signs the
 photos' links), `ADMIN_MAIL` (Email Sending) and `JOINER` (the `Joiner` Durable Object in the `courtside-join`
 Worker, `join/`: the video joiner's container; not in `cf dev`, where a join waits and says so).
- **Placement:** region `aws:ap-southeast-2`, which runs the Worker in Cloudflare's data centre nearest AWS's Sydney
 region, beside D1's primary (Oceania). Nothing runs on AWS and it costs nothing extra. Pages run several queries in
 turn, and a local phone routed through Singapore or the US by its network made each one cross an ocean; pinned
 beside the database each is a millisecond or two. `cf-placement: remote-SYD` on every answer shows it. Smart
 Placement, read replicas and the default were weighed and left (the admin Documentation, Where the Worker runs).
- **Staging:** `STAGING=1` marks it (`docs/runbooks/staging.md`): the same code as its own Worker, `staging-courtside`
 (the config built with `--mode staging`), on its own database and bucket, behind the same sign-in. It labels what it makes in the shared Stream and
 Images (`site-label.ts`), shows a strip on every page and puts `[Staging]` on its emails.
- **The account's own setup** (databases, buckets, widgets, variants, mail records, the zone's rules) is made from the
 JSON bodies in `infra/`, by the setup runbook's `cf` commands or, for a club whose `deploy.config.ts`
 `cloudflareSetup` is `"terraform"`, by `infra/terraform/` from the same files (`npm run terraform`,
 `docs/runbooks/terraform.md`). Either way the Worker itself deploys through Workers Builds.
- **Local development** has no keys file: `npm run dev` (`scripts/dev.mjs`) gives the server a stand-in for each secret,
  made as it starts and held in memory. `DEV_AUTH_EMAIL` signs you in, only when the request's host is `localhost`.
- **The keys** are Worker secrets. The owner's originals are read through Varlock (`infra/keys/.env.schema`, names only;
  `scripts/keys-steps.mjs`), from git-ignored files it encrypts or from a password manager, only to set staging up and
  after a key changes (`docs/runbooks/keys.md`).
- **Observability:** Workers Logs, with query strings hidden (signed links carry credentials in them), traces (each
 request's and job run's D1, R2, outside and Durable Object calls, timed), and Issues, so Cloudflare emails the site
 owner when the Worker starts failing in a new way (`docs/runbooks/cloudflare-setup.md`, §7), in all three Workers. Log
 lines are JSON with an `event`, the team and the ids of what they're about. A failed request is one line in
 `app/request-errors.ts`: `request_error` (a 5xx: method, path, member, Ray ID, status, the error, its cause and stack)
 or `request_refused` (a signed-in person's 403, 409 and the like: its status and code), and the error page shows the
 Ray ID as a Reference to quote. Each job run has a `cron_run` line (`jobs/cron-run.ts`), each failure in it a
 `job_failed` line with its step and record (`shared/failure-ids.ts`, `jobs/job-problems.ts`). The phones add their
 side: the filming phone's `golive_events`, each family's player trouble as `watch_events` (`public/watch-report.js`,
 `/api/watch-events`: the Worker's logs only, never the admin Log), and an upload or photos that stopped as
 `phone_problem` (and a problem). `npm run logs` reads them (`scripts/logs.mjs`), and `docs/runbooks/incident.md` says
 where to look first.

The Stream Player SDK is kept in the repo at `public/stream-sdk.js` (from embed.cloudflarestream.com, sha256
f8627f93…14711), so the Content Security Policy stays `script-src 'self'`. `vite.config.ts` only loads Cloudflare's Vite
plugin, which `cf dev` and `cf build` run the Worker through; everything about the Worker itself is in
`cloudflare.config.ts`. `docs/runbooks/cloudflare-setup.md` says where each value comes from.

## Source layout

Feature by feature, with dependencies one way: `routes -> service -> repository -> D1`. Services never touch `Request`
or `env`; what they need comes in as `AppDeps`. Files stay at 140 lines or fewer (160 at most, checked by
`npm run loc`), and there are no barrel files.

```text
src/
 index.ts the Worker's entry: builds deps; fetch, the scheduled jobs, and the queue of Stream's events
 app/ config.ts deps.ts router.ts routes.ts admin-router.ts handle-request.ts errors.ts respond.ts, and the
 current team: current-team.ts team-guard.ts team-context.ts landing.ts other-team.ts
 auth/ session.ts sign-in-service.ts sign-in-mail.ts sign-in-email.ts session-repository.ts sign-in-codes-repository.ts crypto.ts
 permissions.ts viewer.ts admins-repository.ts memberships-repository.ts
 shared/ html.ts time.ts validation.ts d1.ts run-each.ts back-path.ts xlsx.ts zip.ts (the roster's Excel file)
 ui/ layout.ts components.ts icons.ts status-pages.ts landing-pages.ts (Which team?, the spinner, not on a list) email-layout.ts
 platform/ stream-client.ts stream-live.ts stream-clips.ts stream-tokens.ts r2-originals.ts r2-presigner.ts playhq.ts
 workers-ai.ts hosted-images.ts (Cloudflare Images) email.ts cloudflare-insights.ts exchange-rates.ts
 (Frankfurter, for Costs) turnstile.ts site-label.ts fetch-budget.ts storage-cache.ts
 features/ activity admin changelog clips favourites games help home live members notes photos players removals
 roster scores season (the end-of-season pack) signin support teams videos (each: <name>-routes.ts, -service.ts, -repository.ts and views/, as
 it needs)
 jobs/ sync-videos.ts sync-team.ts (a team's named steps) stream-events.ts (Stream's events) daily.ts cron-run.ts job-problems.ts teams.ts (each team's turn) delete-teams.ts backup-db.ts backup-sql.ts (the
 backup file's order, and restoring it) sweep-orphans.ts
maintenance/ the maintenance page's own small Worker, courtside-maintenance (docs/runbooks/maintenance.md)
join/ the video joiner, courtside-join: a Durable Object carrying an ffmpeg container (server.mjs, jobs.mjs, join.mjs, pipeline.mjs, Dockerfile), deployed with
 npm run join (scripts/join.mjs; docs/runbooks/cloudflare-setup.md §7)
public/ app.css and admin.css, the page scripts (upload*.js, golive*.js, watch.js, whep.js, live.js, ask.js,
 roster.js, photos.js, help-search.js, admin.js...), webapp.js, pull-refresh.js and signout.js on every
 page, manifest.webmanifest, fonts/, images
migrations/ 0001_init.sql onwards, one a change
infra/ JSON bodies for cf provisioning (R2 lifecycle and CORS, Images variants, the zone's rules,
 staging/), and terraform/: the same files applied with Terraform (one root module, tests/ on a mock provider)
scripts/ release.mjs (+ release-checks.mjs, release-push.mjs), staging.mjs (+ staging-steps.mjs),
 deploy-from-builds.mjs (Workers Builds' deploy step: the site, or maintenance | join), e2e.mjs, check-loc.mjs, check-rules.mjs
 (+ rules.mjs), restore-d1.mjs, maintenance.mjs (+ maintenance-steps.mjs, maintenance-logo.mjs),
 terraform.mjs (+ terraform-steps.mjs, terraform-setup.mjs), join-clips.mjs, live-real.mjs, make-court.py
tests/ helpers/ (the D1 stand-in on node:sqlite, fakes, seed, two-teams), e2e/ (the browser suite), isolation/
 (two teams, every route), and folders that mirror src/
```

## How far it scales

Hundreds of teams fit as built. Each job runs in one invocation, inside D1's 1,000 queries a run: the
5-minute job runs every busy team (about 18 trips to the database each) plus a turn of 12 quiet ones, so a run's cost is
set by how many teams are busy at once (about 50 on one night), not by how many teams there are; the 3am job reads
every team's records in one batch. The admin pages make the same few queries whatever the number of teams.
`tests/jobs/scaling.test.ts` fails before the site outgrows this (120 teams with 20 on a game night in a run), and
the review notes has the numbers, what runs out next, and what a team costs.

## What was kept simple, and what was turned down

| Chosen | Turned down | Why |
| --- | --- | --- |
| One video per game (a partial unique index) | Several videos per game, with a "main" one | the site owner confirmed a second video isn't useful; it removes the main-video rules and a switcher |
| Live from the browser (WHIP), recorded on the phone and uploaded as it goes, the same on every phone (an external app over RTMPS only for an AI tracking camera) | Phone apps as the usual way: Moblin (iPhone), Larix, IRL Pro, PRISM, LifeStreamer, Streamlabs | Stream can't record WebRTC, so the phone records (full quality, and it survives signal drops). No free Android app was as easy as Moblin without a watermark or a time limit |
| The site's own email-code sign-in, sessions in D1 | Cloudflare Access (used until then), or a sign-in library or service | Access is US$7 a person a month past 50 people, most of a team's cost; a library was more than the site needs, and a service would hold members' emails elsewhere. Removal stays instant: the teams' lists are checked on every request |
| Stream's events through a queue, with polling every 5 minutes as the backstop | Stream webhooks, or polling alone | A queue in the account needs no public webhook path, no way around the sign-in and no signing secret; the poll catches any event that never comes. Polling alone left a finished video waiting up to 5 minutes |
| Pre-signed R2 links (`aws4fetch`) | Uploads and downloads through the Worker | No Worker body limits or long streams; R2 handles resuming and ranges |
| Server-rendered HTML and small page scripts | A single-page app framework | A few simple screens, fewer moving parts |
| Stream's signing key and `jose` | An API call for every view's token | No extra request; `jose` was already here |
| Signed thumbnails, each plain token reused for an hour per Worker instance (`stream-tokens.ts`) | A new token per card on every view | About 0.5 ms of CPU per token, so a season of cards would pass the free plan's 10 ms |
| Photos in Cloudflare Images through the Worker's binding | A new private R2 bucket with pre-signed links | Already in the account's Images and Stream bundle, no token or secret, signed links like Stream's, and Images makes the thumbnails |
| Photos sorted by when they were taken | Picking a game for each photo | Nothing to choose when adding them, and the date comes from the photo itself |
| The phone makes each photo smaller and drops its metadata, and the Worker checks and strips again | Images resizing the original | A full-size photo, and where it was taken, never leaves the phone; uploads are a fraction of the size |
| Tickets on the site, emailed both ways | Support by email only | The conversation is kept in one place, and nothing is lost in an inbox |
| Monitoring that raises a ticket only when something needs doing, with no reminders | An email for every check, or a daily summary | the site owner: "I don't want to get spammed" |
