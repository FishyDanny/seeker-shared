/**
 * The story bank is a file of the person's own words, quoted verbatim beside a
 * matching question in a next-steps document, and read by nothing else.
 *
 * Added 2 November 2026 (recommendation 5 of the career-ops memo). "STAR answers
 * are the person's to give" (CLAUDE.md, step 9c) forbids composing them, not
 * keeping them. These check the three properties that make it that and nothing
 * more: it quotes without changing a byte, it is safe when the file is absent,
 * and no scorer, writer or reviewer can reach it and nothing writes it.
 */

import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EmailSignal } from "../src/email-signals.js";
import { buildPrepDocument, COMMON_QUESTIONS, storiesDigestOf, writtenFrom } from "../src/prep-docs.js";
import {
  digestOf,
  loadStoryBank,
  normaliseQuestion,
  parseStoryBank,
  STORY_BANK_FILE,
  storiesFor,
  type StoryBank,
} from "../src/story-bank.js";
import type { JobOpportunity } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

// A bank as a person might write it: his own sentences, a sub-heading, a blank
// slot, a note to himself in a comment, and a heading no question here asks.
const MINE = [
  "# My stories",
  "",
  "Written on a train, not for anybody.",
  "",
  "## Tell me about a time something went wrong and what you did.",
  "",
  "The migration job ran twice and doubled every invoice.",
  "I turned it off myself, wrote to the three clients,",
  "and put a lock on it  (two spaces kept).",
  "",
  "### What I would change",
  "A dry run first.",
  "",
  "## Tell me about a time you used Python.",
  "<!-- note to self: add the numbers once I have checked them -->",
  "I wrote the scraper in an afternoon.",
  "",
  "## Why do you want to work here?",
  "",
  "## A project I am proud of",
  "The capstone.",
  "",
].join("\n");

const stories = parseStoryBank(MINE);
check("a heading with text under it is a story", stories.length === 3, stories.map((s) => s.question).join(" | "));
check("an empty slot is not a story", !stories.some((s) => s.question === "Why do you want to work here?"));
check("text above the first heading is ignored", !stories.some((s) => s.text.includes("on a train")));
check(
  "the text is kept as written, sub-heading and double space included",
  stories[0]?.text ===
    [
      "The migration job ran twice and doubled every invoice.",
      "I turned it off myself, wrote to the three clients,",
      "and put a lock on it  (two spaces kept).",
      "",
      "### What I would change",
      "A dry run first.",
    ].join("\n"),
  JSON.stringify(stories[0]?.text),
);
check("a comment is a note to himself and is not quoted", stories[1]?.text === "I wrote the scraper in an afternoon.", JSON.stringify(stories[1]?.text));
check("a CRLF file reads the same as an LF one", JSON.stringify(parseStoryBank(MINE.replace(/\n/g, "\r\n"))) === JSON.stringify(stories));

check("questions match without regard to case or punctuation", normaliseQuestion("Tell me about a time you used Python.") === normaliseQuestion("tell me about a time you used PYTHON"));
check("a story is found for the question it is headed with", storiesFor("Tell me about a time something went wrong and what you did.", stories).length === 1);
check("and for none other", storiesFor("Tell me about yourself.", stories).length === 0);
check("a question the bank has no answer for is not matched on a partial phrase", storiesFor("Tell me about a time", stories).length === 0);

// --- the document ----------------------------------------------------------

const signal: EmailSignal = {
  id: "s1",
  message_id: "m1",
  received_at: "2026-11-02T01:00:00.000Z",
  from: "Talent <talent@example.com>",
  subject: "Next steps",
  kind: "interview",
  quote: "We would like to invite you to talk.",
  job_id: "role-1",
  match: "sender-domain",
  company: "Example",
  proposed_status: "Interviewing",
  classified_by: "test",
  scanned_at: "",
};
const job = {
  id: "role-1",
  job_title: "Graduate Developer",
  company: "Example",
  url: "https://example.com/1",
  date_found: "",
  fitness_score: 70,
  gap_analysis: "",
  talking_points: [],
  resume_path: "",
  source_of_truth_blocks: [],
  ad_keywords_matched: ["Python", "SQL"],
  ad_keywords_missing: [],
} as JobOpportunity;

function build(bank?: StoryBank): string {
  return buildPrepDocument({
    key: "role-1",
    signals: [signal],
    job,
    ad: null,
    resume: null,
    letter: null,
    research: [],
    blocks: [],
    notes: "",
    today: "2026-11-02",
    ...(bank === undefined ? {} : { stories: bank }),
  });
}

const without = build();
const emptyBank = build({ state: "absent", stories: [] });
check("with no story bank the document is the one written before it existed", without === emptyBank);

