// An estimate is not a fit score, and a headline is not the ad's title.
//
// Two scorers share one scale and are not the same measurement. The
// deterministic scorer put 57% of danny's ads at 60 or above and 16% at 90+
// where the model never exceeded 89; the tailoring threshold, the planning
// sweep and the audit treated the two alike, so 1,241 keyword-shortlisted
// roles got 3-4 page resumes. An estimate now queues a role for model
// scoring and earns nothing else.
//
// The headline was the ad's title with a seniority prefix removed, so "Cyber
// Security Engineering Lead" and "Data Scientist (X2 Senior & Junior)" went
// out as the candidate's own headline on an early-career profile. Guardrail 6
// forbids exactly that, and validate.ts now checks the line.

const { isEstimate } = await import("../src/scoring/instrument.js");
const { resumeRule } = await import("../src/land/evaluations.js");
// The live threshold, not an assumed 60: config/seeker.json is operator-set and was
// lowered to 40 on 28 September 2026, which made a hard-coded 40 read as "at".
const { CONFIG } = await import("../src/config.js");
const BELOW = CONFIG.tailorThreshold - 1;
const { targetTitle } = await import("../src/scoring/resume.js");
const { headlineProblem } = await import("../src/validate.js");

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

// --- which instrument ------------------------------------------------------
check("deterministic-lexical is an estimate", isEstimate("deterministic-lexical"));
check("deterministic-semantic is an estimate", isEstimate("deterministic-semantic"));
check("an unrecorded instrument is treated as an estimate", isEstimate(undefined) && isEstimate(""));
check("the skill is not", !isEstimate("skill"));
check("a provider key is not", !isEstimate("api-key:gpt-4o-mini"));
check("the local router is not", !isEstimate("local-router:auto/best-fast"));

// --- what a resume body may accompany --------------------------------------
check("a model score at the threshold with a resume is accepted", resumeRule(72, "skill", true) === null);
check("a model score at the threshold without one is refused", resumeRule(72, "skill", false) !== null);
check("a model score below the threshold with one is refused", resumeRule(BELOW, "skill", true) !== null);
check("an estimate above the threshold with a resume is refused", /estimate/i.test(resumeRule(90, "deterministic-lexical", true) ?? ""), resumeRule(90, "deterministic-lexical", true) ?? "null");
check("an estimate above the threshold without one is accepted", resumeRule(90, "deterministic-lexical", false) === null);

// --- the headline ------------------------------------------------------------
check("a plain title is kept", targetTitle("Software Engineer") === "Software Engineer");
check("a seniority prefix is removed", targetTitle("Senior Software Engineer") === "Software Engineer");
check("a seniority suffix is removed too", targetTitle("Cyber Security Engineering Lead") === "Cyber Security Engineering", targetTitle("Cyber Security Engineering Lead"));
check("a parenthetical about levels is removed", targetTitle("Data Scientist (X2 Senior & Junior)") === "Data Scientist", targetTitle("Data Scientist (X2 Senior & Junior)"));
check("Head of and Director of are removed", targetTitle("Head of Platform Engineering") === "Platform Engineering");
check("a title that is only seniority falls back to itself", targetTitle("Senior") === "Senior");

// --- validate sees the line ----------------------------------------------------
const sot = "## Blocks\n\n### block:work-acme\nRole: Software Engineer\n\n### block:extracurricular-club\nRole: Vice President, Robotics Society\n";
check("a headline with no seniority word passes", headlineProblem("Sam Example\nSoftware Engineer\n", sot) === null);
check("a headline claiming a level the record never held is refused", /Lead/.test(headlineProblem("Sam Example\nEngineering Lead\n", sot) ?? ""), headlineProblem("Sam Example\nEngineering Lead\n", sot) ?? "null");
check("a level the record does hold in a Role line passes", headlineProblem("Sam Example\nVice President, Robotics Society\n", sot) === null);
check("a one-line body has no headline to judge", headlineProblem("Sam Example", sot) === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
