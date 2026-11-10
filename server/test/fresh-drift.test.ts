// "Are these documents fresh?" exists twice, and the two must agree.
//
// The pipeline's `freshDocuments` (pipeline/src/research/fresh.ts) decides what
// the autopilot sends and what prepare writes; the server's copy
// (server/src/fresh-documents.ts) decides what a laptop is handed. If the
// server called a role fresh that the pipeline did not, a laptop would send
// documents the server's own autopilot refuses; the other way, a laptop would
// never be handed a role the server is waiting to send. Each case below is one
// set of files on disk, read by both.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-fresh-drift-"));
process.env.SEEKER_ROOT = ROOT;

const server = await import("../src/fresh-documents.js");
const pipeline = await import("../../pipeline/src/research/fresh.js");
const { DOCUMENT_STANDARD } = await import("../../pipeline/src/research/types.js");
const { notesDigest } = await import("../../pipeline/src/research/role-notes.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

check("the two copies name the same document standard", server.DOCUMENT_STANDARD === DOCUMENT_STANDARD, `${server.DOCUMENT_STANDARD} ${DOCUMENT_STANDARD}`);

interface Case {
  name: string;
  /** Changes the files of an otherwise fresh role before both read them. */
  alter?: (dir: string, digest: string) => Promise<void>;
  needsLetter?: boolean;
  id?: string;
  /** What both must say, where the case exists to pin the answer as well as the agreement. */
  expect?: boolean;
}

const ID = "role-1";
// A letter's generated paragraphs before and after a rewrite (round 4, R3-6).
const V1 = ["I have three months at Harbourline Tax.", "Old paragraph two."];
const V2 = ["I am applying for the role.", "New paragraph two, written from research."];
const pipelineDigest = (paragraphs: readonly string[]): string => pipeline.paragraphsDigest(paragraphs);
// The timestamp rule's fixed stamps: when a letter was last written, and a Save
// made before and after it (never the real clock).
const WRITTEN = "2026-10-22T10:00:00.000Z";
const BEFORE = "2026-10-21T09:00:00.000Z";
const AFTER = "2026-10-22T11:00:00.000Z";
for (const sample of [V1, V2, ["  One. ", "", "Two.\n"], [], ["Ünïcödé — dash"]]) {
  check(`the two copies digest ${JSON.stringify(sample)} alike`, server.paragraphsDigest(sample) === pipeline.paragraphsDigest(sample), `${server.paragraphsDigest(sample)} ${pipeline.paragraphsDigest(sample)}`);
}
check("and a digest reads paragraphs as an edit is compared", pipeline.paragraphsDigest(["  One. ", "", "Two.\n"]) === pipeline.paragraphsDigest(["One.", "Two."]));
const FACT ={ id: "F1", claim: "A claim.", quote: "A quote.", url: "https://example.com/a", title: "A page", published: "2026-09", source: "web" };

async function freshRole(dir: string): Promise<string> {
  for (const d of ["jobs", "raw", "research-notes", "resumes", "cover-letters"]) await mkdir(join(dir, d), { recursive: true });
  const draft = {
    id: ID,
    company: "Acme Software",
    job_title: "Graduate Software Engineer",
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-21T00:00:00.000Z",
    written_by: "api-key:gpt-5.5",
    researchable: true,
    summary: "A graduate role.",
    angle: "Acme Software has launched a platform.",
    angle_fact_ids: ["F1"],
    facts: [FACT],
    lead_with: ["block:work-a"],
    gaps: ["Kubernetes."],
    interview_prep: ["The forms system."],
  };
  const digest = notesDigest(draft as Parameters<typeof notesDigest>[0]);
  await writeFile(join(dir, "research-notes", `${ID}.json`), JSON.stringify({ ...draft, digest }));
  await writeFile(join(dir, "raw", `${ID}.json`), JSON.stringify({ id: ID, job_title: "Graduate Software Engineer", company: "Acme Software" }));
  await writeFile(
    join(dir, "jobs", `${ID}.json`),
    JSON.stringify({ id: ID, job_title: "Graduate Software Engineer", company: "Acme Software", fitness_score: 80, research_digest: digest, documents_standard: DOCUMENT_STANDARD }),
  );
  await writeFile(join(dir, "resumes", `${ID}.txt`), "Test Person\n");
  await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, research_digest: digest, standard: DOCUMENT_STANDARD }));
  return digest;
}

