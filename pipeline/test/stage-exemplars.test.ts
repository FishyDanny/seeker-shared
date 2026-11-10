// Exemplars staged from the applications a person sent, for them to install.
//
// Added 18 October 2026. The writer is shown a person's own past documents as
// the standard to match, and an employer fact left in one is copied into the
// next employer's letter, which no door here can see. So a sent document is
// made safe before it can be installed: the employer's name, the advertised
// title and anything the employer said about itself are slotted out, a block on
// the leave-off line is removed, and a checker refuses what is left.
//
// The USER.md below is synthetic. The leave-off line is deliberately missing
// from the second copy: the workstation's USER.md lacked it on the day this was
// written, and a sanitiser that reads only the record then removes nothing and
// reports nothing, which is the vacuous pass docs/checks.md names.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProfileIndex } from "../src/scoring/profile-index.js";
import { parseExemplar } from "../src/ai/exemplars.js";
import {
  EMPLOYER_SLOT,
  FACT_SLOT,
  TITLE_SLOT,
  checkStagedDir,
  employerForms,
  exemplarFindings,
  exemplarKeys,
  exemplarProblems,
  foreignTokens,
  insideProfiles,
  readSlots,
  sanitiseLetter,
  sanitiseResume,
  stageFolders,
  wholeParagraphSlots,
} from "../src/stage-exemplars.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const LEAVE_OFF_LINE = "- Leave off resumes and letters: `block:autoapply-tool`. Decided by the person on 16 October 2026.\n";
const SOT_WITH = `# USER.md

## Operator Profile

- Name: Test Person
- Location: Ashfield, NSW 2131, Australia
- Phone: 0400 000 000
- Email: test@example.com
- GitHub: github.com/testperson
- Graduation: **December 2025.**
- Work rights: Australian citizen (no sponsorship required).
- Availability: **Available to start immediately.**
- Resume contact line, copied verbatim:
  \`Ashfield, NSW 2131 | 0400 000 000 | test@example.com | github.com/testperson\`
- Resume headline, general: Computer Science Graduate
${LEAVE_OFF_LINE}
## Education

### University of New South Wales — Sydney, NSW

Bachelor of Science (Computer Science). February 2022 – December 2025. Overall WAM 68.2 (Credit average).

## Achievement Blocks

### block:acme-engineer
- Role: Software Engineer — Acme Systems (Acme Group), Homebush NSW
- Section: experience
- Started: 1 June 2026 – 5 August 2026
- Stack: TypeScript, React, Python
- Metrics (VERIFIED): built a client-facing reporting platform; deployed to AWS; migrated workflows to self-hosted n8n.

### block:job-forge
- Role: Personal Project — Job-Forge, local-first job-search platform (April 2026 – May 2026)
- Section: projects
- Metrics (VERIFIED): ran LLM features locally through Ollama so that no candidate data leaves the machine; covered by 32 test files; the classifier reached 80% AUC-ROC.

### block:autoapply-tool
- Role: Personal Project — AutoApplyBot, job application automation tool
- Section: projects
- Metrics (VERIFIED): built a tool that scraped job boards and generated cover letters for each one.
`;
const SOT_WITHOUT = SOT_WITH.replace(LEAVE_OFF_LINE, "");

const dir = await mkdtemp(join(tmpdir(), "seeker-stage-"));
const sotPath = join(dir, "USER.md");
const sotBarePath = join(dir, "USER-no-leave-off.md");
await writeFile(sotPath, SOT_WITH, "utf8");
await writeFile(sotBarePath, SOT_WITHOUT, "utf8");
const index = await loadProfileIndex(sotPath);
const bareIndex = await loadProfileIndex(sotBarePath);

