// The document checks added on 29 September 2026, against lines taken from the
// resumes and letters that were queued to be sent that night. Each failing case
// below was on a real document; each passing case is the same fact written the
// way the record supports, so a rule that starts refusing good text shows here.

import {
  americanSpellings,
  documentContext,
  graduationFrom,
  letterDocumentProblems,
  mostRecentPaidRole,
  periodEnd,
  resumeDocumentProblems,
  teamWorkSoloClaims,
  unrecordedSkills,
} from "../src/land/document-quality.js";
import type { IndexedBlock } from "../src/scoring/profile-index.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const blocks = [
  { id: "block:harbourlinetax", section: "experience", available: true, role: "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW", period: "1 June 2026 – 5 August 2026" },
  { id: "block:wattle", section: "experience", available: true, role: "Technology & Operations Coordinator — Wattle Living (contracted via Wattle Logistics), Western Sydney NSW", period: "November 2025 – 31 May 2026" },
  { id: "block:retail", section: "experience", available: true, role: "Sales Consultant — Hearth (Example Retail Group), Burwood NSW (Dec 2021 – Mar 2022)", period: "Dec 2021 – Mar 2022" },
  { id: "block:minishift", section: "projects", available: true, role: "Personal Project — Minishift", period: "January 2026 – present", metrics: ["Has continued building it as a side business for eight months."] },
] as unknown as IndexedBlock[];

const SOT = [
  "## Operator Profile",
  "- Graduation: **December 2025.** UNSW.",
  "## Core Skills",
  "- Languages: Python, JavaScript, TypeScript, SQL",
  "- Microsoft Excel (advanced), Git/GitHub (advanced), Linux/Unix (intermediate), Tableau",
  "- Mandarin and Cantonese. Trained and onboarded new employees.",
  "- Bayesian optimization of hyperparameters.",
].join("\n");
const ctx = documentContext(SOT, blocks, new Date("2026-09-29T12:00:00Z"));

console.log("the record's own dates");
check("the graduation month is read", graduationFrom(SOT)?.toISOString().slice(0, 7) === "2025-12", String(graduationFrom(SOT)));
check("an ongoing period ends at infinity", periodEnd("January 2026 – present") === Infinity);
check("a day-month-year period ends in its last month", periodEnd("1 June 2026 – 5 August 2026") === 2026 * 12 + 7);
check("the most recent paid role is Harbourline Tax", mostRecentPaidRole(blocks)?.organisation === "Harbourline Tax", JSON.stringify(mostRecentPaidRole(blocks)?.organisation));

const resume = (experience: string, skills: string): string =>
  ["Sam Example", "Sales Consultant", "contact", "", experience, "", "SKILLS", skills, "", "EDUCATION", "UNSW"].join("\n");
const DUO = "EXPERIENCE\nSoftware Engineer — Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)\n- Migrated workflows to n8n.";
const HOUSE = "EXPERIENCE\nSales Consultant — Hearth (Example Retail Group), Burwood NSW (Dec 2021 - Mar 2022)\n- Advised 50+ customers daily.";

console.log("resumes");
const noDuo = resumeDocumentProblems(resume(HOUSE, "Languages: Python"), ctx);
check("a resume without Harbourline Tax is refused", noDuo.some((p) => p.includes("Harbourline Tax")), JSON.stringify(noDuo));
const noExperience = resumeDocumentProblems(resume("PROJECTS\nRoster system\n- Built it.", "Languages: Python"), ctx);
check("a resume with no EXPERIENCE is refused", noExperience.some((p) => p.includes("no EXPERIENCE")), JSON.stringify(noExperience));
const clean = resumeDocumentProblems(resume(`${DUO}\n\n${HOUSE.replace("EXPERIENCE\n", "")}`, "Languages: Python, JavaScript/TypeScript\nTools: Microsoft Excel (advanced), Git/GitHub"), ctx);
check("a resume with Harbourline Tax and recorded skills passes", clean.length === 0, JSON.stringify(clean));
const puffed = resumeDocumentProblems(resume(`${DUO}\n- Delivered exceptional service to clients.`, "Languages: Python"), ctx);
check("\"exceptional service\" is refused", puffed.some((p) => p.includes("exceptional")), JSON.stringify(puffed));
const tail = resumeDocumentProblems(resume(`${DUO}\n- Coordinated with a team of 10, demonstrating strong teamwork and communication skills.`, "Languages: Python"), ctx);
check("a \", demonstrating strong...\" tail is refused", tail.some((p) => p.includes("demonstrating")), JSON.stringify(tail));

