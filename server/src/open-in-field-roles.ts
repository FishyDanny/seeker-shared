// The roles he could apply for now in his four fields. Shared by the referral
// list (referral-targets.ts) and the speculative letters (speculative.ts),
// which leaves out an employer with one: he should apply instead.
//
// Its own module because referral-targets.ts carries other people's names and
// may be imported by index.ts alone; this carries none.

import { companyKey, titleKey } from "./ledger-keys.js";
import { familyOf, type RoleFamilyId } from "./role-family.js";
import type { DashboardJob } from "./store.js";

/** His four fields. Not the policy's `onlyFamilies`, which now holds client and operations too. */
export const IN_FIELD_FAMILIES: ReadonlySet<RoleFamilyId> = new Set<RoleFamilyId>(["software", "data", "insurance", "finance"]);

/** The fields of a board row the filter reads. */
export type OpenRoleJob = Pick<DashboardJob, "id" | "job_title" | "company" | "status" | "ad_closed" | "restricted" | "scraped_at" | "date_found">;

/**
 * New Match, not marked closed, not reserved for somebody else, in his four
 * fields, and not a copy of a role he has moved on under another id.
 */
export function openInFieldRoles<J extends OpenRoleJob>(jobs: readonly J[]): J[] {
  // A role he has moved on under one id is moved on under every id.
  const moved = new Set<string>();
  for (const job of jobs) {
    if (job.status !== "New Match") moved.add(`${companyKey(job.company)}|${titleKey(job.job_title)}`);
  }
  return jobs.filter((job) => {
    if (job.status !== "New Match") return false;
    if (job.ad_closed !== undefined) return false;
    if (job.restricted !== undefined) return false;
    const family = familyOf(job.job_title, job.company);
    if (family === null || !IN_FIELD_FAMILIES.has(family)) return false;
    return !moved.has(`${companyKey(job.company)}|${titleKey(job.job_title)}`);
  });
}
