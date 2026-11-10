// Motivation lines drafted from the reasons given in the letters a person sent.
//
// Added 18 October 2026. CLAUDE.md says a letter gives a reason for wanting a
// role only by restating a `- Motivation, for <family> roles:` line the person
// recorded, and that nothing may compose one. The person asked for those lines
// to be drafted from letters already sent, so the draft has to be provably
// from those letters: every line is checked against the sentences it says it
// came from, and the sentences are checked against the letters.
//
// Every sentence, employer and file name below is invented. Nothing here is
// from anybody's real letter.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { motiveStems, restatesLine } from "../src/land/document-quality.js";
import { motivationLines } from "../src/letter-facts.js";
import {
  checkDraft,
  collectLetters,
  draftSentences,
  parseDraft,
  readLetter,
  reasonSentences,
  roundTrip,
  tellProblems,
  verifySources,
  type DraftLine,
  type SentLetter,
} from "../src/motivation-draft.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

console.log("restating a recorded line");
check("motiveStems drops stop words and short words", !motiveStems("I want the role").has("the") && motiveStems("placements").has("place"));
check("a sentence carrying the line's words restates it", restatesLine("Three placements through billing teams is the kind of grounding I want.", ["Placements through billing teams are the kind of grounding I want."]));
check("an unrelated sentence does not", !restatesLine("I built a rostering system.", ["Placements through billing teams are the kind of grounding I want."]));
check(
  "the share decides",
  restatesLine("A new platform start in teams.", ["A platform start in teams, leading to a junior developer post with growth."], 0.3) &&
    !restatesLine("A new platform start in teams.", ["A platform start in teams, leading to a junior developer post with growth."], 0.95),
);

console.log("\nfinding the sentences that give a reason");
const rp = [
  "I am applying for the Graduate Engineer role in Sydney.",
  "Three placements across platform and billing teams is the kind of grounding I want, leading to a junior developer post on a ledger that regulated auditors rely on. Thank you for considering my application.",
];
check("the reason is found", reasonSentences(rp).length === 1, JSON.stringify(reasonSentences(rp)));
check("and it is the sentence, not the paragraph", reasonSentences(rp)[0]?.startsWith("Three placements") === true && reasonSentences(rp)[0]?.endsWith("rely on.") === true);
const forms = [
  "That is the training I am looking for.",
  "The role appeals to me because the work is steady.",
  "Pricing models are what draws me to it.",
  "That pairing is the reason I am applying.",
  "I would like to learn from the senior engineers.",
  "It is the kind of work I would like to do more of.",
  "I would rather learn this in a small team.",
  "That is why I applied.",
];
check("each of the forms is found", reasonSentences(forms).length === forms.length, String(reasonSentences(forms).length));
check(
  "the close and a statement of fact are not reasons",
  reasonSentences([
    "Thank you for considering my application. I would be glad to talk about the role.",
    "At Acme Mills I built a scheduling tool in TypeScript. I completed a degree in 2025.",
    "I would welcome a conversation. I am available to start immediately.",
  ]).length === 0,
);
check(
  "a web address does not split a sentence",
  reasonSentences(["My work is at example.dev/someone/tool.git and the demo is at demo.example.app. That is what I want to keep building."]).length === 1,
);

