/**
 * Guardrail 6 at the door prose comes in through.
 *
 * validate.ts has checked the resume headline against the Role lines in
 * USER.md since 24 September 2026, and on 25 September it refused danny's
 * whole profile: 21 resumes written earlier carried "Senior ..." copied from
 * the ad's title, and validate's exit code gates the autopilot, so one old
 * headline stopped every application. The check ran only after landing. Now
 * inspectBatch reports it, so ai-score drops that one role by name before
 * landing and landEvaluations refuses a batch that carries one -- the same
 * place guardrails 5 and 8 are enforced, for the same reason.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectBatch } from "../src/land/evaluations.js";
import type { EvaluationEntry } from "../src/land/evaluations.js";
import type { Profile } from "../src/profile.js";
import type { JobOpportunity } from "../src/types.js";

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const dir = mkdtempSync(join(tmpdir(), "seeker-headline-"));
const sotPath = join(dir, "USER.md");
writeFileSync(
  sotPath,
  "## Blocks\n\n### block:work-acme\nRole: Software Engineer\nSection: experience\n\n",
);
const profile = { slug: "scratch", sotPath } as unknown as Profile;

function entry(headline: string): EvaluationEntry {
  const job = {
    id: "acme-senior-engineer-0000",
    job_title: headline,
    fitness_score: 70,
    source_of_truth_blocks: ["block:work-acme"],
    talking_points: [],
  } as unknown as JobOpportunity;
  return { job, resume: `Sam Example\n${headline}\n\nEXPERIENCE\nSoftware Engineer at Acme\n` };
}

const senior = await inspectBatch(profile, [entry("Senior Software Engineer")]);
check("a headline claiming a level no Role line holds is a guardrail 6 problem", senior.some((p) => p.includes("guardrail 6")));
check("the problem names the role so ai-score can drop it by name", senior.some((p) => p.startsWith("acme-senior-engineer-0000:")));

const plain = await inspectBatch(profile, [entry("Software Engineer")]);
check("a headline the record holds is no problem", !plain.some((p) => p.includes("guardrail 6")));

// 18 October 2026: line 2 is now a title the person has held or their recorded
// general headline (resumeHeadline), never the ad's. The door is unchanged: the
// recorded headline names no level, so it passes, and a level is still refused.
const general = await inspectBatch(profile, [entry("Computer Science and Actuarial Studies Graduate")]);
check("the general headline passes the door", !general.some((p) => p.includes("guardrail 6")));
