// The hand-over list is read top down, so its order is the advice.
//
// Added 16 October 2026: 63 strong-fit graduate finance, actuarial and data
// roles waited unsent on a list of a thousand sorted by score alone, under a
// tailoring threshold of 25. The order is now the policy's family order, early
// career, the newest, the soonest closing, the score -- with roles that earned no letter
// under every role that did, and roles past their own closing date last.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-order-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });
await writeFile(join(ROOT, "config", "seeker.json"), JSON.stringify({ tailorThreshold: 25, coverLetterThreshold: 60 }));
await writeFile(
  join(ROOT, "config", "auto-apply-policy.json"),
  JSON.stringify({
    version: 1,
    profiles: { tester: { onlyFamilies: ["insurance", "finance", "data", "software"], preferEarlyCareer: true } },
  }),
);

const ROLES: Array<{ id: string; title: string; score: number; found: string; closes?: string }> = [
  { id: "soft90", title: "Junior Software Engineer", score: 90, found: "2026-10-15" },
  { id: "claims80", title: "Claims Officer - Motor", score: 80, found: "2026-10-15" },
  { id: "fresh27", title: "Graduate Actuarial Analyst", score: 27, found: "2026-10-15" },
  { id: "passed", title: "Actuarial Graduate", score: 95, found: "2026-10-15", closes: "Closes 2026-10-01" },
  { id: "fin80later", title: "Graduate Accountant", score: 80, found: "2026-10-10", closes: "Closes 20 Oct 2026" },
  { id: "fin70sooner", title: "Graduate Auditor", score: 70, found: "2026-10-10T23:00:00.000Z", closes: "2026-10-18T13:00:00Z" },
  { id: "actuary100", title: "2027 KPMG Graduate Program – Actuarial - Rolling Intake", score: 100, found: "2026-10-12" },
];
for (const r of ROLES) {
  await writeFile(
    join(SYNC, "jobs", `${r.id}.json`),
    JSON.stringify({
      id: r.id,
      job_title: r.title,
      company: `Company ${r.id}`,
      url: `https://unswconnect.unsw.edu.au/campaign/${r.id}`,
      date_found: r.found,
      scraped_at: r.found,
      fitness_score: r.score,
      gap_analysis: "",
      talking_points: [],
      resume_path: `resumes/${r.id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
    }),
  );
  await writeFile(
    join(SYNC, "raw", `${r.id}.json`),
    JSON.stringify({ id: r.id, job_title: r.title, company: `Company ${r.id}`, url: "", body: "", ...(r.closes ? { closes_at: r.closes } : {}) }),
  );
}

const { profileDirs } = await import("../src/profiles.js");
const { closingDate, listHandovers, topHandovers } = await import("../src/handovers.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

check("UNSW Connect's closing date", closingDate("Closes 2026-11-01") === "2026-11-01");
check("SEEK's closing date", closingDate("Closes 17 Aug 2026") === "2026-08-17");
check("a long month name", closingDate("Closes 3 September 2026") === "2026-09-03");
check("an ISO timestamp", closingDate("2026-11-01T12:59:59Z") === "2026-11-01");
check("no date is null, never guessed", closingDate("Rolling intake") === null && closingDate(undefined) === null);

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const now = new Date("2026-10-16T01:00:00Z");
const view = await listHandovers(dirs, now);
const order = view.items.map((i) => i.id).join(",");

check(
  "family order, early career, the newest, the soonest closing; no letter below; past closing last",
  order === "actuary100,claims80,fin70sooner,fin80later,soft90,fresh27,passed",
  order,
);
check("each row says its family", view.items.find((i) => i.id === "actuary100")?.family === "insurance");
check("each row says when it closes", view.items.find((i) => i.id === "fin80later")?.closes_on === "2026-10-20");
check("a row with no stated date says none", view.items.find((i) => i.id === "soft90")?.closes_on === null);
const top = topHandovers(view.items, 5, now).map((i) => i.id);
check("the top five never name a role whose closing date has passed", !top.includes("passed") && top.length === 5, top.join(","));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
