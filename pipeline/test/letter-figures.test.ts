// Guardrail 5 over a letter, against the shape of the real USER.md
// (test/fixtures/user-md-real-shape.md, which keeps that file's shape).
//
// Final review B, round 3 (22 October 2026). Two rounds of reading each
// sentence for whose it was measured recall and precision getting worse at
// once, so the door now decides only what a string match decides exactly:
//
// - one figure rule: every figure in a letter, read with its magnitude, its
//   words and its class ("15 million" is not "15", "$10,000" is not "10,000
//   items"), is a figure the record states as fact (each block's Role, dated
//   and verified lines, the education lines and the standing facts) or one
//   the advertisement's title states. Never a caution, a blockquote, the Open
//   Questions or the Operator Profile's form answers. Who the sentence is about
//   does not enter into it;
// - one employer check: a sentence that names the employer carries no figure
//   but the title's;
// - no employer figure at all: the writer is handed no research quote with a
//   figure in it (letter-research.test.ts), so the employer's figures are not
//   on this list of sources.
//
// The residual is accepted and stated: a figure the record holds, written
// about something else, passes here. The reviewer reads it against the cited
// blocks before anything is sent.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProfileIndex } from "../src/scoring/profile-index.js";
import { letterClaimRecord } from "../src/land/document-quality.js";
import { figureKeys, letterNumberProblems, letterRecord, namesEmployer, type NumberContext } from "../src/land/letter-numbers.js";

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
const RECORD = letterRecord(SOT, index.blocks);

const ctxFor = (employer = "RecordPoint", title = "Graduate Software Engineer"): NumberContext => ({ record: RECORD, title: figureKeys(title), employer });
const problems = (sentence: string, ctx: NumberContext = ctxFor()): string[] => letterNumberProblems([sentence], ctx);
const refused = (sentence: string, ctx: NumberContext = ctxFor()): boolean => problems(sentence, ctx).length > 0;
const passes = (name: string, sentence: string, ctx: NumberContext = ctxFor()): void => check(name, !refused(sentence, ctx), problems(sentence, ctx).join(" | "));
const refuses = (name: string, sentence: string, ctx: NumberContext = ctxFor()): void => check(name, refused(sentence, ctx), `passed: ${sentence}`);

console.log("\nThe record's figures are what its blocks state as fact\n");
{
  for (const figure of ["57430", "13135", "8950", "10000", "50", "100%", "80%", "20%", "10%", "15%", "26", "32", "68", "300", "2022", "2025", "2026", "0.7058"]) {
    check(`holds ${figure}`, RECORD.has(figure), [...RECORD].join(" "));
  }
  // The real file's cautions write figures so that nothing may quote them; the
  // Open Questions and the provenance notes hold every day of the month.
  for (const figure of ["100000", "500$", "500", "145", "393", "540", "505", "1000", "24100", "15000000"]) {
    check(`does not hold ${figure}`, !RECORD.has(figure));
  }
  check("nor a stack's version numbers as figures: React 18 and Next.js 16 count nothing", !RECORD.has("18") && !RECORD.has("16"));
}

console.log("\nOne rule for every sentence, whoever it is about\n");
{
  passes("his figure in the first person", "With a five-person COMP3900 team we reached 100% test coverage.");
  passes("his figure with no I in the sentence (round 2 refused it)", "The capstone reached 100% test coverage through unit and integration testing.");
  passes("and in a router lead-in with no I", "Also relevant: built a full-stack scheduling system automating rostering for teams of 50+ people.");
  passes("a figure in words that the record states", "Covered by twenty-six test files, Super Compare is my most tested project.");
  passes("'per cent' is '%'", "I increased individual sales by 15 per cent at Hearth.");
  passes("the education lines are a source: the year he finished", "I completed my degree at UNSW in December 2025.");
  passes("as is a range a verified line states", "In ECON3208 I estimated eight fixed-effects panel models on 13,135 observations, 8,950 after cleaning.");
  passes("the ad's title is a source in any sentence", "The 2027 intake starts in February.", ctxFor("RecordPoint", "2027 Graduate Program"));
  passes("'one of' is not a figure", "Super Compare is one of the projects I am proudest of.");
  passes("'a day' is not a figure", "I would bring that to the work every day.");
}

