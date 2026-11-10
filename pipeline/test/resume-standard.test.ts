// Resumes in his October style: a summary for the role, five to eight projects,
// a title he has held, and page one by kind of role.
//
// Task 11 of the smarter-applications plan (18 October 2026). Read against his
// own 14 and 15 October applications, Seeker's resumes differed in specific
// ways: the summary was one sentence repeated across a family (and rewritten
// over by refresh-sections), the projects were the same three or four
// everywhere, page one listed every paid role and a LEADERSHIP section on
// software roles, and line 2 copied the ad ("Graduate FY27"). What is checked
// here:
//
// - line 2 is a title the person has held, or their recorded general headline,
//   and never the ad's own title when a general headline exists;
// - a software reader's section order has no LEADERSHIP, a graduate programme's
//   may, and the page plans say so without naming anybody's employer;
// - a fresh summary (one written from research notes) is held to its record,
//   and refresh-sections leaves it alone;
// - an evaluation naming research notes is refused unless they are the notes on
//   file, and the research marker and the standard survive landing;
// - the writer is shown what the notes say to lead with and nothing else from
//   them: never the angle, which is a sentence a model wrote
//   (research/for-writers.ts, final review A, 22 October 2026).

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-resume-standard-"));
process.env.SEEKER_ROOT = root;

const { resumeHeadline, PROGRAMME_TITLE } = await import("../src/scoring/resume.js");
const { heldTitles, loadProfileIndex } = await import("../src/scoring/profile-index.js");
const { classifyRole, resumeSectionOrder, roleGuidance, FAMILIES, EARLY_CAREER_GUIDANCE } = await import("../src/role-families.js");
const { RESUME_BODY } = await import("../src/ai/instructions.js");
const { documentContext, resumeDocumentProblems, summaryEvidence, summaryProblems } = await import("../src/land/document-quality.js");
const { refreshBody } = await import("../src/refresh-resume-sections.js");
const { BatchRefused, inspectBatch, landEvaluations } = await import("../src/land/evaluations.js");
const { landResearchNotes } = await import("../src/land/research-notes.js");
const { DOCUMENT_STANDARD } = await import("../src/research/types.js");
const { resumeArgumentSection } = await import("../src/ai-score.js");
const { forWriters } = await import("../src/research/for-writers.js");
const { loadProfile } = await import("../src/profile.js");
type RoleResearchNotes = import("../src/research/types.js").RoleResearchNotes;
type JobOpportunity = import("../src/types.js").JobOpportunity;

// ---------------------------------------------------------------------------
// The scratch profile. It is realistic in the way that matters to the summary
// check: the words a summary must not claim ("led", "twelve", "engineer",
// "bank", "four years of commercial experience") ARE in USER.md, in a caution
// the person wrote to forbid the claim and in a project block the resume under
// test does not cite. The check is held to the evidence a resume uses, not to
// the file, so they must not ground anything (Task 11 fix round 1: against the
// whole file the check passed both sentences it exists to refuse).
// ---------------------------------------------------------------------------
const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
await mkdir(profileDir, { recursive: true });
for (const d of ["jobs", "raw", "resumes", "cover-letters"]) await mkdir(join(syncDir, d), { recursive: true });
const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Resume summary: Graduate developer who built reporting dashboards in TypeScript at Acme Systems, with professional software engineering experience on commercial platforms across years of study and paid work.",
  "- Resume headline, general: Computer Science and Actuarial Studies Graduate",
  "- Graduation: **December 2025.**",
  "- Resume contact line, copied verbatim:",
  "  `Ashfield, NSW 2131 | 0400 000 000 | test@example.com`",
  "",
  "> Never let the summary become a claim of four years of commercial experience as a software engineer,",
  "> or of leading a team of twelve engineers at a bank. Neither is true.",
  "",
  "## Education",
  "",
  "### University of New South Wales — Sydney, NSW",
  "",
  "Bachelor of Science (Computer Science) & Bachelor of Actuarial Studies.",
  "February 2022 – December 2025. Overall WAM 68.2 (Credit average).",
  "",
  "Selected results: Database Systems (COMP3311) 88 HD; Introductory Econometrics (ECON2206) 89 HD.",
  "",
  "Actuarial and finance coursework: Microeconomics 1 and Macroeconomics 1 (ECON1101, ECON1102), Mathematics for Actuarial Studies and Finance 1A and 1B (MATH1151, MATH1251).",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-acme",
  "- Role: Systems Developer — Acme Systems (Acme Group), Homebush NSW",
  "- Section: experience",
  "- Started: 1 June 2026 – 5 August 2026",
  "- Stack: TypeScript, React, AWS EC2, S3, n8n, Python 3, Next.js 15, React 18",
  "- Metrics (VERIFIED): built a client-facing reporting platform; built analytics dashboards and integrated external APIs; deployed to AWS using EC2 and S3; moved workflows onto self-hosted n8n; supported 25 client accounts.",
  "",
  "### block:work-boxco",
  "- Role: Operations Coordinator — Boxco Logistics, Western Sydney NSW (Nov 2025 – May 2026)",
  "- Section: experience",
  "- Metrics (VERIFIED): trained and onboarded new employees in receiving protocols.",
  "",
  "### block:study-capstone",
  "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
  "- Section: projects",
  "- Metrics (VERIFIED): built a full-stack scheduling system with a five-person COMP3900 project team.",
  "",
  "### block:study-tracker",
  "- Role: UNSW Software Engineering Project (COMP1531) — Task Tracker (Mar 2025 – Jun 2025)",
  "- Section: projects",
  "- Metrics (VERIFIED): led a twelve-person engineering team building a task tracker for a bank client over 4 sprints.",
  "",
  "### block:extra-tutoring",
  "- Role: Maths Tutor, A Tutoring Service, unpaid (2018 – 2020)",
  "- Section: leadership",
  "- Metrics (VERIFIED): tutored school students in mathematics for 6 years; taught 3 students at a time.",
  "",
  "### block:extra-society",
  "- Role: Treasurer, A Student Society, unpaid (2023 – 2024)",
  "- Section: leadership",
  "- Metrics (VERIFIED): ran events for members.",
  "",
].join("\n");
await writeFile(join(profileDir, "USER.md"), SOT, "utf8");
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "developer" } }),
  "utf8",
);
for (const id of ["ad-a", "ad-b", "ad-c", "ad-d"]) {
  await writeFile(
    join(syncDir, "raw", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Software Engineer",
      company: "RecordPoint",
      location: "Sydney",
      url: `https://example.com/${id}`,
      body: "We want a graduate who ships software.",
      scraped_at: "2026-10-18T00:00:00Z",
    }),
    "utf8",
  );
}
const profile = await loadProfile("t");
const index = await loadProfileIndex(profile.sotPath);

// ---------------------------------------------------------------------------
console.log("\nLine 2\n");
const held = ["Software Engineer", "Technology & Operations Coordinator", "Operations Support & Packer", "Sales Consultant"];
const general = "Computer Science and Actuarial Studies Graduate";
check("a software role gets the title he held", resumeHeadline("Graduate Software Engineer", "RecordPoint", { family: "software" }, general, held) === "Software Engineer");
check("an AI engineer role does too", resumeHeadline("AI Engineer, AI Services", "Westpac", { family: "data" }, general, held) === "Software Engineer");
check("a graduate programme gets the general headline", resumeHeadline("Graduate Program", "HUB24", { family: null }, general, held) === general);
check("a data analyst role gets the general headline", resumeHeadline("Workforce Data Analyst", "NDIA", { family: "data" }, general, held) === general);
check("a customer role is never his old sales title", resumeHeadline("Equities Customer Representative", "AUSIEX", { family: "client" }, general, held) === general);
check(
  "a software programme gets the general headline, not a job he holds",
  resumeHeadline("2027 Graduate Program - Software Engineering", "Macquarie", { family: "software" }, general, held) === general,
);
check("a data role titled developer gets the held title", resumeHeadline("Data Platform Developer", "X", { family: "data" }, general, held) === "Software Engineer");
check("a software role with no software title held gets the general headline", resumeHeadline("Software Engineer", "X", { family: "software" }, general, ["Operations Coordinator"]) === general);
check("never the ad's own title when a general headline exists", resumeHeadline("Customer Service Officer", "X", { family: "client" }, general, held) === general);
check("with no held titles passed it is the general headline", resumeHeadline("Software Engineer", "X", { family: "software" }, general) === general);
check(
  "with no general headline recorded it is the ad's title as before, held titles or not",
  resumeHeadline("Graduate Software Engineer", "X", { family: "software" }, "", held) === "Graduate Software Engineer",
);
check("a seniority word in the ad never reaches line 2 of a software role", !/Senior/.test(resumeHeadline("Senior Software Engineer", "X", { family: "software" }, general, held)));