console.log("\nchecking a draft line against its sources");
const file = "Acme Mills/Letter-Graduate-Engineer-Acme-Mills.json";
const employers = new Map([[file, "Acme Mills"]]);
const source = reasonSentences([
  "Three placements across platform and billing teams is the kind of grounding I want, leading to a junior developer post on a ledger that regulated auditors rely on.",
])[0] ?? "";
const good: DraftLine = {
  family: "software",
  line: "Placements across platform and billing teams are the kind of grounding I want, leading to a junior developer post on a ledger that auditors rely on.",
  sources: [{ file, sentence: source }],
};
check("the source sentence is found", source.startsWith("Three placements"), source);
check("a line restating its source passes", checkDraft([good], employers).length === 0, JSON.stringify(checkDraft([good], employers)));
check("a line naming the employer fails", checkDraft([{ ...good, line: `${good.line} Acme Mills is where I want it.` }], employers).length === 1);
check("a line in the employer's other forms fails", checkDraft([{ ...good, line: good.line.replace("Placements", "Acme placements") }], employers).length === 1);
check("a line its sources do not support fails", checkDraft([{ ...good, line: "I have always wanted to work in cyber security." }], new Map()).length === 1);
check(
  "a line keeping the source but adding a reason of its own fails",
  checkDraft([{ ...good, line: `${good.line.replace(/\.$/, "")}, because I have always loved clinical software.` }], employers).length === 1,
);
check("a figure fails", checkDraft([{ ...good, line: good.line.replace("Placements", "4 placements") }], employers).length === 1);
check("a number written as a word fails", checkDraft([{ ...good, line: good.line.replace("Placements", "Four placements") }], employers).length === 1);
check("three sentences fail", checkDraft([{ ...good, line: `${good.line} ${good.line} ${good.line}` }], employers).length === 1);
check("a family letters are not drafted for fails", checkDraft([{ ...good, family: "operations" }], employers).length === 1);
check("a line with no source fails", checkDraft([{ ...good, sources: [] }], employers).length === 1);
check("each faulty line is one problem, however many faults it has", checkDraft([{ ...good, line: "Acme Mills has four teams and I love cyber security." }], employers).length === 1);
const twoSources: DraftLine = {
  family: "data",
  line: "Writing the services that move invoices between ledgers without loss is the engineering I want to learn. Explaining a tangled tariff to the person paying it is the sort of job I would like to keep doing.",
  sources: [
    { file: "A/one.json", sentence: "Writing the services that move a retailer's invoices between ledgers without loss is the engineering I want to learn." },
    { file: "B/two.json", sentence: "Explaining a tangled tariff to the person paying it is a small version of the problem Beta works on, and it is the sort of job I would like to keep doing." },
  ],
};
check("a line of two sentences from two sources passes", checkDraft([twoSources], new Map([["A/one.json", "Alpha Retail"], ["B/two.json", "Beta"]])).length === 0, JSON.stringify(checkDraft([twoSources], new Map())));
check(
  "a second sentence from nowhere fails even beside a good first",
  checkDraft([{ ...twoSources, sources: twoSources.sources.slice(0, 1) }], new Map()).length === 1,
);
check("the draftSentences helper splits on sentence ends", draftSentences(twoSources.line).length === 2);

