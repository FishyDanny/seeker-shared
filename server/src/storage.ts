// The seam between "what Seeker stores" and "where it is stored".
//
// Today there is one backend and it is the filesystem. This module exists
// because there is about to be a second, and because the migration between them
// has a specific failure mode that has to be designed for before it can happen
// rather than after.
//
// ## The failure this exists to prevent
//
// Six of the open issues on this repository share one shape: the failure looks
// exactly like a quiet job market. A stopped Pi, a missing service token, a full
// SEEK document store, an aborted autopilot run — every one of them produces
// zero applications, which is also what a genuinely uneventful week produces.
//
// A half-migrated or unreachable data store is the same shape and worse, because
// it is the one that reads as **zero roles**. A dashboard showing no matches is
// indistinguishable from a dashboard whose database is down, and the person
// looking at it concludes there was nothing to match rather than that the system
// is broken.
//
// So the rule, and it is the same one `stale.ts` already applies by refusing to
// collapse `unknown` into `current`:
//
//   **An empty result and an unavailable store are different answers and must
//   never be returned as the same value.**
//
// `listJobs` used to break this. It caught a `readdir` failure, logged it to a
// console nobody reads, and returned `[]` — so an unreadable jobs directory
// rendered as a board with no roles on it. The endpoint above it had a 500 path
// that could never fire.
//
// ## What belongs behind this seam, and what must not
//
// **Behind it:** the derived, queryable, regenerable set. Evaluations, raw ads,
// the queue, liveness, applyability. All of it is pipeline output, all of it can
// be rebuilt from a re-scrape and a re-score, and all of it is currently read in
// full on every board load. This is the part a database is actually for.
//
// **Not behind it, and not moving:**
//
//   - `profiles/<slug>/USER.md`. The settings page's entire safety argument is
//     `assertOnlySectionChanged` comparing every line outside the edited section
//     byte for byte, and `validate`, `placement`, `readiness` and `stale` all
//     read it as text. It is authored by a person in an editor. It stays a file.
//   - `sync/<slug>/submission-ledger.json`. The only record that an application
//     was actually sent; losing it means applying to those employers a second
//     time where they can see it. A migration bug here is irreversible, which is
//     a good enough reason for it to move last or not at all.
//   - Sessions. `docs/multi-user.md` records that they are signed rather than
//     stored precisely so there is no session table to grow, leak or lose on
//     restart. A session store would reverse that, and Redis has better jobs.
//   - Rendered PDFs. 710 of them. Binaries do not belong in documents, and
//     GridFS is a second system to operate.
//
// See `docs/storage.md` for the sequencing and the open decision about which
// store.

/**
 * The store could not be read, as distinct from the store being empty.
 *
 * Thrown rather than returned, deliberately: a caller that forgets to check a
 * returned flag falls back to treating the empty case as authoritative, which is
 * the exact bug this module exists to make impossible. An exception cannot be
 * ignored by omission.
 */
export class StorageUnavailableError extends Error {
  /** Which store, for a message that says something useful. */
  readonly backend: string;
  /** What was being read — a directory, a collection, a file. */
  readonly subject: string;

  constructor(backend: string, subject: string, cause: unknown) {
    super(
      `${backend} storage is unavailable while reading ${subject}: ${describeCause(cause)}. ` +
        `This is NOT the same as there being nothing there, and must not be reported as such.`,
    );
    this.name = "StorageUnavailableError";
    this.backend = backend;
    this.subject = subject;
    this.cause = cause;
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

/**
 * What a read actually found, when the count matters to the reader.
 *
 * `skipped` is not decoration. A profile with 1340 evaluations where 300 fail to
 * parse currently renders 1040 roles and says nothing, and the missing 300 look
 * like roles that were never scraped. Reporting the number is the difference
 * between a partial read and a short week.
 */
export interface ReadReport {
  /** How many records were returned. */
  found: number;
  /** How many were present but unreadable, and therefore not returned. */
  skipped: number;
}

/**
 * List a directory, distinguishing "not there yet" from "cannot be read".
 *
 * The distinction is the whole point and it is not the same one `listJobs`
 * makes. There, `ensureDirs` has just created the directory, so any failure is
 * real. Here the directories are pipeline output that a new profile legitimately
 * does not have yet: `raw/` before the first scrape, `cover-letters/` before the
 * first letter, `resume-variants/` for somebody who has authored none.
 *
 * So **ENOENT is an empty list** — a correct, expected answer — and everything
 * else is a store that cannot be read. A permission change, a failing disk, a
 * bind mount that did not attach, a path that is a file rather than a directory:
 * none of those mean "nothing has been scraped", and every one of them used to
 * render as exactly that.
 *
 * Sorted, so callers that iterate get a stable order without each remembering.
 */
export async function listDirectory(
  dir: string,
  subject: string,
  readdir: (d: string) => Promise<string[]>,
): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw new StorageUnavailableError("filesystem", subject, err);
  }
}

/**
 * A cheap value that changes whenever a directory's contents change.
 *
 * Used as part of a cache key, so that a scrape or a scoring run invalidates
 * what the board is holding without anything having to remember to say so. Costs
 * one `readdir` and one `stat` — about 2ms for 1340 entries, against the 334ms
 * of reading and parsing them.
 *
 * **It is not complete, and the gap is deliberate.** A file rewritten in place
 * with the same name does not change the directory's mtime on most filesystems,
 * so a re-score of an ad already on disk can leave this fingerprint unmoved.
 * That is why every cached read also carries a short TTL: the fingerprint
 * catches additions and removals immediately, and the TTL bounds how long an
 * in-place edit can be served stale. Neither alone is enough.
 *
 * A cache that serves yesterday's board is the worst kind of wrong here, because
 * the numbers look entirely plausible.
 */
export async function directoryFingerprint(
  dir: string,
  readdir: (d: string) => Promise<string[]>,
  stat: (d: string) => Promise<{ mtimeMs: number }>,
): Promise<string> {
  const [names, info] = await Promise.all([readdir(dir), stat(dir)]);
  return `${names.length}-${Math.floor(info.mtimeMs)}`;
}

/**
 * Log a read that was partial, in a form somebody will notice.
 *
 * Per-record warnings are already emitted at the point of failure and are the
 * right place for the detail. They are also one line among hundreds. This is the
 * summary that says the shape of the answer is wrong.
 */
export function reportPartialRead(subject: string, slug: string, report: ReadReport): void {
  if (report.skipped === 0) return;
  console.warn(
    `[storage] ${subject} for ${slug}: returned ${report.found}, skipped ${report.skipped} ` +
      `unreadable record(s). The board is showing less than is on disk.`,
  );
}
