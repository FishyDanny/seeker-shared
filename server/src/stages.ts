// What happened after the application was sent.
//
// Seeker tracks a role up to the moment it goes out, and then tracks what
// arrives in the mailbox. Everything between an interview invitation and an
// outcome has lived in a notes file and in somebody's memory — a one-way video
// recorded on a date, an assessment centre expected in a window, a Workday
// application Seeker cannot submit to at all. That is the part of a job search
// that matters most and the part the product did not hold.
//
// ## Every stage is the operator's, and nothing here infers one
//
// This file joins `status-overrides.json` and the rest of `sync/<slug>/` as
// operator-owned. No pipeline step writes it, `sync-pi.mjs` holds it back in
// both directions, and there is deliberately no code path that adds a stage
// from a mailbox signal.
//
// The mailbox may *propose* — that is what `email-signals.json` already does,
// quoting the employer's own sentence — and the operator clicks. The distinction
// is the one CLAUDE.md draws for status: a rejection email is a fact the
// employer stated, which is exactly why it is worth surfacing, and it is still
// not the same thing as the operator having read it and decided.
//
// **Nothing is ever produced by silence.** There is no stage meaning "no reply",
// for the same reason `proposedStatus` has no entry yielding `Ghosted`.
//
// ## Why it lives here rather than in a notes file
//
// The evidence for an interview answer is already in the system: the talking
// points, the resume that was sent, the letter that was sent, and the block ids
// behind every claim in them. Preparation means reading exactly those, and
// having them one click from the interview date is most of the value. A notes
// file cannot link to any of it.

//
// ## A result and a time, both his (9 November 2026)
//
// A stage may carry a `result` Danny chose (`pending`, `progressed`,
// `unsuccessful`, `offer`) and a `time` with an IANA time zone, so the outcomes
// view can count interviews and offers from his own entries and a confirmed
// interview can be downloaded as a calendar file (`stage-ics.ts`). Nothing sets
// either for him: no signal, no status and no date passing fills in a result,
// for the reason above. Before this no status record had ever reached
// Interviewing or Offered, so the offer rate could not be measured at all.

import { readFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import type { ProfileDirs } from "./profiles.js";

/**
 * The stages a job search actually has, in the order they happen.
 *
 * A fixed list rather than free text, so the Today view can say what is coming
 * without parsing somebody's phrasing — and short enough that the one that
 * fits is obvious. `other` exists because this list will always be missing
 * somebody's employer's invention, and forcing a wrong choice is worse than
 * admitting the gap.
 */
export const STAGE_KINDS = [
  "applied",
  "acknowledged",
  "screening-call",
  "one-way-video",
  "technical-assessment",
  "take-home",
  "assessment-centre",
  "interview",
  "final-interview",
  "reference-check",
  "offer",
  "declined",
  "rejected",
  "withdrawn",
  "other",
] as const;

export type StageKind = (typeof STAGE_KINDS)[number];

/**
 * How a stage turned out, as Danny records it. `pending` is "it happened, or is
 * booked, and I have not heard"; the other three are what he heard. There is no
 * result meaning "no reply", for the same reason there is no stage meaning it.
 */
export const STAGE_RESULTS = ["pending", "progressed", "unsuccessful", "offer"] as const;

export type StageResult = (typeof STAGE_RESULTS)[number];

/** The zone a time is in when he gives a time and no zone: where he lives. */
export const DEFAULT_STAGE_TZ = "Australia/Sydney";

/**
 * Whether a name is a time zone this runtime can convert. Aliases ICU accepts
 * (`Australia/NSW`) pass; anything it cannot resolve is refused rather than
 * written into a file a calendar will later misread.
 */
export function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export interface Stage {
  id: string;
  kind: StageKind;
  /**
   * When it happened, or when it is expected.
   *
   * A date rather than a timestamp: nobody records an assessment centre to the
   * minute, and a date sorts and displays without a timezone argument.
   */
  on: string;
  /**
   * Whether this is a date in the diary rather than something that happened.
   *
   * The distinction the Today view turns on, and it is not derivable from the
   * date alone — an interview last Tuesday that nobody has confirmed happened is
   * still upcoming as far as the operator's record goes.
   */
  expected: boolean;
  note?: string;
  /** What to have ready, and by when. Free text, because preparation is not a taxonomy. */
  prepare?: string;
  /** How it turned out, chosen by Danny. Absent until he chooses one. */
  result?: StageResult;
  /**
   * The start time, `HH:MM` on the 24-hour clock, in `tz`. Optional: most
   * stages have no time, and a stage with none is an all-day calendar entry.
   */
  time?: string;
  /** The IANA zone `time` is in. Present only with a time. */
  tz?: string;
}

export interface RoleTimeline {
  stages: Stage[];
  /** When the operator last touched this timeline. */
  updated_at: string;
}

type TimelineFile = Record<string, RoleTimeline>;

function file(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "stages.json");
}

