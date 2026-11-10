// Carrying a closed ad's documents to its repost.
//
// Two things have to hold. Only an exact repost is carried -- same body, same
// employer, old one closed, new one unscored -- because a similar ad is a
// different ad and its evaluation would be a judgement about words nobody is
// advertising. And a carried record says it was carried: it keeps its original
// dates and block digests and names where it came from, rather than reading as
// a fresh judgement against today's USER.md.

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

const root = await mkdtemp(join(tmpdir(), "seeker-carry-"));
process.env.SEEKER_ROOT = root;

const { planCarries } = await import("../src/carry-reposts.js");

console.log("\nWhat counts as a repost\n");
{
  const ads = [
    { id: "old", bodyHash: "aaa", bodyLength: 500, company: "Acme Pty Ltd", board: "seek" },
    { id: "new", bodyHash: "aaa", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "other-employer", bodyHash: "aaa", bodyLength: 500, company: "Someone Else", board: "seek" },
    { id: "short-old", bodyHash: "bbb", bodyLength: 50, company: "Acme", board: "seek" },
    { id: "short-new", bodyHash: "bbb", bodyLength: 50, company: "Acme", board: "seek" },
    { id: "live-old", bodyHash: "ccc", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "live-new", bodyHash: "ccc", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "est-old", bodyHash: "ddd", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "est-new", bodyHash: "ddd", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "done-old", bodyHash: "eee", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "done-new", bodyHash: "eee", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "jora-old", bodyHash: "fff", bodyLength: 500, company: "Acme", board: "seek" },
    { id: "jora-copy", bodyHash: "fff", bodyLength: 500, company: "Acme", board: "jora" },
  ];
  const dead = new Set(["old", "short-old", "est-old", "done-old", "jora-old"]);
  const evaluations = new Map<string, { scored_by?: string }>([
    ["old", { scored_by: "api-key:gpt-4.1" }],
    ["short-old", { scored_by: "skill" }],
    ["live-old", { scored_by: "skill" }],
    ["est-old", { scored_by: "deterministic-lexical" }],
    ["done-old", { scored_by: "skill" }],
    ["jora-old", { scored_by: "skill" }],
  ]);
  const { plans, skipped } = planCarries(ads, dead, evaluations, new Map([["done-old", "Rejected"]]));
  const pairs = plans.map((p) => `${p.from}>${p.to}`).sort();
  check("a closed, scored ad carries to its live repost at the same employer", pairs.includes("old>new"), pairs.join(" "));
  check("not to the same body at a different employer", !pairs.some((p) => p.endsWith(">other-employer")));
  check("not when the body is too short to be distinctive", !pairs.some((p) => p.startsWith("short-")));
  check("not when the original is still open", !pairs.some((p) => p.startsWith("live-")));
  check("not from an estimate, which earns nothing", !pairs.some((p) => p.startsWith("est-")));
  check("not to the same ad on another board, which is a copy and not a repost", !pairs.some((p) => p.startsWith("jora-")));
  check("nothing else", pairs.length === 1, pairs.join(" "));
  check(
    "a repost of a role the person already dealt with is not carried, and is named",
    !pairs.some((p) => p.startsWith("done-")) && skipped.length === 1 && skipped[0]?.status === "Rejected",
    JSON.stringify(skipped),
  );
}

