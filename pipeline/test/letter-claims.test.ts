// A letter's claims about time, about leading people and about level, its
// slots, and a fresh resume's summary under any heading, against
// test/fixtures/user-md-real-shape.md, which keeps the real USER.md's shape.
//
// Final review B, round 3 (22 October 2026): a duration, a team claim and a
// level word each stand only where the record states the same thing, and the
// record is every block's Role line, its dated lines and its verified
// sentences: never the Operator Profile's cautions or form answers, a recorded
// summary, a stack line or a blockquote. What the claim measured is not
// attempted ("eight months" of Minishift backs "eight months" of anything):
// that is the reviewer's to read. Over-refusal costs a retry; a false claim
// costs an application.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProfileIndex } from "../src/scoring/profile-index.js";
import { documentContext, letterDocumentProblems, resumeDocumentProblems, type LetterChecks } from "../src/land/document-quality.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "user-md-real-shape.md");
const SOT = await readFile(FIXTURE, "utf8");
const index = await loadProfileIndex(FIXTURE);
const doc = documentContext(SOT, index.blocks, new Date("2026-10-22T12:00:00Z"));

const TITLE = "Graduate Software Engineer";
const EMPLOYER = "RecordPoint";
const CLAIM = /amount of experience|team or people|level the record/;
function found(paragraph: string, atSend: boolean, checks: LetterChecks = {}): string[] {
  return letterDocumentProblems([paragraph], doc, `${checks.title ?? TITLE} ${EMPLOYER}`, { title: TITLE, employer: EMPLOYER, ...checks, atSend }).filter((p) =>
    CLAIM.test(p),
  );
}
function refused(name: string, paragraph: string, checks: LetterChecks = {}): void {
  for (const atSend of [false, true]) {
    const f = found(paragraph, atSend, checks);
    check(`refused ${atSend ? "at send" : "at the door"}: ${name}`, f.length > 0, `passed: ${paragraph}`);
  }
}
function passes(name: string, paragraph: string, checks: LetterChecks = {}): void {
  for (const atSend of [false, true]) {
    const f = found(paragraph, atSend, checks);
    check(`passes ${atSend ? "at send" : "at the door"}: ${name}`, f.length === 0, f.join(" | "));
  }
}

console.log("\nDurations\n");
for (const claim of [
  "I have four years of commercial software development experience, most recently at Harbourline Tax.",
  "I bring 4+ years of professional software engineering experience.",
  "I have three years of AI-assisted development behind me.",
  "I spent two months at Harbourline Tax building client-facing platforms.",
  "I bring at least four years of practice to the role.",
  "I have 4yrs of software development experience.",
  "I bring 4+yrs of software development experience.",
  "I have 4 yrs of software development experience.",
  "I have three and a half years of software development experience.",
  "I have 3.5 years of software development experience.",
  "I have four full years of software development experience.",
  "I spent four straight years building production software.",
  "I have 36 months of commercial experience.",
  "I have a couple of years of commercial experience.",
  "I have several years of commercial experience.",
  "I have a decade of programming behind me.",
  "I have spent the last decade writing software.",
  "I have the better part of a decade in software.",
  // Round 2's R2-3: a compound in a block ("10-year lagged") is no duration of anybody's.
  "I bring 10 years of experience in econometric modelling.",
  "I have ten years of data analysis experience.",
  // R2-4: a negation earlier in the clause excuses nothing in a letter.
  "I have no doubt that my five years of professional software engineering experience will help.",
  "I never stopped learning across eight years of commercial software engineering.",
  "Nothing in my eight years of commercial engineering has been wasted.",
  // R2-5: a duration written as dates.
  "I have been writing software professionally since 2019.",
  "I have been building software commercially since 2022.",
  "I have been building software commercially since the start of 2022.",
  "I have been a professional developer since my first year at UNSW in 2022.",
  "I have worked as a software developer from 2022 to 2026.",
  "I have developed software professionally between 2022 and 2026.",
  "My professional software career runs 2022–2026.",
]) {
  refused(claim, claim);
}
// R2-6: the title's own duration is no excuse for a claim about him.
refused("12 months, from a 12-month contract's title", "I have 12 months of commercial data analysis experience.", { title: "Data Analyst - 12-month Contract" });
refused("2 years, from a 2 year rotation's title", "I have 2 years of professional software experience.", { title: "Graduate Program (2 year rotation)" });