console.log("skills");
check("PowerPoint and Bash are not recorded", JSON.stringify(unrecordedSkills(resume(DUO, "Reporting: PowerPoint, technical writing\nLanguages: Python, Bash (intermediate)"), SOT)) === JSON.stringify(["PowerPoint", "Bash"]), JSON.stringify(unrecordedSkills(resume(DUO, "Reporting: PowerPoint, technical writing\nLanguages: Python, Bash (intermediate)"), SOT)));
check("a bracketed list is split, not flagged", unrecordedSkills(resume(DUO, "Communication: multilingual (Mandarin, Cantonese)"), SOT).length === 0, JSON.stringify(unrecordedSkills(resume(DUO, "Communication: multilingual (Mandarin, Cantonese)"), SOT)));
check("\"Advanced Excel\" claims Excel, which is recorded", unrecordedSkills(resume(DUO, "Tools: Advanced Excel"), SOT).length === 0);
check("\"Onboarding\" matches \"onboarded\"", unrecordedSkills(resume(DUO, "People: Onboarding, training"), SOT).length === 0);
check("\"English and Mandarin\" is two recorded languages", unrecordedSkills(resume(DUO, "Languages: English and Mandarin"), SOT).length === 0, JSON.stringify(unrecordedSkills(resume(DUO, "Languages: English and Mandarin"), SOT)));
check("\"Tableau dashboards\" claims Tableau, which is recorded", unrecordedSkills(resume(DUO, "Reporting: Tableau dashboards"), SOT).length === 0);
check(
  "Microsoft Office and Power Apps are one product each, and neither is recorded",
  JSON.stringify(unrecordedSkills(resume(DUO, "Tools: Microsoft Office, Power Apps"), SOT)) === JSON.stringify(["Microsoft Office", "Power Apps"]),
  JSON.stringify(unrecordedSkills(resume(DUO, "Tools: Microsoft Office, Power Apps"), SOT)),
);
check("English needs no record", unrecordedSkills(resume(DUO, "Languages: Written and oral English, Mandarin"), SOT).length === 0);
check("descriptions are not checked", unrecordedSkills(resume(DUO, "Customer service: rapport building, needs analysis"), SOT).length === 0);

console.log("spelling");
check("analyzing and recognize are American", JSON.stringify(americanSpellings("analyzing 13,135 observations; I recognize that", SOT)) === JSON.stringify(["analyzing", "recognize"]), JSON.stringify(americanSpellings("analyzing 13,135 observations; I recognize that", SOT)));
check("a word USER.md itself uses is exempt", americanSpellings("used Bayesian optimization", SOT).length === 0);
check("size and prize are not American", americanSpellings("a team size of five won a prize", SOT).length === 0);

