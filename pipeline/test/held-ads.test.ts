// Ads the autopilot holds rather than sends, and forms it skips, added 16
// October 2026 from the applications that were unwinnable on the ad's own
// terms (a private report, 3.4 item 7 and W4).
//
// Every positive below is quoted from a live ad on the Pi, and every negative
// from the live ads the first version of a pattern wrongly caught.

import { assertRoleYearsMet, checkPlanHonesty } from "../src/apply/honesty.js";
import type { ApplyPlan, PlannedField } from "../src/apply/types.js";
import { applicationInstructions } from "../src/screening.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

console.log("held: the ad asks for something a form fill cannot send");
const HELD: Array<[string, string]> = [
  [
    "Blackbook AI Associate Program 2027 (a video link in the letter)",
    "How to apply: introduce yourself on video\n\nWe review applications as they arrive, so apply early. To be considered, your cover letter must include a link to a short video introduction.\n\nRecord a 60–90 second video: Introduce yourself and tell us why you want to join Blackbook AI.",
  ],
  [
    "Tasman Asset Finance Studio, Junior Asset Finance Broker (a Loom video)",
    "How to apply\n\nApply with your CV, then email a short Loom video to ••••@tafs.com.au. In the video, introduce yourself and tell me what makes you a good fit for this role.\n\nApplications without a Loom video will not be considered.",
  ],
  [
    "StoneX, Internship with Potential Graduate Opportunities (its own careers site)",
    "Choose the opportunity that best aligns with your interests and career goals, then apply through the relevant job posting in StoneX Careers site and search the following jobs in Sydney:\n\nhttps://www.stonex.com/en/about/careers/",
  ],
  ["Australian Commission on Safety and Quality", "PLEASE NOTE: To apply for this role, please apply through the Commission's website, not through SEEK."],
  ["HelloTech", "Apply through our website rather than the SEEK Apply button:"],
  ["Energy and Water Ombudsman NSW", "To apply, please visit the recruitment portal on our Careers page."],
];
for (const [name, body] of HELD) {
  const got = applicationInstructions(body);
  check(name, got !== null && body.replace(/\s+/g, " ").includes(got.replace(/\s+/g, " ")), String(got));
}

console.log("not held: video, websites and 'must include' that ask nothing of the applicant now");
const NOT_HELD: Array<[string, string]> = [
  ["the employer's own video interview", "At the conclusion of the advertising period all submitted applications will be sent a video interview link to record responses to two targeted questions."],
  ["video screening in the process", "Please note, as part of our recruitment process candidates may be required to complete video screening and online assessments."],
  ["video as the job", "Develop graphics and basic video content for digital channels."],
  ["video as a benefit", "Put your wellbeing first with free access to counselling and support services, 24/7 — in-person, by phone, SMS, or video."],
  ["a culture video", "Click on the video below to learn more."],
  ["a resume and a letter are what every application has", "Applications must include a cover letter and resume."],
  ["a letter outlining motivation is what a tailored letter does", "Your application must include a copy of your resume AND a cover letter outlining your motivation to apply and your suitability for the role."],
  ["SEEK offered as well", "Apply via Seek or the Solentive website at https://www.solentive.com/careers."],
  ["the employer's own staff", "If you are currently a MinterEllison employee, please apply through the internal careers page."],
  ["somewhere to read more", "Apply now or visit our careers site to find out more."],
  ["a choice of channels", "Applications Open: Apply via the SG Fleet website, GradConnect, or your university careers portal."],
];
for (const [name, body] of NOT_HELD) {
  const got = applicationInstructions(body);
  check(name, got === null, String(got));
}

console.log("a form whose role-years question the record answers under one year");
function field(question: string, value: string): PlannedField {
  return { question, input_type: "select", required: true, answer_key: null, value };
}
function plan(fields: PlannedField[]): ApplyPlan {
  const resume: PlannedField = { question: "Resume", input_type: "attachment", required: true, answer_key: null };
  return {
    job_id: "x",
    slug: "danny",
    form_url: "https://www.seek.com.au/job/1/apply",
    source: "seek-dom",
    fields: [resume, ...fields],
    unresolved: [],
    generated_at: "2026-10-16T00:00:00.000Z",
  };
}
const asRole = plan([field("How many years' experience do you have as a Data Analyst?", "Less than 1 year")]);
const inRole = plan([field("How many years' experience do you have in a Customer Service Role?", "Less than 1 year")]);
const inIndustry = plan([field("How many years' experience do you have in the financial services industry?", "No experience")]);
const software = plan([field("How many years' experience do you have as a software engineer?", "3 years")]);
const tool = plan([field("How many years of experience do you have using Microsoft Excel, Power BI and SQL?", "Less than 1 year")]);
check("as a role, under one year", assertRoleYearsMet(asRole).length === 1 && assertRoleYearsMet(asRole)[0].code === "role_years_under_one");
check("in a kind of role", assertRoleYearsMet(inRole).length === 1);
check("in an industry", assertRoleYearsMet(inIndustry).length === 1);
check("an answer of a year or more is not caught", assertRoleYearsMet(software).length === 0);
check("years of a tool are not years in a role", assertRoleYearsMet(tool).length === 0);
const options = { recordedCommercialYears: 0, maxYearsGateBeyondRecord: 0 };
check("off unless the policy turns it on", checkPlanHonesty(asRole, "", options).length === 0);
check("on, it refuses on the form read", checkPlanHonesty(asRole, "", { ...options, skipRoleYearsUnderOne: true }).some((r) => r.code === "role_years_under_one"));
check("and the answer is left as it was", asRole.fields[1].value === "Less than 1 year");

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