const notesPath = (dir: string): string => join(dir, "research-notes", `${ID}.json`);
async function editNotes(dir: string, change: (notes: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  const { readFile } = await import("node:fs/promises");
  await writeFile(notesPath(dir), JSON.stringify(change(JSON.parse(await readFile(notesPath(dir), "utf8")) as Record<string, unknown>)));
}

const CASES: Case[] = [
  { name: "every document written from the notes" },
  { name: "the notes' summary edited by hand", alter: (dir) => editNotes(dir, (n) => ({ ...n, summary: "Changed." })) },
  { name: "a fact's quote edited by hand", alter: (dir) => editNotes(dir, (n) => ({ ...n, facts: [{ ...FACT, quote: "Another quote." }] })) },
  { name: "the stored digest edited to match nothing", alter: (dir) => editNotes(dir, (n) => ({ ...n, digest: "0000000000000000" })) },
  { name: "notes to an older standard", alter: (dir) => editNotes(dir, (n) => ({ ...n, standard: "2026-01-01" })) },
  { name: "notes for another employer", alter: (dir) => editNotes(dir, (n) => ({ ...n, company: "Someone Else" })) },
  { name: "notes under another id", alter: (dir) => editNotes(dir, (n) => ({ ...n, id: "role-2" })) },
  { name: "a fact with no title", alter: (dir) => editNotes(dir, (n) => ({ ...n, facts: [{ ...FACT, title: undefined }] })) },
  { name: "a fact whose published date is a number", alter: (dir) => editNotes(dir, (n) => ({ ...n, facts: [{ ...FACT, published: 2026 }] })) },
  { name: "researchable that is not a boolean", alter: (dir) => editNotes(dir, (n) => ({ ...n, researchable: "yes" })) },
  { name: "notes that will not parse", alter: (dir) => writeFile(notesPath(dir), "{ not json") },
  { name: "no notes", alter: (dir) => rm(notesPath(dir)) },
  { name: "the evaluation's digest stale", alter: (dir) => writeFile(join(dir, "jobs", `${ID}.json`), JSON.stringify({ id: ID, job_title: "Graduate Software Engineer", company: "Acme Software", research_digest: "0000000000000000", documents_standard: DOCUMENT_STANDARD })) },
  { name: "no evaluation", alter: (dir) => rm(join(dir, "jobs", `${ID}.json`)) },
  { name: "the evaluation names no employer, the ad does", alter: (dir, digest) => writeFile(join(dir, "jobs", `${ID}.json`), JSON.stringify({ id: ID, research_digest: digest, documents_standard: DOCUMENT_STANDARD })) },
  { name: "an empty resume text", alter: (dir) => writeFile(join(dir, "resumes", `${ID}.txt`), "  \n") },
  { name: "no resume text", alter: (dir) => rm(join(dir, "resumes", `${ID}.txt`)) },
  { name: "a letter written before research", alter: (dir) => writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID })) },
  { name: "a letter written before research, on a role that needs none", needsLetter: false, alter: (dir) => writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID })) },
  {
    name: "a letter written before research, which the person edited",
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: null }));
    },
  },
  // Final review B, round 2: an edit makes a letter his only when it replaced the paragraphs.
  {
    name: "a letter written before research, its greeting edited",
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { greeting: "Dear Jo," } }));
    },
  },
  {
    name: "a letter written before research, its paragraphs replaced",
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine."] } }));
    },
  },
  // Round 3 (closing N3 and C8): the dashboard's Save sends every field, the
  // paragraphs untouched among them, so holding a paragraphs key says nothing.
  {
    name: "a letter written before research, a dashboard save of its greeting with the paragraphs unchanged",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: ["One.", "Two."] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { greeting: "Dear Jo,", paragraphs: ["One.", "Two."], sign_off: "Kind regards," } }));
    },
  },
  {
    name: "a letter written before research, its paragraphs changed only in white space",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: ["One.", "Two."] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["  One. ", "Two.\n"] } }));
    },
  },
  {
    name: "a letter written before research, one paragraph rewritten",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: ["One.", "Two."] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["One.", "Mine."] } }));
    },
  },
  // Round 4 (R3-6): the letter keeps the digests of the generated paragraphs it
  // replaced, and an edit holding any of them is not his. An old-style letter,
  // so that "his" is what decides freshness.
  {
    name: "a rewritten letter, a dashboard save holding its earlier generated paragraphs",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_history: [pipelineDigest(V1)] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { greeting: "Dear Jo,", paragraphs: V1, sign_off: "Kind regards," } }));
    },
  },
  {
    name: "a rewritten letter, the earlier paragraphs with white space changed",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_history: [pipelineDigest(V1)] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: V1.map((p) => `  ${p}\n`) } }));
    },
  },
  {
    name: "a rewritten letter, its current paragraphs saved",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_history: [pipelineDigest(V1)] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: V2 } }));
    },
  },
  {
    name: "a rewritten letter, paragraphs he wrote",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_history: [pipelineDigest(V1)] }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."] } }));
    },
  },
  {
    name: "a rewritten letter whose history is not a list of strings",
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_history: "abc" }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: V1 } }));
    },
  },
  // The timestamp rule: a Save (`updated_at`) made before the letter was last
  // written (`generated_at`) was made over an older generation, so its
  // paragraphs are not his for this letter, history or none. Fixed stamps.
  {
    name: "a letter rewritten after a Save, with no history, his own paragraphs saved before",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."], updated_at: BEFORE } }));
    },
  },
  {
    name: "a letter rewritten after a Save, the earlier generated paragraphs saved before and no history",
    expect: false,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { greeting: "Dear Jo,", paragraphs: V1, sign_off: "Kind regards,", updated_at: BEFORE } }));
    },
  },
  {
    name: "the same Save made after the letter was written",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."], updated_at: AFTER } }));
    },
  },
  {
    name: "a Save made at the instant the letter was written",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."], updated_at: WRITTEN } }));
    },
  },
  {
    name: "a Save with no updated_at keeps round 4's reading",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."] } }));
    },
  },
  {
    name: "a letter with no generated_at keeps round 4's reading",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2 }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."], updated_at: BEFORE } }));
    },
  },
  {
    name: "a Save whose updated_at is not a date keeps round 4's reading",
    expect: true,
    alter: async (dir) => {
      await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, paragraphs: V2, generated_at: WRITTEN }));
      await writeFile(join(dir, "cover-letter-edits.json"), JSON.stringify({ [ID]: { paragraphs: ["Mine.", "Also mine."], updated_at: "last week" } }));
    },
  },
  { name: "a letter to an older standard", alter: (dir, digest) => writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify({ id: ID, research_digest: digest, standard: "2026-01-01" })) },
  { name: "no letter", alter: (dir) => rm(join(dir, "cover-letters", `${ID}.json`)) },
  { name: "an id that is not a job id", id: "../role-1" },
];