console.log("letters");
const studying = letterDocumentProblems(["I am completing a Bachelor of Science at UNSW."], ctx);
check("\"I am completing\" a finished degree is refused", studying.some((p) => p.includes("still under way")), JSON.stringify(studying));
check(
  "\"I will complete a Bachelor ... in December 2025\" is refused",
  letterDocumentProblems(["I will complete a Bachelor of Science at UNSW in December 2025."], ctx).some((p) => p.includes("still under way")),
);
check("\"graduating December 2025\" is refused", letterDocumentProblems(["UNSW, graduating December 2025."], ctx).length > 0);
check("\"I graduated in December 2025\" passes", letterDocumentProblems(["I graduated from UNSW in December 2025, and at Harbourline Tax I migrated workflows."], ctx).length === 0, JSON.stringify(letterDocumentProblems(["I graduated from UNSW in December 2025, and at Harbourline Tax I migrated workflows."], ctx)));
const before = documentContext(SOT, blocks, new Date("2025-06-01T00:00:00Z"));
check("before graduation, \"I am completing\" is true and passes", letterDocumentProblems(["I am completing a degree at UNSW."], before).length === 0);
const record = letterDocumentProblems(["The ad asks for fitness industry experience. My record does not include these."], ctx);
check("\"My record does not include\" is refused", record.some((p) => p.includes("pipeline's word")), JSON.stringify(record));
check(
  "\"a single source of truth\" from a verified block is not record talk",
  resumeDocumentProblems(resume(`${DUO}\n- Kept linter configuration as a single source of truth for new projects.`, "Languages: Python"), ctx).length === 0,
  JSON.stringify(resumeDocumentProblems(resume(`${DUO}\n- Kept linter configuration as a single source of truth for new projects.`, "Languages: Python"), ctx)),
);
check("\"set a facility record\" is not record talk", letterDocumentProblems(["At Wattle Living and Harbourline Tax I set a facility record."], ctx).length === 0, JSON.stringify(letterDocumentProblems(["At Wattle Living and Harbourline Tax I set a facility record."], ctx)));
const oldJob = letterDocumentProblems(["In paid work, I was a Sales Consultant at Hearth, where I advised customers."], ctx);
check("a letter naming only Hearth as paid work is refused", oldJob.some((p) => p.includes("Harbourline Tax")), JSON.stringify(oldJob));
check(
  "\"At Hearth I advised customers\" with no paid-work framing passes",
  letterDocumentProblems(["At Hearth, I advised over 50 customers daily and resolved complaints."], ctx).length === 0,
  JSON.stringify(letterDocumentProblems(["At Hearth, I advised over 50 customers daily and resolved complaints."], ctx)),
);
check(
  "\"my most recent role was at Hearth\" is refused",
  letterDocumentProblems(["My most recent role was as a Sales Consultant at Hearth."], ctx).some((p) => p.includes("Harbourline Tax")),
);
check("a letter naming Harbourline Tax passes", letterDocumentProblems(["In paid work I was a Software Engineer at Harbourline Tax, and before that at Hearth."], ctx).length === 0);
check("a letter about a project alone is not asked for Harbourline Tax", letterDocumentProblems(["The roster system I built for ICC Sydney had full test coverage."], ctx).length === 0);
const grading = letterDocumentProblems(["At Harbourline Tax I built dashboards. This experience shows my ability to learn."], ctx);
check("\"This experience shows my ability\" is refused", grading.some((p) => p.includes("grades its own evidence")), JSON.stringify(grading));
// The real sentences, LexisNexis and Brighte letters, 4 October 2026.
const wellPlaced = letterDocumentProblems(
  ["My background combines software engineering with experience in data analysis, machine learning, and risk modelling, making me well placed for a role focused on data-driven solutions."],
  ctx,
);
check("\"making me well placed for a role\" is refused", wellPlaced.some((p) => p.includes("grades its own evidence")), JSON.stringify(wellPlaced));
const gaveMe = letterDocumentProblems(
  ["This project gave me direct experience in gathering requirements and deploying a working system to a real client."],
  ctx,
);
check("\"This project gave me direct experience in\" is refused", gaveMe.some((p) => p.includes("grades its own evidence")), JSON.stringify(gaveMe));
const required = letterDocumentProblems(
  ["At Riverbend Fine Foods I tracked inventory for over 10,000 items weekly. This experience required accurate data entry, strong attention to detail, and the ability to follow processes."],
  ctx,
);
check("\"This experience required accurate data entry\" is refused", required.some((p) => p.includes("required")), JSON.stringify(required));
const patience = letterDocumentProblems(["At Hearth I advised over 50 customers daily. This required patience, empathy, and the ability to stay calm."], ctx);
check("\"This required patience, empathy\" is refused", patience.some((p) => p.includes("required")), JSON.stringify(patience));
// Team work claimed alone: the LexisNexis letter, 4 October 2026.
const teamBlocks = [
  ...blocks,
  {
    id: "block:capstone",
    section: "projects",
    available: true,
    role: "UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
    period: "Sep 2025 – Dec 2025",
    metrics: ["built a full-stack scheduling system automating rostering for teams of 50+ people, with a five-person COMP3900 project team"],
  },
] as unknown as IndexedBlock[];
const teamCtx = documentContext(SOT, teamBlocks, new Date("2026-09-29T12:00:00Z"));
const soloClaim = letterDocumentProblems(["As part of my university capstone project, I built a full-stack scheduling system automating rostering for teams of over 50 people."], teamCtx);
check("\"I built a full-stack scheduling system\" for the team capstone is refused", soloClaim.some((p) => p.includes("team work")), JSON.stringify(soloClaim));
const reversed = letterDocumentProblems(["The scheduling system I built for my UNSW Capstone Project was deployed to production."], teamCtx);
check("\"The scheduling system I built\" is refused", reversed.some((p) => p.includes("team work")), JSON.stringify(reversed));
const withTeam = letterDocumentProblems(["With a five-person COMP3900 team, I built a full-stack scheduling system for ICC Sydney."], teamCtx);
check("naming the team passes", !withTeam.some((p) => p.includes("team work")), JSON.stringify(withTeam));
const otherJob = letterDocumentProblems(["At Harbourline Tax I built harbourline.example, and I also worked on a full-stack scheduling system for my capstone."], teamCtx);
check("\"I built\" governing another thing in the sentence is not read as the capstone", !otherJob.some((p) => p.includes("team work")), JSON.stringify(otherJob));
check("teams of 50+ users is not the team that built it", teamWorkSoloClaims("I built a scheduling system for teams of 50+ people.", teamBlocks).length === 1);

const azure = resumeDocumentProblems(resume(`${DUO}\n- Deployed systems to Railway and AWS (EC2, Lambda, S3), set up Cloudflare and Azure AD for identity and security.`, "Languages: Python"), ctx);
check("\"Azure AD for identity and security\" is refused when the record gives no purpose", azure.some((p) => p.includes("Azure AD")), JSON.stringify(azure));
const azurePlain = resumeDocumentProblems(resume(`${DUO}\n- Set up Cloudflare, and set up Azure AD for a project.`, "Languages: Python"), ctx);
check("\"set up Azure AD for a project\" passes", !azurePlain.some((p) => p.includes("Azure AD")), JSON.stringify(azurePlain));
// Partech letter, 7 October 2026.
const azureLetter = letterDocumentProblems(["At Harbourline Tax I deployed to AWS, implementing authentication and security measures with Azure AD and Cloudflare."], ctx);
check("\"authentication and security measures with Azure AD\" is refused", azureLetter.some((p) => p.includes("Azure AD")), JSON.stringify(azureLetter));

