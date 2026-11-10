// The standing instruction that replaces a person clicking Authorise.
//
// ## What this is, precisely
//
// `docs/auto-apply.md` argues that an authorisation must be durable, specific,
// and bound to the content it approved. None of that says a person has to be
// awake for it — it says the record has to be honest about who decided and about
// what. So a policy is written down once, hashed, and every application it
// authorises records the hash. "Why did this go out?" is answerable months later
// by reading the policy that was in force, and a policy edited afterwards cannot
// retroactively explain a decision it did not make.
//
// It is NOT a relaxation of the authorisation rules. The server still refuses an
// authorisation that leaves a question unaccounted for. The policy simply refuses
// to offer one in the first place unless the plan resolved completely, which is
// the strictest possible reading:
//
//   **If any question on the form has no answer, no policy sends it.**
//
// That is deliberately stronger than what a person is allowed to do through the
// dashboard, where they may supply a one-off answer or defer a field. A person
// typing an answer is a person making a claim; a policy doing it would be this
// system composing one, and there is no version of that which stays inside
// guardrail 1. Measured on nine real SEEK forms, eight resolved completely, so
// the strict rule costs about one role in nine and buys the whole argument.
//
// ## Everything else here is a filter, not a decision
//
// Score floor, daily cap, board list, employer blocklist, duplicate cooldown:
// each can only ever stop an application. There is no setting that causes one to
// be sent which would not otherwise have been.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../paths.js";
import {
  type ApplyConsent,
  coerceApplyConsent,
  mayAutoApply,
} from "./consent.js";

/** Inclusive [min, max] range, in whatever unit the field names. */
export interface Range {
  min: number;
  max: number;
}

export interface DelayPolicy {
  /**
   * Seconds to wait between one application and the next.
   *
   * Randomised inside the range rather than fixed. A fixed interval is a
   * signature: five applications at exactly 180-second spacing is a pattern no
   * person produces, and it is trivially detectable in a request log. The default
   * range is wide for the same reason a person's is — they get distracted.
   */
  betweenApplicationsSeconds: Range;
  /** Milliseconds between setting one field and the next, randomised. */
  betweenFieldsMs: Range;
  /** Milliseconds to pause after a screen loads before touching it, randomised. */
  afterScreenLoadMs: Range;
}

