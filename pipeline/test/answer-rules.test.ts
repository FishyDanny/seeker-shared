/**
 * The answer rules added on 25 September 2026, against the questions that
 * blocked real applications that night.
 *
 * Every question and option list below was read off a live SEEK form: Red Dirt
 * Equities, Lynxx and FDM. The cases that must stay unresolved matter as much
 * as the ones that resolve, because a wrong answer here is a false statement to
 * an employer and a missing one only pauses an application.
 */

import { matchField, MULTI_SEPARATOR } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, DomainExposure, PlannedField } from "../src/apply/types.js";

const YES_NO = ["Yes", "No"];

const LANGUAGES = [
  "JavaScript", "HTML", "CSS", "Java", "C", "C#", "Python", "C++", ".NET", "Objective-C",
  "PHP", "Swift", "Ruby", "Scala", "Visual Basic", "None of these",
];

const DATABASES = [
  "MySQL", "Microsoft SQL", "Oracle", "PostgreSQL", "SQLite", "DB2", "Informix", "Sybase",
  "Teradata", "None of these",
];

const RECORDED: [ApplyAnswerKey, string][] = [
  ["programming_languages", "JavaScript, TypeScript, Python, C#, HTML, CSS, React."],
  ["databases", "PostgreSQL, MySQL."],
  ["remote_work", "Can work from home when required."],
  ["relocation", "Sydney only."],
];

function bank(entries: [ApplyAnswerKey, string][] = RECORDED): Map<ApplyAnswerKey, ApplyAnswer> {
  return new Map(entries.map(([key, value]) => [key, { key, state: "answered", value } as ApplyAnswer]));
}

const DOMAINS: DomainExposure[] = [
  { name: "technical documentation", terms: ["technical documentation"], has: true, provenance: "" },
  { name: "AWS DevOps", terms: ["aws devops"], has: true, provenance: "" },
  { name: "AI and machine learning", terms: ["machine learning"], has: true, provenance: "" },
];

function ask(
  question: string,
  options: string[],
  inputType = "select",
  answers = bank(),
  domains: DomainExposure[] = DOMAINS,
): PlannedField {
  const field: PlannedField = {
    question,
    field_id: "questionnaire.test",
    input_type: inputType,
    required: false,
    options,
    answer_key: null,
  };
  return matchField(field, answers, domains);
}

let failures = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

console.log("tick-lists, recognised by their options");
check(
  "Lynxx's language list ticks exactly the recorded languages, in option order",
  ask("JavaScript", LANGUAGES, "multiselect").value,
  ["JavaScript", "HTML", "CSS", "C#", "Python"].join(MULTI_SEPARATOR),
);
check(
  "Lynxx's database list ticks MySQL and PostgreSQL",
  ask("MySQL", DATABASES, "multiselect").value,
  ["MySQL", "PostgreSQL"].join(MULTI_SEPARATOR),
);
check(
  "an alias the person wrote reaches the option's spelling",
  ask("MySQL", DATABASES, "multiselect", bank([["databases", "pgsql"]])).value,
  "PostgreSQL",
);
check(
  "C# never ticks C or C++",
  ask("JavaScript", LANGUAGES, "multiselect", bank([["programming_languages", "C#"]])).value,
  "C#",
);
check(
  "a list sharing nothing with the record stays unresolved, never None",
  ask("JavaScript", LANGUAGES, "multiselect", bank([["programming_languages", "Haskell"]])).value,
  undefined,
);
check(
  "an unrecorded list says so rather than guessing",
  ask("JavaScript", LANGUAGES, "multiselect", bank([])).blocked_by,
  "answer_unanswered",
);
check(
  "a checkbox group that is not a known list is left alone",
  ask("Which days can you work?", ["Monday", "Tuesday", "Wednesday"], "multiselect").answer_key,
  null,
);

console.log("work from home");
check(
  "Lynxx's question is answered Yes",
  ask("Do you have the ability to work from home when required?", YES_NO).value,
  "Yes",
);
check(
  "a question the record does not affirm is never answered No",
  ask("Are you happy to work from home five days a week?", YES_NO, "select", bank([["remote_work", "Office only."]])).value,
  undefined,
);

