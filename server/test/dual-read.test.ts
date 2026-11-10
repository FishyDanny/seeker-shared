// The comparison behind #37 step 4, and the thing it must never do.
//
// The acceptance criterion is "a dual-read comparison run for a week with
// disagreements at zero". That number is only worth anything if a run which
// compared nothing cannot produce it — a database nobody started, a container
// that stopped on Tuesday, a connection string with a typo, all yield zero
// disagreements, and zero disagreements is what success looks like.
//
// So the assertions below come in pairs: that a difference IS detected, and that
// an absent store is NOT reported as agreement.
//
// The fixture is a scratch profile this file writes, rather than whatever is on
// the machine. A test that needed real evaluations would pass here and report a
// denominator of zero in CI, where there is no `sync/` at all — which is the
// same vacuous pass it exists to guard against.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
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

// --- the fixture, before anything that reads SEEKER_ROOT is imported ----------
const root = await mkdtemp(join(tmpdir(), "seeker-dualread-"));
const jobsDir = join(root, "sync", "dualtest", "jobs");
await mkdir(jobsDir, { recursive: true });
for (const [id, score] of [
  ["acme-engineer-aaaa1111", 74],
  ["beta-analyst-bbbb2222", 61],
] as Array<[string, number]>) {
  await writeFile(
    join(jobsDir, `${id}.json`),
    JSON.stringify({
      id,
      fitness_score: score,
      status: "New Match",
      company: id.split("-")[0],
      job_title: "Engineer",
      scored_by: "skill",
      evaluated_at: "2026-08-20T00:00:00.000Z",
      source_of_truth_blocks: ["block:b", "block:a"],
    }),
    "utf8",
  );
}
// Not JSON. Skipped rather than counted, and must not take the run down.
await writeFile(join(jobsDir, "broken.json"), "{ this is not json", "utf8");

process.env.SEEKER_ROOT = root;
delete process.env.SEEKER_STORE_URL;

// Imported after SEEKER_ROOT is set, because the paths module resolves it once.
const { projectEvaluation, diff, compare, readFilesystem } = await import(
  "../src/store/dual-read.js"
);
const { storeUrl } = await import("../src/store/pg.js");

console.log("\nComparing the filesystem against the store\n");

// --- projection ---------------------------------------------------------------
{
  const row = projectEvaluation("dualtest", {
    id: "a-role",
    fitness_score: 74,
    status: "New Match",
    company: "Acme",
    job_title: "Engineer",
    scored_by: "skill",
    evaluated_at: "2026-08-20T00:00:00.000Z",
    source_of_truth_blocks: ["block:b", "block:a"],
  });
  check("an evaluation projects into the comparable shape", row !== null);
  check(
    "and its blocks are sorted, so two orderings are not a disagreement",
    JSON.stringify(row?.blocks) === JSON.stringify(["block:a", "block:b"]),
    JSON.stringify(row?.blocks),
  );
  check("a record with no id projects to nothing", projectEvaluation("dualtest", {}) === null);
  check(
    "a missing score becomes 0 rather than throwing",
    projectEvaluation("dualtest", { id: "x" })?.fitness_score === 0,
  );
  check(
    "a missing scored_by stays null rather than an empty string",
    projectEvaluation("dualtest", { id: "x" })?.scored_by === null,
  );
}

// --- reading the filesystem ---------------------------------------------------
{
  const rows = await readFilesystem("dualtest");
  check("both well-formed evaluations are read", rows.length === 2, String(rows.length));
  check(
    "and the malformed one is skipped rather than taking the run down",
    rows.every((r) => r.id !== "broken"),
  );
}

// --- the diff -----------------------------------------------------------------
{
  const base = projectEvaluation("dualtest", {
    id: "a-role",
    fitness_score: 74,
    status: "New Match",
    company: "Acme",
    job_title: "Engineer",
    scored_by: "skill",
    evaluated_at: "2026-08-20T00:00:00.000Z",
    source_of_truth_blocks: ["block:a"],
  });
  if (base === null) throw new Error("fixture");

  check("identical rows agree", diff(base, { ...base }).length === 0);

  // Each field, because a diff that only looks at one is the same defect as a
  // check that looks at none.
  const cases: Array<[string, Partial<typeof base>]> = [
    ["fitness_score", { fitness_score: 75 }],
    ["status", { status: "Applied" }],
    ["company", { company: "Acme Pty Ltd" }],
    ["job_title", { job_title: "Senior Engineer" }],
    ["scored_by", { scored_by: "deterministic-lexical" }],
    ["evaluated_at", { evaluated_at: "2026-08-19T00:00:00.000Z" }],
    ["blocks", { blocks: ["block:a", "block:b"] }],
  ];
  for (const [field, patch] of cases) {
    const found = diff(base, { ...base, ...patch });
    check(
      `a difference in ${field} is reported, naming the field`,
      found.length === 1 && found[0]?.field === field,
      JSON.stringify(found),
    );
    check(
      "and carries both values, so the report is actionable",
      found[0]?.filesystem !== found[0]?.store,
      JSON.stringify(found[0]),
    );
  }
}

