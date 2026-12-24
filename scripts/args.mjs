/** The first argument a command doesn't know, if any: it stops rather than ignore it, as a mistyped dry run would be the real thing. */
export const unknownArg = (args, known) => args.find((a) => !known.includes(a));