console.log("\nA figure the record does not state is refused\n");
{
  refuses("15 million is not his 15", "At Harbourline Tax I processed 15 million records a day.");
  refuses("nor fifteen million", "At Harbourline Tax I processed fifteen million records.");
  refuses("nor 15m", "At Harbourline Tax I processed 15m records.");
  refuses("nor 15 billion", "I built pipelines that moved 15 billion rows.");
  refuses("nor 15,000,000", "At Harbourline Tax I processed 15,000,000 records.");
  for (const sentence of [
    "At Harbourline Tax I processed one and a half million records.",
    "At Harbourline Tax I processed a million and a half records.",
    "At Harbourline Tax I processed half a million records.",
    "At Harbourline Tax I processed 15 M records.",
    "At Harbourline Tax I processed 15MM records.",
    "At Harbourline Tax I processed 15 mil records.",
  ]) {
    refuses(`a magnitude: ${sentence}`, sentence);
  }
  refuses("a percentage the record never states", "At Harbourline Tax I cut costs by 40%.");
  refuses("the class is kept: $10,000 is not 10,000 items", "At Riverbend Fine Foods I saved $10,000 a week.");
  refuses("nor 10x his plain 10", "At Harbourline Tax I made the pipeline 10x faster.");
  refuses("nor 40 percentage points", "At Harbourline Tax I improved accuracy by 40 percentage points.");
  refuses("nor a word for money: 10,000 dollars", "At Harbourline Tax I saved the company 10,000 dollars a year.");
  refuses("a caution's figure in digits: Minishift's revenue target", "Minishift earns AU$500 a month in revenue.");
  refuses("and in words: the road-safety dataset it overstated", "I classified more than a hundred thousand road-fatality records.");
  refuses("and the Open Questions' 1,000", "At Harbourline Tax I cut subscription costs by $1,000 a month.");
  refuses("a number held only by a stack line", "At Harbourline Tax I shipped 18 features.");
  refuses("a course code he never took", "In COMP4511 I studied interaction design.");
  passes("his own course code and his stack's names", "With my COMP3900 team I built a scheduler, and at Harbourline Tax I deployed to AWS EC2 and moved workflows to n8n.");
  passes("a stack's own version, named with its tool", "I built RecipeBrowser on Next.js 16 and Super Compare on React 18.");
  refuses("but not the version on another tool", "I built Super Compare on React 16.");
}

