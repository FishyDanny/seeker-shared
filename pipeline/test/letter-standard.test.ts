// The letter checks and allowances added on 16 October 2026 (W7 of
// a private report), each written against a line
// from a letter sent in October and against Danny's own October letters, the
// standard he set. A refusal that starts catching his own sentences shows here.

import {
  documentContext,
  letterDocumentProblems,
  pastedHeadings,
  paidRoleDayDates,
  recitedParagraphs,
  wantsToLearn,
} from "../src/land/document-quality.js";
import { ALL_CLOSES, chooseClose, describeLetterFacts, familyNamed, letterFacts, motivationLines } from "../src/letter-facts.js";
import { LETTER_SHAPES, slotCount } from "../src/letter-shapes.js";
import { LETTER_TEMPLATES_BY_SHAPE, fillTemplate, type Quotable } from "../src/ai/templates.js";
import { findBlockingTells } from "../src/ai-tells.js";
import { checkReview, inSystemClose, lessonsFromLog } from "../src/apply/auto-review.js";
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
  { id: "block:trading", section: "projects", available: true, role: "Personal Project — Automated Stock Trading System (Feb 2025 – May 2025)", period: "Feb 2025 – May 2025" },
] as unknown as IndexedBlock[];

const OPERATOR = [
  "## Operator Profile",
  "- Name: Sam Example",
  "- Graduation: **December 2025.** UNSW.",
  "- Work rights: Australian citizen (no sponsorship required).",
  "- Availability: **Available to start immediately.** Supplied by Sam Example on",
  "  5 August 2026, replacing the previous \"two concurrent roles, 1 week notice\".",
];
const MOTIVATED = [
  ...OPERATOR,
  "- Motivation, for actuarial roles: I want to gain experience in actuarial pricing, where my two",
  "  degrees meet. Supplied by Sam Example on 17 October 2026.",
  "- Motivation, for astronaut roles: I like talking to people.",
];
const TAIL = ["## Core Skills", "- Languages: Python, TypeScript, SQL"];
const SOT = [...OPERATOR, ...TAIL].join("\n");
const SOT_MOTIVATED = [...MOTIVATED, ...TAIL].join("\n");
const SOT_BARE = ["## Operator Profile", "- Name: Pat Example", "- Work rights: [WORK_RIGHTS]", ...TAIL].join("\n");
const NOW = new Date("2026-10-16T12:00:00Z");
const ctx = documentContext(SOT, blocks, NOW);
const motivatedCtx = documentContext(SOT_MOTIVATED, blocks, NOW);
const bareCtx = documentContext(SOT_BARE, blocks, NOW);

console.log("what a letter may state, read from the Operator Profile");
const facts = letterFacts(SOT_MOTIVATED, "insurance");
check("availability is the bold answer, without its provenance", facts.availability === "Available to start immediately.", String(facts.availability));
check("work rights are read", facts.workRights === "Australian citizen (no sponsorship required).", String(facts.workRights));
check(
  "a motivation line is read across its continuation, without its provenance",
  facts.motivation === "I want to gain experience in actuarial pricing, where my two degrees meet.",
  String(facts.motivation),
);
check(
  "\"supplied by\" inside his own sentence is not provenance",
  letterFacts(
    ["## Operator Profile", "- Motivation, for data roles: I want to replace reports supplied by vendors with ones a team owns. Supplied by Sam Example on 17 October 2026."].join("\n"),
    "data",
  ).motivation === "I want to replace reports supplied by vendors with ones a team owns.",
  String(letterFacts(["## Operator Profile", "- Motivation, for data roles: I want to replace reports supplied by vendors with ones a team owns. Supplied by Sam Example on 17 October 2026."].join("\n"), "data").motivation),
);
check("\"actuarial\" names the insurance family", familyNamed("actuarial") === "insurance");
check("\"astronaut\" names no family, so its line is read by nothing", familyNamed("astronaut") === null && motivationLines(SOT_MOTIVATED).size === 1);
check("\"client\" names the sales and client family", familyNamed("client") === "client");
check("a software role gets no insurance motivation", letterFacts(SOT_MOTIVATED, "software").motivation === null);
check("a placeholder is not a fact", letterFacts(SOT_BARE, null).workRights === null && letterFacts(SOT_BARE, null).availability === null);
const unrecorded = describeLetterFacts(letterFacts(SOT, "software"));
check("with no motivation recorded, the writer is told to state none", /NOT RECORDED[^\n]*no reason for wanting the role/.test(unrecorded), unrecorded);
check("the writer is never handed a notice period", !/1 week notice/.test(describeLetterFacts(facts)), describeLetterFacts(facts));
const close = chooseClose("seek-12345", facts);
check("a close is stable for one ad", close === chooseClose("seek-12345", facts) && ALL_CLOSES.includes(close));
check(
  "closes vary across ads",
  new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => chooseClose(`seek-${id}`, facts))).size >= 3,
);
check(
  "no close claims an immediate start the record does not hold",
  ["a", "b", "c", "d", "e", "f", "g", "h"].every((id) => !/immediately/.test(chooseClose(`seek-${id}`, letterFacts(SOT_BARE, null)))),
);
check(
  "every close passes the letter checks and the tells",
  ALL_CLOSES.every((c) => letterDocumentProblems([`At Harbourline Tax I built platforms. ${c}`], ctx).length === 0 && findBlockingTells(c).length === 0),
  JSON.stringify(ALL_CLOSES.map((c) => letterDocumentProblems([`At Harbourline Tax I built platforms. ${c}`], ctx))),
);