let n = 0;
for (const c of CASES) {
  n += 1;
  const dir = join(ROOT, "sync", `case-${String(n)}`);
  const digest = await freshRole(dir);
  if (c.alter) await c.alter(dir, digest);
  const id = c.id ?? ID;
  const needsLetter = c.needsLetter ?? true;
  const fromServer = await server.freshDocuments(dir, id, needsLetter);
  const fromPipeline = await pipeline.freshDocuments(dir, id, needsLetter);
  check(`${c.name}: both say ${fromPipeline.fresh ? "fresh" : "not fresh"}`, fromServer.fresh === fromPipeline.fresh, `server ${JSON.stringify(fromServer)}, pipeline ${JSON.stringify(fromPipeline)}`);
  if (c.expect !== undefined) check(`${c.name}: and that is ${c.expect ? "fresh" : "not fresh"}`, fromPipeline.fresh === c.expect, JSON.stringify(fromPipeline));
}
// The same reading decides what prints: the dashboard's merge (server
// cover-letters.ts) and the pipeline's (cover-letter.ts mergeLetter,
// apply/letter-text.ts) take an edit's paragraphs only where this says his.
for (const [name, edit, generated, history] of [
  ["no edit", undefined, V2, []],
  ["a greeting only", { greeting: "Dear Jo," }, V2, []],
  ["the earlier generated paragraphs", { paragraphs: V1 }, V2, [pipelineDigest(V1)]],
  ["the earlier ones, no history", { paragraphs: V1 }, V2, []],
  ["the current ones, spaced", { paragraphs: V2.map((p) => ` ${p} `) }, V2, []],
  ["his own", { paragraphs: ["Mine."] }, V2, [pipelineDigest(V1)]],
  ["no letter", { paragraphs: ["Mine."] }, null, []],
  ["paragraphs that are not strings", { paragraphs: [1, 2] }, V2, []],
] as const) {
  const s = server.replacedParagraphs(edit, generated, history);
  const p = pipeline.replacedParagraphs(edit, generated, history);
  check(`replacedParagraphs agrees: ${name} (${String(p)})`, s === p, `server ${String(s)}, pipeline ${String(p)}`);
}

