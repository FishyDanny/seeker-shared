// The letter door is told the ad's title, from the evaluation.
//
// A duration in the advertisement's own title ("Data Analyst - 12-month
// Contract") is the employer's words, and repeating them is not a claim about
// experience. The door built that allowance from the letter record's own
// job_title, which a generated letter never carries, so on 4 October 2026 the
// BOQ Group letter was refused: "states an amount of experience the record never
// does: 12-month". The rewrite step, which reads the evaluation, had passed it.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-letter-door-"));
process.env.SEEKER_ROOT = root;
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
await mkdir(join(syncDir, "jobs"), { recursive: true });
await mkdir(join(syncDir, "cover-letters"), { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-somewhere",
    "",
    "- Role: Analyst — Somewhere (Jan 2024 - present)",
    "- Section: experience",
    "- Metrics (VERIFIED): built three reports",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "data", titleAllowlist: "analyst" } }),
  "utf8",
);
await writeFile(
  join(syncDir, "jobs", "boq.json"),
  JSON.stringify({
    id: "boq",
    job_title: "Data Analyst - 12-month Contract",
    company: "BOQ Group",
    url: "https://example.com/boq",
    date_found: "2026-10-02",
    fitness_score: 70,
    gap_analysis: "none",
    talking_points: [],
    resume_path: "boq.pdf",
    status: "New Match",
    source_of_truth_blocks: ["block:work-somewhere"],
    scored_by: "api-key:gpt-4.1",
  }),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { landCoverLetters } = await import("../src/land/cover-letters.js");
const { slotCount } = await import("../src/letter-shapes.js");
const profile = await loadProfile("t");
const slots = slotCount("direct-match") ?? 4;

async function refusalFor(opening: string): Promise<string> {
  const paragraphs = [opening, ...Array.from({ length: slots - 2 }, () => "At Somewhere I built three reports."), "I am available to talk."];
  try {
    await landCoverLetters(profile, [
      {
        id: "boq",
        sender: { name: "Test Person", contact: "t@example.com" },
        paragraphs,
        source_of_truth_blocks: ["block:work-somewhere"],
        shape: "direct-match",
      },
    ]);
    return "";
  } catch (err: unknown) {
    return String(err);
  }
}

// Five years: since round 4 a duration no longer than a cited block's dates
// stands (the B3 ruling), and the cited Analyst role has run since January 2024.
const control = await refusalFor("This application is for the Data Analyst role at BOQ Group. I have five years of experience in reporting.");
check("control: a duration nobody stated is still refused at the door", control.includes("amount of experience"), control.slice(0, 300));

const title = await refusalFor("This application is for the Data Analyst - 12-month Contract role at BOQ Group.");
check("the ad's own '12-month Contract' is not a claim about experience", !title.includes("amount of experience"), title.slice(0, 300));

// A length of time the cited block's dates license states its figure too: the
// cited Analyst role has run since January 2024, so "eleven months" at
// Somewhere is no longer than its dates, and the figure rule must not refuse
// the count the claim rule has already accepted. (Eleven, not twelve: this ad's
// title holds a 12 already.) The door hands the figure rule the letter's
// citations; without them (a form answer, an exemplar) it reads none.
const licensed = await refusalFor("I have worked at Somewhere for eleven months.");
check(
  "a length of time the cited block's dates license is not refused for its figure",
  !licensed.includes("is not a figure the record states") && !licensed.includes("amount of experience"),
  licensed.slice(0, 300),
);
const longer = await refusalFor("I have worked at Somewhere for ninety-nine months.");
check(
  "control: a length longer than its dates is refused at the door",
  longer.includes("amount of experience") && longer.includes("is not a figure the record states"),
  longer.slice(0, 300),
);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