export async function loadTimelines(dirs: ProfileDirs): Promise<TimelineFile> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file(dirs), "utf8"));
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as TimelineFile;
  } catch {
    // Absent is the normal state for a profile that has not tracked one yet, and
    // is distinct from unreadable only in that both produce an empty timeline
    // for a single role, which cannot be mistaken for anything. The whole-file
    // reads that could mislead go through `storage.ts`.
    return {};
  }
}

/**
 * The whole file, saying whether it was there and whether it read.
 *
 * `loadTimelines` folds an unreadable file into `{}`, which is safe for a
 * diary view and wrong for two callers: a write, which would replace every
 * other role's timeline with the one being saved, and the outcomes view, which
 * would count no interviews from a file it could not read and say nothing.
 * Only ENOENT is `never`.
 */
export async function readTimelineFile(
  dirs: ProfileDirs,
): Promise<{ state: "read"; timelines: TimelineFile } | { state: "never" } | { state: "unreadable"; problem: string }> {
  let text: string;
  try {
    text = await readFile(file(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "never" };
    return { state: "unreadable", problem: String(err).slice(0, 160) };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { state: "unreadable", problem: "stages.json is not an object" };
    }
    return { state: "read", timelines: parsed as TimelineFile };
  } catch (err) {
    return { state: "unreadable", problem: String(err).slice(0, 160) };
  }
}

/**
 * One role's timeline, for the role page and its calendar file. A file that
 * will not read throws rather than answering an empty timeline: the page would
 * otherwise offer to add a first stage, and saving it is refused anyway.
 */
export async function readTimeline(dirs: ProfileDirs, jobId: string): Promise<RoleTimeline> {
  const current = await readTimelineFile(dirs);
  if (current.state === "unreadable") {
    throw new Error(`stages.json could not be read: ${current.problem}`);
  }
  const all: TimelineFile = current.state === "read" ? current.timelines : {};
  return all[jobId] ?? { stages: [], updated_at: "" };
}

/**
 * Replace one role's timeline.
 *
 * Whole-timeline rather than per-stage, because the client already holds the
 * list and a partial update means a merge, and a merge on a file two tabs can
 * write is where a lost edit comes from. The rest of the file is untouched.
 */
export async function writeTimeline(
  dirs: ProfileDirs,
  jobId: string,
  stages: Stage[],
): Promise<RoleTimeline> {
  // A file that is there and will not read is refused, not replaced: writing
  // one role's timeline over it would delete every other role's (9 November
  // 2026; before this an unreadable file read as `{}` here too).
  const current = await readTimelineFile(dirs);
  if (current.state === "unreadable") {
    throw new Error(`stages.json could not be read, so nothing was written over it: ${current.problem}`);
  }
  const all: TimelineFile = current.state === "read" ? current.timelines : {};
  const timeline: RoleTimeline = {
    stages: [...stages].sort((a, b) => `${a.on} ${a.time ?? ""}`.localeCompare(`${b.on} ${b.time ?? ""}`)),
    updated_at: new Date().toISOString(),
  };
  if (stages.length === 0) {
    // An emptied timeline is removed rather than left as an empty object, so a
    // role somebody cleared does not read as a role they are tracking.
    delete all[jobId];
  } else {
    all[jobId] = timeline;
  }
  await mkdir(dirname(file(dirs)), { recursive: true });
  await writeFileAtomic(file(dirs), JSON.stringify(all, null, 2) + "\n");
  return timeline;
}

