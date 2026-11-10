// The checks that decide whether an unattended run may speak for the operator.
//
// `docs/browser-automation.md` records two roles that were prepared and then not
// sent, and both decisions were made by a person reading the form:
//
//   - **Kablamo** asked "Are you currently working as a mid or senior level
//     Engineer?" and offered only *Mid level* and *Senior level*. With three
//     months of professional experience either answer is a false seniority claim.
//   - **Performid** required hands-on experience with all of Django, Gatsby,
//     BigQuery and GCP, none of which appear in the Source of Truth.
//
// Unattended, nobody reads the form. So this is where those two judgements stop
// being judgement.
//
// ## Most of the first one is already structural, and that is worth saying
//
// `match.ts` has no rule for a seniority question, so "are you currently working
// as a mid or senior level Engineer?" resolves to `no_matching_answer`, which
// leaves the field unresolved, and `policy.ts` refuses to authorise any plan with
// an unresolved field. The Kablamo case therefore cannot reach a driver today
// without someone deliberately answering it.
//
// `assertAnswerable` is that argument made explicit rather than left implicit in
// two other files. If a future match rule ever does answer a seniority question,
// this is the check that still catches it, and a check that duplicates a
// guarantee is the correct amount of belt for a claim made to an employer under
// somebody's name.

import type { ApplyPlan, PlannedField } from "./types.js";

export interface HonestyRefusal {
  /** Short machine-readable reason, for the run record and the morning report. */
  code:
    | "empty_plan"
    | "unresolved_field"
    | "seniority_overstatement"
    | "years_gate_beyond_record"
    | "role_years_under_one"
    | "forced_choice";
  /** What a person reading the report needs to understand the refusal. */
  detail: string;
  /** The question that caused it, where one did. */
  question?: string;
  /**
   * The form's choices, when a recorded answer matched none of them. The run
   * record kept no choices until 22 October 2026, so a refused notice-period
   * list could not be fixed without reading the form again.
   */
  options?: string[];
  /**
   * On an `unresolved_field` refusal only: the bank key the matcher chose for
   * the question (null when no rule matched one) and why the field has no
   * value, both copied from the plan field. Added 9 November 2026 so the To do
   * page can tell a fact the record has not established from a question no
   * rule covers, from the run record alone (`server/src/awaiting-answers.ts`).
   * Absent on refusals recorded before then, which the list reads as no rule.
   */
  answer_key?: PlannedField["answer_key"];
  blocked_by?: PlannedField["blocked_by"];
}

/** Answerable means the plan is expected to fill it. Attachments are not. */
function isAnswerable(field: PlannedField): boolean {
  return field.input_type !== "attachment" && field.input_type !== "hidden";
}

/**
 * Every answerable question must have a value. No exceptions, and no supplying.
 *
 * The dashboard lets a person resolve a gap by typing a one-off answer or
 * deferring it. A policy may do neither: typing one would be this system
 * composing a claim, and deferring one means handing over to somebody who is
 * asleep. So the only plan a policy can act on is one that needed nothing.
 */
