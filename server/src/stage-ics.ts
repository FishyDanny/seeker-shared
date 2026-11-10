// One stage of a role's timeline, as an iCalendar file to download.
//
// Added 9 November 2026 (W5 of docs/seeker-combined-spec.md). A confirmed
// interview lived only on the role page, so it reached Danny's calendar only if
// he copied it there by hand. `GET /api/jobs/:id/stages/:index.ics` hands him a
// file he opens himself; no calendar account is connected and nothing is sent.
//
// What the file holds, and what it must not:
//
//   - **One event, timed or all-day.** A stage with a `time` is timed, in the
//     zone he gave (`DTSTART;TZID=...`), with a VTIMEZONE built from the zone's
//     own transitions around that date, so a calendar that does not know the
//     zone name still places it correctly across a daylight-saving change. A
//     stage with no time is an all-day entry on its date, never a guessed hour.
//   - **No attendees, no organiser, no invitation.** `METHOD:PUBLISH` is a file
//     to add to one's own calendar; a REQUEST would be an invitation, and a file
//     with an ATTENDEE line can be sent on as one by the client that opens it.
//     Nothing here writes to an employer, the rule step 9 keeps everywhere.
//   - **Wall-clock arithmetic only.** No JavaScript `Date` is built from the
//     stage's date and time, because that reads them in the host's zone. The
//     offset is asked of `Intl` for the zone named, and the start is written as
//     the wall time he typed.
//
// The summary is the stage kind, the role's title and the employer, read from
// the evaluation; the description is his own note and preparation text, as he
// typed them. Nothing in it is composed.

import type { Stage } from "./stages.js";

export interface StageCalendarInput {
  stage: Stage;
  jobId: string;
  /** The role's title as the evaluation records it, or the id when there is none. */
  title: string;
  /** The employer as the evaluation records it; empty when unknown. */
  company: string;
  /** When the file was made, for DTSTAMP. A parameter so the output is testable. */
  now: Date;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** "screening-call" -> "Screening call". The kinds are a fixed list in stages.ts. */
export function stageKindLabel(kind: string): string {
  const words = kind.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** RFC 5545 TEXT escaping: backslash, semicolon, comma and line breaks. */
export function escapeText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Fold a content line at 75 octets, never inside a UTF-8 character. A
 * continuation line begins with one space, which counts towards its 75.
 */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, "utf8");
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

const formatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone: building one is the slow part, and a file asks ~1,100 times. */
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The zone's offset from UTC, in minutes, at one instant. */
export function zoneOffsetMinutes(utcMs: number, tz: string): number {
  const parts = formatterFor(tz).formatToParts(new Date(utcMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / MINUTE_MS);
}

/**
 * The instant a wall-clock time in a zone names, and the offset in force then.
 * A time that does not exist (inside a spring-forward gap) resolves to the
 * offset after the change, which is what calendars do with it.
 */
export function wallToInstant(
  date: string,
  time: string,
  tz: string,
): { utcMs: number; offsetMinutes: number } {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = zoneOffsetMinutes(guess, tz);
  let utcMs = guess - first * MINUTE_MS;
  const second = zoneOffsetMinutes(utcMs, tz);
  if (second !== first) utcMs = guess - second * MINUTE_MS;
  return { utcMs, offsetMinutes: zoneOffsetMinutes(utcMs, tz) };
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

/** A UTC instant as wall-clock time at a given offset: YYYYMMDDTHHMMSS. */
function wallStamp(utcMs: number, offsetMinutes: number): string {
  const w = new Date(utcMs + offsetMinutes * MINUTE_MS);
  return (
    `${w.getUTCFullYear()}${pad(w.getUTCMonth() + 1)}${pad(w.getUTCDate())}` +
    `T${pad(w.getUTCHours())}${pad(w.getUTCMinutes())}${pad(w.getUTCSeconds())}`
  );
}

function utcStamp(at: Date): string {
  return `${wallStamp(at.getTime() - (at.getTime() % 1000), 0)}Z`;
}

interface Transition {
  /** The first instant of the new offset. */
  utcMs: number;
  from: number;
  to: number;
}

/**
 * The zone's offset changes from the start of the year before the event to the
 * end of the year after it: daily steps, then a minute-level search inside the
 * day each change falls in.
 */
export function transitionsAround(year: number, tz: string): Transition[] {
  const start = Date.UTC(year - 1, 0, 1);
  const end = Date.UTC(year + 2, 0, 1);
  const out: Transition[] = [];
  let previous = zoneOffsetMinutes(start, tz);
  for (let t = start + DAY_MS; t <= end; t += DAY_MS) {
    const now = zoneOffsetMinutes(t, tz);
    if (now === previous) continue;
    let low = t - DAY_MS;
    let high = t;
    while (high - low > MINUTE_MS) {
      const mid = low + Math.floor((high - low) / 2 / MINUTE_MS) * MINUTE_MS;
      if (zoneOffsetMinutes(mid, tz) === previous) low = mid;
      else high = mid;
    }
    out.push({ utcMs: high, from: previous, to: now });
    previous = now;
  }
  return out;
}

function vtimezone(tz: string, year: number): string[] {
  const transitions = transitionsAround(year, tz);
  const baseline = zoneOffsetMinutes(Date.UTC(year - 1, 0, 1), tz);
  const offsets = [baseline, ...transitions.map((t) => t.to)];
  const standard = Math.min(...offsets);
  const lines = ["BEGIN:VTIMEZONE", `TZID:${tz}`];
  const observance = (onsetWall: string, from: number, to: number): void => {
    const kind = to === standard ? "STANDARD" : "DAYLIGHT";
    lines.push(
      `BEGIN:${kind}`,
      `DTSTART:${onsetWall}`,
      `TZOFFSETFROM:${formatOffset(from)}`,
      `TZOFFSETTO:${formatOffset(to)}`,
      `END:${kind}`,
    );
  };
  // In force before any change in the range, from 1970 on.
  observance("19700101T000000", baseline, baseline);
  // DTSTART of an observance is local time in the offset in force before it.
  for (const t of transitions) observance(wallStamp(t.utcMs, t.from), t.from, t.to);
  lines.push("END:VTIMEZONE");
  return lines;
}

function nextDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d) + DAY_MS);
  return `${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}`;
}

