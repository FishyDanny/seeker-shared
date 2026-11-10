// Guardrail 5 over a letter, at the door and in validate.
//
// Final review B, round 3 (22 October 2026): every figure in a letter, its
// greeting and sign-off included, is the record's (every block's Role, dated
// and verified lines, the education lines) or the ad title's, whoever the
// sentence is about; a sentence naming the employer carries only the title's;
// and no figure comes from a research fact, cited or not. The sentence-level
// rule is in letter-figures.test.ts against the shape of the real USER.md.
//
// Here, through the real door in a scratch profile: a letter whose facts match
// the research notes on file lands, one whose facts do not is refused, one
// carrying an employer's figure is refused whatever it cites, and `validate`
// over what landed exits 0. Then validate's grading by freshness, and what
// makes a letter his.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const root = await mkdtemp(join(tmpdir(), "seeker-letter-numbers-"));
process.env.SEEKER_ROOT = root;

const { figureKeys, letterNumberProblems, letterRecord } = await import("../src/land/letter-numbers.js");
const { FIRST_PERSON, employerSentence } = await import("../src/land/form-answers.js");
const { coerceRecord } = await import("../src/cover-letter.js");
const { loadProfileIndex: loadIndex } = await import("../src/scoring/profile-index.js");
const { recordNames: namesOf } = await import("../src/guardrail8.js");
const REAL_SHAPE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "user-md-real-shape.md");

console.log("\nThe numbers check\n");
const SHAPE_INDEX = await loadIndex(REAL_SHAPE);
const OWN = namesOf(SHAPE_INDEX.blocks);
{
  const ctx = { record: letterRecord(await readFile(REAL_SHAPE, "utf8"), SHAPE_INDEX.blocks), title: figureKeys(""), employer: "RecordPoint" };
  const count = (paragraphs: string[], c = ctx): number => letterNumberProblems(paragraphs, c).length;

  check("his own figure passes in any sentence", count(["We reached 100% test coverage."]) === 0 && count(["The capstone reached 100% test coverage."]) === 0);
  check("a figure the record does not state is refused", count(["I processed 15 million records."]) === 1);
  check("an employer's figure is refused, with no fact to carry it", count(["RecordPoint processes 15 million data transactions a day."]) === 1);
  check("a figure the record holds is refused beside the employer's name", count(["RecordPoint has 100 staff."]) === 1);
  check("and his own beside it too", count(["At RecordPoint I would build on the 100% test coverage I reached."]) === 1);
  check("the ad's title is a source in either kind of sentence", count(["RecordPoint's 2027 intake is the one I am applying to.", "The 2027 intake starts in February."], { ...ctx, title: figureKeys("2027 Graduate Program") }) === 0);
  check("a short sentence is checked", count(["It has 400."]) === 1);
  check("a paragraph with no full stop is checked", count(["RecordPoint has 400 staff"]) === 1);
  check("an abbreviation does not split the employer from its figure", count(["I worked with Prof. Smith, and RecordPoint has 40 staff."]) === 1);
  check("every part is named in the problem", letterNumberProblems(["RecordPoint has 400 staff."], ctx)[0]?.includes('paragraph 1: "400"') === true);
  check("a list marker is no figure", count(["1. Built a scheduler with a five-person COMP3900 team."]) === 0);

  // The quoted sentence a why-this-role answer may carry (land/form-answers.ts)
  // names the employer and nothing of his: read with the letter door's name match.
  check("employerSentence: the employer by name", employerSentence("RecordPoint is growing.", "RecordPoint", OWN));
  check("employerSentence: a possessive is the name", employerSentence("RecordPoint's platform is growing.", "RecordPoint Pty Ltd", OWN));
  check("employerSentence: not with the applicant in it", !employerSentence("I like RecordPoint.", "RecordPoint", OWN));
  check("employerSentence: not when it names nobody", !employerSentence("The company ships weekly.", "RecordPoint", OWN));
  check("employerSentence: not when it names his own employer", !employerSentence("RecordPoint and Harbourline Tax both ship weekly.", "RecordPoint", OWN));
  check("employerSentence: a word of a name is not the name", !employerSentence("Health is growing.", "Health Group", OWN));
  check("employerSentence: the whole name is", employerSentence("Health Group is growing.", "Health Group", OWN));
  check("employerSentence: an acronym, as written", employerSentence("TAL is growing.", "TAL", OWN) && !employerSentence("The tal is growing.", "TAL", OWN));
  check("employerSentence: not with his name in it", !employerSentence("Sam joined RecordPoint.", "RecordPoint", OWN, ["Sam", "Example"]));
  check("FIRST_PERSON: 'I' is case-sensitive", FIRST_PERSON.test("I built it.") && !FIRST_PERSON.test("i.e. the platform"));
  check("FIRST_PERSON: 'We' and 'Our' count at the start of a sentence", FIRST_PERSON.test("We built it.") && FIRST_PERSON.test("Our team built it."));
  check("FIRST_PERSON: 'US' is a country, not the applicant", !FIRST_PERSON.test("RecordPoint's US customers."));
}

