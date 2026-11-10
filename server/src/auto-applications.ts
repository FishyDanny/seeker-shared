// What the unattended run actually sent, assembled for one screen.
//
// The Today tab answers "is it working?" — session health, the last run, the
// refusals worth acting on. This answers a different and longer-lived question:
// *what went out under my name, and what has come back?*
//
// Those want different shapes. Today is about one run and is empty by morning;
// this is a permanent record, grouped by day, that grows for as long as the
// system is used. A run report is also the wrong source for it: reports are
// per-run artefacts that can be regenerated or lost, while the submission ledger
// is append-only and is the only durable record that an application was sent.
// So the ledger is the spine here, and everything else hangs off it.
//
// ## Four sources, and the joins are all on the job id
//
//   submission-ledger.json   that it was sent, when, by whom, with which resume
//   apply-runs/<id>.json     the questions answered, and whether each verified
//   cover-letters/<id>.json  the letter, with the operator's edits applied
//   email-signals.json       what the mailbox has said about it since
//
// Every one of those except the first is allowed to be missing. An application
// imported from the hand-kept markdown record has no run report and never will;
// a role below the letter threshold has no letter by design. A missing part is
// reported as missing rather than as empty, because "no questions were asked"
// and "no record of what was asked" are different facts and only one of them is
// reassuring.
//
// ## It proposes, and the operator disposes
//
// Email signals arrive here with a `proposed_status` and nothing applies it. The
// dashboard shows the proposal beside the sentence the employer wrote, and the
// operator clicks, which goes through the same status endpoint a dropdown uses.
// See pipeline/src/email-signals.ts for why that split is not negotiable:
// status-overrides.json is the operator's record and the pipeline is not its
// author.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { listDirectory } from "./storage.js";
import { getCoverLetter } from "./cover-letters.js";
import { readOverride } from "./store.js";
import type { JobStatus } from "./types.js";

/** One answered field, as the driver recorded it. */
export interface AnsweredQuestion {
  field_id: string;
  question: string;
  /** What the plan said to type. */
  intended: string;
  /** What the DOM held afterwards. The driver re-reads every field it writes. */
  observed: string;
  verified: boolean;
}

export interface EmailSignalView {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  quote: string;
  match: string;
  proposed_status: JobStatus | null;
}

export interface AutoApplication {
  job_id: string;
  company: string;
  title: string;
  board: string;
  submitted_at: string;
  /** Whether a person or the standing policy authorised it. Never inferred. */
  authorised_by: string;
  /** The document filename as it appeared to the employer. */
  resume: string | null;
  /** The current status, which is the operator's and is shown, never set here. */
  status: JobStatus | null;

  /**
   * Whether a driver run report exists for this application.
   *
   * Separate from the arrays below being empty, and the distinction is the
   * point: the 38 applications imported from the hand-kept markdown record have
   * no report and cannot have one, so a card showing "0 questions answered"
   * would be asserting something about a form nobody read.
   */
  has_run_record: boolean;
  questions: AnsweredQuestion[];
  /** Anything the driver logged as wrong, even where it went on to submit. */
  errors: string[];
  /** Absolute path of the review screenshot, where the driver took one. */
  screenshot: string | null;

  /** The letter as the employer received it: generated, with operator edits applied. */
  cover_letter: string | null;
  cover_letter_edited: boolean;

  signals: EmailSignalView[];
}

/** Applications sent on one calendar day, newest day first. */
export interface AutoApplicationDay {
  /** Local date, YYYY-MM-DD. */
  day: string;
  applications: AutoApplication[];
}

export interface AutoApplicationsView {
  slug: string;
  /** Today's group, always present even when empty — an empty day is information. */
  today: AutoApplication[];
  /** Every earlier day, newest first. */
  history: AutoApplicationDay[];
  total: number;
  /**
   * When the mailbox was last read, or null if it never has been.
   *
   * On the card list this is the difference between "no employer has replied"
   * and "nobody has looked", which is exactly the silent-failure shape the rest
   * of this system keeps guarding against.
   */
  email_scanned_at: string | null;
  /** Signals proposing a status change that the role does not already have. */
  pending_signals: number;
}

interface LedgerEntry {
  company: string;
  title: string;
  board: string;
  job_id: string;
  submitted_at: string;
  resume?: string;
  authorised_by?: string;
}

interface RunRecord {
  filled?: AnsweredQuestion[];
  errors?: string[];
  screenshot?: string;
}