console.log("what is foreign to the record");
const NOTES = `# RecordPoint - Graduate Software Engineer - research notes (14 October 2026)

**A strong fit, and early.** Apply soon: it was 24 minutes old when you pasted it.

## The company in 2026
- CEO **Anthony Woodward**. His consistent line: **"you cannot govern AI without first governing your data"**.
- **February:** processing 15 million+ data transactions a day. It also acquired **Redactive**, a permissions platform.
- The ad describes **FY27** as the year it moves to AI-native. Its stack is built in Python and TypeScript.
- Join the Graduate Program now; the program is two years. Growth was up 80% this year.
- Sources: [ChannelLife: data surge](https://channellife.com.au/story/recordpoint-data-surge)
- Upload: \`Sam-Example-Graduate-Software-Engineer-RecordPoint.pdf\`
`;
const foreign = foreignTokens(NOTES, "RecordPoint", SOT_WITH);
check("research words are foreign", foreign.has("Redactive") && foreign.has("Woodward") && foreign.has("Anthony"), [...foreign].join(", "));
check("the brief's own sample reads the same way", foreignTokens("CEO **Anthony Woodward** ... acquired **Redactive** ... 15 million+", "RecordPoint", SOT_WITH).has("Woodward"));
check("a figure the record does not hold is foreign, with its unit", foreign.has("15 million"), [...foreign].join(", "));
check("a figure the record holds is not", !foreign.has("80%"), [...foreign].join(", "));
check("the employer's name is foreign", foreign.has("RecordPoint"));
check("a capital that only starts a sentence is not", !foreign.has("Apply") && !foreign.has("The"), [...foreign].join(", "));
check("a word the record uses is not", !foreign.has("Python") && !foreign.has("TypeScript"), [...foreign].join(", "));
check("a title-case word that also appears lowercase is an ordinary word", !foreign.has("Program"), [...foreign].join(", "));
check("a file name in code ticks is not read", ![...foreign].some((t) => t.startsWith("Sam-Example")), [...foreign].join(", "));
check("a bold phrase of ordinary words is not read as names", !foreign.has("strong") && !foreign.has("fit"), [...foreign].join(", "));
const datacom = foreignTokens("The site is Datacom@AirTrunk SYD1 in Huntingwood. Data centres need power.", "Datacom Data Centres", SOT_WITH);
check("a company word the record uses is not foreign (\"data\")", datacom.has("Datacom") && !datacom.has("Data"), [...datacom].join(", "));
check("the ad's text is read too", foreignTokens("", "Acme Co", SOT_WITH, "Join us at the AirTrunk site in Huntingwood.").has("AirTrunk"));
check("a three-letter name is still the employer", foreignTokens("", "GHD", SOT_WITH).has("GHD"));

console.log("a letter, made safe");
const target = { company: "RecordPoint", title: "Graduate Software Engineer" };
const s = sanitiseLetter(
  [
    "I am applying for the Graduate Software Engineer program in Sydney.",
    "RecordPoint's argument, that you cannot govern AI without first governing your data, matches the constraints I have set on my own projects. Job-Forge runs its LLM features locally.",
  ],
  target,
  foreign,
);
check("no employer name survives", !s.paragraphs.join(" ").includes("RecordPoint"), s.paragraphs.join(" | "));
check("his own sentence about Job-Forge survives", s.paragraphs[1]?.includes("Job-Forge") === true, s.paragraphs.join(" | "));
check("no paragraph is wholly slots", s.wholeParagraphSlots.length === 0, JSON.stringify(s.wholeParagraphSlots));
check("the advertised title is a slot", s.paragraphs[0]?.includes(TITLE_SLOT) === true && !s.paragraphs[0].includes("Graduate Software Engineer"), s.paragraphs[0] ?? "");
check("a sentence about the employer, in its own words, is a slot", s.paragraphs[1]?.startsWith(FACT_SLOT) === true && !s.paragraphs[1].includes("govern AI"), s.paragraphs[1] ?? "");
check("the replacements are counted", s.replaced >= 2, String(s.replaced));

const opening = sanitiseLetter(
  ["I am applying for the part-time Software Developer role covering your CRM at Summit Mortgages & Leasing in Bella Vista. I completed a degree in December 2025."],
  { company: "Summit Mortgages & Leasing, Bella Vista", title: "Software Developer - CRM, AI & IT" },
  foreignTokens("", "Summit Mortgages & Leasing, Bella Vista", SOT_WITH),
);
check(
  "the opening sentence keeps only its shape, whatever the ad called the role",
  opening.paragraphs[0]?.startsWith(`I am applying for the ${TITLE_SLOT} role. I completed a degree`) === true && !/Summit|Bella|CRM/.test(opening.paragraphs[0] ?? ""),
  opening.paragraphs[0] ?? "",
);
const own = sanitiseLetter(
  ["I am applying for the Software Engineer role. I worked as a Software Engineer at Acme Systems from June to August 2026."],
  { company: "UpGuard", title: "Software Engineer" },
  new Set<string>(),
);
check("his own job title is not the advertised title", own.paragraphs[0]?.includes("worked as a Software Engineer at Acme Systems") === true, own.paragraphs[0] ?? "");
const subject = sanitiseLetter(
  ["Datacom provides hosting inside AirTrunk's facilities. I built a multi-threaded file server over TCP."],
  { company: "Datacom Data Centres", title: "Data Centre Technician" },
  foreignTokens("AirTrunk hosts it.", "Datacom Data Centres", SOT_WITH),
);
check("a sentence that opens on the employer is a slot and the next one stays", subject.paragraphs[0] === `${FACT_SLOT} I built a multi-threaded file server over TCP.`, subject.paragraphs[0] ?? "");
const yours = sanitiseLetter(["Your team is rebuilding its platform. I migrated workflows to n8n."], { company: "Xero", title: "Search Engineer" }, new Set<string>());
check("a sentence that opens on \"Your\" is about the employer too", yours.paragraphs[0]?.startsWith(FACT_SLOT) === true, yours.paragraphs[0] ?? "");

