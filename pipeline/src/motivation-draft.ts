// Draft the `- Motivation, for <family> roles:` lines from the reasons given in
// the letters a person has sent, and check a draft against them.
//
//   npx tsx src/motivation-draft.ts --from "<Applications dir>" [--since 2026-10-01]
//   npx tsx src/motivation-draft.ts --check <draft.md> --from "<Applications dir>"
//   npx tsx src/motivation-draft.ts --installed --profile <slug>
//
// ## Why this exists
//
// CLAUDE.md (16 October 2026): a letter gives a reason for wanting a role only
// by restating a `Motivation, for <family> roles:` line the person recorded, and
// nothing may compose one, because a motivation nobody wrote down is guardrail 1
// pointed at what a person wants rather than what they did. `letter-facts.ts`
// reads those lines, and a letter gives no reason for wanting a role until one is
// recorded. Danny asked for them to be drafted from the letters he had already
// sent. Drafting is where the risk sits: a model asked for "a motivation line"
// writes a plausible one, and a plausible one is exactly a wish the person never
// expressed.
//
// ## Whose sentences these are
//
// The letters in the Applications folder were drafted with Claude under the
// external-JD workflow, and he approved and sent them. A sentence in one is
// something he sent, not necessarily something he wrote, so a line drafted from
// it is a proposal. Nothing here, and nothing in a draft file, says he wrote it
// or gave that reason; installing a line is him adopting the wish as his own.
//
// ## What it does
//
//   - `reasonSentences` finds the sentences of a letter that give a reason, by a
//     fixed list of the forms they are worded in ("is the kind of start I want",
//     "I would like to", "draws me", "the reason I am applying"). It is a fixed
//     list so that a sentence is a reason because of how it is worded, never
//     because something judged it to be one.
//   - The CLI prints those sentences by role family (`classifyRole` of the
//     letter's title and company) so a person can choose. It writes nothing.
//   - A draft line is a source sentence with the employer, and what is specific
//     to it, taken out, and nothing else. `checkDraft` holds a line to that:
//     each sentence must be ONE source sentence with words deleted, in the
//     source's order (so no new word, no reordering, no swapped roles), apart
//     from the verb and `its` agreeing when a noun loses its number. A deletion
//     may not take out a negator ("not", "never", "no", "n't") or a word that
//     sets a contrast or a comparison ("rather than", "instead of", "but",
//     "than", "unlike", "except", "more", "only"), and must keep 0.6 of the
//     source's content words (RETAIN_SHARE), because a bigger cut is a broader
//     claim than the source made. It also names no employer of its sources,
//     states no figure, is one or two sentences, and is in a family letters are
//     drafted for. `tellProblems` adds that no line carries a tell the letter
//     door refuses. The retained share is a floor and not a proof: a person
//     reads every line before installing it.
//   - `verifySources` goes the other way: every sentence a draft quotes must be
//     a sentence of the named letter, word for word, one that gives a reason, in
//     a letter for a role of the line's own family (by `classifyRole`). A
//     paraphrase presented as a quote reads as confirmation while being
//     somebody's own sentence, which is worse than no quote.
//   - `roundTrip` puts each line in an Operator Profile as written and reads it
//     back with `motivationLines`, because `stated()` cuts provenance and
//     drops a placeholder, so a line can be well formed and still not be read.
//
// ## What it will not do
//
// It writes no file. The draft is made by a person reading the printed
// candidates, and installing a line into profiles/<slug>/USER.md is the
// person's act (the Operator Profile is theirs). `--installed` only reads.
//
// ## The draft file's one hazard
//
// `parseOperatorProfile` folds an indented line into the bullet above it, and
// the draft format puts indented `source:` lines under each bullet. Pasting a
// bullet WITH its source lines would make the quoted sentences, with their
// employer names, part of the recorded motivation. The draft says to copy the
// one line, and `--installed` flags a recorded line that carries `source:` or
// ` :: `.

