/**
 * The policy's `onlyFamilies` order is the order roles are read and reviewed in.
 *
 * Added 15 October 2026, when Danny asked for finance and actuarial roles ahead
 * of software. A run stops at its time budget, so whatever it reaches first is
 * what it sends; the list's order decides that, and nothing else about it.
 */

import { candidateOrder, type Candidate } from "../src/apply/autopilot.js";
import { noFormKind } from "../src/apply/plan.js";
import { fieldRank, firstSeenDay } from "../src/apply/policy.js";
import type { RawAd } from "../src/types.js";

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const danny = ["insurance", "finance", "data", "software"];

check("the first family listed ranks first", fieldRank("insurance", danny) === 0 && fieldRank("finance", danny) === 1);
check("software, listed last, comes after finance and data", fieldRank("software", danny) > fieldRank("data", danny));
check("a family not listed ranks after every listed one", fieldRank("operations", danny) === danny.length);
check("a title in no family ranks with the unlisted", fieldRank(null, danny) === danny.length);
check("with no list every role ranks the same", fieldRank("software", []) === fieldRank(null, []) && fieldRank("finance", []) === 0);

const roles = [
  { title: "Software Engineer", family: "software", score: 90 },
  { title: "Graduate Actuarial Analyst", family: "insurance", score: 40 },
  { title: "Retail Assistant", family: "operations", score: 100 },
  { title: "Junior Financial Analyst", family: "finance", score: 70 },
];
const ordered = [...roles].sort((a, b) => fieldRank(a.family, danny) - fieldRank(b.family, danny) || b.score - a.score);
check(
  "a 40 actuarial role is read before a 90 software role, and an unlisted 100 comes last",
  ordered.map((r) => r.family).join(",") === "insurance,finance,software,operations",
);

// 16 October 2026: within a field, and within the early-career preference, the
// newest day an ad was first seen comes before score. Eight of the nine
// applications that progressed were sent within two days of the ad appearing.
function candidate(id: string, family: string, score: number, scrapedAt: string, earlyCareer = true): Candidate {
  const ad: RawAd = { id, job_title: id, company: "C", url: "https://www.seek.com.au/job/1", body: "", body_hash: "", scraped_at: scrapedAt };
  return { id, company: "C", title: id, score, url: ad.url, board: "seek", ad, resumeFile: `${id}.pdf`, earlyCareer, family };
}
const levels = { minScoreOtherLevels: null, preferEarlyCareer: true, onlyFamilies: danny };
const pool = [
  candidate("old-100", "finance", 100, "2026-10-10T01:00:00.000Z"),
  candidate("today-40", "finance", 40, "2026-10-16T01:00:00.000Z"),
  candidate("today-70", "finance", 70, "2026-10-16T03:00:00.000Z"),
  candidate("today-software-100", "software", 100, "2026-10-16T02:00:00.000Z"),
  candidate("yesterday-90", "finance", 90, "2026-10-15T01:00:00.000Z"),
  candidate("today-mid-level", "finance", 100, "2026-10-16T04:00:00.000Z", false),
  candidate("no-date", "finance", 100, ""),
];
const read = [...pool].sort(candidateOrder(levels)).map((c) => c.id).join(",");
check(
  "newest day first within a field, score within a day, early-career and field order still lead",
  read === "today-70,today-40,yesterday-90,old-100,no-date,today-mid-level,today-software-100",
);
check("an unknown first-seen date sorts last", firstSeenDay(undefined) === "" && firstSeenDay("2026-10-16T01:00:00.000Z") !== "");

// A SEEK read with no form is remembered only when it is a fact about the ad.
const seekStep = { url: "https://www.seek.com.au/job/95081016/apply", heading: "Software Engineer" };
check("SEEK saying the ad is gone is a closure", noFormKind([{ ...seekStep, heading: "This job is no longer advertised" }], "") === "closed");
check("an employer's page is elsewhere", noFormKind([{ url: "https://careers.deputy.com/jobs/1", heading: "Software Engineer" }], "no control labelled Continue or Next") === "elsewhere");
check("SEEK's own hand-off is elsewhere", noFormKind([seekStep], "an external-apply hand-off rather than a form") === "elsewhere");
check("a sign-in page is the session, not the ad", noFormKind([{ url: "https://login.example.com/oauth/authorize", heading: "Sign in" }], "") === undefined);
check("a SEEK screen that did not render is not remembered", noFormKind([seekStep], "a screen with no controls and no fields at all") === undefined);
