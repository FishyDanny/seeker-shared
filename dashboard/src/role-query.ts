// The Jobs page's filter box: plain words search, `field:value` clauses narrow.
//
//   fit:>60, found:<1w, location:<20km|remote
//
// Added 14 October 2026 at Danny's request. Clauses are separated by commas and
// all must hold; `|` inside one clause means any of those values. A clause that
// cannot be read is reported by name and ignored, never guessed at: a filter
// that silently matched nothing would read as "no roles like that", which is
// the shape every other check here is written against.

import type { BoardJob, JobStatus } from "./types";
import { boardOf, BOARD_LABELS, type BoardKey } from "./role-filters";

const DAY_MS = 86_400_000;

/** One clause, ready to test a row. */
interface Clause {
  /** What was typed, for the summary line. */
  source: string;
  test: (job: BoardJob, now: number) => boolean;
}

export interface RoleQuery {
  clauses: Clause[];
  /** Words with no field, matched against title, employer and location. */
  words: string[];
  /** One sentence per clause that could not be read. */
  problems: string[];
}

/** The fields, in the order the legend lists them. */
export const QUERY_FIELDS: Array<{ field: string; example: string; meaning: string }> = [
  { field: "fit", example: "fit:>60", meaning: "Fit score. Use >, >=, <, <=, = or a range such as 60-80." },
  { field: "found", example: "found:<1w", meaning: "When the role was found. <7d is the last 7 days; >1m is older than a month. Units: d (days), w (weeks), m (months)." },
  { field: "location", example: "location:<20km|remote", meaning: "Distance from home in km, or unspecified (no suburb named), remote, hybrid, or a word in the location." },
  { field: "closes", example: "closes:<1w", meaning: "Closing date you recorded, from today. <1w closes within a week." },
  { field: "title", example: "title:analyst|engineer", meaning: "A word in the role title." },
  { field: "company", example: "company:bank", meaning: "A word in the employer's name." },
  { field: "status", example: "status:new|applied", meaning: "The status, by its first letters." },
  { field: "board", example: "board:seek|jora", meaning: `Where the role was found: ${Object.keys(BOARD_LABELS).join(", ")}.` },
  { field: "scored", example: "scored:ai", meaning: "ai for a model's score, estimate for a keyword estimate." },
];

type Compare = { op: "<" | "<=" | ">" | ">=" | "="; value: number } | { op: "range"; low: number; high: number };

/** `>60`, `<=7`, `=72`, `60-80`, `72`. Null when it is none of those. */
function readCompare(text: string, readNumber: (s: string) => number | null): Compare | null {
  const t = text.trim();
  const range = /^(.+?)\s*(?:-|\.\.)\s*(.+)$/.exec(t);
  if (range !== null && !/^[<>=]/.test(t)) {
    const low = readNumber(range[1] as string);
    const high = readNumber(range[2] as string);
    return low === null || high === null ? null : { op: "range", low: Math.min(low, high), high: Math.max(low, high) };
  }
  const m = /^(<=|>=|<|>|=)?\s*(.+)$/.exec(t);
  if (m === null) return null;
  const value = readNumber(m[2] as string);
  if (value === null) return null;
  return { op: (m[1] as "<" | "<=" | ">" | ">=" | "=" | undefined) ?? "=", value };
}

function compares(c: Compare, n: number): boolean {
  switch (c.op) {
    case "<":
      return n < c.value;
    case "<=":
      return n <= c.value;
    case ">":
      return n > c.value;
    case ">=":
      return n >= c.value;
    case "=":
      return n === c.value;
    case "range":
      return n >= c.low && n <= c.high;
  }
}

const plainNumber = (s: string): number | null => {
  const n = Number(s.trim());
  return s.trim() !== "" && Number.isFinite(n) ? n : null;
};

/** `7d`, `2w`, `1m`, or a bare number of days, as days. */
export function readSpan(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(d|days?|w|weeks?|m|months?)?$/i.exec(s.trim());
  if (m === null) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "d").toLowerCase()[0];
  return unit === "w" ? n * 7 : unit === "m" ? n * 30 : n;
}

/** `20km`, `20 km`, `20`. */
function readKm(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(?:km)?$/i.exec(s.trim());
  return m === null ? null : Number(m[1]);
}

function lower(s: string | undefined): string {
  return (s ?? "").toLowerCase();
}

const REMOTE = /\b(remote|work from home|wfh)\b/i;
const HYBRID = /\bhybrid\b/i;

