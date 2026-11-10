// LinkedIn's rejection notice reaches step 9, read without a model.
//
// "Your application to Full Stack Engineer at Ridgeway Talent" (9 October 2026):
// the plain part reads only "Your update from Ridgeway Talent", the sentence is in
// the HTML part, and LinkedIn's template name, email_jobs_application_rejected_01,
// is in every link. Step 9 read the plain part and recorded none of the eight
// that arrived between 7 and 17 October 2026.

import { companyKey } from "../src/apply/ledger.js";
import { isLinkedInApplicationNotice, type LedgerEntry, linkedInRejectionSignal } from "../src/email-scan.js";
import { proposedStatus } from "../src/email-signals.js";
import { linkedInApplicationTo } from "../src/mail-text.js";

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

function entry(company: string, title: string, job_id: string): LedgerEntry {
  return { company, company_key: companyKey(company), title, job_id, submitted_at: "2026-10-01T00:00:00.000Z" };
}

function linkedInRaw(company: string, role: string, template: string): string {
  return [
    "From: LinkedIn <jobs-noreply@linkedin.com>",
    `Subject: Your application to ${role} at ${company}`,
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    `Your update from ${company}`,
    "",
    `Learn why we included this: https://www.linkedin.com/help/linkedin/answer/4788?lipi=3Durn%3Ali%3Apage%3Aemail_email_${template}%3B`,
    "--b1",
    "Content-Type: text/html; charset=UTF-8",
    "",
    `<html><body><p>Your update from ${company}</p><p>Thank you for your interest in the ${role} position at ${company} in ` +
      `Sydney. Unfortunately, we will not be moving forward with your application, but we appreciate your time and ` +
      `interest in ${company}.</p></body></html>`,
    "--b1--",
    "",
  ].join("\r\n");
}

function envelope(company: string, role: string, address: string | undefined = "jobs-noreply@linkedin.com", from = "LinkedIn") {
  return { id: "16651", subject: `Your application to ${role} at ${company}`, from, date: "2026-10-09 16:24+11:00", address };
}

const LEDGER = [
  entry("Ridgeway Talent", "Full Stack Engineer", "ridgeway-talent-full-stack-engineer-1"),
  entry("Hays", "Mid-Level Software Engineer", "hays-mid-level-software-engineer-2"),
  entry("Hays", "Graduate Developer", "hays-graduate-developer-3"),
];
const AT = "2026-10-20T00:00:00.000Z";
const SENTENCE = "Unfortunately, we will not be moving forward with your application, but we appreciate your time and interest in Ridgeway Talent.";

// --- The subject ------------------------------------------------------------------

const tiktok = linkedInApplicationTo("Your application to Frontend Software Engineer, TikTok LIVE - Australia at TikTok");
check(
  "the role and employer come from the subject, divided at the last ' at '",
  tiktok?.role === "Frontend Software Engineer, TikTok LIVE - Australia" && tiktok.company === "TikTok",
  JSON.stringify(tiktok),
);
check("a reminder to finish an application is not the notice", linkedInApplicationTo("Sam, don't forget to complete your application to BizCover") === null);
check("nor is the Easy Apply confirmation", linkedInApplicationTo("Sam, your application was sent to Hays") === null);
check("LinkedIn's notice is recognised by its envelope", isLinkedInApplicationNotice(envelope("Ridgeway Talent", "Full Stack Engineer")));
check(
  "a person writing through LinkedIn is not LinkedIn's notice",
  !isLinkedInApplicationNotice(envelope("Ridgeway Talent", "Full Stack Engineer", "jane@acme.com", "Jane Smith via LinkedIn")),
);

// --- Matched to the role on file -------------------------------------------------------

{
  const signal = linkedInRejectionSignal(
    envelope("Ridgeway Talent", "Full Stack Engineer"),
    linkedInRaw("Ridgeway Talent", "Full Stack Engineer", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  );
  check("the rejection template is a rejection signal, without a model", signal?.kind === "rejection" && signal.classified_by === "linkedin-template", JSON.stringify(signal));
  check("quoting LinkedIn's own sentence, word for word", signal?.quote === SENTENCE, signal?.quote);
  check("filed against the role on file by employer and role", signal?.job_id === "ridgeway-talent-full-stack-engineer-1" && signal.match === "employer-name");
  check("and it proposes the rejection, for the person to confirm", signal?.proposed_status === proposedStatus("rejection") && signal.proposed_status !== null);
  check("it carries the role, so outcome-lessons can join on it", signal?.role === "Full Stack Engineer" && signal.company === "Ridgeway Talent");
}

// --- Not on file -----------------------------------------------------------------------

{
  const signal = linkedInRejectionSignal(
    envelope("Excolo.", "Solutions Designer/Architect"),
    linkedInRaw("Excolo.", "Solutions Designer/Architect", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  );
  check("a rejection nothing on file matches is still kept", signal !== null && signal.kind === "rejection");
  check("with no job and no proposed status, since there is nothing to file it against", signal?.job_id === null && signal.proposed_status === null && signal.match === "unmatched");
  check("and the role and employer the subject names", signal?.role === "Solutions Designer/Architect" && signal.company === "Excolo.");
}

{
  // Hays has two roles on file; only the one the subject names is matched.
  const signal = linkedInRejectionSignal(
    envelope("Hays", "Mid-Level Software Engineer"),
    linkedInRaw("Hays", "Mid-Level Software Engineer", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  );
  check("an employer with two roles on file is matched by the role named", signal?.job_id === "hays-mid-level-software-engineer-2", signal?.job_id ?? "null");
  const other = linkedInRejectionSignal(
    envelope("Hays", "Data Engineer"),
    linkedInRaw("Hays", "Data Engineer", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  );
  check("and a role at that employer not on file is matched to neither", other?.job_id === null, other?.job_id ?? "null");
}

// --- What is not the rejection template ----------------------------------------------------

check(
  "the same subject without the rejection template name is left for the usual tiers",
  linkedInRejectionSignal(
    envelope("Ridgeway Talent", "Full Stack Engineer"),
    linkedInRaw("Ridgeway Talent", "Full Stack Engineer", "jobs_application_viewed_01"),
    LEDGER,
    AT,
  ) === null,
);
check(
  "a message from another address with LinkedIn's subject is not LinkedIn's template",
  linkedInRejectionSignal(
    envelope("Ridgeway Talent", "Full Stack Engineer", "someone@example.com"),
    linkedInRaw("Ridgeway Talent", "Full Stack Engineer", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  ) === null,
);
check(
  "with no address listed, the From header decides",
  linkedInRejectionSignal(
    envelope("Ridgeway Talent", "Full Stack Engineer", undefined),
    linkedInRaw("Ridgeway Talent", "Full Stack Engineer", "jobs_application_rejected_01"),
    LEDGER,
    AT,
  )?.kind === "rejection",
);

console.log(`\nlinkedin-rejection: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
