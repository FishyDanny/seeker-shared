/**
 * Questions the record answers, read from the lines USER.md carries.
 *
 * Each question below stopped a live SEEK form between 14 and 16 October 2026
 * (Royal Far West, Hampshire Property Group, Castalia, Torvac, Nisbets, Pet O,
 * Equinim, Johnstons Transport, Tenacity CX). The Operator Profile below is
 * the live one's lines as they stood that evening (the Mandarin and Cantonese
 * lines as Danny gave them, not yet written), so the parser is tested along
 * with the matcher: a rule that reads a label USER.md does not carry answers
 * nothing.
 *
 * The cases that stay with the person matter as much: security clearance,
 * ticketing systems, drug screening and essays are his, and an Office question
 * naming a product the record does not cover is too.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveAnswerBank } from "../src/apply/answers.js";
import { matchField, MULTI_SEPARATOR } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, PlannedField } from "../src/apply/types.js";

const USER_MD = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Sam Example",
  "- Certifications held: **none.** The Complete Profile states \"Currently: None\",",
  "  with AWS Cloud Practitioner in progress and a TensorFlow Developer Certificate",
  "  planned.",
  "- Graduation: **December 2025.** UNSW, Bachelor of Science (Computer Science) and",
  "  Bachelor of Actuarial Studies. Restates the Education section below.",
  "- Highest qualification: **Bachelor degree.** Two of them, both completed",
  "  December 2025 — Bachelor of Science (Computer Science) and Bachelor of",
  "  Actuarial Studies, UNSW. Restates the Education section.",
  "- Location: Ashfield, NSW 2131, Australia",
  "- Work rights: Australian citizen (no sponsorship required).",
  "- Availability: **Available to start immediately.** Supplied by Sam Example on",
  "  5 August 2026.",
  "- Mandarin language proficiency: **Intermediate speaking; basic reading and writing.** Supplied by Sam Example on 16 October 2026.",
  "- Cantonese language proficiency: **Advanced speaking; basic reading and writing.** Supplied by Sam Example on 16 October 2026.",
  "- Domain exposure — Microsoft Excel: **Yes.** Also covers spreadsheets. Supplied by",
  "  Sam Example on 13 October 2026, at an advanced level, when a Pet O form asked \"Do you",
  "  have experience using Microsoft Excel?\" and a Nisbets form asked about Word, Excel",
  "  and Outlook. Core Skills already records Excel (advanced).",
  "- English language proficiency: **Native.** English is his first language; he",
  "  was born in Australia. Supplied by Sam Example on 16 October 2026. A form offering a",
  "  rating scale takes its highest option.",
  "- Microsoft Office proficiency, for forms: **Advanced.** Supplied by Sam Example on 16",
  "  October 2026, who asked for proficiency questions to be answered high. Covers",
  "  Microsoft 365 / Office 365 as a whole and Word, Excel, PowerPoint and Outlook",
  "  each. Core Skills records Excel (advanced); the others answer forms only and",
  "  never appear in a resume.",
  "- Microsoft Office experience, for \"how many years\" application questions:",
  "  **five or more years.** Word, PowerPoint and Excel. Supplied by Sam Example on 16",
  "  October 2026. A years question that also names a tool not recorded here",
  "  (Power BI, for example) is not answered by this line.",
  "- SQL experience, for \"how many years\" application questions: **three years.**",
  "  Supplied by Sam Example on 29 October 2026 (\"SQL = 3 years\"). It answers a years",
  "  question naming SQL and nothing else.",
  "- Domain exposure — Microsoft Office: **Yes.** Also covers Microsoft 365,",
  "  Office 365, Microsoft Word, PowerPoint, Outlook and Microsoft Teams. Supplied",
  "  by Sam Example on 16 October 2026: \"All office 365 is yes has experience.\" Excel has",
  "  its own declaration above. It answers an exposure question and never puts a",
  "  tool in a resume that Core Skills does not list.",
  "- Domain exposure — logistics: **Yes.** Also covers freight, dispatch, shipping",
  "  and delivery services. Inferred on 16 October 2026 under Danny's standing",
  "  instruction to answer uncertain form questions from his own records, when a",
  "  Transport Operations Trainee form asked \"Do you have experience working with",
  "  logistics, freight & delivery services?\". Evidence:",
  "  `block:wattle-living-operations` (sole SHIPPIT operator: invoices, shipping",
  "  labels and FedEx palletisation) and `block:riverbend-operations` (daily dispatch",
  "  deadlines). It answers an exposure question; never a logistics job title.",
  "- Domain exposure — upselling and recommending products: **Yes.** Also covers",
  "  cross-selling and recommending services. Inferred on 16 October 2026 under",
  "  Danny's standing instruction to answer uncertain form questions from his own",
  "  records, when an Inbound Customer Consultant form asked \"Have you had",
  "  experience recommending, upselling or cross-selling products and/or services",
  "  to customers in a retail, hospitality or other customer-facing environment?\".",
  "  Evidence: `block:retail-sales` (advised customers daily, increased individual",
  "  sales through needs analysis, worked to store sales targets).",
  "- Actuaries Institute exemptions: **None.** Supplied by Sam Example on 16 October",
  "  2026. He holds no Actuaries Institute exemptions and no membership, so a",
  "  resume or letter may not mention either, and a form asking is answered No.",
  "",
].join("\n");

const dir = await mkdtemp(join(tmpdir(), "seeker-record-answers-"));
const userFile = join(dir, "USER.md");
await writeFile(userFile, USER_MD, "utf8");
const derived = await deriveAnswerBank("danny", userFile);
const bank = new Map<ApplyAnswerKey, ApplyAnswer>(derived.answers.map((a) => [a.key, a]));

function ask(question: string, options: string[] = [], inputType = options.length > 0 ? "select" : "textarea"): PlannedField {
  return matchField(
    { question, field_id: "questionnaire.test", input_type: inputType, required: false, options, answer_key: null },
    bank,
    derived.domains,
  );
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const YES_NO = ["Yes", "No"];

console.log("the lines are read");
check("English proficiency is Native", bank.get("english_proficiency")?.value, "Native");
check("Office proficiency is Advanced", bank.get("office_proficiency")?.value, "Advanced");
check("Office years are five or more", bank.get("years_experience_office")?.value, "five or more years");
check("SQL years are three", bank.get("years_experience_sql")?.value, "three years");
check("certifications are none", bank.get("certifications")?.value, "none");
check("exemptions are none", bank.get("actuarial_exemptions")?.value, "None");
check(
  "the degrees are copied as the record names them",
  bank.get("degree_discipline")?.value,
  "Bachelor of Science (Computer Science) and Bachelor of Actuarial Studies",
);

console.log("work rights and the degree (W9)");
const CITIZEN = "I am an Australian citizen or permanent resident";
check("Royal Far West's statement is ticked for a citizen", ask(CITIZEN, [CITIZEN], "multiselect").value, CITIZEN);
check(
  "and only that statement among others",
  ask(CITIZEN, ["I hold a visa with work rights", CITIZEN, "I am not an Australian citizen or permanent resident"], "select").value,
  CITIZEN,
);
check(
  "Hampshire's completion question is still Yes",
  ask("Have you completed, or will you complete, a bachelor’s degree or higher by January 2027?", YES_NO).value,
  "Yes",
);
check(
  "\"Which best describes your degree?\" takes computer science",
  ask("Which best describes your degree?", ["Business / Commerce", "Engineering", "IT / Computer Science", "Mathematics / Statistics", "Other"]).value,
  "IT / Computer Science",
);
check(
  "or mathematics when computing is not offered",
  ask("What is your degree discipline?", ["Business", "Law", "Mathematics / Actuarial", "Other"]).value,
  "Mathematics / Actuarial",
);
check(
  "a multi-select ticks both degrees",
  ask("Which best describes your degree?", ["Computer Science", "Actuarial Studies", "Business"], "multiselect").value,
  ["Computer Science", "Actuarial Studies"].join(MULTI_SEPARATOR),
);
check("neither offered stays with the person", ask("Which best describes your degree?", ["Business", "Law", "Arts", "Other"]).value, undefined);
check(
  "a text box takes the awards as recorded",
  ask("What is your degree discipline?").value,
  "Bachelor of Science (Computer Science) and Bachelor of Actuarial Studies",
);

console.log("English (Castalia, IT Next Generation, Torvac)");
const ENGLISH = "How would you rate your English language skills?";
check("Native when offered", ask(ENGLISH, ["Basic", "Intermediate", "Advanced", "Fluent", "Native"]).value, "Native");
check("the highest when Native is not offered, whatever the order", ask(ENGLISH, ["Fluent", "Advanced", "Intermediate", "Basic"]).value, "Fluent");
check("Advanced listed before Fluent is still below it", ask(ENGLISH, ["Basic", "Advanced", "Fluent"]).value, "Fluent");
check("Excellent beats Advanced", ask(ENGLISH, ["Poor", "Good", "Advanced", "Excellent"]).value, "Excellent");
check("a numbered scale takes its largest number", ask(ENGLISH, ["1", "2", "3", "4", "5"]).value, "5");
check("a text box takes the record", ask(ENGLISH).value, "Native");

console.log("Microsoft Office (Nisbets)");
const NISBETS = "What is your level of proficiency in using Microsoft Office applications (such as Word, Excel, and Outlook)?";
check("Advanced when offered", ask(NISBETS, ["Beginner", "Intermediate", "Advanced", "Expert"]).value, "Advanced");
check("the highest below Expert when Advanced is not offered", ask(NISBETS, ["Basic", "Intermediate", "Proficient", "Expert"]).value, "Proficient");
check("no Advanced and no Expert stays with the person", ask(NISBETS, ["Basic", "Good", "Excellent"]).value, undefined);
check("a text box takes the record, not a Yes", ask(NISBETS).value, "Advanced");
check(
  "a level question about a recorded language is never typed Yes",
  matchField(
    { question: "What is your level of experience with Python?", field_id: "q", input_type: "textarea", required: false, options: [], answer_key: null },
    new Map<ApplyAnswerKey, ApplyAnswer>([
      ["programming_languages", { key: "programming_languages", label: "Programming languages", state: "answered", source: "source-of-truth", value: "JavaScript, TypeScript, Python" }],
    ]),
  ).value,
  undefined,
);
check(
  "a product the line does not cover stays with the person",
  ask("How would you rate your skills in Excel and Power BI?", ["Basic", "Intermediate", "Advanced", "Expert"]).value,
  undefined,
);
check(
  "excelling is not Excel",
  ask("How would you rate your ability to excel under pressure?", ["Basic", "Intermediate", "Advanced", "Expert"]).answer_key === "office_proficiency",
  false,
);
check("an Office exposure question is Yes", ask("Do you have experience using Microsoft Office?", YES_NO).value, "Yes");
check("Microsoft Teams is Teams", ask("Do you have experience with Microsoft Teams?", YES_NO).value, "Yes");
check("leading teams is not Microsoft Teams", ask("Do you have experience leading teams?", YES_NO).value, undefined);
check("a positive outlook is not Outlook", ask("Do you have experience keeping a positive outlook with customers?", YES_NO).value, undefined);

check(
  "an Office tick-list read as \"Word\" ticks what the live declarations name",
  ask("Word", ["Word", "Excel", "PowerPoint", "Outlook", "Access", "Project", "None of these"], "multiselect").value,
  ["Word", "Excel", "PowerPoint", "Outlook"].join(MULTI_SEPARATOR),
);

console.log("credentials (Pet O, Equinim)");
check("no CA qualification", ask("Have you completed a chartered accountant (CA) qualification?", YES_NO).value, "No");
check("no Certificate IV", ask("Do you have a Certificate IV in Training and Assessment?", YES_NO).value, "No");
check("in a text box, No", ask("Do you have a Certificate IV in Training and Assessment?").value, "No");
check(
  "a degree question is not a certification question",
  ask("Have you completed a bachelor's degree or higher?", YES_NO).answer_key === "certifications",
  false,
);
check("experience is not a credential", ask("Do you have experience preparing CPA-level reports?", YES_NO).answer_key === "certifications", false);
check("a first aid certificate is not answered from it", ask("Do you hold a current First Aid certificate?", YES_NO).value, undefined);
check("a school certificate is not answered from it", ask("Have you completed your Higher School Certificate?", YES_NO).value, undefined);
check("no Actuaries Institute exemptions", ask("Do you hold any Actuaries Institute exemptions?", YES_NO).value, "No");

console.log("Domain exposure (Johnstons Transport, Tenacity CX)");
check("logistics, freight and delivery is Yes", ask("Do you have experience working with logistics, freight & delivery services?", YES_NO).value, "Yes");
check(
  "upselling in the past tense is Yes",
  ask("Have you had experience recommending, upselling or cross-selling products and/or services to customers in a retail environment?", YES_NO).value,
  "Yes",
);

console.log("wordings the record already answered (MONEYME, TMGM, Hampshire, Housing Australia)");
check(
  "a visa status list takes the citizen option",
  ask("What is your current visa status", ["Australian Citizen", "Permanent Resident", "Temporary Visa", "Student Visa"]).value,
  "Australian Citizen",
);
check("\"When are you able to start?\" takes the recorded availability", ask("When are you able to start?").value, "Available to start immediately");
check("where the ad was seen is the referral source", ask("Where have you seen or searched for this position in the first place?").answer_key, "referral_source");
check("\"Where are you based?\" takes Sydney from a list of cities", ask("Where are you based?", ["Sydney", "Melbourne", "Brisbane", "Auckland"]).value, "Sydney");
check("or the state when that is the list", ask("Where are you currently located?", ["ACT", "NSW", "VIC", "QLD", "Other"]).value, "NSW");
check("or the country", ask("Where are you based?", ["Australia", "New Zealand"]).value, "Australia");
check("never a part of Sydney the record does not name", ask("Where are you based?", ["Sydney CBD", "Parramatta", "Other"]).value, undefined);

console.log("what stays his");
check("security clearance", ask("Do you hold Australian Security Clearance?", YES_NO).value, undefined);
check("ticketing systems", ask("Do you have experience with ticketing systems? Please state which systems").value, undefined);
check("drug screening", ask("Are you willing to undergo pre-employment drug and alcohol screening?", YES_NO).value, undefined);
check(
  "selection criteria",
  ask("Please describe how your skills, knowledge, experience, and qualifications match the selection criteria").value,
  undefined,
);
check("a Cantonese rating", ask("How would you rate your Cantonese language skills?", ["Basic", "Intermediate", "Advanced", "Fluent"]).value, undefined);

console.log(failures === 0 ? "\nall record answers pass" : `\n${failures} failure(s)`);
if (failures > 0) process.exit(1);