// A line may only be its source with words taken out. A bag of the right words
// in the wrong order says something else in the sentence's voice, and so does a line that
// has lost a "not" or the "rather than" that held its meaning.
console.log("\nonly deletions, in order, that keep what the source says");
const oneSource = (sentence: string): DraftLine["sources"] => [{ file, sentence }];
const fromSource = (sentence: string, line: string, family: DraftLine["family"] = "software"): DraftLine => ({ family, line, sources: oneSource(sentence) });
const preference = "Public booking sites that people rely on are the kind of software I want to work on, rather than internal tools.";
const learner = "I would like to learn from experienced developers on a codebase that real customers depend on.";
const refused = (d: DraftLine): string => checkDraft([d], employers)[0] ?? "";
check("a sentence kept whole passes", checkDraft([fromSource(preference, preference)], employers).length === 0);
check(
  "a reversed preference fails",
  checkDraft([fromSource(preference, "Internal tools are the kind of software I want to work on, rather than public booking sites that people rely on.")], employers).length === 1,
);
check(
  "a swapped learner and teacher fails",
  checkDraft([fromSource(learner, "I would like to learn from real customers on a codebase that experienced developers depend on.")], employers).length === 1,
);
check(
  "word salad made of the source's words fails",
  checkDraft([fromSource(learner, "Developers on a codebase that customers I would like to learn.")], employers).length === 1,
);
const negated = "I do not want to work on gambling software, and I want to build tools that people can trust.";
check(
  "a deleted \"not\" fails, and says so",
  refused(fromSource(negated, "I want to work on gambling software, and I want to build tools that people can trust.")).includes("not"),
);
check(
  "a deleted contraction fails",
  checkDraft([fromSource("I don't want to work on gambling software, and I want to build tools that people can trust.", "I want to work on gambling software, and I want to build tools that people can trust.")], employers).length === 1,
);
check("a negator kept is fine", checkDraft([fromSource(negated, "I do not want to work on gambling software, and I want to build tools people can trust.")], employers).length === 0);
const contrast = "I want to work on shipped products and learn from careful reviewers on a large codebase, instead of prototypes.";
check(
  "a deleted \"instead of\" fails, and says so",
  refused(fromSource(contrast, "I want to work on shipped products and learn from careful reviewers on a large codebase.")).includes("instead"),
);
check(
  "a deleted \"rather than\" fails",
  checkDraft([fromSource(preference, "Public booking sites that people rely on are the kind of software I want to work on.")], employers).length === 1,
);
const longer = "Writing the services that move invoices between ledgers each night is the engineering I want to learn.";
check(
  "a deletion that leaves a broader claim fails, and says so",
  refused(fromSource(longer, "Writing services is the engineering I want to learn.")).includes("keeps"),
);
check("a deletion that leaves most of the sentence passes", checkDraft([fromSource(longer, "Writing the services that move invoices between ledgers is the engineering I want to learn.")], employers).length === 0);
check(
  "its may become their, and is may become are, and nothing else may change",
  checkDraft([fromSource("Reading a retailer's feeds into something its analysts trust is the work I want to do.", "Reading feeds into something their analysts trust is the work I want to do.")], employers).length === 0,
);
check(
  "a word of a different source does not make a line out of two sentences' halves",
  checkDraft([{ ...twoSources, line: "Writing the services that move invoices between ledgers without loss is the sort of job I would like to keep doing." }], new Map()).length === 1,
);

console.log("\nreading a draft file");
const md = [
  "# Motivation lines, drafted",
  "",
  "Some prose that is not a line.",
  "",
  `- Motivation, for software roles: ${good.line}`,
  `  source: ${file} :: "${source}"`,
  "",
  `- Motivation, for data roles: ${twoSources.line}`,
  `  source: A/one.json :: "${twoSources.sources[0]?.sentence ?? ""}"`,
  `  source: B/two.json :: "${twoSources.sources[1]?.sentence ?? ""}"`,
  "",
  "- A different bullet: not a motivation line.",
].join("\n");
const parsed = parseDraft(md);
check("two lines are read", parsed.length === 2, String(parsed.length));
check("the family is read", parsed[0]?.family === "software" && parsed[1]?.family === "data");
check("the line carries no source text", parsed[0]?.line === good.line, parsed[0]?.line ?? "");
check("every source is read, the quotes taken off", parsed[1]?.sources.length === 2 && parsed[1]?.sources[0]?.sentence === twoSources.sources[0]?.sentence && parsed[1]?.sources[0]?.file === "A/one.json");
check("a line with no `source:` has no sources", (parseDraft("- Motivation, for finance roles: I want something.")[0]?.sources.length ?? -1) === 0);
check("a label that is not a family is not read as one", parseDraft("- Motivation, for sorcery roles: I want to cast.").length === 0);

console.log("\nthe round trip through the recorded line");
check("a bullet alone reads back as the line", roundTrip(parsed).length === 0, JSON.stringify(roundTrip(parsed)));
check(
  "a line that the reader would cut does not read back",
  roundTrip([{ family: "software", line: "Supplied by me on 5 October 2026 to be kept.", sources: [] }]).length === 1,
);
const folded = motivationLines(`## Operator Profile\n\n${md}\n`);
check(
  "pasting the bullet with its source lines folds the sources into the value (why the draft says to copy one line)",
  (folded.get("software") ?? "").includes("source:"),
  folded.get("software") ?? "",
);

