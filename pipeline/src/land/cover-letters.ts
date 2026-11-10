// The door every generated cover letter comes through.
//
// `write-cover-letters.ts` with its `main()` taken off, for the reason
// `land/evaluations.ts` records. The CLI still exists and is still what the
// skill and the MCP route use; it calls this.
//
// One thing changed in the move, and it is a correction rather than a
// relaxation. `written_by` was stamped as the constant `"skill"` on every letter
// that came through here, with a comment explaining that it records the door
// rather than the author. That was true while the skill was the only writer. It
// stopped being true the moment a provider or the local router could write one,
// and a field that says `skill` about a letter a small model assembled is
// exactly the silent mixing CLAUDE.md forbids for `scored_by` — "a 68 from the
// skill is a judgement... a 68 from score.ts is a calibrated guess. They share a
// scale and are not the same measurement."
//
// So it is taken from the batch when the caller names an instrument, and
// defaults to `skill` when it does not — the same arrangement `scored_by`
// already has, for the same reason, with the same limit: it records what the
// caller said it was, and nothing here can check that a person did not hand-write
// the JSON. It is still the strongest claim available from where it is stamped.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Profile } from "../profile.js";
import { isStudentOnly } from "../restricted.js";
import { CONFIG } from "../config.js";
import { loadBlocks } from "../sot.js";
import { digestBlocks, hashesForCitations } from "../sot-digest.js";
import { DEFAULT_LETTER_TEMPLATE, LETTER_TEMPLATES } from "../latex.js";
import { coerceRecord, generatedHistoryOf, paragraphsDigest, WRITTEN_BY_SKILL, type CoverLetterRecord } from "../cover-letter.js";
import { describeTell, findBlockingTells } from "../ai-tells.js";
import { LETTER_SHAPES, shapeIds, slotCount } from "../letter-shapes.js";
import type { JobOpportunity } from "../types.js";
import { BatchRefused } from "./evaluations.js";
import { describeAdvice, letterAdvice } from "../quality-advice.js";
import { documentContext, leftOffProblem, letterClaimRecord, letterDocumentProblems } from "./document-quality.js";
import { loadProfileIndex } from "../scoring/profile-index.js";
import { figureKeys, letterNumberProblems, letterRecord, researchLinkProblems } from "./letter-numbers.js";
import { normaliseForMatch } from "../research/verify.js";
import { STOP_WORDS } from "../scoring/lexicon.js";
import { loadResearchNotes, syncRootOf } from "./research-notes.js";

function refuse(message: string): never {
  throw new BatchRefused(message);
}

/**
 * Words of five letters or more that carry no claim, beside the lexicon's own
 * list (which is mostly shorter): connectives and verbs any sentence may use.
 */
const ANCHOR_STOP_WORDS = new Set(
  (
    "about above after again against along among around because before behind being below between beyond could " +
    "doing during either every first found great having later might never often other place right shall since " +
    "still their there these thing those three through under until using where which while whole whose within " +
    "without would years"
  ).split(" "),
);