const motivated = describeLetterFacts(facts, "Thank you for considering my application.");
check(
  "a recorded motivation sits in the last paragraph, after the sentence on the employer",
  /in the last paragraph, after the sentence on what the employer has done/.test(motivated),
  motivated,
);
check("and no longer in a why-this-employer paragraph", !/why-this-employer/.test(motivated), motivated);
// A close on something the employer has done (Task 10), with the fixed sentences after it.
const employerClose = "Taylor Fry has just opened a partner program for its pricing software, which widens who depends on that pricing. ";
check(
  "a close on a research fact passes the letter checks and the tells, with every fixed close after it",
  ALL_CLOSES.every(
    (c) =>
      letterDocumentProblems([`At Harbourline Tax I built platforms. ${employerClose}${c}`], ctx).length === 0 &&
      findBlockingTells(`${employerClose}${c}`).length === 0,
  ),
  JSON.stringify(ALL_CLOSES.map((c) => letterDocumentProblems([`At Harbourline Tax I built platforms. ${employerClose}${c}`], ctx))),
);

console.log("availability and work rights, only as recorded");
const opener =
  "I am applying for the Software Integration Engineer role in Sydney. I completed a Bachelor of Science in Computer Science and a Bachelor of Actuarial Studies at UNSW in December 2025, worked as a Software Engineer at Harbourline Tax from June to August 2026, and I am an Australian citizen available to start immediately.";
check("Danny's own opening passes", letterDocumentProblems([opener], ctx).length === 0, JSON.stringify(letterDocumentProblems([opener], ctx)));
const bare = letterDocumentProblems([opener], bareCtx);
check("the same opening on a profile recording neither is refused", bare.some((p) => p.includes("immediately")) && bare.some((p) => p.includes("citizen")), JSON.stringify(bare));
check(
  "a notice period is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms. I can start after two weeks' notice."], ctx).some((p) => p.includes("notice")),
);
check(
  "a salary expectation is refused",
  letterDocumentProblems(["At Harbourline Tax I built platforms. My salary expectations are flexible."], ctx).some((p) => p.includes("salary")),
);

console.log("dates by month, not to the day");
const dayDated = "I most recently worked as a Software Engineer at Harbourline Tax from 1 June 2026 to 5 August 2026.";
check("a paid role's day-range dates are refused", paidRoleDayDates(dayDated, blocks).some((d) => d.includes("June to August 2026")), JSON.stringify(paidRoleDayDates(dayDated, blocks)));
check("the end day of a role written alone is refused", paidRoleDayDates("I left Wattle Living on 31 May 2026.", blocks).length === 1);
check("by month it passes", letterDocumentProblems(["I worked as a Software Engineer at Harbourline Tax from June to August 2026."], ctx).length === 0);
check("an ad's closing date is not a role's date", paidRoleDayDates("Applications close 30 October 2026.", blocks).length === 0);

console.log("resume headings pasted into a sentence");
for (const sentence of [
  "My most recent paid role was Software Engineer at Harbourline Tax (Harbourline Group), Homebush NSW, from June to August 2026.",
  "As Software Engineer — Harbourline Tax, I built platforms.",
  "In the Personal Project — Automated Stock Trading System, I built an algorithmic trading system.",
  "At Wattle Living (contracted via Wattle Logistics), Western Sydney NSW, I processed orders.",
  "I built a trading system (Feb 2025 - May 2025) in Python.",
]) {
  check(`refused: ${sentence.slice(0, 70)}`, pastedHeadings(sentence, blocks).length > 0, JSON.stringify(pastedHeadings(sentence, blocks)));
}
for (const sentence of [
  "As a Software Engineer at Harbourline Tax from June to August 2026, I built platforms.",
  "My most recent operations role was as Technology & Operations Coordinator at Wattle Living, contracted through Wattle Logistics, from November 2025 to May 2026.",
  "In my own time I built an automated trading system in Python, validated in paper trading.",
]) {
  check(`passes: ${sentence.slice(0, 70)}`, pastedHeadings(sentence, blocks).length === 0, JSON.stringify(pastedHeadings(sentence, blocks)));
}