export function assertAnswerable(plan: ApplyPlan): HonestyRefusal[] {
  const refusals: HonestyRefusal[] = [];

  // A plan with nothing on it passes every check below by having nothing to
  // fail, and that is not a form that filled perfectly — it is a form that was
  // not read.
  //
  // Found live: an ad that had closed since it was scraped. SEEK redirects
  // `/job/<id>/apply` to the job page, which says "This job is no longer
  // advertised" and carries no form. The read returned one screen and zero
  // fields, the plan built from it had zero fields, and the autopilot recorded
  // it as ready to send. `plan.ts` now refuses to build that plan at all; this
  // is the second line, because a vacuous pass is the one failure shape where
  // every downstream check agrees with it.
  // What makes a plan vacuous is that **nothing was read**, not that nothing was
  // asked. Those are different states and this check could not tell them apart:
  // it tested only for answerable fields, so every SEEK ad with no screening
  // questions — a large share of them — was refused as an unread form. Five of
  // six eligible candidates were rejected this way on 17 August 2026.
  //
  // The document chooser is the discriminator, for the reason `plan.ts` gives at
  // the matching guard: every Quick Apply wizard serves one, and a closed or
  // external ad serves nothing at all. It is an attachment field, so it is
  // deliberately not "answerable" — that is exactly why it is trustworthy
  // evidence here rather than something the matcher could have invented.
  //
  // This stays a hard refusal when the plan is empty of everything, because that
  // is still the shape where every downstream check agrees with a vacuous pass.
  const answerable = plan.fields.filter(isAnswerable);
  const documents = plan.fields.filter((f) => f.input_type === "attachment");
  if (answerable.length === 0 && documents.length === 0) {
    return [
      {
        code: "empty_plan",
        detail:
          "the plan has no fields at all, not even a document chooser. That is a form that was " +
          "not read — most often an ad that has closed since it was scraped — not a form with " +
          "nothing to fill in.",
      },
    ];
  }

  for (const field of plan.fields) {
    if (!isAnswerable(field)) continue;
    if (field.value !== undefined && field.value !== "") continue;
    refusals.push({
      code: "unresolved_field",
      question: field.question,
      detail:
        field.blocked_by === "operator_only"
          ? "only you can answer this one"
          : field.blocked_by === "no_matching_option"
            ? "there is a recorded answer but none of the form's choices carry it"
            : field.blocked_by === "answer_unanswered"
              ? "the profile has not established this fact"
              : field.blocked_by === "answer_withheld"
                ? "USER.md deliberately withholds this; type it into the dashboard"
                : "no rule covers this question",
      ...(field.blocked_by === "no_matching_option" && (field.options ?? []).length > 0 ? { options: field.options } : {}),
      answer_key: field.answer_key,
      ...(field.blocked_by === undefined ? {} : { blocked_by: field.blocked_by }),
    });
  }
  return refusals;
}

/**
 * Seniority words that, selected as an answer, assert a level the record does
 * not support.
 *
 * Matched against the VALUE the plan intends to submit, never against the
 * question. An ad titled "Senior Engineer" is not a claim; answering "Senior
 * level" to "what level are you?" is.
 *
 * Junior, graduate, entry and intern are absent on purpose: those are answers
 * the record does support, and a list that blocked them would refuse exactly the
 * roles this system exists to find.
 */
const SENIORITY_CLAIM =
  /^(mid|mid[- ]level|intermediate|senior|snr|lead|principal|staff|head|manager|director|architect)\b|\b(mid|senior|lead|principal|staff)[- ]level\b/i;

/**
 * Would submitting this plan assert a seniority the profile does not record?
 *
 * A sentinel rather than the primary defence. Today nothing in `match.ts`
 * answers a seniority question at all, so this finds nothing — which is the
 * point. It exists so that adding a rule that does answer one cannot quietly
 * turn eight honest applications a week into eight overstated ones.
 */
export function assertNoSeniorityClaim(plan: ApplyPlan): HonestyRefusal[] {
  const refusals: HonestyRefusal[] = [];
  for (const field of plan.fields) {
    if (!isAnswerable(field)) continue;
    const value = (field.value ?? "").trim();
    if (value === "") continue;
    // Only where the question is asking what level the candidate is. A free-text
    // answer that happens to contain the word "senior" (a previous manager's
    // title, say) is not a claim about them.
    if (!/\b(level|seniority|currently working as|position level|grade)\b/i.test(field.question)) {
      continue;
    }
    if (SENIORITY_CLAIM.test(value)) {
      refusals.push({
        code: "seniority_overstatement",
        question: field.question,
        detail:
          `the plan would answer "${value}", which asserts a seniority the profile does not ` +
          "record. A person may decide to answer this; a policy may not.",
      });
    }
  }
  return refusals;
}

/**
 * The largest number of years of commercial experience the ad demands.
 *
 * Deliberately narrow. It only counts a number that sits next to a word making
 * it about paid work — commercial, professional, industry, workplace — because
 * "4+ years of Python" is a claim about a technology and the profile answers
 * that one honestly at four years. It is "4+ years commercial" that the record
 * cannot reach.
 *
 * Returns 0 when the ad states no such gate, which is the common case.
 */
export function commercialYearsGate(body: string): number {
  const NEAR = 60;
  let highest = 0;
  const pattern = /(\d{1,2})\s*\+?\s*(?:to|-|–)?\s*(?:\d{1,2})?\s*(?:\+)?\s*years?/gi;
  for (const match of body.matchAll(pattern)) {
    const years = Number(match[1]);
    if (!Number.isFinite(years) || years <= 0 || years > 40) continue;
    const start = Math.max(0, (match.index ?? 0) - NEAR);
    const window = body.slice(start, (match.index ?? 0) + match[0].length + NEAR);
    if (!/\b(commercial|professional|industry|workplace|paid|full[- ]time|post[- ]graduat)/i.test(window)) {
      continue;
    }
    // "no less than", "at least", "minimum" all read the same way as a bare
    // number here. What is excluded is a range's upper bound being read as the
    // floor, which the capture above already avoids by taking the first number.
    if (years > highest) highest = years;
  }
  return highest;
}