export interface ProfilePolicy {
  /**
   * Off by default. Nothing sends anything until this is deliberately true.
   *
   * **This is the decision, not the stored field.** It is false whenever the
   * file says `enabled: true` but `consent` is absent or withdrawn, so every
   * consumer that already reads `policy.enabled` is gated by consent without
   * having to know consent exists. That is on purpose: a separate
   * `mayAutoApply()` a caller had to remember to call is a caller that one day
   * does not, and the symptom would be an application nobody agreed to.
   *
   * `consentBlocked` below is what keeps that from being silent.
   */
  enabled: boolean;
  /**
   * What the person agreed to before any of this could be turned on.
   *
   * Absent means no. See `consent.ts` for why the record lives here rather
   * than on the account.
   */
  consent: ApplyConsent | null;
  /**
   * True when the file asked for `enabled` and consent is what refused it.
   *
   * Without this the two off states are indistinguishable, and "turned off" and
   * "turned on but not consented to" need completely different things from the
   * person reading the run log. Every absence check in this repository that
   * went wrong went wrong by being satisfied quietly.
   */
  consentBlocked: boolean;
  /**
   * Boards a policy may authorise on.
   *
   * A list rather than a boolean because the roadmap adds boards one at a time,
   * and a driver that works on SEEK says nothing about whether one works on a
   * Greenhouse form. A board absent from this list is never auto-authorised even
   * when a driver for it exists.
   *
   * ## Why the default is `["seek"]` and was `[]`
   *
   * The rule above is about a board gaining a driver later. It was never meant
   * to be the thing that stops a first application, and as an empty default that
   * is exactly what it became: the first two profiles carried `["seek"]` because
   * somebody edited the file by hand, and every profile created since — every
   * account made through the registration page — carried none. The dashboard
   * sends no `boards` patch and prints only "Boards: none" beside the Save
   * button, so there was no way to set it from the web at all.
   *
   * The result was a gate nobody could see and nobody could open: a person could
   * read the consent paragraph, agree to it, type the phrase, connect SEEK from
   * the desktop app, and get `the policy does not list "seek" as an authorised
   * board. Nothing was considered.` — indistinguishable, on their board, from a
   * fortnight with nothing worth applying for.
   *
   * So the default is the set of boards a driver exists for today, which is
   * SEEK and only SEEK. The rule survives intact where it does work: a board
   * with no driver is still refused by `writePolicySettings`, a future driver
   * still has to be added to `KNOWN_BOARDS` and chosen deliberately, and the
   * list is now editable from the settings page so somebody can narrow it.
   * Nothing here causes an application: `enabled` is still false until a person
   * types a phrase, and consent is still required before that.
   */
  boards: string[];
  /** Applications per local day, across all boards. */
  dailyCap: number;
  /**
   * How many application forms a single run may read before giving up.
   *
   * This is a separate cap from `dailyCap` and it is the more important of the
   * two in practice. A role that is skipped for a local reason — duplicate,
   * stale, blocklisted — costs nothing. A role that is skipped because its form
   * turned out to have an unanswerable question costs a full walk through
   * somebody's apply wizard, and that skip does not consume a daily slot.
   *
   * Without this, a profile with five hundred roles above the score floor and a
   * cap of five will keep reading forms until it finds five it can complete —
   * potentially hundreds of them, for hours, against one site. That is a far
   * larger footprint than the five applications it was asked to send, and it was
   * found by running exactly that.
   */
  maxFormReadsPerRun: number;
  /** Per-board cap, where a board needs a tighter one than the daily total. */
  perBoardDailyCap: Record<string, number>;
  /**
   * Minimum fitness score.
   *
   * Higher than the tailoring threshold on purpose. 60 is "worth writing a resume
   * for"; this is "worth spending one of five daily slots on, unread by anyone".
   */
  minScore: number;
  /**
   * The score a role must reach when it is NOT early-career. Null means the
   * same as `minScore`.
   *
   * Added 29 September 2026. Over 3,399 model-scored ads, danny's graduate and
   * junior roles had a median of 57-67 and every other level 25-40, and every
   * application that got past a first screen was early-career; yet 81 of his
   * first 100 applications were not. This is how a profile aims at the roles
   * it wins without stopping the ones that clear a higher bar.
   *
   * It can only raise the bar: the effective floor for such a role is
   * `max(minScore, minScoreOtherLevels)`, so no value here lets a role through
   * that `minScore` would stop. "Early-career" is `classifyRole` in
   * `role-families.ts`: a graduate, junior, intern, trainee or cadet title, or
   * an ad whose body names a graduate programme.
   */
  minScoreOtherLevels: number | null;
  /**
   * Consider early-career roles before every other level, then ads placed by
   * a recruitment agency, then by score.
   *
   * Ordering only, and it matters because two budgets bind before the list
   * runs out: `maxFormReadsPerRun` and the closed-ad sweep limit. Without it the
   * highest-scoring mid-level role spends a form read ahead of a graduate role
   * scored two points lower.
   *
   * Agencies' ads come second since 8 October 2026: three of the nine
   * applications that had got past a first screen by then were agencies' ads
   * (`recruiterPosted` in role-families.ts), and the two recruiters who phoned
   * were reached through ads. A recruiter's first screen is a client brief,
   * and an agency that passes an application once has other roles to offer.
   */
  preferEarlyCareer: boolean;
  /**
   * Skip roles in another discipline whose degree the person lacks (autopilot's
   * otherDiscipline). Stops applications only; off unless set.
   */
  skipOtherDisciplines: boolean;
  /**
   * Skip roles whose title names sales work (`isSalesTitle` in role-families.ts):
   * selling, business development, account management, telesales. Danny, 3
   * November 2026: "apply to everything that isn't sales". The `client` family
   * holds sales and customer service together, so a family choice cannot say
   * this; the title can. Work beside a sales team ("Sales Operations
   * Coordinator") and shop-floor "Sales Assistant" titles are not stopped.
   *
   * A local gate (`sales_title`), so prepare stops writing for these roles too
   * and the run names each one. Stops applications only; off unless set.
   */
  skipSalesTitles: boolean;
  /**
   * Send only roles in these role families (`role-families.ts`: software, data,
   * insurance, finance, client, operations). Empty sends every family. A title
   * the classifier places in no family is judged by its search track instead,
   * and sent only when that track is in `onlyTracks` and the title names no
   * shop-floor, warehouse or hospitality job. Added 13 October 2026, when
   * Danny chose actuarial, computer-science, data and finance roles only over
   * sending every entry-level role; `client` (sales, business development,
   * client and customer service, broking, recruitment) on 16 October, after
   * three of his nine positive replies came from such roles. Stops
   * applications only; empty unless set.
   */
  onlyFamilies: string[];
  /** The search tracks (`search.json`) that count when a title has no family. See `onlyFamilies`. */
  onlyTracks: string[];
  /**
   * Hold an ad that sets its own application test instead of sending to it.
   *
   * Added 1 October 2026. Lynxx's ad asked for a code repository link in the
   * cover-letter field and the word "NetworkSim", said applications without
   * them would not be reviewed, and rejected the autopilot's application for
   * "not following the application instructions". `applicationInstructions` in
   * screening.ts reads those tests from the ad. Stops applications only; off
   * unless set, and the role stays on the board for a person to apply to.
   */
  holdAdsWithInstructions: boolean;
  /**
   * Skip a role that is not early-career when its form asks how many years the
   * person has worked in the role, a kind of role or an industry, and the
   * record answers under one year (`assertRoleYearsMet` in honesty.ts).
   *
   * Added 16 October 2026. SEEK lets an employer reject on that answer
   * automatically, and of 46 such applications 1 progressed, a pick packer
   * outside the fields now sent; 13 were rejected by notices naming the
   * question. Decided on the form read, so a form is still read; the answer is
   * never changed to pass. Stops applications only; off unless set.
   */
  skipRoleYearsUnderOne: boolean;
  /**
   * Send only a role whose current resume and letter carry a recorded review
   * (`apply/document-review.ts`, written by `npm run review-docs`). Added 7
   * October 2026 at Danny's request that every application be checked before
   * it goes. A document rewritten after its review is unreviewed again. Stops
   * applications only; off unless set.
   */
  requireReview: boolean;
  /**
   * Which scorers produce a score this policy will act on.
   *
   * `minScore` alone is not a judgement about fitness, because two scorers share
   * its scale and do not share its meaning. `score.ts` measures keyword coverage
   * and title seniority; the skill reads the ad. On 12 August 2026 all 64 of
   * danny's SEEK ads sitting at 70+ from `score.ts` were re-scored with the
   * skill and **11 survived**, a median drop of about 40 points. The ads that
   * fell were not marginal: an identified position open only to Aboriginal and
   * Torres Strait Islander applicants, a role needing an active NV1 clearance,
   * one requiring working Mandarin, and a graduate program requiring penultimate
   * year enrolment against a candidate who finished his degrees in December 2025.
   *
   * A deterministic score cannot see any of those, because every technical word
   * in the ad still matched. Sending an application off one is not a near miss,
   * it is an application to a role the operator is categorically ineligible for,
   * over his name, to an employer who can see it.
   *
   * ## What it defaults to, and why that changed
   *
   * It was `["skill"]`, which was the right list while the skill was the only
   * instrument that read an ad. The measurement above is about `score.ts` — a
   * keyword matcher — and every word of it still holds against `score.ts`.
   *
   * It is not an argument about a model. `ai-score.ts` reads the same ad against
   * the same USER.md and answers the same question the skill answers; it does it
   * through a provider key or the local router instead of through somebody's
   * Claude Code session. Keeping the list at `["skill"]` after that existed
   * would have meant an install with a paid API key scoring its whole board
   * correctly and applying to none of it, with the run reporting "0 sent" over a
   * full board — the exact shape this repository is written against, and the one
   * the boards-list default was silently producing at the same time.
   *
   * So the default is every instrument that reads the advertisement:
   * `["skill", "api-key", "local-router", "claude-cli"]`. `deterministic-lexical`
   * and `deterministic-semantic` are still absent, deliberately, and the
   * 64-to-11 measurement is why.
   *
   * `claude-cli` joined it on 23 October 2026: Danny's Claude subscription,
   * through the CLI (ai/claude-cli.ts), reading the same ad against the same
   * USER.md. It is a model's judgement, as the skill's is. Only the default
   * changed: a list somebody wrote in the policy file is kept as written, since
   * adding a family to it would loosen a stop they chose, and every field here
   * may only ever stop an application.
   *
   * Matching is by instrument FAMILY — see `scorerAccepted` in autopilot.ts. The
   * record says `api-key:gpt-4o-mini`, because CLAUDE.md is right that the exact
   * producer must be recoverable afterwards; the policy says `api-key`, because
   * a policy naming an exact model version would stop every application on the
   * day the provider bumps it.
   *
   * **A run that drops candidates on this says so and names the count**, because
   * a policy that silently matches nothing is indistinguishable from a quiet job
   * market, which is the failure the `modelAccess` default in
   * `config/seeker.json` is written up to avoid.
   *
   * An empty array disables the check entirely, which is a deliberate act rather
   * than a default.
   */
  requireScoredBy: string[];
  /** Days before the same employer and role may be applied to again. */
  duplicateCooldownDays: number;
  /**
   * Days after an application to an employer before another role there may be
   * applied to.
   *
   * `duplicateCooldownDays` is employer-and-role. This is the employer alone,
   * and it exists for agencies: one recruiter advertising ten roles was applied
   * to ten times in a row, which to the person reading them is one candidate
   * mass-applying. Read from the ledger, which includes a send earlier in the
   * same run, and from applications made for the person to send by hand.
   *
   * Stop-only like every field here. 0 turns it off. A name that identifies
   * nobody ("Private Advertiser", "Confidential") is never compared, so it can
   * never hold a second ad.
   */
  employerCooldownDays: number;
  /**
   * How old an ad may be, since it was last confirmed to exist, before a slot is
   * not worth spending on it.
   *
   * A field rather than the literal `21` it was, so it sits beside every other
   * thing that can stop an application and can be seen and changed where they
   * are. It was the only filter in the run hard-coded into the comparison, which
   * made it the only one nobody could find.
   *
   * Measured from the applyability verdict where there is one and the scrape
   * date otherwise -- see `adAgeDays`. Zero turns the check off.
   */
  maxAdAgeDays: number;
  /**
   * How many days after an ad was first seen it may still take a slot.
   *
   * A different question from `maxAdAgeDays`, which asks whether the ad is still
   * open and measures from the last confirmation, so a live Quick Apply ad never
   * ages there: sends since 18 October 2026 ran to 21 days after first seen. This
   * asks whether it is worth a slot. Sends 0 to 1 days after first seen took 8 of
   * the 9 interviews on record, and the break in the data is at two days. Measured
   * from `scraped_at` alone, because no board records a posting date. A strong hint
   * rather than proof: it is confounded with month and channel, and a new search
   * track's first sweep stamps old ads as new.
   *
   * Stop-only, and prepare's chooser asks the same gate, so it stops spending on
   * these roles too. 0, or absent, turns it off.
   */
  maxDaysSinceFirstSeen: number;
  /**
   * Employers a policy must never apply to.
   *
   * Matched on the normalised company key, so "Acme Pty Ltd" and "ACME" are one
   * entry. For agencies the operator has decided not to deal with, and for any
   * employer where an application is already in progress by another route.
   */
  employerBlocklist: string[];
  /**
   * Refuse a role whose ad gates on more commercial experience than the profile
   * records. 0 disables the check.
   *
   * Not an honesty rule — answering "under one year" to such an ad is perfectly
   * honest. It is a targeting rule, and it exists because the daily cap is five:
   * a slot spent on a role requiring five years commercial is a slot not spent on
   * one that fits.
   *
   * Since 1 October 2026 it is applied twice: before the form is read, against
   * the smallest experience requirement the ad states in any words
   * (`statedYearsRequired` in screening.ts), and after, as before. The first is
   * the one that matters. HowToo's ad said "3+ years' experience" with no
   * "commercial" beside it, so the old check never fired, and SEEK rejected the
   * application three times on "How many years' experience do you have as a
   * Full Stack Software Engineer?". Across danny's applications, none of the 15
   * to ads stating three years or more got past a first screen; a two-year ad
   * (Terra AI) got an interview. So with nothing recorded, a margin of 2 holds
   * three-year ads and still sends two-year ones.
   */
  maxYearsGateBeyondRecord: number;
  /**
   * What to do when a form offers no honest option. See honesty.ts.
   *
   * `skip` is the default and should stay there. The alternative encodes a real
   * instruction the operator gave on 7 August 2026 — pick the lower option and
   * state the true position in free text — but unattended it depends on a free
   * text field existing on that same form to state it in, and a run that picks
   * the lower option without stating anything has made a claim nobody checked.
   */
  forcedChoice: "skip" | "lowest-with-recorded-explanation";
  delay: DelayPolicy;
}

