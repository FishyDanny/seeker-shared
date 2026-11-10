// An unresolved-field refusal carries the plan field's answer key and its
// reason, so the To do page can tell a fact the record has not established
// from a question no rule covers, reading the run record alone
// (server/src/awaiting-answers.ts). The targeting refusals carry neither: they
// are not questions, and the list leaves them off.

import { checkPlanHonesty } from "../src/apply/honesty.js";
import type { ApplyPlan, PlannedField } from "../src/apply/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

function plan(fields: PlannedField[]): ApplyPlan {
  return {
    job_id: "j1",
    slug: "tester",
    form_url: "https://example.test/apply",
    source: "seek-dom",
    fields: [{ question: "Resume", input_type: "attachment", required: true, answer_key: null }, ...fields],
    unresolved: fields.filter((f) => f.value === undefined),
    generated_at: "2026-11-09T00:00:00.000Z",
  };
}

const fields: PlannedField[] = [
  { question: "Do you hold Australian Security Clearance?", input_type: "select", required: true, answer_key: "security_clearance", blocked_by: "answer_unanswered" },
  { question: "What is your favourite colour?", input_type: "text", required: true, answer_key: null, blocked_by: "no_matching_answer" },
  { question: "Do you have any criminal convictions?", input_type: "select", required: true, answer_key: null, blocked_by: "operator_only" },
  { question: "Expected salary", input_type: "select", required: true, answer_key: "salary_expectation", blocked_by: "answer_withheld" },
  { question: "Notice period", input_type: "select", required: true, options: ["1 week", "2 weeks"], answer_key: "notice_period", blocked_by: "no_matching_option" },
  { question: "A field with no reason recorded", input_type: "text", required: false, answer_key: null },
  { question: "What level are you currently working as?", input_type: "select", required: true, answer_key: null, value: "Senior level" },
];

const refusals = checkPlanHonesty(plan(fields), "We need 6+ years of commercial experience.", {
  recordedCommercialYears: 0,
  maxYearsGateBeyondRecord: 2,
});
const unresolved = refusals.filter((r) => r.code === "unresolved_field");
const byQuestion = new Map(unresolved.map((r) => [r.question ?? "", r]));

check("every empty answerable field is refused", unresolved.length === 6, String(unresolved.length));
const clearance = byQuestion.get("Do you hold Australian Security Clearance?");
check("a fact the record has not established carries its key", clearance?.answer_key === "security_clearance", JSON.stringify(clearance));
check("and its reason", clearance?.blocked_by === "answer_unanswered");
const colour = byQuestion.get("What is your favourite colour?");
check("a question no rule covers carries a null key", colour?.answer_key === null && colour.blocked_by === "no_matching_answer", JSON.stringify(colour));
check("one held for the person says so", byQuestion.get("Do you have any criminal convictions?")?.blocked_by === "operator_only");
const salary = byQuestion.get("Expected salary");
check("a withheld key keeps its key and reason", salary?.answer_key === "salary_expectation" && salary.blocked_by === "answer_withheld");
const notice = byQuestion.get("Notice period");
check("a choice that matched nothing keeps its options too", notice?.blocked_by === "no_matching_option" && notice.options?.length === 2 && notice.answer_key === "notice_period");
const none = byQuestion.get("A field with no reason recorded");
check("a field with no reason carries no blocked_by at all", none !== undefined && !("blocked_by" in none) && none.answer_key === null, JSON.stringify(none));
check("the detail sentence is unchanged", clearance?.detail === "the profile has not established this fact");

const targeting = refusals.filter((r) => r.code !== "unresolved_field");
check("the targeting refusals are still made", targeting.some((r) => r.code === "seniority_overstatement") && targeting.some((r) => r.code === "years_gate_beyond_record"));
check("and carry neither field", targeting.every((r) => !("answer_key" in r) && !("blocked_by" in r)), JSON.stringify(targeting));

const round = JSON.parse(JSON.stringify(unresolved)) as typeof unresolved;
check("both fields survive the run record's JSON", round.find((r) => r.question === "Do you hold Australian Security Clearance?")?.answer_key === "security_clearance");

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