import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { classifyRole, type RoleFamilyId } from "./role-families.js";
import { familyNamed, motivationLines } from "./letter-facts.js";
import { restatesLine } from "./land/document-quality.js";
import { describeTell, findBlockingTells } from "./ai-tells.js";
import { employerForms } from "./stage-exemplars.js";

/** The families letters are drafted for: the four fields Danny's apply policy chooses (onlyFamilies). */
export const DRAFT_FAMILIES: readonly RoleFamilyId[] = ["software", "data", "finance", "insurance"];

/**
 * How much of a source sentence's content words a draft sentence must keep:
 * the share of the SOURCE's stems found in the line, 0.6 as `wantsToLearn`
 * uses. A line that keeps less has been cut into a broader claim than the
 * source made, not just had its employer taken out. A floor, not a proof: the
 * shipped lines keep 0.64 to 0.85.
 */
export const RETAIN_SHARE = 0.6;

/** What a letter file holds, as far as this reads it. */
export interface SentLetter {
  company: string;
  job_title: string;
  date: string;
  paragraphs: string[];
}

export interface DraftLine {
  family: RoleFamilyId;
  line: string;
  sources: Array<{ file: string; sentence: string }>;
}

// ---------------------------------------------------------------------------
// Reading letters
// ---------------------------------------------------------------------------

/** A letter file's content, or null when it is not one: unparseable, or without company, title, date and paragraphs. */
export function readLetter(raw: string): SentLetter | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { company, job_title: title, date, paragraphs } = data as Record<string, unknown>;
  if (typeof company !== "string" || typeof title !== "string" || typeof date !== "string") return null;
  if (!Array.isArray(paragraphs) || paragraphs.length === 0 || !paragraphs.every((p) => typeof p === "string")) return null;
  return { company, job_title: title, date, paragraphs: paragraphs as string[] };
}

const LETTER_FILE = /^Sam-Example-Cover-Letter-.*\.json$/i;

/**
 * Every sent letter under `dir`, keyed `<folder>/<file>`. A file named like a
 * letter that is not one is pushed onto `skipped` and left out, because a
 * silent skip is a draft made from fewer letters than anybody thinks.
 */
