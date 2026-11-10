// Reads the run report the nightly scripts write.
//
// Mirrors the reading half of `pipeline/src/run-report.ts`, which is the only
// writer. Duplicated rather than imported for the same reason `profiles.ts`
// mirrors `pipeline/src/profile.ts` and `env.ts` mirrors `pipeline/src/env.ts`:
// the two packages are separate TypeScript projects with their own rootDir, and
// reaching across turns one into a dependency of the other for thirty lines.
//
// The threshold is duplicated too, and that is the part worth watching. If the
// two ever disagree, the CLI and the dashboard would say different things about
// the same file — so it is stated in both places rather than in neither, and
// this comment is the pointer between them.
//
// ## What it is for
//
// A host that has silently stopped looks identical to a quiet job market: no new
// matches, no new signals, nothing sent. All three are ordinary outcomes. This
// is the one signal that separates them, and it is why the dashboard says "the
// last run was N hours ago" rather than leaving an empty board to speak for
// itself.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

export interface RunReport {
  slug: string;
  host: string;
  started_at: string;
  finished_at: string;
  status: number;
  /** Null is "not measured", which is not 0. See pipeline/src/run-report.ts. */
  counts: {
    scraped: number | null;
    queued: number | null;
    scored: number | null;
    sent: number | null;
  };
  /** Every step of the run, from pipeline/src/run-steps.ts. Absent on older reports. */
  steps?: RunStep[];
  /**
   * Which kind of run, when not the nightly: "apply cycle" for the daytime
   * cycle, which records itself under its own key beside the nightly's. Absent
   * on a full run. Mirrors pipeline/src/run-report.ts.
   */
  label?: string;
  failed_step?: string;
  /**
   * Why a run stopped early. Absent on one that finished.
   *
   * The difference between a board that says "no completed run" - which looks
   * identical to a machine that is switched off - and one that says the run
   * started, reached the SEEK sign-in, could not do it, and sent nothing.
   */
  aborted?: string;
}

export interface RunStep {
  name: string;
  run_started_at: string;
  finished_at: string;
  status: number;
  state: "ok" | "fail" | "skipped";
  snapshot: { raw: number; jobs: number; letters: number; resumes: number; queued: number | null };
  produced: { raw: number; jobs: number; letters: number; resumes: number };
  reason?: string;
}

interface RunStatusFile {
  version: 1;
  runs: Record<string, RunReport>;
  history?: Record<string, RunReport[]>;
}

/**
 * How stale a run has to be before the dashboard says so.
 *
 * Thirty hours, not twenty-four: the nightly job does not run at a fixed minute,
 * a long scrape can push it, and a warning that fires on ordinary variation is a
 * warning people learn to ignore. Two consecutive missed nights are unambiguous.
 *
 * Kept identical to STALE_AFTER_HOURS in pipeline/src/run-report.ts.
 */
export const STALE_AFTER_HOURS = 30;

export function isStale(report: RunReport, now = Date.now()): boolean {
  const at = Date.parse(report.finished_at);
  if (!Number.isFinite(at)) return true;
  return now - at > STALE_AFTER_HOURS * 60 * 60 * 1000;
}

/**
 * Each report with whether it should warn.
 *
 * An old report from one host is not a stopped search when another host
 * finished a nightly for the same profile inside the window: the search moved
 * (to the Pi, whose container was later named "pi"), and the old host's key
 * stays in run-status.json for good. Until 15 October 2026 those keys warned
 * "No search has finished in over 30 hours" on a profile searched that
 * morning. Only a nightly counts as a search, not an apply cycle, and with no
 * fresh nightly anywhere every stale report still warns.
 */
export function withStaleness(reports: RunReport[], now = Date.now()): Array<RunReport & { stale: boolean }> {
  const searchedRecently = reports.some((r) => r.label === undefined && !isStale(r, now));
  return reports.map((r) => ({ ...r, stale: isStale(r, now) && !searchedRecently }));
}

/**
 * Every completed run for ONE profile.
 *
 * `sync/run-status.json` is host-wide: one entry per host per slug, because a
 * profile can be swept from the Pi, from a workstation and from somebody's
 * laptop, and each of those is a different answer to "has anything looked
 * lately". So the file holds every account's runs and the slug filter is what
 * makes an answer belong to the account asking.
 *
 * It was missing. `resolveDirs` had already decided the caller owns this slug,
 * and then every run on the host was returned regardless — so a brand-new
 * account's Today page listed fifteen tiles headed `Last search on <workstation>` and
 * named five other people's profiles, and the amber "nothing has looked
 * recently" banner was computed over strangers' runs rather than their own.
 * Counts only, never an ad or a document; and still the exact shape CLAUDE.md
 * names, a route that resolves ownership and then answers with more than it
 * resolved. The slug is required rather than optional for that reason: a caller
 * that wants every run has to say so in the call.
 */
