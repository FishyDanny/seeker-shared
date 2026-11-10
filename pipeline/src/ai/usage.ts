// What each call to a model cost, recorded against the profile it was made for.
//
// ## Why this exists
//
// One install's key now answers for several people. The operator lets friends
// run scoring, tailoring and drafting on it and intends to charge them later,
// and "later" needs a record made now: tokens cannot be reconstructed from a
// provider's invoice, which is one number for the whole key.
//
// ## What is recorded, and what is not
//
// **Tokens are the fact; money is derived.** Each line holds the model and the
// token counts the provider reported for that one HTTP response. A price is a
// property of the day it is read, not of the call, so the server prices it at
// display from a table it labels as an estimate. Recording dollars here would
// freeze a guess into a billing record.
//
// **Absent is null, never zero.** The local router usually reports no usage.
// Writing 0 for that would say the call was free because it was measured, when
// the truth is it was not measured at all -- the shape `docs/checks.md` keeps
// naming. The server counts those calls and says it could not price them.
//
// **Every response is a line, retries included.** A retried request was paid
// for twice, and a record that showed one call would undercharge by exactly the
// failures nobody saw.
//
// **A call under the ceiling is recorded before it is sent, and settled after.**
// The daily ceiling on research and writing (`spend.ts`) can only stop what it
// can see. Until 22 October 2026 a call was recorded only when its answer came
// back, so a request our own timeout aborted, or a connection that dropped
// after the provider had started, was billed and counted as nothing, and the
// next attempt passed the ceiling on a record that said there was room (final
// review A, finding 4). So a call under the ceiling is first reserved
// (`reserveUsage`): a line carrying a `call` id and the most it may cost
// (`reserved_usd`), written before the request leaves. The line for its answer
// carries the same `call` id and settles it; the ceiling then counts the answer
// and not the reservation. A reservation nothing settled counts at its
// maximum. Over-counting is the safe direction for a stop.
//
// **For a call under the ceiling, a record that cannot be written stops it.**
// A reservation that cannot be appended means the call is not made, and an
// answer that cannot be recorded throws and stops the run: a ceiling reading
// a file that no longer grows would let research and writing spend without a
// stop for as long as the fault lasted (final review A, finding 5). Every other
// call keeps the old rule, that metering never stops a run: a full disk must
// not turn into a night with nothing scored or a mailbox nobody labels, and a
// write that fails there is reported once and dropped.
//
// **The day is the local day, and every line says which step made it.** The
// daily run fires between 08:30 and 09:30 Sydney, which is the previous date in
// UTC, so a UTC day files the morning's spend under yesterday; the daily ceiling
// on research and writing (`spend.ts`) reads today's lines and would see none of
// it. The step is what lets that ceiling count research and writing and leave
// scoring, review and mail alone: `withUsageStep` sets it for a stretch of
// work, so one process can score, then research, then write, under the right
// labels. Lines written before either change are still readable: they keep the
// UTC day they were written with, and read a missing search count as null.
//
// The file is append-only and held back from every sync, like the submission
// ledger: overwriting one host's copy with another's loses the calls only the
// first host made.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { SYNC_DIR } from "../paths.js";

/** One model response, as the provider described it. */
export interface UsageLine {
  /**
   * The LOCAL day, not the moment. Billing needs the month; the admin screen and
   * the privacy notice both say Seeker records no activity times, and a
   * timestamp per call would be one. Local, because the daily ceiling is a
   * local day's: see `localDay`.
   */
  at: string;
  profile: string;
  /**
   * Which step spent it: `score`, `letters`, `review`, `research`, `write`,
   * `draft-blocks`, `email-scan`, `mail-label`. The daily ceiling reads two of
   * them (see `spend.ts`).
   */
  step: string;
  /** `api-key`, `local-router` or `claude-cli`. */
  route: string;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  /** Whether this response was usable. A refused or truncated one still cost. */
  ok: boolean;
  /**
   * How many web searches this response ran, for a call made with the search
   * tool. Null when none was counted: a plain chat completion has no search to
   * count, and a line written before this field existed reads as null. Never 0
   * for "not measured".
   */
  web_search_calls: number | null;
  /**
   * The id of a call made under the ceiling: on its reservation and on the line
   * that settles it. Absent on every other line, and on lines written before
   * 22 October 2026.
   */
  call?: string;
  /**
   * On a reservation only: the most the call may cost, in US dollars, counted
   * against the ceiling until a line with the same `call` settles it.
   */
  reserved_usd?: number;
  /**
   * What the call cost in dollars, where that is known without a price table:
   * 0 on a `claude-cli` line, because the subscription is paid for by the
   * month (ai/claude-cli.ts). Absent everywhere else, where the dollars are
   * priced from the tokens when they are read, as the header says.
   */
  cost_usd?: number;
}

