// The checks the autopilot makes on a role before anything touches an
// employer's website, as one list.
//
// They were inline in the send loop. They live here so the writer can choose
// the roles to prepare documents for by asking exactly what the loop asks: a
// role this list stops would never be sent, so research and writing spent on it
// would be spent on nothing.
//
// Every gate is a local file read already made by the caller, and each one only
// ever stops a role. The outcome names and reasons are the ones the loop has
// always recorded, word for word: run reports are read back weeks later, and
// `ai-score.ts` builds its work lists from the outcome names.
//
// What stays in the loop is what is not a fact about the ad and the record:
// the quarantine (this run's own state), the letter, the document rules and
// the review (what the writer exists to fix).

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MailboxApplication } from "../email-signals.js";
import { isSalesTitle } from "../role-families.js";
import type { RawAd } from "../types.js";
import { applicationInstructions, statedYearsRequired } from "../screening.js";
import type { Candidate, CandidateOutcome } from "./autopilot.js";
import type { RememberedRefusal } from "./honesty-memory.js";
import {
  checkDuplicate,
  checkEmployerCooldown,
  companyKey,
  holdOn,
  movedByRole,
  movedListing,
  type CooldownApproach,
  type HeldApplication,
  type Ledger,
  type MovedRole,
} from "./ledger.js";
import { checkMailboxDuplicate, heldByMailbox } from "./mailbox-duplicates.js";
import { isWhyThisRoleQuestion } from "./match.js";
import type { ProfilePolicy } from "./policy.js";

/** One recorded answer to "can this ad be applied to without leaving SEEK". */
export interface ApplyabilityVerdict {
  id: string;
  quick_apply: boolean | null;
  reason?: string;
  checked_at: string;
}

/**
 * What `applyability.ts` last found, keyed by job id.
 *
 * An absent or unreadable file yields an empty map, which means every role is
 * treated as unknown and read as before. That is the safe direction: this can
 * only ever remove a role from the queue, so failing to load it costs form
 * reads rather than applications.
 */
export async function loadApplyability(syncRoot: string): Promise<Map<string, ApplyabilityVerdict>> {
  try {
    const raw = await readFile(join(syncRoot, "applyability.json"), "utf8");
    const parsed = JSON.parse(raw) as { verdicts?: ApplyabilityVerdict[] };
    return new Map((parsed.verdicts ?? []).map((v) => [v.id, v]));
  } catch {
    return new Map();
  }
}

/**
 * How long ago the ad was last confirmed to exist.
 *
 * `scraped_at` is when the ad was **first** seen, not when it was last seen: the
 * scrapers skip an id they already hold, so the field never moves again. The
 * skip message downstream says "last seen N days ago" and was reading the wrong
 * date — an ad found on 5 August and still open today reported itself 25 days
 * stale and was dropped, having been confirmed open a few minutes earlier.
 *
 * `applyability.json` holds the real answer. It re-checks every SEEK ad in the
 * work list each run and records `checked_at` with a verdict, and only an ad
 * that served a live apply control gets `quick_apply: true`. So a fresh verdict
 * is direct evidence the role is still taking applications, which is the thing
 * the staleness guard is actually trying to establish.
 *
 * The guard itself is unchanged and still bounded: `dropClosedAds` opens each
 * page and drops anything with no apply control, and this only supplies a
 * better date to measure from. An ad with no verdict falls back to `scraped_at`,
 * which is the conservative answer rather than a hopeful one.
 */
export function adAgeDays(ad: RawAd, now: Date, lastSeen?: string): number {
  const confirmed = lastSeen === undefined ? NaN : Date.parse(lastSeen);
  const scraped = Date.parse(ad.scraped_at);
  const basis = Number.isFinite(confirmed) ? confirmed : scraped;
  if (!Number.isFinite(basis)) return 0;
  return Math.floor((now.getTime() - basis) / 86_400_000);
}

