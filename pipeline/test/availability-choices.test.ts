/**
 * Immediate availability against the choices a form offers.
 *
 * On 21 October 2026 two SEEK forms were refused with "there is a recorded
 * answer but none of the form's choices carry it": Keegan Adams' Data Officer
 * form asked "Are you available to start a new role immediately?", and Crown
 * Equipment's IT Asset Administrator form asked "Notice Period". USER.md records
 * "Available to start immediately", which the bank also uses for notice period.
 * The first question is quoted from the run record; the run did not keep Crown's
 * choices, so the notice-period cases are the shapes those lists take, and a
 * refusal now records the choices it could not match (see the last section).
 */

import { matchField } from "../src/apply/match.js";
import { assertAnswerable } from "../src/apply/honesty.js";
import type { ApplyAnswer, ApplyAnswerKey, ApplyPlan, PlannedField } from "../src/apply/types.js";

const IMMEDIATE = "Available to start immediately";

function bank(availability = IMMEDIATE): Map<ApplyAnswerKey, ApplyAnswer> {
  const entries: [ApplyAnswerKey, string][] = [
    ["availability", availability],
    ["notice_period", availability],
  ];
  return new Map(entries.map(([key, value]) => [key, { key, label: key, state: "answered", source: "source-of-truth", value } as ApplyAnswer]));
}

function ask(question: string, options: string[], answers = bank()): PlannedField {
  return matchField(
    { question, field_id: "questionnaire.test", input_type: "radio", required: true, options, answer_key: null },
    answers,
  );
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const YES_NO = ["Yes", "No"];

console.log("a start-immediately question with words between");
check("Keegan Adams: available to start a new role immediately", ask("Are you available to start a new role immediately?", YES_NO).value, "Yes");
check("the plain wording still answers Yes", ask("Are you available to start immediately?", YES_NO).value, "Yes");
check("able to commence work immediately", ask("Are you able to commence work immediately?", YES_NO).value, "Yes");
check("can you start immediately", ask("Can you start immediately?", YES_NO).value, "Yes");
check(
  "a later start is not read as immediate",
  ask("Are you available to start a new role in January?", YES_NO).value,
  undefined,
);
check(
  "a record that does not say immediately answers nothing",
  ask("Are you available to start a new role immediately?", YES_NO, bank("Available from 1 March 2027")).value,
  undefined,
);

console.log("notice period, for someone who can start now");
check(
  "SEEK's own list keeps its first option",
  ask("Notice Period", ["None, I'm ready to go now", "Less than 2 weeks", "1 month"]).value,
  "None, I'm ready to go now",
);
check("Immediately", ask("Notice Period", ["Immediately", "1 week", "2 weeks", "4 weeks"]).value, "Immediately");
check("Available now", ask("Notice Period", ["Available now", "2 weeks", "4 weeks"]).value, "Available now");
check("Immediate start", ask("Notice Period", ["2 weeks", "Immediate start", "4 weeks"]).value, "Immediate start");
check("Nil", ask("Notice Period", ["Nil", "1 week", "2 weeks"]).value, "Nil");
check(
  "a band from zero holds no notice: less than",
  ask("Notice Period", ["Less than 2 weeks", "2-4 weeks", "More than 4 weeks"]).value,
  "Less than 2 weeks",
);
check("a band from zero: 0-2 weeks", ask("Notice Period", ["0-2 weeks", "2-4 weeks", "1 month+"]).value, "0-2 weeks");
check("a band from zero: up to", ask("Notice Period", ["Up to 1 week", "1-2 weeks", "4 weeks"]).value, "Up to 1 week");
check("a band from zero: or less", ask("Notice Period", ["1 week or less", "2 weeks", "4 weeks"]).value, "1 week or less");
check(
  "a zero option wins over a band from zero",
  ask("Notice Period", ["Less than 2 weeks", "Immediately", "1 month"]).value,
  "Immediately",
);
check(
  "a list with no zero and no band from zero stays refused: one week is not true",
  ask("Notice Period", ["1 week", "2 weeks", "4 weeks"]).blocked_by,
  "no_matching_option",
);
check(
  "N/A is not read as none",
  ask("Notice Period", ["N/A", "2 weeks", "4 weeks"]).blocked_by,
  "no_matching_option",
);
check(
  "a record with a real notice period never takes a band from zero",
  ask("Notice Period", ["Less than 2 weeks", "2-4 weeks"], bank("Two weeks' notice")).value,
  undefined,
);

console.log("a refusal records the choices it could not match");
{
  const field = ask("Notice Period", ["1 week", "2 weeks", "4 weeks"]);
  const plan = { fields: [field] } as unknown as ApplyPlan;
  const refusal = assertAnswerable(plan)[0];
  check("the refusal is for the notice question", refusal?.question, "Notice Period");
  check("and carries the form's choices", JSON.stringify(refusal?.options), JSON.stringify(["1 week", "2 weeks", "4 weeks"]));
}
{
  const unanswered = matchField(
    { question: "Describe a time you led a team", field_id: "q", input_type: "textarea", required: true, options: [], answer_key: null },
    bank(),
  );
  const refusal = assertAnswerable({ fields: [unanswered] } as unknown as ApplyPlan)[0];
  check("a refusal with no choices carries none", refusal?.options, undefined);
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
