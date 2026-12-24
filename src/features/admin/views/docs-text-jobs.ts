// The Documentation page's Background jobs section: the 5-minute job, Stream's events, the 3am job and the game check,
// step by step, with each step's limits and what it records, as the code in src/jobs/ does it.
import { html } from "../../../shared/html.ts";
import { code, type DocSection, table } from "./docs-blocks.ts";
import { fiveMinuteDiagram, nightlyDiagram, streamEventsDiagram } from "./docs-diagrams-ops.ts";
import { HOURS_AHEAD, MINUTES_A_GAME } from "../game-day-checks.ts";
import { WARN_GAMES_A_TEAM } from "../storage-check.ts";

export const jobs = (): DocSection => ({ id: "jobs", title: "Background jobs", body: html`
<p>Two scheduled jobs keep things moving, one every five minutes and one at 3am local time, and the 5-minute job
checks each live game ${HOURS_AHEAD} hours before tip-off (the game check). Stream's own events, through a queue, move a
video or clip along within seconds of Stream finishing, with the 5-minute job as the backstop. Every step reads the
current state, so running one twice does no harm; every record is processed even if one fails; and one team's or one
step's failure never stops the rest. A run's failures are thrown together at its end, so the run shows as failed in
Workers Observability; each one is also a ${code("job_failed")} line in the Worker's logs and a problem in the admin Log,
under the team whose step it was, naming the step and the video, game or clip it was for (the same one every run counts
on one line). Each run has a ${code("cron_run")} line: which trigger, how long it took, and whether it failed. Each job watches the other: an alert is raised if the 5-minute job hasn't run for 15 minutes
or the 3am job for 26 hours.</p>
<h3>The 5-minute job</h3>
${fiveMinuteDiagram()}
<p><b>Whose turn it is.</b> One query reads which teams are busy (a game today, a live stream open, a video or clip
being processed, an HD copy awaited). Every busy team runs every run; the quiet teams take turns, 12 a run, so each is
reached within the hour. A different team goes first each run, so one busy team can't use up the run's outside calls.
With 12 teams or fewer, every team runs every five minutes. A deleted team's leftover work takes one turn a run, after
everyone else's.</p>
<p><b>Each team's steps, in order.</b> A running team gets them all. A closed team's streams, videos and clips still
finish and its retention still runs, but there's no PlayHQ or scores. A team being deleted has no steps of its own.</p>
${table(["Step", "What it does", "A run"], [
		["Live streams", "For each open stream: notes when the game is live (LIVE NOW and the activity feed), saves a recording whose phone stopped long ago from whatever reached R2, saves an external app's stream from Stream's recording once it's over (the longest part as the game's video, others as clips), and closes a live input that was set up but never used a day after Go live was last opened for it.", "Every open stream"],
		["Stream copies", "A video uploaded to R2 that Stream hasn't been asked to copy yet is asked for again, once it's two minutes past its upload finishing (the upload asks first). Should two asks cross anyway, the first copy is kept and the other deleted from Stream.", "12 videos"],
		["Joins", "A live stream that was stopped and carried on has its parts joined into one video first, by the video joiner (Cloudflare Containers). A run looks in R2 for the joined file: there, it becomes the video, the parts are deleted and Stream is asked for its copy. Not there, the joiner is asked how it's going, and asked to begin again if ten minutes have passed since the last try. No run waits for a join. After six tries the team manager is handed Keep the first part and the admins the Video joiner alert.", "Every game waiting"],
		["Processing to ready", "Asks Stream how each processing video is going: ready stores the duration and asks for the HD MP4; a Stream error marks it failed and raises a ticket; a copy Stream has lost is requested again from the original. A Go live recording under a minute is thrown away as a test, but only once Stream has made every quality level (or an hour on), never on a preview's length (until then it stays processing), and never when its file in storage holds more than a test's two parts could, or isn't there to measure.", "12 videos"],
		["HD downloads", "For ready videos without a confirmed HD MP4: ready means note the time (Notifications shows it); none means ask Stream again. Stream saying it can't make one is noted on the video (one Problems line, one more request), and the job stops asking about it. An MP4 that fails while the full encode is still going is checked again each run, for up to an hour from when processing began (or the video was added), as that encode can fail too. If Stream's full encode failed after the video played from its preview, the video is handled as in Processing to ready: a Go live recording is repaired once, and anything else is marked failed with a ticket.", "5 videos"],
		["Clips", "Processing clips become ready, and get their MP4 started, or failed. A clip's place taken over ten minutes ago that Stream's clip never filled is given back.", "A batch"],
		["Retention", "Deletes videos past their date (the Stream copy, the R2 original, then the row softly), cancels uploads abandoned for 7 days, and takes the media of videos a person deleted once their day of grace is up. Drops download log rows older than 2 years, activity older than 90 days and who-watched-what older than 30 days.", "15 of each"],
		["Photos' retention", "Photos past their season's date go, Images first.", "50 photos"],
		["Tombstones", "Rows deleted over 90 days ago, their media long gone, go for good with their children, unless something kept names them: the download log or a removal request keeps a video, a request or a favourite keeps a clip, a kept video keeps its game. A deleted game from PlayHQ stays while its PlayHQ fixture is on the site, so the next check doesn't add it again.", "A few rows"],
		["PlayHQ fixtures", "Each fixture still being checked is read again once its last check is 8 hours old; a tournament every hour while it's on. New games are added, changed ones updated, dropped ones marked gone (never deleted). Checks stop six weeks after the last game.", "Those due"],
		["Final scores", "PlayHQ games are asked for their score from half an hour after tip-off: every run until 3 hours after it, then hourly, until 3 days after tip-off (a fixture's Check now asks at once). A final score ends In progress straight away. Only a FINAL status with both scores is entered, and never over a score already there.", "4 games"],
	])}
<p><b>After every team's steps</b>, the run sets to No video every running team's games nobody uploaded or streamed in
the week after tip-off (one read for every team: no video of any kind, a deleted one not counting, and no live stream
that was used; a Go live only opened is closed; one a team manager set back to Video waits a week from then, and a
week's or a PlayHQ fixture's Video switch leaves the site's No video alone; a line in the Log by the site), deletes a slice of any closed team whose date has passed (media first, 20
calls a run, then the rows), sends any ticket email that didn't go (one failing again is logged, never failing the
run), records that the run happened, and runs the checks below (a check that fails counts as one more failure of the run,
and every failure of the run reaches the Log's Problems). Steps share one budget of 200 calls to outside
services a run; work past it isn't a failure, it's counted as deferred and the next run picks it up.</p>
${table(["Check, every run", "Warns", "Urgent", "Clears"], [
		["Stream's minutes left (at most hourly)", `Under ${WARN_GAMES_A_TEAM * MINUTES_A_GAME} minutes (${WARN_GAMES_A_TEAM} games) a running team`, `Under ${MINUTES_A_GAME} (1 game) a team`, "50 above the warning"],
		["Server errors this hour and last", "", "10 or more", "Under 3"],
		["Emails waiting (a ticket's or an alert's)", "", "One waiting over an hour", "None waiting"],
		["The month's emails, of the 3,000 included", "2,400", "2,850", "Under 2,300"],
		["The 5-minute job itself", "", "Six failed runs in a row (a ticket too)", "A good run"],
		["The 3am job's heartbeat", "", "No run for 26 hours", "Its next good run"],
		["The video joiner (as a join gives up)", "", "A game's join given up on after six tries", "Keep the first part, on that game"],
	])}
<h3>Stream's events</h3>
${streamEventsDiagram()}
<p>Stream sends three events to a queue: a video or clip ready (${code("video_state.ready")}) or failed
(${code("video_state.errored")}), and an HD MP4 made (${code("download.ready")}). The Worker's queue handler
(${code("src/jobs/stream-events.ts")}) reads each event's Stream id, finds the teams holding it in its own database, and
runs each team's processing, HD MP4 and clip steps once a batch, the same steps the 5-minute job runs. So a game is
marked ready within seconds of Stream finishing, not at the next 5-minute run. A team being deleted is left alone, as
the 5-minute job leaves it. An event that comes twice, late or out of order changes nothing, as the steps read Stream
and the database afresh, and when a batch and the 5-minute job reach the same video at once, only the one that changes
its row goes on and logs it. A step that fails is logged as ${code("stream_event_failed")} and left to the 5-minute
job; a batch past its outside calls counts the rest as deferred, not failed. Each batch logs one
${code("stream_events")} line: its events, those skipped (not acted on or unreadable), videos, teams, deferred and
errors.</p>
${table(["", "Live site", "Staging"], [
		["Queue", code("courtside-stream-events"), "None"],
		["Consumer", "The courtside Worker", "None: a test video turns ready with Platform's Run the 5-minute job now"],
		["Batches", "Up to 10 events or 5 seconds, one batch at a time. A batch the database couldn't take is sent again a minute later, up to 3 times", ""],
	])}
<p>Stream allows one event subscription an account (a second is refused), so it goes to the live site's queue and
staging has none. The subscription covers the whole account and can't be filtered, so staging's videos' events come
too, and the live Worker passes over a video its database doesn't hold. Live input events aren't subscribed: saving a live recording
isn't built to run beside the 5-minute job, so live streams stay with it. There are no events in ${code("cf dev")}. The
queue must exist before the Worker's first deploy, which fails without it, and the subscription is made after that
release.</p>
<h3>The 3am job</h3>
${nightlyDiagram()}
<p>Cron triggers are UTC only, so two fire, 16:00 and 17:00 UTC, and the job runs on whichever is 3am in the club's time zone that
day. The backup goes first, so a run cut short still has it; every later step runs even if an earlier one failed, and
any failure fails the night.</p>
${table(["Step", "What it does"], [
		["The backup", html`A plain SQL copy of the whole database (every table, then every row, parents first, then the indexes) to ${code("backups/d1/courtside-<date>.sql")} in the originals bucket, kept 14 days by the bucket's rule. The sign-in's tables go without their rows, so a copy holds nothing anyone could sign in with. Each file is checked: a row line for every row read, R2 holding exactly those bytes (a SHA-256 on the way in, the size read back), no key table (teams, members, games, players) emptied since last night, and no more than half the rows gone. The counts and checksum are saved on the file. Platform shows the last backup and warns when it's missing, a day old or failed.`],
		["The sweep", html`Reads every team's records in one trip, then lists Stream and Images and deletes what no row points to any more: Stream videos and clips (but never a recording of a stream still open, whose save may be waiting), live inputs of streams no longer open (an external app's is kept while a recording made from it is on the site), and images no photo points to, each once it's two days old (a week for staging's labelled test things). It deletes nothing and fails loudly if most of Stream or Images looks unknown, a sign the database is wrong, or if any team's records can't be read. At most 20 deletes a night. How it went is written to ${code("backups/sweep.json")} for Platform. R2 needs no sweep: its rules delete originals after 30 days and unfinished uploads after 7.`],
		["The sign-in's leftovers", "Sessions that are over (signed out, or past their 30 days), codes older than a day, holds that have lapsed, sign-in events and problems older than a month (31 days) and the devices-a-week tally past 12 weeks are deleted."],
		["Seasons that are over", "A team's site stays open and everything is kept until the end of 31 December of the year its season ends, in the club's time zone. The first night after that, a running team is closed as End season's When they're due closes it, with a line in the Log by the site, and it's deleted that night: its videos and photos first, then everything else once December is over in UTC (that night or later the next day, by the club's time zone), when December's costs are saved. A team still uploading or streaming, or with minutes of a game still on a phone, is left for the next night. An admin can end a season earlier on Teams."],
		["Photos against Images", "The sweep's own count of images stored, against the 100,000 included: 80,000 warns, 95,000 is urgent, under 78,000 clears."],
		["The database's size", "From the database's own answer: 4 GB of the 10 it can hold warns (5 GB are included in the plan), 9 GB is urgent, under 3.8 GB clears."],
		["Server errors", "Counts older than two days are forgotten; the hourly check above keeps the last two hours."],
		["Team budgets", "Each running team's season so far and estimate against its budget, read as Costs reads them (Stream's minutes watched and the day's exchange rate): over budget so far or estimated to go over is the Team budgets alert."],
		["The video joiner", "The joiner is asked to join two small test files that ship in its image, which wakes its container and runs ffmpeg end to end. Joined: the alert says how many seconds it took. Not answering, or the join failed: a warning, so it's known before a game needs it. An urgent alert from a game's join is left as it is."],
		["AI models", "The site's one model (Ask Virtual Team Manager, the Documentation assistant, reading fixture pages) against Cloudflare's catalog: a planned retirement warns, two weeks before it (or a model gone from the catalog) is urgent, a current model clears."],
		["How the night went", "The 3am job's own alert: urgent the night its backup, sweep or deletions fail; a good night clears it. Then the 5-minute job's heartbeat is checked."],
	])}
