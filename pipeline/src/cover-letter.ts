// Cover letter storage and the generated/edited merge.
//
// Two files, mirroring the jobs + status-overrides split the rest of the pipeline
// already uses:
//
//   sync/<slug>/cover-letters/<id>.json   generated. Cites Source of Truth blocks
//                                         and is subject to every CLAUDE.md
//                                         guardrail. Written by the pipeline.
//   sync/<slug>/cover-letter-edits.json   the operator's edits, keyed by job id.
//                                         Dashboard-owned. The pipeline reads it
//                                         and never writes it.
//
// Edits win at render. That is the whole point of the split: regenerating a letter
// must not silently discard what the operator typed, and editing a letter must not
// be mistaken for a change to the generated evidence trail.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { coerceBlockHashes } from "./sot-digest.js";
import type { LetterContent, LetterSender } from "./latex.js";

/** A generated cover letter, before any operator edit is applied. */
export interface CoverLetterRecord extends LetterContent {
  id: string;
  /** Guardrail 3: every block the letter draws on. */
  source_of_truth_blocks: string[];
  generated_at: string;
  /** Key into LETTER_TEMPLATES. */
  template: string;
  /**
   * Which instrument wrote the prose. The `scored_by` argument, applied to letters.
   *
   * CLAUDE.md says the two scoring implementations share a scale and are not the
   * same measurement, and that nothing may mix them silently. A letter is the
   * same situation with more at stake, because the letter is read by a person
   * rather than reduced to a number: prose written by the skill against the ad
   * and prose assembled by code are different artefacts, and an operator looking
   * at a letter six weeks later has nothing else on the record to tell them
   * which they are reading.
   *
   * Optional because the 70 letters written before 9 August 2026 do not carry
   * it, and a coercion that rejected them would strand every one. Absent means
   * "written by the skill, before this field existed" — which is true of all of
   * them, and is not the same claim as the field saying so.
   */
  written_by?: string;
  /**
   * Which argument the letter makes. A key into LETTER_SHAPES.
   *
   * Distinct from `template`, and the two are easy to confuse: `template` is
   * typography and says nothing about the content, while this is the structure
   * of the case being made and says nothing about the type. A letter has both.
   *
   * Optional for the same reason `written_by` is — the 71 letters written before
   * 9 August 2026 predate it, and a coercion that rejected them would strand
   * every one. Absent means the shape was never recorded, which is not the same
   * as the letter having been written to the default.
   */
  shape?: string;
  /**
   * The digest of each cited block as it stood when this letter was written.
   *
   * What makes staleness detectable. A letter argues from specific blocks, and a
   * later edit to one of them — a corrected job title, an end date that is no
   * longer "present" — leaves the letter asserting the old text with nothing to
   * say so. `validate.ts` cannot catch it, because every claim in the letter was
   * true when it was made and only numbers are checked.
   *
   * Optional because every letter written before 12 August 2026 lacks it.
   * Absent means "nothing can be established", which `stale.ts` reports as its
   * own verdict rather than folding into "current" — see sot-digest.ts.
   */
  sot_block_hashes?: Record<string, string>;
  /**
   * The ad id this letter was written for, when it was carried to a repost of
   * the same advertisement. `generated_at` and `sot_block_hashes` are then the
   * original letter's, unchanged: see carry-reposts.ts.
   */
  carried_from?: string;
  /**
   * The digest of the research notes the letter was written from
   * (`research-notes/<id>.json`). Absent on every letter written without them.
   */
  research_digest?: string;
  /**
   * The facts from those notes the letter cites, copied as they were: what its
   * statements about the employer rest on. None supplies a figure: since 22
   * October 2026 a letter states no figure about the employer
   * (land/letter-numbers.ts).
   */
  employer_facts?: LetterFact[];
  /** The fact the closing paragraph rests on, or null when it rests on none. */
  close_fact_id?: string | null;
  /** The `DOCUMENT_STANDARD` the letter was written to. */
  standard?: string;
  /**
   * Digests (`paragraphsDigest`) of the generated paragraphs this letter
   * replaced, oldest first, written by the letter door (land/cover-letters.ts)
   * on every rewrite and read from the disk, never from a batch. An edit whose
   * paragraphs are any of these is the dashboard's Save of an earlier letter,
   * not his (final review B, round 4, R3-6). Absent on a letter never
   * rewritten since 22 October 2026.
   */
  generated_history?: string[];
}

/** One employer fact as a letter cites it. */
export interface LetterFact {
  id: string;
  quote: string;
  url: string;
}

/** What `written_by` records for a letter the seek-intelligence skill wrote. */
export const WRITTEN_BY_SKILL = "skill";

/**
 * One operator edit. Every field is optional and only the present ones override.
 *
 * `sender` is deliberately absent: the name and contact line come from the Source
 * of Truth, and a dashboard text box that could change them would be an
 * unreviewed edit to identity rather than to prose.
 */
export interface CoverLetterEdit {
  recipient?: string;
  company?: string;
  job_title?: string;
  date?: string;
  greeting?: string;
  paragraphs?: string[];
  sign_off?: string;
  template?: string;
  updated_at?: string;
}

