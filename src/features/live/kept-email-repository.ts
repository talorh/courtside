// The minutes End game left on the filming phone: when its parent was emailed about them (kept-email.ts), and that
// phone's page having sent them.

/** Marks the stream as emailed, once: true if this run is the one to send it. */
export async function claimKeptEmail(db: D1Database, teamId: string, id: number, nowIso: string): Promise<boolean> {
	return (await db.prepare("UPDATE live_streams SET kept_email_at = ? WHERE team_id = ? AND id = ? AND kept_email_at IS NULL")
		.bind(nowIso, teamId, id).run()).meta.changes === 1;
}

/** An email that didn't go: the next run tries again. Only this claim's own mark. */
export async function releaseKeptEmail(db: D1Database, teamId: string, id: number, nowIso: string): Promise<void> {
	await db.prepare("UPDATE live_streams SET kept_email_at = NULL WHERE team_id = ? AND id = ? AND kept_email_at = ?").bind(teamId, id, nowIso).run();
}

/** The page that filmed it has sent what it kept (its Save): nothing of the game is left only on the phone. */
export async function clearKeptMinutes(db: D1Database, teamId: string, id: number): Promise<void> {
	await db.prepare("UPDATE live_streams SET end_kept_minutes = 0 WHERE team_id = ? AND id = ? AND end_kept_minutes > 0").bind(teamId, id).run();
}
