// The autopilot's score bar is never under the tailoring threshold.
//
// A role below `tailorThreshold` gets no tailored resume and no letter, and
// (Part B of the smarter-applications plan) the writer may not tailor for it,
// so it can never have fresh documents. It is therefore not a candidate,
// whatever `minScore` says. `scoreDecision` is the one place that is decided.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCandidates, scoreDecision } from "../src/apply/autopilot.js";
import { CONFIG } from "../src/config.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

check("an early-career 59 is below a 60 tailoring floor", scoreDecision(59, true, 25, 65, 60) === "below_score");
check("an early-career 60 is ok", scoreDecision(60, true, 25, 65, 60) === "ok");
check("a non-early-career 64 is other_level", scoreDecision(64, false, 60, 65, 60) === "other_level");
check("minScore above the threshold still binds", scoreDecision(62, true, 70, null, 60) === "below_score");

// Edges the plan's four cases do not reach.
check("a non-early-career 65 meets the other-level bar", scoreDecision(65, false, 25, 65, 60) === "ok");
check("a non-early-career 59 fails the floor before the level bar", scoreDecision(59, false, 25, 65, 60) === "below_score");
check("no other-level bar means the floor alone", scoreDecision(60, false, 25, null, 60) === "ok");
check("an other-level bar under the floor cannot lower it", scoreDecision(60, false, 25, 40, 60) === "ok" && scoreDecision(59, false, 25, 40, 60) === "below_score");
check("minScore 70 puts a 69 below the floor even with a lower level bar", scoreDecision(69, false, 70, 65, 60) === "below_score");
check("a threshold above minScore raises the bar", scoreDecision(70, true, 50, null, 75) === "below_score");

// The wiring: readCandidates applies the floor to roles on disk, with a policy
// minScore far under the tailoring threshold.
const floor = CONFIG.tailorThreshold;
const ROLES = [
  { id: "grad-under", title: "Graduate Software Engineer", score: floor - 1 },
  { id: "grad-at", title: "Graduate Software Engineer", score: floor },
  { id: "mid-under-level-bar", title: "Software Engineer", score: floor + 4 },
  { id: "mid-at-level-bar", title: "Software Engineer", score: floor + 5 },
];

const root = await mkdtemp(join(tmpdir(), "seeker-score-floor-"));
try {
  const jobsDir = join(root, "jobs");
  const rawDir = join(root, "raw");
  await mkdir(jobsDir, { recursive: true });
  await mkdir(rawDir, { recursive: true });
  for (const [i, role] of ROLES.entries()) {
    const ad: RawAd = {
      id: role.id,
      source: "seek",
      job_title: role.title,
      company: "Example",
      url: `https://www.seek.com.au/job/9100000${String(i)}`,
      body: "We build software.",
      body_hash: "x",
      scraped_at: "2026-10-18T01:00:00.000Z",
    };
    const evaluation = {
      job_title: role.title,
      company: "Example",
      fitness_score: role.score,
      scored_by: "skill",
      source_of_truth_blocks: ["block:work-a"],
    } as unknown as JobOpportunity;
    await writeFile(join(rawDir, `${role.id}.json`), JSON.stringify(ad), "utf8");
    await writeFile(join(jobsDir, `${role.id}.json`), JSON.stringify(evaluation), "utf8");
  }
  const queueFile = join(root, "queue.json");
  await writeFile(queueFile, JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const profile = { slug: "danny", jobsDir, rawDir, queueFile } as unknown as Profile;

  const read = await readCandidates(profile, 25, ["skill"], { minScoreOtherLevels: floor + 5, preferEarlyCareer: false });
  const ids = read.candidates.map((c) => c.id).sort();
  check("a minScore of 25 still reads only roles at the tailoring threshold", ids.join() === "grad-at,mid-at-level-bar", ids.join());
  check("the role under the threshold is counted as below_score", read.dropped.below_score === 1, String(read.dropped.below_score));
  check("the mid-level role under the level bar is counted as other_level", read.dropped.other_level === 1, String(read.dropped.other_level));
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`score-floor: ${String(failures)} failed`);
  process.exit(1);
}
console.log("score-floor: all passed");
