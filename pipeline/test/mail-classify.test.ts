/**
 * The shared mail classifier.
 *
 * Step 9's prompt moved into mail-classify.ts on 17 October 2026 so the mail
 * labeller (step 9d) could ask the same question. Every signal on disk was
 * classified by that prompt, so it is held here as a literal: a change to it is
 * a change of instrument and has to be made on purpose, not as a side effect of
 * editing the labeller's wording.
 */

import {
  LABEL_KINDS,
  parseClassification,
  REASK,
  SCAN_KINDS,
  systemPrompt,
} from "../src/mail-classify.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const STEP_9_PROMPT =
  "You classify one email about a job application. Reply with JSON only: " +
  '{"kind": <one of acknowledgement|assessment|interview|offer|rejection|other>, ' +
  '"quote": <the single sentence from the email that decides it, verbatim>}. ' +
  "acknowledgement: the application was received or is under review, with no outcome. " +
  "assessment: an online test, coding challenge, video interview or psychometric assessment is requested. " +
  "These often come from a testing vendor rather than the employer, and may name only the " +
  "test or an event id -- a message giving login details or a deadline for something to " +
  "complete is an assessment even where the word never appears. " +
  "interview: an invitation to speak with someone. " +
  "offer: employment is offered. " +
  "rejection: THIS candidate will not proceed -- unsuccessful, not shortlisted, " +
  "another candidate was chosen, the application will not progress. " +
  "other: about an application but none of the above. " +
  'Beware "we will contact you if you are unsuccessful", which is an acknowledgement, not a rejection. ' +
  'Beware "the job has closed" or "this advertisement has expired", which say the listing ' +
  "was taken down and say nothing about this candidate -- those are other, never rejection. " +
  "Only call it a rejection when the message is about this candidate's own outcome. " +
  "Quote verbatim from the email. Never invent a sentence.";

check("step 9's prompt is unchanged, byte for byte", systemPrompt("scan") === STEP_9_PROMPT);

const label = systemPrompt("label");
check("the labelling prompt offers recruiter", /\brecruiter\b/.test(label));
check("the labelling prompt offers unrelated", /\bunrelated\b/.test(label));
check("the labelling prompt keeps the closed-job caution", label.includes('Beware "the job has closed"'));
check("the labelling prompt leans towards interview, assessment and offer", /choose that label over any other/.test(label));
check(
  "an optional video introduction is not an assessment (JobAdder's, starred three times in the first dry run)",
  /video introduction/.test(label) && /is other, not an assessment/.test(label),
);

check("step 9 may answer exactly six kinds", SCAN_KINDS.length === 6);
check("the labeller may answer those six and eight more", LABEL_KINDS.length === 14 && SCAN_KINDS.every((k) => LABEL_KINDS.includes(k)));
for (const kind of ["correspondence", "job-alert", "opportunity", "newsletter", "social", "account"]) {
  check(`the labelling prompt defines ${kind}`, label.includes(`${kind}: `));
}
// Until 20 October 2026 the prompt said digests were unrelated, so a digest no
// rule caught was filed as a newsletter or an opportunity: 35 of them.
check("the labelling prompt no longer calls job digests unrelated", !/unrelated:[^.]*digest/.test(label));
check("step 9's prompt offers no job-alert answer", !/job-alert/.test(systemPrompt("scan")));
check("the labeller accepts job-alert", parseClassification('{"kind":"job-alert","quote":"x"}', "label", "m")?.kind === "job-alert");
check("step 9 refuses job-alert", parseClassification('{"kind":"job-alert","quote":"x"}', "scan", "m") === null);
check("the second ask names the failure and asks for the typos as written", /character for character/.test(REASK) && /spelling mistakes/.test(REASK));

check(
  "step 9 refuses recruiter, which is not one of its answers",
  parseClassification('{"kind":"recruiter","quote":"x"}', "scan", "m") === null,
);
const asLabel = parseClassification('{"kind":"recruiter","quote":"  We came across your profile.  "}', "label", "gpt-4o-mini");
check("the labeller accepts recruiter", asLabel?.kind === "recruiter");
check("the quote is trimmed", asLabel?.quote === "We came across your profile.");
check("the instrument is recorded", asLabel?.classified_by === "gpt-4o-mini");
check("a reply that is not JSON is no answer", parseClassification("not json", "label", "m") === null);
check("a kind outside the set is no answer", parseClassification('{"kind":"spam","quote":"x"}', "label", "m") === null);
check("a missing kind is no answer", parseClassification('{"quote":"x"}', "label", "m") === null);
check("a JSON array is no answer", parseClassification('["interview"]', "label", "m") === null);
const noQuote = parseClassification('{"kind":"interview"}', "scan", "m");
check("a missing quote reads as empty, for the caller's verbatim check to refuse", noQuote?.quote === "");

console.log(`\nmail-classify: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
