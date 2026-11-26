// The Log's detail for a delete or a keep that answered a family's removal request, with any note sent with it.

/** "Round 6 · vs Riverton Wolves, Fri 20 Nov after a removal request, with the note “Spoke to Jo”". */
export const afterRequest = (what: string, note = "") => `${what} after a removal request${note ? `, with the note “${note}”` : ""}`;
