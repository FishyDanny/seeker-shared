// The next-steps document quotes more since 9 November 2026, and still composes
// nothing: the advertisement's own application questions, the research notes'
// verified quotes with their pages, and his own debriefs of earlier rounds with
// the same employer. Each is emitted only when there is something to quote, so a
// role with none of them gets the document it got before, byte for byte.

import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDebriefs, parseDebriefs, type Debriefs } from "../src/debriefs.js";
import type { EmailSignal } from "../src/email-signals.js";
import { buildPrepDocument, debriefsDigest, debriefsDigestOf, earlierDebriefs, storiesDigestOf, writtenFrom, type PrepInputs } from "../src/prep-docs.js";
import type { JobOpportunity, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const signal: EmailSignal = {
  id: "s2",
  message_id: "m2",
  received_at: "2026-11-08T01:00:00.000Z",
  from: "Talent <talent@acme.com.au>",
  subject: "Second interview",
  kind: "interview",
  quote: "We would like to invite you to a second interview with the team lead.",
  job_id: "acme-grad-1",
  match: "sender-domain",
  company: "Acme",
  proposed_status: "Interviewing",
  classified_by: "test",
  scanned_at: "",
};
const job = {
  id: "acme-grad-1",
  job_title: "Graduate Analyst",
  company: "Acme Pty Ltd",
  url: "https://example.com/1",
  date_found: "",
  fitness_score: 70,
  gap_analysis: "No Power BI recorded.",
  talking_points: [],
  resume_path: "",
  source_of_truth_blocks: [],
  ad_keywords_matched: ["SQL"],
  ad_keywords_missing: [],
} as JobOpportunity;
const ad = {
  id: "acme-grad-1",
  job_title: "Graduate Analyst",
  company: "Acme Pty Ltd",
  url: "https://example.com/1",
  body: "Join us.",
  body_hash: "",
  scraped_at: "",
} as RawAd;

function base(over: Partial<PrepInputs> = {}): PrepInputs {
  return {
    key: job.id,
    signals: [signal],
    job,
    ad,
    resume: null,
    letter: null,
    research: [],
    blocks: [],
    notes: "",
    today: "2026-11-09",
    ...over,
  };
}

// --- nothing new to quote -------------------------------------------------
const plain = buildPrepDocument(base());
const explicitNothing = buildPrepDocument(
  base({ noteFacts: [], debriefs: { state: "absent", quoted: [] }, ad: { ...ad, application_questions: [] } }),
);
check("with nothing new to quote the document is the one it was before", plain === explicitNothing);
check("and it carries no debriefs digest", debriefsDigestOf(plain) === "none" && !plain.includes(" debriefs "));
check("and no section for any of them", !plain.includes("application questions") && !plain.includes("research notes") && !plain.includes("earlier rounds"));

// --- the advertisement's own questions -------------------------------------
const withQuestions = buildPrepDocument(base({ ad: { ...ad, application_questions: ["Do you hold a current driver licence?", "  "] } }));
check("the ad's application questions are quoted as printed", withQuestions.includes("> Do you hold a current driver licence?"));
check("and a blank one is not", !withQuestions.includes(">   "));

// --- the research notes -----------------------------------------------------
const withFacts = buildPrepDocument(
  base({ noteFacts: [{ quote: "Acme has served Sydney since 1952.", url: "https://acme.com.au/about" }] }),
);
check("a research-notes fact is quoted with its page", withFacts.includes('- "Acme has served Sydney since 1952." (https://acme.com.au/about)'));
check("and replaces the line saying nothing is on file", !withFacts.includes("Nothing on file beyond the advertisement"));
const withProblem = buildPrepDocument(base({ notesProblem: "EISDIR" }));
check("notes that could not be read are said, not shown as none", withProblem.includes("could not be read (EISDIR)"));

// --- his debriefs -----------------------------------------------------------
const FILE = JSON.stringify({
  // The first round of this same role.
  "acme-grad-1": {
    company: "Acme",
    job_title: "Graduate Analyst",
    entries: [
      { id: "d1", kind: "interview", date: "2026-10-30", asked: "Why Acme?\nAnd a SQL join.", went_well: "The capstone story.", change: "Slow down on  the numbers." },
    ],
    updated_at: "",
  },
  // Another role at the same employer, its name written differently.
  "acme-ops-2": { company: "ACME PTY. LTD.", entries: [{ id: "d2", kind: "assessment", date: "2026-09-01", format: "SHL numerical", result: "Passed" }], updated_at: "" },
  // Another employer altogether.
  "other-1": { company: "Other Co", entries: [{ id: "d3", kind: "interview", date: "2026-10-01", notes: "Should not appear." }], updated_at: "" },
  // Two nameless advertisers are not one employer.
  "private-1": { company: "Private Advertiser", entries: [{ id: "d4", kind: "interview", date: "2026-10-02", notes: "Private one." }], updated_at: "" },
  "private-2": { company: "Private Advertiser", entries: [{ id: "d5", kind: "interview", date: "2026-10-03", notes: "Private two." }], updated_at: "" },
});
const file = parseDebriefs(FILE);
check("the file is read", file.state === "read" && file.roles.length === 5);
const companyOf = (role: Debriefs["roles"][number]): string => role.company ?? "";
const chosen = earlierDebriefs(file, job.id, job.company, companyOf);
check("the same employer's debriefs are chosen, this role's first round included", chosen.quoted.length === 2, JSON.stringify(chosen.quoted.map((q) => q.jobId)));
check("oldest first", chosen.quoted[0]?.jobId === "acme-ops-2");
check("another employer's are not", !chosen.quoted.some((q) => q.jobId === "other-1"));
const privateChosen = earlierDebriefs(file, "private-1", "Private Advertiser", companyOf);
check("a nameless advertiser matches only its own role", privateChosen.quoted.length === 1 && privateChosen.quoted[0]?.jobId === "private-1");

const second = buildPrepDocument(base({ debriefs: chosen }));
check("the second round's document quotes the first round's debrief", second.includes("## Your own notes from earlier rounds") && second.includes("> The capstone story."));
check("a multi-line answer is quoted line for line", second.includes("> Why Acme?\n> And a SQL join."));
check("his double space is kept", second.includes("> Slow down on  the numbers."));
check("each field is headed with fixed text", second.includes("What was asked:") && second.includes("What to change:") && second.includes("Format:"));
check("it is labelled as his own notes", second.includes("as you wrote them on the role page"));
check("another employer's notes are not in it", !second.includes("Should not appear."));
check("the marker records the debriefs it quoted", debriefsDigestOf(second) === debriefsDigest(chosen) && debriefsDigest(chosen) !== "none");
check("and the reply it was written from", writtenFrom(second) === "s2");
const both = buildPrepDocument(base({ debriefs: chosen, stories: { state: "read", stories: [{ question: "Why this role?", text: "Mine." }] } }));
check("the story bank's digest is still read beside it", storiesDigestOf(both) !== "none" && debriefsDigestOf(both) === debriefsDigest(chosen));
const changed = earlierDebriefs(parseDebriefs(FILE.replace("The capstone story.", "The capstone story, told better.")), job.id, job.company, companyOf);
check("a changed debrief changes the digest", debriefsDigest(changed) !== debriefsDigest(chosen));

const unreadable = buildPrepDocument(base({ debriefs: { state: "unreadable", quoted: [], problem: "Unexpected token" } }));
check("a debriefs file that could not be read is said in the document", unreadable.includes("could not be read (Unexpected token)"));

// --- the file ---------------------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), "seeker-debriefs-"));
check("no file is a record of no debriefs", (await loadDebriefs(dir)).state === "absent");
await writeFile(join(dir, "debriefs.json"), "{ not json", "utf8");
const broken = await loadDebriefs(dir);
check("a file that will not parse is unreadable, never absent", broken.state === "unreadable" && (broken.problem ?? "") !== "");
const asDir = await mkdtemp(join(tmpdir(), "seeker-debriefs-dir-"));
await mkdir(join(asDir, "debriefs.json"));
check("a file that cannot be read is unreadable", (await loadDebriefs(asDir)).state === "unreadable");
await writeFile(join(dir, "debriefs.json"), FILE, "utf8");
const before = await readdir(dir);
check("a good file reads", (await loadDebriefs(dir)).roles.length === 5);
check("reading it writes nothing", JSON.stringify(await readdir(dir)) === JSON.stringify(before));
check("an entry with no kind or date is left out, not guessed", parseDebriefs(JSON.stringify({ r: { entries: [{ date: "2026-01-01" }, { kind: "interview" }] } })).roles.length === 0);

if (failures > 0) {
  console.error(`prep-docs quotes: ${String(failures)} failed`);
  process.exit(1);
}
console.log("prep-docs quotes: all passed");
