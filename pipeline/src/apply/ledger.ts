// The record of what has actually been sent to an employer.
//
// ## Why this cannot be derived from anything already on disk
//
// Every other "have I applied here?" signal in Seeker is keyed on the ad id, and
// the ad id does not survive the thing that matters. CLAUDE.md: "re-scrape gives
// a new id". A role reposted next week, or the same role picked up from Jora
// after SEEK, is a different id carrying the same job at the same company. So
// `apply-runs/<id>.json` answers "did this run happen" and never "have we been
// here before", `dedupe` only annotates one run's queue, and
// `status-overrides.json` is the operator's own record of what they did by hand.
//
// Supervised, that gap was covered by a person reading a markdown file. Unattended
// it is a loop that applies to the same employer every time the ad is reposted,
// and a duplicate application is visible to the employer in a way a failed run is
// not.
//
// ## So the key is the employer and the role, not the ad
//
// `company_key` and `title_key` are normalised forms — case, punctuation, legal
// suffixes and location noise removed — because "Kablamo", "Kablamo Pty Ltd" and
// "KABLAMO PTY. LTD." are one employer and would otherwise be three. The
// normalisation is deliberately conservative about seniority: "Software Engineer"
// and "Senior Software Engineer" stay different roles, because they are.
//
// ## Append-only, and merged rather than overwritten
//
// Nothing in this file is ever rewritten or removed by code. Two hosts can both
// hold a copy during a migration and the union of the two is the truth — an entry
// that exists anywhere means an application went out, and no reconciliation rule
// can make that untrue. `entryId` is stable so the union deduplicates itself.
//
// A re-application after a long enough gap is legitimate, so the check takes a
// cooldown rather than treating the ledger as permanent exclusion. What it will
// not do is decide that for itself: the window comes from the policy the operator
// set, and the default is long.

import { mkdir, readFile } from "node:fs/promises";
import { acquireLock } from "./file-lock.js";
import { writeFileAtomic } from "../atomic-write.js";
import { dirname, join } from "node:path";
import type { OutreachApproach } from "../outreach-record.js";

/** One application that was actually sent. */
export interface LedgerEntry {
  /** Stable identity for the union of two copies. See entryId. */
  id: string;
  /** Normalised employer key. Never shown; this is what the check compares. */
  company_key: string;
  /** Normalised role key. */
  title_key: string;
  /** As it appeared, for a human reading the ledger. */
  company: string;
  title: string;
  /** Which board it was sent through: `seek`, `greenhouse`, `workforce`, ... */
  board: string;
  /**
   * The Seeker ad id at the time of submission.
   *
   * Recorded, but deliberately NOT the key. A repost mints a new one and the
   * whole point of this file is to see through that.
   */
  job_id: string;
  /** The board's own id, where the board has one. Catches an exact repeat. */
  board_job_id?: string;
  submitted_at: string;
  /** The document filename that went with it. */
  resume?: string;
  /** Who decided to send it. A policy decision is not an operator decision. */
  authorised_by: "operator" | "policy";
  /** Where this row came from, when it was not written by a driver run. */
  imported_from?: string;
}

export interface Ledger {
  version: 1;
  entries: LedgerEntry[];
}

/** Legal and trading suffixes that are not part of an employer's identity. */
const COMPANY_NOISE = [
  "pty ltd",
  "pty limited",
  "pty",
  "proprietary limited",
  "limited",
  "ltd",
  "incorporated",
  "inc",
  "llc",
  "plc",
  "group of companies",
  "australia and new zealand",
  "australia new zealand",
  "anz",
  "aust",
  "australia",
  "au",
];

/**
 * Trailing noise a board or an employer appends to a role title.
 *
 * Only ever stripped from the END, and only as a whole trailing segment after a
 * separator. A title is not searched for these words: "Remote Sensing Engineer"
 * must not become "Sensing Engineer".
 */
const TITLE_TAIL = /\s*[-–—|(\[]\s*(remote|hybrid|on-?site|full[- ]?time|part[- ]?time|contract|permanent|casual|fixed[- ]?term|sydney|melbourne|brisbane|perth|adelaide|canberra|hobart|darwin|nsw|vic|qld|wa|sa|act|nt|tas|australia|anz|apac|\d{2,})\s*[)\]]?\s*$/i;

