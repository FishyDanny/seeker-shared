// The resume changes of 16 October 2026, from the diagnosis of twenty sent
// applications (a private report, 3.4 and W6):
// a summary per family, a leave-off list, page one carrying the ad's evidence,
// a further-coursework line, line 2 for programmes, and four new refusals.
// The USER.md below is synthetic, shaped like the live one: the general summary
// is written AFTER the family ones, the leave-off line has prose after its id,
// and one verified sentence carries "his" and a course-group code.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  educationForRole,
  heldTitles,
  loadProfileIndex,
  readEducationParts,
  readLeaveOff,
  resumeEducationFor,
  resumeSummaryFor,
} from "../src/scoring/profile-index.js";
import { buildResume, PROGRAMME_TITLE, resumeHeadline, targetTitle } from "../src/scoring/resume.js";
import { classifyRole, roleGuidance } from "../src/role-families.js";
import {
  COURSE_GROUP,
  documentContext,
  emptyProjects,
  leftOffBlocksIn,
  resumeDocumentProblems,
  THIRD_PERSON,
} from "../src/land/document-quality.js";
import { leftOffCitations } from "../src/land/evaluations.js";
import { refreshBody, removeLeftOffEntries } from "../src/refresh-resume-sections.js";
import { resumeAdvice } from "../src/quality-advice.js";
import type { JobOpportunity } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const SOT = `# USER.md

## Operator Profile

- Name: Test Person
- Location: Ashfield, NSW 2131, Australia
- Resume summary, for data roles: Graduate who analyses data in Python and SQL.
- Resume summary, for client roles: Graduate with customer-facing sales experience.
- Resume summary: Graduate with paid software engineering experience at Acme
  Systems, building platforms in TypeScript.
- Resume headline, general: Computer Science and Actuarial Studies Graduate
- Motivation, for data roles: Wants to work where analysis changes a decision.
- Graduation: **December 2025.**
- Resume contact line, copied verbatim:
  \`Ashfield, NSW 2131 | 0400 000 000 | test@example.com\`
- Leave off resumes and letters: \`block:autoapply-tool\`. Decided by the person on
  16 October 2026: a tool that applies for jobs reads badly on an application.

## Core Skills

- Languages: Python, TypeScript, SQL

## Education

### University of New South Wales — Sydney, NSW

Bachelor of Science (Computer Science) & Bachelor of Actuarial Studies.
February 2022 – December 2025. Overall WAM 68.2 (Credit average).

Selected results: Software Engineering Fundamentals (COMP1531) 88 HD;
Introductory Econometrics (ECON2206) 89 HD; Database Systems (COMP3311) 67 C;
Web Front-End Programming (COMP6080) 71 C; Computer Systems Fundamentals
(COMP1521) 78 D; Machine Learning & Data Mining (COMP9417) 66 C.

Actuarial and finance coursework: Introduction to Actuarial Studies (ACTL1101),
Financial Mathematics for Actuaries (ACTL2111), Mathematics for Actuarial Studies
and Finance 1A and 1B (MATH1151, MATH1251), Financial Management (COMM1140),
Microeconomics 1 and Macroeconomics 1 (ECON1101, ECON1102).

Further coursework: Data Structures and Algorithms (COMP2521), Computer Networks
& Applications (COMP3331), Security Engineering (COMP6841).

> A note that never prints.

## Achievement Blocks

### block:acme-engineer
- Role: Software Engineer — Acme Systems (Acme Group), Homebush NSW
- Section: experience
- Started: 1 June 2026 – 5 August 2026
- Stack: TypeScript, React, Python
- Metrics (VERIFIED): built a client-facing reporting platform; built analytics dashboards and integrated external APIs; deployed to AWS; set up Azure AD for a project; worked with OCR in this role.

### block:warehouse-ops
- Role: Operations Coordinator — Boxco Logistics, Western Sydney NSW (Nov 2025 – May 2026)
- Section: experience
- Metrics (VERIFIED): set a facility record processing a full shipping container in 50 minutes; trained and onboarded new employees in receiving protocols; operated as sole operator for courier orders.

### block:capstone
- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)
- Section: projects
- Metrics (VERIFIED): built a full-stack scheduling system with a five-person COMP3900 project team; achieved 100% test coverage through unit and integration testing.
- Client (VERIFIED): A convention centre was the industry client for COMP3900 25T3 group w18a.

### block:retire-study
- Role: UNSW ACTL3192 Industry Challenge Group Project — RetireMate concept (Sep 2025 – Dec 2025)
- Section: projects
- Metrics (VERIFIED): with his team, proposed RetireMate, a retirement planning concept; modelled retirement income over a forty year horizon for a regression report.

### block:road-safety
- Role: UNSW Machine Learning Project (ACTL3143) — Road Safety Risk Prediction (May 2025 – Aug 2025)
- Section: projects
- Metrics (VERIFIED): compared a Random Forest with neural networks over 57,430 road-fatality records, reaching 80% AUC-ROC; cleaned and analysed the data in Python.

### block:autoapply-tool
- Role: Personal Project — AutoApplyBot, job application automation tool
- Section: projects
- Metrics (VERIFIED): built a tool that scraped job boards and generated cover letters for each one.

## Positioning by kind of role

> Data roles lead with block:road-safety.
`;

