// What the early-career controls on #/settings send, and what is wrong with
// them before the server has to say so.
//
// Three fields that aim the autopilot: a higher score bar for roles that are
// not early-career, considering early-career roles first, and how many years
// an ad may ask for beyond the person's record. Only the ones that changed are
// sent. That is load-bearing for the bar: the server checks it against the
// score floor, so re-sending an unchanged 65 alongside a floor raised to 70
// would refuse the whole save, floor and all.
//
// Beside them sit those that choose which roles are sent at all: the role
// families (in the order they are read), skipping another discipline, skipping
// sales titles, how long to leave an employer alone after applying to it, and
// how long after an ad was first seen it may still take a slot. Same rule for
// those: only what changed is sent.
//
// The rules repeat the server's (server/src/settings.ts) so the panel can say
// what is wrong in place; the server still refuses on its own, and its message
// is shown when it does.

import type { PolicyPatch, PolicySettings } from "./types";

export interface DraftChanges {
  /** Only the fields that differ from what is saved. Empty when none do. */
  patch: PolicyPatch;
  /** Why this cannot be saved, in words for the person; null when it can. */
  problem: string | null;
}

export type EarlyCareerChanges = DraftChanges;

const MAX_YEARS_GATE = 50;
const MAX_COOLDOWN_DAYS = 3650;
const MAX_FIRST_SEEN_DAYS = 3650;

/**
 * The role families a policy can send, with the plain name a person reads.
 *
 * The ids are the pipeline's (pipeline/src/role-families.ts) and the server's
 * `FAMILY_IDS`; server/test/role-family-drift.test.ts holds this list to them.
 * Listed in no particular order: the saved order is the person's.
 */
export const ROLE_FAMILY_CHOICES: ReadonlyArray<{ id: string; label: string; detail: string }> = [
  { id: "software", label: "Software engineering", detail: "Developers and engineers, DevOps, IT support and testing." },
  { id: "data", label: "Data, analytics and machine learning", detail: "Analysts, data engineers and scientists, BI." },
  { id: "finance", label: "Finance, banking and investment", detail: "Finance and credit analysts, accountants, auditors, treasury, funds and trading." },
  { id: "insurance", label: "Insurance and actuarial", detail: "Actuarial, underwriting, claims and superannuation." },
  { id: "client", label: "Sales and client service", detail: "Sales, business development, account management, service and recruitment." },
  { id: "operations", label: "Operations, retail and administration", detail: "Retail, warehouse, logistics, reception and office support." },
];

/** Add a family at the end of the reading order, or take it out. Never reorders the rest. */
export function setFamilyChosen(chosen: readonly string[], id: string, on: boolean): string[] {
  if (!on) return chosen.filter((f) => f !== id);
  return chosen.includes(id) ? [...chosen] : [...chosen, id];
}

/** Move a chosen family one place earlier (-1) or later (1) in the reading order. */
export function moveFamily(chosen: readonly string[], id: string, by: -1 | 1): string[] {
  const from = chosen.indexOf(id);
  const to = from + by;
  const next = [...chosen];
  if (from === -1 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

function wholeIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function earlyCareerChanges(saved: PolicySettings, draft: PolicySettings): EarlyCareerChanges {
  const patch: PolicyPatch = {};
  let problem: string | null = null;

  // A server that predates the fields sends neither; that is off and unset.
  const savedBar = saved.minScoreOtherLevels ?? null;
  const bar = draft.minScoreOtherLevels ?? null;
  if (bar !== savedBar) {
    if (bar !== null && !wholeIn(bar, 0, 100)) {
      problem = "The score for other levels must be a whole number from 0 to 100.";
    } else if (bar !== null && bar <= draft.minScore) {
      problem =
        `The score for other levels must be above the minimum score of ${String(draft.minScore)}, ` +
        "or it changes nothing: the autopilot uses whichever of the two is higher.";
    } else {
      patch.minScoreOtherLevels = bar;
    }
  }

  const prefer = draft.preferEarlyCareer === true;
  if (prefer !== (saved.preferEarlyCareer === true)) patch.preferEarlyCareer = prefer;

  if (draft.maxYearsGateBeyondRecord !== saved.maxYearsGateBeyondRecord) {
    if (!wholeIn(draft.maxYearsGateBeyondRecord, 0, MAX_YEARS_GATE)) {
      problem ??= `Years beyond your record must be a whole number from 0 to ${String(MAX_YEARS_GATE)}.`;
    } else {
      patch.maxYearsGateBeyondRecord = draft.maxYearsGateBeyondRecord;
    }
  }

  return { patch, problem };
}

/**
 * The fields that choose which roles are sent, as far as they changed.
 *
 * The family list is compared in order: the order is the reading order, so the
 * same families in a different order is a change. A server that predates a
 * field sends nothing for it, which reads as unset on both sides and so as no
 * change.
 */
export function selectionChanges(saved: PolicySettings, draft: PolicySettings): DraftChanges {
  const patch: PolicyPatch = {};
  let problem: string | null = null;

  const savedFamilies = saved.onlyFamilies ?? [];
  const families = draft.onlyFamilies ?? [];
  if (families.length !== savedFamilies.length || families.some((id, i) => id !== savedFamilies[i])) {
    patch.onlyFamilies = [...families];
  }

  const skip = draft.skipOtherDisciplines === true;
  if (skip !== (saved.skipOtherDisciplines === true)) patch.skipOtherDisciplines = skip;

  const sales = draft.skipSalesTitles === true;
  if (sales !== (saved.skipSalesTitles === true)) patch.skipSalesTitles = sales;

  if (draft.employerCooldownDays !== saved.employerCooldownDays) {
    if (!wholeIn(draft.employerCooldownDays, 0, MAX_COOLDOWN_DAYS)) {
      problem = `Days before another role at the same employer must be a whole number from 0 to ${String(MAX_COOLDOWN_DAYS)}.`;
    } else {
      patch.employerCooldownDays = draft.employerCooldownDays;
    }
  }

  if (draft.maxDaysSinceFirstSeen !== saved.maxDaysSinceFirstSeen) {
    if (!wholeIn(draft.maxDaysSinceFirstSeen, 0, MAX_FIRST_SEEN_DAYS)) {
      problem = `Days after an ad is first seen must be a whole number from 0 to ${String(MAX_FIRST_SEEN_DAYS)}.`;
    } else {
      patch.maxDaysSinceFirstSeen = draft.maxDaysSinceFirstSeen;
    }
  }

  return { patch, problem };
}
