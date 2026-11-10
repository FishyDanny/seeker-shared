// Which instrument produced a score, and what that score may cause.
//
// `scored_by` records the producer so two numbers on one scale from two
// instruments are never mistaken for the same measurement (CLAUDE.md). The
// autopilot already refused estimates through `requireScoredBy`; the
// tailoring threshold, the planning sweep and the audit did not, and 1,241
// keyword-shortlisted roles got 3-4 page resumes nobody would send.
//
// An estimate -- `score.ts`'s `deterministic-*`, or a score with no producer
// recorded -- queues a role for model scoring and earns nothing else: no
// tailored resume, no letter, no plan.

export function isEstimate(scoredBy: string | undefined | null): boolean {
  if (scoredBy === undefined || scoredBy === null || scoredBy.trim() === "") return true;
  return scoredBy.startsWith("deterministic");
}
