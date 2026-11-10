// Whether a role's documents were written from its current research, judged on
// the server for the desktop worker's bundle.
//
// Since 21 October 2026 the autopilot on a host that prepares sends only
// documents written from the role's current research notes
// (pipeline/src/research/fresh.ts). A laptop applying for a server's profile
// does not judge that itself: it holds no key and no resume text, so its own
// verdict would be an accident of its environment (refuse everything with a
// key in the shell, send every old-style letter without one). The server, which
// prepares, judges it here, and the bundle it hands over carries only the roles
// that pass (worker-bundle.ts).
//
// Deliberately a copy of the pipeline's `freshSteps`, `loadResearchNotes`'
// coercion and `notesDigest`, in the arrangement `isClosedVerdict` and the
// ledger keys already have: the two workspaces install separately.
// test/fresh-drift.test.ts runs both over the same files and fails if they
// ever disagree. Change both, or neither.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeCliCoverage, readKeyStatus } from "./settings.js";

/** Mirrors `DOCUMENT_STANDARD` in pipeline/src/research/types.ts (drift-tested). */
export const DOCUMENT_STANDARD = "2026-10-18";

/** Mirrors the job-id rule research notes are kept under. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

export type Freshness = { fresh: true } | { fresh: false; why: string };

interface NotesFact {
  id: string;
  claim: string;
  quote: string;
  url: string;
  title: string;
  published: string | null;
  source: "web" | "ad";
}

/** The parts of a role's notes freshness reads, with their digest recomputed from disk. */
interface NotesOnFile {
  company: string;
  job_title: string;
  standard: string;
  digest: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null;
}

function fact(value: unknown): NotesFact | null {
  if (!isRecord(value)) return null;
  const text = (key: string): string | null => (typeof value[key] === "string" ? (value[key] as string) : null);
  const id = text("id");
  const claim = text("claim");
  const quote = text("quote");
  const url = text("url");
  const title = text("title");
  const published = value.published === null ? null : text("published");
  if (id === null || claim === null || quote === null || url === null || title === null) return null;
  if (value.published !== null && published === null) return null;
  if (value.source !== "web" && value.source !== "ad") return null;
  return { id, claim, quote, url, title, published, source: value.source };
}

/**
 * A role's notes as `loadResearchNotes` reads them: null when absent, not a
 * set of notes, or written under another id; the digest recomputed from the
 * content, never taken from the file.
 */
async function loadNotes(syncRoot: string, id: string): Promise<NotesOnFile | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(syncRoot, "research-notes", `${id}.json`), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const facts: NotesFact[] = [];
  if (!Array.isArray(parsed.facts)) return null;
  for (const entry of parsed.facts as unknown[]) {
    const f = fact(entry);
    if (f === null) return null;
    facts.push(f);
  }
  const text = (key: string): string | null => (typeof parsed[key] === "string" ? (parsed[key] as string) : null);
  const angleFactIds = strings(parsed.angle_fact_ids);
  const leadWith = strings(parsed.lead_with);
  const gaps = strings(parsed.gaps);
  const prep = strings(parsed.interview_prep);
  const company = text("company");
  const jobTitle = text("job_title");
  const standard = text("standard");
  const summary = text("summary");
  const angle = text("angle");
  if (
    angleFactIds === null || leadWith === null || gaps === null || prep === null ||
    company === null || jobTitle === null || standard === null || text("written_at") === null || text("written_by") === null ||
    summary === null || angle === null || typeof parsed.researchable !== "boolean" || parsed.id !== id
  ) {
    return null;
  }
  // The pipeline's `canonicalContent`, field for field and in its order.
  const canonical = {
    company,
    job_title: jobTitle,
    standard,
    researchable: parsed.researchable,
    summary,
    angle,
    angle_fact_ids: [...angleFactIds],
    facts: facts.map((f) => ({ id: f.id, claim: f.claim, quote: f.quote, url: f.url, title: f.title, published: f.published ?? null, source: f.source })),
    lead_with: [...leadWith],
    gaps: [...gaps],
    interview_prep: [...prep],
  };
  const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
  return { company, job_title: jobTitle, standard, digest };
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Paragraphs as an edit is compared with the letter it was made over: each trimmed, its white space one space, the empty ones gone. */
function paragraphsAsCompared(paragraphs: readonly unknown[]): string[] {
  return paragraphs.map((p) => (typeof p === "string" ? p.replace(/\s+/g, " ").trim() : "")).filter((p) => p !== "");
}

/**
 * A digest of a letter's paragraphs as an edit is compared with them: the
 * pipeline's `paragraphsDigest` (pipeline/src/cover-letter.ts), byte for byte.
 * A letter's `generated_history` is a list of these.
 */
export function paragraphsDigest(paragraphs: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(paragraphsAsCompared(paragraphs))).digest("hex").slice(0, 16);
}

/** A letter's `generated_history`, or none when it is absent or not a list of strings. */
export function generatedHistoryOf(letter: unknown): string[] {
  if (!isRecord(letter)) return [];
  const history = strings(letter.generated_history);
  return history === null ? [] : history;
}

/**
 * Whether an edit was saved strictly before the letter was last written: its
 * `updated_at` is earlier than the letter's `generated_at`. The pipeline's
 * `savedBeforeLetter`, byte for byte (drift-tested); a stamp absent or not a
 * date is not "before".
 */
export function savedBeforeLetter(edit: unknown, generatedAt: string | undefined): boolean {
  if (!isRecord(edit) || typeof edit.updated_at !== "string" || generatedAt === undefined) return false;
  const saved = Date.parse(edit.updated_at);
  const written = Date.parse(generatedAt);
  return Number.isFinite(saved) && Number.isFinite(written) && saved < written;
}

