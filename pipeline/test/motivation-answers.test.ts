// "Why do you want this role", answered on SEEK Quick Apply only, from the
// person's own recorded line, through a door (Task 17, Review Focus 4).
//
// Danny decided on 18 October 2026 that the autopilot may answer this one
// question on his behalf, "only for quick apply stuff". What is held here is
// that the answer reaches only that question, on that form, under that
// consent, and only when it was written through land/form-answers.ts from the
// line he recorded and the role's current research:
//
// - matchField answers a free-text question isWhyThisRoleQuestion accepts (an
//   allowlist of whole questions) with the written answer
//   and records who wrote it; a behavioural question, a select, or a question
//   with no answer written stays operator_only;
// - a plan read from Greenhouse (ats-api) or Lever (ats-page) never carries it,
//   whatever the caller hands buildPlan; only a seek-dom plan does;
// - a consent older than 2026-10-18.1 does not cover it, and neither does a
//   withdrawn or unreadable one;
// - the door refuses an answer that does not restate the recorded line, with no
//   line recorded, written from another line, too long, with a tell, a gap, a
//   wish to learn, an unrecorded standing fact, a figure nothing cites, his
//   name, a date, or a sentence that is neither his line nor a cited fact about
//   the employer;
// - the autopilot's own wiring: an old consent, notes changed since, or a line
//   changed since all leave the question with him;
// - a remembered refusal for that question alone stops holding once an answer
//   is ready after it, and only then;
// - prepare writes the answer only for a family with a recorded line.
//
// Nothing here touches the network: Greenhouse and the model are stubbed.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stubModel, type StubRequest } from "./helpers/model-stub.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-motivation-"));
process.env.SEEKER_ROOT = root;
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of ["SEEKER_REVIEW_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "REVIEW_MAX_MINUTES"]) {
  delete process.env[name];
}

// --- the scratch install ----------------------------------------------------------------

const LINE = "I want a junior engineering role on a product that organisations depend on every day.";
const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Robin Quill",
  "- Graduation: **December 2025.** UNSW.",
  "- Work rights: Australian citizen (no sponsorship required).",
  "- Availability: **Available to start immediately.**",
  `- Motivation, for software roles: ${LINE}`,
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
  "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports; replaced WPForms with a bespoke in-house forms system; built features on HarbourHub, the internal work-central platform; migrated the company's Zapier workflows to self-hosted n8n.",
  "",
  "### block:study-capstone",
  "",
  "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
  "- Section: projects",
  "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage; wrote the scheduling service's API tests.",
  "",
].join("\n");

const F1 = {
  id: "F1",
  claim: "Xero has started rebuilding search.",
  quote: "Xero has started a search rebuild across its small business platform.",
  url: "https://www.xero.example/blog/search",
  title: "Search at Xero",
  published: "2026-09",
  source: "web" as const,
};
const F2 = {
  id: "F2",
  claim: "Xero serves 4.2 million subscribers.",
  quote: "Xero serves 4.2 million subscribers around the world.",
  url: "https://www.xero.example/about",
  title: "About Xero",
  published: null,
  source: "web" as const,
};

await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "m", profiles: ["m", "n"] }] }), "utf8");
const OLD_CONSENT = { granted_at: "2026-09-22T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "x" };
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      m: { enabled: true, consent: OLD_CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"] },
      n: { enabled: true, consent: OLD_CONSENT, boards: ["seek"], dailyCap: 8, perBoardDailyCap: { seek: 8 }, minScore: 60, requireScoredBy: ["api-key"] },
    },
  }),
  "utf8",
);

interface Role {
  id: string;
  title: string;
  company: string;
  body: string;
  boardJobId: string;
}

