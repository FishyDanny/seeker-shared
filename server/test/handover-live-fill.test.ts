// Ashby and Workable roles are handed over as `live-fill` (22 October 2026):
// the desktop app opens them at the person's click and fills the form as it
// stands, because neither publishes its form to be read in advance. The URLs
// are the shapes the Pi's raw ads carry.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-live-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const ROLES: Record<string, { url: string; source: string }> = {
  ashby: { url: "https://jobs.ashbyhq.com/examplecorp/00000000-0000-4000-8000-000000000001", source: "ashby" },
  workable: {
    url: "https://jobs.workable.com/view/aBcDeFgHiJkLmNoPqRsTuV/data-analyst-in-sydney-at-example-corp-%26-co",
    source: "workable",
  },
  other: { url: "https://careers.example.com/jobs/123", source: "employer" },
};
for (const [id, { url, source }] of Object.entries(ROLES)) {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Data Analyst",
      company: `Company ${id}`,
      url,
      date_found: "2026-10-21",
      fitness_score: 80,
      gap_analysis: "",
      talking_points: [],
      resume_path: `resumes/${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
      scraped_at: "2026-10-21T00:00:00.000Z",
    }),
  );
  await writeFile(
    join(SYNC, "raw", `${id}.json`),
    JSON.stringify({ id, source, job_title: "Graduate Data Analyst", company: `Company ${id}`, url, body: "x".repeat(900), body_hash: "0", scraped_at: "2026-10-21T00:00:00.000Z" }),
  );
}

const { profileDirs } = await import("../src/profiles.js");
const { listHandovers, liveFillUrl } = await import("../src/handovers.js");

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

console.log("where a live fill opens");
check(
  "an Ashby posting opens at its application page",
  liveFillUrl(ROLES.ashby.url) === `${ROLES.ashby.url}/application`,
  String(liveFillUrl(ROLES.ashby.url)),
);
check(
  "an Ashby application page is not doubled",
  liveFillUrl(`${ROLES.ashby.url}/application`) === `${ROLES.ashby.url}/application`,
);
check("a Workable posting opens as it is", liveFillUrl(ROLES.workable.url) === ROLES.workable.url);
check("an Ashby board with no posting is not a form", liveFillUrl("https://jobs.ashbyhq.com/examplecorp") === null);
check("another host is not live-filled", liveFillUrl(ROLES.other.url) === null);
check("plain http is not opened", liveFillUrl("http://jobs.ashbyhq.com/a/b") === null);
check("a lookalike host is not opened", liveFillUrl("https://jobs.ashbyhq.com.evil.example/a/b") === null);

console.log("the hand-over list");
const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const view = await listHandovers(dirs);
const item = (id: string) => view.items.find((i) => i.id === id);
check("the Ashby role is live-fill", item("ashby")?.kind === "live-fill", item("ashby")?.kind);
check("and links to its application page", item("ashby")?.apply_url === `${ROLES.ashby.url}/application`, item("ashby")?.apply_url);
check("the Workable role is live-fill", item("workable")?.kind === "live-fill", item("workable")?.kind);
check("another employer stays an answer sheet", item("other")?.kind === "answer-sheet", item("other")?.kind);
check(
  "fillable roles come before the one to copy into, all else equal",
  view.items.map((i) => i.id).indexOf("other") === view.items.length - 1,
  view.items.map((i) => i.id).join(","),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
