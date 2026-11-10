// A re-score must not erase the track an evaluation already carries.
//
// `land/evaluations.ts` reads each role's track from queue.json, which the
// pre-filter rebuilds every run. A role re-scored days later is usually absent
// from it, so the landing wrote `track: undefined` over a label that was true
// when it was recorded. On 27 September 2026 that wiped the track from 75
// actuarial and finance roles in one re-score, and the next selection by track
// found 9 roles where there were 84 -- with nothing saying why.
//
// Three cases: the queue's label wins when it has one, a recorded label is
// carried when the queue has none, and a role never labelled stays unlabelled.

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
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "seeker-track-"));
  process.env.SEEKER_ROOT = root;
  const profileDir = join(root, "profiles", "t");
  const syncDir = join(root, "sync", "t");
  await mkdir(profileDir, { recursive: true });
  await mkdir(join(syncDir, "raw"), { recursive: true });
  await mkdir(join(syncDir, "jobs"), { recursive: true });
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
    JSON.stringify({ name: "T", label: "T — testing", prefilter: { discipline: "engineering", titleAllowlist: "engineer" } }),
    "utf8",
  );
  for (const id of ["queued", "carried", "never"]) {
    await writeFile(
      join(syncDir, "raw", `${id}.json`),
      JSON.stringify({ id, job_title: "Engineer", company: "Somewhere", location: "Sydney", url: `https://example.com/${id}`, body: "We want an engineer.", scraped_at: new Date().toISOString() }),
      "utf8",
    );
  }
  // Today's queue knows only "queued".
  await writeFile(
    join(syncDir, "queue.json"),
    JSON.stringify({ generated_at: new Date().toISOString(), pass: ["queued"], reject: [], errors: [], verdicts: [{ id: "queued", in_scope: true, disqualifier: "none", reason: "", track: "software" }], duplicates: [] }),
    "utf8",
  );
  // Earlier evaluations: "carried" was labelled when it was first scored, "never" was not.
  await writeFile(join(syncDir, "jobs", "carried.json"), JSON.stringify({ id: "carried", track: "actuarial" }), "utf8");
  await writeFile(join(syncDir, "jobs", "never.json"), JSON.stringify({ id: "never" }), "utf8");

  const { loadProfile } = await import("../src/profile.js");
  const profile = await loadProfile("t");
  const { landEvaluations } = await import("../src/land/evaluations.js");

  const entry = (id: string): unknown => ({
    job: {
      id,
      fitness_score: 10,
      gap_analysis: "nothing",
      source_of_truth_blocks: ["block:work-somewhere"],
      scored_by: "api-key:gpt-4o-mini",
      talking_points: [
        { pain_point: "a", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
        { pain_point: "b", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
        { pain_point: "c", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
      ],
    },
  });

  await landEvaluations(profile, [entry("queued"), entry("carried"), entry("never")]);
  const track = async (id: string): Promise<unknown> =>
    (JSON.parse(await readFile(join(syncDir, "jobs", `${id}.json`), "utf8")) as { track?: unknown }).track;

  check("the queue's label is used when the queue has one", (await track("queued")) === "software");
  const carried = await track("carried");
  check("a recorded label survives a re-score the queue does not mention", carried === "actuarial", `it was ${JSON.stringify(carried)}`);
  const never = await track("never");
  check("a role never labelled stays unlabelled", never === undefined, `it was ${JSON.stringify(never)}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("track-survives-rescore.test failed:", err);
  process.exit(1);
});