export interface AutoApplyPolicy {
  version: 1;
  profiles: Record<string, ProfilePolicy>;
}

const DEFAULT_DELAY: DelayPolicy = {
  betweenApplicationsSeconds: { min: 240, max: 1500 },
  betweenFieldsMs: { min: 350, max: 1600 },
  afterScreenLoadMs: { min: 900, max: 3200 },
};

const DEFAULT_PROFILE: ProfilePolicy = {
  enabled: false,
  consent: null,
  consentBlocked: false,
  boards: ["seek"],
  dailyCap: 5,
  maxFormReadsPerRun: 15,
  perBoardDailyCap: {},
  minScore: 70,
  minScoreOtherLevels: null,
  preferEarlyCareer: false,
  skipOtherDisciplines: false,
  skipSalesTitles: false,
  onlyFamilies: [],
  onlyTracks: [],
  holdAdsWithInstructions: false,
  skipRoleYearsUnderOne: false,
  requireReview: false,
  requireScoredBy: ["skill", "api-key", "local-router", "claude-cli"],
  duplicateCooldownDays: 180,
  employerCooldownDays: 14,
  maxAdAgeDays: 21,
  maxDaysSinceFirstSeen: 0,
  employerBlocklist: [],
  maxYearsGateBeyondRecord: 3,
  forcedChoice: "skip",
  delay: DEFAULT_DELAY,
};

