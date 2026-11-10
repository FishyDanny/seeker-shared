// Step 1k: watch the graduate programmes a person has listed, and say the day
// one opens.
//
//   npm run programme-watch -- --profile <slug> [--dry-run]
//
// ## Why
//
// Every 2027 actuarial, insurance, bank and government graduate intake the
// research of 9 November 2026 found had closed between March and August 2026,
// and the 2028 rounds are likely to open from about February 2027. The only
// software progressions on record were graduate programmes. A programme opens
// once a year for a few weeks, so the day it opens is worth knowing, and so is
// the sentence that says who may apply: Taylor Fry asks for applicants
// "graduating within the next 12 to 18 months", which may leave out somebody
// who finished in late 2025. `docs/seeker-combined-spec.md` W12 has the design.
//
// ## What it reads, and what it writes
//
// `profiles/<slug>/programmes.json` is written by the person, as
// `employers.json` is, and nothing in the pipeline writes it. Each entry names
// an employer, a programme and the programme's own page. For each one, at most
// once a Sydney day, this step reads robots.txt, fetches the page through the
// guarded fetch (every hop resolved and checked, a private address refused),
// reads robots.txt again for wherever a redirect landed, turns the page into
// text and records in `sync/<slug>/programme-watch.json`:
//
//   - `state`: `open`, `closed` or `unknown`, from explicit phrases only, with
//     the sentence that decided it quoted word for word;
//   - a closing date the page states, with its sentence;
//   - the sentences about graduation windows, degrees and citizenship, word
//     for word;
//   - when it was read, when the state last changed, and a short history.
//
// **`unknown` means the page was read and said nothing decisive**, never that
// it could not be read. A page that will not load, a robots.txt refusal or a
// private address is recorded as `problem`, beside the state and sentence of
// the last read that worked, which stay as they were: a 503 on one day must not
// turn a programme unknown and then "open again" the next.
//
// ## What it never does
//
// It never decides eligibility. The graduation-window sentence is quoted, as
// `restricted.ts` quotes a student-only sentence, and the person reads it. It
// calls no model, applies to nothing, and writes no raw ad: a programme page is
// not a job ad and nothing downstream may score one.
//
// A record file that exists and will not parse stops the run; only a missing
// file is an empty record, because an unreadable record read as empty would
// make every programme "turn open" again tomorrow.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write.js";
import { guardedFetch, robotsAllow, type FetchDeps } from "./extract/guarded-fetch.js";
import { htmlToText } from "./extract/html-text.js";
import { REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { SYNC_DIR } from "./paths.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { sydneyToday } from "./unsw-employability.js";

/** One programme the person asked to be watched, as `programmes.json` lists it. */
export interface ProgrammeEntry {
  employer: string;
  programme: string;
  url: string;
  note?: string;
}

export type ProgrammeState = "open" | "closed" | "unknown";

/** What an eligibility sentence is about. A sentence may be about several. */
export type EligibilityTopic = "graduation" | "degree" | "citizenship";

export interface EligibilityQuote {
  about: EligibilityTopic[];
  quote: string;
}

export interface ClosingQuote {
  /** YYYY-MM-DD, or null when the sentence names a day and month with no year. */
  date: string | null;
  quote: string;
}

export interface StateChange {
  state: ProgrammeState;
  at: string;
  quote: string | null;
}

/** One programme in `sync/<slug>/programme-watch.json`. */
export interface ProgrammeReading {
  employer: string;
  programme: string;
  url: string;
  note?: string;
  /**
   * What the last page that was read says. `unknown` before the first read and
   * when a read page said nothing decisive; never because a read failed.
   */
  state: ProgrammeState;
  /** The sentence that decided `state`, word for word, or null. */
  quote: string | null;
  /** When open and closed phrases both appear and no year settles it: the closed sentence. */
  conflicting: string[];
  closes: ClosingQuote | null;
  eligibility: EligibilityQuote[];
  /** When the page was last read successfully. Null until it has been. */
  checked_at: string | null;
  /** When `state` last changed, the first successful read included. */
  changed_at: string | null;
  /** When this step last tried, successful or not. Once a Sydney day is read from this. */
  attempted_at: string | null;
  /** Why the last attempt did not read the page, or null when it did. */
  problem: string | null;
  /** Where the page was read from, when a redirect moved it. */
  final_url?: string;
  /** How much text the page held, so a page that needs a browser is visible as one. */
  text_chars?: number;
  /** State changes, newest last, at most `HISTORY_LIMIT`. */
  history: StateChange[];
}

export interface WatchRecord {
  updated_at: string | null;
  programmes: ProgrammeReading[];
}

/** The most state changes kept per programme. */
export const HISTORY_LIMIT = 20;

/** The most eligibility sentences kept per programme, and the longest quote. */
const ELIGIBILITY_LIMIT = 8;
const QUOTE_LIMIT = 400;

/** Below this much text a page probably needs a browser to say anything. */
const THIN_TEXT_CHARS = 200;

export const RECORD_NAME = "programme-watch.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireText(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where}.${key} must be a non-empty string`);
  return value.trim();
}

