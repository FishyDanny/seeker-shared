// The endpoints the MCP server talks to.
//
// These exist so that somebody's own Claude — running on their laptop, paid for
// by their own subscription — can do the two steps that need judgement, without
// that judgement bypassing a single check on the way back in.
//
// ## The write path is the whole point
//
// `POST /api/evaluations` and `POST /api/cover-letters` do not write anything
// themselves. They hand the batch to `write-evaluations.ts` and
// `write-cover-letters.ts`, which are the same scripts a person runs by hand, and
// those scripts enforce:
//
//   - the tailoring and cover-letter thresholds, in both directions
//   - that every number in a resume appears in USER.md
//   - guardrail 8 placement, so coursework cannot render under EXPERIENCE
//   - the `sot_block_hashes` stamp, so staleness can be detected later
//   - the fixed list of AI tells, which refuses a batch rather than editing it
//
// A refusal is returned verbatim, with the exit status. **Nothing here repairs a
// refused batch and nothing may be added that does.** CLAUDE.md records why for
// the prose case and the reasoning is general: a repair pass runs after every
// check has already passed judgement, which is exactly where a repair must not
// run. The model is told what was wrong and writes it again.
//
// ## Reading the Source of Truth is a read, not a copy
//
// `GET /api/sot` returns the profile's USER.md as text. That is somebody's whole
// employment history, so it is behind the same ownership check as everything
// else — a token can only ever read the profiles its account owns. It is served
// rather than summarised because the scoring step needs the file as written:
// every caution, every blockquote, every note about which title is disputed.

import type { Response } from "express";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ROOT, type ProfileDirs } from "./profiles.js";
import type { AuthedRequest } from "./auth.js";
import { listScrapedAds, type FilterVerdict } from "./raw.js";
import { validateProfile, writeCoverLetters, writeEvaluations } from "./pipeline-run.js";
import { CONFIG } from "./config.js";

/** One ad the scorer has not judged yet. */
export interface QueuedAd {
  id: string;
  job_title: string;
  company: string;
  location: string | null;
  url: string;
  source: string | null;
  body: string;
}

/**
 * Ads that passed the pre-filter and have no evaluation yet.
 *
 * The pre-filter's rejects are deliberately not included. They were discarded
 * offline by a title rule before any judgement was involved, and handing them to
 * a model would spend the expensive step on exactly the ads the cheap step
 * already ruled out.
 */
export async function getQueue(req: AuthedRequest, res: Response, dirs: ProfileDirs): Promise<void> {
  const limitRaw = req.query.limit;
  const limit =
    typeof limitRaw === "string" && Number.isFinite(Number(limitRaw))
      ? Math.max(1, Math.min(200, Math.floor(Number(limitRaw))))
      : 25;

  // Whether to include ads something has already scored.
  //
  // Off by default, because the normal question is "what still needs
  // judgement". But the default alone made the whole MCP route dead-end on a
  // fresh account, and it is worth being exact about how: the AI page's own
  // kickoff text says to run the search with `seeker_run_sequence` and then
  // score what comes back — and the last step of that sequence is `score.ts`,
  // the deterministic one. So by the time the model asked this it got
  // `total_pending: 0`, concluded every ad had already been evaluated, wrote
  // nothing, and reported that the scoring had "run clean". Measured on the live
  // site with a real account.
  //
  // A deterministic score is not a reason not to ask for a better one — that is
  // exactly what `--rescore` is for on the command line, and re-scoring an ad
  // whose number came from a keyword matcher is the single most valuable thing
  // somebody's own Claude can do here. What must never happen is the two being
  // mixed silently, and they are not: `scored_by` records which instrument
  // wrote each number.
  const rescore = req.query.rescore === "1" || req.query.rescore === "true";

  const summary = await listScrapedAds(dirs);
  // "unfiltered" is included alongside "pass": an ad the pre-filter has not seen
  // yet is not an ad it rejected, and dropping those would silently hide
  // everything scraped since the last prefilter run.
  const awaiting = (ad: { evaluated: boolean; verdict: FilterVerdict }): boolean =>
    (rescore || !ad.evaluated) && ad.verdict !== "reject";

  const pending = summary.ads
    .filter(awaiting)
    .slice(0, limit)
    .map(
      (ad): QueuedAd => ({
        id: ad.id,
        job_title: ad.job_title,
        company: ad.company,
        location: ad.location ?? null,
        url: ad.url,
        source: ad.source ?? null,
        body: ad.body,
      }),
    );

  const totalPending = summary.ads.filter(awaiting).length;

  res.json({
    profile: dirs.slug,
    // Both numbers, because "25 ads" and "25 of 380 ads" are different situations
    // and a caller that only sees the first will believe it has finished.
    returned: pending.length,
    total_pending: totalPending,
    // Said out loud, because the number above means two different things
    // depending on it and a caller cannot tell them apart otherwise.
    includes_already_scored: rescore,
    tailor_threshold: CONFIG.tailorThreshold,
    cover_letter_threshold: CONFIG.coverLetterThreshold,
    ads: pending,
  });
}

