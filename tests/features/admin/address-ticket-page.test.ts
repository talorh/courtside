import { afterEach, describe, expect, it, vi } from "vitest";
import { insertAddressTicket } from "../../../src/features/signin/access-repository.ts";
import { requestAccess } from "../../../src/features/signin/access-service.ts";
import { reportBounced } from "../../../src/features/signin/bounced-service.ts";
import { makeClient } from "../../helpers/app.ts";
import { createTestDeps } from "../../helpers/fakes.ts";

// The sign-in page's own tickets on the desk: the person who asked isn't signed in, so there's no reply from the site.
// The ticket says who they are, with their email to copy, and that writing to them is from the admin's own email.

afterEach(() => vi.restoreAllMocks());
const page = async (deps: ReturnType<typeof createTestDeps>, id: number) => (await (await makeClient(deps)(`/admin/support/${id}`)).text()).replaceAll("&#39;", "'");

describe("an access request's ticket", () => {
	it("shows the name, team and email asked with, the email to copy, and what to do, not a reply to nobody", async () => {
		const deps = createTestDeps();
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await requestAccess(deps, { name: "Steph Curry", team: "Saints B12.1", email: "Steph@Example.com", "cf-turnstile-response": "tok" }, "1.2.3.4")).toBe("sent");
		const html = await page(deps, 1);
		expect(html).toContain("<dt>Name</dt><dd>Steph Curry</dd><dt>Team</dt><dd>Saints B12.1</dd><dt>Email</dt><dd><code id=\"asked-email\">steph@example.com</code></dd>");
		expect(html).toContain('<button class="btn" type="button" data-copy="asked-email">Copy email</button>');
		expect(html).toContain("The site doesn't email them: they aren't signed in. To write to them, use your own email.");
		expect(html).toContain('<script type="module" src="/copy.js">');
		expect(html).not.toContain("It resolves itself");
		expect(html).not.toContain("A reply goes to nobody");
	});

	it("shows a name and team as they were typed, web addresses whole again and escaped, never as links", async () => {
		const deps = createTestDeps();
		vi.spyOn(console, "log").mockImplementation(() => {});
		await requestAccess(deps, { name: "Jordan <b>x</b> https://evil.example", team: "B12.1 \"Saints\"", email: "jordan@example.com", "cf-turnstile-response": "" }, "1.2.3.4");
		const html = await page(deps, 1);
		expect(html).toContain("<dt>Name</dt><dd>Jordan &lt;b&gt;x&lt;/b&gt; https://evil.example</dd><dt>Team</dt><dd>B12.1 &quot;Saints&quot;</dd>");
	});

	it("still shows an older request's lines, written before they were quoted", async () => {
		const deps = createTestDeps();
		const id = await insertAddressTicket(deps.db, {
			kind: "access", email: "steph@example.com", title: "Access request: Steph Curry, Saints B12.1", nowIso: deps.now().toISOString(),
			message: "Steph Curry asked for access on the sign-in page.\n\nName: Steph Curry\nTeam: Saints B12.1\nEmail: steph@example.com\n\nTo let them in, add steph@example.com to the team's list.",
		});
		expect(await page(deps, id!)).toContain("<dt>Name</dt><dd>Steph Curry</dd><dt>Team</dt><dd>Saints B12.1</dd>");
	});
});

describe("a bounced address's ticket", () => {
	it("shows the address to copy and says to add another for them", async () => {
		const deps = createTestDeps();
		vi.spyOn(console, "log").mockImplementation(() => {});
		await reportBounced(deps, "sam@hotmail.example");
		const html = await page(deps, 1);
		expect(html).toContain("<dt>Email</dt><dd><code id=\"asked-email\">sam@hotmail.example</code></dd>");
		expect(html).toContain("Emails to this address are bouncing, so the site can't send them a code. Add another address for them on their team's list.");
		expect(html).not.toContain("It resolves itself");
	});
});
