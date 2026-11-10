// The resume checks added on 29 September 2026, against the faults found in the
// resumes actually sent in the two days before: an ended role written as
// "(present)", tags printed as skills, a one-bullet resume, and headlines
// copied from ad titles with their locations and level words attached.

import { resumeQualityProblems } from "../src/land/resume-quality.js";
import { targetTitle, SENIOR_TITLE } from "../src/scoring/resume.js";
import type { IndexedBlock } from "../src/scoring/profile-index.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const blocks = [
  { id: "block:harbourlinetax", role: "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW", period: "1 June 2026 – 5 August 2026", tags: ["api-integration", "full-stack"] },
  { id: "block:minishift", role: "Personal Project — Minishift", period: "January 2026 – present", tags: ["workflow-automation"] },
] as unknown as IndexedBlock[];

const bullets = (n: number): string => Array.from({ length: n }, (_, i) => `- Achievement ${i + 1}.`).join("\n");
const resume = (experienceLine: string, skills: string, n = 6): string =>
  ["Sam Example", "Software Engineer", "contact", "", "EXPERIENCE", experienceLine, bullets(n), "", "SKILLS", skills, "", "EDUCATION", "UNSW"].join("\n");

console.log("an ended role written as current");
const present = resumeQualityProblems(resume("Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (present)", "Languages: Python, TypeScript"), blocks);
check("Harbourline Tax (present) is refused", present.some((p) => p.includes("Harbourline Tax")), JSON.stringify(present));
const dated = resumeQualityProblems(resume("Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)", "Languages: Python, TypeScript"), blocks);
check("the same role with its real dates passes", dated.length === 0, JSON.stringify(dated));
const ongoing = resumeQualityProblems(resume("Minishift - personal project (Jan 2026 - present)", "Languages: Python"), blocks);
check("a role that is ongoing may say present", ongoing.length === 0, JSON.stringify(ongoing));

console.log("skills and length");
const tags = resumeQualityProblems(resume("Software Engineer - Harbourline Tax (Jun 2026 - Aug 2026)", "api-integration, full-stack, python"), blocks);
check("tags printed as skills are refused", tags.some((p) => p.includes("internal tags")), JSON.stringify(tags));
const thin = resumeQualityProblems(resume("Software Engineer - Harbourline Tax (Jun 2026 - Aug 2026)", "Languages: Python", 1), blocks);
check("a one-bullet resume is refused", thin.some((p) => p.includes("achievement line")), JSON.stringify(thin));

console.log("headlines");
const cases: [string, string][] = [
  ["Full Stack Engineer | Sydney | Permanent", "Full Stack Engineer"],
  ["BACKEND & SYSTEMS DEVELOPER/ENGINEER x2", "Backend & Systems Developer/Engineer"],
  ["Sales Development Representative // Entry-level Tech Sales", "Sales Development Representative"],
  ["Client Solutions Associate - Sydney (Feb 2027)", "Client Solutions Associate"],
  ["Team Lead - Core Web", "Software Engineer"],
  ["Operations Officer", "Operations Officer"],
  ["EOI- Retail Sales Assistant", "Retail Sales Assistant"],
  ["Expressions of Interest - Graduate Quantitative Researcher 2027", "Graduate Quantitative Researcher"],
  ["Graduate Analyst 2027 Intake", "Graduate Analyst"],
  ["[Backend Software Engineer] Project Intern - 2026 Start", "Backend Software Engineer Project Intern"],
  ["Graduate Analyst - 2027 Intake", "Graduate Analyst"],
];
for (const [ad, want] of cases) check(`"${ad}" -> "${want}"`, targetTitle(ad) === want, targetTitle(ad));

// Headlines sent on 2 October 2026, with the employer each ad named.
const withEmployer: [string, string, string][] = [
  ["Customer Service Representative - No Experience + Paid training", "Harbourline Group", "Customer Service Representative"],
  ["Luxury Sales Associate【Sydney Arcade】", "E-FRAN AUS Pty Ltd", "Luxury Sales Associate"],
  ["Account Service Associate (Burwood) - Bank of China Sydney", "Bank of China", "Account Service Associate"],
  ["Junior Sales & Account Manager (No Experience Required) – In-House", "Top SEO Sydney", "Junior Sales & Account Manager"],
  ["Global Logistics - Entry Level Operations Agent", "Expeditors International", "Global Logistics - Entry Level Operations Agent"],
  ["INGRITY 2027 Graduate Program – Digital, Data & AI.", "INGRITY Pty Ltd.", "Graduate Program"],
  ["Holiday Sales Associate – Casual | Speedo Warringah Mall", "Speedo Australia", "Holiday Sales Associate"],
  ["Casual Sales Associates- Miranda", "Salomon", "Casual Sales Associates"],
  ["Front-End Developer", "", "Front-End Developer"],
  ["Casual Pick Packer - Kemps Creek", "The Kestrel Group Pty Ltd", "Casual Pick Packer"],
  ["PROCESS WORKERS - FOOD PRODUCTION - TAREN POINT", "Labourpower Recruitment Services Pty Ltd", "Process Workers"],
  ["Seasonal Retail Manager Opportunity | Earn $2.5K p/w", "Calendar Club", "Seasonal Retail Manager"],
  ["Software Engineer - Machine Learning", "", "Software Engineer"],
];
for (const [ad, company, want] of withEmployer) {
  check(`"${ad}" at ${company} -> "${want}"`, targetTitle(ad, company) === want, targetTitle(ad, company));
}

console.log("senior titles");
check("Senior Software Engineer is skipped", SENIOR_TITLE.test("Senior Software Engineer"));
check("Team Leader is skipped", SENIOR_TITLE.test("Customer Service Team Leader"));
check("\"Leading\" in a company name is not", !SENIOR_TITLE.test("Full Stack Developer - Leading Media Business"));
check("an ordinary title is not", !SENIOR_TITLE.test("Data Analyst"));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