console.log("\nA carried record says it was carried\n");
{
  const profileDir = join(root, "profiles", "t");
  const syncDir = join(root, "sync", "t");
  await mkdir(profileDir, { recursive: true });
  await mkdir(join(syncDir, "raw"), { recursive: true });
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
      "- Role: Engineer — Somewhere (Jan 2024 - present)",
      "- Section: experience",
      "- Metrics (VERIFIED): shipped three things",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(profileDir, "search.json"),
    JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "engineering", titleAllowlist: "engineer" } }),
    "utf8",
  );
  await writeFile(
    join(syncDir, "raw", "new.json"),
    JSON.stringify({
      id: "new",
      job_title: "Engineer",
      company: "Somewhere",
      url: "https://example.com/new",
      body: "We want an engineer.",
      scraped_at: "2026-10-01T00:00:00.000Z",
    }),
    "utf8",
  );

  const { loadProfile } = await import("../src/profile.js");
  const { landEvaluations } = await import("../src/land/evaluations.js");
  const profile = await loadProfile("t");

  const originalHashes = { "block:work-somewhere": "deadbeef" };
  const job = {
    id: "new",
    job_title: "Engineer",
    company: "Somewhere",
    url: "https://example.com/old",
    date_found: "2026-09-01",
    fitness_score: 40,
    gap_analysis: "none",
    talking_points: [
      { pain_point: "a", evidence_block_id: "block:work-somewhere", pitch: "a" },
      { pain_point: "b", evidence_block_id: "block:work-somewhere", pitch: "b" },
      { pain_point: "c", evidence_block_id: "block:work-somewhere", pitch: "c" },
    ],
    resume_path: "old.pdf",
    status: "New Match",
    source_of_truth_blocks: ["block:work-somewhere"],
    scored_by: "api-key:gpt-4.1",
    evaluated_at: "2026-09-02T00:00:00.000Z",
    sot_block_hashes: originalHashes,
    carried_from: "old",
  };
  await landEvaluations(profile, [{ job }], { keepEvaluation: true });
  const landed = JSON.parse(await readFile(join(syncDir, "jobs", "new.json"), "utf8")) as Record<string, unknown>;
  check("the carried evaluation names its source", landed.carried_from === "old");
  check("it keeps the date it was judged", landed.evaluated_at === "2026-09-02T00:00:00.000Z", String(landed.evaluated_at));
  check(
    "it keeps its original block digests rather than today's",
    JSON.stringify(landed.sot_block_hashes) === JSON.stringify(originalHashes),
    JSON.stringify(landed.sot_block_hashes),
  );
  check("the new ad's own URL replaces the old one", landed.url === "https://example.com/new");

  const { landCoverLetters } = await import("../src/land/cover-letters.js");
  let refused = false;
  try {
    await landCoverLetters(
      profile,
      [
        {
          id: "new",
          sender: { name: "Test Person", contact: "t@example.com" },
          paragraphs: ["One."],
          source_of_truth_blocks: ["block:work-somewhere"],
          shape: "direct-match",
        },
      ],
      { carried: true },
    );
  } catch {
    refused = true;
  }
  check("a carried letter that does not name its source is refused", refused);
}

