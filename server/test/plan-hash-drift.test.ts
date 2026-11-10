// `hashPlan` exists twice and the two must agree, byte for byte.
//
// `server/src/apply.ts` recomputes the hash rather than trusting the one written
// into the plan file, which is the whole reason an authorisation is bound to
// content instead of to a timestamp. That only works while the server's copy and
// the pipeline's copy produce the same digest for the same plan.
//
// If they drift, nothing throws. The authorise endpoint refuses every
// authorisation with "the plan has changed since it was shown to you" over a
// plan that has not changed — or, in the other direction, accepts one that has.
// The first is a system that quietly stops applying; the second is the check not
// being there at all. Both are the shape this repository is written against, so
// they are compared here rather than trusted to a comment.
//
//   npx tsx --test server/test/plan-hash-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { hashPlan as serverHash } from "../src/apply.js";
import { hashPlan as pipelineHash } from "../../pipeline/src/apply/plan.js";
import type { PlannedField } from "../../pipeline/src/apply/types.js";

const FORM = "https://www.seek.com.au/job/12345";

function field(over: Partial<PlannedField> = {}): PlannedField {
  return {
    question: "How many years' experience do you have as a software developer?",
    field_id: "questionnaire.AU_Q_6_V_10",
    input_type: "select",
    required: false,
    answer_key: null,
    options: ["Less than 1 year", "1 year", "2 years", "3 years"],
    value: "2 years",
    ...over,
  } as PlannedField;
}

test("the two implementations agree on an ordinary plan", () => {
  const fields = [field(), field({ question: "Do you have full work rights?", field_id: "q2" })];
  assert.equal(serverHash(fields, FORM), pipelineHash(fields, FORM));
});

test("they agree on an empty plan", () => {
  assert.equal(serverHash([], FORM), pipelineHash([], FORM));
});

test("they agree on a field with no options and no value", () => {
  const fields = [field({ options: undefined, value: undefined, blocked_by: "no_matching_answer" })];
  assert.equal(serverHash(fields, FORM), pipelineHash(fields, FORM));
});

test("a changed option list changes the hash, in both", () => {
  const before = [field()];
  const after = [field({ options: ["Less than 1 year", "1 year", "2 years"] })];
  // The reason this is in the hash at all: the stored value is a LABEL, and a
  // label that is no longer on the list is a field the driver cannot set. An
  // authorisation given over one set of choices must not carry across to
  // another.
  assert.notEqual(pipelineHash(before, FORM), pipelineHash(after, FORM));
  assert.equal(serverHash(after, FORM), pipelineHash(after, FORM));
});

test("reordering the options does not change the hash", () => {
  // An employer's form reshuffling a dropdown is not a change to what somebody
  // agreed to, and invalidating on it would train them to re-authorise without
  // reading — the same argument the timestamp exclusion already makes.
  const a = [field({ options: ["1 year", "2 years", "3 years"] })];
  const b = [field({ options: ["3 years", "1 year", "2 years"] })];
  assert.equal(pipelineHash(a, FORM), pipelineHash(b, FORM));
  assert.equal(serverHash(a, FORM), serverHash(b, FORM));
});

test("a changed answer changes the hash", () => {
  assert.notEqual(pipelineHash([field()], FORM), pipelineHash([field({ value: "3 years" })], FORM));
});

test("a different form url changes the hash", () => {
  assert.notEqual(pipelineHash([field()], FORM), pipelineHash([field()], `${FORM}6`));
});
