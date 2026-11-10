// score:ai --prepare on Danny's Claude subscription: research, writing and the
// review through the CLI, with no API key on the host.
//
// The design (docs/superpowers/specs/2026-10-23-claude-cli-route-design.md,
// items 4 to 7). What is held here:
//
// - research is one CLI call with WebSearch alone, asked for the facts, their
//   quotes and their pages; every fact still goes through Seeker's own checks:
//   a page that is not the employer's is dropped unread, a quote not on its page
//   is dropped, and each is named;
// - a page the CLI names on an internal or private address is never read: not
//   the router, not the link-local metadata address, not a host of the
//   employer's name that resolves into the LAN, and not a public page that
//   redirects there. Only Seeker's own guarded fetch reads a page;
// - the notes, the resume and the letter are written on the write model, and
//   the reviewer is the review model, each recorded as `claude-cli:<model>`;
// - every call is recorded at no cost, and a day whose dollar ceiling is spent
//   does not stop a call that costs nothing;
// - Claude's usage limit stops the run cleanly: one line, the roles wait, and
//   the run exits as the ceiling's stop does;
// - Claude answers the way it does in practice: the research facts in a fenced
//   block between sentences, the notes as prose then a bare object, a notice
//   printed before the CLI's own JSON. Each is still read;
// - the documents record the model that answered, from the CLI's modelUsage,
//   not the alias that was asked for;
// - a profile not on the list gets nothing from the CLI.
//
// Nothing here runs a real CLI or reads the real web: spawn is replaced, and
// research reads the pages below through the transport the test hands it.

import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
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

const root = await mkdtemp(join(tmpdir(), "seeker-claude-prepare-"));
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
    claudeCliProfiles: ["t", "u"],
    claudeCli: { score: "sonnet", research: "sonnet", write: "opus", review: "opus" },
  }),
  "utf8",
);
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "friend", "u"] }] }), "utf8");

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

async function scratchProfile(slug: string, roles: Array<{ id: string; company: string; body: string; jobId: string }>): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), SOT, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const now = new Date().toISOString();
  for (const role of roles) {
    const url = `https://www.seek.com.au/job/${role.jobId}`;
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
        scored_by: "claude-cli:sonnet",
      }),
      "utf8",
    );
  }
  return sync;
}

const ACME_BODY = "Acme Software builds reporting tools for small accounting firms. Our platform team builds and tests services in TypeScript. Graduates are welcome to apply.";
const AGENCY_BODY = "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript.";
// An advertisement the API refuses outright, as one too long for the model is.
// Two more whose letter, and whose resume, the API refuses.
const ETA_BODY = "Eta Software builds reporting tools for accountants. Our platform team builds and tests services in TypeScript. Graduates are welcome.";
const THETA_BODY = "Theta Software builds reporting tools for accountants. Our platform team builds and tests services in TypeScript. Graduates are welcome.";
const DELTA_BODY = "Delta Recruitment is hiring a graduate engineer for a client to build and test reporting tools in TypeScript.";
const softwareBody = (name: string): string =>
  `${name} Software builds reporting tools for accountants. Our platform team builds and tests services in TypeScript. Graduates are welcome.`;
// Acme roles told apart by one sentence of their advertisement, which every
// request for the role carries: the test answers that role's calls itself.
const marked = (place: string): string => `${ACME_BODY} The team sits in the ${place} building.`;
const syncT = await scratchProfile("t", [
  { id: "acme", company: "Acme Software", body: ACME_BODY, jobId: "98000001" },
  { id: "beta", company: "Beta Recruitment", body: AGENCY_BODY, jobId: "98000002" },
  { id: "delta", company: "Delta Recruitment", body: DELTA_BODY, jobId: "98000004" },
  { id: "acme2", company: "Acme Software", body: ACME_BODY, jobId: "98000005" },
  { id: "eta", company: "Eta Software", body: ETA_BODY, jobId: "98000006" },
  { id: "acme3", company: "Acme Software", body: ACME_BODY, jobId: "98000007" },
  { id: "theta", company: "Theta Software", body: THETA_BODY, jobId: "98000008" },
  { id: "acme4", company: "Acme Software", body: ACME_BODY, jobId: "98000009" },
  // A review whose revision the API refuses (re-review 3 Important 1).
  { id: "rvletter", company: "Acme Software", body: marked("Marlowe"), jobId: "98000011" },
  { id: "acme5", company: "Acme Software", body: ACME_BODY, jobId: "98000012" },
  { id: "rvresume", company: "Acme Software", body: marked("Kestrel"), jobId: "98000013" },
  { id: "acme6", company: "Acme Software", body: ACME_BODY, jobId: "98000014" },
  { id: "rvreview", company: "Acme Software", body: marked("Osprey"), jobId: "98000015" },
  { id: "acme7", company: "Acme Software", body: ACME_BODY, jobId: "98000016" },
  // Refusals counted per role (re-review 3 Minor 1).
  { id: "zeta", company: "Zeta Software", body: softwareBody("Zeta"), jobId: "98000017" },
  { id: "iota", company: "Iota Software", body: softwareBody("Iota"), jobId: "98000018" },
  { id: "lambda", company: "Lambda Software", body: softwareBody("Lambda"), jobId: "98000019" },
  { id: "acme8", company: "Acme Software", body: ACME_BODY, jobId: "98000020" },
  { id: "mu", company: "Mu Software", body: softwareBody("Mu"), jobId: "98000021" },
  { id: "nu", company: "Nu Software", body: softwareBody("Nu"), jobId: "98000022" },
  { id: "acme9", company: "Acme Software", body: ACME_BODY, jobId: "98000023" },
  { id: "xi", company: "Xi Software", body: softwareBody("Xi"), jobId: "98000024" },
  { id: "omicron", company: "Omicron Software", body: softwareBody("Omicron"), jobId: "98000025" },
  { id: "rvnest", company: "Acme Software", body: marked("Bittern"), jobId: "98000026" },
  { id: "rho", company: "Rho Software", body: softwareBody("Rho"), jobId: "98000027" },
  // --letters-only and the standalone review (re-review 3 Minor 3).
  { id: "loone", company: "Acme Software", body: marked("Heron"), jobId: "98000028" },
  { id: "lotwo", company: "Acme Software", body: marked("Plover"), jobId: "98000029" },
  { id: "srone", company: "Acme Software", body: marked("Egret"), jobId: "98000030" },
  { id: "srtwo", company: "Acme Software", body: ACME_BODY, jobId: "98000031" },
  { id: "srthree", company: "Acme Software", body: marked("Gannet"), jobId: "98000032" },
]);
// A profile with a reason recorded for software roles, so prepare asks for
// the why-this-role answer.
const syncU = await scratchProfile("u", [{ id: "kappa", company: "Acme Software", body: ACME_BODY, jobId: "98000010" }]);
await writeFile(
  join(root, "profiles", "u", "USER.md"),
  SOT.replace("- Availability:", "- Motivation, for software roles: I want to build software that accounting practices rely on every day.\n- Availability:"),
  "utf8",
);
await scratchProfile("friend", [{ id: "gamma", company: "Gamma Recruitment", body: AGENCY_BODY, jobId: "98000003" }]);

