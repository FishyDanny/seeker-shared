/**
 * Free-text boxes, against the strings three sent applications typed wrongly.
 *
 * Mitsui Sumitomo's Data Analyst form (14 October 2026) got "about four years
 * of practice since January 2022" for years as a Data Analyst and for years
 * using Excel, Power BI and SQL, and its salary box got the bank value with its
 * provenance note. Salomon's (2 October) got the same salary note. The
 * Aquarium's (28 September) got the four-year answer for software or network
 * engineering. Every question below is the employer's own wording, and the
 * bank values are the ones the live bank and USER.md hold.
 */

import { matchField, stripProvenance } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, PlannedField } from "../src/apply/types.js";

const LIVE: [ApplyAnswerKey, string][] = [
  ["first_name", "Sam"],
  ["preferred_name", "Sam"],
  ["last_name", "Example"],
  ["years_experience", "about four years of practice since January 2022"],
  ["years_experience_professional", "about three months of paid professional employment"],
  ["years_experience_software", "three years"],
  ["years_experience_ai", "three years"],
  ["years_experience_office", "five or more years"],
  ["years_experience_sql", "three years"],
  ["salary_expectation", "$95,000+ per annum (minimum). Supplied by Sam Example 7 August 2026."],
  ["notice_period", "Available to start immediately"],
  ["recent_graduate", "December 2025"],
];

function bank(entries: [ApplyAnswerKey, string][] = LIVE): Map<ApplyAnswerKey, ApplyAnswer> {
  return new Map(entries.map(([key, value]) => [key, { key, label: key, state: "answered", source: "source-of-truth", value } as ApplyAnswer]));
}

/** The live bank with one value replaced. */
function withValue(key: ApplyAnswerKey, value: string): Map<ApplyAnswerKey, ApplyAnswer> {
  return bank([...LIVE.filter(([k]) => k !== key), [key, value]]);
}

