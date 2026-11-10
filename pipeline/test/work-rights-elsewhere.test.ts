/**
 * Australian work rights answer only Australian questions (9 November 2026).
 *
 * Run against Danny's recorded line, the matcher answered "Are you legally
 * authorized to work in the United States?" Yes, "Will you now or in the
 * future require sponsorship ... in the US?" No, and Yes for the UK, the EU and
 * "a US citizen or permanent resident". Each was a false statement to an
 * employer. Those questions must now stay with the person, and every
 * Australian question answered before must still be answered.
 */

import { matchField, workRightsElsewhere } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, PlannedField } from "../src/apply/types.js";

const YES_NO = ["Yes", "No"];
const RECORD = new Map<ApplyAnswerKey, ApplyAnswer>([
  ["work_rights", { key: "work_rights", state: "answered", value: "Australian citizen (no sponsorship required)." } as ApplyAnswer],
]);

function ask(question: string, roleLocation?: string, options: string[] = YES_NO): PlannedField {
  const field: PlannedField = { question, input_type: "select", required: true, options, answer_key: null };
  return matchField(field, RECORD, [], roleLocation === undefined ? {} : { roleLocation });
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

console.log("questions about another country stay with the person");
for (const q of [
  "Are you legally authorized to work in the United States?",
  "Are you authorised to work in the UK?",
  "Will you now or in the future require sponsorship for employment visa status in the US?",
  "Are you a US citizen or permanent resident?",
  "Do you have the right to work in the European Union?",
  "Are you legally authorised to work in the U.S.?",
  "Do you require visa sponsorship to work in Canada?",
  "Are you eligible to work in Singapore?",
  "Do you hold a green card or US work authorisation?",
  "Are you authorised to work in New Zealand?",
  "Are you legally entitled to work in Germany?",
]) {
  const out = ask(q);
  check(`held: ${q}`, out.value, undefined);
  check(`  and named as work rights: ${q}`, out.blocked_by, "no_matching_answer");
}

console.log("Australian questions are still answered");
check("legally entitled to work in Australia", ask("Are you legally entitled to work in Australia?").value, "Yes");
check("right to work in Australia", ask("Do you have the right to work in Australia?").value, "Yes");
check("Aus/NZ citizen or perm resident", ask("Are you an Aus/NZ citizen or perm resident?").value, "Yes");
check("sponsorship, no country, Sydney role", ask("Will you now or in the future require sponsorship?", "Sydney NSW").value, "No");
check("authorised to work for us (the pronoun)", ask("Are you authorised to work for us?", "Sydney NSW").value, "Yes");
check("country in which you are applying, Sydney role", ask("Are you authorized to work in the country in which you are applying?", "Sydney NSW 2000").value, "Yes");
check("no location known still answers a country-free question", ask("Will you now or in the future require sponsorship?").value, "No");

console.log("a country-free question on a role abroad stays with the person");
check("sponsorship, role in London", ask("Will you now or in the future require sponsorship?", "London, United Kingdom").value, undefined);
check("country in which you are applying, role in Austin", ask("Are you authorized to work in the country in which you are applying?", "Austin, TX, United States").value, undefined);
check("right to work, role in Auckland", ask("Do you have the right to work?", "Auckland, New Zealand").value, undefined);
check("remote within Australia is Australia", ask("Will you require sponsorship?", "Remote, Australia").value, "No");
check("a bare Remote location answers as before", ask("Will you require sponsorship?", "Remote").value, "No");

console.log("the helper alone");
check("Liverpool, United Kingdom is abroad", workRightsElsewhere("Do you have the right to work?", "Liverpool, United Kingdom"), true);
check("Liverpool NSW is not", workRightsElsewhere("Do you have the right to work?", "Liverpool NSW 2170"), false);
check("the pronoun us is not the United States", workRightsElsewhere("Are you eligible to work with us?"), false);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
