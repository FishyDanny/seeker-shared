// The one field that decides whether a model's work can ever be acted on.
//
// `config/auto-apply-policy.json` defaults `requireScoredBy` to `["skill"]`, and
// the autopilot drops an evaluation carrying no `scored_by` at all — correctly,
// because unknown is not evidence. So an evaluation landed without that field is
// scored, tailored, rendered, shown on the board, and never sent.
//
// That is exactly what had happened. `write-evaluations.ts` stamped
// `sot_block_hashes`, `restricted`, `track`, `status` and `resume_path`, and did
// not stamp `scored_by`. The skill does not set it either — SKILL.md never
// mentions the field — so every batch landed by hand and every batch landed over
// MCP produced an evaluation the autopilot would not consider. On the danny
// profile that was 59 evaluations, several of them above the score floor, and
// the only symptom anywhere was an autopilot run reporting nothing to do.
//
// This is the absence-shaped failure `docs/checks.md` names: the guardrail is
// phrased as "only act on a score from an instrument we trust", an absence
// satisfies it by having nothing to check, and nothing at all is what a broken
// upstream step produces.
//
// The two assertions below are the ones that would have caught it:
//
//   1. The landing path stamps a scorer, and it is one the shipped policy trusts.
//   2. The deterministic scorer's own tiers are NOT that value, so the two
//      instruments stay distinguishable — the distinction CLAUDE.md draws
//      between "a judgement about whether the experience meets the ad" and "a
//      calibrated guess from keyword coverage".

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Not imported from `../src/paths.js`, deliberately. That module resolves ROOT
// once at import time from SEEKER_ROOT, and this test has to set SEEKER_ROOT to
// a temporary directory before anything reads it — so every module that depends
// on it is imported dynamically below, after the assignment.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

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
  console.log("the landing path stamps a scorer");

  // Run against a real temporary profile rather than grepped out of a source
  // file. The first version of this test read `write-evaluations.ts` and looked
  // for `scored_by:` in it, which passed for the right reason and then failed
  // for the wrong one the moment those checks moved into `land/evaluations.ts`
  // — behaviour unchanged, test red. A test that breaks when code moves is a
  // test people learn to edit rather than read.
  const root = await mkdtemp(join(tmpdir(), "seeker-scored-by-"));
  process.env.SEEKER_ROOT = root;
  const profileDir = join(root, "profiles", "t");
  const syncDir = join(root, "sync", "t");
  await mkdir(profileDir, { recursive: true });
  await mkdir(join(syncDir, "raw"), { recursive: true });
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
    JSON.stringify({
      name: "T",
      label: "T — testing",
      prefilter: { discipline: "engineering", titleAllowlist: "engineer" },
    }),
    "utf8",
  );
  await writeFile(
    join(syncDir, "raw", "ad-1.json"),
    JSON.stringify({
      id: "ad-1",
      job_title: "Engineer",
      company: "Somewhere",
      location: "Sydney",
      url: "https://example.com/1",
      body: "We want an engineer.",
      scraped_at: new Date().toISOString(),
    }),
    "utf8",
  );

  const { loadProfile } = await import("../src/profile.js");
  const profile = await loadProfile("t");
  const { landEvaluations } = await import("../src/land/evaluations.js");

  const entry = (extra: Record<string, unknown>): unknown => ({
    job: {
      id: "ad-1",
      fitness_score: 10,
      gap_analysis: "nothing",
      source_of_truth_blocks: ["block:work-somewhere"],
      talking_points: [
        { pain_point: "a", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
        { pain_point: "b", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
        { pain_point: "c", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
      ],
      ...extra,
    },
  });

  const written = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(join(syncDir, "jobs", "ad-1.json"), "utf8")) as Record<string, unknown>;

  await landEvaluations(profile, [entry({})]);
  const defaulted = await written();
  check(
    "an evaluation landed with no scorer is stamped",
    typeof defaulted.scored_by === "string" && defaulted.scored_by !== "",
    "an evaluation with no scored_by is dropped by the autopilot, silently",
  );
  check(
    'and the value it falls back to is "skill"',
    defaulted.scored_by === "skill",
    `it was ${JSON.stringify(defaulted.scored_by)} — this path is only reachable from a model`,
  );

  await landEvaluations(profile, [entry({ scored_by: "api-key:gpt-4o-mini" })]);
  const supplied = await written();
  check(
    "a scorer supplied in the batch is preserved rather than overwritten",
    supplied.scored_by === "api-key:gpt-4o-mini",
    `it was ${JSON.stringify(supplied.scored_by)}`,
  );

  console.log("the shipped policy trusts what gets stamped");

  // Coercing an empty object yields the shipped defaults, which is what a
  // profile with no requireScoredBy of its own gets.
  const { coerceProfile } = await import("../src/apply/policy.js");
  const trusted = coerceProfile({}).requireScoredBy;
  check(
    "requireScoredBy includes \"skill\"",
    Array.isArray(trusted) && trusted.includes("skill"),
    `requireScoredBy is ${JSON.stringify(trusted)}, so a skill-landed evaluation would be dropped`,
  );

  check(
    "and does not include a deterministic tier",
    Array.isArray(trusted) && !trusted.some((t) => t.startsWith("deterministic")),
    "the two instruments share a scale and are not the same measurement",
  );

  console.log("the deterministic scorer names itself something else");

  const scorer = await readFile(join(REPO_ROOT, "pipeline", "src", "score.ts"), "utf8");
  check(
    "score.ts writes its own files rather than going through write-evaluations",
    !/write-evaluations/.test(scorer),
    "if it landed here it would be stamped as the skill, and the distinction would be lost",
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("scored-by.test failed:", err);
  process.exit(1);
});
