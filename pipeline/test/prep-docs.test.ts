// A next-steps document quotes; it never composes.
//
// Added 12 October 2026. When an employer asks for an interview, an assessment
// or an offer, the document carries the employer's words and the person's
// record verbatim, and a note written under the marker survives a rewrite.

import type { EmailSignal, EmailSignalsFile } from "../src/email-signals.js";
import { buildPrepDocument, groupAsking, notesOf, NOTES_MARKER, unmatchedKey, writtenFrom } from "../src/prep-docs.js";
import type { IndexedBlock } from "../src/scoring/profile-index.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

function signal(over: Partial<EmailSignal>): EmailSignal {
  return {
    id: "s1",
    message_id: "m1",
    received_at: "2026-10-07T01:00:00.000Z",
    from: "Talent <talent@coastlinefreight.com>",
    subject: "Sales Cadetship - next steps",
    kind: "interview",
    quote: "We would love to invite you to a phone interview on Thursday.",
    job_id: "coastlinefreight-sales-cadetship-1",
    match: "sender-domain",
    company: "Coastline Freight",
    proposed_status: "Interviewing",
    classified_by: "api-key:gpt-4o-mini",
    scanned_at: "",
    ...over,
  };
}

const file: EmailSignalsFile = {
  slug: "danny",
  scanned_at: "",
  since: "",
  examined: 0,
  classified: 0,
  signals: [
    signal({}),
    signal({ id: "s0", received_at: "2026-10-05T00:00:00.000Z", kind: "assessment", quote: "Please complete the online assessment by Friday." }),
    signal({ id: "r1", kind: "rejection", job_id: "other-1", quote: "We will not be progressing." }),
    signal({ id: "u1", job_id: null, company: "E-FRAN AUS Pty Ltd", role: "Luxury Sales Associate", kind: "assessment", quote: "Fill in the form." }),
  ],
};

const groups = groupAsking(file);
check("a rejection asks for nothing and gets no document", !groups.has("other-1"));
check("replies about one role are grouped", groups.get("coastlinefreight-sales-cadetship-1")?.length === 2);
check("newest first", groups.get("coastlinefreight-sales-cadetship-1")?.[0]?.id === "s1");
check("a reply matched to no role still gets a document", groups.has(unmatchedKey(file.signals[3] as EmailSignal)), [...groups.keys()].join(","));

const job = {
  id: "coastlinefreight-sales-cadetship-1",
  job_title: "Sales Cadetship",
  company: "Coastline Freight",
  url: "https://www.seek.com.au/job/1",
  date_found: "",
  fitness_score: 72,
  gap_analysis: "No freight forwarding experience recorded.",
  talking_points: [{ pain_point: "Customer focus", evidence_block_id: "work-house", pitch: "worked with team members to meet store sales targets" }],
  resume_path: "",
  source_of_truth_blocks: ["work-house"],
  ad_keywords_matched: ["customer service"],
  ad_keywords_missing: ["freight forwarding"],
} as JobOpportunity;
const ad = { id: job.id, job_title: "Sales Cadetship", company: "Coastline Freight", location: "Sydney", url: job.url, body: "Join our cadetship.", body_hash: "", scraped_at: "" } as RawAd;
const blocks = [
  {
    id: "work-house",
    available: true,
    placeholders: [],
    role: "Sales Assistant, House",
    period: "2023 - 2024",
    metrics: ["Worked with team members to meet store sales targets."],
    tags: [],
    stack: [],
    terms: new Set<string>(),
    section: "experience",
    sectionSource: "declared",
    text: "",
  },
  { id: "work-other", role: "Unrelated", period: "", metrics: ["Should not appear."], stack: [] },
] as IndexedBlock[];

const doc = buildPrepDocument({
  key: job.id,
  signals: groups.get(job.id) ?? [],
  job,
  ad,
  resume: "Sam Example\nSales Cadetship\n",
  letter: "I am applying for the Sales Cadetship.",
  research: ["Coastline Freight is a family of people who care about logistics."],
  blocks,
  notes: "",
  today: "2026-10-12",
});
check("the employer's words are quoted verbatim", doc.includes("> We would love to invite you to a phone interview on Thursday."));
check("the next steps are the interview's", doc.includes("Reply to confirm a time"));
check("the cited evidence is copied as recorded", doc.includes("- Worked with team members to meet store sales targets."));
check("an uncited block is left out", !doc.includes("Should not appear."));
check("the letter that was sent is shown", doc.includes("> I am applying for the Sales Cadetship."));
check("the research is shown", doc.includes("Coastline Freight is a family of people"));
check("the gaps are the scorer's own", doc.includes("No freight forwarding experience recorded.") && doc.includes("Not evidenced: freight forwarding"));
check("a matched requirement becomes a question to prepare", doc.includes("Tell me about a time you used customer service."));
check("the document records the reply it was written from", writtenFrom(doc) === "s1", String(writtenFrom(doc)));
check("the notes marker is there", doc.includes(NOTES_MARKER));

const edited = `${doc}Ask about the Kemps Creek depot.\n`;
check("a note under the marker is read back", notesOf(edited) === "Ask about the Kemps Creek depot.");
const rewritten = buildPrepDocument({
  key: job.id,
  signals: groups.get(job.id) ?? [],
  job,
  ad,
  resume: null,
  letter: null,
  research: [],
  blocks,
  notes: notesOf(edited),
  today: "2026-10-13",
});
check("and survives a rewrite", rewritten.trimEnd().endsWith("Ask about the Kemps Creek depot."));

const unmatched = file.signals[3] as EmailSignal;
const lone = buildPrepDocument({
  key: unmatchedKey(unmatched),
  signals: [unmatched],
  job: null,
  ad: null,
  resume: null,
  letter: null,
  research: [],
  blocks,
  notes: "",
  today: "2026-10-12",
});
check("a reply with no role on file says so rather than inventing one", lone.includes("matched no role on file") && lone.includes("Luxury Sales Associate at E-FRAN AUS Pty Ltd"));

if (failures > 0) {
  console.error(`prep-docs: ${String(failures)} failed`);
  process.exit(1);
}
console.log("prep-docs: all passed");