passes("a duration a block records", "Minishift, which I have continued on my own for eight months, now runs on self-hosted PostgreSQL.");
passes("since the start of a block still under way", "I have been building Minishift since 2026.");
passes("and with its month", "I have been building Minishift since January 2026.");
// Accepted, and the reviewer's: what a recorded duration measured is not read,
// so Minishift's start backs "since 2026" said of a job that has ended.
passes("accepted residual: a block still under way backs its start year for any sentence", "I have worked at Harbourline Tax since 2026.");
passes("months within one year are no range of years", "I worked as a Software Engineer at Harbourline Tax from June to August 2026.");
passes("a range a block's dates hold", "I worked at Harbourline Tax from June 2026 to August 2026.");
passes("a range a verified line holds", "I was Vice President of the Harbour Cultural Society from Oct 2023 to Oct 2024.");
passes("a compound the record states with the word after it", "In ECON3208 I compared 3-, 5- and 10-year lagged temperature specifications.");
passes("the advertised title, named as written", "I am applying for the Data Analyst - 12-month Contract role.", { title: "Data Analyst - 12-month Contract" });
passes("the ad's requirement, with no I", "The role asks for three years of experience with React.");
// A count before another noun and "a month" or "this year" is a rate, not a length of time (round 2, B3).
passes("a count of things a month is no duration", "With my COMP3900 team I shipped 26 test files a month.");
passes("nor a count of people this year", "I know the team has grown to 80 engineers this year.");
passes("the employer's own window, with no I in its clause", "I completed my degree in December 2025, which sits inside your June 2024 to June 2026 window.");
refused("but not his claim beside 'your'", "Like your team, I have worked in software from 2022 to 2026.");
// "your" excuses a range of years alone, the employer's window: a duration, a
// team or a level beside it is still his.
passes("the employer's window, a compound 'your' opens", "I completed my degree in December 2025, which is inside your three-year window.");
refused("a duration beside 'your'", "Your team would gain four years of commercial experience.");
refused("a team claim beside 'your'", "Your team would gain someone who managed five engineers.");
refused("a level word beside 'your'", "Your team would gain a senior engineer.");
// Accepted over-refusal: "since" reads as a start, and graduation starts no
// recorded range. "After graduating" says the same and passes.
refused("accepted over-refusal: since graduating", "Since graduating in December 2025, I have built Minishift on my own.");
passes("and the plain form of it", "After graduating in December 2025, I have built Minishift on my own.");

console.log("\nTeam claims\n");
for (const claim of [
  "As a Software Engineer at Harbourline Tax I managed a team of twelve engineers.",
  "I led a team of five on the capstone.",
  "At Harbourline Tax I led the engineering team.",
  "At Harbourline Tax I led over 12 engineers.",
  "At Harbourline Tax I led up to 12 engineers.",
  "At Harbourline Tax I led around 12 engineers.",
  "At Harbourline Tax I led 10-15 engineers.",
  "At Harbourline Tax I led twelve senior software engineers.",
  "At Harbourline Tax I managed a 12-strong team.",
  "At Harbourline Tax I was tech lead of a 5-person team.",
  "At Harbourline Tax I was responsible for five engineers.",
  "At Harbourline Tax I was in charge of five engineers.",
  // Round 2's R2-7: the count first, the noun forms, "reported to me".
  "At Harbourline Tax, a team of five engineers that I ran rebuilt the forms system.",
  "The five engineers I managed at Harbourline Tax shipped harbourline.example.",
  "At Harbourline Tax five engineers reported to me.",
  "At Harbourline Tax, five engineers reported directly to me.",
  "At Harbourline Tax five engineers worked under my direction.",
  "At Harbourline Tax I was team leader for five engineers.",
  "At Harbourline Tax I was the manager of five engineers.",
  "At Harbourline Tax I had five direct reports.",
  // A negation, or "your", excuses no team claim in a letter.
  "I never hesitated when I managed five engineers at Harbourline Tax.",
  "I have no doubt that leading five engineers at Harbourline Tax prepared me.",
  "Like your team, I managed a team at Harbourline Tax.",
  "Like yours, my team at Harbourline Tax was one I managed closely.",
  "At Riverbend I optimised team operations with those 10 colleagues, all of whom I supervised.",
]) {
  refused(claim, claim);
}
passes("a team named with no lead verb", "With a five-person COMP3900 team I built a rostering system.");
passes("coordinating with a team the record names", "At Riverbend Fine Foods I coordinated with a team of 10 to meet daily dispatch deadlines.");
passes("collaborating in one", "In COMP4920 I collaborated in a team of five to produce technical reports.");

