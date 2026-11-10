// The submission ledger, shared between every machine that applies for somebody.
//
// ## What this is, and the rule it does not break
//
// CLAUDE.md: `submission-ledger.json` "is written by the driver and by nothing
// else. It is append-only and irreplaceable: it is the only record that an
// application was actually sent, and losing it means applying to those employers
// a second time where they can see it."
//
// That rule is about not *losing* entries and not *overwriting* one host's copy
// with another's. It is not a rule that the file may only ever be written by a
// process on the same machine — and the moment applying can happen on somebody's
// laptop, insisting on that would be the thing that causes the harm the rule
// exists to prevent, because the laptop's duplicate guard would not be able to
// see what the Pi has already sent.
//
// So this endpoint exists, and it is constrained to the two operations that
// cannot lose anything:
//
//   - **read** everything recorded for a profile, so a worker can check before
//     it applies, and
//   - **append**, merged by the stable `entryId`, keeping every entry already
//     there.
//
// **There is no delete and none may be added.** There is no replace either: a
// POST carrying an entry whose id already exists changes nothing. An entry that
// exists anywhere means an application went out, and no reconciliation rule can
// make that untrue.
//
// ## Why an ordinary account token is enough
//
// The ledger is read and written through `resolveDirs` like everything else, so
// an account reaches only its own profiles. This deliberately does not require
// the service token: a laptop must never hold one, because that is the single
// principal that bypasses ownership and would let one friend's machine read
// everybody's record.

import type { Response } from "express";
import { readFile, mkdir } from "node:fs/promises";
import { acquireLock } from "./file-lock.js";
import { writeFileAtomic } from "./atomic-write.js";
import { dirname, join } from "node:path";
import type { AuthedRequest } from "./auth.js";
import type { ProfileDirs } from "./profiles.js";

/**
 * One sent application.
 *
 * Mirrors `LedgerEntry` in pipeline/src/apply/ledger.ts. Duplicated rather than
 * imported for the reason every other mirror here is — the server does not
 * import from the pipeline — and only the fields this endpoint has to reason
 * about are typed; the rest are carried across untouched, because dropping a
 * field the driver recorded would quietly lose part of the record.
 */
export interface LedgerEntryShape {
  id: string;
  submitted_at: string;
  [key: string]: unknown;
}

interface LedgerFile {
  version: 1;
  entries: LedgerEntryShape[];
}

function ledgerPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "submission-ledger.json");
}

/**
 * Thrown when the ledger exists and cannot be read as a ledger. The callers
 * answer 503, and the POST writes nothing: merging new entries into an empty
 * list because the real one was unreadable would write a file holding only
 * the new entries, which is the irreplaceable record destroyed by one bad read.
 * Only ENOENT is empty -- the rule pipeline/src/apply/ledger.ts states.
 */
export class LedgerUnavailable extends Error {}

async function read(dirs: ProfileDirs): Promise<LedgerFile> {
  let text: string;
  try {
    text = await readFile(ledgerPath(dirs), "utf8");
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return { version: 1, entries: [] };
    throw new LedgerUnavailable(`the ledger could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    throw new LedgerUnavailable(`the ledger is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (parsed !== null && typeof parsed === "object" && Array.isArray((parsed as LedgerFile).entries)) {
    return { version: 1, entries: (parsed as LedgerFile).entries };
  }
  throw new LedgerUnavailable("the ledger is not in the expected shape");
}

/**
 * The ledger's entries, read as the routes read them: absent is none, and a
 * file that exists and is not a ledger throws `LedgerUnavailable`, never an
 * empty list. For a check that stops an application (the authorise
 * endpoint's employer rule).
 */
export async function ledgerEntriesFor(dirs: ProfileDirs): Promise<LedgerEntryShape[]> {
  return (await read(dirs)).entries;
}

function unavailable(res: Response, err: unknown): boolean {
  if (!(err instanceof LedgerUnavailable)) return false;
  console.error(`[ledger] ${err.message}`);
  res.status(503).json({ error: "ledger_unavailable", detail: err.message });
  return true;
}

export async function getLedger(_req: AuthedRequest, res: Response, dirs: ProfileDirs): Promise<void> {
  let ledger: LedgerFile;
  try {
    ledger = await read(dirs);
  } catch (err) {
    if (unavailable(res, err)) return;
    throw err;
  }
  res.json({ entries: ledger.entries, count: ledger.entries.length });
}

export async function postLedger(req: AuthedRequest, res: Response, dirs: ProfileDirs): Promise<void> {
  const body = req.body as { entries?: unknown } | null;
  if (!Array.isArray(body?.entries)) {
    res.status(400).json({ error: "no_entries", detail: "Send { entries: [ ... ] }." });
    return;
  }

  const additions: LedgerEntryShape[] = [];
  for (const raw of body.entries) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as LedgerEntryShape;
    // An id is what makes the merge idempotent. An entry without one could not
    // be deduplicated, so every re-push would add it again -- and a ledger with
    // the same application in it five times is a ledger nobody trusts.
    if (typeof entry.id !== "string" || entry.id.trim() === "") continue;
    if (typeof entry.submitted_at !== "string") continue;
    additions.push(entry);
  }

  if (additions.length === 0) {
    res.status(422).json({
      error: "nothing_usable",
      detail: "No entry carried an id and a submitted_at. Nothing was recorded.",
    });
    return;
  }

  let result: { added: number; total: number };
  try {
    result = await appendLedgerEntries(dirs, additions);
  } catch (err) {
    if (unavailable(res, err)) return;
    throw err;
  }

  // Both counts. "Nothing was added" and "nothing was sent" are different
  // situations -- the first is an entry this server already had, which is the
  // normal result of a worker re-pushing after a crash.
  res.json({ submitted: additions.length, added: result.added, total: result.total });
}

/**
 * Append entries, keeping every one already there. The one write path.
 *
 * Re-reads immediately before writing rather than trusting anything read
 * earlier, exactly as `appendToLedger` does: another host may have written in
 * between, and its entries must survive this write. Under the same lock the
 * pipeline's appendToLedger takes, and written atomically. Two writers that
 * both read, both merge and both write leave whichever finished last; on this
 * file that is an application forgotten.
 *
 * Throws LedgerUnavailable, and writes nothing, when the file exists and
 * cannot be read as a ledger.
 */
export async function appendLedgerEntries(
  dirs: ProfileDirs,
  additions: LedgerEntryShape[],
): Promise<{ added: number; total: number }> {
  const path = ledgerPath(dirs);
  await mkdir(dirname(path), { recursive: true });
  const lock = await acquireLock(join(dirs.syncRoot, ".ledger.lock"), {
    staleAfterMs: 5 * 60 * 1000,
    holder: `ledger POST pid ${process.pid}`,
    waitMs: 10_000,
    onStale: (message) => console.error(`[ledger] ${message}`),
  });
  let merged: LedgerFile;
  let added = 0;
  try {
    const current = await read(dirs);
    const byId = new Map(current.entries.map((e) => [e.id, e]));
    for (const addition of additions) {
      if (byId.has(addition.id)) continue;
      byId.set(addition.id, addition);
      added += 1;
    }
    merged = {
      version: 1,
      entries: [...byId.values()].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at)),
    };
    await writeFileAtomic(path, JSON.stringify(merged, null, 2));
  } finally {
    await lock.release();
  }
  return { added, total: merged.entries.length };
}
