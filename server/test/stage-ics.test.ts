// A stage as a calendar file, and the stage fields that file is made from.
//
// Added 9 November 2026. What is held here: a timed stage is written in the
// zone he gave, with an offset that is right on both sides of a daylight-saving
// change; a date with no time is an all-day entry, never a guessed hour; the
// file has no attendee, organiser or invitation; and the stage editor refuses a
// result, time or zone it does not know rather than defaulting one. The output
// must not depend on the host's own zone, so the host's is set to one far from
// Sydney before anything is read.

process.env.TZ = "America/Los_Angeles";

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-stage-ics-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { coerceStages, isTimeZone, readTimeline, writeTimeline } = await import("../src/stages.js");
const { escapeText, foldLine, stageCalendar, transitionsAround, wallToInstant } = await import("../src/stage-ics.js");
type Stage = import("../src/stages.js").Stage;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const NOW = new Date("2026-11-09T03:04:05.678Z");
const make = (stage: Stage, company = "Acme Pty Ltd"): string =>
  stageCalendar({ stage, jobId: "acme-grad-1", title: "Graduate Analyst", company, now: NOW });

// --- timed, in summer time --------------------------------------------------
const summer = make({ id: "s1", kind: "interview", on: "2026-11-12", expected: true, time: "14:30", tz: "Australia/Sydney", note: "Level 3, ask for Sam; bring ID, two copies" });
const lines = summer.split("\r\n");
check("lines end in CRLF", summer.endsWith("\r\n") && !/[^\r]\n/.test(summer));
check("it is a calendar with one event", summer.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n") && (summer.match(/BEGIN:VEVENT/g) ?? []).length === 1);
check("it is a file to add, not an invitation", lines.includes("METHOD:PUBLISH") && !/ATTENDEE|ORGANIZER|METHOD:REQUEST/.test(summer));
check("the start is the wall time he typed, in his zone", lines.includes("DTSTART;TZID=Australia/Sydney:20261112T143000"), lines.join(" | "));
check("it runs an hour", lines.includes("DURATION:PT1H"));
check("the summary is the stage, the role and the employer", lines.includes("SUMMARY:Interview: Graduate Analyst at Acme Pty Ltd"));
check("his note is escaped, not altered", summer.includes("DESCRIPTION:Level 3\\, ask for Sam\\; bring ID\\, two copies"));
check("the stamp is UTC", lines.includes("DTSTAMP:20261109T030405Z"));
check("the uid is stable and names the role and stage", lines.includes("UID:s1.acme-grad-1@seeker"));
check("the zone is defined in the file", summer.includes("BEGIN:VTIMEZONE\r\nTZID:Australia/Sydney\r\n"));
check("with Sydney's summer offset", summer.includes("TZOFFSETTO:+1100") && summer.includes("TZOFFSETTO:+1000"));

// --- the daylight-saving change ---------------------------------------------
// Sydney moves from +10:00 to +11:00 at 02:00 on Sunday 4 October 2026, and
// back at 03:00 on Sunday 5 April 2026.
check("10:00 on the first day of summer time is +11:00", wallToInstant("2026-10-04", "10:00", "Australia/Sydney").offsetMinutes === 660);
check("10:00 the day before is +10:00", wallToInstant("2026-10-03", "10:00", "Australia/Sydney").offsetMinutes === 600);
check("an instant is right across the change", wallToInstant("2026-10-04", "10:00", "Australia/Sydney").utcMs === Date.UTC(2026, 9, 3, 23, 0));
check("10:00 on the day it ends is +10:00", wallToInstant("2026-04-05", "10:00", "Australia/Sydney").offsetMinutes === 600);
const changes = transitionsAround(2026, "Australia/Sydney");
const october = changes.find((t) => new Date(t.utcMs).getUTCFullYear() === 2026 && new Date(t.utcMs).getUTCMonth() === 9);
check("the October change is found to the minute", october?.utcMs === Date.UTC(2026, 9, 3, 16, 0) && october.from === 600 && october.to === 660, JSON.stringify(october));
const onChange = make({ id: "s2", kind: "final-interview", on: "2026-10-04", expected: true, time: "10:00", tz: "Australia/Sydney" });
check("the file's zone names the change in local time before it", onChange.includes("BEGIN:DAYLIGHT\r\nDTSTART:20261004T020000\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nEND:DAYLIGHT"));
check("and the April one", onChange.includes("BEGIN:STANDARD\r\nDTSTART:20260405T030000\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nEND:STANDARD"));
const brisbane = make({ id: "s3", kind: "interview", on: "2026-11-12", expected: true, time: "09:00", tz: "Australia/Brisbane" });
check("a zone without summer time has one offset and no change", brisbane.includes("TZOFFSETTO:+1000") && !brisbane.includes("+1100") && !brisbane.includes("BEGIN:DAYLIGHT"));

// --- all day ----------------------------------------------------------------
const allDay = make({ id: "s4", kind: "assessment-centre", on: "2026-12-31", expected: true }, "");
const allLines = allDay.split("\r\n");
check("a date with no time is an all-day entry", allLines.includes("DTSTART;VALUE=DATE:20261231") && allLines.includes("DTEND;VALUE=DATE:20270101"));
check("with no zone and no guessed hour", !allDay.includes("VTIMEZONE") && !allDay.includes("TZID") && !allDay.includes("DURATION"));
check("an unknown employer is left out of the summary, not invented", allLines.includes("SUMMARY:Assessment centre: Graduate Analyst"));

// --- text rules -------------------------------------------------------------
check("backslash, comma, semicolon and line breaks are escaped", escapeText("a\\b,c;d\ne") === "a\\\\b\\,c\\;d\\ne");
const long = `SUMMARY:${"é".repeat(60)}`;
const folded = foldLine(long);
check("a long line is folded at 75 octets", folded.split("\r\n ").every((part, i) => Buffer.byteLength(part, "utf8") <= (i === 0 ? 75 : 74)));
check("and unfolds to what it was, no character split", folded.replace(/\r\n /g, "") === long);

// --- the stage fields -------------------------------------------------------
check("a known zone is a zone", isTimeZone("Australia/Sydney") && isTimeZone("Europe/London"));
check("an unknown one is not", !isTimeZone("Mars/Olympus") && !isTimeZone("../etc") && !isTimeZone(""));
const ok = coerceStages([{ kind: "interview", on: "2026-11-12", result: "progressed", time: "09:05" }]);
check("a result and a time are kept", ok?.[0]?.result === "progressed" && ok[0].time === "09:05");
check("a time with no zone is in Sydney", ok?.[0]?.tz === "Australia/Sydney");
check("a zone he gives is kept", coerceStages([{ kind: "interview", on: "2026-11-12", time: "09:05", tz: "Europe/London" }])?.[0]?.tz === "Europe/London");
check("no result and no time leave neither", (() => { const s = coerceStages([{ kind: "interview", on: "2026-11-12" }])?.[0]; return s !== undefined && !("result" in s) && !("time" in s) && !("tz" in s); })());
check("an unknown result is refused", coerceStages([{ kind: "interview", on: "2026-11-12", result: "hired" }]) === null);
check("a time that is not HH:MM is refused", coerceStages([{ kind: "interview", on: "2026-11-12", time: "2pm" }]) === null && coerceStages([{ kind: "interview", on: "2026-11-12", time: "24:00" }]) === null);
check("an unknown zone is refused", coerceStages([{ kind: "interview", on: "2026-11-12", time: "09:00", tz: "Mars/Olympus" }]) === null);
check("a zone with no time is refused", coerceStages([{ kind: "interview", on: "2026-11-12", tz: "Europe/London" }]) === null);
check("an unknown key is not carried", !("salary" in (coerceStages([{ kind: "interview", on: "2026-11-12", salary: 1 }])?.[0] ?? {})));

// --- the file ---------------------------------------------------------------
const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const saved = await writeTimeline(dirs, "acme-grad-1", ok ?? []);
check("a stage with a result and a time is written and reads back", saved.stages[0]?.result === "progressed" && (await readTimeline(dirs, "acme-grad-1")).stages[0]?.time === "09:05");
await writeFile(join(dirs.syncRoot, "stages.json"), "{ broken", "utf8");
let refused = false;
try {
  await writeTimeline(dirs, "other-role", ok ?? []);
} catch {
  refused = true;
}
check("a stage file that will not read is refused, not written over", refused && (await readFile(join(dirs.syncRoot, "stages.json"), "utf8")) === "{ broken");
let readRefused = false;
try {
  await readTimeline(dirs, "acme-grad-1");
} catch {
  readRefused = true;
}
check("and is an error to read, never an empty timeline", readRefused);

// --- the route --------------------------------------------------------------
// index.ts listens on import, so its wiring is read as text, as
// application-routes.test.ts does; the cross-profile 404 is asserted over HTTP
// in reads.smoke.mjs.
const index = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts"), "utf8");
const route = index.slice(index.indexOf('app.get("/api/jobs/:id/stages/:index.ics"'), index.indexOf('app.get("/api/jobs/:id/debriefs"'));
check("the calendar route exists", route.length > 100);
check("it resolves the profile through resolveDirs before anything else", /^app\.get\("\/api\/jobs\/:id\/stages\/:index\.ics", async \(req: AuthedRequest, res\) => \{\s*const dirs = await resolveDirs\(req, res\);\s*if \(!dirs\) return;\s*if \(!isSafeJobId\(req\.params\.id\)\)/.test(route));
check("it serves a calendar as a download", route.includes("text/calendar; charset=utf-8") && route.includes("attachment;"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