console.log("\nA sentence naming the employer carries only the title's figures\n");
{
  // 40 is in the record (the 40 Hour Famine), so only the employer check stops it.
  refuses("a figure the record holds, about the employer", "RecordPoint has 40 staff.");
  refuses("his own figure beside the employer's name", "I want to join RecordPoint after reaching 100% test coverage.");
  refuses("his graduation year beside it", "I am applying to RecordPoint having completed my degree in December 2025.");
  refuses("an employer figure, even the one its page states", "RecordPoint is processing 15 million data transactions a day.");
  passes("the title's figure beside the name", "I am applying for the 2027 Graduate Program at RecordPoint.", ctxFor("RecordPoint", "2027 Graduate Program"));
  refuses("the digits inside a name come from the title alone there", "RecordPoint's FY2026 results were strong.");
  const named: Array<[string, string]> = [
    ["TAL", "TAL has 40 offices."],
    ["AIA Australia", "AIA employs 300 people in Sydney."],
    ["QBE Insurance", "QBE has 50 branches."],
    ["nib", "nib has 50 branches."],
    ["EY", "EY hires 300 graduates a year."],
    ["PwC", "PwC hires 300 graduates a year."],
    ["Health Partners", "Health Partners has 50 branches."],
    ["Westpac Group", "Westpac has 50 branches."],
    ["Commonwealth Bank of Australia", "The Commonwealth Bank has 50 branches."],
  ];
  for (const [employer, sentence] of named) refuses(`${employer} is named: ${sentence}`, sentence, ctxFor(employer));
  passes("the employer's own digits are its name", "I am applying for the Software Engineer role at O3.", ctxFor("O3"));
  passes("and its own number words", "I am applying for the Store Manager role at 7-Eleven.", ctxFor("7-Eleven"));
  passes("a word of the name alone is not the name", "As a Software Engineer I reached 100% test coverage.", ctxFor("Acme Software"));
  passes("an acronym is matched as written: 'tal' is not TAL", "The tal of 40 hours stood.", ctxFor("TAL"));
  // The ledger key takes "Australia" off, which left "standards" as the name of
  // Standards Australia; measured on a real letter about his own project.
  passes("a word the key leaves is not the name: 'standards' of Standards Australia", "Northwind Technologies codified six architecture standards across six routes.", ctxFor("Standards Australia"));
  refuses("while the name is", "Standards Australia has 50 staff.", ctxFor("Standards Australia"));
  check("namesEmployer: the name in any case", namesEmployer("i like recordpoint", "RecordPoint") && namesEmployer("RecordPoint's platform", "RecordPoint Pty Ltd"));
  check("namesEmployer: not a name it does not hold", !namesEmployer("The company ships weekly.", "RecordPoint"));
  // Accepted, and the reviewer's: an employer named only by a pronoun or a
  // common noun is not named, so a figure the record holds passes there.
  passes("accepted residual: 'the company' with a figure the record holds", "The company has 40 staff.");
  refuses("and a figure the record does not hold is still refused there", "The company has 41 staff.");
}

console.log("\nThe greeting and the sign-off are read too\n");
{
  const framed = letterNumberProblems(["I am applying for the Graduate Software Engineer role."], ctxFor(), {
    greeting: "Dear RecordPoint team of 300,",
    signOff: "Kind regards,\nTest Person, 41 years of experience",
  });
  check("a figure in the greeting naming the employer is refused", framed.some((p) => p.startsWith("the greeting")), framed.join(" | "));
  check("and one the record does not hold in the sign-off", framed.some((p) => p.startsWith("the sign-off")), framed.join(" | "));
  const plain = letterNumberProblems(["I am applying for the Graduate Software Engineer role."], ctxFor(), { greeting: "Dear Hiring Manager,", signOff: "Kind regards," });
  check("control: the fixed greeting and sign-off carry none", plain.length === 0, plain.join(" | "));
}

console.log("\nSentences are cut where a company's name ends one\n");
{
  passes(
    "a router opening ending 'Pty Ltd.' does not join the evidence after it",
    "I am applying for the Graduate role at Acme Pty Ltd. In brief: built a full-stack scheduling system automating rostering for teams of 50+ people.",
    ctxFor("Acme Pty Ltd"),
  );
  refuses("nor does an abbreviation cut the name from its figure", "At the bank I worked with Prof. Smith, and RecordPoint has 40 staff.");
}

