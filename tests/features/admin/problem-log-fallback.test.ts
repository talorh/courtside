import { afterEach, describe, expect, it, vi } from "vitest";
import { logProblem } from "../../../src/features/admin/problem-log.ts";
import { maskEmails } from "../../../src/shared/redact.ts";
import { createTestDeps } from "../../helpers/fakes.ts";

afterEach(() => vi.restoreAllMocks());

describe("a problem that can't be written to the admin Log", () => {
	it("is a line in the Worker's logs with what it was about, so it isn't lost with the database", async () => {
		const deps = createTestDeps();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const db = { ...deps.db, prepare: deps.db.prepare.bind(deps.db), batch: async () => { throw new Error("D1 is down"); } } as unknown as D1Database;
		await logProblem({ ...deps, db }, { kind: "stream_problem", teamId: deps.team.id, what: "A streamed game's parts couldn't be joined", detail: "ffmpeg: moov atom not found" });
		expect(JSON.parse(String(errors.mock.calls[0]?.[0]))).toMatchObject({
			event: "problem_log_failed", teamId: deps.team.id, kind: "stream_problem", what: "A streamed game's parts couldn't be joined", detail: "ffmpeg: moov atom not found", error: "Error: D1 is down",
		});
	});

	it("masks any email address in it, as the sign-in's log lines do", async () => {
		const deps = createTestDeps();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const db = { ...deps.db, prepare: deps.db.prepare.bind(deps.db), batch: async () => { throw new Error("D1 is down"); } } as unknown as D1Database;
		await logProblem({ ...deps, db }, { kind: "email_failed", teamId: null, who: "magic@example.com", what: "The admins' email about jane.doe@example.com didn't send", detail: "refused <jane.doe@example.com>" });
		const line = String(errors.mock.calls[0]?.[0]);
		expect(line).not.toMatch(/jane\.doe|magic@/);
		expect(JSON.parse(line)).toMatchObject({ what: "The admins' email about j…@example.com didn't send", detail: "refused <j…@example.com>" });
	});

	it("masks an address that runs past the line's limit before it's cut, so no part of it is left showing", async () => {
		const deps = createTestDeps();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const db = { ...deps.db, prepare: deps.db.prepare.bind(deps.db), batch: async () => { throw new Error("D1 is down"); } } as unknown as D1Database;
		// The address starts a few characters before the 200th and the 300th, where the line's what and detail are cut.
		await logProblem({ ...deps, db }, { kind: "email_failed", teamId: null, what: `${"x".repeat(195)} jane.doe@example.com`, detail: `${"y".repeat(296)} jane.doe@example.com` });
		const line = String(errors.mock.calls[0]?.[0]);
		expect(line).not.toMatch(/ane\.d|ne\.doe/);
		expect(JSON.parse(line).what).toBe(`${"x".repeat(195)} j…@e`);
	});

	it("masks an address whose domain is cut short", () => {
		expect(maskEmails("refused jane.doe@exa")).toBe("refused j…@exa");
		expect(maskEmails("refused jane.doe@")).toBe("refused j…@");
		expect(maskEmails("about o'brien@exämple.com.au")).toBe("about o…@exämple.com.au");
	});
});