console.log("relocation, from \"Sydney only\"");
check(
  "FDM's Sydney-or-Melbourne flexibility question is No",
  ask("Are you geographically flexible to relocate within Australia (either Sydney or Melbourne) for this role?", YES_NO).value,
  "No",
);
check("a bare willingness question is No", ask("Are you willing to relocate?", YES_NO).value, "No");
check(
  "a question naming only Sydney stays with the operator",
  ask("Are you willing to relocate to Sydney?", YES_NO).value,
  undefined,
);

console.log("exposure questions");
check(
  "Red Dirt's technical documentation question is Yes",
  ask("Have you worked in a role where you were responsible for authoring and reviewing technical documentation?", YES_NO).value,
  "Yes",
);
check("\"Do you have X experience?\" now reads as an exposure question", ask("Do you have AWS DevOps experience?", YES_NO).value, "Yes");
check(
  "a duration is never answered from a declaration",
  ask("Do you have 3+ years of AWS DevOps experience?", YES_NO).value,
  undefined,
);
check(
  "an undeclared domain stays unresolved",
  ask("Do you have experience testing web applications?", YES_NO).value,
  undefined,
);
check("the existing wording still works", ask("Do you have experience in machine learning?", YES_NO).value, "Yes");

console.log("self-identification stays with the operator, plural or singular");
check("FDM's pronouns question is held back on purpose, not left as a missing rule", ask("What are your pronouns?", ["He/him", "She/her", "They/them"]).blocked_by, "operator_only");
check("and the singular still is", ask("What is your pronoun?", ["He/him", "She/her"]).blocked_by, "operator_only");

// From `npm run refusals -- --profile danny` on the Pi, 26 September 2026:
// the NO RULE questions the profile already records, in the employer's words.
console.log("refusals of 26 September 2026 that the profile answers");
const TEST_AUTOMATION: DomainExposure[] = [
  {
    name: "test automation",
    terms: ["test automation", "automated testing", "functional testing", "non-functional testing"],
    has: true,
    provenance: "",
  },
];
check(
  "PetSure's eligibility-to-work wording reaches work_rights",
  ask(
    "If applying for a position based in Australia, please confirm your eligibility to work in Australia:",
    ["I'm an Australian citizen", "I'm a permanent resident", "I require sponsorship"],
    "select",
    bank([["work_rights", "Australian citizen (no sponsorship required)."]]),
  ).value,
  "I'm an Australian citizen",
);
check(
  "PetSure's privacy consent is held back, not left as a missing rule",
  ask("I have read, understood and consent to the privacy statement.", YES_NO).blocked_by,
  "operator_only",
);
check(
  "FDM's before-or-after-2020 question is After, from a December 2025 graduation",
  ask("Have you completed your first Bachelor's before or after 2020?", ["Before 2020", "After 2020"], "select", bank([["recent_graduate", "December 2025."]])).value,
  "After 2020",
);
check(
  "and Before when the graduation is earlier than the year asked",
  ask("Have you completed your first Bachelor's before or after 2020?", ["Before 2020", "After 2020"], "select", bank([["recent_graduate", "December 2018."]])).value,
  "Before 2020",
);
check(
  "a graduation in the year asked is neither, and stays with the operator",
  ask("Have you completed your first Bachelor's before or after 2025?", ["Before 2025", "After 2025"], "select", bank([["recent_graduate", "December 2025."]])).value,
  undefined,
);
check(
  "Elegant Media's automating-tests question is not reached by the declaration's synonyms alone",
  ask("Do you have experience automating functional and non-functional tests?", YES_NO, "select", bank(), TEST_AUTOMATION).value,
  undefined,
);
check(
  "but a term whose words are not all in the question still does not answer it",
  ask("Do you have experience testing web applications?", YES_NO, "select", bank(), TEST_AUTOMATION).value,
  undefined,
);
// The declaration as USER.md actually derives it. "end-to-end testing" reduces
// to the single stem "testi" once its short words are dropped, and one stem
// must not name a domain: the Pi's refusals report showed "testing web
// applications" as resolving, which is the undeclared question the design says
// stays with the operator.
const TEST_AUTOMATION_AS_DERIVED: DomainExposure[] = [
  {
    name: "test automation",
    terms: [
      "test automation", "automated testing", "functional testing", "non-functional testing",
      "unit testing", "integration testing", "end-to-end testing", "test frameworks",
    ],
    has: true,
    provenance: "",
  },
];
check(
  "a term reduced to one stem does not answer a question that merely says testing",
  ask("Do you have experience testing web applications?", YES_NO, "select", bank(), TEST_AUTOMATION_AS_DERIVED).value,
  undefined,
);
// Reviewed on 26 September 2026: stem matching answered Yes to questions that
// merely shared word prefixes with a declaration. Each of these is a false
// statement to an employer, so a term is matched verbatim and nothing looser.
const DANNY_DOMAINS: DomainExposure[] = [
  { name: "AI and machine learning", terms: ["ai", "machine learning", "data analytics", "data science", "automation", "generative ai"], has: true, provenance: "" },
  { name: "test automation", terms: ["test automation", "automated testing", "functional testing", "non-functional testing", "unit testing", "integration testing", "end-to-end testing", "test frameworks"], has: true, provenance: "" },
  { name: "financial crime", terms: ["financial crime", "aml", "kyc", "ctf", "fraud", "transaction monitoring", "sanctions"], has: false, provenance: "" },
];
for (const q of [
  "Do you have experience analysing database performance?",
  "Do you have experience handling clinical data in the life sciences sector?",
  "Do you have experience with regulatory frameworks and compliance testing?",
  "Do you have experience with system integration and user acceptance testing?",
  "Do you have experience monitoring transactions for a payments provider?",
  "Do you have experience automating functional and non-functional tests?",
]) {
  check(`a question that only shares word stems with a declaration stays with the operator: ${q}`, ask(q, YES_NO, "select", bank(), DANNY_DOMAINS).value, undefined);
}
check(
  "the question a declaration quotes verbatim is answered by it",
  ask("Do you have experience automating functional and non-functional tests?", YES_NO, "select", bank(), [
    { name: "test automation", terms: ["test automation", "do you have experience automating functional and non-functional tests?"], has: true, provenance: "" },
  ]).value,
  "Yes",
);

