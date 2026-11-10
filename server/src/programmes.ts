// The graduate programmes a person asked to be watched, as step 1k last read
// them, for the To do page and the evening email.
//
// `sync/<slug>/programme-watch.json` is written by
// pipeline/src/programme-watch.ts and by nothing else; this module only reads
// it. `profiles/<slug>/programmes.json` is the person's own list, and this
// module only asks whether it exists, to say "nothing is listed" rather than
// "nothing has been read".
//
// Three rules, the same as everywhere a record is read for a person:
//
//   - **A record that exists and will not parse is an error**, said by the
//     route and in the email, never an empty list. An empty list on To do in
//     February reads as "no programme has opened".
//   - **Everything shown is quoted.** The state, the closing date and who may
//     apply each come with the page's own sentence. Nothing here decides
//     whether the person is eligible; the page's sentence is shown and the
//     person reads it.
//   - **A failed read is said, beside the last good one.** `problem` is shown
//     with the state the page last gave, never in place of it.
//
// "Turned open" means the state became `open` at `changed_at`. The step keeps
// `changed_at` still across a failed read, so a page that would not load one
// morning does not open again the next.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot, type ProfileDirs } from "./profiles.js";

export type ProgrammeState = "open" | "closed" | "unknown";
export type EligibilityTopic = "graduation" | "degree" | "citizenship";

/** One programme, as the page shows it. */
export interface ProgrammeView {
  employer: string;
  programme: string;
  /** The programme's page, http or https only, or null when the record held anything else. */
  link: string | null;
  note: string | null;
  state: ProgrammeState;
  quote: string | null;
  conflicting: string[];
  closes: { date: string | null; quote: string } | null;
  eligibility: Array<{ about: EligibilityTopic[]; quote: string }>;
  checked_at: string | null;
  changed_at: string | null;
  attempted_at: string | null;
  problem: string | null;
  /** Open, and turned open within `RECENT_DAYS` of now. */
  opened_recently: boolean;
}

export interface ProgrammeWatchView {
  /** `never`: step 1k has not written a record for this profile. */
  record: "never" | "read";
  /** Whether profiles/<slug>/programmes.json exists. */
  listed: boolean;
  updated_at: string | null;
  /** Turned open recently first, newest first; then open, unknown, closed, by employer. */
  programmes: ProgrammeView[];
  opened_recently: number;
}

/** How long a programme that turned open stays at the top of To do. */
export const RECENT_DAYS = 7;

export const RECORD_NAME = "programme-watch.json";

export class ProgrammeWatchUnreadable extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function safeLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const STATES: readonly ProgrammeState[] = ["open", "closed", "unknown"];
const TOPICS: readonly EligibilityTopic[] = ["graduation", "degree", "citizenship"];

function timeOf(iso: string | null): number {
  if (iso === null) return Number.NaN;
  return new Date(iso).getTime();
}

function viewOf(raw: unknown, where: string, now: Date): ProgrammeView {
  if (!isRecord(raw)) throw new ProgrammeWatchUnreadable(`${where} is not an object`);
  const { employer, programme, state } = raw;
  if (typeof employer !== "string" || typeof programme !== "string") {
    throw new ProgrammeWatchUnreadable(`${where} has no employer or programme`);
  }
  if (typeof state !== "string" || !STATES.includes(state as ProgrammeState)) {
    throw new ProgrammeWatchUnreadable(`${where} has no valid state`);
  }
  const changedAt = textOrNull(raw.changed_at);
  const changed = timeOf(changedAt);
  const recent = state === "open" && Number.isFinite(changed) && now.getTime() - changed <= RECENT_DAYS * 86_400_000;
  return {
    employer,
    programme,
    link: safeLink(raw.url),
    note: textOrNull(raw.note),
    state: state as ProgrammeState,
    quote: textOrNull(raw.quote),
    conflicting: Array.isArray(raw.conflicting) ? raw.conflicting.filter((c): c is string => typeof c === "string") : [],
    closes: isRecord(raw.closes) && typeof raw.closes.quote === "string"
      ? { date: textOrNull(raw.closes.date), quote: raw.closes.quote }
      : null,
    eligibility: Array.isArray(raw.eligibility)
      ? raw.eligibility.filter(isRecord).flatMap((e) =>
          typeof e.quote === "string" && Array.isArray(e.about)
            ? [{ about: e.about.filter((a): a is EligibilityTopic => TOPICS.includes(a as EligibilityTopic)), quote: e.quote }]
            : [],
        )
      : [],
    checked_at: textOrNull(raw.checked_at),
    changed_at: changedAt,
    attempted_at: textOrNull(raw.attempted_at),
    problem: textOrNull(raw.problem),
    opened_recently: recent,
  };
}

const ORDER: Record<ProgrammeState, number> = { open: 0, unknown: 1, closed: 2 };

