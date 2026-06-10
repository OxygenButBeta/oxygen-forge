import type { GitCommit } from "./types.js";

/**
 * Field + record separators chosen to never appear in commit text.
 * We pass these via --pretty=format so log parsing is robust to multiline bodies.
 */
export const LOG_FIELD_SEP = "\x1f"; // unit separator
export const LOG_RECORD_SEP = "\x1e"; // record separator

/** The --pretty format string that produces parseable records. */
export const LOG_FORMAT =
  ["%H", "%h", "%an", "%ae", "%aI", "%s", "%b"].join(LOG_FIELD_SEP) + LOG_RECORD_SEP;

export function parseLog(stdout: string): GitCommit[] {
  return stdout
    .split(LOG_RECORD_SEP)
    .map((r) => r.replace(/^\n/, ""))
    .filter((r) => r.trim().length > 0)
    .map((record) => {
      const [hash, shortHash, author, email, date, subject, body] = record.split(LOG_FIELD_SEP);
      return {
        hash: hash ?? "",
        shortHash: shortHash ?? "",
        author: author ?? "",
        email: email ?? "",
        date: date ?? "",
        subject: subject ?? "",
        body: (body ?? "").trim(),
      };
    });
}