/** Everything the gates read, loaded once by the caller. */
export interface LocalGateContext {
  /** In the send loop, the ledger as it stands after this run's own sends. */
  ledger: Ledger;
  mailbox: MailboxApplication[];
  policy: ProfilePolicy;
  now: Date;
  /** The policy's blocklist, by `companyKey`. */
  blocked: ReadonlySet<string>;
  applyability: ReadonlyMap<string, ApplyabilityVerdict>;
  /** Whole years of paid work the answer bank records; see recordedCommercialYears. */
  commercialYears: number;
  remembered: ReadonlyMap<string, RememberedRefusal>;
  /** Null when the matching rules could not be read, which turns the memory off. */
  bankDigest: string | null;
  /**
   * Roles held for the person (apply/held.ts): a pack made for him to send
   * himself, one being made now, or either of those that will not read. Each
   * holds its own role (and a pack, every listing of the same role), and
   * counts against its employer. In the send loop, read again for every role.
   */
  held: readonly HeldApplication[];
  /**
   * What the person recorded for each role (New Match left out), from
   * `status-overrides.json`. A role any of whose listings he moved is never
   * sent (`status`); the hold names what he recorded for the pack's role. In
   * the send loop, read again just before a form is read.
   */
  statuses: ReadonlyMap<string, string>;
  /**
   * The same roles by the ledger's employer-and-role key (`movedRoleKeys`), so
   * a repost of a role he moved, under an id dedupe grouped with nothing, is
   * stopped as the hand-over list drops it. Absent means none are known.
   */
  movedRoles?: ReadonlyMap<string, MovedRole>;
  /**
   * Roles remembered as refused only for unanswered fields, whose "why do you
   * want this role" answer can be given now, by when it first could: the
   * later of the answer landing and the agreement that covers it. The gate
   * itself asks `refusedOnlyForMotivation`, with the role's employer, whether
   * that answer is what the refusal was missing.
   */
  motivationReady: ReadonlyMap<string, string>;
  /**
   * The approaches on record (outreach.json). Only a speculative letter
   * counts, against its employer, under the same cooldown as an application
   * (9 November 2026). Absent means none are on record.
   */
  approaches?: readonly CooldownApproach[];
}

/** What a gate records when it stops a role: the outcome row without the role's own fields. */
export type LocalSkip = Pick<CandidateOutcome, "outcome" | "reason" | "refusals" | "bank_digest" | "refused_at">;

export type LocalGate =
  | "pasted"
  | "status"
  | "blocklist"
  | "sales_title"
  | "external_apply"
  | "stale_ad"
  | "first_seen"
  | "duplicate"
  | "mailbox_duplicate"
  | "held_for_person"
  | "same_employer"
  | "years_gate"
  | "instructions"
  | "remembered_refusal";

/**
 * Every gate, in the order the send loop asks them. The first that stops a role
 * decides what it is recorded under, so the order is part of the record: a
 * repost reports as the duplicate it is before the employer cooldown sees it.
 */
export const LOCAL_GATES: readonly LocalGate[] = [
  "pasted",
  "status",
  "blocklist",
  "sales_title",
  "external_apply",
  "stale_ad",
  "first_seen",
  "duplicate",
  "mailbox_duplicate",
  "held_for_person",
  "same_employer",
  "years_gate",
  "instructions",
  "remembered_refusal",
];

/**
 * The same gates split where the send loop puts its own checks between them:
 * the quarantine after the blocklist, and the letter, the document rules and
 * the review before the remembered refusal. Joined, they are `LOCAL_GATES`.
 * The pasted check is the first of all and comes before the blocklist: a role
 * he pasted in is his whatever employer it is at. His status comes next: a
 * role he moved past New Match is his decision, whatever else is true of it.
 *
 * The remembered refusal stays last because the outcomes before it are work
 * lists: a role waiting for a letter, a rewrite or a review is found by those
 * names, and reporting it as refused instead would hide it from all three for
 * the week the memory lasts.
 */
export const GATES_BEFORE_QUARANTINE: readonly LocalGate[] = ["pasted", "status", "blocklist", "sales_title"];
export const GATES_BEFORE_DOCUMENTS: readonly LocalGate[] = [
  "external_apply",
  "stale_ad",
  "first_seen",
  "duplicate",
  "mailbox_duplicate",
  "held_for_person",
  "same_employer",
  "years_gate",
  "instructions",
];
export const GATES_AFTER_DOCUMENTS: readonly LocalGate[] = ["remembered_refusal"];

/**
 * The gates the closed-ad sweep asks so it does not load pages for roles the
 * loop will pass over. Not every gate: a link-out whose verdict is more than
 * twelve hours old and an ad over the years margin are loaded, and the sweep
 * records what it finds there (a closure, a hand-off to remember). Leaving them
 * out is how the sweep has always worked.
 */
export const SWEEP_GATES: readonly LocalGate[] = [
  "pasted",
  "status",
  "blocklist",
  "sales_title",
  "first_seen",
  "duplicate",
  "mailbox_duplicate",
  "held_for_person",
  "same_employer",
  "instructions",
  "remembered_refusal",
];

/**
 * A refusal made only by the role-years rule holds while the policy has the
 * rule on; turning it off reads those forms again at once, not a week later.
 */
