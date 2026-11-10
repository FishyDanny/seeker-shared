// score:ai --prepare, the research notes: a refused first draft is asked for once
// more, with the door's reasons named, and never repaired.
//
// Found on the Pi on 24 October 2026. Three of the four roles prepared on the
// subscription died at the notes door, and each refusal put its role out for the
// whole day: a `lead_with` id with its `block:` prefix dropped, and two figures
// (a graduation year, a count of days) copied out of the advertisement into a
// gap. A refused letter and a refused resume were already asked for again with
// the reasons named. The notes now are too. What is held here:
//
// - a first draft the door refuses is discarded whole; the second request names
//   the door's reasons verbatim, and a valid second draft lands and the role goes
//   on to its resume;
// - refused twice, the role fails saying so and naming both sets of reasons, and
//   nothing from either draft is written anywhere;
// - the ceiling is asked before the second call as it is before the first, and a
//   refusal there stops the run as it does today;
// - with no reasons given the request is byte for byte the one main sent
//   (`BASELINE_*`, taken from main before this change, with the blocks in the
//   "id:" and "role:" lines they are listed in since 25 October 2026), and the
//   reasons are an addition before its closing line and nowhere else;
// - the two rules the door applies are in the system prompt, so a first answer is
//   refused less often.
//
// The AskFailure paths of the second call (usage limit, refusal) are in
// notes-ask-again-cli.test.ts, which runs on the subscription's route.
//
// Nothing here touches the network: the model is stubbed (helpers/model-stub.ts).

import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const root = await mkdtemp(join(tmpdir(), "seeker-notes-ask-again-"));
process.env.SEEKER_ROOT = root;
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

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "u", "w"] }] }), "utf8");
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: Object.fromEntries(
      ["t", "u", "w"].map((slug) => [
        slug,
        { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"], requireReview: true },
      ]),
    ),
  }),
  "utf8",
);

const AGENCY_BODY = "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript.";

async function scratchProfile(slug: string, id: string, company: string, boardJobId: string): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), SOT, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const now = new Date().toISOString();
  const url = `https://www.seek.com.au/job/${boardJobId}`;
  await writeFile(
    join(sync, "raw", `${id}.json`),
    JSON.stringify({ id, source: "seek", job_title: "Graduate Software Engineer", company, location: "Sydney NSW", url, body: AGENCY_BODY, body_hash: id, scraped_at: now }),
    "utf8",
  );
  await writeFile(
    join(sync, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Software Engineer",
      company,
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
      resume_path: `${id}.pdf`,
      status: "New Match",
      scored_by: "api-key:gpt-4.1",
    }),
    "utf8",
  );
  return sync;
}

// Agencies: an employer that is not named is not researched, so a role here costs
// its notes call and nothing before it, and "the second call" is easy to count.
const syncT = await scratchProfile("t", "alpha", "Alpha Recruitment", "96000001");
const syncU = await scratchProfile("u", "beta", "Beta Recruitment", "96000002");
const syncW = await scratchProfile("w", "gamma", "Gamma Recruitment", "96000003");

const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
const { loadResearchNotes } = await import("../src/land/research-notes.js");
const { notesForRole } = await import("../src/research/role-notes.js");
const { documentDigest, readReviews, reviewMatches } = await import("../src/apply/document-review.js");
const { localDay, setUsageContext } = await import("../src/ai/usage.js");
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;
type ModelRoute = import("../src/model-route.js").ModelRoute;
type JobOpportunity = import("../src/types.js").JobOpportunity;
type RawAd = import("../src/types.js").RawAd;

const today = localDay(new Date());

// --- what the stub answers ---------------------------------------------------------------

