// The hand-send queue (W13, 9 November 2026): at most five roles a week for
// the person to send himself, each one worth an evening.
//
// Applications a person sends himself tend to draw more interviews than the
// autopilot's, and the best-fit roles are often hand-overs: boards nothing may
// submit to. But the hand-over list overstates what can be sent: most of a long
// list is usually closed, already sent, or not open to him. This narrows the
// list to what he can act on tonight.
//
// ## What it is built from
//
// `listHandovers` (handovers.ts), and nothing it excludes is re-derived here:
// a role already sent, moved past New Match (under any id), closed by either
// liveness file, reserved by the ad's own sentence (`restricted`), SEEK Quick
// Apply without a pack, or SEEK not yet checked, is already off that list. So
// the queue cannot overlap the autopilot. The one SEEK Quick Apply role the
// hand-over list keeps is one with an application pack, which the autopilot
// holds (held.ts) and never sends, so it stays here as his.
//
// On top of that list, a role is kept only when:
//
//  - its title's family is one of his first four fields (`QUEUE_FAMILIES`,
//    the same four `pipeline/src/ats-links.ts` calls in-field), by the
//    server's mirror of `classifyRole` (role-family.ts);
//  - it is early career by the same classifier (`early_career` on the item);
//  - its raw ad was first seen (`scraped_at`) in the last seven days;
//  - its closing date, where one is known, has not passed;
//  - he has not marked it "not sending" (the skip file, below).
//
// Freshest first, at most five. Each says whether its documents were written
// from the role's current research (fresh-documents.ts, the rule the
// autopilot and the worker bundle use) and whether a pack exists.
//
// ## What it never does
//
// It sends nothing and writes no status. "I sent it" on the role's page stays
// the only way a sent role leaves, through `markSentByHand`, ledger first.
// Liveness for the five is the pipeline's step (`npm run hand-send-queue`,
// which runs `recheck-closed --ids`), and documents for them are prepared there
// too (`score:ai --prepare --for-person`). Listing reads only.
//
// ## The skip file
//
// `sync/<slug>/hand-send-skips.json` is operator-owned and written only here,
// by `skipQueuedRole`: "Not sending" on the To do page. It records the id and
// the ledger's employer-and-role key, so the same role under another id (a
// repost, a Jora copy) leaves the queue too. A key that cannot be compared (an
// empty name, or an advertiser that will not say who it is, whose roles of one
// title are not one role) matches by id alone. A file that exists and will not
// parse is an error that names it, never an empty skip list: reading it as
// empty would bring back every role he already said he will not send.
//
// **What it does not settle.** The W13 spec asks that "not sending" also end
// the hold an application pack puts on the employer (`employerCooldownDays`).
// It does not: a pack holds its employer until he changes the role's status
// (held.ts, "nothing the person records ends it"). Marking a role "not
// sending" takes it off this queue and nothing else. Settling the hold needs
// the mirrored held.ts in both packages to read this file, which is Danny's
// decision, not this one's.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { CONFIG } from "./config.js";
import { NAMELESS_EMPLOYER } from "./application-pack.js";
import { acquireLock } from "./file-lock.js";
import { freshDocuments } from "./fresh-documents.js";
import { listHandovers, type HandoverItem, type HandoverKind, type HandoverView } from "./handovers.js";
import { companyKey, titleKey } from "./ledger-keys.js";
import { isSafeJobId } from "./pipeline-run.js";
import type { ProfileDirs } from "./profiles.js";
import type { RoleFamilyId } from "./role-family.js";

/** His first four fields: the families `pipeline/src/ats-links.ts` calls in-field. */
export const QUEUE_FAMILIES: readonly RoleFamilyId[] = ["software", "data", "insurance", "finance"];
/** At most this many roles at a time. */
export const QUEUE_LIMIT = 5;
/** First seen within this many days. */
export const QUEUE_DAYS = 7;

const DAY_MS = 86_400_000;
const SKIPS_FILE = "hand-send-skips.json";

export interface HandSendItem {
  id: string;
  title: string;
  company: string;
  family: RoleFamilyId;
  score: number;
  /** When Seeker first saw the ad: the raw ad's `scraped_at`. */
  first_seen: string;
  closes_on: string | null;
  kind: HandoverKind;
  /** The employer's form, the source's own apply address, or the ad. */
  apply_url: string;
  where: string;
  /** Why it is in the queue, from the facts above: field, level, when found. */
  why: string;
  /** The documents on disk were written from the role's current research. */
  documents_fresh: boolean;
  /** Why they are not, when they are not. */
  documents_why: string | null;
  /** "Make my application" has made a pack for it. */
  pack_ready: boolean;
}

