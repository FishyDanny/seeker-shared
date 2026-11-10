// How much of this install's model each profile has used, for charging later.
//
// `pipeline/src/ai/usage.ts` writes one line per model response into
// `sync/<slug>/ai-usage.jsonl`. This reads those lines and adds them up. It
// writes nothing.
//
// ## Tokens are the record, dollars are an estimate
//
// The pipeline records what the provider reported and nothing else. A price is
// applied here, at read time, from a table this file labels an estimate --
// because a price belongs to the day somebody reads it, and a dollar figure
// written into the log would freeze a guess into what looks like a bill.
//
// `config/usage-prices.json` overrides the table, keyed by model name (a dated
// snapshot of a model is priced as the model), in US dollars per million
// tokens:
//
//   { "gpt-4.1": { "input": 2.0, "output": 8.0 } }
//
// **A call that could not be priced is counted as unpriced, never as free.** A
// provider response with no token counts, or a model missing from the table,
// has no price, and is shown as a count beside the total -- a total that
// silently left them out would undercharge by exactly the calls nobody could
// see. The local router is the exception, and a known one: it runs on this
// install's own hardware and its price is zero whether or not it counted.
//
// ## The pipeline prices the same record to enforce a ceiling
//
// `pipeline/src/spend.ts` stops research and writing at a daily ceiling, and it
// prices the record with its own copy of the table and of the two constants
// below (`pipeline/src/ai/prices.ts`). `test/prices-drift.test.ts` holds the
// copies equal. This file only displays; the copy there is what is enforced, so
// a price overridden in `config/usage-prices.json` changes the figure shown and
// not the figure that stops a run.
//
// A line's day is the local day (`pipeline/src/ai/usage.ts`), so "this month"
// is the local month too: counted from the UTC date, the first ten hours of a
// month in Sydney would belong to the month before.
//
// ## A call under the ceiling is two lines
//
// Since 22 October 2026 a research or writing call is reserved before it is
// sent (a line with a `call` id and `reserved_usd`) and settled by the line for
// its answer, which carries the same id. Here a settled reservation is not a
// call: its answer is. A reservation nothing settled is a request that got no
// answer and may have been billed, so it is a call, counted as unpriced.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "./profiles.js";

export interface UsageLineView {
  at: string;
  step: string;
  route: string;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  ok: boolean;
  /** Searches the response ran. Null on a line that counted none, and on older lines. */
  web_search_calls: number | null;
  /** The id of a call made under the ceiling, on its reservation and on the line that settles it. */
  call?: string;
  /** On a reservation only: the most the call may cost, in US dollars. */
  reserved_usd?: number;
}

export interface Price {
  /** US dollars per million prompt tokens. */
  input: number;
  /** US dollars per million completion tokens. */
  output: number;
}

export interface UsageTotals {
  calls: number;
  /** Calls with token counts and a known price. */
  priced_calls: number;
  /** Calls with no token counts reported, or a model with no price. */
  unpriced_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  /**
   * Sum over priced calls, plus every web search a call ran (a search is a known
   * fee even on a call whose tokens could not be priced). An estimate; see the
   * header.
   */
  estimated_usd: number;
}

export interface UsageSummary {
  profile: string;
  this_month: UsageTotals;
  all_time: UsageTotals;
  /** This month, per step: `score`, `letters`, `review`, `research`, `write`, `email-scan`. */
  by_step: Record<string, UsageTotals>;
  /** Where the prices came from, so a screen can say "estimate" honestly. */
  price_source: "built-in estimate" | "config/usage-prices.json";
}

/**
 * Published list prices, as far as they were known when this was written.
 *
 * Matched by the model's own name or a dated snapshot of it (`priceFor`), so
 * `gpt-4.1-mini-2026-01-01` finds `gpt-4.1-mini`. Anything else is unpriced
 * rather than guessed.
 */
export const BUILT_IN_PRICES: Record<string, Price> = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1": { input: 2, output: 8 },
  "gpt-5-nano": { input: 0.05, output: 0.4 },
  "gpt-5-mini": { input: 0.25, output: 2 },
  "gpt-5": { input: 1.25, output: 10 },
  // Writer and reviewer since 12 October 2026. List price as reported then.
  "gpt-5.5": { input: 5, output: 30 },
  "o4-mini": { input: 1.1, output: 4.4 },
};

/** What one web search costs, on top of the tokens. Equal to the pipeline's; drift-tested. */
export const WEB_SEARCH_CALL_USD = 0.01;

/**
 * What the pipeline's ceiling counts a call it cannot price as. Not added to
 * `estimated_usd` here -- an unpriced call stays a count beside the total -- and
 * held equal to the pipeline's constant so a screen that quotes the ceiling's
 * arithmetic quotes the same number.
 */
export const UNPRICED_CALL_USD = 0.5;

function emptyTotals(): UsageTotals {
  return {
    calls: 0,
    priced_calls: 0,
    unpriced_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    estimated_usd: 0,
  };
}

/** What a provider appends to a model's name for a dated snapshot of it. */
const SNAPSHOT_SUFFIX = /^-\d{4}-\d{2}-\d{2}$/;

/**
 * The price for a model: its own entry, or the entry it is a dated snapshot of.
 * Anything else is null. Mirrors `priceFor` in pipeline/src/ai/prices.ts
 * (drift-tested): a longest-prefix match priced `gpt-5-pro` as `gpt-5` until
 * 22 October 2026, on this screen and at the ceiling alike.
 */