console.log("degree-completion questions that are not before-or-after stay with the operator");
// Reviewed on 26 September 2026: the completed-your-degree pattern routed every
// such wording to answerFromGraduationYear, which answers No unless the year
// asked is the graduation year itself. "2020 or later" with a 2025 graduation
// came back No: a false statement, sent unattended.
check(
  "\"in 2020 or later\" is not answered by matching the year 2020",
  ask("Have you completed your degree in 2020 or later?", YES_NO, "select", bank([["recent_graduate", "December 2025."]])).value,
  undefined,
);
check(
  "\"since 2022\" is not answered either",
  ask("Have you completed your bachelor's degree since 2022?", YES_NO, "select", bank([["recent_graduate", "December 2025."]])).value,
  undefined,
);
check(
  "an explicit year list still answers by membership",
  ask("Are you a recent university graduate? (2024, 2025 or graduating in 2026)", YES_NO, "select", bank([["recent_graduate", "December 2025."]])).value,
  "Yes",
);

console.log("\"What year did you graduate?\" (The Aquarium)");
const GRADUATED = bank([["recent_graduate", "December 2025."]]);
check("a text box gets the year alone", ask("What year did you graduate?", [], "text", GRADUATED).value, "2025");
check(
  "a list gets the option that is exactly that year",
  ask("What year did you graduate?", ["2022", "2023", "2024", "2025", "2026"], "select", GRADUATED).value,
  "2025",
);
check(
  "a list with no exact year stays with the operator, never a neighbour or a span",
  ask("What year did you graduate?", ["2023 or earlier", "2024", "2026 or later"], "select", GRADUATED).value,
  undefined,
);
check("\"year of graduation\" is the same question", ask("Year of graduation", [], "text", GRADUATED).value, "2025");
check(
  "a record with no year leaves it unanswered",
  ask("What year did you graduate?", [], "text", bank([["recent_graduate", "Recently."]])).value,
  undefined,
);