console.log("sign-offs and \"glad\"");
check(
  "a sign-off inside the last paragraph is refused (Fast Automation)",
  letterDocumentProblems(["At Harbourline Tax I built platforms.", "Thank you for considering my application. Kind regards, Sam Example"], ctx).some((p) => p.includes("sign-off")),
);
check("the person's name inside a paragraph is refused", letterDocumentProblems(["At Harbourline Tax I built platforms. Sam Example"], ctx).some((p) => p.includes("sign-off")));
const gladTwice = letterDocumentProblems(["I would be glad to show the platform.", "I would be glad to talk about the role."], ctx);
check("\"glad\" twice is refused", gladTwice.some((p) => p.includes("glad")), JSON.stringify(gladTwice));
check("\"glad\" once passes", letterDocumentProblems(["At Harbourline Tax I built platforms.", "I would be glad to talk about the role."], ctx).length === 0);

console.log("reciting the resume");
const RESUME = [
  "EXPERIENCE",
  "Software Engineer - Harbourline Tax (Harbourline Group), Homebush NSW (June 2026 - August 2026)",
  "- Migrated the company's Zapier workflows to self-hosted n8n, cutting subscription cost and giving the team room to extend the workflows themselves.",
  "- Replaced WPForms with a bespoke in-house forms system, and built features on HarbourHub, the internal work-central platform.",
  "- Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.",
  "- Deployed to Railway and to AWS (EC2, Lambda, S3), set up Cloudflare, and set up Azure AD for a project.",
  "Technology & Operations Coordinator - Wattle Living (contracted via Wattle Logistics), Western Sydney NSW (November 2025 - May 2026)",
  "- Sole operator for SHIPPIT orders covering invoice processing, shipping labels and FedEx palletisation.",
  "- Set a facility record processing a full shipping container in 50 minutes through process optimisation.",
  "- Stack: TypeScript, React, Python.",
].join("\n");
const recital =
  "As a Software Engineer at Harbourline Tax, I built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events. I migrated the company's Zapier workflows to self-hosted n8n, cutting subscription cost and giving the team room to extend the workflows themselves. I replaced WPForms with a bespoke in-house forms system, and built features on HarbourHub, the internal work-central platform.";
check("a paragraph of resume bullets in a row is refused", recitedParagraphs([recital], RESUME).length === 1, JSON.stringify(recitedParagraphs([recital], RESUME)));
check("refused at the letter door with the resume", letterDocumentProblems([recital], ctx, "", { resume: RESUME }).some((p) => p.includes("recites the resume")));
check("without the resume the check says nothing", !letterDocumentProblems([recital], ctx).some((p) => p.includes("recites")));
// Northbeam Solutions, 13 October 2026: two bullets quoted inside an argument.
const northbeam =
  "Northbeam's work sits where software meets physical operations: baggage handling controls at airports including Sydney, and SmartBag reconciliation running for Virgin Australia across four Australian airports. I have seen that world from the floor. At Wattle Living I was the sole operator for SHIPPIT orders, handling invoice processing, shipping labels and FedEx palletisation, and I set a facility record by processing a full shipping container in 50 minutes through process optimisation. Software that a warehouse or a terminal depends on has to keep working while people are using it.";
check("the Northbeam paragraph, which quotes two bullets inside an argument, passes", recitedParagraphs([northbeam], RESUME).length === 0, JSON.stringify(recitedParagraphs([northbeam], RESUME)));
check(
  "one bullet quoted in a paragraph is evidence, not a recital",
  recitedParagraphs(["At Harbourline Tax I built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events."], RESUME).length === 0,
);

console.log("wanting to learn, and the recorded motivation");
check(
  "with no line recorded, a reason to gain experience is refused",
  letterDocumentProblems(["I am looking to gain experience in actuarial pricing, where my two degrees meet."], ctx).some((p) => p.includes("what he lacks")),
);
check(
  "a sentence restating the recorded line passes",
  letterDocumentProblems(["Taylor Fry prices general insurance, and I am looking to gain experience in actuarial pricing, where my two degrees meet."], motivatedCtx).length === 0,
  JSON.stringify(letterDocumentProblems(["Taylor Fry prices general insurance, and I am looking to gain experience in actuarial pricing, where my two degrees meet."], motivatedCtx)),
);
check(
  "a skill the line never names is refused even with a line recorded",
  letterDocumentProblems(["I am looking to gain experience in Power BI."], motivatedCtx).some((p) => p.includes("what he lacks")),
);
check(
  "a recorded line cannot carry an unevidenced requirement of the ad",
  wantsToLearn("I want to gain experience in actuarial pricing.", ["I want to gain experience in actuarial pricing."], ["actuarial pricing"]).length === 1,
);
check(
  "\"I want to learn Power BI\" to an ad asking for Power BI is refused",
  letterDocumentProblems(["I want to learn Power BI."], ctx, "", { missing: ["Power BI"] }).some((p) => p.includes("what he lacks")),
);
check(
  "Danny's own \"I would like to learn ... from a team\" passes (18 of his 53 say it)",
  letterDocumentProblems(["I would like to learn trust administration from a team known for the consistency and accuracy of its work."], ctx, "", {
    missing: ["Power BI"],
  }).length === 0,
);
check("\"I would like to be considered\" is not wanting to learn", letterDocumentProblems(["I would like to be considered for the role at Acme."], ctx).length === 0);

