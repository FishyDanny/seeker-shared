// What survives between a model's reply and something a person is shown.
//
// The provider call is stubbed. What is under test is everything after it,
// because that is where the guarantees live: a draft with no heading can never
// be appended, a quote that is not actually in the document is not a quote, and
// a placeholder must be reported rather than quietly carried.
//
// The vacuous shape here is sharp and worth naming. "Evidence that is not
// verbatim is dropped" is satisfied completely by a function that drops all
// evidence, and a panel showing drafts with no quotes beside them is exactly
// the state this whole design is meant to prevent. So every filtering assertion
// below has a surviving-quote assertion in the same block.

import { draftBlocks, normaliseDraft } from "../src/draft-blocks.ts";
import { readFile } from "node:fs/promises";

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const realFetch = globalThis.fetch;

/** Answer the next request with this content, as the provider would. */
function stub(content, { status = 200 } = {}) {
  globalThis.fetch = async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => content,
  });
}

const RESUME = [
  "SAM EXAMPLE",
  "Systems Developer, Harbourline Tax Quantity Surveyors, Mar 2025 - present",
  "Built and deployed five platform integrations across Azure AD and Cloudflare.",
  "",
  "UNSW, Bachelor of Computer Science",
  "Road safety machine learning project, May - Aug 2025",
].join("\n");

// --------------------------------------------------------------------------
console.log("\n-- the ordinary case, asserted first --");

stub(
  JSON.stringify({
    blocks: [
      {
        id: "block:work-harbourlinetax",
        markdown:
          "### block:work-harbourlinetax\n\nRole: Systems Developer\nOrganisation: Harbourline Tax Quantity Surveyors\nSection: experience",
        evidence: ["Systems Developer, Harbourline Tax Quantity Surveyors, Mar 2025 - present"],
      },
    ],
  }),
);
let out = await draftBlocks("test-key", RESUME);
check("a well-formed reply produces a draft", out.ok === true && out.drafts?.length === 1, JSON.stringify(out).slice(0, 160));
check(
  "and the quote survives, so the filter is not just deleting everything",
  out.drafts?.[0]?.evidence.length === 1,
  JSON.stringify(out.drafts?.[0]?.evidence),
);

// --------------------------------------------------------------------------
console.log("\n-- a quote that is not in the document --");

stub(
  JSON.stringify({
    blocks: [
      {
        id: "block:work-harbourlinetax",
        markdown: "### block:work-harbourlinetax\n\nRole: Systems Developer",
        evidence: [
          "Systems Developer, Harbourline Tax Quantity Surveyors, Mar 2025 - present",
          "Led a team of twelve engineers to a record quarter.",
        ],
      },
    ],
  }),
);
out = await draftBlocks("test-key", RESUME);
const ev = out.drafts?.[0]?.evidence ?? [];
check("the invented line is dropped", !ev.some((l) => l.includes("twelve engineers")), JSON.stringify(ev));
check("the real line is kept", ev.some((l) => l.includes("Harbourline Tax")), JSON.stringify(ev));

// Whitespace differences are not paraphrase. A PDF extractor collapses columns
// into runs of spaces, so requiring byte equality would drop every quote from
// every PDF -- which is the failure that looks like the feature working.
stub(
  JSON.stringify({
    blocks: [
      {
        id: "block:work-harbourlinetax",
        markdown: "### block:work-harbourlinetax\n\nRole: Systems Developer",
        evidence: ["Systems   Developer,\n  Harbourline Tax Quantity Surveyors, Mar 2025 - present"],
      },
    ],
  }),
);
out = await draftBlocks("test-key", RESUME);
check(
  "a quote differing only in whitespace still counts",
  (out.drafts?.[0]?.evidence.length ?? 0) === 1,
  JSON.stringify(out.drafts?.[0]?.evidence),
);

// --------------------------------------------------------------------------
console.log("\n-- what cannot be appended is never offered --");

stub(
  JSON.stringify({
    blocks: [
      { id: "block:work-fine", markdown: "### block:work-fine\n\nRole: Something", evidence: [] },
      { id: "block:work-headless", markdown: "Role: Something Else\nSection: experience", evidence: [] },
      { id: "block:work-wrong", markdown: "## Achievement Blocks\n\nRole: Nope", evidence: [] },
    ],
  }),
);
out = await draftBlocks("test-key", RESUME);
check("a draft with no block heading is dropped", out.drafts?.length === 1, JSON.stringify(out.drafts?.map((d) => d.id)));
check(
  "and the well-formed one is kept, so this is not dropping everything",
  out.drafts?.[0]?.id === "block:work-fine",
  JSON.stringify(out.drafts?.[0]?.id),
);

// --------------------------------------------------------------------------
console.log("\n-- placeholders are reported, not swallowed --");

