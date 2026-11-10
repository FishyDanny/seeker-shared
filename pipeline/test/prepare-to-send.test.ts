// A role prepared just in time is a role the autopilot will send.
//
// Task 16 of the smarter-applications plan, and Review Focus 1: the freshness
// gate, the document rules (`documentFaults`), `requireReview`'s digest and the
// daily ceiling are four separate checks, and if `score:ai --prepare` satisfies
// three of them the loop never converges: every night prepares, nothing sends,
// and the log reads like a quiet night. So a role is prepared end to end here
// against a stubbed model, and then put to each check the send loop makes, by
// the loop's own functions rather than copies of them.
//
// Also held here:
//
// - an old-style role (documents written before research) is
//   `skipped_needs_documents` on a host that prepares, is not loaded by the
//   closed-ad sweep, and is what `chooseForDocuments` chooses; on a host that
//   does not prepare it is judged as it always was;
// - `chooseForDocuments` counts a role prepared and waiting to be sent against
//   the day's cap (fresh and approved, or fresh where no review is required),
//   and does not count one the reviewer gave up on;
// - scoring on a host that prepares writes no letter, and files every call
//   under `score`;
// - `--letters-only` writes under the daily ceiling, filed under `write`.
//
// Nothing here touches the network: the model and the pages are stubbed
// (helpers/model-stub.ts), research reads pages only through the stub, and the
// browser is a stub page.

import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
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

