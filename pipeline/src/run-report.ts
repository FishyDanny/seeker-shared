// Did the nightly run happen, and what did it do?
//
//   npm run report -- --profile danny --started <iso> --status 0
//   npm run report -- --profile danny --started <iso> --status 2 --label "apply cycle" --aborted "..."
//   npm run report -- --profile danny --check
//
// ## The failure this exists for
//
// The Pi is the host that matters. It runs whether or not the workstation is
// awake, it is the copy that reads the mailbox, and its submission ledger is the
// only record that an application was actually sent.
//
// A Pi that has silently stopped looks **identical** to:
//
//   - a quiet job market        (no new matches)
//   - an employer not replying  (no new email signals)
//   - a night with no eligible roles (nothing sent)
//
// Every one of those is a normal, boring outcome. On 19 August 2026 the Pi had
// been unreachable for an unknown length of time and it was found by hand, while
// looking at something else.
//
// This is the same category of problem as `storage.ts`: an absence that reads as
// a legitimate answer. The whole system is careful about it everywhere except
// about itself — `skipped_no_letter` exists as its own outcome precisely so a
// quiet result is legible, and then the host can vanish without a word.
//
// ## Not to be confused with the SEEK heartbeat
//
// `apply --heartbeat` asks whether the signed-in SEEK session is still alive.
// This asks whether the run happened at all. Different questions, and the second
// one is unanswerable from inside a run that did not start.
//
// ## Reported, never enforced
//
// `--check` exits 1 when the last run is too old and prints what it knows. It
// does not stop anything, page anybody, or send mail: this repository has no
// outbound mail path it controls, and inventing one here would be a credential
// and a delivery failure mode in exchange for a line of output. Wiring the
// non-zero exit to a notification is the operator's step, and `docs/` says so.

import { readFile, readdir, mkdir } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { deriveCounts, readSteps, type StepRecord } from "./run-steps.js";
import { dirname, join } from "node:path";
import { loadProfile, resolveSlug } from "./profile.js";

/**
 * Where the report lives: `sync/run-status.json`.
 *
 * Beside the profile directories rather than inside one. A run is for a profile,
 * but "did this host run at all" is a fact about the host, and filing it under
 * one profile would mean a second profile's silence looked like an answer.
 *
 * Takes any directory inside `sync/<slug>/` and walks up, because the pipeline's
 * `Profile` records the leaf directories rather than the root.
 */
export function reportPath(anyProfileDir: string): string {
  return join(dirname(dirname(anyProfileDir)), "run-status.json");
}

export interface RunReport {
  /** Profile the run was for. */
  slug: string;
  /** Which machine. Two hosts run this, and they fail independently. */
  host: string;
  started_at: string;
  finished_at: string;
  /** Exit status of the run. Zero means every step that must succeed did. */
  status: number;
  /**
   * Headline counts, for a person deciding whether the run did anything.
   *
   * Derived from the step lines in sync/<slug>/run-steps.jsonl (run-steps.ts),
   * never taken as arguments: they were arguments once, neither caller passed
   * any, and every report said 0/0/0/0 for weeks. Null means the run did not
   * measure it -- a scrape that never ran, an autopilot that was skipped --
   * which is a different claim from 0, and the one that was being made.
   */
  counts: {
    scraped: number | null;
    queued: number | null;
    scored: number | null;
    sent: number | null;
  };
  /** Every step of the run, in order, with what each produced. */
  steps?: StepRecord[];
  /** The first step that failed, by name. Absent when none did. */
  failed_step?: string;
  /**
   * Which kind of run this was, when it was not the nightly.
   *
   * The daytime apply cycle (scripts/pi-apply-cycle.sh) wrote no report at all,
   * so a cycle that found the session dead, or that considered four roles and
   * sent none, left the morning's report on the board as the last word. With a
   * label the cycle records itself under its own key, `<host>/<slug>/<label>`,
   * beside the nightly rather than over it: the Today strip reads the newest of
   * the two for "what happened last" and the nightly's for the counts only a
   * full run measures, and the staleness check still sees the nightly's own
   * date. Absent on a full run.
   */
  label?: string;
  /**
   * Why a run stopped early, in the words the run itself used.
   *
   * Absent on a run that finished. Present on one that gave up, and it is the
   * whole difference between a dashboard that says "no completed run" - which
   * looks the same as a machine that is switched off - and one that says the
   * run started, got to the SEEK sign-in, could not do it, and sent nothing.
   *
   * The Pi aborted every morning for at least a day with exactly that, and the
   * board said nothing whatever about it, because the abort exited before the
   * line that records the run.
   */
  aborted?: string;
}

export interface RunStatusFile {
  version: 1;
  /** Keyed by `<host>/<slug>`, so two hosts running the same profile do not overwrite each other. */
  runs: Record<string, RunReport>;
  /**
   * The last HISTORY_KEEP reports per key, newest last. `runs` holds only the
   * latest, so a night that failed used to vanish behind the next one that did
   * not; the Runs view reads this.
   */
  history?: Record<string, RunReport[]>;
}

export const HISTORY_KEEP = 30;

async function load(path: string): Promise<RunStatusFile> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const file = raw as RunStatusFile;
      if (file.runs && typeof file.runs === "object") {
        return { version: 1, runs: file.runs, history: file.history ?? {} };
      }
    }
  } catch {
    // No file yet. A host that has never reported is a legitimate state and is
    // exactly what `--check` is for.
  }
  return { version: 1, runs: {} };
}

/** Takes the same kind of path `reportPath` does: any directory inside sync/<slug>/. */
export async function readReports(anyProfileDir: string): Promise<RunReport[]> {
  const file = await load(reportPath(anyProfileDir));
  return Object.values(file.runs);
}