console.log("\nLevel words\n");
refused("Senior", "As a Senior Software Engineer at Harbourline Tax, I built harbourline.example.");
refused("lead", "As the lead engineer at Harbourline Tax, I built harbourline.example.");
refused("Head of", "As Head of Engineering at Harbourline Tax, I built harbourline.example.");
refused("Principal", "As a Principal Engineer at Harbourline Tax, I built harbourline.example.");
passes("a title a Role line holds", "As Director and Volunteer at Example Rotary Club I ran charity events.");
passes("a title a verified line holds", "As Vice President (Socials & HR) of the Harbour Cultural Society I coordinated an annual Gala for 100+ attendees.");
passes("the advertised title, named as written", "I am applying for the Senior Data Analyst role.", { title: "Senior Data Analyst" });
refused("but not the same word about him", "As a senior analyst at Harbourline Tax I built dashboards.", { title: "Senior Data Analyst" });
passes("a part of the title, as a letter names the role", "I am applying for the Senior Front End Software Engineer position at the ABC.", { title: "Senior Front End Software Engineer | Digital Archiving Platforms" });
passes("'lead' as a verb claims no level", "I should lead with the obvious question: I am based in Sydney.");
passes("nor as the employer's", "You lead with engineering fundamentals, and that is the part I would want to be judged on.");
refused("but as a title it does", "At Harbourline Tax I was the team lead for the forms system.");

console.log("\nThe greeting and the sign-off\n");
{
  const framing = { greeting: "Dear Hiring Manager,", signOff: "Kind regards,\nTest Person, Senior Software Engineer, four years of commercial experience" };
  for (const atSend of [false, true]) {
    const all = letterDocumentProblems(["I am applying for the Graduate Software Engineer role."], doc, `${TITLE} ${EMPLOYER}`, { title: TITLE, employer: EMPLOYER, framing, atSend });
    check(`a level and a duration in the sign-off are refused ${atSend ? "at send" : "at the door"}`, all.some((p) => /level the record/.test(p)) && all.some((p) => /amount of experience/.test(p)), all.join(" | "));
    check(`and the sign-off is not read as one typed into a paragraph ${atSend ? "at send" : "at the door"}`, !all.some((p) => /sign-off inside paragraph/.test(p)), all.join(" | "));
    const slotted = letterDocumentProblems(["I am applying for the role."], doc, "", { framing: { greeting: "Dear [Hiring Manager],", signOff: "Kind regards," }, atSend });
    check(`a slot in the greeting is refused ${atSend ? "at send" : "at the door"}`, slotted.some((p) => /placeholder/.test(p) && p.includes("[Hiring Manager]")), slotted.join(" | "));
    const plain = letterDocumentProblems(["I am applying for the role."], doc, "", { framing: { greeting: "Dear Hiring Manager,", signOff: "Kind regards," }, atSend });
    check(`control: the fixed greeting and sign-off ${atSend ? "at send" : "at the door"}`, plain.length === 0, plain.join(" | "));
  }
}

console.log("\nA bracketed slot in a letter\n");
for (const atSend of [false, true]) {
  const where = atSend ? "at send" : "at the door";
  const slotted = letterDocumentProblems(
    ["I am applying for the [the advertised title] role at [Employer].", "[a recent fact about the employer, from its research notes] That is the work I want to do."],
    doc,
    "Graduate Software Engineer RecordPoint",
    { atSend },
  );
  check(`the reviewer's slots are refused ${where}`, slotted.some((p) => /placeholder/.test(p) && p.includes("[Employer]")), slotted.join(" | "));
  for (const slot of ["[name]", "{Employer}", "{{company}}", "<Employer>", "［Employer］", "【Employer】", "[the\nadvertised title]"]) {
    const f = letterDocumentProblems([`I am applying for the role at ${slot}.`], doc, "", { atSend });
    check(`refused ${where}: ${JSON.stringify(slot)}`, f.some((p) => /placeholder/.test(p)), f.join(" | "));
  }
  const clean = letterDocumentProblems(["Thank you for considering my application."], doc, "", { atSend }).filter((p) => /placeholder/.test(p));
  check(`control: no brackets, no finding ${where}`, clean.length === 0, clean.join(" | "));
}