const toolsRequired = letterDocumentProblems(["The NSW teacher shortage analysis used R. This work required the use of R and Tableau to present findings."], ctx);
check("\"This work required the use of R and Tableau\" is not a trait claim", !toolsRequired.some((p) => p.includes("required\" (")), JSON.stringify(toolsRequired));

console.log("claims a job never made, and gaps the record contradicts");
const stretchBlocks = [
  { ...blocks[0], text: "Built harbourline.example, a client platform for property clients to view reports and track expenses, and migrated Zapier workflows to n8n." },
  { ...blocks[2], text: "Advised 50+ customers daily and resolved customer complaints." },
] as unknown as IndexedBlock[];
const stretchCtx = documentContext(SOT, stretchBlocks, new Date("2026-09-29T12:00:00Z"));
const compliance = resumeDocumentProblems(
  resume(`${DUO}\n- Built a client platform, supporting business reporting and compliance activities.`, "Languages: Python"),
  stretchCtx,
);
check("\"compliance activities\" at Harbourline Tax is refused", compliance.some((p) => p.includes("compliance")), JSON.stringify(compliance));
check(
  "the same bullet without the relabel passes",
  resumeDocumentProblems(resume(`${DUO}\n- Built a client platform for property clients to view reports.`, "Languages: Python"), stretchCtx).length === 0,
);
const LICENSED = `${SOT}\n- Driver's licence: **yes — holds a current Australian driver's licence.**\n- Domain exposure — sales role: **Yes.** Supplied by Sam Example.\n- Domain exposure — financial crime: **No.**`;
const licensedCtx = documentContext(LICENSED, blocks, new Date("2026-09-29T12:00:00Z"));
const licence = letterDocumentProblems(["The ad asks for a valid driver's licence, which I have not done. At Harbourline Tax I built things."], licensedCtx);
check("denying a recorded driver's licence is refused", licence.some((p) => p.includes("driver's licence")), JSON.stringify(licence));
check(
  "denying a declared-No domain is not a false denial",
  !letterDocumentProblems(["I have not worked in financial crime. At Harbourline Tax I built things."], licensedCtx).some((p) => p.includes("record says he has")),
  JSON.stringify(letterDocumentProblems(["I have not worked in financial crime. At Harbourline Tax I built things."], licensedCtx)),
);
check(
  "denying a declared-Yes domain in one setting is not a false denial",
  !letterDocumentProblems(["I have not worked in a sales role in healthcare. At Harbourline Tax I built things."], licensedCtx).some((p) => p.includes("record says he has")),
  JSON.stringify(letterDocumentProblems(["I have not worked in a sales role in healthcare. At Harbourline Tax I built things."], licensedCtx)),
);
check(
  "denying a declared-Yes domain is refused",
  letterDocumentProblems(["I have not worked in a sales role. At Harbourline Tax I built things."], licensedCtx).some((p) => p.includes("sales role")),
);