/** One alternative of a location clause. */
function locationTest(value: string): ((job: BoardJob) => boolean) | string {
  const v = value.trim().toLowerCase();
  if (v === "unspecified" || v === "none" || v === "unknown") return (job) => job.distance_km === undefined;
  if (v === "remote") return (job) => REMOTE.test(`${job.location ?? ""} ${job.job_title}`);
  if (v === "hybrid") return (job) => HYBRID.test(`${job.location ?? ""} ${job.job_title}`);
  if (/^[<>=]/.test(v) || /^\d/.test(v)) {
    const c = readCompare(v, readKm);
    if (c === null) return `location: "${value.trim()}" is not a distance; try <20km`;
    return (job) => job.distance_km !== undefined && compares(c, job.distance_km);
  }
  return (job) => lower(job.location).includes(v);
}

/** Build the test for one `field:value` clause, or say why it cannot be read. */
function clauseFor(field: string, raw: string): Clause["test"] | string {
  const negate = raw.trim().startsWith("!");
  const body = negate ? raw.trim().slice(1) : raw;
  const options = body.split("|").map((o) => o.trim()).filter((o) => o !== "");
  if (options.length === 0) return `${field}: needs a value, such as ${QUERY_FIELDS.find((f) => f.field === field)?.example ?? `${field}:something`}`;

  const tests: Array<(job: BoardJob, now: number) => boolean> = [];
  for (const option of options) {
    switch (field) {
      case "fit": {
        const c = readCompare(option, plainNumber);
        if (c === null) return `fit: "${option}" is not a score; try fit:>60 or fit:60-80`;
        tests.push((job) => compares(c, job.fitness_score));
        break;
      }
      case "found": {
        const c = readCompare(option, readSpan);
        if (c === null) return `found: "${option}" is not an age; try found:<7d, found:<1w or found:>1m`;
        tests.push((job, now) => {
          const at = Date.parse(job.date_found);
          return !Number.isNaN(at) && compares(c, (now - at) / DAY_MS);
        });
        break;
      }
      case "closes": {
        const c = readCompare(option, readSpan);
        if (c === null) return `closes: "${option}" is not a span; try closes:<1w`;
        tests.push((job, now) => {
          if (job.deadline === undefined) return false;
          const at = Date.parse(job.deadline);
          return !Number.isNaN(at) && compares(c, (at - now) / DAY_MS);
        });
        break;
      }
      case "location": {
        const t = locationTest(option);
        if (typeof t === "string") return t;
        tests.push(t);
        break;
      }
      case "title":
        tests.push((job) => lower(job.job_title).includes(option.toLowerCase()));
        break;
      case "company":
        tests.push((job) => lower(job.company).includes(option.toLowerCase()));
        break;
      case "status": {
        const want = option.toLowerCase();
        tests.push((job) => (job.status as JobStatus).toLowerCase().startsWith(want));
        break;
      }
      case "board": {
        const want = option.toLowerCase().replace(/\s+/g, "-");
        const known = (Object.keys(BOARD_LABELS) as BoardKey[]).filter((k) => k.startsWith(want));
        if (known.length === 0) return `board: "${option}" is not a board; try ${Object.keys(BOARD_LABELS).join(", ")}`;
        tests.push((job) => known.includes(boardOf(job.url)));
        break;
      }
      case "scored": {
        const want = option.toLowerCase();
        if (want !== "ai" && !"estimate".startsWith(want)) return `scored: "${option}" is not ai or estimate`;
        const estimate = want !== "ai";
        tests.push((job) => isEstimateScore(job.scored_by) === estimate);
        break;
      }
      default:
        return `"${field}" is not a filter. The filters are ${QUERY_FIELDS.map((f) => f.field).join(", ")}`;
    }
  }
  return (job, now) => tests.some((t) => t(job, now)) !== negate;
}

/** A keyword estimate, as the table's score badge reads it: deterministic or unrecorded. */
function isEstimateScore(scoredBy: string | undefined): boolean {
  return scoredBy === undefined || scoredBy.trim() === "" || scoredBy.startsWith("deterministic");
}

/**
 * Read what was typed into the filter box.
 *
 * Commas separate clauses. A clause with a known field before a colon filters
 * on that field; anything else is a word to search for, as the box always did.
 */
export function parseRoleQuery(text: string): RoleQuery {
  const query: RoleQuery = { clauses: [], words: [], problems: [] };
  for (const part of text.split(",")) {
    const source = part.trim();
    if (source === "") continue;
    const m = /^([a-z]+)\s*:\s*(.*)$/i.exec(source);
    if (m === null) {
      query.words.push(source.toLowerCase());
      continue;
    }
    const test = clauseFor((m[1] as string).toLowerCase(), m[2] as string);
    if (typeof test === "string") query.problems.push(test);
    else query.clauses.push({ source, test });
  }
  return query;
}

/** Whether a row passes every clause and contains every word. */
export function matchesQuery(job: BoardJob, query: RoleQuery, now: number): boolean {
  for (const word of query.words) {
    const hay = `${job.job_title} ${job.company} ${job.location ?? ""}`.toLowerCase();
    if (!hay.includes(word)) return false;
  }
  return query.clauses.every((c) => c.test(job, now));
}