console.log("years as a software developer (Danny, 28 September 2026)");
const BANDS = ["No experience", "Less than 1 year", "1 year", "2 years", "3 years", "4 years", "5 years", "More than 5 years"];
const YEARS = bank([
  ["years_experience", "four years"],
  ["years_experience_professional", "about three months"],
  ["years_experience_software", "three years."],
]);
check(
  "a software role takes the three-year band",
  ask("How many years' experience do you have as a Software Engineer?", BANDS, "select", YEARS).value,
  "3 years",
);
check(
  "a developer role too",
  ask("How many years' experience do you have as a full stack developer?", BANDS, "select", YEARS).value,
  "3 years",
);
check(
  "a range holding three is taken when there is no exact band",
  ask("How many years' experience do you have as a Software Developer?", ["Less than 1 year", "1-2 years", "3-5 years", "More than 5 years"], "select", YEARS).value,
  "3-5 years",
);
check(
  "an open floor is never taken",
  ask("How many years' experience do you have as a Software Developer?", ["Less than 1 year", "1-2 years", "More than 2 years"], "select", YEARS).value,
  undefined,
);
check(
  "a non-software role keeps the under-a-year answer",
  ask("How many years' experience do you have as an Actuarial Analyst?", BANDS, "select", YEARS).value,
  "Less than 1 year",
);
check(
  "an engineer who is not a developer is not a software role",
  ask("How many years' experience do you have as a Civil Engineer?", BANDS, "select", YEARS).value,
  "Less than 1 year",
);

console.log("a declaration in a text box");
const TEXT_DOMAINS: DomainExposure[] = [
  { name: "ReactJS", terms: ["reactjs", "have you worked with reactjs?"], has: true, provenance: "" },
];
check(
  "an exposure question rendered as a text box gets the declaration's verdict",
  matchField({ question: "Have you worked with ReactJS?", field_id: "q", input_type: "text", required: true, options: [], answer_key: null }, bank([]), TEXT_DOMAINS).value,
  "Yes",
);
check(
  "an undeclared one in a text box stays open",
  matchField({ question: "Have you worked with Angular?", field_id: "q", input_type: "text", required: true, options: [], answer_key: null }, bank([]), TEXT_DOMAINS).value,
  undefined,
);

console.log("a Yes/No question naming an item from the recorded lists");
const LISTS = bank([
  ["programming_languages", "JavaScript, TypeScript, Python, C#, HTML, CSS, React."],
  ["databases", "PostgreSQL, MySQL."],
]);
check("Viable Solutions' TypeScript question is Yes", ask("Do you have experience using TypeScript?", YES_NO, "select", LISTS).value, "Yes");
check("in a text box too", ask("Do you have experience using TypeScript?", [], "text", LISTS).value, "Yes");
check("a database from the list", ask("Do you have experience with PostgreSQL?", YES_NO, "select", LISTS).value, "Yes");
check("ReactJS reaches React", ask("Have you worked with ReactJS?", YES_NO, "select", LISTS).value, "Yes");
check("C# is not answered by a question about C", ask("Do you have experience with C?", YES_NO, "select", bank([["programming_languages", "C#."]])).value, undefined);
check("Java is not JavaScript", ask("Do you have experience with Java?", YES_NO, "select", LISTS).value, undefined);
check("commercial use stays with the operator", ask("Do you have commercial experience using TypeScript?", YES_NO, "select", LISTS).value, undefined);
check("so does a duration", ask("Do you have 2+ years of experience using TypeScript?", YES_NO, "select", LISTS).value, undefined);
check("a language not on the list stays open", ask("Do you have experience using Go?", YES_NO, "select", LISTS).value, undefined);

console.log("recruiter wording for work rights and education (28 September 2026)");
const CITIZEN = bank([["work_rights", "Australian citizen (no sponsorship required)."]]);
const RECRUITSHOP = ["Citizen / Resident", "Visa - Full Work Rights with No Limitations", "Visa - Temporary / Student / Working Holiday", "Visa - Sponsorship Required", "Not eligible to live and work"];
check(
  "\"eligibility to live and work\" with \"Citizen / Resident\" is answered",
  ask("Please select your current eligibility to live and work in Australia.", RECRUITSHOP, "select", CITIZEN).value,
  "Citizen / Resident",
);
const EDUCATION = ["Completed High School (Year 12)", "Certificate IV", "Diploma", "Advanced Diploma", "Bachelor Degree", "Bachelor Degree (Honours)", "Masters Degree"];
check(
  "\"highest level of education\" takes the plain bachelor option",
  ask("What's your highest level of education?", EDUCATION, "select", bank([["qualification_computer_science", "Bachelor degree."]])).value,
  "Bachelor Degree",
);

