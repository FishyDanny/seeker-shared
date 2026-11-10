// The record of approaches: sync/<slug>/outreach.json (9 November 2026, W18).
//
// What the person wrote to a recruiter or an employer about an application
// already sent, and who asked not to be written to again. The server is its
// only writer (`server/src/outreach-record.ts`, which mirrors the reading half
// of this file and is held to it by `server/test/outreach-record-drift.test.ts`).
// The pipeline only reads it, so that a follow-up drafted tonight is not
// drafted to an address that said stop this afternoon, and not drafted twice.
//
// It holds no message body. Seeker drafts and never sends, so the only thing
// worth recording is that the person said they sent one, when, and to whom:
// the words were theirs to change and are in their own sent mail.
//
// A speculative letter (kind `speculative`, 9 November 2026) is about no role,
// so its `job_id` is null and its address is one the employer published on its
// own site (`employer-site`). It is the one kind the employer cooldown counts
// (`checkEmployerCooldown` in apply/ledger.ts). A `skip` is "Not this one" on a
// speculative target: nothing was sent, and it counts against nothing.
//
// Only a missing file is an empty record. A file that exists and will not
// read throws, because reading it as empty would draft again to every address
// that asked not to be written to.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const OUTREACH_FILE = "outreach.json";

export const APPROACH_KINDS = ["recruiter-note", "follow-up", "speculative"] as const;
export type ApproachKind = (typeof APPROACH_KINDS)[number];

/**
 * Where the address written to came from. `linkedin` and `phone` are a person
 * the ad named, reached by hand; `employer-site` is an address the employer
 * published on its own site, the only kind a speculative letter goes to.
 */
export const ADDRESS_SOURCES = ["ad", "correspondence", "linkedin", "phone", "employer-site"] as const;
export type AddressSource = (typeof ADDRESS_SOURCES)[number];

export interface OutreachApproach {
  kind: ApproachKind;
  /** The role it was about; null for a speculative letter, which is about no role. */
  job_id: string | null;
  /** The ledger's `companyKey` of the employer. */
  employer_key: string;
  /** The address written to, lower case; null for a note sent on LinkedIn or a call. */
  to: string | null;
  /** The person, as the ad named them; null when it named nobody. */
  person: string | null;
  address_source: AddressSource;
  /** The day the person says they sent it, YYYY-MM-DD. */
  sent_on: string;
  recorded_at: string;
}

export interface OutreachOptOut {
  /**
   * Who asked: an address in lower case, or `person:<employer key>:<name>` for
   * someone reached without one. Every later draft to it is suppressed.
   */
  address: string;
  /** The role whose draft it was recorded from; null for a speculative letter. */
  job_id: string | null;
  employer_key: string;
  /** The day it was recorded, YYYY-MM-DD. */
  recorded_on: string;
  recorded_at: string;
}

/**
 * "Not this one" on a speculative target: the employer is left off the list
 * for as long as a letter sent to it would keep it off (90 days). Nothing was
 * sent, so it is not an approach and counts against no cooldown.
 */
export interface OutreachSkip {
  kind: "speculative";
  /** The ledger's `companyKey` of the employer. */
  employer_key: string;
  /** The day it was recorded, YYYY-MM-DD. */
  recorded_on: string;
  recorded_at: string;
}

export interface OutreachRecord {
  version: 1;
  approaches: OutreachApproach[];
  opt_outs: OutreachOptOut[];
  skips: OutreachSkip[];
}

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

/**
 * The record, from its text. Throws on anything that is not one: a record
 * that half-parses is a record whose opt-outs might be the half that did not.
 */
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

/** The record for one profile. Only ENOENT is empty; anything else throws. */
export async function readOutreachRecord(syncRoot: string): Promise<OutreachRecord> {
  const path = join(syncRoot, OUTREACH_FILE);
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyOutreachRecord();
    throw new Error(`${path} exists and could not be read: ${String(err)}`);
  }
  try {
    return parseOutreachRecord(source);
  } catch (err: unknown) {
    throw new Error(`${path} will not read, so nobody's request not to be written to can be honoured: ${String(err)}`);
  }
}

/** The opt-out key for someone with no address: the employer and their name, squashed. */
export function personOptOutKey(employerKey: string, name: string): string {
  return `person:${employerKey}:${name.trim().toLowerCase().replace(/\s+/g, " ")}`;
}