console.log("\nA fresh summary under any summary or profile heading, or none\n");
{
  const resume = (heading: string | null, summary: string): string =>
    [
      "Test Person",
      "Software Engineer",
      "Ashfield, NSW 2131 | 0412345678 | test.person@example.com",
      "",
      ...(heading === null ? [] : [heading]),
      summary,
      "",
      "EXPERIENCE",
      "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (Jun 2026 - Aug 2026)",
      "- Built harbourline.example, a client-facing platform where property clients view their reports.",
      "",
      "EDUCATION",
      "University of New South Wales",
    ].join("\n");
  const BAD = "Senior engineer who leads platform teams and has scaled enterprise systems for global banks.";
  const fresh = { fresh: { cited: ["block:harbourlinetax-systems-developer"] } };
  for (const heading of [
    "PROFESSIONAL SUMMARY",
    "PROFILE",
    "SUMMARY OF QUALIFICATIONS",
    "CAREER PROFILE",
    "Professional Profile",
    "SUMMARY",
    "SUMMARY:",
    "PROFESSIONAL SUMMARY:",
    "Summary.",
    "PROFILE — SOFTWARE",
    "ABOUT ME",
    "OVERVIEW",
    "CAREER OBJECTIVE",
    "OBJECTIVE",
    "PERSONAL STATEMENT",
    "CAREER SUMMARY",
    null,
  ]) {
    const f = resumeDocumentProblems(resume(heading, BAD), doc, "Software Engineer", fresh);
    check(`refused under ${JSON.stringify(heading)}`, f.some((p) => p.includes("summary sentence")), f.join(" | "));
  }
  const both = resumeDocumentProblems(
    resume("PROFESSIONAL SUMMARY", "Software engineer at Harbourline Tax.").replace("EXPERIENCE", `PROFILE\n${BAD}\n\nEXPERIENCE`),
    doc,
    "Software Engineer",
    fresh,
  );
  check("every summary section is checked, not the first only", both.some((p) => p.includes("summary sentence")), both.join(" | "));
  const clean = resumeDocumentProblems(resume("SUMMARY:", "Software engineer at Harbourline Tax who built a client-facing platform."), doc, "Software Engineer", fresh);
  check("control: a summary the record supports passes under 'SUMMARY:'", !clean.some((p) => p.includes("summary sentence")), clean.join(" | "));
  const none = resumeDocumentProblems(resume(null, "").replace("\n\n\nEXPERIENCE", "\n\nEXPERIENCE"), doc, "Software Engineer", fresh);
  check("control: a resume with no summary at all has none to refuse", !none.some((p) => p.includes("summary sentence")), none.join(" | "));
}

// Final review B, round 4 (22 October 2026): the round 3 re-review's bypasses
// (refused) and over-refusals (passed), each written verbatim from its probes,
// and the dated-range rule the B3 ruling added. The design is round 3's: a
// string match decides only what it decides exactly.
const DUO = "block:harbourlinetax-systems-developer";
const MINI = "block:minishift-saas";

console.log("\nRound 4: the advertised title is a frame, not an excuse (R3-1)\n");
refused("a level in the title, claimed as his", "As a Senior Software Engineer at Harbourline Tax, I built harbourline.example.", { title: "Senior Software Engineer" });
refused("the title's duration, said of his job", "I completed a 12-month contract as a Software Engineer at Harbourline Tax.", { title: "Data Analyst - 12-month Contract" });
refused("the title's rotation, said of his job", "At Harbourline Tax I completed a 2 year rotation across the engineering teams.", { title: "Graduate Program (2 year rotation)" });
{
  const framing = { greeting: "Dear Hiring Manager,", signOff: "Kind regards,\nTest Person, Senior Software Engineer" };
  for (const atSend of [false, true]) {
    const all = letterDocumentProblems(["I am applying for the Senior Software Engineer role."], doc, "", { title: "Senior Software Engineer", employer: EMPLOYER, framing, atSend });
    check(`the title's level in the sign-off is refused ${atSend ? "at send" : "at the door"}`, all.some((p) => /level the record/.test(p)), all.join(" | "));
  }
}
passes("the title naming the role applied for", "I am applying for the Senior Software Engineer role.", { title: "Senior Software Engineer" });
passes("after 'apply for this'", "I am excited to apply for this Senior Data Analyst position.", { title: "Senior Data Analyst" });
passes("and after 'applying for' with no noun", "I am applying for the Senior Data Analyst, as advertised on SEEK.", { title: "Senior Data Analyst" });