// The rule itself, copied into the server: a Save stamped strictly before the
// letter's generation. Absent or unreadable stamps are never "before".
{
  const { savedBeforeLetter } = await import("../../pipeline/src/cover-letter.js");
  for (const [name, edit, generatedAt, expected] of [
    ["earlier", { updated_at: BEFORE }, WRITTEN, true],
    ["later", { updated_at: AFTER }, WRITTEN, false],
    ["the same instant", { updated_at: WRITTEN }, WRITTEN, false],
    ["no updated_at", { greeting: "Dear Jo," }, WRITTEN, false],
    ["updated_at not a string", { updated_at: 1 }, WRITTEN, false],
    ["updated_at not a date", { updated_at: "last week" }, WRITTEN, false],
    ["no generated_at", { updated_at: BEFORE }, undefined, false],
    ["generated_at empty", { updated_at: BEFORE }, "", false],
    ["generated_at not a date", { updated_at: BEFORE }, "yesterday", false],
    ["no edit", undefined, WRITTEN, false],
    ["an edit that is not an object", "x", WRITTEN, false],
  ] as const) {
    const s = server.savedBeforeLetter(edit, generatedAt);
    const p = savedBeforeLetter(edit, generatedAt);
    check(`savedBeforeLetter agrees and says ${String(expected)}: ${name}`, s === p && p === expected, `server ${String(s)}, pipeline ${String(p)}`);
  }
}

// The same table with the letter's generated_at as the fourth argument
// (pipeline replacedParagraphs and the server's copy are read alike).
for (const [name, edit, generated, history, generatedAt, expected] of [
  ["his paragraphs saved before the letter was written", { paragraphs: ["Mine."], updated_at: BEFORE }, V2, [], WRITTEN, false],
  ["the earlier ones saved before, no history", { paragraphs: V1, updated_at: BEFORE }, V2, [], WRITTEN, false],
  ["his paragraphs saved after", { paragraphs: ["Mine."], updated_at: AFTER }, V2, [], WRITTEN, true],
  ["his paragraphs saved at the same instant", { paragraphs: ["Mine."], updated_at: WRITTEN }, V2, [], WRITTEN, true],
  ["his paragraphs, no updated_at", { paragraphs: ["Mine."] }, V2, [], WRITTEN, true],
  ["his paragraphs, updated_at not a date", { paragraphs: ["Mine."], updated_at: "last week" }, V2, [], WRITTEN, true],
  ["his paragraphs, generated_at not a date", { paragraphs: ["Mine."], updated_at: BEFORE }, V2, [], "yesterday", true],
  ["his paragraphs, generated_at empty", { paragraphs: ["Mine."], updated_at: BEFORE }, V2, [], "", true],
  ["his paragraphs, no generated_at passed", { paragraphs: ["Mine."], updated_at: BEFORE }, V2, [], undefined, true],
  ["no letter to compare against", { paragraphs: ["Mine."], updated_at: BEFORE }, null, [], WRITTEN, true],
  ["a greeting only, saved before", { greeting: "Dear Jo,", updated_at: BEFORE }, V2, [], WRITTEN, false],
] as const) {
  const s = server.replacedParagraphs(edit, generated, history, generatedAt);
  const p = pipeline.replacedParagraphs(edit, generated, history, generatedAt);
  check(`replacedParagraphs with generated_at agrees: ${name} (${String(p)})`, s === p, `server ${String(s)}, pipeline ${String(p)}`);
  check(`and says ${String(expected)}: ${name}`, p === expected, `pipeline ${String(p)}`);
}

