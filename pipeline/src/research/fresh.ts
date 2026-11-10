// Whether a role's documents were written from its current research.
//
// Since 21 October 2026 the autopilot sends only documents written just in
// time: `score:ai --prepare` researches the employer, lands the role's notes
// (`research-notes/<id>.json`), and writes the resume and the letter from them,
// each stamped with the notes' digest and the standard they were written to.
// A document written before research, or from notes that have since changed,
// is "old-style": true, perhaps, but written without the argument the notes
// make, and it is not sent. The role is prepared again instead.
//
// One definition of fresh, for everything that asks: the prepare step reuses
// what is fresh rather than paying for it twice, the send loop refuses what is
// not, the writer's choice counts what is fresh and waiting to be sent, and the
// reviewer reads only what is fresh. If two of those disagreed, prepare would
// write documents the autopilot then refuses, every cycle, and the night would
// read as quiet.
//
// Fresh means all of these, compared exactly:
//
//   - research notes for this advertisement (its company and title) at the
//     current `DOCUMENT_STANDARD`;
//   - an evaluation carrying the notes' digest and that standard, beside a
//     resume text;
//   - where the role earns a letter, a generated letter carrying the same
//     digest and standard, or a letter the person edited: that one is theirs,
//     and passes on their edit.
//
// The digest is recomputed from the notes on disk (`loadResearchNotes`), so
// notes edited or replaced after the documents were written no longer match.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generatedHistoryOf, paragraphsDigest, replacedParagraphs } from "../cover-letter.js";
import { loadResearchNotes } from "../land/research-notes.js";
import type { ModelRoute } from "../model-route.js";
import type { JobOpportunity, RawAd } from "../types.js";
import { isSafeNotesId } from "./role-notes.js";
import { DOCUMENT_STANDARD, type RoleResearchNotes } from "./types.js";

export type Freshness = { fresh: true } | { fresh: false; why: string };

/**
 * Which of a role's three prepared artefacts can be used as they stand, each
 * on its own, so a prepare run stopped or refused partway pays next time only
 * for what is missing.
 */
export interface FreshSteps {
  /** The notes on file, when they are for this advertisement and written to the current standard; else null. */
  notes: RoleResearchNotes | null;
  /** The resume text, when the evaluation was written from those notes to the current standard; else null. */
  resume: string | null;
  /** Whether the letter is done: written from those notes to the current standard, edited by the person, or not needed. */
  letter: boolean;
  /** The first thing missing, in words; null when nothing is. */
  missing: string | null;
}

/**
 * Each step of a role's documents, judged against its research notes.
 *
 * A resume or a letter counts only beside notes that do, so a new set of notes
 * means new documents. `ad` supplies the company and title where the
 * evaluation has none; `edited` is the roles whose letter the person edited.
 */
export async function freshSteps(
  syncRoot: string,
  job: JobOpportunity,
  ad: Pick<RawAd, "company" | "job_title"> | null,
  needsLetter: boolean,
  edited: ReadonlySet<string>,
): Promise<FreshSteps> {
  const none = (missing: string): FreshSteps => ({ notes: null, resume: null, letter: false, missing });
  const notes = await loadResearchNotes(syncRoot, job.id);
  if (notes === null) return none("no research notes");
  if (notes.standard !== DOCUMENT_STANDARD) return none(`research notes written to the ${notes.standard} standard, not ${DOCUMENT_STANDARD}`);
  if (notes.company !== (job.company || ad?.company) || notes.job_title !== (job.job_title || ad?.job_title)) {
    return none("research notes written for another advertisement");
  }

  const text = await readFile(join(syncRoot, "resumes", `${job.id}.txt`), "utf8").catch(() => "");
  const resume =
    job.research_digest === notes.digest && job.documents_standard === DOCUMENT_STANDARD && text.trim() !== "" ? text : null;

  let letter = !needsLetter || edited.has(job.id);
  if (!letter) {
    try {
      const record = JSON.parse(await readFile(join(syncRoot, "cover-letters", `${job.id}.json`), "utf8")) as {
        research_digest?: unknown;
        standard?: unknown;
      };
      letter = record.research_digest === notes.digest && record.standard === DOCUMENT_STANDARD;
    } catch {
      letter = false;
    }
  }
  const missing =
    resume === null ? "no resume written from the current research" : letter ? null : "no letter written from the current research";
  return { notes, resume, letter, missing };
}

// Whether an edit replaced a letter's paragraphs, and the digest its history
// keeps, live beside the letter's own record (cover-letter.ts), because what
// prints reads them too (`mergeLetter`, apply/letter-text.ts). Re-exported here
// for the readers that ask freshness.
export { paragraphsDigest, replacedParagraphs };

/**
 * A generated letter's paragraphs, the history of those it replaced and the
 * stamp of its current generation (`generated_at`), or null when there is no
 * letter that can be read.
 */