/**
 * How stale a run has to be before it is worth saying something.
 *
 * Thirty hours rather than twenty-four. The nightly job does not run at a fixed
 * minute, a long scrape can push it, and an alert that fires on an ordinary
 * variation is an alert somebody turns off. Two consecutive missed nights are
 * unambiguous.
 */
export const STALE_AFTER_HOURS = 30;

export function isStale(report: RunReport, now = Date.now()): boolean {
  const at = Date.parse(report.finished_at);
  if (!Number.isFinite(at)) return true;
  return now - at > STALE_AFTER_HOURS * 60 * 60 * 1000;
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
  return undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const slug = await resolveSlug(argv);
  const profile = await loadProfile(slug);
  const path = reportPath(profile.jobsDir);

  if (argv.includes("--check")) {
    const file = await load(path);
    const reports = Object.values(file.runs);

    if (reports.length === 0) {
      // Deliberately not "everything is fine". No report at all is the state a
      // host is in when it has never completed a run, which includes the case
      // where it has been broken since the day this was installed.
      console.log("run-report: no run has ever been recorded on any host.");
      console.log("            That is not the same as a quiet week.");
      process.exit(1);
    }

    let stale = 0;
    for (const report of reports.sort((a, b) => b.finished_at.localeCompare(a.finished_at))) {
      const age = Math.round((Date.now() - Date.parse(report.finished_at)) / 3_600_000);
      const verdict = isStale(report) ? "STALE" : "ok";
      if (isStale(report)) stale += 1;
      console.log(
        `  ${verdict.padEnd(5)} ${report.host}/${report.slug}  ${age}h ago  exit ${report.status}  ` +
          `scraped ${show(report.counts.scraped)}, queued ${show(report.counts.queued)}, ` +
          `scored ${show(report.counts.scored)}, sent ${show(report.counts.sent)}`,
      );
    }

    if (stale > 0) {
      console.log("");
      console.log(
        `run-report: ${stale} host/profile pair(s) have not completed a run in ` +
          `${STALE_AFTER_HOURS} hours. An empty board right now says nothing about the job ` +
          `market — it says the run did not happen.`,
      );
      process.exit(1);
    }
    console.log("");
    console.log("run-report: every host has completed a run recently.");
    return;
  }

  const started = flag(argv, "started") ?? new Date().toISOString();
  const syncRoot = dirname(profile.jobsDir);
  const steps = await readSteps(syncRoot, started);
  const sent = await autopilotSent(syncRoot, started);
  const failedStep = steps.find((step) => step.state === "fail");
  const label = (flag(argv, "label") ?? "").trim();
  const report: RunReport = {
    slug,
    host: process.env.SEEKER_HOST ?? (await hostname()),
    started_at: started,
    finished_at: new Date().toISOString(),
    status: Number(flag(argv, "status") ?? "0"),
    counts: deriveCounts(steps, sent),
    steps,
    ...(label === "" ? {} : { label }),
    ...(failedStep === undefined ? {} : { failed_step: failedStep.name }),
    ...(flag(argv, "aborted") === undefined ? {} : { aborted: flag(argv, "aborted") }),
  };

  const file = await load(path);
  const key = reportKey(report);
  file.runs[key] = report;
  const history = file.history ?? {};
  history[key] = [...(history[key] ?? []), report].slice(-HISTORY_KEEP);
  file.history = history;
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, JSON.stringify(file, null, 2) + "\n");
  const failed = steps.filter((step) => step.state === "fail").map((step) => step.name);
  const skipped = steps.filter((step) => step.state === "skipped").map((step) => step.name);
  console.log(
    `run-report: recorded ${key} exit ${report.status} ` +
      (report.aborted === undefined
        ? `(scraped ${show(report.counts.scraped)}, scored ${show(report.counts.scored)}, sent ${show(report.counts.sent)})`
        : `ABORTED: ${report.aborted}`) +
      (failed.length > 0 ? `; FAILED: ${failed.join(", ")}` : "") +
      (skipped.length > 0 ? `; skipped: ${skipped.join(", ")}` : ""),
  );
}

function show(n: number | null): string {
  return n === null ? "not measured" : String(n);
}

/**
 * `<host>/<slug>`, or `<host>/<slug>/<label>` for a labelled run, so the apply
 * cycle's record sits beside the nightly's rather than replacing it.
 */
export function reportKey(report: Pick<RunReport, "host" | "slug" | "label">): string {
  const base = `${report.host}/${report.slug}`;
  const label = (report.label ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return label === "" ? base : `${base}/${label}`;
}

/**
 * How many applications the autopilot sent during this run, from its own
 * report in apply-runs/. Null when no autopilot report was written after the
 * run started -- the step was skipped, or the run never got there -- which is
 * not the same as 0 and must not be shown as it.
 */
async function autopilotSent(syncRoot: string, startedAt: string): Promise<number | null> {
  const dir = join(syncRoot, "apply-runs");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  } catch {
    return null;
  }
  let sent: number | null = null;
  for (const name of names.reverse()) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, name), "utf8")) as { started_at?: unknown; submitted?: unknown };
      if (typeof parsed.started_at !== "string" || parsed.started_at < startedAt) break;
      if (typeof parsed.submitted === "number") sent = (sent ?? 0) + parsed.submitted;
    } catch {
      // An unreadable report is not evidence of a send.
    }
  }
  return sent;
}

async function hostname(): Promise<string> {
  const os = await import("node:os");
  return os.hostname();
}

// Only run as a CLI. The server imports `readReports` and `isStale` from here
// and must not have a process exit as a side effect of the import.
if (process.argv[1] && process.argv[1].endsWith("run-report.ts")) {
  main().catch((err: unknown) => {
    console.error("run-report failed:", err);
    process.exit(1);
  });
}
