// The automatic reviewer's answer is checked before anything acts on it.
//
// Added 12 October 2026. A quote that is not in the document is dropped, an
// approval that names a false claim is a revision, and the feedback handed to
// the writer is the whole plan, because each rewrite starts from nothing.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  REVIEW_SYSTEM,
  alreadyTried,
  appendReviewLog,
  checkReview,
  feedbackFor,
  lessonsFromLog,
  quoteInDocument,
  readAttempts,
  readReviewLog,
  revisionTargets,
  summariseLog,
  type ReviewLogEntry,
} from "../src/apply/auto-review.js";
import { isReasoningModel, requestShape } from "../src/ai/client.js";
import { reviewResearchSection, writerRoute } from "../src/ai-score.js";
import { forWriters } from "../src/research/for-writers.js";
import type { RoleResearchNotes } from "../src/research/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const resume = "Sam Example\nSoftware Engineer\n\nEXPERIENCE\nHarbourline Tax - Software Engineer\n- Built and maintained harbourline.example with a five-person team.\n";
const letter =
  "I am applying for the Graduate Software Engineer role at Partech.\n\n" +
  "At Harbourline Tax I diagnosed and resolved software and integration issues for clients.\n\n" +
  "Although I have not used Kubernetes, I learn quickly.";
const known = new Set(["work-harbourline-tax", "project-minishift"]);

check("a quote in the document is found", quoteInDocument("diagnosed and resolved software", letter));
check("case, curly quotes and spacing do not matter", quoteInDocument("“Built  and maintained Harbourline.example”", resume));
check("an ellipsis joins two spans that are both there", quoteInDocument("I am applying for... at Partech", letter));
check("a quote that is not there is not found", !quoteInDocument("led a team of twelve engineers", resume));
check("one word proves nothing", !quoteInDocument("Partech", letter));

const approveWithLie = checkReview(
  {
    verdict: "approve",
    note: "Strong.",
    problems: [
      { document: "letter", kind: "ad_duty_copied", quote: "diagnosed and resolved software and integration issues", why: "the ad's duty" },
      { document: "resume", kind: "unrecorded_claim", quote: "led a team of twelve engineers", why: "invented" },
    ],
    plan: { letter: "P2: Harbourline Tax, the harbourline.example build from work-harbourline-tax." },
    use_blocks: ["work-harbourline-tax", "block:not-a-block"],
  },
  { resume, letter },
  known,
);
check("an answer with a verdict is read", approveWithLie !== null);
if (approveWithLie !== null) {
  check("an approval naming a copied duty is read as revise", approveWithLie.verdict === "revise", approveWithLie.verdict);
  check("the overrule says why", (approveWithLie.overruled ?? "").includes("ad_duty_copied"));
  check("a problem quoting words not in the document is dropped", approveWithLie.problems.length === 1 && approveWithLie.dropped === 1);
  check("a block id not in the record is dropped from use_blocks", approveWithLie.useBlocks.join(",") === "work-harbourline-tax");
  check("a plan for the letter alone targets the letter", revisionTargets(approveWithLie) === "letter");
  const fb = feedbackFor(approveWithLie, "letter");
  check("the writer is given the plan", fb.includes("P2: Harbourline Tax"), fb);
  check("and the quoted sentence not to repeat", fb.includes("diagnosed and resolved software and integration issues"), fb);
  check("resume feedback is empty when the resume has nothing to change", feedbackFor(approveWithLie, "resume") === "");
}

const weakness = checkReview(
  { verdict: "approve", problems: [{ document: "letter", kind: "weakness", quote: "Although I have not used Kubernetes", why: "" }] },
  { resume, letter },
  known,
);
check("a stated weakness stops an approval", weakness?.verdict === "revise");

const styleOnly = checkReview(
  { verdict: "approve", note: "Fine.", problems: [{ document: "letter", kind: "filler", quote: "I learn quickly", why: "" }] },
  { resume, letter },
  known,
);
check("a style point alone does not stop an approval", styleOnly?.verdict === "approve");

const missing = checkReview(
  { verdict: "revise", problems: [{ document: "resume", kind: "missing_strength", quote: "the Minishift capstone", why: "project-minishift" }] },
  { resume, letter },
  known,
);
check("a missing strength needs no quote from the document", missing?.problems.length === 1);
check("no verdict is not an approval", checkReview({ verdict: "looks good" }, { resume, letter }, known) === null);

