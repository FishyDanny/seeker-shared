// The record of approaches is written by the server and read by the pipeline,
// and each side has its own reader (server/src/outreach-record.ts,
// pipeline/src/outreach-record.ts). If they disagreed about what a record is,
// the follow-up step could read as empty a file the server considers fine, or
// draft to an address the server recorded as having said stop. This holds the
// two to the same answer on the same bytes, and checks the server's own
// writes read back on the pipeline's side.

import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-outreach-drift-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester"), { recursive: true });

const server = await import("../src/outreach-record.js");
const pipeline = await import("../../pipeline/src/outreach-record.js");
const { profileDirs } = await import("../src/profiles.js");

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

function outcome(parse: (s: string) => unknown, source: string): string {
  try {
    return JSON.stringify(parse(source));
  } catch {
    return "threw";
  }
}

const approach = {
  kind: "recruiter-note",
  job_id: "acme-grad",
  employer_key: "acme",
  to: "jane@acme.com.au",
  person: "Jane Smith",
  address_source: "ad",
  sent_on: "2026-11-09",
  recorded_at: "2026-11-09T02:00:00.000Z",
};
const optOut = { address: "jane@acme.com.au", job_id: "acme-grad", employer_key: "acme", recorded_on: "2026-11-09", recorded_at: "2026-11-09T03:00:00.000Z" };

const fixtures: [string, string][] = [
  ["an empty record", JSON.stringify({ version: 1, approaches: [], opt_outs: [] })],
  ["a note and an opt-out", JSON.stringify({ version: 1, approaches: [approach], opt_outs: [optOut] })],
  ["a LinkedIn note with no address", JSON.stringify({ version: 1, approaches: [{ ...approach, to: null, address_source: "linkedin" }], opt_outs: [] })],
  ["extra fields are dropped by both", JSON.stringify({ version: 1, approaches: [{ ...approach, body: "Hi Jane" }], opt_outs: [], note: "x" })],
  ["not JSON", "{ not json"],
  ["no opt-out list", JSON.stringify({ version: 1, approaches: [] })],
  ["an unknown kind", JSON.stringify({ version: 1, approaches: [{ ...approach, kind: "cold-email" }], opt_outs: [] })],
  ["an unknown source", JSON.stringify({ version: 1, approaches: [{ ...approach, address_source: "pattern" }], opt_outs: [] })],
  ["a missing field", JSON.stringify({ version: 1, approaches: [{ ...approach, sent_on: undefined }], opt_outs: [] })],
  ["an opt-out that is not an object", JSON.stringify({ version: 1, approaches: [], opt_outs: ["jane@acme.com.au"] })],
  [
    "a speculative letter with no role",
    JSON.stringify({ version: 1, approaches: [{ ...approach, kind: "speculative", job_id: null, person: null, to: "careers@acme.com.au", address_source: "employer-site" }], opt_outs: [] }),
  ],
  ["a speculative opt-out with no role", JSON.stringify({ version: 1, approaches: [], opt_outs: [{ ...optOut, job_id: null, address: "careers@acme.com.au" }] })],
  ["a skip", JSON.stringify({ version: 1, approaches: [], opt_outs: [], skips: [{ kind: "speculative", employer_key: "acme", recorded_on: "2026-11-09", recorded_at: "2026-11-09T04:00:00.000Z" }] })],
  ["skips that are not a list", JSON.stringify({ version: 1, approaches: [], opt_outs: [], skips: { acme: true } })],
  ["a skip of an unknown kind", JSON.stringify({ version: 1, approaches: [], opt_outs: [], skips: [{ kind: "recruiter-note", employer_key: "acme", recorded_on: "2026-11-09", recorded_at: "x" }] })],
  ["a job id that is a number", JSON.stringify({ version: 1, approaches: [{ ...approach, job_id: 7 }], opt_outs: [] })],
];
for (const [name, source] of fixtures) {
  const a = outcome(server.parseOutreachRecord, source);
  const b = outcome(pipeline.parseOutreachRecord, source);
  check(`both readers agree on ${name}`, a === b, `server ${a.slice(0, 80)} / pipeline ${b.slice(0, 80)}`);
}
check("a constructed source is refused by both", outcome(server.parseOutreachRecord, fixtures[7]?.[1] ?? "") === "threw");
check("a record written before skips existed reads with none", server.parseOutreachRecord(fixtures[0]?.[1] ?? "").skips.length === 0);
check("skips that are not a list are refused, not read as none", outcome(server.parseOutreachRecord, fixtures[13]?.[1] ?? "") === "threw");
check("a speculative letter reads back with no role", server.parseOutreachRecord(fixtures[10]?.[1] ?? "").approaches[0]?.job_id === null);
check(
  "the person key is the same on both sides",
  server.personOptOutKey("acme", "  Jane   Smith ") === pipeline.personOptOutKey("acme", "  Jane   Smith ") && server.personOptOutKey("acme", "Jane Smith") === "person:acme:jane smith",
);
check("the kinds and sources lists are the same", JSON.stringify([server.APPROACH_KINDS, server.ADDRESS_SOURCES]) === JSON.stringify([pipeline.APPROACH_KINDS, pipeline.ADDRESS_SOURCES]));

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const now = new Date("2026-11-09T02:00:00.000Z");
await server.recordApproach(dirs, { kind: "follow-up", job_id: "acme-grad", employer_key: "acme", to: "jane@acme.com.au", person: null, address_source: "correspondence", sent_on: "2026-11-09" }, now);
await server.recordOptOut(dirs, { address: "Jane@Acme.com.au", job_id: "acme-grad", employer_key: "acme" }, now);
await server.recordApproach(dirs, { kind: "speculative", job_id: null, employer_key: "acme", to: "careers@acme.com.au", person: null, address_source: "employer-site", sent_on: "2026-11-09" }, now);
await server.recordSkip(dirs, "globex", now);
await server.recordSkip(dirs, "globex", now);
const read = await pipeline.readOutreachRecord(dirs.syncRoot);
check(
  "the pipeline reads what the server wrote",
  read.approaches.length === 2 && read.approaches[0]?.kind === "follow-up" && read.approaches[1]?.kind === "speculative" && read.approaches[1]?.job_id === null && read.opt_outs[0]?.address === "jane@acme.com.au",
  JSON.stringify(read),
);
check("a skip pressed twice in a day is recorded once, and the pipeline reads it", read.skips.length === 1 && read.skips[0]?.employer_key === "globex", JSON.stringify(read.skips));
check("the file on disk is what the server reads back", JSON.stringify(server.parseOutreachRecord(await readFile(join(dirs.syncRoot, "outreach.json"), "utf8"))) === JSON.stringify(read));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