async function scratchProfile(slug: string, sot: string, roles: Role[]): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), sot, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const now = new Date().toISOString();
  for (const role of roles) {
    const url = `https://www.seek.com.au/job/${role.boardJobId}`;
    await writeFile(
      join(sync, "raw", `${role.id}.json`),
      JSON.stringify({ id: role.id, source: "seek", job_title: role.title, company: role.company, location: "Sydney NSW", url, body: role.body, body_hash: role.id, scraped_at: now }),
      "utf8",
    );
    await writeFile(
      join(sync, "jobs", `${role.id}.json`),
      JSON.stringify({
        id: role.id,
        job_title: role.title,
        company: role.company,
        location: "Sydney NSW",
        url,
        date_found: now,
        scraped_at: now,
        evaluated_at: now,
        fitness_score: 72,
        gap_analysis: "Nothing recorded shows Kubernetes.",
        ad_keywords_matched: ["TypeScript"],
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

const XERO_BODY = "Xero builds accounting software for small businesses across Australia and New Zealand.";
const syncM = await scratchProfile("m", SOT, [
  { id: "xero1", title: "Graduate Software Engineer", company: "Xero", body: XERO_BODY, boardJobId: "98000001" },
  { id: "xero2", title: "Graduate Software Engineer", company: "Xero", body: XERO_BODY, boardJobId: "98000002" },
]);

const { matchField, isWhyThisRoleQuestion, withinStatedLimit } = await import("../src/apply/match.js");
const { buildPlan, hashPlan, resolveFields } = await import("../src/apply/plan.js");
const { consentCovers, MOTIVATION_ANSWERS_SINCE, APPLY_CONSENT_VERSION } = await import("../src/apply/consent.js");
const { formAnswerProblems, landFormAnswer, loadFormAnswer } = await import("../src/land/form-answers.js");
const { motivationForPlan, loadLocalGateContext } = await import("../src/apply/autopilot.js");
const { localSkip } = await import("../src/apply/local-gates.js");
const { coerceProfile } = await import("../src/apply/policy.js");
const { answerBankDigest } = await import("../src/apply/honesty-memory.js");
const { documentContext } = await import("../src/land/document-quality.js");
const { loadProfileIndex } = await import("../src/scoring/profile-index.js");
const { figureKeys, letterRecord } = await import("../src/land/letter-numbers.js");
const { personWords } = await import("../src/land/form-answers.js");
const { recordNames } = await import("../src/guardrail8.js");
const { notesDigest } = await import("../src/research/role-notes.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
const { BatchRefused } = await import("../src/land/evaluations.js");
const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
type PlannedField = import("../src/apply/types.js").PlannedField;
type ApplyAnswer = import("../src/apply/types.js").ApplyAnswer;
type ApplyAnswerKey = import("../src/apply/types.js").ApplyAnswerKey;
type FormAnswer = import("../src/land/form-answers.js").FormAnswer;
type Candidate = import("../src/apply/autopilot.js").Candidate;
type LocalGateContext = import("../src/apply/local-gates.js").LocalGateContext;
type RememberedRefusal = import("../src/apply/honesty-memory.js").RememberedRefusal;
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;

const CURRENT_CONSENT = { granted_at: "2026-10-19T00:00:00.000Z", version: "2026-10-18.1", wording_sha: "x" };

/** Notes for a role, written as the door would keep them; returns the digest. */
async function writeNotes(sync: string, id: string, summary = "A graduate engineering role at Xero."): Promise<string> {
  const draft = {
    id,
    company: "Xero",
    job_title: "Graduate Software Engineer",
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-21T00:00:00.000Z",
    written_by: "api-key:gpt-5.5",
    researchable: true,
    summary,
    angle: "Xero is rebuilding search, so its platform team needs engineers who ship.",
    angle_fact_ids: ["F1", "F2"],
    facts: [F1, F2],
    lead_with: ["block:work-harbourlinetax"],
    gaps: ["Nothing recorded shows Kubernetes."],
    interview_prep: ["Be ready to talk about the forms system."],
  };
  const digest = notesDigest(draft);
  await mkdir(join(sync, "research-notes"), { recursive: true });
  await writeFile(join(sync, "research-notes", `${id}.json`), JSON.stringify({ ...draft, digest }, null, 2), "utf8");
  return digest;
}

const digest1 = await writeNotes(syncM, "xero1");
// Content other than xero1's: the digest covers the content and not the id.
await writeNotes(syncM, "xero2", "A second graduate engineering role at Xero.");

// His line verbatim, and the one fact about the employer as its quote has it
// (the rulings of 21 October 2026).
const ANSWER = `${LINE} ${F1.quote}`;
// The brief's own example. It drops words of his line ("that", "every day"),
// and its second sentence holds two words of the quote where most of it is
// needed, unbroken.
const BRIEF_ANSWER = "I want a junior engineering role on a product organisations depend on. Xero's search rebuild is that kind of product.";

// Task 13's drafted lines (task-13-report.md), each two sentences, which the
// door must accept typed exactly. They are never installed here: profiles/ is
// Danny's.
const SOFTWARE_LINE =
  "Customer-facing websites that people rely on are the kind of software I want to work on: used every day, by everyone, where accessibility and reliability are part of the job rather than extras. I would like to learn from experienced developers and technical leads on a codebase that real customers depend on.";
const DATA_LINE =
  "Building the platforms that turn source data into something analysts can trust is the engineering I want to learn. Turning dense financial product information into something a person can compare is the kind of work I would like to do more of.";
const answer = { answer: ANSWER, written_by: "api-key:gpt-5.5", employer: "Xero" };

const BANK: [ApplyAnswerKey, string][] = [
  ["first_name", "Robin"],
  ["last_name", "Quill"],
  ["preferred_name", "Robin"],
];
const bank = new Map<ApplyAnswerKey, ApplyAnswer>(
  BANK.map(([key, value]) => [key, { key, label: key, state: "answered", source: "source-of-truth", value } as ApplyAnswer]),
);
const field = (question: string, input_type = "textarea", field_id = "q1"): PlannedField => ({
  question,
  field_id,
  input_type,
  required: true,
  answer_key: null,
});

try {
  console.log("\nThe question, the field and the answer\n");
  {
    const answered = matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: answer });
    check("SEEK free text is answered", answered.value === answer.answer, JSON.stringify(answered));
    check("and records who wrote it", answered.written_by === "api-key:gpt-5.5", JSON.stringify(answered));
    check("as nothing the bank holds", answered.answer_key === null && answered.blocked_by === undefined);
    check(
      "a single-line text box is answered too",
      matchField(field("Why are you interested in this role?", "text"), bank, [], { writtenMotivation: answer }).value === ANSWER,
    );
    check(
      "a behavioural question stays held",
      matchField(field("Tell us about a time you resolved a conflict"), bank, [], { writtenMotivation: answer }).blocked_by === "operator_only",
    );
    const select = matchField(field("Why do you want to work for Xero?", "select"), bank, [], { writtenMotivation: answer });
    check("a select stays unanswered", select.value === undefined && select.written_by === undefined, JSON.stringify(select));
    const options = matchField({ ...field("Why do you want to work for Xero?", "select"), options: ["Career growth", "Pay"] }, bank, [], { writtenMotivation: answer });
    check("and so does one with options", options.value === undefined, JSON.stringify(options));
    check("with no answer it stays held", matchField(field("Why do you want to work for Xero?"), bank, [], {}).blocked_by === "operator_only");
    // His name is what typeableValue refuses in a typed box. An answer carrying
    // it is never typed in a changed form: the question stays with him.
    const named = matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: { ...answer, answer: `Robin wants this. ${ANSWER}` } });
    check("an answer that cannot be typed as written is not typed at all", named.value === undefined && named.blocked_by === "operator_only", JSON.stringify(named));

    // The allowlist (ruling of 21 October 2026): the whole question is one
    // clause asking why this role, about this role, position, job, team,
    // company, "us", or the employer by name.
    const typed = (question: string, employer = "Xero"): boolean =>
      matchField(field(question), bank, [], { writtenMotivation: { ...answer, employer } }).value !== undefined;
    for (const q of [
      "Why do you want to work for Xero?",
      "Why do you want to join us?",
      "Why do you want this role?",
      "Why would you like to join our team?",
      "Why do you wish to apply for this position?",
      "Why are you interested in this role?",
      "Why you're applying for this job",
      "What attracts you to this role?",
      "What interests you about the company?",
      "What draws you to our team?",
      "Why did you apply for this job?",
      "Why do you want to join our team at Xero?",
      "Why are you interested in working for Xero? (max 500 characters)",
      "  why DO you want to work for xero  * ",
    ]) {
      check(`a clean "why this role" is answered: "${q}"`, typed(q));
      check(`and isWhyThisRoleQuestion reads it: "${q}"`, isWhyThisRoleQuestion(q, "Xero"));
    }
    check("the employer by its full recorded name", typed("Why do you want to work for Xero Limited?", "Xero Limited"));
    // The wording MONEYME's form used on 29 October 2026, and its kin.
    check('"interested to work for" the employer', typed("Why are you interested to work for MONEYME?", "MONEYME"));
    check('"interested to join" us', typed("Why are you interested to join us?"));
    check('"interested to apply for" this role', typed("Why are you interested to apply for this role?"));
    for (const q of [
      "Why are you interested to relocate to Sydney?",
      "Why are you interested to work in Australia?",
      "Why are you interested to work part-time?",
      "Why are you interested to work for MONEYME, and what is your notice period?",
    ]) {
      check(`held, with "interested to": "${q}"`, !isWhyThisRoleQuestion(q, "MONEYME"));
    }
    check("a company that is not this employer is not this role", !typed("Why do you want to work for Atlassian?"));

    // A limit the question states (ruling of 21 October 2026, round 2): an
    // answer over it is not typed, and the question stays with him.
    check("the answer is longer than 50 characters, for the limit checks below", ANSWER.length > 50 && ANSWER.length < 500, String(ANSWER.length));
    check("\"(max 50 characters)\" with a longer answer: held", !typed("Why do you want this role? (max 50 characters)"));
    check("\"(max 500 characters)\" with an answer inside it: answered", typed("Why do you want this role? (max 500 characters)"));
    check("the hint before the question mark reads the same", typed("Why do you want this role (max 500 characters)?"));
    check("\"(20 words)\" with a longer answer: held", !typed("Why do you want to join us? (20 words)"));
    check("\"(maximum 100 words)\" with an answer inside it: answered", typed("Why do you want to join us? (maximum 100 words)"));
    check("\"(1,000 character limit)\" with an answer inside it: answered", typed("Why are you interested in this role? (1,000 character limit)"));
    check("withinStatedLimit counts characters", !withinStatedLimit("(max 10 characters)", "eleven chars") && withinStatedLimit("(max 12 characters)", "eleven chars"));
    check("and words", !withinStatedLimit("(2 words)", "three words here") && withinStatedLimit("(3 words)", "three words here"));
    check("and a question stating none is unlimited", withinStatedLimit("Why do you want this role?", "x".repeat(700)));
    check("nor a name the employer only shares a generic word of", !typed("Why do you want to work for Australia Post?", "Xero Australia"));

    // The reviewer's probes, every one held: a held-back question bundled with
    // the motivation one, then questions the old pattern read that are not "why
    // this role", then three it held correctly.
    for (const q of [
      "Why do you want to join us, and do you have any criminal convictions?",
      "Why do you want to work for us and are you bound by any restraints with your current employer",
      "Why do you want to work for us; do you consent to us contacting your previous employers",
      "Why are you applying, and please provide two referees",
      "Why are you applying for this role, and do you need any adjustments for the interview?",
      "Why are you interested in this role, and do you require any accommodations?",
      "Why do you want to apply for this role and do you hold a valid visa",
      "Why do you want to work for Xero and what are your salary expectations",
      "Why do you want to join us. Describe your experience with Kubernetes",
      "Why do you want this role? What is your notice period?",
      "Why do you want this role / are you available to start immediately",
      "Why do you want this role, also list two referees",
      "Why do you want to work in Australia?",
      "Why do you want to work in Australia rather than your home country?",
      "Why would you like to apply for sponsorship?",
      "Why do you want to work part-time?",
      "Why are you interested in relocating to Sydney?",
      "Why would you like to work with children?",
      "Why are you interested in working night shifts and weekends?",
      "Why are you applying for a role below your experience level?",
      "Why are you applying for a graduate role when you graduated over a year ago?",
      "Why are you interested in a contract position rather than a permanent one?",
      "Why are you leaving your current role?",
      "Is there anything else you'd like us to know?",
      "Anything else you would like us to know about you?",
      "Tell us about yourself",
      "Tell us about a time you led a team",
      "Why should we hire you?",
      "What are your salary expectations?",
      "Why did you leave your last job?",
      "In a few sentences, why do you want to work for us?",
    ]) {
      const held = matchField(field(q), bank, [], { writtenMotivation: answer });
      check(`held: "${q}"`, held.value === undefined && held.written_by === undefined, JSON.stringify(held));
      check(`and isWhyThisRoleQuestion refuses it: "${q}"`, !isWhyThisRoleQuestion(q, "Xero"));
    }

    const without = [matchField(field("Why do you want to work for Xero?"), bank, [], {})];
    const withIt = [matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: answer })];
    const changed = [matchField(field("Why do you want to work for Xero?"), bank, [], { writtenMotivation: { ...answer, answer: `${ANSWER} ` + "Xero serves 4.2 million subscribers around the world." } })];
    check("the answer is part of the plan's hash", hashPlan(without, "u") !== hashPlan(withIt, "u"));
    check("so a changed answer makes an authorisation stale", hashPlan(withIt, "u") !== hashPlan(changed, "u"));
    const relabelled = withIt.map((f) => ({ ...f, written_by: "someone else" }));
    check("and who wrote it is not (the value is what was authorised)", hashPlan(withIt, "u") === hashPlan(relabelled, "u"));
  }

  console.log("\nOnly a SEEK Quick Apply plan carries it\n");
  {
    const derivedBank = { slug: "m", answers: [], domains: [], unmapped: [] };
    const fields = [field("Why do you want to work for Xero?")];
    const seek = resolveFields(fields, derivedBank, "seek-dom", { writtenMotivation: answer });
    check("seek-dom: answered", seek[0]?.value === ANSWER, JSON.stringify(seek));
    for (const source of ["ats-api", "ats-page", "none"] as const) {
      const other = resolveFields(fields, derivedBank, source, { writtenMotivation: answer });
      check(`${source}: held`, other[0]?.value === undefined && other[0]?.blocked_by === "operator_only", JSON.stringify(other));
    }

    // A Greenhouse form, read through buildPlan with the answer handed in.
    const saved = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      asked.push(url);
      if (url.startsWith("https://boards-api.greenhouse.io/")) {
        return new Response(
          JSON.stringify({
            questions: [
              { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
              { label: "Why do you want to join us?", required: true, fields: [{ name: "question_1", type: "textarea" }] },
            ],
            demographic_questions: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    try {
      const built = await buildPlan({
        slug: "m",
        jobId: "gh1",
        url: "https://boards.greenhouse.io/acme/jobs/4000001",
        sotPath: join(root, "profiles", "m", "USER.md"),
        answersFile: join(syncM, "apply-answers.json"),
        writtenMotivation: answer,
      });
      const why = built.plan?.fields.find((f) => f.field_id === "question_1");
      check("the Greenhouse form was read (from the stub)", built.plan?.source === "ats-api" && asked.length === 1, `${JSON.stringify(asked)} ${built.note ?? ""}`);
      check("a Greenhouse plan's motivation question stays operator_only", why?.value === undefined && why?.blocked_by === "operator_only", JSON.stringify(why));
      check("and stays on the unresolved list", built.plan?.unresolved.some((f) => f.field_id === "question_1") === true);
    } finally {
      globalThis.fetch = saved;
    }

    // The supervised path never hands one in: only the autopilot does.
    const supervised = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply.ts"), "utf8");
    check("apply.ts (a person's plan) never passes a written answer", !/writtenMotivation/.test(supervised));
  }

  console.log("\nThe consent that covers it\n");
  {
    check("the wording's version is 2026-10-18.1", APPLY_CONSENT_VERSION === "2026-10-18.1", APPLY_CONSENT_VERSION);
    check("and motivation answers start with it", MOTIVATION_ANSWERS_SINCE === "2026-10-18.1", MOTIVATION_ANSWERS_SINCE);
    check("an older consent does not cover it", !consentCovers({ granted_at: "2026-09-22T00:00:00Z", version: "2026-08-26.1", wording_sha: "x" }, MOTIVATION_ANSWERS_SINCE));
    check("a current one does", consentCovers({ granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.1", wording_sha: "x" }, MOTIVATION_ANSWERS_SINCE));
    check("a later one does", consentCovers({ granted_at: "2026-12-01T00:00:00Z", version: "2026-11-30.2", wording_sha: "x" }, MOTIVATION_ANSWERS_SINCE));
    check("a later revision the same day does", consentCovers({ granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.10", wording_sha: "x" }, "2026-10-18.2"));
    check("an earlier revision the same day does not", !consentCovers({ granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.1", wording_sha: "x" }, "2026-10-18.2"));
    check("a withdrawn one does not", !consentCovers({ ...CURRENT_CONSENT, withdrawn_at: "2026-10-20T00:00:00Z" }, MOTIVATION_ANSWERS_SINCE));
    check("no record does not", !consentCovers(null, MOTIVATION_ANSWERS_SINCE));
    // coerceApplyConsent records a missing version as "unknown", which sorts
    // after every digit as a string.
    check("an unknown version does not", !consentCovers({ ...CURRENT_CONSENT, version: "unknown" }, MOTIVATION_ANSWERS_SINCE));
    check("nor a version that is not a date", !consentCovers({ ...CURRENT_CONSENT, version: "9" }, MOTIVATION_ANSWERS_SINCE));
  }

  console.log("\nThe door\n");
  const sot = SOT;
  const index = await loadProfileIndex(join(root, "profiles", "m", "USER.md"));
  const fa: FormAnswer = {
    id: "xero1",
    kind: "why-this-role",
    answer: ANSWER,
    family: "software",
    motivation_line: LINE,
    employer_facts: [{ id: F1.id, quote: F1.quote, url: F1.url }],
    research_digest: digest1,
    written_by: "api-key:gpt-5.5",
    written_at: "2026-10-21T00:00:00.000Z",
  };
  const NUMBERS = { record: letterRecord(sot, index.blocks, [LINE]), title: figureKeys("Graduate Software Engineer"), employer: "Xero" };
  // The facts an answer cites and his names travel beside the figures now: no
  // fact supplies a figure (final review B, round 3).
  const numbers = (facts: Array<{ quote: string }>) => ({ numbers: NUMBERS, facts });
  const ctx = {
    doc: documentContext(sot, index.blocks),
    recordedLine: LINE as string | null,
    ...numbers(fa.employer_facts),
    ownNames: recordNames(index.blocks),
    person: personWords(index.name),
    quoted: "Graduate Software Engineer Xero",
  };
  {
    const good = formAnswerProblems(fa, ctx);
    check("his line and the cited fact as its quote has it passes", good.length === 0, good.join(" | "));
    check("his line alone passes", formAnswerProblems({ ...fa, answer: LINE, employer_facts: [] }, { ...ctx, ...numbers([]) }).length === 0);
    // Round 3: the tail is one whole sentence of a cited quote, verbatim.
    const F3 = {
      id: "F3",
      quote: "Xero has started a search rebuild across its small business platform. The new search launches next year for every subscriber.",
      url: "https://www.xero.example/blog/search-2",
    };
    const sentenceOf = formAnswerProblems(
      { ...fa, answer: `${LINE} Xero has started a search rebuild across its small business platform.`, employer_facts: [F3] },
      { ...ctx, ...numbers([F3]) },
    );
    check("one whole sentence of a two-sentence quote, verbatim, passes", sentenceOf.length === 0, sentenceOf.join(" | "));
    const noStopTail = formAnswerProblems({ ...fa, answer: `${LINE} ${F1.quote.replace(/\.$/, "")}` }, ctx);
    check("the quote's sentence without its closing full stop passes", noStopTail.length === 0, noStopTail.join(" | "));
    const dashLine = "I want a junior engineering role — on a product that organisations depend on every day.";
    const ownDash = formAnswerProblems(
      { ...fa, motivation_line: dashLine, answer: `${dashLine} ${F1.quote}` },
      { ...ctx, recordedLine: dashLine },
    );
    check("a character of his own line that is not ASCII (an em dash) may be typed", ownDash.length === 0, ownDash.join(" | "));

    // T1, T2, T3 of the second re-review, and the shapes around them: each is
    // refused because the tail is not a whole quote sentence typed exactly, or
    // types what is neither his line nor plain keyboard text.
    const negated = { id: "F4", quote: "Xero has not started a search rebuild across its small business platform.", url: "https://www.xero.example/n" };
    const qualified = { id: "F5", quote: "Xero has started a search rebuild across its small business platform, which is not yet live.", url: "https://www.xero.example/q" };
    const hires = { id: "F6", quote: "Xero hires graduate engineers into its platform team and pairs them with mentors.", url: "https://www.xero.example/h" };
    const ours = { id: "F7", quote: "We have started a search rebuild across our small business platform.", url: "https://www.xero.example/w" };
    const unnamed = { id: "F8", quote: "The new search launches next year for every subscriber.", url: "https://www.xero.example/u" };
    const curly = { id: "F9", quote: "Xero’s search rebuild spans its small business platform.", url: "https://www.xero.example/c" };
    const tails: Array<[string, string, { id: string; quote: string; url: string }]> = [
      ["T1: a negation dropped from the quote", "Xero has started a search rebuild across its small business platform.", negated],
      ["T1: a trailing qualifier dropped from the quote", "Xero has started a search rebuild across its small business platform.", qualified],
      ["T2: a claim about him built from the quote's own words", "Xero hires graduate engineers into its platform team and pairs them with mentors and this graduate is at Xero.", hires],
      ["T3: the quote, then three years' experience in Chinese", "Xero has started a search rebuild across its small business platform 我有三年经验.", F1],
      ["T3: the quote with a Cyrillic word appended", "Xero has started a search rebuild across its small business platform опыт.", F1],
      ["an appended word", "Xero has started a search rebuild across its small business platform today.", F1],
      ["a dropped word", "Xero has started a search rebuild across its business platform.", F1],
      ["a reordered quote", "Across its small business platform, Xero has started a search rebuild.", F1],
      ["a merged half-sentence", "Xero has started a search rebuild across its small business platform and the new search launches next year.", F3],
      ["the second half of one sentence alone", "a search rebuild across its small business platform.", F1],
      ["both sentences of a quote", "Xero has started a search rebuild across its small business platform. The new search launches next year for every subscriber.", F3],
      ["a quote sentence that does not name the employer", "The new search launches next year for every subscriber.", unnamed],
      ["a quote sentence in the employer's first person", "We have started a search rebuild across our small business platform.", ours],
      ["a typographic apostrophe his line does not have", "Xero’s search rebuild spans its small business platform.", curly],
      ["an uncited quote", F2.quote, F1],
    ];
    for (const [name, tail, fact] of tails) {
      const problems = formAnswerProblems({ ...fa, answer: `${LINE} ${tail}`, employer_facts: [fact] }, { ...ctx, ...numbers([fact]) });
      check(`${name} is refused`, problems.length > 0, `passed: ${tail}`);
    }
    check(
      "the same apostrophe typed straight passes: the quote matches under the line's normalisation",
      formAnswerProblems({ ...fa, answer: `${LINE} Xero's search rebuild spans its small business platform.`, employer_facts: [curly] }, { ...ctx, ...numbers([curly]) })
        .length === 0,
    );
    const L0 = LINE.replace(/\.$/, "");
    for (const [name, answerText] of [
      ["\"!\" in place of his line's full stop", `${L0}!`],
      ["\"?\" in place of his line's full stop", `${L0}?`],
      ["\"!\" before the quote sentence", `${L0}! ${F1.quote}`],
      ["no full stop between his line and the quote sentence", `${L0} ${F1.quote}`],
    ] as const) {
      check(`${name} is refused`, formAnswerProblems({ ...fa, answer: answerText }, ctx).length > 0, `passed: ${answerText}`);
    }
    const withFigure = {
      ...fa,
      answer: `${LINE} Xero serves 4.2 million subscribers around the world.`,
      employer_facts: [{ id: F2.id, quote: F2.quote, url: F2.url }],
    };
    // Final review B, round 3: no employer figure enters a document typed under
    // his name. The quote's sentence names the employer, so it carries no figure
    // but the ad title's, here as in a letter, and the writer is never handed it.
    const figure = formAnswerProblems(withFigure, { ...ctx, ...numbers(withFigure.employer_facts) });
    check("a cited employer figure, even as the quote states it, is refused", figure.some((p) => /names the employer/.test(p)), figure.join(" | "));
    const noStop = formAnswerProblems({ ...fa, answer: LINE.replace(/\.$/, ""), employer_facts: [] }, { ...ctx, ...numbers([]) });
    check("his line without its closing full stop passes: only that is normalised", noStop.length === 0, noStop.join(" | "));

    // The two-sentence lines Task 13 drafted, typed exactly (round 2's new
    // finding: each of their sentences holds about half the line's words, and a
    // per-sentence check refused the line as recorded).
    const lineAs = (family: "software" | "data", line: string, answerText: string, facts: FormAnswer["employer_facts"] = []): string[] =>
      formAnswerProblems(
        { ...fa, family, motivation_line: line, answer: answerText, employer_facts: facts },
        { ...ctx, recordedLine: line, ...numbers(facts) },
      );
    for (const [family, line] of [
      ["software", SOFTWARE_LINE],
      ["data", DATA_LINE],
    ] as const) {
      const verbatim = lineAs(family, line, line);
      check(`his two-sentence ${family} line, typed exactly, passes`, verbatim.length === 0, verbatim.join(" | "));
      const withFact = lineAs(family, line, `${line} ${F1.quote}`, [{ id: F1.id, quote: F1.quote, url: F1.url }]);
      check(`and followed by the one cited fact, passes`, withFact.length === 0, withFact.join(" | "));
    }

    // Round 2: the reason is his line verbatim. A deletion, a reorder and a
    // single added word are each refused, and so is every probe the re-review
    // found turning his wish into a claim.
    const firstOf = (line: string): string => (line.split(/(?<=\.) /)[0] ?? line);
    const lineProbes: Array<[string, "software" | "data" | null, string, string]> = [
      ["a deletion (\"every day\") is refused", null, LINE, "I want a junior engineering role on a product that organisations depend on."],
      ["a reorder is refused", null, LINE, "I want a junior engineering role that organisations depend on every day, on a product."],
      ["a single added word is refused", null, LINE, "I want a junior engineering role on a great product that organisations depend on every day."],
      ["a different capital letter is refused", null, LINE, "I want a Junior engineering role on a product that organisations depend on every day."],
      ["\"My junior engineering role is on a product...\" is refused", null, LINE, "My junior engineering role is on a product that organisations depend on every day."],
      ["his line, then \"I am on a product...\", is refused", null, LINE, `${LINE} I am on a product that organisations depend on every day.`],
      ["his line, then \"Organisations depend on me every day.\", is refused", null, LINE, `${LINE} Organisations depend on me every day.`],
      ["his line, then \"My product organisations depend on every day.\", is refused", null, LINE, `${LINE} My product organisations depend on every day.`],
      ["his line, then \"I am the product.\", is refused", null, LINE, `${LINE} I am the product.`],
      ["his line, then \"I am junior.\", is refused", null, LINE, `${LINE} I am junior.`],
      ["\"...on your product...\", a claim about the employer, is refused", null, LINE, "I want a junior engineering role on your product that organisations depend on every day."],
      ["his line, then \"This role is on a product...\", is refused", null, LINE, `${LINE} This role is on a product that organisations depend on every day.`],
      ["his line, then \"It is a product...\", is refused", null, LINE, `${LINE} It is a product that organisations depend on every day.`],
      ["his line, then \"Your role is on a product...\", is refused", null, LINE, `${LINE} Your role is on a product that organisations depend on every day.`],
      ["his line said twice is refused", null, LINE, `${LINE} ${LINE}`],
      ["his line said four times is refused", null, LINE, `${LINE} ${LINE} ${LINE} ${LINE}`],
      ["the software line, then \"I am experienced.\", is refused", "software", SOFTWARE_LINE, `${SOFTWARE_LINE} I am experienced.`],
      ["the software line, then \"Real customers depend on me.\", is refused", "software", SOFTWARE_LINE, `${SOFTWARE_LINE} Real customers depend on me.`],
      [
        "the software line, then \"Experienced developers and technical leads depend on me.\", is refused",
        "software",
        SOFTWARE_LINE,
        `${SOFTWARE_LINE} Experienced developers and technical leads depend on me.`,
      ],
      [
        "the software line's first sentence, then \"I learn from experienced developers...\" (\"would like to\" dropped), is refused",
        "software",
        SOFTWARE_LINE,
        `${firstOf(SOFTWARE_LINE)} I learn from experienced developers and technical leads on a codebase that real customers depend on.`,
      ],
      ["the software line with \"Your\" put in front of it is refused", "software", SOFTWARE_LINE, `Your ${SOFTWARE_LINE.charAt(0).toLowerCase()}${SOFTWARE_LINE.slice(1)}`],
      [
        "the data line, then \"I am building the platforms...\", is refused",
        "data",
        DATA_LINE,
        `${DATA_LINE} I am building the platforms that turn source data into something analysts can trust.`,
      ],
      ["the data line, then \"Analysts can trust me.\", is refused", "data", DATA_LINE, `${DATA_LINE} Analysts can trust me.`],
      [
        "the data line's first sentence, then \"...the kind of work I do.\", is refused",
        "data",
        DATA_LINE,
        `${firstOf(DATA_LINE)} Turning dense financial product information into something a person can compare is the kind of work I do.`,
      ],
      ["the data line's first sentence alone (a deletion) is refused", "data", DATA_LINE, firstOf(DATA_LINE)],
    ];
    for (const [name, family, line, answerText] of lineProbes) {
      const problems = lineAs(family ?? "software", line, answerText);
      check(name, problems.length > 0, `passed: ${answerText}`);
    }

    const L = LINE.replace(/\.$/, "");
    const twoFacts = [
      { id: F1.id, quote: F1.quote, url: F1.url },
      { id: F2.id, quote: F2.quote, url: F2.url },
    ];
    const refusals: Array<[string, FormAnswer, Partial<typeof ctx>?]> = [
      ["an answer not restating his line is refused", { ...fa, answer: "I am passionate about search." }],
      ["the brief's own example is refused: two words of the quote are not the quote", { ...fa, answer: BRIEF_ANSWER }],
      ["a restatement that adds a wish he never recorded is refused", { ...fa, answer: `${L}, and I love fintech.` }],
      ["a restatement that negates his line is refused", { ...fa, answer: "I do not want a junior engineering role on a product that organisations depend on every day." }],
      ["a contraction his line does not hold is refused", { ...fa, answer: "I'd like a junior engineering role on a product that organisations depend on every day." }],
      ["his line's words in another order are refused", { ...fa, answer: "I want a product that organisations depend on every day, a junior engineering role." }],
      ["the employer named inside his line is refused", { ...fa, answer: `${L}, like Xero.` }],
      // The reviewer's probes on the words around his line (Important 5).
      ['"as an experienced engineer" is refused', { ...fa, answer: `${L}, as an experienced engineer.` }],
      ['"my proven ability" is refused', { ...fa, answer: `${L}, with a strong team, where my proven ability and understanding are used well.` }],
      ['"my years of experience" is refused', { ...fa, answer: `${L}, where my years of experience are used well.` }],
      ['"build skills and gain more knowledge" is refused', { ...fa, answer: `${L}, and I would like to build skills and gain more knowledge.` }],
      ['"keen to develop experience and skills" is refused', { ...fa, answer: `${L}, and I am keen to develop experience and skills.` }],
      ['"an AI product" is refused', { ...fa, answer: "I want a junior engineering role on an AI product that organisations depend on every day." }],
      ['"100 organisations", a figure his line does not hold, is refused', { ...fa, answer: "I want a junior engineering role on a product that 100 organisations depend on every day." }],
      // The reviewer's probes on the employer sentence (Important 4).
      ["an employer claim the quote does not make is refused", { ...fa, answer: `${LINE} Xero's search rebuild across its small business platform is the most ambitious engineering project in Australia.` }],
      ['"the applicant has always dreamed of" is refused', { ...fa, answer: `${LINE} Xero's search rebuild is exactly the work the applicant has always dreamed of doing.` }],
      ['"this applicant loves" is refused', { ...fa, answer: `${LINE} Xero's search rebuild is the kind of product this applicant loves.` }],
      ['"the reason for this application" is refused', { ...fa, answer: `${LINE} Your search rebuild across the small business platform is the reason for this application.` }],
      ["a skill claim in the third person is refused", { ...fa, answer: `${LINE} Xero's search rebuild across its small business platform runs on TypeScript, which the applicant knows well.` }],
      ['"welcoming and supportive of graduates" is refused', { ...fa, answer: `${LINE} Xero's search rebuild team is welcoming and supportive of graduates.` }],
      ["an employer sentence holding a word about him is refused", { ...fa, answer: `${LINE} Xero has started a search rebuild across its small business platform for candidates.` }],
      ["an employer sentence repeating too little of the quote is refused", { ...fa, answer: `${LINE} Xero has started a search rebuild.` }],
      [
        "two sentences about the employer are refused",
        { ...fa, answer: `${LINE} Xero has started a search rebuild across its small business platform. Xero serves 4.2 million subscribers around the world.`, employer_facts: twoFacts },
        { ...numbers(twoFacts) },
      ],
      ["an answer with no recorded line is refused", fa, { recordedLine: null }],
      ["an answer written from a line other than the recorded one is refused", { ...fa, motivation_line: "I want to work somewhere with a good canteen." }],
      ["an empty answer is refused", { ...fa, answer: "   " }],
      ["more than four sentences is refused", { ...fa, answer: `${LINE} ${LINE} ${LINE} ${LINE} ${LINE}` }],
      ["more than 700 characters is refused", { ...fa, answer: `${L}${", and a product that organisations depend on every day".repeat(14)}.` }],
      ["a tell is refused", { ...fa, answer: `I am writing to express my interest in this role. ${LINE}` }],
      ["a gap statement is refused", { ...fa, answer: `${LINE} I have not worked with Kubernetes.` }],
      ["a wish to learn what is missing is refused", { ...fa, answer: `${LINE} I am keen to gain experience in search.` }],
      ["an unrecorded standing fact is refused", { ...fa, answer: `${LINE} My notice period is two weeks.` }],
      ["a figure no fact quotes is refused", { ...fa, answer: `${LINE} Xero's search rebuild serves 5 million small business subscribers.` }],
      ["his name is refused", { ...fa, answer: `${LINE} Robin admires Xero's search rebuild across its small business platform.` }],
      ["a dated note is refused", { ...fa, answer: `${LINE} Xero's search rebuild started on 3 September 2026.` }],
      ["a provenance sentence is refused", { ...fa, answer: `${LINE} Recorded by the pipeline from the search rebuild across its small business platform.` }],
      ["a sentence that is neither his line nor a cited fact is refused", { ...fa, answer: `${LINE} Search matters to everyone.` }],
      ["an employer sentence about no cited fact is refused", { ...fa, answer: `${LINE} Xero has a strong team culture.` }],
      ["a first-person sentence about the employer is refused", { ...fa, answer: `${LINE} I admire Xero's search rebuild across its small business platform.` }],
      ["a sentence naming his own employer is not about theirs", { ...fa, answer: `${LINE} Harbourline Tax had a search rebuild across its small business platform too.` }],
    ];
    for (const [name, a, over] of refusals) {
      const problems = formAnswerProblems(a, { ...ctx, ...(over ?? {}) });
      check(name, problems.length > 0, `passed: ${a.answer}`);
    }
  }

  console.log("\nLanding and loading\n");
  {
    const m = await loadProfile("m");
    await landFormAnswer(m, fa);
    const loaded = await loadFormAnswer(syncM, "xero1");
    check("a checked answer lands and loads back", loaded !== null && loaded.answer === ANSWER && loaded.research_digest === digest1, JSON.stringify(loaded));
    check("with its instrument", loaded?.written_by === "api-key:gpt-5.5");
    check("stamped when it landed", loaded !== null && Math.abs(Date.parse(loaded.written_at) - Date.now()) < 60_000, String(loaded?.written_at));
    check("nothing on file is null", (await loadFormAnswer(syncM, "nothing-here")) === null);
    check("an id that is not a job id is null", (await loadFormAnswer(syncM, "../m/jobs/xero1")) === null);

    const refusedBy = async (a: FormAnswer): Promise<string> => {
      try {
        await landFormAnswer(m, a);
        return "";
      } catch (err: unknown) {
        return err instanceof BatchRefused ? err.message : `threw ${String(err)}`;
      }
    };
    check("notes it was not written from are refused", /research notes/.test(await refusedBy({ ...fa, id: "xero2" })));
    check("a fact the notes do not hold is refused", /not in the research notes/.test(await refusedBy({ ...fa, employer_facts: [{ id: "F9", quote: F1.quote, url: F1.url }] })));
    check("a fact quoted differently from the notes is refused", /quote and page/.test(await refusedBy({ ...fa, employer_facts: [{ id: "F1", quote: `${F1.quote} Really.`, url: F1.url }] })));
    check("a family that is not the role's is refused", /software/.test(await refusedBy({ ...fa, family: "data" })));
    check("an unsafe id is refused before anything is read", /not a job id/.test(await refusedBy({ ...fa, id: "../../etc" })));
    check("an answer the door refuses is not written", /restate/.test(await refusedBy({ ...fa, id: "xero2", research_digest: (await writeNotes(syncM, "xero2")), answer: "I am passionate about search." })));
    check("and nothing was written for it", (await loadFormAnswer(syncM, "xero2")) === null);
  }

  console.log("\nThe autopilot's own wiring\n");
  {
    const m = await loadProfile("m");
    const old = await motivationForPlan(m, OLD_CONSENT, "xero1");
    check("an older consent gives the plan no answer", old.written === undefined && /2026-10-18\.1/.test(old.why ?? ""), JSON.stringify(old));
    const current = await motivationForPlan(m, CURRENT_CONSENT, "xero1");
    check("a current consent and the landed answer give the plan its answer", current.written?.answer === ANSWER && current.written.written_by === "api-key:gpt-5.5", JSON.stringify(current));
    check("with the employer the role's evaluation names, for the question to be read against", current.written?.employer === "Xero", JSON.stringify(current));
    const withdrawn = await motivationForPlan(m, { ...CURRENT_CONSENT, withdrawn_at: "2026-10-20T00:00:00Z" }, "xero1");
    check("a withdrawn consent gives it none", withdrawn.written === undefined);
    const none = await motivationForPlan(m, CURRENT_CONSENT, "xero2");
    check("no answer written gives none, and says nothing", none.written === undefined && none.why === undefined, JSON.stringify(none));

    // The notes change after the answer was written: the digest no longer matches.
    await writeNotes(syncM, "xero1", "A graduate engineering role at Xero, rewritten.");
    const stale = await motivationForPlan(m, CURRENT_CONSENT, "xero1");
    check("notes changed since it was written give none", stale.written === undefined && /research notes/.test(stale.why ?? ""), JSON.stringify(stale));
    await writeNotes(syncM, "xero1");
    check("and the same notes again give it back", (await motivationForPlan(m, CURRENT_CONSENT, "xero1")).written?.answer === ANSWER);

    // His line changes after the answer was written.
    const sotPath = join(root, "profiles", "m", "USER.md");
    await writeFile(sotPath, SOT.replace(LINE, "I want to build tools that small businesses rely on."), "utf8");
    const moved = await motivationForPlan(m, CURRENT_CONSENT, "xero1");
    check("a line changed since it was written gives none", moved.written === undefined && /line/.test(moved.why ?? ""), JSON.stringify(moved));
    await writeFile(sotPath, SOT, "utf8");

    const source = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply", "autopilot.ts"), "utf8");
    const start = source.indexOf("export async function runAutopilot(");
    const run = source.slice(start, source.indexOf("\n}\n", start));
    check("the send loop asks motivationForPlan with the policy's consent", /motivationForPlan\(profile, policy\.consent, candidate\.id\)/.test(run));
    check("and hands buildPlan what it gives", /buildPlan\(\{[\s\S]{0,600}writtenMotivation: motivation\.written/.test(run));
  }

  console.log("\nA remembered refusal for the question alone\n");
  {
    const m = await loadProfile("m");
    const NOW = new Date();
    const candidate = { id: "xero1", company: "Xero", title: "Graduate Software Engineer", score: 72, url: "", board: "seek", ad: { body: "" } } as unknown as Candidate;
    const motivationOnly: RememberedRefusal = {
      at: "2026-10-20T00:00:00.000Z",
      reason: "1 question(s) refused.",
      refusals: [{ code: "unresolved_field", question: "Why do you want to work for Xero?", detail: "only you can answer this one" }],
    };
    const base: LocalGateContext = {
      ledger: { version: 1, entries: [] },
      mailbox: [],
      policy: coerceProfile({}),
      now: NOW,
      blocked: new Set<string>(),
      applyability: new Map(),
      commercialYears: 0,
      remembered: new Map([["xero1", motivationOnly]]),
      bankDigest: "d1",
      held: [],
      statuses: new Map<string, string>(),
      motivationReady: new Map(),
    };
    const gates = ["remembered_refusal"] as const;
    check("with no answer ready it holds", localSkip(candidate, base, gates)?.outcome === "skipped_honesty");
    check(
      "an answer ready after the refusal ends it",
      localSkip(candidate, { ...base, motivationReady: new Map([["xero1", "2026-10-21T00:00:00.000Z"]]) }, gates) === null,
    );
    check(
      "an answer ready before the refusal does not",
      localSkip(candidate, { ...base, motivationReady: new Map([["xero1", "2026-10-19T00:00:00.000Z"]]) }, gates)?.outcome === "skipped_honesty",
    );
    const mixed: RememberedRefusal = {
      ...motivationOnly,
      refusals: [...motivationOnly.refusals, { code: "unresolved_field", question: "Do you hold a current driver's licence?", detail: "the profile has not established this fact" }],
    };
    check(
      "a refusal with another question in it holds",
      localSkip(candidate, { ...base, remembered: new Map([["xero1", mixed]]), motivationReady: new Map([["xero1", "2026-10-21T00:00:00.000Z"]]) }, gates)?.outcome === "skipped_honesty",
    );
    const essay: RememberedRefusal = {
      ...motivationOnly,
      refusals: [{ code: "unresolved_field", question: "Tell us why you would be a good fit", detail: "only you can answer this one" }],
    };
    check(
      "a refusal for a question the answer never reaches holds",
      localSkip(candidate, { ...base, remembered: new Map([["xero1", essay]]), motivationReady: new Map([["xero1", "2026-10-21T00:00:00.000Z"]]) }, gates)?.outcome === "skipped_honesty",
    );
    // The questions the old pattern read and the allowlist does not: a form
    // held on one of them is not read again, and so never sent, when an answer
    // is ready. Nor is one held on a bundled question.
    for (const q of [
      "Why do you want to work in Australia?",
      "Why do you want to work part-time?",
      "Why would you like to apply for sponsorship?",
      "Why do you want to join us, and do you have any criminal convictions?",
      "Why do you want to work for Atlassian?",
    ]) {
      const held: RememberedRefusal = { ...motivationOnly, refusals: [{ code: "unresolved_field", question: q, detail: "only you can answer this one" }] };
      check(
        `a refusal on "${q}" holds with an answer ready`,
        localSkip(candidate, { ...base, remembered: new Map([["xero1", held]]), motivationReady: new Map([["xero1", "2026-10-21T00:00:00.000Z"]]) }, gates)?.outcome === "skipped_honesty",
      );
    }
    const otherEmployer = { ...candidate, company: "Atlassian" } as Candidate;
    check(
      "and a refusal naming Xero holds for a role at another employer",
      localSkip(otherEmployer, { ...base, motivationReady: new Map([["xero1", "2026-10-21T00:00:00.000Z"]]) }, gates)?.outcome === "skipped_honesty",
    );

    // The loader builds it, from a run report and the answer on disk.
    const digest = await answerBankDigest(m.sotPath, m.applyAnswersFile);
    check("the rules can be read here", digest !== null);
    await writeFile(
      join(syncM, "apply-runs", "autopilot-2026-10-20T00-00-00.json"),
      JSON.stringify({
        started_at: "2026-10-20T00:00:00.000Z",
        outcomes: [{ job_id: "xero1", outcome: "skipped_honesty", reason: "refused", refusals: motivationOnly.refusals, bank_digest: digest, refused_at: new Date(Date.now() - 3_600_000).toISOString() }],
      }),
      "utf8",
    );
    const load = async (consent: typeof CURRENT_CONSENT | null): Promise<LocalGateContext> =>
      loadLocalGateContext({
        profile: m,
        syncRoot: syncM,
        policy: coerceProfile({ enabled: true, boards: ["seek"], consent }),
        now: new Date(),
        ledger: { version: 1, entries: [] },
        mailbox: [],
        bankJson: "{}",
      });
    const loaded = await load({ ...CURRENT_CONSENT, granted_at: new Date(Date.now() - 7_200_000).toISOString() });
    check("the refusal was remembered", loaded.remembered.has("xero1"));
    check("an answer that landed after it is ready", loaded.motivationReady.has("xero1"), JSON.stringify([...loaded.motivationReady]));
    check("so the form is read again", localSkip(candidate, loaded, gates) === null);
    const noConsent = await load(OLD_CONSENT);
    check("under a consent that does not cover it, nothing is ready", !noConsent.motivationReady.has("xero1"));
    check("and the refusal holds", localSkip(candidate, noConsent, gates)?.outcome === "skipped_honesty");
    await rm(join(syncM, "apply-runs", "autopilot-2026-10-20T00-00-00.json"));
  }

  console.log("\nPrepare writes it only for a family with a recorded line\n");
  {
    const NO_LINE_SOT = SOT.replace(`- Motivation, for software roles: ${LINE}`, "- Motivation, for insurance roles: I want to price risk for people who need cover.");
    const syncN = await scratchProfile("n", NO_LINE_SOT, [
      { id: "nu1", title: "Graduate Software Engineer", company: "Nu Recruitment", body: "Our client is hiring a graduate engineer to build tools in TypeScript.", boardJobId: "98000011" },
    ]);
    const syncM2 = join(root, "sync", "m");
    await scratchProfile("m", SOT, [
      { id: "mu1", title: "Graduate Software Engineer", company: "Mu Recruitment", body: "Our client is hiring a graduate engineer to build tools in TypeScript.", boardJobId: "98000012" },
      { id: "mu2", title: "Graduate Software Engineer", company: "Mu Recruitment", body: "Our client is hiring a graduate engineer to build tools in TypeScript, again.", boardJobId: "98000013" },
    ]);
    const NOTES = {
      summary: "A recruiter's advertisement for a graduate engineer.",
      angle: "The advertisement describes a graduate engineering role building tools for a client.",
      angle_fact_ids: [],
      lead_with: ["block:work-harbourlinetax"],
      gaps: ["Nothing recorded shows Kubernetes."],
      interview_prep: ["Be ready to explain the forms system."],
    };
    const RESUME = [
      "Robin Quill",
      "Graduate Software Engineer",
      "robin@example.com",
      "",
      "EXPERIENCE",
      "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)",
      "- Built harbourline.example, a client-facing platform where property clients view their reports.",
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
    const companyOf = (r: StubRequest): string => /^company: (.+)$/m.exec(r.user)?.[1]?.trim() ?? "the employer";
    const LETTER = (r: StubRequest): unknown => ({
      letter_shape: "early-career",
      letter_paragraphs: [
        `I am applying for the Graduate Software Engineer role at ${companyOf(r)}. I completed a Bachelor of Science at UNSW in December 2025 and worked as a Software Engineer at Harbourline Tax from June to August 2026.`,
        "The advertisement describes building tools in TypeScript. At Harbourline Tax I built harbourline.example, a client-facing platform where property clients view their reports.",
        "With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, and we reached 100% test coverage.",
        "Thank you for considering my application. I would be glad to talk about the role.",
      ],
      fact_ids: [],
      close_fact_id: null,
    });
    const APPROVE = { verdict: "approve", note: "True to the record.", problems: [], plan: { resume: "", letter: "" }, use_blocks: [] };
    const asked: string[] = [];
    const stub = stubModel(
      {
        research: { facts: [] },
        notes: NOTES,
        resume: RESUME,
        letter: LETTER,
        review: APPROVE,
        answer: (r: StubRequest) => {
          asked.push(r.user);
          return { why_this_role_answer: LINE, fact_ids: [] };
        },
      },
      new Map(),
    );
    const prepare = (ids: string[], extra: Partial<AiScoreOptions> = {}): AiScoreOptions => ({ prepare: true, ids, dryRun: false, rescore: false, researchTransport: stub.research, ...extra });
    const quiet = async (work: () => Promise<void>): Promise<string> => {
      const lines: string[] = [];
      const log = console.log;
      const error = console.error;
      console.log = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
      console.error = console.log;
      try {
        await work();
      } finally {
        console.log = log;
        console.error = error;
      }
      return lines.join("\n");
    };
    try {
      const outN = await quiet(async () => runAiScoring(await loadProfile("n"), prepare(["nu1"])));
      check("a family with no recorded line: no answer is asked for", !stub.calls.includes("answer"), `${stub.calls.join(",")}\n${outN}`);
      check("and none is written", (await loadFormAnswer(syncN, "nu1")) === null);
      check("and the run says the question stays with the person", /no reason recorded for software roles/i.test(outN), outN);

      const mark = stub.calls.length;
      const outM = await quiet(async () => runAiScoring(await loadProfile("m"), prepare(["mu1"])));
      const calls = stub.calls.slice(mark);
      check("with a recorded line the answer is asked for once, before the review", calls.join(",") === "notes,resume,letter,answer,review", `${calls.join(",")}\n${outM}`);
      const landed = await loadFormAnswer(syncM2, "mu1");
      const notesOnFile = JSON.parse(await readFile(join(syncM2, "research-notes", "mu1.json"), "utf8")) as { digest: string };
      check("and lands, written from the role's notes", landed !== null && landed.research_digest === notesOnFile.digest, JSON.stringify(landed));
      check("from his line, for the role's family", landed?.motivation_line === LINE && landed.family === "software");
      check("named for the writer model", landed?.written_by === "api-key:gpt-5.5", String(landed?.written_by));
      check("the writer was handed his line", asked.some((u) => u.includes(LINE)));
      // Answers only: a call under the ceiling also writes a reservation before it is sent.
      const usage = (await readFile(join(syncM2, "ai-usage.jsonl"), "utf8"))
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as { step: string; reserved_usd?: number })
        .filter((u) => u.reserved_usd === undefined);
      check("and the call is writing, inside the ceiling", usage.filter((u) => u.step === "write").length === 3, JSON.stringify(usage.map((u) => u.step)));

      const markAgain = stub.calls.length;
      await quiet(async () => runAiScoring(await loadProfile("m"), prepare(["mu1"])));
      check("an answer written from the current notes is not paid for again", !stub.calls.slice(markAgain).includes("answer"), stub.calls.slice(markAgain).join(","));

      const markPerson = stub.calls.length;
      await quiet(async () => runAiScoring(await loadProfile("m"), prepare(["mu2"], { forPerson: true })));
      check("documents for a person to send get no answer", !stub.calls.slice(markPerson).includes("answer") && (await loadFormAnswer(syncM2, "mu2")) === null, stub.calls.slice(markPerson).join(","));
    } finally {
      stub.restore();
    }
    check("the stub was never asked anything it did not know", !stub.calls.some((c) => c.startsWith("unexpected")), stub.calls.join(","));
  }
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
