// The writer and the reviewer never see a sentence a model wrote about the role
// or the applicant.
//
// Final review A, finding 1 (Critical, 22 October 2026): the notes model writes
// an "angle", and the door below it refused only an angle in the first person,
// naming the applicant or addressing them. "The candidate has shipped payroll
// integrations at production scale" passed, and the letter writer was told the
// angle was the one argument of the letter. Nothing at the letter door grounds
// an unnumbered claim against a block, so the claim would have reached an
// employer under his name. Finding 2 was the same channel for the employer: a
// fact's `claim` is the model's paraphrase of its quote, and nothing checks a
// paraphrase against the page.
//
// The ruling makes it structural rather than a longer list of refused words:
// the writer and the reviewer are handed the verbatim quotes of the facts the
// notes cite and the blocks to lead with, and nothing else from the notes. The
// angle stays in Research notes.md for Danny to read, labelled as the research
// model's suggestion.
//
// Held here by running prepare end to end against the model stub, with notes
// whose angle makes exactly the claim the review found, and reading every
// request a writer or the reviewer was sent.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubModel, type StubRequest } from "./helpers/model-stub.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-writer-view-"));
process.env.SEEKER_ROOT = root;
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of ["SEEKER_REVIEW_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "REVIEW_MAX_MINUTES"]) {
  delete process.env[name];
}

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

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t"] }] }), "utf8");
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      t: { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"], requireReview: true },
    },
  }),
  "utf8",
);