// --- the outcome that must never look like success ----------------------------
{
  check("with no store configured, storeUrl() is null", storeUrl() === null);
  const result = await compare("dualtest");
  check(
    "compare reports that nothing was compared",
    result.notCompared !== null,
    JSON.stringify(result.notCompared),
  );
  check(
    "and names SEEKER_STORE_URL as the reason",
    /SEEKER_STORE_URL/.test(result.notCompared ?? ""),
    result.notCompared ?? "",
  );
  check("the store count is null, not zero", result.store === null, String(result.store));
  check("compared is zero", result.compared === 0, String(result.compared));
  check("and there are no disagreements to report", result.disagreements.length === 0);
  // The presence half. Without it, a compare() that always returned an empty
  // result would satisfy every line above and nothing else.
  check(
    "but the filesystem was still read, so the denominator is real",
    result.filesystem === 2,
    `filesystem=${result.filesystem}`,
  );
}

// --- an empty profile is also "nothing compared" ------------------------------
//
// Zero evaluations and zero disagreements is the same pair of numbers a working
// week produces. It has to be a distinct outcome, not a quiet pass.
{
  await mkdir(join(root, "sync", "emptyprofile", "jobs"), { recursive: true });
  const result = await compare("emptyprofile");
  check(
    "a profile with no evaluations reports that nothing was compared",
    result.notCompared !== null,
    JSON.stringify(result),
  );
  check("rather than agreeing about nothing", result.agreed === 0, String(result.agreed));
}

// --- against a real database --------------------------------------------------
//
// Everything above is the comparison's logic. This is the comparison actually
// working: import, agree, then break the store three different ways and check
// each one is caught.
//
// Guarded on SEEKER_DUALREAD_TEST_URL rather than skipped silently. A skip
// nobody sees is how a suite comes to cover less than its name suggests, and the
// count of skipped sections is printed with the totals.
let skipped = 0;
const testUrl = (process.env.SEEKER_DUALREAD_TEST_URL ?? "").trim();
if (testUrl === "") {
  skipped += 1;
  console.log("");
  console.log("  SKIP  the integration half needs a database.");
  console.log("        Set SEEKER_DUALREAD_TEST_URL to a Postgres this may write to:");
  console.log("        docker compose --profile store up -d postgres");
  console.log("        SEEKER_DUALREAD_TEST_URL=postgres://seeker:seeker@127.0.0.1:5433/seeker");
} else {
  process.env.SEEKER_STORE_URL = testUrl;
  const store = await import("../src/store/pg.js");
  const { importProfile } = await import("../src/store/dual-read.js");

  const written = await importProfile("dualtest");
  check("the projection is written to the store", written === 2, String(written));

  const clean = await compare("dualtest");
  check(
    "a freshly imported profile agrees on every row",
    clean.notCompared === null && clean.disagreements.length === 0 && clean.agreed === 2,
    JSON.stringify(clean),
  );

  // 1. a field that differs
  const rows = await store.readEvaluations("dualtest");
  if (rows === null) throw new Error("store unreadable immediately after a successful import");
  const first = [...rows.values()][0];
  if (first === undefined) throw new Error("no rows");
  await store.replaceEvaluations("dualtest", [
    { ...first, fitness_score: first.fitness_score + 1 },
    ...[...rows.values()].slice(1),
  ]);
  const changed = await compare("dualtest");
  check(
    "a changed score is caught",
    changed.disagreements.some((d) => d.field === "fitness_score"),
    JSON.stringify(changed.disagreements),
  );

  // 2. a row the filesystem has and the store does not
  await store.replaceEvaluations("dualtest", [...rows.values()].slice(1));
  const missing = await compare("dualtest");
  check(
    "a row missing from the store is caught",
    missing.disagreements.some((d) => d.field === "presence" && d.store === "absent"),
    JSON.stringify(missing.disagreements),
  );

  // 3. a row the store has and the filesystem does not.
  //    The direction an importer bug produces and a one-sided comparison misses.
  await store.replaceEvaluations("dualtest", [
    ...rows.values(),
    { ...first, id: "not-on-disk-at-all" },
  ]);
  const extra = await compare("dualtest");
  check(
    "a row the store invented is caught, which a one-sided comparison would miss",
    extra.disagreements.some((d) => d.field === "presence" && d.filesystem === "absent"),
    JSON.stringify(extra.disagreements),
  );

  // Leave nothing behind: this profile is a fixture, not somebody's data.
  await store.replaceEvaluations("dualtest", []);
  await store.closeStore();
}

console.log(`\n  ${passed} passed, ${failed} failed${skipped > 0 ? `, ${skipped} section(s) skipped` : ""}\n`);
process.exit(failed === 0 ? 0 : 1);
