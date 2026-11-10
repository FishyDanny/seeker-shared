// "Make my application", on the server: what the button may do for a role, what
// it has made, and the files it made.
//
// The run itself is `pipeline/src/make-application.ts`, spawned by
// `pipeline-run.ts`. Everything it writes lands in `sync/<slug>/applications/<id>/`
// through the pipeline's doors; this file only reads that directory, restates
// the rules the page needs to explain itself before a model is spent, and
// judges what a request may ask for. It writes nothing.
//
// ## The page explains before the pipeline refuses
//
// `applicationBlocker` restates what `make-application` would refuse (the
// ledger already records the role, a host with no provider key, a reserved role,
// a role that needs a score on a host where scoring is left to the operator's
// Claude Code session, a score under the thresholds, an evaluation citing no
// evidence) plus the one thing the pipeline stops later and by a different
// mechanism: the day's research-and-writing ceiling. The pipeline still refuses
// all of them again, naming the reason, so these are not a second authority;
// they are the sentence said first, so the page shows a reason in place of a
// button that is then refused. An estimate is not a blocker where this host
// scores: the run scores it first, as the pipeline does. Where scoring is left
// to the session it is a blocker, and a role a model has scored never is: the
// setting never stops the preparing.
//
// ## A pack's files are served by name, from what its record lists
//
// `packFileAllowed` is the whole rule: the name must be one of the files the
// pack record lists, exactly, and a name that could leave the pack's directory
// or name a record (`pack.json`, `pending.json`) is refused even if some
// record claimed it. `pending.json` in particular is the mark of a run in
// progress, not a document; every reader of a pack record here goes through
// `held.ts`, which refuses a record that lists it.
//
// ## Same employer is a note, never a blocker
//
// An application to the same employer in the last fortnight is shown beside
// the button. It is not a reason to refuse: the button is his choice, and the
// autopilot's own employer rule is a separate thing that only stops sends.
//
// ## What reads a run
//
// The run's output is kept as it arrives. `lastStep` and `runReason` read it:
// the step is the last `step:` line, and the reason a run stopped is the line
// `make-application` printed for it, found by its prefix on stderr and never by
// its position (the last line is routinely a runtime warning).

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import {
  heldForPersonOnServer,
  isSafePackName,
  readPackRecord,
  type PackManifest,
} from "./held.js";
import { companyKey, titleKey } from "./ledger-keys.js";
import { isSafeJobId, stepSummary } from "./pipeline-run.js";
import type { ProfileDirs } from "./profiles.js";
import type { JudgementSettings } from "./settings.js";
import type { DashboardJob } from "./store.js";
import { loadPrices } from "./usage.js";
import { UnreadableUsageRecord, writingBudgetToday } from "./writing-budget.js";

export type { PackFile, PackFileKind, PackManifest } from "./held.js";

/** A reason the button is not offered, in words for the person, with a code for the page. */
export interface Blocker {
  code: string;
  detail: string;
}

/** What has been spent today on research and writing on this server, across every profile, and the day's ceiling. */
export interface BudgetFigures {
  spent_usd: number;
  ceiling_usd: number;
}

/** How long an application to an employer counts against another to the same one. */
export const EMPLOYER_WINDOW_DAYS = 14;

// --- what the button may do ------------------------------------------------------------

/**
 * Which route a run would take: Danny's Claude subscription where the CLI
 * researches and writes for this profile, else a provider key if there is one,
 * else the built-in router, else none. Mirrors `preparingRoute` and
 * `modelRoute` in pipeline/src/model-route.ts, which is what the spawned script
 * resolves: research and writing each come from the CLI where it is
 * configured, and otherwise only from a key, which can research the employer
 * on the web. `cli` is `claudeCliCoverage` for the profile (settings.ts).
 *
 * `claude-cli` only when both are on the CLI: then the run spends no dollars,
 * and the day's ceiling does not stop it. With one on the CLI and the other on
 * the key, the key's figures still apply, so it is the key's route.
 */
export function providerRouteKind(
  judgement: Pick<JudgementSettings, "key" | "router">,
  cli: { research: boolean; write: boolean } = { research: false, write: false },
): "claude-cli" | "api-key" | "local-router" | "none" {
  const key = judgement.key.present;
  if ((cli.research || key) && (cli.write || key)) return cli.research && cli.write ? "claude-cli" : "api-key";
  return judgement.router.configured ? "local-router" : "none";
}

