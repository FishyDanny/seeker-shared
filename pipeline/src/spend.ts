// The daily ceiling on research and writing, read from the usage records.
//
// Danny's budget is a few dollars a day on NEW research and writing: finding
// out about an employer, and writing the notes, the resume, the letter and the
// answers that go to it. Scoring, reviewing and mail sit outside it. This
// reads what has been spent today and says whether the next paid call still
// fits; the code that makes the call asks first and does not make it when the
// answer is no.
//
// ## It is a stop, not a warning
//
// A warning in a log is read the next morning, after the money has gone. A
// caller that wants to spend asks and, when the answer is no, does no model
// work and says why. Nothing here prints anything.
//
// ## One total for the host, since 22 October 2026
//
// The ceiling was a profile's own: `sync/<slug>/ai-usage.jsonl` against $5. On
// a host where several accounts each have a profile, all on one key, that was
// $5 for every profile and no total anywhere (final review D, finding 3).
// Danny decided on 22 October 2026 that it is one total for the host, for a
// local day, across every profile's research and writing:
// `dailyWritingBudgetUsd` in config/seeker.json keeps its name and now means
// that total. Any profile may use all of it. So the reader walks every
// directory under the sync root and adds up each `ai-usage.jsonl` it finds,
// reading another profile's file for its dollar total and nothing else.
//
// ## What it counts, and what it will not let out
//
// - **Two labels, today.** The step recorded on each line (`ai/usage.ts`) is
//   what separates research and writing from scoring: only `research` and
//   `write` count. The day is the local day.
// - **A call is counted before it is sent.** A call under the ceiling is
//   reserved at the most it may cost, then settled by the line for its answer
//   (`ai/usage.ts`). A settled reservation counts as its answer; one nothing
//   settled counts at its maximum, so a request that timed out or dropped is
//   not a request that cost nothing (final review A, finding 4). Asking and
//   reserving are one step (`claimCall`), under a lock shared by every process
//   on the host: two profiles preparing at once must not both read the same
//   room and both spend it.
// - **A call nobody can price is not free.** An api-key response with no token
//   counts, or from a model the table does not price, counts at
//   `UNPRICED_CALL_USD`. Otherwise pointing `SEEKER_WRITER_MODEL` at a new model
//   would be a way round the ceiling. The local router costs nothing per call
//   and counts nothing, measured or not, and neither does Danny's Claude
//   subscription through the CLI (`claude-cli`, paid by the month): its calls
//   are recorded with their tokens at `cost_usd: 0`, and the ceiling is not
//   asked before them (ai/claude-cli.ts).
// - **A record that cannot be read stops the work, whoever's it is.** An
//   absent file is zero spent (a profile that has never used a model), and that
//   is the only case that is. Any profile's file that exists and cannot be read,
//   or has a line that is not a usage record, throws, and the caller does no
//   model work: "I could not tell what was spent" must never read as "nothing
//   was". The one thing tolerated is a last line cut off with no newline after
//   it, because the mail labeller appends to the same file every fifteen
//   minutes holding no lock, and a reader that arrives mid-append has not found
//   corruption.
// - **Another account's fault is named only to the operator.** The refusal
//   reaches the person whose run it stopped (the run's output, the role page's
//   reason, the night summary), so for the profile whose run it is, it names
//   the file, the line and how the line starts: it is their own record. For
//   any other profile it says only that another account's record could not be
//   read, with no path, slug, line or text of it, and the detail is appended to
//   `usage-record-faults.log` at the top of the sync root, which no route
//   serves and no sync carries (an automated security review, 22 October 2026).
// - **Prices are the built-in table**, the pipeline's copy of the server's. The
//   server may price from `config/usage-prices.json` instead, so the figure on a
//   screen and the figure enforced here can differ if that file overrides a
//   price. The enforced one is this one.

import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { acquireLock } from "./apply/file-lock.js";
import { BUILT_IN_PRICES, UNPRICED_CALL_USD, WEB_SEARCH_CALL_USD, priceFor, type Price } from "./ai/prices.js";
import { currentUsageProfile, localDay, reserveUsage, type UsageLine } from "./ai/usage.js";
import { CONFIG } from "./config.js";
import { SYNC_DIR } from "./paths.js";

/** The step labels the ceiling counts. Everything else is somebody else's line. */
export const CEILING_STEPS: readonly string[] = ["research", "write"];

/** The lock that makes asking the ceiling and reserving a call one step, host-wide. */
export const CEILING_LOCK = ".writing-ceiling.lock";

/**
 * What one paid call is expected to cost, for asking before making it.
 *
 * Estimates, not prices: a real call is recorded at what the provider reported,
 * and these only decide whether to start one. They add up to about two dollars
 * a role before any rewrite.
 */
export const CALL_ESTIMATE_USD: Readonly<Record<"facts" | "notes" | "resume" | "letter" | "answer", number>> = {
  facts: 0.6,
  notes: 0.3,
  resume: 0.5,
  letter: 0.4,
  answer: 0.15,
};

