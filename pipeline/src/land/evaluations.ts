// The door every evaluation comes through, as a function rather than a process.
//
// This is `write-evaluations.ts` with its `main()` and its `process.exit` taken
// off. The CLI still exists and is still the way the skill and the MCP route
// land a batch; it now calls this. Nothing about what is checked, or the order
// it is checked in, has changed.
//
// ## Why it was extracted
//
// CLAUDE.md states that this script is the ONLY route from a model to
// `sync/<slug>/jobs/`, and that the guarantee is what makes `scored_by` safe to
// stamp: "a model read this ad against this profile" is a fact about the path
// rather than a claim taken from the caller.
//
// A provider-backed scorer running inside the pipeline needs the same door. It
// had two ways to use it — spawn the CLI with a batch file, or import the
// checks — and spawning is worse for a reason that matters here: the checks
// would run in a second process whose failure the caller sees as an exit code
// and a blob of stderr, so a batch refused on its merits and a crashed child
// would be the same observation. That is the distinction `POST /api/evaluations`
// draws with 422-versus-500 and it is worth keeping.
//
// So the door is a function, and it refuses by throwing something the caller can
// read. What it must NOT become is a set of checks a caller can decline to run:
// there is no partial mode, no force flag, and no argument that skips a stage.
// A caller either lands the batch through here or does not land it.

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { isEstimate } from "../scoring/instrument.js";
import { dirname, join } from "node:path";
import type { Profile } from "../profile.js";
import { CONFIG } from "../config.js";
import { extractNumbers, loadBlocks } from "../sot.js";
import { digestBlocks, hashesForCitations } from "../sot-digest.js";
import { loadProfileIndex } from "../scoring/profile-index.js";
import { buildSignatures, checkPlacement } from "../guardrail8.js";
import { headlineProblem } from "../scoring/resume.js";
import { loadResearchNotes, syncRootOf } from "./research-notes.js";
import { resumeQualityProblems } from "./resume-quality.js";
import { documentContext, resumeDocumentProblems, type ResumeCheckOptions } from "./document-quality.js";
import { describeAdvice, resumeAdvice } from "../quality-advice.js";
import type { JobOpportunity, RawAd } from "../types.js";
import { detectRestriction, graduationStatus } from "../restricted.js";

/**
 * One evaluation, and the resume body if the score earned one.
 *
 * `resume` is absent below the tailoring threshold. That is the contract, not an
 * optional extra: writing bespoke prose for a role scoring 12 is the pipeline's
 * largest waste, and a batch that carries one anyway is rejected rather than
 * quietly accepted, on the same principle that this repairs nothing.
 */
export interface EvaluationEntry {
  job: JobOpportunity;
  resume?: string;
}

/** A batch refused on its merits. Distinct from anything going wrong. */
export class BatchRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BatchRefused";
  }
}