const VALID = {
  summary: "A recruiter's advertisement for a graduate engineer at an unnamed software company.",
  angle: "The advertisement describes a graduate engineering role building and testing reporting tools for a client's platform team.",
  angle_fact_ids: [] as string[],
  lead_with: ["block:work-harbourlinetax"],
  gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
  interview_prep: ["Be ready to explain the forms system."],
};
// What the Pi's model wrote on 24 October 2026: the id without its prefix.
const UNPREFIXED = { ...VALID, lead_with: ["work-harbourlinetax", "study-capstone"] };
const UNPREFIXED_REASONS = [
  'lead_with names "work-harbourlinetax", which is not a block a document may be written from',
  'lead_with names "study-capstone", which is not a block a document may be written from',
];
// And a figure in a gap that nothing carries. Since 25 October 2026 a gap may
// repeat a figure the role's stored advertisement prints (research-notes.test.ts);
// this one's advertisement on disk is AGENCY_BODY, which has no 2027.
const FIGURE = { ...VALID, gaps: ["The advertisement wants a graduate of 2027 and nothing recorded shows it."] };
const FIGURE_REASON = "gap 1 states 2027, which is in none of USER.md, the advertisement, a fact's quote and the advertised title";

/** The drafts each role's notes call returns, in the order it is asked. */
const script: Record<string, unknown[]> = {
  "Alpha Recruitment": [UNPREFIXED, VALID],
  "Beta Recruitment": [UNPREFIXED, FIGURE],
};
const notesRequests: Array<{ company: string; request: StubRequest }> = [];
const notesAsked: Record<string, number> = {};
/** Run as the first of Gamma's drafts is answered: the day's spend crosses the ceiling between its two notes calls. */
let spendDuringFirstCall: (() => void) | null = null;