console.log("the autopilot's last look leaves the standard to the door");
const below = ["From 1 June 2026 to 5 August 2026 I was a Software Engineer at Harbourline Tax (Harbourline Group), Homebush NSW.", "I would be glad to talk. I would be glad to meet."];
check("a letter below the standard is refused at the door", letterDocumentProblems(below, ctx, "", { resume: RESUME }).length >= 3);
check("and is not held at sending", letterDocumentProblems(below, ctx, "", { atSend: true }).length === 0, JSON.stringify(letterDocumentProblems(below, ctx, "", { atSend: true })));
check(
  "a sign-off in a paragraph is still held at sending",
  letterDocumentProblems(["At Harbourline Tax I built platforms. Kind regards, Sam Example"], ctx, "", { atSend: true }).some((p) => p.includes("sign-off")),
);

console.log("the shapes and the templated route");
check("early-career has four slots", slotCount("early-career") === 4);
check("and records that it had five", LETTER_SHAPES["early-career"]?.formerSlotCount === 5);
const offered: Quotable[] = [
  { ref: "B1", text: "Built internal tooling and outward-facing platforms by connecting systems to each other.", block_id: "block:harbourlinetax" },
  { ref: "B2", text: "Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events.", block_id: "block:harbourlinetax" },
  { ref: "B3", text: "Set a facility record processing a full shipping container in 50 minutes through process optimisation.", block_id: "block:wattle" },
  { ref: "B4", text: "Sole operator for SHIPPIT orders covering invoice processing, shipping labels and FedEx palletisation.", block_id: "block:wattle" },
  { ref: "A1", text: "data analysis" },
  { ref: "A2", text: "stakeholder reporting" },
];
const refs = {
  standing_fact: { ref: "B1" },
  strongest_evidence: { ref: "B2" },
  second_evidence: { ref: "B3" },
  third_evidence: { ref: "B4" },
  transfer_context: { ref: "B4" },
  ad_central_requirement: { ref: "A1" },
  ad_second_requirement: { ref: "A2" },
};
const sources = { ad: "", blocks: new Map<string, string>(), offered };
for (const [shape, templates] of Object.entries(LETTER_TEMPLATES_BY_SHAPE)) {
  for (const template of templates) {
    for (const [label, quotes] of [["quoted", refs], ["with no quotes", {}]] as const) {
      const filled = fillTemplate(template, quotes, { role_title: "Graduate Data Analyst", company: "Acme Insurance" }, sources);
      const problems = [
        ...(filled.paragraphs.length === slotCount(shape) ? [] : [`${String(filled.paragraphs.length)} paragraphs`]),
        ...letterDocumentProblems(filled.paragraphs, ctx, "Graduate Data Analyst Acme Insurance", { resume: RESUME }),
        ...findBlockingTells(filled.paragraphs.join("\n\n")).map((t) => t.rule_id),
      ];
      check(`template ${template.id} ${label} passes the door`, problems.length === 0, `${JSON.stringify(problems)} ${JSON.stringify(filled.paragraphs)}`);
    }
  }
}

console.log("the reviewer leaves the system's closes alone");
const letter = `At Harbourline Tax I built platforms. ${ALL_CLOSES[0] ?? ""}`;
check("a close is recognised as the system's", inSystemClose("Thank you for considering my application"));
check("a sentence of the letter's own is not", !inSystemClose("At Harbourline Tax I built platforms"));
const reviewed = checkReview(
  { verdict: "revise", problems: [{ document: "letter", kind: "generic", quote: "I would be glad to talk about the role", why: "generic" }] },
  { resume: "", letter },
  new Set(),
);
check("a problem quoting the close is dropped", reviewed?.problems.length === 0 && reviewed.dropped === 1, JSON.stringify(reviewed));
const lessons = lessonsFromLog(
  [1, 2, 3].map((n) => ({
    at: "2026-10-15",
    id: `r${String(n)}`,
    round: 1,
    verdict: "revise" as const,
    overruled: false,
    problems: [{ document: "letter" as const, kind: "generic" as const, quote: "Thank you for considering my application." }],
  })),
  "letter",
  NOW,
);
check("a lesson is never made from the close", lessons.text === "", lessons.text);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