console.log("a slot standing as a whole paragraph is reported");
const whole = sanitiseLetter(["RecordPoint acquired Redactive."], target, foreign);
check("a paragraph made only of slots is reported by its position", whole.wholeParagraphSlots.join() === "0", `${JSON.stringify(whole.wholeParagraphSlots)} ${whole.paragraphs.join(" | ")}`);
check("and it is that slot", whole.paragraphs[0] === FACT_SLOT, whole.paragraphs.join(" | "));
check("two paragraphs of three, found by position", wholeParagraphSlots(["I built a thing.", `${EMPLOYER_SLOT}'s ${FACT_SLOT}`, "Thank you.", `${TITLE_SLOT}.`]).join() === "1,3");
check("a paragraph with words around a slot is not one", wholeParagraphSlots([`${FACT_SLOT} I built a thing.`]).length === 0);
check("and one with no slot is not", wholeParagraphSlots(["Nothing in brackets here."]).length === 0);

console.log("a block on the leave-off line is removed, not slotted");
const dropped = sanitiseLetter(
  ["I built AutoApplyBot, a tool of mine, that scrapes job boards. I built Job-Forge.", "AutoApplyBot is all I will say."],
  target,
  new Set<string>(),
  new Set(["AutoApplyBot"]),
);
check("the sentence is gone and nothing stands in its place", dropped.paragraphs.length === 1 && dropped.paragraphs[0] === "I built Job-Forge.", JSON.stringify(dropped.paragraphs));

console.log("a resume, made safe");
const RESUME = [
  "Test Person",
  "Software Engineer",
  "Ashfield, NSW 2131 | 0400 000 000 | test@example.com | github.com/testperson",
  "",
  "PROFESSIONAL SUMMARY",
  "Computer Science graduate with paid software engineering experience. Wrote a plugin for Redactive.",
  "",
  "EXPERIENCE",
  "Software Engineer - Acme Systems (Acme Group), Homebush NSW (June 2026 - August 2026)",
  "- Built a client-facing reporting platform.",
  "",
  "PROJECTS",
  "AutoApplyBot - job application automation tool, personal project",
  "- Built a tool that scraped job boards and generated cover letters for each one.",
  "",
  "Job-Forge - local-first job-search platform, personal project (April 2026 - May 2026)",
  "- Ran LLM features locally through Ollama so that no candidate data leaves the machine.",
  "",
  "EDUCATION",
  "University of New South Wales - Bachelor of Science (Computer Science)",
].join("\n");
const cleaned = sanitiseResume(RESUME, index, foreign);
check("the left-off entry is gone, its bullets with it", !/AutoApplyBot|scraped job boards/.test(cleaned), cleaned);
check("a sentence naming something foreign is removed", !cleaned.includes("Redactive") && cleaned.includes("Computer Science graduate with paid software engineering experience."), cleaned);
check("the rest of the page stays", cleaned.includes("Job-Forge - local-first") && cleaned.includes("Built a client-facing reporting platform."), cleaned);
check("the name, headline and contact line are untouched", cleaned.split("\n").slice(0, 3).join("\n") === RESUME.split("\n").slice(0, 3).join("\n"));
const notYet = sanitiseResume(RESUME, bareIndex, foreign);
check("a record with no leave-off line removes nothing on its own", notYet.includes("AutoApplyBot"), "this is why the tool takes the ids itself");
const told = sanitiseResume(RESUME, bareIndex, foreign, new Set(["block:autoapply-tool"]));
check("the ids the tool is told are removed too", !told.includes("AutoApplyBot") && told.includes("Job-Forge"), told);