function num(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min || value > max) return fallback;
  return value;
}

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out = value.filter((v): v is string => typeof v === "string").map((v) => v.trim());
  return out.filter((v) => v !== "");
}

function coerceRange(value: unknown, fallback: Range): Range {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  const min = num(record.min, fallback.min, 0, 86_400_000);
  const max = num(record.max, fallback.max, 0, 86_400_000);
  // A reversed range would make the randomiser return NaN and every delay would
  // silently become zero, which is the one failure this whole section exists to
  // prevent. Swap rather than reject.
  return min <= max ? { min, max } : { min: max, max: min };
}

function coerceDelay(value: unknown): DelayPolicy {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULT_DELAY;
  const record = value as Record<string, unknown>;
  return {
    betweenApplicationsSeconds: coerceRange(
      record.betweenApplicationsSeconds,
      DEFAULT_DELAY.betweenApplicationsSeconds,
    ),
    betweenFieldsMs: coerceRange(record.betweenFieldsMs, DEFAULT_DELAY.betweenFieldsMs),
    afterScreenLoadMs: coerceRange(record.afterScreenLoadMs, DEFAULT_DELAY.afterScreenLoadMs),
  };
}

export function coerceProfile(value: unknown): ProfilePolicy {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULT_PROFILE;
  const record = value as Record<string, unknown>;

  const perBoard: Record<string, number> = {};
  if (typeof record.perBoardDailyCap === "object" && record.perBoardDailyCap !== null) {
    for (const [board, cap] of Object.entries(record.perBoardDailyCap as Record<string, unknown>)) {
      perBoard[board] = num(cap, 0, 0, 100);
    }
  }

  // Two separate questions, and collapsing them is what this guards against:
  // whether the file asks for automatic applying, and whether the person ever
  // agreed to it. Only the conjunction sends anything.
  const consent = coerceApplyConsent(record.consent);
  const wanted = record.enabled === true;
  const permitted = mayAutoApply(consent);

  return {
    // Anything other than an explicit `true` is off. A typo in this file must
    // fail closed: the cost of a policy that silently did not run is a quiet
    // morning, and the cost of one that silently did is an application nobody
    // approved.
    //
    // And consent is the other half of it. A policy file edited by hand, or
    // restored from a backup taken before consent existed, says `enabled: true`
    // with no record that anybody agreed -- which is exactly the case that must
    // not send.
    enabled: wanted && permitted,
    consent,
    consentBlocked: wanted && !permitted,
    boards: (() => {
      const b = strings(record.boards);
      return b && b.length > 0 ? b : DEFAULT_PROFILE.boards;
    })(),
    dailyCap: num(record.dailyCap, DEFAULT_PROFILE.dailyCap, 0, 100),
    maxFormReadsPerRun: num(
      record.maxFormReadsPerRun,
      DEFAULT_PROFILE.maxFormReadsPerRun,
      1,
      200,
    ),
    perBoardDailyCap: perBoard,
    minScore: num(record.minScore, DEFAULT_PROFILE.minScore, 0, 100),
    // Anything but a number in range reads as "no separate bar", which is the
    // value that was true before the field existed.
    minScoreOtherLevels:
      typeof record.minScoreOtherLevels === "number" &&
      Number.isFinite(record.minScoreOtherLevels) &&
      record.minScoreOtherLevels >= 0 &&
      record.minScoreOtherLevels <= 100
        ? record.minScoreOtherLevels
        : null,
    preferEarlyCareer: record.preferEarlyCareer === true,
    skipOtherDisciplines: record.skipOtherDisciplines === true,
    skipSalesTitles: record.skipSalesTitles === true,
    onlyFamilies: strings(record.onlyFamilies) ?? [],
    onlyTracks: strings(record.onlyTracks) ?? [],
    holdAdsWithInstructions: record.holdAdsWithInstructions === true,
    skipRoleYearsUnderOne: record.skipRoleYearsUnderOne === true,
    requireReview: record.requireReview === true,
    // `strings` returns null for anything that is not an array and [] for an
    // explicit empty one, so the two stay distinguishable: absent takes the
    // default, explicitly empty turns the check off.
    requireScoredBy: strings(record.requireScoredBy) ?? DEFAULT_PROFILE.requireScoredBy,
    duplicateCooldownDays: num(
      record.duplicateCooldownDays,
      DEFAULT_PROFILE.duplicateCooldownDays,
      0,
      3650,
    ),
    employerCooldownDays: num(
      record.employerCooldownDays,
      DEFAULT_PROFILE.employerCooldownDays,
      0,
      3650,
    ),
    maxAdAgeDays: num(record.maxAdAgeDays, DEFAULT_PROFILE.maxAdAgeDays, 0, 3650),
    maxDaysSinceFirstSeen: num(record.maxDaysSinceFirstSeen, DEFAULT_PROFILE.maxDaysSinceFirstSeen, 0, 3650),
    employerBlocklist: strings(record.employerBlocklist) ?? [],
    maxYearsGateBeyondRecord: num(
      record.maxYearsGateBeyondRecord,
      DEFAULT_PROFILE.maxYearsGateBeyondRecord,
      0,
      50,
    ),
    forcedChoice:
      record.forcedChoice === "lowest-with-recorded-explanation"
        ? "lowest-with-recorded-explanation"
        : "skip",
    delay: coerceDelay(record.delay),
  };
}