const root = await mkdtemp(join(tmpdir(), "seeker-auto-review-"));
check("no attempts file reads as none", Object.keys(await readAttempts(root)).length === 0);
await writeFile(join(root, "document-review-attempts.json"), "{ not json");
let threw = false;
try {
  await readAttempts(root);
} catch {
  threw = true;
}
check("an attempts file that will not parse throws rather than reading as none", threw);
const attempts = { a: { digest: "abc", rounds: 3, at: "", reviewer: "", outcome: "", problems: [] } };
check("the same documents are not reviewed again", alreadyTried(attempts, "a", "abc"));
check("changed documents are reviewed again", !alreadyTried(attempts, "a", "def"));
check("a giving-up holds on any day", alreadyTried(attempts, "a", "abc", "2026-12-25"));
// A revision the daily ceiling refused holds for its own day only.
const deferred = { a: { digest: "abc", rounds: 1, at: "", reviewer: "", outcome: "", problems: [], deferred_on: "2026-10-21" } };
check("a deferred revision keeps the same documents from review that day", alreadyTried(deferred, "a", "abc", "2026-10-21"));
check("and they are reviewed again the next day", !alreadyTried(deferred, "a", "abc", "2026-10-22"));
check("or as soon as they change", !alreadyTried(deferred, "a", "def", "2026-10-21"));
// A revision the API refused (re-review 3 Important 1) holds for its own day only, as a deferral does.
const refusedRevision = { a: { digest: "abc", rounds: 1, at: "", reviewer: "", outcome: "", problems: [], refused_on: "2026-10-23" } };
check("a refused revision keeps the same documents from review that day", alreadyTried(refusedRevision, "a", "abc", "2026-10-23"));
check("and they are reviewed again the next day", !alreadyTried(refusedRevision, "a", "abc", "2026-10-24"));

// The review log keeps one entry per role, documents and fault, so a role read
// twice over the same documents is not counted twice towards a lesson.
{
  const logRoot = await mkdtemp(join(tmpdir(), "seeker-review-log-"));
  const fault = { document: "letter" as const, kind: "generic" as const, quote: "this letter could go to any employer" };
  const entry = (over: Partial<ReviewLogEntry>): ReviewLogEntry => ({
    at: "2026-10-21",
    id: "r",
    round: 1,
    verdict: "revise",
    overruled: false,
    problems: [fault],
    digest: "d1",
    ...over,
  });
  const lines = async (): Promise<ReviewLogEntry[]> => (await readReviewLog(logRoot)).entries;
  check("the first reading is logged", await appendReviewLog(logRoot, entry({})));
  check("the same documents read again with the same fault add nothing", !(await appendReviewLog(logRoot, entry({ at: "2026-10-22" }))) && (await lines()).length === 1);
  const extra = { document: "resume" as const, kind: "unrecorded_claim" as const, quote: "led a team of twelve" };
  check("a new fault on the same documents is logged, alone", (await appendReviewLog(logRoot, entry({ problems: [fault, extra] }))) && JSON.stringify((await lines())[1]?.problems) === JSON.stringify([extra]));
  check("a new verdict on the same documents is logged", (await appendReviewLog(logRoot, entry({ verdict: "approve", problems: [] }))) && (await lines()).length === 3);
  check("the same fault on changed documents is logged", (await appendReviewLog(logRoot, entry({ digest: "d2" }))) && (await lines()).length === 4);
  check(
    "an entry with no digest is always logged, as before",
    (await appendReviewLog(logRoot, entry({ digest: undefined }))) && (await appendReviewLog(logRoot, entry({ digest: undefined }))) && (await lines()).length === 6,
  );
  const quoted = (await lines()).flatMap((e) => e.problems).filter((p) => p.quote === fault.quote).length;
  check("so one fault on one set of documents counts once however often it is read", quoted === 4, String(quoted));
}