function ordered(list: ProgrammeView[]): ProgrammeView[] {
  return [...list].sort((a, b) => {
    if (a.opened_recently !== b.opened_recently) return a.opened_recently ? -1 : 1;
    if (a.opened_recently && b.opened_recently) return timeOf(b.changed_at) - timeOf(a.changed_at);
    if (a.state !== b.state) return ORDER[a.state] - ORDER[b.state];
    return a.employer.localeCompare(b.employer) || a.programme.localeCompare(b.programme);
  });
}

/**
 * The record, read. Null when step 1k has never written one; a throw of
 * `ProgrammeWatchUnreadable` when one exists and will not read or parse.
 */
export async function readProgrammeWatch(
  dirs: ProfileDirs,
  now: Date = new Date(),
): Promise<{ updated_at: string | null; programmes: ProgrammeView[] } | null> {
  const file = join(dirs.syncRoot, RECORD_NAME);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isRecord(err) && err.code === "ENOENT") return null;
    throw new ProgrammeWatchUnreadable(`the programme record could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ProgrammeWatchUnreadable(`the programme record will not parse (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isRecord(raw) || !Array.isArray(raw.programmes)) {
    throw new ProgrammeWatchUnreadable("the programme record is not in the shape step 1k writes");
  }
  return {
    updated_at: textOrNull(raw.updated_at),
    programmes: ordered(raw.programmes.map((p: unknown, i: number) => viewOf(p, `programmes[${i}]`, now))),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** What `GET /api/programmes` answers. Throws `ProgrammeWatchUnreadable` as `readProgrammeWatch` does. */
export async function programmeWatchView(dirs: ProfileDirs, now: Date = new Date()): Promise<ProgrammeWatchView> {
  const listed = await exists(join(profileRoot(dirs.slug), "programmes.json"));
  const read = await readProgrammeWatch(dirs, now);
  if (read === null) return { record: "never", listed, updated_at: null, programmes: [], opened_recently: 0 };
  return {
    record: "read",
    listed,
    updated_at: read.updated_at,
    programmes: read.programmes,
    opened_recently: read.programmes.filter((p) => p.opened_recently).length,
  };
}

/** The Sydney calendar date of a moment, as YYYY-MM-DD. */
function sydneyDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The hour `seeker-digest.timer` sends the evening email, Sydney time. */
const EVENING_HOUR = 18;

function sydneyHour(at: Date): number {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", hourCycle: "h23" }).format(at));
}

/**
 * The evening email's lines: programmes that turned open since the last email.
 *
 * `lastEvening` is the Sydney date the last evening email went out
 * (`last_evening`); only the date is recorded, not the time. A programme counts
 * when it turned open on a later Sydney day, or on that day from 6pm, when the
 * timer sends; or within the last day when no email has gone yet. An email
 * sent late, after a programme opened past 6pm, lists it twice rather than
 * never, which is the cheaper mistake.
 *
 * No record is no lines: most profiles watch nothing, and silence there is
 * accurate. A record that will not read is a line, never a throw, because one
 * profile's broken record must not stop the whole email.
 */
export async function programmesOpenedForEmail(
  dirs: ProfileDirs,
  lastEvening: string | undefined,
  now: Date = new Date(),
): Promise<{ lines: string[]; count: number }> {
  let read: Awaited<ReturnType<typeof readProgrammeWatch>>;
  try {
    read = await readProgrammeWatch(dirs, now);
  } catch (err) {
    return {
      lines: [`    The record of watched graduate programmes could not be read (${err instanceof Error ? err.message : String(err)}). This is not "none opened".`],
      count: 0,
    };
  }
  if (read === null) return { lines: [], count: 0 };
  const opened = read.programmes.filter((p) => {
    if (p.state !== "open" || p.changed_at === null) return false;
    const at = new Date(p.changed_at);
    if (Number.isNaN(at.getTime())) return false;
    if (lastEvening === undefined || lastEvening === "") return now.getTime() - at.getTime() <= 86_400_000;
    const day = sydneyDate(at);
    return day > lastEvening || (day === lastEvening && sydneyHour(at) >= EVENING_HOUR);
  });
  const lines: string[] = [];
  for (const p of opened) {
    lines.push(`    ${p.employer} — ${p.programme}`);
    if (p.quote !== null) lines.push(`      "${p.quote}"`);
    if (p.closes !== null) lines.push(`      Closing: "${p.closes.quote}"`);
    // The window and citizenship are the two that can rule him out; degree
    // sentences stay on To do, so the email stays short.
    for (const e of p.eligibility.filter((q) => q.about.includes("graduation") || q.about.includes("citizenship"))) {
      lines.push(`      Who may apply: "${e.quote}"`);
    }
  }
  return { lines, count: opened.length };
}