// Another account has spent past today's dollar ceiling, on the key, before
// the key went: the ceiling is one total for the host.
await mkdir(join(root, "sync", "other"), { recursive: true });
const { localDay } = await import("../src/ai/usage.js");
const today = localDay(new Date());
await appendFile(
  join(root, "sync", "other", "ai-usage.jsonl"),
  `${JSON.stringify({ at: today, profile: "other", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 400_000, completion_tokens: 200_000, ok: true, web_search_calls: null })}\n`,
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
const { useClaudeCliSpawn, resetClaudeCliBreaker } = await import("../src/ai/claude-cli.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { loadEmployerFacts } = await import("../src/research/employer-facts.js");
const { readReviews } = await import("../src/apply/document-review.js");
const { readAttempts } = await import("../src/apply/auto-review.js");
const { writingBudget } = await import("../src/spend.js");
const { CONFIG, coerceClaudeCli } = await import("../src/config.js");
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;
type JobOpportunity = import("../src/types.js").JobOpportunity;
type CoverLetterRecord = import("../src/cover-letter.js").CoverLetterRecord;
type UsageLine = import("../src/ai/usage.js").UsageLine;

// --- the web, as research reads it -------------------------------------------------------

const F1_URL = "https://www.acme-software.example/news/ledgerline";
const F1_QUOTE = "Acme Software launched Ledgerline, a cloud reporting platform built for accounting practices across Australia.";
const F2_URL = "https://www.business-news.example/acme-raises";
const F2_QUOTE = "Acme Software raised forty million dollars from investors to expand its reporting products overseas.";
const F3_URL = "https://www.acme-software.example/about";
const F3_QUOTE = "Acme Software employs more than five hundred engineers across its offices in Sydney and Melbourne.";
// What a page carrying a prompt could steer a model to name: the router this
// install runs, the link-local metadata address, a host with the employer's
// name that resolves into the LAN, and a public page of theirs that redirects
// there.
const ROUTER_URL = "http://omniroute:20128/v1/models";
const METADATA_URL = "http://169.254.169.254/latest/meta-data/";
const LAN_URL = "http://acme-software.internal/news/ledgerline";
const BOUNCE_URL = "https://www.acme-software.example/go/ledgerline";
const INTERNAL_QUOTE = "Acme Software launched Ledgerline, a cloud reporting platform built for accounting practices across Australia.";
const PAGES = new Map<string, string>([
  [F1_URL, `<html><body><h1>Ledgerline</h1><p>${F1_QUOTE}</p></body></html>`],
  [F2_URL, `<html><body><p>${F2_QUOTE}</p></body></html>`],
  [F3_URL, "<html><body><p>Acme Software builds reporting tools for accountants.</p></body></html>"],
]);
const pagesRead: string[] = [];
const transport = {
  deps: {
    // The employer's LAN namesake resolves to a private address, as an
    // internal host does; everything else to a public one.
    lookup: async (host: string) => [{ address: host === "acme-software.internal" ? "10.0.0.7" : "93.184.216.34" }],
    fetch: (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
      pagesRead.push(url);
      if (url === BOUNCE_URL) return new Response(null, { status: 302, headers: { location: LAN_URL } });
      const page = PAGES.get(url);
      return page === undefined ? new Response("", { status: 404 }) : new Response(page, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch,
  },
  throttle: { sleep: async (): Promise<void> => undefined, clock: (): number => 0 },
};

// --- what Claude answers -----------------------------------------------------------------

const FACTS = {
  facts: [
    { url: F1_URL, claim: "Acme Software launched Ledgerline, a cloud reporting platform for accounting practices.", quote: F1_QUOTE, published: "2026-09" },
    { url: F2_URL, claim: "Acme Software raised funding to expand overseas.", quote: F2_QUOTE, published: "2026-08" },
    { url: F3_URL, claim: "Acme Software employs more than five hundred engineers.", quote: F3_QUOTE, published: null },
    { url: ROUTER_URL, claim: "Acme Software launched Ledgerline.", quote: INTERNAL_QUOTE, published: null },
    { url: METADATA_URL, claim: "Acme Software launched Ledgerline.", quote: INTERNAL_QUOTE, published: null },
    { url: LAN_URL, claim: "Acme Software launched Ledgerline.", quote: INTERNAL_QUOTE, published: null },
    { url: BOUNCE_URL, claim: "Acme Software launched Ledgerline, a reporting platform.", quote: INTERNAL_QUOTE, published: null },
  ],
};

const NOTES = (user: string): unknown =>
  /Acme Software/.test(user)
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
  "TypeScript, React",
].join("\n");

const opening = (company: string): string =>
  `I am applying for the Graduate Software Engineer role at ${company}. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.`;
const ARGUMENT =
  "The advertisement describes a platform team building reporting tools for small accounting firms, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE = "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.";
const LETTER = {
  letter_shape: "early-career",
  letter_paragraphs: [opening("Acme Software"), ARGUMENT, TESTING, `Acme Software has launched Ledgerline, a cloud reporting platform for accounting practices. ${CLOSE}`],
  fact_ids: ["F1"],
  close_fact_id: "F1",
};
const APPROVE = { verdict: "approve", note: "Specific to the employer and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };
/** A review asking for these documents again, each problem quoted from the document. */
const revise = (docs: Array<"resume" | "letter">): unknown => ({
  verdict: "revise",
  note: "Needs work.",
  problems: docs.map((d) =>
    d === "resume"
      ? { document: "resume", kind: "other", quote: "Replaced WPForms with a bespoke in-house forms system.", why: "Lead with it." }
      : { document: "letter", kind: "other", quote: "Testing is the second thing the ad asks about.", why: "Say it plainly." },
  ),
  plan: { resume: docs.includes("resume") ? "Lead with the forms system." : "", letter: docs.includes("letter") ? "Lead with the testing." : "" },
  use_blocks: [],
});
/** A resume that passes every check and differs from RESUME, so a rewrite moves the documents' digest. */
const RESUME_V2 = RESUME.replace("TypeScript, React", "TypeScript, React, Python");
/** What the API answers to a request it refuses. */
const REFUSAL: FakeReply = {
  stdout: cliResult({ result: "API Error: 400 invalid_request_error: prompt is too long", is_error: true, api_error_status: 400 }),
  code: 1,
};

type Kind = "research" | "notes" | "resume" | "letter" | "answer" | "review" | "unknown";
function kindOf(call: FakeCall): Kind {
  const system = call.flag("--system-prompt") ?? "";
  if (call.flag("--tools") === "WebSearch") return "research";
  if (system.startsWith("You prepare research notes")) return "notes";
  if (system.startsWith("You review a job application")) return "review";
  if (call.stdin.includes('"resume_body"')) return "resume";
  if (call.stdin.includes('"letter_paragraphs"')) return "letter";
  if (call.stdin.includes("THEIR OWN REASON")) return "answer";
  return "unknown";
}

/** The models the aliases resolve to, as the CLI's modelUsage names them. */
const MODEL_IDS: Record<string, string> = { sonnet: "claude-sonnet-4-5-20250929", opus: "claude-opus-4-1-20250805", haiku: "claude-haiku-5-5" };
const SONNET_ID = MODEL_IDS.sonnet as string;
const OPUS_ID = MODEL_IDS.opus as string;

/** The CLI's JSON with the model that answered in modelUsage, as the CLI prints it. */
function answeredBy(stdout: string, alias: string): string {
  const payload = JSON.parse(stdout) as Record<string, unknown>;
  return JSON.stringify({ ...payload, modelUsage: { [MODEL_IDS[alias] ?? alias]: { inputTokens: 1200, outputTokens: 300 } } });
}

/** The CLI answering with this JSON, from the model the alias names. */
function answerWith(value: unknown, alias: string): FakeReply {
  return { stdout: answeredBy(cliResult({ result: JSON.stringify(value) }), alias) };
}

const asked: Array<{ kind: Kind; model: string; effort: string | null }> = [];
/** Requests the API refuses, by kind and the company named in them, and each one refused. */
const refuseWhen: Array<{ kind: Kind; company: string }> = [];
const refusedAsks: string[] = [];
let limitOn: Kind | null = null;
/** A test's own answer to a call, asked before any rule below; undefined leaves the call to them. */
let hook: (kind: Kind, call: FakeCall, alias: string) => FakeReply | undefined = () => undefined;
const fake = fakeClaude((call): FakeReply => {
  const kind = kindOf(call);
  const alias = call.flag("--model") ?? "";
  asked.push({ kind, model: alias, effort: call.flag("--effort") ?? null });
  const own = hook(kind, call, alias);
  if (own !== undefined) return own;
  if (kind === limitOn) return { stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", is_error: true }), code: 1 };
  const refuse = refuseWhen.find((r) => r.kind === kind && call.stdin.includes(r.company));
  if (refuse !== undefined) {
    refusedAsks.push(`${kind}:${refuse.company}`);
    return { stdout: cliResult({ result: "API Error: 400 invalid_request_error: prompt is too long", is_error: true, api_error_status: 400 }), code: 1 };
  }
  if (call.stdin.includes("Delta Recruitment")) {
    return { stdout: cliResult({ result: "API Error: 400 prompt is too long: 240000 tokens > 200000 maximum", is_error: true, api_error_status: 400 }), code: 1 };
  }
  const answer = (value: unknown): FakeReply => ({ stdout: answeredBy(cliResult({ result: JSON.stringify(value) }), alias) });
  switch (kind) {
    case "research":
      // As Claude closes a turn that used a tool: a sentence, the JSON in a
      // fence, and a sentence after it.
      return {
        stdout: answeredBy(
          cliResult({
            result: `Based on my searches, here is what I found about Acme Software:\n\n\`\`\`json\n${JSON.stringify(FACTS)}\n\`\`\`\n\nEach quote is copied from its page.`,
            usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 4000, output_tokens: 600, server_tool_use: { web_search_requests: 2, web_fetch_requests: 0 } },
            num_turns: 6,
          }),
          alias,
        ),
      };
    case "notes":
      // Prose, then a bare object, then prose.
      return { stdout: answeredBy(cliResult({ result: `Here are the research notes.\n${JSON.stringify(NOTES(call.stdin))}\nI kept to the facts given.` }), alias) };
    case "resume":
      // A notice the CLI printed before its own JSON.
      return { stdout: `A new version of Claude Code is available.\n${answeredBy(cliResult({ result: JSON.stringify({ resume_body: RESUME }) }), alias)}\n` };
    case "letter":
      return answer(LETTER);
    case "review":
      return answer(APPROVE);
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

async function usageLines(sync: string): Promise<UsageLine[]> {
  try {
    return (await readFile(join(sync, "ai-usage.jsonl"), "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageLine);
  } catch {
    return [];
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

const prepare = (ids: string[]): AiScoreOptions => ({ prepare: true, ids, dryRun: false, rescore: false, researchTransport: transport });

try {
  console.log("");
  console.log("The day's dollar ceiling is spent before anything starts");
  const budget = await writingBudget(join(root, "sync"));
  check("the scratch host has spent past its ceiling", budget.spentUsd > budget.ceilingUsd, JSON.stringify(budget));

  console.log("");
  console.log("A role prepared end to end on the CLI");
  const t = await loadProfile("t");
  process.exitCode = undefined;
  const run = await quietly(() => runAiScoring(t, prepare(["acme"])));
  check("it did not stop on the ceiling", !/budget is spent|ceiling/.test(run) || /no dollars/i.test(run), run);
  check("it says the work is on Claude, with no dollars", /Claude/.test(run) && /no dollars/i.test(run), run);
  check("the run did not fail", process.exitCode === undefined || process.exitCode === 0, `${String(process.exitCode)}\n${run}`);

  const research = asked.filter((a) => a.kind === "research");
  check("research was one CLI call, on the research model", research.length === 1 && research[0]?.model === "sonnet", JSON.stringify(asked));
  const written = asked.filter((a) => a.kind === "notes" || a.kind === "resume" || a.kind === "letter");
  check("notes, resume and letter on the write model", written.length === 3 && written.every((a) => a.model === "opus"), JSON.stringify(asked));
  check("the review on the review model", asked.filter((a) => a.kind === "review").every((a) => a.model === "opus") && asked.some((a) => a.kind === "review"), JSON.stringify(asked));
  check("nothing it was not asked for", !asked.some((a) => a.kind === "unknown"), JSON.stringify(asked));

  const facts = await loadEmployerFacts(syncT, "Acme Software");
  check("the employer's facts were kept, researched by the model that answered", facts?.researched_by === `claude-cli:${SONNET_ID}`, JSON.stringify(facts?.researched_by));
  const web = facts?.facts.filter((f) => f.source === "web") ?? [];
  check("the fact whose quote is on its page is kept", web.length === 1 && web[0]?.url === F1_URL && web[0]?.quote === F1_QUOTE, JSON.stringify(web));
  const dropped = facts?.dropped ?? [];
  check("a page that is not the employer's is dropped, by name", dropped.some((d) => d.url === F2_URL && /not the employer's/.test(d.why)), JSON.stringify(dropped));
  check("and is never read", !pagesRead.includes(F2_URL), pagesRead.join(", "));
  check("a quote not on its page is dropped, by name", dropped.some((d) => d.url === F3_URL), JSON.stringify(dropped));
  check("the employer's own pages were read to check them", pagesRead.includes(F1_URL) && pagesRead.includes(F3_URL), pagesRead.join(", "));

  console.log("");
  console.log("A page on an internal address is never read, whatever the CLI names");
  const internal = [ROUTER_URL, METADATA_URL, LAN_URL];
  check("the router, the metadata address and the LAN host were never fetched", internal.every((u) => !pagesRead.includes(u)), pagesRead.join(", "));
  check("the router and the metadata address are dropped by name, unread", [ROUTER_URL, METADATA_URL].every((u) => dropped.some((d) => d.url === u && /not the employer's/.test(d.why))), JSON.stringify(dropped));
  check("a host of the employer's name on a private address is refused by the guarded fetch", dropped.some((d) => d.url === LAN_URL && /private address/.test(d.why)), JSON.stringify(dropped));
  check("so is a public page of theirs that redirects there: the hop is checked before it is followed", dropped.some((d) => d.url === BOUNCE_URL && /private address/.test(d.why)), JSON.stringify(dropped));
  check("and nothing from any of them was kept", web.every((f) => f.url === F1_URL), JSON.stringify(web));

  const notes = await loadResearchNotes(syncT, "acme");
  const job = await readJson<JobOpportunity>(join(syncT, "jobs", "acme.json"));
  const letter = await readJson<CoverLetterRecord>(join(syncT, "cover-letters", "acme.json"));
  check("notes landed, from prose around a bare object, written by the model that answered", notes !== null && notes.written_by === `claude-cli:${OPUS_ID}`, JSON.stringify(notes?.written_by));
  check("the resume landed from them, past a notice before the JSON, written by the model that answered", job?.research_digest === notes?.digest && job?.resume_written_by === `claude-cli:${OPUS_ID}`, JSON.stringify(job?.resume_written_by));
  check("the evaluation kept its scorer", job?.scored_by === "claude-cli:sonnet");
  check("the letter landed, written by the model that answered", letter?.research_digest === notes?.digest && letter?.written_by === `claude-cli:${OPUS_ID}`, JSON.stringify(letter?.written_by));
  const reviews = await readReviews(syncT);
  check("the reviewer's approval counts, named for the model that answered", reviews.acme?.reviewer === `model:claude-cli:${OPUS_ID}`, JSON.stringify(reviews.acme));

  const usage = await usageLines(syncT);
  check("every call is recorded", usage.length === asked.length, `${String(usage.length)} lines, ${String(asked.length)} calls`);
  check("all of them claude-cli at no cost", usage.every((u) => u.route === "claude-cli" && u.cost_usd === 0), JSON.stringify(usage));
  check("under research, write and review", usage.every((u) => ["research", "write", "review"].includes(u.step)) && ["research", "write", "review"].every((s) => usage.some((u) => u.step === s)), JSON.stringify(usage.map((u) => u.step)));
  check("and none reserved against the ceiling", usage.every((u) => u.reserved_usd === undefined));
  check("the research line counts its searches", usage.some((u) => u.step === "research" && u.web_search_calls === 2), JSON.stringify(usage.filter((u) => u.step === "research")));
  const after = await writingBudget(join(root, "sync"));
  check("so the host's spend did not move", Math.abs(after.spentUsd - budget.spentUsd) < 1e-9, `${String(budget.spentUsd)} -> ${String(after.spentUsd)}`);

  console.log("");
  console.log("Claude's usage limit stops the run cleanly");
  asked.length = 0;
  limitOn = "resume";
  process.exitCode = undefined;
  const limited = await quietly(() => runAiScoring(t, prepare(["beta"])));
  check("it stopped at the limit, saying so in one line", /usage limit/i.test(limited) && /wait/.test(limited), limited);
  check("as the ceiling's stop does: the run does not fail", process.exitCode === undefined || process.exitCode === 0, `${String(process.exitCode)}\n${limited}`);
  const attempts = await readJson<Record<string, unknown>>(join(syncT, "prepare-attempts.json"));
  check("the role waits for the next run; it is not out for the day", attempts?.beta === undefined, JSON.stringify(attempts));
  check("nothing more was asked after the limit", asked[asked.length - 1]?.kind === "resume", JSON.stringify(asked));
  limitOn = null;

  console.log("");
  console.log("A refusal costs that role today, and the next role is prepared");
  // Re-review Important 2 (23 October 2026): a request the API refuses is that
  // role's failure, recorded so it is not asked again today; it is not a role
  // that waits, which every cycle would choose and ask again.
  asked.length = 0;
  process.exitCode = undefined;
  const refusedRun = await quietly(() => runAiScoring(t, prepare(["delta", "acme2"])));
  const afterRefusal = await readJson<Record<string, { outcome?: string }>>(join(syncT, "prepare-attempts.json"));
  check("the refused role is recorded for today, saying it was refused", /refused/i.test(afterRefusal?.delta?.outcome ?? ""), JSON.stringify(afterRefusal?.delta));
  const reviewsAfter = await readReviews(syncT);
  check("the next role was prepared and approved", reviewsAfter.acme2 !== undefined && asked.some((a) => a.kind === "review"), `${JSON.stringify(asked)} | ${refusedRun}`);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(refusedRun) && process.exitCode !== 1, `${String(process.exitCode)} | ${refusedRun}`);

  // Re-review 2 Important 1 (23 October 2026): a refusal is terminal for its
  // role in every prepare loop. Asked again inside the role, one role's
  // refusals counted as three and failed the run.
  console.log("");
  console.log("A refused letter costs that role once, and the next role is prepared");
  resetClaudeCliBreaker();
  asked.length = 0;
  refuseWhen.push({ kind: "letter", company: "Eta Software" });
  process.exitCode = undefined;
  const letterRefused = await quietly(() => runAiScoring(t, prepare(["eta", "acme3"])));
  const afterLetter = await readJson<Record<string, { outcome?: string }>>(join(syncT, "prepare-attempts.json"));
  check("the letter was asked once, and not again", refusedAsks.filter((a) => a === "letter:Eta Software").length === 1, `${JSON.stringify(refusedAsks)} | ${letterRefused}`);
  check("the role is recorded for today, saying it was refused", /refused/i.test(afterLetter?.eta?.outcome ?? ""), JSON.stringify(afterLetter?.eta));
  check("the next role was prepared and approved", (await readReviews(syncT)).acme3 !== undefined, letterRefused);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(letterRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${letterRefused}`);

  console.log("");
  console.log("A refused resume costs that role once, and the next role is prepared");
  resetClaudeCliBreaker();
  refuseWhen.push({ kind: "resume", company: "Theta Software" });
  process.exitCode = undefined;
  const resumeRefused = await quietly(() => runAiScoring(t, prepare(["theta", "acme4"])));
  const afterResume = await readJson<Record<string, { outcome?: string }>>(join(syncT, "prepare-attempts.json"));
  check("the resume was asked once, and not again", refusedAsks.filter((a) => a === "resume:Theta Software").length === 1, `${JSON.stringify(refusedAsks)} | ${resumeRefused}`);
  check("the role is recorded for today, saying it was refused", /refused/i.test(afterResume?.theta?.outcome ?? ""), JSON.stringify(afterResume?.theta));
  check("the next role was prepared and approved", (await readReviews(syncT)).acme4 !== undefined, resumeRefused);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(resumeRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${resumeRefused}`);

  console.log("");
  console.log("A refused why-this-role answer costs that role once, and is recorded");
  resetClaudeCliBreaker();
  asked.length = 0;
  refuseWhen.push({ kind: "answer", company: "Acme Software" });
  process.exitCode = undefined;
  const u = await loadProfile("u");
  const answerRefused = await quietly(() => runAiScoring(u, prepare(["kappa"])));
  const afterAnswer = await readJson<Record<string, { outcome?: string }>>(join(syncU, "prepare-attempts.json"));
  check("the answer was asked once, and not again", refusedAsks.filter((a) => a === "answer:Acme Software").length === 1, `${JSON.stringify(refusedAsks)} | ${JSON.stringify(asked)} | ${answerRefused}`);
  check("the role is recorded for today, saying it was refused", /refused/i.test(afterAnswer?.kappa?.outcome ?? ""), JSON.stringify(afterAnswer?.kappa));
  check("nothing more was asked for that role: no review", !asked.some((a) => a.kind === "review"), JSON.stringify(asked));
  check("the run neither stopped nor failed", !/stopped|in a row/.test(answerRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${answerRefused}`);
  refuseWhen.length = 0;

  // Re-review 3 Important 1 (23 October 2026): a revision the reviewer asks
  // for is written by `rewriteFailingDocuments`, and a refusal there was
  // invisible to the review. It read the documents again, asked for the same
  // letter again, and recorded the rewrite as refused at the door.
  const prepareAttempts = (): Promise<Record<string, { outcome?: string }> | null> =>
    readJson<Record<string, { outcome?: string }>>(join(syncT, "prepare-attempts.json"));
  console.log("");
  console.log("A review's revision the API refuses ends its role at once, saying the request was refused");
  resetClaudeCliBreaker();
  const marlowe = { review: 0, resume: 0, letter: 0 };
  hook = (kind, call, alias) => {
    if (!call.stdin.includes("Marlowe")) return undefined;
    const rewrite = call.stdin.includes("a reviewer asked for this");
    if (kind === "review") {
      marlowe.review += 1;
      return answerWith(marlowe.review === 1 ? revise(["resume", "letter"]) : revise(["letter"]), alias);
    }
    if (kind === "resume" && rewrite) {
      marlowe.resume += 1;
      return answerWith({ resume_body: marlowe.resume % 2 === 1 ? RESUME_V2 : RESUME }, alias);
    }
    if (kind === "letter" && rewrite) {
      marlowe.letter += 1;
      return REFUSAL;
    }
    return undefined;
  };
  process.exitCode = undefined;
  const revisionRefused = await quietly(() => runAiScoring(t, prepare(["rvletter", "acme5"])));
  const rvletter = (await prepareAttempts())?.rvletter?.outcome ?? "";
  const rvletterReview = (await readAttempts(syncT)).rvletter;
  check("the revision's resume was written", marlowe.resume === 1, `${JSON.stringify(marlowe)} | ${revisionRefused}`);
  check("its letter was asked for once, and not again", marlowe.letter === 1, `${JSON.stringify(marlowe)} | ${revisionRefused}`);
  check("the reviewer did not read the role again", marlowe.review === 1, `${JSON.stringify(marlowe)} | ${revisionRefused}`);
  check("the role is recorded for today, saying the request was refused", /Claude refused this request/.test(rvletter) && !/at the door/.test(rvletter), rvletter);
  check(
    "the review's own record says so, for today only",
    /Claude refused this request/.test(rvletterReview?.outcome ?? "") && rvletterReview?.refused_on === today,
    JSON.stringify(rvletterReview),
  );
  check("the next role was prepared and approved", (await readReviews(syncT)).acme5 !== undefined, revisionRefused);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(revisionRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${revisionRefused}`);

  console.log("");
  console.log("A review's revision whose resume the API refuses: its letter is not asked for, and the role ends");
  resetClaudeCliBreaker();
  const kestrel = { review: 0, resume: 0, letter: 0 };
  hook = (kind, call, alias) => {
    if (!call.stdin.includes("Kestrel")) return undefined;
    const rewrite = call.stdin.includes("a reviewer asked for this");
    if (kind === "review") {
      kestrel.review += 1;
      return answerWith(kestrel.review === 1 ? revise(["resume", "letter"]) : APPROVE, alias);
    }
    if (kind === "resume" && rewrite) {
      kestrel.resume += 1;
      return REFUSAL;
    }
    if (kind === "letter" && rewrite) kestrel.letter += 1;
    return undefined;
  };
  process.exitCode = undefined;
  const revisionResumeRefused = await quietly(() => runAiScoring(t, prepare(["rvresume", "acme6"])));
  const rvresume = (await prepareAttempts())?.rvresume?.outcome ?? "";
  check("the resume was asked for once, and its letter not at all", kestrel.resume === 1 && kestrel.letter === 0, `${JSON.stringify(kestrel)} | ${revisionResumeRefused}`);
  check("the reviewer did not read the role again", kestrel.review === 1, `${JSON.stringify(kestrel)} | ${revisionResumeRefused}`);
  check("the role is recorded for today, saying the request was refused", /Claude refused this request/.test(rvresume) && !/at the door/.test(rvresume), rvresume);
  check("the next role was prepared and approved", (await readReviews(syncT)).acme6 !== undefined, revisionResumeRefused);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(revisionResumeRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${revisionResumeRefused}`);

  // The same through the rewrite prepare makes once a day of documents the
  // autopilot would not send: a refusal there ends the role, named as one.
  console.log("");
  console.log("A refused rewrite of documents the autopilot would not send ends its role, saying it was refused");
  resetClaudeCliBreaker();
  // A printed resume of three pages, newer than its text: the send loop's own refusal.
  const threePages = join(syncT, "resumes", "acme2.pdf");
  await writeFile(threePages, "%PDF-1.4\n/Type /Page \n/Type /Page \n/Type /Page \n%%EOF\n", "latin1");
  const later = new Date(Date.now() + 60_000);
  await utimes(threePages, later, later);
  let sendRewrites = 0;
  asked.length = 0;
  hook = (kind, call) => {
    if (kind !== "resume" || !call.stdin.includes("the autopilot would not send it")) return undefined;
    sendRewrites += 1;
    return REFUSAL;
  };
  process.exitCode = undefined;
  const sendRefused = await quietly(() => runAiScoring(t, prepare(["acme2"])));
  const acme2 = (await prepareAttempts())?.acme2?.outcome ?? "";
  check("the rewrite was asked for once", sendRewrites === 1, `${String(sendRewrites)} | ${sendRefused}`);
  check("the role is recorded for today, saying the request was refused", /Claude refused this request/.test(acme2), acme2);
  check("nothing more was asked for it: no review", !asked.some((a) => a.kind === "review"), JSON.stringify(asked));
  check("the run neither stopped nor failed", !/stopped|in a row/.test(sendRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${sendRefused}`);
  hook = () => undefined;

  // Re-review 3 Minor 3: the reviewer's own call refused, in prepare.
  console.log("");
  console.log("A refused review in prepare: the role is out for today, saying so, and the next role is prepared");
  resetClaudeCliBreaker();
  let ospreyReviews = 0;
  hook = (kind, call) => {
    if (kind !== "review" || !call.stdin.includes("Osprey")) return undefined;
    ospreyReviews += 1;
    return REFUSAL;
  };
  process.exitCode = undefined;
  const reviewRefused = await quietly(() => runAiScoring(t, prepare(["rvreview", "acme7"])));
  const rvreview = (await prepareAttempts())?.rvreview?.outcome ?? "";
  check("the reviewer was asked once", ospreyReviews === 1, `${String(ospreyReviews)} | ${reviewRefused}`);
  check("the role is recorded for today, naming the refusal", /Claude refused this request/.test(rvreview), rvreview);
  check("the next role was prepared and approved", (await readReviews(syncT)).acme7 !== undefined, reviewRefused);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(reviewRefused) && process.exitCode !== 1, `${String(process.exitCode)} | ${reviewRefused}`);
  hook = () => undefined;

  // Re-review 3 Minor 1, the coordinator's ruling (23 October 2026): refusals
  // are counted per role. An answered call no longer starts the count again;
  // a role that ends without a refusal does. Each role here has its research,
  // notes and resume answered before its letter is refused.
  console.log("");
  console.log("Three roles in a row refused at their letter, after everything before it was answered, fail the run");
  resetClaudeCliBreaker();
  asked.length = 0;
  refusedAsks.length = 0;
  refuseWhen.push(...["Zeta Software", "Iota Software", "Lambda Software"].map((company) => ({ kind: "letter" as const, company })));
  process.exitCode = undefined;
  const threeRoles = await quietly(() => runAiScoring(t, prepare(["zeta", "iota", "lambda", "acme8"])));
  check(
    "each role's research, notes and resume were answered before its letter",
    (["research", "notes", "resume"] as const).every((k) => asked.filter((a) => a.kind === k).length === 3),
    JSON.stringify(asked),
  );
  check("each letter was asked for once", refusedAsks.join() === "letter:Zeta Software,letter:Iota Software,letter:Lambda Software", JSON.stringify(refusedAsks));
  const threeLines = threeRoles.split(/\r?\n/).filter((l) => /3 roles in a row/.test(l));
  check("one line says so, naming the status", threeLines.length === 1 && /400/.test(threeLines[0] ?? ""), threeRoles);
  check("the run fails: exit 1", process.exitCode === 1, `${String(process.exitCode)} | ${threeRoles}`);
  check("the fourth role was never asked about", asked[asked.length - 1]?.kind === "letter" && !asked.some((a) => a.kind === "review"), JSON.stringify(asked));
  refuseWhen.length = 0;
  process.exitCode = undefined;

  console.log("");
  console.log("A role that ends without a refusal starts the count again");
  resetClaudeCliBreaker();
  refusedAsks.length = 0;
  refuseWhen.push(...["Mu Software", "Nu Software", "Xi Software"].map((company) => ({ kind: "letter" as const, company })));
  const interrupted = await quietly(() => runAiScoring(t, prepare(["mu", "nu", "acme9", "xi"])));
  const afterInterrupted = await prepareAttempts();
  check("the three letters were each asked for once", refusedAsks.join() === "letter:Mu Software,letter:Nu Software,letter:Xi Software", JSON.stringify(refusedAsks));
  check("each refused role is recorded for today", ["mu", "nu", "xi"].every((id) => /refused/i.test(afterInterrupted?.[id]?.outcome ?? "")), JSON.stringify(afterInterrupted));
  check("the role between them was prepared and approved", (await readReviews(syncT)).acme9 !== undefined, interrupted);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(interrupted) && process.exitCode !== 1, `${String(process.exitCode)} | ${interrupted}`);
  refuseWhen.length = 0;

  // The review's revision runs inside its role: a refusal there is that
  // role's, not a role of its own that ends the one around it cleanly.
  console.log("");
  console.log("A role refused in its review's revision counts as a refused role");
  resetClaudeCliBreaker();
  refusedAsks.length = 0;
  refuseWhen.push(...["Omicron Software", "Rho Software"].map((company) => ({ kind: "letter" as const, company })));
  let bitternResumes = 0;
  hook = (kind, call, alias) => {
    if (!call.stdin.includes("Bittern")) return undefined;
    const rewrite = call.stdin.includes("a reviewer asked for this");
    if (kind === "review") return answerWith(revise(["resume", "letter"]), alias);
    if (kind === "resume" && rewrite) {
      bitternResumes += 1;
      return answerWith({ resume_body: RESUME_V2 }, alias);
    }
    if (kind === "letter" && rewrite) return REFUSAL;
    return undefined;
  };
  process.exitCode = undefined;
  const nested = await quietly(() => runAiScoring(t, prepare(["omicron", "rvnest", "rho"])));
  check("the middle role's documents and its revision's resume were answered first", bitternResumes === 1, nested);
  const nestedLines = nested.split(/\r?\n/).filter((l) => /3 roles in a row/.test(l));
  check("the third refused role fails the run, naming the status", nestedLines.length === 1 && /400/.test(nestedLines[0] ?? "") && process.exitCode === 1, `${String(process.exitCode)} | ${nested}`);
  refuseWhen.length = 0;
  hook = () => undefined;
  process.exitCode = undefined;

  // Re-review 3 Minor 3: the other paths a refusal reaches. --letters-only,
  // the standalone review and --rewrite-failing are judgement left to the
  // session here, so the key is put in charge for them.
  CONFIG.judgementBy = "api-key";
  console.log("");
  console.log("--letters-only: a refused letter is that role's, and its line names the refusal");
  resetClaudeCliBreaker();
  const lettersAsked = { heron: 0, plover: 0 };
  hook = (kind, call, alias) => {
    if (kind !== "letter") return undefined;
    if (call.stdin.includes("Heron")) {
      lettersAsked.heron += 1;
      return REFUSAL;
    }
    if (!call.stdin.includes("Plover")) return undefined;
    lettersAsked.plover += 1;
    // The first answer is three paragraphs short of its shape; the second is refused.
    return lettersAsked.plover === 1 ? answerWith({ ...LETTER, letter_paragraphs: LETTER.letter_paragraphs.slice(0, 1) }, alias) : REFUSAL;
  };
  process.exitCode = undefined;
  const lettersOnly = await quietly(() => runAiScoring(t, { lettersOnly: true, ids: ["loone", "lotwo"], dryRun: false, rescore: false }));
  const skipLine = (id: string): string => lettersOnly.split(/\r?\n/).find((l) => l.includes(`skipped ${id}:`)) ?? "";
  check("the refused letter was asked for once", lettersAsked.heron === 1, `${JSON.stringify(lettersAsked)} | ${lettersOnly}`);
  check("the other was asked again after an unusable answer, and not after its refusal", lettersAsked.plover === 2, `${JSON.stringify(lettersAsked)} | ${lettersOnly}`);
  check("the first role's line names the refusal", /Claude refused this request/.test(skipLine("loone")), lettersOnly);
  check("the second's names the refusal, not the first answer's fault", /Claude refused this request/.test(skipLine("lotwo")) && !/paragraph/.test(skipLine("lotwo")), lettersOnly);
  check("the run neither stopped nor failed", !/stopped|in a row/.test(lettersOnly) && process.exitCode !== 1, `${String(process.exitCode)} | ${lettersOnly}`);

  console.log("");
  console.log("The standalone review: a refused review and a refused revision each end their role, saying so");
  for (const id of ["srone", "srtwo", "srthree"]) await writeFile(join(syncT, "resumes", `${id}.txt`), RESUME, "utf8");
  resetClaudeCliBreaker();
  const standalone = { egret: 0, gannetReviews: 0, gannetResumes: 0 };
  hook = (kind, call, alias) => {
    if (kind === "review" && call.stdin.includes("Egret")) {
      standalone.egret += 1;
      return REFUSAL;
    }
    if (!call.stdin.includes("Gannet")) return undefined;
    if (kind === "review") {
      standalone.gannetReviews += 1;
      return answerWith(revise(["resume"]), alias);
    }
    if (kind === "resume" && call.stdin.includes("a reviewer asked for this")) {
      standalone.gannetResumes += 1;
      return REFUSAL;
    }
    return undefined;
  };
  process.exitCode = undefined;
  const standaloneRun = await quietly(() => runAiScoring(t, { review: true, ids: ["srone", "srtwo", "srthree"], dryRun: false, rescore: false }));
  const standaloneAttempts = await readAttempts(syncT);
  check("the refused review was asked for once", standalone.egret === 1, `${JSON.stringify(standalone)} | ${standaloneRun}`);
  check(
    "it is recorded as no verdict, for today, naming the refusal",
    /Claude refused this request/.test(standaloneAttempts.srone?.outcome ?? "") && standaloneAttempts.srone?.no_verdict_on === today,
    JSON.stringify(standaloneAttempts.srone),
  );
  check("the next role was reviewed and approved", (await readReviews(syncT)).srtwo !== undefined, standaloneRun);
  check("the refused revision was asked for once, and the role read once", standalone.gannetResumes === 1 && standalone.gannetReviews === 1, `${JSON.stringify(standalone)} | ${standaloneRun}`);
  const srthree = standaloneAttempts.srthree;
  check(
    "it is recorded for today, saying the request was refused",
    /Claude refused this request/.test(srthree?.outcome ?? "") && !/at the door/.test(srthree?.outcome ?? "") && srthree?.refused_on === today,
    JSON.stringify(srthree),
  );
  check("the run neither stopped nor failed", !/stopped|in a row/.test(standaloneRun) && process.exitCode !== 1, `${String(process.exitCode)} | ${standaloneRun}`);

  console.log("");
  console.log("--rewrite-failing: a refused document passed neither time, and its line names the refusal");
  hook = (kind, call) => ((kind === "resume" || kind === "letter") && call.stdin.includes("a reviewer asked for this") ? REFUSAL : undefined);
  const tallyOf = (out: string): string => /passed first\/second\/neither ([\d/]+), letters ([\d/]+)/.exec(out)?.slice(1).join(" ") ?? "";
  const rewriting = { rewriteFailing: true, dryRun: true, ids: ["acme5"], feedback: "Lead with the testing.", rescore: false };
  resetClaudeCliBreaker();
  const resumeTally = await quietly(() => runAiScoring(t, { ...rewriting, feedbackOn: "resume" }));
  check("a refused resume: resumes 0/0/1, letters 0/0/0", tallyOf(resumeTally) === "0/0/1 0/0/0", resumeTally);
  check("its line names the refusal", /not passed acme5: .*Claude refused this request/.test(resumeTally), resumeTally);
  resetClaudeCliBreaker();
  const letterTally = await quietly(() => runAiScoring(t, { ...rewriting, feedbackOn: "letter" }));
  check("a refused letter: resumes 0/0/0, letters 0/0/1", tallyOf(letterTally) === "0/0/0 0/0/1", letterTally);
  check(
    "its line names the refusal, not two fresh answers",
    /not passed acme5: .*Claude refused this request/.test(letterTally) && !/two fresh answers/.test(letterTally),
    letterTally,
  );
  hook = () => undefined;
  CONFIG.judgementBy = "claude-code";

  // A model and an effort per step (docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
  // item 4): a revision the reviewer asks for is the rewrite step's, the
  // why-this-role answer is the answer step's, and every other writer call is
  // write's. The usage record's labels and the ceiling's accounting are
  // unchanged: the steps choose a model and an effort, nothing else.
  console.log("");
  console.log("Each step on its own model and effort: write, rewrite, answer and review");
  const LINE = "I want to build software that accounting practices rely on every day.";
  const cliBefore = CONFIG.claudeCli;
  /** A scored Acme role in profile u, told apart by the building its ad names. */
  const roleInU = async (id: string, place: string, jobId: string): Promise<void> => {
    const body = marked(place);
    const now = new Date().toISOString();
    const url = `https://www.seek.com.au/job/${jobId}`;
    await writeFile(join(syncU, "raw", `${id}.json`), JSON.stringify({ id, source: "seek", job_title: "Graduate Software Engineer", company: "Acme Software", location: "Sydney NSW", url, body, body_hash: id, scraped_at: now }), "utf8");
    const scoredJob = JSON.parse(await readFile(join(syncT, "jobs", "acme.json"), "utf8")) as Record<string, unknown>;
    await writeFile(
      join(syncU, "jobs", `${id}.json`),
      JSON.stringify({
        ...scoredJob,
        id,
        url,
        date_found: now,
        scraped_at: now,
        evaluated_at: now,
        scored_by: "claude-cli:sonnet",
        research_digest: undefined,
        documents_standard: undefined,
        resume_written_by: undefined,
      }),
      "utf8",
    );
  };
  const stepsRun = async (id: string, place: string, jobId: string): Promise<{ calls: Array<{ kind: Kind; model: string; effort: string | null; rewrite: boolean }>; out: string }> => {
    await roleInU(id, place, jobId);
    const calls: Array<{ kind: Kind; model: string; effort: string | null; rewrite: boolean }> = [];
    let reviews = 0;
    hook = (kind, call, alias) => {
      // The answer's request names the role, not the advertisement's words;
      // only this role's answer is asked while the hook is set.
      if (kind !== "answer" && !call.stdin.includes(place)) return undefined;
      const rewrite = call.stdin.includes("a reviewer asked for this");
      calls.push({ kind, model: alias, effort: call.flag("--effort") ?? null, rewrite });
      if (kind === "review") {
        reviews += 1;
        return answerWith(reviews === 1 ? revise(["resume", "letter"]) : APPROVE, alias);
      }
      if (kind === "resume" && rewrite) return answerWith({ resume_body: RESUME_V2 }, alias);
      if (kind === "answer") return answerWith({ why_this_role_answer: LINE, fact_ids: [] }, alias);
      return undefined;
    };
    resetClaudeCliBreaker();
    process.exitCode = undefined;
    const out = await quietly(() => runAiScoring(u, prepare([id])));
    hook = () => undefined;
    return { calls, out };
  };
  const on = (calls: Array<{ kind: Kind; model: string; effort: string | null; rewrite: boolean }>, kind: Kind, rewrite = false) =>
    calls.filter((c) => c.kind === kind && c.rewrite === rewrite);
  const all = (calls: Array<{ model: string; effort: string | null }>, model: string, effort: string): boolean =>
    calls.length > 0 && calls.every((c) => c.model === model && c.effort === effort);

  CONFIG.claudeCli = coerceClaudeCli({
    score: "sonnet",
    research: { model: "sonnet", effort: "medium" },
    write: { model: "sonnet", effort: "medium" },
    rewrite: { model: "haiku", effort: "medium" },
    answer: { model: "haiku", effort: "low" },
    review: { model: "sonnet", effort: "high" },
  });
  const usageBefore = (await usageLines(syncU)).length;
  const own = await stepsRun("kappa2", "Wren", "98000033");
  check("the role was prepared and approved", (await readReviews(syncU)).kappa2 !== undefined && process.exitCode !== 1, `${JSON.stringify(own.calls)} | ${own.out}`);
  check("the notes, resume and letter were written on write's model and effort", all([...on(own.calls, "notes"), ...on(own.calls, "resume"), ...on(own.calls, "letter")], "sonnet", "medium"), JSON.stringify(own.calls));
  check("the why-this-role answer on answer's", all(on(own.calls, "answer"), "haiku", "low"), JSON.stringify(own.calls));
  check("the review on review's", all(on(own.calls, "review"), "sonnet", "high") && on(own.calls, "review").length === 2, JSON.stringify(own.calls));
  check("and the revision it asked for on rewrite's, resume and letter", all([...on(own.calls, "resume", true), ...on(own.calls, "letter", true)], "haiku", "medium") && on(own.calls, "resume", true).length === 1 && on(own.calls, "letter", true).length === 1, JSON.stringify(own.calls));
  const HAIKU_ID = MODEL_IDS.haiku as string;
  const answerRecord = await readJson<{ written_by?: string }>(join(syncU, "form-answers", "kappa2.json"));
  check("the answer names its instrument with the effort", answerRecord?.written_by === `claude-cli:${HAIKU_ID}@low`, JSON.stringify(answerRecord?.written_by));
  const revised = await readJson<JobOpportunity>(join(syncU, "jobs", "kappa2.json"));
  check("the rewritten resume names the rewrite's instrument", revised?.resume_written_by === `claude-cli:${HAIKU_ID}@medium`, JSON.stringify(revised?.resume_written_by));
  check("and keeps the score's", revised?.scored_by === "claude-cli:sonnet", JSON.stringify(revised?.scored_by));
  const revisedLetter = await readJson<CoverLetterRecord>(join(syncU, "cover-letters", "kappa2.json"));
  check("the rewritten letter does too", revisedLetter?.written_by === `claude-cli:${HAIKU_ID}@medium`, JSON.stringify(revisedLetter?.written_by));
  const notesWritten = await loadResearchNotes(syncU, "kappa2");
  check("the notes name write's", notesWritten?.written_by === `claude-cli:${SONNET_ID}@medium`, JSON.stringify(notesWritten?.written_by));
  check("the approval names the reviewer's", (await readReviews(syncU)).kappa2?.reviewer === `model:claude-cli:${SONNET_ID}@high`, JSON.stringify((await readReviews(syncU)).kappa2));
  const stepLines = (await usageLines(syncU)).slice(usageBefore);
  check(
    "the usage record's labels are the same three as before, whichever step chose the model",
    stepLines.length > 0 && stepLines.every((l) => ["research", "write", "review"].includes(l.step)),
    JSON.stringify(stepLines.map((l) => l.step)),
  );
  check(
    "and each line names the model with its effort, at no cost",
    stepLines.every((l) => l.route === "claude-cli" && l.cost_usd === 0 && /@(low|medium|high)$/.test(l.model)),
    JSON.stringify(stepLines.map((l) => l.model)),
  );

  // Absent, a rewrite and an answer take write's model and effort.
  CONFIG.claudeCli = coerceClaudeCli({
    score: "sonnet",
    research: { model: "sonnet", effort: "medium" },
    write: { model: "opus", effort: "high" },
    review: { model: "sonnet", effort: "high" },
  });
  const follows = await stepsRun("kappa3", "Linnet", "98000034");
  check("with no rewrite of its own, the revision is written on write's", all([...on(follows.calls, "resume", true), ...on(follows.calls, "letter", true)], "opus", "high"), `${JSON.stringify(follows.calls)} | ${follows.out}`);
  check("and with no answer of its own, so is the answer", all(on(follows.calls, "answer"), "opus", "high"), JSON.stringify(follows.calls));
  check(
    "the answer and the revision name write's instrument",
    (await readJson<{ written_by?: string }>(join(syncU, "form-answers", "kappa3.json")))?.written_by === `claude-cli:${OPUS_ID}@high` &&
      (await readJson<JobOpportunity>(join(syncU, "jobs", "kappa3.json")))?.resume_written_by === `claude-cli:${OPUS_ID}@high`,
    follows.out,
  );
  // Fix round 1, M5: a revision refused partway puts the writers back, so the
  // next role in the same run is written on write's model and effort, not the
  // rewrite's.
  CONFIG.claudeCli = coerceClaudeCli({
    score: "sonnet",
    research: { model: "sonnet", effort: "medium" },
    write: { model: "sonnet", effort: "medium" },
    rewrite: { model: "haiku", effort: "medium" },
    answer: { model: "haiku", effort: "low" },
    review: { model: "sonnet", effort: "high" },
  });
  await roleInU("kappa4", "Puffin", "98000035");
  await roleInU("kappa5", "Shrike", "98000036");
  const nextRole: Array<{ kind: Kind; model: string; effort: string | null; rewrite: boolean }> = [];
  let puffinRewrites = 0;
  hook = (kind, call, alias) => {
    if (kind === "answer") return answerWith({ why_this_role_answer: LINE, fact_ids: [] }, alias);
    const rewrite = call.stdin.includes("a reviewer asked for this");
    if (call.stdin.includes("Puffin")) {
      if (kind === "review") return answerWith(revise(["resume", "letter"]), alias);
      if (kind === "resume" && rewrite) {
        puffinRewrites += 1;
        return REFUSAL;
      }
      return undefined;
    }
    if (call.stdin.includes("Shrike")) nextRole.push({ kind, model: alias, effort: call.flag("--effort") ?? null, rewrite });
    return undefined;
  };
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  const refusedThenNext = await quietly(() => runAiScoring(u, prepare(["kappa4", "kappa5"])));
  hook = () => undefined;
  check("the first role's revision was asked once, on the rewrite's model, and refused", puffinRewrites === 1, `${String(puffinRewrites)} | ${refusedThenNext}`);
  check(
    "the next role's notes, resume and letter were written on write's model and effort, not the rewrite's",
    all([...on(nextRole, "notes"), ...on(nextRole, "resume"), ...on(nextRole, "letter")], "sonnet", "medium") && on(nextRole, "resume").length === 1,
    `${JSON.stringify(nextRole)} | ${refusedThenNext}`,
  );
  check(
    "and its resume names write's instrument",
    (await readJson<JobOpportunity>(join(syncU, "jobs", "kappa5.json")))?.resume_written_by === `claude-cli:${SONNET_ID}@medium`,
    refusedThenNext,
  );

  CONFIG.claudeCli = cliBefore;
  process.exitCode = undefined;

  console.log("");
  console.log("A profile not on the list");
  asked.length = 0;
  const friend = await loadProfile("friend");
  process.exitCode = undefined;
  const skipped = await quietly(() => runAiScoring(friend, prepare(["gamma"])));
  check("gets nothing from the CLI", asked.length === 0, JSON.stringify(asked));
  // With no key and no router either, nothing can answer it at all.
  check("and is told why nothing was prepared", /prepare skipped|no AI connected/.test(skipped), skipped);
} finally {
  useClaudeCliSpawn(null);
}

process.exitCode = undefined;
await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
