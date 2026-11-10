// A role's family exists twice, and the two must agree.
//
// The hand-over list (server) ranks by family in the policy's order; the
// autopilot and the reviewer (pipeline) read in the same order. If the copies
// drifted, the list Danny sends from by hand would be ordered by a different
// rule from the one every other step uses, and nothing would look wrong.
//
//   npx tsx --test server/test/role-family-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  EARLY_CAREER as serverEarly,
  FAMILY_IDS,
  familyOf,
  fieldRank as serverRank,
  isEarlyCareer,
  MATCHERS as serverMatchers,
} from "../src/role-family.js";
import {
  classifyRole,
  EARLY_CAREER as pipelineEarly,
  FAMILIES as pipelineFamilies,
  MATCHERS as pipelineMatchers,
} from "../../pipeline/src/role-families.js";
import { fieldRank as pipelineRank } from "../../pipeline/src/apply/policy.js";
import { ROLE_FAMILY_CHOICES } from "../../dashboard/src/policyDraft.js";

test("the matchers are the same patterns, in the same order", () => {
  assert.equal(serverMatchers.length, pipelineMatchers.length);
  serverMatchers.forEach((m, i) => {
    const p = pipelineMatchers[i];
    assert.equal(m.family, p?.family, `matcher ${i}`);
    assert.equal(m.pattern.source, p?.pattern.source, `matcher ${i} (${m.family})`);
    assert.equal(m.pattern.flags, p?.pattern.flags, `matcher ${i} flags`);
    assert.equal(m.unless?.source, p?.unless?.source, `matcher ${i} unless`);
    assert.equal(m.when?.source, p?.when?.source, `matcher ${i} when`);
    assert.equal(m.employer?.source, p?.employer?.source, `matcher ${i} employer`);
  });
});

test("the family of a title is the pipeline's", () => {
  for (const title of [
    "2027 KPMG Graduate Program – Actuarial - Rolling Intake",
    "2026 Treasury Internship Program",
    "Investment Analyst Intern",
    "2027 Macquarie Graduate Program – Technology and data – Spring Intake",
    "Junior Software Engineer",
    "Retail Team Member - Pick Packer",
    "Account Service Associate (Haymarket) - Bank of China Sydney",
    "Graduate Recruitment Consultant",
    "Customer Service & Helpdesk Coordinator Trainee",
    "Retail Sales Assistant",
    "Junior Asset Finance Broker",
    "Pricing Analyst",
  ]) {
    assert.equal(familyOf(title), classifyRole(title).family?.id ?? null, title);
  }
  for (const [title, company] of [["Pricing Analyst", "Suncorp"], ["Pricing Analyst", "Kennards Hire"]]) {
    assert.equal(familyOf(title, company), classifyRole(title, company).family?.id ?? null, `${title} at ${company}`);
  }
});

test("early career is the pipeline's", () => {
  assert.equal(serverEarly.source, pipelineEarly.source);
  assert.equal(serverEarly.flags, pipelineEarly.flags);
  const cases: Array<[string, string]> = [
    ["Junior Data Analyst", ""],
    ["Analyst, Funds Management", "Join our 2027 Graduate Program in Sydney."],
    ["Analyst, Funds Management", `${"x".repeat(3100)} graduate program`],
    ["Senior Actuarial Analyst", ""],
  ];
  for (const [title, body] of cases) assert.equal(isEarlyCareer(title, body), classifyRole(title, "", body).earlyCareer, title);
});

test("field rank is the pipeline's", () => {
  const order = ["insurance", "finance", "data", "software"];
  for (const family of ["insurance", "finance", "data", "software", "operations", null]) {
    assert.equal(serverRank(family, order), pipelineRank(family, order), String(family));
    assert.equal(serverRank(family, []), pipelineRank(family, []), String(family));
  }
});

// The settings editor refuses a family it does not know, so a list that fell
// behind the pipeline's would refuse a family the autopilot reads, and one that
// ran ahead would accept a name the autopilot never matches. Either way the
// page and the run would disagree about which fields are sent.
test("the family ids the editor accepts are the pipeline's, in any order", () => {
  const pipelineIds = pipelineFamilies.map((f) => f.id);
  assert.ok(pipelineIds.length >= 6, `read ${String(pipelineIds.length)} pipeline families`);
  assert.deepEqual([...FAMILY_IDS].sort(), [...pipelineIds].sort());
  assert.equal(new Set(FAMILY_IDS).size, FAMILY_IDS.length, "no id listed twice");
});

// And the settings page offers a tick box for each. One it lacked could never be
// chosen from the page; one it invented would be refused by the server on save.
test("the families the settings page offers are the editor's, in any order", () => {
  const offered = ROLE_FAMILY_CHOICES.map((f) => f.id);
  assert.ok(offered.length >= 6, `read ${String(offered.length)} choices`);
  assert.deepEqual([...offered].sort(), [...FAMILY_IDS].sort());
});

test("every matcher places a title in a family the editor accepts", () => {
  for (const m of serverMatchers) assert.ok((FAMILY_IDS as readonly string[]).includes(m.family), m.family);
});