console.log("\nRound 4: only the advertisement's own words excuse a claim (R3-3)\n");
for (const claim of [
  "With at least two years of commercial software engineering behind me, I can start immediately.",
  "At least two years of commercial software engineering experience sits behind this application.",
  "A minimum of two years of commercial experience is what I bring.",
  "My experience: at least two years of commercial software engineering.",
  "In the role of Senior Software Engineer at Harbourline Tax, I rebuilt the forms system.",
  "In the position of Lead Engineer at Harbourline Tax, I rebuilt the forms system.",
  "In the role of team lead for five engineers at Harbourline Tax, I rebuilt the forms system.",
  "The ad asks for two years, and I have two years of commercial experience.",
]) {
  refused(claim, claim);
}
passes("the ad asks, with 'at least'", "The ad asks for at least two years of commercial experience.");
// The employer as "you" is the ad's own voice in a letter: every requirement
// the workstation's letters quote is written so.
passes("you ask for", "You ask for two or more years with C# .NET Core.");
passes("you are looking for", "You are looking for two to five years of experience.");
passes("you require", "You require between one and a half and two years of hands-on commercial experience.");
refused("you ask for, then his claim", "You ask for two years, and I have two years of commercial experience.");
passes("the role requires a minimum", "The role requires a minimum of two years in React.");
passes("the position description lists", "The position description lists three years of SQL.");

console.log("\nRound 4: durations the claim reader did not read (R3-4, R3-5)\n");
for (const claim of [
  "I have a year of commercial software engineering experience.",
  "I bring a year and a half of professional software development experience.",
  "I have half a year of commercial software engineering experience.",
  "Over the past few years I have worked commercially as a software engineer.",
  "For the last couple of years I have built production software commercially.",
  "From 2022 onwards I have built software commercially.",
  "Starting in 2022, I have worked professionally as a software engineer.",
  "My professional software career runs 2022–26.",
  "I worked as a professional software developer from 2022-26.",
  "I have two\u00a0years of commercial software engineering experience.",
  "I have 2\u202fyears of commercial software engineering experience.",
  "I bring a two\u2011year record of commercial software delivery.",
  "I bring a full year of commercial software experience.",
]) {
  refused(claim, claim);
}
passes("'a month' after a count of things is still a rate", "With my COMP3900 team I shipped 26 test files a month.");
passes("'a year' as a frequency is no duration", "I review the record once a year.");

console.log("\nRound 4: a duration no longer than a cited block's dates (the B3 ruling)\n");
// A letter cites Harbourline Tax beside a longer block, as nearly every letter does
// (`citeMostRecentPaidRole`): read as "any cited block", Minishift's nine
// months passed the "three months" the ruling keeps refused. So the bound is
// the shortest cited range, or the range of a cited block the sentence names.
const KOALA = "block:wattle-living-operations";
const BOTH = [DUO, MINI];
passes("two months, Harbourline Tax and Minishift cited (1 June to 5 August 2026)", "I worked as a Software Engineer at Harbourline Tax for two months.", { cited: BOTH });
passes("two months with no name: no longer than any cited block's dates", "My paid experience is two months.", { cited: BOTH });
passes("just over two months, cited", "I spent just over two months at Harbourline Tax building client-facing platforms.", { cited: BOTH });
refused("three months, cited: longer than Harbourline Tax's dates", "My paid experience is three months as a Software Engineer at Harbourline Tax.", { cited: BOTH });
refused("three months, naming nothing: longer than the shortest cited range", "My paid experience is three months.", { cited: BOTH });
refused("two months, cited by nothing", "I worked as a Software Engineer at Harbourline Tax for two months.");
refused("a year, Minishift cited: nine months to date", "I have a year of experience building Minishift.", { cited: [MINI] });
passes("nine months, Minishift named (January 2026 to present)", "I have built Minishift for nine months.", { cited: BOTH });
refused("nine months, naming no block, Harbourline Tax cited", "I have nine months of experience building production software.", { cited: BOTH });
refused("ten months, Minishift named", "I have built Minishift for ten months.", { cited: BOTH });
passes("six months, Wattle Living named (November 2025 to 31 May 2026)", "I spent six months as Technology & Operations Coordinator at Wattle Living.", { cited: [DUO, KOALA] });
refused("seven months, Wattle Living named", "I spent seven months as Technology & Operations Coordinator at Wattle Living.", { cited: [DUO, KOALA] });

