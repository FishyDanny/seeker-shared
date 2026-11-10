// The roles the prepare step worked on today and could not finish, so that one
// role is not paid for again and again in the same day.
//
// `score:ai --prepare` researches, writes and reviews the few roles the
// autopilot would reach next. A role can end that without documents anybody
// approved: the doors refused its resume or its letter twice, the reviewer read
// it three times and would not approve it, or the reviewer had already given up
// on exactly these documents. Chosen again at the next cycle, the same role
// would pay for research and two documents again, and one stubborn role would
// spend the day's ceiling while the rest waited. So the outcome is written down
// here against the local day, and `chooseForDocuments` leaves the role out until
// tomorrow.
//
// Only an outcome is recorded, never a provider that did not answer or a
// ceiling that was reached: those say nothing about the role, and the role
// should be tried again at the next run.
//
// `sync/<slug>/prepare-attempts.json` is a pipeline artefact, written only by
// the prepare step. A file that exists and will not parse throws rather than
// reading as "nothing tried today": an unreadable record and an empty one look
// the same to a choice, and only one of them is safe to act on.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

export const PREPARE_ATTEMPTS_FILE = "prepare-attempts.json";

/** How one role's preparation ended, on the local day it ended. */
export interface PrepareAttempt {
  /** The local day, `YYYY-MM-DD` (`ai/usage.ts` `localDay`). */
  day: string;
  /** Why it ended without approved documents, in a line. */
  outcome: string;
  /** The research notes the documents were written from, or null when none landed. */
  notes_digest: string | null;
  /**
   * The local day prepare last rewrote these documents because the send loop's
   * own document rules refused them (21 October 2026). One such rewrite a day:
   * kept through the day even once the rewritten documents are approved, so a
   * role refused again is out until tomorrow rather than rewritten again.
   */
  send_rewrite_day?: string;
}

export type PrepareAttempts = Record<string, PrepareAttempt>;

function isAttempt(value: unknown): value is PrepareAttempt {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.day === "string" &&
    typeof v.outcome === "string" &&
    (v.notes_digest === null || typeof v.notes_digest === "string") &&
    (v.send_rewrite_day === undefined || typeof v.send_rewrite_day === "string")
  );
}

/** The record. Absent is empty; a file that exists and is not this record throws. */
export async function readPrepareAttempts(syncRoot: string): Promise<PrepareAttempts> {
  const path = join(syncRoot, PREPARE_ATTEMPTS_FILE);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${path} will not parse. Nothing is prepared until it is fixed or removed.`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} is not an object. Nothing is prepared until it is fixed or removed.`);
  }
  const out: PrepareAttempts = {};
  for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isAttempt(entry)) {
      throw new Error(`${path}: the entry for ${id} is not a prepare attempt. Nothing is prepared until it is fixed or removed.`);
    }
    out[id] = {
      day: entry.day,
      outcome: entry.outcome,
      notes_digest: entry.notes_digest,
      ...(entry.send_rewrite_day === undefined ? {} : { send_rewrite_day: entry.send_rewrite_day }),
    };
  }
  return out;
}

/** Whether a role ended without approved documents on this local day. */
export function attemptedOn(attempts: PrepareAttempts, id: string, day: string): boolean {
  return attempts[id]?.day === day;
}

/**
 * Record how a role's preparation ended, replacing any earlier entry for it.
 * A send-rule rewrite made the same day is kept on the new entry, so the day's
 * one rewrite is not forgotten when the role is recorded again.
 */
export async function recordPrepareAttempt(syncRoot: string, id: string, attempt: PrepareAttempt): Promise<void> {
  // Re-read immediately before writing; the prepare step holds the model-run
  // lock, so nothing else writes this file meanwhile.
  const attempts = await readPrepareAttempts(syncRoot);
  const rewritten = attempts[id]?.send_rewrite_day;
  attempts[id] =
    attempt.send_rewrite_day === undefined && rewritten === attempt.day ? { ...attempt, send_rewrite_day: rewritten } : attempt;
  await writeFileAtomic(join(syncRoot, PREPARE_ATTEMPTS_FILE), `${JSON.stringify(attempts, null, 2)}\n`);
}

/** Whether prepare already rewrote this role's documents on `day` because the send loop refused them. */
export function rewroteForSendOn(attempts: PrepareAttempts, id: string, day: string): boolean {
  return attempts[id]?.send_rewrite_day === day;
}

/**
 * Forget a role's entry, once its documents have been approved. An entry whose
 * send-rule rewrite was made today stays until tomorrow, saying the rewritten
 * documents were approved: the role is waiting while the send loop would send
 * it, and if the send loop refuses them again, the day's one rewrite is spent.
 */
export async function clearPrepareAttempt(syncRoot: string, id: string, today: string): Promise<void> {
  const attempts = await readPrepareAttempts(syncRoot);
  const entry = attempts[id];
  if (entry === undefined) return;
  if (entry.send_rewrite_day === today) {
    attempts[id] = {
      ...entry,
      day: today,
      outcome: "rewritten today because the autopilot would not send its documents, and approved; not rewritten again today",
    };
  } else {
    delete attempts[id];
  }
  await writeFileAtomic(join(syncRoot, PREPARE_ATTEMPTS_FILE), `${JSON.stringify(attempts, null, 2)}\n`);
}