/**
 * The programmes a `programmes.json` lists, or a throw that names the entry.
 *
 * **Refuses rather than skips**, as `coerceTracks` does: an entry dropped
 * quietly is a programme nobody is watching, and the only symptom is a February
 * when it opened and nothing said so. A URL must be http or https with no
 * credentials, and each URL may be listed once, because the record is keyed on
 * it. Unknown fields are refused, so a misspelt `url` is not a silent absence.
 */
export function coerceProgrammes(raw: unknown, where: string): ProgrammeEntry[] {
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);
  for (const key of Object.keys(raw)) {
    if (key !== "programmes") throw new Error(`${where} has an unknown field "${key}"`);
  }
  const list = raw.programmes;
  if (!Array.isArray(list)) throw new Error(`${where}.programmes must be an array`);
  const seen = new Set<string>();
  return list.map((entry: unknown, i: number) => {
    const at = `${where}.programmes[${i}]`;
    if (!isRecord(entry)) throw new Error(`${at} is not an object`);
    for (const key of Object.keys(entry)) {
      if (!["employer", "programme", "url", "note"].includes(key)) throw new Error(`${at} has an unknown field "${key}"`);
    }
    const employer = requireText(entry, "employer", at);
    const programme = requireText(entry, "programme", at);
    const url = requireText(entry, "url", at);
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`${at}.url is not a URL (got ${JSON.stringify(url)})`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`${at}.url must be http or https`);
    if (parsed.username !== "" || parsed.password !== "") throw new Error(`${at}.url must not carry credentials`);
    if (seen.has(parsed.toString())) throw new Error(`${at}.url is listed twice (${url})`);
    seen.add(parsed.toString());
    const out: ProgrammeEntry = { employer, programme, url: parsed.toString() };
    if (entry.note !== undefined) {
      if (typeof entry.note !== "string") throw new Error(`${at}.note must be a string`);
      if (entry.note.trim() !== "") out.note = entry.note.trim();
    }
    return out;
  });
}

function isMissing(err: unknown): boolean {
  return isRecord(err) && err.code === "ENOENT";
}

/** The listed programmes, or null when the profile has no `programmes.json`. */
export async function loadProgrammes(file: string, where: string): Promise<ProgrammeEntry[] | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where} is not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  return coerceProgrammes(raw, where);
}

/**
 * The record on disk. Only a missing file is an empty record; anything else
 * that will not read or parse throws and the run stops.
 */
export async function readWatchRecord(file: string): Promise<WatchRecord> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return { updated_at: null, programmes: [] };
    throw new Error(`${file} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} will not parse (${err instanceof Error ? err.message : String(err)}); it is not treated as empty`);
  }
  if (!isRecord(raw) || !Array.isArray(raw.programmes)) {
    throw new Error(`${file} is not a programme-watch record; it is not treated as empty`);
  }
  return {
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : null,
    programmes: raw.programmes.map((p: unknown, i: number) => coerceReading(p, `${file} programmes[${i}]`)),
  };
}