export interface HandSendQueueView {
  generated_at: string;
  items: HandSendItem[];
  limit: number;
  days: number;
  families: readonly RoleFamilyId[];
  /** Roles on the hand-over list, before the queue's own filters. */
  considered: number;
  /** Hand-over roles left out of the queue, by reason. */
  left_out: {
    not_in_field: number;
    not_early_career: number;
    older_than_window: number;
    closing_passed: number;
    skipped: number;
    /** Eligible, behind the first five: tomorrow's work. */
    over_limit: number;
  };
  /** What the hand-over list itself left out, so an empty queue says why. */
  handovers_left_out: HandoverView["left_out"];
}

export interface HandSendSkip {
  id: string;
  company_key: string;
  title_key: string;
  skipped_at: string;
}

interface SkipsFile {
  skipped: HandSendSkip[];
}

/** The skip file exists and will not read. Never read as no skips. */
export class HandSendSkipsUnreadable extends Error {}

/** The role is not one the queue would offer, so it cannot be marked. */
export class NotInHandSendQueue extends Error {}

function skipsPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, SKIPS_FILE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The person's skips. Absent is none; a file that exists and does not read as
 * a list of skips throws `HandSendSkipsUnreadable`, naming the file.
 */
export async function readSkips(dirs: ProfileDirs): Promise<HandSendSkip[]> {
  const path = skipsPath(dirs);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new HandSendSkipsUnreadable(`${path} could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new HandSendSkipsUnreadable(`${path} will not parse: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.skipped)) {
    throw new HandSendSkipsUnreadable(`${path} is not a record of skipped roles (no "skipped" list)`);
  }
  const out: HandSendSkip[] = [];
  for (const entry of parsed.skipped) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.company_key !== "string" ||
      typeof entry.title_key !== "string" ||
      typeof entry.skipped_at !== "string"
    ) {
      throw new HandSendSkipsUnreadable(`${path} holds an entry that is not a skipped role: ${JSON.stringify(entry).slice(0, 120)}`);
    }
    out.push({ id: entry.id, company_key: entry.company_key, title_key: entry.title_key, skipped_at: entry.skipped_at });
  }
  return out;
}

/**
 * The ledger's employer-and-role key, or null when it cannot be compared: an
 * empty name, or a nameless advertiser, whose roles of one title are not one
 * role. The line `make-application.ts`'s `comparableKey` and the server's
 * `ledgerBlocker` draw.
 */
export function comparableRoleKey(companyKeyValue: string, titleKeyValue: string): string | null {
  return companyKeyValue === "" || titleKeyValue === "" || NAMELESS_EMPLOYER.test(companyKeyValue) ? null : `${companyKeyValue}|${titleKeyValue}`;
}

/** Whether a role is skipped: by its id, or by the employer and role under another id. */
export function isSkipped(role: { id: string; company: string; title: string }, skips: readonly HandSendSkip[]): boolean {
  const key = comparableRoleKey(companyKey(role.company), titleKey(role.title));
  return skips.some((s) => s.id === role.id || (key !== null && comparableRoleKey(s.company_key, s.title_key) === key));
}

async function rawScrapedAt(dirs: ProfileDirs, id: string): Promise<string | null> {
  if (!isSafeJobId(id)) return null;
  try {
    const ad = JSON.parse(await readFile(join(dirs.rawDir, `${id}.json`), "utf8")) as { scraped_at?: unknown };
    return typeof ad.scraped_at === "string" && ad.scraped_at !== "" ? ad.scraped_at : null;
  } catch {
    return null;
  }
}

const FAMILY_WORDS: Record<RoleFamilyId, string> = {
  software: "Software",
  data: "Data",
  insurance: "Insurance",
  finance: "Finance",
  client: "Client",
  operations: "Operations",
};

function dayOf(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso.slice(0, 10);
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", timeZone: "Australia/Sydney" });
}

/** Why a role is in the queue, from its facts. Says nothing about the person. */
function whyQueued(item: HandoverItem, family: RoleFamilyId, firstSeen: string): string {
  const parts = [`${FAMILY_WORDS[family]}, early career`, `first seen ${dayOf(firstSeen)}`];
  if (item.closes_on !== null) parts.push(`closes ${item.closes_on}`);
  return parts.join("; ");
}