<h3>The game check</h3>
<p>Each run of the 5-minute job looks at every running team's live games in the next ${HOURS_AHEAD} hours (not No video,
not recorded and uploaded). Once one of them hasn't had its check yet, so
${HOURS_AHEAD} hours before each game's tip-off, the site asks itself whether they're good to go; two games on one
evening get a check each, and a game moved later is checked again. The answer is the game check alert: ok says what
was found; a problem raises a ticket for the admins saying what to do, and the check runs again every hour until
tip-off, so the first fine check resolves it. With no live game left in the next ${HOURS_AHEAD} hours, an alert still
up is set to ok, saying so. Platform's <b>Run the game check now</b> checks the week's live games at once, without
counting as any game's ${HOURS_AHEAD}-hour check. Its answer stands until a game's ${HOURS_AHEAD}-hour check, or for a
week; while it isn't ok, the week's games are checked again every hour, and it clears once they're fine or the week has
no live game left. A run whose outside calls are used up leaves the check to the next run. Each game remembers when its ${HOURS_AHEAD}-hour check was
(${code("games.ready_checked_at")}).</p>
${table(["Checked", "Warns", "Urgent"], [
		["Stream", "", `Not answering, or fewer than ${MINUTES_A_GAME} minutes free for each game checked`],
		["Each game's Go live input", "Set up but gone from Stream (Go live sets up a new one)", ""],
		["The video joiner", "Not answering, or its test join failed", ""],
		["The 5-minute job", "", "No run for 15 minutes (staging has none, and isn't asked)"],
		["The other alerts (not Team budgets, AI models, photos in Images, the 3am job's own alert or video storage, whose minutes for the games it checks itself)", "Any up at a warning", "Any up at urgent"],
	])}`});