function ask(question: string, inputType = "textarea", options: string[] = [], answers = bank()): PlannedField {
  return matchField(
    { question, field_id: "questionnaire.test", input_type: inputType, required: false, options, answer_key: null },
    answers,
  );
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

console.log("Mitsui Sumitomo, 14 October 2026");
check(
  "years as a Data Analyst is under one year, never four",
  ask("How many years' experience do you have as a Data Analyst?").value,
  "Less than 1 year",
);
check(
  "years using Excel, Power BI and SQL stays with the person: Power BI has no recorded years",
  ask("How many years of experience do you have using Microsoft Excel, Power BI and SQL?").value,
  undefined,
);
check(
  "and is not refused as if nothing covered it",
  ask("How many years of experience do you have using Microsoft Excel, Power BI and SQL?").blocked_by,
  "no_matching_answer",
);
check(
  "the salary box types the figure without the note",
  ask("What is your expected annual base salary?").value,
  "$95,000+ per annum (minimum)",
);

console.log("Salomon, 2 October 2026");
check("the salary box types the figure without the note", ask("What are your salary expectations?").value, "$95,000+ per annum (minimum)");

console.log("The Aquarium, 28 September 2026");
check(
  "software or network engineering takes the software statement, three years",
  ask("How many years experience do you have in software or network engineering?").value,
  "three years",
);

console.log("the scoping, one rule at a time");
check("a bare years question keeps the recorded answer", ask("How many years of experience do you have?").value, "about four years of practice since January 2022");
check("so does a bare years field", ask("Years of experience").value, "about four years of practice since January 2022");
check("a software role takes three years", ask("How many years' experience do you have as a Software Engineer?").value, "three years");
check("an actuarial role is under one year", ask("How many years' experience do you have as an Actuarial Analyst?").value, "Less than 1 year");
check("an industry is under one year", ask("How many years' experience do you have in the insurance industry?").value, "Less than 1 year");
check("a vague scope stays with the person", ask("How many years of relevant experience do you have?").value, undefined);
check("so does work experience", ask("How many years of work experience do you have?").value, undefined);
check("a tool with no recorded years stays with the person", ask("How many years' experience do you have with React?").value, undefined);
check("software development is a discipline, not a tool", ask("How many years of experience do you have with software development?").value, "three years");
check("Word, PowerPoint and Excel take the Office line", ask("How many years of experience do you have using Word, PowerPoint and Excel?").value, "five or more years");
check("Excel alone takes the Office line", ask("How many years of Excel experience do you have?").value, "five or more years");
check("Outlook is not on the Office years line", ask("How many years of experience do you have using Excel and Outlook?").value, undefined);
check(
  "an AI engineer role is under one year, not the tooling answer",
  ask("How many years' experience do you have as an Artificial Intelligence Engineer?").value,
  "Less than 1 year",
);
check(
  "a professional years question keeps its own recorded answer",
  ask("How many years of professional experience do you have using Excel?").value,
  "about three months of paid professional employment",
);

console.log("the Office line against SEEK-style bands");
const BANDS = ["No experience", "Less than 1 year", "1 year", "2 years", "3 years", "4 years", "5 years", "More than 5 years"];
check(
  "five or more is neither exactly five nor more than five",
  ask("How many years of experience do you have using Microsoft Office?", "select", BANDS).blocked_by,
  "no_matching_option",
);
check("a 5+ band is entailed", ask("How many years of experience do you have using Microsoft Office?", "select", ["0-1 years", "1-3 years", "3-5 years", "5+ years"]).value, "5+ years");
check("the highest entailed floor wins", ask("How many years of experience do you have using Excel?", "select", ["1+ years", "3+ years", "5 years or more"]).value, "5 years or more");
check("more than four is entailed by five or more", ask("How many years of experience do you have using Excel?", "select", ["Less than 2 years", "2 to 4 years", "More than 4 years"]).value, "More than 4 years");
check(
  "a software role band question is unchanged",
  ask("How many years' experience do you have as a Software Engineer?", "select", BANDS).value,
  "3 years",
);
check(
  "a tool band question with no recorded line now stays with the person",
  ask("How many years' experience do you have with React?", "select", BANDS).value,
  undefined,
);

// Hollard's Pricing Analyst and Woolloo's forms, 29 October 2026: both stopped
// on this question with nothing recorded. the operator then recorded a years line.
console.log("the SQL line (Danny, 29 October 2026)");
const SQL_QUESTION = "How many years' experience do you have using SQL queries?";
check("the live question in a text box takes the recorded three years", ask(SQL_QUESTION).value, "three years");
check("from the SQL line", ask(SQL_QUESTION).answer_key, "years_experience_sql");
check("as SEEK's usual bands, the exact band", ask(SQL_QUESTION, "select", BANDS).value, "3 years");
check("SQL named alone", ask("How many years of experience do you have using SQL?").value, "three years");
check("years of SQL experience is the same question", ask("How many years of SQL experience do you have?").value, "three years");
check("a range holding three", ask(SQL_QUESTION, "select", ["Less than 1 year", "1-2 years", "3-5 years", "More than 5 years"]).value, "3-5 years");
check("the highest floor at or below three", ask(SQL_QUESTION, "select", ["1+ years", "3+ years", "5+ years"]).value, "3+ years");
check("a floor below three is still entailed", ask(SQL_QUESTION, "select", ["Less than 1 year", "1+ years"]).value, "1+ years");
check("more than two is entailed by three", ask(SQL_QUESTION, "select", ["Less than 1 year", "1-2 years", "More than 2 years"]).value, "More than 2 years");
check(
  "more than three, four or five is never claimed",
  ask(SQL_QUESTION, "select", ["Less than 1 year", "More than 3 years", "4+ years", "5+ years"]).blocked_by,
  "no_matching_option",
);
check("SQL and Python stays with the person", ask("How many years of experience do you have using SQL and Python?").value, undefined);
check("Excel and SQL stays with the person: Office and SQL are separate lines", ask("How many years of experience do you have using Excel and SQL?").value, undefined);
check("PostgreSQL is a product, not SQL", ask("How many years of experience do you have using PostgreSQL?").value, undefined);
check("SQL Server is a product, not SQL", ask("How many years of experience do you have using SQL Server?").value, undefined);
check("PL/SQL is a product, not SQL", ask("How many years of experience do you have using PL/SQL?").value, undefined);
check("T-SQL is a product, not SQL", ask("How many years of experience do you have with T-SQL?").value, undefined);
const NO_SQL = bank(LIVE.filter(([k]) => k !== "years_experience_sql"));
check("with no SQL line recorded the question is unanswered", ask(SQL_QUESTION, "textarea", [], NO_SQL).blocked_by, "answer_unanswered");
check("and names the line it is waiting for", ask(SQL_QUESTION, "textarea", [], NO_SQL).answer_key, "years_experience_sql");
check("and types nothing", ask("How many years of SQL experience do you have?", "textarea", [], NO_SQL).value, undefined);
check("the Office line is untouched by it", ask("How many years of experience do you have using Excel?").value, "five or more years");

console.log("provenance never reaches a box");
check("a sentence of provenance is dropped", stripProvenance("$95,000+ per annum (minimum). Supplied by Sam Example 7 August 2026."), "$95,000+ per annum (minimum)");
check("an operator-supplied note is dropped", stripProvenance("Yes. Operator-supplied on 3 October 2026."), "Yes");
check("a parenthetical note is dropped", stripProvenance("$85,000 (supplied by Sam Example, 7 Aug 2026)"), "$85,000");
check("a dashed note is dropped", stripProvenance("$85,000 — supplied by Sam Example on 7 August 2026"), "$85,000");
check("an answer with no note is untouched", stripProvenance("N/A — Australian citizen, no visa held or required."), "N/A — Australian citizen, no visa held or required.");
check(
  "a value still holding a dated note after stripping is refused",
  ask("What are your salary expectations?", "textarea", [], withValue("salary_expectation", "$95,000 as agreed with Sam")).blocked_by,
  "no_matching_option",
);
check(
  "so is one holding a day-precise date",
  ask("What are your salary expectations?", "textarea", [], withValue("salary_expectation", "$95,000, from 7 August 2026")).value,
  undefined,
);
check("a month and year is not a dated note", ask("When did you graduate?").value, "December 2025");
check("a name field still takes the name", ask("First name", "text").value, "Sam");

console.log(failures === 0 ? "\nall free-text cases pass" : `\n${failures} failure(s)`);
if (failures > 0) process.exit(1);
