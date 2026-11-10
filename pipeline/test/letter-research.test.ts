// The letter makes one argument about the employer, with two or three pieces of
// evidence under it, and closes on something the employer has done.
//
// Task 10 of the smarter-applications plan. What it replaces: one piece of
// evidence per paragraph and a fixed close ("the part of the role the evidence
// connects to"). What it adds, and what is checked here:
//
// - the shapes: the second slot argues the employer's situation from the
//   research facts, the last is the close on the employer and names
//   `close_fact_id`;
// - the writer's request carries the facts the notes cite (id, quote, page) and
//   the blocks to lead with, and nothing else from the notes: never the angle,
//   a fact's claim, the summary, the gaps or the interview preparation
//   (research/for-writers.ts, since final review A on 22 October 2026);
// - no figure about the employer reaches the writer or the reviewer: a fact
//   whose quote states one is not shown (final review B, round 3), and the
//   instruction says a letter states none and that a sentence naming the
//   employer carries no figure but the title's;
// - the record a researched letter is built into carries the digest, the cited
//   facts, the close fact and the standard, and a letter written without notes
//   carries none of them;
// - the door refuses a close fact that is not anchored in the last paragraph,
//   not among the facts the letter cites, or named on a role with no research,
//   and still refuses a letter written from notes that have since changed.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const PIPELINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = await mkdtemp(join(tmpdir(), "seeker-letter-research-"));
process.env.SEEKER_ROOT = root;