console.log("driver's licence (29 September 2026)");
const LICENCE = bank([["drivers_licence", "yes — holds a current Australian driver's licence"]]);
check("a plain Yes/No licence question is Yes", ask("Do you have a current Australian driver's licence?", YES_NO, "select", LICENCE).value, "Yes");
check(
  "full versus provisional is left to the operator",
  ask("Do you have a current Australian driver's licence?", ["Yes, full licence", "Yes, provisional (P1/P2)", "No"], "select", LICENCE).value,
  undefined,
);

console.log("eligibility criteria that are not about work rights");
check(
  "\"all eligibility criteria, e.g. able to work full-time\" is not a work-rights question",
  ask("Do you meet all eligibility criteria, e.g. able to work full-time in the office?", YES_NO, "select", bank([["work_rights", "Australian citizen (no sponsorship required)."]])).value,
  undefined,
);

console.log("answers Danny gave on 29 September 2026");
const DANNY = bank([
  ["location", "Ashfield, NSW 2131, Australia"],
  ["onsite_work", "Yes."],
  ["commute", "Yes."],
  ["travel", "Yes."],
  ["weekly_hours", "Up to 50 hours a week."],
  ["english_proficiency", "Native."],
  ["security_clearance", "No."],
  ["masters_degree", "No."],
  ["reason_for_leaving", "Harbourline Tax was struggling due to the recent Federal Budget changes."],
  ["relocation", "Sydney only."],
]);
check("AAR's on-site question is Yes", ask("This is an on-site role - are you comfortable with this?", YES_NO, "select", DANNY).value, "Yes");
check(
  "the Marsden Park commute is Yes",
  ask("Please note this is a showroom-based (onsite) role, are you able to commute to Marsden Park?", YES_NO, "select", DANNY).value,
  "Yes",
);
check("a commute to Newcastle stays open", ask("Are you able to commute to our Newcastle office daily?", YES_NO, "select", DANNY).value, undefined);
check("a commute to Newcastle stays open in a text box too", ask("Are you able to commute to our Newcastle office daily?", [], "text", DANNY).value, undefined);
check("willing to travel is Yes", ask("Are you willing to travel for work when required?", YES_NO, "select", DANNY).value, "Yes");
check("Sydney-based is Yes", ask("Are you based in Sydney?", YES_NO, "select", DANNY).value, "Yes");
check("38 hours a week is within fifty", ask("Are you available to work 38 hours per week?", YES_NO, "select", DANNY).value, "Yes");
check("60 hours a week is over fifty", ask("Are you able to work 60 hours per week?", YES_NO, "select", DANNY).value, "No");
check(
  "a banded hours question takes the band holding fifty",
  ask("How many hours per week are you available to work?", ["Less than 20", "20-30", "30-38", "38+"], "select", DANNY).value,
  "38+",
);
check(
  "discrete hour options take the largest within fifty",
  ask("How many hours per week can you work?", ["20", "30", "38", "60"], "select", DANNY).value,
  "38",
);
check("a text hours question types the record", ask("How many hours a week can you work?", [], "text", DANNY).value, "Up to 50 hours a week.");
check(
  "an English scale takes Native",
  ask("What is your level of English proficiency?", ["Basic", "Conversational", "Fluent", "Native or bilingual"], "select", DANNY).value,
  "Native or bilingual",
);
check("\"Is English your second language?\" is No", ask("Is English your second language?", YES_NO, "select", DANNY).value, "No");
check("\"Are you fluent in English?\" is Yes", ask("Are you fluent in English?", YES_NO, "select", DANNY).value, "Yes");
check("holding a security clearance is No", ask("Do you currently hold an Australian Government security clearance?", YES_NO, "select", DANNY).value, "No");
check(
  "a clearance level list takes None",
  ask("What level of security clearance do you hold?", ["None", "Baseline", "NV1", "NV2"], "select", DANNY).value,
  "None",
);
check(
  "whether he could obtain a clearance stays open",
  ask("Are you able to obtain and maintain a Baseline security clearance?", YES_NO, "select", DANNY).value,
  undefined,
);
check("a Master's degree is No", ask("Do you have a Master's degree?", YES_NO, "select", DANNY).value, "No");
check(
  "\"Master's degree or equivalent experience\" stays open",
  ask("Do you hold a Master's degree or equivalent experience?", YES_NO, "select", DANNY).value,
  undefined,
);
check(
  "a reason for leaving is typed verbatim",
  ask("What was your reason for leaving your last role?", [], "textarea", DANNY).value,
  "Harbourline Tax was struggling due to the recent Federal Budget changes.",
);
check(
  "a Working With Children clearance is not a security clearance",
  ask("Do you hold a Working With Children clearance?", YES_NO, "select", DANNY).answer_key,
  "wwcc",
);

