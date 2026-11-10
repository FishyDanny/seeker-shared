// Reading LinkedIn's Connections.csv, and matching only on an exact employer.
//
// The rows are about other people, so the test that matters most is the one
// that checks their email addresses are not kept. The second is that a match is
// exact: a wrong "you know someone there" sends a person to ask an acquaintance
// at the wrong company for a referral.

import { matchNetwork, NetworkImportError, parseConnectionsCsv, summarise } from "../src/network.js";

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

// The shape LinkedIn's export has: notes, a blank line, then the header.
const CSV = [
  "Notes:",
  '"When exporting your connection data, you may notice that some of the email addresses are missing."',
  "",
  "First Name,Last Name,URL,Email Address,Company,Position,Connected On",
  "Ada,Lovelace,https://www.linkedin.com/in/ada,ada@example.com,Canva,Software Engineer,12 Mar 2024",
  'Grace,Hopper,https://www.linkedin.com/in/grace,,"Atlassian Pty Ltd","Engineer, Platform",01 Jan 2023',
  "Sole,Trader,https://www.linkedin.com/in/sole,,Self-employed,Consultant,02 Feb 2022",
  "Rec,Ruiter,https://www.linkedin.com/in/rec,,Talent Acquisition Group,Recruiter,03 Mar 2021",
  "",
].join("\r\n");

const rows = parseConnectionsCsv(CSV);
check("the notes before the header are skipped", rows.length === 4, String(rows.length));
check("a quoted field keeps its comma", rows[1]?.position === "Engineer, Platform", rows[1]?.position);
check("no row carries an email address", rows.every((r) => !JSON.stringify(r).includes("@")));

const jobs = [
  { id: "canva-1", job_title: "Backend Engineer", company: "Canva", fitness_score: 81, status: "New Match" },
  { id: "atl-1", job_title: "Platform Engineer", company: "Atlassian", fitness_score: 70, status: "Applied" },
  { id: "canvas-1", job_title: "Analyst", company: "Canvas Group", fitness_score: 90, status: "New Match" },
  { id: "free-1", job_title: "Contractor", company: "Self Employed", fitness_score: 99, status: "New Match" },
  { id: "tag-1", job_title: "Recruiter", company: "Talent Acquisition Group", fitness_score: 99, status: "New Match" },
];
const matches = matchNetwork(rows, jobs);
const ids = matches.map((m) => m.job_id);
check("an exact employer matches", ids.includes("canva-1"));
check("a legal suffix does not stop a match", ids.includes("atl-1"));
check("a similar name does not match", !ids.includes("canvas-1"));
check("self-employed matches nothing", !ids.includes("free-1"));
check("a name made only of generic words matches nothing", !ids.includes("tag-1"));
check("best score first", matches[0]?.job_id === "canva-1");
check("the person is named with their position", matches[0]?.people[0]?.name === "Ada Lovelace" && matches[0].people[0].position === "Software Engineer");

const summary = summarise({ imported_at: "2026-10-01T00:00:00Z", source: "linkedin-export", connections: rows });
check("generic employers are not counted as companies", summary.companies === 2, String(summary.companies));

let refused = false;
try {
  parseConnectionsCsv("name,phone\nfoo,123\n");
} catch (err) {
  refused = err instanceof NetworkImportError;
}
check("a file that is not the export is refused, not read as nobody", refused);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
