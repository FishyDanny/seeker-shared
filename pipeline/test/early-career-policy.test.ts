// A policy can aim the autopilot at graduate and junior roles: a higher score bar
// for every other level, and early-career roles considered first. Both may only
// stop or reorder applications, never cause one. See `minScoreOtherLevels` in
// src/apply/policy.ts for the measurement behind it.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCandidates } from "../src/apply/autopilot.js";
import { coerceProfile } from "../src/apply/policy.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

console.log("policy coercion");
check("absent means no separate bar", coerceProfile({}).minScoreOtherLevels === null);
check("absent means no preference", coerceProfile({}).preferEarlyCareer === false);
check("a number in range is kept", coerceProfile({ minScoreOtherLevels: 80 }).minScoreOtherLevels === 80);
check("a number out of range reads as no bar", coerceProfile({ minScoreOtherLevels: 180 }).minScoreOtherLevels === null);
check("a string reads as no bar", coerceProfile({ minScoreOtherLevels: "80" }).minScoreOtherLevels === null);
check("only true turns the preference on", coerceProfile({ preferEarlyCareer: "yes" }).preferEarlyCareer === false);

interface Role {
  id: string;
  title: string;
  score: number;
  body?: string;
  company?: string;
}

const ROLES: Role[] = [
  { id: "grad-swe", title: "Graduate Software Engineer", score: 72 },
  { id: "tech-analyst", title: "Technology Analyst", score: 71, body: "Join our 2027 Graduate Program in technology." },
  { id: "swe-mid", title: "Software Engineer", score: 75 },
  { id: "swe-strong", title: "Software Engineer", score: 85 },
  { id: "junior-low", title: "Junior Developer", score: 65 },
  // An agency's ad at a mid-level title: under preferEarlyCareer it comes after
  // the graduate roles and before the employer-posted mid-level ones.
  { id: "agency-swe", title: "Software Engineer", score: 76, company: "Hays Recruitment" },
];

async function fixture(): Promise<{ root: string; profile: Profile }> {
  const root = await mkdtemp(join(tmpdir(), "seeker-early-career-"));
  const jobsDir = join(root, "jobs");
  const rawDir = join(root, "raw");
  await mkdir(jobsDir, { recursive: true });
  await mkdir(rawDir, { recursive: true });
  for (const [i, role] of ROLES.entries()) {
    const ad: RawAd = {
      id: role.id,
      source: "seek",
      job_title: role.title,
      company: role.company ?? "Example",
      url: `https://www.seek.com.au/job/9000000${String(i)}`,
      body: role.body ?? "We build software.",
      body_hash: "x",
      scraped_at: "2026-09-26T01:00:00.000Z",
    };
    const evaluation = {
      job_title: role.title,
      company: role.company ?? "Example",
      fitness_score: role.score,
      scored_by: "skill",
      source_of_truth_blocks: ["block:work-a"],
    } as unknown as JobOpportunity;
    await writeFile(join(rawDir, `${role.id}.json`), JSON.stringify(ad), "utf8");
    await writeFile(join(jobsDir, `${role.id}.json`), JSON.stringify(evaluation), "utf8");
  }
  const queueFile = join(root, "queue.json");
  await writeFile(queueFile, JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  return { root, profile: { slug: "danny", jobsDir, rawDir, queueFile } as unknown as Profile };
}

const { root, profile } = await fixture();
try {
  console.log("no level preference: behaviour is unchanged");
  const plain = await readCandidates(profile, 70, ["skill"]);
  check("every role at 70+ is a candidate", plain.candidates.length === 5, plain.candidates.map((c) => c.id).join(","));
  check("ordered by score", plain.candidates[0]?.id === "swe-strong", plain.candidates[0]?.id);
  check("an agency's ad is ordered by score like any other without the preference", plain.candidates.map((c) => c.id).join(",") === "swe-strong,agency-swe,swe-mid,grad-swe,tech-analyst", plain.candidates.map((c) => c.id).join(","));
  check("nothing is dropped for its level", plain.dropped.other_level === 0);
  check("the agency's ad is marked as one", plain.candidates.find((c) => c.id === "agency-swe")?.recruiter === true);

  console.log("a bar of 80 for other levels");
  const aimed = await readCandidates(profile, 70, ["skill"], { minScoreOtherLevels: 80, preferEarlyCareer: false });
  const ids = aimed.candidates.map((c) => c.id);
  check("the 75 mid-level role is dropped", !ids.includes("swe-mid"), ids.join(","));
  check("so is the agency's 76: the bar is about level, and an agency's ad is no lower a bar", !ids.includes("agency-swe"), ids.join(","));
  check("and counted as other_level", aimed.dropped.other_level === 2, String(aimed.dropped.other_level));
  check("the 85 mid-level role still clears the higher bar", ids.includes("swe-strong"));
  check("a graduate title at 72 stays", ids.includes("grad-swe"));
  check("a graduate programme named only in the body stays", ids.includes("tech-analyst"));
  check("a junior role under minScore is still refused", !ids.includes("junior-low"));

  console.log("preferring early-career roles");
  const preferred = await readCandidates(profile, 70, ["skill"], { minScoreOtherLevels: 80, preferEarlyCareer: true });
  const order = preferred.candidates.map((c) => c.id);
  check("early-career roles come first, by score", order.join(",") === "grad-swe,tech-analyst,swe-strong", order.join(","));
  const withAgency = await readCandidates(profile, 70, ["skill"], { minScoreOtherLevels: null, preferEarlyCareer: true });
  const agencyOrder = withAgency.candidates.map((c) => c.id);
  check(
    "then an agency's ad, then the rest by score",
    agencyOrder.join(",") === "grad-swe,tech-analyst,agency-swe,swe-strong,swe-mid",
    agencyOrder.join(","),
  );

  console.log("a bar under minScore cannot lower the floor");
  const lower = await readCandidates(profile, 70, ["skill"], { minScoreOtherLevels: 50, preferEarlyCareer: false });
  check("the junior 65 is still refused", !lower.candidates.some((c) => c.id === "junior-low"));
  check("and nothing extra is let through", lower.candidates.length === 5, String(lower.candidates.length));
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