export interface LandResult {
  written: number;
  tailored: number;
  lines: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The track an evaluation already carries, for a role the current queue does not.
 *
 * The queue is rebuilt every run, so a role re-scored days after it was queued is
 * usually absent from it. Taking the track from the queue alone made every such
 * re-score erase a label that was true when it was recorded -- 75 roles lost
 * theirs on 27 September 2026, and a selection by track then silently missed
 * them. This carries the recorded label forward; it never derives one, so a role
 * that was never labelled stays unlabelled.
 */
async function previousTrack(jobsDir: string, id: string): Promise<string | undefined> {
  try {
    const previous = JSON.parse(await readFile(join(jobsDir, `${id}.json`), "utf8")) as { track?: unknown };
    return typeof previous.track === "string" && previous.track !== "" ? previous.track : undefined;
  } catch {
    return undefined;
  }
}

function refuse(message: string): never {
  throw new BatchRefused(message);
}

/**
 * The leave-off blocks an evaluation cites, by name: in source_of_truth_blocks
 * or as a talking point's evidence (validate.ts requires the second to be in
 * the first). Talking points are reproduced verbatim in follow-up emails, and
 * the evaluation's citations are what the resume and letter are written from,
 * so a left-off block cited here reaches the documents. Added 16 October 2026.
 */
export function leftOffCitations(job: JobOpportunity, leaveOff: ReadonlySet<string>): string[] {
  if (leaveOff.size === 0) return [];
  const cited = [
    ...(Array.isArray(job.source_of_truth_blocks) ? job.source_of_truth_blocks : []),
    ...(Array.isArray(job.talking_points) ? job.talking_points.map((p) => p.evidence_block_id) : []),
  ];
  return [...new Set(cited.filter((id) => leaveOff.has(id)))];
}

/**
 * Whether the research marker an evaluation carries is honest.
 *
 * `research_digest` says the documents were written from a set of research
 * notes. It is the one marker the autopilot and `refresh-sections` trust, so it
 * is the one nothing may stamp onto a document that was not written from those
 * notes: it must be the digest of the notes on file for this role, recomputed
 * from what is on disk (loadResearchNotes), so notes edited or replaced since no
 * longer match. An entry that carries no digest is not judged here.
 */
export async function researchStampProblems(profile: Profile, job: JobOpportunity): Promise<string[]> {
  if (job.research_digest === undefined) return [];
  const digest = job.research_digest;
  if (typeof digest !== "string" || digest.trim() === "") return ["carries an empty research_digest"];
  const notes = await loadResearchNotes(syncRootOf(profile), job.id);
  if (notes === null) return [`was written from research notes ${digest}, and there are none on file for this role`];
  if (notes.digest !== digest) {
    return [`the research notes have changed since the resume was written from them (resume ${digest}, notes on file ${notes.digest})`];
  }
  return [];
}

/**
 * How a resume is judged at the door: a resume written from research notes (its
 * evaluation carries a `research_digest`) is fresh, and its summary is held to
 * the blocks the evaluation cites, which record what the resume drew on.
 */
function freshOptions(job: JobOpportunity): ResumeCheckOptions {
  return job.research_digest === undefined ? {} : { fresh: { cited: Array.isArray(job.source_of_truth_blocks) ? job.source_of_truth_blocks : [] } };
}

/** Job ids are slugified title-company-hash; nothing else may reach a path. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

export function checkEntry(entry: unknown, index: number): EvaluationEntry {
  if (!isRecord(entry)) refuse(`entry ${index} is not an object`);
  if (!isRecord(entry.job)) refuse(`entry ${index} has no job object`);

  const job = entry.job as unknown as JobOpportunity;
  if (typeof job.id !== "string" || job.id.trim() === "") refuse(`entry ${index} has no id`);
  // The id is joined into paths under the profile below -- the raw ad read,
  // the evaluation write, and the removal of a superseded resume. CLAUDE.md:
  // never join a request id into a path without isSafeJobId, whichever layer
  // you are in. Reviewed on 26 September 2026: nothing here had, and a batch
  // posted over MCP with "../../<victim>/..." as an id would have read and
  // written another account's files. Mirrors JOB_ID_PATTERN in
  // server/src/pipeline-run.ts.
  if (!SAFE_JOB_ID.test(job.id)) refuse(`entry ${index}: id "${job.id}" is not a job id`);
  if (!Array.isArray(job.talking_points) || job.talking_points.length !== 3) {
    refuse(`${job.id}: talking_points must contain exactly 3 entries`);
  }
  if (!Array.isArray(job.source_of_truth_blocks) || job.source_of_truth_blocks.length === 0) {
    refuse(`${job.id}: source_of_truth_blocks must be a non-empty array`);
  }
  if (
    typeof job.fitness_score !== "number" ||
    !Number.isInteger(job.fitness_score) ||
    job.fitness_score < 0 ||
    job.fitness_score > 100
  ) {
    refuse(`${job.id}: fitness_score must be an integer 0-100`);
  }

  // The threshold cuts both ways. A high scorer without a body is a role the
  // operator would want to apply for and cannot; a low scorer with one is tokens
  // already spent on something nobody asked for. Both are the scorer's mistake to
  // fix, so both are refused here rather than papered over.
  const hasResume = typeof entry.resume === "string" && entry.resume.trim() !== "";
  const problem = resumeRule(job.fitness_score, job.scored_by, hasResume);
  if (problem !== null) refuse(`${job.id}: ${problem}`);

  return hasResume ? { job, resume: entry.resume as string } : { job };
}

/**
 * Check a batch without writing anything.
 *
 * Exported so a caller that assembles entries itself can find out which one is
 * bad and drop that one, rather than losing a whole night's work to a single
 * malformed record. That is NOT a way around the door — `landEvaluations` runs
 * every one of these checks again on whatever survives, and it is the run that
 * writes. Checking twice is cheap; landing unchecked is not possible.
 */
export async function inspectBatch(
  profile: Profile,
  entries: EvaluationEntry[],
): Promise<string[]> {
  const problems: string[] = [];
  const index = await loadProfileIndex(profile.sotPath);
  const signatures = buildSignatures(index.blocks);
  const sotText = await readFile(profile.sotPath, "utf8");
  const sotNumbers = extractNumbers(sotText);

  for (const { job, resume } of entries) {
    for (const id of leftOffCitations(job, index.leaveOff)) {
      problems.push(`${job.id}: cites ${id}, which USER.md's "Leave off resumes and letters" line keeps off every document`);
    }
    for (const q of await researchStampProblems(profile, job)) problems.push(`${job.id}: research — ${q}`);
    if (resume === undefined) continue;
    for (const finding of checkPlacement(resume, index.blocks, signatures).findings) {
      if (finding.severity !== "error") continue;
      problems.push(`${job.id}: guardrail 8 — line ${finding.line}: ${finding.message}`);
    }
    const quoted = extractNumbers(job.job_title ?? "");
    resume.split(/\r?\n/).forEach((rawLine, i) => {
      const line = rawLine.replace(/^\s*\d+[.)]\s+/, "");
      for (const value of extractNumbers(line)) {
        if (sotNumbers.has(value) || quoted.has(value)) continue;
        problems.push(
          `${job.id}: guardrail 5 — line ${i + 1}: "${value}" is not in USER.md: ${line.trim()}`,
        );
      }
    });
    // Guardrail 6: the headline may not claim a level the record does not
    // hold. validate.ts caught this only after landing, and its exit code
    // gates the autopilot, so 21 old "Senior ..." headlines once stopped a
    // whole profile from applying to anything.
    const headline = headlineProblem(resume, sotText);
    if (headline !== null) problems.push(`${job.id}: guardrail 6 — ${headline}`);
    for (const q of resumeQualityProblems(resume, index.blocks)) {
      problems.push(`${job.id}: resume quality — ${q}`);
    }
    for (const q of resumeDocumentProblems(resume, documentContext(sotText, index.blocks), `${job.job_title ?? ""} ${job.company ?? ""}`, freshOptions(job))) {
      problems.push(`${job.id}: resume quality — ${q}`);
    }
  }
  return problems;
}

