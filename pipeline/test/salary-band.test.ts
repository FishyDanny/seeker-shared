/**
 * The salary band question, against the values the answer bank actually holds.
 *
 * It is the most common banded question on SEEK and it blocks an application
 * outright, so a value this cannot read costs a role rather than a field. The
 * live bank records provenance inside the value, which is what broke it: every
 * digit in "Supplied by Sam Example 7 August 2026" was being read as part of the
 * number.
 */

import { matchField } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, PlannedField } from "../src/apply/types.js";

const BANDS = [
  "$30k", "$35k", "$40k", "$45k", "$50k", "$55k", "$60k", "$65k", "$70k",
  "$80k", "$90k", "$100k", "$110k", "$120k", "$130k", "$140k", "$150k",
  "$170k", "$200k", "$250k", "$300k", "$350k", "$350k+",
];

function bank(value: string): Map<ApplyAnswerKey, ApplyAnswer> {
  return new Map<ApplyAnswerKey, ApplyAnswer>([
    ["salary_expectation", { key: "salary_expectation", state: "answered", value }],
  ]);
}

function ask(value: string, options: string[] = BANDS): PlannedField {
  const field: PlannedField = {
    question: "What's your expected annual base salary?",
    field_id: "questionnaire.AU_Q_1_V_1",
    input_type: "select",
    required: false,
    options,
    answer_key: null,
  };
  return matchField(field, bank(value));
}

let failures = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${String(actual)}, wanted ${String(expected)}`}`);
}

console.log("the value the live answer bank holds");
check(
  "a minimum with a provenance note picks the band at that minimum",
  ask("$90,000+ per annum (minimum). Supplied by Sam Example 7 August 2026.").value,
  "$90k",
);

console.log("the plain forms");
check("a bare dollar figure", ask("$80,000").value, "$80k");
check("the k shorthand", ask("80k").value, "$80k");
check("a figure between two bands rounds up, never down", ask("$85,000").value, "$90k");
check("a range takes its lower end", ask("$95,000 - $110,000").value, "$100k");

console.log("values this must refuse rather than guess at");
check(
  "a sentence whose only number is a year answers nothing",
  ask("Negotiable. Recorded 7 August 2026.").blocked_by,
  "no_matching_option",
);
check("no number at all answers nothing", ask("Negotiable").blocked_by, "no_matching_option");
check(
  "an expectation above every band answers nothing rather than understating",
  ask("$400,000").blocked_by,
  "no_matching_option",
);

// Danny, 16 October 2026: "adjust salary expectations if the listing
// advertises lower". The advertised strings are salary_range values raw ads on
// the Pi carried that day; the expectation is the live bank value.
console.log("an ad advertising less than the expectation");
const LIVE = "$90,000+ per annum (minimum). Supplied by Sam Example 7 August 2026.";
function askAd(advertised: string | undefined, options: string[] = BANDS, inputType = "select"): PlannedField {
  return matchField(
    {
      question: "What's your expected annual base salary?",
      field_id: "questionnaire.AU_Q_1_V_1",
      input_type: inputType,
      required: false,
      options,
      answer_key: null,
    },
    bank(LIVE),
    [],
    { advertisedSalary: advertised },
  );
}
check("a range topping out at $75k takes the band holding $75k", askAd("$70,000 – $75,000 per year").value, "$70k");
check("and says the figure came from the ad", askAd("$70,000 – $75,000 per year").salary_source, "advertised");
check("a $65k ad takes $65k", askAd("$65,000 per year").value, "$65k");
check("k shorthand reads the same", askAd("$60k - $65k p.a. + SUPER").value, "$65k");
check(
  "range bands take the one the top closes, not the one it opens",
  askAd("$70,000 - $75,000 + super", ["$60,000 - $65,000", "$65,000 - $70,000", "$70,000 - $75,000", "$75,000 - $80,000", "$80,000+"]).value,
  "$70,000 - $75,000",
);
check(
  "a text box types the figure as the ad wrote it",
  askAd("$70,000 – $75,000 per year", [], "textarea").value,
  "$70,000 – $75,000",
);
check("an ad at the expectation keeps the recorded band", askAd("$85,000 – $90,000 per year").value, "$90k");
check("and says so", askAd("$85,000 – $90,000 per year").salary_source, "recorded");
check("an ad above it keeps the recorded band", askAd("$90,000 – $100,000 per year").value, "$90k");
check("hourly pay keeps the recorded band", askAd("$35 – $40 per hour").value, "$90k");
check("commission keeps the recorded band", askAd("$72,000 per year + super + uncapped commission").value, "$90k");
check("an open top keeps the recorded band", askAd("Base + Uncapped Incentives - AVG earnings $70k+").value, "$90k");
check("no pay stated keeps the recorded band", askAd(undefined).value, "$90k");
check(
  "a text box with no lower ad types the expectation without its note",
  askAd("$90,000 – $100,000 per year", [], "textarea").value,
  "$90,000+ per annum (minimum)",
);
check("an ad below every band keeps the recorded band", askAd("$25,000 – $28,000 per year").value, "$90k");
check(
  "\"What salary are you looking for?\" is the salary question (Wittner Shoes)",
  matchField(
    { question: "What salary are you looking for?", field_id: "q", input_type: "textarea", required: false, options: [], answer_key: null },
    bank(LIVE),
  ).value,
  "$90,000+ per annum (minimum)",
);

console.log(failures === 0 ? "\nall salary band cases pass" : `\n${failures} failure(s)`);
if (failures > 0) process.exit(1);