/** The words of a text as it is compared: typography-free, lower-cased, letters and digits only. */
function comparable(text: string): string[] {
  return normaliseForMatch(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
}

/**
 * The words of a fact's quote that can show a paragraph is about it: five
 * letters or more, not a stop word, not a word USER.md or the advertised title
 * already uses (those are everywhere in a letter and show nothing). Each once,
 * in the quote's order.
 */
export function distinctiveQuoteWords(quote: string, sot: string, adTitle: string): string[] {
  const known = new Set([...comparable(sot), ...comparable(adTitle)]);
  const out: string[] = [];
  for (const word of comparable(quote)) {
    if (word.length < 5 || !/^\p{L}+$/u.test(word)) continue;
    if (STOP_WORDS.has(word) || ANCHOR_STOP_WORDS.has(word) || known.has(word) || out.includes(word)) continue;
    out.push(word);
  }
  return out;
}

/** How many distinctive words of the quote a close must repeat to be about it. */
export const ANCHOR_WORDS_NEEDED = 2;

/**
 * Whether the last paragraph is about the fact it says it closes on.
 *
 * At least two distinctive words of the quote (see `distinctiveQuoteWords`)
 * appear in it as whole words. A mechanical check on a record's honesty and
 * nothing more: it cannot tell that the sentence says what the quote says, only
 * that the close is not a plain one under a fact id it never uses. The writer is
 * shown each fact's anchor words, so that it passes honestly.
 */
export function closeAnchored(lastParagraph: string, fact: { quote: string }, sot: string, adTitle: string): boolean {
  const used = new Set(comparable(lastParagraph));
  return distinctiveQuoteWords(fact.quote, sot, adTitle).filter((w) => used.has(w)).length >= ANCHOR_WORDS_NEEDED;
}

/**
 * Why a close is not anchored on the fact it names, written to be followed, or
 * null when it is anchored.
 *
 * Two different faults, with two different ways out. A fact whose quote has
 * fewer than `ANCHOR_WORDS_NEEDED` anchor words can never anchor a close
 * however the last paragraph is written (USER.md uses most of the words a quote
 * is made of), so asking for "its own words" is asking for the impossible and
 * the writer would spend every retry on it. That case says so and offers the
 * two ways out: another cited fact that can, or no close fact. When the quote
 * has the words and the paragraph does not use them, it says which to use.
 */
export function anchorProblem(factId: string, quote: string, lastParagraph: string, sot: string, adTitle: string): string | null {
  const words = distinctiveQuoteWords(quote, sot, adTitle);
  const needed = String(ANCHOR_WORDS_NEEDED);
  if (words.length < ANCHOR_WORDS_NEEDED) {
    return (
      `close fact ${factId} cannot anchor a close: its quote has ${words.length === 0 ? "no distinctive word" : `only ${String(words.length)} distinctive word (${words.join(", ")})`} ` +
      `that USER.md and the ad's title do not already use, and a close needs ${needed}. Close on another cited fact that has ${needed} or more, ` +
      "or set close_fact_id to null and close on the part of the role's work the evidence connects to, in the ad's words"
    );
  }
  if (closeAnchored(lastParagraph, { quote }, sot, adTitle)) return null;
  return (
    `close fact ${factId} is not anchored: the last paragraph repeats fewer than ${needed} of the words that anchor its quote (${words.join(", ")}). ` +
    `Use at least ${needed} of those words in the closing sentences about it, or set close_fact_id to null`
  );
}

/** Whether `token` stands alone in `text`: not part of a longer word, number or identifier. Case matters. */
function standsAlone(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "u").test(text);
}

/**
 * A fact id typed into a paragraph: "(F2)", "F2." or "[F1]".
 *
 * Ids are citations. They belong in `fact_ids` and `close_fact_id`, and the
 * employer reads the paragraphs. Five letters went out on 29 September 2026
 * with block ids in the prose after the writer was told to cite blocks and was
 * given a field for them, and `CITATION_LEAK` (document-quality.ts) refuses a
 * `block:` id only; the new fact ids are a second scheme with no such guard.
 *
 * It refuses a standalone token equal to one of the letter's own fact ids, and
 * nothing else, so a letter that cites no facts is unchanged. A token that
 * USER.md also holds as a standalone token is his own word (a real "F1 score")
 * and is exempt: the cost is that a leak of that id passes, and it can only be
 * the id the record already uses. Returns one problem per id per paragraph.
 */
export function factIdLeaks(paragraphs: readonly string[], factIds: readonly string[], sot: string): string[] {
  const out: string[] = [];
  for (const id of [...new Set(factIds)]) {
    if (id === "" || standsAlone(sot, id)) continue;
    paragraphs.forEach((paragraph, i) => {
      if (standsAlone(paragraph, id)) {
        out.push(
          `paragraph ${String(i + 1)} contains "${id}", the id of an employer fact. Ids are citations and go in fact_ids, never in a paragraph`,
        );
      }
    });
  }
  return out;
}

/**
 * What is wrong with the fact a letter says its close rests on. Empty means
 * nothing, including a letter that names none.
 *
 * A close fact must be research that exists: the letter carries a digest, the
 * notes on file say the employer was researched, and the fact is one the letter
 * cites. Then it must be anchored in the last paragraph. `linkBroken` is
 * `researchLinkProblems` having found something, in which case the facts the
 * letter carries are not trusted and the anchoring is not judged on top.
 */
async function closeFactProblems(
  record: CoverLetterRecord,
  linkBroken: boolean,
  syncRoot: string,
  sot: string,
  adTitle: string,
): Promise<string[]> {
  const id = record.close_fact_id;
  if (id === undefined || id === null) return [];
  if (record.research_digest === undefined) {
    return [`names close fact ${id} and carries no research_digest: there is no research for it to rest on`];
  }
  const notes = await loadResearchNotes(syncRoot, record.id);
  // No notes on file is `researchLinkProblems`' to report.
  if (notes === null) return [];
  if (!notes.researchable) {
    return [`names close fact ${id}, and the research notes say this employer was not researched: there is no research to close on`];
  }
  if (linkBroken) return [];
  const fact = (record.employer_facts ?? []).find((f) => f.id === id);
  if (fact === undefined) return [`close_fact_id ${id} is not one of the facts the letter cites (employer_facts)`];
  const last = record.paragraphs[record.paragraphs.length - 1] ?? "";
  const problem = anchorProblem(id, fact.quote, last, sot, adTitle);
  return problem === null ? [] : [problem];
}

