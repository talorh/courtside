# 11. Videos and live streaming

*Courtside Documentation › How it works. [Contents](README.md).*

Each game has one video. It either comes from a phone's camera, uploaded after the game, or from a live stream, which the filming phone records as it goes (or, from an external app, which Stream records).

### Uploading

![Uploading a game's video](diagrams/11-1.svg)

*The video never passes through the Worker: the phone sends 16 MB parts straight to R2, and a dropped connection carries on where it stopped.*

Stream makes the playback copy, and the 5-minute job asks it how it's going: about 20 to 25 minutes later the game is ready to watch, and its HD MP4 download about 10 to 15 minutes after that. The original in R2 is deleted after 30 days, as Stream has its own copy by then. A dropped connection, a request that hangs (given up after 30 seconds, on older iPhones too), or a part's signed link running out is waited out and tried again, here and in Go live; a refusal from the site itself (someone else's upload, or not on the team's list) stops it and says so.

### Live streaming

![Live streaming a game](diagrams/11-2.svg)

*Stream can't record a stream sent from a browser, so the phone records the game itself and uploads it as it goes. That recording becomes the game's video, at full quality whatever the signal was like.*

- **Go live** runs in Safari or Chrome, never the Home Screen app, where a locked phone can lose its microphone.
- **Which game:** the one being filmed, else today's next game still to finish (one starting within half an hour before one under way that nobody is streaming), else the next one coming up.
- **Pause** (the warm-up, half-time) shows families a Game Break card and leaves the break out of the recording.
- **The camera stopping ends nothing.** The phone locks, a call comes or another app takes the camera: families see the Game Break card and the recording waits (on a laptop, another tab does the same). A camera that comes back carries on by itself. One the phone switched off for good comes back with **Resume camera**, a tap on every phone, as an iPhone starts a camera only from one. It's the same video, with the gap left out. End game while it waits (or during a Pause) is fine too: Safari can then write a frame with an impossible length, which would make Stream refuse the whole video as too long, so the phone puts every such frame right before anything is kept or sent.
- **Why a new camera can take over:** the phone records the preview drawn onto a canvas and the microphone through Web Audio, not the camera itself. The recording is always landscape, whichever way the phone was held when the camera started. A recording that hands over nothing for 20 seconds says so on the camera screen with Reload and carry on (a tap that reloads at once, with no "Reload site?" question), and takes the warning back if it carries on by itself.
- **Only End game ends a stream, and it's final.** Under a minute recorded (pauses left out), or nothing recorded at all, counts as a test and is thrown away, so a try at home leaves the game free to stream. A game carried on with Carry on streaming is never a test, however soon End game is tapped after it, and nor is its first part kept alone when the parts couldn't be joined, however short. On a weak signal the page says how many minutes of the game are still only on the phone.
- **Watching** uses short-lived signed links, so only signed-in members can play anything. A picture that freezes asks whether the game has ended: if so the page shows the Full time card (the Game Break card's look) within seconds, otherwise "Live stream will resume shortly". The player then asks for the picture again by itself every 15 to 20 seconds, so a stream that's carried on comes back without a tap; the card's line to refresh after five minutes is a last resort. A picture the family paused isn't frozen: no card comes up, and a tap on the picture plays it again.
- **The live bar:** while a game is streaming, a red LIVE NOW bar with Watch live runs along the top of the team's pages (not Home or Watch games, which have the Live now card, nor Go live or that game's page). It reads only the database: a stream the 5-minute job saw sending in the last 8 minutes and not ended.

### If the page closes mid-game

A closed tab, a phone that restarts or a flat battery doesn't lose the game. The same phone, opening Go live again, is offered two buttons, at the top of the card and on screen without scrolling.

- **Carry on streaming** puts the live picture back for families and keeps recording, as the same game's video. Only the phone that was filming is offered it. It first makes sure the closed page has really stopped, which can take up to two minutes, with a countdown.
- **Save what was recorded** ends the game there, with whatever reached R2 (it waits, asking again every 20 seconds, while a part arrived in the last two minutes, the recording began less than two minutes ago (its first part may still be going up) or Stream still sees a phone; **Delete it and start again** is refused then too). If nobody taps either, the 5-minute job saves it by itself: half an hour after End game with nothing more from the phone (it had only its last parts to send), or after 24 quiet hours where End game said minutes of the game were still only on the phone (`live_streams.end_kept_minutes`, from a weak signal: the parent may lock it, go home and not open Go live until the next evening), or after 12 quiet hours where the page died mid-game with no End game, so a phone has the night to reach Wi-Fi or better signal. Each save's outcome is a `live_save` line in Workers Logs.
- **What the closed page hadn't sent is kept.** What a page has recorded but not yet sent sits on the phone (IndexedDB, `golive-store.js`). The reopened page sends it while the game streams again, and keeps it through a second close too (`golive-kept.js`). It reads one part at a time, and Save shows a progress bar. If the phone's storage can't be read, Save saves nothing and says so, as saving would leave that footage behind (`golive-kept-read.js`).
- **Each start is its own part.** The recording after Carry on is a new part of the same video (a segment: a row in `recording_segments`, with its own upload in R2 beside the first). A game can have several.
- **End game** completes every part. A part nothing reached R2 for is dropped, and if only one part has anything in it, that part is the video and nothing needs joining.
- **It takes about ten minutes longer.** A carried-on game is ready to watch about ten minutes longer after End game than one streamed in one go, as its parts are joined first.

### How the parts become one video

![Joining a carried-on stream's parts](diagrams/11-3.svg)

*No run waits for a join. One run asks for it and a later run finds the joined file in R2; the parts are deleted only then.*

The parts are joined by the **video joiner**: a second small Worker, `courtside-join`, that runs ffmpeg in a container on **Cloudflare Containers**. It's the one piece of the site that isn't the main Worker, as a Worker can't run ffmpeg. The site hands it short-lived signed links to the parts in R2 and one to write the joined file to, and nothing else: no team, no names, no database.

- **Asked for, not waited for.** A join takes a few minutes (two 590 MB parts took under three), so the 5-minute job asks for it and moves on. Every later run looks in R2 for the joined file first. Once it's there it becomes the video's original, the parts are deleted, and Stream is asked for its copy as for any upload. The Log says so with a `video_joined` line: how many parts, how big, how long it took.
- **Nothing is deleted on trust.** The parts go only once the joined file has been read back from R2, and a joined file far smaller than its parts is refused rather than saved. A Stream copy is kept only if it was made from the file that's the video's original when it's saved, so a run that read the video before its join finished can't make the first part alone the game's video: that copy is deleted.
- **A join that fails**, or is lost because the container restarted, is tried again every ten minutes. After six tries the site stops: the team manager gets **Keep the first part** on the game's page, the Log's Problems has a line, and the admins get the Video joiner alert as urgent. Keep the first part, or deleting the video, clears it once no team's game is still waiting (the alert is one for the whole site).
- **The parts are copied as they are.** ffmpeg copies each part into one transport stream (a cut-off last frame dropped, each part's own decoder settings carried along, one clock), then wraps that as the MP4, so the video is what the phone recorded. Parts that aren't H.264 (a browser that records VP8, as Firefox on Android can) are joined one after the other instead, still copied. WebM parts whose picture is H.264, as some Android browsers record, are copied into a Matroska file, which Stream reads the same way. Only when the parts don't line up for a copy (a different size or codec partway through, say) is the video encoded again, as a fallback, so the join still makes one video.
- **A recording Stream refuses is repaired once.** If Stream can't process a Go live recording (the iPhone can write a frame with an impossible length, which makes Stream read the video as days long), the joiner copies it, as one part, into a fresh file, and Stream is asked again: the Log's Problems says so, and the `video_joined` line says it was repaired. The file Stream refused is kept until the repaired copy plays (or the video is deleted). Refused again, or not repaired, the video fails as any does, Stream's reason first, with its ticket for the admins and its line in the Log. An upload, a phone's own file, isn't repaired.
- **Every team gets its turn.** The joiner runs one join at a time for every team. Those waiting take turns by team, so one team's games can't hold up another's, and each starts with the newest links the site sent.
- **Each part is read only as video.** ffmpeg reads every part as the recording's own kind of file (MP4 or WebM), never as whatever its contents claim to be, so a part holding a list of other links or files fails the join instead of fetching them.
- **Tested every night.** The 3am job has the joiner join two small test files that ship in its image, so a broken joiner is known before a game needs it (Background jobs).

### From an external app (RTMPS)

An AI tracking camera films through its own app, so the page can't have the phone's camera. On the Go live page, below the red Start camera button (don't tap it), is a smaller green **Use an external app instead**. It only helps if the camera's app can stream to a custom RTMPS server with a stream key. XbotGo and Trackd are two examples of many, as they stood at the time of writing: XbotGo's app can, Trackd's can't yet, so a Trackd game is recorded in its app and uploaded afterwards. Makers change their apps, so Help says to check.

- **Choosing it** sets the game to the app and shows its RTMPS server and stream key to copy. The key is that game's password: it's shown only there, to people who film, and never logged. Going back to the phone's camera works until the app has streamed. Who chose it, went back or stopped it is in the Log.
- **Stream records it**, so there's no recording on a phone and no original in R2: Stream's copy is the only one, and it's only as good as the signal was.
- **Families watch** in the same player as a saved video, about half a minute behind the court (a camera stream is about a second behind). Home, Watch games and the Log's Right now show it the same way.
- **Saving:** after End game (the one on the app's card: whoever chose the app, a coach or a team manager; the camera's End game is refused for an app's stream), or by itself 20 minutes after the app stops. Stream finishes its recording 10 minutes after the app stops sending, and the 5-minute job then makes it the game's video. A gap under 10 minutes stays one recording; after a longer one the longest part is the video and the others are clips. Under a minute is a test: the stream closes and its input is switched off, and the next Go live reopens it on the phone's camera (the same input while Stream still has it, a new one once the nightly clean-up has taken it), so Help and Go live tell whoever films to choose the app again on game day and copy the Server and Stream key in afresh.