function stillRefused(known: RememberedRefusal, policy: ProfilePolicy): boolean {
  return policy.skipRoleYearsUnderOne || !known.refusals.every((r) => r.code === "role_years_under_one");
}

/** Whether every refusal remembered for a role is a field left unanswered: the only kind a written answer could end. */
export function refusedOnlyForUnanswered(known: RememberedRefusal): boolean {
  return known.refusals.length > 0 && known.refusals.every((r) => r.code === "unresolved_field");
}

/**
 * Whether a remembered refusal was for a "why do you want this role" question
 * and nothing else: every refusal an unanswered field whose question
 * `isWhyThisRoleQuestion` accepts, for this role's employer. Those are the
 * refusals a written answer can end, and none other: a refusal with any other
 * question in it, or a question the allowlist does not accept ("Why do you
 * want to work in Australia?"), would be refused again whatever is written.
 */
export function refusedOnlyForMotivation(known: RememberedRefusal, employer: string): boolean {
  return refusedOnlyForUnanswered(known) && known.refusals.every((r) => isWhyThisRoleQuestion(r.question ?? "", employer));
}

/**
 * A refusal for the motivation question alone stops holding once an answer is
 * ready after it was made: written after it, or covered by an agreement given
 * after it. Re-reading the form then answers the question. It is self-limiting:
 * a form that still refuses is remembered again, after the answer, and holds.
 */
function answeredSince(known: RememberedRefusal, readyAt: string | undefined, employer: string): boolean {
  if (readyAt === undefined || !refusedOnlyForMotivation(known, employer)) return false;
  const ready = Date.parse(readyAt);
  const refused = Date.parse(known.at);
  return Number.isFinite(ready) && Number.isFinite(refused) && ready > refused;
}

/**
 * The hold on a role made for the person to send himself (apply/held.ts), or
 * null when nothing holds it. Keyed on the role's id, and for a pack or a mark
 * on the ledger's employer-and-role key too (`holdOn`), so it holds whatever
 * the employer is called and whatever the employer cooldown is, and a repost
 * or a second evaluation of the role as well. Nothing he records ends it and a
 * closed ad ends nothing: a status he records stops the role at `status`
 * first, and the hold keeps every other listing of the role, naming what he
 * recorded for the pack's.
 *
 * Exported so the send loop can ask it again of the list read from disk just
 * before a form is read and before anything is authorised.
 */
export function heldForPersonSkip(candidate: Candidate, held: readonly HeldApplication[], statuses: ReadonlyMap<string, string>): LocalSkip | null {
  const hold = holdOn({ id: candidate.id, company: candidate.company, title: candidate.title }, held);
  if (hold === null) return null;
  const elsewhere = hold.id === candidate.id ? "" : `, listed as ${hold.id},`;
  // What he recorded for this listing, or for the pack's: the reason says so
  // rather than that the application is still waiting.
  const marked = statuses.get(candidate.id) ?? statuses.get(hold.id);
  if (hold.state === "pending") {
    return {
      outcome: "skipped_held_for_person",
      reason: "an application for this role is being made for you now; it is yours to send, so the autopilot leaves it to you",
    };
  }
  if (hold.state === "unreadable-pending") {
    return {
      outcome: "skipped_held_for_person",
      reason: "a record of an application being made for this role could not be read; it holds the role until it reads again or is removed",
    };
  }
  if (hold.state === "unreadable") {
    return {
      outcome: "skipped_held_for_person",
      reason: `an application pack for this role${elsewhere} is on file and could not be read; it holds the role until it reads again or is removed`,
    };
  }
  if (marked !== undefined) {
    return {
      outcome: "skipped_held_for_person",
      reason:
        `an application for this role${elsewhere} was made for you on ${hold.made_at.slice(0, 10)}, and you marked it ${marked}; ` +
        "the autopilot leaves it to you",
    };
  }
  return {
    outcome: "skipped_held_for_person",
    reason:
      `an application for this role${elsewhere} was made for you on ${hold.made_at.slice(0, 10)} and is waiting for you to send it ` +
      'yourself; "I sent it" on the hand-over list records it',
  };
}

