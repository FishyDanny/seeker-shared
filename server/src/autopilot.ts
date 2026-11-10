// What the unattended run did, and the switch that stops it.
//
// ## This endpoint does no work
//
// Pure file reads, deliberately. `getApplyView` derives the answer bank by
// spawning the pipeline, and that turned every apply endpoint into a 500 on a
// host where `pipeline/` was not installed beside the server — which was seeker-host,
// for as long as the panel existed.
//
// This is the surface somebody opens when they suspect something is wrong. It has
// to answer when the rest is broken, so it reads four JSON files and computes
// nothing that could fail.
//
// ## The pause file is the only thing here the server writes
//
// Everything else is a pipeline artefact. `autopilot-pause.json` is the
// operator's decision and belongs to the dashboard, exactly like
// `apply-authorisations.json` — this server is its only writer, and
// `sync-pi.mjs` holds it back from a push so one host cannot restart another.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ROOT, type ProfileDirs } from "./profiles.js";
import { coerceApplyConsent, mayAutoApply } from "./apply-consent.js";
import { readPolicySettings } from "./settings.js";
import { readSessionVerdict } from "./night-summary.js";

/** One row of an autopilot run report. Mirrors CandidateOutcome in the pipeline. */
export interface AutopilotOutcome {
  job_id: string;
  company: string;
  title: string;
  score: number;
  board: string;
  outcome: string;
  reason: string;
  submitted_at?: string;
}

export interface AutopilotRun {
  slug: string;
  started_at: string;
  finished_at: string;
  dry_run: boolean;
  paused?: boolean;
  policy_hash: string;
  already_today: number;
  cap: number;
  submitted: number;
  would_send?: number;
  considered: number;
  outcomes: AutopilotOutcome[];
  fatal?: string;
  fatal_is_benign?: boolean;
}

export interface PauseState {
  paused: boolean;
  since?: string;
  reason?: string;
}

export interface SessionHealth {
  /** Whether a saved SEEK session file exists at all. */
  exists: boolean;
  /**
   * Hours since it was written.
   *
   * Deliberately NOT a claim that the session is valid — proving that needs a
   * browser, which is what `--heartbeat` is for. Age is the honest thing a file
   * read can say, and a stale age beside a run that found nothing is usually the
   * answer.
   */
  age_hours: number | null;
  /**
   * The saved verdict of the last real check (apply --heartbeat, or the
   * autopilot opening the session). Null when no check has been recorded,
   * which is not "live". This is what the Today badge reads; the file's age
   * above is what it read until 24 September 2026, and on that day it said
   * "Signed in" beside a Settings page saying the token had expired.
   */
  live: boolean | null;
  checked_at: string | null;
  expires_at: string | null;
}

export interface AutopilotView {
  slug: string;
  pause: PauseState;
  session: SessionHealth;
  /** The most recent run report, or null when nothing has ever run. */
  last_run: AutopilotRun | null;
  /** Applications in the ledger, total and today. */
  sent_total: number;
  sent_today: number;
  /**
   * Refused questions seen across recent runs, most frequent first.
   *
   * The most actionable thing this system produces. A question that refuses
   * three roles a week is a match rule worth writing, and until now that signal
   * existed only in a JSON file nobody opened.
   */
  recurring_refusals: Array<{ question: string; count: number }>;
  /**
   * Whether a policy exists for this profile and whether anything will be sent.
   *
   * The effective answer, not the stored flag: a profile whose file says
   * `enabled: true` but which nobody has agreed to sends nothing, and reporting
   * that as on would be this panel contradicting the run it describes.
   */
  policy_enabled: boolean;
  /**
   * Set when the file asked to apply and the missing agreement is what stopped
   * it. The two off states need different things from whoever is reading, and
   * without this they are the same boolean.
   */
  policy_consent_missing: boolean;
  /**
   * The operative numbers from the standing policy.
   *
   * Read straight out of the same file, because "what will it do tonight?" is
   * the question somebody has when they are deciding whether to enable it — and
   * until now the only way to answer it was to open a JSON file on another host.
   * A control you cannot see the settings of is one you either leave off or turn
   * on blind.
   */
  policy: { daily_cap: number; min_score: number; boards: string[] } | null;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Local calendar day, matching how the pipeline counts a daily cap. */
function localDay(now: Date): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * The local day an ISO timestamp falls on. Must match `localDayOf` in
 * pipeline/src/apply/ledger.ts.
 *
 * Slicing the ISO string instead — which this did first — reads the UTC date,
 * and an application sent at 09:00 Sydney carries a UTC date of the day before.
 * The dashboard said "38 sent today" while the pipeline read the same ledger as
 * zero, which is how the underlying cap bug surfaced.
 */
function localDayOf(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const at = new Date(t);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * The newest run report.
 *
 * Filenames are `autopilot-YYYY-MM-DD-HH-MM.json`, so a lexicographic sort is
 * chronological. That is the whole reason the stamp includes the time — a
 * date-only name meant a second run overwrote the first, and a catch-up firing
 * after the Pi was off is a normal second run.
 */
async function newestRun(dir: string): Promise<AutopilotRun | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  const reports = names.filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  const newest = reports[reports.length - 1];
  if (!newest) return null;
  return readJson<AutopilotRun>(join(dir, newest));
}

/** Refused questions across the last few runs, most frequent first. */
async function recurringRefusals(
  dir: string,
): Promise<Array<{ question: string; count: number }>> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const reports = names
    .filter((n) => n.startsWith("autopilot-") && n.endsWith(".json"))
    .sort()
    .slice(-10);