// Final review B, round 4 (22 October 2026): the names letters actually write
// for an employer (R3-2), and figures written as a code, a multiplier or "pc"
// (R3-7). Each sentence is the round 3 re-review's probe, verbatim.
console.log("\nRound 4: the employer as letters name it (R3-2)\n");
{
  const named: Array<[string, string]> = [
    ["PwC Australia", "PwC hires 300 graduates a year."],
    ["Prysmian Australia", "Prysmian employs 300 people in New South Wales."],
    ["Konami Australia", "Konami ships 300 orders a day."],
    ["Westpac Bank", "Westpac runs 300 branches across New South Wales."],
    ["Westpac Banking Corporation", "Westpac runs 300 branches."],
    ["Zurich Financial Services Australia", "Zurich insures 10,000 businesses in Australia."],
    ["Howden Insurance Brokers (Australia)", "Howden places 300 policies a day."],
    ["Allianz Australia Insurance Ltd", "Allianz insures 300 businesses."],
    ["nib health funds limited", "nib covers 300 businesses."],
    ["National Australia Bank", "NAB employs 300 people in its Sydney data team."],
    ["Ernst & Young", "EY hires 300 graduates a year."],
    ["Australian Broadcasting Corporation", "The ABC reaches 300 communities across Australia."],
    ["Reserve Bank of Australia", "The RBA employs 300 economists."],
    ["O3", "O3 has 300 engineers in Sydney."],
    ["O3", "I am applying to O3, which has 300 engineers."],
    ["Origin Energy", "Origin supplies 300 homes."],
    ["Standards Australia", "STANDARDS AUSTRALIA publishes 300 standards a year."],
  ];
  for (const [employer, sentence] of named) refuses(`${employer} is named: ${sentence}`, sentence, ctxFor(employer));
  // A word of the name in lower case names the employer only where the name
  // itself writes it so: "standards", "origin", "reserve" are ordinary words.
  passes("'origin' in lower case is a word", "The origin of those 300 hours was the Example Rotary Club.", ctxFor("Origin Energy"));
  passes("'reserve' in lower case is a word", "I reserve 50 minutes a day for code review.", ctxFor("Reserve Bank of Australia"));
  // An acronym made from a name is read in capitals only: "to" is no Tech One.
  passes("an acronym made from the name, in lower case, is a word", "I moved 50 workflows to the new system.", ctxFor("Tech One"));
  // Accepted, and the reviewer's: a brand that is not in the recorded name.
  passes("accepted residual: a brand alias", "CommBank serves 300 businesses in Sydney.", ctxFor("Commonwealth Bank"));
  // A short form his record uses as a word is his word first (the round 2
  // ruling, for the forms round 4 adds): AWS is on his Harbourline Tax stack line.
  passes("an initialism his record uses is his word", "On AWS, as a Software Engineer at Harbourline Tax in 2026, I deployed to EC2.", ctxFor("Amazon Web Services"));
  refuses("while the employer's own word still names it", "Amazon employs 300 people in Sydney.", ctxFor("Amazon Web Services"));
  check("namesEmployer: capitals as written are not excused by his record", namesEmployer("TAL has offices.", "TAL", new Set(["tal"])));
  // A word of the name that names the employer is not taken out before the
  // figures are read: "Seven" of Seven West Media is a number word, and taking
  // it out let "seven million" read as no figure at all.
  refuses("a number word the name opens with is still a figure", "At Harbourline Tax I processed seven million records.", ctxFor("Seven West Media"));
  check("namesEmployer: the first distinctive word", namesEmployer("Westpac runs branches.", "Westpac Banking Corporation"));
  check("namesEmployer: not a place or common word first ('Bank' of Bank of Queensland)", !namesEmployer("The bank was slow.", "Bank of Queensland") && !namesEmployer("Bank holidays apply.", "Bank of Queensland"));
  check("namesEmployer: the acronym of its capitalised words", namesEmployer("BOQ is hiring.", "Bank of Queensland") && namesEmployer("NAB is hiring.", "National Australia Bank"));
}

console.log("\nRound 4: a figure written as a code, a multiplier or 'pc' (R3-7)\n");
{
  refuses("a currency code glued to the digits", "Minishift now earns AUD500 a month.");
  refuses("and spaced", "Minishift now earns AUD 500 a month.");
  refuses("a multiplier before the digits", "At Harbourline Tax I made the reporting pipeline x10 faster.");
  refuses("a multiplier in a word", "At Harbourline Tax I made reporting tenfold faster.");
  refuses("'pc' is a percentage, and the record holds 40 but not 40%", "At Harbourline Tax I cut subscription costs by 40pc.");
  refuses("and spaced", "At Harbourline Tax I cut subscription costs by 40 pc.");
  passes("a recorded percentage", "At Riverbend Fine Foods I improved packing efficiency by 10%.");
  passes("a course code is still a name", "In COMP3900 I built a rostering system.");
}