check("gpt-5.5 takes the reasoning request", isReasoningModel("gpt-5.5") && isReasoningModel("o4-mini"));
check("gpt-4.1 does not", !isReasoningModel("gpt-4.1") && !isReasoningModel("gpt-4o-mini"));
const shape55 = requestShape("gpt-5.5", { system: "", user: "", maxTokens: 9000, temperature: 0.4, reasoningEffort: "low" });
check(
  "gpt-5.5 gets max_completion_tokens and no temperature",
  shape55.max_completion_tokens === 9000 && !("temperature" in shape55) && !("max_tokens" in shape55) && shape55.reasoning_effort === "low",
  JSON.stringify(shape55),
);
const shape41 = requestShape("gpt-4.1", { system: "", user: "", reasoningEffort: "low" });
check(
  "gpt-4.1 keeps max_tokens and temperature, and no reasoning effort",
  shape41.max_tokens === 4000 && shape41.temperature === 0 && !("reasoning_effort" in shape41),
  JSON.stringify(shape41),
);

const scorer = { url: "u", apiKey: "k", model: "gpt-4.1", kind: "api-key" as const };
check("no writer model means the scorer writes", writerRoute(scorer, {}) === null);
check("a writer model on the api-key route is used", writerRoute(scorer, { SEEKER_WRITER_MODEL: "gpt-5.5" })?.model === "gpt-5.5");
check("an empty writer model counts as unset", writerRoute(scorer, { SEEKER_WRITER_MODEL: "  " }) === null);
check(
  "the local router never takes a writer model",
  writerRoute({ ...scorer, kind: "local-router" }, { SEEKER_WRITER_MODEL: "gpt-5.5" }) === null,
);

const today = new Date("2026-10-12T00:00:00.000Z");
const entry = (at: string, id: string, round: number, verdict: "approve" | "revise", kinds: Array<[ "resume" | "letter", ReviewLogEntry["problems"][number]["kind"], string]>): ReviewLogEntry => ({
  at,
  id,
  round,
  verdict,
  overruled: false,
  problems: kinds.map(([document, kind, quote]) => ({ document, kind, quote })),
});
const log: ReviewLogEntry[] = [
  entry("2026-10-10", "a", 1, "revise", [["letter", "ad_duty_copied", "diagnosing and resolving integration issues"]]),
  entry("2026-10-10", "a", 2, "approve", []),
  entry("2026-10-11", "b", 1, "revise", [["letter", "ad_duty_copied", "managing client escalations"], ["letter", "filler", "I am a strong communicator"]]),
  entry("2026-10-11", "c", 1, "revise", [["letter", "ad_duty_copied", "owning the deployment pipeline"], ["resume", "length", ""]]),
  entry("2026-10-11", "d", 1, "approve", []),
  entry("2026-09-01", "old", 1, "revise", [["letter", "weakness", "early in my career"], ["letter", "weakness", "x y"], ["letter", "weakness", "y z"]]),
];
const letterLessons = lessonsFromLog(log, "letter", today);
check("a fault found three times in the fortnight becomes a lesson", letterLessons.text.includes("a duty from the advertisement attached to a past job (3 times)"), letterLessons.text);
check("its examples are quoted", letterLessons.text.includes('"owning the deployment pipeline"'), letterLessons.text);
check("a fault found once is not a lesson", !letterLessons.text.includes("a trait asserted"), letterLessons.text);
check("faults older than the fortnight are not lessons", !letterLessons.text.includes("lacks"), letterLessons.text);
check("lessons are per document", lessonsFromLog(log, "resume", today).text === "");
check("lessons carry a digest", letterLessons.digest.length === 8);
const summary = summariseLog(log, today);
check("the summary counts roles, first-time approvals and approvals", summary.includes("4 role(s) reviewed, 1 approved at the first reading, 2 approved in the end"), summary);