const dir = await mkdtemp(join(tmpdir(), "seeker-page-one-"));
const sotPath = join(dir, "USER.md");
await writeFile(sotPath, SOT, "utf8");
const index = await loadProfileIndex(sotPath);

console.log("the Operator Profile lines");
check(
  "the general summary is read by its exact label, though written after the family ones",
  index.resumeSummary.startsWith("Graduate with paid software engineering experience at Acme Systems"),
  index.resumeSummary,
);
check("each family's summary is read", index.resumeSummaries.get("data") === "Graduate who analyses data in Python and SQL.");
check("a family this code has never named is read too", index.resumeSummaries.get("client") === "Graduate with customer-facing sales experience.");
check("motivations are read for the letter writer", index.motivations.get("data") === "Wants to work where analysis changes a decision.");
check("the general headline is read", index.resumeHeadline === "Computer Science and Actuarial Studies Graduate");
check("the leave-off id is read from a line with prose after it", [...index.leaveOff].join(",") === "block:autoapply-tool", [...index.leaveOff].join(","));
check("bare ids are read too", [...readLeaveOff("- Leave off resumes and letters: tool-a, `tool-b`.")].join(",") === "block:tool-a,block:tool-b");
check("no line, nothing left off", readLeaveOff("- Name: X").size === 0);
check("a left-off block evidences nothing for the deterministic scorer", ![...index.vocabulary.values()].some((ids) => ids.includes("block:autoapply-tool")));

console.log("which summary a role gets");
const pick = (title: string): string => {
  const role = classifyRole(title);
  const family = role.family?.id ?? null;
  return resumeSummaryFor(index, { family, technical: family !== null && ["software", "data", "finance", "insurance"].includes(family) });
};
check("a data role gets the data summary", pick("Data Analyst") === index.resumeSummaries.get("data"));
check("a software role with no software line gets the general one", pick("Software Engineer") === index.resumeSummary);
check("an unknown family id with its own line gets that line", resumeSummaryFor(index, { family: "client", technical: false }) === index.resumeSummaries.get("client"));
check("a non-technical role with no non-technical line gets none", pick("Warehouse Operations Coordinator") === "");
check("no family and not technical gets none", resumeSummaryFor(index, { family: null, technical: false }) === "");