console.log("what the checker refuses");
const ctx = { sot: SOT_WITH, index, leaveOff: new Set(["block:autoapply-tool"]), employers: ["RecordPoint"], tokens: ["Redactive"] };
const GOOD_LETTER = [
  `I am applying for the ${TITLE_SLOT} role. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Acme Systems from June to August 2026, and I am available to start immediately.`,
  `${FACT_SLOT} Job-Forge runs its LLM features locally through Ollama so that no candidate data leaves the machine, and it is covered by 32 test files.`,
  "Thank you for considering my application. I would be glad to talk about the role.",
];
check("a clean letter has no residue and no record problem", exemplarProblems("letter", GOOD_LETTER.join("\n\n"), ctx).length === 0, exemplarProblems("letter", GOOD_LETTER.join("\n\n"), ctx).join(" | "));
const refused = (body: string, kind: "letter" | "resume" = "letter"): string => exemplarProblems(kind, body, ctx).join(" | ");
check("the employer's name", /employer/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI like RecordPoint.`)), refused(`${GOOD_LETTER.join("\n\n")}\n\nI like RecordPoint.`));
check("a token from the notes", /Redactive/.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI know Redactive.`)));
check("a left-off block", /AutoApplyBot/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI built AutoApplyBot.`)), refused(`${GOOD_LETTER.join("\n\n")}\n\nI built AutoApplyBot.`));
check("an unfilled placeholder line", /placeholder/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\n[One thing the employer says about itself]`)), refused(`${GOOD_LETTER.join("\n\n")}\n\n[One thing the employer says about itself]`));
check("a record placeholder", /placeholder/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI hold [WORK_RIGHTS].`)));
check("a whole paragraph of slots", /whole/i.test(refused([GOOD_LETTER[0] ?? "", FACT_SLOT, GOOD_LETTER[2] ?? ""].join("\n\n"))), refused([GOOD_LETTER[0] ?? "", FACT_SLOT, GOOD_LETTER[2] ?? ""].join("\n\n")));
check("a figure the record does not hold", /9999/.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI built a system for 9999 users.`)), refused(`${GOOD_LETTER.join("\n\n")}\n\nI built a system for 9999 users.`));
check("an employer's email address", /contact/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nWrite to hr@acme-corp.com.au.`)));
check("an employer's phone number", /contact/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nCall 02 9999 1234.`)));
check("an employer's web address", /contact/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nSee www.acme-corp.com.au/careers.`)));
check("an employer's street address", /contact/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nVisit 35 Huntingwood Drive.`)));
check("his own email, phone and links are his", !/contact/i.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI am at test@example.com, 0400 000 000 and github.com/testperson.`)), refused(`${GOOD_LETTER.join("\n\n")}\n\nI am at test@example.com, 0400 000 000 and github.com/testperson.`));
check("a resume line that is only a slot", /placeholder/i.test(refused(`${RESUME}\n${FACT_SLOT}`, "resume")));
// The doors a landed document passes are wired in, not only the residue checks: a
// check that cannot fail on prose is the vacuous pass docs/checks.md names.
check(
  "a letter that tells the employer what he lacks is refused by the letter door",
  /what he lacks/.test(refused(`${GOOD_LETTER.join("\n\n")}\n\nI have not worked with Kubernetes.`)),
  refused(`${GOOD_LETTER.join("\n\n")}\n\nI have not worked with Kubernetes.`),
);
check(
  "a resume that leaves out the most recent paid role is refused by the resume door",
  /most recent paid role/.test(refused(RESUME.replace(/Software Engineer - Acme Systems[^\n]*\n- Built a client-facing reporting platform\.\n/, ""), "resume")),
  refused(RESUME.replace(/Software Engineer - Acme Systems[^\n]*\n- Built a client-facing reporting platform\.\n/, ""), "resume"),
);
check("the sanitised resume has no residue", exemplarFindings("resume", sanitiseResume(RESUME, index, foreign), ctx).residue.length === 0, exemplarFindings("resume", sanitiseResume(RESUME, index, foreign), ctx).residue.join(" | "));
check(
  "the left-off ids a caller adds are refused too, when the record has none",
  exemplarProblems("letter", `${GOOD_LETTER.join("\n\n")}\n\nI built AutoApplyBot.`, { ...ctx, index: bareIndex, leaveOff: new Set(["block:autoapply-tool"]) }).some((p) => /left-off/.test(p)),
);
// The pure function cannot refuse what it is not told to look for. That used to be
// asserted here as acceptable; it is not, and the directory-level tests below
// (checkStagedDir) are where an empty set becomes a failure rather than a pass.

console.log("how a document is labelled");
check("a programme is general, at the programme level", JSON.stringify(exemplarKeys("2027 Graduate Program - Technology", "Acme", "")) === JSON.stringify({ family: "general", level: "graduate-programme" }), JSON.stringify(exemplarKeys("2027 Graduate Program - Technology", "Acme", "")));
check("a title in no family is general", exemplarKeys("Search Engineer", "Xero", "").family === "general");
check("a software job is software, at the level its title gives", JSON.stringify(exemplarKeys("Software Engineer II - Backend", "Mitti", "")) === JSON.stringify({ family: "software", level: "other" }));
check("a graduate job that is not a programme is early-career", exemplarKeys("Graduate Software Engineer", "RecordPoint", "").level === "early-career");
check("the ways a name is written", employerForms("Mitti by SafetyCulture").join("|") === "Mitti by SafetyCulture|Mitti" && employerForms("Summit Mortgages & Leasing, Bella Vista").includes("Summit"), employerForms("Summit Mortgages & Leasing, Bella Vista").join("|"));

console.log("staging a folder of sent applications");
const from = join(dir, "Applications");
const folder = async (name: string, company: string, title: string, paragraphs: string[], resume: string, notes: string, ad: string): Promise<void> => {
  const base = join(from, name);
  await mkdir(base, { recursive: true });
  await writeFile(join(base, `Sam-Example-Cover-Letter-${title.replace(/\s+/g, "-")}-${name}.json`), JSON.stringify({ company, job_title: title, date: "14 October 2026", paragraphs, source_of_truth_blocks: [] }), "utf8");
  await writeFile(join(base, `Sam-Example-${title.replace(/\s+/g, "-")}-${name}.txt`), resume, "utf8");
  await writeFile(join(base, "Research notes.md"), notes, "utf8");
  await writeFile(join(base, "JD.txt"), ad, "utf8");
};
const letterOk = [
  "I am applying for the Graduate Software Engineer program in Sydney. I completed a Bachelor of Science in Computer Science at UNSW in December 2025, worked as a Software Engineer at Acme Systems from June to August 2026, and I am available to start immediately.",
  "AlphaCo says it governs data before AI. Job-Forge runs its LLM features locally through Ollama so that no candidate data leaves the machine.",
  "I built AutoApplyBot, a tool of mine, that scrapes job boards. Thank you for considering my application. I would be glad to talk about the role.",
];
await folder("AlphaCo", "AlphaCo", "Graduate Software Engineer", letterOk, RESUME, "AlphaCo acquired **Gammaly** this year.", "Graduate Software Engineer\nAlphaCo is hiring in Sydney.");
await folder(
  "BetaCo",
  "BetaCo",
  "Data Analyst",
  ["I am applying for the Data Analyst role in Sydney.", "BetaCo acquired Gammaly this year.", "Thank you for considering my application."],
  RESUME,
  "BetaCo acquired **Gammaly** this year.",
  "Data Analyst\nBetaCo is hiring in Sydney.",
);
const out = join(dir, "staged");
const report = await stageFolders({ from, folders: ["AlphaCo", "BetaCo"], out, sot: SOT_WITH, index, extraLeaveOff: new Set(["block:autoapply-tool"]) });
const names = (await readdir(out)).sort();
check("a letter and a resume are written for the folder that is safe", names.includes("letter-software-1.txt") && names.includes("resume-software-1.txt"), names.join(", "));
check("the tokens are written beside them", names.includes("tokens.json"), names.join(", "));
check("a letter with a whole paragraph of slots is refused, and says which", report.refused.some((r) => r.folder === "BetaCo" && r.kind === "letter" && /whole/i.test(r.reason)), JSON.stringify(report.refused));
check("its resume is still staged", names.some((n) => n.startsWith("resume-data-")), names.join(", "));
const letterText = await readFile(join(out, "letter-software-1.txt"), "utf8");
const parsedLetter = parseExemplar(letterText, "letter-software-1.txt");
check("the file parses with the pipeline's own reader", parsedLetter?.kind === "letter" && parsedLetter.family === "software", letterText.slice(0, 200));
check("it carries a level", parsedLetter?.level === "early-career", String(parsedLetter?.level));
check("the source line names the title and the date, never the employer", /^source: Graduate Software Engineer application, sent 14 October 2026$/m.test(letterText), letterText.slice(0, 200));
check("the employer is nowhere in it", !/AlphaCo/i.test(letterText), letterText);
check("the left-off sentence is gone from the letter", !letterText.includes("AutoApplyBot") && letterText.includes("Thank you for considering my application."), letterText);
const resumeText = await readFile(join(out, "resume-software-1.txt"), "utf8");
check("the left-off entry is gone from the resume", !resumeText.includes("AutoApplyBot") && resumeText.includes("Job-Forge"), resumeText);
check("the report counts what it wrote", report.staged.length === 3, JSON.stringify(report.staged));

console.log("checking a staged directory");
const passing = await checkStagedDir(out, { sot: SOT_WITH, index, extraLeaveOff: new Set(["block:autoapply-tool"]) });
check("every staged file is read", passing.files.length === 3, JSON.stringify(passing.files.map((f) => f.file)));
check("the clean set has no failure the staging could have prevented", passing.files.every((f) => f.residue.length === 0), JSON.stringify(passing.files));
check("the leave-off count is reported, because zero would be a vacuous pass", passing.leaveOff.length === 1 && passing.leaveOff[0] === "block:autoapply-tool", JSON.stringify(passing.leaveOff));
const tampered = join(out, "letter-software-1.txt");
await writeFile(tampered, `${letterText}\nI would like to work at AlphaCo.\n`, "utf8");
const failing = await checkStagedDir(out, { sot: SOT_WITH, index, extraLeaveOff: new Set(["block:autoapply-tool"]) });
check("an employer name put back is found", failing.files.some((f) => f.file === "letter-software-1.txt" && f.residue.some((p) => /AlphaCo/.test(p))), JSON.stringify(failing.files));
check("and the run fails", failing.failed > 0);
const empty = await mkdtemp(join(tmpdir(), "seeker-stage-empty-"));
const nothing = await checkStagedDir(empty, { sot: SOT_WITH, index, extraLeaveOff: new Set<string>() });
check("an empty directory fails; nothing to check is not a pass", nothing.failed > 0 && nothing.files.length === 0 && nothing.problems.length === 2, JSON.stringify(nothing));

const broken = await mkdtemp(join(tmpdir(), "seeker-stage-broken-"));
await writeFile(join(broken, "letter-software-1.txt"), letterText, "utf8");
await writeFile(join(broken, "tokens.json"), "{}", "utf8");
const unreadable = await checkStagedDir(broken, { sot: SOT_WITH, index, extraLeaveOff: new Set<string>() });
check("a tokens.json that is not the one staging writes is a failure, not a pass", unreadable.problems.some((p) => /cannot be read/.test(p)) && unreadable.failed > 0, JSON.stringify(unreadable));

console.log("the leave-off set is the record's, the caller's and what staging recorded; empty is a failure");
const withJobAutoApp = `${letterText.trimEnd()}\n\nI built AutoApplyBot, a tool of mine.\n`;
const stagedDir = async (body: string, leaveOff: string[], slots: string[] = []): Promise<string> => {
  const d = await mkdtemp(join(tmpdir(), "seeker-stage-leave-"));
  await writeFile(join(d, "letter-software-1.txt"), body, "utf8");
  await writeFile(
    join(d, "tokens.json"),
    JSON.stringify({ version: 1, leaveOff, employers: ["AlphaCo"], slots, files: { "letter-software-1.txt": { tokens: [] } } }),
    "utf8",
  );
  return d;
};
const none = new Set<string>();
const fromTokens = await checkStagedDir(await stagedDir(withJobAutoApp, ["block:autoapply-tool"]), { sot: SOT_WITHOUT, index: bareIndex, extraLeaveOff: none });
check(
  "a host whose USER.md has no leave-off line still refuses a left-off block that tokens.json recorded",
  fromTokens.files.some((f) => f.residue.some((p) => /left-off/.test(p))) && fromTokens.failed > 0 && fromTokens.problems.length === 0,
  JSON.stringify(fromTokens),
);
check("and reports the union it used", fromTokens.leaveOff.join() === "block:autoapply-tool" && fromTokens.stagedLeaveOff.join() === "block:autoapply-tool", JSON.stringify(fromTokens));
const fromRecord = await checkStagedDir(await stagedDir(withJobAutoApp, []), { sot: SOT_WITH, index, extraLeaveOff: none });
check("the record's line is enough when tokens.json recorded none", fromRecord.files.some((f) => f.residue.some((p) => /left-off/.test(p))), JSON.stringify(fromRecord));
const bothEmpty = await checkStagedDir(await stagedDir(withJobAutoApp, []), { sot: SOT_WITHOUT, index: bareIndex, extraLeaveOff: none });
check(
  "with nothing in the record, nothing told and nothing recorded, the run fails: it cannot look for the one thing it exists to refuse",
  bothEmpty.failed > 0 && bothEmpty.problems.some((p) => /leave-off set is empty/.test(p)),
  JSON.stringify(bothEmpty),
);
const cleanButEmpty = await checkStagedDir(await stagedDir(letterText, []), { sot: SOT_WITHOUT, index: bareIndex, extraLeaveOff: none });
check("and it fails over a clean letter too, because a clean letter proves nothing when nothing was looked for", cleanButEmpty.failed > 0 && cleanButEmpty.problems.some((p) => /leave-off set is empty/.test(p)), JSON.stringify(cleanButEmpty));
const naming = await checkStagedDir(await stagedDir(letterText, ["block:no-such-block"]), { sot: SOT_WITHOUT, index: bareIndex, extraLeaveOff: none });
check("ids that name no block with a phrase to look for fail the run as well", naming.failed > 0 && naming.problems.some((p) => /no block with a phrase/.test(p)), JSON.stringify(naming));
const toldCheck = await checkStagedDir(await stagedDir(withJobAutoApp, []), { sot: SOT_WITHOUT, index: bareIndex, extraLeaveOff: new Set(["block:autoapply-tool"]) });
check("an id told at the command line still counts", toldCheck.files.some((f) => f.residue.some((p) => /left-off/.test(p))) && toldCheck.problems.length === 0, JSON.stringify(toldCheck));

console.log("a phrase he chooses is slotted out, recorded, and checked again");
check("slot phrases are trimmed and kept", readSlots(["  external risk signals ", "a warehouse or a terminal"]).join("|") === "external risk signals|a warehouse or a terminal");
check("a repeated phrase is kept once, in any case", readSlots(["Group Technology rotation", "group technology  rotation"]).length === 1);
let tooShort = "";
try {
  readSlots(["Go"]);
} catch (err: unknown) {
  tooShort = String(err);
}
check("a phrase too short to mean anything is refused: it would slot every sentence", /too short/.test(tooShort), tooShort);
let blank = "";
try {
  readSlots(["   "]);
} catch (err: unknown) {
  blank = String(err);
}
check("and so is a blank one", /too short|empty/.test(blank), blank);

const slotted = sanitiseLetter(
  ["A product that turns external risk signals into something a team can act on is where I would like to go deep. Job-Forge runs its LLM features locally."],
  { company: "GammaCo", title: "Data Analyst" },
  new Set<string>(),
  new Set<string>(),
  new Set(["External Risk Signals"]),
);
check(
  "a sentence carrying the phrase becomes the fact slot, in any case, and the next one stays",
  slotted.paragraphs[0] === `${FACT_SLOT} Job-Forge runs its LLM features locally.`,
  slotted.paragraphs[0] ?? "",
);
const slottedResume = sanitiseResume(RESUME, index, foreign, new Set<string>(), new Set(["client-facing reporting"]));
check("a resume bullet carrying the phrase is removed", !slottedResume.includes("client-facing reporting") && slottedResume.includes("Job-Forge - local-first"), slottedResume);

await folder(
  "GammaCo",
  "GammaCo",
  "Data Analyst",
  [
    "I am applying for the Data Analyst role in Sydney. I completed a Bachelor of Science in Computer Science at UNSW in December 2025.",
    "A product that turns external risk signals into something a team can act on is where I would like to go deep. Job-Forge runs its LLM features locally through Ollama so that no candidate data leaves the machine.",
    "Thank you for considering my application.",
  ],
  RESUME,
  "",
  "Data Analyst\nGammaCo is hiring in Sydney.",
);
const slotOut = join(dir, "staged-slots");
const slotReport = await stageFolders({
  from,
  folders: ["GammaCo"],
  out: slotOut,
  sot: SOT_WITH,
  index,
  extraLeaveOff: none,
  slots: ["external risk signals", "this phrase is in no document"],
});
const slottedText = await readFile(join(slotOut, "letter-data-1.txt"), "utf8");
check("the phrase is gone from the staged letter", !/external risk signals/i.test(slottedText) && slottedText.includes(FACT_SLOT) && slottedText.includes("Job-Forge runs its LLM"), slottedText);
const slotTokens = JSON.parse(await readFile(join(slotOut, "tokens.json"), "utf8")) as { slots?: string[] };
check("tokens.json records it", slotTokens.slots?.includes("external risk signals") === true, JSON.stringify(slotTokens.slots));
check("a phrase that matched nothing is reported, not silently inert", slotReport.unmatchedSlots.join() === "this phrase is in no document", JSON.stringify(slotReport.unmatchedSlots));
const slotClean = await checkStagedDir(slotOut, { sot: SOT_WITH, index, extraLeaveOff: none });
check("the check passes the residue of a set with the phrase gone", slotClean.files.every((f) => f.residue.length === 0), JSON.stringify(slotClean.files));
await writeFile(join(slotOut, "letter-data-1.txt"), `${slottedText.trimEnd()}\n\nExternal risk signals matter to me.\n`, "utf8");
const slotBack = await checkStagedDir(slotOut, { sot: SOT_WITH, index, extraLeaveOff: none });
check(
  "a phrase that reappears fails the check, whatever its case",
  slotBack.files.some((f) => f.file === "letter-data-1.txt" && f.residue.some((p) => /slotted out/.test(p) && /external risk signals/.test(p))) && slotBack.failed > 0,
  JSON.stringify(slotBack.files),
);
const slotAtCheck = await checkStagedDir(await stagedDir(`${letterText.trimEnd()}\n\nMy rotation was in Group Technology.\n`, ["block:autoapply-tool"]), {
  sot: SOT_WITH,
  index,
  extraLeaveOff: none,
  extraSlots: ["Group Technology"],
});
check("a phrase given only at check time is checked too", slotAtCheck.files.some((f) => f.residue.some((p) => /Group Technology/.test(p))), JSON.stringify(slotAtCheck.files));
const wholeOut = join(dir, "staged-whole");
const wholeReport = await stageFolders({ from, folders: ["GammaCo"], out: wholeOut, sot: SOT_WITH, index, extraLeaveOff: none, slots: ["Thank you for considering my application"] });
check(
  "a phrase that would leave a paragraph of nothing but slots refuses that letter, as any other cause would",
  wholeReport.refused.some((r) => r.kind === "letter" && /whole|only a slot/i.test(r.reason)),
  JSON.stringify(wholeReport.refused),
);

// Final review B, finding 8 (22 October 2026): the guard on --out wanted a
// separator after "profiles", so "--out <root>/profiles" passed it and the tool
// wrote tokens.json and its .txt files into the profiles root, which is the
// person's. Run as the CLI, because the guard is in main().
console.log("--out is never inside profiles/");
{
  const cliRoot = await mkdtemp(join(tmpdir(), "seeker-stage-cli-"));
  const profilesDir = join(cliRoot, "profiles");
  await mkdir(join(profilesDir, "t"), { recursive: true });
  await writeFile(join(profilesDir, "t", "USER.md"), SOT_WITH, "utf8");
  await writeFile(join(profilesDir, "t", "search.json"), JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  const pipelineDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const stageCli = (out: string): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, ["--import", "tsx", join("src", "stage-exemplars.ts"), "--profile", "t", "--from", from, "--folders", "GammaCo", "--out", out], {
      cwd: pipelineDir,
      env: { ...process.env, SEEKER_ROOT: cliRoot },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  for (const out of [profilesDir, join(profilesDir, "t"), join(profilesDir, "t", "exemplars")]) {
    const run = stageCli(out);
    check(`--out ${out.slice(cliRoot.length)} is refused before anything is staged`, run.status === 2 && /inside profiles/.test(run.out), `exit ${String(run.status)}: ${run.out.slice(-300)}`);
  }
  const written = (await readdir(profilesDir)).filter((n) => n !== "t");
  check("and nothing was written into the profiles root", written.length === 0, written.join(","));

  const root = join(cliRoot, "repo");
  const profilesRoot = join(root, "profiles");
  check("the bare profiles root is inside", insideProfiles(profilesRoot, profilesRoot));
  check("so is a profile's own exemplars directory", insideProfiles(join(profilesRoot, "danny", "exemplars"), profilesRoot));
  check("and a relative path that climbs back into it", insideProfiles(join(root, "sync", "..", "profiles", "danny"), profilesRoot));
  check("and a directory named profiles somewhere else", insideProfiles(join(cliRoot, "elsewhere", "profiles"), profilesRoot));
  check("a sibling that only starts with the word is outside", !insideProfiles(join(root, "profiles-staging"), profilesRoot));
  check("and so is a staging directory under sync", !insideProfiles(join(root, "sync", "danny", "exemplars-staged"), profilesRoot));
}

if (failures > 0) {
  console.error(`stage-exemplars: ${String(failures)} failed`);
  process.exit(1);
}
console.log("stage-exemplars: all passed");
