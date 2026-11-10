// Step 6 reads what an ad printed for the note to the recruiter (9 November
// 2026, W18): phone numbers, the people it named, and the roles just sent.
//
// Importing contacts.ts must not run discovery: until this change it ran its
// main() on import. The import below is the test of that, as much as the
// checks are: an unguarded main would try to load a profile and fail loudly.

import { harvestPhones } from "../src/contact-sources.js";
import { sentSince } from "../src/contacts.js";
import type { LedgerEntry } from "../src/apply/ledger.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` -- ${extra}`}`);
}

console.log("phone numbers are read as printed, and only whole Australian numbers");
{
  const body =
    "For a confidential chat call Jane Smith on 0412 345 678 or the office on (02) 9123 4567. " +
    "Our national line is 1300 123 456, and from overseas +61 (0)412 345 678. " +
    "Salary $85,000 - $95,000. Job reference 123456789. Postcode 2000.";
  const phones = harvestPhones(body);
  const numbers = phones.map((p) => p.number);
  check("a mobile is read", numbers.includes("0412 345 678"), JSON.stringify(numbers));
  check("a landline with its area code in brackets is read", numbers.includes("(02) 9123 4567"), JSON.stringify(numbers));
  check("a 1300 number is read", numbers.includes("1300 123 456"), JSON.stringify(numbers));
  check("the same mobile in international form is one row", numbers.filter((n) => n.replace(/\D/g, "").endsWith("412345678")).length === 1, JSON.stringify(numbers));
  check("a salary, a reference and a postcode are not numbers", numbers.length === 3, JSON.stringify(numbers));
  check("each carries the ad's own sentence", phones.every((p) => body.includes(p.quote.replace(/^…|…$/g, "").slice(0, 20))));
  check("an ad with no number has none", harvestPhones("Apply now. Great culture.").length === 0);
}

console.log("the roles just sent");
{
  const now = new Date("2026-11-09T02:00:00.000Z");
  const entry = (job_id: string, hoursAgo: number): LedgerEntry =>
    ({
      id: job_id,
      company_key: "acme",
      title_key: "dev",
      company: "Acme",
      title: "Dev",
      board: "seek",
      job_id,
      submitted_at: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
      authorised_by: "policy",
    }) as LedgerEntry;
  const recent = sentSince(
    [entry("today-role", 3), entry("yesterday-role", 30), entry("old-role", 60), entry("imported:seek:123", 2), entry("../escape", 1), entry("today-role", 1)],
    2,
    now,
  );
  const ids = recent.map((r) => r.jobId);
  check("a send today and one yesterday are inside two days", ids.includes("today-role") && ids.includes("yesterday-role"), JSON.stringify(ids));
  check("a send three days ago is not", !ids.includes("old-role"));
  check("an imported id, with no ad behind it, is left out", !ids.includes("imported:seek:123"));
  check("an id that could leave the directory is never returned", !ids.some((id) => id.includes("..") || id.includes("/")));
  check("a role sent twice is one entry, at its newest send", recent.filter((r) => r.jobId === "today-role").length === 1 && recent.find((r) => r.jobId === "today-role")?.sentAt === new Date(now.getTime() - 3_600_000).toISOString());
}

console.log(failures === 0 ? "\nall passed" : `\n${String(failures)} failed`);
if (failures > 0) process.exit(1);