console.log("an acronym in a declaration's name (1 October 2026)");
const POS: DomainExposure[] = [{ name: "POS systems", terms: ["pos systems", "pos"], has: true, provenance: "" }];
check(
  "\"point of sale (POS) software\" reaches the POS declaration",
  ask("Do you have experience using point of sale (POS) software?", YES_NO, "select", bank(), POS).value,
  "Yes",
);
check(
  "\"position\" does not reach it",
  ask("Do you have experience in a similar position?", YES_NO, "select", bank(), POS).value,
  undefined,
);

console.log("citizenship and current study (1 October 2026)");
const GRAD = bank([
  ["work_rights", "Australian citizen (no sponsorship required)."],
  ["recent_graduate", "December 2025. UNSW, Bachelor of Science (Computer Science)"],
]);
check("\"Are you an Aus/NZ citizen or perm resident?\" is Yes", ask("Are you an Aus/NZ citizen or perm resident?", YES_NO, "select", GRAD).value, "Yes");
// Omni Recruit, 5 October 2026: refused as "no rule covers this question" on two
// warehouse roles scored 80.
check(
  "\"Do you currently have a valid Australian work visa or are an Australian Citizen?\" is Yes",
  ask("Do you currently have a valid Australian work visa or are an Australian Citizen?", YES_NO, "select", GRAD).value,
  "Yes",
);
check(
  "sponsorship asked beside citizenship is still answered No",
  ask("Will you now or in the future require visa sponsorship to work in Australia?", YES_NO, "select", GRAD).value,
  "No",
);
check(
  "\"Are you currently studying HR...?\" is No for a graduate",
  ask("Are you currently studying HR, Business, or a related discipline? (Please note what you are studying)", YES_NO, "select", GRAD).value,
  "No",
);
check(
  "the same question as a text box gets \"No\", never the graduation date",
  ask("Are you currently studying HR, Business, or a related discipline? (Please note what you are studying)", [], "textarea", GRAD).value,
  "No",
);
check(
  "before graduating it stays open",
  ask("Are you currently enrolled at university?", YES_NO, "select", bank([["recent_graduate", "December 2099."]])).value,
  undefined,
);

console.log("an ATS field name used as the label (1 October 2026)");
check("CandidateAddressCountry reaches the country key", ask("CandidateAddressCountry", [], "text").answer_key, "country");

console.log("labels refused on 1-2 October 2026");
check("\"Country * :\" reaches the country key", ask("Country * :", [], "text").answer_key, "country");
check("\"Citizenship/Work Status:\" reaches work rights", ask("Citizenship/Work Status:", [], "text").answer_key, "work_rights");
check("\"Desired Total Salary Package:\" is the salary question", ask("Desired Total Salary Package:", [], "text").answer_key, "salary_expectation");
check("\"CandidateDesiredSalary\" is the salary question", ask("CandidateDesiredSalary", [], "text").answer_key, "salary_expectation");

console.log("questions that stopped reviewed roles on 12-13 October 2026");
const RECORD: [ApplyAnswerKey, string][] = [
  ["recent_graduate", "December 2025. UNSW, Bachelor of Science (Computer Science) and Bachelor of Actuarial Studies."],
  ["work_rights", "Australian citizen (no sponsorship required)."],
];
const HAMPSHIRE = "Have you completed, or will you complete, a bachelor’s degree or higher by January 2027?";
check("a degree finished before the date asked is Yes", ask(HAMPSHIRE, YES_NO, "select", bank(RECORD)).value, "Yes");
check("and reaches the graduation key", ask(HAMPSHIRE, YES_NO, "select", bank(RECORD)).answer_key, "recent_graduate");
check(
  "a graduation after the date asked stays with the person",
  ask(HAMPSHIRE, YES_NO, "select", bank([["recent_graduate", "December 2027."]])).value,
  undefined,
);
check(
  "a date that cannot be read stays with the person",
  ask(HAMPSHIRE, YES_NO, "select", bank([["recent_graduate", "Soon."]])).value,
  undefined,
);
const HOUSING = "If you are not an Australia citizen or permanent resident, enter your visa class";
check("a citizen asked for a visa class enters the recorded status", ask(HOUSING, [], "text", bank(RECORD)).value, "Australian citizen (no sponsorship required).");
check("as a select, the not-applicable option", ask(HOUSING, ["Not applicable", "Subclass 485", "Subclass 500"], "select", bank(RECORD)).value, "Not applicable");
check(
  "somebody who records a visa is not answered from it",
  ask(HOUSING, [], "text", bank([["work_rights", "Temporary Graduate visa (subclass 485)."]])).value,
  undefined,
);

