/**
 * Landing an evaluation with no resume removes the resume it supersedes.
 *
 * On 26 September 2026 nineteen evaluations whose resumes carried "Senior"
 * in the headline were rescored through the api-key route. Fifteen landed
 * with a fresh resume and four landed below the tailoring threshold, so with
 * none. Their old resume files stayed on disk, still asserting a headline the
 * record does not hold, and validate went on refusing the profile over them.
 * A resume is a pipeline artefact written for one evaluation; when that
 * evaluation is replaced by one that earned no resume, the file is stale by
 * definition and nothing else will ever remove it.
 */

import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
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

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "seeker-stale-resume-"));
  process.env.SEEKER_ROOT = root;
  const profileDir = join(root, "profiles", "t");
  const syncDir = join(root, "sync", "t");
  await mkdir(profileDir, { recursive: true });
  await mkdir(join(syncDir, "raw"), { recursive: true });
  await mkdir(join(syncDir, "resumes"), { recursive: true });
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
    join(syncDir, "raw", "ad-1.json"),
    JSON.stringify({
      id: "ad-1",
      job_title: "Senior Engineer",
      company: "Somewhere",
      location: "Sydney",
      url: "https://example.com/1",
      body: "We want an engineer.",
      scraped_at: new Date().toISOString(),
    }),
    "utf8",
  );

  // The stale artefacts an earlier, higher-scoring evaluation left behind.
  const txt = join(syncDir, "resumes", "ad-1.txt");
  const pdf = join(syncDir, "resumes", "ad-1.pdf");
  await writeFile(txt, "Test Person\nSenior Engineer\ncontact\n", "utf8");
  await writeFile(pdf, "%PDF-1.4 stale\n", "utf8");

  const { loadProfile } = await import("../src/profile.js");
  const profile = await loadProfile("t");
  const { landEvaluations } = await import("../src/land/evaluations.js");

  const job = {
    id: "ad-1",
    fitness_score: 10,
    gap_analysis: "nothing",
    source_of_truth_blocks: ["block:work-somewhere"],
    talking_points: [
      { pain_point: "a", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
      { pain_point: "b", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
      { pain_point: "c", evidence_block_id: "block:work-somewhere", pitch: "shipped three things" },
    ],
    scored_by: "api-key:test",
  };

  console.log("a below-threshold evaluation removes the resume it supersedes");
  const result = await landEvaluations(profile, [{ job } as never]);
  check("the evaluation landed", result.written === 1);
  check("the stale resume text is gone", !(await exists(txt)));
  check("and so is its PDF", !(await exists(pdf)));
  check("the run says so", result.lines.some((l) => /no resume, below threshold/.test(l) && /removed/.test(l)), result.lines.join(" | "));

  console.log("and landing with no stale files is unchanged");
  const again = await landEvaluations(profile, [{ job } as never]);
  check("nothing to remove is not an error", again.written === 1);
  check("and is not reported as a removal", !again.lines.some((l) => /removed/.test(l)), again.lines.join(" | "));

  // Reviewed on 26 September 2026: the only resume an estimate ever has is a
  // variant the operator attached through the dashboard, recorded in the
  // operator-owned job-meta.json. That file is theirs and is never removed.
  console.log("a resume the operator attached is never removed");
  await writeFile(txt, "Test Person\nEngineer\ncontact\n", "utf8");
  await writeFile(pdf, "%PDF-1.4 attached\n", "utf8");
  await writeFile(join(syncDir, "job-meta.json"), JSON.stringify({ "ad-1": { resume_variant: "general" } }), "utf8");
  const attached = await landEvaluations(profile, [{ job } as never]);
  check("the attached variant text stays", await exists(txt));
  check("and its PDF stays", await exists(pdf));
  check("and the line says the operator's attachment was left alone", attached.lines.some((l) => /variant .*left/i.test(l) || /left the attached/i.test(l)), attached.lines.join(" | "));

  // Reviewed the same day: nothing checked the id before the door joined it
  // into a path, and this removal made that worse. CLAUDE.md: never join a
  // request id into a path without isSafeJobId, whichever layer you are in.
  console.log("an id that could leave the profile is refused");
  const { BatchRefused } = await import("../src/land/evaluations.js");
  let refused: unknown = null;
  try {
    await landEvaluations(profile, [{ job: { ...job, id: "../../victim/cover-letters/x" } } as never]);
  } catch (err) {
    refused = err;
  }
  check("a traversal id is refused as a batch", refused instanceof BatchRefused, String(refused));
  check("and names the id", refused instanceof Error && refused.message.includes("victim"), String(refused));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