const STATES: readonly ProgrammeState[] = ["open", "closed", "unknown"];

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** One entry of the record, checked: this step's own output, so a bad one is a corrupt file. */
function coerceReading(raw: unknown, where: string): ProgrammeReading {
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);
  const { url, employer, programme, state } = raw;
  if (typeof url !== "string" || typeof employer !== "string" || typeof programme !== "string") {
    throw new Error(`${where} has no url, employer or programme`);
  }
  if (typeof state !== "string" || !STATES.includes(state as ProgrammeState)) throw new Error(`${where} has no valid state`);
  const reading: ProgrammeReading = {
    employer,
    programme,
    url,
    state: state as ProgrammeState,
    quote: textOrNull(raw.quote),
    conflicting: Array.isArray(raw.conflicting) ? raw.conflicting.filter((c): c is string => typeof c === "string") : [],
    closes: isRecord(raw.closes) && typeof raw.closes.quote === "string"
      ? { date: textOrNull(raw.closes.date), quote: raw.closes.quote }
      : null,
    eligibility: Array.isArray(raw.eligibility)
      ? raw.eligibility.filter(isRecord).flatMap((e) =>
          typeof e.quote === "string" && Array.isArray(e.about)
            ? [{ about: e.about.filter((a): a is EligibilityTopic => a === "graduation" || a === "degree" || a === "citizenship"), quote: e.quote }]
            : [],
        )
      : [],
    checked_at: textOrNull(raw.checked_at),
    changed_at: textOrNull(raw.changed_at),
    attempted_at: textOrNull(raw.attempted_at),
    problem: textOrNull(raw.problem),
    history: Array.isArray(raw.history)
      ? raw.history.filter(isRecord).flatMap((h) =>
          typeof h.at === "string" && typeof h.state === "string" && STATES.includes(h.state as ProgrammeState)
            ? [{ state: h.state as ProgrammeState, at: h.at, quote: textOrNull(h.quote) }]
            : [],
        )
      : [],
  };
  if (typeof raw.note === "string") reading.note = raw.note;
  if (typeof raw.final_url === "string") reading.final_url = raw.final_url;
  if (typeof raw.text_chars === "number") reading.text_chars = raw.text_chars;
  return reading;
}

// ---------------------------------------------------------------------------
// Reading a page
// ---------------------------------------------------------------------------

/** Lines, then sentences: a navigation item or a bullet is a clause of its own. */
export function clauses(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/))
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * The sentence, or the part of a long one around the match. A cut end is
 * marked "...", and everything between the marks is the page's own text.
 */
function quoteAround(sentence: string, index: number): string {
  if (sentence.length <= QUOTE_LIMIT) return sentence;
  let start = Math.max(0, index - 180);
  let end = Math.min(sentence.length, start + QUOTE_LIMIT);
  if (start > 0) {
    const space = sentence.indexOf(" ", start);
    if (space !== -1 && space < index) start = space + 1;
  }
  if (end < sentence.length) {
    const space = sentence.lastIndexOf(" ", end);
    if (space > index) end = space;
  }
  return `${start > 0 ? "..." : ""}${sentence.slice(start, end)}${end < sentence.length ? "..." : ""}`;
}

/** The first clause matching any pattern, quoted, with where it matched. */
function firstMatch(list: readonly string[], patterns: readonly RegExp[]): string | null {
  for (const clause of list) {
    for (const pattern of patterns) {
      const m = pattern.exec(clause);
      if (m !== null) return quoteAround(clause, m.index);
    }
  }
  return null;
}

/**
 * Applications are open, said in so many words. The subject and the verb sit
 * together, with at most a "for the 2028 program" between them: a free gap
 * would read a navigation bar ("Applications Apply now Open roles") as open,
 * and a page misread as open never turns open, which is the miss this step
 * exists to prevent. The closed patterns are held to the same shape for the
 * same reason. "Applications open in February

 * each year" is Taylor Fry's schedule, not a state, so a bare "applications
 * open" counts only as a whole clause ("Applications open now!") or followed by
 * how long ("until 15 March", "and close on").
 */