/** Whether a score came from an estimate. Mirrors `isEstimate` in pipeline/src/scoring/instrument.ts. */
function isEstimate(scoredBy: string | undefined | null): boolean {
  if (scoredBy === undefined || scoredBy === null || scoredBy.trim() === "") return true;
  return scoredBy.startsWith("deterministic");
}

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** This host cannot research the employer or write for it: only a provider key, or Claude through the CLI for this profile, can. */
export function noProviderBlocker(routeKind: string): Blocker | null {
  if (routeKind === "api-key" || routeKind === "claude-cli") return null;
  return {
    code: "no_provider_key",
    detail:
      "Researching an employer and writing its documents need an AI provider key with web search, and this " +
      (routeKind === "local-router" ? "server has only the built-in model." : "server has no AI set up."),
  };
}

/**
 * The day's limit on research and writing is used up. Never for the CLI
 * route: research and writing on Danny's subscription cost no dollars, and the
 * pipeline does not ask the ceiling for them (`ceilingRefusal`).
 */
export function budgetBlocker(budget: BudgetFigures, routeKind = "api-key"): Blocker | null {
  if (routeKind === "claude-cli") return null;
  if (budget.spent_usd < budget.ceiling_usd) return null;
  return {
    code: "budget_spent",
    detail:
      `Today's limit for research and writing on this server (${usd(budget.ceiling_usd)}, shared by everyone on it) has been used ` +
      `(${usd(budget.spent_usd)} spent). It starts again tomorrow.`,
  };
}

/**
 * What the server knows about a role beyond its evaluation, read before the
 * blockers are judged. Both come from places `applicationBlocker` is not to
 * read itself (the config file and the submission ledger), so it stays a pure
 * function of what it is handed.
 */
export interface RoleContext {
  /**
   * Scoring is left to the operator's Claude Code session on this host, and
   * the session is on duty (`judgementBy`, else `modelAccess`, is
   * `claude-code`, and it sat within `judgementFallbackMinutes`):
   * `scoringLeftToSession` in settings.ts. A session quiet for longer leaves
   * nothing to it, and the key scores the role. Preparing is never left to it:
   * a role that already has a model score is never stopped by it.
   */
  scoringLeftToSession: boolean;
  /** The submission ledger already records the role, or cannot be read: see `ledgerBlocker`. */
  ledger: Blocker | null;
}

/** Nothing known beyond the evaluation: scoring is not left to a session, and the ledger says nothing. */
export const NO_CONTEXT: RoleContext = { scoringLeftToSession: false, ledger: null };

/**
 * The run would refuse a role that needs a score because scoring is left to the
 * session. A role needs a score when it has no evaluation or its score is an
 * estimate: the rule `make-application` applies (`needsScore`), so the page and
 * the run never disagree. A role a model has scored is never stopped by it.
 */
function scoringLeftBlocker(job: DashboardJob | null, context: RoleContext): Blocker | null {
  if (!context.scoringLeftToSession) return null;
  if (job !== null && !isEstimate(job.scored_by)) return null;
  return {
    code: "scoring_left_to_session",
    detail:
      "This role has no score from a model yet, and your Claude Code session, which scores roles on this server, is on duty. " +
      "It is scored at the session's next sitting; then make the application again.",
  };
}

