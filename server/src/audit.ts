// The record of every request that read a profile its account does not own.
//
// Two principals can do that, and only two:
//
//   - the **service token**, which sees every profile and exists for one caller
//   - an **administrator impersonating**, which sees one other account's
//
// Both were already logged, and both logged to stdout. On the Pi that is the
// Docker log, rotated away and mixed with everything else; on a workstation it
// is whichever terminal happened to be open. Nobody was ever going to read
// either.
//
// That matters because the log is load-bearing. `docs/multi-user.md` argues that
// impersonation is defensible partly because it is written down — and if the
// writing-down is a line in a stream that cannot be searched, then in practice
// the argument rests on the banner alone, which is shown to the person doing it
// rather than to the person it happens to.
//
// ## Shape
//
// One JSON object per line, appended. Outside any profile directory, because it
// spans them: an entry about somebody reading `alex` is not `alex`'s record
// and is not `danny`'s either.
//
// ## Never synced between hosts
//
// `sync-pi.mjs` must treat this the way it treats the submission ledger: each
// host keeps its own and neither is copied over the other. Overwriting one
// host's copy with another's does not lose a file, it erases evidence — and the
// evidence is the entire reason the file exists.
//
// ## Rotation
//
// By month, so the file stays small enough that reading it is realistic. Old
// months are left on disk rather than deleted; deleting an audit trail on a
// schedule is a decision for a person, not for a timer.

import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "./profiles.js";
import { listDirectory } from "./storage.js";

const AUDIT_DIR = join(ROOT, "sync", "audit");

export type AuditActor = "service" | "impersonation";

export interface AuditEntry {
  at: string;
  kind: AuditActor;
  /** Who was at the keyboard. Absent for the service token, which is a machine. */
  actor: string | null;
  /** Whose profile or account was being read. */
  subject: string | null;
  method: string;
  path: string;
}

function fileFor(when: Date): string {
  const month = `${when.getUTCFullYear()}-${String(when.getUTCMonth() + 1).padStart(2, "0")}`;
  return join(AUDIT_DIR, `${month}.jsonl`);
}

/**
 * Append one entry, best effort.
 *
 * Deliberately does not await in the request path and deliberately never throws.
 * A failure to write the audit line must not fail the request: the alternative
 * is that a full disk turns into an outage, and the entry is a record of
 * something that already happened either way. The stdout line is still emitted
 * by the caller, so a lost append is not a lost record entirely.
 */
export function record(entry: Omit<AuditEntry, "at">): void {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n";
  void (async () => {
    try {
      await mkdir(AUDIT_DIR, { recursive: true });
      await appendFile(fileFor(new Date()), line, "utf8");
    } catch {
      // Nothing useful to do. Reporting it per request would flood the log this
      // exists to replace.
    }
  })();
}

/**
 * The most recent entries, newest first.
 *
 * Reads whole months rather than tailing bytes: a month of this file on an
 * install of a handful of people is kilobytes, and a byte-offset tail that gets
 * the boundary wrong silently drops records from an audit trail.
 */
export async function readRecent(limit = 200): Promise<AuditEntry[]> {
  // No directory means nothing has been recorded, which on an install where
  // nobody has impersonated and no service token has been used is the correct
  // and expected answer. An unreadable one is not: "nothing recorded" is the
  // single answer an audit trail must never give wrongly.
  const months = (await listDirectory(AUDIT_DIR, "the audit trail", readdir))
    .filter((f) => f.endsWith(".jsonl"))
    .reverse();

  const entries: AuditEntry[] = [];
  for (const month of months) {
    let text: string;
    try {
      text = await readFile(join(AUDIT_DIR, month), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        entries.push(JSON.parse(line) as AuditEntry);
      } catch {
        // A truncated final line from a crashed append. Skip it rather than
        // failing the whole read.
      }
    }
    if (entries.length >= limit) break;
  }

  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

export interface ViewingSession {
  /** The administrator who looked. */
  actor: string;
  from: string;
  to: string;
  /** How many requests they made while viewing. */
  requests: number;
}

/**
 * When somebody's account was viewed, collapsed into sessions.
 *
 * Shown to the account holder on their own Setup page, and not admin-gated: the
 * person being viewed is the one entitled to know, and needing to ask the person
 * who looked is not a mechanism.
 *
 * Sessions rather than requests, because a person browsing for ten minutes
 * generates hundreds of entries and "your account was viewed 312 times" is both
 * alarming and wrong. Consecutive entries by the same actor are one session
 * until a gap longer than the impersonation cookie's own lifetime — after which
 * they had to start again deliberately, which is a second look.
 */
export async function viewingSessions(subject: string, limit = 20): Promise<ViewingSession[]> {
  const GAP_MS = 60 * 60 * 1000;
  // Read generously: hundreds of requests collapse into a handful of sessions,
  // so a small entry limit here would show one afternoon and call it the history.
  const entries = (await readRecent(5000))
    .filter((e) => e.kind === "impersonation" && e.subject === subject && e.actor !== null)
    .sort((a, b) => a.at.localeCompare(b.at));

  const sessions: ViewingSession[] = [];
  for (const entry of entries) {
    const last = sessions[sessions.length - 1];
    const at = Date.parse(entry.at);
    if (
      last &&
      last.actor === entry.actor &&
      Number.isFinite(at) &&
      at - Date.parse(last.to) <= GAP_MS
    ) {
      last.to = entry.at;
      last.requests += 1;
      continue;
    }
    sessions.push({ actor: entry.actor as string, from: entry.at, to: entry.at, requests: 1 });
  }

  return sessions.reverse().slice(0, limit);
}