export interface LoadedPolicy {
  policy: ProfilePolicy;
  /**
   * Hash of the profile's policy as it was read.
   *
   * Recorded on every authorisation the policy grants. An application sent last
   * month is explained by the policy that was in force last month, and this is
   * what makes that recoverable after the file has been edited twice since.
   */
  hash: string;
  /** Where it was read from, for the run log. */
  path: string;
  /** True when no file existed and the (disabled) defaults are in force. */
  usedDefaults: boolean;
}

export function policyPath(): string {
  return join(ROOT, "config", "auto-apply-policy.json");
}

/**
 * Where a role's field sits in the policy's own order of `onlyFamilies`.
 *
 * The first family listed is read first by the autopilot and reviewed first by
 * the reviewer, so a run that stops at its time budget has spent it on the
 * fields that matter most to this profile. A family not listed, or a title in
 * none, ranks after every listed one; with no list every role ranks the same.
 * Order only: membership is still `inChosenFields`, and nothing here admits a
 * role the list leaves out. Added 15 October 2026, when Danny asked for finance
 * and actuarial roles ahead of software.
 */
export function fieldRank(family: string | null, onlyFamilies: readonly string[]): number {
  const i = family === null ? -1 : onlyFamilies.indexOf(family);
  return i === -1 ? onlyFamilies.length : i;
}