export interface UsageContext {
  profile: string;
  step: string;
}

/**
 * What a response reported about its own size. The chat endpoints say
 * `prompt_tokens` and `completion_tokens`; the Responses API says
 * `input_tokens` and `output_tokens`. Both are read, so a caller passes the
 * provider's `usage` object as it arrived and nobody maps it by hand.
 */
export interface ReportedUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
}

/** What a caller knows about a response that its `usage` object does not say. */
export interface UsageExtra {
  /** Searches the response ran, from the `web_search_call` items in its output. */
  webSearchCalls?: number;
  /** A cost known without a price table: 0 for the Claude subscription. Written as `cost_usd`. */
  costUsd?: number;
}

let context: UsageContext | null = null;
let warned = false;

/**
 * The step of the work in flight, held per async call chain.
 *
 * Not a variable saved and put back. Two stretches of work in flight together
 * (research on one role while another is being written) would each save the
 * other's label and restore it in the wrong order, and the next call would be
 * filed under a head it does not belong to -- which, with a ceiling that reads
 * two heads and not the rest, is money going uncounted.
 */
const stepScope = new AsyncLocalStorage<string>();

/** Who is told of each line recorded inside `withUsageObserver`. */
const observerScope = new AsyncLocalStorage<(line: UsageLine) => void>();

/**
 * Say whose calls follow, until told otherwise.
 *
 * Set by the entry point of a step rather than threaded through every caller.
 * `score.ts` delegates to `runAiScoring` in-process, so setting it inside that
 * function covers both ways in. A call made with no context is still recorded,
 * under an empty profile, rather than dropped: an unattributed cost is a bug to
 * find, and a missing one is a bill nobody can see.
 */
export function setUsageContext(next: UsageContext | null): void {
  context = next;
}

/**
 * Run `work` with its calls filed under `step`, and put the label back after.
 *
 * The step set here wins over the one in `setUsageContext` for as long as the
 * work runs -- including when it throws -- so one process can score under
 * `score`, research under `research` and write under `write` without any of
 * them knowing about the others. The profile still comes from the context.
 */
export function withUsageStep<T>(step: string, work: () => Promise<T>): Promise<T> {
  // The async wrapper makes a `work` that throws before its first await a
  // rejection, as every other failure of it is, rather than a throw out of here.
  return stepScope.run(step, async () => work());
}

/**
 * Run `work`, and tell `listener` of each line `recordUsage` makes for a call
 * inside it, written or not. For a caller that reports the size of its own
 * calls (`--compare-score` in ai-score.ts): the line is the one record of the
 * tokens a call took, and reading it back from the file would also find the
 * lines other processes append to it. It changes nothing that is recorded.
 */
export function withUsageObserver<T>(listener: (line: UsageLine) => void, work: () => Promise<T>): Promise<T> {
  return observerScope.run(listener, async () => work());
}

/**
 * The local calendar day a moment falls on, as `YYYY-MM-DD`.
 *
 * The same arithmetic as `localDayOf` in `apply/ledger.ts`, which is why a day
 * here and a day in the submission ledger agree, and not `toISOString()` alone.
 * The daily run fires between 08:30 and 09:30 Sydney, which is 22:30-23:30 UTC
 * on the **previous** date; a UTC day files that morning's spend under
 * yesterday. The containers run with `TZ=Australia/Sydney`.
 */
