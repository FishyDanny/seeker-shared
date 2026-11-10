// Structural audit of a profile's sync directory.
//
// validate.ts checks the *content* of an evaluation against the Source of Truth.
// This checks the *shape* of the handoff directory: that every artefact the
// pipeline writes has the counterparts it implies. A job JSON with no PDF, a
// queue verdict for an ad that is no longer on disk, or a status override
// pointing at a deleted job are all silent failures — nothing crashes, the
// dashboard just quietly shows less than it should.
//
// Run:  npm run audit -- --profile <slug>
//
// Exits 0 on a clean directory, 1 if anything is inconsistent. Findings that are
// expected for seed data are reported as notes rather than problems.

import { existsSync } from "node:fs";
import { isEstimate } from "./scoring/instrument.js";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { SYNC_DIR } from "./paths.js";
import { listProfiles, resolveSlug } from "./profile.js";
import { CONFIG } from "./config.js";

interface QueueFile {
  pass?: string[];
  reject?: string[];
  duplicates?: { primary: string; copies: string[] }[];
}

export interface ProfileInventory {
  raw: Set<string>;
  jobs: Set<string>;
  pdfs: Set<string>;
  /** Resume FILES nothing claims, by filename rather than by ad id. */
  orphanResumes: Set<string>;
  texts: Set<string>;
  queued: Set<string>;
  overrides: Set<string>;
  /** Job ids with at least one logged message. */
  correspondence: Set<string>;
  /** Job ids with at least one ticked or dismissed action. */
  actions: Set<string>;
  /** Job ids carrying operator-entered priority, deadline or notes. */
  meta: Set<string>;
  /** Generated cover letters, and the PDFs rendered from them. */
  letters: Set<string>;
  letterPdfs: Set<string>;
  /** Job ids the operator has edited a cover letter for. */
  letterEdits: Set<string>;
  /**
   * The duplicate groups dedupe recorded, each as its listings with the
   * primary first. One group is one role.
   */
  duplicateGroups: string[][];
  /**
   * Ids scoring at or above the tailoring threshold. Only these are expected to
   * carry a resume and a cover letter, so the missing-artefact findings are
   * scoped to them rather than to every ad on the board.
   */
  shortlisted: Set<string>;
  /**
   * Ids scoring at or above the cover-letter threshold: the only ones a letter
   * is written for. Separate from `shortlisted` because the two thresholds
   * differ -- tailoring at 25 and letters at 60 made every role between them
   * a "missing letter" (1,540 on 2 October 2026).
   */
  letterShortlisted: Set<string>;
}

export interface Finding {
  label: string;
  ids: string[];
  /** A note explains an expected asymmetry; a problem fails the run. */
  severity: "problem" | "note";
  explanation: string;
}

/**
 * The ad ids whose rendered resume is actually on disk.
 *
 * Keyed by id so it can be compared with everything else here, and resolved by
 * reading the name each evaluation recorded. Nothing reconstructs the filename:
 * a second implementation of that rule would be a second answer to "which file
 * goes to this employer".
 */
/**
 * Resume files on disk that no evaluation claims.
 *
 * The genuine orphan check, and it has to be separate from the one above: that
 * one is keyed by ad id so it can be compared with the rest of the inventory,
 * and a set of ids derived FROM the evaluations can never contain one the
 * evaluations do not have. Asking it to would be a check that cannot fail.
 */
async function orphanedResumeFiles(jobsDir: string, resumesDir: string): Promise<Set<string>> {
  let onDisk: string[];
  try {
    onDisk = (await readdir(resumesDir)).filter((f) => f.endsWith(".pdf"));
  } catch {
    return new Set();
  }
  const claimed = new Set<string>();
  try {
    for (const file of (await readdir(jobsDir)).filter((f) => f.endsWith(".json"))) {
      try {
        const e = JSON.parse(await readFile(join(jobsDir, file), "utf8")) as {
          resume_path?: unknown;
        };
        if (typeof e.resume_path === "string" && e.resume_path.trim() !== "") {
          claimed.add(e.resume_path.trim());
        }
      } catch {
        // Reported by its own finding.
      }
    }
  } catch {
    // No evaluations at all: then every file is unclaimed, which is true and is
    // what the caller should see.
  }
  return new Set(onDisk.filter((f) => !claimed.has(f)));
}

