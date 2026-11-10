// score:ai --prepare on the subscription's route: what happens when the second
// call for a role's research notes does not come back with notes.
//
// notes-ask-again.test.ts holds the asking again itself. Here the second call is
// the one that fails, and it must be handled exactly as a first call's failure is
// (`afterFailure`), which on this route means:
//
// - Claude's usage limit stops the run cleanly: one line, the role and the rest
//   wait, nothing is recorded against the role for the day;
// - a request the API refuses is that role's failure for the day, named as a
//   refusal, and the next role is prepared;
// - three roles in a row refused, at this step, fail the run naming the status:
//   the per-role count is the one every other step feeds;
// - a call Claude did not answer (an overloaded answer) is that role waiting.
//
// Nothing here runs a real CLI: spawn is replaced (helpers/fake-claude.ts). The
// roles are agencies, which are not researched, so each role's calls are its
// notes and nothing before them.

import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaude, cliResult, type FakeCall, type FakeReply } from "./helpers/fake-claude.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-notes-ask-again-cli-"));
process.env.SEEKER_ROOT = root;
// The Pi after 22 October 2026: no working key, and no router for writing.
for (const name of [
  "OPENAI_API_KEY",
  "SEEKER_OPENAI_MODEL",
  "SEEKER_WRITER_MODEL",
  "SEEKER_REVIEW_MODEL",
  "SEEKER_FALLBACK_AI_URL",
  "SEEKER_FALLBACK_AI_MODEL",
  "SEEKER_LEDGER_SYNC",
  "REVIEW_MAX_MINUTES",
  "SEEKER_CLAUDE_BIN",
]) {
  delete process.env[name];
}

await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "seeker.json"),
  JSON.stringify({
    modelAccess: "api-key",
    judgementBy: "claude-code",
    dailyWritingBudgetUsd: 1,
    claudeCliProfiles: ["t"],
    claudeCli: { score: "sonnet", research: "sonnet", write: "opus", review: "opus" },
  }),
  "utf8",
);
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t"] }] }), "utf8");

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Graduation: **December 2025.** UNSW.",
  "- Work rights: Australian citizen (no sponsorship required).",
  "- Availability: **Available to start immediately.** Supplied by Test Person on 5 August 2026.",
  "",
  "## Core Skills",
  "",
  "TypeScript, React, Python",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-harbourlinetax",
  "",
  "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
  "- Section: experience",
  "- Started: 1 June 2026 – 5 August 2026",
  "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events; replaced WPForms with a bespoke in-house forms system; built features on HarbourHub, the internal work-central platform; migrated the company's Zapier workflows to self-hosted n8n.",
  "",
  "### block:study-capstone",
  "",
  "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
  "- Section: projects",
  "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage; wrote the scheduling service's API tests.",
  "",
].join("\n");

const AGENCY_BODY = "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript.";
const ROLES = [
  { id: "lim", company: "Limit Recruitment" },
  { id: "ref", company: "Refuse Recruitment" },
  { id: "fine", company: "Fine Recruitment" },
  { id: "busy", company: "Busy Recruitment" },
  { id: "sone", company: "Sone Recruitment" },
  { id: "stwo", company: "Stwo Recruitment" },
  { id: "sthree", company: "Sthree Recruitment" },
  { id: "sfour", company: "Sfour Recruitment" },
];