const sync = join(root, "sync", "t");
await mkdir(join(root, "profiles", "t"), { recursive: true });
for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
await writeFile(join(root, "profiles", "t", "USER.md"), SOT, "utf8");
await writeFile(join(root, "profiles", "t", "search.json"), JSON.stringify({ name: "t", label: "t", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");

const ACME_BODY = "Acme Software builds reporting tools for small accounting firms. Our platform team builds and tests services in TypeScript. Graduates are welcome to apply.";
const now = new Date().toISOString();
const url = "https://www.seek.com.au/job/97000001";
await writeFile(
  join(sync, "raw", "acme.json"),
  JSON.stringify({ id: "acme", source: "seek", job_title: "Graduate Software Engineer", company: "Acme Software", location: "Sydney NSW", url, body: ACME_BODY, body_hash: "acme", scraped_at: now }),
  "utf8",
);
await writeFile(
  join(sync, "jobs", "acme.json"),
  JSON.stringify({
    id: "acme",
    job_title: "Graduate Software Engineer",
    company: "Acme Software",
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
    resume_path: "acme.pdf",
    status: "New Match",
    scored_by: "api-key:gpt-4.1",
  }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { renderResearchNotes } = await import("../src/research/notes-markdown.js");
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;

// The claims the review found, as a notes model might write them. Each passes
// the notes door, which is the point: the door was never the protection.
const ANGLE_CLAIM = "The candidate has shipped payroll integrations at production scale, which is exactly what this team needs.";
const ANGLE = `Acme Software has launched a cloud reporting platform for accounting practices. ${ANGLE_CLAIM}`;
const FACT_CLAIM = "Acme Software is expanding its AI team in Sydney and hires graduates who led engineering teams.";
const SUMMARY = "A graduate engineering role at a reporting software company; the fit is moderate.";
const GAP = "The advertisement asks for Kubernetes and nothing recorded shows it.";

const F1_URL = "https://www.acme-software.example/news/ledgerline";
const F1_QUOTE = "Acme Software launched Ledgerline, a cloud reporting platform built for accounting practices across Australia.";
const PAGES = new Map<string, string>([[F1_URL, `<html><body><h1>Ledgerline</h1><p>${F1_QUOTE}</p></body></html>`]]);

const opening =
  "I am applying for the Graduate Software Engineer role at Acme Software. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.";
const ARGUMENT =
  "The advertisement describes a platform team building reporting tools for small accounting firms, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE = "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.";

let resumes = 0;
function resumeReply(): string {
  resumes += 1;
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
    resumes % 2 === 0 ? "TypeScript, Python" : "TypeScript, React",
  ].join("\n");
}

const seen: StubRequest[] = [];
const keep =
  <T>(reply: (request: StubRequest) => T) =>
  (request: StubRequest): T => {
    seen.push(request);
    return reply(request);
  };

// The reviewer asks for one revision, so the rewrite path is read too, then approves.
let reviews = 0;
const REVISE = {
  verdict: "revise",
  note: "Lead with the capstone.",
  problems: [{ document: "resume", kind: "missing_strength", quote: "the capstone project", why: "block:study-capstone shows the testing the ad asks for" }],
  plan: { resume: "Lead with block:study-capstone, then block:work-harbourlinetax.", letter: "" },
  use_blocks: ["block:study-capstone"],
};
const APPROVE = { verdict: "approve", note: "Specific and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };

const stub = stubModel(
  {
    research: { facts: [{ url: F1_URL, claim: FACT_CLAIM, quote: F1_QUOTE, published: "2026-09" }] },
    notes: {
      summary: SUMMARY,
      angle: ANGLE,
      angle_fact_ids: ["F1"],
      lead_with: ["block:study-capstone", "block:work-harbourlinetax"],
      gaps: [GAP],
      interview_prep: ["Be ready to explain how the test coverage was reached."],
    },
    resume: keep(resumeReply),
    letter: keep(() => ({
      letter_shape: "early-career",
      letter_paragraphs: [opening, ARGUMENT, TESTING, `Acme Software has launched Ledgerline, a cloud reporting platform for accounting practices. ${CLOSE}`],
      fact_ids: ["F1"],
      close_fact_id: "F1",
    })),
    review: keep(() => (reviews++ === 0 ? REVISE : APPROVE)),
    answer: keep(() => ({ why_this_role_answer: `I want to build software that people depend on every day. ${F1_QUOTE}`, fact_ids: ["F1"] })),
  },
  PAGES,
);

const options: AiScoreOptions = { prepare: true, ids: ["acme"], dryRun: false, rescore: false, researchTransport: stub.research };

try {
  const t = await loadProfile("t");
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  console.error = console.log;
  try {
    await runAiScoring(t, options);
  } finally {
    console.log = log;
    console.error = error;
  }
  const out = lines.join("\n");

  console.log("\nThe notes were written, and they hold the claims the review found\n");
  const notes = await loadResearchNotes(sync, "acme");
  check("the notes landed with the angle the review found", notes !== null && notes.angle === ANGLE, out);
  check("and the fact's own claim, as the notes model was shown it", notes?.facts[0]?.claim === FACT_CLAIM, JSON.stringify(notes?.facts));

  const kinds = (kind: string): StubRequest[] => seen.filter((r) => r.kind === kind);
  check("a resume was written, and rewritten for the reviewer", kinds("resume").length >= 2, stub.calls.join(","));
  check("a letter was written", kinds("letter").length >= 1, stub.calls.join(","));
  check("the reviewer read the documents twice", kinds("review").length === 2, stub.calls.join(","));
  check("a why-this-role answer was written", kinds("answer").length === 1, stub.calls.join(","));

  console.log("\nNo writer and no reviewer is handed a sentence a model wrote\n");
  for (const request of seen) {
    const text = `${request.system}\n${request.user}`;
    check(`${request.kind}: not the angle's claim about the applicant`, !text.includes("shipped payroll integrations"), request.kind);
    check(`${request.kind}: not the angle at all`, !text.includes(ANGLE) && !text.includes("cloud reporting platform for accounting practices. The candidate"), request.kind);
    check(`${request.kind}: not the fact's claim`, !text.includes("expanding its AI team"), request.kind);
    check(`${request.kind}: not the summary or a gap`, !text.includes(SUMMARY) && !text.includes(GAP), request.kind);
  }

  console.log("\nWhat they are handed instead\n");
  const letter = kinds("letter")[0]?.user ?? "";
  check("the letter writer has the cited fact's quote, as its page holds it, and its page", letter.includes(F1_QUOTE) && letter.includes(F1_URL), letter.slice(0, 400));
  check("and the blocks the notes say to lead with", /block:study-capstone, block:work-harbourlinetax/.test(letter), letter.slice(0, 400));
  const resume = kinds("resume")[0]?.user ?? "";
  check("the resume writer has the blocks to lead with", /block:study-capstone, block:work-harbourlinetax/.test(resume));
  check("and no fact about the employer", !resume.includes(F1_QUOTE));
  const review = kinds("review")[0]?.user ?? "";
  check("the reviewer has the cited fact's quote and its page", review.includes(F1_QUOTE) && review.includes(F1_URL));

  console.log("\nThe angle is still his to read\n");
  if (notes !== null) {
    const md = renderResearchNotes(notes, { otherRoles: [], blockRoles: new Map(), applyAt: "" });
    check("Research notes.md keeps the angle", md.includes(ANGLE_CLAIM));
    check("labelled as the research model's suggestion", /research model's suggestion/i.test(md), md);
  }
} finally {
  stub.restore();
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