const withBank = build({ state: "read", stories });
const wrongBlock = [
  "- Tell me about a time something went wrong and what you did.",
  ...(stories[0]?.text ?? "").split("\n").map((l) => (l === "" ? "  >" : `  > ${l}`)),
].join("\n");
check("his words appear verbatim under the question they answer", withBank.includes(wrongBlock), withBank.slice(withBank.indexOf("## Questions to prepare"), withBank.indexOf("## Questions to ask")));
check("a generated question finds its story too", withBank.includes("- Tell me about a time you used Python.\n  > I wrote the scraper in an afternoon."));
check("a question with no story is left bare", withBank.includes("- Tell me about yourself.\n- Why do you want to work here?"));
check("a story is never quoted twice", withBank.split("The migration job ran twice").length === 2);
check("a heading no question matched is named, not quoted", withBank.includes("A project I am proud of") && !withBank.includes("The capstone."));
// The marker line records the bank a document was written with, so it is set aside here.
const collapse = (text: string): string => text.replace(/<!-- prep: [^>]*-->/, "").replace(/\n{3,}/g, "\n\n");
const stripped = collapse(
  withBank
    .split("\n")
    .filter((l) => !/^ {2}>/.test(l) && !l.startsWith("Also in your story bank"))
    .join("\n"),
);
check("everything else in the document is unchanged", stripped === collapse(without));

const unreadable = build({ state: "unreadable", stories: [], problem: "EISDIR" });
check("a bank that could not be read is said in the document, not left as if absent", unreadable.includes("could not be read") && unreadable.includes("EISDIR"));
check("an absent bank says nothing", !without.includes("could not be read") && !without.includes("Also in your story bank"));

check("the marker records which bank a document was written with", storiesDigestOf(withBank) === digestOf(stories) && storiesDigestOf(without) === "none");
check("a document written before the bank existed reads as written without one", storiesDigestOf("<!-- prep: newest-signal abc 2026-10-01 -->") === "none");
check("and its signal id is still read", writtenFrom(withBank) === "s1");
check("a change to a story changes the digest", digestOf(stories) !== digestOf(parseStoryBank(MINE.replace("A dry run first.", "A dry run, then a lock."))));

// --- the file --------------------------------------------------------------

const dir = await mkdtemp(join(tmpdir(), "seeker-story-bank-"));
const absent = await loadStoryBank(dir);
check("no file is a bank of no stories, not an error", absent.state === "absent" && absent.stories.length === 0);

await writeFile(join(dir, STORY_BANK_FILE), MINE, "utf8");
const present = await loadStoryBank(dir);
check("the file in the profile directory is read", present.state === "read" && present.stories.length === 3);

const notAFile = await mkdtemp(join(tmpdir(), "seeker-story-bank-dir-"));
await mkdir(join(notAFile, STORY_BANK_FILE));
const broken = await loadStoryBank(notAFile);
check("a file that exists and cannot be read is named, never read as absent", broken.state === "unreadable" && (broken.problem ?? "") !== "", JSON.stringify(broken));

const before = await readdir(dir);
await loadStoryBank(dir);
check("reading it writes nothing", JSON.stringify(await readdir(dir)) === JSON.stringify(before) && (await readFile(join(dir, STORY_BANK_FILE), "utf8")) === MINE);

// --- nothing else reads it, and nothing writes it --------------------------

async function sources(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(path)));
    else if (/\.(ts|tsx|mjs|js|sh|ps1)$/.test(entry.name)) out.push(path);
  }
  return out;
}

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const mentions: string[] = [];
for (const root of ["pipeline/src", "server/src", "dashboard/src", "mcp", "scripts", "desktop/src"]) {
  for (const file of await sources(join(repo, root)).catch(() => [] as string[])) {
    const text = await readFile(file, "utf8");
    if (/story-bank|STORY_BANK|storyBank/.test(text)) mentions.push(file.slice(repo.length + 1).replace(/\\/g, "/"));
  }
}
check(
  "only the story bank's own module and the next-steps step mention it",
  mentions.sort().join(",") === "pipeline/src/prep-docs.ts,pipeline/src/story-bank.ts",
  mentions.join(","),
);

const own = await readFile(join(repo, "pipeline/src/story-bank.ts"), "utf8");
check("its module imports nothing that writes", !/writeFile|appendFile|writeFileAtomic|mkdir|rename|unlink|rm\(|spawn|fetch\(/.test(own.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")));

const prep = await readFile(join(repo, "pipeline/src/prep-docs.ts"), "utf8");
check("the next-steps step is its only importer", (prep.match(/story-bank\.js/g) ?? []).length === 1);

// --- the template ----------------------------------------------------------

const template = await readFile(join(repo, "docs/story-bank-template.md"), "utf8");
check("the template has empty slots and no stories in it", parseStoryBank(template).length === 0);
const headings = [...template.matchAll(/^## (.+?)\s*$/gm)].map((m) => normaliseQuestion(m[1] ?? ""));
const asked = new Set(COMMON_QUESTIONS.map(normaliseQuestion));
check("every slot is a question the next-steps document asks", headings.length >= 5 && headings.every((h) => asked.has(h)), headings.filter((h) => !asked.has(h)).join(" | "));
check("the template says it is for his own words", /your own words/i.test(template) && /nothing writes/i.test(template));

if (failures > 0) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nstory bank: all checks passed");