const OPEN: readonly RegExp[] = [
  /\bapplications?(?:\s+(?:for|to|into)\s+[^.!?]{1,80}?)?\s+(?:are\s+|is\s+)?now\s+open\b/i,
  /\bapplications?(?:\s+(?:for|to|into)\s+[^.!?]{1,80}?)?\s+(?:are|is)\s+(?:currently\s+)?open\b(?!\s+(?:in|from|on|between|each|every|annually|later|again|to)\b)/i,
  /^(?:[^.!?]{0,60}\s)?applications?\s+(?:are\s+)?open(?:\s+now)?\s*[!.]?$/i,
  /\bapplications?\s+(?:are\s+)?(?:now\s+)?open\s+(?:until|till|through|and\s+close)\b/i,
  /\b(?:now|currently)\s+(?:accepting|taking|receiving)\s+applications\b/i,
  /\bapplications?\s+(?:are\s+)?(?:now\s+)?being\s+accepted\b/i,
  /\b(?:program|programme|intake|recruitment)\s+(?:is\s+)?now\s+open\b/i,
  /\bnow\s+recruiting\b/i,
];

/** Applications are closed, said in so many words. */
const CLOSED: readonly RegExp[] = [
  /\bapplications?(?:\s+(?:for|to|into)\s+[^.!?]{1,80}?)?\s+(?:are|is|have|has|were|was)\s+(?:now\s+|currently\s+|officially\s+)?closed\b/i,
  /\bapplications?\s+(?:have\s+|are\s+)?(?:now\s+)?closed\b/i,
  /\b(?:program|programme|intake|recruitment|round|campaign)\b[^.!?]{0,40}?\b(?:is|are|has|have)\s+(?:now\s+)?closed\b/i,
  /\b(?:no\s+longer|not\s+currently|not\s+presently)\s+(?:accepting|taking|receiving)\s+applications\b/i,
  /\bapplications?\s+(?:are|is)\s+(?:currently\s+)?not\s+(?:currently\s+|yet\s+)?open\b/i,
];

/** Not open yet: an invitation to wait. Read as closed when nothing above decided. */
const NOT_YET: readonly RegExp[] = [
  /\bregister\s+(?:your\s+)?interest\b/i,
  /\b(?:will|expected\s+to|due\s+to)\s+(?:re)?open\b/i,
  /\b(?:re)?open(?:s|ing)\s+(?:in|on|from|soon|again|later|early|mid|late)\b/i,
  /\bnot\s+yet\s+open\b/i,
];

const APPLY_NOW = /\bapply\s+now\b/gi;

