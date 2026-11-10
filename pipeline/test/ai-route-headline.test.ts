/**
 * The prose route hands the model the resume headline; it does not ask for one.
 *
 * ai/instructions.ts told the model to "mirror the ad's own title" on line 2,
 * and landEvaluations refuses a headline that claims a level no Role line in
 * USER.md holds (guardrail 6). For "3 x Senior Front End Software Engineers"
 * those two rules cannot both be obeyed, so the role was refused at the door,
 * re-asked on 26 September 2026 and refused again: the model copied "Senior"
 * as instructed, every time. Meanwhile the artefact written before the door
 * existed kept failing validate, whose exit code gates the nightly autopilot.
 *
 * The deterministic builder already solves this with targetTitle, which strips
 * seniority words and can only ever move the claim downwards. The prose route
 * now passes that title to be copied verbatim, exactly as it passes the contact
 * line and the education lines, so line 2 is never the model's own sentence.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resumeHeadline, targetTitle } from "../src/scoring/resume.js";

const here = join(fileURLToPath(import.meta.url), "..", "..");
const aiScore = readFileSync(join(here, "src", "ai-score.ts"), "utf8");
const instructions = readFileSync(join(here, "src", "ai", "instructions.ts"), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

check(
  "the ad title that was refused twice strips to a headline the record can hold",
  targetTitle("3 x Senior Front End Software Engineers") === "3 x Front End Software Engineers",
);
// Since 16 October 2026 through resumeHeadline, which is targetTitle except on a
// programme, an internship or a title outside the person's fields naming no job.
check(
  "the resume request carries the stripped title to be copied verbatim onto line 2",
  /target title, to be copied verbatim onto line 2[^\n]*headlineFor\(ad, index\)/.test(aiScore) &&
    /function headlineFor[\s\S]{0,300}resumeHeadline\(ad\.job_title/.test(aiScore),
);
// 18 October 2026: it asserted that a job in the field is still the stripped ad
// title with a general headline recorded. Line 2 is now a title the person has
// held, or the general headline, and the stripped ad title is the fallback only
// where no general headline is recorded.
check(
  "a software job with a general headline recorded gets a title the record holds",
  resumeHeadline("3 x Senior Front End Software Engineers", "", { family: "software" }, "Some Graduate", ["Software Engineer"]) ===
    "Software Engineer",
);
check(
  "or the general headline when it holds none, and never the ad's title",
  resumeHeadline("3 x Senior Front End Software Engineers", "", { family: "software" }, "Some Graduate") === "Some Graduate",
);
check(
  "the stripped ad title is the fallback where no general headline is recorded",
  resumeHeadline("3 x Senior Front End Software Engineers", "", { family: "software" }, "") === "3 x Front End Software Engineers",
);
check(
  "the request passes the titles the record holds",
  /function headlineFor[\s\S]{0,500}heldTitles\(index\)/.test(aiScore),
);
check("the layout tells the model line 2 is given, not mirrored", instructions.includes("[the target title, verbatim, exactly as given to you]"));
check("and no longer tells it to mirror the ad's own title there", !instructions.includes("[target title - mirror the ad's own title]"));

// Guardrail 8 on the same route. With the headline settled, the same role was
// refused twice more on 26 September 2026 because the model filed a personal
// project that runs to "present" under EXPERIENCE, although the block was
// described to it as `section: projects`. The description now names the
// heading each block may sit under, in the words the layout uses, so the
// placement rule is beside the block rather than forty lines above it.
check(
  "each block is described with the heading it may appear under",
  /heading: \$\{[^}]*"EXPERIENCE"[^}]*"PROJECTS"[^}]*\}/.test(aiScore) || /headingFor\(b\)/.test(aiScore),
);