const NOTES = (request: StubRequest): unknown => {
  const company = /^Employer: (.+)$/m.exec(request.user)?.[1]?.trim() ?? "";
  notesRequests.push({ company, request });
  const n = (notesAsked[company] ?? 0) + 1;
  notesAsked[company] = n;
  if (company === "Gamma Recruitment") {
    if (n === 1) spendDuringFirstCall?.();
    return n === 1 ? UNPREFIXED : VALID;
  }
  const drafts = script[company] ?? [VALID];
  return drafts[Math.min(n, drafts.length) - 1];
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
const LETTER = (request: StubRequest): unknown => {
  const company = /^company: (.+)$/m.exec(request.user)?.[1]?.trim() ?? "the employer";
  return { letter_shape: "early-career", letter_paragraphs: [opening(company), ARGUMENT, TESTING, CLOSE], fact_ids: [], close_fact_id: null };
};
const APPROVE = { verdict: "approve", note: "Specific to the employer and true to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };
const LINE = "I want to build software that people depend on every day.";

const stub = stubModel(
  { research: { facts: [] }, notes: NOTES, resume: RESUME, letter: LETTER, review: APPROVE, answer: { why_this_role_answer: LINE, fact_ids: [] } },
  new Map(),
);
const prepare = (ids: string[]): AiScoreOptions => ({ prepare: true, ids, dryRun: false, rescore: false, researchTransport: stub.research });

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function listing(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** Run `work` with everything it prints kept. */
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

// --- the request, as main sent it ----------------------------------------------------------
//
// Taken from main (b0d8c19) by running `notesForRole` over this input before the
// change. A request with no reasons must stay exactly this.

const route: ModelRoute = { kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-5.5" };
const AD: RawAd = {
  id: "snap",
  source: "seek",
  job_title: "Graduate Software Engineer",
  company: "RecordPoint",
  location: "Sydney NSW",
  url: "https://www.seek.com.au/job/96000099",
  body: "RecordPoint builds records-management software.\nYou will build and test services in TypeScript.\n\nGraduates from the class of 2027 are welcome.",
  body_hash: "snap",
  scraped_at: "2026-10-18T00:00:00.000Z",
};
const JOB = {
  id: "snap",
  job_title: "Graduate Software Engineer",
  company: "RecordPoint",
  url: AD.url,
  date_found: "2026-10-18",
  fitness_score: 72,
  gap_analysis: "",
  talking_points: [],
  resume_path: "snap.pdf",
  source_of_truth_blocks: ["block:work-harbourlinetax"],
} as unknown as JobOpportunity;
const BLOCKS = [
  { id: "block:work-harbourlinetax", role: "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW", text: "Built harbourline.example, a client-facing platform.\nMigrated Zapier workflows to n8n." },
  { id: "block:study-capstone", role: "UNSW Capstone Project", text: "Delivered a scheduling system that reached 100% test coverage." },
];
const FACTS = {
  company: "RecordPoint",
  key: "recordpoint",
  researched_at: "2026-10-18T01:00:00.000Z",
  researched_by: "api-key:gpt-5.5",
  researchable: true,
  facts: [
    {
      id: "F1",
      claim: "RecordPoint processes records for regulated industries.",
      quote: "RecordPoint processes records for regulated industries across Australia.",
      url: "https://www.recordpoint.com/about",
      title: "About",
      published: "2025-06",
      source: "web" as const,
    },
    {
      id: "F2",
      claim: "RecordPoint is hiring graduates.",
      quote: "Graduates from the class of 2027 are welcome.",
      url: "https://www.seek.com.au/job/96000099",
      title: "The advertisement",
      published: null,
      source: "ad" as const,
    },
  ],
  dropped: [],
};
const BASELINE_WITH_FACTS =
  "ADVERTISEMENT\nEmployer: RecordPoint\nRole: Graduate Software Engineer\nLocation: Sydney NSW\n\nRecordPoint builds records-management software.\nYou will build and test services in TypeScript.\n\nGraduates from the class of 2027 are welcome.\n\nEMPLOYER FACTS (each checked against the page it came from)\nF1 [2025-06] RecordPoint processes records for regulated industries.\n    \"RecordPoint processes records for regulated industries across Australia.\"\nF2 RecordPoint is hiring graduates.\n    \"Graduates from the class of 2027 are welcome.\"\n\nTHE APPLICANT'S RECORDED BLOCKS (the only evidence there is)\n\nid: block:work-harbourlinetax\nrole: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW\n    Built harbourline.example, a client-facing platform.\n    Migrated Zapier workflows to n8n.\n\nid: block:study-capstone\nrole: UNSW Capstone Project\n    Delivered a scheduling system that reached 100% test coverage.\n\nReturn the notes as the JSON object described.";
const BASELINE_NO_FACTS =
  "ADVERTISEMENT\nEmployer: RecordPoint\nRole: Graduate Software Engineer\nLocation: Sydney NSW\n\nRecordPoint builds records-management software.\nYou will build and test services in TypeScript.\n\nGraduates from the class of 2027 are welcome.\n\nEMPLOYER FACTS (each checked against the page it came from)\nNone. Nothing about this employer was found that could be checked. Argue from the advertisement alone.\n\nTHE APPLICANT'S RECORDED BLOCKS (the only evidence there is)\n\nid: block:work-harbourlinetax\nrole: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW\n    Built harbourline.example, a client-facing platform.\n    Migrated Zapier workflows to n8n.\n\nid: block:study-capstone\nrole: UNSW Capstone Project\n    Delivered a scheduling system that reached 100% test coverage.\n\nReturn the notes as the JSON object described.";

const SENTENCE = "Return the notes as the JSON object described.";

try {
  setUsageContext({ profile: "t", step: "score" });
  console.log("\nThe request with no reasons is main's\n");
  {
    const withFacts = await notesForRole(route, { ad: AD, job: JOB, facts: FACTS, blocks: BLOCKS });
    const withFactsRequest = notesRequests[notesRequests.length - 1];
    const noFacts = await notesForRole(route, { ad: AD, job: JOB, facts: null, blocks: BLOCKS });
    const noFactsRequest = notesRequests[notesRequests.length - 1];
    check("both calls were answered", !("problem" in withFacts) && !("problem" in noFacts), JSON.stringify([withFacts, noFacts]).slice(0, 200));
    check("with facts: byte for byte", withFactsRequest?.request.user === BASELINE_WITH_FACTS, JSON.stringify(withFactsRequest?.request.user));
    check("with none: byte for byte", noFactsRequest?.request.user === BASELINE_NO_FACTS, JSON.stringify(noFactsRequest?.request.user));
    // Absent, empty and blank are all the same request.
    await notesForRole(route, { ad: AD, job: JOB, facts: FACTS, blocks: BLOCKS, refusedBecause: undefined });
    await notesForRole(route, { ad: AD, job: JOB, facts: FACTS, blocks: BLOCKS, refusedBecause: "" });
    await notesForRole(route, { ad: AD, job: JOB, facts: FACTS, blocks: BLOCKS, refusedBecause: "  \n " });
    const last3 = notesRequests.slice(-3).map((r) => r.request.user);
    check("an absent, an empty and a blank refusedBecause are the same request", last3.every((u) => u === BASELINE_WITH_FACTS), JSON.stringify(last3.map((u) => u.length)));

    const reasons = `${UNPREFIXED_REASONS[0]}\n${FIGURE_REASON}`;
    await notesForRole(route, { ad: AD, job: JOB, facts: FACTS, blocks: BLOCKS, refusedBecause: reasons });
    const asked = notesRequests[notesRequests.length - 1]?.request.user ?? "";
    const before = BASELINE_WITH_FACTS.slice(0, BASELINE_WITH_FACTS.length - SENTENCE.length);
    check("a request with reasons says the earlier notes were refused", /were refused/i.test(asked.slice(before.length)), asked.slice(-900));
    check("quoting each reason verbatim", asked.includes(UNPREFIXED_REASONS[0] as string) && asked.includes(FIGURE_REASON), asked.slice(-900));
    check("and asking for new notes written again from the start", /again from the start/.test(asked) && /new answer/.test(asked), asked.slice(-900));
    check("it is main's request with a section before its closing line, and nothing else changed", BASELINE_WITH_FACTS.endsWith(SENTENCE) && asked !== BASELINE_WITH_FACTS && asked.startsWith(before) && asked.endsWith(SENTENCE), asked.slice(-900));
    const system = notesRequests[notesRequests.length - 1]?.request.system ?? "";
    check("the system prompt is the same with and without reasons", system === notesRequests[0]?.request.system);
  }

  console.log("\nThe two rules are said up front\n");
  {
    const system = notesRequests[0]?.request.system ?? "";
    check("every block by its full id, with the block: prefix", /full id/i.test(system) && /block:/.test(system) && /prefix/i.test(system));
    check("and an example of the id it must not write", /work-harbourlinetax|block:work-/.test(system));
    check(
      "a figure in a gap or a preparation line only from the record, a fact's quote or the advertised title",
      /gap or a preparation line/.test(system) && /advertised (?:role )?title/i.test(system) && /quote/i.test(system),
      system,
    );
    check(
      "a gap may repeat a figure the advertisement states, and a preparation line may not and says it in words, as the door holds them",
      /A gap may also repeat a figure the advertisement states/.test(system) && /a preparation line may not/.test(system) && /in words/i.test(system),
      system,
    );
    check("the earlier rules are kept", /State no reason the applicant wants this job/.test(system) && /never go in a letter/.test(system) && /Write no figure/.test(system));
    check("and the prompt still opens as the stub recognises it", system.startsWith("You prepare research notes"));
  }

  console.log("\nA first draft the door refuses is asked for again, with the reasons named\n");
  {
    const mark = stub.calls.length;
    const asked = notesRequests.length;
    const run = await quietly(async () => runAiScoring(await loadProfile("t"), prepare(["alpha"])));
    const calls = stub.calls.slice(mark);
    const requests = notesRequests.slice(asked).filter((r) => r.company === "Alpha Recruitment");
    check("the notes were asked for twice, then the resume, letter, answer and review", calls.join(",") === "notes,notes,resume,letter,answer,review", `${calls.join(",")}\n${run}`);
    check("the first request carries no refusal", requests.length === 2 && !/refused/i.test(requests[0]?.request.user ?? ""), requests[0]?.request.user.slice(-600));
    check(
      "the second names the door's reasons, verbatim",
      UNPREFIXED_REASONS.every((reason) => requests[1]?.request.user.includes(reason) === true),
      requests[1]?.request.user.slice(-900),
    );
    const notes = await loadResearchNotes(syncT, "alpha");
    check("the second draft landed", notes !== null && notes.lead_with.join() === "block:work-harbourlinetax", JSON.stringify(notes?.lead_with));
    const job = await readJson<JobOpportunity>(join(syncT, "jobs", "alpha.json"));
    check("the resume was written from them", job?.research_digest === notes?.digest && notes !== null, `${String(job?.research_digest)} ${String(notes?.digest)}`);
    check("and the role was reviewed and approved", reviewMatches(await readReviews(syncT), "alpha", await documentDigest(syncT, "alpha")), run);
    check("the run says it is asking once more", /the research notes were refused at the door/.test(run) && /asking once more/.test(run), run);
    check("the run did not fail", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));
    check("the role is not out for the day", (await readJson<Record<string, unknown>>(join(syncT, "prepare-attempts.json")))?.alpha === undefined);
  }

  console.log("\nRefused twice: the role fails, naming both, and nothing is written\n");
  {
    const mark = stub.calls.length;
    const asked = notesRequests.length;
    const run = await quietly(async () => runAiScoring(await loadProfile("u"), prepare(["beta"])));
    const calls = stub.calls.slice(mark);
    const requests = notesRequests.slice(asked).filter((r) => r.company === "Beta Recruitment");
    check("the notes were asked for twice and nothing else was", calls.join(",") === "notes,notes", `${calls.join(",")}\n${run}`);
    check("the second request names the first refusal", UNPREFIXED_REASONS.every((reason) => requests[1]?.request.user.includes(reason) === true), requests[1]?.request.user.slice(-900));
    const attempts = await readJson<Record<string, { day: string; outcome: string; notes_digest: string | null }>>(join(syncU, "prepare-attempts.json"));
    const outcome = attempts?.beta?.outcome ?? "";
    check("the role is out for the day with the outcome", attempts?.beta?.day === today && /^the research notes were refused twice: /.test(outcome), JSON.stringify(attempts));
    check("naming the first draft's reasons and then the second's", UNPREFIXED_REASONS.every((r) => outcome.includes(r)) && outcome.includes(FIGURE_REASON) && outcome.indexOf(UNPREFIXED_REASONS[0] as string) < outcome.indexOf(FIGURE_REASON), outcome);
    check("it has no notes digest to stand on", attempts?.beta?.notes_digest === null);
    check("no notes were written", (await listing(join(syncU, "research-notes"))).length === 0, (await listing(join(syncU, "research-notes"))).join(","));
    check("and no notes are loadable", (await loadResearchNotes(syncU, "beta")) === null);
    check("no resume, letter or answer either", (await listing(join(syncU, "resumes"))).length === 0 && (await listing(join(syncU, "cover-letters"))).length === 0 && (await listing(join(syncU, "form-answers"))).length === 0);
    const job = await readJson<JobOpportunity>(join(syncU, "jobs", "beta.json"));
    check("the evaluation is as it was: no digest stamped", job?.research_digest === undefined);
    check("the run does not fail: it is one role's day", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));
  }

  console.log("\nThe ceiling is asked before the second call, as before the first\n");
  {
    // The day's spend crosses the ceiling while the first draft is being
    // answered: $6.00 of writing, past the $5.00 ceiling.
    spendDuringFirstCall = (): void => {
      appendFileSync(
        join(syncW, "ai-usage.jsonl"),
        `${JSON.stringify({ at: today, profile: "w", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 200_000, ok: true, web_search_calls: null })}\n`,
        "utf8",
      );
    };
    const mark = stub.calls.length;
    const run = await quietly(async () => runAiScoring(await loadProfile("w"), prepare(["gamma"])));
    spendDuringFirstCall = null;
    const calls = stub.calls.slice(mark);
    check("the first notes call was made, and the second was not", calls.join(",") === "notes", `${calls.join(",")}\n${run}`);
    check("the run says the budget is spent, and the role waits", /today's research and writing budget is spent \(\$[\d.]+ of \$5\.00\); 1 role\(s\) wait/.test(run), run);
    check("a role stopped by the ceiling is not out for the day", (await readJson<Record<string, unknown>>(join(syncW, "prepare-attempts.json"))) === null);
    check("nothing from the refused draft was written", (await listing(join(syncW, "research-notes"))).length === 0 && (await listing(join(syncW, "resumes"))).length === 0);
    check("and a spent ceiling is not a failed run", process.exitCode === undefined || process.exitCode === 0, String(process.exitCode));
  }
} finally {
  stub.restore();
}

check("the stub was never asked anything it did not know", !stub.calls.some((c) => c.startsWith("unexpected")), stub.calls.join(","));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