console.log("faults found in the rewritten sample");
// Under an Operator Profile heading, where USER.md keeps it: since 16 October
// 2026 a letter may state recorded work rights, read from that section only.
const PROFILED = `${LICENSED}\n## Operator Profile\n- Work rights: Australian citizen (no sponsorship required).\n- Mandarin language proficiency: **Limited proficiency.** Supplied by Sam Example.\n- Cantonese language proficiency: **Proficient.**\n- Years as a software developer: **three years**.`;
const pctx = documentContext(PROFILED, blocks, new Date("2026-09-29T12:00:00Z"));
const boc = letterDocumentProblems(
  ["At Harbourline Tax I built platforms. The advertisement asks for proficiency in Mandarin and confirmation of Australian or New Zealand citizenship or permanent residency. I do not have evidence of these."],
  pctx,
);
check("\"I do not have evidence of these\" after citizenship is refused", boc.some((p) => p.includes("citizenship")) && boc.some((p) => p.includes("evidence")), JSON.stringify(boc));
check(
  "\"as a citizen I do not need sponsorship\" passes",
  letterDocumentProblems(["At Harbourline Tax I built platforms. As an Australian citizen I do not need sponsorship."], pctx).length === 0,
  JSON.stringify(letterDocumentProblems(["At Harbourline Tax I built platforms. As an Australian citizen I do not need sponsorship."], pctx)),
);
const years = letterDocumentProblems(["At Harbourline Tax I built platforms. I have over two years of experience in customer service roles."], pctx);
check("\"over two years of experience\" the record never states is refused", years.some((p) => p.includes("two years")), JSON.stringify(years));
// Final review B, finding 5 (22 October 2026): this passed until then because
// the Operator Profile's "Years as a software developer: three years" was read
// as a record of the duration. That line answers a form's "how many years"
// question, and Danny's own USER.md says of it that it "changes nothing in a
// resume or letter". Only a block's Role, dated and verified lines, or a
// recorded summary, state a duration.
check(
  "\"three years\" of software development, which only a form answer in the Operator Profile states, is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms, after three years of software development."], pctx).some((p) => p.includes("three years")),
  JSON.stringify(letterDocumentProblems(["At Harbourline Tax I built platforms, after three years of software development."], pctx)),
);
check(
  "a duration a block's verified sentences state passes",
  letterDocumentProblems(["At Harbourline Tax I built platforms, and I have built Minishift on my own for eight months."], pctx).length === 0,
  JSON.stringify(letterDocumentProblems(["At Harbourline Tax I built platforms, and I have built Minishift on my own for eight months."], pctx)),
);
check(
  "a duration quoted from the ad passes",
  letterDocumentProblems(["The role asks for 5+ years in banking. At Harbourline Tax I built platforms."], pctx).length === 0,
  JSON.stringify(letterDocumentProblems(["The role asks for 5+ years in banking. At Harbourline Tax I built platforms."], pctx)),
);
const fluent = resumeDocumentProblems(resume(DUO, "Languages: Python, Mandarin (fluent)"), pctx);
check("\"Mandarin (fluent)\" over a limited record is refused", fluent.some((p) => p.includes("Mandarin")), JSON.stringify(fluent));
check("\"Mandarin (limited proficiency)\" is the record and passes", resumeDocumentProblems(resume(DUO, "Languages: Python, Mandarin (limited proficiency)"), pctx).length === 0);
check("\"Cantonese (fluent), Mandarin\" is Cantonese's level and passes", resumeDocumentProblems(resume(DUO, "Languages: Cantonese (fluent), Mandarin (limited)"), pctx).length === 0);
check("\"fluency in Mandarin\" is refused", letterDocumentProblems(["At Harbourline Tax I built platforms, and I have fluency in Mandarin."], pctx).some((p) => p.includes("Mandarin")));
check(
  "a duration in the ad's own title passes",
  resumeDocumentProblems(["Sam Example", "Data Analyst - 12 Month Contract", "contact", "", DUO, "", "SKILLS", "Languages: Python"].join("\n"), pctx, "Data Analyst - 12 Month Contract Acme").length === 0,
  JSON.stringify(resumeDocumentProblems(["Sam Example", "Data Analyst - 12 Month Contract", "contact", "", DUO, "", "SKILLS", "Languages: Python"].join("\n"), pctx, "Data Analyst - 12 Month Contract Acme")),
);
check("\"Cantonese (fluent)\" over a proficient record passes", resumeDocumentProblems(resume(DUO, "Languages: Python, Cantonese (fluent)"), pctx).length === 0);

console.log("a duration inside a quotation of the record");
// 23 October 2026: the Hilton and Travelex resumes were held at send for
// "states an amount of experience the record never does: 10-year". The line is
// the econometrics block's own, and its "10-year" describes a lag in a model.
const econometrics = {
  id: "block:study-econometrics-climate-growth",
  section: "projects",
  available: true,
  role: "UNSW ECON3208 Econometrics Project — Weather and the Macroeconomy (June 2025 – August 2025)",
  metrics: [
    "individually estimated eight fixed-effects panel regression models of real GDP per capita growth on weather for all countries from 1950 to 2022 (13,135 observations, 8,950 after cleaning), with country-specific quadratic time trends; compared a quadratic-temperature baseline with precipitation, 3-, 5- and 10-year lagged temperature, high- versus low-income and global-temperature specifications",
  ],
} as unknown as IndexedBlock;
const ectx = documentContext(SOT, [...blocks, econometrics], new Date("2026-09-29T12:00:00Z"));
const withProjects = (lines: string): string =>
  ["Sam Example", "Pricing Analyst", "contact", "", DUO, "", "PROJECTS", "Weather and the Macroeconomy - UNSW ECON3208 Econometrics Project (June 2025 – August 2025)", lines, "", "SKILLS", "Languages: Python"].join("\n");
const durationsIn = (problems: string[]): string[] => problems.filter((p) => p.includes("amount of experience"));
const lagged = resumeDocumentProblems(
  withProjects("- Compared a quadratic-temperature baseline with precipitation, 3-, 5- and 10-year lagged temperature, high- versus low-income and global-temperature specifications."),
  ectx,
);
check("the block's own \"10-year lagged temperature\" line passes", durationsIn(lagged).length === 0, JSON.stringify(lagged));
const shortened = resumeDocumentProblems(withProjects("- Compared precipitation, 3-, 5- and 10-year lagged temperature specifications."), ectx);
check("the same quotation, shortened around it, passes", durationsIn(shortened).length === 0, JSON.stringify(shortened));
for (const claim of [
  "- Software engineer with 10-year lagged professional experience.",
  "- Software engineer with ten-year lagged professional experience.",
  "- Brings 10 years of experience in pricing.",
  "- Brings a decade of experience in pricing.",
]) {
  const refused = resumeDocumentProblems(withProjects(claim), ectx);
  check(`a duration outside any quotation is still refused: "${claim}"`, durationsIn(refused).length === 1, JSON.stringify(refused));
}

