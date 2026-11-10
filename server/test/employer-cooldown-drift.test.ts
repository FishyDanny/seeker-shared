// "Has this employer had an application inside the cooldown?" exists twice,
// and the two must agree.
//
// The pipeline's `checkEmployerCooldown` (pipeline/src/apply/ledger.ts) is the
// autopilot's employer rule. The server's copy (server/src/employer-cooldown.ts)
// is asked at the authorise endpoint (final review C1, 22 October 2026), the
// one door both the Pi's run and a laptop's pass through, with the ledger and
// the applications held for the person (packs and marks) counted. If the two
// disagreed, a laptop could send a second application to an agency the Pi
// would hold back, or the door could refuse what the run allows.
//
// The server never holds a SEEK confirmation (`mailbox`): that half is the
// run's own, from email-signals.json, which the server does not read. So the
// table here holds ledger entries, packs and marks, and the approaches on
// record (outreach.json), of which only a speculative letter counts.

import type { HeldApplication as PipelineHeld, Ledger } from "../../pipeline/src/apply/ledger.js";

const { checkEmployerCooldown, makeEntry } = await import("../../pipeline/src/apply/ledger.js");
const { employerCooldownOnServer } = await import("../src/employer-cooldown.js");
type ServerHeld = import("../src/held.js").HeldApplication;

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

const NOW = new Date("2026-10-22T03:00:00Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function sent(company: string, title: string, at: string): Ledger["entries"][number] {
  return makeEntry({ company, title, board: "seek", job_id: `${company}-${title}`, authorised_by: "policy", submitted_at: at });
}

interface Case {
  name: string;
  company: string;
  days: number;
  entries: Ledger["entries"];
  held: ServerHeld[];
  approaches?: Approach[];
}

interface Approach {
  kind: "recruiter-note" | "follow-up" | "speculative";
  employer_key: string;
  sent_on: string;
}
const dayAgo = (n: number): string => daysAgo(n).slice(0, 10);
const APPROACH = (kind: Approach["kind"], key: string, on: string): Approach => ({ kind, employer_key: key, sent_on: on });

const PACK = (company: string, at: string): ServerHeld => ({ id: "p", company, made_at: at, state: "pack", role: "Payroll Officer" });
const MARK = (company: string, at: string): ServerHeld => ({ id: "m", company, made_at: at, state: "pending", role: "Payroll Officer" });