/** The latest four-digit year a sentence names, or null. */
function latestYear(sentence: string): number | null {
  const years = [...sentence.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
  return years.length === 0 ? null : Math.max(...years);
}

export interface StateReading {
  state: ProgrammeState;
  quote: string | null;
  conflicting: string[];
}

/**
 * Open, closed or unknown, from explicit phrases only, in this order:
 *
 *   1. An open sentence and a closed sentence both: the one naming the later
 *      year wins ("2028 is open" over "2027 has closed"); without two years to
 *      compare, `unknown`, with both quoted.
 *   2. A closed sentence: closed.
 *   3. An open sentence: open, whatever else the page invites.
 *   4. Register interest, will open, opening in: closed.
 *   5. "Apply now" within 200 characters of "graduate": open. Last, because
 *      nearly every careers page carries an Apply now button.
 *   6. Anything else: unknown.
 */
export function readState(text: string): StateReading {
  const list = clauses(text);
  const open = firstMatch(list, OPEN);
  const closed = firstMatch(list, CLOSED);
  if (open !== null && closed !== null) {
    const openYear = latestYear(open);
    const closedYear = latestYear(closed);
    if (openYear !== null && closedYear !== null && openYear !== closedYear) {
      return openYear > closedYear
        ? { state: "open", quote: open, conflicting: [closed] }
        : { state: "closed", quote: closed, conflicting: [open] };
    }
    return { state: "unknown", quote: open, conflicting: [closed] };
  }
  if (closed !== null) return { state: "closed", quote: closed, conflicting: [] };
  if (open !== null) return { state: "open", quote: open, conflicting: [] };
  const notYet = firstMatch(list, NOT_YET);
  if (notYet !== null) return { state: "closed", quote: notYet, conflicting: [] };
  const flat = text.replace(/\s+/g, " ");
  for (const m of flat.matchAll(APPLY_NOW)) {
    const at = m.index ?? 0;
    const window = flat.slice(Math.max(0, at - 200), at + 200);
    if (/\bgraduat/i.test(window)) {
      const start = Math.max(0, at - 120);
      const end = Math.min(flat.length, at + 120);
      return {
        state: "open",
        quote: `${start > 0 ? "..." : ""}${flat.slice(start, end).trim()}${end < flat.length ? "..." : ""}`,
        conflicting: [],
      };
    }
  }
  return { state: "unknown", quote: null, conflicting: [] };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";

function isoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** A date a sentence states, as { date } (null year-less), or null when it states none. */
export function dateIn(sentence: string): { date: string | null } | null {
  const iso = /\b(20\d\d)-(\d{2})-(\d{2})\b/.exec(sentence);
  if (iso !== null) {
    const d = isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (d !== null) return { date: d };
  }
  const slashed = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/.exec(sentence);
  if (slashed !== null) {
    const d = isoDate(Number(slashed[3]), Number(slashed[2]), Number(slashed[1]));
    if (d !== null) return { date: d };
  }
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH}(?:,?\\s+(20\\d\\d))?\\b`, "i").exec(sentence);
  if (dayFirst !== null) {
    const month = MONTHS[(dayFirst[2] ?? "").toLowerCase()];
    if (month !== undefined) {
      if (dayFirst[3] === undefined) return { date: null };
      const d = isoDate(Number(dayFirst[3]), month, Number(dayFirst[1]));
      if (d !== null) return { date: d };
    }
  }
  const monthFirst = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\b`, "i").exec(sentence);
  if (monthFirst !== null) {
    const month = MONTHS[(monthFirst[1] ?? "").toLowerCase()];
    if (month !== undefined) {
      if (monthFirst[3] === undefined) return { date: null };
      const d = isoDate(Number(monthFirst[3]), month, Number(monthFirst[2]));
      if (d !== null) return { date: d };
    }
  }
  return null;
}

const CLOSING_WORDS = /\b(?:clos(?:e|es|ed|ing)|deadline|until|due\s+by|submit\s+by)\b/i;

/** The first sentence that states when applications close, with its date. */
export function readClosing(text: string): ClosingQuote | null {
  for (const clause of clauses(text)) {
    const word = CLOSING_WORDS.exec(clause);
    if (word === null) continue;
    const found = dateIn(clause);
    if (found === null) continue;
    return { date: found.date, quote: quoteAround(clause, word.index) };
  }
  return null;
}

const ELIGIBILITY: ReadonlyArray<{ about: EligibilityTopic; patterns: readonly RegExp[] }> = [
  {
    about: "graduation",
    patterns: [
      /\bgraduat\w*\b[^.!?]{0,80}?\b(?:within|between|since|after|before|no\s+(?:earlier|later|more)\s+than|in\s+the\s+(?:last|past|next)|recent(?:ly)?)\b/i,
      /\bgraduat(?:ed|ing|e)\s+(?:in|by|from|between|during)\s+(?:[A-Za-z]+\s+)?20\d\d\b/i,
      /\b(?:within|between|since|after|before|in\s+the\s+(?:last|past|next)|recent(?:ly)?)\b[^.!?]{0,60}?\bgraduat\w*/i,
      /\b(?:penultimate|final)[-\s]year\b/i,
      /\bcurrently\s+(?:enrolled|studying|completing)\b/i,
      /\bcomplet\w*\b[^.!?]{0,60}?\b(?:degree|studies|qualification)\b[^.!?]{0,60}?\b(?:within|between|since|after|before|by|20\d\d)\b/i,
    ],
  },
  {
    about: "citizenship",
    patterns: [
      /\bcitizen\w*\b/i,
      /\bpermanent\s+residen\w*/i,
      /\bwork(?:ing)?\s+rights\b/i,
      /\bright\s+to\s+work\b/i,
      /\bvisa\b/i,
      /\b(?:security|baseline)\s+clearance\b/i,
      /\bnegative\s+vetting\b|\bNV[12]\b/,
    ],
  },
  {
    about: "degree",
    patterns: [
      /\b(?:credit|distinction|pass)\s+average\b|\bWAM\b|\bGPA\b/,
      /\b(?:degree|bachelor\w*|master\w*|honours|qualification)\b[^.!?]{0,80}?\b(?:must|required?|requires|need\w*|eligib\w*|minimum|in\s+(?:actuarial|mathematics|maths|statistics|computer|science|engineering|economics|commerce|finance|data|a\s+related|a\s+relevant))\b/i,
      /\b(?:must|required?|requires|need\w*|eligib\w*|minimum)\b[^.!?]{0,80}?\b(?:degree|bachelor\w*|master\w*|honours|qualification)\b/i,
    ],
  },
];