/**
 * Whether an edit replaced the letter's paragraphs: it holds paragraphs, they
 * are not the generated ones, they are none of the generated paragraphs the
 * letter replaced (`history`, its `generated_history`), and the edit was not
 * saved before the letter was last written (`generatedAt`, its `generated_at`).
 * Null `generated`: no generated letter, so they are his. The pipeline's
 * `replacedParagraphs` (final review B, rounds 3 and 4, and the B4 follow-up):
 * the dashboard's Save sends the paragraphs untouched with a greeting he fixed,
 * and after a rewrite those are an earlier letter's, whether or not the letter
 * kept a history of what it replaced. Also what the dashboard's merge reads
 * (cover-letters.ts).
 */
export function replacedParagraphs(
  edit: unknown,
  generated: readonly unknown[] | null,
  history: readonly string[] = [],
  generatedAt?: string,
): boolean {
  if (!isRecord(edit) || !Array.isArray(edit.paragraphs)) return false;
  if (generated === null) return true;
  if (savedBeforeLetter(edit, generatedAt)) return false;
  const mine = paragraphsAsCompared(edit.paragraphs as unknown[]);
  const theirs = paragraphsAsCompared(generated);
  if (mine.length === theirs.length && mine.every((p, i) => p === theirs[i])) return false;
  return !history.includes(paragraphsDigest(edit.paragraphs as unknown[]));
}

/**
 * The letters the person made his own: an entry in cover-letter-edits.json that
 * replaced the paragraphs (`replacedParagraphs`). A greeting or sign-off edit
 * does not, nor a save that sent the generated paragraphs back unchanged, nor
 * one holding paragraphs the letter has since replaced (final review B, rounds
 * 2 to 4, as `editedLetters` in pipeline/src/research/fresh.ts). An unreadable
 * file is no edits.
 */
async function editedLetters(syncRoot: string): Promise<Set<string>> {
  const edits = await readJson(join(syncRoot, "cover-letter-edits.json"));
  if (edits === null) return new Set();
  const edited = new Set<string>();
  for (const [id, edit] of Object.entries(edits)) {
    if (!replacedParagraphs(edit, null)) continue;
    const letter = SAFE_JOB_ID.test(id) ? await readJson(join(syncRoot, "cover-letters", `${id}.json`)) : null;
    const generated = letter !== null && Array.isArray(letter.paragraphs) && letter.paragraphs.every((p) => typeof p === "string") ? (letter.paragraphs as unknown[]) : null;
    const generatedAt = letter !== null && typeof letter.generated_at === "string" ? letter.generated_at : undefined;
    if (replacedParagraphs(edit, generated, generated === null ? [] : generatedHistoryOf(letter), generatedAt)) edited.add(id);
  }
  return edited;
}

/**
 * Whether the documents on disk for a role are the ones its current research
 * would have written: the pipeline's `freshDocuments`, on the server.
 * `needsLetter` is the send loop's rule (the score at or above the letter
 * threshold).
 */
export async function freshDocuments(syncRoot: string, id: string, needsLetter: boolean): Promise<Freshness> {
  if (!SAFE_JOB_ID.test(id)) return { fresh: false, why: "not a job id" };
  const job = await readJson(join(syncRoot, "jobs", `${id}.json`));
  if (job === null) return { fresh: false, why: "no evaluation on disk" };
  const ad = await readJson(join(syncRoot, "raw", `${id}.json`));
  const str = (record: Record<string, unknown> | null, key: string): string => (record !== null && typeof record[key] === "string" ? (record[key] as string) : "");

  const notes = await loadNotes(syncRoot, id);
  if (notes === null) return { fresh: false, why: "no research notes" };
  if (notes.standard !== DOCUMENT_STANDARD) {
    return { fresh: false, why: `research notes written to the ${notes.standard} standard, not ${DOCUMENT_STANDARD}` };
  }
  const company = str(job, "company") || str(ad, "company");
  const title = str(job, "job_title") || str(ad, "job_title");
  if (notes.company !== company || notes.job_title !== title) return { fresh: false, why: "research notes written for another advertisement" };

  const text = await readFile(join(syncRoot, "resumes", `${id}.txt`), "utf8").catch(() => "");
  if (!(job.research_digest === notes.digest && job.documents_standard === DOCUMENT_STANDARD && text.trim() !== "")) {
    return { fresh: false, why: "no resume written from the current research" };
  }
  if (!needsLetter || (await editedLetters(syncRoot)).has(id)) return { fresh: true };
  const letter = await readJson(join(syncRoot, "cover-letters", `${id}.json`));
  if (letter !== null && letter.research_digest === notes.digest && letter.standard === DOCUMENT_STANDARD) return { fresh: true };
  return { fresh: false, why: "no letter written from the current research" };
}

/**
 * Whether this server's host prepares a profile's documents just in time:
 * something researches and writes for it. Each is Danny's Claude subscription
 * where the CLI is configured for the profile (since 23 October 2026), and
 * otherwise a key in the environment or in `.env`, read the way the pipeline
 * reads it (`preparesJustInTime(preparingRoute(slug))` after `loadEnv`). Who
 * scores does not enter into it, by Danny's decision on 21 October 2026.
 */
export async function serverPreparesJustInTime(slug: string): Promise<boolean> {
  const cli = await claudeCliCoverage(slug);
  const key = (await readKeyStatus()).present;
  return (cli.research || key) && (cli.write || key);
}
