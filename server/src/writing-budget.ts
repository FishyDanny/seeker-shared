// What the host has spent today on research and writing, read the way the
// pipeline's ceiling reads it.
//
// The daily ceiling is enforced by `pipeline/src/spend.ts`: it prices every
// profile's `ai-usage.jsonl` and refuses a paid call that would pass the limit.
// This is the server's copy of that arithmetic, for one purpose: so the button
// for "Make my application" can say the day's limit is reached BEFORE it starts
// a run that would be refused at its first call, and so the role page can show
// the figure beside the button. It enforces nothing; the pipeline still asks
// fresh before every call, retries included.
//
// ## One total for the host
//
// Since 22 October 2026 the ceiling is one total for a local day across every
// profile on the host (Danny's decision; `dailyWritingBudgetUsd` keeps its name
// and means that total). So this reads every profile's record under the sync
// root, for its dollar total and nothing else, and the figure a person sees is
// the server's, not their own.
//
// ## It is a mirror, and it is held to its original
//
// Four things are copied, and `test/prices-drift.test.ts` runs both readers
// over the same records and fails if they ever disagree:
//
// - the steps the ceiling counts (`CEILING_STEPS`): `research` and `write`;
//   scoring, review and mail are somebody else's lines;
// - the price of a call: tokens at the model's price plus the searches it ran,
//   a call nobody can price counted at `UNPRICED_CALL_USD`, never as free, and
//   the local router counted as nothing;
// - a reservation: a call recorded before it was sent, at the most it may cost
//   (`reserved_usd`), which counts at that until a line with the same `call`
//   settles it;
// - the local day, by the arithmetic `usage.ts` uses for the month.
//
// ## Built-in prices, not the override
//
// `usage.ts` may price the display from `config/usage-prices.json`. The
// pipeline's ceiling does not read that file: it prices with its own copy of the
// built-in table. This reader prices with the built-in table too, because the
// figure that matters here is the one that will stop a run, and a screen that
// quoted an overridden price would promise room the pipeline will not give. The
// route says on the page when the file overrides a price, so the two figures are
// never silently different.
//
// ## A record that cannot be read stops the work
//
// An absent file is nothing spent. Any other read failure, and any line that is
// not a usage record, in any profile's record, throws: "I could not tell what
// was spent" must never read as "nothing was". The error names the profile and
// the line, so the page can say which line to delete without saying where the
// file lives. The usage display (`parseUsageLog`) skips a bad line, which is
// right for a display and exactly wrong for a stop. The one thing tolerated is
// a last line cut short with no newline after it: the mail labeller appends to
// this file every fifteen minutes holding no lock, so a reader that arrives
// mid-append has not found corruption.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import { BUILT_IN_PRICES, priceFor, UNPRICED_CALL_USD, WEB_SEARCH_CALL_USD, type Price } from "./usage.js";

/** The step labels the ceiling counts. Mirrors `CEILING_STEPS` in pipeline/src/spend.ts (drift-tested). */
export const CEILING_STEPS: readonly string[] = ["research", "write"];

/** One line of the usage record, as the ceiling reads it. */
interface CeilingLine {
  at: string;
  step: string;
  route: string;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  web_search_calls: number | null;
  call?: string;
  reserved_usd?: number;
}

/** A profile's usage record that cannot be read, named by profile and line so the page can say which. */
export class UnreadableUsageRecord extends Error {
  constructor(
    /** The profile directory the record is in. */
    readonly slug: string,
    /** The line that will not read, or null when the file itself cannot be read. */
    readonly line: number | null,
    message: string,
  ) {
    super(message);
    this.name = "UnreadableUsageRecord";
  }
}

function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A usage line from parsed JSON, or null when it is not one. Only `at` is required. */
function toLine(value: unknown): CeilingLine | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.at !== "string") return null;
  const reserved = whole(r.reserved_usd);
  return {
    at: r.at,
    step: text(r.step),
    route: text(r.route),
    model: text(r.model),
    prompt_tokens: whole(r.prompt_tokens),
    completion_tokens: whole(r.completion_tokens),
    web_search_calls: whole(r.web_search_calls),
    ...(typeof r.call === "string" && r.call !== "" ? { call: r.call } : {}),
    ...(reserved === null ? {} : { reserved_usd: reserved }),
  };
}