console.log("\nA length of time the cited blocks' dates license states its figure too\n");
// The B3 ruling: a duration no longer than the shortest cited range, or than
// the range of a cited block its sentence names (whole months, floored), counts
// as recorded. The claim rule (land/document-quality.ts `letterClaims`) took it
// in round 4; the figure rule still refused the count ("nine months" of
// Minishift: 9 is in no block), so "I spent nine months building Minishift"
// was refused for its figure although the dates license the length. Same
// predicate, per sentence and per span: the licensed phrase is taken out
// before the figures are read, so a second figure beside it is still read.
{
  const DUO = "block:harbourlinetax-systems-developer";
  const MINI = "block:minishift-saas";
  const KOALA = "block:wattle-living-operations";
  const NOW = new Date("2026-10-22T12:00:00Z");
  const citing = (cited: string[], employer = "RecordPoint", title = "Graduate Software Engineer"): NumberContext => ({
    ...ctxFor(employer, title),
    claims: letterClaimRecord(index.blocks, { cited, now: NOW }),
  });
  passes("nine months of Minishift, named and cited (January 2026 to date)", "I have built Minishift for nine months.", citing([DUO, MINI]));
  passes("the same said the other way round", "For nine months I have been building Minishift on my own.", citing([DUO, MINI]));
  passes("digits as well as words", "I have built Minishift for 9 months.", citing([DUO, MINI]));
  passes("two months, Harbourline Tax cited (1 June to 5 August 2026)", "I worked as a Software Engineer at Harbourline Tax for two months.", citing([DUO, MINI]));
  passes("two months, naming nothing: no longer than the shortest cited range", "My paid experience is two months.", citing([DUO, MINI]));
  passes("six months, Wattle Living named (November 2025 to 31 May 2026)", "I spent six months as Technology & Operations Coordinator at Wattle Living.", citing([DUO, KOALA]));
  refuses("eleven months of Minishift: longer than its dates", "I have built Minishift for eleven months.", citing([DUO, MINI]));
  refuses("nine months naming no block, with Harbourline Tax the shortest cited", "I have nine months of experience building production software.", citing([DUO, MINI]));
  refuses("four months, Harbourline Tax cited: longer than its dates", "My paid experience is four months as a Software Engineer at Harbourline Tax.", citing([DUO, MINI]));
  refuses("nine months of Minishift when Minishift is not cited", "I have built Minishift for nine months.", citing([DUO]));
  refuses("nine months of Minishift when the letter's citations are not known", "I have built Minishift for nine months.");
  // Only the length is licensed; every other figure in the sentence is still read.
  refuses("a second figure beside the licensed length", "I spent nine months building Minishift with nine engineers.", citing([DUO, MINI]));
  refuses("and a count of things", "I spent nine months building Minishift and shipped 77 features.", citing([DUO, MINI]));
  passes("while the licensed length beside a recorded figure passes", "I spent nine months building Minishift and wrote twenty-six test files.", citing([DUO, MINI]));
  // A sentence that names the employer still carries no figure but the title's.
  refuses("a sentence naming the employer", "I have built Minishift for nine months, which Westpac would value.", citing([DUO, MINI], "Westpac"));
  passes("the same sentence without the employer in it", "I have built Minishift for nine months, which a bank would value.", citing([DUO, MINI], "Westpac"));
  passes("the title's own figure is allowed as before", "The 2027 intake starts in February.", citing([DUO, MINI], "RecordPoint", "2027 Graduate Program"));
  // A rate is no length of time.
  refuses("a rate is no duration", "With my COMP3900 team I shipped 81 test files a month.", citing([DUO, MINI]));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
