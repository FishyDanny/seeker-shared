/**
 * Questions Danny chose on 4 November 2026 to have the autopilot answer from his
 * record (answerChosenForForms in match.ts).
 *
 * Each was held back on a live SEEK form that week: Hollard's convictions and
 * bankruptcy declaration, MoneyMe's gender and Aboriginal or Torres Strait
 * Islander questions, Pet Circle's adjustments and based-in-Australia questions,
 * Recruitment Hive's privacy policy, Geyer Valmont's medical conditions, Total
 * Computer Technology's Covid-19 status, The Recruitment Alternative's medical
 * check, and the experience questions of All IT Services, HI-TEC Oil Traders,
 * Allied Express and Good Living Global.
 *
 * What stays held matters as much: a question bundling a second held-back
 * request, self-identification he did not choose, terms and conditions,
 * declarations of truth, disciplinary findings, drug testing, a question about
 * a check certificate, and every one of these when USER.md has no line for it.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveAnswerBank } from "../src/apply/answers.js";
import { matchField } from "../src/apply/match.js";
import type { ApplyAnswer, ApplyAnswerKey, DomainExposure, PlannedField } from "../src/apply/types.js";

const CHOSEN_LINES = [
  "- Gender, for forms: **Man (Cisgender).** Supplied by Sam Example on 4 November 2026.",
  "- Aboriginal or Torres Strait Islander, for forms: **No.** Supplied by Sam Example on 4 November 2026.",
  "- Recruitment adjustments, for forms: **None needed.** Supplied by Sam Example on 4 November 2026.",
  "- Criminal history, for forms: **No convictions and no proceedings pending.** Supplied by Sam Example on 4 November 2026.",
  "- Bankruptcy, for forms: **No.** Supplied by Sam Example on 4 November 2026.",
  "- Privacy-policy consent, for forms: **Agree.** Supplied by Sam Example on 4 November 2026.",
  "- Covid-19 vaccination, for forms: **Fully vaccinated.** Supplied by Sam Example on 4 November 2026.",
  "- Pre-employment medical check, for forms: **Willing.** Supplied by Sam Example on 4 November 2026.",
  "- Medical conditions affecting a job's inherent requirements, for forms: **None.** Supplied by Sam Example on 4 November 2026.",
  "- Hybrid work: **Yes.** Comfortable with hybrid, fully in person and fully remote. Supplied by Sam Example on 4 November 2026.",
  "- On-site work: **Yes.** Comfortable working fully in person. Supplied by Sam Example on 4 November 2026.",
  "- Domain exposure — data entry: **Yes.** Supplied by Sam Example on 4 November 2026.",
  "- Domain exposure — office coordination: **No.** Supplied by Sam Example on 4 November 2026.",
  "- Domain exposure — ERP software: **No.** Supplied by Sam Example on 4 November 2026.",
  "- Domain exposure — call centre: **No.** Also covers contact centre. Supplied by Sam Example on 4 November 2026.",
];

function profile(extra: string[]): string {
  return [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Sam Example",
    "- Country: Australia",
    "- Location: Ashfield, NSW 2131, Australia",
    "- Work rights: Australian citizen (no sponsorship required).",
    ...extra,
    "",
  ].join("\n");
}

interface Bank {
  bank: Map<ApplyAnswerKey, ApplyAnswer>;
  domains: DomainExposure[];
}

async function bankFrom(markdown: string): Promise<Bank> {
  const dir = await mkdtemp(join(tmpdir(), "seeker-chosen-"));
  const userFile = join(dir, "USER.md");
  await writeFile(userFile, markdown, "utf8");
  const derived = await deriveAnswerBank("danny", userFile);
  return { bank: new Map(derived.answers.map((a) => [a.key, a])), domains: derived.domains };
}

const withLines = await bankFrom(profile(CHOSEN_LINES));
const withoutLines = await bankFrom(profile([]));

function ask(b: Bank, question: string, options: string[] = [], inputType = options.length > 0 ? "select" : "textarea"): PlannedField {
  return matchField(
    { question, field_id: "questionnaire.test", input_type: inputType, required: false, options, answer_key: null },
    b.bank,
    b.domains,
  );
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const YES_NO = ["Yes", "No"];
const HOLLARD =
  "Hollard conducts police and bankruptcy checks on all new employees. Do you have any past convictions or current proceedings pending which may lead to a conviction/bankruptcy? If yes, please provide details.";

console.log("the lines are read");
check("gender", withLines.bank.get("gender_for_forms")?.value, "Man (Cisgender)");
check("criminal history", withLines.bank.get("criminal_history_for_forms")?.value, "No convictions and no proceedings pending");
check("privacy consent", withLines.bank.get("privacy_consent_for_forms")?.value, "Agree");

console.log("gender");
check("the one male option", ask(withLines, "Gender", ["Male", "Female", "Non-binary", "Prefer not to say"]).value, "Male");
check(
  "the cisgender one when the form separates them",
  ask(withLines, "What is your gender?", ["Man (Cisgender)", "Man (Transgender)", "Woman (Cisgender)", "Woman (Transgender)", "Non-binary", "Prefer not to say"]).value,
  "Man (Cisgender)",
);
check("female is not male", ask(withLines, "Gender", ["Female", "Prefer not to say"]).value, undefined);
check("a text box takes Male", ask(withLines, "Gender").value, "Male");
check("bundled with date of birth stays held", ask(withLines, "Gender and date of birth").blocked_by, "operator_only");
check(
  "a gender-identity question stays held",
  ask(withLines, "Is your gender identity the same as the sex you were assigned at birth?", YES_NO).blocked_by,
  "operator_only",
);
check("without the line it stays held", ask(withoutLines, "Gender", ["Male", "Female"]).blocked_by, "operator_only");

console.log("Aboriginal or Torres Strait Islander");
check("No", ask(withLines, "Do you identify as Aboriginal and/or Torres Strait Islander?", YES_NO).value, "No");
check(
  "None of the above on a tick-list",
  ask(
    withLines,
    "Do you identify as an Australian Aboriginal or Torres Strait Islander?",
    ["I identify as an Australian Aboriginal", "I Identify as a Torres Strait Islander", "None of the above", "I prefer not to say"],
    "multiselect",
  ).value,
  "None of the above",
);
check("never prefer not to say", ask(withLines, "Are you Aboriginal or Torres Strait Islander?", ["Yes", "Prefer not to say"]).value, undefined);
check("without the line it stays held", ask(withoutLines, "Do you identify as Aboriginal and/or Torres Strait Islander?", YES_NO).blocked_by, "operator_only");

console.log("self-identification he did not choose stays held");
check("disability", ask(withLines, "Do you identify as a person with disability?", YES_NO).blocked_by, "operator_only");
check("ethnicity", ask(withLines, "Which ethnic group do you identify with?", ["Asian", "European", "Other"]).blocked_by, "operator_only");
check("sexual orientation", ask(withLines, "What is your sexual orientation?", ["Heterosexual", "Gay", "Bisexual"]).blocked_by, "operator_only");

console.log("adjustments");
check(
  "Pet Circle's question is No",
  ask(withLines, "Do you have any accessibility requirements or adjustments you’d like us to be aware of to support you through the recruitment process?", YES_NO).value,
  "No",
);
check("a text box takes None", ask(withLines, "Please tell us what type of adjustments would assist you?").value, "None");
check(
  "an adjustment tied to disability stays held",
  ask(withLines, "Do you have a disability that requires adjustments to the recruitment process?", YES_NO).blocked_by,
  "operator_only",
);
check(
  "without the line it stays held",
  ask(withoutLines, "Do you require any adjustments during the recruitment process?", YES_NO).blocked_by,
  "operator_only",
);

console.log("criminal history and bankruptcy");
check("Hollard's question in a text box is No", ask(withLines, HOLLARD).value, "No");
check("Hollard's question as Yes/No is No", ask(withLines, HOLLARD, YES_NO).value, "No");
check("convicted is No", ask(withLines, "Have you ever been convicted of a criminal offence?", YES_NO).value, "No");
check("bankrupt is No", ask(withLines, "Have you ever been declared bankrupt?", YES_NO).value, "No");
check(
  "a criminal record check certificate is not a record",
  ask(withLines, "Do you have a current criminal record check dated within the last six months?", YES_NO).value,
  undefined,
);
check("consent to a check stays held", ask(withLines, "Do you consent to a criminal record check?", YES_NO).blocked_by, "operator_only");
check(
  "disciplinary findings stay held",
  ask(withLines, "Have you ever been convicted of an offence or been the subject of disciplinary action?", YES_NO).blocked_by,
  "operator_only",
);
check(
  "bundled with an agreement stays held",
  ask(withLines, "I declare that I have no criminal convictions.", ["I agree"], "multiselect").blocked_by,
  "operator_only",
);
check(
  "bankruptcy without its line stays held",
  ask(
    await bankFrom(profile(CHOSEN_LINES.filter((l) => !l.startsWith("- Bankruptcy")))),
    HOLLARD,
    YES_NO,
  ).blocked_by,
  "operator_only",
);
check("without the lines it stays held", ask(withoutLines, "Have you ever been convicted of a criminal offence?", YES_NO).blocked_by, "operator_only");

console.log("privacy notice");
check("Recruitment Hive's question is Yes", ask(withLines, "Do you agree to the privacy policy of Recruitment Hive? Click here to view", YES_NO).value, "Yes");
check("a tick box takes I agree", ask(withLines, "I have read and agree to the Privacy Policy", ["I agree"], "multiselect").value, "I agree");
check(
  "terms and conditions stay held",
  ask(withLines, "I agree to the terms and conditions and the privacy policy", ["I agree"], "multiselect").blocked_by,
  "operator_only",
);
check(
  "marketing stays held",
  ask(withLines, "Do you agree to the privacy policy and to receive marketing emails?", YES_NO).blocked_by,
  "operator_only",
);
check(
  "a declaration of truth stays held",
  ask(withLines, "I certify that my application is true and correct and I agree to the privacy statement", ["I agree"], "multiselect").blocked_by,
  "operator_only",
);
check("a text box is never signed", ask(withLines, "Type your name to agree to the privacy policy").blocked_by, "operator_only");
check("without the line it stays held", ask(withoutLines, "Do you agree to the privacy policy of Recruitment Hive?", YES_NO).blocked_by, "operator_only");

console.log("Covid-19, medical, location");
const COVID = "Which of the following statements best describes your Covid-19 vaccination status?";
check("fully vaccinated", ask(withLines, COVID, ["Fully vaccinated", "Partially vaccinated", "Not vaccinated", "Prefer not to say"]).value, "Fully vaccinated");
check("not the boosted option", ask(withLines, COVID, ["Fully vaccinated", "Fully vaccinated and boosted", "Not vaccinated"]).value, "Fully vaccinated");
check("Yes to fully vaccinated", ask(withLines, "Are you fully vaccinated against COVID-19?", YES_NO).value, "Yes");
check("without the line it is not answered", ask(withoutLines, COVID, ["Fully vaccinated", "Not vaccinated"]).value, undefined);
check("willing to do a medical check", ask(withLines, "Are you willing to undergo a pre-employment medical check?", YES_NO).value, "Yes");
check(
  "drug and alcohol testing is not answered",
  ask(withLines, "Are you willing to undergo a pre-employment medical and drug and alcohol test?", YES_NO).value,
  undefined,
);
check(
  "no condition affecting the job",
  ask(
    withLines,
    "Do you have any medical conditions or pre-existing injuries that could prevent you from performing the inherent requirements of the job you are applying for?",
    YES_NO,
  ).value,
  "No",
);
check("based in Australia", ask(withLines, "Are you currently based in Australia?", YES_NO).value, "Yes");
check("based in Australia without the lines too", ask(withoutLines, "Are you currently based in Australia?", YES_NO).value, "Yes");
check("a tax-residency question is not location", ask(withLines, "Are you an Australian resident for tax purposes?", YES_NO).answer_key === "country", false);

console.log("the security review of 4 November: questions that would turn the answer false");
check("a clean criminal record is not answered No", ask(withLines, "Do you have a clean criminal record?", YES_NO).value, undefined);
check("free of convictions is not answered No", ask(withLines, "Are you free of any criminal convictions?", YES_NO).value, undefined);
check("never been convicted is not answered No", ask(withLines, "Have you never been convicted of an offence?", YES_NO).value, undefined);
check("two questions in one label stay held", ask(withLines, "Have you ever been convicted of an offence? Do you consent to a police check?", YES_NO).value, undefined);
check("a sex offence is not a gender question", ask(withLines, "Have you ever been charged with a sex offence?").value, undefined);
check("a sex offence as Yes/No is not answered either", ask(withLines, "Have you ever been charged with a sex offence?", YES_NO).value, undefined);
check("a sex discrimination question is not gender", ask(withLines, "Have you experienced sex discrimination at work?").value, undefined);
check(
  "working with Aboriginal communities is not his identity",
  ask(withLines, "Do you have experience working with Aboriginal and Torres Strait Islander communities?", YES_NO).value,
  undefined,
);
check("an Indigenous question is never typed into a text box", ask(withLines, "Do you identify as Aboriginal or Torres Strait Islander?").value, undefined);
check("Indigenous status as a list is No", ask(withLines, "Aboriginal or Torres Strait Islander status", ["Aboriginal", "Torres Strait Islander", "Both", "Neither"]).value, "Neither");
check(
  "a privacy agreement that shares data stays held",
  ask(withLines, "Do you agree to the privacy policy and to us sharing your information with third parties?", YES_NO).value,
  undefined,
);
check(
  "a privacy agreement with a credit check stays held",
  ask(withLines, "Do you consent to the privacy collection notice and a credit check?", YES_NO).value,
  undefined,
);
check(
  "a privacy agreement about retaining details stays held",
  ask(withLines, "I agree to the privacy policy and for my details to be retained for future roles", ["I agree"], "multiselect").value,
  undefined,
);
check(
  "Covid-19 and influenza is not answered Yes",
  ask(withLines, "Are you fully vaccinated against COVID-19 and influenza?", YES_NO).value,
  undefined,
);
check("a booster question is not answered", ask(withLines, "Have you received a COVID-19 booster vaccination?", YES_NO).value, undefined);
check("up to date is not answered", ask(withLines, "Are your COVID-19 vaccinations up to date?", YES_NO).value, undefined);
check("vaccinated against Covid-19 is Yes", ask(withLines, "Are you vaccinated against COVID-19?", YES_NO).value, "Yes");
check(
  "free of medical conditions is not answered No",
  ask(withLines, "Are you free of any medical conditions that could prevent you from performing the inherent requirements of the role?", YES_NO).value,
  undefined,
);
check(
  "an unable-to-perform question is not answered",
  ask(withLines, "Is there any medical condition that would make you unable to perform the inherent requirements of the role?", YES_NO).value,
  undefined,
);
check("not based in Australia is not answered", ask(withLines, "Are you currently not based in Australia?", YES_NO).value, undefined);

console.log("the second review: joined clauses and the privacy slot");
check(
  "a conviction question joined to another stays held",
  ask(withLines, "Have you ever been convicted of an offence and do you hold a current driver's licence?", YES_NO).value,
  undefined,
);
check(
  "a medical question joined to another stays held",
  ask(withLines, "Do you have any medical conditions that may affect the inherent requirements, and are you able to lift 20kg?", YES_NO).value,
  undefined,
);
check(
  "a medical check joined to another stays held",
  ask(withLines, "Are you willing to undergo a pre-employment medical check and do you hold a forklift licence?", YES_NO).value,
  undefined,
);
check(
  "the code of conduct is not a privacy notice",
  ask(withLines, "Do you agree to the code of conduct and privacy policy?", YES_NO).value,
  undefined,
);
check(
  "a privacy notice of two companies is not agreed",
  ask(withLines, "Do you agree to the privacy policy of Acme and its partners?", YES_NO).value,
  undefined,
);
check("Hollard's question still answers No", ask(withLines, HOLLARD, YES_NO).value, "No");

console.log("the third review: bare-verb joins fail closed");
check(
  "convicted and hold a licence stays held",
  ask(withLines, "Have you ever been convicted of an offence and hold a current driver's licence?", YES_NO).value,
  undefined,
);
check(
  "convictions and need a sponsor stays held",
  ask(withLines, "Do you have any criminal convictions and need visa sponsorship?", YES_NO).value,
  undefined,
);
check(
  "a medical condition and require adjustments stays held",
  ask(
    withLines,
    "Do you have any medical conditions that could prevent you from performing the inherent requirements of the role and require adjustments?",
    YES_NO,
  ).value,
  undefined,
);
check(
  "a medical check and drive a forklift stays held",
  ask(withLines, "Are you willing to undergo a pre-employment medical check and drive a forklift?", YES_NO).value,
  undefined,
);
check("based in Australia and hold a licence stays held", ask(withLines, "Are you currently based in Australia and hold a licence?", YES_NO).value, undefined);
check(
  "an Indigenous question with a tail stays held",
  ask(withLines, "Do you identify as Aboriginal or Torres Strait Islander and want to join our network?", YES_NO).value,
  undefined,
);
check("convicted within five years is No", ask(withLines, "Have you been convicted of a criminal offence within the last five years?", YES_NO).value, "No");
check("an undischarged bankrupt is No", ask(withLines, "Are you an undischarged bankrupt?", YES_NO).value, "No");

console.log("work arrangement");
check(
  "Pet Circle's hybrid question is Yes",
  ask(withLines, "Are you comfortable working in a hybrid environment (mix of office and remote)?", YES_NO).value,
  "Yes",
);
check("on-site five days is Yes", ask(withLines, "Are you comfortable working on-site five days a week?", YES_NO).value, "Yes");
check("without the line hybrid is not answered", ask(withoutLines, "Are you comfortable working in a hybrid environment?", YES_NO).value, undefined);

console.log("experience he declared");
check("data entry is Yes", ask(withLines, "Do you have data entry experience?", YES_NO).value, "Yes");
check("office coordination is No", ask(withLines, "Do you have Office Coordination experience?", YES_NO).value, "No");
check("ERP software is No", ask(withLines, "Do you have experience using ERP Software?", YES_NO).value, "No");
check("a call centre is No", ask(withLines, "Have you worked in a call centre before?", YES_NO).value, "No");

console.log(failures === 0 ? "\nall passed" : `\n${failures} failed`);
if (failures > 0) process.exit(1);