const { LETTER_SHAPES } = await import("../src/letter-shapes.js");
const { COVER_LETTER } = await import("../src/ai/instructions.js");
const { anchorProblem, closeAnchored, distinctiveQuoteWords, factIdLeaks, landCoverLetters } = await import("../src/land/cover-letters.js");
const { landResearchNotes } = await import("../src/land/research-notes.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
const { buildLetterRecord, letterNumberFault, letterSchema, researchSection, reviewResearchSection } = await import("../src/ai-score.js");
const { loadProfile } = await import("../src/profile.js");
const { loadProfileIndex } = await import("../src/scoring/profile-index.js");
const { saveEmployerFacts } = await import("../src/research/employer-facts.js");
const { forWriters } = await import("../src/research/for-writers.js");
type EmployerFact = import("../src/research/types.js").EmployerFact;
type RoleResearchNotes = import("../src/research/types.js").RoleResearchNotes;
type RawAd = import("../src/types.js").RawAd;
type JobOpportunity = import("../src/types.js").JobOpportunity;

console.log("\nThe shapes\n");
for (const shape of Object.values(LETTER_SHAPES)) {
  const last = shape.slots[shape.slots.length - 1];
  check(`${shape.id}'s close is on the employer`, /close_fact_id/.test(`${last?.argues} ${last?.evidence}`));
  check(
    `${shape.id} no longer carries the fixed close`,
    !shape.slots.some((s) => /evidence above connects to, in the ad's own words, or --/.test(s.argues)),
  );
  const second = shape.slots[1];
  check(`${shape.id}'s second slot argues the employer's situation from the research facts`, /situation as the research facts show it/.test(`${second?.argues}`) && /research facts/.test(`${second?.evidence}`));
  check(`${shape.id} never asks for the notes' angle, which no writer is given`, !shape.slots.some((s) => /angle/.test(`${s.argues} ${s.evidence} ${s.never}`)));
}
check(
  "slot counts are unchanged, so the door's count check and formerSlotCount stand",
  LETTER_SHAPES["direct-match"]?.slots.length === 4 &&
    LETTER_SHAPES["transferable"]?.slots.length === 5 &&
    LETTER_SHAPES["early-career"]?.slots.length === 4 &&
    LETTER_SHAPES["gap-forward"]?.slots.length === 4 &&
    LETTER_SHAPES["early-career"]?.formerSlotCount === 5,
);
check(
  "no shape names a person: they are shared by every profile",
  Object.values(LETTER_SHAPES).every((s) => !/Danny|Sam Example|Pat Example/.test(JSON.stringify(s))),
);

console.log("\nThe instruction\n");
const FLAT = COVER_LETTER.replace(/\s+/g, " ");
check("it no longer asks for one piece of evidence per paragraph", !/One piece of evidence\s+per paragraph/i.test(FLAT));
check("it asks for the evidence to be two or three pieces", /two or three pieces of evidence/.test(FLAT));
check("every statement about the employer comes from a cited fact", /fact_ids/.test(FLAT) && /close_fact_id/.test(FLAT));
check("gaps from the notes are never written", /gaps/i.test(FLAT) && /never written/i.test(FLAT));
// Final review B, round 3: the door's rules, taught so an honest letter passes.
check("it says the letter states no figure about the employer", /states no figure about the employer/.test(FLAT));
check("and that every figure is the record's or the advertised title's, as the record writes it", /one the person's record states/.test(FLAT) && /advertised title/.test(FLAT) && /same size/.test(FLAT));
check("and that a sentence naming the employer carries no figure but the title's", /A sentence that names the employer carries no figure at all, except one in the advertised title/.test(FLAT));
check("and teaches the opening as two sentences", /are two sentences, never one/.test(FLAT));
check("it names the lengths of time no block states", /a decade/.test(FLAT) && /since 2022/.test(FLAT) && /from 2022 to 2026/.test(FLAT));
check("and the team claims", /five engineers reported to me/.test(FLAT));
check("and the level words", /senior, lead, principal, head, chief, director, vice\s+president/.test(FLAT));
// Round 4: the door's new readings, taught so an honest letter passes them.
check("the title's level word stands only where the title names the role applied for", /only where it names the role applied for/.test(FLAT) && !/inside the advertised title written exactly as given/.test(FLAT));
check("the durations round 4 reads are named", /"a year of"/.test(FLAT) && /the past few years/.test(FLAT) && /from 2022 onwards/.test(FLAT));
check("and a job's own dates, counted in whole months, back its length", /whole months/.test(FLAT) && /never three/.test(FLAT));
check("the stale line about three-letter employers is gone", !/ANZ/.test(FLAT) && !/only through "your"/.test(FLAT) && !/next two words/.test(FLAT));
check("it keeps the existing refusals", /Never state your own excitement/.test(FLAT) && /delve, leverage/.test(FLAT));
// Task 10 fix round 1.
check("it forbids a fact id in a paragraph as it forbids a block id", /or a fact id \("F1"/.test(FLAT) && /in a paragraph/.test(FLAT));
check("it says where fact ids go", /fact_ids and close_fact_id/.test(FLAT));
check("it points the writer at the anchor words listed under each fact", /anchor words listed under/.test(FLAT));
check("and says a fact marked not closable is never the close", /not closable/i.test(FLAT) && /close_fact_id to null/.test(FLAT));

console.log("\nThe scratch profile\n");
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
for (const d of ["jobs", "cover-letters", "resumes"]) await mkdir(join(syncDir, d), { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Graduation: **December 2025.** UNSW.",
    "- Work rights: Australian citizen (no sponsorship required).",
    "- Availability: **Available to start immediately.** Supplied by Test Person on 5 August 2026.",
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
    "### block:study-capstone",
    "",
    "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
    "- Section: projects",
    "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
    "",
    // A real token that looks like a fact id: his own word, so a letter may use it.
    "### block:study-ml",
    "",
    "- Role: UNSW Machine Learning Project — Spam Classifier (Mar 2025 – Jun 2025)",
    "- Section: projects",
    "- Metrics (VERIFIED): Scored a spam classifier by its F3 rating on held-out mail.",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);
const RP = "rp";
const AGENCY = "agency";
const SPARSE = "sparse";
for (const [id, company] of [[RP, "RecordPoint"], [AGENCY, "Hudson Search"], [SPARSE, "Perth Works"]] as const) {
  await writeFile(
    join(syncDir, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Software Engineer",
      company,
      url: `https://example.com/${id}`,
      date_found: "2026-10-18",
      fitness_score: 72,
      gap_analysis: "none",
      talking_points: [{ pain_point: "Tested software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." }],
      resume_path: `${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
      scored_by: "api-key:gpt-5.5",
    }),
    "utf8",
  );
}

const profile = await loadProfile("t");
const index = await loadProfileIndex(profile.sotPath);
// letterNumberFault reads the letter's cited blocks from USER.md as it stands.
const sotNumbers = await readFile(profile.sotPath, "utf8");

const F1: EmployerFact = {
  id: "F1",
  claim: "RecordPoint processes data transactions for regulated customers.",
  quote: "RecordPoint processes data transactions for customers across regulated industries.",
  url: "https://www.recordpoint.com/about",
  title: "About RecordPoint",
  published: "2025-06",
  source: "web",
};
// A fact whose quote states a figure, cited by the angle: never shown to a
// writer or the reviewer (final review B, round 3).
const F4: EmployerFact = {
  id: "F4",
  claim: "RecordPoint processes 15 million data transactions a day.",
  quote: "RecordPoint processes 15 million data transactions a day for its customers.",
  url: "https://www.recordpoint.com/scale",
  title: "RecordPoint at scale",
  published: "2025-07",
  source: "web",
};
const F2: EmployerFact = {
  id: "F2",
  claim: "RecordPoint launched a global partner program for its data and AI governance technology.",
  quote: "RecordPoint has launched a global partner program for its data and AI governance technology.",
  url: "https://www.recordpoint.com/news/partner-program",
  title: "RecordPoint launches a global partner program",
  published: "2026-09",
  source: "web",
};
const F3: EmployerFact = {
  id: "F3",
  claim: "RecordPoint opened a Dublin office.",
  quote: "RecordPoint opened an office in Dublin to serve its European customers.",
  url: "https://www.recordpoint.com/news/dublin",
  title: "RecordPoint in Dublin",
  published: "2024-03",
  source: "web",
};
const SUMMARY = "A graduate engineering role at a records-management software company; the fit is moderate.";
const GAP = "The advertisement asks for Kubernetes and nothing recorded shows it.";
const PREP = "Be ready to explain how the 100% test coverage was reached.";
// The notes door lands only facts the verified store holds (final review B, finding 9).
const storeOf = async (company: string, facts: EmployerFact[]): Promise<void> =>
  saveEmployerFacts(dirname(profile.jobsDir), {
    company,
    key: company.toLowerCase(),
    researched_at: "2026-10-18T00:00:00.000Z",
    researched_by: "api-key:gpt-5.5",
    researchable: true,
    facts,
    dropped: [],
  });
await storeOf("RecordPoint", [F1, F2, F3, F4]);
const notes: RoleResearchNotes = await landResearchNotes(profile, {
  id: RP,
  company: "RecordPoint",
  job_title: "Graduate Software Engineer",
  standard: DOCUMENT_STANDARD,
  written_at: "2026-10-18T01:00:00Z",
  written_by: "api-key:gpt-5.5",
  researchable: true,
  summary: SUMMARY,
  angle:
    "RecordPoint has opened a partner program and processes records at scale, so the platform team needs engineers who ship tested software.",
  angle_fact_ids: ["F1", "F2", "F4"],
  facts: [F1, F2, F3, F4],
  lead_with: ["block:work-harbourlinetax"],
  gaps: [GAP],
  interview_prep: [PREP],
});
const noResearch: RoleResearchNotes = await landResearchNotes(profile, {
  id: AGENCY,
  company: "Hudson Search",
  job_title: "Graduate Software Engineer",
  standard: DOCUMENT_STANDARD,
  written_at: "2026-10-18T01:00:00Z",
  written_by: "api-key:gpt-5.5",
  researchable: false,
  summary: "A recruiter's advertisement for an unnamed client.",
  angle: "The advertisement describes a graduate engineering role maintaining internal tooling for a client in financial services.",
  angle_fact_ids: [],
  facts: [],
  lead_with: [],
  gaps: [],
  interview_prep: [],
});

// A fact with fewer than two words that could anchor a close: "perth" is the
// only word of five letters or more in it that is not a stop word.
const SPARSE_FACT: EmployerFact = {
  id: "F1",
  claim: "Perth Works makes its products in Perth.",
  quote: "It was made in Perth.",
  url: "https://www.perthworks.example/about",
  title: "About Perth Works",
  published: "2026-05",
  source: "web",
};
await storeOf("Perth Works", [SPARSE_FACT]);
const sparse: RoleResearchNotes = await landResearchNotes(profile, {
  id: SPARSE,
  company: "Perth Works",
  job_title: "Graduate Software Engineer",
  standard: DOCUMENT_STANDARD,
  written_at: "2026-10-18T01:00:00Z",
  written_by: "api-key:gpt-5.5",
  researchable: true,
  summary: "A small local maker.",
  angle: "Perth Works is a small local maker, so the role is hands-on.",
  angle_fact_ids: ["F1"],
  facts: [SPARSE_FACT],
  lead_with: [],
  gaps: [],
  interview_prep: [],
});
const TITLE = "Graduate Software Engineer";

console.log("\nWhat the writer is shown\n");
{
  const text = researchSection(forWriters(notes), "", TITLE, [{ id: "block:work-harbourlinetax" }]).join("\n");
  check("the angle is not there: it is a sentence a model wrote", !text.includes(notes.angle) && !/THE ANGLE/.test(text), text);
  check("the blocks to lead with are, among those the writer was given", /Lead with these blocks[^\n]*block:work-harbourlinetax/.test(text), text);
  check("a block to lead with that the writer was not given is not", !/Lead with/.test(researchSection(forWriters(notes), "", TITLE, [{ id: "block:study-capstone" }]).join("\n")));
  check("a fact the angle cites is there with its id, its quote and its page", [F1, F2].every((f) => text.includes(f.id) && text.includes(f.quote) && text.includes(f.url)), text);
  check("a fact the angle does not cite is not", !text.includes(F3.quote) && !text.includes(F3.url) && !/\bF3\b/.test(text), text);
  check("nor one the angle cites whose quote states a figure", !text.includes(F4.quote) && !text.includes(F4.url) && !/\bF4\b/.test(text) && !/15 million/.test(text), text);
  check("forWriters drops it, and keeps the figure-free facts in order", forWriters(notes).facts.map((f) => f.id).join(",") === "F1,F2");
  check("the summary is not", !text.includes(SUMMARY) && !/graduate engineering role at a records/.test(text), text);
  check("the gaps are not", !text.includes(GAP) && !/Kubernetes/.test(text), text);
  check("the interview preparation is not", !text.includes(PREP) && !/test coverage was reached/.test(text), text);
  check("the model's paraphrase of a quote and the page's date are not", !text.includes(F1.claim) && !text.includes("2025-06") && !text.includes("2026-09"), text);
  check("it says to cite every fact used in fact_ids and the close in close_fact_id", /fact_ids/.test(text) && /close_fact_id/.test(text), text);

  const none = researchSection(null, "", TITLE).join("\n");
  check("with no notes the writer is told there is no research, and to cite nothing", /none on file/i.test(none) && /fact_ids is \[\]/.test(none) && /close_fact_id is null/.test(none), none);

  const unresearched = researchSection(forWriters(noResearch), "", TITLE).join("\n");
  check(
    "an unresearched role shows no angle, no facts, and the same instruction to cite nothing",
    !unresearched.includes(noResearch.angle) && /fact_ids is \[\]/.test(unresearched) && /close_fact_id is null/.test(unresearched),
    unresearched,
  );

  const review = reviewResearchSection(forWriters(notes)).join("\n");
  check(
    "the reviewer sees the same facts with their ids and pages",
    [F1, F2].every((f) => review.includes(f.id) && review.includes(f.quote) && review.includes(f.url)) && !review.includes(GAP),
    review,
  );
  check("and not the angle or a fact's claim", !review.includes(notes.angle) && !review.includes(F1.claim) && !/THE ANGLE/.test(review), review);
  check("nor the fact whose quote states a figure", !review.includes(F4.quote) && !/\bF4\b/.test(review), review);
  check("and is told when there is none", /none on file/i.test(reviewResearchSection(null).join("\n")));
}
{
  const schema = letterSchema(null);
  check("the reply schema asks for fact_ids and close_fact_id", /"fact_ids"/.test(schema) && /"close_fact_id"/.test(schema), schema);
  check("and so does the schema with the count drawn out", /"fact_ids"/.test(letterSchema({ shape: "early-career", slots: 4 })) && /"close_fact_id"/.test(letterSchema({ shape: "early-career", slots: 4 })));
}

console.log("\nThe anchor words the writer is shown\n");
{
  // One fact's lines in the section: from its "  F2: ..." line to the next fact's.
  const factBlock = (text: string, id: string): string =>
    text.split(/\n(?=  F\d+: )/).find((b) => b.trimStart().startsWith(`${id}:`)) ?? "";
  const text = researchSection(forWriters(notes), "", TITLE).join("\n");
  const f2Words = distinctiveQuoteWords(F2.quote, "", TITLE);
  check(
    "each cited fact lists its anchor words, and they are words of its own quote",
    f2Words.length >= 2 && f2Words.every((w) => factBlock(text, "F2").includes(w) && F2.quote.toLowerCase().includes(w)) && /anchor words/.test(factBlock(text, "F1")),
    text,
  );
  check("a fact that can anchor a close is not marked otherwise", !/not closable/i.test(text), text);

  // USER.md uses every word of F2's quote but the employer's name: one anchor word is left.
  const usedUp = "launched global partner program governance technology";
  const cut = researchSection(forWriters(notes), usedUp, TITLE).join("\n");
  const offered = factBlock(cut, "F2")
    .split("\n")
    .filter((line) => !line.includes(F2.quote) && !line.includes("page:"))
    .join("\n");
  check("the words USER.md uses are not offered", !/\b(?:launched|global|partner|program|governance|technology)\b/.test(offered) && /recordpoint/.test(offered), offered);
  check("a fact left with fewer than two anchor words is marked as not closable", /not closable/i.test(factBlock(cut, "F2")), factBlock(cut, "F2"));
  check("and is told it may be cited but never given as close_fact_id", /fact_ids/.test(factBlock(cut, "F2")) && /never[^\n]*close_fact_id/.test(factBlock(cut, "F2")), factBlock(cut, "F2"));
  check("it never asks for such a fact's own words", !/own words/.test(factBlock(cut, "F2")), factBlock(cut, "F2"));
  check("while the other fact stays closable", !/not closable/i.test(factBlock(cut, "F1")), factBlock(cut, "F1"));

  const only = researchSection(forWriters(sparse), "", TITLE).join("\n");
  check("a section whose facts are all not closable says the close is null", /not closable/i.test(factBlock(only, "F1")) && /no fact[^\n]*closable[^\n]*close_fact_id is null/i.test(only), only);
  check("the section still gives the page of a fact that cannot close", only.includes(SPARSE_FACT.url) && only.includes(SPARSE_FACT.quote), only);
}

console.log("\nThe record a letter is built into\n");
const ad: RawAd = {
  id: RP,
  job_title: "Graduate Software Engineer",
  company: "RecordPoint",
  url: "https://example.com/rp",
  body: "Graduate software engineer for the platform team.",
  body_hash: "x",
  scraped_at: "2026-10-18T00:00:00Z",
};
const OPENING =
  "I am applying for the Graduate Software Engineer role at RecordPoint. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.";
const EMPLOYER_FIGURE =
  "RecordPoint processes data transactions for customers across regulated industries, so its software has to hold up. At Harbourline Tax I built harbourline.example, where property clients view their reports and track expenses and events.";
const TESTING =
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.";
const CLOSE =
  "RecordPoint has just launched a global partner program for its data and AI governance technology, which widens who depends on that governance. Thank you for considering my application. I would be glad to talk about the role.";
const PLAIN_CLOSE = "Thank you for considering my application. I would be glad to talk about the role.";
const LETTER = [OPENING, EMPLOYER_FIGURE, TESTING, CLOSE];
const build = (over: Partial<Parameters<typeof buildLetterRecord>[0]> = {}) =>
  buildLetterRecord({
    ad,
    index,
    score: 72,
    shape: "early-career",
    paragraphs: LETTER,
    blocks: ["block:work-harbourlinetax", "block:study-capstone"],
    instrument: "api-key:gpt-5.5",
    research: forWriters(notes),
    factIds: ["F1", "F2"],
    closeFactId: "F2",
    ...over,
  });
{
  const built = build();
  const record = built.record as Record<string, unknown> | null;
  check("a researched letter is built", record !== null, built.notes.join("; "));
  check("it carries the notes' digest and the current standard", record?.research_digest === notes.digest && record?.standard === DOCUMENT_STANDARD, JSON.stringify(record));
  check(
    "it carries the cited facts as the notes hold them, nothing else",
    JSON.stringify(record?.employer_facts) === JSON.stringify([F1, F2].map((f) => ({ id: f.id, quote: f.quote, url: f.url }))),
    JSON.stringify(record?.employer_facts),
  );
  check("and the close fact", record?.close_fact_id === "F2");
  const job = { fitness_score: 72, job_title: "Graduate Software Engineer", company: "RecordPoint" } as JobOpportunity;
  check("the pre-door numbers check passes the letter's own figures", record !== null && letterNumberFault(record, LETTER, job, sotNumbers, index) === undefined);
  const withFigure = LETTER.map((p, i) => (i === 1 ? `${p} RecordPoint processes 15 million data transactions a day for its customers.` : p));
  check(
    "and refuses an employer's figure whatever the letter cites (final review B, round 3)",
    record !== null && /15 million/.test(letterNumberFault({ ...record, employer_facts: [{ id: F4.id, quote: F4.quote, url: F4.url }] }, withFigure, job, sotNumbers, index) ?? ""),
  );
  const notShownFigure = build({ factIds: ["F1", "F4"], closeFactId: null, paragraphs: [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE] });
  check("a fact the writer was not shown because it states a figure is refused, not cited", notShownFigure.record === null && notShownFigure.notes.some((n) => n.includes("F4")), JSON.stringify(notShownFigure.notes));

  const closeOnly = build({ factIds: [], closeFactId: "F2" });
  check(
    "a close fact the letter did not list is added to the facts it cites",
    (closeOnly.record?.employer_facts as unknown[] | undefined)?.length === 1,
    JSON.stringify(closeOnly.record?.employer_facts),
  );
  const noClose = build({ paragraphs: [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE], factIds: ["F1"], closeFactId: null });
  check("a letter that closes on no fact is built, with close_fact_id null", noClose.record !== null && noClose.record.close_fact_id === null, noClose.notes.join("; "));
  const unknown = build({ factIds: ["F1", "F9"] });
  check("a fact id the writer was not given is refused, not dropped", unknown.record === null && unknown.notes.some((n) => n.includes("F9")), JSON.stringify(unknown.notes));
  const notShown = build({ factIds: ["F1", "F3"], closeFactId: null });
  check("so is a fact the notes hold that the angle does not cite", notShown.record === null && notShown.notes.some((n) => n.includes("F3")), JSON.stringify(notShown.notes));
  const unanchored = build({ paragraphs: [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE], closeFactId: "F2" });
  check("a close that never mentions its fact is refused before the door", unanchored.record === null && unanchored.notes.some((n) => /not anchored/.test(n)), JSON.stringify(unanchored.notes));
  const onNothing = build({ research: forWriters(noResearch), factIds: [], closeFactId: "F1", paragraphs: [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE] });
  check("a close fact on a role with no research is refused", onNothing.record === null && onNothing.notes.some((n) => /no research/.test(n)), JSON.stringify(onNothing.notes));
  const unresearched = build({ research: forWriters(noResearch), factIds: [], closeFactId: null, paragraphs: [OPENING, TESTING, TESTING, PLAIN_CLOSE] });
  check(
    "an unresearched role's letter still carries the digest, no facts and a null close",
    unresearched.record?.research_digest === noResearch.digest &&
      JSON.stringify(unresearched.record?.employer_facts) === "[]" &&
      unresearched.record?.close_fact_id === null,
    JSON.stringify(unresearched),
  );
  const bare = build({ research: null, factIds: [], closeFactId: null, paragraphs: [OPENING, TESTING, TESTING, PLAIN_CLOSE] });
  const keys = Object.keys(bare.record ?? {});
  check(
    "a letter written without notes carries none of the four fields, not even a null",
    bare.record !== null && !["research_digest", "employer_facts", "close_fact_id", "standard"].some((k) => keys.includes(k)),
    keys.join(","),
  );
  check(
    "and cannot name a close fact",
    build({ research: null, factIds: [], closeFactId: "F2" }).record === null,
  );

  // The retry reason is a way out, never an instruction that cannot be followed.
  check(
    "an unanchored close with anchor words left says to use them, or to set close_fact_id to null",
    unanchored.notes.some((n) => /not anchored/.test(n) && /launched/.test(n) && /use at least 2/i.test(n) && /close_fact_id to null/.test(n)),
    JSON.stringify(unanchored.notes),
  );
  const perthLetter = [
    OPENING.replace("RecordPoint", "Perth Works"),
    TESTING,
    TESTING.replace("Testing is the second thing", "Reliability is the third thing"),
    `Perth Works makes its products in Perth. ${PLAIN_CLOSE}`,
  ];
  const noRoom = build({ research: forWriters(sparse), factIds: ["F1"], closeFactId: "F1", paragraphs: perthLetter, ad: { ...ad, id: SPARSE, company: "Perth Works" } });
  check(
    "a close on a fact with fewer than two anchor words is refused with a way out",
    noRoom.record === null &&
      noRoom.notes.some((n) => /cannot anchor a close/.test(n) && /another cited fact/.test(n) && /close_fact_id to null/.test(n)),
    JSON.stringify(noRoom.notes),
  );
  check("and is never asked to use the fact's own words", !noRoom.notes.some((n) => /own words/.test(n)), JSON.stringify(noRoom.notes));
  const cites = build({ research: forWriters(sparse), factIds: ["F1"], closeFactId: null, paragraphs: perthLetter, ad: { ...ad, id: SPARSE, company: "Perth Works" } });
  check("while the same fact may still be cited when the close rests on none", cites.record !== null && cites.record.close_fact_id === null, JSON.stringify(cites.notes));

  const message = anchorProblem("F1", SPARSE_FACT.quote, perthLetter[3] ?? "", "", TITLE);
  check("anchorProblem says which words the quote has, when it has fewer than two", message !== null && /perth/.test(message) && /only 1/.test(message), String(message));
  check("and says nothing when the close is anchored", anchorProblem("F2", F2.quote, "The partner program is new for its customers.", "", TITLE) === null);

  // Fact ids are citations. One typed into a paragraph is refused before the door is asked.
  const leak = build({ paragraphs: [OPENING, EMPLOYER_FIGURE, `${TESTING} [F1]`, CLOSE] });
  check("a fact id in a paragraph is refused before the door", leak.record === null && leak.notes.some((n) => /the id of an employer fact/.test(n)), JSON.stringify(leak.notes));
}

console.log("\nclose anchoring\n");
{
  const quote = F2.quote;
  const sot = "Built a client-facing platform for property clients.";
  const title = "Graduate Software Engineer";
  check("two distinctive words of the quote anchor the close", closeAnchored("The partner program is new for its customers.", { quote }, sot, title));
  check("one is not enough", !closeAnchored("Launched something new for customers.", { quote }, sot, title));
  check("none is not", !closeAnchored(PLAIN_CLOSE, { quote }, sot, title));
  check("a short word does not count: only five letters or more", !closeAnchored("Cloud data and AI.", { quote: "Cloud data and AI platforms." }, "", ""));
  check("words are whole words, not parts of one", !closeAnchored("The unlaunched partnership is global.", { quote }, sot, title));
  check("a word in USER.md anchors nothing", !closeAnchored("The technology launched.", { quote }, `${sot} technology launched`, title));
  check("it would have anchored without that", closeAnchored("The technology launched.", { quote }, sot, title));
  check(
    "a word in the ad's title anchors nothing",
    !closeAnchored("The governance technology.", { quote: "Governance technology is the focus of the program." }, sot, "Governance Technology Analyst"),
  );
  check(
    "it would have anchored without that",
    closeAnchored("The governance technology.", { quote: "Governance technology is the focus of the program." }, sot, "Analyst"),
  );
  check(
    "a stop word anchors nothing",
    !closeAnchored("These would arrive through which their.", { quote: "These customers use their platform through which products would arrive." }, "", ""),
  );
  check("case and typography do not matter", closeAnchored("RECORDPOINT HAS LAUNCHED A GLOBAL PARTNER PROGRAM.", { quote }, sot, title));
}

console.log("\nfact ids in prose\n");
{
  const ids = ["F1", "F2"];
  const leaks = (paragraphs: string[], sot = "", withIds = ids): string[] => factIdLeaks(paragraphs, withIds, sot);
  check("(F2) is refused", leaks(["At Harbourline Tax I built harbourline.example (F2)."]).length === 1, JSON.stringify(leaks(["At Harbourline Tax I built harbourline.example (F2)."])));
  check("F2. is refused", leaks(["That is the point of F2."]).length === 1);
  check("[F1] is refused", leaks(["Reports are what the platform is for [F1]."]).length === 1);
  check("a list of ids is refused once for each", leaks(["It rests on the facts (F1, F2)."]).length === 2);
  check("the message names the paragraph, the id and where ids belong", /paragraph 2/.test(leaks(["Fine.", "See [F1]."])[0] ?? "") && /"F1"/.test(leaks(["Fine.", "See [F1]."])[0] ?? "") && /fact_ids/.test(leaks(["See [F1]."])[0] ?? ""));
  check("an id inside another token is not an id", leaks(["The F22 jet, the F1x car, AF2 and F20."]).length === 0);
  check("a lower-case f2 is not an id", leaks(["Press f2 to rename."]).length === 0);
  const own = "Scored the model by its F1 score on held-out mail.";
  check("a fact id that is also in USER.md is his own word and is not refused", leaks(["I scored it by its F1 score."], own).length === 0);
  check("and only that id: another is still refused", leaks(["Its F1 score, and (F2)."], own).length === 1 && /"F2"/.test(leaks(["Its F1 score, and (F2)."], own)[0] ?? ""));
  check("a letter that cites no facts is unchanged", leaks(["(F2) and [F1]."], "", []).length === 0);
}

console.log("\nThrough the door\n");
const CITED = [F1, F2].map((f) => ({ id: f.id, quote: f.quote, url: f.url }));
async function land(extra: Record<string, unknown>, paragraphs: string[] = LETTER, id = RP): Promise<string> {
  try {
    await landCoverLetters(profile, [
      {
        id,
        sender: { name: "Test Person", contact: "t@example.com" },
        paragraphs,
        source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
        shape: "early-career",
        ...extra,
      },
    ]);
    return "";
  } catch (err: unknown) {
    return String(err);
  }
}
const researched = { research_digest: notes.digest, employer_facts: CITED, standard: DOCUMENT_STANDARD };

const refusals: Array<[string, Record<string, unknown>, RegExp, string[]?, string?]> = [
  ["a close that never mentions F2 is refused", { ...researched, close_fact_id: "F2" }, /not anchored/, [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE]],
  ["a close fact the letter does not cite is refused", { ...researched, employer_facts: [CITED[0]], close_fact_id: "F2" }, /not one of the facts the letter cites/],
  ["a close fact naming a fact the notes do not have is refused", { ...researched, employer_facts: [...CITED, { id: "F9", quote: "RecordPoint is based in Sydney.", url: F1.url }], close_fact_id: "F9" }, /F9/],
  ["a close fact on a role the notes say was not researched is refused", { research_digest: noResearch.digest, employer_facts: [], close_fact_id: "F1" }, /no research/, [OPENING, TESTING, TESTING, PLAIN_CLOSE], AGENCY],
  ["a close fact on a letter with no research at all is refused", { close_fact_id: "F1" }, /no research/],
  ["a stale digest is refused", { ...researched, research_digest: "0000000000000000", close_fact_id: "F2" }, /changed/],
  // A fact id is a citation and belongs in fact_ids. Typed into prose it reaches an employer.
  ["(F2) in a paragraph is refused", { ...researched, close_fact_id: "F2" }, /the id of an employer fact/, [OPENING, EMPLOYER_FIGURE, `${TESTING} (F2)`, CLOSE]],
  ["F2. in a paragraph is refused", { ...researched, close_fact_id: "F2" }, /the id of an employer fact/, [OPENING, `${EMPLOYER_FIGURE} That is F2.`, TESTING, CLOSE]],
  ["[F1] in a paragraph about the applicant is refused, with the number check silent", { ...researched, close_fact_id: "F2" }, /the id of an employer fact/, [OPENING, EMPLOYER_FIGURE, `${TESTING} [F1]`, CLOSE]],
];
for (const [name, extra, expected, paragraphs, id] of refusals) {
  const refusal = await land(extra, paragraphs, id);
  check(name, expected.test(refusal), refusal.slice(0, 500));
}
check("nothing was written by a refused letter", await readFile(join(syncDir, "cover-letters", `${RP}.json`), "utf8").then(() => false, () => true));

const good = await land({ ...researched, close_fact_id: "F2" });
check("a close anchored on F2 lands", good === "", good.slice(0, 600));
const written = JSON.parse(await readFile(join(syncDir, "cover-letters", `${RP}.json`), "utf8")) as Record<string, unknown>;
check(
  "and keeps the digest, the facts, the close fact and the standard on disk",
  written.research_digest === notes.digest &&
    (written.employer_facts as unknown[]).length === 2 &&
    written.close_fact_id === "F2" &&
    written.standard === DOCUMENT_STANDARD,
  JSON.stringify(written).slice(0, 400),
);
const closeNull = await land({ ...researched, close_fact_id: null }, [OPENING, EMPLOYER_FIGURE, TESTING, PLAIN_CLOSE]);
check("a researched letter that closes on no fact lands", closeNull === "", closeNull.slice(0, 400));
const unresearchedLands = await land(
  { research_digest: noResearch.digest, employer_facts: [], close_fact_id: null, standard: DOCUMENT_STANDARD },
  [OPENING.replace("RecordPoint", "Hudson Search"), TESTING, TESTING.replace("Testing is the second thing", "Reliability is the third thing"), PLAIN_CLOSE],
  AGENCY,
);
check("a role with no research lands a letter that names no fact", unresearchedLands === "", unresearchedLands.slice(0, 400));

// A token that looks like a fact id and is in USER.md is his own word (his F3 rating).
const F3_CITED = [...CITED, { id: F3.id, quote: F3.quote, url: F3.url }];
const ownWord = await land(
  { ...researched, employer_facts: F3_CITED, close_fact_id: "F2", source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone", "block:study-ml"] },
  [OPENING, EMPLOYER_FIGURE, `${TESTING} In my machine learning project at UNSW I scored a spam classifier by its F3 rating on held-out mail.`, CLOSE],
);
check("an id that is also in USER.md is not refused", ownWord === "", ownWord.slice(0, 600));
const stillRefused = await land(
  { ...researched, employer_facts: F3_CITED, close_fact_id: "F2", source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone", "block:study-ml"] },
  [OPENING, EMPLOYER_FIGURE, `${TESTING} I scored a spam classifier by its F3 rating on held-out mail [F1].`, CLOSE],
);
check("but another id in the same letter still is", /the id of an employer fact/.test(stillRefused) && /"F1"/.test(stillRefused), stillRefused.slice(0, 600));

// A fact with fewer than two anchor words can be cited and cannot be the close.
const perthLetter = [
  OPENING.replace("RecordPoint", "Perth Works"),
  TESTING,
  TESTING.replace("Testing is the second thing", "Reliability is the third thing"),
  `Perth Works makes its products in Perth. ${PLAIN_CLOSE}`,
];
const PERTH_CITED = [{ id: SPARSE_FACT.id, quote: SPARSE_FACT.quote, url: SPARSE_FACT.url }];
const perthRefusal = await land(
  { research_digest: sparse.digest, employer_facts: PERTH_CITED, close_fact_id: "F1", standard: DOCUMENT_STANDARD },
  perthLetter,
  SPARSE,
);
check(
  "a close on a fact with fewer than two anchor words is refused, with a way out",
  /cannot anchor a close/.test(perthRefusal) && /another cited fact/.test(perthRefusal) && /close_fact_id to null/.test(perthRefusal) && !/own words/.test(perthRefusal),
  perthRefusal.slice(0, 600),
);
const perthLands = await land({ research_digest: sparse.digest, employer_facts: PERTH_CITED, close_fact_id: null, standard: DOCUMENT_STANDARD }, perthLetter, SPARSE);
check("the same fact cited, with the close resting on none, lands", perthLands === "", perthLands.slice(0, 600));

await land({ ...researched, close_fact_id: "F2" });
const validate = spawnSync(process.execPath, ["--import", "tsx", join("src", "validate.ts"), "--profile", "t"], {
  cwd: PIPELINE,
  env: { ...process.env, SEEKER_ROOT: root },
  encoding: "utf8",
});
check("validate over letters that carry a close fact exits 0", validate.status === 0, `exit ${String(validate.status)}: ${`${validate.stdout}${validate.stderr}`.slice(-600)}`);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