/** The calendar file for one stage, with CRLF line endings as RFC 5545 requires. */
export function stageCalendar(input: StageCalendarInput): string {
  const { stage, jobId } = input;
  const summary =
    input.company.trim() === ""
      ? `${stageKindLabel(stage.kind)}: ${input.title}`
      : `${stageKindLabel(stage.kind)}: ${input.title} at ${input.company}`;
  const description = [
    ...(stage.note ? [stage.note] : []),
    ...(stage.prepare ? [`To have ready: ${stage.prepare}`] : []),
  ].join("\n");
  const uid = `${`${stage.id}.${jobId}`.replace(/[^A-Za-z0-9._-]/g, "-")}@seeker`;

  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Seeker//Stage diary//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  const event = ["BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${utcStamp(input.now)}`];
  if (stage.time !== undefined) {
    const tz = stage.tz ?? "Australia/Sydney";
    lines.push(...vtimezone(tz, Number(stage.on.slice(0, 4))));
    const [hh, mm] = stage.time.split(":") as [string, string];
    event.push(`DTSTART;TZID=${tz}:${stage.on.replace(/-/g, "")}T${hh}${mm}00`, "DURATION:PT1H");
  } else {
    event.push(`DTSTART;VALUE=DATE:${stage.on.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nextDay(stage.on)}`);
  }
  event.push(`SUMMARY:${escapeText(summary)}`);
  if (description !== "") event.push(`DESCRIPTION:${escapeText(description)}`);
  event.push("TRANSP:OPAQUE", "END:VEVENT");
  lines.push(...event, "END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

/** A file name for the download: the role id and the stage's place in its timeline. */
export function calendarFileName(jobId: string, index: number): string {
  return `${jobId.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 120)}-stage-${String(index)}.ics`;
}