/** The sentences about who may apply, word for word. Never a verdict. */
export function readEligibility(text: string): EligibilityQuote[] {
  const out: EligibilityQuote[] = [];
  const seen = new Set<string>();
  for (const clause of clauses(text)) {
    const about: EligibilityTopic[] = [];
    let at = -1;
    for (const topic of ELIGIBILITY) {
      for (const pattern of topic.patterns) {
        const m = pattern.exec(clause);
        if (m === null) continue;
        about.push(topic.about);
        if (at === -1) at = m.index;
        break;
      }
    }
    if (about.length === 0) continue;
    const quote = quoteAround(clause, at);
    if (seen.has(quote)) continue;
    seen.add(quote);
    out.push({ about, quote });
    if (out.length >= ELIGIBILITY_LIMIT) break;
  }
  return out;
}

/** Everything one read of a page yields. */
export interface PageReading extends StateReading {
  closes: ClosingQuote | null;
  eligibility: EligibilityQuote[];
  text_chars: number;
}

/** A page's HTML, read. Pure: no fetch, no clock. */
export function readPage(html: string): PageReading {
  const text = htmlToText(html);
  return { ...readState(text), closes: readClosing(text), eligibility: readEligibility(text), text_chars: text.length };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export interface WatchDeps {
  fetchDeps?: FetchDeps;
  /** Between programmes. The tests pass one that does not wait. */
  pause?: (ms: number) => Promise<void>;
}

export interface WatchCounts {
  listed: number;
  read: number;
  failed: number;
  waited: number;
  changed: number;
  opened: number;
}

function blankReading(entry: ProgrammeEntry): ProgrammeReading {
  return {
    ...entry,
    state: "unknown",
    quote: null,
    conflicting: [],
    closes: null,
    eligibility: [],
    checked_at: null,
    changed_at: null,
    attempted_at: null,
    problem: null,
    history: [],
  };
}

/** Fetch one page as robots.txt allows, through the guard. A result, never a throw. */
async function fetchPage(url: string, deps: FetchDeps | undefined): Promise<{ ok: true; html: string; finalUrl: string } | { ok: false; why: string }> {
  const allowed = await robotsAllow(url, deps);
  if (!allowed.ok) return { ok: false, why: allowed.why };
  const page = await guardedFetch(url, deps);
  if (!page.ok) return { ok: false, why: page.why };
  // A redirect lands on a host whose robots.txt was not the one read.
  if (page.finalUrl !== url) {
    const landed = await robotsAllow(page.finalUrl, deps);
    if (!landed.ok) return { ok: false, why: `redirected to a page ${landed.why}` };
  }
  return { ok: true, html: page.text, finalUrl: page.finalUrl };
}

/**
 * Read every listed programme not already tried today, and return the new
 * record. The record keeps only the programmes the list names: the list is
 * the person's, and a programme taken off it is no longer watched.
 */
export async function watchProgrammes(
  programmes: readonly ProgrammeEntry[],
  previous: WatchRecord,
  now: Date,
  deps: WatchDeps = {},
): Promise<{ record: WatchRecord; counts: WatchCounts; lines: string[] }> {
  const pause = deps.pause ?? sleep;
  const today = sydneyToday(now);
  const at = now.toISOString();
  const byUrl = new Map(previous.programmes.map((p) => [p.url, p]));
  const counts: WatchCounts = { listed: programmes.length, read: 0, failed: 0, waited: 0, changed: 0, opened: 0 };
  const lines: string[] = [];
  const out: ProgrammeReading[] = [];
  let requested = false;

  for (const entry of programmes) {
    const old = byUrl.get(entry.url);
    const reading: ProgrammeReading = old === undefined ? blankReading(entry) : { ...old, ...entry };
    if (entry.note === undefined) delete reading.note;
    if (reading.attempted_at !== null && sydneyToday(new Date(reading.attempted_at)) === today) {
      counts.waited += 1;
      out.push(reading);
      continue;
    }
    if (requested) await pause(REQUEST_DELAY_MS);
    requested = true;
    reading.attempted_at = at;
    const page = await fetchPage(entry.url, deps.fetchDeps);
    if (!page.ok) {
      // The state and sentence of the last good read stay. Not closed.
      reading.problem = page.why;
      counts.failed += 1;
      lines.push(`  ! ${entry.employer} - ${entry.programme}: not read (${page.why})`);
      out.push(reading);
      continue;
    }
    const read = readPage(page.html);
    counts.read += 1;
    const firstRead = reading.checked_at === null;
    const changed = firstRead || read.state !== reading.state;
    reading.state = read.state;
    reading.quote = read.quote;
    reading.conflicting = read.conflicting;
    reading.closes = read.closes;
    reading.eligibility = read.eligibility;
    reading.checked_at = at;
    reading.problem = null;
    reading.text_chars = read.text_chars;
    if (page.finalUrl !== entry.url) reading.final_url = page.finalUrl;
    else delete reading.final_url;
    if (changed) {
      reading.changed_at = at;
      reading.history = [...reading.history, { state: read.state, at, quote: read.quote }].slice(-HISTORY_LIMIT);
      counts.changed += 1;
      if (read.state === "open") counts.opened += 1;
    }
    const thin = read.text_chars < THIN_TEXT_CHARS ? ` (the page held only ${read.text_chars} characters of text; it may need a browser)` : "";
    const mark = changed ? (firstRead ? "first read" : "CHANGED") : "same";
    lines.push(`  ${read.state.padEnd(7)} ${entry.employer} - ${entry.programme} [${mark}]${thin}`);
    if (read.quote !== null) lines.push(`          "${read.quote}"`);
    out.push(reading);
  }
  return { record: { updated_at: at, programmes: out }, counts, lines };
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const dryRun = argv.includes("--dry-run");
  const profile = await loadProfile();
  const where = `profiles/${profile.slug}/programmes.json`;
  const programmes = await loadProgrammes(profile.programmesFile, where);
  if (programmes === null) {
    // run-steps.ts reads a leading "skipped:" as a skip, not a quiet success.
    console.log(`skipped: no ${where}, so no graduate programme is watched for ${profile.slug}`);
    return;
  }
  const recordFile = join(SYNC_DIR, profile.slug, RECORD_NAME);
  const previous = await readWatchRecord(recordFile);
  const { record, counts, lines } = await watchProgrammes(programmes, previous, new Date());
  for (const line of lines) console.log(line);
  if (!dryRun) await writeFileAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`);
  // Every count, every run, including the zeroes. docs/checks.md rule 2.
  console.log(
    `programme-watch [${profile.slug}]: ${counts.listed} listed, ${counts.read} read, ${counts.failed} not read, ` +
      `${counts.waited} already read today, ${counts.changed} changed state, ${counts.opened} turned open` +
      (dryRun ? " (DRY RUN, nothing saved)" : ""),
  );
}

// Command and library both. Without the guard, importing this for its pure
// parts would run a read.
if (/[\\/]programme-watch\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("programme-watch step failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