/**
 * The `generated_history` a letter lands with: the history of the letter on
 * disk at `path` (with `carried`, a carried letter's own, first), then the
 * digest of that letter's paragraphs when the new ones differ from them. Each
 * digest once, oldest first. A letter on disk that cannot be read has no
 * paragraphs to record; that only ever leaves an edit of it reading as his.
 */
async function historyAfter(path: string, paragraphs: readonly string[], carried: readonly string[]): Promise<string[]> {
  const out = [...carried];
  try {
    const previous: unknown = JSON.parse(await readFile(path, "utf8"));
    out.push(...generatedHistoryOf(previous));
    const before = typeof previous === "object" && previous !== null ? (previous as { paragraphs?: unknown }).paragraphs : undefined;
    if (Array.isArray(before) && paragraphsDigest(before) !== paragraphsDigest(paragraphs)) out.push(paragraphsDigest(before));
  } catch {
    // No letter on disk: nothing was replaced.
  }
  return [...new Set(out)];
}

export interface LandLettersResult {
  written: number;
  lines: string[];
}

/**
 * Shape-check one record without touching the disk.
 *
 * Exported for the same reason `inspectBatch` is: a caller assembling records
 * itself can find the bad one and drop it rather than losing the batch. Every
 * check runs again in `landCoverLetters`.
 */
export function checkRecord(entry: unknown, i: number): CoverLetterRecord {
  const record = coerceRecord(entry);
  if (record === null) {
    refuse(
      `entry ${i} is not a valid cover letter — needs id, sender { name, contact }, ` +
        "paragraphs[] and source_of_truth_blocks[], and, if present, employer_facts[] of { id, quote, url }",
    );
  }
  if (record.paragraphs.filter((p) => p.trim() !== "").length === 0) {
    refuse(`${record.id}: has no body paragraphs`);
  }
  if (record.source_of_truth_blocks.length === 0) {
    refuse(`${record.id}: source_of_truth_blocks must be non-empty — guardrail 3`);
  }
  // House style, enforced where model-written prose lands. This is the only gate
  // on the way in, so it is the only place the rule can bite. Soft tells are
  // deliberately not checked: `structure-em-dash-aside` fires on any spaced em
  // dash, which the deterministic scorer's own pitches contain structurally, and
  // a gate a legitimate artefact cannot pass is a gate somebody removes.
  const prose = [record.greeting, ...record.paragraphs, record.sign_off].join("\n\n");
  const tells = findBlockingTells(prose);
  if (tells.length > 0) {
    refuse(
      `${record.id}: reads as model-written. Rewrite and re-land:\n` +
        tells.map((tell) => `    - ${describeTell(tell)}`).join("\n"),
    );
  }
  if (record.shape === undefined || record.shape.trim() === "") {
    refuse(
      `${record.id}: no "shape" recorded. Say which argument the letter makes: ` +
        `${shapeIds().join(", ")}. See pipeline/src/letter-shapes.ts.`,
    );
  }
  const slots = slotCount(record.shape);
  if (slots === null) {
    refuse(`${record.id}: unknown shape "${record.shape}". Available: ${shapeIds().join(", ")}`);
  }
  // A count check, and only a count check. Nothing mechanical can tell whether a
  // paragraph argues what its slot says, and claiming otherwise would be worse
  // than not checking.
  if (record.paragraphs.length !== slots) {
    const former = LETTER_SHAPES[record.shape]?.formerSlotCount === record.paragraphs.length;
    refuse(
      `${record.id}: shape "${record.shape}" has ${slots} slots but the letter has ` +
        `${record.paragraphs.length} paragraph(s). ` +
        (former
          ? `That was this shape's count until 16 October 2026; write it again to ${slots}.`
          : "Either write the missing paragraph or record the shape the letter was actually written to."),
    );
  }
  if (record.template !== "" && !(record.template in LETTER_TEMPLATES)) {
    refuse(
      `${record.id}: unknown template "${record.template}". ` +
        `Available: ${Object.keys(LETTER_TEMPLATES).join(", ")}`,
    );
  }
  return record;
}

