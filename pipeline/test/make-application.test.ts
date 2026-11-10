// make-application: one role, end to end, under the model-run lock.
//
// Task 19 of the smarter-applications plan. What is held here:
//
// - a role becomes a pack: its research, resume and letter prepared for a
//   person to send (no reviewer, no why-this-role answer), the PDFs rendered,
//   the pack assembled, and the run prints a `step:` line for each part and
//   the pack line last;
// - a model score is never asked for again, an estimate is scored first, and
//   fresh documents are not paid for twice;
// - a role that cannot have one (under the tailoring threshold, reserved, no
//   cited evidence, already sent, a profile nobody owns) exits 3 with the
//   reason, having asked nothing of the model and held nothing;
// - the role is held from the moment the run starts (a pending mark the
//   autopilot's held list reads), the mark is gone when the run ends either
//   way, a mark from a run that died holds nothing, and one that will not read
//   holds its own role (never reading as nothing held) and stops nothing;
// - documents that were not written from current research are never packed:
//   a letter refused three times, or the day's ceiling, ends the run by name;
// - the letter PDF is optional (no pdflatex on the Pi), the resume PDF is not;
// - a Greenhouse ad's form is read through buildPlan, no browser, and the
//   answers file is that form's questions;
// - from the command line, under its lock, with no route to any model.
//
// Nothing here touches the network: the model and the pages are stubbed
// (helpers/model-stub.ts), research reads pages only through the stub, the
// Greenhouse board is answered by a wrapper around the stub, and the child
// processes run with no provider key and no router.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stubModel, type StubRequest } from "./helpers/model-stub.js";

// Before any date is read, so the local day is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const PIPELINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = await mkdtemp(join(tmpdir(), "seeker-make-application-"));
process.env.SEEKER_ROOT = root;
// A provider key that is not one, a scorer model and a stronger writer, set
// here and never inherited: the stub answers whatever is asked of it.
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of [
  "SEEKER_REVIEW_MODEL",
  "SEEKER_FALLBACK_AI_URL",
  "SEEKER_FALLBACK_AI_MODEL",
  "SEEKER_LEDGER_SYNC",
  "REVIEW_MAX_MINUTES",
  "PDFLATEX",
  "SEEKER_RUN_ORIGIN",
  "RESUME_TEMPLATE",
  "LETTER_TEMPLATE",
]) {
  delete process.env[name];
}

// --- the scratch install ---------------------------------------------------------------

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Email: test@example.com",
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
  url: string;
  score?: number;
  scoredBy?: string;
  blocks?: string[];
  restricted?: { rule: string; evidence: string };
}

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
await mkdir(join(root, "config"), { recursive: true });
// "v" is on disk and no account lists it.
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "u"] }] }), "utf8");
// Applying on, as on the Pi, so the autopilot's writer chooses roles and the
// hold can be seen stopping it.
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      t: { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"], requireReview: true },
    },
  }),
  "utf8",
);