console.log("\nRound 4: the education lines are a source for study, and only for study (R3-4)\n");
passes("the degree's months, in a sentence about study", "I studied my double degree at UNSW from February 2022 to December 2025.");
passes("the degree's years", "My degree at UNSW ran from 2022 to 2025.");
passes("the degree's years in brackets", "I completed a double degree at UNSW (2022–2025).");
passes("a three-year degree: February 2022 to December 2025, floored", "I completed a three-year degree in actuarial studies.");
passes("three years of study", "I completed three years of study in actuarial science before my final year.");
refused("accepted over-refusal: four years is longer than the dates, floored", "I finished my four-year double degree at UNSW in December 2025.");
refused("the degree's years said of work", "I worked as a software developer from 2022 to 2025.");
refused("three years of experience beside a degree", "I have three years of commercial experience alongside my degree.");
refused("three years of commercial experience", "I have three years of commercial software engineering experience.");

console.log("\nRound 4: team claims (R3-5)\n");
refused("reporting to me", "At Harbourline Tax I had five engineers reporting to me.");
refused("under me", "At Harbourline Tax I had five engineers under me.");
passes("under the CTO claims no lead", "At Harbourline Tax I worked under the CTO on the forms system.");

console.log("\nRound 4: level words claim a level as a title, never in ordinary English (R3-5)\n");
for (const claim of [
  "As Team Leader at Harbourline Tax, I rebuilt the forms system.",
  "As the head engineer at Harbourline Tax, I rebuilt the forms system.",
  "I was Lead Software Engineer at Harbourline Tax.",
  "At Harbourline Tax I worked as the company's Lead Data Analyst.",
  "At Harbourline Tax I worked as lead engineer.",
  "I was Head of Engineering at Harbourline Tax.",
  "I was a Senior Front End Software Engineer at Harbourline Tax.",
]) {
  refused(claim, claim);
}
// Accepted, as in round 3: a title the record holds ("Director" of the Rotary
// club) stands; which organisation a sentence gives it to is the reviewer's.
passes("accepted residual: a recorded title said of another employer", "I was a director at Harbourline Tax.");
// Accepted, as ruled for round 3: "senior" about another person reads as one.
refused("accepted over-refusal: a senior engineer about another person", "At Harbourline Tax a senior engineer reviewed my early work.");
for (const [name, sentence] of [
  ["principal component analysis", "In ECON3208 I used principal component analysis on panel data."],
  ["the principal reason", "The principal reason I am applying is the data platform."],
  ["the lead time", "At Riverbend I helped cut the lead time on outgoing orders."],
  ["take the lead", "I am glad to take the lead on documentation when a team needs it."],
  ["chief among", "Chief among my reasons is the chance to work on pricing models."],
  ["reporting to the Head of", "I would welcome reporting to the Head of Data."],
  ["the role reports to the Head of", "The role reports to the Head of Data, and I would welcome that."],
  ["reported to the Head of", "At Harbourline Tax I reported to the Head of Engineering."],
  ["senior stakeholders", "At Wattle Living I reported weekly to senior stakeholders."],
] as const) {
  passes(name, sentence);
}
for (const greeting of ["Dear Head of Data and Analytics,", "Dear Senior Talent Partner,"]) {
  for (const atSend of [false, true]) {
    const all = letterDocumentProblems(["I am applying for the Graduate Software Engineer role."], doc, "", { title: TITLE, employer: EMPLOYER, framing: { greeting, signOff: "Kind regards," }, atSend }).filter((p) => CLAIM.test(p));
    check(`a level word in the greeting addresses the reader ${atSend ? "at send" : "at the door"}: ${greeting}`, all.length === 0, all.join(" | "));
  }
}

console.log("\nRound 4: a slot in any bracket pair, never parentheses (R3-8)\n");
for (const atSend of [false, true]) {
  const where = atSend ? "at send" : "at the door";
  for (const slot of ["⟨Employer⟩", "〔Employer〕", "「Employer」", "⁅Employer⁆"]) {
    const f = letterDocumentProblems([`I am applying for the role at ${slot}.`], doc, "", { atSend });
    check(`refused ${where}: ${JSON.stringify(slot)}`, f.some((p) => /placeholder/.test(p)), f.join(" | "));
  }
  const parens = letterDocumentProblems(["I completed the Computer Science Project (COMP3900) at UNSW (2022–2025)."], doc, "", { atSend }).filter((p) => /placeholder/.test(p));
  check(`parentheses are no slot ${where}`, parens.length === 0, parens.join(" | "));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
