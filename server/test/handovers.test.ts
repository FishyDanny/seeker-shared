// The "send it yourself" list, and the four ways a role must not be on it.
//
// The list exists so roles nothing can send get sent. Its failure is the
// opposite one: offering a role that was already sent, by the autopilot or by
// hand, so the person applies twice to an employer who sees both. Each
// exclusion below is one route to that, and each is counted rather than
// dropped silently, because an empty list must say why it is empty.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "apply-plans"), { recursive: true });

function evaluation(id: string, over: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    job_title: "Software Engineer",
    company: `Company ${id}`,
    url: `https://jobs.ashbyhq.com/${id}/00000000-0000-0000-0000-000000000000`,
    date_found: "2026-09-30",
    fitness_score: 80,
    gap_analysis: "",
    talking_points: [],
    resume_path: `resumes/${id}.pdf`,
    status: "New Match",
    source_of_truth_blocks: [],
    scored_by: "api-key:gpt-4.1",
    scraped_at: "2026-09-30T00:00:00.000Z",
    ...over,
  };
}

const JOBS: Record<string, Record<string, unknown>> = {
  ashby: {},
  greenhouse: { url: "https://job-boards.greenhouse.io/acme/jobs/123" },
  linkout: { url: "https://www.seek.com.au/job/111" },
  quick: { url: "https://www.seek.com.au/job/222" },
  unknownseek: { url: "https://www.seek.com.au/job/333" },
  // Quick Apply, and held by the autopilot for an instruction it cannot follow.
  held: { url: "https://www.seek.com.au/job/444" },
  moved: {},
  ledgered: { company: "Acme Australia Pty Ltd", job_title: "Data Analyst - Sydney" },
  closed: {},
  estimate: { scored_by: "deterministic-lexical", fitness_score: 95 },
  low: { fitness_score: 40 },
  // The same role as "moved", under another id: what a Jora copy looks like.
  movedcopy: { company: "Company moved", job_title: "Software Engineer" },
};
for (const [id, over] of Object.entries(JOBS)) {
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify(evaluation(id, over)));
}

await writeFile(
  join(SYNC, "apply-plans", "greenhouse.json"),
  JSON.stringify({
    job_id: "greenhouse",
    form_url: "https://job-boards.greenhouse.io/acme/jobs/123",
    source: "ats-api",
    fields: [{ question: "Name", value: "Sam" }, { question: "Why us?" }],
    unresolved: [{ question: "Why us?" }],
  }),
);
await writeFile(
  join(SYNC, "applyability.json"),
  JSON.stringify({
    verdicts: [
      { id: "linkout", quick_apply: false },
      { id: "quick", quick_apply: true },
      { id: "unknownseek", quick_apply: null },
      { id: "held", quick_apply: true },
    ],
  }),
);
await mkdir(join(SYNC, "apply-runs"), { recursive: true });
await writeFile(
  join(SYNC, "apply-runs", "autopilot-2026-10-16-05-53.json"),
  JSON.stringify({
    outcomes: [
      {
        job_id: "held",
        outcome: "skipped_instructions",
        reason: 'the ad sets an instruction this run cannot follow: "cover letter must include a link to a short video". Apply to it by hand.',
      },
      { job_id: "quick", outcome: "skipped_unreviewed", reason: "nobody has reviewed these yet" },
    ],
  }),
);
await writeFile(
  join(SYNC, "liveness.json"),
  JSON.stringify({
    verdicts: [
      { id: "closed", live: false },
      // What the autopilot wrote for a hand-off until 1 October 2026: open.
      {
        id: "linkout",
        live: false,
        source: "autopilot",
        reason: `applications go through the employer's own site ("Apply")`,
        url: "https://www.seek.com.au/job/111",
      },
    ],
  }),
);
await writeFile(join(SYNC, "status-overrides.json"), JSON.stringify({ moved: { status: "Applied" } }));
// A different ad id, the same employer and role: what a repost looks like.
await writeFile(
  join(SYNC, "submission-ledger.json"),
  JSON.stringify({
    version: 1,
    entries: [{ job_id: "an-older-id", company_key: "acme", title_key: "data analyst" }],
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

check("exactly the four sendable roles are listed", ids.join(",") === "ashby,greenhouse,held,linkout", ids.join(","));
const heldItem = view.items.find((i) => i.id === "held");
check(
  "a Quick Apply role the autopilot held for an instruction reaches the list, saying why",
  heldItem?.kind === "answer-sheet" && heldItem.where.includes("held by the autopilot") && heldItem.where.includes("video"),
  JSON.stringify(heldItem),
);
const gh = view.items.find((i) => i.id === "greenhouse");
check("a role with a read form is offered for prefill", gh?.kind === "prefill");
check("with its answered and outstanding counts", gh?.answered === 1 && gh.outstanding === 1, JSON.stringify(gh));
// Its form is still never read in advance; since 22 October 2026 the desktop
// app fills it as it stands on screen, at the person's click.
check("an Ashby role is filled live, its form unread", view.items.find((i) => i.id === "ashby")?.kind === "live-fill");
check("a SEEK link-out is an answer sheet too", view.items.find((i) => i.id === "linkout")?.kind === "answer-sheet");
check("a status the person moved takes the role off", view.left_out.status_moved === 1);
check(
  "and takes the same employer and role off under another id too",
  !ids.includes("movedcopy") && view.left_out.same_role_moved === 1,
  JSON.stringify(view.left_out),
);
check("a repost of a ledgered role is left off by employer and title", view.left_out.already_in_ledger === 1);
check("a closed ad is left off", view.left_out.closed === 1);
check("SEEK Quick Apply is the autopilot's, and left off", view.left_out.seek_quick_apply === 1);
check("a SEEK ad of unknown applyability is left off rather than risked", view.left_out.seek_unknown === 1);
check("an estimate earns nothing, however high", !ids.includes("estimate"));
check("below the threshold earns nothing", !ids.includes("low"));

// A corrupt ledger must not read as an empty one.
await writeFile(join(SYNC, "submission-ledger.json"), "{ this is not json");
let threw = false;
try {
  await listHandovers(dirs);
} catch {
  threw = true;
}
check("a corrupt ledger stops the list instead of reading as empty", threw);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