check("PROGRAMME_TITLE is exported and names a programme", PROGRAMME_TITLE.test("2027 Graduate Program - Technology"));
check("and a Program Manager is a job, not a programme", !PROGRAMME_TITLE.test("Program Manager"));
check("the held titles are the title part of each paid role", JSON.stringify(heldTitles(index)) === JSON.stringify(["Systems Developer", "Operations Coordinator"]), JSON.stringify(heldTitles(index)));
check("projects and leadership are not held titles", !heldTitles(index).some((t) => /Capstone|Treasurer/.test(t)));

// ---------------------------------------------------------------------------
console.log("\nSection order\n");
const order = (title: string): string[] | null => resumeSectionOrder(classifyRole(title, "", ""));
check("software early-career gets no LEADERSHIP", !order("Graduate Software Engineer")?.includes("LEADERSHIP"), JSON.stringify(order("Graduate Software Engineer")));
check("a software role that is not early-career gets none", !order("Software Engineer")?.includes("LEADERSHIP"));
check("a graduate programme may", order("2027 Graduate Program - Actuarial")?.includes("LEADERSHIP") === true, JSON.stringify(order("2027 Graduate Program - Actuarial")));
check("so may a software internship, which is a programme", order("Software Engineering Internship")?.includes("LEADERSHIP") === true, JSON.stringify(order("Software Engineering Internship")));
check("an early-career client role keeps it", order("Graduate Customer Service Officer")?.includes("LEADERSHIP") === true, JSON.stringify(order("Graduate Customer Service Officer")));
check("an early-career data role keeps it", order("Graduate Data Analyst")?.includes("LEADERSHIP") === true, JSON.stringify(order("Graduate Data Analyst")));
check("classifyRole says which titles are programmes", classifyRole("2027 Graduate Program - Technology").programme && !classifyRole("Graduate Software Engineer").programme);

// The deterministic builder shares the order and the headline, so both routes
// put the same thing on page one.
{
  const { buildResume } = await import("../src/scoring/resume.js");
  const built = (title: string, body = ""): string => {
    const result = buildResume(title, index, [], "Co", body);
    return result.body ?? "";
  };
  const software = built("Graduate Software Engineer");
  check("the builder gives a software job a title held on line 2", software.split("\n")[1] === "Systems Developer", software.split("\n")[1] ?? "");
  check("and no LEADERSHIP section", !software.split("\n").includes("LEADERSHIP"), software);
  check("a software programme keeps LEADERSHIP", built("2027 Graduate Program - Software Engineering").split("\n").includes("LEADERSHIP"));
  check("so does an early-career client job", built("Graduate Customer Service Officer").split("\n").includes("LEADERSHIP"));
  check("and a role in no family, as before", built("Chef de Partie").split("\n").includes("LEADERSHIP"));

  // `blockIds` is the audit trail of what was printed (the block mirror and
  // stale.ts read it). A society block built and then left off the page for a
  // software job would say the resume rests on evidence it does not carry.
  const result = (title: string): { body: string; blockIds: string[] } => {
    const r = buildResume(title, index, [], "Co", "");
    if (!("blockIds" in r) || r.body === null) throw new Error(`no resume for ${title}`);
    return { body: r.body, blockIds: r.blockIds };
  };
  const softwareJob = result("Graduate Software Engineer");
  check("the builder records no LEADERSHIP block it does not print", !softwareJob.blockIds.includes("block:extra-society") && !/Student Society/.test(softwareJob.body), JSON.stringify(softwareJob.blockIds));
  const clientJob = result("Graduate Customer Service Officer");
  check("and records it on a job that prints it", clientJob.blockIds.includes("block:extra-society") && /Student Society/.test(clientJob.body), JSON.stringify(clientJob.blockIds));
  const programmeJob = result("2027 Graduate Program - Software Engineering");
  check("a software programme prints and records it", programmeJob.blockIds.includes("block:extra-society") && /Student Society/.test(programmeJob.body), JSON.stringify(programmeJob.blockIds));
}

// A qualifier on a title is part of the title. "Software Engineer (Intern)" is
// not a "Software Engineer", and line 2 printing the shorter one would promote
// the role (guardrail 6). Only a trailing date range is cut.
{
  const heldPath = join(root, "held-titles-USER.md");
  await writeFile(
    heldPath,
    [
      "# USER.md",
      "",
      "## Operator Profile",
      "",
      "- Name: Held Titles",
      "",
      "## Achievement Blocks",
      "",
      "### block:work-intern",
      "- Role: Software Engineer (Intern) — Acme Systems, Sydney NSW (Jan 2024 – Mar 2024)",
      "- Section: experience",
      "- Metrics (VERIFIED): built a thing.",
      "",
      "### block:work-freelance",
      "- Role: Freelance Developer (Jan 2022 - Dec 2022)",
      "- Section: experience",
      "- Metrics (VERIFIED): built another thing.",
      "",
      "### block:work-data",
      "- Role: Data Developer — Beta Co (2023 - present)",
      "- Section: experience",
      "- Metrics (VERIFIED): built a third thing.",
      "",
      "### block:work-junior",
      "- Role: Junior Analyst (Part-time) — Gamma Pty Ltd, Sydney NSW (Jun 2021 – Dec 2021)",
      "- Section: experience",
      "- Metrics (VERIFIED): analysed a fourth thing.",
      "",
    ].join("\n"),
    "utf8",
  );
  const heldIndex = await loadProfileIndex(heldPath);
  const titles = heldTitles(heldIndex);
  check("a qualifier stays in the title", titles.includes("Software Engineer (Intern)") && !titles.includes("Software Engineer"), JSON.stringify(titles));
  check("so does a part-time marker", titles.includes("Junior Analyst (Part-time)"), JSON.stringify(titles));
  check("a trailing date range is cut, dash and all", titles.includes("Freelance Developer") && titles.includes("Data Developer"), JSON.stringify(titles));
  check(
    "line 2 prints the title as held, qualifier included",
    resumeHeadline("Graduate Software Engineer", "Co", { family: "software" }, general, titles) === "Software Engineer (Intern)",
    resumeHeadline("Graduate Software Engineer", "Co", { family: "software" }, general, titles),
  );
}

// ---------------------------------------------------------------------------
console.log("\nThe page plans\n");
const guidance = (title: string): string => roleGuidance(classifyRole(title, "", ""), "resume");
const planOf = (id: string): string => FAMILIES.find((f) => f.id === id)?.pagePlan.join("\n") ?? "";
const flat = (s: string): string => s.replace(/\s+/g, " ");
check("software keeps only paid roles in software or technology", /only[^.]*software or technology/i.test(flat(planOf("software"))), planOf("software"));
check("and always the most recent paid role, which the door requires", /most recent paid role/i.test(flat(planOf("software"))), planOf("software"));
check("software has no LEADERSHIP", /LEADERSHIP/.test(planOf("software")) && /no LEADERSHIP|leave (?:it )?off/i.test(flat(planOf("software"))), planOf("software"));
check("data keeps the technical roles and an older one only where the example has one", /example/i.test(planOf("data")) && /technical/i.test(planOf("data")), planOf("data"));
for (const id of ["software", "data", "finance", "insurance"]) {
  check(`${id} asks for five to eight projects`, /PROJECTS: five to eight/.test(planOf(id)) && !/PROJECTS: three or four/.test(planOf(id)), planOf(id));
}
for (const id of ["finance", "insurance"]) {
  check(`${id} keeps every paid role`, /every paid role/i.test(planOf(id)), planOf(id));
}
for (const id of ["client", "operations"]) {
  check(`${id} keeps every paid role on one page`, /every paid role/i.test(planOf(id)) && /One page/.test(planOf(id)), planOf(id));
}
check(
  "no page plan, guidance line or instruction names an employer or a project",
  !/Harbourline|Wattle|Riverbend|\bHouse\b|Rotary|Macquarie|\bRBA\b|JobAutoApp|Super Compare|Job-Forge/.test(
    JSON.stringify(FAMILIES) + EARLY_CAREER_GUIDANCE.join("\n") + RESUME_BODY,
  ),
);
const softwareGuidance = guidance("Software Engineer");
check("SKILLS is two or three plain lines", /SKILLS: two or three plain lines/.test(softwareGuidance) && !softwareGuidance.includes("Group SKILLS as"), softwareGuidance);
check("and the guidance says what to lead with", /lead with: /.test(softwareGuidance), softwareGuidance);
const gradSoftware = guidance("Graduate Software Engineer");
check("an early-career software reader is told LEADERSHIP only where the order has it", /only where the section order for this reader lists LEADERSHIP/.test(gradSoftware), gradSoftware);
const programme = guidance("2027 Graduate Program - Software Engineering");
check("a graduate programme keeps every paid role and may carry LEADERSHIP", /graduate programme/i.test(programme) && /every paid role/i.test(programme), programme);
check("data guidance keeps the one-line rule for a role outside the field", guidance("Graduate Data Analyst").includes("one line: its heading and one bullet"));