async function generatedLetter(
  syncRoot: string,
  id: string,
): Promise<{ paragraphs: string[]; history: string[]; generatedAt: string | undefined } | null> {
  if (!isSafeNotesId(id)) return null;
  try {
    const parsed = JSON.parse(await readFile(join(syncRoot, "cover-letters", `${id}.json`), "utf8")) as { paragraphs?: unknown; generated_at?: unknown };
    return Array.isArray(parsed.paragraphs) && parsed.paragraphs.every((p) => typeof p === "string")
      ? {
          paragraphs: parsed.paragraphs as string[],
          history: generatedHistoryOf(parsed),
          generatedAt: typeof parsed.generated_at === "string" ? parsed.generated_at : undefined,
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * The roles whose letter the person made his own: an entry in
 * `cover-letter-edits.json` that replaced the paragraphs (`replacedParagraphs`),
 * read against the letter on file, the generated paragraphs it replaced (its
 * `generated_history`, round 4) and the stamp of its current generation (a Save
 * made before it was made over an older letter, the B4 follow-up).
 * An unreadable edits file is no edits, which only ever makes a role less
 * fresh: its generated letter is then judged on its own. The one reading of
 * that file for freshness, the prepare step and the send loop's document rules.
 *
 * Final review B, round 2 (closing C8): any entry used to count, so a letter
 * written before research with only its greeting edited ("Dear Jo,") read as
 * fresh and his, was sent, and had its generated paragraphs judged by nothing.
 * A greeting or a sign-off he typed is his; the paragraphs around it are still
 * the writer's.
 */
export async function editedLetters(syncRoot: string): Promise<Set<string>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(syncRoot, "cover-letter-edits.json"), "utf8"));
  } catch {
    return new Set();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return new Set();
  const edited = new Set<string>();
  for (const [id, edit] of Object.entries(parsed as Record<string, unknown>)) {
    // Only an entry holding paragraphs can have replaced them; the letter is read for those alone.
    if (!replacedParagraphs(edit, null)) continue;
    const letter = await generatedLetter(syncRoot, id);
    if (replacedParagraphs(edit, letter?.paragraphs ?? null, letter?.history ?? [], letter?.generatedAt)) edited.add(id);
  }
  return edited;
}

/**
 * Whether the documents on disk for a role are the ones its current research
 * would have written, read from the role's own files.
 *
 * `needsLetter` is the caller's rule for whether the role earns a letter: the
 * send loop's is its own letter threshold, prepare's is `wantsLetter`.
 */
export async function freshDocuments(syncRoot: string, id: string, needsLetter: boolean): Promise<Freshness> {
  // The id is joined into paths below.
  if (!isSafeNotesId(id)) return { fresh: false, why: "not a job id" };
  let job: JobOpportunity;
  try {
    job = { ...(JSON.parse(await readFile(join(syncRoot, "jobs", `${id}.json`), "utf8")) as JobOpportunity), id };
  } catch {
    return { fresh: false, why: "no evaluation on disk" };
  }
  let ad: RawAd | null;
  try {
    ad = JSON.parse(await readFile(join(syncRoot, "raw", `${id}.json`), "utf8")) as RawAd;
  } catch {
    ad = null;
  }
  const steps = await freshSteps(syncRoot, job, ad, needsLetter, await editedLetters(syncRoot));
  return steps.missing === null ? { fresh: true } : { fresh: false, why: steps.missing };
}

/**
 * Whether this host prepares documents just in time, and so sends only those:
 * it has a route that researches and writes for the profile.
 *
 * Pass `preparingRoute(slug)` (model-route.ts), which is that route or null:
 * research and writing each come from the Claude CLI where it is configured
 * for the profile (since 23 October 2026), and otherwise from a provider key,
 * which has the web search. A host on the built-in router, or with no route,
 * never prepares, and keeps sending documents as they were written. The
 * prepare step and the send gate both ask this, so a host never refuses
 * old-style documents that nothing there would replace.
 *
 * Who scores does not enter into it. Danny decided on 21 October 2026 that the
 * key prepares each role's research, resume and letter (and prepare's own
 * bounded review) unattended, inside the $5 ceiling, while his Claude Code
 * session keeps the scoring (`judgementBy`, `judgementLeftToSession` in
 * ai-score.ts). Reading `judgementBy` here would stop every preparation on the
 * Pi and leave every role old-style, which the autopilot never sends.
 */
export function preparesJustInTime(route: Pick<ModelRoute, "kind"> | null): boolean {
  return route !== null && (route.kind === "api-key" || route.kind === "claude-cli");
}

/**
 * Whether this run of the autopilot sends only fresh documents. Computed once,
 * by the process that starts the run, and handed to `runAutopilot`, which never
 * reads the environment for it.
 *
 * On a worker (a laptop applying for a server's profile, the shared ledger
 * configured) the answer is the server's, and it is already in force: when the
 * server prepares, the bundle it hands over carries only roles whose documents
 * it judged fresh (server/src/worker-bundle.ts), so the laptop has nothing
 * old-style to send and never judges freshness from its own environment. The
 * bundle carries no resume text, so a laptop that did would refuse every role,
 * and one without a key would send whatever it was given.
 */
export function sendsOnlyFreshDocuments(input: { worker: boolean; route: Pick<ModelRoute, "kind"> | null }): boolean {
  return !input.worker && preparesJustInTime(input.route);
}