export async function readReports(anyProfileDir: string, slug: string): Promise<RunReport[]> {
  const path = join(dirname(dirname(anyProfileDir)), "run-status.json");
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const runs = (raw as RunStatusFile).runs;
    if (!runs || typeof runs !== "object") return [];
    return Object.values(runs).filter(
      (r): r is RunReport =>
        typeof r?.finished_at === "string" && typeof r?.host === "string" && r?.slug === slug,
    );
  } catch {
    // No file means no host has ever completed a run. That is a real state and
    // the dashboard renders it as such — deliberately not as "everything fine",
    // because it is also what a host broken since installation looks like.
    return [];
  }
}

/**
 * The last thirty reports for this profile across every host, newest first.
 *
 * `runs` holds only the latest per host, so a night that failed vanished
 * behind the next one that did not. Same ownership rule as `readReports`: the
 * slug is required and the result is filtered to it.
 */
export async function readRunHistory(anyProfileDir: string, slug: string): Promise<RunReport[]> {
  const path = join(dirname(dirname(anyProfileDir)), "run-status.json");
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const history = (raw as RunStatusFile).history;
    if (!history || typeof history !== "object") return [];
    return Object.values(history)
      .flat()
      .filter((r): r is RunReport => typeof r?.finished_at === "string" && r?.slug === slug)
      .sort((a, b) => b.finished_at.localeCompare(a.finished_at));
  } catch {
    return [];
  }
}

/**
 * How many .json files a directory holds, or 0 if it does not exist yet.
 *
 * Counting files rather than parsing a step's log line. Every scraper prints its
 * own count in its own words and those words change; the number of ads on disk
 * does not, and a count taken before and after is exactly "what this run added".
 */
async function countJson(dir: string): Promise<number> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

/** What a sequence found, measured on disk rather than read out of its output. */
export interface RunTotals {
  raw: number;
  jobs: number;
  /** How many ads the pre-filter kept, from the queue it wrote. */
  queued: number;
}

async function countQueue(queueFile: string): Promise<number> {
  try {
    const raw: unknown = JSON.parse(await readFile(queueFile, "utf8"));
    const pass = (raw as { pass?: unknown }).pass;
    return Array.isArray(pass) ? pass.length : 0;
  } catch {
    return 0;
  }
}

export async function countTotals(
  rawDir: string,
  jobsDir: string,
  queueFile: string,
): Promise<RunTotals> {
  return {
    raw: await countJson(rawDir),
    jobs: await countJson(jobsDir),
    queued: await countQueue(queueFile),
  };
}

/**
 * Record a run started from the dashboard, so the board can say it happened.
 *
 * Until now only `pipeline/src/run-report.ts` wrote here, which meant only the
 * nightly did. A person who pressed "Find jobs for me", watched it work and came
 * back to a board carrying roles was still shown "No run yet" underneath them,
 * and — once a nightly for somebody else had run on the same host — an amber
 * "no search has finished in over 30 hours" banner as well. Both were true of
 * the file and false of them.
 *
 * `sent` is always zero and that is structural rather than pessimistic: nothing
 * in `SEQUENCES` applies to a job, deliberately, so a run started from the web
 * cannot have sent anything.
 *
 * A failure to write is swallowed. This is a note about a run, and losing the
 * note must not fail the run it describes.
 */
export async function recordWebRun(args: {
  anyProfileDir: string;
  slug: string;
  startedAt: number;
  ok: boolean;
  before: RunTotals;
  after: RunTotals;
  aborted?: string;
}): Promise<void> {
  const path = join(dirname(dirname(args.anyProfileDir)), "run-status.json");
  const report: RunReport = {
    slug: args.slug,
    // The same field `run-report.ts` uses, so one host reports itself by one
    // name whichever route wrote the entry.
    host: process.env.SEEKER_HOST ?? hostname(),
    started_at: new Date(args.startedAt).toISOString(),
    finished_at: new Date().toISOString(),
    status: args.ok ? 0 : 1,
    counts: {
      scraped: Math.max(0, args.after.raw - args.before.raw),
      // Not a delta: the pre-filter rewrites the queue every run, so what it
      // kept this time IS its length. Taking a difference here would report a
      // second run over the same board as having kept nothing.
      queued: args.after.queued,
      scored: Math.max(0, args.after.jobs - args.before.jobs),
      sent: 0,
    },
    ...(args.aborted === undefined ? {} : { aborted: args.aborted }),
  };
  try {
    let file: RunStatusFile = { version: 1, runs: {} };
    try {
      const raw: unknown = JSON.parse(await readFile(path, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) file = raw as RunStatusFile;
      if (!file.runs || typeof file.runs !== "object") file.runs = {};
    } catch {
      // No file yet, or one this host cannot parse. Starting a fresh one is
      // right for the first case; for the second, refusing to write would mean
      // one corrupt entry silences every future run report on the host.
    }
    file.runs[`${report.host}/${report.slug}`] = report;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(file, null, 2) + "\n", "utf8");
  } catch {
    // Deliberately silent to the caller; noted on the host, where somebody
    // debugging a missing tile would look.
    console.error(`[run-status] could not record the run for ${args.slug}`);
  }
}
