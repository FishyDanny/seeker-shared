// Which kind of reader an ad has, by the function the role performs before the
// industry it sits in. See src/role-families.ts.

import { classifyRole, FAMILIES, RECRUITER_GUIDANCE, recruiterPosted, roleGuidance } from "../src/role-families.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

console.log("families by title");
const cases: [string, string | null][] = [
  ["Actuarial Analyst", "insurance"],
  ["Graduate Actuary", "insurance"],
  ["Claims Officer", "insurance"],
  ["Financial Analyst", "finance"],
  ["Investment Analyst - Graduate", "finance"],
  ["Credit Risk Analyst", "finance"],
  ["Data Analyst", "data"],
  ["Machine Learning Engineer", "data"],
  ["Data Engineer", "data"],
  ["Software Engineer", "software"],
  ["Full Stack Developer", "software"],
  ["Software Engineer, Claims Platform", "software"],
  ["Customer Service Officer", "client"],
  ["Warehouse Operations Coordinator", "operations"],
  ["Chef de Partie", null],
  // Hospitality and floor work joined operations on 28 October 2026.
  ["Barista", "operations"],
  ["Kitchen Hand", "operations"],
  ["Casual Cashier", "operations"],
  ["Forklift Driver", "operations"],
  ["Crew Member - McDonald's Parramatta", "operations"],
  ["Food & Beverage Attendant", "operations"],
  ["Field Forklift Mechanic/Service Technician", null],
  // Misfires found by running the first version over 1,288 ads on a marketing
  // profile and 4,675 danny ads: generic words claimed readers they do not have.
  ["Marketing & Brand Coordinator", null],
  ["Brand Development Manager", null],
  ["Product Developer", null],
  ["Marketing Operations Manager", null],
  ["AI Photography Creative Director", null],
  ["Data Centre Technician", null],
  ["Data Entry Clerk", "operations"],
  // Office administration joined operations on 4 November 2026, when Danny let
  // the autopilot send them: an "& Administration" between operations and the
  // job word, and "administrative" beside "administration" and "admin".
  ["Operations & Administration Coordinator", "operations"],
  ["Income Management Administrative Officer", "operations"],
  ["Administration Coordinator", "operations"],
  ["Admin Coordinator", "operations"],
  ["Events Coordinator", null],
  ["Software Engineer (AI + .NET)", "software"],
  ["Cyber Security Operations Analyst", "software"],
  ["Market Risk Analyst", "finance"],
  // Sales and client service, a family since 16 October 2026. The first five
  // are the titles the autopilot sent on a software track between 13 and 15
  // October (a private report, 3.3).
  ["Graduate Recruitment Consultant", "client"],
  ["Recruitment Consultant | Sales & Career Development", "client"],
  ["Recruitment Resourcer / Junior Consultant: Healthcare", "client"],
  ["Internal Sales", "client"],
  ["Customer Service & Helpdesk Coordinator Trainee", "client"],
  // The three that replied (section 2).
  ["Sales Development Representative", "client"],
  ["Junior Asset Finance Broker", "client"],
  ["Sales Cadetship", "client"],
  ["Business Development Representative (BDR) – Uncapped Monthly Commission!", "client"],
  ["Entry Level Account Manager / Junior Recruitment Consultant", "client"],
  ["Client Relationship Manager", "client"],
  ["Customer Success Associate", "client"],
  ["Call Centre / Customer Service Officer (Multiple positions)", "client"],
  ["In-store Mortgage Broker - Dulwich Hill", "client"],
  ["Key Account Manager – Premium Retail-10 month contract role", "client"],
  // Accountant is not an account manager.
  ["Junior Accountant", "finance"],
  ["Accounts Payable Officer", null],
  // A service desk stays software; a technology support title stays software.
  ["IT Service Desk Analyst", "software"],
  ["IT Customer Support Analyst", "software"],
  ["Sr. Customer Support Engineer", "software"],
  // Earlier families keep the reader they had.
  ["Sales Trader", "finance"],
  ["Customer Insights Analyst", "data"],
  // Retail floor work stays operations.
  ["Retail Sales Assistant", "operations"],
  ["Sales Assistant", "operations"],
  ["Retail Consultant, Mt Druitt", "operations"],
  ["Showroom Kitchen Sales Consultant / Sales consultant", "operations"],
  ["Casual Position: IN-store team member", "operations"],
  ["Storeperson w/ Forklift License", "operations"],
  // Actuarial nouns decide before risk and finance (section 3.3).
  ["Natural Perils Pricing Analyst", "insurance"],
  ["Catastrophe Risk Analyst", "insurance"],
  ["Senior Pricing Analyst - Personal Lines", "insurance"],
  ["Reinsurance Analyst", "insurance"],
  ["Actuarial Pricing Analyst (fixed term contract)", "insurance"],
  // Section 3.1.
  ["2027 KPMG Graduate Program – Actuarial - Rolling Intake", "insurance"],
  ["2027 Macquarie Graduate Program – Technology and data – Spring Intake", "data"],
  ["Investment Analyst Intern", "finance"],
  ["2026 Treasury Internship Program", "finance"],
  ["Associate, Funds Management", "finance"],
  ["Assistant Finance Analyst", "finance"],
  ["2027 Graduate Insolvency Accountant", "finance"],
];
for (const [title, want] of cases) {
  const got = classifyRole(title).family?.id ?? null;
  check(`"${title}" -> ${String(want)}`, got === want, String(got));
}