stub(
  JSON.stringify({
    blocks: [
      {
        id: "block:extracurricular-thing",
        markdown: "### block:extracurricular-thing\n\nRole: Volunteer\nSection: [PLACEHOLDER]\nTimeframe: [PLACEHOLDER]",
        evidence: [],
      },
    ],
  }),
);
out = await draftBlocks("test-key", RESUME);
check(
  "every distinct placeholder is named",
  out.drafts?.[0]?.placeholders.length === 1 && out.drafts[0].placeholders[0] === "[PLACEHOLDER]",
  JSON.stringify(out.drafts?.[0]?.placeholders),
);
check(
  "a draft with none reports an empty list rather than nothing",
  Array.isArray((await (async () => {
    stub(JSON.stringify({ blocks: [{ id: "block:work-x", markdown: "### block:work-x\n\nRole: X", evidence: [] }] }));
    return await draftBlocks("test-key", RESUME);
  })()).drafts?.[0]?.placeholders),
);

// --------------------------------------------------------------------------
// --------------------------------------------------------------------------
// The shape a draft has to have to be usable
// --------------------------------------------------------------------------
//
// Every one of these was a real defect in the first live run against a real
// resume, and none of them fails loudly: the draft looks right, lands in the
// file, and then produces a readiness blocker or an entry nothing will ever
// use. The prompt is what enforces them, so what is asserted here is that the
// prompt IS the one carrying these instructions -- a check on the model's
// output alone would be a check on one sampling.
// --------------------------------------------------------------------------
// Normalising the shape, over the output a live run actually produced
// --------------------------------------------------------------------------
//
// Not a fixture written to match the code. This is the markdown that came back
// from the real provider, on the real install, against a real resume -- twice,
// after the prompt was tightened once and still came back wrong. A prompt is a
// request; the normaliser is the rule.
console.log("\n-- the shape a live run actually returned --");

const LIVE = [
  "### block:work-northwind-retail",
  "Role: Marketing Coordinator",
  "Organisation: Northwind Retail",
  "Section: experience",
  "Narrative: Ran the weekly email programme to a list of 18,000 subscribers.",
  "Metrics: Grew open rate from 21% to 29% over six months.",
  "Metrics: Managed the paid social budget of $12,000 a month across Meta and TikTok.",
  "Tools: Meta, TikTok",
].join("\n");

