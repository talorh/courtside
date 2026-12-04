import { describe, expect, it } from "vitest";
import { reopenLive } from "../../../src/features/live/live-repository.ts";
import { runSync } from "../../../src/jobs/sync-videos.ts";
import { makeClient } from "../../helpers/app.ts";
import { filmed } from "../../helpers/kept-recording.ts";
import { seedGame } from "../../helpers/seed.ts";

describe("emailing the parent whose phone still has part of the game", () => {
	it("an hour after End game, with nothing new from the phone, the parent who filmed is emailed what to do, once", async () => {
		const { deps, later, reached, end, logged } = await filmed();
		later(60);
		reached([1, 2]);
		expect((await end(41)).status).toBe(200);
		later(59);
		await runSync(deps);
		expect(deps.email.sent).toEqual([]);
		later(2);
		await runSync(deps);
		expect(deps.email.sent).toHaveLength(1);
		const [email] = deps.email.sent;
		expect(email).toMatchObject({ to: ["sam@x.com"], subject: "Part of your game video is still on your phone" });
		expect(email?.replyTo).toBeUndefined();
		expect(email?.text).toContain("Hi Sam,");
		expect(email?.text).toContain("about 41 minutes of it were still on your phone");
		// No link: an email app would open it in a browser that doesn't have the minutes.
		expect(email?.text).toContain("Type saints.example into the address bar at the top (don't tap it here), and sign in if it asks. Check the team at the top is ");
		expect(email?.text).toContain("Open the browser you filmed in yourself, not from this email");
		expect(`${email?.text}${email?.html}`).not.toMatch(/https?:\/\/|<a /);
		expect(email?.text).toContain("Save what was recorded");
		// 24 hours after End game (8pm Thursday): what reached the site is saved by itself then, and the rest is lost.
		expect(email?.text).toContain("8:00pm Fri 16 Oct");
		expect(email?.html).toContain("Save what was recorded");
		expect(await logged()).toEqual([{ who: "site", detail: expect.stringMatching(/: sam@x\.com, about the 41 minutes still on their phone$/) }]);
		later(30);
		await runSync(deps);
		expect(deps.email.sent).toHaveLength(1);
	});
	it("not while the phone is still sending, and not once it has sent the rest", async () => {
		const { deps, later, reached, end } = await filmed();
		later(60);
		expect((await end(20)).status).toBe(200);
		later(90);
		reached([1, 2, 3], 40);
		await runSync(deps);
		expect(deps.email.sent).toEqual([]);
		later(21);
		await runSync(deps);
		expect(deps.email.sent).toHaveLength(1);
	});
	it("not after an End game that left nothing on the phone, nor one whose page didn't say", async () => {
		for (const kept of [0, undefined]) {
			const { deps, later, end } = await filmed();
			later(60);
			expect((await end(kept)).status).toBe(200);
			later(61);
			await runSync(deps);
			expect(deps.email.sent).toEqual([]);
		}
	});
	it("not to a parent who has left the team or is locked, and nothing is logged", async () => {
		for (const gone of ["UPDATE members SET removed_at = '2026-10-15' WHERE email = 'sam@x.com'", "INSERT INTO locked_people (email, locked_by, locked_at) VALUES ('sam@x.com', 'sam@saints.example', '2026-10-15')"]) {
			const { deps, later, end, logged } = await filmed();
			later(60);
			expect((await end(10)).status).toBe(200);
			await deps.db.prepare(gone).run();
			later(61);
			await runSync(deps);
			expect(deps.email.sent).toEqual([]);
			expect(await logged()).toEqual([]);
		}
	});
	it("an email that fails is a problem in the Log, and is tried again on the next run", async () => {
		const { deps, later, end, logged } = await filmed();
		later(60);
		expect((await end(10)).status).toBe(200);
		later(61);
		deps.email.failNext = "E_INTERNAL_SERVER_ERROR";
		await runSync(deps);
		expect(deps.email.sent).toEqual([]);
		expect(await logged()).toEqual([]);
		const problem = await deps.db.prepare("SELECT kind, what FROM problems").first<{ kind: string; what: string }>();
		expect(problem).toMatchObject({ kind: "email_failed", what: expect.stringContaining("still on their phone") });
		later(5);
		await runSync(deps);
		expect(deps.email.sent).toHaveLength(1);
	});
	it("on staging it goes to the admins instead, marked as staging's", async () => {
		const { deps, later, end } = await filmed({ staging: true });
		later(60);
		expect((await end(10)).status).toBe(200);
		later(61);
		await runSync(deps);
		expect(deps.email.sent).toEqual([expect.objectContaining({ to: ["sam@saints.example"], subject: "[Staging] Part of your game video is still on your phone" })]);
	});
	it("one minute is \"1 minute\"", async () => {
		const { deps, later, end } = await filmed();
		later(60);
		expect((await end(1)).status).toBe(200);
		later(61);
		await runSync(deps);
		expect(deps.email.sent[0]?.text).toContain("about 1 minute of it");
	});
	it("on staging with no admins to send it to, nothing goes and the Log doesn't say it did", async () => {
		const { deps, later, end, logged } = await filmed({ staging: true });
		await deps.db.prepare("DELETE FROM admins").run();
		later(60);
		expect((await end(10)).status).toBe(200);
		later(61);
		await runSync(deps);
		expect(deps.email.sent).toEqual([]);
		expect(await logged()).toEqual([]);
	});
	it("a game filmed again on its cancelled stream can be emailed about again", async () => {
		const { deps, later, end } = await filmed();
		later(60);
		expect((await end(10)).status).toBe(200);
		later(61);
		await runSync(deps);
		expect(deps.email.sent).toHaveLength(1);
		const { id, startedBy } = (await deps.db.prepare("SELECT id, started_by AS startedBy FROM live_streams").first<{ id: number; startedBy: number }>())!;
		await deps.db.prepare("UPDATE live_streams SET status = 'cancelled'").run();
		await reopenLive(deps.db, deps.team.id, id, startedBy, deps.now().toISOString());
		expect(await deps.db.prepare("SELECT status, kept_email_at AS at FROM live_streams").first()).toEqual({ status: "open", at: null });
	});
	it("the next day, Go live opens on the filmer's own game still to save, not the next game; anyone else gets the next game", async () => {
		const { deps, gameId, sam, later, end } = await filmed();
		const next = await seedGame(deps, { startsAt: "2026-10-17T10:00" });
		later(60);
		expect((await end(41)).status).toBe(200);
		later(14 * 60);
		const videoId = (await deps.db.prepare("SELECT recording_video_id AS id FROM live_streams").first<{ id: number }>())!.id;
		const page = await (await sam("/live")).text();
		expect(page).toContain(`data-recording="${videoId}" data-ended="1" data-mine="1"`);
		const other = await (await makeClient(deps, "coach@x.com")("/live")).text();
		expect(other).not.toContain(`data-recording="${videoId}"`);
		expect(other).toContain(`value="${next}" selected`);
		void gameId;
	});
	it("the deadline counts from the last part when parts came after End game, as the site's own save does", async () => {
		const { deps, later, reached, end } = await filmed();
		later(60);
		expect((await end(20)).status).toBe(200);
		later(40);
		reached([1, 2, 3]);
		later(61);
		await runSync(deps);
		// End game 8pm Thursday, last part 8:40pm: the site saves from 8:40pm Friday.
		expect(deps.email.sent[0]?.text).toContain("8:40pm Fri 16 Oct");
	});
	it("not on a closed team, and not once the site saves it within the hour", async () => {
		const closed = await filmed();
		closed.later(60);
		expect((await closed.end(10)).status).toBe(200);
		await closed.deps.db.prepare("UPDATE teams SET status = 'closed'").run();
		(closed.deps as { team: object }).team = { ...closed.deps.team, status: "closed" };
		closed.later(61);
		await runSync(closed.deps);
		expect(closed.deps.email.sent).toEqual([]);
		const late = await filmed();
		late.later(60);
		expect((await late.end(10)).status).toBe(200);
		late.later(23 * 60 + 5);
		await runSync(late.deps);
		expect(late.deps.email.sent).toEqual([]);
	});
});