/** The ad's own sentence that reserves the role, kept short enough to sit in a sentence. */
function reservedSentence(evidence: string): string {
  const cleaned = evidence.replace(/\s+/g, " ").trim();
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

/** The score rules of a role a model has scored; an estimate has none, because the run scores it first. */
function scoreBlocker(job: DashboardJob): Blocker | null {
  const tailor = CONFIG.tailorThreshold;
  const letter = CONFIG.coverLetterThreshold;
  const score = job.fitness_score;
  if (typeof score !== "number" || score < tailor) {
    return {
      code: "below_threshold",
      detail: `Seeker writes a tailored resume for roles scoring ${String(tailor)} or more; this one scored ${String(score)}.`,
    };
  }
  if (!Array.isArray(job.source_of_truth_blocks) || job.source_of_truth_blocks.length === 0) {
    return {
      code: "no_evidence",
      detail: "The evaluation cites nothing from your record, so there is nothing to write a resume or a letter from.",
    };
  }
  if (score < letter) {
    return {
      code: "below_letter_threshold",
      detail: `Seeker writes a cover letter for roles scoring ${String(letter)} or more, and an application includes one; this one scored ${String(score)}.`,
    };
  }
  return null;
}

/**
 * Why this role cannot have an application made, or null when it can. `job` is
 * null for an ad that has no evaluation yet (one just pasted in), which is
 * judged on what does not depend on a score.
 *
 * In the order the page should say them. A role already sent first, because
 * nothing else matters. Then the host (nothing works without a key), then the
 * role: reserved, then a score the session has to give, then the thresholds for
 * a role a model has scored. Last the day's limit. An estimate is judged on none
 * of the score rules, as `make-application` does: it scores the role first, and
 * can only judge the threshold after that. A reserved role is judged whatever
 * its score, because the stamp is the ad's own sentence and not a model's.
 */
function judge(job: DashboardJob | null, routeKind: string, budget: BudgetFigures, context: RoleContext): Blocker | null {
  if (context.ledger !== null) return context.ledger;
  const noKey = noProviderBlocker(routeKind);
  if (noKey !== null) return noKey;

  if (job !== null && job.restricted !== undefined) {
    const sentence = reservedSentence(job.restricted.evidence);
    return {
      code: "restricted",
      detail:
        sentence === ""
          ? "The ad reserves this role, so Seeker writes no application for it."
          : `The ad reserves this role ("${sentence}"), so Seeker writes no application for it.`,
    };
  }

  const left = scoringLeftBlocker(job, context);
  if (left !== null) return left;
  if (job !== null && !isEstimate(job.scored_by)) {
    const score = scoreBlocker(job);
    if (score !== null) return score;
  }
  return budgetBlocker(budget, routeKind);
}

export function applicationBlocker(job: DashboardJob, routeKind: string, budget: BudgetFigures, context: RoleContext = NO_CONTEXT): Blocker | null {
  return judge(job, routeKind, budget, context);
}

/** The day's figures for the page, or the blocker that says why there are none. */
export interface BudgetReading {
  budget: {
    spent_usd: number;
    ceiling_usd: number;
    remaining_usd: number;
    /** Set when `config/usage-prices.json` overrides a price: the limit still counts with the built-in ones. */
    prices_note: string | null;
  } | null;
  /** Set when the record of what was spent cannot be read: nothing that spends is started. */
  blocker: Blocker | null;
}

/**
 * What stops a run for a role (or for an ad with no evaluation yet, `job` null),
 * given a reading of the day's budget.
 *
 * When the record of spending could not be read there are no figures, and the
 * role is judged on everything else first; the unreadable record is what is
 * said when nothing else is wrong.
 */
export function blockerFor(job: DashboardJob | null, routeKind: string, reading: BudgetReading, context: RoleContext = NO_CONTEXT): Blocker | null {
  const figures: BudgetFigures =
    reading.budget === null
      ? { spent_usd: 0, ceiling_usd: Number.POSITIVE_INFINITY }
      : { spent_usd: reading.budget.spent_usd, ceiling_usd: reading.budget.ceiling_usd };
  // A record of dollars that cannot be read stops what spends dollars. The CLI
  // route spends none, and the pipeline does not read the figures for it.
  return judge(job, routeKind, figures, context) ?? (routeKind === "claude-cli" ? null : reading.blocker);
}

/**
 * Whether the submission ledger stops an application for this role: it records
 * the role's id (the check `make-application` makes), or the same employer and
 * role under another id (a repost, which the ledger is keyed on employer and
 * role to see through). A ledger that exists and cannot be read stops it too:
 * the run reads the ledger and would fail, and an unreadable ledger must never
 * read as an empty one.
 *
 * An advertiser that will not say who it is matches by id alone: every such
 * advertiser shares the name, and "Graduate Engineer" at one is not the same
 * role as at another.
 */
export async function ledgerBlocker(dirs: ProfileDirs, id: string, company: string, title: string): Promise<Blocker | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(dirs.syncRoot, "submission-ledger.json"), "utf8")) as unknown;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    console.error(`[application] ${dirs.slug}: the submission ledger cannot be read:`, err instanceof Error ? err.message : err);
    return {
      code: "ledger_unreadable",
      detail: "Seeker cannot read your submission ledger, so it cannot check what has been sent and will not make an application until it can.",
    };
  }
  const entries = (parsed as { entries?: unknown } | null)?.entries;
  const ck = companyKey(company);
  const tk = titleKey(title);
  const byKeys = ck !== "" && tk !== "" && !NAMELESS_EMPLOYER.test(ck);
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (e.job_id === id || (byKeys && e.company_key === ck && e.title_key === tk)) {
      const at = typeof e.submitted_at === "string" && !Number.isNaN(Date.parse(e.submitted_at)) ? e.submitted_at.slice(0, 10) : "";
      return {
        code: "already_sent",
        detail: `The submission ledger already records an application for this role${at === "" ? "" : `, recorded on ${at}`}, so Seeker will not make another.`,
      };
    }
  }
  return null;
}