interface SignalRecord {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  quote: string;
  match: string;
  job_id: string | null;
  proposed_status: JobStatus | null;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Local calendar day for an ISO timestamp.
 *
 * Local rather than UTC, because "today" on this screen means the operator's
 * today. A run finishing at 09:30 Sydney time is 23:30 the previous day in UTC,
 * and grouping on that would file this morning's applications under yesterday
 * for most of the working day.
 */
function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

export async function getAutoApplications(dirs: ProfileDirs): Promise<AutoApplicationsView> {
  const ledger = await readJson<{ entries?: LedgerEntry[] }>(
    join(dirs.syncRoot, "submission-ledger.json"),
  );
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];

  const signalsFile = await readJson<{ scanned_at?: string; signals?: SignalRecord[] }>(
    join(dirs.syncRoot, "email-signals.json"),
  );
  const signalsByJob = new Map<string, SignalRecord[]>();
  for (const signal of signalsFile?.signals ?? []) {
    if (signal.job_id === null) continue;
    const list = signalsByJob.get(signal.job_id) ?? [];
    list.push(signal);
    signalsByJob.set(signal.job_id, list);
  }

  // Listed once rather than stat-ed per entry: a ledger of several hundred
  // against a directory read is the wrong ratio, and a missing report is the
  // normal case for anything imported.
  let runFiles = new Set<string>();
  try {
    runFiles = new Set(
      (
        await listDirectory(join(dirs.syncRoot, "apply-runs"), `${dirs.slug} apply runs`, readdir)
      ).filter((f) => f.endsWith(".json")),
    );
  } catch {
    // No runs directory yet is normal on a fresh installation.
  }

  const applications: AutoApplication[] = [];
  let pending = 0;

  for (const entry of entries) {
    const [override, letter] = await Promise.all([
      readOverride(dirs, entry.job_id),
      getCoverLetter(dirs, entry.job_id),
    ]);

    const runName = `${entry.job_id}.json`;
    const run = runFiles.has(runName)
      ? await readJson<RunRecord>(join(dirs.syncRoot, "apply-runs", runName))
      : null;

    // The same chain `listDashboardJobs` uses, and it has to be the same one.
    // Reading only the override made this tab show no status for any role the
    // operator had never touched, while the Roles table showed "New Match" for
    // that same role from the evaluation — two screens disagreeing about one
    // application, with nothing on either saying which was right.
    //
    // Null stays possible, and means something specific: nothing on file has an
    // opinion. That is the normal state for the 38 applications imported from
    // the hand-kept record, which have no evaluation to fall back to.
    const evaluation = await readJson<{ status?: JobStatus }>(
      join(dirs.jobsDir, `${entry.job_id}.json`),
    );
    const status = (override?.status as JobStatus | undefined) ?? evaluation?.status ?? null;
    const signals = (signalsByJob.get(entry.job_id) ?? []).map((s) => ({
      id: s.id,
      received_at: s.received_at,
      from: s.from,
      subject: s.subject,
      kind: s.kind,
      quote: s.quote,
      match: s.match,
      proposed_status: s.proposed_status,
    }));
    // Counted only where the proposal would actually change something. A
    // rejection email against a role the operator already marked Rejected is
    // not a pending decision, and showing it as one is how a badge stops
    // meaning anything.
    for (const signal of signals) {
      if (signal.proposed_status !== null && signal.proposed_status !== status) pending += 1;
    }

    applications.push({
      job_id: entry.job_id,
      company: entry.company,
      title: entry.title,
      board: entry.board,
      submitted_at: entry.submitted_at,
      authorised_by: entry.authorised_by ?? "operator",
      resume: entry.resume ?? null,
      status,
      has_run_record: run !== null,
      questions: run?.filled ?? [],
      errors: run?.errors ?? [],
      screenshot: run?.screenshot ?? null,
      cover_letter:
        letter === null
          ? null
          : [letter.current.greeting, ...letter.current.paragraphs, letter.current.sign_off]
              .map((p) => p.trim())
              .filter((p) => p !== "")
              .join("\n\n"),
      cover_letter_edited: letter?.edited ?? false,
      signals: signals.sort((a, b) => b.received_at.localeCompare(a.received_at)),
    });
  }

  applications.sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));

  const today = localDay(new Date().toISOString());
  const byDay = new Map<string, AutoApplication[]>();
  const todays: AutoApplication[] = [];
  for (const application of applications) {
    const day = localDay(application.submitted_at);
    if (day === today) {
      todays.push(application);
      continue;
    }
    const list = byDay.get(day) ?? [];
    list.push(application);
    byDay.set(day, list);
  }

  return {
    slug: dirs.slug,
    today: todays,
    history: [...byDay.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([day, list]) => ({ day, applications: list })),
    total: applications.length,
    email_scanned_at: signalsFile?.scanned_at ?? null,
    pending_signals: pending,
  };
}