/**
 * Is this role gated on more commercial experience than the profile records?
 *
 * Not an honesty rule and labelled so everywhere it surfaces. Answering "under
 * one year" to a five-year ad is entirely honest and the operator is free to do
 * it. This exists because the daily cap is small: a slot is a scarce thing, and
 * spending one where the employer has already written down that it will not
 * clear is a slot not spent somewhere it might.
 */
export function assertYearsGate(
  body: string,
  recordedCommercialYears: number,
  maxBeyondRecord: number,
): HonestyRefusal[] {
  if (maxBeyondRecord <= 0) return [];
  const gate = commercialYearsGate(body);
  if (gate === 0) return [];
  if (gate - recordedCommercialYears <= maxBeyondRecord) return [];
  return [
    {
      code: "years_gate_beyond_record",
      detail:
        `the ad asks for ${gate} years of commercial experience against about ` +
        `${recordedCommercialYears} on record — more than the ${maxBeyondRecord}-year margin ` +
        "the policy allows. Not a dishonesty problem; a targeting one.",
    },
  ];
}

/**
 * A question asking how many years somebody has worked in a role, a kind of
 * role or an industry: "How many years' experience do you have as a data
 * analyst?", "... in a Customer Service Role?", "... in the financial services
 * industry?". Not years of a tool ("using Microsoft Excel"), which a record
 * can answer from study and personal work.
 */
const ROLE_YEARS_QUESTION = /\bhow\s+many\s+years['’]?\s*(?:of\s+)?(?:experience|exp)\b[^?]*?\b(?:as\s+an?\b|in\s+(?:a|an|the)\b)/i;

/** An answer of under one year, as SEEK's options and the answer bank word it. */
const UNDER_ONE_YEAR =
  /^(?:less\s+than\s+(?:1|one|a)\s+year|under\s+(?:1|one|a)\s+year|no\s+experience|none|0(?:\s+years?)?|0\s*[-–]\s*1\s+years?|<\s*1\s+years?)$/i;

/**
 * Would this plan answer a role-years question with under one year?
 *
 * Not an honesty rule, and labelled so: the answer is true and stays the
 * answer. It is a targeting rule, behind the policy's `skipRoleYearsUnderOne`
 * and only for roles that are not early-career, because SEEK lets an employer
 * mark such an answer "not suitable" automatically. Measured on 16 October
 * 2026 over the 168 sent applications with a run record: of the 46 to roles
 * that are not early-career whose form asked this and was answered under one
 * year, 1 progressed (a casual pick packer, outside the fields now sent), 13
 * were rejected by notices naming that question, 2 were rejected otherwise and
 * 30 were never answered. Decided on the form read, before anything is sent.
 */
export function assertRoleYearsMet(plan: ApplyPlan): HonestyRefusal[] {
  return plan.fields
    .filter((f) => isAnswerable(f) && ROLE_YEARS_QUESTION.test(f.question) && UNDER_ONE_YEAR.test((f.value ?? "").trim()))
    .map((f) => ({
      code: "role_years_under_one" as const,
      question: f.question,
      detail:
        `the form asks this and the record answers "${f.value ?? ""}", which an employer can screen out ` +
        "automatically. Not a dishonesty problem; a targeting one, and the answer is not changed.",
    }));
}

/** Everything the policy checks about one plan, in one call. */
export function checkPlanHonesty(
  plan: ApplyPlan,
  adBody: string,
  options: { recordedCommercialYears: number; maxYearsGateBeyondRecord: number; skipRoleYearsUnderOne?: boolean },
): HonestyRefusal[] {
  return [
    ...assertAnswerable(plan),
    ...assertNoSeniorityClaim(plan),
    ...assertYearsGate(adBody, options.recordedCommercialYears, options.maxYearsGateBeyondRecord),
    ...(options.skipRoleYearsUnderOne === true ? assertRoleYearsMet(plan) : []),
  ];
}