/** What the role page needs to know about making this role's application. */
export interface ApplicationState {
  /** The run may be started (no blocker). A run in progress or a pack on file does not change it. */
  eligible: boolean;
  /** Why not, said to a person, when it may not. */
  blocker: Blocker | null;
  running: boolean;
  /** The last `step:` the run printed: score, research, resume, letter, answers, render or pack. Null before any. */
  step: string | null;
  finished_at: string | null;
  ok: boolean | null;
  /** When the last run did not finish, the reason `make-application` gave. */
  reason: string | null;
  /** The pack on file, whole. */
  pack: PackManifest | null;
  /** A pack record is on file and cannot be read: it still counts as one, and "make it again" replaces it. */
  pack_problem: string | null;
  /** Null when the record of spending cannot be read. */
  budget: BudgetReading["budget"];
  same_employer: EmployerNote[];
}

/** Four decimals: enough that a sum of cents is never shown as a rounding error. */
function money(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Today's spending on research and writing on this server, read fresh for the
 * page and again before a run is started (never cached: a snapshot is not a
 * stop). `syncDir` is the sync root: the ceiling is one total for the host,
 * across every profile (`writing-budget.ts`).
 *
 * A record that cannot be read, any profile's, gives no figures and a blocker,
 * in step with the pipeline, which does no model work then: "could not tell
 * what was spent" must not read as "nothing was". The blocker says which line
 * of the person's own record to delete or repair, and for another profile's
 * says only that one cannot be read: no slug, path, line or text of it. The
 * detail is logged on the server, never shown.
 */
export async function readBudget(syncDir: string, slug: string, now: Date = new Date()): Promise<BudgetReading> {
  let figures: BudgetFigures;
  try {
    figures = await writingBudgetToday(syncDir, now);
  } catch (err: unknown) {
    console.error(`[application] a usage record under ${syncDir} cannot be read:`, err instanceof Error ? err.message : err);
    const which =
      err instanceof UnreadableUsageRecord && err.slug === slug
        ? err.line === null
          ? "your record of AI spending (ai-usage.jsonl) cannot be read"
          : `line ${String(err.line)} of your record of AI spending (ai-usage.jsonl) cannot be read; delete or repair that line`
        : "another account's record of AI spending on this server cannot be read, and whoever runs Seeker has the detail";
    return {
      budget: null,
      blocker: {
        code: "budget_unreadable",
        detail: `Seeker cannot tell what was spent on AI today: ${which}. It will not start anything that spends until that is fixed.`,
      },
    };
  }
  const prices = await loadPrices();
  return {
    budget: {
      spent_usd: money(figures.spent_usd),
      ceiling_usd: figures.ceiling_usd,
      remaining_usd: money(Math.max(0, figures.ceiling_usd - figures.spent_usd)),
      prices_note:
        prices.source === "config/usage-prices.json"
          ? "The usage page prices calls with config/usage-prices.json. The daily limit is counted with Seeker's built-in prices, so the figure here is the one that stops a run."
          : null,
    },
    blocker: null,
  };
}

// --- a pack's files ---------------------------------------------------------------------

/**
 * Whether a file may be served from this pack: one of the files its record
 * lists, by exact name, and not a name that could leave the pack's directory or
 * be the pack's own record or the mark of a run in progress.
 */
export function packFileAllowed(manifest: PackManifest, name: string): boolean {
  if (!isSafePackName(name)) return false;
  return manifest.files.some((file) => file.name === name);
}

/**
 * The pack on file for a role, whole, or null when there is none. A record
 * that exists and will not read as this role's pack throws; only a missing one
 * is null. `pending.json` is never a file of a pack (see the header).
 */
export async function readPackOnServer(dirs: ProfileDirs, id: string): Promise<PackManifest | null> {
  return readPackRecord(dirs.syncRoot, id);
}

/** Every pack on file, newest first, and the ids whose record will not read. */
export async function listPacksOnServer(dirs: ProfileDirs): Promise<{ packs: PackManifest[]; unreadable: string[] }> {
  const dir = join(dirs.syncRoot, "applications");
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && isSafeJobId(e.name)).map((e) => e.name);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { packs: [], unreadable: [] };
    throw err;
  }
  const packs: PackManifest[] = [];
  const unreadable: string[] = [];
  for (const name of names.sort()) {
    try {
      const pack = await readPackRecord(dirs.syncRoot, name);
      if (pack !== null) packs.push(pack);
    } catch {
      unreadable.push(name);
    }
  }
  packs.sort((a, b) => Date.parse(b.made_at) - Date.parse(a.made_at) || (a.id < b.id ? -1 : 1));
  return { packs, unreadable };
}