console.log("\nwhat the letter door refuses");
check("a clean line carries no tell", tellProblems([good]).length === 0, JSON.stringify(tellProblems([good])));
check("a line stating excitement is refused here as the door would refuse it", tellProblems([{ ...good, line: "I am excited to work on software that clinics rely on." }]).length === 1);

console.log("\nchecking the sources against the letters");
const root = await mkdtemp(join(tmpdir(), "motivation-draft-"));
await mkdir(join(root, "Acme Mills"), { recursive: true });
await mkdir(join(root, "Beta"), { recursive: true });
await writeFile(
  join(root, "Acme Mills", "Sam-Example-Cover-Letter-Graduate-Engineer-Acme-Mills.json"),
  JSON.stringify({
    company: "Acme Mills",
    job_title: "Graduate Software Engineer",
    date: "12 October 2026",
    paragraphs: ["I am applying for the role.", `${source} Thank you for considering my application.`],
  }),
);
await writeFile(
  join(root, "Beta", "Sam-Example-Cover-Letter-Analyst-Beta.json"),
  JSON.stringify({ company: "Beta", job_title: "Data Analyst", date: "9 October 2026", paragraphs: ["I built a thing.", "It was fun."] }),
);
await writeFile(join(root, "Beta", "notes.json"), JSON.stringify({ company: "Not a letter" }));
await writeFile(join(root, "Beta", "Sam-Example-Cover-Letter-Broken.json"), "{ not json");
const letters = await collectLetters(root);
check("letters are found by folder and name", letters.size === 2, [...letters.keys()].join(" | "));
const acme = letters.get("Acme Mills/Sam-Example-Cover-Letter-Graduate-Engineer-Acme-Mills.json");
check("a letter is read whole", acme?.company === "Acme Mills" && acme.paragraphs.length === 2);
check("a file that is not a letter is not read", readLetter(JSON.stringify({ company: "x" })) === null && readLetter("{ not json") === null);
const acmeKey = "Acme Mills/Sam-Example-Cover-Letter-Graduate-Engineer-Acme-Mills.json";
const real: DraftLine = { ...good, sources: [{ file: acmeKey, sentence: source }] };
check("a quoted source found in its letter passes", verifySources([real], letters).length === 0, JSON.stringify(verifySources([real], letters)));
check(
  "a paraphrase presented as a quote fails",
  verifySources([{ ...real, sources: [{ file: acmeKey, sentence: source.replace("Three", "Two") }] }], letters).length === 1,
);
check("a file that is not in the folder fails", verifySources([{ ...real, sources: [{ file: "Nowhere/x.json", sentence: source }] }], letters).length === 1);
check(
  "a quoted sentence that gives no reason fails",
  verifySources([{ ...real, sources: [{ file: acmeKey, sentence: "I am applying for the role." }] }], letters).length === 1,
);
const elsewhere = new Map<string, SentLetter>(letters)
  .set("Gamma/warehouse.json", { company: "Gamma", job_title: "Warehouse Administrator", date: "1 October 2026", paragraphs: [source] })
  .set("Delta/consult.json", { company: "Delta", job_title: "Associate Consultant", date: "1 October 2026", paragraphs: [source] });
check(
  "a real reason from a warehouse letter is no evidence for a software line",
  verifySources([{ ...real, sources: [{ file: "Gamma/warehouse.json", sentence: source }] }], elsewhere).length === 1,
);
check(
  "a letter for a title the classifier places in no family is evidence for none",
  verifySources([{ ...real, sources: [{ file: "Delta/consult.json", sentence: source }] }], elsewhere).length === 1,
);
check(
  "the same warehouse letter is evidence for a line of its own family",
  verifySources([{ ...real, family: "operations", sources: [{ file: "Gamma/warehouse.json", sentence: source }] }], elsewhere).length === 0,
);
check("a quote that ends mid-sentence fails", verifySources([{ ...real, sources: [{ file: acmeKey, sentence: source.slice(0, 60) }] }], letters).length === 1);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