export async function collectLetters(dir: string, skipped: string[] = []): Promise<Map<string, SentLetter>> {
  const out = new Map<string, SentLetter>();
  const folders = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const folder of folders) {
    for (const name of (await readdir(join(dir, folder))).sort()) {
      if (!LETTER_FILE.test(name)) continue;
      const key = `${folder}/${name}`;
      const letter = readLetter(await readFile(join(dir, folder, name), "utf8"));
      if (letter === null) skipped.push(key);
      else out.set(key, letter);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Finding the sentences that give a reason
// ---------------------------------------------------------------------------

/** Sentences of a paragraph or a line. Every sentence a person sends opens on a capital. */
export function draftSentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z[])/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * The forms a sentence takes when it says why the person wants something. A
 * fixed list, taken from the forms in the October letters he sent:
 * "is the kind of start I want", "is the training I am looking for", "I would
 * like to learn", "draws me", "appeals to me", "is the reason I am applying".
 *
 * "I would be glad to talk about the role" and "I would welcome a
 * conversation" are the close, and say nothing of the sort.
 */
const REASON =
  /\bI(?:'d|\s+would)\s+(?:most\s+|really\s+|much\s+)?(?:like|rather)\b|\bI\s+(?:want|wanted|am\s+looking\s+(?:for|to)|am\s+keen\s+to|am\s+eager\s+to|hope\s+to)\b|\b(?:draws?|drew|appeals?\s+to|attracts?|attracted|interests?)\s+me\b|\b(?:the\s+reason|why)\s+I\s+(?:am\s+)?appl(?:y|ying|ied)\b/i;

/** The sentences of a letter's paragraphs that give a reason, in the order written. */
export function reasonSentences(paragraphs: string[]): string[] {
  return paragraphs.flatMap((p) => draftSentences(p)).filter((s) => REASON.test(s));
}

// ---------------------------------------------------------------------------
// Checking a draft line
// ---------------------------------------------------------------------------

const NUMBER_WORD =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen)s?\b/i;

/**
 * Words a line may change from its source without saying anything else: the
 * verb agreeing when a noun loses its number ("Three placements ... is" becomes
 * "Placements ... are"), and `its` becoming `their` when its noun does. Each
 * is read as the source word it agrees with, so it is a match and not an
 * addition. Nothing that can carry a reason is here, and "not" is not.
 */
const AGREES_WITH: Readonly<Record<string, string>> = { are: "is", were: "was", their: "its" };

function agreed(word: string): string {
  return AGREES_WITH[word] ?? word;
}

/**
 * Words a line may not take out of its source. Taking out a "not" turns a
 * refusal into a wish, and taking out "rather than", "instead of" or "but" turns
 * a preference between two things into a love of one; "more", "only" and "least"
 * set how much of something is wanted. Whole words, and any word ending in n't.
 */
const NEGATOR = /^(?:not|never|no|nor|none|neither|nothing|nobody|nowhere|without|cannot|hardly|rarely|seldom)$|n't$/;
const CONTRAST = new Set([
  "rather", "than", "instead", "but", "unlike", "except", "although", "though", "whereas", "however", "despite", "versus",
  "more", "most", "less", "least", "fewer", "only", "just",
]);

function mustStay(word: string): boolean {
  return NEGATOR.test(word) || CONTRAST.has(word);
}

function wordsOf(text: string): string[] {
  return (text.toLowerCase().replace(/[‘’]/g, "'").match(/[a-z][a-z'-]*/g) ?? []).map((w) => w.replace(/^['-]+|['-]+$/g, ""));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namesEmployer(line: string, company: string): boolean {
  return employerForms(company).some((form) =>
    new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(form).replace(/\s+/g, "\\s+")}(?![A-Za-z0-9])`, "i").test(line),
  );
}

/**
 * The words of `source` that `line` leaves out, when `line` is `source` with
 * words taken out and nothing else: every word of the line found in the source,
 * in the same order. Null when it is not (a new word, or the same words in
 * another order), because a source's words in a new order are not its sentence.
 */
function deletedFrom(line: string[], source: string[]): string[] | null {
  const left: string[] = [];
  let at = 0;
  for (const word of line) {
    let found = -1;
    for (let i = at; i < source.length; i += 1) {
      if (agreed(source[i] ?? "") === agreed(word)) {
        found = i;
        break;
      }
    }
    if (found === -1) return null;
    left.push(...source.slice(at, found));
    at = found + 1;
  }
  left.push(...source.slice(at));
  return left;
}

/**
 * What is wrong with a draft, one problem for each line that has any. Every
 * check is a presence: a line with no source, no sentence or no content word
 * fails rather than passes by having nothing to compare.
 */
export function checkDraft(lines: DraftLine[], employers: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const d of lines) {
    const faults: string[] = [];
    if (!DRAFT_FAMILIES.includes(d.family)) faults.push(`${d.family} is not a family letters are drafted for (${DRAFT_FAMILIES.join(", ")})`);
    if (d.sources.length === 0) faults.push("it quotes no source sentence");

    const named = [...new Set(d.sources.map((s) => employers.get(s.file)).filter((c): c is string => c !== undefined))].filter((c) => namesEmployer(d.line, c));
    if (named.length > 0) faults.push(`it names ${named.join(", ")}, an employer of its sources`);

    if (/\d/.test(d.line) || NUMBER_WORD.test(d.line)) faults.push("it states a figure");

    const sentences = draftSentences(d.line);
    if (sentences.length < 1 || sentences.length > 2) faults.push(`it is ${String(sentences.length)} sentences, not one or two`);

    const notDeletions: string[] = [];
    for (const sentence of sentences) {
      const words = wordsOf(sentence);
      const cuts = d.sources.flatMap((s) => {
        const left = deletedFrom(words, wordsOf(s.sentence));
        return left === null ? [] : [{ source: s.sentence, left }];
      });
      if (cuts.length === 0) {
        notDeletions.push(sentence);
        continue;
      }
      if (cuts.some((c) => !c.left.some(mustStay) && restatesLine(sentence, [c.source], RETAIN_SHARE))) continue;
      const first = cuts[0];
      const lost = [...new Set((first?.left ?? []).filter(mustStay))];
      faults.push(
        lost.length > 0
          ? `it takes out "${lost.join(", ")}", which its source needs to say what it says`
          : `it keeps under ${String(Math.round(RETAIN_SHARE * 100))}% of the words that matter in its source, so it is a broader claim than the source makes`,
      );
    }
    if (notDeletions.length > 0) {
      faults.push(`${String(notDeletions.length)} of its ${String(sentences.length)} sentence(s) is not one source sentence with words taken out (a new word, or the words in another order)`);
    }

    if (faults.length > 0) problems.push(`${d.family}: ${faults.join("; ")}`);
  }
  return problems;
}

/**
 * Whether each quoted source is a sentence of the letter it names, word for
 * word, and one that gives a reason, in a letter for a role of the line's own
 * family. A source in a file that was not read, or in one nobody sent, fails
 * too: a check that could not find the letter is not a check that passed.
 *
 * The family is `classifyRole` of the letter's title and company, and a title
 * it places in none is no family. A reason given for a warehouse or a broker's
 * customer role is a reason for that role: restated for software or finance
 * roles it claims a wish the letter never stated for them. A letter the classifier
 * places in no family is evidence for none; if it misplaces a title, the fix is
 * in role-families.ts, not an exception made in a draft.
 */
export function verifySources(lines: DraftLine[], letters: ReadonlyMap<string, SentLetter>): string[] {
  const problems: string[] = [];
  const squash = (s: string): string => s.replace(/\s+/g, " ").trim();
  for (const d of lines) {
    for (const source of d.sources) {
      const letter = letters.get(source.file);
      if (letter === undefined) {
        problems.push(`${d.family}: ${source.file} is not a letter that was read`);
        continue;
      }
      const placed = classifyRole(letter.job_title, letter.company).family?.id;
      if (placed !== d.family) {
        problems.push(`${d.family}: ${source.file} is a letter for a ${placed ?? "no-family"} role (${letter.job_title}), so its reason is not evidence for ${d.family} roles`);
        continue;
      }
      const reasons = reasonSentences(letter.paragraphs).map(squash);
      if (reasons.includes(squash(source.sentence))) continue;
      const exists = letter.paragraphs.flatMap((p) => draftSentences(p)).map(squash).includes(squash(source.sentence));
      problems.push(
        exists
          ? `${d.family}: the sentence quoted from ${source.file} gives no reason`
          : `${d.family}: the sentence quoted from ${source.file} is not a sentence of that letter, word for word`,
      );
    }
  }
  return problems;
}

/**
 * A line a letter writer will restate, so the door must not refuse it: the
 * strong tells (stated excitement, "delve", "proven track record") are refused
 * in a letter, and a motivation carrying one would be refused in every letter
 * that restated it.
 */
export function tellProblems(lines: DraftLine[]): string[] {
  return lines.flatMap((d) => findBlockingTells(d.line).map((t) => `${d.family}: ${describeTell(t)}`));
}

/** Each line, written as an Operator Profile bullet, and what `motivationLines` reads back when it is not the line. */
export function roundTrip(lines: DraftLine[]): string[] {
  const problems: string[] = [];
  for (const d of lines) {
    const read = motivationLines(`## Operator Profile\n\n- Motivation, for ${d.family} roles: ${d.line}\n`).get(d.family);
    if (read === undefined) problems.push(`${d.family}: the recorded line is not read at all (a provenance word at its start, or a placeholder)`);
    else if (read.replace(/\s+/g, " ") !== d.line.replace(/\s+/g, " ")) problems.push(`${d.family}: the recorded line reads back as something else: ${read}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The draft file
// ---------------------------------------------------------------------------

const BULLET = /^-\s+Motivation,?\s+for\s+(.+?)\s+roles?\s*:\s*(.*\S)\s*$/i;
const SOURCE = /^\s+source:\s*(.+?)\s+::\s+(.*\S)\s*$/;

/**
 * The lines a draft file holds: each `- Motivation, for <family> roles: <line>`
 * bullet and the indented `source: <file> :: "<sentence>"` lines under it.
 * A bullet whose family names none is not read (the CLI counts the bullets so
 * that is not silent).
 */
export function parseDraft(markdown: string): DraftLine[] {
  const out: DraftLine[] = [];
  let current: DraftLine | null = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const bullet = BULLET.exec(raw);
    if (bullet !== null) {
      const family = familyNamed(bullet[1] ?? "");
      current = family === null ? null : { family, line: (bullet[2] ?? "").trim(), sources: [] };
      if (current !== null) out.push(current);
      continue;
    }
    const source = SOURCE.exec(raw);
    if (source !== null && current !== null) {
      current.sources.push({ file: (source[1] ?? "").trim(), sentence: (source[2] ?? "").trim().replace(/^"(.*)"$/, "$1") });
      continue;
    }
    if (raw.trim() === "" || /^\s+\S/.test(raw)) continue;
    current = null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------

function valueOf(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

function squashLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

async function listCandidates(from: string, since: string | undefined): Promise<void> {
  const skipped: string[] = [];
  const letters = await collectLetters(from, skipped);
  const floor = since === undefined ? Number.NEGATIVE_INFINITY : Date.parse(since);
  if (since !== undefined && Number.isNaN(floor)) {
    console.error(`motivation-draft: --since "${since}" is not a date (use 2026-10-01)`);
    process.exit(2);
  }
  console.log(`motivation-draft: ${String(letters.size)} sent letter(s) read from ${from}; ${String(skipped.length)} skipped${skipped.length > 0 ? `: ${skipped.join(", ")}` : ""}`);
  if (letters.size === 0) {
    console.error(`motivation-draft: no sent letter (Sam-Example-Cover-Letter-*.json in a folder) under ${from}. A listing of nothing reads as a person with no reasons, so this fails.`);
    process.exit(1);
  }

  const byFamily = new Map<string, Array<{ file: string; letter: SentLetter; reasons: string[] }>>();
  let undated = 0;
  let outside = 0;
  let withoutReason = 0;
  for (const [file, letter] of letters) {
    const when = Date.parse(letter.date);
    if (Number.isNaN(when)) undated += 1;
    else if (when < floor) {
      outside += 1;
      continue;
    }
    const reasons = reasonSentences(letter.paragraphs);
    if (reasons.length === 0) {
      withoutReason += 1;
      continue;
    }
    const family = classifyRole(letter.job_title, letter.company).family?.id ?? "no family";
    byFamily.set(family, [...(byFamily.get(family) ?? []), { file, letter, reasons }]);
  }
  for (const family of [...DRAFT_FAMILIES, ...[...byFamily.keys()].filter((f) => !DRAFT_FAMILIES.includes(f as RoleFamilyId)).sort()]) {
    const entries = byFamily.get(family) ?? [];
    console.log(`\n== ${family}: ${String(entries.length)} letter(s) with a reason${DRAFT_FAMILIES.includes(family as RoleFamilyId) ? "" : " (not drafted for)"}`);
    for (const { file, letter, reasons } of entries) {
      console.log(`  ${file}  (${letter.job_title} | ${letter.company}, ${letter.date})`);
      for (const r of reasons) console.log(`      ${r}`);
    }
  }
  console.log(
    `\nmotivation-draft: ${String(withoutReason)} letter(s) give no reason; ${String(outside)} before --since; ${String(undated)} with a date that could not be read (kept). ` +
      '"no family" is a title the classifier places in none; a letter there is a source for no line (--check refuses it).',
  );
}

async function checkFile(draftPath: string, from: string): Promise<void> {
  const markdown = await readFile(draftPath, "utf8");
  const lines = parseDraft(markdown);
  const bullets = markdown.split(/\r?\n/).filter((l) => /^-\s+Motivation\b/i.test(l)).length;
  const skipped: string[] = [];
  const letters = await collectLetters(from, skipped);
  const employers = new Map([...letters].map(([file, l]) => [file, l.company] as const));
  console.log(`motivation-draft --check: ${String(lines.length)} line(s) in ${draftPath}; ${String(letters.size)} letter(s) read from ${from}; ${String(skipped.length)} skipped`);

  const problems: string[] = [];
  if (lines.length === 0) problems.push("the draft holds no motivation line: a check with nothing to check passes everything, so this fails");
  if (bullets !== lines.length) problems.push(`${String(bullets - lines.length)} bullet(s) begin "- Motivation" and name no family, so they were not read`);
  problems.push(...checkDraft(lines, employers), ...verifySources(lines, letters), ...roundTrip(lines), ...tellProblems(lines));
  for (const d of lines) {
    console.log(`  ${d.family}: ${d.line}`);
    for (const s of d.sources) console.log(`      from ${s.file}`);
  }
  for (const p of problems) console.log(`  FAIL  ${p}`);
  console.log(`motivation-draft --check: ${problems.length === 0 ? "passed" : `${String(problems.length)} problem(s)`}`);
  if (problems.length > 0) process.exit(1);
}

async function printInstalled(): Promise<void> {
  let profile: Awaited<ReturnType<typeof loadProfile>>;
  try {
    profile = await loadProfile();
  } catch (err: unknown) {
    console.error(`motivation-draft --installed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  let sot: string;
  try {
    sot = await readFile(profile.sotPath, "utf8");
  } catch (err: unknown) {
    console.error(`motivation-draft --installed: cannot read ${profile.sotPath}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const lines = motivationLines(sot);
  console.log(`motivation-draft --installed [${profile.slug}]: ${profile.sotPath}`);
  for (const family of DRAFT_FAMILIES) {
    const line = lines.get(family);
    console.log(`  ${family}: ${line === undefined ? "none recorded, so a letter gives no reason for these roles" : squashLine(line)}`);
    if (line !== undefined && /\bsource:| :: /.test(line)) console.log("      WARNING: this line carries a draft's source text. Take it out of USER.md.");
  }
  for (const [family, line] of lines) {
    if (!DRAFT_FAMILIES.includes(family)) console.log(`  ${family}: ${squashLine(line)}`);
  }
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  if (args.includes("--installed")) {
    await printInstalled();
    return;
  }
  const from = valueOf(args, "--from");
  if (from === undefined) {
    console.error('usage: npx tsx src/motivation-draft.ts --from "<Applications dir>" [--since 2026-10-01]');
    console.error('       npx tsx src/motivation-draft.ts --check <draft.md> --from "<Applications dir>"');
    console.error("       npx tsx src/motivation-draft.ts --installed --profile <slug>");
    process.exit(2);
  }
  const draft = valueOf(args, "--check");
  if (draft !== undefined) await checkFile(resolve(draft), resolve(from));
  else await listCandidates(resolve(from), valueOf(args, "--since"));
}

// Only when run as a CLI, so the functions above can be imported by tests.
if (/[\\/]motivation-draft\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("motivation-draft failed:", err);
    process.exit(1);
  });
}