export function priceFor(model: string, table: Record<string, Price>): Price | null {
  if (Object.prototype.hasOwnProperty.call(table, model)) return table[model] ?? null;
  for (const name of Object.keys(table)) {
    if (model.startsWith(name) && SNAPSHOT_SUFFIX.test(model.slice(name.length))) return table[name] ?? null;
  }
  return null;
}

function coerceLine(value: unknown): UsageLineView | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.at !== "string" || typeof r.model !== "string") return null;
  const tokens = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  return {
    at: r.at,
    step: typeof r.step === "string" ? r.step : "",
    route: typeof r.route === "string" ? r.route : "",
    model: r.model,
    prompt_tokens: tokens(r.prompt_tokens),
    completion_tokens: tokens(r.completion_tokens),
    ok: r.ok === true,
    web_search_calls: tokens(r.web_search_calls),
    ...(typeof r.call === "string" && r.call !== "" ? { call: r.call } : {}),
    ...(tokens(r.reserved_usd) === null ? {} : { reserved_usd: tokens(r.reserved_usd) as number }),
  };
}

/** Parse the log. A torn last line is skipped, not fatal. */
export function parseUsageLog(text: string): UsageLineView[] {
  const out: UsageLineView[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    try {
      const line = coerceLine(JSON.parse(raw));
      if (line !== null) out.push(line);
    } catch {
      // An append interrupted mid-line. Everything before it still counts.
    }
  }
  return out;
}

function add(totals: UsageTotals, line: UsageLineView, table: Record<string, Price>): void {
  totals.calls += 1;
  // The router runs on this install's own hardware and costs nothing per call,
  // whether or not it reported token counts. That is a known price of zero,
  // not an unknown one. So is Danny's Claude subscription through the CLI
  // (`claude-cli`): paid by the month, recorded with its tokens and no dollars.
  if (line.route === "local-router" || line.route === "claude-cli") {
    totals.priced_calls += 1;
    totals.prompt_tokens += line.prompt_tokens ?? 0;
    totals.completion_tokens += line.completion_tokens ?? 0;
    return;
  }
  // A search is a known fee whether or not the tokens could be priced.
  totals.estimated_usd += (line.web_search_calls ?? 0) * WEB_SEARCH_CALL_USD;
  const price = priceFor(line.model, table);
  if (line.prompt_tokens === null || line.completion_tokens === null || price === null) {
    totals.unpriced_calls += 1;
    totals.prompt_tokens += line.prompt_tokens ?? 0;
    totals.completion_tokens += line.completion_tokens ?? 0;
    return;
  }
  totals.priced_calls += 1;
  totals.prompt_tokens += line.prompt_tokens;
  totals.completion_tokens += line.completion_tokens;
  totals.estimated_usd +=
    (line.prompt_tokens * price.input + line.completion_tokens * price.output) / 1_000_000;
}

/** Add up one profile's lines. Pure, so it is testable without a disk. */
export function summarise(
  profile: string,
  lines: UsageLineView[],
  table: Record<string, Price>,
  priceSource: UsageSummary["price_source"],
  now: Date = new Date(),
): UsageSummary {
  // The local month, to agree with a line's local day: see the header.
  const month = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 7);
  const summary: UsageSummary = {
    profile,
    this_month: emptyTotals(),
    all_time: emptyTotals(),
    by_step: {},
    price_source: priceSource,
  };
  // A reservation its answer settled is not a call of its own (see the header).
  const settled = new Set(lines.flatMap((l) => (l.call !== undefined && l.reserved_usd === undefined ? [l.call] : [])));
  for (const line of lines) {
    if (line.reserved_usd !== undefined && line.call !== undefined && settled.has(line.call)) continue;
    add(summary.all_time, line, table);
    if (line.at.slice(0, 7) === month) {
      add(summary.this_month, line, table);
      const key = line.step === "" ? "other" : line.step;
      summary.by_step[key] ??= emptyTotals();
      add(summary.by_step[key], line, table);
    }
  }
  const round = (t: UsageTotals): void => {
    t.estimated_usd = Math.round(t.estimated_usd * 10_000) / 10_000;
  };
  round(summary.this_month);
  round(summary.all_time);
  for (const t of Object.values(summary.by_step)) round(t);
  return summary;
}

/** The price table in force: the built-in one, with the config file over it. */
export async function loadPrices(): Promise<{ table: Record<string, Price>; source: UsageSummary["price_source"] }> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(ROOT, "config", "usage-prices.json"), "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { table: BUILT_IN_PRICES, source: "built-in estimate" };
    }
    const table: Record<string, Price> = { ...BUILT_IN_PRICES };
    for (const [model, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) continue;
      const v = value as Record<string, unknown>;
      if (typeof v.input === "number" && typeof v.output === "number" && v.input >= 0 && v.output >= 0) {
        table[model] = { input: v.input, output: v.output };
      }
    }
    return { table, source: "config/usage-prices.json" };
  } catch {
    // No override file is the ordinary state.
    return { table: BUILT_IN_PRICES, source: "built-in estimate" };
  }
}

/** One profile's usage. A profile that has never used a model reads as zero calls. */
export async function readUsage(slug: string): Promise<UsageSummary> {
  const { table, source } = await loadPrices();
  let text = "";
  try {
    text = await readFile(join(ROOT, "sync", slug, "ai-usage.jsonl"), "utf8");
  } catch (err) {
    // Only a missing file is "never used". Anything else is a read failure and
    // is thrown: a bill that silently read as zero is the worst version of it.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return summarise(slug, parseUsageLog(text), table, source);
}