const CASES: Case[] = [
  { name: "nothing at all", company: "Echo Recruitment", days: 14, entries: [], held: [] },
  { name: "a send inside the window", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(3))], held: [] },
  { name: "a send outside the window", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(20))], held: [] },
  { name: "a send under another spelling of the employer", company: "Echo Recruitment Pty Ltd", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(3))], held: [] },
  { name: "a send to another employer", company: "Echo Recruitment", days: 14, entries: [sent("Foxtrot Co", "Analyst", daysAgo(3))], held: [] },
  { name: "the newest of two sends", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(9)), sent("Echo Recruitment", "Engineer", daysAgo(2))], held: [] },
  { name: "a pack inside the window", company: "Echo Recruitment", days: 14, entries: [], held: [PACK("Echo Recruitment", daysAgo(2))] },
  { name: "a pack outside the window", company: "Echo Recruitment", days: 14, entries: [], held: [PACK("Echo Recruitment", daysAgo(15))] },
  { name: "a mark being made now", company: "Echo Recruitment", days: 14, entries: [], held: [MARK("Echo Recruitment", daysAgo(0))] },
  { name: "an unreadable pack, undated", company: "Echo Recruitment", days: 14, entries: [], held: [{ id: "u", company: "Echo Recruitment", made_at: "", state: "unreadable", role: "" }] },
  { name: "an unreadable mark, undated", company: "Echo Recruitment", days: 14, entries: [], held: [{ id: "u", company: "Echo Recruitment", made_at: "", state: "unreadable-pending", role: "" }] },
  { name: "a pack newer than the send", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(5))], held: [PACK("Echo Recruitment", daysAgo(1))] },
  { name: "a send newer than the pack", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(1))], held: [PACK("Echo Recruitment", daysAgo(5))] },
  { name: "a nameless advertiser with a send and a pack", company: "Private Advertiser", days: 14, entries: [sent("Private Advertiser", "Analyst", daysAgo(1))], held: [PACK("Private Advertiser", daysAgo(1))] },
  { name: "an employer with no name", company: "", days: 14, entries: [sent("", "Analyst", daysAgo(1))], held: [] },
  { name: "the cooldown off", company: "Echo Recruitment", days: 0, entries: [sent("Echo Recruitment", "Analyst", daysAgo(1))], held: [PACK("Echo Recruitment", daysAgo(1))] },
  { name: "a send that cannot be dated", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", "sometime")], held: [] },
  { name: "a speculative letter inside the window", company: "Echo Recruitment", days: 14, entries: [], held: [], approaches: [APPROACH("speculative", "echo recruitment", dayAgo(3))] },
  { name: "a speculative letter outside the window", company: "Echo Recruitment", days: 14, entries: [], held: [], approaches: [APPROACH("speculative", "echo recruitment", dayAgo(20))] },
  { name: "a speculative letter to another employer", company: "Echo Recruitment", days: 14, entries: [], held: [], approaches: [APPROACH("speculative", "foxtrot", dayAgo(1))] },
  {
    name: "a note to a recruiter and a follow-up are not counted",
    company: "Echo Recruitment",
    days: 14,
    entries: [],
    held: [],
    approaches: [APPROACH("recruiter-note", "echo recruitment", dayAgo(1)), APPROACH("follow-up", "echo recruitment", dayAgo(1))],
  },
  { name: "a send beside a speculative letter names the send", company: "Echo Recruitment", days: 14, entries: [sent("Echo Recruitment", "Analyst", daysAgo(4))], held: [], approaches: [APPROACH("speculative", "echo recruitment", dayAgo(1))] },
  { name: "a speculative letter with the cooldown off", company: "Echo Recruitment", days: 0, entries: [], held: [], approaches: [APPROACH("speculative", "echo recruitment", dayAgo(1))] },
  { name: "a speculative letter that cannot be dated", company: "Echo Recruitment", days: 14, entries: [], held: [], approaches: [APPROACH("speculative", "echo recruitment", "sometime")] },
];

console.log("the employer rule, asked by the run and at the door");
const answers: string[] = [];
for (const c of CASES) {
  const p = checkEmployerCooldown({ version: 1, entries: c.entries }, c.company, c.days, NOW, c.held as PipelineHeld[], c.approaches ?? []);
  const s = employerCooldownOnServer(c.entries, c.company, c.days, NOW, c.held, c.approaches ?? []);
  const pv = { duplicate: p.duplicate, reason: p.reason };
  check(`${c.name}: both answer the same`, JSON.stringify(pv) === JSON.stringify(s), `pipeline ${JSON.stringify(pv)} server ${JSON.stringify(s)}`);
  answers.push(p.duplicate ? (p.reason ?? "").split(",")[0] ?? "" : "no");
}
// The cases are only evidence if they reach every kind of answer.
check(
  "and the cases reach every answer: none, a send, a pack, a mark, an undated record",
  answers.includes("no") &&
    answers.some((a) => a.startsWith("already applied to Echo Recruitment")) &&
    answers.some((a) => a.startsWith("an application to Echo Recruitment was made for you")) &&
    answers.some((a) => a.startsWith("an application to Echo Recruitment is being made for you now")) &&
    answers.some((a) => a.startsWith("an application pack for Echo Recruitment is on file and could not be read")) &&
    answers.some((a) => a.startsWith("a record of an application being made for Echo Recruitment could not be read")) &&
    answers.some((a) => a.startsWith("a speculative letter went to Echo Recruitment")),
  answers.join(" | "),
);
{
  const notes = CASES.find((c) => c.name.startsWith("a note to a recruiter"));
  const verdict = notes === undefined ? null : employerCooldownOnServer(notes.entries, notes.company, notes.days, NOW, notes.held, notes.approaches ?? []);
  check("a note to a recruiter and a follow-up inside the window hold nothing back", verdict !== null && !verdict.duplicate, JSON.stringify(verdict));
  const spec = CASES.find((c) => c.name === "a speculative letter inside the window");
  const held = spec === undefined ? null : checkEmployerCooldown({ version: 1, entries: [] }, spec.company, spec.days, NOW, [], spec.approaches ?? []);
  check("a speculative letter inside the window holds the employer back", held !== null && held.duplicate, JSON.stringify(held));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