console.log("EDUCATION for a role");
const parts = readEducationParts(SOT);
check(
  "coursework entries are read whole, multi-code ones included",
  parts.coursework.includes("Mathematics for Actuarial Studies and Finance 1A and 1B (MATH1151, MATH1251)") &&
    parts.coursework.includes("Microeconomics 1 and Macroeconomics 1 (ECON1101, ECON1102)") &&
    parts.coursework.includes("Computer Networks & Applications (COMP3331)"),
  JSON.stringify(parts.coursework),
);
const networkAd = "We need data structures, algorithms and computer networks knowledge. Financial management is a plus.";
const software = resumeEducationFor(SOT, { family: "software", earlyCareer: true }, networkAd);
const further = software.find((l) => l.startsWith("Further coursework:")) ?? "";
check("a further-coursework line follows the results", further !== "", software.join(" | "));
check(
  "it names the courses the ad's words name, the family's own first on a tie",
  /^Further coursework: Data Structures and Algorithms \(COMP2521\); Computer Networks & Applications \(COMP3331\); .*Financ/.test(further),
  further,
);
check("it carries no mark", !/\b\d{2}\s*(?:HD|D|C|P)\b/.test(further), further);
check("it carries at most four courses", further.split(";").length <= 4, further);
check("a course the ad does not mention stays off", !/Security Engineering/.test(further), further);
check(
  "an ad naming none of them gets no line",
  !resumeEducationFor(SOT, { family: "software", earlyCareer: false }, "Retail store, customer service.").some((l) => l.startsWith("Further coursework")),
);
const dbResults = educationForRole([], parts, { family: "software", earlyCareer: false }, "SQL and database design");
check("within the family, the ad's words lift a result above a higher mark", /Database Systems/.test(dbResults.find((l) => l.startsWith("Selected results")) ?? ""), dbResults.join(" | "));
const noFamily = educationForRole([], parts, { family: null, earlyCareer: false }, "machine learning and data mining");
check("with no family, the ad's words choose the results", (noFamily.find((l) => l.startsWith("Selected results")) ?? "").includes("Machine Learning & Data Mining (COMP9417) 66 C"), noFamily.join(" | "));
check("and they are printed best mark first", /Selected results: Introductory Econometrics \(ECON2206\) 89 HD;/.test(noFamily.join("\n")), noFamily.join(" | "));
const generic = educationForRole([], parts, { family: null, earlyCareer: false }, "Learning and Development Coordinator: design and deliver learning programs.");
check("one generic shared word does not lift a C over an HD", !/COMP9417/.test(generic.join("\n")), generic.join(" | "));
check("a USER.md with its own Resume Education still wins", educationForRole(["Own line."], parts, { family: "data", earlyCareer: true }, networkAd).join("") === "Own line.");

console.log("line 2");
const general = index.resumeHeadline;
// 18 October 2026: line 2 takes the titles the record holds as well (heldTitles).
const headline = (title: string, g = general): string =>
  resumeHeadline(title, "", { family: classifyRole(title).family?.id ?? null }, g, heldTitles(index));
check("a graduate programme gets the general headline", headline("2027 Graduate Program – Technology") === general);
check("an internship gets it", headline("Internship with Potential Graduate") === general);
check("an associate program gets it", headline("AI Associate Program") === general);
check("a vacationer role gets it", headline("Summer Vacationer - Data") === general);
// 18 October 2026: these three kept the ad's title ("a job in his fields keeps
// the ad's title"). Line 2 is now a title he has held or the general headline,
// never the ad's own once a general headline is recorded (resume-standard.test.ts).
check("a data role no longer takes the ad's title: it gets the general headline", headline("Data Analyst") === general, headline("Data Analyst"));
check("a software role gets the title he held", headline("Graduate Software Engineer") === "Software Engineer", headline("Graduate Software Engineer"));
check("a Program Manager is a job, not a programme", !PROGRAMME_TITLE.test("Program Manager"));
check("a customer role gets the general headline, not the ad's title", headline("Customer Service Officer") === general, headline("Customer Service Officer"));
check("no recorded headline keeps the ad's title", headline("2027 Graduate Program – Technology", "") === targetTitle("2027 Graduate Program – Technology"));
check("an all-capitals acronym stays one", targetTitle("IT INTERN") === "IT Intern", targetTitle("IT INTERN"));
check(
  "an unclosed bracket is cut off",
  targetTitle("Sales Development Representative (Software - Entry-Level - Hybrid)") === "Sales Development Representative",
  targetTitle("Sales Development Representative (Software - Entry-Level - Hybrid)"),
);

console.log("page one");
const gradData = roleGuidance(classifyRole("Graduate Data Analyst"), "resume");
check("an early-career data role puts PROJECTS before EXPERIENCE", gradData.includes("PROFESSIONAL SUMMARY, EDUCATION, PROJECTS, EXPERIENCE"), gradData);
const gradActuary = roleGuidance(classifyRole("Graduate Actuarial Analyst"), "resume");
check("so does an early-career actuarial role", gradActuary.includes("EDUCATION, PROJECTS, EXPERIENCE"), gradActuary);
const gradSoftware = roleGuidance(classifyRole("Graduate Software Engineer"), "resume");
check("an early-career software role keeps EXPERIENCE first", gradSoftware.includes("EDUCATION, EXPERIENCE, PROJECTS"), gradSoftware);
// 18 October 2026: it was "..., PROJECTS, SKILLS, LEADERSHIP". His software
// resumes carry no LEADERSHIP section; his graduate programme ones do.
check("and no LEADERSHIP section", gradSoftware.includes("Section order for this reader: PROFESSIONAL SUMMARY, EDUCATION, EXPERIENCE, PROJECTS, SKILLS."), gradSoftware);
check("a paid role outside the field gets one line", gradData.includes("one line: its heading and one bullet"), gradData);
check("identity and OCR set-up stay off a data resume", gradData.includes("OCR stay off unless the ad is an IT, software or security role"), gradData);

