// How a scraped ad gets its id.
//
// The three board scrapers each carry their own copy of these three functions,
// which was harmless while they were the only writers of raw ads. It stops being
// harmless the moment a fourth source exists: dedupe.ts, the resume filename,
// and the operator's status override are all keyed on this id, so two writers
// that disagree about it file one role twice, score it twice and let the
// operator apply twice. One definition, used by every new source.

import { createHash } from "node:crypto";

/** Lowercase, hyphen-joined, capped. Matches the board scrapers exactly. */
export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function hash8(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/**
 * Strip the tracking noise a link accumulates so one ad hashes to one id.
 *
 * The same role reached from a search page, a recommendation email and a shared
 * link carries three different query strings. Hashing those raw files one
 * vacancy under three ids, and the operator sees it three times with three
 * evaluations and three resumes.
 */
export function canonicaliseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Query keys that name the posting itself rather than how somebody reached it,
 * compared without case. Kept by `canonicaliseLinkUrl`.
 */
const POSTING_KEYS = new Set([
  "id",
  "jobid",
  "job_id",
  "jid",
  "gh_jid",
  "postingid",
  "positionid",
  "requisitionid",
  "reqid",
  "jobreqid",
  "vacancyid",
  "programid",
]);

/**
 * `canonicaliseUrl` for a link a person or a search handed in, where the query
 * may be the job itself. On 24 October 2026 fifteen Macquarie postings
 * (`.../careers/JobDetail?jobId=23521` and so on) were ingested with the query
 * stripped: all fifteen hashed alike, three Software Engineer roles collapsed
 * into one id, and the stored link opened no job. This keeps the keys that name
 * a posting (in a fixed order) and strips everything else as before, so a link
 * with none of them canonicalises exactly as `canonicaliseUrl` does and keeps
 * its id. Only `ingest-url` uses it: every scraper's ids stay as they were.
 */
export function canonicaliseLinkUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const kept = [...parsed.searchParams.entries()]
      .filter(([key]) => POSTING_KEYS.has(key.toLowerCase()))
      .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()));
    parsed.search = "";
    parsed.hash = "";
    for (const [key, value] of kept) parsed.searchParams.append(key, value);
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * `<company>-<title>-<hash of the canonical url>`, the scheme every source uses.
 * `canonicalise` is `canonicaliseUrl` unless the caller names another: only
 * `ingest-url` does, with `canonicaliseLinkUrl`.
 */
export function buildAdId(
  company: string,
  title: string,
  url: string,
  canonicalise: (url: string) => string = canonicaliseUrl,
): string {
  return `${slug(company)}-${slug(title)}-${hash8(canonicalise(url))}`;
}