export type CoverLetterEdits = Record<string, CoverLetterEdit>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceSender(raw: unknown): LetterSender | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== "string" || raw.name.trim() === "") return null;
  if (typeof raw.contact !== "string") return null;
  return { name: raw.name, contact: raw.contact };
}

function coerceStringArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.some((entry: unknown) => typeof entry !== "string")) return null;
  return raw as string[];
}

/**
 * The facts a letter cites. Absent is undefined; anything that is not a list of
 * `{ id, quote, url }` strings is null, and makes the whole record invalid
 * rather than quietly losing the evidence for a figure.
 */
function coerceLetterFacts(raw: unknown): LetterFact[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const out: LetterFact[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const { id, quote, url } = entry;
    if (typeof id !== "string" || typeof quote !== "string" || typeof url !== "string") return null;
    out.push({ id, quote, url });
  }
  return out;
}

/** Parse a generated letter, returning null rather than a half-built record. */
export function coerceRecord(raw: unknown): CoverLetterRecord | null {
  if (!isRecord(raw)) return null;
  const sender = coerceSender(raw.sender);
  const paragraphs = coerceStringArray(raw.paragraphs);
  const blocks = coerceStringArray(raw.source_of_truth_blocks);
  const facts = coerceLetterFacts(raw.employer_facts);
  if (!sender || !paragraphs || !blocks || facts === null) return null;

  const str = (key: string): string => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  if (str("id").trim() === "") return null;

  return {
    id: str("id"),
    sender,
    recipient: str("recipient"),
    company: str("company"),
    job_title: str("job_title"),
    date: str("date"),
    greeting: str("greeting"),
    paragraphs,
    sign_off: str("sign_off"),
    source_of_truth_blocks: blocks,
    generated_at: str("generated_at"),
    template: str("template"),
    // Carried through rather than defaulted. A letter that does not say who
    // wrote it should read as not saying, not as claiming the skill did.
    ...(typeof raw.written_by === "string" && raw.written_by.trim() !== ""
      ? { written_by: raw.written_by }
      : {}),
    ...(typeof raw.shape === "string" && raw.shape.trim() !== "" ? { shape: raw.shape } : {}),
    ...(typeof raw.carried_from === "string" && raw.carried_from.trim() !== ""
      ? { carried_from: raw.carried_from }
      : {}),
    ...(typeof raw.research_digest === "string" && raw.research_digest.trim() !== ""
      ? { research_digest: raw.research_digest }
      : {}),
    ...(facts === undefined ? {} : { employer_facts: facts }),
    ...(raw.close_fact_id === null || (typeof raw.close_fact_id === "string" && raw.close_fact_id.trim() !== "")
      ? { close_fact_id: raw.close_fact_id }
      : {}),
    ...(typeof raw.standard === "string" && raw.standard.trim() !== "" ? { standard: raw.standard } : {}),
    ...(() => {
      const hashes = coerceBlockHashes(raw.sot_block_hashes);
      return hashes === undefined ? {} : { sot_block_hashes: hashes };
    })(),
    ...(() => {
      const history = generatedHistoryOf(raw);
      return history.length === 0 ? {} : { generated_history: history };
    })(),
  };
}

/**
 * A letter's `generated_history`: its digests, or none when the field is
 * absent or not a list of strings. None only ever makes an edit more likely to
 * read as his, which is how a letter written before the field reads anyway.
 */
export function generatedHistoryOf(raw: unknown): string[] {
  if (!isRecord(raw)) return [];
  const history = coerceStringArray(raw.generated_history);
  return history === null ? [] : history;
}

/** Paragraphs as an edit is compared with the letter it was made over: each trimmed, its white space one space, the empty ones gone. */
function paragraphsAsCompared(paragraphs: readonly unknown[]): string[] {
  return paragraphs.map((p) => (typeof p === "string" ? p.replace(/\s+/g, " ").trim() : "")).filter((p) => p !== "");
}

/**
 * A digest of a letter's paragraphs as an edit is compared with them, so a
 * dashboard Save that changed only white space digests as the letter it saved.
 * Mirrored byte for byte in server/src/fresh-documents.ts (drift-tested).
 */
export function paragraphsDigest(paragraphs: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(paragraphsAsCompared(paragraphs))).digest("hex").slice(0, 16);
}

/**
 * Whether an entry of `cover-letter-edits.json` was saved strictly before the
 * letter was last written: its `updated_at` is earlier than the letter's
 * `generated_at`. Either stamp absent or not a date is not "before", so a
 * letter or an edit with no stamp is judged as it was in round 4. Mirrored
 * byte for byte in server/src/fresh-documents.ts (drift-tested).
 */
export function savedBeforeLetter(edit: unknown, generatedAt: string | undefined): boolean {
  if (!isRecord(edit) || typeof edit.updated_at !== "string" || generatedAt === undefined) return false;
  const saved = Date.parse(edit.updated_at);
  const written = Date.parse(generatedAt);
  return Number.isFinite(saved) && Number.isFinite(written) && saved < written;
}