console.log("the deterministic builder");
const built = buildResume("Graduate Data Analyst", index, [], "Datco", "Our 2027 graduate program wants SQL and data structures.");
const body = built.body ?? "";
const order = ["EDUCATION", "PROJECTS", "EXPERIENCE"].map((h) => body.split("\n").indexOf(h));
check("it puts EDUCATION, PROJECTS, EXPERIENCE in that order for a graduate data role", order.every((n, i) => n > 0 && (i === 0 || n > (order[i - 1] ?? 0))), body);
check("it uses the data summary", body.includes("Graduate who analyses data in Python and SQL."), body);
// 18 October 2026: it was "a graduate job title in the field stays line 2".
check("a data role's line 2 is the general headline, not the ad's title", body.split("\n")[1] === general, body.split("\n")[1] ?? "");
const programme = buildResume("2027 Graduate Program – Data & Analytics", index, [], "Datco", "");
check("a programme title gets the general headline", (programme.body ?? "").split("\n")[1] === general, (programme.body ?? "").split("\n")[1] ?? "");
check("the left-off block never renders", !/AutoApplyBot/.test(body), body);
check("a verified sentence in the third person is skipped", !THIRD_PERSON.test(body.split("\n").slice(3).join("\n")), body);
check("a sentence with a course-group code is skipped", !COURSE_GROUP.test(body), body);
const opsLines = body.split("\n");
const opsAt = opsLines.findIndex((l) => l.startsWith("Operations Coordinator"));
const opsBullets = opsLines.slice(opsAt + 1).findIndex((l) => !l.startsWith("- "));
check("a paid role outside the field gets one bullet", opsAt > 0 && opsBullets === 1, body);
check("the engineering role keeps its bullets on a data ad", /Software Engineer - Acme[\s\S]*\n- [^\n]+\n- /.test(body), body);
check("it carries the further-coursework line", /Further coursework: Data Structures and Algorithms \(COMP2521\)/.test(body), body);
check("every EDUCATION result carries its mark and no coursework does", !/Further coursework:[^\n]*\d{2} (?:HD|D|C)\b/.test(body), body);
const plain = buildResume("Chef de Partie", index, [], "Cafe");
check("an ad in no family keeps the old order", (plain.body ?? "").split("\n").indexOf("EXPERIENCE") < (plain.body ?? "").split("\n").indexOf("EDUCATION"), plain.body ?? "");

console.log("the door");
const ctx = documentContext(SOT, index.blocks, new Date("2026-10-16T12:00:00Z"));
const resume = (extra: string[]): string =>
  [
    "Test Person",
    "Data Analyst",
    "contact",
    "",
    "EXPERIENCE",
    "Software Engineer - Acme Systems (Acme Group), Homebush NSW (Jun 2026 - Aug 2026)",
    "- Built a client-facing reporting platform.",
    "- Built analytics dashboards and integrated external APIs.",
    "- Deployed to AWS.",
    "",
    "Operations Coordinator - Boxco Logistics, Western Sydney NSW (Nov 2025 - May 2026)",
    "- Trained and onboarded new employees in receiving protocols.",
    "",
    ...extra,
    "",
    "EDUCATION",
    "UNSW",
  ].join("\n");
