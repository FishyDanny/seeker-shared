// An hourly or casual ad outside the fields Danny chose is held, and only held.
//
// 18 October 2026: the autopilot read an hourly role ("Christmas Casual -
// Campbelltown") and a casual one because a family-less title that names
// chosen work is admitted on the search track that found it. Pay basis is a
// reason to stop, never to send: with no family list nothing is held, and a
// role in a chosen family is sent hourly or not.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCandidates, type LevelPreference } from "../src/apply/autopilot.js";
import { payBasisAllowed } from "../src/pay.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

console.log("payBasisAllowed");
const four = ["insurance", "finance", "data", "software"];
check("hourly outside the families is held", !payBasisAllowed(null, four, { job_title: "Graduate Analyst", salary_range: "$35 per hour" }));
check("hourly inside a chosen family is sent", payBasisAllowed("software", four, { job_title: "Junior Developer", salary_range: "$40 per hour" }));
check("no family list means no hold", payBasisAllowed(null, [], { job_title: "Casual Assistant", salary_range: "$30 per hour" }));
check("a casual title outside the families is held", !payBasisAllowed(null, four, { job_title: "Christmas Casual - Campbelltown", salary_range: undefined }));
check("a structured casual type outside the families is held", !payBasisAllowed(null, four, { job_title: "Performance Analyst", salary_range: undefined, employment_type: "Casual" }));
check("a salaried role outside the families is sent", payBasisAllowed(null, four, { job_title: "Graduate Analyst", salary_range: "$80,000 + super" }));
check("a role stating no pay is sent", payBasisAllowed(null, four, { job_title: "Graduate Analyst", salary_range: undefined }));
check("a family not in the list is not rescued by it", !payBasisAllowed("operations", four, { job_title: "Casual Data Entry Analyst", salary_range: undefined }));

console.log("readCandidates");
const floor = 80;
interface Fixture {
  id: string;
  title: string;
  salary?: string;
  employmentType?: string;
}
const ROLES: Fixture[] = [
  { id: "hourly-analyst", title: "Graduate Analyst", salary: "$35 per hour" },
  { id: "casual-analyst", title: "Casual Analyst - Reporting" },
  { id: "typed-casual", title: "Performance Analyst", employmentType: "Casual" },
  { id: "salaried-analyst", title: "Graduate Analyst", salary: "$80,000 + super" },
  { id: "hourly-developer", title: "Junior Developer", salary: "$40 per hour" },
];

const root = await mkdtemp(join(tmpdir(), "seeker-hourly-gate-"));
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
      salary_range: role.salary,
      employment_type: role.employmentType,
      url: `https://www.seek.com.au/job/9200000${String(i)}`,
      body: "We analyse and report.",
      body_hash: "x",
      scraped_at: "2026-10-18T01:00:00.000Z",
    };
    const evaluation = {
      job_title: role.title,
      company: "Example",
      fitness_score: floor,
      scored_by: "skill",
      track: "actuarial",
      source_of_truth_blocks: ["block:work-a"],
    } as unknown as JobOpportunity;
    await writeFile(join(rawDir, `${role.id}.json`), JSON.stringify(ad), "utf8");
    await writeFile(join(jobsDir, `${role.id}.json`), JSON.stringify(evaluation), "utf8");
  }
  const queueFile = join(root, "queue.json");
  await writeFile(queueFile, JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const profile = { slug: "danny", jobsDir, rawDir, queueFile } as unknown as Profile;

  const chosen: LevelPreference = { minScoreOtherLevels: null, preferEarlyCareer: false, onlyFamilies: four, onlyTracks: ["software", "data", "actuarial", "insurance-finance"] };
  const held = await readCandidates(profile, 25, ["skill"], chosen);
  const heldIds = held.candidates.map((c) => c.id).sort();
  check("a family list holds the hourly and casual ads outside it", heldIds.join() === "hourly-developer,salaried-analyst", heldIds.join());
  check("the held ads are counted as pay_basis", held.dropped.pay_basis === 3, String(held.dropped.pay_basis));
  check("they are not also counted as another field", held.dropped.other_field === 0, String(held.dropped.other_field));

  const everything: LevelPreference = { minScoreOtherLevels: null, preferEarlyCareer: false };
  const open = await readCandidates(profile, 25, ["skill"], everything);
  check("with no family list every ad is read, hourly or not", open.candidates.length === ROLES.length, String(open.candidates.length));
  check("and nothing is counted as pay_basis", open.dropped.pay_basis === 0, String(open.dropped.pay_basis));
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`hourly-gate: ${String(failures)} failed`);
  process.exit(1);
}
console.log("hourly-gate: all passed");