export interface UpcomingStage extends Stage {
  job_id: string;
  job_title: string;
  company: string;
  /** Negative when it has already passed. */
  days_away: number;
}

/**
 * Everything expected, soonest first, including what has already passed.
 *
 * Past-dated expectations are kept rather than dropped: an interview that was
 * yesterday and has not been marked as happened is the single most important
 * thing on the board, and hiding it once the date slips is the behaviour that
 * makes a reminder useless.
 */
export async function upcoming(
  dirs: ProfileDirs,
  titles: Map<string, { title: string; company: string }>,
): Promise<UpcomingStage[]> {
  const all = await loadTimelines(dirs);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const out: UpcomingStage[] = [];
  for (const [jobId, timeline] of Object.entries(all)) {
    for (const stage of timeline.stages) {
      if (!stage.expected) continue;
      const when = Date.parse(stage.on);
      if (Number.isNaN(when)) continue;
      const known = titles.get(jobId);
      out.push({
        ...stage,
        job_id: jobId,
        job_title: known?.title ?? jobId,
        company: known?.company ?? "",
        days_away: Math.round((when - today.getTime()) / 86_400_000),
      });
    }
  }
  return out.sort((a, b) => a.days_away - b.days_away);
}

/** Whether a value from a request body is a stage this accepts. */
export function coerceStages(value: unknown): Stage[] | null {
  if (!Array.isArray(value)) return null;
  const kinds: ReadonlySet<string> = new Set(STAGE_KINDS);
  const out: Stage[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const kind = typeof r.kind === "string" ? r.kind : "";
    const on = typeof r.on === "string" ? r.on : "";
    // Built field by field rather than spread, the same reason
    // `coerceRestriction` is: a spread carries anything the client sent into a
    // file the operator owns, and an unknown key in there is a fact nothing
    // knows the provenance of.
    if (!kinds.has(kind)) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return null;
    // A result, a time and a zone are each refused when present and wrong,
    // never defaulted or dropped: a malformed batch is refused whole, as the
    // date is. A zone with no time says nothing and is refused too.
    const result = r.result === undefined || r.result === null || r.result === "" ? undefined : r.result;
    if (result !== undefined && !(typeof result === "string" && (STAGE_RESULTS as readonly string[]).includes(result))) return null;
    const time = r.time === undefined || r.time === null || r.time === "" ? undefined : r.time;
    if (time !== undefined && !(typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return null;
    const tz = r.tz === undefined || r.tz === null || r.tz === "" ? undefined : r.tz;
    if (tz !== undefined && (typeof tz !== "string" || !isTimeZone(tz) || time === undefined)) return null;
    out.push({
      id: typeof r.id === "string" && r.id !== "" ? r.id : `stage_${out.length}_${on}_${kind}`,
      kind: kind as StageKind,
      on,
      expected: r.expected === true,
      ...(typeof r.note === "string" && r.note !== "" ? { note: r.note.slice(0, 2000) } : {}),
      ...(typeof r.prepare === "string" && r.prepare !== ""
        ? { prepare: r.prepare.slice(0, 2000) }
        : {}),
      ...(result !== undefined ? { result: result as StageResult } : {}),
      ...(time !== undefined ? { time: time as string, tz: (tz as string | undefined) ?? DEFAULT_STAGE_TZ } : {}),
    });
  }
  return out;
}