check("the instruction asks for five to eight projects", /five to eight/.test(flat(RESUME_BODY)));
check("and a summary whose every clause rests on something given", /every clause[^.]*rests on/i.test(flat(RESUME_BODY)));
check("and SKILLS in two or three plain lines with no labels", /two or three plain lines with no labels/i.test(flat(RESUME_BODY)));
check("and the page plan decides which paid roles appear", /page plan[^.]*which paid roles/i.test(flat(RESUME_BODY)) || /which paid roles appear/i.test(flat(RESUME_BODY)));
check("line 2 is still given, not mirrored", RESUME_BODY.includes("[the target title, verbatim, exactly as given to you]"));
check(
  "the summary instruction tells the writer what its figures are checked against",
  /figure[^.]*must be a figure they state/i.test(flat(RESUME_BODY)) && /eight months is not eight years/.test(flat(RESUME_BODY)) && /a decade" of experience states no figure/.test(flat(RESUME_BODY)),
  flat(RESUME_BODY).slice(flat(RESUME_BODY).indexOf("PROFESSIONAL SUMMARY"), flat(RESUME_BODY).indexOf("PROFESSIONAL SUMMARY") + 900),
);
// Round 5: the example is invented. Round 4 quoted "10-year lagged" from one
// person's econometrics block in an instruction every profile's writer is shown,
// and a shared file may say nothing about any candidate.
check(
  "and that years come only from the recorded summary or a paid role, never a compound such as \"a 5-year plan\" (rounds 4 and 5)",
  /figure of years[^.]*only where the recorded summary or a paid role states/i.test(flat(RESUME_BODY)) && /"a 5-year plan"/.test(flat(RESUME_BODY)) && !/lagged/i.test(RESUME_BODY),
  flat(RESUME_BODY).slice(flat(RESUME_BODY).indexOf("PROFESSIONAL SUMMARY"), flat(RESUME_BODY).indexOf("PROFESSIONAL SUMMARY") + 1400),
);

// ---------------------------------------------------------------------------
console.log("\nThe summary\n");
const resumeWithSummary = (summary: string): string =>
  [
    "Test Person",
    "Computer Science and Actuarial Studies Graduate",
    "Ashfield, NSW 2131 | 0400 000 000 | test@example.com",
    "",
    "PROFESSIONAL SUMMARY",
    summary,
    "",
    "EXPERIENCE",
    "Systems Developer - Acme Systems (Acme Group), Homebush NSW (Jun 2026 - Aug 2026)",
    "- Built a client-facing reporting platform.",
    "- Built analytics dashboards and integrated external APIs.",
    "- Deployed to AWS.",
    "",
    "Operations Coordinator - Boxco Logistics, Western Sydney NSW (Nov 2025 - May 2026)",
    "- Trained and onboarded new employees in receiving protocols.",
    "",
    "PROJECTS",
    "UNSW Capstone Project - Roster Management System (Sep 2025 - Dec 2025)",
    "- Built a full-stack scheduling system with a five-person COMP3900 project team.",
    "",
    "SKILLS",
    "TypeScript, React",
    "",
    "EDUCATION",
    "University of New South Wales",
  ].join("\n");
const ctx = documentContext(SOT, index.blocks, new Date("2026-10-18T12:00:00Z"));
// What a resume that cites the Acme block is held to: that block, the recorded
// summary, the education lines and the availability and work rights. Not the file.
const CITED = ["block:work-acme"];
const evidence = summaryEvidence(ctx, CITED);
const refusals = (summary: string, cited: readonly string[] = CITED): string[] =>
  summaryProblems(resumeWithSummary(summary), summaryEvidence(ctx, cited));

check(
  "the forbidden words really are in USER.md, outside what the resume cites",
  /twelve/.test(SOT) && /four years/.test(SOT) && /\bled\b/.test(SOT) && /\bbank\b/.test(SOT) && !/twelve|four years|\bled\b|\bbank\b/.test(evidence.record),
  evidence.record,
);
check("an invented summary clause is refused on a fresh resume", refusals("Led a team of twelve engineers at a bank.").length === 1, JSON.stringify(refusals("Led a team of twelve engineers at a bank.")));
check(
  "so is a claim USER.md's own caution forbids",
  refusals("Four years of commercial experience as a software engineer.").length === 1,
  JSON.stringify(refusals("Four years of commercial experience as a software engineer.")),
);
check(
  "a number written as a word is a number: the reason names it",
  /twelve engineers/.test(refusals("Led a team of twelve engineers at a bank.").join(" ")) && /four years/i.test(refusals("Four years of commercial experience as a software engineer.").join(" ")),
);
check("a level word the evidence never uses is refused on its own", refusals("Led a team of developers at Acme Systems.").length === 1, JSON.stringify(refusals("Led a team of developers at Acme Systems.")));
check("so is a number word with every other word grounded", refusals("Developer at Acme Systems for three years.").length === 1, JSON.stringify(refusals("Developer at Acme Systems for three years.")));
check("one that rests on the record is not", refusals("Graduate developer who built reporting dashboards in TypeScript.").length === 0, JSON.stringify(refusals("Graduate developer who built reporting dashboards in TypeScript.")));
check("only the sentence that fails is named", refusals("Built analytics dashboards in TypeScript. Led a team of twelve engineers at a bank.").length === 1);
check(
  "a number word the cited blocks state is backed, as a digit is",
  refusals("Built a scheduling system with a five-person team.", [...CITED, "block:study-capstone"]).length === 0,
  JSON.stringify(refusals("Built a scheduling system with a five-person team.", [...CITED, "block:study-capstone"])),
);
check("and is refused when the block that states it is not cited", refusals("Built a scheduling system with a five-person team.").length === 1, JSON.stringify(refusals("Built a scheduling system with a five-person team.")));
check(
  "a level word is backed by a cited block that uses it",
  !refusals("Led developers building a task tracker.", [...CITED, "block:study-tracker"]).some((p) => /level the record never claims/.test(p)),
  JSON.stringify(refusals("Led developers building a task tracker.", [...CITED, "block:study-tracker"])),
);
check("\"one\" counting nothing is not a number", refusals("Graduate developer who built one of the dashboards in TypeScript.").length === 0, JSON.stringify(refusals("Graduate developer who built one of the dashboards in TypeScript.")));
check("the recorded summary is evidence too", refusals("Graduate developer who built reporting dashboards in TypeScript at Acme Systems.").length === 0);
check("so is its wording: the claims below are grounded word for word, and only their figures can refuse them", refusals("Developer with professional software engineering experience on commercial platforms.").length === 0);

