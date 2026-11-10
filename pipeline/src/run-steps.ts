// One line per step of a nightly run, and the counts a report is built from.
//
//   npm run step-record -- --profile <slug> --name <step> --status <n> \
//       --started <run-started-iso> [--log <file>] [--expect jobs|letters]
//
// ## Why this exists
//
// The run report took its counts as arguments and neither caller passed any,
// so every report said scraped 0, queued 0, scored 0, sent 0, and the Today
// tab showed those zeros as fact. A step that produced nothing reported OK:
// on 23 September 2026 one profile's scoring landed nothing (every write was held
// for approval) and the log said OK; email-scan said "skipped: no mailbox" and
// the log said OK. Three failures, one night, none visible.
//
// ## What a line holds
//
// A snapshot of the sync directory after the step -- how many raw ads, scored
// jobs, letters and resumes are on disk, and how many ads the queue holds --
// and the difference from the previous line of the same run, which is what
// this step added. Measured on disk rather than parsed out of the step's
// output, because every scraper prints its count in its own words and those
// words change; the number of files does not.
//
// ## The three states, and why `skipped` is not `ok`
//
//   ok       exit 0, and if told what to expect, it produced some.
//   fail     exit non-zero; or told to expect jobs/letters with work pending,
//            and produced none. "Given 94 to do, landed 0" is the shape that
//            was logged OK, and it is the one this file exists to name.
//   skipped  exit 0 and the output says it skipped ("skipped:", "SKIP"). A
//            step that did nothing because something is not configured is not
//            a step that succeeded, and a run log that says OK next to it
//            trains whoever reads it to stop reading.
//
// The report (run-report.ts) derives its counts from these lines. A count no
// step measured is null, never 0: "not measured" and "none" are different
// claims, and the second was being made about every night.

import { readdir, readFile, appendFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { CONFIG } from "./config.js";
import { loadEnv } from "./env.js";
import { judgementRoute } from "./judgement-route.js";
import { claudeCliRoute, modelRoute } from "./model-route.js";
import { buildWorkList, pastedEstimateIds } from "./work-list.js";

export type StepState = "ok" | "fail" | "skipped";

export interface Snapshot {
  raw: number;
  jobs: number;
  letters: number;
  resumes: number;
  /** Ads the pre-filter kept, from queue.json. Null when there is no queue. */
  queued: number | null;
}

export interface Produced {
  raw: number;
  jobs: number;
  letters: number;
  resumes: number;
}

export interface StepRecord {
  name: string;
  /** When the RUN started -- the key that groups a run's steps together. */
  run_started_at: string;
  finished_at: string;
  status: number;
  state: StepState;
  snapshot: Snapshot;
  produced: Produced;
  /** Why it failed or skipped, in the step's own first readable line. */
  reason?: string;
}

export interface Counts {
  scraped: number | null;
  queued: number | null;
  scored: number | null;
  sent: number | null;
}

export function stepsPath(syncRoot: string): string {
  return join(syncRoot, "run-steps.jsonl");
}

async function countFiles(dir: string, ext: string): Promise<number> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(ext)).length;
  } catch {
    return 0;
  }
}

async function readQueueIds(syncRoot: string): Promise<string[] | null> {
  try {
    const raw = JSON.parse(await readFile(join(syncRoot, "queue.json"), "utf8")) as { pass?: unknown };
    if (!Array.isArray(raw.pass)) return null;
    return raw.pass
      .map((entry) => (typeof entry === "object" && entry !== null ? (entry as { id?: unknown }).id : entry))
      .filter((id): id is string => typeof id === "string");
  } catch {
    return null;
  }
}

export async function snapshot(syncRoot: string): Promise<Snapshot> {
  const queue = await readQueueIds(syncRoot);
  return {
    raw: await countFiles(join(syncRoot, "raw"), ".json"),
    jobs: await countFiles(join(syncRoot, "jobs"), ".json"),
    letters: await countFiles(join(syncRoot, "cover-letters"), ".json"),
    resumes: await countFiles(join(syncRoot, "resumes"), ".txt"),
    queued: queue === null ? null : queue.length,
  };
}

/**
 * What the scorer would actually face: the work list's own count, so ids the
 * list deliberately never scores (closed by liveness, duplicate copies) do not
 * read as work left undone -- which would mark a quiet night FAIL forever.
 */