const clean = resumeDocumentProblems(resume(["SKILLS", "Python, SQL"]), ctx);
check("a clean resume passes", clean.length === 0, clean.join(" | "));
const he = resumeDocumentProblems(resume(["PROFESSIONAL SUMMARY", "Graduate who tests what he builds."]), ctx);
check("he is refused", he.some((p) => p.includes("third person")), he.join(" | "));
const group = resumeDocumentProblems(resume(["PROJECTS", "Roster System - COMP3900 25T3 group w18a (Sep 2025 - Dec 2025)", "- Built a full-stack scheduling system with a five-person COMP3900 project team."]), ctx);
check("a course-group code is refused", group.some((p) => p.includes("course-group code")), group.join(" | "));
const na = resumeDocumentProblems(resume(["PROJECTS", "N/A"]), ctx);
check("PROJECTS N/A is refused", na.some((p) => p.includes("PROJECTS heading")), na.join(" | "));
check("an empty PROJECTS heading counts", emptyProjects(["X", "", "PROJECTS", "", "SKILLS", "Python"]));
check("a PROJECTS section with an entry does not", !emptyProjects(["PROJECTS", "Roster System (2025)", "- Built it."]));
const left = resumeDocumentProblems(resume(["PROJECTS", "AutoApplyBot - personal project", "- Built a tool that scraped job boards and generated cover letters for each one."]), ctx);
check("a left-off block on the page is refused by name", left.some((p) => p.includes("block:autoapply-tool")), left.join(" | "));
check("it is found by its name anywhere in a letter's prose", leftOffBlocksIn("I built AutoApplyBot last year.", ctx).join() === "block:autoapply-tool");
check("and not found where it is not named", leftOffBlocksIn("I built a roster system.", ctx).length === 0);
const job = {
  source_of_truth_blocks: ["block:acme-engineer", "block:autoapply-tool"],
  talking_points: [{ pain_point: "", evidence_block_id: "block:autoapply-tool", pitch: "" }],
} as unknown as JobOpportunity;
check("an evaluation citing a left-off block is named", leftOffCitations(job, index.leaveOff).join() === "block:autoapply-tool");
check("one that does not, is not", leftOffCitations({ ...job, source_of_truth_blocks: ["block:acme-engineer"], talking_points: [] } as unknown as JobOpportunity, index.leaveOff).length === 0);

console.log("refresh-sections");
const queued = [
  "Test Person",
  "IT INTERN",
  "contact",
  "",
  "PROFESSIONAL SUMMARY",
  "An old tailored summary that he wrote.",
  "",
  "EXPERIENCE",
  "Software Engineer - Acme Systems (Acme Group), Homebush NSW (Jun 2026 - Aug 2026)",
  "- Built a client-facing reporting platform.",
  "",
  "PROJECTS",
  "AutoApplyBot - personal project",
  "- Built a tool that scraped job boards and generated cover letters for each one.",
  "- Tools: React.",
  "",
  "LEADERSHIP",
  "Vice President, A Society, unpaid (2023 - 2024)",
  "- Ran events.",
  "",
  "EDUCATION",
  "Old education line.",
].join("\n");
const refreshed = refreshBody(queued, index, SOT, { title: "Data Analyst", company: "Datco", body: "SQL and data structures" });
check("the family summary replaces the old one", refreshed.text.includes("Graduate who analyses data in Python and SQL.") && !refreshed.text.includes("old tailored"), refreshed.text);
check("the left-off entry is gone, its bullets with it", !/AutoApplyBot|scraped job boards|Tools: React/.test(refreshed.text), refreshed.text);
check("and the PROJECTS heading it emptied", !refreshed.text.split("\n").includes("PROJECTS"), refreshed.text);
check("the rest of the page stays", refreshed.text.includes("LEADERSHIP\nVice President, A Society, unpaid (2023 - 2024)\n- Ran events."), refreshed.text);
// 18 October 2026: it was rebuilt to the ad's title, "Data Analyst".
check("line 2 is rebuilt", refreshed.text.split("\n")[1] === general, refreshed.text.split("\n")[1] ?? "");
check("the changes are reported", refreshed.summary && refreshed.headline && refreshed.leftOff.join() === "block:autoapply-tool");
const kept = removeLeftOffEntries(["Test Person", "Title", "contact", "", "PROJECTS", "Roster System - COMP3900 (2025)", "- Built it.", "", "AutoApplyBot - personal project", "- Built a tool."], index);
check("a section with other entries keeps its heading", kept.lines.includes("PROJECTS") && kept.lines.includes("Roster System - COMP3900 (2025)") && !kept.lines.some((l) => l.includes("AutoApplyBot")), kept.lines.join(" | "));
const naRefresh = refreshBody(["P", "T", "c", "", "PROJECTS", "N/A", "", "EDUCATION", "x"].join("\n"), index, SOT, null);
check("an N/A PROJECTS heading is removed", naRefresh.emptyProjects && !naRefresh.text.includes("PROJECTS"), naRefresh.text);

console.log("advice");
const advice = resumeAdvice(["A", "B", "C", "", "PROJECTS", "UNSW ECON2206 Econometrics Problem Set - Job Training (2025)", "- Estimated a regression."].join("\n"));
check("a problem set listed as a project is advised on", advice.some((a) => a.check === "problem-set"), JSON.stringify(advice));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