// Round 2: a figure must be a stand-alone figure the evidence states, in digits
// or in words, and a digit inside an identifier or a course is no figure. The
// scratch record has "EC2", "S3" and "n8n" in the cited block, "Microeconomics 1"
// in the education lines and a stray "4" in a block the resume does not cite.
check(
  "the digits that must back nothing really are in the evidence, inside identifiers and a course",
  /EC2/.test(evidence.record) && /\bS3\b/.test(evidence.record) && /n8n/.test(evidence.record) && /Microeconomics 1 and/.test(evidence.record) && !/\b4\b/.test(evidence.record) && /\b4 sprints/.test(SOT),
  evidence.record,
);
for (const [word, via] of [["eight", "n8n"], ["three", "S3"], ["two", "EC2"], ["one", "Microeconomics 1"], ["one", "1A"]] as const) {
  const claim = `Developer with ${word} ${word === "one" ? "year" : "years"} of professional experience.`;
  const problems = refusals(claim);
  check(
    `"${claim}" is refused for its figure alone: ${via} states none`,
    problems.length === 1 && /figure the record does not state/.test(problems[0] ?? "") && !/unsupported words/.test(problems[0] ?? ""),
    JSON.stringify(problems),
  );
}
check(
  "so is the same claim in digits, with a 4 in USER.md outside what the resume cites",
  refusals("Developer with 4 years of commercial software engineering experience.").length === 1 &&
    /figure the record does not state: 4/.test(refusals("Developer with 4 years of commercial software engineering experience.").join(" ")),
  JSON.stringify(refusals("Developer with 4 years of commercial software engineering experience.")),
);
check("and 8 in digits, whatever n8n holds", refusals("Developer with 8 years of professional experience.").length === 1);
check("and 1 in digits, whatever Microeconomics 1 and 1A hold", refusals("Developer with 1 year of professional experience.").length === 1);
check("and 3 and 2, whatever S3 and EC2 hold", refusals("Developer with 3 years of professional experience.").length === 1 && refusals("Developer with 2 years of professional experience.").length === 1);
check("a figure in an identifier written in the summary is no claim", refusals("Developer who deployed to AWS EC2 and S3 and built workflows in n8n.").length === 0, JSON.stringify(refusals("Developer who deployed to AWS EC2 and S3 and built workflows in n8n.")));
check("a real figure a cited block states passes, in digits", refusals("Developer who supported 25 client accounts.").length === 0, JSON.stringify(refusals("Developer who supported 25 client accounts.")));
check("and in words", refusals("Developer who supported twenty-five client accounts.").length === 0, JSON.stringify(refusals("Developer who supported twenty-five client accounts.")));
check(
  "a figure the block states in words backs the digits, and the reverse",
  refusals("Built a scheduling system with a 5-person team.", [...CITED, "block:study-capstone"]).length === 0,
  JSON.stringify(refusals("Built a scheduling system with a 5-person team.", [...CITED, "block:study-capstone"])),
);
check("the stray 4 is refused, so a figure is held to the cited blocks", refusals("Developer who supported 4 client accounts.").length === 1);
check("a year the education lines state is a figure", refusals("Graduate developer, December 2025.").length === 0, JSON.stringify(refusals("Graduate developer, December 2025.")));
check("a decimal the education lines state is a figure", refusals("Graduate developer with a 68.2 WAM.").length === 0, JSON.stringify(refusals("Graduate developer with a 68.2 WAM.")));
check("a year no line states is not", refusals("Graduate developer, December 2024.").length === 1);
check("a control: an honest summary with a stated figure and no claim passes", refusals("Graduate developer who built reporting dashboards in TypeScript and supported 25 client accounts.").length === 0, JSON.stringify(refusals("Graduate developer who built reporting dashboards in TypeScript and supported 25 client accounts.")));
check("the same through resumeDocumentProblems", resumeDocumentProblems(resumeWithSummary("Developer with 8 years of professional experience."), ctx, "", { fresh: { cited: CITED } }).some((p) => /figure the record does not state: 8/.test(p)));
check("a resume with no summary has nothing to refuse", summaryProblems(resumeWithSummary("x").replace(/PROFESSIONAL SUMMARY\nx\n\n/, ""), evidence).length === 0);
const invented = resumeWithSummary("Led a team of twelve engineers at a bank.");
check("resumeDocumentProblems does not check it by default, so score-time resumes and validate are unaffected", !resumeDocumentProblems(invented, ctx).some((p) => /summary/i.test(p)), resumeDocumentProblems(invented, ctx).join(" | "));
check("and checks it when the resume is fresh", resumeDocumentProblems(invented, ctx, "", { fresh: { cited: CITED } }).some((p) => /summary/i.test(p)), resumeDocumentProblems(invented, ctx, "", { fresh: { cited: CITED } }).join(" | "));
const clean = resumeWithSummary("Graduate developer who built reporting dashboards in TypeScript.");
check("a clean fresh resume passes", resumeDocumentProblems(clean, ctx, "", { fresh: { cited: CITED } }).length === 0, resumeDocumentProblems(clean, ctx, "", { fresh: { cited: CITED } }).join(" | "));

const long = [
  "Test Person",
  "Computer Science and Actuarial Studies Graduate",
  "contact",
  "",
  "EXPERIENCE",
  "Systems Developer - Acme Systems (Acme Group), Homebush NSW (Jun 2026 - Aug 2026)",
  ...Array.from({ length: 100 }, () => "- Built analytics dashboards."),
].join("\n");
check(
  "the length message asks for five to eight projects with one or two bullets each",
  resumeDocumentProblems(long, ctx).some((p) => p.includes("five to eight projects with one or two bullets each")),
  resumeDocumentProblems(long, ctx).join(" | "),
);

// ---------------------------------------------------------------------------
console.log("\nrefresh-sections\n");
const queued = (summary: string): string =>
  [
    "Test Person",
    "Graduate Software Engineer",
    "contact",
    "",
    "PROFESSIONAL SUMMARY",
    summary,
    "",
    "EXPERIENCE",
    "Systems Developer - Acme Systems (Acme Group), Homebush NSW (Jun 2026 - Aug 2026)",
    "- Built a client-facing reporting platform.",
    "",
    "EDUCATION",
    "Old education line.",
  ].join("\n");
const ad = { title: "Graduate Software Engineer", company: "RecordPoint", body: "We want a graduate who ships software." };
const tailored = "Developer who built reporting dashboards for a records platform.";
const fresh = refreshBody(queued(tailored), index, SOT, ad, { research_digest: "abcd1234abcd1234" });
check("a refresh leaves a fresh summary alone", fresh.summary === false && fresh.text.includes(tailored), fresh.text);
check("and still refreshes EDUCATION", fresh.education === true && !fresh.text.includes("Old education line."), fresh.text);
check("and rebuilds line 2 from a title held", fresh.headline === true && fresh.text.split("\n")[1] === "Systems Developer", fresh.text.split("\n")[1] ?? "");
const old = refreshBody(queued(tailored), index, SOT, ad, null);
check("and still replaces an old one", old.summary === true && !old.text.includes(tailored) && old.text.includes(index.resumeSummary), old.text);
check("a caller that passes no job replaces it too", refreshBody(queued(tailored), index, SOT, ad).summary === true);
check("a job with no research digest replaces it", refreshBody(queued(tailored), index, SOT, ad, {}).summary === true);
check("an empty research digest counts as none", refreshBody(queued(tailored), index, SOT, ad, { research_digest: "" }).summary === true);
const freshNoSummary = refreshBody(queued(tailored).replace(/PROFESSIONAL SUMMARY\n[^\n]*\n\n/, ""), index, SOT, ad, { research_digest: "abcd1234abcd1234" });
check("a fresh resume with no summary is not given one", freshNoSummary.summary === false && !freshNoSummary.text.includes("PROFESSIONAL SUMMARY"), freshNoSummary.text);

// ---------------------------------------------------------------------------
console.log("\nThe door and the research marker\n");
const notesFor = async (id: string): Promise<RoleResearchNotes> =>
  landResearchNotes(profile, {
    id,
    company: "RecordPoint",
    job_title: "Graduate Software Engineer",
    standard: DOCUMENT_STANDARD,
    written_at: "2026-10-18T01:00:00Z",
    written_by: "api-key:gpt-5.5",
    researchable: false,
    summary: "The advertisement is for a graduate developer role.",
    angle: "The advertisement describes a graduate role building internal tooling for a records platform.",
    angle_fact_ids: [],
    facts: [],
    lead_with: ["block:work-acme", "block:study-capstone"],
    gaps: ["The advertisement asks for Kubernetes and nothing recorded shows it."],
    interview_prep: ["Be ready to explain how the platform was deployed."],
  });
const jobFor = (id: string, extra: Partial<JobOpportunity>): unknown => ({
  job: {
    id,
    fitness_score: 10,
    gap_analysis: "nothing",
    source_of_truth_blocks: ["block:work-acme"],
    talking_points: [
      { pain_point: "a", evidence_block_id: "block:work-acme", pitch: "built a reporting platform" },
      { pain_point: "b", evidence_block_id: "block:work-acme", pitch: "built a reporting platform" },
      { pain_point: "c", evidence_block_id: "block:work-acme", pitch: "built a reporting platform" },
    ],
    scored_by: "api-key:test",
    ...extra,
  },
});
const refusedWith = async (entry: unknown, pattern: RegExp): Promise<boolean> => {
  try {
    await landEvaluations(profile, [entry as never]);
    return false;
  } catch (err: unknown) {
    return err instanceof BatchRefused && pattern.test(err.message);
  }
};
check("a research_digest with no notes on file is refused", await refusedWith(jobFor("ad-a", { research_digest: "0000000000000000" }), /research/i));
const notesB = await notesFor("ad-b");
check("so is one that is not the digest of the notes on file", await refusedWith(jobFor("ad-b", { research_digest: "0000000000000000" }), /research/i));
check("and inspectBatch reports it, naming the role, so ai-score can drop that one", (await inspectBatch(profile, [jobFor("ad-b", { research_digest: "0000000000000000" }) as never])).some((p) => p.startsWith("ad-b:") && /research/i.test(p)));
const landed = await landEvaluations(profile, [jobFor("ad-b", { research_digest: notesB.digest, documents_standard: DOCUMENT_STANDARD }) as never]);
check("an entry carrying the landed notes' digest is written", landed.written === 1);
const record = JSON.parse(await readFile(join(syncDir, "jobs", "ad-b.json"), "utf8")) as JobOpportunity;
check("with research_digest and documents_standard intact", record.research_digest === notesB.digest && record.documents_standard === DOCUMENT_STANDARD, JSON.stringify(record));
check("inspectBatch has nothing to say about it", (await inspectBatch(profile, [jobFor("ad-b", { research_digest: notesB.digest }) as never])).length === 0);
const plain = await landEvaluations(profile, [jobFor("ad-c", {}) as never]);
const plainRecord = JSON.parse(await readFile(join(syncDir, "jobs", "ad-c.json"), "utf8")) as JobOpportunity;
check("an entry with no research marker lands as it always did, and carries none", plain.written === 1 && plainRecord.research_digest === undefined && plainRecord.documents_standard === undefined);

