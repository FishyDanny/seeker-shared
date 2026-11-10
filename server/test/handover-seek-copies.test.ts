// The hand-over list does not offer a role the autopilot can send through a
// SEEK listing of the same role.
//
// The autopilot sends a role scored under a Jora (or other non-SEEK) listing
// through the first other listing of its duplicate group whose ad is a SEEK job
// page (`resolveSeekSource`). The hand-over list judged such a role by its own
// URL alone, saw jora.com, and offered it as an answer sheet -- so the person
// could send it by hand while the autopilot sent it through SEEK. Now a
// non-SEEK role with a SEEK listing in its group is judged by that listing's
// applyability, exactly as a SEEK role is: Quick Apply is the autopilot's,
// unknown is left out rather than risked, and only a known link-out is offered.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-copies-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const JORA = (id: string): string => `https://au.jora.com/job/${id}`;
const SEEK = (n: number): string => `https://www.seek.com.au/job/${String(n)}`;

async function evaluation(id: string, url: string): Promise<void> {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: `Engineer ${id}`,
      company: `Company ${id}`,
      url,
      date_found: "2026-10-01",
      fitness_score: 80,
      gap_analysis: "",
      talking_points: [],
      resume_path: `${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
      scraped_at: "2026-10-01T00:00:00.000Z",
    }),
  );
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url }));
}
async function rawOnly(id: string, url: string): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url }));
}

// Evaluated Jora primaries with a SEEK copy.
await evaluation("jora-quick", JORA("q"));
await rawOnly("seek-q", SEEK(1001));
await evaluation("jora-linkout", JORA("l"));
await rawOnly("seek-l", SEEK(1002));
// The evaluation on the Jora COPY, the SEEK listing the unscored primary --
// the shape the work list leaves since 4 October 2026.
await evaluation("jora-copy", JORA("c"));
await rawOnly("seek-primary", SEEK(1003));
// A Jora role whose only other listing is not a SEEK job page.
await evaluation("jora-search", JORA("s"));
await rawOnly("seek-search-page", "https://www.seek.com.au/software-engineer-jobs");
// A Jora role on its own.
await evaluation("jora-alone", JORA("a"));
// A Jora role whose only SEEK listing he pasted himself (final review C6 = D1):
// the autopilot never sends through a pasted listing, so it is his to send.
await evaluation("jora-pasted", JORA("p"));
await writeFile(join(SYNC, "raw", "seek-pasted.json"), JSON.stringify({ id: "seek-pasted", url: SEEK(1004), source: "pasted" }));

await writeFile(
  join(SYNC, "queue.json"),
  JSON.stringify({
    pass: [],
    reject: [],
    duplicates: [
      { primary: "jora-quick", copies: ["seek-q"] },
      { primary: "jora-linkout", copies: ["seek-l"] },
      { primary: "seek-primary", copies: ["jora-copy"] },
      { primary: "jora-search", copies: ["seek-search-page"] },
      { primary: "jora-pasted", copies: ["seek-pasted"] },
    ],
  }),
);
await writeFile(
  join(SYNC, "applyability.json"),
  JSON.stringify({
    verdicts: [
      { id: "seek-q", quick_apply: true },
      { id: "seek-l", quick_apply: false },
      { id: "seek-pasted", quick_apply: true },
      // seek-primary has no verdict: unknown.
    ],
  }),
);

const { profileDirs } = await import("../src/profiles.js");
const { listHandovers } = await import("../src/handovers.js");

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

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const view = await listHandovers(dirs);
const ids = view.items.map((i) => i.id).sort();

check("a Jora role whose SEEK copy is Quick Apply is the autopilot's, and left off", !ids.includes("jora-quick"), ids.join(","));
check("a Jora role scored on a copy, its SEEK primary of unknown applyability, is left off", !ids.includes("jora-copy"), ids.join(","));
check("both are counted under the SEEK reasons", view.left_out.seek_quick_apply === 1 && view.left_out.seek_unknown === 1, JSON.stringify(view.left_out));
check("a Jora role whose SEEK copy hands off to the employer is offered", ids.includes("jora-linkout"), ids.join(","));
check("a SEEK search page is not a SEEK listing of the role", ids.includes("jora-search"), ids.join(","));
check("a Jora role with no other listing is offered as before", ids.includes("jora-alone"), ids.join(","));
check("a Jora role whose only SEEK listing he pasted is offered: the autopilot never sends through it", ids.includes("jora-pasted"), ids.join(","));

// An unreadable queue.json hides no role: the autopilot reads it the same way
// and finds no copies to send through either.
await writeFile(join(SYNC, "queue.json"), "{ not json");
const blind = (await listHandovers(dirs)).items.map((i) => i.id);
check("an unreadable queue.json is no duplicate groups, not a failure", blind.includes("jora-alone"), blind.join(","));

// The SEEK-job-page rule is the autopilot's own.
const { seekJobId } = await import("../src/handovers.js");
const { locateSeekJob } = await import("../../pipeline/src/apply/fields.js");
const urls = [
  SEEK(94877637),
  "https://seek.com.au/job/12?type=standout",
  "https://www.seek.co.nz/job/55",
  "https://www.seek.com.au/software-engineer-jobs",
  "https://au.jora.com/job/x",
  "https://www.seek.com.au.evil.example/job/1",
  "not a url",
];
check("seekJobId agrees with the autopilot's locateSeekJob on every URL", urls.every((u) => seekJobId(u) === locateSeekJob(u)), urls.map((u) => `${u}: ${String(seekJobId(u))}/${String(locateSeekJob(u))}`).join(" | "));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
