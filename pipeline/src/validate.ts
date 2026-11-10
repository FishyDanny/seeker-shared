// Pipeline step 5 — mechanically enforce the CLAUDE.md guardrails.
//
// The skill runs its own self-check, but a model checking its own work is not a
// control. This is: it fails the run on contract violations, on citations to
// blocks that do not exist or are still placeholdered, and on any number in a
// generated resume that does not appear in the Source of Truth.
//
// Hand-rolled rather than schema-library-driven, matching the repo's existing
// dependency-light approach. The contract is small and stable enough to encode
// directly, and the error messages can be specific about which guardrail broke.
//
// One deliberate asymmetry: text the OPERATOR typed is checked, but only ever as
// a warning. The CLAUDE.md guardrails bind what this pipeline generates — a
// person writing their own cover letter is entitled to say things this file
// cannot verify, and failing their run over it would be this tool overreaching.
// Silently skipping the check would be worse, though, because "0 errors" would
// then quietly mean "0 errors in the half I looked at".

import { readFile, readdir, access } from "node:fs/promises";
import { isEstimate } from "./scoring/instrument.js";
import { headlineProblem, SENIORITY_WORDS } from "./scoring/resume.js";
import { dirname, join } from "node:path";
import { loadProfile } from "./profile.js";
import { CONFIG } from "./config.js";
import { extractNumbers, loadBlocks } from "./sot.js";
import { coerceRecord, mergeLetter, readEdits } from "./cover-letter.js";
import { letterClaimRecord, type LetterClaimRecord } from "./land/document-quality.js";
import { figureKeys, letterNumberProblems, letterRecord } from "./land/letter-numbers.js";
import { describeTell, findTells } from "./ai-tells.js";
import { describeAdvice, letterAdvice, resumeAdvice, summariseAdvice, type QualityAdvice } from "./quality-advice.js";
import { LETTER_SHAPES, slotCount } from "./letter-shapes.js";
import { loadProfileIndex } from "./scoring/profile-index.js";
import { buildSignatures, checkEntryLabels, checkExperienceEntries, checkPlacement } from "./guardrail8.js";
import { buildStaleReport, summariseStale } from "./stale.js";
import { loadEnv } from "./env.js";
import { preparingRoute } from "./model-route.js";
import { freshDocuments, replacedParagraphs, sendsOnlyFreshDocuments } from "./research/fresh.js";
import { ledgerSyncConfigured } from "./apply/ledger-sync.js";
import type { AchievementBlock, JobOpportunity, ValidationIssue } from "./types.js";

const VALID_STATUSES = new Set(["New Match", "Applied", "Interviewing", "Archived"]);

// The seed data ships against an unfilled USER.md, so every block it cites is
// still placeholdered. Demoting those to warnings lets `npm run seed` produce a
// working dashboard without weakening the check for real pipeline output.
const ALLOW_PLACEHOLDERS = process.argv.includes("--allow-placeholders");
const placeholderSeverity: ValidationIssue["severity"] = ALLOW_PLACEHOLDERS
  ? "warning"
  : "error";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Contract checks against schema/job.schema.json, expressed directly. */