const GATES: Record<LocalGate, (candidate: Candidate, ctx: LocalGateContext) => LocalSkip | null> = {
  // A role he pasted in himself, to check and send himself. Read from the raw
  // ad's source and from nothing else: a pasted SEEK link is a Quick Apply
  // candidate by its host, which is exactly what must not decide it. Asked
  // first, because nothing else about the role is worth recording and nothing
  // else may touch it (the sweep loads no page, the writer prepares nothing).
  //
  // Nor a role whose duplicate group holds a listing he pasted (final review
  // C-N2, 22 October 2026): he chose to handle that role himself, and the
  // evaluation may sit on a scraped listing of it that dedupe grouped with his
  // paste. `readCandidates` records which one.
  pasted: (candidate) => {
    if (candidate.ad.source === "pasted") {
      return {
        outcome: "skipped_pasted",
        reason: "you pasted this ad in yourself, to check and send yourself; the autopilot never sends a pasted role, whatever its link says",
      };
    }
    if (candidate.pastedCopy !== undefined) {
      return {
        outcome: "skipped_pasted",
        reason: `you pasted another listing of this role in yourself (${candidate.pastedCopy}), to check and send yourself; the autopilot never sends a role you chose to handle`,
      };
    }
    return null;
  },

  // What he recorded for the role (final review C4, 22 October 2026,
  // reversing ruling 396): the autopilot considers only a role still at New
  // Match, on its own listing and on every other listing dedupe grouped with
  // it. A status is his decision -- archived, applied to by hand, rejected --
  // and reading none was the gap the pack hold exposed. Stop-only.
  status: (candidate, ctx) => {
    // By id first (the role's own listing, then the others dedupe grouped with
    // it), then by employer and role under any id.
    const moved = movedListing([candidate.id, ...(candidate.copyIds ?? [])], ctx.statuses) ?? movedByRole(candidate, ctx.movedRoles);
    if (moved === null) return null;
    const which = moved.id === candidate.id ? "this role" : `another listing of this role (${moved.id})`;
    return {
      outcome: "skipped_status",
      reason: `you marked ${which} ${moved.status}; the autopilot sends only a role still at New Match, so it leaves this one to you`,
    };
  },

  blocklist: (candidate, ctx) =>
    ctx.blocked.has(companyKey(candidate.company))
      ? { outcome: "skipped_blocklist", reason: "the policy blocklists this employer" }
      : null,

  // The title alone, the string the field gate reads, so a role cannot pass one
  // and fail the other on different words. Beside the blocklist because it is
  // the same kind of standing "never this": no page is loaded and nothing is
  // written for these roles.
  sales_title: (candidate, ctx) =>
    ctx.policy.skipSalesTitles && isSalesTitle(candidate.title)
      ? { outcome: "skipped_sales_title", reason: `the title names sales work ("${candidate.title}"), and the policy sends no sales roles` }
      : null,

  // Recognised from applyability.json before a browser opens the page. Only a
  // `false` verdict acts; see the outcome's own note in autopilot.ts.
  external_apply: (candidate, ctx) => {
    const verdict = ctx.applyability.get(candidate.id);
    if (verdict === undefined || verdict.quick_apply !== false) return null;
    return {
      outcome: "skipped_external_apply",
      reason: `${verdict.reason ?? "the apply button leaves SEEK"} ` + `(checked ${verdict.checked_at.slice(0, 10)})`,
    };
  },

  // Measured from the last time the ad was confirmed to exist, which is the
  // applyability verdict when there is one and the scrape date otherwise.
  stale_ad: (candidate, ctx) => {
    const verdict = ctx.applyability.get(candidate.id);
    const age = adAgeDays(candidate.ad, ctx.now, verdict?.quick_apply === true ? verdict.checked_at : undefined);
    if (!(ctx.policy.maxAdAgeDays > 0 && age > ctx.policy.maxAdAgeDays)) return null;
    return {
      outcome: "skipped_stale_ad",
      reason: `the ad was last confirmed ${age} days ago; a slot spent here is probably spent on a filled role`,
    };
  },

  // Days since the ad was first seen, whatever has confirmed it since: a role
  // can be open and still not worth a slot. `adAgeDays` with no confirmation
  // measures from `scraped_at`, which the scrapers never move. A date that will
  // not read measures 0 and stops nothing.
  first_seen: (candidate, ctx) => {
    const limit = ctx.policy.maxDaysSinceFirstSeen;
    const age = adAgeDays(candidate.ad, ctx.now);
    if (!(limit > 0 && age > limit)) return null;
    return {
      outcome: "skipped_old_ad",
      reason: `first seen ${String(age)} days ago, past the policy's ${String(limit)}; a slot goes further on a newer ad`,
    };
  },

  duplicate: (candidate, ctx) => {
    const duplicate = checkDuplicate(
      ctx.ledger,
      { company: candidate.company, title: candidate.title, board: candidate.board, board_job_id: candidate.boardJobId },
      ctx.policy.duplicateCooldownDays,
      ctx.now,
    );
    return duplicate.duplicate
      ? { outcome: "skipped_duplicate", reason: duplicate.reason ?? "already in the submission ledger" }
      : null;
  },

  // What SEEK confirmed by email, which sees applications the ledger cannot.
  mailbox_duplicate: (candidate, ctx) => {
    const confirmed = checkMailboxDuplicate(
      ctx.mailbox,
      { company: candidate.company, title: candidate.title, board_job_id: candidate.boardJobId },
      ctx.policy.duplicateCooldownDays,
      ctx.now,
    );
    return confirmed === null ? null : { outcome: "skipped_duplicate", reason: confirmed.reason };
  },

  // After the exact-role checks, so a role sent by hand reports as the
  // duplicate it is once "I sent it" has written the ledger; before the
  // employer rule, so the role's own pack is reported as the hold on it rather
  // than as a reason to hold back its employer.
  held_for_person: (candidate, ctx) => heldForPersonSkip(candidate, ctx.held, ctx.statuses),

  // The employer as a whole, after the exact-role checks so a repost still
  // reports as the duplicate it is. In the send loop `ctx.ledger` holds what
  // this run has already sent, so a second role at an agency is held behind
  // the first one sent a minute ago. Packs for the person count, and so do
  // applications SEEK confirmed by email that no ledger records: one sent by
  // hand starts the employer's fortnight as surely as one this system sent.
  same_employer: (candidate, ctx) => {
    const sameEmployer = checkEmployerCooldown(
      ctx.ledger,
      candidate.company,
      ctx.policy.employerCooldownDays,
      ctx.now,
      ctx.held.concat(heldByMailbox(ctx.mailbox)),
      ctx.approaches ?? [],
    );
    return sameEmployer.duplicate
      ? {
          outcome: "skipped_same_employer",
          reason: sameEmployer.reason ?? "this employer has already had an application inside the cooldown",
        }
      : null;
  },

  // The years gate, before the form is read rather than after. The same policy
  // field and the same refusal `checkPlanHonesty` applies once the form is
  // open, read here from the ad's own wording (screening.ts) because SEEK turns
  // that wording into a question it rejects on automatically -- 20 of the 24
  // rejections whose feedback listed the questions -- and reading the form
  // first cost 90-300 seconds to learn what the ad already said.
  years_gate: (candidate, ctx) => {
    const margin = ctx.policy.maxYearsGateBeyondRecord;
    const stated = statedYearsRequired(candidate.ad.body ?? "");
    if (!(margin > 0) || stated === null || !(stated.years - ctx.commercialYears > margin)) return null;
    const detail =
      `the ad asks for ${stated.years} years ("${stated.phrase}") against about ${ctx.commercialYears} ` +
      `on record, more than the ${margin}-year margin the policy allows. ` +
      "Not a dishonesty problem; a targeting one.";
    return { outcome: "skipped_honesty", reason: detail, refusals: [{ code: "years_gate_beyond_record", detail }] };
  },

  // An ad that sets its own test cannot be passed by a form fill. Lynxx asked
  // for a repository link in the letter field and the word "NetworkSim", and
  // rejected the application for not following the instructions.
  instructions: (candidate, ctx) => {
    if (!ctx.policy.holdAdsWithInstructions) return null;
    const instruction = applicationInstructions(candidate.ad.body ?? "");
    if (instruction === null) return null;
    return {
      outcome: "skipped_instructions",
      reason: `the ad sets an instruction this run cannot follow: "${instruction}". Apply to it by hand.`,
    };
  },

  // A form refused under the same answers and rules would be refused again,
  // and reading it costs a pause and one of the run's form reads.
  remembered_refusal: (candidate, ctx) => {
    const known = ctx.remembered.get(candidate.id);
    if (known === undefined || ctx.bankDigest === null || !stillRefused(known, ctx.policy)) return null;
    if (answeredSince(known, ctx.motivationReady.get(candidate.id), candidate.company)) return null;
    return {
      outcome: "skipped_honesty",
      reason: `form read on ${known.at.slice(0, 10)} and refused; nothing that answers questions has changed since. ${known.reason}`,
      refusals: known.refusals,
      bank_digest: ctx.bankDigest,
      refused_at: known.at,
    };
  },
};

/**
 * The first gate that stops this role, or null when none does.
 *
 * `gates` defaults to every gate in the loop's order, which is the question the
 * writer asks. The send loop asks the same gates in its three places, and the
 * closed-ad sweep asks `SWEEP_GATES`.
 */
export function localSkip(
  candidate: Candidate,
  ctx: LocalGateContext,
  gates: readonly LocalGate[] = LOCAL_GATES,
): LocalSkip | null {
  for (const gate of gates) {
    const skip = GATES[gate](candidate, ctx);
    if (skip !== null) return skip;
  }
  return null;
}
