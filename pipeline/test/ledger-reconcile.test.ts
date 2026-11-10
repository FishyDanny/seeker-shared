/**
 * compareLedgers, against the drift actually found on 25 September 2026: the
 * workstation held Hachiko and Star X, the Pi held entries the workstation did
 * not, and most entries were on both.
 */

import { compareLedgers } from "../src/ledger-reconcile.js";
import type { LedgerEntry } from "../src/apply/ledger.js";

function entry(company: string, title: string, date: string): LedgerEntry {
  const company_key = company.toLowerCase();
  const title_key = title.toLowerCase();
  return {
    id: `${company_key}|${title_key}|seek|${date}`,
    company_key,
    title_key,
    company,
    title,
    board: "seek",
    job_id: `${company_key}-${title_key}`,
    submitted_at: `${date}T00:00:00.000Z`,
    authorised_by: "operator",
  } as LedgerEntry;
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const shared = entry("Genesis IT Recruitment", "Data Analyst", "2026-08-05");
const hachiko = entry("Hachiko Technologies", "Software Engineer", "2026-08-12");
const starX = entry("Star X Technology Solutions", "Software Engineer", "2026-08-12");
const dingGo = entry("DingGo", "Junior Software Developer", "2026-09-23");

const diff = compareLedgers([shared, hachiko, starX], [shared, dingGo]);
check("entries only here are found", diff.localOnly.map((e) => e.company), ["Hachiko Technologies", "Star X Technology Solutions"]);
check("entries only on the server are found", diff.remoteOnly.map((e) => e.company), ["DingGo"]);
check("an entry on both sides is on neither list", [...diff.localOnly, ...diff.remoteOnly].some((e) => e.id === shared.id), false);

const again = compareLedgers([shared, hachiko], [shared, hachiko]);
check("identical ledgers agree", [again.localOnly.length, again.remoteOnly.length], [0, 0]);

const here = entry("Lynxx", "Junior Back-End Developer", "2026-09-25");
const there = entry("Lynxx", "Junior Back-End Developer", "2026-09-26");
const twins = compareLedgers([here], [there]);
check("one role under two dates is reported", twins.sameRoleDifferentId.length, 1);
check("and both entries are kept", [twins.localOnly.length, twins.remoteOnly.length], [1, 1]);

const viaSeek = entry("Lynxx", "Junior Back-End Developer", "2026-09-25");
const viaEmployer = { ...entry("Lynxx", "Junior Back-End Developer", "2026-09-26"), board: "employer", id: "lynxx|junior back-end developer|employer|2026-09-26" } as LedgerEntry;
const acrossBoards = compareLedgers([viaSeek], [viaEmployer]);
check("the same role through two boards is reported, as checkDuplicate would match it", acrossBoards.sameRoleDifferentId.length, 1);

check("an empty side is not treated as agreement", compareLedgers([], [shared]).remoteOnly.length, 1);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
