import { describe, expect, it } from "vitest";
import { form, makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";
import { seedGame, seedVideo } from "../../helpers/seed.ts";
import { sheetRows } from "../../helpers/unzip.ts";

async function setup() {
	const deps = createTestDeps();
	for (const [email, name, role] of [["andrew@x.com", "Andrew", "coach"], ["ben@x.com", "Ben", "coach"], ["p@x.com", "Pat", "watcher"]]) {
		await deps.db.prepare("INSERT INTO members (team_id, email, name, role) VALUES (?, ?, ?, ?)").bind(deps.team.id, email, name, role).run();
	}
	const gameId = await seedGame(deps);
	await seedVideo(deps, { gameId, streamUid: "u1" });
	return { deps, gameId, andrew: makeClient(deps, "andrew@x.com"), ben: makeClient(deps, "ben@x.com"), watcher: makeClient(deps, "p@x.com"), admin: makeClient(deps) };
}

describe("coaches' notes", () => {
	it("Save note posts once however many taps, and the time takes a colon on a phone's keyboard", async () => {
		const { gameId, andrew } = await setup();
		const page = await (await andrew(`/games/${gameId}`)).text();
		expect(page).toMatch(new RegExp(`<form method="post" action="/games/${gameId}/notes" class="noteform" data-once>`));
		expect(page).not.toContain('inputmode="numeric"');
		expect(page).toContain('<script type="module" src="/xlsx-save.js"></script>');
	});
	it("coaches write and share notes, ordered by video time, clearly marked as coach-only", async () => {
		const { gameId, andrew, ben } = await setup();
		const res = await andrew(`/games/${gameId}/notes`, form({ at: "12:30", body: "Box out on free throws" }));
		expect(res.headers.get("Location")).toBe(`/games/${gameId}?done=note#notes`);
		await ben(`/games/${gameId}/notes`, form({ at: "2:05", body: "Press worked" }));
		await ben(`/games/${gameId}/notes`, form({ at: "", body: "Talk to the ref about travel calls" }));
		const page = await (await andrew(`/games/${gameId}`)).text();
		// The coach's clipboard: who can see it said plainly, Add a note first (no scrolling past the notes while
		// watching), then the notes; beside the video on a computer, so first in the side column.
		expect(page).toContain('<span class="cbonly">');
		expect(page).toContain("Coaches only</span>");
		expect(page).toContain("Nobody else sees these: not Watch only, Watch and film or team managers.");
		expect(page).toContain('placeholder="Box out or else…"');
		expect(page).toContain("Watching the video? Tap <b>Mark time</b> to use the moment it's up to. Or type a\ntime, like 3:42, or in seconds, like 222. For a note about the whole game, leave this blank.");
		expect(page.indexOf("Save note")).toBeLessThan(page.indexOf("Press worked"));
		expect(page.indexOf('<aside class="side">')).toBeLessThan(page.indexOf('id="notes"'));
		expect(page).toContain('<div class="watch coaching">');
		expect(page.indexOf("Press worked")).toBeLessThan(page.indexOf("Box out on free throws"));
		expect(page.indexOf("Box out on free throws")).toBeLessThan(page.indexOf("Talk to the ref"));
		expect(page).toContain('data-seek="750"');
		expect(page).toContain("<span class=\"small\">Ben</span>");
		expect(page).toContain('data-mark="note-at" hidden>Mark time</button>');
	});
	it("takes a note as long as the box allows, whatever its line breaks (a form sends each as two characters)", async () => {
		const { deps, gameId, andrew } = await setup();
		const body = `${"x".repeat(9)}\r\n`.repeat(99) + "x".repeat(10);
		expect((await andrew(`/games/${gameId}/notes`, form({ at: "", body }))).status).toBe(303);
		expect(await deps.db.prepare("SELECT length(body) AS n FROM coach_notes").first("n")).toBe(1000);
	});
	it("the same note again within a minute (a post that looked stopped) is saved once; later, or at another time, it's another", async () => {
		const { deps, gameId, andrew, ben } = await setup();
		const count = () => deps.db.prepare("SELECT count(*) AS n FROM coach_notes WHERE deleted_at IS NULL").first<number>("n");
		const save = (who: typeof andrew, at: string) => who(`/games/${gameId}/notes`, form({ at, body: "Box out" }));
		expect([(await save(andrew, "1:00")).status, (await save(andrew, "1:00")).status]).toEqual([303, 303]);
		expect(await count()).toBe(1);
		await save(andrew, "");
		await save(andrew, "");
		await save(ben, "1:00");
		expect(await count()).toBe(3);
		// One deleted by mistake can be written again.
		await andrew("/notes/1/delete", form({ confirm: "yes" }));
		await save(andrew, "1:00");
		expect(await count()).toBe(3);
		const later = deps.now().getTime() + 61_000;
		deps.now = () => new Date(later);
		await save(andrew, "1:00");
		expect(await count()).toBe(4);
	});
	it("parents and admins (team managers) never see or write them", async () => {
		const { deps, gameId, andrew, watcher, admin } = await setup();
		await andrew(`/games/${gameId}/notes`, form({ at: "1:00", body: "Secret plan" }));
		for (const client of [watcher, admin]) {
			const page = await (await client(`/games/${gameId}`)).text();
			expect(page).not.toContain("Secret plan");
			expect(page).not.toContain("Coaches' notes");
		}
		expect((await admin(`/games/${gameId}/notes`, form({ body: "x" }))).status).toBe(403);
		expect((await admin("/notes/1/delete", form({ confirm: "yes" }))).status).toBe(403);
		expect((await watcher(`/games/${gameId}/notes`, form({ body: "x" }))).status).toBe(403);
		const count = await deps.db.prepare("SELECT count(*) AS n FROM coach_notes WHERE deleted_at IS NULL").first<number>("n");
		expect(count).toBe(1);
	});
	it("either coach can delete a note; bad times are refused", async () => {
		const { gameId, andrew, ben } = await setup();
		await andrew(`/games/${gameId}/notes`, form({ at: "1:00", body: "Delete me" }));
		expect((await ben(`/games/${gameId}/notes`, form({ at: "soon", body: "x" }))).status).toBe(400);
		expect((await ben("/notes/1/delete", form({ confirm: "yes" }))).headers.get("Location")).toBe(`/games/${gameId}?done=notedeleted#notes`);
		expect(await (await andrew(`/games/${gameId}`)).text()).not.toContain("Delete me");
		expect((await ben("/notes/1/delete", form({ confirm: "yes" }))).status).toBe(404);
	});
	it("a game's notes download for Excel, in video order, for coaches only", async () => {
		const { gameId, andrew, ben, watcher, admin } = await setup();
		await andrew(`/games/${gameId}/notes`, form({ at: "12:30", body: "Box out on free throws" }));
		await ben(`/games/${gameId}/notes`, form({ at: "", body: "Talk to the ref" }));
		await ben(`/games/${gameId}/notes`, form({ at: "2:05", body: "Press worked" }));
		const page = await (await andrew(`/games/${gameId}`)).text();
		expect(page).toContain(`<a class="btn cbexport" href="/games/${gameId}/notes.xlsx" data-xlsx>Download for Excel</a>`);
		const res = await andrew(`/games/${gameId}/notes.xlsx`);
		expect(res.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
		expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="saints-b12-1-[0-9-]+-[a-z0-9-]+-coaches-notes\.xlsx"$/);
		const rows = sheetRows(new Uint8Array(await res.arrayBuffer()));
		// The game first, its details under it, then the notes' table.
		expect(rows.slice(0, 5)).toEqual([
			[expect.stringMatching(/ vs /)], ["Saints B12.1 · 2026/27"], [expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 2026, /)],
			["Coaches' notes, for coaches only. Downloaded Thu 15 Oct 2026, 11:00am."], [],
		]);
		expect(rows[5]).toEqual(["Time", "Note", "Coach", "Added"]);
		expect(rows.slice(6).map((r) => r.slice(0, 3))).toEqual([["2:05", "Press worked", "Ben"], ["12:30", "Box out on free throws", "Andrew"], ["Whole game", "Talk to the ref", "Ben"]]);
		expect(rows[6]![3]).toMatch(/^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2}(am|pm)$/);
		for (const client of [watcher, admin]) expect((await client(`/games/${gameId}/notes.xlsx`)).status).toBe(403);
	});
	it("offers no download while a game has no notes", async () => {
		const { gameId, andrew } = await setup();
		expect(await (await andrew(`/games/${gameId}`)).text()).not.toContain("notes.xlsx");
	});
	it("on a clip's page the notes' times are plain text, with no Mark time: the player there plays the clip, not the game", async () => {
		const { deps, gameId, andrew } = await setup();
		await andrew(`/games/${gameId}/notes`, form({ at: "12:30", body: "Box out on free throws" }));
		await deps.db.prepare("INSERT INTO clips (team_id, video_id, label, start_seconds, end_seconds, stream_uid, status, created_by) VALUES (?, 1, 'Steal', 10, 20, 'c1', 'ready', 1)").bind(deps.team.id).run();
		const page = await (await andrew(`/games/${gameId}?clip=1`)).text();
		expect(page).toContain("<h1>Steal</h1>");
		expect(page).toContain("Box out on free throws");
		expect(page).toContain('<span class="notetime">12:30</span>');
		expect(page).not.toContain("data-seek");
		expect(page).not.toContain('data-mark="note-at"');
	});
	it("once the season's over, coaches still read their notes and download them, but add none", async () => {
		const { deps, gameId, andrew } = await setup();
		await andrew(`/games/${gameId}/notes`, form({ at: "12:30", body: "Box out on free throws" }));
		await deps.db.prepare("UPDATE teams SET status = 'closed', closed_at = '2026-10-14T00:00:00.000Z', delete_after = '2027-12-31T13:00:00.000Z' WHERE id = ?").bind(deps.team.id).run();
		const page = await (await andrew(`/games/${gameId}`)).text();
		expect(page).toContain("Coaches' notes");
		expect(page).toContain("Box out on free throws");
		expect(page).toContain(`href="/games/${gameId}/notes.xlsx"`);
		expect(page).not.toContain("Add a note");
		expect(page).not.toContain("Save note");
		expect(page).not.toContain("Delete this note?");
		expect((await andrew(`/games/${gameId}/notes.xlsx`)).status).toBe(200);
	});
});