/**
 * Whether an entry of `cover-letter-edits.json` replaced the letter's
 * paragraphs: it holds paragraphs, they are not the generated ones, they are
 * none of the generated paragraphs the letter replaced (`history`, the
 * letter's `generated_history`), and the edit was not saved before the letter
 * was last written (`generatedAt`, the letter's `generated_at`). With no
 * generated letter to compare against (`generated` null), paragraphs it holds
 * are his.
 *
 * Final review B, round 3 (closing N3 and C8): round 2 counted any entry
 * holding a `paragraphs` array, and the dashboard's Save sends every field of
 * the letter, its paragraphs untouched among them, when he edits only the
 * greeting. Round 4 (R3-6): comparing with the letter on file read that Save as
 * his once the letter was written again, so the history is read too. Follow-up
 * (22 October 2026, the B4 ruling): a letter rewritten before the history
 * existed has none, so a Save stamped earlier than the letter's current
 * generation was made over an older letter and is not his for this one; the
 * Save's `updated_at` against the letter's `generated_at` closes those, and
 * leaves any edit with no stamp to round 4's reading. It concerns the
 * paragraphs alone: a greeting or sign-off he typed is his whatever its age.
 *
 * One reading for everything that asks: freshness (research/fresh.ts), what
 * prints (`mergeLetter`, apply/letter-text.ts) and validate.
 */
export function replacedParagraphs(
  edit: unknown,
  generated: readonly string[] | null,
  history: readonly string[] = [],
  generatedAt?: string,
): boolean {
  if (!isRecord(edit)) return false;
  const paragraphs = edit.paragraphs;
  if (!Array.isArray(paragraphs)) return false;
  if (generated === null) return true;
  if (savedBeforeLetter(edit, generatedAt)) return false;
  const mine = paragraphsAsCompared(paragraphs);
  const theirs = paragraphsAsCompared(generated);
  if (mine.length === theirs.length && mine.every((p, i) => p === theirs[i])) return false;
  return !history.includes(paragraphsDigest(paragraphs));
}

/** Parse the edits file. A malformed entry is dropped, not thrown. */
export function coerceEdits(raw: unknown): CoverLetterEdits {
  const out: CoverLetterEdits = {};
  if (!isRecord(raw)) return out;

  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const edit: CoverLetterEdit = {};
    for (const key of [
      "recipient",
      "company",
      "job_title",
      "date",
      "greeting",
      "sign_off",
      "template",
      "updated_at",
    ] as const) {
      const v = value[key];
      if (typeof v === "string") edit[key] = v;
    }
    const paragraphs = coerceStringArray(value.paragraphs);
    if (paragraphs) edit.paragraphs = paragraphs;
    if (Object.keys(edit).length > 0) out[id] = edit;
  }
  return out;
}

export async function readEdits(coverLetterEditsFile: string): Promise<CoverLetterEdits> {
  try {
    return coerceEdits(JSON.parse(await readFile(coverLetterEditsFile, "utf8")));
  } catch {
    // No edits yet is the normal state.
    return {};
  }
}

export async function readRecord(
  coverLettersDir: string,
  id: string,
): Promise<CoverLetterRecord | null> {
  try {
    return coerceRecord(JSON.parse(await readFile(join(coverLettersDir, `${id}.json`), "utf8")));
  } catch {
    return null;
  }
}

export interface MergedLetter {
  content: LetterContent;
  template: string;
  /** True when at least one field came from the operator rather than the pipeline. */
  edited: boolean;
}

/**
 * Apply an edit over a generated letter.
 *
 * An edited field is taken as typed, including an empty one — clearing the date
 * or the "Re:" line is a legitimate thing to want, and treating "" as "unset, use
 * the generated value" would make it impossible.
 */
export function mergeLetter(
  record: CoverLetterRecord,
  edit: CoverLetterEdit | undefined,
): MergedLetter {
  if (edit === undefined || Object.keys(edit).length === 0) {
    return {
      content: record,
      template: record.template,
      edited: false,
    };
  }
  // His paragraphs only (`replacedParagraphs`): a dashboard Save of an earlier
  // generated letter holds that letter's paragraphs, and printing them would
  // print what the checks never read (final review B, round 4, R3-6).
  const his = replacedParagraphs(edit, record.paragraphs, record.generated_history ?? [], record.generated_at);

  const pick = <K extends keyof CoverLetterEdit>(key: K, fallback: string): string => {
    const value = edit[key];
    return typeof value === "string" ? value : fallback;
  };

  return {
    content: {
      sender: record.sender,
      recipient: pick("recipient", record.recipient),
      company: pick("company", record.company),
      job_title: pick("job_title", record.job_title),
      date: pick("date", record.date),
      greeting: pick("greeting", record.greeting),
      paragraphs: his && edit.paragraphs !== undefined ? edit.paragraphs : record.paragraphs,
      sign_off: pick("sign_off", record.sign_off),
    },
    template: pick("template", record.template),
    // updated_at alone is bookkeeping, not an edit to the letter, and neither
    // are paragraphs that are not his.
    edited: Object.keys(edit).some((k) => k !== "updated_at" && (k !== "paragraphs" || his)),
  };
}
