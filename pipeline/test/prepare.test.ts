// score:ai --prepare: research, write and review only the roles the autopilot
// would reach, inside the daily ceiling on research and writing.
//
// Task 15 of the smarter-applications plan. What is held here:
//
// - a role is researched, written from its notes on the writer model, landed
//   through the doors with the notes' digest, and reviewed; every call is filed
//   under research, write or review and nothing else;
// - a role the reviewer will not approve is out for the day: it is recorded in
//   prepare-attempts.json, chooseForDocuments chose it before and does not
//   after, and its documents are not reviewed again until they change;
// - a role whose documents are already fresh is never researched or written
//   again;
// - the ceiling is asked before every paid call, a write included, and the run
//   stops saying so; askJson asks it again before its own retry;
// - --dry-run calls nothing; a profile no account owns, and a host with no
//   provider key, get nothing researched or written;
// - the why-this-role answer (Task 17) is written before the review, from the
//   recorded software line and the role's notes, once, and never for a person
//   to send.
//
// Nothing here touches the network: the model and the pages are stubbed
// (helpers/model-stub.ts), and research reads pages only through the stub.

import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RawReply, stubModel, type StubRequest } from "./helpers/model-stub.js";

// Before any date is read, so the local day is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-prepare-"));
process.env.SEEKER_ROOT = root;
// A provider key that is not one, a scorer model and a stronger writer, set
// here and never inherited: the stub answers whatever is asked of it.
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of ["SEEKER_REVIEW_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "REVIEW_MAX_MINUTES"]) {
  delete process.env[name];
}

// --- the scratch install ---------------------------------------------------------------

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Graduation: **December 2025.** UNSW.",
  "- Work rights: Australian citizen (no sponsorship required).",
  "- Availability: **Available to start immediately.** Supplied by Test Person on 5 August 2026.",
  "- Motivation, for software roles: I want to build software that people depend on every day.",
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

interface Role {
  id: string;
  company: string;
  body: string;
  boardJobId: string;
}

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
await mkdir(join(root, "config"), { recursive: true });
// "v" is on disk and no account lists it.
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "u", "w", "p", "k", "q", "m", "x", "y"] }] }), "utf8");
// requireReview, as on the Pi: since Task 16 a fresh role the run would send
// unreviewed counts as prepared and waiting, so without it beta, given up on by
// the reviewer, would be waiting rather than out for the day.
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      t: { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"], requireReview: true },
    },
  }),
  "utf8",
);

async function scratchProfile(slug: string, roles: Role[]): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), SOT, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const now = new Date().toISOString();
  for (const role of roles) {
    const url = `https://www.seek.com.au/job/${role.boardJobId}`;
    await writeFile(
      join(sync, "raw", `${role.id}.json`),
      JSON.stringify({ id: role.id, source: "seek", job_title: "Graduate Software Engineer", company: role.company, location: "Sydney NSW", url, body: role.body, body_hash: role.id, scraped_at: now }),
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
        scored_by: "api-key:gpt-4.1",
      }),
      "utf8",
    );
  }
  return sync;
}