async function renderedResumes(jobsDir: string, resumesDir: string): Promise<Set<string>> {
  const out = new Set<string>();
  let files: string[];
  try {
    files = (await readdir(jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return out;
  }
  for (const file of files) {
    try {
      const evaluation = JSON.parse(await readFile(join(jobsDir, file), "utf8")) as {
        resume_path?: unknown;
      };
      const named = typeof evaluation.resume_path === "string" ? evaluation.resume_path.trim() : "";
      if (named === "") continue;
      // The recorded name, checked against the disk. An evaluation naming a
      // file that is not there is a missing render, which is what the finding
      // above is for -- so it must not be counted as present.
      if (existsSync(join(resumesDir, named))) out.add(file.slice(0, -".json".length));
    } catch {
      // An unreadable evaluation is reported by its own finding.
    }
  }
  return out;
}

async function idsIn(dir: string, extension: string): Promise<Set<string>> {
  try {
    const files = await readdir(dir);
    return new Set(
      files.filter((f) => f.endsWith(extension)).map((f) => f.slice(0, -extension.length)),
    );
  } catch {
    // A directory the pipeline has not written yet is empty, not broken.
    return new Set();
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Ids whose evaluation scores at or above the tailoring threshold.
 *
 * An unreadable or unscored evaluation is treated as below the line. That is the
 * quiet direction to fail: it drops the id out of the artefact expectations here,
 * where validate.ts is already going to reject the file loudly for being
 * malformed.
 */
async function shortlistedIn(dir: string, threshold: number): Promise<Set<string>> {
  const out = new Set<string>();
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return out;
  }
  for (const file of files) {
    const job = await readJson<{ fitness_score?: unknown; scored_by?: unknown }>(join(dir, file));
    const score = job?.fitness_score;
    // An estimate is not shortlisted. Counting them reported 1,265 "shortlisted
    // evaluations with no cover letter", almost all keyword false positives.
    if (isEstimate(typeof job?.scored_by === "string" ? job.scored_by : undefined)) continue;
    if (typeof score === "number" && score >= threshold) out.add(file.slice(0, -5));
  }
  return out;
}

async function inventory(slug: string): Promise<ProfileInventory> {
  const root = join(SYNC_DIR, slug);

  const queue = await readJson<QueueFile>(join(root, "queue.json"));
  const overrides = await readJson<Record<string, unknown>>(
    join(root, "status-overrides.json"),
  );
  const correspondence = await readJson<Record<string, unknown[]>>(
    join(root, "correspondence.json"),
  );
  const actions = await readJson<Record<string, unknown>>(join(root, "actions.json"));
  const meta = await readJson<Record<string, unknown>>(join(root, "job-meta.json"));
  const letterEdits = await readJson<Record<string, unknown>>(
    join(root, "cover-letter-edits.json"),
  );

  return {
    raw: await idsIn(join(root, "raw"), ".json"),
    jobs: await idsIn(join(root, "jobs"), ".json"),
    // Resolved through each evaluation's `resume_path`, NOT by filename.
    //
    // A rendered resume is deliberately named after the person and the role,
    // because that filename is uploaded verbatim and sits in the recruiter's
    // document list -- `render-resume.ts` says so, and records the name it
    // wrote on the evaluation. Comparing those filenames against ad ids can
    // therefore never match, and this did exactly that: every rendered PDF was
    // reported as "an orphaned resume the dashboard can never link to", which
    // is a PROBLEM, which failed the audit, which failed the nightly run.
    //
    // Measured on the live install: 0 ok, 7 failed, every night, on every
    // profile -- while the same run had scraped 314 ads and scored 61. A
    // nightly that always says FAILED is one nobody reads.
    pdfs: await renderedResumes(join(root, "jobs"), join(root, "resumes")),
    orphanResumes: await orphanedResumeFiles(join(root, "jobs"), join(root, "resumes")),
    texts: await idsIn(join(root, "resumes"), ".txt"),
    queued: new Set([...(queue?.pass ?? []), ...(queue?.reject ?? [])]),
    overrides: new Set(Object.keys(overrides ?? {})),
    correspondence: new Set(Object.keys(correspondence ?? {})),
    actions: new Set(Object.keys(actions ?? {})),
    meta: new Set(Object.keys(meta ?? {})),
    letters: await idsIn(join(root, "cover-letters"), ".json"),
    letterPdfs: await idsIn(join(root, "cover-letters"), ".pdf"),
    letterEdits: new Set(Object.keys(letterEdits ?? {})),
    duplicateGroups: (queue?.duplicates ?? []).map((g) => [g.primary, ...g.copies]),
    shortlisted: await shortlistedIn(join(root, "jobs"), CONFIG.tailorThreshold),
    letterShortlisted: await shortlistedIn(join(root, "jobs"), CONFIG.coverLetterThreshold),
  };
}

/** Members of `left` absent from `right`, sorted for stable output. */
function missingFrom(left: Set<string>, right: Set<string>): string[] {
  return [...left].filter((id) => !right.has(id)).sort();
}

/**
 * The extra evaluations of roles evaluated under more than one listing: in each
 * duplicate group with several evaluated listings, every one after the first
 * (primary first). One id per evaluation that should not exist.
 *
 * This used to be "a copy with an evaluation". Since 4 October 2026 the work
 * list leaves a fresh primary unscored when another listing of its role already
 * holds a score, so a scored copy beside an unscored primary is the role scored
 * once -- the intended state -- and counting it would fail every healthy night.
 */
function extraEvaluations(inv: ProfileInventory): string[] {
  const out: string[] = [];
  for (const members of inv.duplicateGroups) {
    const evaluated = members.filter((id) => inv.jobs.has(id));
    out.push(...evaluated.slice(1));
  }
  return out.sort();
}

/** An inventory with nothing in it, for building one by hand in a test. */
export function emptyInventory(): ProfileInventory {
  return {
    raw: new Set(),
    jobs: new Set(),
    pdfs: new Set(),
    orphanResumes: new Set(),
    texts: new Set(),
    queued: new Set(),
    overrides: new Set(),
    correspondence: new Set(),
    actions: new Set(),
    meta: new Set(),
    letters: new Set(),
    letterPdfs: new Set(),
    letterEdits: new Set(),
    duplicateGroups: [],
    shortlisted: new Set(),
    letterShortlisted: new Set(),
  };
}

export function auditProfile(inv: ProfileInventory): Finding[] {
  const findings: Finding[] = [
    {
      label: "queue verdicts with no raw ad",
      ids: missingFrom(inv.queued, inv.raw),
      severity: "problem",
      explanation:
        "the pre-filter judged an ad that is no longer on disk — re-run prefilter to resync",
    },
    {
      // An already-scored ad is excluded deliberately: prefilter.ts skips ads
      // that have an evaluation, so they legitimately hold no verdict. Counting
      // them here reported 41 problems on a directory that was correct, which
      // trains the reader to ignore the finding that matters.
      label: "raw ads the pre-filter never judged",
      ids: missingFrom(inv.raw, inv.queued).filter((id) => !inv.jobs.has(id)),
      severity: "problem",
      explanation: "these will never reach scoring until prefilter runs again",
    },
    {
      label: "evaluations with no raw ad",
      ids: missingFrom(inv.jobs, inv.raw),
      severity: "note",
      explanation:
        "expected for seed data, which writes evaluations without scraping first",
    },
    {
      // Scoped to the shortlist. Below the threshold no resume is written at all,
      // so listing every one of them would report a hundred ids on a directory
      // that is behaving exactly as designed.
      label: `shortlisted evaluations (>= ${CONFIG.tailorThreshold}) with no rendered PDF`,
      ids: missingFrom(inv.shortlisted, inv.pdfs),
      severity: "note",
      explanation: 'the dashboard shows these as "Resume pending" — run render to fill them',
    },
    {
      label: "resume files no evaluation claims",
      ids: [...inv.orphanResumes].sort(),
      // A note, not a problem, and the severity moved with the meaning.
      //
      // It used to mean "a PDF whose evaluation is missing", which would be a
      // role the dashboard could not link — a real fault. It now means a file
      // left behind by a re-render, because the name carries the role and a
      // second render writes a new one. That is clutter on a disk: nothing
      // links to it, nothing is sent, and no output is wrong because of it.
      //
      // Measured on the live install: 692 of them on one profile. Failing a
      // night's run over tidy-up is how a nightly comes to be ignored.
      severity: "note",
      explanation:
        "left over from an earlier render — safe to delete, nothing links to them",
    },
    {
      label: "resume text with no evaluation",
      ids: missingFrom(inv.texts, inv.jobs),
      severity: "problem",
      explanation: "scoring wrote a resume body but not its evaluation JSON",
    },
    {
      label: "extra evaluations of roles evaluated under more than one listing",
      ids: extraEvaluations(inv),
      severity: "problem",
      explanation:
        "the same role has been evaluated more than once, paid for and shown twice — the " +
        "work list scores a role once since 4 October 2026, so these predate that or were " +
        "named by hand. Keep whichever evaluation the operator has advanced in the dashboard; " +
        "removing the others is the operator's decision",
    },
    {
      label: `evaluations at the letter threshold (>= ${CONFIG.coverLetterThreshold}) with no cover letter`,
      ids: missingFrom(inv.letterShortlisted, inv.letters),
      severity: "note",
      explanation: "run write-cover-letters to generate them",
    },
    {
      label: "cover letters with no rendered PDF",
      ids: missingFrom(inv.letters, inv.letterPdfs),
      severity: "note",
      explanation: "run render-cover-letters to fill them",
    },
    {
      label: "cover letters with no evaluation",
      ids: missingFrom(inv.letters, inv.jobs),
      severity: "problem",
      explanation: "an orphaned letter the dashboard can never link to",
    },
    {
      label: "cover letter edits for a letter that was never generated",
      ids: missingFrom(inv.letterEdits, inv.letters),
      severity: "problem",
      explanation:
        "the operator's edited text is stranded; nothing else holds it, so recover the " +
        "generated letter rather than deleting the edits",
    },
    {
      label: "status overrides for a missing evaluation",
      ids: missingFrom(inv.overrides, inv.jobs),
      severity: "problem",
      explanation:
        "the operator advanced a job that no longer exists; the override is stranded",
    },
    {
      label: "correspondence logged against a missing evaluation",
      ids: missingFrom(inv.correspondence, inv.jobs),
      severity: "problem",
      explanation:
        "messages are logged against a job that no longer exists; the log is the " +
        "only record of them, so recover the evaluation rather than deleting it",
    },
    {
      label: "action records for a missing evaluation",
      ids: missingFrom(inv.actions, inv.jobs),
      severity: "problem",
      explanation:
        "ticked or dismissed actions point at a job that no longer exists; the records are stranded",
    },
    {
      label: "notes or deadlines for a missing evaluation",
      ids: missingFrom(inv.meta, inv.jobs),
      severity: "problem",
      explanation:
        "priority, closing dates and notes were typed by hand against a job that no longer " +
        "exists; nothing else holds that information, so recover the evaluation rather than " +
        "deleting the record",
    },
  ];

  return findings.filter((f) => f.ids.length > 0);
}

function report(slug: string, inv: ProfileInventory, findings: Finding[]): boolean {
  console.log(
    `audit [${slug}]: ${inv.raw.size} raw · ${inv.duplicateGroups.reduce((n, g) => n + g.length - 1, 0)} duplicate · ` +
      `${inv.queued.size} queued · ${inv.jobs.size} evaluated · ` +
      `${inv.shortlisted.size} shortlisted · ${inv.pdfs.size} pdf · ` +
      `${inv.letterPdfs.size} letter · ${inv.overrides.size} overrides`,
  );

  if (findings.length === 0) {
    console.log(`audit [${slug}]: clean — every artefact has its counterparts`);
    return true;
  }

  let clean = true;
  for (const finding of findings) {
    const tag = finding.severity === "problem" ? "PROBLEM" : "note";
    if (finding.severity === "problem") clean = false;
    console.log(`audit [${slug}]: ${tag} — ${finding.ids.length} ${finding.label}`);
    console.log(`  ${finding.explanation}`);
    for (const id of finding.ids.slice(0, 10)) console.log(`  - ${id}`);
    if (finding.ids.length > 10) console.log(`  ... and ${finding.ids.length - 10} more`);
  }
  return clean;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // Auditing every profile at once is the useful default for a nightly run.
  const slugs = argv.includes("--all") ? await listProfiles() : [resolveSlug(argv)];

  let clean = true;
  for (const slug of slugs) {
    const inv = await inventory(slug);
    if (!report(slug, inv, auditProfile(inv))) clean = false;
  }

  if (!clean) process.exitCode = 1;
}

// Only when run as a CLI, so a test can import auditProfile without auditing
// whatever profile the environment points at.
if (process.argv[1] !== undefined && /audit\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("audit failed:", err);
    process.exitCode = 1;
  });
}