console.log("languages recorded skill by skill");
// Danny's record since 16 October 2026, verbatim: one level for speaking and
// another for reading and writing. Read as one level, its "basic" made the
// recorded "advanced" read as inflated, so a correct line was refused.
const SPLIT = PROFILED
  .replace("**Limited proficiency.** Supplied by Sam Example.", "**Intermediate speaking; basic reading and writing.** Supplied by Sam Example on 16 October 2026.")
  .replace("**Proficient.**", "**Advanced speaking; basic reading and writing.** Supplied by Sam Example on 16 October 2026.");
const sctx = documentContext(SPLIT, blocks, new Date("2026-10-20T12:00:00Z"));
const languageFaults = (problems: string[]): string[] => problems.filter((p) => p.includes("above its recorded level"));
const resumeLanguages = (line: string): string[] => languageFaults(resumeDocumentProblems(resume(DUO, line), sctx));
const letterLanguages = (sentence: string): string[] => languageFaults(letterDocumentProblems([`At Harbourline Tax I built platforms. ${sentence}`], sctx));
check("\"Cantonese (advanced speaking)\" is the record and passes", resumeLanguages("Languages: English (native), Cantonese (advanced speaking), Mandarin (intermediate speaking)").length === 0, JSON.stringify(resumeLanguages("Languages: English (native), Cantonese (advanced speaking), Mandarin (intermediate speaking)")));
check("\"advanced spoken Cantonese\" passes", resumeLanguages("Languages: English (native), advanced spoken Cantonese, intermediate spoken Mandarin").length === 0);
check("\"Cantonese at an advanced level\" passes", letterLanguages("I speak Cantonese at an advanced level and Mandarin at an intermediate level.").length === 0, JSON.stringify(letterLanguages("I speak Cantonese at an advanced level and Mandarin at an intermediate level.")));
check("\"Cantonese (fluent)\" over advanced speaking is refused", resumeLanguages("Languages: Python, Cantonese (fluent)").length === 1);
check("\"advanced written Cantonese\" over basic writing is refused", resumeLanguages("Languages: Python, advanced written Cantonese").length === 1);
check("\"Cantonese (advanced reading and writing)\" is refused", resumeLanguages("Languages: Python, Cantonese (advanced reading and writing)").length === 1);
check("\"Mandarin (advanced)\" over intermediate speaking is refused", resumeLanguages("Languages: Python, Mandarin (advanced)").length === 1);
check("\"fluent in Mandarin\" is refused", letterLanguages("I am fluent in Mandarin.").length === 1);
check("one inflated claim among correct ones is still found", resumeLanguages("Languages: Cantonese (advanced speaking), Cantonese (fluent writing)").length === 1);
const twice = letterDocumentProblems(
  [
    "The role asks for marine insurance experience. I have not worked in insurance or marine claims.",
    "At Harbourline Tax I built platforms.",
    "I have not worked in the marine insurance industry. I am available to talk.",
  ],
  pctx,
);
check("the same gap stated twice is refused", twice.some((p) => p.includes("same gap")), JSON.stringify(twice));
check(
  "\"targeting junior-to-mid individual contributor roles\" is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms. I am targeting junior-to-mid individual contributor roles."], pctx).some((p) => p.includes("targeting note")),
);
const resilience = resumeDocumentProblems(resume(`${DUO}\n- Coordinated with a team of 10, demonstrating resilience and adaptability.`, "Languages: Python"), pctx);
check("\", demonstrating resilience and adaptability\" is refused", resilience.some((p) => p.includes("demonstrating")), JSON.stringify(resilience));
const suspicious = resumeDocumentProblems(
  resume(`${DUO}\n- Integrated APIs, enabling investigation and monitoring of suspicious activity.`, "Languages: Python"),
  documentContext(PROFILED, stretchBlocks, new Date("2026-09-29T12:00:00Z")),
);
check("\"monitoring of suspicious activity\" at Harbourline Tax is refused", suspicious.some((p) => p.includes("suspicious")), JSON.stringify(suspicious));

