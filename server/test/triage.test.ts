// Sorting a pile of documents into what each one is.
//
// The inputs below are written as the real documents are written — a transcript
// that says "Weighted Average Mark", a reference that opens "I am writing to
// recommend", an award that says "is hereby awarded" — rather than as strings
// shaped around the rules. That distinction is the whole value of the suite: a
// fixture built from the implementation agrees with it by construction, and the
// interesting failures are documents whose real wording the rules never
// anticipated.
//
// The hard case is deliberately included. A reference letter and a cover letter
// share nearly all their vocabulary: both are addressed to somebody, both praise
// a person, both talk about a role. What separates them is who is being written
// about, and getting that backwards puts somebody's referee under "how you write
// about yourself".

import { triageOne, triageAll } from "../src/triage.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

console.log("\nWhat each uploaded document appears to be\n");

const RESUME = `ALEX MORGAN
Sydney NSW | alex@example.com

WORK EXPERIENCE

Junior Graphic Designer, Brightline Studio (Feb 2024 - present)
Designed campaign artwork for print and social.

EDUCATION
Bachelor of Design, UNSW, 2023`;

const TRANSCRIPT = `THE UNIVERSITY OF NEW SOUTH WALES
Statement of Academic Results

Student: Alex Morgan
Weighted Average Mark: 78.4

Course Code   Title                         Mark  Grade
DESN1000      Design Fundamentals            82    DN`;

const REFERENCE = `To whom it may concern,

I am writing to recommend Alex Morgan, who worked in my team for two years.
In her time with us she ran the studio's template library and was reliable.

Regards,
Priya Nair, Studio Director`;

const COVER = `Dear Hiring Team,

I am applying for the Junior Designer position advertised on your careers page.
My background in campaign artwork is a close fit for what you describe.

Kind regards,
Alex`;

const AWARD = `CERTIFICATE OF ACHIEVEMENT

This is hereby awarded to Alex Morgan
in recognition of outstanding work in visual communication, 2023.`;

const rows = triageAll([
  { name: "resume-2026.pdf", text: RESUME },
  { name: "document (3).pdf", text: TRANSCRIPT },
  { name: "scan0012.pdf", text: REFERENCE },
  { name: "letter.pdf", text: COVER },
  { name: "IMG_4821.pdf", text: AWARD },
]);

const kindOf = (name: string): string => rows.find((r) => r.name === name)?.kind ?? "(missing)";

check("a resume is recognised", kindOf("resume-2026.pdf") === "resume", kindOf("resume-2026.pdf"));
check(
  "a transcript is, from its own wording rather than its filename",
  kindOf("document (3).pdf") === "transcript",
  kindOf("document (3).pdf"),
);
check(
  "a reference letter is, from a filename that says nothing",
  kindOf("scan0012.pdf") === "reference",
  kindOf("scan0012.pdf"),
);
check("an award is", kindOf("IMG_4821.pdf") === "award", kindOf("IMG_4821.pdf"));

// The pair that shares a vocabulary. Both directions asserted, because getting
// this backwards is worse than not classifying at all: it files somebody's
// referee under how they write about themselves.
check(
  "and a cover letter is not mistaken for a reference",
  kindOf("letter.pdf") === "cover-letter",
  kindOf("letter.pdf"),
);
check(
  "nor a reference for a cover letter",
  kindOf("scan0012.pdf") !== "cover-letter",
  kindOf("scan0012.pdf"),
);

// Every label carries the phrase that produced it. A label somebody can see the
// evidence for is one they can correct.
check(
  "each answer quotes the phrase that decided it",
  rows.every((r) => r.because.length > 0),
  JSON.stringify(rows.map((r) => [r.kind, r.because.slice(0, 30)])),
);

// The presence assertion for all of the above: something genuinely unrecognised
// is left alone rather than forced into the nearest bucket. A classifier that
// answered "resume" to everything would pass most of this file.
const unknown = triageOne("notes.txt", "Milk, bread, ring the plumber back.");
check("a document that is none of these is left as it is", unknown.kind === "other", unknown.kind);
check(
  "and says so without inventing a reason",
  unknown.because === "",
  unknown.because,
);

// A filename is the weakest signal and is reported as such, so the panel can
// show it as a guess rather than a finding.
const byName = triageOne("my-transcript.pdf", "");
check(
  "a filename alone can still place a document",
  byName.kind === "transcript",
  byName.kind,
);
check(
  "but with no quoted reason, because the filename is not evidence",
  byName.because === "",
  byName.because,
);

// A PDF nothing could read is not a document of unknown type — it is a document
// nobody has read. Text absent must not become a confident answer.
const unreadable = triageOne("scan.pdf", null);
check("an unreadable document is not labelled from nothing", unreadable.kind === "other", unreadable.kind);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
