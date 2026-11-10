/**
 * Which roles the letters-only pass asks a model about.
 *
 * On the first daytime apply cycle (25 September 2026) the pass chose the 25
 * highest-scoring roles with no letter, and the highest was reserved for
 * Aboriginal and Torres Strait Islander people. land/cover-letters.ts refused
 * it, correctly -- and it refuses the batch, so the other 24 drafts were
 * discarded with it. A reserved role scores high because the experience
 * genuinely matches, so it is always in the top 25, so no letter could ever
 * land through this pass again. Every cycle would spend 25 model calls and
 * write nothing, forever, with a log reading "15 letter(s) written".
 *
 * A reserved role can never have a generated letter, so it is not a candidate.
 * This is not a repair of a refused batch: nothing is asked for in the first
 * place.
 */

import { wantsLetter } from "../src/ai-score.js";
import type { JobOpportunity } from "../src/types.js";

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const base = {
  fitness_score: 80,
  scored_by: "api-key:gpt-4o-mini",
  source_of_truth_blocks: ["block:work-a"],
} as unknown as JobOpportunity;

check("a model-scored role over the bar with evidence wants a letter", wantsLetter(base, 60));
check("a reserved role never wants a letter, whatever it scores", !wantsLetter({ ...base, restricted: { rule: "open-to-x-only", evidence: "open to X only" } } as unknown as JobOpportunity, 60));
check("under the bar wants none", !wantsLetter({ ...base, fitness_score: 59 } as unknown as JobOpportunity, 60));
check("an estimate wants none", !wantsLetter({ ...base, scored_by: "deterministic-lexical" } as unknown as JobOpportunity, 60));
check("no cited blocks wants none", !wantsLetter({ ...base, source_of_truth_blocks: [] } as unknown as JobOpportunity, 60));