/** Collapse to the comparable core of a name. */
function squash(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The employer key.
 *
 * Suffixes come off repeatedly, because "Acme Australia Pty Ltd" carries two.
 * Stripping stops before it would empty the name: a company genuinely called
 * "Australia Post" must not normalise to nothing, and a key of "" would collide
 * with every other over-stripped name in the file.
 */
export function companyKey(company: string): string {
  let key = squash(company);
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of COMPANY_NOISE) {
      if (key.endsWith(` ${suffix}`)) {
        const shortened = key.slice(0, -(suffix.length + 1)).trim();
        if (shortened !== "") {
          key = shortened;
          changed = true;
        }
      }
    }
  }
  return key;
}

/**
 * The role key.
 *
 * Seniority words are left in on purpose. "Engineer" and "Senior Engineer" at
 * one employer are two different applications, and collapsing them would make
 * the ledger silently refuse a role nobody has applied for — a failure that
 * looks exactly like the check working.
 */
export function titleKey(title: string): string {
  let cleaned = title.trim();
  // Twice: "Software Engineer - Sydney (Remote)" carries two trailing segments.
  for (let i = 0; i < 3; i += 1) {
    const shortened = cleaned.replace(TITLE_TAIL, "");
    if (shortened === cleaned || shortened.trim() === "") break;
    cleaned = shortened;
  }
  return squash(cleaned);
}

/**
 * A stable id for one application.
 *
 * Derived from the content rather than random, so the same submission recorded
 * on two hosts deduplicates when the copies are merged. The date is included at
 * day resolution: applying to the same role a year later is a second entry, and
 * should be.
 */
export function entryId(entry: Omit<LedgerEntry, "id">): string {
  return [
    entry.company_key,
    entry.title_key,
    entry.board,
    entry.submitted_at.slice(0, 10),
  ].join("|");
}

export function ledgerPath(syncRoot: string): string {
  return join(syncRoot, "submission-ledger.json");
}

/**
 * The record of what has already been sent.
 *
 * **Absent and unreadable are not the same thing, and this used to treat them
 * as one.** Every failure was caught and an empty ledger returned, on the
 * reasoning that "no ledger yet is the state of a profile that has never
 * submitted anything" — which is true of ENOENT and of nothing else.
 *
 * A corrupt file, a permission error or a half-written one therefore read as
 * "nothing has ever been sent", and two things followed from that, both silent:
 *
 * - the duplicate check found every employer new and would write to them a
 *   second time, where they can see it;
 * - `appendToLedger` re-reads immediately before writing, so the next append
 *   wrote a file containing only the new entries. The append-only record,
 *   which CLAUDE.md calls irreplaceable and which is the only evidence an
 *   application was ever sent, destroyed by one unreadable read.
 *
 * So anything other than "not there" now throws, and the callers stop. That is
 * the rule CLAUDE.md already states — a host that cannot read the shared record
 * must refuse to apply — applied to the local file as well as to the pull,
 * which was the only half of it that had a guard.
 */
