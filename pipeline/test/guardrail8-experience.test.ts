// Guardrail 8 over the lines that slipped through it on 16 October 2026.
//
// Twenty unsent resumes on the Pi put the COMP3900 capstone, an unfilled
// template line or an employer never worked for under EXPERIENCE, and the
// placement check passed every one: the student-society block's Role line ends
// "— UNSW (2023 – 2024)", so "UNSW" became its signature and every line naming
// UNSW matched two blocks. The Role lines below are Danny's own; the entry
// lines are copied from those resumes.

import { buildSignatures, checkExperienceEntries, checkPlacement } from "../src/guardrail8.js";
import type { IndexedBlock, ResumeSection } from "../src/scoring/profile-index.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

function block(id: string, role: string, section: ResumeSection): IndexedBlock {
  return {
    id,
    available: true,
    placeholders: [],
    role,
    period: "",
    metrics: [],
    tags: [],
    stack: [],
    terms: new Set<string>(),
    section,
    sectionSource: "declared",
    text: role,
  };
}

const blocks = [
  block("block:harbourlinetax-systems-developer", "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW", "experience"),
  block(
    "block:wattle-living-operations",
    "Technology & Operations Coordinator — Wattle Living (contracted via Wattle Logistics), Western Sydney NSW",
    "experience",
  ),
  block("block:riverbend-operations", "Operations Support & Packer — Riverbend Fine Foods, Marrickville NSW (Dec 2022 – Mar 2023)", "experience"),
  block("block:retail-sales", "Sales Consultant — Hearth (Example Retail Group), Burwood NSW (Dec 2021 – Mar 2022)", "experience"),
  block("block:roster-management-capstone", "UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)", "projects"),
  block(
    "block:road-safety-ml",
    "UNSW Machine Learning Project (ACTL3143) — Road Safety Risk Prediction (May 2025 – Aug 2025)",
    "projects",
  ),
  block("block:society-leadership", "Student society leadership (unpaid) — UNSW (2023 – 2024)", "leadership"),
];
const signatures = buildSignatures(blocks);

function underExperience(line: string): string {
  return ["Sam Example", "Software Engineer", "Ashfield NSW", "", "EXPERIENCE", line, "- Did the work.", ""].join("\n");
}

console.log("a word inside another block's Role line is no signature");
check(
  "UNSW is not the society block's signature",
  !(signatures.get("block:society-leadership")?.has("unsw") ?? false),
  [...(signatures.get("block:society-leadership") ?? [])].join(", "),
);
check(
  "the capstone keeps its own phrases",
  (signatures.get("block:roster-management-capstone")?.has("unsw capstone project") ?? false) &&
    (signatures.get("block:roster-management-capstone")?.has("roster management system") ?? false),
);

console.log("a month is nobody's signature");
{
  const withMonths = [
    ...blocks,
    block("block:super-compare", "Personal Project — Super Compare, Australian superannuation comparison platform (October 2025 – May 2026)", "projects"),
  ];
  const sigs = buildSignatures(withMonths);
  check("October is not Super Compare's signature", !(sigs.get("block:super-compare")?.has("october") ?? false));
  const leadership = [
    "Sam Example", "X", "Y", "",
    "LEADERSHIP",
    "Vice President (Socials & HR) - Harbour Cultural Society UNSW, unpaid student society (October 2023 - October 2024)",
    "",
  ].join("\n");
  check("a society line dated October is not read as Super Compare", checkPlacement(leadership, withMonths, sigs).findings.length === 0);
}

console.log("coursework under EXPERIENCE is an error again");
for (const line of [
  "Project Member - UNSW Capstone Project, Sydney, NSW (Sep 2025 - Dec 2025)",
  "Roster Management System - UNSW Capstone Project, Sydney, NSW (Sep 2025 - Dec 2025)",
  "UNSW Capstone - Roster Management System (September 2025 - December 2025)",
  "Machine Learning Project - Road Safety Risk Prediction, UNSW (May 2025 - August 2025)",
]) {
  const report = checkPlacement(underExperience(line), blocks, signatures);
  check(line, report.findings.some((f) => f.severity === "error"), JSON.stringify(report));
}

console.log("a job under EXPERIENCE has to be one the record holds");
for (const line of ["Role - Company, Location (present)", "Data Analyst - Westpac Group, Sydney NSW (present)"]) {
  check(line, checkExperienceEntries(underExperience(line), blocks).length === 1);
}
for (const line of [
  "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (June 2026 - August 2026)",
  "Technology & Operations Coordinator - Wattle Living (contracted via Wattle Logistics), Western Sydney NSW (November 2025 - May 2026)",
  "Operations Support & Packer - Riverbend Fine Foods, Marrickville NSW (Dec 2022 - Mar 2023)",
  "Sales Consultant - Hearth (Example Retail Group), Burwood NSW (December 2021 - March 2022)",
]) {
  check(`passes: ${line}`, checkExperienceEntries(underExperience(line), blocks).length === 0);
}
check(
  "a wrapped bullet or stack line is not an entry",
  checkExperienceEntries(
    underExperience("Software Engineer - Harbourline Tax, Homebush NSW (Jun 2026 - Aug 2026)\nStack: TypeScript, React, Python"),
    blocks,
    signatures,
  ).length === 0,
);
check(
  "a profile with no experience block is left to readiness",
  checkExperienceEntries(
    underExperience("Role - Company, Location (present)"),
    blocks.filter((b) => b.section !== "experience"),
  ).length === 0,
);

console.log("an employer several paid blocks share still names a paid role");
{
  const shared = [
    block("block:work-northgate-sales", "Sales Assistant — Northgate Studio, Sydney (Feb 2024 – Sep 2024)", "experience"),
    block("block:work-northgate-stock", "Stock Assistant — Northgate Studio, Sydney (Feb 2024 – Sep 2024)", "experience"),
    block("block:study-campaign", "Example Campaign Project (BUS1001)", "projects"),
  ];
  check(
    "Northgate Studio is no signature but still a paid employer",
    checkExperienceEntries(underExperience("Sales Assistant - Northgate Studio, Sydney (Feb 2024 - Sep 2024)"), shared).length === 0,
  );
  check(
    "a project's own words do not vouch for an EXPERIENCE entry",
    checkExperienceEntries(underExperience("Campaign Lead - Example Campaign Project (2025)"), shared).length === 1,
  );
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