// Since 21 October 2026 the autopilot sends only documents written from the
// role's current research notes (research/fresh.ts), and the notes live under
// the advertisement's id. A repost carried without them would land refused --
// its evaluation names a digest no notes under the new id carry -- or, landed,
// be prepared again: research and two documents paid for a second time for
// words already researched. So the notes go with the documents, through their
// own door, and the content-only digest is unchanged.
console.log("\nA carried role keeps its research, and stays fresh\n");
{
  const slug = "c";
  const profileDir = join(root, "profiles", slug);
  const syncDir = join(root, "sync", slug);
  for (const d of ["raw", "jobs", "resumes", "cover-letters"]) await mkdir(join(syncDir, d), { recursive: true });
  await mkdir(profileDir, { recursive: true });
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
      "",
      "## Core Skills",
      "",
      "TypeScript, React, Python",
      "",
      "## Achievement Blocks",
      "",
      "### block:work-harbourlinetax",
      "",
      "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
      "- Section: experience",
      "- Started: 1 June 2026 – 5 August 2026",
      "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events; replaced WPForms with a bespoke in-house forms system; built features on HarbourHub, the internal work-central platform; migrated the company's Zapier workflows to self-hosted n8n.",
      "",
      "### block:study-capstone",
      "",
      "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
      "- Section: projects",
      "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage; wrote the scheduling service's API tests.",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(join(profileDir, "search.json"), JSON.stringify({ name: "C", label: "C", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");

  // The same ad, word for word, under two ids on one board; the first closed.
  const body =
    "Our client, a software company in Sydney, is hiring a graduate engineer to build and test reporting tools in TypeScript. " +
    "You will join a small platform team, write services and their tests, and work with the people who use the reports every day. " +
    "The role suits a recent graduate who has built and shipped software, in a job or in a substantial project, and wants to keep doing it. " +
    "Apply with a resume and a short cover letter.";
  for (const [id, seekId] of [["old1", "93000001"], ["new1", "93000002"]] as const) {
    await writeFile(
      join(syncDir, "raw", `${id}.json`),
      JSON.stringify({
        id,
        source: "seek",
        job_title: "Graduate Software Engineer",
        company: "Omega Recruitment",
        location: "Sydney NSW",
        url: `https://www.seek.com.au/job/${seekId}`,
        body,
        body_hash: "same-body",
        scraped_at: new Date().toISOString(),
      }),
      "utf8",
    );
  }
  await writeFile(join(syncDir, "liveness.json"), JSON.stringify({ verdicts: [{ id: "old1", live: false }] }), "utf8");

  const { loadProfile } = await import("../src/profile.js");
  const { landEvaluations } = await import("../src/land/evaluations.js");
  const { landCoverLetters } = await import("../src/land/cover-letters.js");
  const { landResearchNotes, loadResearchNotes } = await import("../src/land/research-notes.js");
  const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
  const { freshDocuments } = await import("../src/research/fresh.js");
  const { carryReposts } = await import("../src/carry-reposts.js");
  const profile = await loadProfile(slug);

  // The old ad's documents, written from its notes, each through its door.
  const notes = await landResearchNotes(profile, {
    id: "old1",
    company: "Omega Recruitment",
    job_title: "Graduate Software Engineer",
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-20T01:00:00.000Z",
    written_by: "api-key:gpt-5.5",
    researchable: false,
    summary: "A recruiter's advertisement for a graduate engineer at an unnamed software company.",
    angle: "The advertisement describes a graduate engineering role building and testing reporting tools for a client's platform team.",
    angle_fact_ids: [],
    facts: [],
    lead_with: ["block:work-harbourlinetax"],
    gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
    interview_prep: ["Be ready to explain the forms system."],
  });
  const resume = [
    "Test Person",
    "Graduate Software Engineer",
    "test@example.com",
    "",
    "EXPERIENCE",
    "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)",
    "- Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
    "- Replaced WPForms with a bespoke in-house forms system.",
    "- Built features on HarbourHub, the internal work-central platform.",
    "- Migrated the company's Zapier workflows to self-hosted n8n.",
    "",
    "PROJECTS",
    "UNSW Capstone Project - Roster Management System (Sep 2025 - Dec 2025)",
    "- Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
    "- Wrote the scheduling service's API tests.",
    "",
    "SKILLS",
    "TypeScript, React",
  ].join("\n");
  const job = {
    id: "old1",
    job_title: "Graduate Software Engineer",
    company: "Omega Recruitment",
    url: "https://www.seek.com.au/job/93000001",
    date_found: "2026-10-19",
    fitness_score: 72,
    gap_analysis: "Nothing recorded shows Kubernetes.",
    ad_keywords_matched: ["TypeScript", "testing"],
    ad_keywords_missing: ["Kubernetes"],
    talking_points: [
      { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform." },
      { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage." },
      { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated workflows to n8n." },
    ],
    resume_path: "old1.pdf",
    status: "New Match",
    source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
    scored_by: "api-key:gpt-4.1",
    evaluated_at: "2026-10-19T01:00:00.000Z",
    research_digest: notes.digest,
    documents_standard: DOCUMENT_STANDARD,
    resume_written_by: "api-key:gpt-5.5",
  };
  await landEvaluations(profile, [{ job, resume }], { keepEvaluation: true });
  const opening =
    "I am applying for the Graduate Software Engineer role at Omega Recruitment. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.";
  await landCoverLetters(profile, [
    {
      id: "old1",
      sender: { name: "Test Person", contact: "test@example.com" },
      recipient: "Hiring Manager",
      greeting: "Dear Hiring Manager,",
      paragraphs: [
        opening,
        "The advertisement describes a platform team building reporting tools, and the platform I built at Harbourline Tax answered the same kind of need. I built harbourline.example, where property clients view their reports and track expenses and events, for clients who rely on it between meetings with their accountant.",
        "Testing is the second thing the ad asks about. With a five-person COMP3900 team I built a full-stack scheduling system for ICC Sydney, our industry client, and we reached 100% test coverage before it went to production.",
        "Software that firms use every day is the software I want to build. Thank you for considering my application. I would be glad to talk about the role.",
      ],
      sign_off: "Kind regards,",
      source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
      shape: "early-career",
      written_by: "api-key:gpt-5.5",
      research_digest: notes.digest,
      employer_facts: [],
      close_fact_id: null,
      standard: DOCUMENT_STANDARD,
    },
  ]);
  check("the old ad's documents are fresh before the carry", (await freshDocuments(syncDir, "old1", true)).fresh, JSON.stringify(await freshDocuments(syncDir, "old1", true)));

  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]): void => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await carryReposts(profile, { dryRun: false });
  } finally {
    console.log = log;
  }
  const out = lines.join("\n");
  const carriedNotes = await loadResearchNotes(syncDir, "new1");
  const carried = JSON.parse(await readFile(join(syncDir, "jobs", "new1.json"), "utf8")) as Record<string, unknown>;
  check("the repost's evaluation landed under the new id", carried.carried_from === "old1", out);
  check("its research notes were copied to the new id", carriedNotes !== null && carriedNotes.id === "new1", out);
  check("with the digest unchanged, since it covers the content only", carriedNotes?.digest === notes.digest, `${String(carriedNotes?.digest)} ${notes.digest}`);
  check("and the notes' own date kept", carriedNotes?.written_at === "2026-10-20T01:00:00.000Z");
  check("the carried evaluation still names that digest", carried.research_digest === notes.digest);
  const fresh = await freshDocuments(syncDir, "new1", true);
  check("so the carried role is fresh, and is not researched and written again", fresh.fresh, `${JSON.stringify(fresh)}\n${out}`);
  check("the old ad keeps its notes", (await loadResearchNotes(syncDir, "old1"))?.digest === notes.digest);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