export interface WritingBudget {
  /** The local day this is the budget for, `YYYY-MM-DD`. */
  day: string;
  ceilingUsd: number;
  /** Spent today on research and writing, across every profile on the host. */
  spentUsd: number;
  remainingUsd: number;
}

/**
 * What one recorded response cost, in US dollars.
 *
 * The local router is free whether or not it counted tokens, and so is the
 * Claude CLI: Danny's subscription is paid by the month, and its searches with
 * it (ai/claude-cli.ts). Read by the route, never by a line's own `cost_usd`,
 * so a line cannot price itself out of the ceiling. Any other route is
 * tokens times the model's price, plus the searches it ran; when the tokens or
 * the price are not known the call counts at `UNPRICED_CALL_USD` instead of
 * nothing, and its searches are still charged because they are known.
 */
export function lineCostUsd(line: UsageLine, table: Record<string, Price>): number {
  if (line.route === "local-router" || line.route === "claude-cli") return 0;
  const searches = (line.web_search_calls ?? 0) * WEB_SEARCH_CALL_USD;
  const price = priceFor(line.model, table);
  if (line.prompt_tokens === null || line.completion_tokens === null || price === null) {
    return UNPRICED_CALL_USD + searches;
  }
  return (line.prompt_tokens * price.input + line.completion_tokens * price.output) / 1_000_000 + searches;
}

function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A usage line from parsed JSON, or null when it is not one. Only `at` is required. */
function toLine(value: unknown): UsageLine | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.at !== "string") return null;
  const reserved = whole(r.reserved_usd);
  return {
    at: r.at,
    profile: text(r.profile),
    step: text(r.step),
    route: text(r.route),
    model: text(r.model),
    prompt_tokens: whole(r.prompt_tokens),
    completion_tokens: whole(r.completion_tokens),
    ok: r.ok === true,
    web_search_calls: whole(r.web_search_calls),
    ...(typeof r.call === "string" && r.call !== "" ? { call: r.call } : {}),
    ...(reserved === null ? {} : { reserved_usd: reserved }),
  };
}

/** The start of a line that will not read, short, for a refusal that names it. */
function shown(raw: string): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 60)}...` : flat;
}

/**
 * Every line of one record, every day. A line that cannot be read throws,
 * naming the file, the line and how it starts, so a person can find it and
 * delete it: corruption on the 17th is corruption today, because it may be a
 * call that was paid for. Only a last line with no newline after it is passed
 * over (see the header).
 */
function readLines(content: string, path: string): UsageLine[] {
  const rows = content.split(/\r?\n/);
  const last = rows.length - 1;
  const endsWithNewline = content.endsWith("\n");
  const out: UsageLine[] = [];
  const stopped =
    "Research and writing are stopped until that line is deleted or repaired: a record that cannot be read is not a " +
    "record of nothing spent.";
  rows.forEach((raw, i) => {
    if (raw.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      if (i === last && !endsWithNewline) return;
      throw new Error(`${path}: line ${String(i + 1)} will not parse (it starts "${shown(raw)}"). ${stopped}`);
    }
    const line = toLine(parsed);
    if (line === null) {
      throw new Error(`${path}: line ${String(i + 1)} is not a usage record (it starts "${shown(raw)}"). ${stopped}`);
    }
    out.push(line);
  });
  return out;
}

/**
 * What one record has spent on `day` on research and writing.
 *
 * A reservation that a later line settles counts as that line; one nothing
 * settled counts at its maximum, on the day it was made. A reservation and its
 * answer are paired within the one record, the profile's, where both are
 * written.
 */
export function spentOn(lines: readonly UsageLine[], day: string, table: Record<string, Price> = BUILT_IN_PRICES): number {
  const settled = new Set<string>();
  for (const line of lines) if (line.call !== undefined && line.reserved_usd === undefined) settled.add(line.call);
  let spent = 0;
  for (const line of lines) {
    if (line.at !== day || !CEILING_STEPS.includes(line.step)) continue;
    if (line.reserved_usd !== undefined) {
      if (line.call !== undefined && settled.has(line.call)) continue;
      spent += line.reserved_usd;
      continue;
    }
    spent += lineCostUsd(line, table);
  }
  return spent;
}

/** One profile directory's record, or null when it has none. Any other failure throws. */
async function readRecord(path: string): Promise<UsageLine[] | null> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${path} cannot be read (${String(err).slice(0, 160)}). Research and writing are stopped.`);
  }
  return readLines(content, path);
}

/** Where the full detail of another account's unreadable record goes: the operator's, served by no route. */
export const USAGE_FAULTS_LOG = "usage-record-faults.log";

/** What a person is told when another account's record stopped their run. Names nothing of it. */
export const ANOTHER_ACCOUNTS_RECORD =
  "another account's record of AI spending on this server could not be read, so nothing more is researched or written " +
  "until it is fixed. The fault is recorded for whoever runs this server. Research and writing are stopped.";

