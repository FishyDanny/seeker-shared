// "Waiting for your answer" reads three things the pipeline also decides, and
// the copies must agree.
//
// - The window is the honesty memory's: a list that kept a refusal longer than
//   the autopilot remembers it would ask about a form the next cycle reads
//   again anyway, and a shorter one would drop a role still held.
// - Which families have a motivation line: a list that disagreed with the
//   letter writer and the form-answer door would ask for a line already
//   recorded, or never ask for one that is missing.
//
//   npx tsx --test server/test/awaiting-answers-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { FAMILY_LABELS, familyNamed, HONESTY_MEMORY_DAYS, recordedMotivationFamilies } from "../src/awaiting-answers.js";
import { readEntries } from "../src/operator-profile.js";
import { FAMILY_IDS } from "../src/role-family.js";
import { HONESTY_MEMORY_DAYS as pipelineDays } from "../../pipeline/src/apply/honesty-memory.js";
import { familyNamed as pipelineFamilyNamed, motivationLines } from "../../pipeline/src/letter-facts.js";
import { FAMILIES } from "../../pipeline/src/role-families.js";

test("the window is the honesty memory's", () => {
  assert.equal(HONESTY_MEMORY_DAYS, pipelineDays);
});

test("each family's label is the pipeline's", () => {
  for (const id of FAMILY_IDS) {
    const family = FAMILIES.find((f) => f.id === id);
    assert.ok(family !== undefined, id);
    assert.equal(FAMILY_LABELS[id], family.label, id);
  }
});

test("a motivation label names the same family either side", () => {
  const words = new Set<string>(["", "  ", "nothing", "actuarial", "analytics", "machine learning", "Software", "SALES", "banking", "retail", "administration", "client service", "&", "investment", "engineering"]);
  for (const id of FAMILY_IDS) {
    words.add(id);
    for (const w of FAMILY_LABELS[id].split(/[\s,&]+/)) words.add(w);
  }
  for (const word of words) assert.equal(familyNamed(word), pipelineFamilyNamed(word), JSON.stringify(word));
});

test("the same lines count as recorded either side", () => {
  const files = [
    "## Operator Profile\n\n- Name: A\n- Motivation, for software roles: I like building things.\n",
    "## Operator Profile\n\n- Motivation, for data roles: [MOTIVATION_DATA]\n- Motivation for actuarial roles: Pricing risk interests me.\n",
    "## Operator Profile\n\n- Motivation, for finance roles: \n- Motivation, for client roles: Supplied by Sam Example on 1 November 2026.\n",
    "## Operator Profile\n\n- Motivation, for operations role: **Keeping things running.** Supplied by Sam Example on 2 November 2026.\n  It suits me.\n",
    "## Operator Profile\n\n- Motivation, for underwater roles: Fish.\n- Motivation, for analytics roles: I like numbers.\n## Education\n\n- Motivation, for software roles: not in the profile.\n",
    "## Operator Profile\r\n\r\n- Motivation, for insurance roles: Risk.\r\n- Motivation, for insurance roles: [LATER]\r\n",
    "# No profile section\n\n- Motivation, for software roles: Not read.\n",
  ];
  for (const text of files) {
    const server = [...recordedMotivationFamilies(readEntries(text))].sort();
    const pipeline = [...motivationLines(text).keys()].sort();
    assert.deepEqual(server, pipeline, JSON.stringify(text));
  }
});