// "Pricing Analyst" is actuarial at an insurer and commercial pricing elsewhere:
// the live titles of 16 October 2026 were about half each.
const pricing = (company: string): string | null => classifyRole("Pricing Analyst", company).family?.id ?? null;
check("Hollard's pricing analyst is insurance", pricing("The Hollard Insurance Company") === "insurance", String(pricing("The Hollard Insurance Company")));
check("Suncorp's pricing analyst is insurance", pricing("Suncorp") === "insurance", String(pricing("Suncorp")));
check("Zurich's pricing analyst is insurance", pricing("Zurich Financial Services Australia") === "insurance", String(pricing("Zurich Financial Services Australia")));
check("Kennards Hire's pricing analyst is finance", pricing("Kennards Hire") === "finance", String(pricing("Kennards Hire")));
check("Electrolux's pricing analyst is finance", pricing("Electrolux") === "finance", String(pricing("Electrolux")));
check("a pricing analyst with no employer is finance", pricing("") === "finance", String(pricing("")));

console.log("early career and industry");
check("Graduate is early career", classifyRole("Graduate Software Engineer").earlyCareer);
check("an intern is early career", classifyRole("Data Science Intern").earlyCareer);
check("a graduate programme in the body is early career", classifyRole("Technology Analyst", "", "Our 2027 Graduate Program runs for two years.").earlyCareer);
check("a plain role is not", !classifyRole("Software Engineer").earlyCareer);
check("a bank is a regulated employer", classifyRole("Software Engineer", "Westpac Group").industries.some((i) => i.id === "banking-finance"));
check("an insurer is recognised from the company", classifyRole("Data Analyst", "Suncorp").industries.some((i) => i.id === "insurance"));

console.log("guidance");
check("an unknown role gets none", roleGuidance(classifyRole("Chef de Partie"), "resume") === "");
const grad = roleGuidance(classifyRole("Graduate Actuarial Analyst"), "resume");
check("early-career order puts EDUCATION under the summary", grad.includes("Section order for this reader: PROFESSIONAL SUMMARY, EDUCATION"), grad);
const claims = roleGuidance(classifyRole("Claims Officer"), "resume");
check("a claims role keeps EXPERIENCE first", claims.includes("Section order for this reader: PROFESSIONAL SUMMARY, EXPERIENCE"), claims);
const actuarial = roleGuidance(classifyRole("Actuarial Analyst"), "resume");
check("an actuarial role puts EDUCATION first", actuarial.includes("PROFESSIONAL SUMMARY, EDUCATION"), actuarial);
check("an actuarial role that is not early-career gets no LEADERSHIP section", !actuarial.includes("LEADERSHIP"), actuarial);
check("guidance says it is not evidence", grad.includes("None of this is evidence"));
const letter = roleGuidance(classifyRole("Software Engineer"), "letter");
check("letter guidance names no shape", !/direct-match|transferable|early-career|gap-forward/.test(letter), letter);

