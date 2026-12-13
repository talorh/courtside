// Signed links (R2's presigned GETs and PUTs, Stream's) carry their key in the query: an error that quotes one (ffmpeg
// does) keeps only the address, for the logs, the admin Log and alerts.
export const withoutLinkQueries = (text: string) => text.replace(/(https?:\/\/[^\s'"?]+)\?[^\s'"]*/g, "$1?…");

/** Every email address in `text` kept to its first letter and its domain ("j…@example.com"), as the sign-in's log lines
 * keep one, for a log line that may quote a person's address. A domain cut short ("j…@exa") is masked the same. */
export const maskEmails = (text: string) => text.replace(/([^\s<>()",;:@]+)@([\p{L}\p{N}.-]*)/gu, (_, local: string, domain: string) => `${local.slice(0, 1)}…@${domain}`);