function checkContract(file: string, data: unknown, issues: ValidationIssue[]): boolean {
  const err = (message: string): void => {
    issues.push({ file, severity: "error", message });
  };

  if (!isRecord(data)) {
    err("not a JSON object");
    return false;
  }

  const requiredStrings = [
    "id",
    "job_title",
    "company",
    "url",
    "date_found",
    "gap_analysis",
    "resume_path",
  ];
  for (const key of requiredStrings) {
    const value = data[key];
    if (typeof value !== "string" || value.trim() === "") {
      err(`${key} must be a non-empty string`);
    }
  }

  const score = data.fitness_score;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100) {
    err("fitness_score must be an integer between 0 and 100");
  }

  if (!Array.isArray(data.source_of_truth_blocks)) {
    err("source_of_truth_blocks must be an array");
  }

  const points = data.talking_points;
  if (!Array.isArray(points)) {
    err("talking_points must be an array");
  } else {
    // At least one, at most three. This demanded EXACTLY three until
    // 24 August 2026, and that is a loosening worth stating plainly.
    //
    // Three was never the guardrail. Guardrail 3 is that every talking point
    // cites a block that backs it, and that is checked per point below and in
    // `checkCitations` -- untouched, and still an error. The count was a shape
    // the skill's output happened to have.
    //
    // Requiring it meant a profile with fewer than three usable entries could
    // never pass, and that is every new account until it has three. The
    // deterministic scorer takes `chosen.slice(0, 3)`, so a profile with one
    // entry produced one point and a validate error -- and `pi-daily.sh` stops
    // the whole night on a non-zero validate. So a friend who filled in one job
    // got scored roles, a red GUARDRAIL VIOLATION, and nothing ever applied for.
    //
    // Padding to three would have been worse: the same entry cited three times,
    // or points invented to fill a count.
    if (points.length === 0) {
      err("talking_points must contain at least one entry");
    } else if (points.length > 3) {
      err(`talking_points must contain at most 3 entries, found ${points.length}`);
    }
    points.forEach((point: unknown, i: number) => {
      if (!isRecord(point)) {
        err(`talking_points[${i}] is not an object`);
        return;
      }
      for (const key of ["pain_point", "evidence_block_id", "pitch"]) {
        if (typeof point[key] !== "string" || (point[key] as string).trim() === "") {
          err(`talking_points[${i}].${key} must be a non-empty string`);
        }
      }
    });
  }

  if (data.status !== undefined && !VALID_STATUSES.has(String(data.status))) {
    err(`status "${String(data.status)}" is not a valid pipeline status`);
  }

  return issues.filter((i) => i.file === file && i.severity === "error").length === 0;
}

/** Guardrails 1-3: citations must resolve to available Source of Truth blocks. */
function checkCitations(
  file: string,
  job: JobOpportunity,
  byId: Map<string, AchievementBlock>,
  issues: ValidationIssue[],
): void {
  const cited = new Set<string>(job.source_of_truth_blocks);

  for (const id of job.source_of_truth_blocks) {
    const block = byId.get(id);
    if (block === undefined) {
      issues.push({
        file,
        severity: "error",
        message: `source_of_truth_blocks cites "${id}", which is not in profile/USER.md`,
      });
      continue;
    }
    if (!block.available) {
      issues.push({
        file,
        severity: placeholderSeverity,
        message:
          `source_of_truth_blocks cites "${id}", which still has unfilled ` +
          `placeholders (${block.placeholders.join(", ")}) and is UNAVAILABLE`,
      });
    }
  }

  job.talking_points.forEach((point, i) => {
    const block = byId.get(point.evidence_block_id);
    if (block === undefined) {
      issues.push({
        file,
        severity: "error",
        message: `talking_points[${i}] cites "${point.evidence_block_id}", which does not exist`,
      });
      return;
    }
    if (!block.available) {
      issues.push({
        file,
        severity: placeholderSeverity,
        message: `talking_points[${i}] cites "${point.evidence_block_id}", which is UNAVAILABLE`,
      });
    }
    if (!cited.has(point.evidence_block_id)) {
      issues.push({
        file,
        severity: "error",
        message:
          `talking_points[${i}] cites "${point.evidence_block_id}" but it is missing ` +
          "from source_of_truth_blocks, breaking the audit trail",
      });
    }
  });
}

/**
 * Guardrail 5: numbers are sacred. Every numeric token in the generated resume
 * must appear in the Source of Truth. Leading list markers are stripped first so
 * ordinary numbered bullets do not read as invented metrics.
 *
 * `quotedNumbers` carries the figures that appear in the ad's own job title. The
 * resume's second line is the target title, which `resume.ts` mirrors from the
 * ad, so an ad called "ASIC 2027 Graduate Program" puts a 2027 on the page that
 * no Source of Truth will ever contain. That is a number quoted from the
 * employer, not a claim about the candidate, and guardrail 5 exists to stop the
 * second thing — it protects achievement metrics from inflation. Failing the run
 * over the name of the program being applied to trains the operator to ignore a
 * red validate, which costs more than it saves.
 *
 * The exemption is deliberately narrow: only figures already present in that
 * specific ad's title are spared, so a fabricated metric in a bullet is caught
 * exactly as before even when the ad's title happens to contain a year.
 */