// The page plan: two pages where the record fills them for the technical and
// quantitative readers, one page for operations (14 October 2026).
const software = roleGuidance(classifyRole("Software Engineer"), "resume");
check("a software resume may run to two pages", software.includes("The page, for this reader:") && software.includes("Two pages"), software);
const ops = roleGuidance(classifyRole("Warehouse Operations Coordinator"), "resume");
check("an operations resume is one page", ops.includes("- One page."), ops);
const client = roleGuidance(classifyRole("Sales Development Representative"), "resume");
check("a client resume is one page", client.includes("- One page."), client);
check("a client resume leads with customer and sales work", client.includes("This reader weighs, in order:\n- customer-facing and sales work first"), client);
const gradSoftware = roleGuidance(classifyRole("Graduate Software Engineer"), "resume");
check(
  "an early-career role is no longer told one page strictly",
  !gradSoftware.includes("One page, strictly") && gradSoftware.includes("Two pages"),
  gradSoftware,
);
check("letter guidance carries no page plan", !letter.includes("The page, for this reader"), letter);

// Shared by every profile, so no family may say anything about a candidate.
const firstPerson = /\b(I|my|me|I've|I'm)\b/;
for (const family of FAMILIES) {
  const text = [...family.lead, family.failure, family.letter, ...family.pagePlan].join(" ");
  check(`${family.id} guidance is candidate-neutral`, !firstPerson.test(text), text.match(firstPerson)?.[0] ?? "");
}
check("recruiter guidance is candidate-neutral", !firstPerson.test(`${RECRUITER_GUIDANCE.resume} ${RECRUITER_GUIDANCE.letter}`));

console.log("ads placed by a recruitment agency");
// The agencies in the Pi's own mailbox and ledger, 8 October 2026, and the
// employers that must not be read as one.
const agencies: Array<[string, string, string | undefined]> = [
  ["Software Engineer", "Hays", undefined],
  ["Customer Service Experience Specialist", "Katz Recruitment", undefined],
  ["Master Data Administrator", "Tech & Data People", undefined],
  ["PROCESS WORKERS - FOOD PRODUCTION", "Labourpower Recruitment Services Pty Ltd", undefined],
  ["Sales Development Representative", "Earlywork Careers Pty Ltd", undefined],
  ["Software Engineer - AI & Agentic Automation", "M&T Resources", undefined],
  ["Application/Cloud Support Engineer", "DeVision Recruitment", undefined],
  ["Warehouse Storeperson", "Action Workforce", undefined],
  ["Graduate Business Development Associate", "Recruitment Studio - SEEK Winner Small Agency of the Year 2025", undefined],
  ["Full Stack Developer", "Acme Software", "Our client is a growing fintech in the Sydney CBD looking for a developer."],
];
for (const [title, company, body] of agencies) {
  const got = classifyRole(title, company, body ?? "");
  check(`"${company}" is an agency`, got.recruiter && recruiterPosted(company, body ?? ""), company);
}
const employers: Array<[string, string]> = [
  ["SOFTWARE ENGINEER", "Partech, Inc."],
  ["Underwriting Assistant", "Aviva Syndicates (Pacific)"],
  ["Talent Acquisition Specialist", "Westpac Group"],
  ["Junior Software Engineer", "Howden Insurance Brokers (Australia)"],
  ["Graduate AI Engineer", "Terra AI"],
  ["People & Culture Coordinator", "Coastline Freight"],
];
for (const [title, company] of employers) {
  check(`"${company}" is an employer, not an agency`, !classifyRole(title, company, "We are hiring for our own team.").recruiter, company);
}
check("a title naming talent or people is not read as an agency", !recruiterPosted("Westpac Group", "") && !classifyRole("Talent Acquisition Specialist", "Westpac Group").recruiter);
const agencyLetter = roleGuidance(classifyRole("Software Engineer", "Hays"), "letter");
check("an agency's ad gets letter guidance naming the client brief", agencyLetter.includes("recruitment agency") && agencyLetter.includes("brief"), agencyLetter);
const agencyResume = roleGuidance(classifyRole("Software Engineer", "Hays"), "resume");
check("and resume guidance", agencyResume.includes("recruitment agency"), agencyResume);
check("an employer's ad gets none", !roleGuidance(classifyRole("Software Engineer", "Partech, Inc."), "letter").includes("recruitment agency"));
check("agency guidance alone is enough to produce guidance", roleGuidance(classifyRole("Barista", "Hays"), "letter").includes("recruitment agency"));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