export function localDay(now: Date): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/** Build the line without writing it, so the shape can be tested on its own. */
export function usageLine(
  route: { kind: string; model: string },
  usage: ReportedUsage | undefined,
  ok: boolean,
  now: Date = new Date(),
  extra?: UsageExtra,
): UsageLine {
  return {
    at: localDay(now),
    profile: context?.profile ?? "",
    step: stepScope.getStore() ?? context?.step ?? "",
    route: route.kind,
    model: route.model,
    prompt_tokens: count(usage?.prompt_tokens ?? usage?.input_tokens),
    completion_tokens: count(usage?.completion_tokens ?? usage?.output_tokens),
    ok,
    web_search_calls: count(extra?.webSearchCalls),
    ...(extra?.costUsd === undefined ? {} : { cost_usd: extra.costUsd }),
  };
}

/** What a profile slug looks like when it is safe to join into a path. */
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** A profile slug safe to join into a path. Anything else is filed under `_unattributed`. */
function fileFor(profile: string): string {
  const slug = SAFE_SLUG.test(profile) ? profile : "_unattributed";
  return join(SYNC_DIR, slug, "ai-usage.jsonl");
}

/**
 * The profile the calls that follow are filed under, or null when there is none
 * that could be.
 *
 * Null for no context, an empty profile and a slug that is not a slug: all three
 * are filed under `_unattributed`, outside the daily ceiling on research and
 * writing (`spend.ts` reads `sync/<slug>/ai-usage.jsonl`). A caller that is about
 * to spend money against that ceiling asks here first and does not spend when
 * the answer is null.
 */
export function currentUsageProfile(): string | null {
  const profile = context?.profile ?? "";
  return SAFE_SLUG.test(profile) ? profile : null;
}

async function append(line: UsageLine): Promise<void> {
  const path = fileFor(line.profile);
  await mkdir(join(path, ".."), { recursive: true });
  await appendFile(path, `${JSON.stringify(line)}\n`, "utf8");
}

/**
 * Record a call under the ceiling before it is sent, at the most it may cost,
 * and return the id the line for its answer settles it with. Throws when the
 * line cannot be written, and the caller then does not make the call: a call
 * the ceiling cannot see is not made.
 */
export async function reserveUsage(route: { kind: string; model: string }, maxUsd: number): Promise<string> {
  const call = randomUUID();
  const line: UsageLine = { ...usageLine(route, undefined, false), call, reserved_usd: Math.max(0, maxUsd) };
  try {
    await append(line);
  } catch (err: unknown) {
    throw new Error(`the usage record could not be written (${String(err).slice(0, 160)}), so the call was not made`);
  }
  return call;
}

/**
 * Append one line for an answer.
 *
 * With `call`, it settles that reservation, and a line that cannot be written
 * throws: the money is spent, the reservation stands at its maximum, and the
 * run stops rather than go on spending past a record that has stopped growing.
 * Without one it never throws: the failure is reported once and dropped.
 */
export async function recordUsage(
  route: { kind: string; model: string },
  usage: ReportedUsage | undefined,
  ok: boolean,
  extra?: UsageExtra,
  call?: string,
): Promise<void> {
  const line: UsageLine = { ...usageLine(route, usage, ok, new Date(), extra), ...(call === undefined ? {} : { call }) };
  try {
    observerScope.getStore()?.(line);
  } catch {
    // A listener that fails is its own fault; the line is still written.
  }
  try {
    await append(line);
  } catch (err: unknown) {
    if (call !== undefined) {
      throw new Error(
        `the usage record could not be written (${String(err).slice(0, 160)}) for a call made under the daily ceiling; ` +
          "research and writing stop here, because the ceiling cannot see what it cannot read",
      );
    }
    if (!warned) {
      warned = true;
      console.error(`[usage] could not record model usage (${String(err).slice(0, 160)}); the run continues`);
    }
  }
}