async function pendingJobs(syncRoot: string): Promise<number> {
  const list = await buildWorkList(syncRoot, { note: () => undefined });
  // A role a person pasted whose only score is an estimate stays on the list
  // until a model scores it (final review A-N7, 22 October 2026). When this
  // host's scoring step cannot reach one -- no key or router, a sitting of the
  // person's Claude doing the judging, or the key narrowed to the roles the
  // policy sends -- the step wrote the estimate and has nothing more to do, and
  // counting the paste read a quiet night as FAIL. A step that could have
  // scored it still counts it: that is the failure this file names.
  if (await scoringReachesAModel(syncRoot)) return list.length;
  const waiting = await pastedEstimateIds(syncRoot);
  return list.filter((id) => !waiting.has(id)).length;
}

/**
 * Whether the scoring step on this host writes a model's score for any role it
 * is handed, the question `score.ts` asks before it delegates: the provider
 * answers (not the session, and not a key narrowed to the roles the policy
 * could send) and a route exists: a key, the router, or Danny's subscription
 * through the CLI for this profile (`claudeCliRoute`, review M10 of
 * 23 October 2026). A fallback is narrowed, the CLI's included, so it does not
 * promise to score a paste. The profile is the sync directory's own name, as
 * `profileDirs` lays it out.
 */
async function scoringReachesAModel(syncRoot: string): Promise<boolean> {
  if ((await judgementRoute(syncRoot)).route !== "provider") return false;
  return modelRoute("gpt-4o-mini") !== null || claudeCliRoute(basename(syncRoot), "score") !== null;
}

/** Evaluations at or above the letter threshold with no letter on disk. */
async function pendingLetters(syncRoot: string): Promise<number> {
  let jobs: string[];
  try {
    jobs = (await readdir(join(syncRoot, "jobs"))).filter((f) => f.endsWith(".json"));
  } catch {
    return 0;
  }
  let letters: Set<string>;
  try {
    letters = new Set((await readdir(join(syncRoot, "cover-letters"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    letters = new Set();
  }
  let pending = 0;
  for (const file of jobs) {
    const id = file.slice(0, -5);
    if (letters.has(id)) continue;
    try {
      const parsed = JSON.parse(await readFile(join(syncRoot, "jobs", file), "utf8")) as { fitness_score?: unknown };
      if (typeof parsed.fitness_score === "number" && parsed.fitness_score >= CONFIG.coverLetterThreshold) pending += 1;
    } catch {
      // An unreadable evaluation is not pending work for the letter step.
    }
  }
  return pending;
}

/**
 * The first line of a step's output that a person could act on.
 *
 * What went wrong is stated at the top of a crash; everything after it is
 * where. Stack frames and the object dump a thrown Error prints are readable
 * and say nothing, so they are skipped.
 */
export function firstReadableLine(output: string): string | null {
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^at\s|^\s*at\s|^\{|^\}|^[\[\]]|^node:internal|^Node\.js v/.test(line)) continue;
    return line.slice(0, 300);
  }
  return null;
}

function skipLine(output: string): string | null {
  // Only a step saying it did not run. Workable prints an indented
  // "  skipped: 4 already held" as its routine summary, which is a count of
  // ads, not a step that was skipped.
  for (const raw of output.split(/\r?\n/).slice(0, 40)) {
    if (/^\s/.test(raw)) continue;
    const line = raw.trim();
    if (/^(?:\[[\w:-]+\]\s*)?skipped:\s*(?!\d)|^\[[\w:-]+\] SKIP\b|^SKIP\b/i.test(line)) return line.slice(0, 300);
  }
  return null;
}

export interface StepInput {
  name: string;
  status: number;
  started_at: string;
  /** Path to the step's captured output, for the reason line and the skip check. */
  log?: string;
  /** What this step is for. With work pending and nothing produced, it failed. */
  expect?: "jobs" | "letters";
}

async function lastOfRun(syncRoot: string, runStartedAt: string): Promise<StepRecord | null> {
  const steps = await readSteps(syncRoot, runStartedAt);
  return steps.length === 0 ? null : steps[steps.length - 1];
}

export async function recordStep(syncRoot: string, input: StepInput, now = new Date()): Promise<StepRecord> {
  // Pending work is measured BEFORE the snapshot would change it, from what was
  // there when the step began: the previous line's snapshot, or the directory
  // as it stands if this is the first step. What matters is whether there was
  // anything to do, and whether any of it landed.
  const previous = await lastOfRun(syncRoot, input.started_at);
  const after = await snapshot(syncRoot);
  const before: Snapshot = previous?.snapshot ?? after;
  const produced: Produced = {
    raw: Math.max(0, after.raw - before.raw),
    jobs: Math.max(0, after.jobs - before.jobs),
    letters: Math.max(0, after.letters - before.letters),
    resumes: Math.max(0, after.resumes - before.resumes),
  };

  let output = "";
  if (input.log !== undefined) {
    try {
      output = await readFile(input.log, "utf8");
    } catch {
      output = "";
    }
  }

  let state: StepState = "ok";
  let reason: string | undefined;
  if (input.status !== 0) {
    state = "fail";
    reason = firstReadableLine(output) ?? `exit ${input.status}`;
  } else {
    const skipped = skipLine(output);
    if (skipped !== null) {
      state = "skipped";
      reason = skipped;
    } else if (input.expect !== undefined) {
      const kind = input.expect;
      // Pending is what was left to do AFTER the step; add back what it
      // produced to get what it faced.
      const stillPending = kind === "jobs" ? await pendingJobs(syncRoot) : await pendingLetters(syncRoot);
      const faced = stillPending + produced[kind];
      if (faced > 0 && produced[kind] === 0) {
        state = "fail";
        reason = `given ${faced} to do, landed 0 ${kind}. Exit was 0, which is the shape that used to read as OK.`;
      }
    }
  }

  const record: StepRecord = {
    name: input.name,
    run_started_at: input.started_at,
    finished_at: now.toISOString(),
    status: input.status,
    state,
    snapshot: after,
    produced,
    ...(reason === undefined ? {} : { reason }),
  };
  const path = stepsPath(syncRoot);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

/** Every step recorded for the run that started at `runStartedAt` (all runs if omitted). */
export async function readSteps(syncRoot: string, runStartedAt?: string): Promise<StepRecord[]> {
  let text: string;
  try {
    text = await readFile(stepsPath(syncRoot), "utf8");
  } catch {
    return [];
  }
  const out: StepRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line) as StepRecord;
      if (typeof parsed.name !== "string" || typeof parsed.run_started_at !== "string") continue;
      if (runStartedAt !== undefined && parsed.run_started_at !== runStartedAt) continue;
      out.push(parsed);
    } catch {
      // A torn last line from a run that died mid-append. Skip it; the rest
      // of the file is still every other step.
    }
  }
  return out;
}