// The letter standard the reviewer reads (18 October 2026): one argument about
// the employer, two or three pieces of evidence, a close on a research fact.
check("the reviewer's letter standard is one argument about the employer", /one argument about the employer/.test(REVIEW_SYSTEM));
check("with two or three pieces of evidence in all", /two or three pieces of evidence/.test(REVIEW_SYSTEM));
check("and a close on a listed research fact, named by id and page", /listed research fact \(named by its fact id and page\)/.test(REVIEW_SYSTEM));
check("it no longer asks for one piece of evidence each", !/one piece of evidence each/.test(REVIEW_SYSTEM));
check("an employer statement no listed fact supports is still an unrecorded claim", /listed research fact \(given with its id and page\) supports/.test(REVIEW_SYSTEM));
// Final review B, round 3: the door checks only that a figure is somewhere in
// the record; the reviewer is told that whether it belongs to the claim is its.
check("any figure about the employer is an unrecorded claim", /any figure about the employer at all/.test(REVIEW_SYSTEM));
check(
  "it reads every figure, length of time, team claim and level word against the cited blocks",
  /Read every figure, every length of time, every claim to have led or managed people and every level word/.test(REVIEW_SYSTEM) &&
    /against the blocks they cite/.test(REVIEW_SYSTEM),
);
check("and is told the landing checks only presence", /The landing checks only that a figure appears somewhere in the record/.test(REVIEW_SYSTEM));

// The resume standard the reviewer reads (21 October 2026): the writer's. Held
// to the old one, it paid to rewrite every resume written just in time back to
// every paid role and two to four projects.
check("the reviewer holds the resume to the page plan it is shown", /follows THE PAGE PLAN/.test(REVIEW_SYSTEM));
check("five to eight projects on a two-page plan, one or two on a one-page plan", /five to eight projects/.test(REVIEW_SYSTEM) && /one or two projects at most/.test(REVIEW_SYSTEM));
check("it no longer asks for two to four projects", !/two to four projects/.test(REVIEW_SYSTEM));
check("nor for every paid role whatever the plan", !/every paid role, most recent first/.test(REVIEW_SYSTEM));
// Fix round 1: line 2 is the advertised title with seniority removed on any
// profile that records no general headline, so the shared prompt names every
// source and claims none of them is the one in front of the reviewer.
check(
  "line 2 is set by the system, from a title held, the recorded headline, or the advertised title without seniority",
  /the system sets it from what the profile records/.test(REVIEW_SYSTEM) &&
    /a title the record holds, the candidate's own recorded general headline, or the advertised title with any seniority removed/.test(REVIEW_SYSTEM),
);
check("and makes no claim that it is not the advertised title", !/deliberately not the advertised title/.test(REVIEW_SYSTEM));
check("the page plan itself is never a reason to revise", /SET BY THE SYSTEM, never a reason to revise: the page plan itself/.test(REVIEW_SYSTEM));
check("a missing strength must fit the page plan", /and the page plan has room for it/.test(REVIEW_SYSTEM));
{
  const fact = (id: string, quote: string, url: string) => ({ id, claim: `claim ${id}`, quote, url, title: "t", published: "2026-09", source: "web" as const });
  const notes: RoleResearchNotes = {
    id: "x",
    company: "Acme",
    job_title: "Graduate Engineer",
    standard: "2026-10-18",
    written_at: "2026-10-18T00:00:00Z",
    written_by: "api-key:gpt-5.5",
    researchable: true,
    summary: "A SUMMARY NOBODY SHOULD SEE",
    angle: "Acme is opening a second plant, so it needs engineers who commission lines.",
    angle_fact_ids: ["F2"],
    facts: [fact("F1", "Acme was founded in a garage.", "https://acme.example/history"), fact("F2", "Acme is building a second plant in Newcastle.", "https://acme.example/news")],
    lead_with: [],
    gaps: ["A GAP NOBODY SHOULD SEE"],
    interview_prep: [],
    digest: "d",
  };
  const shown = reviewResearchSection(forWriters(notes)).join("\n");
  check(
    "the reviewer sees the fact the notes cite, with id, quote and page",
    shown.includes("F2") && shown.includes("https://acme.example/news") && shown.includes("second plant in Newcastle"),
    shown,
  );
  check("and never the angle or a fact's claim, which a model wrote", !shown.includes(notes.angle) && !shown.includes("claim F2"), shown);
  check("and not a fact the angle does not cite, the summary or the gaps", !shown.includes("garage") && !shown.includes("SUMMARY") && !shown.includes("GAP"), shown);
  check("with no notes it says there is none on file", /none on file/.test(reviewResearchSection(null).join("\n")));
}

if (failures > 0) {
  console.error(`auto-review: ${String(failures)} failed`);
  process.exit(1);
}
console.log("auto-review: all passed");