console.log("faults found in the second batch");
const leaked = letterDocumentProblems(["At Harbourline Tax I built platforms. [block:harbourlinetax-systems-developer]"], pctx);
check("a \"[block:...]\" citation in a letter is refused", leaked.some((p) => p.includes("citation id")), JSON.stringify(leaked));
check(
  "a \"(source: block:...)\" citation is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms (source: block:harbourlinetax-systems-developer)."], pctx).some((p) => p.includes("citation id")),
);
check(
  "\"assessed ... and demonstrates my ability\" is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms. The project was assessed and demonstrates my ability to analyse data."], pctx).some((p) => p.includes("grades its own")),
);
check(
  "\"incident monitoring\" at Harbourline Tax is refused",
  resumeDocumentProblems(resume(`${DUO}\n- Integrated APIs, supporting incident monitoring and system enhancements.`, "Languages: Python"), documentContext(PROFILED, stretchBlocks, new Date("2026-09-29T12:00:00Z"))).some((p) => p.includes("incident")),
);

console.log("experience order (1 October 2026)");
const KOALA = "Technology & Operations Coordinator - Wattle Living, Western Sydney NSW (Nov 2025 - May 2026)\n- Set a facility record.";
const DUO_ENTRY = "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)\n- Built harbourline.example.";
check(
  "Harbourline Tax below Wattle Living is refused",
  resumeDocumentProblems(resume(`EXPERIENCE\n${KOALA}\n\n${DUO_ENTRY}`, "Languages: Python"), ctx).some((p) => p.includes("out of order")),
);
check(
  "most recent first passes",
  !resumeDocumentProblems(resume(`EXPERIENCE\n${DUO_ENTRY}\n\n${KOALA}`, "Languages: Python"), ctx).some((p) => p.includes("out of order")),
);

console.log("no gap statements in a letter (1 October 2026)");
for (const sentence of [
  "I have not worked with Salesforce, Power BI or Cognos.",
  "I do not have a Cert IV in General Insurance.",
  "Nor have I liaised with brokers.",
  "I have no direct experience in the insurance industry.",
  "Marine claims is not something I have done.",
  "While the setting was food distribution rather than bathroom retail, the demands are comparable.",
  "I am early in my software engineering career.",
  "I am new to financial services.",
  "I am seeking to build practical skills in a finance-focused environment.",
  "While my background is not in vehicle logistics, I coordinated dispatch.",
  "My results were strong, and I am at the start of my professional career.",
]) {
  check(`refused: ${sentence}`, letterDocumentProblems([`At Harbourline Tax I built platforms. ${sentence}`], ctx).some((p) => p.includes("what he lacks")));
}
console.log("experience bullets grounded in their own job (1 October 2026)");
const groundedBlocks = [
  {
    id: "block:harbourlinetax",
    section: "experience",
    available: true,
    role: "Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
    period: "1 June 2026 – 5 August 2026",
    text: "Built internal tooling and outward-facing platforms. Migrated the company's Zapier workflows to self-hosted n8n, cutting subscription cost. Deployed to Railway and AWS.",
    stack: ["TypeScript", "n8n", "AWS"],
    tags: ["automation"],
  },
] as unknown as IndexedBlock[];
const groundedCtx = documentContext(SOT, groundedBlocks, new Date("2026-09-29T12:00:00Z"));
const duoWith = (bullet: string): string =>
  resume(`EXPERIENCE\nSoftware Engineer — Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)\n- ${bullet}`, "Languages: Python");
for (const bullet of [
  "Reviewed and updated customer and business records across multiple systems to improve data quality and accuracy.",
  "Built an algorithmic trading system processing real-time market data with automated execution against technical indicators.",
  "Acted as a primary contact for IT incidents and service requests, logging and prioritising each case.",
]) {
  check(
    `refused: ${bullet.slice(0, 50)}`,
    resumeDocumentProblems(duoWith(bullet), groundedCtx).some((p) => p.includes("does not support")),
  );
}
{
  const capstone = [
    {
      id: "block:roster-management-capstone",
      section: "projects",
      available: true,
      role: "UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
      period: "Sep 2025 – Dec 2025",
      text: "- Metrics (VERIFIED): built a full-stack scheduling system automating rostering for teams of 50+ people, with a five-person COMP3900 project team; implemented shift trading, bidding, and availability constraint algorithms.",
      stack: ["Python", "TypeScript"],
      tags: [],
    },
    ...groundedBlocks,
  ] as unknown as IndexedBlock[];
  const capCtx = documentContext(SOT, capstone, new Date("2026-09-29T12:00:00Z"));
  const withProject = (bullet: string): string =>
    `${duoWith("Migrated workflows from Zapier to self-hosted n8n.")}`.replace(
      "SKILLS",
      `PROJECTS\nComputer Science Project - (COMP3900) (Sep 2025 - Dec 2025)\n- ${bullet}\n\nSKILLS`,
    );
  check(
    "an empty project bullet under COMP3900 is refused",
    resumeDocumentProblems(withProject("Developed a comprehensive software solution addressing real-world problems through collaborative teamwork."), capCtx).some((p) =>
      p.includes("does not support"),
    ),
  );
  check(
    "the capstone as recorded passes",
    !resumeDocumentProblems(withProject("Built a full-stack scheduling system automating rostering for teams of 50+ people, with shift trading and bidding."), capCtx).some((p) =>
      p.includes("does not support"),
    ),
  );
}
check(
  "a paraphrase of the record passes",
  !resumeDocumentProblems(duoWith("Migrated company workflows from Zapier to self-hosted n8n, reducing subscription costs."), groundedCtx).some((p) =>
    p.includes("does not support"),
  ),
);

