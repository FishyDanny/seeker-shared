// "Make my application" follows the same route as the rest of the judgement.
//
// Ruling D2 (22 October 2026): on a host whose scoring is left to Danny's
// Claude Code session, make-application refused every role that needed a
// score, whether or not the session was there. With `judgementFallbackMinutes`
// set, the rest of the pipeline lets the key score when the session has been
// quiet that long (judgement-route.ts), so applying goes on while he sleeps;
// make-application now asks the same question. A session on duty: the role
// waits for its next sitting. A session quiet past the threshold: the key
// scores it, inside the day's ceiling.
//
// And final review A, finding 9: the fallback narrows a score to the fields the
// policy sends, which is right for the morning's list and wrong for a role a
// person named. A role named by id is scored whatever its field.

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubModel } from "./helpers/model-stub.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-make-route-"));
process.env.SEEKER_ROOT = root;
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of ["SEEKER_REVIEW_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "REVIEW_MAX_MINUTES", "PDFLATEX"]) {
  delete process.env[name];
}

// The Pi's settings: the session scores, and the key answers after thirty quiet minutes.
await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "seeker.json"), JSON.stringify({ judgementBy: "claude-code", judgementFallbackMinutes: 30 }), "utf8");
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t"] }] }), "utf8");
const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
// The fields the policy sends: software only. A data role is outside them.
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({ profiles: { t: { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, minScore: 60, onlyFamilies: ["software"] } } }),
  "utf8",
);

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Email: test@example.com",
  "- Graduation: **December 2025.** UNSW.",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-harbourlinetax",
  "",
  "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
  "- Section: experience",
  "- Started: 1 June 2026 – 5 August 2026",
  "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
  "",
].join("\n");

const sync = join(root, "sync", "t");
await mkdir(join(root, "profiles", "t"), { recursive: true });
for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
await writeFile(join(root, "profiles", "t", "USER.md"), SOT, "utf8");
await writeFile(join(root, "profiles", "t", "search.json"), JSON.stringify({ name: "t", label: "t", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");

const now = new Date().toISOString();
const BODY = "Our client, a retailer in Sydney, is hiring a graduate data analyst to build reports in SQL.";
async function estimateRole(id: string): Promise<void> {
  const url = `https://www.seek.com.au/job/9900${id.length}`;
  await writeFile(
    join(sync, "raw", `${id}.json`),
    JSON.stringify({ id, source: "seek", job_title: "Graduate Data Analyst", company: "Delta Recruitment", location: "Sydney NSW", url, body: BODY, body_hash: id, scraped_at: now }),
    "utf8",
  );
  await writeFile(
    join(sync, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Data Analyst",
      company: "Delta Recruitment",
      url,
      date_found: now,
      scraped_at: now,
      evaluated_at: now,
      fitness_score: 70,
      gap_analysis: "",
      ad_keywords_matched: [],
      ad_keywords_missing: [],
      source_of_truth_blocks: ["block:work-harbourlinetax"],
      talking_points: [],
      resume_path: `${id}.pdf`,
      status: "New Match",
      scored_by: "deterministic-lexical",
    }),
    "utf8",
  );
}
await estimateRole("data-role");

const heartbeat = (minutesAgo: number): Promise<void> =>
  writeFile(
    join(sync, "claude-session.json"),
    JSON.stringify({ at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), event: "end", by: "claude-code:claude-opus-5-5" }),
    "utf8",
  );

// A score below the tailoring threshold, so the run ends at the score with a
// reason of its own: what is under test is whether the key was asked at all.
const SCORE = {
  fitness_score: 40,
  gap_analysis: "Nothing recorded shows SQL reporting.",
  ad_keywords_matched: [],
  ad_keywords_missing: ["SQL"],
  source_of_truth_blocks: ["block:work-harbourlinetax"],
  talking_points: [{ pain_point: "Builds reports", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform where property clients view their reports." }],
  score_breakdown: { requirement_count: 2, matched_count: 1, keyword_score: 20, metric_score: 20, metric_rationale: "Nothing undershot." },
};
const stub = stubModel({ research: { facts: [] }, notes: {}, resume: "", letter: {}, review: {}, score: SCORE }, new Map());

const { runMakeApplication } = await import("../src/make-application.js");

async function runMake(id: string): Promise<{ code: number; output: string }> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  console.error = console.log;
  try {
    const code = await runMakeApplication(["--profile", "t", id], { researchTransport: stub.research });
    return { code, output: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

try {
  console.log("\nThe session sat twelve minutes ago: the role waits for its next sitting\n");
  {
    await heartbeat(12);
    const mark = stub.calls.length;
    const run = await runMake("data-role");
    check("it is refused as one the session will score, exit 3", run.code === 3 && /next (?:Claude Code )?sitting/i.test(run.output), run.output);
    check("and the key is asked nothing", stub.calls.length === mark, stub.calls.slice(mark).join(","));
  }

  console.log("\nThe session has been quiet for two hours: the key scores it\n");
  {
    await heartbeat(120);
    const mark = stub.calls.length;
    const run = await runMake("data-role");
    check("the key was asked for the score", stub.calls.slice(mark).includes("score"), `${stub.calls.slice(mark).join(",")}\n${run.output}`);
    const job = JSON.parse(await readFile(join(sync, "jobs", "data-role.json"), "utf8")) as { scored_by?: string; fitness_score?: number };
    check("and the role now has a model's score", job.scored_by === "api-key:gpt-4.1" && job.fitness_score === 40, JSON.stringify(job));
    check("a role named by id is not narrowed to the policy's fields", !/fallback scope: 0 of/.test(run.output), run.output);
    check("it then stops on the score's own rule, by name", run.code === 3 && /under the tailoring threshold/.test(run.output), run.output);
  }
} finally {
  stub.restore();
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