const withResume = (id: string, summary: string, extra: Partial<JobOpportunity>): unknown => ({
  job: { ...(jobFor(id, { fitness_score: 70, ...extra }) as { job: object }).job, job_title: "Graduate Software Engineer" },
  resume: resumeWithSummary(summary),
});
const freshProblems = await inspectBatch(profile, [withResume("ad-b", "Led a team of twelve engineers at a bank.", { research_digest: notesB.digest }) as never]);
check("a fresh resume with an invented summary clause is refused at the door", freshProblems.some((p) => /summary/i.test(p) && p.startsWith("ad-b:")), freshProblems.join(" | "));
const oldProblems = await inspectBatch(profile, [withResume("ad-b", "Led a team of twelve engineers at a bank.", {}) as never]);
check("the same resume without a research marker is not held to it, so score-time resumes are unaffected", !oldProblems.some((p) => /summary/i.test(p)), oldProblems.join(" | "));
check("a fresh resume whose summary rests on the record has no problem of that kind", !(await inspectBatch(profile, [withResume("ad-b", "Graduate developer who built reporting dashboards in TypeScript.", { research_digest: notesB.digest }) as never])).some((p) => /summary/i.test(p)));

// The landing door itself, not only inspectBatch: a fresh resume is held to its
// summary there too, and one that rests on the record lands with its marker.
const notesD = await notesFor("ad-d");
check(
  "landEvaluations refuses a fresh resume whose summary invents a clause",
  await refusedWith(withResume("ad-d", "Led a team of twelve engineers at a bank.", { research_digest: notesD.digest }), /summary/i),
);
const cleanLanded = await landEvaluations(profile, [
  withResume("ad-d", "Graduate developer who built reporting dashboards in TypeScript.", {
    research_digest: notesD.digest,
    documents_standard: DOCUMENT_STANDARD,
  }) as never,
]);
const cleanRecord = JSON.parse(await readFile(join(syncDir, "jobs", "ad-d.json"), "utf8")) as JobOpportunity;
const cleanText = await readFile(join(syncDir, "resumes", "ad-d.txt"), "utf8");
check(
  "one that rests on the record lands, with the marker, the standard and its summary intact",
  cleanLanded.tailored === 1 &&
    cleanRecord.research_digest === notesD.digest &&
    cleanRecord.documents_standard === DOCUMENT_STANDARD &&
    cleanText.includes("Graduate developer who built reporting dashboards in TypeScript."),
  JSON.stringify(cleanLanded.lines),
);