const MORE: [ApplyAnswerKey, string][] = [
  ["salutation", "Mr"],
  ["data_platforms", "AWS (EC2, Lambda, S3), Supabase and PostgreSQL; Python, SQL, R, TypeScript and JavaScript."],
];
check("an ATS salutation field takes the recorded salutation", ask("CandidateSalutation", ["Mr", "Ms", "Mrs", "Dr"], "select", bank(MORE)).value, "Mr");
check("a job title field is not a salutation", ask("Current job title", [], "text", bank(MORE)).answer_key === "salutation" ? "salutation" : "other", "other");
check(
  "the cloud platforms question takes the recorded line",
  ask("What cloud-based data platforms and programming languages are you experienced in?", [], "textarea", bank(MORE)).value,
  "AWS (EC2, Lambda, S3), Supabase and PostgreSQL; Python, SQL, R, TypeScript and JavaScript.",
);
check(
  "with nothing recorded it stays with the person",
  ask("What cloud-based data platforms and programming languages are you experienced in?", [], "textarea", bank([])).value,
  undefined,
);

console.log("questions recorded as an option label (14 to 16 October 2026)");
check("a salutation option with a full stop is the recorded salutation", ask("CandidateSalutation", ["Mr.", "Mrs.", "Ms.", "Dr."], "select", bank(MORE)).value, "Mr.");
const OFFICE_DOMAINS: DomainExposure[] = [
  { name: "Microsoft Office", terms: ["microsoft office", "microsoft 365", "office 365", "word", "powerpoint", "outlook", "teams"], has: true, provenance: "" },
  { name: "Microsoft Excel", terms: ["microsoft excel", "spreadsheets"], has: true, provenance: "" },
];
const OFFICE_LIST = ["Word", "Excel", "PowerPoint", "Outlook", "Access", "Visio", "None of these"];
check(
  "an Office tick-list read as \"Word\" ticks the declared products",
  ask("Word", OFFICE_LIST, "multiselect", bank([]), OFFICE_DOMAINS).value,
  ["Word", "Excel", "PowerPoint", "Outlook"].join(MULTI_SEPARATOR),
);
check(
  "and the same list under its real question",
  ask("Which of the following Microsoft Office products are you experienced with?", OFFICE_LIST, "multiselect", bank([]), OFFICE_DOMAINS).value,
  ["Word", "Excel", "PowerPoint", "Outlook"].join(MULTI_SEPARATOR),
);
check(
  "a product spelled with Microsoft is the same product",
  ask("Word", ["Microsoft Word", "Microsoft Excel", "Microsoft Access", "Microsoft Project"], "multiselect", bank([]), OFFICE_DOMAINS).value,
  ["Microsoft Word", "Microsoft Excel"].join(MULTI_SEPARATOR),
);
check("with nothing declared nothing is ticked, and None is not chosen", ask("Word", OFFICE_LIST, "multiselect", bank([]), []).value, undefined);
check(
  "a certification question over the same list stays with the person",
  ask("Which of the following Microsoft Office products are you certified in?", OFFICE_LIST, "multiselect", bank([]), OFFICE_DOMAINS).value,
  undefined,
);
check(
  "so does a languages list asking for commercial use",
  ask("Which of the following programming languages have you used commercially?", LANGUAGES, "multiselect").value,
  undefined,
);
check(
  "a citizen's yes is never an option that says not",
  ask("Are you an Australian citizen or permanent resident?", ["I am not an Australian citizen or permanent resident", "I am an Australian citizen or permanent resident"], "select", bank(RECORD)).value,
  "I am an Australian citizen or permanent resident",
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
