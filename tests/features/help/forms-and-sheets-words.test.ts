import { describe, expect, it } from "vitest";
import { makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";

// What Help and the admin Documentation say about typing times, spreadsheets in the iPhone app, pages that check by
// themselves while a form is being filled in, and Go back on a refused form.
async function text(path: string, who?: string) {
	const deps = createTestDeps();
	if (who) await deps.db.prepare("INSERT INTO members (team_id, email, name, role) VALUES (?, ?, 'Coach', 'coach')").bind(deps.team.id, who).run();
	return (await (await makeClient(deps, who)(path)).text()).replace(/\s+/g, " ");
}

describe("Help and the Documentation", () => {
	it("Help says times can be typed in seconds, and how Export to Excel works in the iPhone app", async () => {
		// The coaches' notes are in a coach's own Help.
		expect(await text("/help", "coach@x.com")).toContain("(or type the time, like 3:42, or in seconds)");
		const help = await text("/help");
		expect(help).toContain("In the Home Screen app on an iPhone, it opens the share menu: Save to Files, or open it in Excel or Numbers.");
	});
	it("the Documentation covers spreadsheets in the app, self-refreshing pages and Go back", async () => {
		const docs = await text("/admin/docs");
		expect(docs).toContain("<b>Spreadsheets in the Home Screen app:</b>");
		expect(docs).toContain("Export to Excel and a game's coaches' notes go through the share menu in the app");
		expect(docs).toContain("waits while someone is filling in a form on it");
		expect(docs).toContain("A form the site refused has <b>Go back</b> on its error page");
	});
});