// Round 3: a figure counting years, months, people or a percentage must find the
// same figure counting the same unit; glued forms are figures; a vague quantity
// of years is no figure; and a version on its own line in a stack is no figure.
{
  // Hand-made evidence: the wording of the claims, grounded, plus one line. Only
  // the figure and its unit can then refuse a sentence. The line stands where a
  // paid role or a recorded summary would (round 4: only those may state a
  // figure of years), so what is tested here is the figure and its unit.
  const WORDING = "Developer with professional software engineering experience on commercial platforms across years.";
  const against = (line: string, summary: string): string[] =>
    summaryProblems(resumeWithSummary(summary), { record: `${line}\n${WORDING}`, years: line });
  const figureOnly = (problems: string[]): boolean =>
    problems.length === 1 && /figure the record does not state/.test(problems[0] ?? "") && !/unsupported words/.test(problems[0] ?? "");

  for (const line of ["Migrated the workflows over eight months.", "Wrote eight Jest test suites.", "Worked alongside eight engineers.", "Supported eight students.", "Won 8 awards."]) {
    check(`"eight years" is not backed by "${line}"`, figureOnly(against(line, "Developer with eight years of professional experience.")), JSON.stringify(against(line, "Developer with eight years of professional experience.")));
    check(`nor "8 years" by "${line}"`, figureOnly(against(line, "Developer with 8 years of professional experience.")), JSON.stringify(against(line, "Developer with 8 years of professional experience.")));
  }
  check("and is backed by eight years", against("Tutored for eight years.", "Developer with eight years of professional experience.").length === 0, JSON.stringify(against("Tutored for eight years.", "Developer with eight years of professional experience.")));
  check("in digits for words", against("Tutored for 8 years.", "Developer with eight years of professional experience.").length === 0, JSON.stringify(against("Tutored for 8 years.", "Developer with eight years of professional experience.")));
  // Round 4 (20 October 2026) reverses this one. It passed in round 3 as
  // "singular for plural"; an "8-year placement" is a compound adjective, which
  // describes the placement and states no duration of anybody's experience.
  check("but an 8-year placement states no eight years (round 4)", figureOnly(against("An 8-year placement.", "Developer with eight years of professional experience.")), JSON.stringify(against("An 8-year placement.", "Developer with eight years of professional experience.")));
  // Each of the next two is refused by one rule alone: a hyphen with a count of
  // one, and a singular count above one with no hyphen.
  check("nor does a 1-year contract state one year", figureOnly(against("Worked on a 1-year contract.", "Developer with one year of professional experience.")), JSON.stringify(against("Worked on a 1-year contract.", "Developer with one year of professional experience.")));
  check("nor an 8 year placement, unhyphenated", figureOnly(against("An 8 year placement.", "Developer with eight years of professional experience.")), JSON.stringify(against("An 8 year placement.", "Developer with eight years of professional experience.")));
  check("while one year is a duration", against("Worked for one year.", "Developer with 1 year of professional experience.").length === 0, JSON.stringify(against("Worked for one year.", "Developer with 1 year of professional experience.")));
  check("and so is a glued plural", against("Worked there 6yrs.", "Developer with six years of professional experience.").length === 0, JSON.stringify(against("Worked there 6yrs.", "Developer with six years of professional experience.")));
  check("school years are not a duration", against("Tutored Years 7 to 12 students.", "Developer who tutored Years 7 to 12 students.").length === 0, JSON.stringify(against("Tutored Years 7 to 12 students.", "Developer who tutored Years 7 to 12 students.")));

  // Round 5: "a year" is 1, "a year and a half" 1.5, "half a year" 0.5 and
  // "year-long" 1, each held to the same rule as "N years".
  const backs = (line: string, summary: string): boolean => against(line, summary).length === 0;
  check("a year is backed by a year", backs("Worked there for a year.", "Developer with a year of professional experience."), JSON.stringify(against("Worked there for a year.", "Developer with a year of professional experience.")));
  check("and by one year and 1 year", backs("Worked there for one year.", "Developer with a year of professional experience.") && backs("Worked there for 1 year.", "Developer with a full year of professional experience."));
  check("and backs them in turn", backs("Worked there for a year.", "Developer with 1 year of professional experience.") && backs("Worked there for a year.", "Developer with one year of professional experience."));
  check("a year and a half is 1.5 years", backs("Worked there for 1.5 years.", "Developer with a year and a half of professional experience.") && backs("Worked there for a year and a half.", "Developer with 1.5 years of professional experience."));
  check("and is not a year", figureOnly(against("Worked there for a year.", "Developer with a year and a half of professional experience.")), JSON.stringify(against("Worked there for a year.", "Developer with a year and a half of professional experience.")));
  check("nor is a year a year and a half", figureOnly(against("Worked there for a year and a half.", "Developer with a year of professional experience.")), JSON.stringify(against("Worked there for a year and a half.", "Developer with a year of professional experience.")));
  check("half a year is 0.5 years", backs("Worked there for 0.5 years.", "Developer with half a year of professional experience.") && figureOnly(against("Worked there for a year.", "Developer with half a year of professional experience.")));
  check("and six months is not half a year: months are another unit", figureOnly(against("Worked there for six months.", "Developer with half a year of professional experience.")));
  check("a year-long career is a year", backs("Worked there for a year.", "Developer with a year-long career in professional software engineering."), JSON.stringify(against("Worked there for a year.", "Developer with a year-long career in professional software engineering.")));
  check("but a year-long placement is a compound and states no year", figureOnly(against("Completed a year-long placement.", "Developer with a year of professional experience.")), JSON.stringify(against("Completed a year-long placement.", "Developer with a year of professional experience.")));
  for (const [line, summary] of [
    ["Saved $5,000 a year.", "Developer who saved $5,000 a year."],
    ["Reported to the board twice a year.", "Developer who reported to the board twice a year."],
    ["Grew sales 20% a year.", "Developer who grew sales 20% a year."],
    ["Grew year-on-year sales.", "Developer who grew a year-on-year sales figure."],
    ["Wrote a year-end report.", "Developer who wrote a year-end report."],
    ["Tutored a Year 12 student.", "Developer who tutored a Year 12 student."],
  ] as const) {
    // Nothing may state years here, so only not reading "a year" as one lets it pass.
    const problems = summaryProblems(resumeWithSummary(summary), { record: `${line}\n${WORDING}`, years: "" });
    check(`a rate or a school year is no figure of years: "${summary}"`, problems.length === 0, JSON.stringify(problems));
  }
  check("the same figure and unit pass for months", against("Migrated the workflows over eight months.", "Migrated workflows over 8 months.").length === 0, JSON.stringify(against("Migrated the workflows over eight months.", "Migrated workflows over 8 months.")));
  check("and for engineers", against("Worked alongside eight engineers.", "Developer who worked alongside 8 engineers.").length === 0, JSON.stringify(against("Worked alongside eight engineers.", "Developer who worked alongside 8 engineers.")));
  check("but eight months is not eight engineers", figureOnly(against("Migrated the workflows over eight months.", "Developer who worked alongside eight engineers.")));
  check("and a five-person team is five people", against("A five-person project team.", "Developer in a team of 5 people.").length === 0, JSON.stringify(against("A five-person project team.", "Developer in a team of 5 people.")));
  check("five people are not five engineers", figureOnly(against("Worked alongside five engineers.", "Developer in a team of 5 people.")), JSON.stringify(against("Worked alongside five engineers.", "Developer in a team of 5 people.")));
  check("and 80% is not 80 of something else", figureOnly(against("Scored 80 accuracy points.", "Developer who reached 80% accuracy.")), JSON.stringify(against("Scored 80 accuracy points.", "Developer who reached 80% accuracy.")));
  check("a percentage needs its percentage", figureOnly(against("Reached 80% accuracy.", "Developer with 80 years of professional experience.")) && against("Reached 80% accuracy.", "Developer who reached 80% accuracy.").length === 0);
  check("an amount of money needs its amount", against("Saved $500 a month.", "Developer who saved $500.").length === 0 && figureOnly(against("Saved 500 a month.", "Developer who saved $500.")));
  check("a free unit is unconstrained: a paraphrased noun is the same claim", against("Wrote eight Jest test suites.", "Developer who wrote eight test suites.").length === 0, JSON.stringify(against("Wrote eight Jest test suites.", "Developer who wrote eight test suites.")));

  for (const claim of ["Developer with 4yrs of professional experience.", "Developer with 5yr of professional experience.", "Developer with 4 yrs of professional experience.", "Developer with 4-year professional experience."]) {
    check(`"${claim}" is a figure, and refused`, figureOnly(against("Wrote eight Jest test suites.", claim)) && /figure the record does not state: 4|figure the record does not state: 5/.test(against("Wrote eight Jest test suites.", claim).join(" ")), JSON.stringify(against("Wrote eight Jest test suites.", claim)));
  }
  check("a glued unit is backed by the same figure and unit", against("Tutored for 6 years.", "Developer with 6yrs of professional experience.").length === 0, JSON.stringify(against("Tutored for 6 years.", "Developer with 6yrs of professional experience.")));
  check("3mo is three months, not three years", figureOnly(against("Migrated the workflows over three years.", "Developer who migrated workflows over 3mo.")) && against("Migrated the workflows over three months.", "Developer who migrated workflows over 3mo.").length === 0);

  for (const claim of [
    "Developer with several years of professional experience.",
    "Developer with a decade of professional experience.",
    "Developer with decades of professional experience.",
    "Developer with multiple years of commercial experience.",
    "Developer with many years of commercial software engineering experience.",
    "Developer with years of experience.",
  ]) {
    const problems = against("Tutored for 6 years.", claim);
    check(`"${claim}" claims years with no figure, even where the record states 6 years`, problems.length === 1 && /years of experience with no figure/.test(problems[0] ?? ""), JSON.stringify(problems));
  }
  check(
    "a vague quantity of years is refused without the word experience too",
    against("Tutored for 6 years.", "Developer who has built commercial platforms for several years.").length === 1 &&
      /years of experience with no figure/.test(against("Tutored for 6 years.", "Developer who has built commercial platforms for several years.").join(" ")),
    JSON.stringify(against("Tutored for 6 years.", "Developer who has built commercial platforms for several years.")),
  );
  check("a stated figure of years makes the claim one the record can back", against("Tutored for 6 years.", "Tutor with 6 years of tutoring experience.").length === 0 && against("Tutored for 6 years.", "Tutor with six years of professional experience.").length === 0);
  check("a stated figure of years that is not this one does not", figureOnly(against("Tutored for 6 years.", "Developer with 7 years of professional experience.")));

  // The scratch record itself, shaped like the live one: stack lists, a tutor, months, students.
  const tutored = (summary: string): string[] => refusals(summary, [...CITED, "block:extra-tutoring"]);
  // Round 4 (20 October 2026) reverses this one. In round 3 the tutoring block's
  // "6 years" backed "for 6 years" in digits and in words; the block is unpaid
  // (leadership), and only a recorded summary or a paid role may state years.
  check(
    "an unpaid role's 6 years backs no figure of years, in digits or in words (round 4)",
    figureOnly(tutored("Tutor of school students for 6 years.")) && figureOnly(tutored("Tutor of school students for six years.")),
    JSON.stringify([tutored("Tutor of school students for 6 years."), tutored("Tutor of school students for six years.")]),
  );
  check("three years is refused against 3 students", figureOnly(tutored("Developer with three years of professional experience.")) && figureOnly(tutored("Developer with 3 years of professional experience.")), JSON.stringify(tutored("Developer with 3 years of professional experience.")));
  check("and the vague forms against the same record", tutored("Developer with several years of professional experience.").length === 1 && tutored("Developer with a decade of professional experience.").length === 1);
  check("an honest control summary still passes", tutored("Graduate developer who built reporting dashboards in TypeScript, and a tutor of school students.").length === 0, JSON.stringify(tutored("Graduate developer who built reporting dashboards in TypeScript, and a tutor of school students.")));

  // A version on a line of its own in a stack list is no figure: the unitless
  // sentences below would otherwise be backed by Python 3, Next.js 15 and React 18.
  check("the stack lines are in the evidence on lines of their own", /\nPython 3\n/.test(evidence.record) && /\nNext\.js 15\n/.test(evidence.record) && /\nReact 18\n/.test(evidence.record), evidence.record);
  for (const version of ["3", "15", "18"]) {
    check(`a unitless ${version} is not backed by a version in a stack list`, figureOnly(refusals(`Developer who built a site of ${version} pages.`)), JSON.stringify(refusals(`Developer who built a site of ${version} pages.`)));
  }
  check("while a figure the stack list does not hold is the same refusal for the same reason", figureOnly(refusals("Developer who built a site of 99 pages.")));
}