// --- the same employer, in the last fortnight --------------------------------------------

/**
 * Names an ad uses when it will not say who is hiring. Mirrors
 * `NAMELESS_EMPLOYER` in pipeline/src/apply/ledger.ts (drift-tested): every
 * anonymous advertiser shares these, so comparing them would call an
 * application to a different employer "the same".
 */
export const NAMELESS_EMPLOYER = /^(private advertiser|confidential|anonymous|private employer|undisclosed)$/i;

/** One earlier application at the employer, in words, with the day it was made. */
export interface EmployerNote {
  what: string;
  /** `YYYY-MM-DD`, or empty when the record cannot be dated. */
  when: string;
}

/**
 * Applications to the same employer inside the last fortnight: ones in the
 * submission ledger, and ones made for him that wait to be sent (or are being
 * made now). Shown as a note beside the button, never a reason to refuse.
 *
 * An application that cannot be dated counts as inside the window, as in the
 * pipeline: it cannot be shown to be old. A ledger that exists and cannot be
 * read is said, in a line of its own, and never read as an empty one.
 * `exceptId` leaves out the role being asked about's own pack, which the page
 * shows on its own terms. Its own send, if the ledger has one, stays in the
 * note: hiding it would hide the one thing the page most needs to say.
 */
export async function sameEmployer(dirs: ProfileDirs, company: string, now: Date, exceptId?: string): Promise<EmployerNote[]> {
  const key = companyKey(company);
  if (key === "" || NAMELESS_EMPLOYER.test(key)) return [];
  const cutoff = now.getTime() - EMPLOYER_WINDOW_DAYS * 86_400_000;
  const inWindow = (iso: string): boolean => {
    const at = Date.parse(iso);
    return Number.isNaN(at) || at >= cutoff;
  };
  const day = (iso: string): string => (Number.isNaN(Date.parse(iso)) ? "" : iso.slice(0, 10));
  const notes: Array<EmployerNote & { at: number }> = [];

  let ledger: unknown = null;
  try {
    ledger = JSON.parse(await readFile(join(dirs.syncRoot, "submission-ledger.json"), "utf8")) as unknown;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      notes.push({
        what: "Your submission ledger could not be read, so earlier applications to this employer are not listed here.",
        when: "",
        at: Number.MAX_SAFE_INTEGER,
      });
    }
  }
  const entries = (ledger as { entries?: unknown } | null)?.entries;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (e.company_key !== key) continue;
    const submitted = typeof e.submitted_at === "string" ? e.submitted_at : "";
    if (!inWindow(submitted)) continue;
    const title = typeof e.title === "string" && e.title !== "" ? e.title : "a role";
    const board = typeof e.board === "string" && e.board !== "" ? ` through ${e.board}` : "";
    notes.push({ what: `Sent: ${title}${board}.`, when: day(submitted), at: Date.parse(submitted) });
  }

  for (const held of await heldForPersonOnServer(dirs.syncRoot)) {
    if (held.id === exceptId || companyKey(held.company) !== key || !inWindow(held.made_at)) continue;
    const role = held.role !== undefined && held.role !== "" ? held.role : "a role";
    const what =
      held.state === "pending"
        ? "An application is being made for you now."
        : held.state === "pack"
          ? `Made for you, to send yourself: ${role}.`
          : "An application pack for this employer is on file and could not be read.";
    notes.push({ what, when: day(held.made_at), at: Date.parse(held.made_at) });
  }

  // Newest first; the ledger's own problem leads, and an undated note goes last.
  const recency = (n: { at: number }): number => (Number.isNaN(n.at) ? Number.MIN_SAFE_INTEGER : n.at);
  notes.sort((a, b) => recency(b) - recency(a));
  return notes.map(({ what, when }) => ({ what, when }));
}

