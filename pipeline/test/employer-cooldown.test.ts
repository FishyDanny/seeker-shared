// One application per employer per fortnight, agencies included.
//
// 18 October 2026: a recruitment agency advertises ten roles under one name, and
// checkDuplicate only sees the same employer AND the same role, so each of the
// ten was applied for in turn. The cooldown is employer-wide and stop-only: 0
// turns it off, and a name that identifies nobody ("Private Advertiser") is never
// compared, because every anonymous advertiser would otherwise count as one.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkEmployerCooldown, makeEntry, type HeldApplication, type Ledger } from "../src/apply/ledger.js";
import { GATES_BEFORE_DOCUMENTS, LOCAL_GATES, SWEEP_GATES } from "../src/apply/local-gates.js";
import { coerceProfile } from "../src/apply/policy.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const now = new Date("2026-10-18T03:00:00Z");
const ledger: Ledger = {
  version: 1 as const,
  entries: [makeEntry({ company: "Allan Hall HR", title: "HR Coordinator", board: "seek", job_id: "a", authorised_by: "policy", submitted_at: "2026-10-17T00:00:00Z" })],
};

console.log("checkEmployerCooldown, ledger");
check("the same agency within 14 days is held", checkEmployerCooldown(ledger, "Allan Hall HR Pty Ltd", 14, now).duplicate);
check("another employer is not", !checkEmployerCooldown(ledger, "Xero", 14, now).duplicate);
check("15 days later it is allowed", !checkEmployerCooldown(ledger, "Allan Hall HR", 14, new Date("2026-11-02T03:00:00Z")).duplicate);
check("0 days turns it off", !checkEmployerCooldown(ledger, "Allan Hall HR", 0, now).duplicate);
check(
  "Private Advertiser identifies nobody",
  !checkEmployerCooldown(
    { version: 1, entries: [makeEntry({ company: "Private Advertiser", title: "x", board: "seek", job_id: "p", authorised_by: "policy", submitted_at: "2026-10-17T00:00:00Z" })] },
    "Private Advertiser",
    14,
    now,
  ).duplicate,
);

console.log("checkEmployerCooldown, what it adds over the role-level check");
const held = checkEmployerCooldown(ledger, "Allan Hall HR", 14, now);
check("a different role at the same employer is held", held.duplicate);
check("the reason names the earlier role and its date", /HR Coordinator/.test(held.reason ?? "") && /2026-10-17/.test(held.reason ?? ""), held.reason);
check("the matching ledger entry is returned", held.match?.job_id === "a");
const sameRun: Ledger = {
  version: 1,
  entries: [makeEntry({ company: "Allan Hall HR", title: "Payroll Officer", board: "seek", job_id: "b", authorised_by: "policy", submitted_at: "2026-10-18T02:59:00Z" })],
};
check("a send earlier in the same run holds a second role there", checkEmployerCooldown(sameRun, "Allan Hall HR Pty Ltd", 14, now).duplicate);
check(
  "the newest application is the one named",
  /Payroll Officer/.test(
    checkEmployerCooldown({ version: 1, entries: [...ledger.entries, ...sameRun.entries] }, "Allan Hall HR", 14, now).reason ?? "",
  ),
);

console.log("checkEmployerCooldown, names that identify nobody");
for (const name of ["Private Advertiser", "Confidential", "Anonymous", "Private Employer", "Undisclosed", "private   advertiser", "Private Advertiser Pty Ltd"]) {
  const anonymous: Ledger = {
    version: 1,
    entries: [makeEntry({ company: name, title: "x", board: "seek", job_id: "n", authorised_by: "policy", submitted_at: "2026-10-17T00:00:00Z" })],
  };
  check(`"${name}" is never compared`, !checkEmployerCooldown(anonymous, name, 14, now).duplicate);
}
check("an empty name is never compared", !checkEmployerCooldown(ledger, "", 14, now).duplicate);
check("a blank name is never compared", !checkEmployerCooldown(ledger, "   ", 14, now).duplicate);
check(
  "an entry whose key is empty matches nothing",
  !checkEmployerCooldown({ version: 1, entries: [{ ...ledger.entries[0]!, company_key: "" }] }, "", 14, now).duplicate,
);