// And the dashboard shows what prints: a Save made over an earlier letter is
// shown as the current letter's paragraphs with the greeting he typed.
{
  // A Save made before the letter was last written, with no history: the
  // dashboard shows the current paragraphs with the greeting and sign-off he
  // typed, and counts the letter edited only by those.
  const { getCoverLetter } = await import("../src/cover-letters.js");
  const letter = { id: ID, sender: { name: "Test Person", contact: "t@example.com" }, greeting: "Dear Hiring Manager,", paragraphs: V2, sign_off: "Kind regards,", source_of_truth_blocks: ["block:a"], generated_at: WRITTEN };
  const view = async (slug: string, edit: Record<string, unknown>): Promise<Awaited<ReturnType<typeof getCoverLetter>>> => {
    const dir = join(ROOT, "sync", slug);
    await mkdir(join(dir, "cover-letters"), { recursive: true });
    await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify(letter));
    const dirs = { slug, coverLettersDir: join(dir, "cover-letters"), coverLetterEditsFile: join(dir, "cover-letter-edits.json") } as Parameters<typeof getCoverLetter>[0];
    await writeFile(dirs.coverLetterEditsFile, JSON.stringify({ [ID]: edit }));
    return getCoverLetter(dirs, ID);
  };
  const stale = await view("stale-case", { greeting: "Dear Jo,", paragraphs: ["Mine.", "Also mine."], sign_off: "Warm regards,", updated_at: BEFORE });
  check(
    "the dashboard shows the current paragraphs under a Save made before the letter was written",
    stale !== null && JSON.stringify(stale.current.paragraphs) === JSON.stringify(V2) && stale.current.greeting === "Dear Jo," && stale.current.sign_off === "Warm regards," && stale.edited,
    JSON.stringify(stale?.current ?? null),
  );
  const staleOnly = await view("stale-only-case", { paragraphs: ["Mine.", "Also mine."], updated_at: BEFORE });
  check("and a stale Save of paragraphs alone is no edit", staleOnly !== null && JSON.stringify(staleOnly.current.paragraphs) === JSON.stringify(V2) && !staleOnly.edited, JSON.stringify(staleOnly));
  const fresh = await view("fresh-case", { paragraphs: ["Mine.", "Also mine."], updated_at: AFTER });
  check("a Save made after the letter shows his paragraphs", fresh !== null && JSON.stringify(fresh.current.paragraphs) === JSON.stringify(["Mine.", "Also mine."]) && fresh.edited, JSON.stringify(fresh?.current ?? null));
}
{
  const { getCoverLetter } = await import("../src/cover-letters.js");
  const dir = join(ROOT, "sync", "merge-case");
  await mkdir(join(dir, "cover-letters"), { recursive: true });
  const letter = { id: ID, sender: { name: "Test Person", contact: "t@example.com" }, greeting: "Dear Hiring Manager,", paragraphs: V2, sign_off: "Kind regards,", source_of_truth_blocks: ["block:a"], generated_history: [pipelineDigest(V1)] };
  await writeFile(join(dir, "cover-letters", `${ID}.json`), JSON.stringify(letter));
  const dirs = { slug: "merge-case", coverLettersDir: join(dir, "cover-letters"), coverLetterEditsFile: join(dir, "cover-letter-edits.json") } as Parameters<typeof getCoverLetter>[0];
  await writeFile(dirs.coverLetterEditsFile, JSON.stringify({ [ID]: { greeting: "Dear Jo,", paragraphs: V1 } }));
  const view = await getCoverLetter(dirs, ID);
  check(
    "the dashboard shows the current paragraphs under a Save of an earlier letter",
    view !== null && JSON.stringify(view.current.paragraphs) === JSON.stringify(V2) && view.current.greeting === "Dear Jo,",
    JSON.stringify(view?.current ?? null),
  );
}

check("the cases include both answers", (await pipeline.freshDocuments(join(ROOT, "sync", "case-1"), ID, true)).fresh && !(await pipeline.freshDocuments(join(ROOT, "sync", "case-2"), ID, true)).fresh);

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