export async function readLedger(syncRoot: string): Promise<Ledger> {
  let raw: string;
  try {
    raw = await readFile(ledgerPath(syncRoot), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      // Genuinely never submitted anything. The only safe empty.
      return { version: 1, entries: [] };
    }
    throw new Error(
      `the record of what has already been sent could not be read ` +
        `(${err instanceof Error ? err.message : String(err)}). Refusing to go on: ` +
        `without it, every employer looks new.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err: unknown) {
    throw new Error(
      `the record of what has already been sent is not readable ` +
        `(${err instanceof Error ? err.message : String(err)}). Refusing to go on rather ` +
        `than treating it as empty.`,
    );
  }

  if (parsed === null || typeof parsed !== "object" || !Array.isArray((parsed as Ledger).entries)) {
    // A file that exists and is JSON and is not a ledger. Reading it as empty
    // is the same hazard by a third route.
    throw new Error(
      "the record of what has already been sent is not in the expected shape. " +
        "Refusing to go on rather than treating it as empty.",
    );
  }
  return { version: 1, entries: (parsed as Ledger).entries };
}

/**
 * Add entries, keeping everything already there.
 *
 * Re-reads immediately before writing rather than trusting a copy read earlier
 * in the run. A drive loop holds its ledger across several applications, and a
 * write from the dashboard host in between must not be erased by the write at
 * the end.
 */
export async function appendToLedger(
  syncRoot: string,
  additions: LedgerEntry[],
): Promise<Ledger> {
  // Under the profile's ledger lock, and written atomically. The re-read
  // narrowed the race between two writers and did not close it: both could
  // read, both merge, both write, and the file held whichever finished last.
  // The server's ledger endpoint takes the same lock (server/src/ledger-routes.ts).
  const path = ledgerPath(syncRoot);
  await mkdir(dirname(path), { recursive: true });
  const lock = await acquireLock(ledgerLockPath(syncRoot), {
    staleAfterMs: 5 * 60 * 1000,
    holder: `appendToLedger pid ${process.pid}`,
    waitMs: 10_000,
    onStale: (message) => console.error(`[ledger] ${message}`),
  });
  try {
    const current = await readLedger(syncRoot);
    const byId = new Map(current.entries.map((e) => [e.id, e]));
    for (const addition of additions) {
      if (!byId.has(addition.id)) byId.set(addition.id, addition);
    }
    const merged: Ledger = {
      version: 1,
      entries: [...byId.values()].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at)),
    };
    await writeFileAtomic(path, JSON.stringify(merged, null, 2));
    return merged;
  } finally {
    await lock.release();
  }
}

/** Beside the ledger, so the server and the pipeline take the same one. */
export function ledgerLockPath(syncRoot: string): string {
  return join(syncRoot, ".ledger.lock");
}

export interface DuplicateVerdict {
  /** True when this employer and role have already had an application. */
  duplicate: boolean;
  /** The entry that matched, so the caller can say when and through which board. */
  match?: LedgerEntry;
  /** Why, in words, for the run log and the morning report. */
  reason?: string;
}

/**
 * Has this employer already had an application for this role?
 *
 * Three ways to match, strongest first. The board's own id is exact and needs no
 * cooldown — the same posting is the same posting whatever the calendar says.
 * Employer-plus-role is the one that sees through a repost, and it is the one
 * that respects the cooldown, because applying again to a genuinely re-advertised
 * role six months later is a decision a person might reasonably make.
 */
export function checkDuplicate(
  ledger: Ledger,
  candidate: { company: string; title: string; board: string; board_job_id?: string },
  cooldownDays: number,
  now: Date,
): DuplicateVerdict {
  const company = companyKey(candidate.company);
  const title = titleKey(candidate.title);

  if (candidate.board_job_id !== undefined && candidate.board_job_id !== "") {
    const exact = ledger.entries.find(
      (e) => e.board === candidate.board && e.board_job_id === candidate.board_job_id,
    );
    if (exact) {
      return {
        duplicate: true,
        match: exact,
        reason: `already applied to this exact posting (${candidate.board} ${candidate.board_job_id}) on ${exact.submitted_at.slice(0, 10)}`,
      };
    }
  }

  // An empty company key means the name normalised away to nothing, and an empty
  // key would match every other over-stripped row in the file. Refuse to compare
  // rather than return a confident answer from a key that identifies nobody.
  if (company === "" || title === "") return { duplicate: false };

  const cutoff = new Date(now.getTime() - cooldownDays * 86_400_000).toISOString();
  const recent = ledger.entries
    .filter((e) => e.company_key === company && e.title_key === title)
    .filter((e) => e.submitted_at >= cutoff)
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0];

  if (recent) {
    return {
      duplicate: true,
      match: recent,
      reason:
        `already applied to ${recent.company} — ${recent.title} on ` +
        `${recent.submitted_at.slice(0, 10)} via ${recent.board}, inside the ${cooldownDays}-day window`,
    };
  }

  return { duplicate: false };
}

/** What the employer rule reads of an approach on record: only a `speculative` one counts. */
export type CooldownApproach = Pick<OutreachApproach, "kind" | "employer_key" | "sent_on">;

/**
 * An application that has been made for the person to send and has not gone out.
 *
 * It is not in the ledger, which records only what was sent, and it still counts
 * against the employer: sending a second application to them while the first
 * waits on a person's desk is the pile-up the cooldown exists to stop.
 */
export interface HeldApplication {
  /**
   * The job id the application was made for. For a `mailbox` entry, which no
   * job id names, the confirming message's id: it holds the employer, never a
   * role.
   */
  id: string;
  /** The employer as the application names it. */
  company: string;
  /**
   * When it was made, or for a `mailbox` entry when SEEK confirmed it, as an
   * ISO timestamp. Empty for an `unreadable` pack or `unreadable-pending`
   * mark, which cannot be dated and so counts as inside every window.
   */
  made_at: string;
  /**
   * What holds it, which decides what a skip says:
   *
   *  - `pack` (also when absent, as every entry was before 21 October 2026):
   *    a finished application pack, waiting for the person to send;
   *  - `pending`: a run making one right now (application-pack.ts's mark);
   *  - `unreadable`: a `pack.json` that will not read, holding its own
   *    directory's role (apply/held.ts), with the employer and role the
   *    role's evaluation names where it reads;
   *  - `unreadable-pending`: a `pending.json` that will not read, holding its
   *    own directory's role the same way, whether or not any run holds the
   *    lock: a mark that cannot be read cannot be shown to be dead;
   *  - `mailbox`: an application SEEK confirmed by email that the ledger does
   *    not record, which was sent by hand and starts the employer's
   *    fortnight like any other.
   */
  state?: HeldState;
  /**
   * The role as the record names it: a pack's, a mark's, an unreadable pack's
   * or mark's evaluation's, or a mailbox confirmation's. With `company`, it is
   * how a pack or a mark holds the same role under another id (`holdOn`). A
   * mark written before marks named their role has none, and holds its own id.
   */
  role?: string;
}

export type HeldState = "pack" | "pending" | "unreadable" | "unreadable-pending" | "mailbox";

/** A listing the hold is asked about: its own id, and the employer and role it names. */
export interface HeldListing {
  id: string;
  company: string;
  title: string;
}

/** The ledger's employer-and-role key, or null when either half normalises to nothing. */
export function roleKey(company: string, title: string): string | null {
  const c = companyKey(company);
  const t = titleKey(title);
  return c === "" || t === "" ? null : `${c}|${t}`;
}

/**
 * What holds this listing for the person, or null when nothing does.
 *
 * A pack, or a mark of a run making one, readable or not, holds the listing
 * it was made for, by id, and every other listing of the same role, by the
 * ledger's own employer-and-role key, as `checkDuplicate` sees through a
 * repost: a repost under a new id, or a second evaluation of the role, is the
 * same application to the employer. A mark names its role since 22 October
 * 2026 (final review C7/D4): before, it held its own id only, so while a pack
 * was being made for one evaluation of a role another evaluation of it could
 * be sent. A record naming no role (an older mark, or an unreadable one with
 * no evaluation) holds its own id only, since its key is nothing. A nameless
 * employer's role is held by its key like any other: the employer rule never
 * compares nameless employers, so this per-role hold is all that holds it. A
 * SEEK confirmation holds no role at all.
 *
 * Nothing he records ends it, here (final review C4, 22 October 2026,
 * reversing ruling 396). Until then an outcome (Archived, Withdrawn,
 * Rejected, Ghosted) on the listing or the pack's role ended the hold, and
 * because the autopilot read no other status, the role went back to it: a
 * pack he made, read and archived ("not this one") was sent under his name at
 * a nameless employer or a fortnight on. The autopilot now considers only a
 * role still at New Match (local-gates.ts's `status`, over the role's own
 * listing and the others dedupe grouped with it), so a status stops the role
 * on its own, and the hold no longer hands any listing of it back: "not this
 * one" is not "send a repost of it". The ledger ends it in effect: "I sent
 * it" writes the row every duplicate check reports first.
 *
 * Never by a closed ad (final review C3, 22 October 2026). The autopilot's own
 * sweep records "closed" for a SEEK page whose apply control did not render in
 * its settle, which a slow render looks like, and the next sweep can find the
 * control: a closure that ended the hold let the autopilot send a role he was
 * sending himself. A truly closed ad has no form to send to, so holding it
 * costs nothing; the hand-over list drops a closed row by its own reading.
 *
 * A run making one is named first, then this listing's own pack, then another
 * listing's, in the order `held` lists them.
 */
export function holdOn(listing: HeldListing, held: readonly HeldApplication[]): HeldApplication | null {
  const key = roleKey(listing.company, listing.title);
  const holds = held.filter((h) => h.state !== "mailbox" && (h.id === listing.id || (key !== null && roleKey(h.company, h.role ?? "") === key)));
  return holds.find((h) => h.state === "pending") ?? holds.find((h) => h.id === listing.id) ?? holds[0] ?? null;
}

/**
 * The first of a role's listings the person moved past New Match, with what
 * he recorded, or null when he moved none. `ids` is the role's own id first,
 * then the other listings dedupe grouped with it: a status on any of them is
 * his decision about the role (final review C4).
 */
export function movedListing(ids: readonly string[], statuses: ReadonlyMap<string, string>): { id: string; status: string } | null {
  for (const id of ids) {
    const status = statuses.get(id);
    if (status !== undefined) return { id, status };
  }
  return null;
}

/** A role the person moved past New Match, and what he recorded for it. */
export interface MovedRole {
  id: string;
  status: string;
}

/**
 * Whether the person moved this role under some other id: a repost, or a
 * second evaluation of it, outside the duplicate group dedupe made (final
 * review C-N wave D, 22 October 2026). `moved` is keyed by `roleKey`, the
 * ledger's employer-and-role key, which is how the hand-over list drops a
 * role he already moved (`same_role_moved`); queue.json groups are made per
 * run, so a repost found a week later is in none with the role he archived.
 * A listing whose employer or role normalises to nothing matches nothing.
 */
export function movedByRole(listing: { company: string; title: string }, moved: ReadonlyMap<string, MovedRole> | undefined): MovedRole | null {
  if (moved === undefined) return null;
  const key = roleKey(listing.company, listing.title);
  return key === null ? null : (moved.get(key) ?? null);
}

/**
 * Names an ad uses when it will not say who is hiring.
 *
 * Tested against the normalised key. Every anonymous advertiser shares these, so
 * comparing them would make one "Private Advertiser" application hold every other
 * role advertised that way for a fortnight, and the hold would read as the check
 * working.
 */
export const NAMELESS_EMPLOYER = /^(private advertiser|confidential|anonymous|private employer|undisclosed)$/i;

/**
 * Has this employer had an application of any role inside the cooldown?
 *
 * Employer-wide, where `checkDuplicate` is employer-and-role: a recruitment
 * agency advertises ten roles under one name and an application to each is, to
 * the person reading them, ten applications from the same candidate. Agencies
 * are included on purpose.
 *
 * It only ever stops an application. A window of 0 days is off. An empty or
 * nameless key is never compared, because it identifies nobody; the answer is
 * "no earlier application", and that is the safe direction only for a check that
 * can stop things, not one that causes them.
 *
 * The newest match inside the window is the one reported, from the ledger or
 * from `held`, except that a SEEK confirmation (`mailbox`) is named only when
 * nothing else matches: it may be the confirmation of the ledger's own entry.
 * A held application has no ledger entry, so `match` is absent for it and the
 * reason carries the date.
 *
 * A timestamp that does not parse counts as inside the window: an application
 * that cannot be dated cannot be shown to be old.
 *
 * `approaches` is the record of approaches (outreach.json), of which only a
 * speculative letter counts (9 November 2026): it is named after the ledger
 * and the held list and before a SEEK confirmation. MIRRORED in
 * server/src/employer-cooldown.ts, held by its drift test.
 */
export function checkEmployerCooldown(
  ledger: Ledger,
  company: string,
  days: number,
  now: Date,
  held: readonly HeldApplication[] = [],
  approaches: readonly CooldownApproach[] = [],
): DuplicateVerdict {
  if (!(days > 0)) return { duplicate: false };
  const key = companyKey(company);
  if (key === "" || NAMELESS_EMPLOYER.test(key)) return { duplicate: false };

  const cutoff = now.getTime() - days * 86_400_000;
  const inWindow = (iso: string): boolean => {
    const t = Date.parse(iso);
    return Number.isNaN(t) || t >= cutoff;
  };

  const policy = `the policy allows one application to an employer every ${days} days`;
  const sent = ledger.entries
    .filter((e) => e.company_key === key && inWindow(e.submitted_at))
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0];
  const newest = (entries: readonly HeldApplication[]): HeldApplication | undefined =>
    entries
      .filter((h) => companyKey(h.company) === key && inWindow(h.made_at))
      .sort((a, b) => b.made_at.localeCompare(a.made_at))[0];
  const waiting = newest(held.filter((h) => h.state !== "mailbox"));
  // SEEK confirms every application, the ones this system sent included, a
  // few minutes after the ledger records them. So a confirmation is named only
  // when nothing else in the window is: naming it ahead of the ledger entry it
  // confirms would describe a recorded application as a hand-sent one.
  const confirmed = newest(held.filter((h) => h.state === "mailbox"));

  if (waiting !== undefined && (sent === undefined || waiting.made_at > sent.submitted_at)) {
    return {
      duplicate: true,
      reason:
        waiting.state === "pending"
          ? `an application to ${waiting.company} is being made for you now, and ${policy}`
          : waiting.state === "unreadable"
            ? `an application pack for ${waiting.company} is on file and could not be read, so it cannot be dated, and ${policy}`
            : waiting.state === "unreadable-pending"
              ? `a record of an application being made for ${waiting.company} could not be read, so it cannot be dated, and ${policy}`
              : // Made, and nothing more: whether he has sent it, set it aside or
                // is still reading it is his status to record, not this sentence's.
                `an application to ${waiting.company} was made for you on ${waiting.made_at.slice(0, 10)}, and ${policy}`,
    };
  }
  if (sent !== undefined) {
    return {
      duplicate: true,
      match: sent,
      reason:
        `already applied to ${sent.company} — ${sent.title} on ${sent.submitted_at.slice(0, 10)} ` +
        `via ${sent.board}, and ${policy}`,
    };
  }
  // A speculative letter he sent the employer (W18 part 3, outreach.json) is
  // an approach to it, and counts as one. A note to a recruiter and a
  // follow-up are about an application already sent, which is counted above
  // already, so only kind `speculative` is read.
  const approached = approaches
    .filter((a) => a.kind === "speculative" && a.employer_key === key && inWindow(a.sent_on))
    .sort((a, b) => b.sent_on.localeCompare(a.sent_on))[0];
  if (approached !== undefined) {
    return { duplicate: true, reason: `a speculative letter went to ${company.trim()} on ${approached.sent_on}, and ${policy}` };
  }
  if (confirmed !== undefined) {
    return {
      duplicate: true,
      reason:
        `SEEK confirmed an application to ${confirmed.company}${confirmed.role === undefined ? "" : ` — ${confirmed.role}`} ` +
        `on ${confirmed.made_at.slice(0, 10)}, and ${policy}`,
    };
  }
  return { duplicate: false };
}

/**
 * The local calendar day an ISO timestamp falls on.
 *
 * Not `iso.slice(0, 10)`, and the difference is a whole day's worth of the cap.
 *
 * `submitted_at` is UTC. The daily run fires between 08:30 and 09:30 Sydney,
 * which is 22:30–23:30 UTC on the **previous** date. So every application this
 * system sends has a UTC date one day behind the local date it was sent on.
 * Counting today's applications by slicing that string therefore matched nothing
 * — the cap counted zero every morning and five a day was effectively
 * uncapped, bounded only by the form-read budget.
 *
 * Found because the dashboard reported "38 sent today" for a ledger whose
 * entries were all imported with a midnight-UTC stamp, while the pipeline read
 * the same ledger as zero. Two components disagreeing about what day it is was
 * the visible symptom of a cap that did not work.
 */
export function localDayOf(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const at = new Date(t);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** How many applications went out on a given local day, optionally per board. */
export function countOnDay(ledger: Ledger, day: string, board?: string): number {
  return ledger.entries.filter(
    (e) => localDayOf(e.submitted_at) === day && (board === undefined || e.board === board),
  ).length;
}

/** Build an entry from what a completed run knows. */
export function makeEntry(input: {
  company: string;
  title: string;
  board: string;
  job_id: string;
  board_job_id?: string;
  resume?: string;
  authorised_by: "operator" | "policy";
  submitted_at: string;
  imported_from?: string;
}): LedgerEntry {
  const withoutId = {
    company_key: companyKey(input.company),
    title_key: titleKey(input.title),
    company: input.company,
    title: input.title,
    board: input.board,
    job_id: input.job_id,
    board_job_id: input.board_job_id,
    submitted_at: input.submitted_at,
    resume: input.resume,
    authorised_by: input.authorised_by,
    imported_from: input.imported_from,
  };
  return { id: entryId(withoutId), ...withoutId };
}