// --- reading a run -----------------------------------------------------------------------

/** The step a run reached: the text after the last `step:` line, or null when none has been printed. */
export function lastStep(output: string): string | null {
  const lines = output.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = /^step:\s*(\S.*?)\s*$/.exec(lines[i] ?? "");
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

/**
 * The reason a run stopped, as `make-application` printed it, or null when it
 * printed none.
 *
 * Found by its prefix in what the run wrote to stderr, and never by position:
 * the last line of a run is routinely a runtime warning, and the lines around
 * the reason are the AI step's own. The script prints its reason as
 * `make-application: <reason>`; the lock's refusal is `[make-application] ...`.
 * The last such line is the run's verdict.
 */
export function runReason(stderr: string): string | null {
  const lines = stderr.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = /^(?:make-application: |\[make-application\] )(\S.*)$/.exec((lines[i] ?? "").trim());
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

/**
 * The most of each stream a run record keeps. Older output is dropped from the
 * front: the step and the reason are at the end, and the step is also kept on
 * its own as it is seen. A role's application prints a few thousand characters;
 * a runaway child must not fill the server's memory for as long as it lives.
 */
export const RUN_OUTPUT_LIMIT = 20_000;

/** `text` with at most the last `limit` characters. */
export function keepTail(text: string, limit: number = RUN_OUTPUT_LIMIT): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}

/** An application run that is finished, with when. */
export interface RunRecordLike {
  step: string;
  finishedAt: number | null;
}

/** How many finished application runs are kept, and for how long. */
export const KEEP_FINISHED_RUNS = 20;
export const KEEP_FINISHED_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Drop finished application runs from the table the server keeps: those older
 * than a day, and all but the newest twenty. A run still going is never
 * dropped, and a record that is not an application run (a letter, a step) is
 * left to whoever keeps it. Without this the table gains a record for every
 * role anyone ever made an application for, for as long as the server lives.
 * Returns how many were removed.
 */
export function evictFinishedRuns<T extends RunRecordLike>(
  runs: Map<string, T>,
  now: number,
  options: { keep?: number; maxAgeMs?: number } = {},
): number {
  const keep = options.keep ?? KEEP_FINISHED_RUNS;
  const maxAge = options.maxAgeMs ?? KEEP_FINISHED_FOR_MS;
  const finished = [...runs.entries()]
    .filter(([, r]) => r.step.startsWith("make_application:") && r.finishedAt !== null)
    .sort((a, b) => (b[1].finishedAt ?? 0) - (a[1].finishedAt ?? 0));
  let removed = 0;
  finished.forEach(([key, record], index) => {
    if (index >= keep || now - (record.finishedAt ?? now) > maxAge) {
      runs.delete(key);
      removed += 1;
    }
  });
  return removed;
}

/**
 * `text` with every file path in it replaced by `<path>`: a drive path on Windows,
 * or a path of two or more segments on a Linux host. A web address is not a path
 * (the slash after a colon is not a start), and neither is a word like "and/or".
 * A reason shown to a person says what went wrong, not where on the server.
 */
export function redactPaths(text: string): string {
  return text
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/](?!\/)[^\s"'`)\]]*/g, "<path>")
    .replace(/(?<![\w.:/-])\/(?:[\w.@-]+\/)+[\w.@-]*/g, "<path>");
}

/**
 * Why a run stopped, when it printed no reason of its own: the first readable
 * line of what it did print (the rule `stepSummary` applies to a failure), with
 * no path in it. Never the output itself.
 */
export function reasonFromOutput(output: string): string {
  const first = stepSummary(false, output).split(" / ")[0] ?? "";
  const cleaned = redactPaths(first).trim();
  return cleaned === "" ? "it stopped without saying why" : cleaned.slice(0, 300);
}

// --- the button's request ------------------------------------------------------------------

export type StartParse = { ok: true; again: boolean } | { ok: false; detail: string };

/**
 * The body of a request to make an application: nothing, or `{ "again": true }`
 * to replace one that is already made. Anything else is refused rather than
 * ignored, as the paste route refuses a field it does not take.
 */
export function parseStartBody(body: unknown): StartParse {
  if (body === undefined || body === null) return { ok: true, again: false };
  if (typeof body !== "object" || Array.isArray(body)) return { ok: false, detail: "Send nothing, or { \"again\": true }." };
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "again") return { ok: false, detail: `This does not take a "${key}".` };
  }
  if (record.again !== undefined && typeof record.again !== "boolean") return { ok: false, detail: "\"again\" must be true or false." };
  return { ok: true, again: record.again === true };
}