// Round 4 (20 October 2026): a figure counting years is a claim about the
// person, whatever stands between it and "years" ("eight-plus", "8 plus",
// "eight or more", "over five", "at least three") and whatever follows it, and
// only a recorded `Resume summary` line or a paid role the resume cites can back
// it, stated there as a duration ("N years"). Measured on the live record in
// round 3: the econometrics block's "3-, 5- and 10-year lagged temperature" (a
// model parameter) backed "ten years of professional experience" for 88 of 3,000
// citation sets, and "eight-plus years building X" passed for 35% of them, on
// any "eight" in the evidence. This scratch record is shaped like the live one:
// a recorded summary wrapped over several lines that states no years, an
// Operator Profile bullet stating four years of practice that is not a resume
// summary and says so, a paid role with no duration, a study block holding the
// econometrics line, and an unpaid role and a paid role that each state one.
{
  const YEARS_SOT = [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Resume summary: Computer Science and Actuarial Studies graduate (UNSW, December",
    "  2025) with paid professional software engineering experience at Acme Systems:",
    "  built a client-facing platform and data pipelines in TypeScript. Builds in",
    "  TypeScript, React and Python, and has applied econometrics to real datasets.",
    "  Available to start immediately.",
    "- Software development experience, for \"how many years\" application questions:",
    "  **about four years of practice since January 2022**. Never let that become a",
    "  claim of four years of employment as a developer.",
    "",
    "## Education",
    "",
    "### University of New South Wales — Sydney, NSW",
    "",
    "Bachelor of Science (Computer Science) & Bachelor of Actuarial Studies.",
    "February 2022 – December 2025.",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-acme",
    "- Role: Software Engineer — Acme Systems (Acme Group), Homebush NSW",
    "- Section: experience",
    "- Started: 1 June 2026 – 5 August 2026",
    "- Stack: TypeScript, React, Python, AWS (EC2, Lambda, S3)",
    "- Metrics (VERIFIED): built a client-facing platform where clients view their",
    "  reports; built data pipelines; moved the company's workflows to self-hosted",
    "  n8n over eight months.",
    "",
    "### block:work-retail",
    "- Role: Sales Consultant — A Retailer, Sydney NSW (Mar 2019 – Feb 2021)",
    "- Section: experience",
    "- Metrics (VERIFIED): served customers on the shop floor for two years.",
    "",
    "### block:study-econometrics",
    "- Role: UNSW ECON3208 Econometrics Project — Weather and the Macroeconomy (June 2025 – August 2025)",
    "- Course: ECON3208 Applied Econometric Methods.",
    "- Stack: Stata",
    "- Metrics (VERIFIED): estimated eight fixed-effects panel regression models",
    "  over 13,135 observations; compared precipitation, 3-, 5- and 10-year lagged",
    "  temperature specifications.",
    "",
    "### block:extracurricular-tutoring",
    "- Role: Maths Tutor, A Tutoring Service, unpaid (2016 – 2019)",
    "- Section: leadership",
    "- Metrics (VERIFIED): tutored school students in mathematics for three years.",
    "",
  ].join("\n");
  const yearsPath = join(root, "years-USER.md");
  await writeFile(yearsPath, YEARS_SOT, "utf8");
  const yearsIndex = await loadProfileIndex(yearsPath);
  const yearsCtx = documentContext(YEARS_SOT, yearsIndex.blocks, new Date("2026-10-20T12:00:00Z"));
  // The same record once a recorded summary for software roles states a figure of years.
  const STATED_SOT = YEARS_SOT.replace(
    "- Software development experience",
    "- Resume summary, for software roles: Software engineer with three years of software engineering\n  experience in TypeScript and React.\n- Software development experience",
  );
  const statedCtx = documentContext(STATED_SOT, yearsIndex.blocks, new Date("2026-10-20T12:00:00Z"));
  const SHAPED = ["block:work-acme", "block:study-econometrics"];
  const ALL = ["block:work-acme", "block:work-retail", "block:study-econometrics", "block:extracurricular-tutoring"];
  const shaped = summaryEvidence(yearsCtx, SHAPED);
  const all = summaryEvidence(yearsCtx, ALL);
  const judged = (summary: string, cited: readonly string[] = SHAPED, context = yearsCtx): string[] =>
    summaryProblems(resumeWithSummary(summary), summaryEvidence(context, cited));
  // Refused for a figure of years and for nothing else: every other word of the
  // sentence is in the record, so no grounding refusal can stand in for it.
  const yearsOnly = (problems: string[]): boolean =>
    problems.length === 1 &&
    /figure the record does not state|years of experience with no figure/.test(problems[0] ?? "") &&
    !/unsupported words|level the record/.test(problems[0] ?? "");

  check(
    "the record is the shape intended: the 10-year line and eight models are cited evidence, and none of it may state years",
    /3-, 5- and 10-year lagged/.test(shaped.record) && /eight fixed-effects/.test(shaped.record) && /eight months/.test(shaped.years) && !/10-year|eight fixed/.test(shaped.years),
    JSON.stringify(shaped),
  );
  check("the wrapped recorded summary is read to its last line", /Available to start immediately/.test(shaped.years) && /Available to start immediately/.test(shaped.record), shaped.years);
  check(
    "the four years of practice is in USER.md and in neither evidence: it is not a resume summary",
    /four years of practice/.test(YEARS_SOT) && !/four years/.test(all.record) && !/four years/.test(all.years),
  );
  check(
    "an unpaid role and a study block are evidence for what they did, and never for years",
    /three years/.test(all.record) && !/three years/.test(all.years) && /two years/.test(all.years),
    JSON.stringify(all.years),
  );

  for (const claim of [
    "Software engineer with ten years of professional experience.",
    "Software engineer with 10 years of professional experience.",
    "Software engineer with 10+ years of professional experience.",
    "Software engineer with 10yrs of professional experience.",
    "Software engineer with 10-year professional experience.",
    "Software engineer with eight-plus years building client-facing platforms in TypeScript.",
    "Software engineer with eight or more years building client-facing platforms in TypeScript.",
    "Software engineer with 8 plus years building data pipelines.",
    "Software engineer with ten-plus years building data pipelines.",
    "Software engineer with over five years in software.",
    "Software engineer with at least three years of professional software engineering experience.",
    "Software engineer with nearly eight years building data pipelines.",
    "Software engineer with eight long years building data pipelines.",
    "Software engineer with eight glorious years building data pipelines.",
    "Software engineer with years building client-facing platforms in TypeScript.",
    "Software engineer who has built client-facing platforms for years.",
  ]) {
    check(`refused on the live-shaped record: "${claim}"`, yearsOnly(judged(claim)), JSON.stringify(judged(claim)));
  }
  for (const claim of ["Software engineer with ten years of professional experience.", "Software engineer with eight-plus years building data pipelines.", "Software engineer with at least three years of experience."]) {
    check(`and with every block cited, the unpaid three years included: "${claim}"`, judged(claim, ALL).some((p) => /figure the record does not state|years of experience with no figure/.test(p)), JSON.stringify(judged(claim, ALL)));
  }
  check(
    "the reason says where years may come from",
    /a recorded summary or a paid role/.test(judged("Software engineer with ten years of professional experience.").join(" ")),
    JSON.stringify(judged("Software engineer with ten years of professional experience.")),
  );
  check(
    "a figure of years the unpaid role states is refused, though the words are its own",
    yearsOnly(judged("Maths tutor who tutored school students in mathematics for three years.", ALL)),
    JSON.stringify(judged("Maths tutor who tutored school students in mathematics for three years.", ALL)),
  );
  check(
    "and the four years of practice backs nothing",
    judged("Software engineer with about four years of practice.", ALL).some((p) => /figure the record does not state: four years/.test(p)),
    JSON.stringify(judged("Software engineer with about four years of practice.", ALL)),
  );

  const recordedYears = "Software engineer with three years of software engineering experience in TypeScript and React.";
  check("a figure of years a recorded summary states passes", judged(recordedYears, SHAPED, statedCtx).length === 0, JSON.stringify(judged(recordedYears, SHAPED, statedCtx)));
  check("and the same sentence is refused where no recorded summary states it", yearsOnly(judged(recordedYears)), JSON.stringify(judged(recordedYears)));
  // A qualifier is read past to the figure it qualifies, on the side that backs
  // as on the side that is refused: the figure is three, counting years.
  for (const qualified of ["at least three years", "three-plus years", "3+ years", "three or more years"]) {
    const sentence = recordedYears.replace("three years", qualified);
    check(`"${qualified}" is the recorded three years`, judged(sentence, SHAPED, statedCtx).length === 0, JSON.stringify(judged(sentence, SHAPED, statedCtx)));
  }
  check(
    "and a refused one is named as the figure it is, qualifier and all",
    /figure the record does not state: eight-plus years/.test(judged("Software engineer with eight-plus years building data pipelines.").join(" ")) &&
      /figure the record does not state: 8 plus years/.test(judged("Software engineer with 8 plus years building data pipelines.").join(" ")) &&
      /figure the record does not state: eight or more years/.test(judged("Software engineer with eight or more years building data pipelines.").join(" ")),
    JSON.stringify(judged("Software engineer with eight-plus years building data pipelines.")),
  );
  check(
    "the recorded three years backs three, not ten",
    yearsOnly(judged(recordedYears.replace("three", "ten"), SHAPED, statedCtx)),
    JSON.stringify(judged(recordedYears.replace("three", "ten"), SHAPED, statedCtx)),
  );
  const retailYears = "Sales consultant who served customers on the shop floor for two years.";
  check("a figure of years a cited paid role states passes", judged(retailYears, ["block:work-retail"]).length === 0, JSON.stringify(judged(retailYears, ["block:work-retail"])));
  // The same block, cited, with its section as an unpaid role's: only whether it
  // is paid changes, so the refusal is that and nothing else.
  const unpaidRetail = documentContext(
    YEARS_SOT,
    yearsIndex.blocks.map((b) => (b.id === "block:work-retail" ? { ...b, section: "leadership" as const } : b)),
    new Date("2026-10-20T12:00:00Z"),
  );
  check("and is refused when the same block is not a paid role", yearsOnly(judged(retailYears, ["block:work-retail"], unpaidRetail)), JSON.stringify(judged(retailYears, ["block:work-retail"], unpaidRetail)));
  check(
    "and when that paid role is not cited",
    judged(retailYears, ["block:work-acme", "block:extracurricular-tutoring"]).some((p) => /figure the record does not state: two years/.test(p)),
    JSON.stringify(judged(retailYears, ["block:work-acme", "block:extracurricular-tutoring"])),
  );
  check(
    "a duration in a paid role is bound to its unit: eight months is not eight years",
    yearsOnly(judged("Software engineer with eight years building data pipelines.")),
    JSON.stringify(judged("Software engineer with eight years building data pipelines.")),
  );

  check(
    "an honest control with no years claim passes",
    judged("Computer Science and Actuarial Studies graduate with paid software engineering experience at Acme Systems, who built a client-facing platform and data pipelines in TypeScript.").length === 0,
    JSON.stringify(judged("Computer Science and Actuarial Studies graduate with paid software engineering experience at Acme Systems, who built a client-facing platform and data pipelines in TypeScript.")),
  );
  check(
    "the eight models and the months stay true figures",
    judged("Software engineer who moved workflows to self-hosted n8n over eight months, and estimated eight panel regression models.").length === 0,
    JSON.stringify(judged("Software engineer who moved workflows to self-hosted n8n over eight months, and estimated eight panel regression models.")),
  );
  // Round 5 (20 October 2026) reverses this one. Round 4 let a compound quoted
  // with the record's own next word pass, and the same exception backed "10-year
  // lagged professional experience" for 88 of 3,000 live citation sets. A
  // compound never backs a figure of years, quoted or not; the honest sentence
  // is written without the figure.
  check(
    "the econometrics line quoted with its figure is refused too: a compound never backs years (round 5)",
    yearsOnly(judged("Applied econometrics to real datasets, comparing precipitation, 3-, 5- and 10-year lagged temperature specifications.")),
    JSON.stringify(judged("Applied econometrics to real datasets, comparing precipitation, 3-, 5- and 10-year lagged temperature specifications.")),
  );
  check(
    "and passes written without it",
    judged("Applied econometrics to real datasets, comparing precipitation and lagged temperature specifications.").length === 0,
    JSON.stringify(judged("Applied econometrics to real datasets, comparing precipitation and lagged temperature specifications.")),
  );
  for (const claim of [
    "Software engineer with 10-year lagged professional experience.",
    "Software engineer with 10-year lagged experience.",
    "Software engineer with ten-year lagged professional software engineering experience.",
  ]) {
    check(`the record's compound with its own next word backs no years (round 5): "${claim}"`, yearsOnly(judged(claim)), JSON.stringify(judged(claim)));
    check(`and not with every block cited: "${claim}"`, yearsOnly(judged(claim, ALL)), JSON.stringify(judged(claim, ALL)));
  }

  // Round 5: a year with no numeral is a figure of years like any other.
  // "a year building X", "a year and a half building X", "half a year" and "a
  // year-long career" each passed for 3,000 of 3,000 live citation sets.
  for (const claim of [
    "Software engineer with a year building client-facing platforms in TypeScript.",
    "Software engineer with a year and a half building client-facing platforms in TypeScript.",
    "Software engineer with half a year building client-facing platforms in TypeScript.",
    "Software engineer with a year-long career building client-facing platforms in TypeScript.",
    "Software engineer with a full year building client-facing platforms in TypeScript.",
    "Software engineer with a year of professional experience.",
  ]) {
    check(`a year with no numeral is refused on the live-shaped record (round 5): "${claim}"`, yearsOnly(judged(claim)), JSON.stringify(judged(claim)));
  }
  check(
    "a year is named as the figure it is",
    /figure the record does not state: a year and a half/.test(judged("Software engineer with a year and a half building data pipelines.").join(" ")) &&
      /figure the record does not state: half a year/.test(judged("Software engineer with half a year building data pipelines.").join(" ")) &&
      /figure the record does not state: a year-long/.test(judged("Software engineer with a year-long career building data pipelines.").join(" ")),
    JSON.stringify(judged("Software engineer with a year-long career building data pipelines.")),
  );
  check(
    "but the same compound with another noun is a claim",
    yearsOnly(judged("Software engineer with 10-year professional experience.")),
    JSON.stringify(judged("Software engineer with 10-year professional experience.")),
  );
}

// The door reads the job's own citations. A summary resting only on the
// capstone's "five-person" lands when the evaluation cites the capstone and is
// refused when it cites only the Acme block, through both doors; fixed ids, an
// empty list or the wrong list would each flip one of the two.
{
  const resting = "Built a scheduling system with a five-person team.";
  const cites = (ids: string[]): unknown => withResume("ad-d", resting, { research_digest: notesD.digest, source_of_truth_blocks: ids });
  const problemsFor = async (ids: string[]): Promise<string[]> => (await inspectBatch(profile, [cites(ids) as never])).filter((p) => /summary/i.test(p));
  check("inspectBatch: a job citing the capstone has no summary problem", (await problemsFor(["block:work-acme", "block:study-capstone"])).length === 0, (await problemsFor(["block:work-acme", "block:study-capstone"])).join(" | "));
  check("inspectBatch: a job citing only the Acme block is refused", (await problemsFor(["block:work-acme"])).length === 1);
  check("inspectBatch: a job citing the capstone alone is not held to the Acme block", (await problemsFor(["block:study-capstone"])).length === 0);
  check("landEvaluations refuses the job that cites only the Acme block", await refusedWith(cites(["block:work-acme"]), /summary/i));
  const landedCited = await landEvaluations(profile, [cites(["block:work-acme", "block:study-capstone"]) as never]);
  check("and lands the job that cites the capstone", landedCited.tailored === 1, JSON.stringify(landedCited.lines));
}

// ---------------------------------------------------------------------------
console.log("\nWhat the writer is shown of the argument\n");
const notes: RoleResearchNotes = notesB;
const blocksShown = [{ id: "block:work-acme" }, { id: "block:study-capstone" }, { id: "block:study-other" }];
{
  const text = resumeArgumentSection(forWriters(notes), blocksShown).join("\n");
  check("the angle is not there", !text.includes(notes.angle) && !/THE ARGUMENT:/.test(text), text);
  check("what to lead with is, by block id", text.includes("block:work-acme") && text.includes("block:study-capstone"), text);
  check("the summary is not", !text.includes(notes.summary), text);
  check("the gaps are not", !text.includes("Kubernetes"), text);
  check("the interview preparation is not", !text.includes("deployed"), text);
  check("it says the blocks are for choosing, and no fact about the employer appears", /choose/i.test(text) && /no figure or fact about the employer/i.test(flat(text)), text);
  check("with no notes there is no section", resumeArgumentSection(null, blocksShown).length === 0);
  check(
    "a block named to lead with that the writer was not given is not offered",
    !resumeArgumentSection(forWriters({ ...notes, lead_with: ["block:work-acme", "block:not-given"] }), blocksShown).join("\n").includes("block:not-given"),
  );
  check("notes with nothing to lead with give no section", resumeArgumentSection(forWriters({ ...notes, lead_with: [] }), blocksShown).length === 0);
}
const aiScore = await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ai-score.ts"), "utf8");
const requestText = aiScore.replace(/"\s*\+\s*\r?\n\s*"/g, "");
check(
  "the request defers to the page plan on which paid roles appear, and keeps the placement rule",
  !requestText.includes("belongs in EXPERIENCE") &&
    requestText.includes("which paid roles are included") &&
    requestText.includes("the page plan decides which are") &&
    requestText.includes("a block whose section is projects or leadership never goes there"),
);
check("askForResume takes the writer's view of the research, never the notes", /async function askForResume\([\s\S]{0,600}research: WriterResearch \| null = null/.test(aiScore) && /\.\.\.resumeArgumentSection\(research/.test(aiScore));
check("headlineFor passes the titles held", /function headlineFor[\s\S]{0,400}heldTitles\(index\)/.test(aiScore));

console.log(`\n${String(passed)} passed, ${String(failed)} failed`);
if (failed > 0) process.exit(1);