/**
 * Record another account's fault where only the operator reads it. A log that
 * cannot be written changes nothing: the run is refused either way.
 */
async function tellOperator(syncDir: string, detail: string): Promise<void> {
  const line = `${new Date().toISOString()} ${detail.replace(/\s+/g, " ")}\n`;
  await appendFile(join(syncDir, USAGE_FAULTS_LOG), line, "utf8").catch(() => undefined);
}

/**
 * What the host has spent today on research and writing, across every profile.
 *
 * `syncDir` is the sync root, the directory holding every profile's
 * `sync/<slug>`. Each directory in it with an `ai-usage.jsonl` counts; one
 * without counts nothing. A sync root that does not exist is nothing spent.
 * Anything else that goes wrong, in any profile's record, throws, and the
 * caller does no model work. `viewer` is the profile whose run this is (the
 * usage context's, unless named): a fault in its own record is named in full,
 * one in any other profile's is not (see the header).
 */
export async function writingBudget(
  syncDir: string = SYNC_DIR,
  now: Date = new Date(),
  viewer: string | null = currentUsageProfile(),
): Promise<WritingBudget> {
  let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
  try {
    entries = await readdir(syncDir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`${syncDir} cannot be read (${String(err).slice(0, 160)}). Research and writing are stopped.`);
    }
    entries = [];
  }
  const day = localDay(now);
  let spent = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    let lines: UsageLine[] | null;
    try {
      lines = await readRecord(join(syncDir, entry.name, "ai-usage.jsonl"));
    } catch (err: unknown) {
      if (entry.name === viewer) throw err;
      await tellOperator(syncDir, err instanceof Error ? err.message : String(err));
      throw new Error(ANOTHER_ACCOUNTS_RECORD);
    }
    if (lines !== null) spent += spentOn(lines, day);
  }
  const ceilingUsd = CONFIG.dailyWritingBudgetUsd;
  return { day, ceilingUsd, spentUsd: spent, remainingUsd: Math.max(0, ceilingUsd - spent) };
}

/**
 * Whether a call expected to cost `estimateUsd` still fits under the ceiling.
 * An estimate that is not a number does not fit.
 */
export function allows(budget: WritingBudget, estimateUsd: number): boolean {
  return budget.spentUsd + estimateUsd <= budget.ceilingUsd;
}

/** How the ceiling's own refusal begins, so a reader can tell it from a record that could not be read or written. */
export const CEILING_REFUSAL_START = "today's research and writing on this server has spent";

/** The sentence a refusal says when the ceiling has no room. */
export function overCeiling(budget: WritingBudget, what: string, estimateUsd: number): string {
  return (
    `${CEILING_REFUSAL_START} $${budget.spentUsd.toFixed(2)} of its ` +
    `$${budget.ceilingUsd.toFixed(2)} ceiling, and ${what} is expected to cost about $${estimateUsd.toFixed(2)}; it was not made`
  );
}

/** What `claimCall` is asked about. */
export interface CallClaim {
  /** The route the call goes to: its kind and model are written on the reservation. */
  route: { kind: string; model: string };
  /** What the call is expected to cost, which the ceiling is asked about (`CALL_ESTIMATE_USD`). */
  estimateUsd: number;
  /** The most it may cost, which is what it is reserved at (`maxCallCostUsd`). */
  maxCostUsd: number;
  /** What the call is, for the refusal: "a letter call". */
  what: string;
}

/**
 * Ask the ceiling for room for one paid call and, when there is room, reserve
 * the call at the most it may cost, before it is sent. One step, under a lock
 * every process on the host shares, so two runs cannot both read the same room
 * and both spend it.
 *
 * Returns the call's id for the line that settles it, or the refusal in words.
 * A record that cannot be read, a reservation that cannot be written, and a
 * lock that cannot be had are all refusals: in each, nothing is known to fit.
 */
export async function claimCall(claim: CallClaim, syncDir: string = SYNC_DIR): Promise<{ call: string } | { refused: string }> {
  let lock: Awaited<ReturnType<typeof acquireLock>>;
  try {
    await mkdir(syncDir, { recursive: true });
    lock = await acquireLock(join(syncDir, CEILING_LOCK), { staleAfterMs: 30_000, waitMs: 45_000, holder: `ceiling claim (pid ${String(process.pid)})` });
  } catch (err: unknown) {
    return { refused: `the daily ceiling could not be asked (${err instanceof Error ? err.message : String(err)}); ${claim.what} was not made` };
  }
  try {
    const budget = await writingBudget(syncDir);
    if (!allows(budget, claim.estimateUsd)) return { refused: overCeiling(budget, claim.what, claim.estimateUsd) };
    return { call: await reserveUsage(claim.route, claim.maxCostUsd) };
  } catch (err: unknown) {
    return { refused: err instanceof Error ? err.message : String(err) };
  } finally {
    await lock.release();
  }
}