console.log("checkEmployerCooldown, packs waiting for the person");
const waiting: HeldApplication[] = [{ id: "rp", company: "RecordPoint", made_at: "2026-10-16T00:00:00Z" }];
const v = checkEmployerCooldown({ version: 1, entries: [] }, "RecordPoint", 14, now, waiting);
check("a pack waiting for the person counts", v.duplicate && /made for you/.test(v.reason ?? ""), v.reason);
check("the reason carries the pack's date", /2026-10-16/.test(v.reason ?? ""), v.reason);
check("and the pack has no ledger entry to return", v.match === undefined);
check("a pack counts under the employer's other spellings", checkEmployerCooldown({ version: 1, entries: [] }, "RecordPoint Pty Ltd", 14, now, waiting).duplicate);
check("a pack for another employer does not count", !checkEmployerCooldown({ version: 1, entries: [] }, "Xero", 14, now, waiting).duplicate);
check("a pack older than the window does not count", !checkEmployerCooldown({ version: 1, entries: [] }, "RecordPoint", 14, new Date("2026-11-02T03:00:00Z"), waiting).duplicate);
check("0 days turns packs off too", !checkEmployerCooldown({ version: 1, entries: [] }, "RecordPoint", 0, now, waiting).duplicate);
check("no list of packs is the same as an empty one", !checkEmployerCooldown({ version: 1, entries: [] }, "RecordPoint", 14, now, []).duplicate);
check(
  "a nameless pack is never compared",
  !checkEmployerCooldown({ version: 1, entries: [] }, "Confidential", 14, now, [{ id: "c", company: "Confidential", made_at: "2026-10-16T00:00:00Z" }]).duplicate,
);
const both = checkEmployerCooldown(
  { version: 1, entries: [makeEntry({ company: "RecordPoint", title: "Analyst", board: "seek", job_id: "r", authorised_by: "policy", submitted_at: "2026-10-10T00:00:00Z" })] },
  "RecordPoint",
  14,
  now,
  waiting,
);
check("the newer of a ledger entry and a pack is named", both.duplicate && /made for you/.test(both.reason ?? ""), both.reason);

console.log("coerceProfile");
check("the policy default is 14", coerceProfile({}).employerCooldownDays === 14);
check("an out-of-range value falls back", coerceProfile({ employerCooldownDays: -1 }).employerCooldownDays === 14);
check("a value above the bound falls back", coerceProfile({ employerCooldownDays: 3651 }).employerCooldownDays === 14);
check("a string falls back", coerceProfile({ employerCooldownDays: "7" }).employerCooldownDays === 14);
check("zero is kept, and means off", coerceProfile({ employerCooldownDays: 0 }).employerCooldownDays === 0);
check("a value in range is kept", coerceProfile({ employerCooldownDays: 21 }).employerCooldownDays === 21);

// The loop's wiring cannot be driven without a browser, so the two properties
// that matter are read off the source, as drive-duplicate-gate.test.ts does:
// the send loop checks the ledger as it stands after this run's own sends, and
// the closed-ad sweep asks the same question.
//
// Since 21 October 2026 the check itself is a gate in local-gates.ts, which the
// loop and the sweep both ask, so the wiring is read in both files.
// autopilot-local-order.test.ts drives the loop end to end.
console.log("autopilot wiring");
const source = (name: string): string => readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply", name), "utf8");
const autopilot = source("autopilot.ts");
const gates = source("local-gates.ts");
const employerGate = /checkEmployerCooldown\(\s*ctx\.ledger,\s*candidate\.company,\s*ctx\.policy\.employerCooldownDays,\s*ctx\.now,\s*ctx\.held/;
check(
  "the send loop checks the working ledger",
  employerGate.test(gates) &&
    GATES_BEFORE_DOCUMENTS.includes("same_employer") &&
    // Since 21 October 2026 the loop also swaps in the held list it reads
    // again for each role (held.test.ts); the working ledger is still first.
    /const gates: LocalGateContext = \{ \.\.\.gateContext, ledger: workingLedger[,\s}]/.test(autopilot) &&
    /localSkip\(candidate, gates, GATES_BEFORE_DOCUMENTS\)/.test(autopilot),
);
check(
  "the closed-ad sweep asks the same question",
  SWEEP_GATES.includes("same_employer") &&
    /gateContext = await loadLocalGateContext\(\{[^}]*\bledger,/.test(autopilot) &&
    /const loopWillSkip[\s\S]{0,300}localSkip\(c, gateContext, SWEEP_GATES\)/.test(autopilot),
);
check("the outcome is declared", /\|\s*"skipped_same_employer"/.test(autopilot));
check(
  "the employer check comes after the exact-role duplicate checks",
  LOCAL_GATES.indexOf("duplicate") < LOCAL_GATES.indexOf("same_employer") &&
    LOCAL_GATES.indexOf("mailbox_duplicate") < LOCAL_GATES.indexOf("same_employer"),
);

if (failures > 0) {
  console.error(`employer-cooldown: ${String(failures)} failed`);
  process.exit(1);
}
console.log("employer-cooldown: all passed");
