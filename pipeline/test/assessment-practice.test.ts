// An assessment invitation's format is read from the employer's own words, and
// each practice link is a fixed entry a person checked. Added 9 November 2026.
//
// What matters: a format the email does not name is never asserted, a
// publisher with no checked page gets no link (a guessed URL reads as theirs),
// every link is the publisher's own host over https with the date it was
// checked, and an interview gets no practice section at all.

import { FORMAT_LABELS, practiceSection, PUBLISHERS, readAssessment } from "../src/assessment-practice.js";
import type { EmailSignal } from "../src/email-signals.js";
import { buildPrepDocument } from "../src/prep-docs.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

// --- reading the format -----------------------------------------------------
const shl = readAssessment("Please complete the SHL numerical and verbal reasoning tests by Friday.");
check("formats the email names are read", shl.formats.join(",") === "numerical,verbal", shl.formats.join(","));
check("and the publisher", shl.publishers.map((p) => p.id).join(",") === "shl");
check("a coding challenge on HackerRank", readAssessment("Your HackerRank coding challenge is ready.").formats.includes("coding"));
check("a one-way video", readAssessment("Record a one-way video interview on HireVue").formats.join(",") === "one-way-video");
check("situational judgement in either spelling", readAssessment("a situational judgment test").formats.includes("situational-judgement") && readAssessment("situational judgement").formats.includes("situational-judgement"));
check("game-based", readAssessment("a short game-based assessment").formats.includes("game-based"));
const vague = readAssessment("Please complete the online assessment by Friday.");
check("an email that names no format is read as naming none", vague.formats.length === 0 && vague.publishers.length === 0);
check("a word inside another word is not a match", readAssessment("we are an analytical, verbalised team").formats.length === 0);
check("verbal communication is not a verbal test", readAssessment("We value strong verbal and written communication.").formats.length === 0);
check("the logical next step is not a logical test", readAssessment("The logical next step is a short online assessment.").formats.length === 0);
check("numerical skills are not a numerical test", readAssessment("Strong numerical skills are an advantage.").formats.length === 0);
check("but a logical reasoning assessment is", readAssessment("a logical reasoning assessment").formats.join(",") === "logical");

// --- the fixed list ---------------------------------------------------------
const linked = PUBLISHERS.filter((p) => p.practice !== null);
check("every link is https on the publisher's own host", linked.every((p) => /^https:\/\/[a-z0-9.-]+\//.test(p.practice?.url ?? "")));
check("every link carries the date a person checked it", linked.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.practice?.confirmed ?? "")));
check(
  "the publishers with no checked page carry no link",
  ["korn-ferry", "aon", "revelian", "cappfinity", "pymetrics"].every((id) => PUBLISHERS.find((p) => p.id === id)?.practice === null),
);
check("every format has a label", Object.keys(FORMAT_LABELS).length === 8);

// --- the section ------------------------------------------------------------
const named = practiceSection(shl).join("\n");
check("a named publisher gets its own page", named.includes("https://www.shl.com/shldirect/en/practice-tests/"));
check("and only that one", !named.includes("criteriacorp.com") && !named.includes("If the test is"));
check("the formats are said in words", named.includes("numerical reasoning, verbal reasoning"));
const formatOnly = practiceSection(readAssessment("an online numerical reasoning test")).join("\n");
check("a format with no publisher lists the publishers that run it, each as a condition", formatOnly.includes("If the test is SHL's:") && formatOnly.includes("If the test is Criteria's:"));
check("and none that do not run it", !formatOnly.includes("HackerRank"));
const none = practiceSection(vague).join("\n");
check("an email naming no format says so", none.includes("does not say what kind of assessment it is"));
const korn = practiceSection(readAssessment("a Talent Q Elements numerical test")).join("\n");
check("a named publisher with no checked page is named, and given no link", korn.includes("Korn Ferry (Talent Q): no practice page of their own has been checked") && !korn.includes("https://"));

// --- in the document --------------------------------------------------------
function invitation(kind: EmailSignal["kind"], quote: string): EmailSignal {
  return {
    id: `s-${kind}`,
    message_id: "m",
    received_at: "2026-11-08T01:00:00.000Z",
    from: "talent@example.com",
    subject: "Next step",
    kind,
    quote,
    job_id: "r1",
    match: "sender-domain",
    company: "Example",
    proposed_status: null,
    classified_by: "test",
    scanned_at: "",
  };
}
const doc = (s: EmailSignal): string =>
  buildPrepDocument({ key: "r1", signals: [s], job: null, ad: null, resume: null, letter: null, research: [], blocks: [], notes: "", today: "2026-11-09" });
const test = doc(invitation("assessment", "Please complete the Codility coding test within five days."));
check("an invitation to an online test produces practice links for that format", test.includes("## Practice for this assessment") && test.includes("https://app.codility.com/programmers/"));
check("an interview gets no practice section", !doc(invitation("interview", "Please complete the SHL test after the interview.")).includes("Practice for this assessment"));

if (failures > 0) {
  console.error(`assessment practice: ${String(failures)} failed`);
  process.exit(1);
}
console.log("assessment practice: all passed");