const root = await mkdtemp(join(tmpdir(), "seeker-prepare-send-"));
process.env.SEEKER_ROOT = root;
// A provider key that is not one, a scorer model and a stronger writer, set
// here and never inherited: the stubs answer whatever is asked of them.
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of [
  "SEEKER_REVIEW_MODEL",
  "SEEKER_FALLBACK_AI_URL",
  "SEEKER_FALLBACK_AI_MODEL",
  "SEEKER_LEDGER_SYNC",
  "REVIEW_MAX_MINUTES",
  "AUTOPILOT_MAX_MINUTES",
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
  /** False for an ad that has not been scored yet. */
  scored?: boolean;
}

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
const POLICY = { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"] };
await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "p", "o", "s", "l", "f"] }] }), "utf8");
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      t: { ...POLICY, requireReview: true },
      p: { ...POLICY, requireReview: false },
      o: { ...POLICY, requireReview: false },
      l: { ...POLICY, requireReview: false },
      f: { ...POLICY, requireReview: true },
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
    if (role.scored === false) continue;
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
  { id: "acme", company: "Acme Software", body: ACME_BODY, boardJobId: "97100001" },
  { id: "beta", company: "Beta Recruitment", body: AGENCY_BODY, boardJobId: "97100002" },
]);
const syncP = await scratchProfile("p", [{ id: "zeta", company: "Zeta Recruitment", body: AGENCY_BODY, boardJobId: "97100003" }]);
const syncO = await scratchProfile("o", [{ id: "olds", company: "Omicron Software", body: "Omicron Software builds tools for retailers in TypeScript.", boardJobId: "97100004" }]);
const syncS = await scratchProfile("s", [{ id: "sigma", company: "Sigma Software", body: "Sigma Software builds tools for retailers in TypeScript.", boardJobId: "97100005", scored: false }]);
const syncL = await scratchProfile("l", [{ id: "lam", company: "Lambda Recruitment", body: AGENCY_BODY, boardJobId: "97100006" }]);
const syncF = await scratchProfile("f", [{ id: "phi", company: "Phi Recruitment", body: AGENCY_BODY, boardJobId: "97100007" }]);

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
const { chooseForDocuments, documentFaultsFor, loadLocalGateContext, runAutopilot } = await import("../src/apply/autopilot.js");
const { localSkip } = await import("../src/apply/local-gates.js");
const { recordVerdicts, writeLivenessReport } = await import("../src/liveness.js");
const { freshDocuments, preparesJustInTime, sendsOnlyFreshDocuments } = await import("../src/research/fresh.js");
const { readPrepareAttempts } = await import("../src/prepare-attempts.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { documentDigest, readReviews, reviewMatches } = await import("../src/apply/document-review.js");
const { readLedger } = await import("../src/apply/ledger.js");
const { loadMailboxApplications } = await import("../src/apply/mailbox-duplicates.js");
const { loadPolicy } = await import("../src/apply/policy.js");
const { deriveAnswerBank } = await import("../src/apply/answers.js");
const { mergeOperatorAnswers, readOperatorAnswers } = await import("../src/apply/plan.js");
const { buildResumePdf, DEFAULT_TEMPLATE } = await import("../src/pdf.js");
const { localDay } = await import("../src/ai/usage.js");
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;
type Profile = import("../src/profile.js").Profile;
type CandidateOutcome = import("../src/apply/autopilot.js").CandidateOutcome;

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

const LETTER = (request: StubRequest): unknown =>
  about(request) === "acme"
    ? {
        letter_shape: "early-career",
        letter_paragraphs: [opening("Acme Software"), ARGUMENT, TESTING, `Acme Software has launched Ledgerline, a cloud reporting platform for accounting practices. ${CLOSE}`],
        fact_ids: ["F1"],
        close_fact_id: "F1",
      }
    : { letter_shape: "early-career", letter_paragraphs: [opening(companyOf(request)), ARGUMENT, TESTING, CLOSE], fact_ids: [], close_fact_id: null };

const APPROVE = { verdict: "approve", note: "Specific to the employer and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };
const REVISE = {
  verdict: "revise",
  note: "Lead with the capstone.",
  problems: [{ document: "resume", kind: "missing_strength", quote: "the capstone project", why: "block:study-capstone shows the testing the ad asks for" }],
  plan: { resume: "Lead with block:study-capstone, then block:work-harbourlinetax.", letter: "" },
  use_blocks: ["block:study-capstone"],
};
const REVIEW = (request: StubRequest): unknown => (/^company: Beta Recruitment$/m.test(request.user) ? REVISE : APPROVE);

// --- helpers ---------------------------------------------------------------------------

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

/** The local gates' inputs, built the way `chooseForDocuments` builds them. */
async function gateContext(profile: Profile, syncRoot: string): Promise<import("../src/apply/local-gates.js").LocalGateContext> {
  const { policy } = await loadPolicy(profile.slug);
  const bank = mergeOperatorAnswers(await deriveAnswerBank(profile.slug, profile.sotPath), await readOperatorAnswers(profile.applyAnswersFile));
  return loadLocalGateContext({
    profile,
    syncRoot,
    policy,
    now: new Date(),
    ledger: await readLedger(syncRoot),
    mailbox: await loadMailboxApplications(syncRoot),
    bankJson: JSON.stringify(bank),
  });
}

/** What the apply cycle's render step leaves: the resume's PDF, newer than its text. */
async function render(syncRoot: string, id: string): Promise<void> {
  const text = await readFile(join(syncRoot, "resumes", `${id}.txt`), "utf8");
  await writeFile(join(syncRoot, "resumes", `${id}.pdf`), buildResumePdf(text.replace(/\r\n/g, "\n").split("\n"), { template: DEFAULT_TEMPLATE }));
}

/** A context whose one page loads nothing and always shows Quick Apply, and remembers what it was asked to load. */
function stubBrowser(): { context: BrowserContext; loaded: string[] } {
  const loaded: string[] = [];
  const page = {
    goto: async (url: string): Promise<null> => {
      loaded.push(url);
      return null;
    },
    waitForTimeout: async (): Promise<void> => undefined,
    evaluate: async (): Promise<string> => "Quick apply",
    close: async (): Promise<void> => undefined,
  };
  return { context: { newPage: async () => page } as unknown as BrowserContext, loaded };
}

const BANK = JSON.stringify({ answers: [{ key: "years_experience_professional", state: "answered", value: "Under one year" }] });

// The why-this-role answer prepare writes for a family with a recorded line
// (Task 17): the line alone, so it rests on nothing the notes may not hold.
const ANSWER = { why_this_role_answer: "I want to build software that people depend on every day.", fact_ids: [] };

const stub = stubModel({ research: RESEARCH, notes: NOTES, resume: resumeReply, letter: LETTER, review: REVIEW, answer: ANSWER }, PAGES);
const prepare = (ids: string[], extra: Partial<AiScoreOptions> = {}): AiScoreOptions => ({
  prepare: true,
  ids,
  dryRun: false,
  rescore: false,
  researchTransport: stub.research,
  // Every chosen role's SEEK page reads as an open Quick Apply ad, and no
  // network is touched (chooseOpenForDocuments).
  seekPage: async () => ({ status: 200, html: '{"isExpired":false,"isLinkOut":false}' }),
  ...extra,
});

try {
  const t = await loadProfile("t");

  console.log("\nA role prepared end to end is a role the autopilot sends\n");
  {
    const before = await chooseForDocuments({ profile: t, syncRoot: syncT });
    const candidate = before.chosen.find((c) => c.id === "acme");
    check("before it is prepared, the autopilot would reach it", candidate !== undefined, JSON.stringify(before.chosen.map((c) => c.id)));
    check("and nothing is waiting, so every slot of the cap is open", before.waiting === 0 && before.remaining === 8, JSON.stringify(before));
    check("an old-style role is not fresh", !(await freshDocuments(syncT, "acme", true)).fresh);

    const run = await quietly(() => runAiScoring(t, prepare(["acme"])));
    await render(syncT, "acme");

    const fresh = await freshDocuments(syncT, "acme", true);
    check("the documents are fresh", fresh.fresh, `${JSON.stringify(fresh)}\n${run.out}`);
    if (candidate !== undefined) {
      const skip = localSkip(candidate, await gateContext(t, syncT));
      check("no local gate stops it", skip === null, JSON.stringify(skip));
    }
    const faults = await documentFaultsFor(t, syncT, "acme");
    check("no document rule stops it, the PDF and its pages included", faults.length === 0, faults.join("; "));
    check(
      "the review covers these documents",
      reviewMatches(await readReviews(syncT), "acme", await documentDigest(syncT, "acme")),
      run.out.split("\n").slice(-8).join(" | "),
    );
    const after = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("chooseForDocuments does not choose it again", !after.chosen.some((c) => c.id === "acme"), JSON.stringify(after.chosen.map((c) => c.id)));
    check("it is counted as waiting to be sent", after.waiting === 1, JSON.stringify(after));
    check("and holds one slot of the day's cap, so prepare writes for one fewer", after.remaining === before.remaining - 1, `${String(before.remaining)} -> ${String(after.remaining)}`);
    check("beta is still chosen", after.chosen.some((c) => c.id === "beta"));

    // A second role at Acme while acme waits to be sent: the autopilot sends one
    // application an employer a fortnight, so preparing this one would pay for
    // documents it holds back (final review A, finding 6). Taken away again
    // after, so the cases below count what they always counted.
    for (const dir of ["raw", "jobs"]) {
      const record = JSON.parse(await readFile(join(syncT, dir, "acme.json"), "utf8")) as Record<string, unknown>;
      const url = "https://www.seek.com.au/job/97100099";
      await writeFile(join(syncT, dir, "acme-two.json"), JSON.stringify({ ...record, id: "acme-two", url, body_hash: "acme-two" }), "utf8");
    }
    const sibling = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("a second role at the employer of a role waiting to be sent is not chosen", !sibling.chosen.some((c) => c.id === "acme-two"), JSON.stringify(sibling.chosen.map((c) => c.id)));
    check("and is passed over by name", sibling.skipped.same_employer_chosen === 1, JSON.stringify(sibling.skipped));
    for (const dir of ["raw", "jobs"]) await rm(join(syncT, dir, "acme-two.json"));
  }

  // The six roles that held a third of the cap on the Pi on 2 November 2026. A
  // cycle runs liveness, then prepare, then the autopilot, and liveness rebuilds
  // its file from the queue's work list, which holds no scored role. So the
  // closure the sweep recorded was gone before prepare could read it, and every
  // cycle counted a closed ad as prepared and waiting to be sent.
  console.log("\nA role the sweep found closed holds no slot, in any cycle\n");
  {
    const waiting = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("acme is waiting to be sent, and named", waiting.waiting === 1 && waiting.waiting_ids.includes("acme"), JSON.stringify(waiting));

    await recordVerdicts(syncT, [{ id: "acme", live: false, reason: "no apply control on the ad", url: "https://www.seek.com.au/job/97100001" }]);
    const swept = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("the sweep finds its ad closed, and it stops holding a slot", swept.waiting === 0 && swept.remaining === 8, JSON.stringify(swept));

    await writeLivenessReport(join(syncT, "liveness.json"), [], new Date());
    const nextCycle = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check(
      "the next cycle's liveness step does not give the slot back to it",
      nextCycle.waiting === 0 && nextCycle.remaining === 8,
      JSON.stringify({ waiting: nextCycle.waiting, ids: nextCycle.waiting_ids, remaining: nextCycle.remaining }),
    );
    check("nor is a closed role chosen", !nextCycle.chosen.some((c) => c.id === "acme"), JSON.stringify(nextCycle.chosen.map((c) => c.id)));
    await rm(join(syncT, "liveness.json"));
  }

  console.log("\nA role the reviewer gave up on holds no slot\n");
  {
    const run = await quietly(() => runAiScoring(t, prepare(["beta"])));
    check("beta's documents are fresh", (await freshDocuments(syncT, "beta", true)).fresh, run.out);
    check("and not approved", !reviewMatches(await readReviews(syncT), "beta", await documentDigest(syncT, "beta")));
    const choice = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("it is not chosen again today", !choice.chosen.some((c) => c.id === "beta") && choice.skipped.prepare_failed_today === 1, JSON.stringify(choice));
    check("and it is not counted as waiting: only acme holds a slot", choice.waiting === 1 && choice.remaining === 7, JSON.stringify(choice));
  }

  console.log("\nWhat fresh means\n");
  {
    const notesPath = join(syncT, "research-notes", "acme.json");
    const original = await readFile(notesPath, "utf8");
    const changed = JSON.parse(original) as { summary: string };
    changed.summary = `${changed.summary} Edited by hand.`;
    await writeFile(notesPath, JSON.stringify(changed, null, 2), "utf8");
    const stale = await freshDocuments(syncT, "acme", true);
    check("notes changed since the documents were written: not fresh", !stale.fresh && /research/.test(stale.fresh ? "" : stale.why), JSON.stringify(stale));
    await writeFile(notesPath, original, "utf8");
    check("restored, fresh again", (await freshDocuments(syncT, "acme", true)).fresh);

    const letterPath = join(syncT, "cover-letters", "acme.json");
    const letter = await readFile(letterPath, "utf8");
    const old = JSON.parse(letter) as Record<string, unknown>;
    delete old.research_digest;
    await writeFile(letterPath, JSON.stringify(old, null, 2), "utf8");
    const noLetter = await freshDocuments(syncT, "acme", true);
    check("a letter written before research is not fresh", !noLetter.fresh && /letter/.test(noLetter.fresh ? "" : noLetter.why), JSON.stringify(noLetter));
    check("unless the role needs no letter", (await freshDocuments(syncT, "acme", false)).fresh);
    await writeFile(join(syncT, "cover-letter-edits.json"), JSON.stringify({ acme: { paragraphs: ["My own words."] } }), "utf8");
    check("a letter the person edited is theirs, and passes on the edit", (await freshDocuments(syncT, "acme", true)).fresh);
    await rm(join(syncT, "cover-letter-edits.json"));
    await writeFile(letterPath, letter, "utf8");
    check("a role with no evaluation is not fresh", !(await freshDocuments(syncT, "nobody", true)).fresh);
    check("nor is an id that is not a job id", !(await freshDocuments(syncT, "../t/acme", true)).fresh);
  }

  console.log("\nWhere no review is required, a fresh role waits to be sent unreviewed\n");
  {
    const p = await loadProfile("p");
    await quietly(() => runAiScoring(p, prepare(["zeta"], { forPerson: true })));
    check("zeta's documents are fresh", (await freshDocuments(syncP, "zeta", true)).fresh);
    const choice = await chooseForDocuments({ profile: p, syncRoot: syncP });
    check("it is not chosen, and holds a slot", !choice.chosen.some((c) => c.id === "zeta") && choice.waiting === 1 && choice.remaining === 7, JSON.stringify(choice));
  }

  console.log("\nAn old-style role on a host that prepares\n");
  {
    const o = await loadProfile("o");
    const choice = await chooseForDocuments({ profile: o, syncRoot: syncO });
    check("it is what prepare chooses", choice.chosen.some((c) => c.id === "olds") && choice.waiting === 0, JSON.stringify(choice));

    const gated = stubBrowser();
    const report = await quietly(() =>
      runAutopilot({ slug: "o", profile: o, syncRoot: syncO, seekContext: gated.context, bankJson: BANK, dryRun: true, requireFreshDocuments: true }),
    );
    const row: CandidateOutcome | undefined = report.value.outcomes.find((r) => r.job_id === "olds");
    check("it is skipped_needs_documents", row?.outcome === "skipped_needs_documents", `${JSON.stringify(row)}\n${report.out}`);
    check("with the reason in words", /written before research, or for notes that have since changed; the next prepare writes fresh ones/.test(row?.reason ?? ""), row?.reason ?? "");
    check("and the closed-ad sweep does not load its page", !gated.loaded.some((u) => u.includes("97100004")), gated.loaded.join(", "));

    const open = stubBrowser();
    const asBefore = await quietly(() =>
      runAutopilot({ slug: "o", profile: o, syncRoot: syncO, seekContext: open.context, bankJson: BANK, dryRun: true, requireFreshDocuments: false }),
    );
    const plain = asBefore.value.outcomes.find((r) => r.job_id === "olds");
    check("on a host that does not prepare it is judged as before: waiting for a letter", plain?.outcome === "skipped_no_letter", `${JSON.stringify(plain)}\n${asBefore.out}`);
    check("and its page is loaded by the sweep as before", open.loaded.some((u) => u.includes("97100004")), open.loaded.join(", "));
  }

  console.log("\nScoring on a host that prepares writes no letter\n");
  {
    const stubbed = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }> };
      const user = body.messages?.[1]?.content ?? "";
      const reply = (value: unknown): Response =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 400 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (user.includes('"fitness_score"')) {
        asked.push("score");
        return reply({
          fitness_score: 74,
          gap_analysis: "Nothing recorded shows Kubernetes.",
          ad_keywords_matched: ["TypeScript"],
          ad_keywords_missing: ["Kubernetes"],
          source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
          talking_points: [
            { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform." },
            { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." },
            { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated workflows to n8n." },
          ],
          score_breakdown: { requirement_count: 4, matched_count: 3, keyword_score: 45, metric_score: 29, metric_rationale: "Shipped work." },
        });
      }
      if (user.includes('"resume_body"')) {
        asked.push("resume");
        return reply({ resume_body: resumeReply() });
      }
      if (user.includes('"letter_paragraphs"')) {
        asked.push("letter");
        return reply({ letter_shape: "early-career", letter_paragraphs: ["One.", "Two.", "Three.", "Four."], fact_ids: [], close_fact_id: null });
      }
      asked.push("unexpected");
      return new Response("", { status: 400 });
    }) as typeof fetch;
    try {
      const s = await loadProfile("s");
      const run = await quietly(() => runAiScoring(s, { ids: ["sigma"], dryRun: true, rescore: false }));
      check("the role is scored and its resume written", asked.includes("score") && asked.includes("resume"), `${asked.join(",")}\n${run.out}`);
      check("and no letter is asked for: letters are written by prepare, from research", !asked.includes("letter") && !asked.includes("unexpected"), asked.join(","));
      const steps = (await usageLines(syncS)).map((u) => u.step);
      check("every scoring call is filed under score, outside the ceiling", steps.length > 0 && steps.every((x) => x === "score"), steps.join(","));
    } finally {
      globalThis.fetch = stubbed;
    }
  }

  console.log("\n--letters-only writes under the daily ceiling\n");
  {
    const l = await loadProfile("l");
    // The ceiling is the host's (22 October 2026): only l's spending is left on it.
    for (const slug of ["t", "p", "o", "s", "f"]) await rm(join(root, "sync", slug, "ai-usage.jsonl"), { force: true });
    // $4.80 already spent on writing today: 160,000 completion tokens of gpt-5.5.
    const spent = `${JSON.stringify({ at: today, profile: "l", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 160_000, ok: true, web_search_calls: null })}\n`;
    await appendFile(join(syncL, "ai-usage.jsonl"), spent, "utf8");
    const mark = stub.calls.length;
    process.exitCode = undefined;
    const refused = await quietly(() => runAiScoring(l, { lettersOnly: true, ids: [], dryRun: false, rescore: false }));
    check("with the ceiling spent, no letter is asked for", stub.calls.length === mark, `${stub.calls.slice(mark).join(",")}\n${refused.out}`);
    check("and the run says the budget is spent", /budget is spent \(\$4\.80 of \$5\.00\)/.test(refused.out), refused.out);
    check("a spent ceiling is not a failed run", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));

    await writeFile(join(syncL, "ai-usage.jsonl"), "", "utf8");
    const written = await quietly(() => runAiScoring(l, { lettersOnly: true, ids: [], dryRun: false, rescore: false }));
    const steps = (await usageLines(syncL)).map((u) => u.step);
    check("with room, the letter is written", stub.calls.slice(mark).includes("letter"), `${stub.calls.slice(mark).join(",")}\n${written.out}`);
    check("and filed under write, inside the ceiling", steps.length > 0 && steps.every((x) => x === "write"), steps.join(","));
  }

  console.log("\nA role the send loop refuses is not waiting, and is rewritten at most once a day\n");
  {
    const f = await loadProfile("f");
    await quietly(() => runAiScoring(f, prepare(["phi"])));
    const ready = await chooseForDocuments({ profile: f, syncRoot: syncF });
    check("prepared and approved, it is waiting", ready.waiting === 1 && !ready.chosen.some((c) => c.id === "phi"), JSON.stringify(ready));

    // USER.md stops recording a skill the resume lists: the documents are still
    // fresh and still approved, and the send loop now refuses them. The skill
    // dropped is one the stub's next resume does not list, so one rewrite fixes it.
    const userMd = join(root, "profiles", "f", "USER.md");
    const skillsOf = (resume: string): string[] => (resume.trim().split("\n").at(-1) ?? "").split(", ");
    const nextSkills = (): string[] => (SKILL_LINES[resumesAsked % SKILL_LINES.length] ?? "").split(", ");
    const dropFromRecord = async (skill: string): Promise<void> => {
      const sot = await readFile(userMd, "utf8");
      const line = /^## Core Skills\n\n(.*)$/m.exec(sot)?.[1] ?? "";
      const kept = line.split(", ").filter((s) => s !== skill).join(", ");
      await writeFile(userMd, sot.replace(`## Core Skills\n\n${line}`, `## Core Skills\n\n${kept}`), "utf8");
    };
    const first = skillsOf(await readFile(join(syncF, "resumes", "phi.txt"), "utf8"));
    const drop = first.find((s) => !nextSkills().includes(s)) ?? "";
    await dropFromRecord(drop);
    const faults = await documentFaultsFor(f, syncF, "phi");
    check("the send loop's rules refuse the approved documents", faults.some((x) => x.includes(drop)), faults.join("; "));
    check("which are still fresh and still approved", (await freshDocuments(syncF, "phi", true)).fresh && reviewMatches(await readReviews(syncF), "phi", await documentDigest(syncF, "phi")));
    const refused = await chooseForDocuments({ profile: f, syncRoot: syncF });
    check("so it is not counted as waiting, and holds no slot", refused.waiting === 0 && refused.remaining === refused.open, JSON.stringify(refused));
    check("and it is chosen, for prepare to rewrite", refused.chosen.some((c) => c.id === "phi"), JSON.stringify(refused.chosen.map((c) => c.id)));

    const mark = stub.calls.length;
    const usageMark = (await usageLines(syncF)).length;
    const run = await quietly(() => runAiScoring(f, prepare([])));
    const calls = stub.calls.slice(mark);
    const added = (await usageLines(syncF)).slice(usageMark).map((u) => u.step);
    check("prepare rewrites the resume once and has it reviewed again", calls.join(",") === "resume,review", `${calls.join(",")}\n${run.out}`);
    check("the rewrite is writing, under the ceiling", added.includes("write") && added.every((x) => x === "write" || x === "review"), added.join(","));
    check("the refusal is recorded in prepare-attempts.json, with the day's rewrite", (await readPrepareAttempts(syncF)).phi?.send_rewrite_day === today, JSON.stringify(await readPrepareAttempts(syncF)));
    check("the rewritten documents pass the send loop's rules", (await documentFaultsFor(f, syncF, "phi")).length === 0);
    check("and stay fresh and approved, so the role is waiting again", (await chooseForDocuments({ profile: f, syncRoot: syncF })).waiting === 1);

    // Refused again the same day: the day's one rewrite is spent.
    const second = skillsOf(await readFile(join(syncF, "resumes", "phi.txt"), "utf8"));
    await dropFromRecord(second[0] ?? "");
    const again = await chooseForDocuments({ profile: f, syncRoot: syncF });
    check("refused again today, it is neither waiting nor chosen", again.waiting === 0 && !again.chosen.some((c) => c.id === "phi") && again.skipped.prepare_failed_today === 1, JSON.stringify(again));
    const markAgain = stub.calls.length;
    const named = await quietly(() => runAiScoring(f, prepare(["phi"])));
    check("named by a person, it is still not rewritten a second time today", stub.calls.length === markAgain && /already rewritten once today/.test(named.out), `${stub.calls.slice(markAgain).join(",")}\n${named.out}`);
    const tomorrow = await chooseForDocuments({ profile: f, syncRoot: syncF, now: new Date(Date.now() + 86_400_000) });
    check("tomorrow it is chosen again, for that day's rewrite", tomorrow.chosen.some((c) => c.id === "phi"), JSON.stringify(tomorrow.chosen.map((c) => c.id)));
  }

  console.log("\nThe gate is decided once, by the caller, and a laptop takes the server's judgement\n");
  {
    const apiKey = { kind: "api-key" as const };
    check("a host with a key sends only fresh documents", sendsOnlyFreshDocuments({ worker: false, route: apiKey }) && preparesJustInTime(apiKey));
    check("a host with no key, or only the router, does not", !sendsOnlyFreshDocuments({ worker: false, route: null }) && !preparesJustInTime({ kind: "local-router" }));
    check(
      "a worker never judges freshness from its own environment, key or none: the server's bundle already did",
      !sendsOnlyFreshDocuments({ worker: true, route: apiKey }) && !sendsOnlyFreshDocuments({ worker: true, route: null }),
    );
    const src = (rel: string): Promise<string> => readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "src", rel), "utf8");
    const applySource = await src("apply.ts");
    check(
      "apply.ts decides it once, after loading .env, and a worker by the shared ledger",
      /loadEnv\(\);\s*const requireFreshDocuments = sendsOnlyFreshDocuments\(\{ worker: ledgerSyncConfigured\(\)/.test(applySource) && /requireFreshDocuments,/.test(applySource),
    );
    const autopilotSource = await src("apply/autopilot.ts");
    check(
      "and the autopilot reads no environment for it: the setting is required",
      /requireFreshDocuments: boolean;/.test(autopilotSource) && !/requireFreshDocuments \?\?/.test(autopilotSource) && !/modelRoute\(/.test(autopilotSource),
    );
  }
} finally {
  stub.restore();
}

check("the stub was never asked anything it did not know", !stub.calls.some((c) => c.startsWith("unexpected")), stub.calls.join(","));
await rm(root, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
