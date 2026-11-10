// Letters landed through the real door (land/cover-letters.ts) in a scratch
// profile: a letter written to the standard of 16 October 2026 lands, and each
// fault found in the letters sent that month is refused by name. The unit
// checks are in letter-standard.test.ts; this proves the door runs them, with
// the resume it reads from disk and the four-slot early-career shape.

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-letter-standard-"));
process.env.SEEKER_ROOT = root;
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
for (const d of ["jobs", "cover-letters", "resumes"]) await mkdir(join(syncDir, d), { recursive: true });
await writeFile(
  join(profileDir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Graduation: **December 2025.** UNSW.",
    "- Work rights: Australian citizen (no sponsorship required).",
    "- Availability: **Available to start immediately.** Supplied by Test Person on 5 August 2026.",
    "- Motivation, for software roles: I want to build software that people depend on every day.",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-harbourlinetax",
    "",
    "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
    "- Section: experience",
    "- Started: 1 June 2026 – 5 August 2026",
    "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
    "",
    "### block:study-capstone",
    "",
    "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
    "- Section: projects",
    "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);
const ID = "acme";
await writeFile(
  join(syncDir, "jobs", `${ID}.json`),
  JSON.stringify({
    id: ID,
    job_title: "Graduate Software Engineer",
    company: "Acme Software",
    url: "https://example.com/acme",
    date_found: "2026-10-16",
    fitness_score: 72,
    gap_analysis: "none",
    talking_points: [],
    resume_path: `${ID}.pdf`,
    status: "New Match",
    source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
    scored_by: "api-key:gpt-5.5",
    ad_keywords_missing: ["Kubernetes"],
  }),
  "utf8",
);
await writeFile(
  join(syncDir, "resumes", `${ID}.txt`),
  [
    "Test Person",
    "Graduate Software Engineer",
    "contact",
    "",
    "EXPERIENCE",
    "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (June 2026 - August 2026)",
    "- Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
    "- Replaced WPForms with a bespoke in-house forms system, and built features on HarbourHub, the internal work-central platform.",
    "- Migrated the company's Zapier workflows to self-hosted n8n, cutting subscription cost and giving the team room to extend the workflows themselves.",
  ].join("\n"),
  "utf8",
);

const { loadProfile } = await import("../src/profile.js");
const { landCoverLetters } = await import("../src/land/cover-letters.js");
const profile = await loadProfile("t");

const GOOD = [
  "I am applying for the Graduate Software Engineer role at Acme Software. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.",
  "Acme says its tools are used by small accounting firms every working day, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.",
  "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.",
  "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.",
];

async function land(paragraphs: string[], shape = "early-career"): Promise<string> {
  try {
    await landCoverLetters(profile, [
      {
        id: ID,
        sender: { name: "Test Person", contact: "t@example.com" },
        paragraphs,
        source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
        shape,
      },
    ]);
    return "";
  } catch (err: unknown) {
    return String(err);
  }
}

const good = await land(GOOD);
check("a letter written to the standard lands", good === "", good.slice(0, 400));
const written = JSON.parse(await readFile(join(syncDir, "cover-letters", `${ID}.json`), "utf8")) as { paragraphs?: string[]; company?: string };
check("and is on disk with the evaluation's company", written.company === "Acme Software" && written.paragraphs?.length === 4);

const replace = (i: number, text: string): string[] => GOOD.map((p, j) => (j === i ? text : p));
const cases: Array<[string, string[], string, string?]> = [
  ["five paragraphs to early-career, its count until 16 October", [...GOOD.slice(0, 3), "As a Sales Consultant at Hearth I advised customers.", GOOD[3] ?? ""], "until 16 October 2026"],
  [
    "a paid role dated to the day",
    replace(0, "I am applying for the Graduate Software Engineer role at Acme Software. I worked as a Software Engineer at Harbourline Tax from 1 June 2026 to 5 August 2026."),
    "to the day",
  ],
  [
    "a resume heading pasted into a sentence",
    replace(0, "I am applying for the Graduate Software Engineer role at Acme Software. My most recent role was Software Engineer at Harbourline Tax (Harbourline Group), Homebush NSW."),
    "resume heading",
  ],
  [
    "a paragraph of the resume's bullets in a row",
    replace(
      1,
      "At Harbourline Tax I built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events. I replaced WPForms with a bespoke in-house forms system, and built features on HarbourHub, the internal work-central platform.",
    ),
    "recites the resume",
  ],
  ["\"glad\" twice", replace(2, `${GOOD[2] ?? ""} I would be glad to show it.`), "\"glad\" 2 times"],
  ["a sign-off inside the last paragraph", replace(3, "Thank you for considering my application. Kind regards, Test Person"), "sign-off"],
  ["wanting to learn a requirement the record lacks", replace(3, "I want to learn Kubernetes. Thank you for considering my application."), "what he lacks"],
  [
    "a notice period",
    replace(0, "I am applying for the Graduate Software Engineer role at Acme Software, and I can start after two weeks' notice."),
    "notice",
  ],
];
for (const [name, paragraphs, expected] of cases) {
  const refusal = await land(paragraphs);
  check(`refused: ${name}`, refusal.includes(expected), refusal.slice(0, 400));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