/** The profile's USER.md, verbatim, plus which resume variants exist. */
export async function getSourceOfTruth(
  _req: AuthedRequest,
  res: Response,
  dirs: ProfileDirs,
): Promise<void> {
  const dir = join(ROOT, "profiles", dirs.slug);
  let markdown: string;
  try {
    markdown = await readFile(join(dir, "USER.md"), "utf8");
  } catch {
    res.status(404).json({
      error: "no_source_of_truth",
      detail: `profiles/${dirs.slug}/USER.md does not exist. Nothing can be written for this profile until it does.`,
    });
    return;
  }

  let variants: string[] = [];
  try {
    variants = (await readdir(join(dir, "resume-variants")))
      .filter((f) => f.endsWith(".txt"))
      .map((f) => f.replace(/\.txt$/, ""));
  } catch {
    variants = [];
  }

  res.json({
    profile: dirs.slug,
    markdown,
    variants,
    tailor_threshold: CONFIG.tailorThreshold,
    cover_letter_threshold: CONFIG.coverLetterThreshold,
  });
}

function batchFrom(req: AuthedRequest): unknown {
  const raw = req.body as unknown;
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  // Accept either a bare array or { evaluations: [...] } / { letters: [...] },
  // because a model asked for "a batch" produces both shapes and refusing one on
  // a technicality wastes a whole scoring pass.
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(record.evaluations)) return record.evaluations;
  if (Array.isArray(record.letters)) return record.letters;
  if (Array.isArray(record.batch)) return record.batch;
  return null;
}

export async function postEvaluations(
  req: AuthedRequest,
  res: Response,
  dirs: ProfileDirs,
): Promise<void> {
  const batch = batchFrom(req);
  if (batch === null) {
    res.status(400).json({
      error: "bad_batch",
      detail:
        "Send an array of { job, resume? } entries, or an object with an `evaluations` array.",
    });
    return;
  }

  const run = await writeEvaluations(dirs.slug, batch);
  if (!run.ok) {
    // 422, not 500. The batch was understood and rejected on its merits, which
    // is a different thing from the server failing, and the caller's next move
    // is different in each case.
    res.status(422).json({
      error: "batch_refused",
      detail: run.output.slice(0, 4000),
      note:
        "Nothing was written. Fix the batch and send it again. Do not work around a refusal — " +
        "every check it failed exists because a document went out wrong once.",
    });
    return;
  }
  res.json({ ok: true, output: run.output.slice(0, 4000) });
}

export async function postCoverLetters(
  req: AuthedRequest,
  res: Response,
  dirs: ProfileDirs,
): Promise<void> {
  const batch = batchFrom(req);
  if (batch === null) {
    res.status(400).json({
      error: "bad_batch",
      detail: "Send an array of letter objects, or an object with a `letters` array.",
    });
    return;
  }

  const run = await writeCoverLetters(dirs.slug, batch);
  if (!run.ok) {
    res.status(422).json({
      error: "batch_refused",
      detail: run.output.slice(0, 4000),
      note:
        "Nothing was written. If the refusal names a phrase from the AI-tells list, rewrite the " +
        "sentence — do not paraphrase around the check.",
    });
    return;
  }
  res.json({ ok: true, output: run.output.slice(0, 4000) });
}

export async function postValidate(
  _req: AuthedRequest,
  res: Response,
  dirs: ProfileDirs,
): Promise<void> {
  const run = await validateProfile(dirs.slug);
  res.json({ ok: run.ok, output: run.output.slice(0, 8000) });
}