/**
 * Land a checked batch.
 *
 * Every check runs here whether or not the caller ran `inspectBatch` first, and
 * a failure throws `BatchRefused` before anything is written. Refusing the whole
 * batch rather than the one entry is deliberate and matches every other check
 * in this file — a partially landed batch is the state nobody can reason about
 * afterwards.
 */
/**
 * What a resume body may accompany. Null means the pairing is fine.
 *
 * A model score at or above the threshold must carry one; below it must not.
 * An ESTIMATE (`scored_by` deterministic or unrecorded) never carries one at
 * any score: it queues the role for model scoring, and a tailored document
 * built from keyword overlap is what 1,241 roles got before this rule.
 */
export function resumeRule(score: number, scoredBy: string | undefined, hasResume: boolean): string | null {
  if (isEstimate(scoredBy)) {
    return hasResume
      ? `scored ${score} by an estimate (${scoredBy ?? "unrecorded"}); an estimate does not earn a tailored resume -- a model score does`
      : null;
  }
  if (score >= CONFIG.tailorThreshold && !hasResume) {
    return `scored ${score} (>= ${CONFIG.tailorThreshold}) but has no resume body`;
  }
  if (score < CONFIG.tailorThreshold && hasResume) {
    return `scored ${score} (< ${CONFIG.tailorThreshold}) and must not carry a tailored resume body -- attach a variant from the dashboard instead`;
  }
  return null;
}

/** See LandOptions.keepEvaluation. Undefined stays undefined: unknown never becomes current. */
function keptDigests(
  existing: Record<string, string> | undefined,
  cited: readonly string[],
  current: Record<string, string>,
): Record<string, string> | undefined {
  if (existing === undefined) return undefined;
  const added = hashesForCitations(cited.filter((id) => existing[id] === undefined), current);
  return { ...existing, ...added };
}

export interface LandOptions {
  /**
   * The score was not asked for again; only a document was rewritten
   * (`ai-score --rewrite-failing`). The evaluation keeps the date it was made
   * and the digests it was stamped with. A block cited for the first time gets
   * its digest now, because the new document was just written from it. An
   * evaluation that had no digests keeps none: stamping them now would assert
   * that a score nobody re-judged is current, which CLAUDE.md forbids.
   */
  keepEvaluation?: boolean;
}