// --- an ad from outside the board ----------------------------------------------------------

/** What a request to make an application from a pasted ad or link may carry. */
export interface FromAdInput {
  url?: string;
  title?: string;
  company?: string;
  text?: string;
}

/** The most a request body may be, in bytes. The pasted text alone is held to the same 64 KB by `ingest-url`. */
export const FROM_AD_BODY_LIMIT = 64 * 1024;

/** The longest a title or company may be. Mirrors `MAX_NAME` in pipeline/src/ingest-url.ts. */
export const FROM_AD_NAME_LIMIT = 200;

const FROM_AD_FIELDS: readonly (keyof FromAdInput)[] = ["url", "title", "company", "text"];

export type FromAdParse = { ok: true; input: FromAdInput } | { ok: false; status: 400 | 413; code: string; detail: string };

/**
 * A request body as an ad to ingest: an object of strings with only the four
 * fields it may carry, under the size limit (the declared one, or the body
 * as read, whichever is larger). Unknown fields are refused rather
 * than ignored (a `source` here would read as an instruction to a step that
 * never looks at it), and so is a body with neither a link nor text. Whether
 * the link is acceptable and the text long enough is `ingest-url`'s to say, in
 * its own words.
 */
export function parseFromAd(body: unknown, declaredBytes: number): FromAdParse {
  // The declared length is a header a client may leave out or send as it likes (a
  // chunked body has none), so the size is also taken from the body as it was read.
  const read = typeof body === "object" && body !== null ? Buffer.byteLength(JSON.stringify(body), "utf8") : 0;
  if (!(Math.max(Number.isFinite(declaredBytes) ? declaredBytes : 0, read) <= FROM_AD_BODY_LIMIT)) {
    return { ok: false, status: 413, code: "too_large", detail: `Send at most ${String(FROM_AD_BODY_LIMIT / 1024)} KB: a job ad is shorter than that.` };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, status: 400, code: "bad_request", detail: "Send a link, or a title, company and the ad's text." };
  }
  const record = body as Record<string, unknown>;
  const input: FromAdInput = {};
  for (const [key, value] of Object.entries(record)) {
    if (!(FROM_AD_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, status: 400, code: "bad_request", detail: `This does not take a "${key}".` };
    }
    if (typeof value !== "string") {
      return { ok: false, status: 400, code: "bad_request", detail: `"${key}" must be text.` };
    }
    input[key as keyof FromAdInput] = value;
  }
  if ((input.url ?? "").trim() === "" && (input.text ?? "").trim() === "") {
    return { ok: false, status: 400, code: "bad_request", detail: "Give a link to the ad, or paste its text." };
  }
  // The same 200 the ingest holds a title and a company to, said here for both paths so a link
  // cannot carry a long one onto a command line.
  for (const key of ["title", "company"] as const) {
    if ((input[key] ?? "").trim().length > FROM_AD_NAME_LIMIT) {
      return { ok: false, status: 400, code: "bad_request", detail: `The ${key} may be at most ${String(FROM_AD_NAME_LIMIT)} characters.` };
    }
  }
  return { ok: true, input };
}

// --- rate limiting the paste route ------------------------------------------------------------

/**
 * A sliding window: at most `max` takes per key in any `windowMs`. Held in
 * memory, so a restart empties it; that is accepted for a limit whose job is to
 * bound the work one signed-in account can start (each paste spawns a process
 * that may fetch a page), not to keep anybody out.
 */
export class RateWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Count one use of `key` if the window has room. Otherwise say how many seconds until it does. */
  take(key: string, now: number = Date.now()): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true };
  }
}

/** Twelve pastes in ten minutes per profile: a batch of ads in one sitting, and no more. */
export const pasteLimiter = new RateWindow(12, 10 * 60 * 1000);
