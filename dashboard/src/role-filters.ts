// Two facts the Roles table filters on: whether a role is open to this person,
// and which board the scored listing was found on.

import type { RoleRestriction } from "./types";

/** The ad confines the role to current students, and USER.md records a finished degree. */
export function isStudentOnly(restriction: RoleRestriction | undefined): boolean {
  return restriction !== undefined && restriction.rule.startsWith("student-only");
}

/** The badge for a restricted role. "Reserved" over a student-only role would be false. */
export function restrictionLabel(restriction: RoleRestriction): string {
  return isStudentOnly(restriction) ? "students only" : "reserved";
}

export type BoardKey = "seek" | "jora" | "workforce" | "workable" | "unsw-connect" | "employment-hero" | "employer";

/** Board names, the same ones the Scraped ads tab uses. */
export const BOARD_LABELS: Record<BoardKey, string> = {
  seek: "SEEK",
  jora: "Jora",
  workforce: "Workforce Australia",
  workable: "Workable",
  "unsw-connect": "UNSW Connect",
  "employment-hero": "Employment Hero",
  employer: "Employer board",
};

/**
 * The board a role's scored listing came from, read from its URL.
 *
 * The scored listing, not every listing: when the same role was on several
 * boards, dedupe files it under one, and that is the one named here.
 */
export function boardOf(url: string): BoardKey {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "employer";
  }
  if (/(^|\.)seek\.com(\.au)?$/.test(host)) return "seek";
  if (/(^|\.)jora\.com$/.test(host)) return "jora";
  if (host.endsWith("workforceaustralia.gov.au")) return "workforce";
  if (host === "jobs.workable.com") return "workable";
  if (host === "unswconnect.unsw.edu.au") return "unsw-connect";
  if (host === "employmenthero.com" || host === "jobs.employmenthero.com") return "employment-hero";
  return "employer";
}