export async function landEvaluations(
  profile: Profile,
  parsed: unknown[],
  options: LandOptions = {},
): Promise<LandResult> {
  const entries = parsed.map(checkEntry);

  // The Source of Truth as it stands right now, read once. Two uses: stamping
  // each evaluation with the digest of the blocks it cited, and checking where
  // the resume body puts them.
  const blocks = await loadBlocks(profile.sotPath);
  const currentDigests = digestBlocks(blocks);
  const index = await loadProfileIndex(profile.sotPath);
  const signatures = buildSignatures(index.blocks);

  // The leave-off list, before anything else: an evaluation citing such a block
  // is the evidence its documents are written from. The resume text itself is
  // checked with the other prose checks below (resumeDocumentProblems).
  const leftOff = entries.flatMap(({ job }) => leftOffCitations(job, index.leaveOff).map((id) => `  ${job.id}: ${id}`));
  if (leftOff.length > 0) {
    refuse(`these cite a block USER.md's "Leave off resumes and letters" line keeps off every document:\n${leftOff.join("\n")}`);
  }

  // A research marker is honest only if the notes it names are the notes on
  // file (researchStampProblems). Checked before any prose: a document that
  // claims research it was not written from is refused whatever it says.
  const unresearched: string[] = [];
  for (const { job } of entries) {
    for (const q of await researchStampProblems(profile, job)) unresearched.push(`  ${job.id}: ${q}`);
  }
  if (unresearched.length > 0) {
    refuse(`these name research notes they were not written from -- nothing may stamp a research marker onto a document:\n${unresearched.join("\n")}`);
  }

  // Guardrail 8, at the door prose comes in through.
  const violations: string[] = [];
  for (const { job, resume } of entries) {
    if (resume === undefined) continue;
    for (const finding of checkPlacement(resume, index.blocks, signatures).findings) {
      if (finding.severity !== "error") continue;
      violations.push(`  ${job.id} line ${finding.line}: ${finding.message}`);
    }
  }
  if (violations.length > 0) {
    refuse(`guardrail 8 — coursework and volunteering are never employment:\n${violations.join("\n")}`);
  }

  // Guardrail 5, at the same door. The one exemption is the ad's own title -- a
  // figure the ad itself states is quoted, not invented.
  const sotText = await readFile(profile.sotPath, "utf8");
  const sotNumbers = extractNumbers(sotText);
  const invented: string[] = [];
  for (const { job, resume } of entries) {
    if (resume === undefined) continue;
    const quoted = extractNumbers(job.job_title ?? "");
    resume.split(/\r?\n/).forEach((rawLine, i) => {
      const line = rawLine.replace(/^\s*\d+[.)]\s+/, "");
      for (const value of extractNumbers(line)) {
        if (sotNumbers.has(value) || quoted.has(value)) continue;
        invented.push(`  ${job.id} line ${i + 1}: "${value}" does not appear in USER.md: ${line.trim()}`);
      }
    });
  }
  if (invented.length > 0) {
    refuse(`guardrail 5 — numbers are sacred, and these are not in the Source of Truth:\n${invented.join("\n")}`);
  }

  // Guardrail 6, at the same door: no headline claims a level the record does
  // not hold. Enforced here rather than left to validate.ts because validate's
  // exit code gates the autopilot, and a headline that gets past this point
  // stops every application for the profile until somebody regenerates it.
  const inflated: string[] = [];
  const qualityBlocks = (await loadProfileIndex(profile.sotPath)).blocks;
  for (const { job, resume } of entries) {
    if (resume === undefined) continue;
    const problem = headlineProblem(resume, sotText);
    if (problem !== null) inflated.push(`  ${job.id}: ${problem}`);
    for (const q of resumeQualityProblems(resume, qualityBlocks)) inflated.push(`  ${job.id}: ${q}`);
    for (const q of resumeDocumentProblems(resume, documentContext(sotText, qualityBlocks), `${job.job_title ?? ""} ${job.company ?? ""}`, freshOptions(job))) {
      inflated.push(`  ${job.id}: ${q}`);
    }
  }
  if (inflated.length > 0) {
    refuse(`guardrail 6, and resume quality — none of these may be sent:\n${inflated.join("\n")}`);
  }

  await mkdir(profile.jobsDir, { recursive: true });
  await mkdir(profile.resumesDir, { recursive: true });

  // Resume variants the operator attached, from their own job-meta.json. Read
  // and never written: the file is the dashboard's (CLAUDE.md, Persistence).
  // Only ENOENT is "nothing attached"; an unreadable file stops the batch,
  // because removing a resume on the strength of a parse error is the wrong
  // direction to fail in.
  const variantAttached = new Map<string, string>();
  try {
    const meta = JSON.parse(await readFile(join(dirname(profile.queueFile), "job-meta.json"), "utf8")) as unknown;
    if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) {
      for (const [id, entry] of Object.entries(meta as Record<string, unknown>)) {
        const variant = (entry as { resume_variant?: unknown } | null)?.resume_variant;
        if (typeof variant === "string" && variant.trim() !== "") variantAttached.set(id, variant.trim());
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  // Which track claimed each id, from the queue the pre-filter wrote. Read here
  // rather than taken from the batch, for the reason the job title is read from
  // the raw ad.
  const trackOf = new Map<string, string>();
  try {
    const queue = JSON.parse(await readFile(profile.queueFile, "utf8")) as {
      verdicts?: Array<{ id?: string; track?: string | null }>;
    };
    for (const v of queue.verdicts ?? []) {
      if (typeof v.id === "string" && typeof v.track === "string" && v.track !== "") {
        trackOf.set(v.id, v.track);
      }
    }
  } catch {
    // Nothing to carry. Not an error.
  }

  const lines: string[] = [];
  let tailored = 0;
  for (const { job, resume } of entries) {
    // The ad is the authority on its own facts.
    let ad: RawAd;
    try {
      ad = JSON.parse(await readFile(join(profile.rawDir, `${job.id}.json`), "utf8")) as RawAd;
    } catch {
      refuse(`${job.id}: no raw ad at sync/${profile.slug}/raw/${job.id}.json`);
    }

    const record: JobOpportunity = {
      ...job,
      job_title: ad.job_title,
      company: ad.company,
      location: ad.location,
      salary_range: ad.salary_range,
      url: ad.url,
      date_found: ad.scraped_at,
      scraped_at: ad.scraped_at,
      evaluated_at:
        options.keepEvaluation === true && typeof job.evaluated_at === "string"
          ? job.evaluated_at
          : new Date().toISOString(),
      status: "New Match",
      resume_path: `${job.id}.pdf`,
      sot_block_hashes:
        options.keepEvaluation === true
          ? keptDigests(job.sot_block_hashes, job.source_of_truth_blocks, currentDigests)
          : hashesForCitations(job.source_of_truth_blocks, currentDigests),
      // Taken from the batch when the caller set it, so a tier that is still
      // model work can name itself; "skill" is the default rather than an
      // override. See the CLI's header for the failure this field's absence
      // caused.
      scored_by:
        typeof job.scored_by === "string" && job.scored_by.trim() !== "" ? job.scored_by : "skill",
      // Read off the ad, not off the batch.
      // The student-only rule also reads the `- Graduation:` line; see restricted.ts.
      restricted: detectRestriction(ad.body ?? "", graduationStatus(sotText)) ?? undefined,
      track: trackOf.get(job.id) ?? (await previousTrack(profile.jobsDir, job.id)),
    };

    await writeFile(
      join(profile.jobsDir, `${job.id}.json`),
      JSON.stringify(record, null, 2) + "\n",
      "utf8",
    );
    let removed = 0;
    let attached: string | null = null;
    if (resume !== undefined) {
      await writeFile(
        join(profile.resumesDir, `${job.id}.txt`),
        resume.endsWith("\n") ? resume : `${resume}\n`,
        "utf8",
      );
      tailored += 1;
    } else if ((attached = variantAttached.get(job.id) ?? null) !== null) {
      // The resume on disk is one the operator attached through the dashboard,
      // recorded in their own job-meta.json. It is theirs and it stays.
    } else {
      // An evaluation that earned no resume supersedes whatever resume an
      // earlier evaluation of the same ad left behind. On 26 September 2026
      // four roles rescored below the threshold kept their old "Senior"
      // resumes on disk, and validate went on refusing the whole profile over
      // files no evaluation any longer stood behind. A resume is an artefact
      // of one evaluation; when that evaluation is gone, so is the resume.
      for (const ext of ["txt", "pdf"]) {
        try {
          await rm(join(profile.resumesDir, `${job.id}.${ext}`));
          removed += 1;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
    }
    lines.push(
      `wrote ${job.id} (${record.fitness_score})` +
        (resume === undefined ? " — no resume, below threshold" : "") +
        (removed > 0 ? ` — removed ${String(removed)} superseded resume file(s)` : "") +
        (attached !== null ? ` — left the attached variant "${attached}" alone` : "") +
        (record.restricted ? ` — RESTRICTED [${record.restricted.rule}]` : ""),
    );
    // Advice, printed and never enforced: every refusal has already run above.
    // quality-advice.ts records why none of it may stop an entry landing.
    if (resume !== undefined) {
      for (const advice of resumeAdvice(resume)) lines.push(`  advice: ${describeAdvice(advice)}`);
    }
  }

  return { written: entries.length, tailored, lines };
}