  const counts = new Map<string, number>();
  for (const name of reports) {
    const run = await readJson<AutopilotRun & {
      outcomes: Array<{ refusals?: Array<{ question?: string; code?: string }> }>;
    }>(join(dir, name));
    if (!run) continue;
    for (const outcome of run.outcomes ?? []) {
      for (const refusal of outcome.refusals ?? []) {
        // Only the ones a rule could close. `operator_only` and `empty_plan` are
        // not missing rules and listing them here would bury the ones that are.
        if (refusal.code !== "unresolved_field") continue;
        const question = (refusal.question ?? "").trim();
        if (question === "") continue;
        counts.set(question, (counts.get(question) ?? 0) + 1);
      }
    }
  }

  return [...counts.entries()]
    .map(([question, count]) => ({ question, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

export async function getAutopilotView(dirs: ProfileDirs): Promise<AutopilotView> {
  const syncRoot = dirs.syncRoot;
  const runsDir = join(syncRoot, "apply-runs");
  const now = new Date();

  const [pauseRaw, ledger, lastRun, refusals, policyRaw, sessionStat] = await Promise.all([
    readJson<PauseState>(join(syncRoot, "autopilot-pause.json")),
    readJson<{ entries?: Array<{ submitted_at?: string }> }>(
      join(syncRoot, "submission-ledger.json"),
    ),
    newestRun(runsDir),
    recurringRefusals(runsDir),
    readJson<{
      profiles?: Record<
        string,
        {
          enabled?: boolean;
          consent?: unknown;
          dailyCap?: number;
          minScore?: number;
          boards?: string[];
        }
      >;
    }>(join(ROOT, "config", "auto-apply-policy.json")),
    (async (): Promise<SessionHealth> => {
      const verdict = await readSessionVerdict(syncRoot);
      const saved = { live: verdict.live, checked_at: verdict.checked_at, expires_at: verdict.expires_at };
      try {
        const { stat } = await import("node:fs/promises");
        const info = await stat(join(syncRoot, "seek-session.json"));
        return { exists: true, age_hours: (Date.now() - info.mtimeMs) / 3_600_000, ...saved };
      } catch {
        return { exists: false, age_hours: null, ...saved };
      }
    })(),
  ]);

  const entries = ledger?.entries ?? [];
  const today = localDay(now);
  const profilePolicy = policyRaw?.profiles?.[dirs.slug];
  const settings = await readPolicySettings(dirs.slug);

  return {
    slug: dirs.slug,
    pause: {
      paused: pauseRaw?.paused === true,
      since: pauseRaw?.since,
      reason: pauseRaw?.reason,
    },
    session: sessionStat,
    last_run: lastRun,
    sent_total: entries.length,
    sent_today: entries.filter((e) => localDayOf(e.submitted_at ?? "") === today).length,
    recurring_refusals: refusals,
    // `enabled` AND consent, the same conjunction `coerceProfile` computes in
    // pipeline/src/apply/policy.ts. Reading the raw `enabled` here would put
    // "applications are on" on the one screen somebody opens to find out why
    // nothing went out -- while the autopilot, correctly, sent nothing all
    // night. A panel that disagrees with the thing it reports on is worse than
    // no panel, because it is believed.
    policy_enabled:
      profilePolicy?.enabled === true &&
      mayAutoApply(coerceApplyConsent(profilePolicy?.consent)),
    policy_consent_missing:
      profilePolicy?.enabled === true &&
      !mayAutoApply(coerceApplyConsent(profilePolicy?.consent)),
    // Through the settings loader, so the panel and the settings page read the
    // same numbers: the EFFECTIVE cap (min of dailyCap and the SEEK per-board
    // cap, which is what the autopilot takes) and the same board default. Raw
    // dailyCap here read "15 a day" beside a night that correctly sent five.
    policy:
      profilePolicy === undefined
        ? null
        : {
            daily_cap: settings.effectiveDailyCap,
            min_score: settings.minScore,
            boards: settings.boards,
          },
  };
}

/**
 * Set or clear the stop switch.
 *
 * Writes the whole record rather than toggling a flag, so a paused file always
 * carries when and why. "Paused" with no date is a state somebody finds weeks
 * later with no idea whether it was deliberate.
 */
export async function setPause(
  dirs: ProfileDirs,
  paused: boolean,
  reason?: string,
): Promise<PauseState> {
  const state: PauseState = paused
    ? { paused: true, since: new Date().toISOString(), reason: reason?.trim() || undefined }
    : { paused: false };
  const file = join(dirs.syncRoot, "autopilot-pause.json");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(state, null, 2), "utf8");
  return state;
}