function checkResumeNumbers(
  file: string,
  resumeText: string,
  sotNumbers: Set<string>,
  issues: ValidationIssue[],
  quotedNumbers: ReadonlySet<string> = new Set<string>(),
): void {
  const lines = resumeText.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/^\s*\d+[.)]\s+/, "");
    for (const value of extractNumbers(line)) {
      if (sotNumbers.has(value)) continue;
      if (quotedNumbers.has(value)) continue;
      issues.push({
        file,
        severity: "error",
        message:
          `resume line ${index + 1} contains "${value}", which does not appear in ` +
          `profile/USER.md — invented figures are forbidden: ${line.trim()}`,
      });
    }
  });
}

/**
 * Guardrail 6 on the one line it was never checked on. The resume's second
 * line is the headline, mirrored from the ad. A seniority word in it that no
 * `Role:` line in USER.md holds is a title the record never held.
 * Null means fine.
 */
// The rule itself lives beside SENIORITY_WORDS in scoring/resume.ts, and the
// landing step enforces it at the door; re-exported so callers of validate
// keep their import.
export { headlineProblem };

const PLACEHOLDER_TOKEN = /\[[A-Z][A-Z0-9_]*\]/;

function checkResumePlaceholders(file: string, text: string, issues: ValidationIssue[]): void {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = PLACEHOLDER_TOKEN.exec(line);
    if (match !== null) {
      issues.push({
        file,
        severity: placeholderSeverity,
        message: `line ${index + 1} contains unresolved placeholder token "${match[0]}": ${line.trim()}`,
      });
    }
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const blocks = await loadBlocks(profile.sotPath);
  const byId = new Map<string, AchievementBlock>(blocks.map((b) => [b.id, b]));
  const sotText = await readFile(profile.sotPath, "utf8");
  const sotNumbers = extractNumbers(sotText);

  // Guardrail 8 needs the parsed blocks rather than the raw ones — it is the
  // declared `Section:` (or the `block:work-*` prefix that implies one) that says
  // whether a block is employment, and only the profile index reads those.
  const index = await loadProfileIndex(profile.sotPath);
  const signatures = buildSignatures(index.blocks);
  // A letter's figures are read as the letter door reads them (land/letter-numbers.ts).
  const letterFigures = letterRecord(sotText, index.blocks);
  // What a letter's claims of time are read against, from the blocks it cites:
  // a length their dated ranges license states its count too (the figure rule).
  const citedClaims = (cited: readonly string[]): LetterClaimRecord => letterClaimRecord(index.blocks, { cited });

  let files: string[];
  try {
    files = (await readdir(profile.jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    console.log(`validate [${profile.slug}]: no jobs directory yet, nothing to check`);
    return;
  }

  if (files.length === 0) {
    console.log(`validate [${profile.slug}]: no evaluations to check`);
    return;
  }

  const issues: ValidationIssue[] = [];

  // Which role claims which resume filename, so a collision is caught across the
  // whole directory rather than only within one file.
  const resumeOwners = new Map<string, string>();

  // Quality advice, collected and summarised at the end rather than reported
  // per file. It is advice, not a guardrail: see quality-advice.ts for why none
  // of it may raise this file's exit code.
  const resumeQuality = new Map<string, QualityAdvice[]>();
  const letterQuality = new Map<string, QualityAdvice[]>();

  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8"));
    } catch (err: unknown) {
      issues.push({ file, severity: "error", message: `unparseable JSON: ${String(err)}` });
      continue;
    }

    if (!checkContract(file, parsed, issues)) continue;
    const job = parsed as JobOpportunity;

    const expectedId = file.slice(0, -5);
    if (job.id !== expectedId) {
      issues.push({
        file,
        severity: "error",
        message: `id "${job.id}" does not match filename "${expectedId}"`,
      });
    }
    // `resume_path` used to be required to equal `<id>.pdf`. It no longer is:
    // the rendered PDF is named for the person who reads it
    // (`Sam-Example-Net-Developer-Allied-Credit.pdf`), because the filename is
    // uploaded verbatim and appears in the recruiter's document list.
    //
    // What is checked instead is the invariant that convention was standing in
    // for, and it is the stronger of the two: the name must be a plain PDF
    // filename with no path in it, and no two roles may claim the same file. A
    // shared name is not cosmetic — the driver attaches by name, so the second
    // application would upload the first one's resume.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/.test(job.resume_path)) {
      issues.push({
        file,
        severity: "error",
        message:
          `resume_path "${job.resume_path}" is not a plain PDF filename. It is used as a ` +
          `filename directly, so it may not contain a path separator.`,
      });
    } else {
      const owner = resumeOwners.get(job.resume_path.toLowerCase());
      if (owner !== undefined && owner !== job.id) {
        issues.push({
          file,
          severity: "error",
          message:
            `resume_path "${job.resume_path}" is also claimed by "${owner}". Two roles sharing ` +
            `one resume file means one of them uploads the other's document.`,
        });
      } else {
        resumeOwners.set(job.resume_path.toLowerCase(), job.id);
      }
    }

    checkCitations(file, job, byId, issues);

    const resumeTxt = join(profile.resumesDir, `${job.id}.txt`);
    if (!(await exists(resumeTxt))) {
      // Below the tailoring threshold a missing body is the intended state, not a
      // gap: the operator attaches a pre-written variant if they decide to apply.
      // Warning on it anyway would bury the cases that matter under a hundred
      // notices about roles nobody will pursue.
      if (job.fitness_score >= CONFIG.tailorThreshold && !isEstimate(job.scored_by)) {
        issues.push({
          file,
          severity: "warning",
          message:
            `scored ${job.fitness_score} (>= ${CONFIG.tailorThreshold}) but has no resume body ` +
            `at sync/${profile.slug}/resumes/${job.id}.txt — dashboard will show "Resume pending"`,
        });
      }
    } else {
      const resumeText = await readFile(resumeTxt, "utf8");
      // Estimates' resumes are never sent, and every over-length resume on the
      // first run was one, so advising on them is noise.
      if (!isEstimate(job.scored_by)) resumeQuality.set(job.id, resumeAdvice(resumeText));
      checkResumeNumbers(
        file,
        resumeText,
        sotNumbers,
        issues,
        new Set(extractNumbers(job.job_title ?? "")),
      );
      checkResumePlaceholders(file, resumeText, issues);
      {
        // An error for a model-scored document, which can be sent; a warning
        // for an estimate's, which the autopilot never sends and which score.ts
        // no longer writes. Grading them alike would stop every night over the
        // 21 keyword-built headlines already on disk.
        const problem = headlineProblem(resumeText, sotText);
        if (problem !== null) {
          issues.push({ file, severity: isEstimate(job.scored_by) ? "warning" : "error", message: problem });
        }
      }

      // Guardrail 8, over what is already on disk.
      //
      // An error, unlike every other check added to this file since it was
      // written, and the reason is worth being explicit about because errors
      // here stop a night's applications. Guardrail 8 is a guardrail: CLAUDE.md
      // names coursework under EXPERIENCE as fabrication "even when every fact
      // inside the block is true". That is a false statement to an employer,
      // which is the line this file already draws between an error and a
      // warning — a wrong number errors, a stylistic tell warns.
      //
      // What made it a comment rather than a check was that nothing could see a
      // heading. `guardrail8.ts` can, and attributes an entry line to a block
      // only when a phrase unique to that block appears in it, so a line it
      // cannot place with confidence is counted as unchecked rather than
      // guessed at. Measured over danny's 653 resume bodies that produced 19
      // findings, every one a real misplacement.
      for (const finding of checkPlacement(resumeText, index.blocks, signatures).findings) {
        // An estimate's resume is never sent, and neither is a restricted
        // role's (the autopilot counts it apart and the hand-over list leaves it
        // off), so their findings are warnings, as the headline rule above
        // grades an estimate's. When attribution was fixed on 16 October 2026
        // five estimate and three restricted resumes surfaced, and an error over
        // them would have stopped every night over documents nothing sends. The
        // doors still refuse each at send if a restriction is ever lifted.
        const unsendable = isEstimate(job.scored_by) || job.restricted !== undefined;
        const severity = finding.severity === "error" && unsendable ? "warning" : finding.severity;
        issues.push({ file, severity, message: finding.message });
      }
      // The second half of the guardrail — naming the course, marking unpaid
      // work as unpaid — stays a warning. A correctly placed entry that does not
      // name its course is incomplete, not false, and the fix is a word in the
      // operator's own Role line rather than a regenerated document.
      for (const finding of checkEntryLabels(resumeText, index.blocks, signatures)) {
        issues.push({ file, severity: finding.severity, message: finding.message });
      }
      // A job under EXPERIENCE that no paid role traces to (16 October 2026).
      // A warning over what is on disk: both doors and the autopilot's
      // send-time check refuse it, so it cannot be sent, and an error here
      // would stop every night over documents nothing will send.
      for (const finding of checkExperienceEntries(resumeText, index.blocks)) {
        issues.push({ file, severity: "warning", message: finding.message });
      }
    }
  }

  // ---------------------------------------------------------------------
  // Cover letters
  // ---------------------------------------------------------------------
  let letterFiles: string[] = [];
  try {
    letterFiles = (await readdir(profile.coverLettersDir)).filter((f) => f.endsWith(".json"));
  } catch {
    // A profile with no generated letters yet is normal.
  }

  const edits = await readEdits(profile.coverLetterEditsFile);
  /** Letters written to a shape's former paragraph count, by shape. */
  const formerShape = new Map<string, number>();
  // Whether this host sends a letter written before research at all, decided
  // exactly as apply.ts decides it for the autopilot: a host that prepares just
  // in time sends only documents written from the role's current notes
  // (research/fresh.ts), so an old-style letter on its disk is never sent.
  loadEnv();
  const sendsOnlyFresh = sendsOnlyFreshDocuments({ worker: ledgerSyncConfigured(), route: preparingRoute(profile.slug) });

  for (const letterFile of letterFiles) {
    const label = `cover-letters/${letterFile}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(profile.coverLettersDir, letterFile), "utf8"));
    } catch (err: unknown) {
      issues.push({ file: label, severity: "error", message: `unparseable JSON: ${String(err)}` });
      continue;
    }

    const record = coerceRecord(parsed);
    if (record === null) {
      issues.push({
        file: label,
        severity: "error",
        message:
          "not a valid cover letter — needs id, sender { name, contact }, paragraphs[] " +
          "and source_of_truth_blocks[], and, if present, employer_facts[] of { id, quote, url }",
      });
      continue;
    }

    const expectedId = letterFile.slice(0, -5);
    if (record.id !== expectedId) {
      issues.push({
        file: label,
        severity: "error",
        message: `id "${record.id}" does not match filename "${expectedId}"`,
      });
    }

    // Guardrail 3: the letter's evidence trail resolves, same as a resume's.
    for (const id of record.source_of_truth_blocks) {
      const block = byId.get(id);
      if (block === undefined) {
        issues.push({
          file: label,
          severity: "error",
          message: `source_of_truth_blocks cites "${id}", which is not in profile/USER.md`,
        });
        continue;
      }
      if (!block.available) {
        issues.push({
          file: label,
          severity: placeholderSeverity,
          message: `source_of_truth_blocks cites "${id}", which is UNAVAILABLE`,
        });
      }
    }

    // Guardrail 5 over the generated prose: errors, exactly as for a resume —
    // including the ad's own title as quoted figures, which this omitted until
    // 23 September 2026 while the comment above it claimed the parity.
    //
    // The asymmetry stopped a night's applications every night it occurred. A
    // resume may carry "2027" because `resume.ts` mirrors the ad's title into
    // the target-title line and the exemption covers it; a letter opening "This
    // application is for the 2027 Graduate Program at ASIC" is the same number,
    // quoted from the same place, for the same reason — and it was an error. On
    // the live Pi that produced eight of them in one run, `validate` exited 1,
    // and `pi-daily.sh` stops the whole profile on that exit code, so the
    // autopilot never ran and nothing was sent. Graduate programs are named by
    // year, so this recurred nightly.
    //
    // The exemption stays exactly as narrow as it is for resumes: only figures
    // already in that specific ad's title are spared. A number the letter took
    // from the ad's *body* — "0-3 years' experience" — is still an error, and
    // should be, because that is the shape a claim about the candidate takes.
    //
    // The same check the door runs (land/letter-numbers.ts), over the greeting
    // and the sign-off too: every figure is the record's or the title's, and a
    // sentence naming the employer carries only the title's. Since 22 October
    // 2026 (final review B, round 3) a fact stored on the letter supplies no
    // figure: a letter states none of the employer's.
    //
    // Graded by whether the letter can be sent (final review B follow-up, 22
    // October 2026). The rule grew stricter that day (one rule for every
    // sentence whatever the letter cites, figures read with their magnitude and
    // words), and it is read over every letter already on disk, while
    // `pi-daily.sh` stops a whole night when this exits non-zero. A letter
    // written before research (no digest and no facts) is never sent from a
    // host that prepares just in time: the freshness gate refuses it. There its
    // findings are warnings. A letter written from research notes, or one
    // carrying facts with no digest (edited on disk), stays an error, and so
    // does an old-style letter on a host that would send it. The send-time
    // check is untouched: it refuses what is false whatever a letter's age.
    //
    // Round 2 (N3): "never sent" is asked of the freshness function the
    // autopilot itself uses (research/fresh.ts). An old-style letter edited by
    // hand was graded never sent while a greeting-only edit made it fresh, and
    // so sent. One whose paragraphs he replaced is sent too, but as his text,
    // which is checked below as his; its generated paragraphs are never sent,
    // and grading them as errors would stop a night over words nobody sends.
    //
    // Round 3: replaced means his paragraphs differ from these, as freshness
    // reads it (`replacedParagraphs`). The dashboard's Save sends the
    // paragraphs untouched with a greeting he fixed, and those paragraphs print.
    // No stored fact is a source of a figure any more: a letter states none of
    // the employer's.
    const oldStyle = record.research_digest === undefined && (record.employer_facts ?? []).length === 0;
    // Round 4 (R3-6): and not paragraphs of a letter this one replaced, which a
    // dashboard Save made before the rewrite still holds.
    // And not a Save made before the letter was last written (the B4 follow-up).
    const paragraphsReplaced = replacedParagraphs(edits[record.id], record.paragraphs, record.generated_history ?? [], record.generated_at);
    let unsendable = false;
    let why = "";
    if (oldStyle && paragraphsReplaced) {
      unsendable = true;
      why = "replaced by his own edit, so this host never sends these paragraphs";
    } else if (oldStyle && sendsOnlyFresh) {
      const score = await readFile(join(profile.jobsDir, `${record.id}.json`), "utf8").then(
        (text) => (JSON.parse(text) as { fitness_score?: number }).fitness_score ?? 0,
        () => 0,
      );
      unsendable = !(await freshDocuments(dirname(profile.jobsDir), record.id, score >= CONFIG.coverLetterThreshold)).fresh;
      why = "written before research, so this host never sends it";
    }
    for (const message of letterNumberProblems(
      record.paragraphs,
      { record: letterFigures, title: figureKeys(record.job_title ?? ""), employer: record.company, claims: citedClaims(record.source_of_truth_blocks) },
      { greeting: record.greeting, signOff: record.sign_off },
    )) {
      issues.push(
        unsendable
          ? { file: label, severity: "warning", message: `${why}: ${message}` }
          : { file: label, severity: "error", message },
      );
    }
    checkResumePlaceholders(label, [record.greeting, ...record.paragraphs, record.sign_off].join("\n"), issues);

    // The recorded shape, where one is recorded. Warnings, both of them.
    //
    // The first version made an unknown shape an error, and that was the same
    // mistake the tells check was written to avoid two screens further down. An
    // error here returns non-zero, and non-zero from this file stops the whole
    // run in scripts/pi-daily.sh with "GUARDRAIL VIOLATION" and sends nothing
    // that night. A shape is a label on the argument, not a claim made to an
    // employer: a mistyped one describes good prose badly, and stopping a day's
    // applications over it is out of all proportion.
    //
    // The line this file draws for letters is worth stating, because it is the
    // one that keeps the exit code meaningful. An error is a guardrail
    // violation — a number that is not in USER.md, a block that does not
    // resolve. Everything else is a warning. `write-cover-letters.ts` refuses
    // both of these outright, which is where a fix costs seconds, and is the
    // only way an unknown shape reaches disk short of a hand edit.
    //
    // A letter with no shape at all is not reported. Every letter written before
    // 9 August 2026 is in that state, and 71 warnings saying so on every run is
    // how a report stops being read.
    if (record.shape !== undefined) {
      const slots = slotCount(record.shape);
      if (slots === null) {
        issues.push({
          file: label,
          severity: "warning",
          message:
            `records shape "${record.shape}", which is not in letter-shapes.ts — nobody can ` +
            "review the letter against a structure that does not exist",
        });
      } else if (record.paragraphs.length === LETTER_SHAPES[record.shape]?.formerSlotCount) {
        // early-career went from five slots to four on 16 October 2026, and
        // about two thousand letters on the Pi were written to five. One
        // summary line below rather than a warning each, for the reason the
        // 71 shapeless letters above are not reported.
        formerShape.set(record.shape, (formerShape.get(record.shape) ?? 0) + 1);
      } else if (record.paragraphs.length !== slots) {
        issues.push({
          file: label,
          severity: "warning",
          message:
            `records shape "${record.shape}" (${slots} slots) but has ` +
            `${record.paragraphs.length} paragraph(s) — the label may no longer describe the letter`,
        });
      }
    }

    // House style, over what is already on disk. Warnings, and deliberately so.
    //
    // Style is not a guardrail. A wrong number is a false statement to an
    // employer; "furthermore" is embarrassing. This file's exit code gates the
    // autopilot in scripts/pi-daily.sh, so promoting a stylistic tell to an
    // error would let one stray adverb in one letter stop a night's
    // applications — and the cost of that is not paid by whoever wrote the
    // adverb. write-cover-letters.ts refuses a batch outright, which is where
    // the rule belongs, because that is the door prose comes in through and
    // rewriting a sentence there costs nothing.
    letterQuality.set(
      record.id,
      letterAdvice({ greeting: record.greeting, paragraphs: record.paragraphs, company: record.company }),
    );
    for (const tell of findTells([record.greeting, ...record.paragraphs, record.sign_off].join("\n\n"))) {
      issues.push({
        file: label,
        severity: "warning",
        message: `reads as model-written: ${describeTell(tell)}`,
      });
    }

    // The same check over what the operator typed, as warnings only. See the
    // header comment: this is their letter, and this is a heads-up, not a veto.
    const merged = mergeLetter(record, edits[record.id]);
    if (merged.edited) {
      for (const message of letterNumberProblems(
        merged.content.paragraphs,
        { record: letterFigures, title: figureKeys(merged.content.job_title ?? ""), employer: merged.content.company, claims: citedClaims(record.source_of_truth_blocks) },
        { greeting: merged.content.greeting, signOff: merged.content.sign_off },
      )) {
        issues.push({ file: label, severity: "warning", message: `operator-edited text: ${message}` });
      }
    }
  }

  for (const [shape, count] of formerShape) {
    issues.push({
      file: "cover-letters",
      severity: "warning",
      message:
        `${String(count)} "${shape}" letter(s) have ${String(LETTER_SHAPES[shape]?.formerSlotCount)} paragraphs, the shape's ` +
        `count before 16 October 2026 (now ${String(slotCount(shape))}). They still read as written; new ones are refused at five.`,
    });
  }

  for (const id of Object.keys(edits)) {
    if (!letterFiles.includes(`${id}.json`)) {
      issues.push({
        file: "cover-letter-edits.json",
        severity: "warning",
        message: `holds edits for "${id}", which has no generated letter — the edits are stranded`,
      });
    }
  }

  // Variants are resume bodies too, and the riskiest ones: written once and
  // reused across every role the operator attaches them to, so a bad figure here
  // ships a hundred times instead of once.
  let variants: string[] = [];
  try {
    variants = (await readdir(profile.variantsDir)).filter((f) => f.endsWith(".txt"));
  } catch {
    // A profile with no variants yet is normal.
  }
  for (const variant of variants) {
    const label = `resume-variants/${variant}`;
    const text = await readFile(join(profile.variantsDir, variant), "utf8");
    checkResumeNumbers(label, text, sotNumbers, issues);
    checkResumePlaceholders(label, text, issues);
    // The same placement check, and here it matters more than anywhere else: a
    // variant is attached to every role the operator decides it fits, so one
    // misplaced entry ships repeatedly rather than once.
    for (const finding of checkPlacement(text, index.blocks, signatures).findings) {
      issues.push({ file: label, severity: finding.severity, message: finding.message });
    }
    for (const finding of checkEntryLabels(text, index.blocks, signatures)) {
      issues.push({ file: label, severity: finding.severity, message: finding.message });
    }
    // A variant ships to every role it is attached to, so here it is an error.
    for (const finding of checkExperienceEntries(text, index.blocks)) {
      issues.push({ file: label, severity: "error", message: finding.message });
    }
    // Quality advice per variant, in full: a variant ships to every role it is
    // attached to, so a weak line in one is worth reading individually. Always
    // a warning, never an error.
    for (const advice of resumeAdvice(text)) {
      issues.push({ file: label, severity: "warning", message: `quality — ${describeAdvice(advice)}` });
    }
  }

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");

  for (const issue of issues) {
    const label = issue.severity === "error" ? "ERROR" : "warn ";
    console.log(`${label} ${issue.file}: ${issue.message}`);
  }

  // Staleness, as a summary and never as a per-file warning.
  //
  // Reported rather than enforced. An artefact that cites a block whose text has
  // since changed may be asserting a superseded job title, or may be unaffected
  // by an edit two fields away — nothing here can tell which, and treating the
  // first case as an error would stop a night's applications over a typo fix.
  // `npm run stale` is where the detail lives.
  //
  // Kept to a summary for the reason the shape check is not reported on the 71
  // letters that predate it: a run that prints a thousand warnings has stopped
  // being read, and the artefacts predating digest recording are exactly that
  // numerous.
  // Quality advice over generated documents, as one summary line per kind. The
  // detail is in `npm run quality`, for the reason staleness is summarised just
  // below: a thousand per-file notes would bury the errors that matter.
  const qualityKinds: [string, Map<string, QualityAdvice[]>][] = [
    ["resumes", resumeQuality],
    ["cover letters", letterQuality],
  ];
  for (const [kind, advice] of qualityKinds) {
    const summary = summariseAdvice(advice);
    if (summary.affected === 0) continue;
    console.log(
      `note  quality: ${String(summary.affected)} of ${String(summary.documents)} ${kind} carry advice ` +
        `(${summary.counts.map(([check, n]) => `${check} ${String(n)}`).join(", ")}). ` +
        `Run "npm run quality -- --profile ${profile.slug} --all" for the list.`,
    );
  }

  const staleness = await buildStaleReport(profile);
  const staleLines = summariseStale(staleness);
  const staleCount = staleness.findings.filter((f) => f.verdict === "stale").length;
  if (staleCount > 0) {
    console.log(
      `warn  Source of Truth: ${staleCount} artefact(s) cite a block that has changed since ` +
        `they were written. Run "npm run stale -- --profile ${profile.slug}" for the list.`,
    );
  }
  for (const line of staleLines) console.log(`      ${line}`);

  const unavailable = blocks.filter((b) => !b.available);
  if (unavailable.length > 0) {
    console.log(
      `note: ${unavailable.length} block(s) unavailable pending placeholders: ` +
        unavailable.map((b) => b.id).join(", "),
    );
  }

  console.log(
    `validate [${profile.slug}]: ${files.length} evaluation(s), ${letterFiles.length} cover ` +
      `letter(s), ${variants.length} variant(s), ${errors.length} error(s), ` +
      `${warnings.length} warning(s)`,
  );

  if (errors.length > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("validate failed:", err);
  process.exit(1);
});
