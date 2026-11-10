// Which blocks a tailored resume drew on, recorded after it is written.
// See src/resume-evidence.ts for why it is what was used, not what was handed.

import { resumeCitations } from "../src/resume-evidence.js";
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
  block("block:harbourlinetax", "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)", "experience"),
  block("block:wattle", "Operations Assistant — Wattle Living, Sydney NSW (Jan 2024 - May 2026)", "experience"),
  block("block:riverbend", "Sales Assistant — Riverbend, Sydney NSW (Jan 2022 - Mar 2023)", "experience"),
  block("block:roster", "Roster Management System — UNSW Capstone COMP3900 (Sep 2025 - Dec 2025)", "projects"),
  block("block:minishift", "Minishift — Workforce SaaS, personal project (Jan 2026 - present)", "projects"),
];
const handed = blocks.map((b) => b.id);

const resume = [
  "Sam Example",
  "Software Engineer",
  "Ashfield NSW | 0400 000 000 | someone@example.test",
  "",
  "EXPERIENCE",
  "Software Engineer - Harbourline Tax, Homebush NSW (Jun 2026 - Aug 2026)",
  "- Built a client platform.",
  "Operations Assistant - Wattle Living, Sydney NSW (Jan 2024 - May 2026)",
  "- Packed orders.",
  "",
  "PROJECTS",
  "Roster Management System - COMP3900 (Sep 2025 - Dec 2025)",
  "- Built shift trading.",
].join("\n");

const cited = ["block:roster"];
const result = resumeCitations(resume, cited, handed, blocks);
check("the score's citations come first and stay", result.ids[0] === "block:roster", result.ids.join(","));
check("a paid role on the page is recorded", result.ids.includes("block:harbourlinetax") && result.ids.includes("block:wattle"), result.ids.join(","));
check(
  "a block handed but not used is not recorded",
  !result.ids.includes("block:riverbend") && !result.ids.includes("block:minishift"),
  result.ids.join(","),
);
check("added lists only what the score had not cited", result.added.join(",") === "block:harbourlinetax,block:wattle", result.added.join(","));
check("nothing is recorded twice", new Set(result.ids).size === result.ids.length, result.ids.join(","));

const withoutHanding = resumeCitations(resume, cited, ["block:roster"], blocks);
check("a block that was not handed is never recorded, whatever the page says", withoutHanding.ids.join(",") === "block:roster", withoutHanding.ids.join(","));

const short = [block("block:iag", "Analyst — IAG, Sydney NSW (Jan 2025 - Mar 2025)", "experience")];
const inside = resumeCitations(["X", "Y", "Z", "", "PROJECTS", "Diagnostics tool - personal project (2025)", "- Built it."].join("\n"), [], ["block:iag"], short);
check("a short employer name is not found inside another word", !inside.ids.includes("block:iag"), inside.ids.join(","));
const named = resumeCitations(["X", "Y", "Z", "", "EXPERIENCE", "Analyst - IAG, Sydney NSW (Jan 2025 - Mar 2025)", "- Did it."].join("\n"), [], ["block:iag"], short);
check("and is found as a word of its own", named.ids.includes("block:iag"), named.ids.join(","));

const vague = resumeCitations(
  ["Sam Example", "Engineer", "contact", "", "PROJECTS", "A thing - somewhere (2025)", "- Did it."].join("\n"),
  ["block:roster"],
  handed,
  blocks,
);
check("an entry traced to no block is counted, not guessed", vague.unattributed === 1 && vague.added.length === 0, JSON.stringify(vague));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
