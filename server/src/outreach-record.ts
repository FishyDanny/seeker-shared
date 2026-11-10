// The record of approaches, sync/<slug>/outreach.json (9 November 2026, W18).
//
// What the person says they sent to a recruiter or an employer about an
// application already sent -- a note the day it went, or the one follow-up a
// week later -- and who asked not to be written to again. Owned by the
// dashboard like `replies-handled.json`: this server is its only writer, it is
// held back by `sync-pi.mjs` and kept by `backup.sh`, and the pipeline only
// reads it (`pipeline/src/outreach-record.ts`, whose reading half this mirrors;
// `server/test/outreach-record-drift.test.ts` holds the two to the same answer).
//
// It holds no message body. Seeker drafts and never sends: the words are the
// person's to change and are in their own sent mail. What is worth keeping is
// that one went, when, and to whom, so the follow-up waits on it, nothing is
// drafted twice, and an address that said stop gets nothing more. A note or a
// follow-up is about an application already sent, so the employer cooldown
// does not count one, and nothing here writes the submission ledger.
//
// A speculative letter (W18 part 3, kind `speculative`) is about no role:
// `job_id` is null, the address is one the employer published on its own site
// (`employer-site`), and it DOES count against the employer cooldown, as an
// approach to that employer (employer-cooldown.ts, which reads only that kind).
// "Not this one" on a speculative target is a `skip`: nothing was sent, so it
// counts against nothing and only keeps the employer off the list.
//
// Only a missing file is an empty record. One that will not read stops the
// read and the write: read as empty, it would bring back every draft to an
// address that asked not to be written to.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { acquireLock } from "./file-lock.js";
import type { ProfileDirs } from "./profiles.js";

export const OUTREACH_FILE = "outreach.json";

export const APPROACH_KINDS = ["recruiter-note", "follow-up", "speculative"] as const;
export type ApproachKind = (typeof APPROACH_KINDS)[number];

export const ADDRESS_SOURCES = ["ad", "correspondence", "linkedin", "phone", "employer-site"] as const;
export type AddressSource = (typeof ADDRESS_SOURCES)[number];

export interface OutreachApproach {
  kind: ApproachKind;
  /** Null for a speculative letter, which is about no role. */
  job_id: string | null;
  employer_key: string;
  to: string | null;
  person: string | null;
  address_source: AddressSource;
  sent_on: string;
  recorded_at: string;
}

export interface OutreachOptOut {
  address: string;
  /** Null for a speculative letter. */
  job_id: string | null;
  employer_key: string;
  recorded_on: string;
  recorded_at: string;
}

/** "Not this one" on a speculative target. Mirrors pipeline/src/outreach-record.ts. */
export interface OutreachSkip {
  kind: "speculative";
  employer_key: string;
  recorded_on: string;
  recorded_at: string;
}

export interface OutreachRecord {
  version: 1;
  approaches: OutreachApproach[];
  opt_outs: OutreachOptOut[];
  skips: OutreachSkip[];
}

/** The record exists and will not read. Every caller stops on it. */
export class OutreachRecordUnreadable extends Error {}