/** The queue before the limit is applied: every role it would offer, in order. */
async function eligible(dirs: ProfileDirs, now: Date, skips: readonly HandSendSkip[]): Promise<{
  handovers: HandoverView;
  roles: Array<{ item: HandoverItem; family: RoleFamilyId; firstSeen: string }>;
  left_out: HandSendQueueView["left_out"];
}> {
  const handovers = await listHandovers(dirs, now);
  const left_out: HandSendQueueView["left_out"] = {
    not_in_field: 0,
    not_early_career: 0,
    older_than_window: 0,
    closing_passed: 0,
    skipped: 0,
    over_limit: 0,
  };
  const today = now.toISOString().slice(0, 10);
  const cutoff = now.getTime() - QUEUE_DAYS * DAY_MS;
  const roles: Array<{ item: HandoverItem; family: RoleFamilyId; firstSeen: string }> = [];
  // The cheap fields first; the raw ad is read only for what survives them.
  for (const item of handovers.items) {
    const family = item.family;
    if (family === null || !QUEUE_FAMILIES.includes(family)) {
      left_out.not_in_field += 1;
      continue;
    }
    if (!item.early_career) {
      left_out.not_early_career += 1;
      continue;
    }
    if (item.closes_on !== null && item.closes_on < today) {
      left_out.closing_passed += 1;
      continue;
    }
    if (isSkipped({ id: item.id, company: item.company, title: item.title }, skips)) {
      left_out.skipped += 1;
      continue;
    }
    // The raw ad's first-seen time. The evaluation copies it at landing, so it
    // is the fallback when the raw ad will not read.
    const firstSeen = (await rawScrapedAt(dirs, item.id)) ?? item.found_at;
    const seen = Date.parse(firstSeen);
    if (Number.isNaN(seen) || seen < cutoff) {
      left_out.older_than_window += 1;
      continue;
    }
    roles.push({ item, family, firstSeen });
  }
  roles.sort((a, b) => Date.parse(b.firstSeen) - Date.parse(a.firstSeen) || b.item.score - a.item.score);
  return { handovers, roles, left_out };
}

/** The hand-send queue as it stands. Reads only. */
export async function buildHandSendQueue(dirs: ProfileDirs, now: Date = new Date()): Promise<HandSendQueueView> {
  const skips = await readSkips(dirs);
  const { handovers, roles, left_out } = await eligible(dirs, now, skips);
  left_out.over_limit = Math.max(0, roles.length - QUEUE_LIMIT);
  const items: HandSendItem[] = [];
  for (const { item, family, firstSeen } of roles.slice(0, QUEUE_LIMIT)) {
    const fresh = await freshDocuments(dirs.syncRoot, item.id, item.score >= CONFIG.coverLetterThreshold);
    items.push({
      id: item.id,
      title: item.title,
      company: item.company,
      family,
      score: item.score,
      first_seen: firstSeen,
      closes_on: item.closes_on,
      kind: item.kind,
      apply_url: item.apply_url,
      where: item.where,
      why: whyQueued(item, family, firstSeen),
      documents_fresh: fresh.fresh,
      documents_why: fresh.fresh ? null : fresh.why,
      pack_ready: item.made_for_you,
    });
  }
  return {
    generated_at: now.toISOString(),
    items,
    limit: QUEUE_LIMIT,
    days: QUEUE_DAYS,
    families: QUEUE_FAMILIES,
    considered: handovers.items.length,
    left_out,
    handovers_left_out: handovers.left_out,
  };
}

/**
 * "Not sending": record that the person will not send this role, so it and the
 * same role under any other id leave the queue. Only a role the queue would
 * offer (before its limit) may be marked, so the endpoint cannot write
 * arbitrary rows. Marking one already marked changes nothing.
 */
export async function skipQueuedRole(dirs: ProfileDirs, id: string, now: Date = new Date()): Promise<HandSendQueueView> {
  if (!isSafeJobId(id)) throw new NotInHandSendQueue(`"${id}" is not a job id`);
  const skips = await readSkips(dirs);
  const { roles } = await eligible(dirs, now, skips);
  const role = roles.find((r) => r.item.id === id);
  if (role === undefined) throw new NotInHandSendQueue(`${id} is not in the hand-send queue`);

  const path = skipsPath(dirs);
  const lock = await acquireLock(`${path}.lock`, {
    staleAfterMs: 30_000,
    holder: `server:${process.pid}`,
    // Two tabs marking at once is ordinary, so wait briefly rather than refuse.
    waitMs: 3_000,
  });
  try {
    // Read again under the lock: another tab may have written since.
    const current = await readSkips(dirs);
    if (!current.some((s) => s.id === id)) {
      const body: SkipsFile = {
        skipped: [
          ...current,
          { id, company_key: companyKey(role.item.company), title_key: titleKey(role.item.title), skipped_at: now.toISOString() },
        ],
      };
      await writeFileAtomic(path, `${JSON.stringify(body, null, 2)}\n`);
    }
  } finally {
    await lock.release();
  }
  return buildHandSendQueue(dirs, now);
}

/**
 * The evening email's one line about the queue: how many of its roles have
 * documents ready. Null when the queue is empty, so a quiet day still reads
 * "Nothing needs you today". Never throws; a queue that cannot be built is
 * said, because a missing line would read as nothing to send.
 */
export async function handSendDigestLine(dirs: ProfileDirs, now: Date = new Date()): Promise<string | null> {
  try {
    const view = await buildHandSendQueue(dirs, now);
    if (view.items.length === 0) return null;
    const ready = view.items.filter((i) => i.documents_fresh).length;
    const n = view.items.length;
    return `  The hand-send queue on the To do page: ${ready} of ${n} role${n === 1 ? "" : "s"} ${ready === 1 ? "has its" : "have their"} documents ready.`;
  } catch (err) {
    return `  The hand-send queue could not be read (${err instanceof Error ? err.message : String(err)}).`;
  }
}