const ACME_BODY = "Acme Software builds reporting tools for small accounting firms. Our platform team builds and tests services in TypeScript. Graduates are welcome to apply.";
const AGENCY_BODY = "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript.";
const syncT = await scratchProfile("t", [
  { id: "acme", company: "Acme Software", body: ACME_BODY, boardJobId: "97000001" },
  { id: "beta", company: "Beta Recruitment", body: AGENCY_BODY, boardJobId: "97000002" },
]);
const syncU = await scratchProfile("u", [{ id: "gamma", company: "Gamma Analytics", body: "Gamma Analytics builds data tools for retailers.", boardJobId: "97000003" }]);
const syncW = await scratchProfile("w", [{ id: "delta", company: "Delta Recruitment", body: AGENCY_BODY, boardJobId: "97000004" }]);
const syncP = await scratchProfile("p", [{ id: "zeta", company: "Zeta Recruitment", body: AGENCY_BODY, boardJobId: "97000006" }]);
const syncK = await scratchProfile("k", [{ id: "kappa", company: "Kappa Recruitment", body: AGENCY_BODY, boardJobId: "97000007" }]);
const syncQ = await scratchProfile("q", [{ id: "lambda", company: "Lambda Recruitment", body: AGENCY_BODY, boardJobId: "97000008" }]);
// Mu's reviewer answers, and gives no verdict.
const syncM = await scratchProfile("m", [{ id: "mu", company: "Mu Recruitment", body: AGENCY_BODY, boardJobId: "97000009" }]);
// Xi's reviewer first answers with JSON that will not parse, then a verdict;
// Upsilon's never answers with JSON that parses.
const syncX = await scratchProfile("x", [{ id: "xi", company: "Xi Recruitment", body: AGENCY_BODY, boardJobId: "97000010" }]);
const syncY = await scratchProfile("y", [{ id: "upsilon", company: "Upsilon Recruitment", body: AGENCY_BODY, boardJobId: "97000011" }]);
await scratchProfile("v", [{ id: "epsilon", company: "Epsilon Software", body: "Epsilon Software builds tools.", boardJobId: "97000005" }]);

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring, reviewPagePlan } = await import("../src/ai-score.js");
const { chooseForDocuments } = await import("../src/apply/autopilot.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { loadFormAnswer } = await import("../src/land/form-answers.js");
const { loadEmployerFacts } = await import("../src/research/employer-facts.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
const { documentDigest, readReviews, reviewMatches } = await import("../src/apply/document-review.js");
const { alreadyTried, readAttempts } = await import("../src/apply/auto-review.js");
const { localDay } = await import("../src/ai/usage.js");
const { askJson, withAttemptGate } = await import("../src/ai/client.js");
const { classifyRole } = await import("../src/role-families.js");
type JobOpportunity = import("../src/types.js").JobOpportunity;
type CoverLetterRecord = import("../src/cover-letter.js").CoverLetterRecord;
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;
type AskFailure = import("../src/ai/client.js").AskFailure;

const today = localDay(new Date());

// --- what the stub answers ---------------------------------------------------------------

const F1_URL = "https://www.acme-software.example/news/ledgerline";
const F1_QUOTE = "Acme Software launched Ledgerline, a cloud reporting platform built for accounting practices across Australia.";
const PAGES = new Map<string, string>([
  [F1_URL, `<html><body><h1>Ledgerline</h1><p>${F1_QUOTE}</p><p>Read more about our products.</p></body></html>`],
]);
const RESEARCH = {
  facts: [{ url: F1_URL, claim: "Acme Software launched Ledgerline, a cloud reporting platform for accounting practices.", quote: F1_QUOTE, published: "2026-09" }],
};

/** Which role a request is about, from the employer it names. */
function about(request: StubRequest): "acme" | "beta" | "other" {
  if (/Acme Software/.test(request.user)) return "acme";
  if (/Beta Recruitment/.test(request.user)) return "beta";
  return "other";
}

/** The employer a writer's request names, as the advertisement gives it. */
function companyOf(request: StubRequest): string {
  return /^company: (.+)$/m.exec(request.user)?.[1]?.trim() ?? "the employer";
}

const NOTES = (request: StubRequest): unknown =>
  about(request) === "acme"
    ? {
        summary: "A graduate engineering role at a company that builds reporting software for accounting practices.",
        angle: "Acme Software has launched a cloud reporting platform for accounting practices, so its platform team needs engineers who ship tested software.",
        angle_fact_ids: ["F1"],
        lead_with: ["block:work-harbourlinetax", "block:study-capstone"],
        gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
        interview_prep: ["Be ready to explain how the test coverage was reached."],
      }
    : {
        summary: "A recruiter's advertisement for a graduate engineer at an unnamed software company.",
        angle: "The advertisement describes a graduate engineering role building and testing reporting tools for a client's platform team.",
        angle_fact_ids: [],
        lead_with: ["block:work-harbourlinetax"],
        gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
        interview_prep: ["Be ready to explain the forms system."],
      };

/** The resume, with a different SKILLS line each time it is asked for, so a rewrite is a new document. */
const SKILL_LINES = ["TypeScript, React", "TypeScript, Python", "React, Python"];
let resumesAsked = 0;
function resumeReply(): string {
  const skills = SKILL_LINES[resumesAsked % SKILL_LINES.length] ?? "TypeScript";
  resumesAsked += 1;
  return [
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
    skills,
  ].join("\n");
}

const opening = (company: string): string =>
  `I am applying for the Graduate Software Engineer role at ${company}. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.`;
const ARGUMENT =
  "The advertisement describes a platform team building reporting tools for small accounting firms, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE = "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.";

/** Lambda's first three letters have three paragraphs where the shape takes four, so the door refuses them. */
let lambdaLetters = 0;
const LETTER = (request: StubRequest): unknown => {
  if (about(request) === "acme") {
    return {
      letter_shape: "early-career",
      letter_paragraphs: [opening("Acme Software"), ARGUMENT, TESTING, `Acme Software has launched Ledgerline, a cloud reporting platform for accounting practices. ${CLOSE}`],
      fact_ids: ["F1"],
      close_fact_id: "F1",
    };
  }
  if (companyOf(request) === "Lambda Recruitment" && lambdaLetters++ < 3) {
    return { letter_shape: "early-career", letter_paragraphs: [opening("Lambda Recruitment"), ARGUMENT, CLOSE], fact_ids: [], close_fact_id: null };
  }
  return { letter_shape: "early-career", letter_paragraphs: [opening(companyOf(request)), ARGUMENT, TESTING, CLOSE], fact_ids: [], close_fact_id: null };
};

const APPROVE = { verdict: "approve", note: "Specific to the employer and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };
const REVISE = {
  verdict: "revise",
  note: "Lead with the capstone.",
  problems: [{ document: "resume", kind: "missing_strength", quote: "the capstone project", why: "block:study-capstone shows the testing the ad asks for" }],
  plan: { resume: "Lead with block:study-capstone, then block:work-harbourlinetax.", letter: "" },
  use_blocks: ["block:study-capstone"],
};
const reviewRequests: string[] = [];
// The two shapes that cost a role a day in the week of 29 October 2026.
const TRAILING_COMMA = '{"verdict": "approve", "note": "Specific and true.", "problems": [], "plan": {"resume": "", "letter": ""}, "use_blocks": [],}';
const CUT_OFF = '{"verdict": "revise", "note": "Lead with the capstone", "problems": [{"document": "resume", "kind": "missing_strength", "quote": "the capst';
const REVIEW = (request: StubRequest): unknown => {
  reviewRequests.push(request.user);
  if (/^company: Mu Recruitment$/m.test(request.user)) return { note: "Looks fine." };
  if (/^company: Xi Recruitment$/m.test(request.user)) {
    return reviewRequests.filter((u) => /^company: Xi Recruitment$/m.test(u)).length === 1 ? new RawReply(TRAILING_COMMA) : APPROVE;
  }
  if (/^company: Upsilon Recruitment$/m.test(request.user)) return new RawReply(CUT_OFF);
  return /^company: (?:Beta|Kappa) Recruitment$/m.test(request.user) ? REVISE : APPROVE;
};

// --- reading what happened ---------------------------------------------------------------

interface UsageRow {
  step: string;
  model: string;
}

/**
 * The lines for answers. A call under the ceiling also writes a reservation
 * before it is sent (since 22 October 2026, `ceiling-accounting.test.ts`);
 * here only what was answered is counted.
 */
async function usageLines(sync: string): Promise<UsageRow[]> {
  try {
    const raw = await readFile(join(sync, "ai-usage.jsonl"), "utf8");
    return raw
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageRow & { reserved_usd?: number })
      .filter((l) => l.reserved_usd === undefined);
  } catch {
    return [];
  }
}

/**
 * Leave only `keep`'s spending on the host. The ceiling is one total for the
 * host since 22 October 2026, so a case that seeds one profile's spending to
 * test the stop would otherwise also count every earlier case's calls.
 */
async function onlySpendingOf(keep: string): Promise<void> {
  for (const slug of ["t", "u", "w", "p", "k", "q", "m", "x", "y", "v"]) {
    if (slug !== keep) await rm(join(root, "sync", slug, "ai-usage.jsonl"), { force: true });
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Run `work` with everything it prints kept, and printed only when asked. */
async function quietly<T>(work: () => Promise<T>): Promise<{ value: T; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  const keep = (...args: unknown[]): void => {
    lines.push(args.map(String).join(" "));
  };
  console.log = keep;
  console.error = keep;
  try {
    return { value: await work(), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const t = await loadProfile("t");
// The why-this-role answer (Task 17): the scratch profile records a line for
// software roles, so prepare asks for one for every role here. Acme's adds the
// one sentence about the employer, the fact its notes cite as the quote has
// it; an agency's is the line alone.
const LINE = "I want to build software that people depend on every day.";
const ANSWER = (request: StubRequest): unknown =>
  about(request) === "acme"
    ? { why_this_role_answer: `${LINE} ${F1_QUOTE}`, fact_ids: ["F1"] }
    : { why_this_role_answer: LINE, fact_ids: [] };

const stub = stubModel({ research: RESEARCH, notes: NOTES, resume: resumeReply, letter: LETTER, review: REVIEW, answer: ANSWER }, PAGES);
const prepare = (ids: string[], extra: Partial<AiScoreOptions> = {}): AiScoreOptions => ({
  prepare: true,
  ids,
  dryRun: false,
  rescore: false,
  researchTransport: stub.research,
  ...extra,
});

try {
  console.log("\n--dry-run\n");
  {
    const dry = await quietly(() => runAiScoring(t, prepare([], { dryRun: true })));
    check("it names the roles the autopilot would reach", /acme/.test(dry.out) && /beta/.test(dry.out), dry.out);
    check("and the budget and the estimate", /\$0\.00 of \$5\.00/.test(dry.out) && /About \$1\.80 a role/.test(dry.out), dry.out);
    check("and calls nothing, so no usage line is added", stub.calls.length === 0 && (await usageLines(syncT)).length === 0, stub.calls.join(", "));
  }

  console.log("\nA role prepared end to end\n");
  {
    const run = await quietly(() => runAiScoring(t, prepare(["acme"])));
    const notes = await loadResearchNotes(syncT, "acme");
    const job = (await readJson<JobOpportunity>(join(syncT, "jobs", "acme.json"))) as JobOpportunity;
    const letter = await readJson<CoverLetterRecord>(join(syncT, "cover-letters", "acme.json"));
    check("notes landed", notes !== null, run.out);
    check("from a fact read on its page", notes?.researchable === true && notes.facts[0]?.source === "web" && notes.facts[0]?.url === F1_URL, JSON.stringify(notes?.facts));
    check("the employer's facts are kept for the next role there", (await loadEmployerFacts(syncT, "Acme Software"))?.researched_by === "api-key:gpt-5.5");
    check(
      "the resume carries the notes' digest",
      job.research_digest === notes?.digest && job.documents_standard === DOCUMENT_STANDARD,
      `${String(job.research_digest)} ${String(notes?.digest)} ${String(job.documents_standard)}`,
    );
    check("the resume was written by the writer model", job.resume_written_by === "api-key:gpt-5.5", String(job.resume_written_by));
    check("the evaluation kept its scorer and its date", job.scored_by === "api-key:gpt-4.1" && typeof job.evaluated_at === "string");
    check("the letter carries the digest", letter !== null && notes !== null && letter.research_digest === notes.digest, JSON.stringify(letter).slice(0, 300));
    check("and closes on the fact it cites, written by the writer model", letter?.close_fact_id === "F1" && letter.written_by === "api-key:gpt-5.5");
    check(
      "a review approval was recorded",
      reviewMatches(await readReviews(syncT), "acme", await documentDigest(syncT, "acme")),
      run.out.split("\n").slice(-12).join(" | "),
    );
    check("by the model reviewer, named", (await readReviews(syncT)).acme?.reviewer === "model:api-key:gpt-5.5");
    check(
      "in order: search, structure, the page, notes, resume, letter, answer, review",
      stub.calls.join(",") === `research,structure,page ${F1_URL},notes,resume,letter,answer,review`,
      stub.calls.join(","),
    );
    const answer = await loadFormAnswer(syncT, "acme");
    check(
      "the why-this-role answer landed from the notes, by the writer model",
      answer !== null && notes !== null && answer.research_digest === notes.digest && answer.written_by === "api-key:gpt-5.5",
      JSON.stringify(answer),
    );
    check("resting on the fact its sentence states", answer?.employer_facts.map((f) => f.id).join() === "F1" && answer.motivation_line === LINE);
    const usage = await usageLines(syncT);
    const steps = usage.map((u) => u.step);
    check("calls were labelled research, write and review", ["research", "write", "review"].every((s) => steps.includes(s)), steps.join(","));
    check("and nothing else, so no write escapes the ceiling", steps.length > 0 && steps.every((s) => ["research", "write", "review"].includes(s)), steps.join(","));
    const paid = usage.filter((u) => u.step !== "review");
    check("research and writing on the writer model", paid.length > 0 && paid.every((u) => u.model === "gpt-5.5"), JSON.stringify(usage));
    check("the reviewer was shown the role's page plan", reviewRequests.some((r) => /THE PAGE PLAN the resume was written to/.test(r) && /five to eight/.test(r)));
    check("nothing failed the run", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));
  }

  console.log("\nA role the reviewer will not approve\n");
  {
    const before = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("the autopilot would reach it before it is tried", before.chosen.some((c) => c.id === "beta"), JSON.stringify(before.chosen.map((c) => c.id)));
    const mark = stub.calls.length;
    const usageMark = (await usageLines(syncT)).length;
    const run = await quietly(() => runAiScoring(t, prepare(["beta"])));
    const calls = stub.calls.slice(mark);
    const attempts = await readJson<Record<string, { day: string; outcome: string; notes_digest: string | null }>>(join(syncT, "prepare-attempts.json"));
    check("a role the reviewer gave up on is out for the day", attempts?.beta?.day === today, `${JSON.stringify(attempts)}\n${run.out}`);
    check("with the reason", /not approved after 3 reviews/.test(attempts?.beta?.outcome ?? ""), attempts?.beta?.outcome ?? "");
    const notes = await loadResearchNotes(syncT, "beta");
    check("and the notes it was written from", attempts?.beta?.notes_digest === notes?.digest && notes !== null);
    check("an agency's employer is not searched for: notes only", !calls.includes("research") && !calls.includes("structure") && calls.filter((c) => c === "notes").length === 1, calls.join(","));
    check("read three times, rewritten twice between", calls.filter((c) => c === "review").length === 3 && calls.filter((c) => c === "resume").length === 3, calls.join(","));
    const job = (await readJson<JobOpportunity>(join(syncT, "jobs", "beta.json"))) as JobOpportunity;
    check("each rewrite kept the research digest, so the documents stay fresh", job.research_digest === notes?.digest && job.documents_standard === DOCUMENT_STANDARD);
    const reviewAttempts = await readAttempts(syncT);
    check("the reviewer's own record holds the documents it gave up on", reviewAttempts.beta?.digest === (await documentDigest(syncT, "beta")));
    const rewrites = (await usageLines(syncT)).slice(usageMark);
    // Three resumes, the letter and the why-this-role answer.
    check("the rewrites are writing, filed under write", rewrites.filter((u) => u.step === "write").length === 5 && rewrites.every((u) => ["research", "write", "review"].includes(u.step)), JSON.stringify(rewrites.map((u) => u.step)));
    const after = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("and is not chosen again today", !after.chosen.some((c) => c.id === "beta"), JSON.stringify(after.chosen.map((c) => c.id)));
    check("which the choice counts by name", after.skipped.prepare_failed_today === 1, JSON.stringify(after.skipped));
  }

  console.log("\nFresh documents are not paid for twice\n");
  {
    // Both roles go in with documents written from their current notes, so
    // what follows is a measurement and not an empty run.
    for (const id of ["acme", "beta"]) {
      const notes = await loadResearchNotes(syncT, id);
      const job = await readJson<JobOpportunity>(join(syncT, "jobs", `${id}.json`));
      check(`${id} goes in with fresh documents`, notes !== null && job?.research_digest === notes.digest);
    }
    const mark = stub.calls.length;
    const usageMark = (await usageLines(syncT)).length;
    const run = await quietly(() => runAiScoring(t, prepare(["acme", "beta"])));
    const steps = (await usageLines(syncT)).slice(usageMark).map((u) => u.step);
    check("fresh roles are not researched or written again", steps.filter((s) => s === "research" || s === "write").length === 0, `${steps.join(",")}\n${run.out}`);
    check("and beta's documents are not reviewed again until they change", steps.filter((s) => s === "review").length === 0, steps.join(","));
    check("nothing was asked of the model at all", stub.calls.length === mark, stub.calls.slice(mark).join(","));
    check("and the run says why", /already written from its current research/.test(run.out) && /already gave up on these documents/.test(run.out), run.out);
  }

  console.log("\nDocuments for a person to send (--for-person)\n");
  {
    const mark = stub.calls.length;
    const run = await quietly(async () => runAiScoring(await loadProfile("p"), prepare(["zeta"], { forPerson: true })));
    const calls = stub.calls.slice(mark);
    check("the notes, the resume and the letter are written", calls.join(",") === "notes,resume,letter", `${calls.join(",")}\n${run.out}`);
    check("and no reviewer is asked", !calls.includes("review"), calls.join(","));
    const notes = await loadResearchNotes(syncP, "zeta");
    const job = await readJson<JobOpportunity>(join(syncP, "jobs", "zeta.json"));
    const letter = await readJson<CoverLetterRecord>(join(syncP, "cover-letters", "zeta.json"));
    check(
      "both documents are fresh",
      notes !== null && job?.research_digest === notes.digest && letter !== null && letter.research_digest === notes.digest,
      `${String(job?.research_digest)} ${String(letter?.research_digest)} ${String(notes?.digest)}`,
    );
    check("no approval is recorded for them", (await readReviews(syncP)).zeta === undefined);
    check("and no why-this-role answer is drafted for a person to send", (await loadFormAnswer(syncP, "zeta")) === null);
    check("they are not out for the day", (await readJson(join(syncP, "prepare-attempts.json"))) === null);
    check("and the run says they were not reviewed", /zeta: fresh documents for you to check and send; not reviewed/.test(run.out), run.out);
  }

  console.log("\nThe daily ceiling\n");
  {
    await onlySpendingOf("u");
    // $4.80 already spent on writing today: 160,000 completion tokens of gpt-5.5.
    await appendFile(
      join(syncU, "ai-usage.jsonl"),
      `${JSON.stringify({ at: today, profile: "u", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 160_000, ok: true, web_search_calls: null })}\n`,
      "utf8",
    );
    const mark = stub.calls.length;
    const run = await quietly(async () => runAiScoring(await loadProfile("u"), prepare(["gamma"])));
    check("nothing is called", stub.calls.length === mark, stub.calls.slice(mark).join(","));
    check("and the run says the budget is spent", /today's research and writing budget is spent \(\$4\.80 of \$5\.00\); 1 role\(s\) wait/.test(run.out), run.out);
    check("no usage line is added", (await usageLines(syncU)).length === 1);
    check("a role stopped by the ceiling is not out for the day", (await readJson(join(syncU, "prepare-attempts.json"))) === null);
    check("and a spent ceiling is not a failed run", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));

    // $4.60: the notes fit, the resume does not. The write is refused before it is asked.
    await onlySpendingOf("w");
    await appendFile(
      join(syncW, "ai-usage.jsonl"),
      `${JSON.stringify({ at: today, profile: "w", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 153_334, ok: true, web_search_calls: null })}\n`,
      "utf8",
    );
    const markW = stub.calls.length;
    const stopped = await quietly(async () => runAiScoring(await loadProfile("w"), prepare(["delta"])));
    check("a write the ceiling has no room for is not made", stub.calls.slice(markW).join(",") === "notes", stub.calls.slice(markW).join(","));
    check("and the run stops, saying the budget is spent", /budget is spent \(\$4\.6\d of \$5\.00\); 1 role\(s\) wait/.test(stopped.out), stopped.out);
    check("the notes it paid for are kept", (await loadResearchNotes(syncW, "delta")) !== null);

    // Fix round 1: with room again (the seeded spend taken out, as the next day
    // would), the second attempt pays only for what is missing.
    const kept = (await loadResearchNotes(syncW, "delta"))?.digest;
    const rows = (await readFile(join(syncW, "ai-usage.jsonl"), "utf8")).split("\n").filter((l) => l.trim() !== "" && !l.includes("153334"));
    await writeFile(join(syncW, "ai-usage.jsonl"), `${rows.join("\n")}\n`, "utf8");
    const usageMark = (await usageLines(syncW)).length;
    const markAgain = stub.calls.length;
    const again = await quietly(async () => runAiScoring(await loadProfile("w"), prepare(["delta"])));
    const added = (await usageLines(syncW)).slice(usageMark).map((u) => u.step);
    check("the second attempt makes no research call: the notes on file are used", !added.includes("research") && !stub.calls.slice(markAgain).includes("notes"), `${added.join(",")}\n${again.out}`);
    check("it writes the resume, the letter and the answer, and nothing else", added.filter((s) => s === "write").length === 3 && stub.calls.slice(markAgain).join(",") === "resume,letter,answer,review", stub.calls.slice(markAgain).join(","));
    check("from the same notes", (await loadResearchNotes(syncW, "delta"))?.digest === kept && (await readJson<JobOpportunity>(join(syncW, "jobs", "delta.json")))?.research_digest === kept);
  }

  console.log("\nA letter refused three times costs only a letter next time\n");
  {
    await onlySpendingOf("q");
    const syncQjobs = join(syncQ, "jobs", "lambda.json");
    const first = await quietly(async () => runAiScoring(await loadProfile("q"), prepare(["lambda"])));
    const attempts = await readJson<Record<string, { outcome: string }>>(join(syncQ, "prepare-attempts.json"));
    check("the role is out for the day, refused at the letter", /the letter was refused three times/.test(attempts?.lambda?.outcome ?? ""), `${JSON.stringify(attempts)}\n${first.out}`);
    const resumeBefore = await readFile(join(syncQ, "resumes", "lambda.txt"), "utf8");
    const usageMark = (await usageLines(syncQ)).length;
    const mark = stub.calls.length;
    // Named, as a person names a role: the day's record does not stop it.
    const again = await quietly(async () => runAiScoring(await loadProfile("q"), prepare(["lambda"])));
    const added = (await usageLines(syncQ)).slice(usageMark).map((u) => u.step);
    check("the second attempt makes no research call", !added.includes("research"), added.join(","));
    check("and two writes: the letter, and the answer that waited for it", added.filter((s) => s === "write").length === 2 && stub.calls.slice(mark).join(",") === "letter,answer,review", `${stub.calls.slice(mark).join(",")}\n${again.out}`);
    check("the resume on file is the one sent with it", (await readFile(join(syncQ, "resumes", "lambda.txt"), "utf8")) === resumeBefore);
    const notes = await loadResearchNotes(syncQ, "lambda");
    const letter = await readJson<CoverLetterRecord>(join(syncQ, "cover-letters", "lambda.json"));
    check("the letter is written from the notes the resume was", letter !== null && notes !== null && letter.research_digest === notes.digest && (await readJson<JobOpportunity>(syncQjobs))?.research_digest === notes.digest);
    check("and the role is approved", reviewMatches(await readReviews(syncQ), "lambda", await documentDigest(syncQ, "lambda")));
  }

  console.log("\nA revision the ceiling refuses waits for tomorrow, and is not paid for again today\n");
  {
    await onlySpendingOf("k");
    // $4.47 spent: the notes, the resume and the letter fit, the revision's resume does not.
    await appendFile(
      join(syncK, "ai-usage.jsonl"),
      `${JSON.stringify({ at: today, profile: "k", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 149_000, ok: true, web_search_calls: null })}\n`,
      "utf8",
    );
    const k = await loadProfile("k");
    const mark = stub.calls.length;
    const first = await quietly(() => runAiScoring(k, prepare(["kappa"])));
    check("written, reviewed, and the revision refused before it is asked", stub.calls.slice(mark).join(",") === "notes,resume,letter,answer,review", `${stub.calls.slice(mark).join(",")}\n${first.out}`);
    check("the run says the budget is spent", /budget is spent \(\$4\.5\d of \$5\.00\); 1 role\(s\) wait/.test(first.out), first.out);
    const digest = await documentDigest(syncK, "kappa");
    const attempt = (await readAttempts(syncK)).kappa;
    check("the deferral is recorded against these documents, for today", attempt?.digest === digest && attempt.deferred_on === today, JSON.stringify(attempt));
    const logged = async (): Promise<number> =>
      (await readFile(join(syncK, "review-log.jsonl"), "utf8")).split("\n").filter((l) => l.includes('"id":"kappa"')).length;
    check("the review is logged once", (await logged()) === 1);

    const markAgain = stub.calls.length;
    const again = await quietly(() => runAiScoring(k, prepare(["kappa"])));
    check("a second run today does not pay the reviewer to read the same documents", stub.calls.length === markAgain, stub.calls.slice(markAgain).join(","));
    check("and says the revision waits for tomorrow", /waits for tomorrow's research and writing budget/.test(again.out), again.out);
    check("and the log is not added to", (await logged()) === 1);

    // The review step's own list (score:ai --review, every apply cycle) honours it too.
    await writeFile(
      join(syncK, "apply-runs", "autopilot-2026-10-21T00-00-00.json"),
      JSON.stringify({ outcomes: [{ job_id: "kappa", outcome: "skipped_unreviewed" }] }),
      "utf8",
    );
    const markReview = stub.calls.length;
    const reviewed = await quietly(() => runAiScoring(k, { review: true, ids: [], dryRun: false, rescore: false }));
    check("--review leaves it for tomorrow as well", stub.calls.length === markReview && /0 to review/.test(reviewed.out), `${stub.calls.slice(markReview).join(",")}\n${reviewed.out}`);
    const tomorrow = localDay(new Date(Date.now() + 86_400_000));
    check("and tomorrow it is reviewed again", digest !== null && !alreadyTried(await readAttempts(syncK), "kappa", digest, tomorrow));
  }

  console.log("\nA review that gives no verdict is recorded against the role, for the day\n");
  {
    // Final review A, finding 11: a review that answered with no verdict was
    // recorded nowhere, so every cycle that day paid the reviewer again for the
    // same documents, up to its whole budget a time.
    await onlySpendingOf("m");
    const m = await loadProfile("m");
    const mark = stub.calls.length;
    const first = await quietly(() => runAiScoring(m, prepare(["mu"])));
    check("written, then read once by the reviewer", stub.calls.slice(mark).join(",") === "notes,resume,letter,answer,review", `${stub.calls.slice(mark).join(",")}\n${first.out}`);
    const digest = await documentDigest(syncM, "mu");
    const attempt = (await readAttempts(syncM)).mu;
    check("the review with no verdict is recorded against these documents, for today", attempt?.digest === digest && attempt.no_verdict_on === today, JSON.stringify(attempt));
    check("and the run says so", /gave no verdict/.test(first.out), first.out);
    const prepared = await readJson<Record<string, { day: string }>>(join(syncM, "prepare-attempts.json"));
    check("the role is out for the day", prepared?.mu?.day === today, JSON.stringify(prepared));

    const markAgain = stub.calls.length;
    const again = await quietly(() => runAiScoring(m, prepare(["mu"])));
    check("a second run today does not pay the reviewer for the same documents", stub.calls.length === markAgain, stub.calls.slice(markAgain).join(","));
    check("and says it is read again tomorrow", /read again tomorrow/.test(again.out), again.out);
    const tomorrow = localDay(new Date(Date.now() + 86_400_000));
    check("tomorrow it is reviewed again", digest !== null && !alreadyTried(await readAttempts(syncM), "mu", digest, tomorrow));
  }

  console.log("\nA review answer that will not parse is asked for once more, in the same run\n");
  {
    // 29 October 2026: a trailing comma and an answer cut off each cost a role a day.
    await onlySpendingOf("x");
    const x = await loadProfile("x");
    const mark = stub.calls.length;
    const run = await quietly(() => runAiScoring(x, prepare(["xi"])));
    check("the reviewer is asked twice", stub.calls.slice(mark).join(",") === "notes,resume,letter,answer,review,review", `${stub.calls.slice(mark).join(",")}\n${run.out}`);
    const asked = reviewRequests.filter((u) => /^company: Xi Recruitment$/m.test(u));
    check("the first request carries no re-ask", asked.length === 2 && !/could not be read as JSON/.test(asked[0] ?? ""));
    check(
      "the second names the failure and asks for one complete JSON object",
      /could not be read as JSON: the model's answer is not JSON/.test(asked[1] ?? "") && /one complete JSON object/.test(asked[1] ?? "") && /no comma after the last item/.test(asked[1] ?? ""),
      (asked[1] ?? "").slice(-700),
    );
    check("and is otherwise the same request", (asked[1] ?? "").startsWith(asked[0] ?? "-"));
    check("the second answer's verdict is the one recorded", reviewMatches(await readReviews(syncX), "xi", await documentDigest(syncX, "xi")), run.out);
    check("and the run says it asked again", /could not be read .*asked once more/.test(run.out), run.out);
    check("no attempt is recorded against the role", (await readAttempts(syncX)).xi === undefined, JSON.stringify(await readAttempts(syncX)));
    const usage = await usageLines(syncX);
    check("both calls are filed as review, outside the ceiling", usage.filter((u) => u.step === "review").length === 2, JSON.stringify(usage));

    await onlySpendingOf("y");
    const y = await loadProfile("y");
    const markY = stub.calls.length;
    const twice = await quietly(() => runAiScoring(y, prepare(["upsilon"])));
    check("two unreadable answers: asked twice and no more", stub.calls.slice(markY).join(",") === "notes,resume,letter,answer,review,review", `${stub.calls.slice(markY).join(",")}\n${twice.out}`);
    const digest = await documentDigest(syncY, "upsilon");
    const attempt = (await readAttempts(syncY)).upsilon;
    check("then the role ends as before: no verdict, recorded for today", attempt?.digest === digest && attempt.no_verdict_on === today, JSON.stringify(attempt));
    check("and the run says so", /gave no verdict \(.*\); it is read again tomorrow/.test(twice.out), twice.out);
    check("nothing is approved", !reviewMatches(await readReviews(syncY), "upsilon", digest));
  }

  console.log("\nThe ceiling is asked again before askJson's own retry\n");
  {
    const saved = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches += 1;
      return new Response("busy", { status: 503 });
    }) as typeof fetch;
    let asked = 0;
    const result = await withAttemptGate(
      async (): Promise<AskFailure | { call: string }> => {
        asked += 1;
        return asked === 1 ? { call: "first" } : { ok: false, problem: "over_budget", detail: "spent" };
      },
      () => askJson({ kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-4.1" }, { system: "s", user: "u" }),
    );
    globalThis.fetch = saved;
    check("the first attempt is asked about and sent", asked >= 1 && fetches === 1, `asked ${String(asked)}, sent ${String(fetches)}`);
    check("the retry is asked about too, and not sent when the answer is no", asked === 2 && !result.ok && result.problem === "over_budget", JSON.stringify(result));
    let free = 0;
    globalThis.fetch = (async () => {
      free += 1;
      return new Response("busy", { status: 503 });
    }) as typeof fetch;
    await askJson({ kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-4.1" }, { system: "s", user: "u" });
    globalThis.fetch = saved;
    check("with no gate in force askJson is as it was: one retry", free === 2);
  }

  console.log("\nWho is prepared for, and where\n");
  {
    const mark = stub.calls.length;
    const unowned = await quietly(async () => runAiScoring(await loadProfile("v"), prepare(["epsilon"])));
    check("a profile no account owns gets nothing", stub.calls.length === mark && /no account owns/.test(unowned.out), unowned.out);
    check("and the run says so with exit 3, as the autopilot does", process.exitCode === 3, String(process.exitCode));
    process.exitCode = 0;

    const key = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    process.env.SEEKER_FALLBACK_AI_URL = "http://127.0.0.1:9/v1";
    const routed = await quietly(async () => runAiScoring(t, prepare(["acme"])));
    process.env.OPENAI_API_KEY = key;
    delete process.env.SEEKER_FALLBACK_AI_URL;
    check("a host with no provider key researches and writes nothing, and says why", stub.calls.length === mark && /needs a provider key/.test(routed.out), routed.out);
  }

  console.log("\nThe record of failed preparations\n");
  {
    await writeFile(join(syncT, "prepare-attempts.json"), "{ not json", "utf8");
    let threw = "";
    try {
      await chooseForDocuments({ profile: t, syncRoot: syncT });
    } catch (err: unknown) {
      threw = String(err);
    }
    check("a record that will not parse stops the choice, rather than reading as nothing tried", /will not parse/.test(threw), threw);
    await rm(join(syncT, "prepare-attempts.json"));
    const again = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("with no record, beta is chosen again", again.chosen.some((c) => c.id === "beta"));
  }

  console.log("\nThe page plan the reviewer is shown\n");
  {
    const software = reviewPagePlan(classifyRole("Graduate Software Engineer")).join("\n");
    check("a software reader's plan: its section order and five to eight projects", /Section order: PROFESSIONAL SUMMARY, EDUCATION/.test(software) && /five to eight/.test(software), software);
    const operations = reviewPagePlan(classifyRole("Warehouse Operator")).join("\n");
    check("an operations reader's plan: one page, one or two projects", /One page/.test(operations) && /one or two at most/.test(operations), operations);
    check("a role in no family says there is no plan", /no family/.test(reviewPagePlan(classifyRole("Zookeeper")).join("\n")));
  }
} finally {
  stub.restore();
}

check("the stub was never asked anything it did not know", !stub.calls.some((c) => c.startsWith("unexpected")), stub.calls.join(","));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