export function emptyOutreachRecord(): OutreachRecord {
  return { version: 1, approaches: [], opt_outs: [], skips: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${OUTREACH_FILE}: ${field} is not text`);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  return value === null ? null : text(value, field);
}

/** Mirrors `parseOutreachRecord` in pipeline/src/outreach-record.ts. Throws on anything that is not a record. */
export function parseOutreachRecord(source: string): OutreachRecord {
  const parsed: unknown = JSON.parse(source);
  if (!isRecord(parsed) || !Array.isArray(parsed.approaches) || !Array.isArray(parsed.opt_outs)) {
    throw new Error(`${OUTREACH_FILE} is not a record of approaches`);
  }
  const approaches = parsed.approaches.map((raw, i): OutreachApproach => {
    if (!isRecord(raw)) throw new Error(`${OUTREACH_FILE}: approach ${String(i)} is not an object`);
    const kind = text(raw.kind, "kind");
    const source = text(raw.address_source, "address_source");
    if (!(APPROACH_KINDS as readonly string[]).includes(kind)) throw new Error(`${OUTREACH_FILE}: unknown kind "${kind}"`);
    if (!(ADDRESS_SOURCES as readonly string[]).includes(source)) {
      throw new Error(`${OUTREACH_FILE}: unknown address_source "${source}"`);
    }
    return {
      kind: kind as ApproachKind,
      job_id: nullableText(raw.job_id, "job_id"),
      employer_key: text(raw.employer_key, "employer_key"),
      to: nullableText(raw.to, "to"),
      person: nullableText(raw.person, "person"),
      address_source: source as AddressSource,
      sent_on: text(raw.sent_on, "sent_on"),
      recorded_at: text(raw.recorded_at, "recorded_at"),
    };
  });
  const optOuts = parsed.opt_outs.map((raw, i): OutreachOptOut => {
    if (!isRecord(raw)) throw new Error(`${OUTREACH_FILE}: opt-out ${String(i)} is not an object`);
    return {
      address: text(raw.address, "address"),
      job_id: nullableText(raw.job_id, "job_id"),
      employer_key: text(raw.employer_key, "employer_key"),
      recorded_on: text(raw.recorded_on, "recorded_on"),
      recorded_at: text(raw.recorded_at, "recorded_at"),
    };
  });
  // Absent in a record written before speculative letters existed; anything
  // else that is not a list is a broken record, not an empty one.
  if (parsed.skips !== undefined && !Array.isArray(parsed.skips)) throw new Error(`${OUTREACH_FILE}: skips is not a list`);
  const skipList: unknown[] = Array.isArray(parsed.skips) ? parsed.skips : [];
  const skips = skipList.map((raw, i): OutreachSkip => {
    if (!isRecord(raw)) throw new Error(`${OUTREACH_FILE}: skip ${String(i)} is not an object`);
    if (raw.kind !== "speculative") throw new Error(`${OUTREACH_FILE}: unknown skip kind "${String(raw.kind)}"`);
    return {
      kind: "speculative",
      employer_key: text(raw.employer_key, "employer_key"),
      recorded_on: text(raw.recorded_on, "recorded_on"),
      recorded_at: text(raw.recorded_at, "recorded_at"),
    };
  });
  return { version: 1, approaches, opt_outs: optOuts, skips };
}

/** Mirrors `personOptOutKey` in pipeline/src/outreach-record.ts. */
export function personOptOutKey(employerKey: string, name: string): string {
  return `person:${employerKey}:${name.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

export function outreachPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, OUTREACH_FILE);
}

/** The record. Only ENOENT is empty; anything else is `OutreachRecordUnreadable`. */
export async function readOutreachRecord(dirs: ProfileDirs): Promise<OutreachRecord> {
  let source: string;
  try {
    source = await readFile(outreachPath(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyOutreachRecord();
    throw new OutreachRecordUnreadable(`${OUTREACH_FILE} could not be read: ${String(err)}`);
  }
  try {
    return parseOutreachRecord(source);
  } catch (err) {
    throw new OutreachRecordUnreadable(`${OUTREACH_FILE} will not read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Read, change and write the record under its lock, atomically. */
async function update(dirs: ProfileDirs, change: (record: OutreachRecord) => void): Promise<OutreachRecord> {
  const lock = await acquireLock(`${outreachPath(dirs)}.lock`, {
    staleAfterMs: 30_000,
    holder: `server:${process.pid}`,
    // Two tabs pressing at once is ordinary, so wait briefly rather than refuse.
    waitMs: 3_000,
  });
  try {
    const record = await readOutreachRecord(dirs);
    change(record);
    await writeFileAtomic(outreachPath(dirs), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } finally {
    await lock.release();
  }
}

export type NewApproach = Omit<OutreachApproach, "recorded_at">;

/**
 * Record that the person sent one. Pressing twice records once: the same kind,
 * role and recipient already on record is left as it is.
 */
export async function recordApproach(dirs: ProfileDirs, approach: NewApproach, now: Date = new Date()): Promise<OutreachRecord> {
  return update(dirs, (record) => {
    const same = record.approaches.some(
      (a) => a.kind === approach.kind && a.job_id === approach.job_id && a.to === approach.to && a.person === approach.person,
    );
    if (!same) record.approaches.push({ ...approach, recorded_at: now.toISOString() });
  });
}

export type NewOptOut = Omit<OutreachOptOut, "recorded_at" | "recorded_on">;

/** Record that someone asked not to be written to again. Once per address. */
export async function recordOptOut(dirs: ProfileDirs, optOut: NewOptOut, now: Date = new Date()): Promise<OutreachRecord> {
  return update(dirs, (record) => {
    const address = optOut.address.toLowerCase();
    if (record.opt_outs.some((o) => o.address === address)) return;
    record.opt_outs.push({
      ...optOut,
      address,
      recorded_on: sydneyDay(now),
      recorded_at: now.toISOString(),
    });
  });
}

/** "Not this one" on a speculative target. Once per employer per day. */
export async function recordSkip(dirs: ProfileDirs, employerKey: string, now: Date = new Date()): Promise<OutreachRecord> {
  return update(dirs, (record) => {
    const day = sydneyDay(now);
    if (record.skips.some((s) => s.employer_key === employerKey && s.recorded_on === day)) return;
    record.skips.push({ kind: "speculative", employer_key: employerKey, recorded_on: day, recorded_at: now.toISOString() });
  });
}

/** The day in Sydney, YYYY-MM-DD: an application sent at 9am there is sent "today" there. */
export function sydneyDay(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
