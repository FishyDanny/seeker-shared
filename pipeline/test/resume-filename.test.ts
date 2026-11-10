// The uploaded PDF's name is read by the recruiter in their document list, so
// it is part of the application. "Sam-Example-Junior-Pmo-Analyst..." went to
// Robert Walters on 30 September 2026; an acronym now keeps its capitals.

import { resumeFileName } from "../src/resume-filename.js";

let failures = 0;
function check(name: string, actual: string, expected: string): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${actual}`}`);
}

const name = (jobTitle: string, company: string): string => resumeFileName({ fullName: "Sam Example", jobTitle, company });

check("an acronym keeps its capitals", name("Junior PMO Analyst/Coordinator", "Robert Walters"), "Sam-Example-Junior-PMO-Analyst-Coordinator-Robert-Walters.pdf");
check("IT and a company acronym", name("IT Support Specialist", "BIC Consolidated"), "Sam-Example-IT-Support-Specialist-BIC-Consolidated.pdf");
check("a shouted title is title-cased throughout", name("BACKEND & SYSTEMS DEVELOPER", "AustLII"), "Sam-Example-Backend-Systems-Developer-Austlii.pdf");
check("a lone acronym company is not a shout", name("Claims Consultant - Marine", "NTI Ltd"), "Sam-Example-Claims-Consultant-Marine-NTI.pdf");
check("IT keeps its capitals in a shouted title", name("IT SUPPORT OFFICER", "Acme"), "Sam-Example-IT-Support-Officer-Acme.pdf");
check("an ordinary title is unchanged", name("Graduate Analyst", "Nexus APAC Pty Ltd"), "Sam-Example-Graduate-Analyst-Nexus-APAC.pdf");

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