/**
 * The local calendar day an ad was first seen (`scraped_at`), or "" when
 * unknown, which sorts last.
 *
 * Within a field rank, roles are read and reviewed newest day first and by
 * score only within a day. Added 16 October 2026: eight of the nine
 * applications that progressed were sent within two days of the ad first
 * being seen, and none of the 47 sent later did. A day rather than the
 * timestamp, because ads from one sweep differ by seconds and score would
 * otherwise never be read.
 */
export function firstSeenDay(scrapedAt: string | undefined): string {
  const t = Date.parse(scrapedAt ?? "");
  if (!Number.isFinite(t)) return "";
  return new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export async function loadPolicy(slug: string): Promise<LoadedPolicy> {
  const path = policyPath();
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return { policy: DEFAULT_PROFILE, hash: "no-policy", path, usedDefaults: true };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { policy: DEFAULT_PROFILE, hash: "no-policy", path, usedDefaults: true };
  }
  const profiles = (raw as Record<string, unknown>).profiles;
  const entry =
    typeof profiles === "object" && profiles !== null
      ? (profiles as Record<string, unknown>)[slug]
      : undefined;
  if (entry === undefined) {
    return { policy: DEFAULT_PROFILE, hash: "no-policy", path, usedDefaults: true };
  }

  const policy = coerceProfile(entry);
  // Hash the coerced policy, not the file text. Reformatting the JSON must not
  // move the hash, and a field this loader ignores must not either — what is
  // recorded should be what actually governed the decision.
  const hash = createHash("sha256").update(JSON.stringify(policy)).digest("hex").slice(0, 16);
  return { policy, hash, path, usedDefaults: false };
}

/**
 * A whole number in [min, max], drawn uniformly.
 *
 * `Math.random` is right here and a seeded generator would be wrong: the point
 * is that two runs on two nights do not share a timing pattern, and a seed that
 * made the schedule reproducible would defeat exactly the property being bought.
 */
export function jitter(range: Range): number {
  return Math.floor(range.min + Math.random() * (range.max - range.min + 1));
}

/** Sleep for a randomised number of MILLISECONDS inside the range. */
export async function pause(range: Range): Promise<number> {
  const ms = jitter(range);
  await new Promise((done) => setTimeout(done, ms));
  return ms;
}

/**
 * Sleep for a randomised number of SECONDS inside the range. Returns the seconds.
 *
 * A separate function rather than a multiplier at the call site, because the one
 * range in this file measured in seconds was briefly passed to the millisecond
 * version — which turned a four-to-twenty-five minute gap between applications
 * into a quarter of a second, silently, while still looking paced in the code.
 */
export async function pauseSeconds(range: Range): Promise<number> {
  const seconds = jitter(range);
  await new Promise((done) => setTimeout(done, seconds * 1000));
  return seconds;
}