/**
 * What one recorded response cost, in US dollars. Mirrors `lineCostUsd` in
 * pipeline/src/spend.ts: the router is free, and so is Danny's Claude
 * subscription through the CLI (`claude-cli`, paid by the month, its searches
 * with it); a call with no token counts or no price counts at
 * `UNPRICED_CALL_USD`, and a search is a known fee on top.
 */
function lineCostUsd(line: CeilingLine, table: Record<string, Price>): number {
  if (line.route === "local-router" || line.route === "claude-cli") return 0;
  const searches = (line.web_search_calls ?? 0) * WEB_SEARCH_CALL_USD;
  const price = priceFor(line.model, table);
  if (line.prompt_tokens === null || line.completion_tokens === null || price === null) {
    return UNPRICED_CALL_USD + searches;
  }
  return (line.prompt_tokens * price.input + line.completion_tokens * price.output) / 1_000_000 + searches;
}

/** Every line of one record, every day. A line that cannot be read throws, named by profile and number. */
function readLines(content: string, path: string, slug: string): CeilingLine[] {
  const rows = content.split(/\r?\n/);
  const last = rows.length - 1;
  const endsWithNewline = content.endsWith("\n");
  const out: CeilingLine[] = [];
  rows.forEach((raw, i) => {
    if (raw.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      if (i === last && !endsWithNewline) return;
      throw new UnreadableUsageRecord(slug, i + 1, `${path}: line ${String(i + 1)} will not parse`);
    }
    const line = toLine(parsed);
    if (line === null) throw new UnreadableUsageRecord(slug, i + 1, `${path}: line ${String(i + 1)} is not a usage record`);
    out.push(line);
  });
  return out;
}

/**
 * What one record spent on `day`. Mirrors `spentOn` in pipeline/src/spend.ts:
 * a settled reservation counts as the line that settled it, an unsettled one
 * at its maximum, paired within the one record.
 */
function spentOn(lines: readonly CeilingLine[], day: string): number {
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
    spent += lineCostUsd(line, BUILT_IN_PRICES);
  }
  return spent;
}

/**
 * The local calendar day a moment falls on, as `YYYY-MM-DD`. Mirrors `localDay`
 * in pipeline/src/ai/usage.ts: the daily run fires between 08:30 and 09:30
 * Sydney, which is the previous date in UTC, and the containers run with
 * `TZ=Australia/Sydney`.
 */
export function localDay(now: Date): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * Each record, parsed, kept until the file changes.
 *
 * The role page asks for the day's spending every few seconds while a run goes,
 * and the records grow by a few hundred lines a day: parsing all of them on each
 * ask is work the Pi should not do for a figure that has not moved. The key is
 * the file's size and modification time, so any append is seen at once, and
 * nothing is kept for a file that could not be read. This is not a snapshot in
 * the sense that matters: the answer is always the files as they stand.
 */
const parsedRecords = new Map<string, { key: string; lines: CeilingLine[] }>();

async function readRecord(path: string, slug: string): Promise<CeilingLine[]> {
  let key: string;
  try {
    const info = await stat(path);
    key = `${String(info.size)}:${String(info.mtimeMs)}`;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new UnreadableUsageRecord(slug, null, `${path} cannot be read (${String(err).slice(0, 160)})`);
  }
  const held = parsedRecords.get(path);
  if (held !== undefined && held.key === key) return held.lines;
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (err: unknown) {
    // Gone between the two calls: nothing spent. Anything else stops the work.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new UnreadableUsageRecord(slug, null, `${path} cannot be read (${String(err).slice(0, 160)})`);
  }
  const lines = readLines(content, path, slug);
  parsedRecords.set(path, { key, lines });
  return lines;
}

/**
 * What the host has spent today on research and writing, across every
 * profile, and the ceiling.
 *
 * `syncDir` is the sync root, the directory holding every `sync/<slug>`.
 * Throws when any profile's record exists and cannot be read; the caller then
 * starts nothing that spends.
 */
export async function writingBudgetToday(syncDir: string, now: Date = new Date()): Promise<{ spent_usd: number; ceiling_usd: number }> {
  const day = localDay(now);
  let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
  try {
    entries = await readdir(syncDir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${syncDir} cannot be read (${String(err).slice(0, 160)})`);
    entries = [];
  }
  let spent = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    spent += spentOn(await readRecord(join(syncDir, entry.name, "ai-usage.jsonl"), entry.name), day);
  }
  return { spent_usd: spent, ceiling_usd: CONFIG.dailyWritingBudgetUsd };
}