/**
 * The report's headline counts, from the steps.
 *
 * `sent` is the autopilot's own number, passed in by the caller that read its
 * report, because the autopilot writes apply-runs/ rather than changing the
 * directories snapshotted here. Null means "no autopilot ran", which is not 0.
 */
export function deriveCounts(steps: StepRecord[], sent: number | null): Counts {
  if (steps.length === 0) return { scraped: null, queued: null, scored: null, sent };
  const scraped = steps.reduce((n, s) => n + s.produced.raw, 0);
  const scored = steps.reduce((n, s) => n + s.produced.jobs, 0);
  const last = steps[steps.length - 1];
  return {
    scraped: steps.some((s) => s.name.startsWith("scrape") || s.name === "workable" || s.name === "employers") ? scraped : null,
    queued: last.snapshot.queued,
    scored: steps.some((s) => s.name === "score" || s.name.startsWith("score")) ? scored : null,
    sent,
  };
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
  return undefined;
}

async function main(): Promise<void> {
  // The key as it stands on disk, as score.ts reads it: whether a scorer could
  // reach a model has to be asked with the step's own environment.
  loadEnv();
  const argv = process.argv.slice(2);
  const { resolveSlug, loadProfile } = await import("./profile.js");
  const slug = await resolveSlug(argv);
  const profile = await loadProfile(slug);
  const name = flag(argv, "name");
  const started = flag(argv, "started");
  if (name === undefined || started === undefined) {
    console.error("usage: step-record -- --profile <slug> --name <step> --status <n> --started <iso> [--log <file>] [--expect jobs|letters]");
    process.exit(2);
  }
  const expect = flag(argv, "expect");
  const record = await recordStep(dirname(profile.jobsDir), {
    name,
    status: Number(flag(argv, "status") ?? "0"),
    started_at: started,
    log: flag(argv, "log"),
    expect: expect === "jobs" || expect === "letters" ? expect : undefined,
  });
  const produced = Object.entries(record.produced)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} +${n}`)
    .join(", ");
  console.log(
    `[step] ${record.state.toUpperCase().padEnd(7)} ${name}${produced ? ` (${produced})` : ""}${record.reason ? ` -- ${record.reason}` : ""}`,
  );
}

if (process.argv[1] && /run-steps\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("step-record failed:", err);
    process.exit(1);
  });
}