export interface LandLettersOptions {
  /**
   * The letter was carried to a repost of the ad it was written for, not
   * written now. Every check below still runs -- a carried letter that today's
   * rules refuse is refused -- and only the stamping changes: the letter keeps
   * its own `generated_at` and `sot_block_hashes`. Stamping today's digests
   * onto prose nobody re-read against today's USER.md is the claim CLAUDE.md
   * says nothing may make. A carried record must name what it was carried from.
   */
  carried?: boolean;
}

export async function landCoverLetters(
  profile: Profile,
  parsed: unknown[],
  options: LandLettersOptions = {},
): Promise<LandLettersResult> {
  const records = parsed.map(checkRecord);
  if (options.carried === true) {
    for (const r of records) {
      if (r.carried_from === undefined) refuse(`${r.id}: a carried letter must say what it was carried from`);
    }
  }

  // Faults that are false or damaging rather than merely stylistic: a degree
  // written as still under way, the most recent paid role left out, the
  // pipeline's own vocabulary. Refused at the door for every instrument, for
  // the reason the tells are. See land/document-quality.ts.
  {
    const sot = await readFile(profile.sotPath, "utf8");
    const index = await loadProfileIndex(profile.sotPath);
    const ctx = documentContext(sot, index.blocks);
    // The ad's own words may be repeated, so the checks are told the title. A
    // generated letter does not carry it (it is copied from the evaluation
    // below), and until 4 October 2026 this read the letter's empty fields:
    // BOQ's "Data Analyst - 12-month Contract" letter was refused for
    // "states an amount of experience the record never does: 12-month".
    const faults: string[] = [];
    // One reading of the record's figures for the whole batch (land/letter-numbers.ts).
    const record = letterRecord(sot, index.blocks);
    for (const r of records) {
      let quoted = `${r.job_title ?? ""} ${r.company ?? ""}`;
      let missing: string[] = [];
      // Guardrail 5 reads the title and employer the letter will land with,
      // which are the evaluation's, so this door and validate agree.
      let title = r.job_title ?? "";
      let employer = r.company ?? "";
      try {
        const job = JSON.parse(await readFile(join(profile.jobsDir, `${r.id}.json`), "utf8")) as JobOpportunity;
        if ((r.job_title ?? "") === "") quoted = `${job.job_title ?? ""} ${job.company ?? ""}`;
        missing = job.ad_keywords_missing ?? [];
        title = job.job_title ?? "";
        employer = job.company ?? "";
      } catch {
        // No evaluation: refused below for that, by name.
      }
      // The facts are trusted only once they are shown to be the notes' own.
      const link = await researchLinkProblems(r, syncRootOf(profile));
      for (const p of link) faults.push(`    - ${r.id}: ${p}`);
      for (const p of await closeFactProblems(r, link.length > 0, syncRootOf(profile), sot, title)) faults.push(`    - ${r.id}: ${p}`);
      // A fact id is a citation and never prose (fact_ids, close_fact_id).
      for (const p of factIdLeaks(r.paragraphs, (r.employer_facts ?? []).map((f) => f.id), sot)) faults.push(`    - ${r.id}: ${p}`);
      // Every figure, the greeting's and the sign-off's too, is the record's or
      // the title's; a sentence naming the employer carries only the title's.
      // A cited fact supplies none (final review B, round 3).
      const framing = { greeting: r.greeting, signOff: r.sign_off };
      // A length of time the cited blocks' dates license states its count too.
      const claims = letterClaimRecord(index.blocks, { cited: r.source_of_truth_blocks, now: ctx.now });
      for (const p of letterNumberProblems(r.paragraphs, { record, title: figureKeys(title), employer, claims }, framing)) {
        faults.push(`    - ${r.id}: guardrail 5, ${p}`);
      }
      // The resume the letter goes with, for the recital check. A role sent
      // with an attached variant has none here, and that check then says nothing.
      let resume: string | undefined;
      try {
        resume = await readFile(join(profile.resumesDir, `${r.id}.txt`), "utf8");
      } catch {
        resume = undefined;
      }
      // The greeting and the sign-off print on the letter too: a slot, a
      // duration, a team or a level in either is refused as in a paragraph.
      // A duration no longer than a cited block's dates stands (round 4, the B3 ruling).
      for (const p of letterDocumentProblems(r.paragraphs, ctx, quoted, { resume, missing, title, employer, framing, cited: r.source_of_truth_blocks })) {
        faults.push(`    - ${r.id}: ${p}`);
      }
      // The leave-off list (16 October 2026): cited, or named in the prose.
      const cited = r.source_of_truth_blocks.filter((id) => index.leaveOff.has(id));
      if (cited.length > 0) {
        faults.push(`    - ${r.id}: cites ${cited.join(", ")}, which USER.md's "Leave off resumes and letters" line keeps off every document`);
      }
      const named = leftOffProblem(r.paragraphs.join("\n\n"), ctx);
      if (named !== null) faults.push(`    - ${r.id}: ${named}`);
    }
    if (faults.length > 0) refuse(`letter quality — none of these may be sent:\n${faults.join("\n")}`);
  }

  await mkdir(profile.coverLettersDir, { recursive: true });

  // Read once: the digests describe USER.md as it is at the moment the letter
  // lands, so a later edit to a cited block becomes detectable.
  const currentDigests = digestBlocks(await loadBlocks(profile.sotPath));

  const lines: string[] = [];
  for (const record of records) {
    // The evaluation is the authority on the role's own facts, and on whether the
    // role earned a letter at all.
    let job: JobOpportunity;
    try {
      job = JSON.parse(
        await readFile(join(profile.jobsDir, `${record.id}.json`), "utf8"),
      ) as JobOpportunity;
    } catch {
      refuse(`${record.id}: no evaluation at sync/${profile.slug}/jobs/${record.id}.json`);
    }

    if (job.fitness_score < CONFIG.coverLetterThreshold) {
      refuse(
        `${record.id}: scored ${job.fitness_score} (< ${CONFIG.coverLetterThreshold}) and must ` +
          "not have a generated cover letter",
      );
    }

    // A role reserved for a group this candidate is not part of. Refused rather
    // than warned: a letter for one of these is a well-argued case for a
    // candidate who does not meet the single non-negotiable condition, and the
    // score says nothing about it because the experience genuinely does match.
    if (job.restricted) {
      refuse(
        `${record.id}: this role is ${
          isStudentOnly(job.restricted)
            ? "for current students only, and USER.md records a finished degree,"
            : "reserved"
        } and must not have a generated cover letter.\n` +
          `    The ad says: "${job.restricted.evidence}"\n` +
          `    (matched rule: ${job.restricted.rule})\n` +
          `    If that sentence does not actually restrict who may apply, the detector in\n` +
          `    pipeline/src/restricted.ts is wrong and should be corrected there — not\n` +
          `    worked around by writing the file by hand.`,
      );
    }

    // The generated paragraphs this letter replaces, kept as digests (final
    // review B, round 4, R3-6): an edit the dashboard saved over an earlier
    // letter holds that letter's paragraphs, and it is his only when they are
    // none of these. Read from the letter on disk, never from the batch: a
    // batch naming a digest of his own paragraphs would make his edit read as
    // not his. A carried letter brings the history it was carried with, which
    // carry-reposts.ts read from the old ad's letter on disk.
    const history = await historyAfter(
      join(profile.coverLettersDir, `${record.id}.json`),
      record.paragraphs,
      options.carried === true ? (record.generated_history ?? []) : [],
    );
    const landed: CoverLetterRecord = { ...record };
    delete landed.generated_history;
    const written: CoverLetterRecord = {
      ...landed,
      ...(history.length === 0 ? {} : { generated_history: history }),
      job_title: job.job_title,
      company: job.company,
      generated_at:
        options.carried === true && record.generated_at !== "" ? record.generated_at : new Date().toISOString(),
      template: record.template === "" ? DEFAULT_LETTER_TEMPLATE : record.template,
      written_by:
        typeof record.written_by === "string" && record.written_by.trim() !== ""
          ? record.written_by
          : WRITTEN_BY_SKILL,
      sot_block_hashes:
        options.carried === true
          ? record.sot_block_hashes
          : hashesForCitations(record.source_of_truth_blocks, currentDigests),
    };

    await writeFile(
      join(profile.coverLettersDir, `${record.id}.json`),
      JSON.stringify(written, null, 2) + "\n",
      "utf8",
    );
    lines.push(`wrote ${record.id} (${job.fitness_score}) - ${written.company}`);
    // Advice, printed and never enforced: the refusals above are the door.
    for (const advice of letterAdvice({ greeting: written.greeting, paragraphs: written.paragraphs, company: written.company })) {
      lines.push(`  advice: ${describeAdvice(advice)}`);
    }
  }

  return { written: records.length, lines };
}
