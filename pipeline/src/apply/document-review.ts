/**
 * A person's check of the documents about to go to an employer, recorded
 * against exactly what they read.
 *
 * Added 7 October 2026 at Danny's request: "Before any application gets sent,
 * check the resumes and cover letters and make sure it highlights my strengths
 * to the company." The landing doors refuse what is false; they cannot judge
 * whether a true document makes the best case for this employer, and that is
 * what a review is for.
 *
 * A review records a digest of the resume text and the letter as they stood
 * when they were read. A document rewritten afterwards no longer matches, so
 * the role is unreviewed again: an approval is of these words, never of a role.
 * The policy's `requireReview` makes the autopilot send only roles whose
 * current documents carry a matching review. Like every policy field it can
 * only stop an application.
 *
 * `sync/<slug>/document-reviews.json` is a pipeline artefact written only by
 * `npm run review-docs`.
 */

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadCoverLetter } from "./letter-text.js";

export interface DocumentReview {
  /** Digest of the resume text and letter paragraphs that were read. */
  digest: string;
  reviewed_at: string;
  /** What the reviewer judged, in a line: why these documents make the case. */
  note: string;
  /**
   * Who reviewed: absent for a person (`npm run review-docs`), or the
   * instrument, `model:api-key:gpt-5.5`, for the automatic reviewer added 12
   * October 2026 (`apply/auto-review.ts`). Both satisfy `requireReview`; the
   * field keeps them distinguishable.
   */
  reviewer?: string;
}

export type DocumentReviews = Record<string, DocumentReview>;

export const REVIEWS_FILE = "document-reviews.json";

/** The digest of what would be sent for a role, or null when it has no resume text. */
export async function documentDigest(syncRoot: string, id: string): Promise<string | null> {
  let resume: string;
  try {
    resume = await readFile(join(syncRoot, "resumes", `${id}.txt`), "utf8");
  } catch {
    return null;
  }
  // Exactly the letter the driver would send, the operator's edits included.
  const letter = (await loadCoverLetter(syncRoot, id)) ?? "";
  return createHash("sha256").update(`resume:${resume}\u0000${letter}`).digest("hex").slice(0, 16);
}

/** The recorded reviews. A file that exists and will not parse throws: it is not "nothing reviewed". */
export async function readReviews(syncRoot: string): Promise<DocumentReviews> {
  let raw: string;
  try {
    raw = await readFile(join(syncRoot, REVIEWS_FILE), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${REVIEWS_FILE} is not an object`);
  }
  return parsed as DocumentReviews;
}

/**
 * Whether `reviewer` names a model's instrument the way the record writes one:
 * `model:<route>:<model>`, as `model:api-key:gpt-5.5`, `model:claude-code:<model>`
 * or, with an effort set on the Claude CLI, `model:claude-cli:claude-sonnet-5-5@high`
 * (23 October 2026). `review-docs --reviewer` refuses anything else, so a
 * person's approval is never recorded under a name that is not a model's.
 */
export function isReviewerInstrument(reviewer: string): boolean {
  return /^model:[\w.:/@-]{1,80}$/.test(reviewer);
}

/** Whether the documents a role would send now are the ones a review approved. */
export function reviewMatches(reviews: DocumentReviews, id: string, digest: string | null): boolean {
  const review = reviews[id];
  return digest !== null && review !== undefined && review.digest === digest;
}

// ---------------------------------------------------------------------------
// The review queue: what the autopilot would send next, once somebody has read it
// ---------------------------------------------------------------------------
//
// Measured on the Pi, 7-8 October 2026: with `requireReview` on, each run
// reached 160 to 216 roles that had cleared every other gate (score, level,
// scorer, duplicates, years, instructions, letter, document rules) and skipped
// them all as `skipped_unreviewed`, because 11 roles had been reviewed. The cap
// was 40 and 0 to 2 were sent. The limit on applications is now how many
// documents a person reads, so the reading has to go where it counts: the roles
// the autopilot will reach first.
//
// The queue is read from the autopilot's own last run report rather than
// rebuilt here. That report already holds the candidates in the autopilot's
// order (early-career first, then score) and already applied every check that
// comes before the review, so a second implementation of those gates would be
// a second place for them to drift. A role approved since the run is dropped
// from the queue the moment its current documents match the review.

/** One role waiting for a person to read its documents. */
export interface QueuedReview {
  job_id: string;
  company: string;
  title: string;
  score: number;
}

/** The fields of an autopilot run report this reads. See `AutopilotReport` in autopilot.ts. */
export interface RunReportLite {
  started_at?: string;
  outcomes?: Array<{ job_id?: string; company?: string; title?: string; score?: number; outcome?: string }>;
}

export interface ReviewQueue {
  /** The report file the queue was read from, or null when no run has been recorded. */
  run_file: string | null;
  run_started_at: string | null;
  /** Roles the run skipped as unreviewed and that are still unreviewed now. */
  waiting: number;
  /** The first `limit` of them, in the autopilot's own order. */
  next: QueuedReview[];
}

/** The newest autopilot run report under `apply-runs/`, by the date in its name. */
export async function latestRunReport(syncRoot: string): Promise<{ file: string; report: RunReportLite } | null> {
  let names: string[];
  try {
    names = (await readdir(join(syncRoot, "apply-runs"))).filter((n) => /^autopilot-.*\.json$/.test(n));
  } catch {
    return null;
  }
  // The names carry the start time, so the last in sort order is the newest run.
  names.sort();
  const file = names[names.length - 1];
  if (file === undefined) return null;
  const report = JSON.parse(await readFile(join(syncRoot, "apply-runs", file), "utf8")) as RunReportLite;
  return { file, report };
}

/** The roles a run skipped as unreviewed, in the order it reached them. */
export function unreviewedFromReport(report: RunReportLite): QueuedReview[] {
  const out: QueuedReview[] = [];
  for (const row of report.outcomes ?? []) {
    if (row.outcome !== "skipped_unreviewed" || typeof row.job_id !== "string" || row.job_id === "") continue;
    out.push({
      job_id: row.job_id,
      company: row.company ?? "",
      title: row.title ?? "",
      score: typeof row.score === "number" ? row.score : 0,
    });
  }
  return out;
}

/**
 * The next roles to review, from the last run.
 *
 * `digestOf` is the current digest of a role's documents, so a role approved
 * since the run (or one whose documents were rewritten and re-approved) leaves
 * the queue without waiting for the next run to say so.
 */
export async function reviewQueue(
  syncRoot: string,
  reviews: DocumentReviews,
  limit: number,
  digestOf: (id: string) => Promise<string | null> = (id) => documentDigest(syncRoot, id),
): Promise<ReviewQueue> {
  const latest = await latestRunReport(syncRoot);
  if (latest === null) return { run_file: null, run_started_at: null, waiting: 0, next: [] };
  const still: QueuedReview[] = [];
  for (const row of unreviewedFromReport(latest.report)) {
    if (reviewMatches(reviews, row.job_id, await digestOf(row.job_id))) continue;
    still.push(row);
  }
  return {
    run_file: latest.file,
    run_started_at: latest.report.started_at ?? null,
    waiting: still.length,
    next: still.slice(0, Math.max(0, limit)),
  };
}