stub(JSON.stringify({ blocks: [{ id: "block:work-northwind-retail", markdown: LIVE, evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
const northwind = out.drafts?.[0]?.markdown ?? "";

check(
  "several Metrics lines become one",
  (northwind.match(/^- Metrics/gm) ?? []).length === 1,
  JSON.stringify((northwind.match(/^- Metrics.*$/gm) ?? [])),
);
check(
  "and it is marked as checked, which readiness requires",
  /^- Metrics \(VERIFIED\): /m.test(northwind),
  northwind,
);
check(
  "no figure is lost in the merge",
  ["21%", "29%", "$12,000"].every((n) => northwind.includes(n)),
  northwind,
);
check(
  "and everything that was not a metric is untouched",
  /^- Role: Marketing Coordinator$/m.test(northwind) && /^- Tools: Meta, TikTok$/m.test(northwind),
  northwind,
);

// The volunteering entry came back with no usable section. A block without one
// is skipped entirely rather than treated as incomplete, so this is the
// difference between an entry that works and one that silently never appears.
const SOCIETY = [
  "### block:extracurricular-university-marketing-society",
  "Role: Treasurer",
  "Section: [PLACEHOLDER]",
  "Narrative: Kept the accounts for a society of about 200 members.",
].join("\n");

stub(JSON.stringify({ blocks: [{ id: "block:extracurricular-university-marketing-society", markdown: SOCIETY, evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
const society = out.drafts?.[0]?.markdown ?? "";
check(
  "a placeholder section is replaced with one the prefix permits",
  /^- Section: leadership$/m.test(society),
  society,
);
check(
  "and unpaid work is never given an employment heading",
  !/^- Section: experience$/m.test(society),
  society,
);
check(
  "the placeholder is no longer reported, because it is no longer there",
  (out.drafts?.[0]?.placeholders ?? []).length === 0,
  JSON.stringify(out.drafts?.[0]?.placeholders),
);

// Coursework gets projects, not experience: a study block under an employment
// heading is a false claim even when every fact inside it is true.
stub(JSON.stringify({ blocks: [{ id: "block:study-thing", markdown: "### block:study-thing\nSection: [PLACEHOLDER]", evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
check(
  "coursework gets projects rather than experience",
  /^- Section: projects$/m.test(out.drafts?.[0]?.markdown ?? ""),
  out.drafts?.[0]?.markdown,
);

// A real placeholder somewhere else must still survive and still be reported.
// "Placeholders are removed" is satisfied by stripping all of them, which would
// be inventing facts rather than normalising shape.
stub(JSON.stringify({ blocks: [{ id: "block:work-x", markdown: "### block:work-x\nSection: experience\nTimeframe: [PLACEHOLDER]", evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
check(
  "a placeholder anywhere else is left exactly where it is",
  /^- Timeframe: \[PLACEHOLDER\]$/m.test(out.drafts?.[0]?.markdown ?? "") &&
    (out.drafts?.[0]?.placeholders ?? []).length === 1,
  out.drafts?.[0]?.markdown,
);

// A job with no figures is ordinary, and a placeholder there marks the whole
// entry unready for something that is not wrong. Live output had exactly this.
stub(JSON.stringify({ blocks: [{ id: "block:work-y", markdown:
  "### block:work-y\nRole: Assistant\nSection: experience\nTools: [PLACEHOLDER]\nMetrics (VERIFIED): [PLACEHOLDER]",
  evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
const noFigures = out.drafts?.[0]?.markdown ?? "";
check(
  "a metrics line that is only a placeholder is dropped, not carried",
  !/Metrics/.test(noFigures) && !/Tools/.test(noFigures),
  noFigures,
);
check(
  "and the entry is then reported as having nothing left to settle",
  (out.drafts?.[0]?.placeholders ?? []).length === 0,
  JSON.stringify(out.drafts?.[0]?.placeholders),
);
check(
  "while what the resume did say is untouched",
  /^- Role: Assistant$/m.test(noFigures) && /^- Section: experience$/m.test(noFigures),
  noFigures,
);

// The same line WITH the bullet the prompt now asks for. Both the bullet and
// this filter were added in the same hour, and the filter ran first -- so it
// stopped seeing the lines it exists to drop the moment the prompt changed.
// Live output carried "- Tools: [PLACEHOLDER]" straight through.
stub(JSON.stringify({ blocks: [{ id: "block:work-b", markdown:
  "### block:work-b\n- Role: Assistant\n- Section: experience\n- Tools: [PLACEHOLDER]\n- Metrics (VERIFIED): [PLACEHOLDER]",
  evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
const bulletedEmpty = out.drafts?.[0]?.markdown ?? "";
check(
  "a bulleted placeholder-only line is dropped too",
  !/Tools/.test(bulletedEmpty) && !/Metrics/.test(bulletedEmpty),
  bulletedEmpty,
);
check(
  "and what the resume did say survives it",
  /^- Role: Assistant$/m.test(bulletedEmpty),
  bulletedEmpty,
);

// A real figure is never dropped by that rule.
stub(JSON.stringify({ blocks: [{ id: "block:work-z", markdown:
  "### block:work-z\nSection: experience\nMetrics (VERIFIED): 18,000 subscribers", evidence: [] }] }));
out = await draftBlocks("test-key", RESUME);
check(
  "a metrics line with an actual figure survives",
  /^- Metrics \(VERIFIED\): 18,000 subscribers$/m.test(out.drafts?.[0]?.markdown ?? ""),
  out.drafts?.[0]?.markdown,
);
// And the prompt must still ask, so a model that gets it right needs no repair.
console.log("\n-- what the prompt must demand --");

const prompt = await readFile(new URL("../src/draft-blocks.ts", import.meta.url), "utf8");

check(
  "it asks for figures on ONE line, marked as checked",
  /Metrics \(VERIFIED\):[^"]*ONE line/i.test(prompt),
  "the first live run produced four separate Metrics lines, none of them marked, which is a readiness blocker on every drafted block",
);
check(
  "it asks for the narrative on one line",
  /Narrative:[^"]*ONE line/i.test(prompt),
  "the first live run returned a narrative spanning three lines, and each field here is one line",
);
check(
  "it forbids a placeholder for the section",
  /ALWAYS write a Section line/.test(prompt) && /never a placeholder/.test(prompt),
  "a block with no section is skipped entirely rather than treated as incomplete, so a placeholder there produces an entry nothing can ever use",
);
check(
  "and it says which sections each prefix may use",
  /block:extracurricular-\*\s+Section: leadership/.test(prompt),
  "guardrail 8: the prefix decides which heading an entry may render under",
);
console.log("\n-- failures are named, and are not each other --");

stub("nope", { status: 401 });
out = await draftBlocks("test-key", RESUME);
check("a rejected key says so specifically", out.ok === false && out.problem === "bad_key", JSON.stringify(out));

stub("server exploded", { status: 500 });
out = await draftBlocks("test-key", RESUME);
check("a provider fault is not reported as a bad key", out.ok === false && out.problem === "provider_error", JSON.stringify(out));

stub("this is not json at all");
out = await draftBlocks("test-key", RESUME);
check("an unparseable reply is named as one", out.ok === false && out.problem === "unparseable", JSON.stringify(out));

stub(JSON.stringify({ notblocks: [] }));
out = await draftBlocks("test-key", RESUME);
check("a reply with no blocks array is refused rather than read as zero drafts", out.ok === false, JSON.stringify(out));

// A genuinely empty result is a different thing from a malformed one, and has
// to survive as ok. "Nothing could be drafted" is a real answer about a thin
// document; "the reply was broken" is a report about the provider.
stub(JSON.stringify({ blocks: [] }));
out = await draftBlocks("test-key", RESUME);
check("an empty blocks array is ok with zero drafts, not an error", out.ok === true && out.drafts?.length === 0, JSON.stringify(out));

globalThis.fetch = realFetch;
// --- a figure with nothing attached to it ----------------------------------
//
// The markdown below is not invented. It is exactly what the live install
// produced on 24 August 2026 from a resume reading "Produced 40 assets a month"
// and "cutting artwork turnaround from five days to two". The model was asked
// for "every figure the resume states, comma separated" and did precisely that.
//
// `validate.ts` enforces guardrail 5 by checking every number in a generated
// resume against USER.md, and `extractNumbers` compares bare numeric tokens. A
// lone `40` in the record therefore permits "40%", "40 clients" and "$40k" in
// every document written from then on -- and nothing downstream can ever see
// it again.
const LIVE_DRAFT = [
  "### block:work-junior-graphic-designer",
  "- Role: Junior Graphic Designer",
  "- Organisation: Brightline Studio",
  "- Timeframe: Feb 2024 - present",
  "- Section: experience",
  "- Narrative: Designed campaign artwork for print and social.",
  "- Metrics (VERIFIED): 40, five days, two",
  "- Tools: Figma, Illustrator, InDesign",
].join(String.fromCharCode(10));

const normalised = normaliseDraft(LIVE_DRAFT);
const metricLine = normalised.split(String.fromCharCode(10)).find((l) => /Metrics/i.test(l)) ?? "";

check(
  "a figure stripped of what it counts does not reach the record",
  !/\b40\b/.test(metricLine) || /40\s+[A-Za-z]/.test(metricLine),
  metricLine,
);
// The presence assertions beside it. Dropping the whole entry, or every metric
// line everywhere, would satisfy the line above perfectly -- and would quietly
// throw away real figures, which is the opposite failure and just as bad.
check(
  "and the rest of the entry survives it",
  /^- Role: Junior Graphic Designer$/m.test(normalised) &&
    /^- Section: experience$/m.test(normalised) &&
    /^- Tools: Figma, Illustrator, InDesign$/m.test(normalised),
  normalised,
);
const withUnits = normaliseDraft(
  [
    "### block:work-x",
    "- Role: Designer",
    "- Section: experience",
    "- Metrics (VERIFIED): 40 assets a month; turnaround from five days to two",
  ].join(String.fromCharCode(10)),
);
check(
  "while a figure that says what it counts is kept exactly as written",
  /40 assets a month/.test(withUnits) && /five days to two/.test(withUnits),
  withUnits,
);

// --- the prompt's own example, returned as the answer -----------------------
//
// Not hypothetical: the live install returned `block:work-something` AND
// `block:study-something` in one reply, which is the example id twice. An id is
// what every document cites as its evidence, so two blocks cannot share one --
// appendBlocks refuses the second and tells the person their entry is already in
// a file they have never added anything to.
const generic = normaliseDraft(
  [
    "### block:work-something",
    "- Role: Junior Graphic Designer",
    "- Organisation: Brightline Studio",
    "- Section: experience",
  ].join(String.fromCharCode(10)),
);
check(
  "a placeholder id is replaced with one built from the role and the employer",
  /^### block:work-junior-graphic-designer-brightline-studio$/m.test(generic),
  generic.split(String.fromCharCode(10))[0],
);
// The prefix says what kind of evidence this is and decides which heading a
// resume may render it under. Rebuilding the id must never touch it.
check(
  "and the prefix it was given is untouched",
  generic.startsWith("### block:work-"),
  generic.split(String.fromCharCode(10))[0],
);
// The presence assertion: an id that was already specific is left exactly alone,
// so this is not a function that rewrites every heading it sees.
const specific = normaliseDraft(
  ["### block:work-northwind-payments", "- Role: Engineer", "- Section: experience"].join(
    String.fromCharCode(10),
  ),
);
check(
  "while an id that was already specific is left as it was written",
  /^### block:work-northwind-payments$/m.test(specific),
  specific.split(String.fromCharCode(10))[0],
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