const dir = join(root, "profiles", "t");
const sync = join(root, "sync", "t");
await mkdir(dir, { recursive: true });
for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
await writeFile(join(dir, "USER.md"), SOT, "utf8");
await writeFile(join(dir, "search.json"), JSON.stringify({ name: "t", label: "t", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
const now = new Date().toISOString();
for (const [i, role] of ROLES.entries()) {
  const url = `https://www.seek.com.au/job/9500000${String(i + 1)}`;
  await writeFile(
    join(sync, "raw", `${role.id}.json`),
    JSON.stringify({ id: role.id, source: "seek", job_title: "Graduate Software Engineer", company: role.company, location: "Sydney NSW", url, body: AGENCY_BODY, body_hash: role.id, scraped_at: now }),
    "utf8",
  );
  await writeFile(
    join(sync, "jobs", `${role.id}.json`),
    JSON.stringify({
      id: role.id,
      job_title: "Graduate Software Engineer",
      company: role.company,
      location: "Sydney NSW",
      url,
      date_found: now,
      scraped_at: now,
      evaluated_at: now,
      fitness_score: 72,
      gap_analysis: "Nothing recorded shows Kubernetes.",
      ad_keywords_matched: ["TypeScript", "testing"],
      ad_keywords_missing: ["Kubernetes"],
      source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
      talking_points: [
        { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform." },
        { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." },
        { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated workflows to n8n." },
      ],
      resume_path: `${role.id}.pdf`,
      status: "New Match",
      scored_by: "claude-cli:sonnet",
    }),
    "utf8",
  );
}

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
const { useClaudeCliSpawn, resetClaudeCliBreaker } = await import("../src/ai/claude-cli.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { readReviews } = await import("../src/apply/document-review.js");
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;

// --- what Claude answers -----------------------------------------------------------------

const VALID = {
  summary: "A recruiter's advertisement for a graduate engineer at an unnamed software company.",
  angle: "The advertisement describes a graduate engineering role building and testing reporting tools for a client's platform team.",
  angle_fact_ids: [] as string[],
  lead_with: ["block:work-harbourlinetax"],
  gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
  interview_prep: ["Be ready to explain the forms system."],
};
const UNPREFIXED = { ...VALID, lead_with: ["work-harbourlinetax", "study-capstone"] };
const REASON = 'lead_with names "work-harbourlinetax", which is not a block a document may be written from';

const RESUME = [
  "Test Person",
  "Graduate Software Engineer",
  "test@example.com",
  "",
  "EXPERIENCE",
  "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)",
  "- Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
  "- Replaced WPForms with a bespoke in-house forms system.",
  "- Built features on HarbourHub, the internal work-central platform.",
  "- Migrated the company's Zapier workflows to self-hosted n8n.",
  "",
  "PROJECTS",
  "UNSW Capstone Project - Roster Management System (Sep 2025 - Dec 2025)",
  "- Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
  "- Wrote the scheduling service's API tests.",
  "",
  "SKILLS",
  "TypeScript, React",
].join("\n");
const opening = (company: string): string =>
  `I am applying for the Graduate Software Engineer role at ${company}. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.`;
const ARGUMENT =
  "The advertisement describes a platform team building reporting tools for small accounting firms, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE = "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.";
const APPROVE = { verdict: "approve", note: "Specific to the employer and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };

const REFUSAL: FakeReply = {
  stdout: cliResult({ result: "API Error: 400 invalid_request_error: prompt is too long", is_error: true, api_error_status: 400 }),
  code: 1,
};
const USAGE_LIMIT: FakeReply = { stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", is_error: true }), code: 1 };
const OVERLOADED: FakeReply = { stdout: cliResult({ result: "Overloaded", is_error: true, api_error_status: 529 }), code: 1 };

/** What each employer's notes call answers, in the order it is asked: a draft, or the reply of a failed call. */
const script: Record<string, Array<unknown | FakeReply>> = {
  "Limit Recruitment": [UNPREFIXED, USAGE_LIMIT],
  "Refuse Recruitment": [UNPREFIXED, REFUSAL],
  "Fine Recruitment": [VALID],
  "Busy Recruitment": [UNPREFIXED, OVERLOADED],
  "Sone Recruitment": [UNPREFIXED, REFUSAL],
  "Stwo Recruitment": [UNPREFIXED, REFUSAL],
  "Sthree Recruitment": [UNPREFIXED, REFUSAL],
  "Sfour Recruitment": [VALID],
};
const isReply = (value: unknown): value is FakeReply => typeof value === "object" && value !== null && ("stdout" in value || "code" in value);

type Kind = "notes" | "resume" | "letter" | "review" | "unknown";
function kindOf(call: FakeCall): Kind {
  const system = call.flag("--system-prompt") ?? "";
  if (system.startsWith("You prepare research notes")) return "notes";
  if (system.startsWith("You review a job application")) return "review";
  if (call.stdin.includes('"resume_body"')) return "resume";
  if (call.stdin.includes('"letter_paragraphs"')) return "letter";
  return "unknown";
}

const MODEL_IDS: Record<string, string> = { sonnet: "claude-sonnet-4-5-20250929", opus: "claude-opus-4-1-20250805" };
function answerWith(value: unknown, alias: string): FakeReply {
  const payload = JSON.parse(cliResult({ result: JSON.stringify(value) })) as Record<string, unknown>;
  return { stdout: JSON.stringify({ ...payload, modelUsage: { [MODEL_IDS[alias] ?? alias]: { inputTokens: 1200, outputTokens: 300 } } }) };
}

const asked: Array<{ kind: Kind; company: string; stdin: string }> = [];
const notesAsked: Record<string, number> = {};
const fake = fakeClaude((call): FakeReply => {
  const kind = kindOf(call);
  const alias = call.flag("--model") ?? "";
  const company = /^Employer: (.+)$/m.exec(call.stdin)?.[1]?.trim() ?? /^company: (.+)$/m.exec(call.stdin)?.[1]?.trim() ?? "";
  asked.push({ kind, company, stdin: call.stdin });
  switch (kind) {
    case "notes": {
      const n = (notesAsked[company] ?? 0) + 1;
      notesAsked[company] = n;
      const drafts = script[company] ?? [VALID];
      const reply = drafts[Math.min(n, drafts.length) - 1];
      return isReply(reply) ? reply : answerWith(reply, alias);
    }
    case "resume":
      return answerWith({ resume_body: RESUME }, alias);
    case "letter":
      return answerWith({ letter_shape: "early-career", letter_paragraphs: [opening(company), ARGUMENT, TESTING, CLOSE], fact_ids: [], close_fact_id: null }, alias);
    case "review":
      return answerWith(APPROVE, alias);
    default:
      return { stdout: cliResult({ result: "not something this test answers", is_error: true }), code: 1 };
  }
});
useClaudeCliSpawn(fake.spawn);

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function quietly(work: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
  console.error = console.log;
  try {
    await work();
  } finally {
    console.log = log;
    console.error = error;
  }
  return lines.join("\n");
}

const prepare = (ids: string[]): AiScoreOptions => ({ prepare: true, ids, dryRun: false, rescore: false });
const attempts = (): Promise<Record<string, { outcome?: string }> | null> => readJson<Record<string, { outcome?: string }>>(join(sync, "prepare-attempts.json"));
const callsFor = (company: string, kind: Kind): number => asked.filter((a) => a.company === company && a.kind === kind).length;
async function listing(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

const t = await loadProfile("t");

console.log("\nThe second call meets Claude's usage limit\n");
{
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  const run = await quietly(async () => runAiScoring(t, prepare(["lim", "fine"])));
  check("the notes were asked for twice, the second naming the first refusal", callsFor("Limit Recruitment", "notes") === 2 && (asked.filter((a) => a.company === "Limit Recruitment")[1]?.stdin.includes(REASON) ?? false), JSON.stringify(asked.map((a) => `${a.kind}:${a.company}`)));
  check("the run stops at the limit, saying so in one line", /usage limit/i.test(run) && /wait/.test(run), run);
  check("as it does for a first call: the run does not fail", process.exitCode === undefined || process.exitCode === 0, `${String(process.exitCode)}\n${run}`);
  check("nothing more was asked after the limit: the next role was not reached", asked[asked.length - 1]?.company === "Limit Recruitment" && callsFor("Fine Recruitment", "notes") === 0, JSON.stringify(asked.map((a) => `${a.kind}:${a.company}`)));
  check("the role waits for the next run: it is not out for the day", (await attempts())?.lim === undefined, JSON.stringify(await attempts()));
  check("no notes were kept, and no resume was written", (await listing(join(sync, "research-notes"))).length === 0 && (await listing(join(sync, "resumes"))).length === 0);
}

console.log("\nThe second call is refused by the API\n");
{
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  const before = asked.length;
  const run = await quietly(async () => runAiScoring(t, prepare(["ref", "fine"])));
  const mine = asked.slice(before);
  check("the notes were asked for twice, and not a third time", mine.filter((a) => a.company === "Refuse Recruitment" && a.kind === "notes").length === 2, JSON.stringify(mine.map((a) => `${a.kind}:${a.company}`)));
  const outcome = (await attempts())?.ref?.outcome ?? "";
  check("the role is out for the day, saying the request was refused while writing the notes", /writing the research notes/.test(outcome) && /Claude refused this request/.test(outcome), outcome);
  check("and not as a pair of door refusals", !/refused twice/.test(outcome) && !/at the door/.test(outcome), outcome);
  check("no resume or letter was asked for it", !mine.some((a) => a.company === "Refuse Recruitment" && (a.kind === "resume" || a.kind === "letter")));
  check("the next role was prepared and approved", (await readReviews(sync)).fine !== undefined && (await loadResearchNotes(sync, "fine")) !== null, run);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(run) && process.exitCode !== 1, `${String(process.exitCode)} | ${run}`);
  check("nothing of the refused role's was kept", (await loadResearchNotes(sync, "ref")) === null);
}

console.log("\nThe second call is not answered: the role waits\n");
{
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  const run = await quietly(async () => runAiScoring(t, prepare(["busy"])));
  check("the notes were asked for twice", callsFor("Busy Recruitment", "notes") === 2);
  check("the run says the provider did not answer, writing the notes", /writing the research notes: the provider did not answer/.test(run), run);
  check("the role is tried again at the next run: it is not out for the day", (await attempts())?.busy === undefined, JSON.stringify(await attempts()));
  check("the run neither stopped nor failed", !/stopped|in a row/.test(run) && process.exitCode !== 1, `${String(process.exitCode)} | ${run}`);
  check("nothing was kept", (await loadResearchNotes(sync, "busy")) === null);
}

console.log("\nThree roles in a row refused at the second call fail the run\n");
{
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  const before = asked.length;
  const run = await quietly(async () => runAiScoring(t, prepare(["sone", "stwo", "sthree", "sfour"])));
  const mine = asked.slice(before);
  check(
    "each role's notes were asked for twice",
    ["Sone", "Stwo", "Sthree"].every((name) => mine.filter((a) => a.company === `${name} Recruitment` && a.kind === "notes").length === 2),
    JSON.stringify(mine.map((a) => `${a.kind}:${a.company}`)),
  );
  const lines = run.split(/\r?\n/).filter((l) => /3 roles in a row/.test(l));
  check("one line says so, naming the status", lines.length === 1 && /400/.test(lines[0] ?? ""), run);
  check("the run fails: exit 1", process.exitCode === 1, `${String(process.exitCode)} | ${run}`);
  check("the fourth role was never asked about", !mine.some((a) => a.company === "Sfour Recruitment"), JSON.stringify(mine.map((a) => `${a.kind}:${a.company}`)));
  process.exitCode = undefined;
}

check("nothing it was not asked for", !asked.some((a) => a.kind === "unknown"), JSON.stringify(asked.filter((a) => a.kind === "unknown").map((a) => a.stdin.slice(0, 80))));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