console.log("\nThe record carries its research\n");
{
  const legacy = { id: "x", sender: { name: "T", contact: "c" }, paragraphs: ["p"], source_of_truth_blocks: ["b"] };
  const plain = coerceRecord(legacy);
  check("a letter written before research gains no research fields", plain !== null && !("employer_facts" in plain) && !("research_digest" in plain));
  const carried = coerceRecord({
    ...legacy,
    research_digest: "0123456789abcdef",
    employer_facts: [{ id: "F1", quote: "q", url: "https://example.com/" }],
    close_fact_id: "F1",
    standard: "2026-10-18",
  });
  check(
    "the research fields are carried",
    carried?.research_digest === "0123456789abcdef" && carried.employer_facts?.[0]?.id === "F1" && carried.close_fact_id === "F1" && carried.standard === "2026-10-18",
  );
  check("a malformed fact makes the record invalid rather than dropped", coerceRecord({ ...legacy, employer_facts: [{ id: "F1" }] }) === null);
  check("an empty close_fact_id is no close fact", coerceRecord({ ...legacy, close_fact_id: "" })?.close_fact_id === undefined);
}

console.log("\nThrough the door\n");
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
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);
const ID = "rp";
await writeFile(
  join(syncDir, "jobs", `${ID}.json`),
  JSON.stringify({
    id: ID,
    job_title: "Graduate Software Engineer",
    company: "RecordPoint",
    url: "https://example.com/rp",
    date_found: "2026-10-18",
    fitness_score: 72,
    gap_analysis: "none",
    talking_points: [{ pain_point: "Tested software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." }],
    resume_path: `${ID}.pdf`,
    status: "New Match",
    source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
    scored_by: "api-key:gpt-5.5",
  }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { landCoverLetters } = await import("../src/land/cover-letters.js");
const { landResearchNotes } = await import("../src/land/research-notes.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
type EmployerFact = import("../src/research/types.js").EmployerFact;
const profile = await loadProfile("t");

const FACT: EmployerFact = {
  id: "F1",
  claim: "RecordPoint has launched a global partner program.",
  quote: "RecordPoint has launched a global partner program for its data and AI governance technology.",
  url: "https://www.recordpoint.com/partners",
  title: "Partners at RecordPoint",
  published: "2026-02",
  source: "web",
};
const FIGURE: EmployerFact = {
  id: "F2",
  claim: "RecordPoint processes 15 million data transactions a day.",
  quote: "RecordPoint processes 15 million data transactions a day for its customers.",
  url: "https://www.recordpoint.com/about",
  title: "About RecordPoint",
  published: "2025-06",
  source: "web",
};
// The notes door lands only facts the verified store holds (final review B, finding 9).
const { saveEmployerFacts } = await import("../src/research/employer-facts.js");
await saveEmployerFacts(join(root, "sync", "t"), {
  company: "RecordPoint",
  key: "recordpoint",
  researched_at: "2026-10-18T00:00:00.000Z",
  researched_by: "api-key:gpt-5.5",
  researchable: true,
  facts: [FACT, FIGURE],
  dropped: [],
});
const notes = await landResearchNotes(profile, {
  id: ID,
  company: "RecordPoint",
  job_title: "Graduate Software Engineer",
  standard: DOCUMENT_STANDARD,
  written_at: "2026-10-18T01:00:00Z",
  written_by: "api-key:gpt-5.5",
  researchable: true,
  summary: "A graduate engineering role at a records-management software company.",
  angle: "RecordPoint is widening who depends on its governance technology, so the platform team needs engineers who ship tested software.",
  angle_fact_ids: ["F1", "F2"],
  facts: [FACT, FIGURE],
  lead_with: ["block:work-harbourlinetax"],
  gaps: [],
  interview_prep: ["Be ready to explain how the 100% test coverage was reached."],
});

const GOOD = [
  "I am applying for the Graduate Software Engineer role at RecordPoint. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.",
  "RecordPoint has launched a global partner program for its data and AI governance technology, so its software has to hold up for every partner. At Harbourline Tax I built harbourline.example, where property clients view their reports and track expenses and events.",
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.",
  "Thank you for considering my application. I would be glad to talk about the role.",
];
const CITED = [{ id: FACT.id, quote: FACT.quote, url: FACT.url }];
const BOTH = [...CITED, { id: FIGURE.id, quote: FIGURE.quote, url: FIGURE.url }];

async function land(extra: Record<string, unknown>, paragraphs = GOOD): Promise<string> {
  try {
    await landCoverLetters(profile, [
      {
        id: ID,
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

const withFigure = GOOD.map((p, i) => (i === 1 ? `${p} RecordPoint processes 15 million data transactions a day for its customers.` : p));
const refusals: Array<[string, Record<string, unknown>, string, string[]?]> = [
  ["an employer's figure is refused with no fact cited", {}, '"15 million"', withFigure],
  ["and with the fact that states it cited: no fact supplies a figure", { research_digest: notes.digest, employer_facts: BOTH }, '"15 million"', withFigure],
  ["a fact whose quote is not in the notes is refused, not trusted", { research_digest: notes.digest, employer_facts: [{ ...CITED[0], quote: "RecordPoint has launched a partner program." }] }, "F1"],
  ["a fact the notes do not have is refused", { research_digest: notes.digest, employer_facts: [...CITED, { id: "F9", quote: "RecordPoint is based in Sydney.", url: FACT.url }] }, "F9"],
  ["facts with no research digest are refused", { employer_facts: CITED }, "research_digest"],
  ["a digest the notes on file do not have is refused", { research_digest: "0000000000000000", employer_facts: CITED }, "0000000000000000"],
  [
    "his own figure the record does not state is refused",
    { research_digest: notes.digest, employer_facts: CITED },
    '"15 million"',
    GOOD.map((p, i) => (i === 2 ? `${p} At Harbourline Tax I processed 15 million records.` : p)),
  ],
  ["a figure in the greeting naming the employer is refused", { greeting: "Dear RecordPoint team of 300," }, 'the greeting: "300"'],
  ["a level in the sign-off is refused", { sign_off: "Kind regards,\nTest Person, Senior Software Engineer" }, "level the record never holds"],
];
for (const [name, extra, expected, paragraphs] of refusals) {
  const refusal = await land(extra, paragraphs);
  check(name, refusal.includes(expected), refusal.slice(0, 400));
}
check("nothing was written by a refused letter", await readFile(join(syncDir, "cover-letters", `${ID}.json`), "utf8").then(() => false, () => true));

const good = await land({ research_digest: notes.digest, employer_facts: CITED });
check("a letter whose facts match the notes lands", good === "", good.slice(0, 400));
const written = JSON.parse(await readFile(join(syncDir, "cover-letters", `${ID}.json`), "utf8")) as { research_digest?: string; employer_facts?: unknown[]; paragraphs: string[] };
check("and keeps its digest and facts on disk", written.research_digest === notes.digest && written.employer_facts?.length === 1);

function validate(env: Record<string, string> = {}): { status: number | null; out: string } {
  // Node itself with tsx's loader: no shell, so nothing to quote on Windows.
  const r = spawnSync(process.execPath, ["--import", "tsx", join("src", "validate.ts"), "--profile", "t"], {
    cwd: PIPELINE,
    env: { ...process.env, SEEKER_ROOT: root, ...env },
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const valid = validate();
check("validate over the landed letter exits 0", valid.status === 0, `exit ${String(valid.status)}: ${valid.out.slice(-600)}`);

// A letter on disk carrying an employer's figure is an error, whatever facts it
// stores: none of them is a source of a figure.
await writeFile(
  join(syncDir, "cover-letters", `${ID}.json`),
  JSON.stringify({ ...written, paragraphs: withFigure, employer_facts: BOTH }, null, 2),
  "utf8",
);
const invalid = validate();
check("validate errors on an employer's figure whatever facts the letter stores", invalid.status === 1 && invalid.out.includes('"15 million"'), `exit ${String(invalid.status)}: ${invalid.out.slice(-600)}`);
await writeFile(join(syncDir, "cover-letters", `${ID}.json`), JSON.stringify(written, null, 2), "utf8");

// Graded by whether the letter can be sent (final review B follow-up): the rule
// is read over every letter on disk, and pi-daily.sh stops the night on
// validate's exit. A letter written before research is never sent from a host
// that prepares, so there its findings warn; everywhere else, and for a letter
// written from notes, they stay errors. The host is named in the environment,
// as apply.ts reads it: a provider key prepares, no route does not.
const PREPARES = { OPENAI_API_KEY: "test-key-not-real", SEEKER_FALLBACK_AI_URL: "", SEEKER_LEDGER_SYNC: "" };
const NO_ROUTE = { OPENAI_API_KEY: "", SEEKER_FALLBACK_AI_URL: "", SEEKER_LEDGER_SYNC: "" };
const OLD_STYLE = {
  id: "old",
  sender: { name: "Test Person", contact: "t@example.com" },
  company: "RecordPoint",
  job_title: "Graduate Software Engineer",
  // A figure the record holds, in a sentence naming the employer: refused by
  // the employer check whatever the letter's age.
  paragraphs: ["I am applying for the Graduate Software Engineer role at RecordPoint.", "RecordPoint has 100 staff building records software."],
  source_of_truth_blocks: ["block:work-harbourlinetax"],
};
const oldFile = join(syncDir, "cover-letters", "old.json");
await writeFile(oldFile, JSON.stringify(OLD_STYLE, null, 2), "utf8");
const oldOnPreparingHost = validate(PREPARES);
check(
  "an old-style letter failing the rule leaves validate at exit 0 on a host that prepares, as a warning",
  oldOnPreparingHost.status === 0 && /written before research/.test(oldOnPreparingHost.out) && oldOnPreparingHost.out.includes('"100"'),
  `exit ${String(oldOnPreparingHost.status)}: ${oldOnPreparingHost.out.slice(-600)}`,
);
const oldOnSendingHost = validate(NO_ROUTE);
check(
  "and stays an error on a host that would send it",
  oldOnSendingHost.status === 1 && oldOnSendingHost.out.includes('"100"'),
  `exit ${String(oldOnSendingHost.status)}: ${oldOnSendingHost.out.slice(-600)}`,
);
await writeFile(oldFile, JSON.stringify({ ...OLD_STYLE, research_digest: notes.digest }, null, 2), "utf8");
const newOnPreparingHost = validate(PREPARES);
check(
  "a letter written from research notes failing it is an error on any host",
  newOnPreparingHost.status === 1 && newOnPreparingHost.out.includes('"100"') && !/written before research/.test(newOnPreparingHost.out),
  `exit ${String(newOnPreparingHost.status)}: ${newOnPreparingHost.out.slice(-600)}`,
);
await rm(oldFile);
check("control: with it gone, validate exits 0 again on the host that prepares", validate(PREPARES).status === 0);

// What makes a letter his (round 3, closing N3 and C8): an edit whose
// paragraphs differ from the generated ones. The dashboard's Save sends every
// field, the paragraphs untouched among them, when he fixes only the greeting.
// Role rp is made fresh in every other respect: its evaluation and resume
// carry the notes' digest and standard.
{
  const { editedLetters, freshDocuments, replacedParagraphs } = await import("../src/research/fresh.js");
  const { documentFaultsFor } = await import("../src/apply/autopilot.js");
  const jobFile = join(syncDir, "jobs", `${ID}.json`);
  const job = JSON.parse(await readFile(jobFile, "utf8")) as Record<string, unknown>;
  await writeFile(jobFile, JSON.stringify({ ...job, research_digest: notes.digest, documents_standard: DOCUMENT_STANDARD }), "utf8");
  await writeFile(
    join(syncDir, "resumes", `${ID}.txt`),
    "Test Person\nGraduate Software Engineer\nt@example.com\n\nEXPERIENCE\nSoftware Engineer - Harbourline Tax (Harbourline Group), Homebush NSW\n- Built harbourline.example, a client-facing platform where property clients view their reports.\n",
    "utf8",
  );
  const letterFile = join(syncDir, "cover-letters", `${ID}.json`);
  const landed = await readFile(letterFile, "utf8");
  const editsFile = join(syncDir, "cover-letter-edits.json");
  // Old-style: no digest and no facts, and a figure the rule refuses.
  await writeFile(letterFile, JSON.stringify({ ...OLD_STYLE, id: ID }, null, 2), "utf8");

  check("replacedParagraphs: no paragraphs, no replacement", !replacedParagraphs({ greeting: "Dear Jo," }, OLD_STYLE.paragraphs));
  check("replacedParagraphs: the generated paragraphs sent back are none", !replacedParagraphs({ paragraphs: [...OLD_STYLE.paragraphs] }, OLD_STYLE.paragraphs));
  check(
    "replacedParagraphs: nor are they with only their white space changed",
    !replacedParagraphs({ paragraphs: OLD_STYLE.paragraphs.map((p) => `  ${p.replace(/ /g, "  ")}\n`) }, OLD_STYLE.paragraphs),
  );
  check("replacedParagraphs: a word changed is", replacedParagraphs({ paragraphs: [OLD_STYLE.paragraphs[0], "RecordPoint builds records software."] }, OLD_STYLE.paragraphs));
  check("replacedParagraphs: with no generated letter, paragraphs are his", replacedParagraphs({ paragraphs: ["Mine."] }, null));

  for (const [name, edit] of [
    ["a greeting-only edit", { greeting: "Dear Jo," }],
    ["a dashboard save of the greeting, the paragraphs sent unchanged", { greeting: "Dear Jo,", paragraphs: [...OLD_STYLE.paragraphs], sign_off: "Kind regards," }],
  ] as const) {
    await writeFile(editsFile, JSON.stringify({ [ID]: edit }), "utf8");
    check(`${name} does not make the letter his`, !(await editedLetters(syncDir)).has(ID));
    check(`so an old-style letter with ${name} is not fresh, and is never sent`, !(await freshDocuments(syncDir, ID, true)).fresh);
    const graded = validate(PREPARES);
    check(
      `and validate grades its findings as a warning, truthfully (${name})`,
      graded.status === 0 && /written before research, so this host never sends it/.test(graded.out) && graded.out.includes('"100"'),
      `exit ${String(graded.status)}: ${graded.out.slice(-600)}`,
    );
  }

  await writeFile(editsFile, JSON.stringify({ [ID]: { greeting: "Dear Jo,", paragraphs: ["Thank you for considering my application."] } }), "utf8");
  check("an edit that replaced the paragraphs does", (await editedLetters(syncDir)).has(ID) && (await freshDocuments(syncDir, ID, true)).fresh);
  const replaced = validate(PREPARES);
  check(
    "and the generated paragraphs it replaced, never sent, are a warning",
    replaced.status === 0 && /replaced by his own edit/.test(replaced.out),
    `exit ${String(replaced.status)}: ${replaced.out.slice(-600)}`,
  );

  // A role below the letter threshold needs no letter, so the autopilot reads
  // it as fresh: a letter it would send is an error, whatever its age.
  await rm(editsFile);
  await writeFile(jobFile, JSON.stringify({ ...job, fitness_score: 50, research_digest: notes.digest, documents_standard: DOCUMENT_STANDARD }), "utf8");
  check("a role that needs no letter is fresh without one", (await freshDocuments(syncDir, ID, false)).fresh);
  const wouldSend = validate(PREPARES);
  check(
    "so an old-style letter the autopilot would send is an error on the host that prepares",
    wouldSend.status === 1 && wouldSend.out.includes('"100"') && !/never sends it/.test(wouldSend.out),
    `exit ${String(wouldSend.status)}: ${wouldSend.out.slice(-600)}`,
  );
  await writeFile(jobFile, JSON.stringify({ ...job, research_digest: notes.digest, documents_standard: DOCUMENT_STANDARD }), "utf8");

  // At send: the greeting and the sign-off are printed on the letter. An
  // unfilled slot in either stops the send even when he typed it; a claim he
  // typed is his own text, which CLAUDE.md never refuses (departure 9 struck).
  await writeFile(letterFile, landed, "utf8");
  await writeFile(editsFile, JSON.stringify({ [ID]: { greeting: "Dear [Hiring Manager]," } }), "utf8");
  const framed = await documentFaultsFor(profile, syncDir, ID);
  check("a slot in the greeting is refused at send", framed.some((f) => /placeholder/.test(f) && f.includes("[Hiring Manager]")), framed.join(" | "));
  await writeFile(editsFile, JSON.stringify({ [ID]: { sign_off: "{Your name}" } }), "utf8");
  const signed = await documentFaultsFor(profile, syncDir, ID);
  check("and in the sign-off", signed.some((f) => /placeholder/.test(f) && f.includes("{Your name}")), signed.join(" | "));
  await writeFile(editsFile, JSON.stringify({ [ID]: { sign_off: "Kind regards,\nTest Person, Senior Software Engineer" } }), "utf8");
  const level = await documentFaultsFor(profile, syncDir, ID);
  check("but a level he typed in his own sign-off is his text, not a refusal", !level.some((f) => /level the record never holds/.test(f)), level.join(" | "));
  await rm(editsFile);
  const plain = await documentFaultsFor(profile, syncDir, ID);
  check("control: the landed letter's own greeting and sign-off carry none", !plain.some((f) => /placeholder|level/.test(f)), plain.join(" | "));
  await writeFile(jobFile, JSON.stringify(job), "utf8");
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