const seekUrl = (n: number): string => `https://www.seek.com.au/job/${String(98_000_000 + n)}`;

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
    await writeFile(
      join(sync, "raw", `${role.id}.json`),
      JSON.stringify({ id: role.id, source: "seek", job_title: "Graduate Software Engineer", company: role.company, location: "Sydney NSW", url: role.url, body: role.body, body_hash: role.id, scraped_at: now }),
      "utf8",
    );
    await writeFile(
      join(sync, "jobs", `${role.id}.json`),
      JSON.stringify({
        id: role.id,
        job_title: "Graduate Software Engineer",
        company: role.company,
        location: "Sydney NSW",
        url: role.url,
        date_found: now,
        scraped_at: now,
        evaluated_at: now,
        fitness_score: role.score ?? 72,
        gap_analysis: "Nothing recorded shows Kubernetes.",
        ad_keywords_matched: ["TypeScript", "testing"],
        ad_keywords_missing: ["Kubernetes"],
        source_of_truth_blocks: role.blocks ?? ["block:work-harbourlinetax", "block:study-capstone"],
        talking_points: [
          { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform." },
          { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." },
          { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated workflows to n8n." },
        ],
        resume_path: `${role.id}.pdf`,
        status: "New Match",
        scored_by: role.scoredBy ?? "api-key:gpt-4.1",
        ...(role.restricted === undefined ? {} : { restricted: role.restricted }),
      }),
      "utf8",
    );
  }
  return sync;
}

const ACME_BODY = "Acme Software builds reporting tools for small accounting firms. Our platform team builds and tests services in TypeScript. Graduates are welcome to apply.";
const AGENCY_BODY = "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript.";
const GH_URL = "https://boards.greenhouse.io/echogh/jobs/4001";
const syncT = await scratchProfile("t", [
  { id: "acme", company: "Acme Software", body: ACME_BODY, url: seekUrl(1) },
  { id: "low-score", company: "Lowe Software", body: ACME_BODY, url: seekUrl(2), score: 45 },
  { id: "reserved", company: "Rho Software", body: ACME_BODY, url: seekUrl(3), restricted: { rule: "identity:indigenous", evidence: "This is an identified position." } },
  { id: "noblocks", company: "Nil Software", body: ACME_BODY, url: seekUrl(4), blocks: [] },
  { id: "sent1", company: "Sigma Software", body: ACME_BODY, url: seekUrl(5) },
  { id: "est", company: "Delta Recruitment", body: AGENCY_BODY, url: seekUrl(6), score: 70, scoredBy: "deterministic-lexical" },
  { id: "est2", company: "Kappa Recruitment", body: AGENCY_BODY, url: seekUrl(7), score: 70, scoredBy: "deterministic-lexical" },
  { id: "lambda", company: "Lambda Recruitment", body: AGENCY_BODY, url: seekUrl(8) },
  { id: "gh", company: "Echo Recruitment", body: AGENCY_BODY, url: GH_URL },
  { id: "race-id", company: "Mu Recruitment", body: AGENCY_BODY, url: seekUrl(12), score: 66 },
  { id: "race-key", company: "Nu Recruitment", body: AGENCY_BODY, url: seekUrl(13), score: 66 },
  { id: "race-auth", company: "Xi Recruitment", body: AGENCY_BODY, url: seekUrl(14), score: 66 },
  { id: "race-copy", company: "Omicron Recruitment", body: AGENCY_BODY, url: seekUrl(15), score: 66 },
  { id: "race-copy-jora", company: "Omicron Recruitment", body: AGENCY_BODY, url: "https://au.jora.com/job/omicron", score: 66 },
  { id: "inflight", company: "Pi Recruitment", body: AGENCY_BODY, url: seekUrl(16), score: 66 },
  { id: "torn-auth", company: "Rho Recruitment", body: AGENCY_BODY, url: seekUrl(17), score: 66 },
]);
const syncU = await scratchProfile("u", [
  { id: "gamma", company: "Gamma Recruitment", body: AGENCY_BODY, url: seekUrl(9) },
  { id: "upsilon", company: "Upsilon Recruitment", body: AGENCY_BODY, url: seekUrl(11), score: 70, scoredBy: "deterministic-lexical" },
]);
// Gamma's documents are old-style: a resume and a letter written before
// research, which assemblePack alone would pack (it checks freshness only
// against notes on file, and there are none). The ruling is that they are
// still refused on a host that prepares.
await writeFile(join(syncU, "resumes", "gamma.txt"), "Test Person\nGraduate Software Engineer\n\nSKILLS\nTypeScript\n", "utf8");
await writeFile(join(syncU, "resumes", "gamma.pdf"), "%PDF-1.4\n% an old resume\n%%EOF\n");
await writeFile(
  join(syncU, "cover-letters", "gamma.json"),
  JSON.stringify({
    id: "gamma",
    sender: { name: "Test Person", contact: "test@example.com" },
    recipient: "Hiring Manager",
    company: "Gamma Recruitment",
    job_title: "Graduate Software Engineer",
    date: "1 October 2026",
    greeting: "Dear Hiring Manager,",
    paragraphs: ["An old letter, written before research."],
    sign_off: "Yours sincerely,",
    source_of_truth_blocks: ["block:work-harbourlinetax"],
    generated_at: "2026-10-01T00:00:00.000Z",
    template: "classic",
  }),
  "utf8",
);
await scratchProfile("v", [{ id: "epsilon", company: "Epsilon Software", body: ACME_BODY, url: seekUrl(10) }]);

// sent1 went out a month ago.
await writeFile(
  join(syncT, "submission-ledger.json"),
  JSON.stringify({
    version: 1,
    entries: [
      {
        id: "e-sent1",
        company_key: "sigma software",
        title_key: "graduate software engineer",
        company: "Sigma Software",
        title: "Graduate Software Engineer",
        board: "seek",
        job_id: "sent1",
        board_job_id: "98000005",
        submitted_at: "2026-09-01T00:00:00.000Z",
        authorised_by: "operator",
      },
    ],
  }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { runMakeApplication } = await import("../src/make-application.js");
const { chooseForDocuments } = await import("../src/apply/autopilot.js");
const { packsInProgress, readPack, PENDING_FILE } = await import("../src/application-pack.js");
const { acquireModelRunLock, modelRunHolder } = await import("../src/apply/model-run-lock.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { readReviews } = await import("../src/apply/document-review.js");
const { localDay } = await import("../src/ai/usage.js");
type JobOpportunity = import("../src/types.js").JobOpportunity;
type MakeApplicationOptions = import("../src/make-application.js").MakeApplicationOptions;
type LetterCompiler = import("../src/render-cover-letter.js").LetterCompiler;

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

function about(request: StubRequest): "acme" | "other" {
  return /Acme Software/.test(request.user) ? "acme" : "other";
}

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
  "TypeScript, React, Python",
].join("\n");

const opening = (company: string): string =>
  `I am applying for the Graduate Software Engineer role at ${company}. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.`;
const ARGUMENT =
  "The advertisement describes a platform team building reporting tools for small accounting firms, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE = "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.";

/** Lambda's letters always have three paragraphs where the shape takes four, so the door refuses every one. */
const LETTER = (request: StubRequest): unknown => {
  if (about(request) === "acme") {
    return {
      letter_shape: "early-career",
      letter_paragraphs: [opening("Acme Software"), ARGUMENT, TESTING, `Acme Software has launched Ledgerline, a cloud reporting platform for accounting practices. ${CLOSE}`],
      fact_ids: ["F1"],
      close_fact_id: "F1",
    };
  }
  if (companyOf(request) === "Lambda Recruitment") {
    return { letter_shape: "early-career", letter_paragraphs: [opening("Lambda Recruitment"), ARGUMENT, CLOSE], fact_ids: [], close_fact_id: null };
  }
  return { letter_shape: "early-career", letter_paragraphs: [opening(companyOf(request)), ARGUMENT, TESTING, CLOSE], fact_ids: [], close_fact_id: null };
};

const APPROVE = { verdict: "approve", note: "Fine.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };

const SCORE = {
  fitness_score: 70,
  gap_analysis: "Nothing recorded shows Kubernetes.",
  ad_keywords_matched: ["TypeScript", "testing"],
  ad_keywords_missing: ["Kubernetes"],
  source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
  talking_points: [
    { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform where property clients view their reports." },
    { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage on a full-stack scheduling system." },
    { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated the company's Zapier workflows to self-hosted n8n." },
  ],
  score_breakdown: { requirement_count: 4, matched_count: 3, keyword_score: 40, metric_score: 30, metric_rationale: "Nothing in the ad is undershot." },
};

// No `answer` reply: a why-this-role request would be recorded as unexpected,
// which the last check reads.
const stub = stubModel({ research: RESEARCH, notes: NOTES, resume: RESUME, letter: LETTER, review: APPROVE, score: SCORE }, PAGES);

// The Greenhouse board, answered here; everything else goes to the stub, which
// refuses anything it does not know. Also the place a test looks at the world
// in the middle of a run: `duringNextCall` runs once, before the first request
// of the run that follows it.
const GH_API = "https://boards-api.greenhouse.io/v1/boards/echogh/jobs/4001?questions=true";
const GH_FORM = {
  id: 4001,
  title: "Graduate Software Engineer",
  questions: [
    { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
    { label: "Email", required: true, fields: [{ name: "email", type: "input_text" }] },
    { label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file" }] },
    { label: "Why do you want to work at Echo Recruitment?", required: true, fields: [{ name: "question_1", type: "textarea" }] },
  ],
};
let duringNextCall: (() => Promise<void>) | null = null;
const stubFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (duringNextCall !== null) {
    const look = duringNextCall;
    duringNextCall = null;
    await look();
  }
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === GH_API) {
    stub.calls.push("greenhouse form");
    return new Response(JSON.stringify(GH_FORM), { status: 200, headers: { "content-type": "application/json" } });
  }
  return stubFetch(input, init);
}) as typeof fetch;

// --- running it ----------------------------------------------------------------------------

/** The letter's TeX "compiled": a PDF written where pdflatex would put it. Never MiKTeX: its first run fetches packages. */
let compiled = 0;
const fakeCompile: LetterCompiler = async (dir, texFile) => {
  compiled += 1;
  await writeFile(join(dir, texFile.replace(/\.tex$/, ".pdf")), "%PDF-1.4\n% a test letter\n%%EOF\n");
  return { ok: true, log: "" };
};

/** Run make-application in this process, everything it prints kept. */
async function runMake(
  argv: string[],
  options: MakeApplicationOptions = { researchTransport: stub.research, compileLetter: fakeCompile },
): Promise<{ code: number; output: string }> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  const keep = (...args: unknown[]): void => {
    lines.push(args.map(String).join(" "));
  };
  console.log = keep;
  console.error = keep;
  try {
    const code = await runMakeApplication(argv, options);
    return { code, output: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

interface UsageRow {
  step: string;
  model: string;
}

/** The lines for answers: the reservations a call under the ceiling writes first are left out. */
async function usageLines(sync: string): Promise<UsageRow[]> {
  try {
    return (await readFile(join(sync, "ai-usage.jsonl"), "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageRow & { reserved_usd?: number })
      .filter((l) => l.reserved_usd === undefined);
  } catch {
    return [];
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

const stepsOf = (output: string): string[] =>
  output
    .split("\n")
    .filter((l) => l.startsWith("step: "))
    .map((l) => l.slice("step: ".length).trim());
const lastLine = (output: string): string => output.trimEnd().split("\n").slice(-1)[0] ?? "";
const pendingAt = (sync: string, id: string): string => join(sync, "applications", id, PENDING_FILE);

const t = await loadProfile("t");

try {
  console.log("\nA role made into a pack\n");
  {
    const before = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("before it is made, the autopilot's writer would reach it", before.chosen.some((c) => c.id === "acme"), JSON.stringify(before.chosen.map((c) => c.id)));

    let midRun: { held: string[]; chosen: string[]; skipped: Record<string, number>; marked: boolean; role: string | undefined } | null = null;
    duringNextCall = async () => {
      const held = await packsInProgress(syncT);
      const choice = await chooseForDocuments({ profile: t, syncRoot: syncT });
      midRun = {
        held: held.map((h) => h.id),
        chosen: choice.chosen.map((c) => c.id),
        skipped: choice.skipped,
        marked: existsSync(pendingAt(syncT, "acme")),
        role: held.find((h) => h.id === "acme")?.role,
      };
    };
    const mark = stub.calls.length;
    const run = await runMake(["--profile", "t", "acme"]);
    const calls = stub.calls.slice(mark);

    check("it exits 0", run.code === 0, run.output);
    check("it ends with the pack line", /"pack": "applications\/acme\/pack.json"/.test(run.output), run.output);
    check("and that line is the last thing it prints, with the count", lastLine(run.output) === '{"pack": "applications/acme/pack.json", "files": 7}', lastLine(run.output));
    check("it reports each step", ["research", "resume", "letter", "pack"].every((s) => run.output.includes(`step: ${s}`)));
    check("in order", stepsOf(run.output).join(",") === "research,resume,letter,answers,render,pack", stepsOf(run.output).join(","));
    check("a role a model scored is not scored again", !run.output.includes("step: score") && !calls.includes("score"), calls.join(","));
    check(
      "it asked for the research, the notes, the resume and the letter, and nothing else",
      calls.join(",") === `research,structure,page ${F1_URL},notes,resume,letter`,
      calls.join(","),
    );
    check("no review was asked for", !stub.calls.includes("review"));
    check("and none is recorded", (await readReviews(syncT)).acme === undefined);
    check("no form answer was written", !existsSync(join(syncT, "form-answers", "acme.json")));

    const pack = await readPack(syncT, "acme");
    const notes = await loadResearchNotes(syncT, "acme");
    check("pack.json holds seven files", pack?.files.length === 7, JSON.stringify(pack?.files.map((f) => f.kind)));
    check("made from the notes on file", notes !== null && pack?.research_digest === notes.digest);
    check("the letter PDF was rendered through the compiler", compiled === 1 && pack?.files.some((f) => f.kind === "letter-pdf") === true);
    const job = await readJson<JobOpportunity>(join(syncT, "jobs", "acme.json"));
    check(
      "the resume PDF was rendered by the render step and its name recorded",
      job !== null && job.resume_path !== "acme.pdf" && existsSync(join(syncT, "resumes", job.resume_path ?? "")),
      String(job?.resume_path),
    );

    const seen = midRun as { held: string[]; chosen: string[]; skipped: Record<string, number>; marked: boolean; role: string | undefined } | null;
    check("the role was held from before the first model call", seen !== null && seen.marked && seen.held.includes("acme"), JSON.stringify(seen));
    // Final review D4: the mark names the role, so it holds the role's other listings too.
    check("and the mark names the role it holds", seen !== null && seen.role === "Graduate Software Engineer", JSON.stringify(seen));
    // Held by its own id since Task 20 (apply/held.ts), ahead of the employer
    // rule, so the role reads as held for him rather than as its employer's.
    check(
      "and the autopilot's writer passed it over as held for him",
      seen !== null && !seen.chosen.includes("acme") && (seen.skipped.skipped_held_for_person ?? 0) >= 1,
      JSON.stringify(seen),
    );
    check("the pending mark is gone once pack.json holds the role", !existsSync(pendingAt(syncT, "acme")));
    check("nothing is in progress afterwards", (await packsInProgress(syncT)).length === 0);
    check("the model-run lock is released", (await modelRunHolder(syncT)) === null);
    const steps = (await usageLines(syncT)).map((u) => u.step);
    check("every paid call was research or writing, inside the ceiling", steps.length > 0 && steps.every((s) => s === "research" || s === "write"), steps.join(","));
  }

  console.log("\nMade again: nothing is paid for twice\n");
  {
    const mark = stub.calls.length;
    const usageMark = (await usageLines(syncT)).length;
    const again = await runMake(["--profile", "t", "acme"]);
    check("it exits 0 and packs again", again.code === 0 && lastLine(again.output).startsWith('{"pack": "applications/acme/pack.json"'), again.output);
    check("the model was asked nothing", stub.calls.length === mark, stub.calls.slice(mark).join(","));
    check("and no usage line was added", (await usageLines(syncT)).length === usageMark);
  }

  console.log("\nA role that cannot have one\n");
  {
    const mark = stub.calls.length;
    const low = await runMake(["--profile", "t", "low-score"]);
    check("a role under the threshold says why and exits 3", low.code === 3 && /under the tailoring threshold/.test(low.output), low.output);
    check("naming its score and the threshold", /scored 45/.test(low.output) && /60/.test(low.output), low.output);
    const reserved = await runMake(["--profile", "t", "reserved"]);
    check("a reserved role exits 3, saying so", reserved.code === 3 && /reserved/.test(reserved.output), reserved.output);
    const bare = await runMake(["--profile", "t", "noblocks"]);
    check("a role whose evaluation cites no evidence exits 3", bare.code === 3 && /cites no evidence/.test(bare.output), bare.output);
    const sent = await runMake(["--profile", "t", "sent1"]);
    check("a role already sent exits 3", sent.code === 3 && /already/.test(sent.output) && /ledger/.test(sent.output), sent.output);
    const unowned = await runMake(["--profile", "v", "epsilon"]);
    check("a profile no account owns exits 3", unowned.code === 3 && /no account owns/.test(unowned.output), unowned.output);
    const missing = await runMake(["--profile", "t", "no-such-role"]);
    check("a role with no advertisement exits 3", missing.code === 3 && /no advertisement/.test(missing.output), missing.output);
    check("none of them asked the model anything", stub.calls.length === mark, stub.calls.slice(mark).join(","));
    check(
      "or held or made anything",
      ["low-score", "reserved", "noblocks", "sent1", "no-such-role"].every((id) => !existsSync(join(syncT, "applications", id))),
    );
    check("and each released the lock", (await modelRunHolder(syncT)) === null);
  }

  console.log("\nWhat is not a role, and a run already going\n");
  {
    const traversal = await runMake(["--profile", "t", "../acme"]);
    check("a path is not a job id: exit 2", traversal.code === 2 && /not a job id/.test(traversal.output), traversal.output);
    const none = await runMake(["--profile", "t"]);
    check("no id: exit 2 with the usage", none.code === 2 && /usage/.test(none.output), none.output);
    const two = await runMake(["--profile", "t", "acme", "est"]);
    check("two ids: exit 2", two.code === 2, two.output);

    const other = await acquireModelRunLock(syncT, "ai-score --prepare (apply cycle)");
    const mark = stub.calls.length;
    const busy = await runMake(["--profile", "t", "est"]);
    check("while another run holds the lock: exit 4, naming it", busy.code === 4 && /ai-score --prepare/.test(busy.output), busy.output);
    check("having done nothing", stub.calls.length === mark && !existsSync(pendingAt(syncT, "est")));
    check("and the other run still holds it", (await modelRunHolder(syncT))?.holder === "ai-score --prepare (apply cycle)");
    await other.release();
  }

  console.log("\nAn estimate is scored first; no pdflatex leaves the letter PDF out\n");
  {
    // A pdflatex that is not there, as on the Pi, and the real compiler asked.
    process.env.PDFLATEX = join(root, "no-such-pdflatex");
    const mark = stub.calls.length;
    const usageMark = (await usageLines(syncT)).length;
    const run = await runMake(["--profile", "t", "est"], { researchTransport: stub.research });
    delete process.env.PDFLATEX;
    const calls = stub.calls.slice(mark);
    check("it exits 0", run.code === 0, run.output);
    check("scoring is its first step", stepsOf(run.output)[0] === "score" && stepsOf(run.output).join(",") === "score,research,resume,letter,answers,render,pack", stepsOf(run.output).join(","));
    check("an agency is not searched for: score, its resume, then notes, resume, letter", calls.join(",") === "score,resume,notes,resume,letter", calls.join(","));
    const job = await readJson<JobOpportunity>(join(syncT, "jobs", "est.json"));
    check("the evaluation is now a model's", job?.scored_by === "api-key:gpt-4.1" && job.resume_written_by === "api-key:gpt-5.5", `${String(job?.scored_by)} ${String(job?.resume_written_by)}`);
    const pack = await readPack(syncT, "est");
    check("the pack lists six files, no letter PDF", pack?.files.length === 6 && !pack.files.some((f) => f.kind === "letter-pdf"), JSON.stringify(pack?.files.map((f) => f.kind)));
    check("the run says the letter PDF was not made, and the pack line counts six", /letter PDF/.test(run.output) && lastLine(run.output) === '{"pack": "applications/est/pack.json", "files": 6}', run.output);
    // The door requires a model score at or above the threshold to carry a
    // resume, so scoring writes one: that step is writing, inside the ceiling
    // (ruling 384), and nothing of it is filed under `score`.
    const added = (await usageLines(syncT)).slice(usageMark).map((u) => u.step);
    check("the score step, its resume included, is filed under write", added.slice(0, 2).join(",") === "write,write", added.join(","));
    check("and nothing the run paid for escapes the ceiling", added.length === 5 && added.every((s) => s === "research" || s === "write"), added.join(","));
  }

  console.log("\nA run that fails clears its hold\n");
  {
    const run = await runMake(["--profile", "t", "lambda"]);
    check("a letter refused three times ends the run, exit 1, saying so", run.code === 1 && /the letter was refused three times/.test(run.output), run.output);
    check("the reason is on the make-application line", /^make-application: .*refused three times/m.test(run.output), run.output);
    check("no pack was made", (await readPack(syncT, "lambda")) === null);
    check("the hold is cleared", !existsSync(pendingAt(syncT, "lambda")) && (await packsInProgress(syncT)).length === 0);
    check("and the lock released", (await modelRunHolder(syncT)) === null);
  }

  console.log("\nThe day's ceiling\n");
  {
    // The ceiling is the host's (22 October 2026): t's spending so far is taken
    // off it, so u's $4.80 is the whole of the day.
    await rm(join(syncT, "ai-usage.jsonl"), { force: true });
    // $4.80 already spent on writing today: 160,000 completion tokens of gpt-5.5.
    await appendFile(
      join(syncU, "ai-usage.jsonl"),
      `${JSON.stringify({ at: today, profile: "u", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 160_000, ok: true, web_search_calls: null })}\n`,
      "utf8",
    );
    const mark = stub.calls.length;
    const run = await runMake(["--profile", "u", "gamma"]);
    check("a spent ceiling ends the run by name, exit 1", run.code === 1 && /spent \$4\.80 of its \$5\.00 ceiling/.test(run.output), run.output);
    check("a role a model scored skips the score step and stops at preparing", !run.output.includes("step: score") && !/before scoring/.test(run.output), run.output);
    check("nothing was asked of the model", stub.calls.length === mark, stub.calls.slice(mark).join(","));
    check("no old-style documents were packed", (await readPack(syncU, "gamma")) === null && !existsSync(pendingAt(syncU, "gamma")));

    const usageMark = (await usageLines(syncU)).length;
    const estimate = await runMake(["--profile", "u", "upsilon"]);
    check(
      "an estimate's score step asks the ceiling first and stops before scoring, by name",
      estimate.code === 1 && /stopped before scoring/.test(estimate.output) && /spent \$4\.80 of its \$5\.00 ceiling/.test(estimate.output),
      estimate.output,
    );
    check("having asked the model nothing and printed no score step", stub.calls.length === mark && !estimate.output.includes("step: score"), stub.calls.slice(mark).join(","));
    check("or recorded any spend", (await usageLines(syncU)).length === usageMark);
    check("its evaluation is still the estimate, and nothing is held", (await readJson<JobOpportunity>(join(syncU, "jobs", "upsilon.json")))?.scored_by === "deterministic-lexical" && !existsSync(join(syncU, "applications", "upsilon")));
    // And taken away again: it would stop t's runs below as well.
    await rm(join(syncU, "ai-usage.jsonl"), { force: true });
  }

  console.log("\nA Greenhouse ad: its form, read without a browser\n");
  {
    const mark = stub.calls.length;
    const run = await runMake(["--profile", "t", "gh"]);
    const calls = stub.calls.slice(mark);
    check("it exits 0", run.code === 0, run.output);
    check("the form was read from the board's published API", calls.includes("greenhouse form"), calls.join(","));
    const plan = await readJson<{ source: string; plan_hash?: string; fields: Array<{ question: string }> }>(join(syncT, "apply-plans", "gh.json"));
    check("and a plan written as the apply step writes one", plan?.source === "ats-api" && typeof plan.plan_hash === "string" && plan.fields.length === 4, JSON.stringify(plan));
    const answers = await readFile(join(syncT, "applications", "gh", "Application answers.md"), "utf8").catch(() => "");
    check("the answers file is that form's questions", /published form/.test(answers) && /Why do you want to work at Echo Recruitment\?/.test(answers), answers);
    check(
      "a why-this-role question is his to answer, beside his own line",
      /## Yours to answer[\s\S]*Why do you want to work at Echo Recruitment\?[\s\S]*Your own words, from your record: I want to build software/.test(answers),
      answers,
    );
    check("and nothing drafted one", !existsSync(join(syncT, "form-answers", "gh.json")));
  }

  console.log("\nThe ledger and the autopilot's authorisations are read again before the pack (final review C2)\n");
  {
    // Final review C2: the autopilot passed its last hold check for a role and
    // began sending it; Danny pressed the button on the same role; the ledger
    // had no row yet, so the run started; the autopilot submitted; minutes
    // later pack.json landed for a sent role and the vault pull copied it.
    const ledgerFile = join(syncT, "submission-ledger.json");
    const authFile = join(syncT, "apply-authorisations.json");
    const ledgerBefore = await readFile(ledgerFile, "utf8");
    const sentRow = (jobId: string, company: string): object => ({
      id: `e-${jobId}`,
      company_key: company.toLowerCase(),
      title_key: "graduate software engineer",
      company,
      title: "Graduate Software Engineer",
      board: "seek",
      job_id: jobId,
      board_job_id: "98000099",
      submitted_at: new Date().toISOString(),
      authorised_by: "policy",
    });
    const withRow = async (row: object): Promise<void> => {
      const ledger = JSON.parse(await readFile(ledgerFile, "utf8")) as { version: number; entries: object[] };
      await writeFile(ledgerFile, JSON.stringify({ ...ledger, entries: [...ledger.entries, row] }), "utf8");
    };
    const policyAuth = (jobId: string, at: Date): object => ({
      job_id: jobId,
      authorised_at: at.toISOString(),
      resolutions: [],
      requires_handover: false,
      plan_hash: "h",
      form_url: "https://www.seek.com.au/job/98000099/apply",
      authorised_by: "policy",
      policy_hash: "p",
    });

    // The autopilot's send of this very role lands while the run works.
    duringNextCall = async () => withRow(sentRow("race-id", "Mu Recruitment"));
    const byId = await runMake(["--profile", "t", "race-id"]);
    check("a role the autopilot sent while it was being made is not packed: exit 3", byId.code === 3 && (await readPack(syncT, "race-id")) === null, byId.output);
    check("the reason names the ledger, at the last moment before the pack", /^make-application: the submission ledger recorded an application for race-id while this one was being made/m.test(byId.output) && stepsOf(byId.output).includes("render") && !stepsOf(byId.output).includes("pack"), byId.output);
    check("and the hold is cleared", !existsSync(pendingAt(syncT, "race-id")));

    // ... or of another listing of the same role, under another id.
    duringNextCall = async () => withRow(sentRow("race-key-seek", "Nu Recruitment"));
    const byKey = await runMake(["--profile", "t", "race-key"]);
    check(
      "nor one whose other listing the autopilot sent, by employer and role",
      byKey.code === 3 && (await readPack(syncT, "race-key")) === null && /listed as race-key-seek, while this one was being made/.test(byKey.output),
      byKey.output,
    );

    // The autopilot authorised this role while the run worked: its send may
    // not have reached the ledger yet.
    duringNextCall = async () => writeFile(authFile, JSON.stringify({ "race-auth": policyAuth("race-auth", new Date()) }), "utf8");
    const authed = await runMake(["--profile", "t", "race-auth"]);
    check("nor one a policy authorised while it was being made", authed.code === 3 && (await readPack(syncT, "race-auth")) === null, authed.output);
    check("the reason says the autopilot may be sending it", /^make-application: the autopilot authorised this role at .* while this one was being made, and may be sending it/m.test(authed.output), authed.output);

    // ... or another listing of it.
    duringNextCall = async () => writeFile(authFile, JSON.stringify({ "race-copy-jora": policyAuth("race-copy-jora", new Date()) }), "utf8");
    const copyAuthed = await runMake(["--profile", "t", "race-copy"]);
    check(
      "nor one whose other listing a policy authorised, by employer and role",
      copyAuthed.code === 3 && (await readPack(syncT, "race-copy")) === null && /listed as race-copy-jora,/.test(copyAuthed.output),
      copyAuthed.output,
    );

    // Authorised two minutes before the button was pressed: the send may be
    // going now, so nothing is spent on it.
    await writeFile(authFile, JSON.stringify({ inflight: policyAuth("inflight", new Date(Date.now() - 2 * 60_000)) }), "utf8");
    const mark = stub.calls.length;
    const inflight = await runMake(["--profile", "t", "inflight"]);
    check("a role the autopilot authorised minutes ago exits 3 before anything is spent", inflight.code === 3 && stub.calls.length === mark, `${inflight.output} ${stub.calls.slice(mark).join(",")}`);
    check("and nothing was held", !existsSync(join(syncT, "applications", "inflight")));

    // An old authorisation is not a send in flight: a role made again goes on.
    await writeFile(authFile, JSON.stringify({ acme: policyAuth("acme", new Date(Date.now() - 2 * 86_400_000)) }), "utf8");
    const old = await runMake(["--profile", "t", "acme"]);
    check("an authorisation from two days ago stops nothing", old.code === 0, old.output);

    // A file that will not read is never read as no authorisation.
    await writeFile(authFile, "{ not json", "utf8");
    const markTorn = stub.calls.length;
    const torn = await runMake(["--profile", "t", "torn-auth"]);
    check("an authorisations file that will not read stops the run before anything is spent", torn.code === 1 && /apply-authorisations\.json/.test(torn.output) && stub.calls.length === markTorn, torn.output);

    await rm(authFile, { force: true });
    await writeFile(ledgerFile, ledgerBefore, "utf8");
  }

  console.log("\nHolds in progress, as the autopilot reads them\n");
  {
    const dir = join(syncT, "applications", "ghost");
    await mkdir(dir, { recursive: true });
    // A mark from a run that died: no lock is held now.
    await writeFile(join(dir, PENDING_FILE), JSON.stringify({ id: "ghost", company: "Ghost Software", made_at: "2026-10-20T00:00:00.000Z", run_since: "2026-10-20T00:00:00.000Z" }), "utf8");
    check("a mark whose run is gone holds nothing", (await packsInProgress(syncT)).length === 0);
    const lock = await acquireModelRunLock(syncT, "make-application (test)");
    const since = (await modelRunHolder(syncT))?.since ?? "";
    check("nor while a different run holds the lock", (await packsInProgress(syncT)).length === 0);
    await writeFile(join(dir, PENDING_FILE), JSON.stringify({ id: "ghost", company: "Ghost Software", made_at: "2026-10-21T00:00:00.000Z", run_since: since }), "utf8");
    const live = await packsInProgress(syncT);
    check("a mark whose run holds the lock holds its role", live.length === 1 && live[0]?.id === "ghost" && live[0]?.company === "Ghost Software", JSON.stringify(live));
    await lock.release();
    check("and stops holding when that run lets go", (await packsInProgress(syncT)).length === 0);

    // Since the Task 20 round-2 ruling a mark that will not read holds its own
    // role, whatever the lock says, and stops nothing: it never reads as
    // nothing held, and it costs one role rather than every send.
    await writeFile(join(dir, PENDING_FILE), "{ not json", "utf8");
    const torn = await packsInProgress(syncT);
    check(
      "a mark that will not read holds its own role, never reads as nothing held",
      JSON.stringify(torn) === JSON.stringify([{ id: "ghost", company: "", made_at: "", state: "unreadable-pending" }]),
      JSON.stringify(torn),
    );
    const choice = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("and the autopilot's choice carries on, naming it", choice.unreadable_packs.join() === "ghost", JSON.stringify(choice.unreadable_packs));
    await rm(dir, { recursive: true, force: true });
  }

  console.log("\nFrom the command line, under its lock\n");
  {
    // No provider key and no router, set empty so the repository's .env cannot
    // fill them: nothing a child does can reach a model or the web.
    const env = { ...process.env, OPENAI_API_KEY: "", SEEKER_FALLBACK_AI_URL: "", SEEKER_FALLBACK_AI_MODEL: "" };
    const cli = (id: string): { status: number | null; out: string } => {
      const r = spawnSync(process.execPath, ["--import", "tsx", join("src", "make-application.ts"), "--profile", "t", id], {
        cwd: PIPELINE_DIR,
        env,
        encoding: "utf8",
        windowsHide: true,
      });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const low = cli("low-score");
    check("a refusal from the command line exits 3 with the reason", low.status === 3 && /^make-application: .*under the tailoring threshold/m.test(low.out), low.out);
    check("and leaves the lock free", (await modelRunHolder(syncT)) === null);
    const keyless = cli("est2");
    check("a role to score on a host with no key exits 3, naming the key", keyless.status === 3 && /provider key/.test(keyless.out), keyless.out);

    // On the Pi scoring is left to his Claude Code session. The setting is read
    // once when a process starts, so it is written here only for the child.
    await writeFile(join(root, "config", "seeker.json"), JSON.stringify({ judgementBy: "claude-code" }), "utf8");
    const session = cli("est2");
    await rm(join(root, "config", "seeker.json"));
    check("with judgementBy claude-code, an estimate exits 3, naming the session", session.status === 3 && /Claude Code session/.test(session.out), session.out);
    check("and nothing was held", !existsSync(join(syncT, "applications", "est2")));
  }
} finally {
  globalThis.fetch = stubFetch;
  stub.restore();
}

check("the stub was never asked anything it did not know", !stub.calls.some((c) => c.startsWith("unexpected")), stub.calls.join(","));

await rm(root, { recursive: true, force: true }).catch(() => undefined);
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
