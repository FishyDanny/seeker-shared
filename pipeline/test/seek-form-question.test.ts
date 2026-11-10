/**
 * The question a SEEK checkbox group carries, read from the page around it.
 *
 * Every multiselect in the Pi's SEEK probes was recorded under its first option
 * ("Yes, domestic travel" for questionnaire.AU_Q_143_V_3, options "Yes,
 * domestic travel", "Yes, international travel", "No"), because the group has
 * no legend. These pages are built to the shapes the reader has to cope with;
 * the last one is the case that must NOT find a question, because the only text
 * nearby belongs to the question before it.
 *
 * Runs the reader's own page script in a real Chromium, which the pipeline
 * installs with its dependencies. A browser that will not launch fails the
 * test: a reader check that quietly does not run is no check.
 */

import { chromium } from "playwright";
import { READ_STEP_FIELDS_JS } from "../src/apply/seek-form.js";
import type { PlannedField } from "../src/apply/types.js";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const TRAVEL_OPTIONS = ["Yes, domestic travel", "Yes, international travel", "No"];

function boxes(name: string, labels: string[]): string {
  return labels
    .map((l, i) => `<div><input type="checkbox" id="${name}_${i}" name="${name}"><label for="${name}_${i}">${l}</label></div>`)
    .join("");
}

const PAGE = `
<main>
  <h1>Answer employer questions</h1>

  <fieldset>
    <legend>Do you have customer service experience?</legend>
    <input type="radio" id="cs_y" name="questionnaire.AU_Q_43_V_2"><label for="cs_y">Yes</label>
    <input type="radio" id="cs_n" name="questionnaire.AU_Q_43_V_2"><label for="cs_n">No</label>
  </fieldset>

  <div class="question">
    <strong>Which of the following types of travel are you willing to do?</strong>
    <span>Select all that apply</span>
    <div class="options">${boxes("questionnaire.AU_Q_143_V_3", TRAVEL_OPTIONS)}</div>
  </div>

  <div role="group" aria-labelledby="office-q">
    <p id="office-q">Which of the following Microsoft Office products are you experienced with?</p>
    ${boxes("questionnaire.AU_Q_22_V_1", ["Word", "Excel", "PowerPoint", "Outlook", "None of these"])}
  </div>

  <div class="question">
    <label for="years">How many years' experience do you have as a Data Analyst?</label>
    <textarea id="years" name="questionnaire.years"></textarea>
  </div>
  <div class="options">${boxes("questionnaire.unlabelled", ["Yes", "No"])}</div>
</main>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(PAGE);
  const read = (await page.evaluate(READ_STEP_FIELDS_JS)) as { fields: PlannedField[] };
  const byId = (id: string): PlannedField | undefined => read.fields.find((f) => f.field_id === id);

  console.log("a radio group keeps its legend");
  check("the legend is the question", byId("questionnaire.AU_Q_43_V_2")?.question, "Do you have customer service experience?");

  console.log("a checkbox group with no legend");
  check(
    "the text before its options is the question, hint included",
    byId("questionnaire.AU_Q_143_V_3")?.question,
    "Which of the following types of travel are you willing to do? Select all that apply",
  );
  check("its options are still the options", JSON.stringify(byId("questionnaire.AU_Q_143_V_3")?.options), JSON.stringify(TRAVEL_OPTIONS));
  check(
    "a group named by aria-labelledby takes that name",
    byId("questionnaire.AU_Q_22_V_1")?.question,
    "Which of the following Microsoft Office products are you experienced with?",
  );

  console.log("never another question's wording");
  check(
    "a group with no text of its own keeps its first option, not the question above it",
    byId("questionnaire.unlabelled")?.question,
    "Yes",
  );
  check("the textarea keeps its own label", byId("questionnaire.years")?.question, "How many years' experience do you have as a Data Analyst?");
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nall reader cases pass" : `\n${failures} failure(s)`);
if (failures > 0) process.exit(1);