for (const sentence of [
  "This experience strengthened my attention to detail and ability to work with business-critical data.",
  "This work was formally assessed as part of my coursework and contributed to my final grade.",
  "This demonstrates my attention to detail and ability to maintain high standards.",
  "This shows my ability to handle logistics and support tasks in a busy environment.",
  "My role as a Sales Consultant at Hearth further developed my customer engagement skills.",
  "This work built the communication and customer focus your role requires.",
]) {
  check(`refused: ${sentence.slice(0, 60)}`, letterDocumentProblems([`At Harbourline Tax I built platforms. ${sentence}`], ctx).length > 0);
}
console.log("2 October 2026: tools credited to a job whose record never names them");
check(
  "SQL at Harbourline Tax is refused (Plenti letter)",
  letterDocumentProblems(
    ["My work at Harbourline Tax also included writing SQL queries for reporting and data validation, and deploying to AWS."],
    groundedCtx,
  ).some((p) => p.includes("SQL at Harbourline Tax")),
);
check(
  "AWS at Harbourline Tax, which its record names, passes",
  !letterDocumentProblems(["At Harbourline Tax I deployed to AWS and migrated workflows to n8n."], groundedCtx).some((p) => p.includes("tools its record")),
);
check(
  "an in-house system is not the Hearth retail job",
  !letterDocumentProblems(["At Harbourline Tax I replaced WPForms with an in-house forms system in TypeScript."], groundedCtx).some((p) =>
    p.includes("tools its record"),
  ),
);
check(
  "a sentence about a project is not pinned on the job",
  !letterDocumentProblems(["Beside my work at Harbourline Tax, my personal project Minishift runs on PostgreSQL."], groundedCtx).some((p) =>
    p.includes("tools its record"),
  ),
);

check(
  "availability for a whole season is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms. I am available for the full duration of the seasonal contract."], ctx).some((p) =>
    p.includes("availability"),
  ),
);
check(
  "an offer to talk is not an availability claim",
  !letterDocumentProblems(["At Harbourline Tax I built platforms. I am available to discuss the role."], ctx).some((p) => p.includes("availability")),
);

console.log("2 October 2026: assessment filler, paid work as a project, generic tails");
for (const sentence of [
  "The work was assessed as part of my university coursework and ran over a defined period.",
  "This project was assessed as part of my degree.",
]) {
  check(`refused: ${sentence.slice(0, 60)}`, letterDocumentProblems([`At Harbourline Tax I built platforms. ${sentence}`], ctx).some((p) => p.includes("assessed")));
}
check(
  "Harbourline Tax called a project is refused",
  letterDocumentProblems(["The strongest project I have completed was at Harbourline Tax, where I built harbourline.example."], ctx).some((p) =>
    p.includes("calls paid work"),
  ),
);
check(
  "project experience beside the job is not",
  !letterDocumentProblems(["In addition to project experience, I have worked at Harbourline Tax as a Software Engineer."], ctx).some((p) =>
    p.includes("calls paid work"),
  ),
);
for (const bullet of [
  "Managed inventory tracking for 10,000+ items weekly, ensuring accuracy in business operations.",
  "Integrated external APIs into applications, enhancing functionality and user experience.",
]) {
  check(
    `refused tail: ${bullet.slice(0, 50)}`,
    resumeDocumentProblems(resume(`${DUO}\n- ${bullet}`, "Languages: Python"), ctx).some((p) => p.includes("generic benefit")),
  );
}
check(
  "a bullet ending on a recorded result passes",
  !resumeDocumentProblems(resume(`${DUO}\n- Migrated workflows to n8n, cutting subscription cost.`, "Languages: Python"), ctx).some((p) =>
    p.includes("generic benefit"),
  ),
);

check(
  "a tail announcing what the evidence shows is refused",
  letterDocumentProblems(["At Wattle Living I trained new employees in receiving protocols, showing a focus on safety."], ctx).length > 0,
);
check(
  "a plain 'rather than' with no concession passes",
  letterDocumentProblems(["At Harbourline Tax I replaced legacy SaaS with bespoke tools rather than renewing licences."], ctx).length === 0,
);
check(
  "a letter with no gap statement passes",
  letterDocumentProblems(["At Harbourline Tax I built harbourline.example for property clients. I am available to talk."], ctx).length === 0,
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
