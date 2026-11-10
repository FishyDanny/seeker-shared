// LinkedIn's own mail is not filed against an employer by a word in its
// boilerplate.
//
// The Pi's email-signals.json on 3 October 2026 held 65 LinkedIn messages filed
// against West Recruitment's Service Administrator application -- "Sam, your
// application was sent to Fastlane" (and to Mutinex, PALO IT, Hunter Bond,
// Snoop ...), "24 people viewed your profile", "People You May Know". Every
// kind of LinkedIn notification matched the same one employer, whose only
// distinctive token is "west", so the match was on text every such message
// carries rather than on anything a person wrote. LinkedIn's footer gives its
// postal address on West Maude Avenue; no stored body was available to confirm
// that is the line, so the fix does not depend on it:
//
//   - LinkedIn's own notifications get no name matching from their body at
//     all. "Your application was sent to X" is matched to X by the ledger's
//     own keys, or to nothing.
//   - A person writing through LinkedIn ("Jane Smith via LinkedIn") is still
//     matched on what they wrote, with LinkedIn's footer lines removed first.

import { attributeByName } from "../src/email-scan.js";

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

function entry(company: string, title: string, job_id: string): {
  company: string;
  company_key: string;
  title: string;
  job_id: string;
  submitted_at: string;
} {
  return { company, company_key: company.toLowerCase().replace(/\s+pty\s+ltd$/i, ""), title, job_id, submitted_at: "2026-08-20T00:00:00.000Z" };
}

const LEDGER = [
  entry("West Recruitment", "Service Administrator", "west-recruitment-service-administrator-5015fdd8"),
  entry("Fastlane", "Junior Software Engineer", "fastlane-junior-software-engineer-1"),
  entry("TP-Link", "Graduate Engineer", "tp-link-graduate-engineer-2"),
];

const FOOTER = "© 2026 LinkedIn Corporation, 1000 West Maude Avenue, Sunnyvale, CA 94085.";
function linkedIn(subject: string, text: string, from = "LinkedIn", address = "jobs-noreply@linkedin.com"): [
  { id: string; subject: string; from: string; date: string },
  string,
  string,
] {
  const body = `${text}\n\nYou are receiving notification emails.\n${FOOTER}\nLinkedIn and the LinkedIn logo are registered trademarks of LinkedIn.`;
  return [{ id: "1", subject, from, date: "2026-08-20" }, `From: ${from} <${address}>\nSubject: ${subject}\n\n${body}`, body];
}

{
  const m = attributeByName(...linkedIn("Sam, your application was sent to Fastlane", "Your application was sent to Fastlane"), LEDGER);
  check("'your application was sent to Fastlane' is filed against Fastlane", m.entry?.company === "Fastlane", JSON.stringify(m));
}
{
  const m = attributeByName(...linkedIn("Sam, your application was sent to Mutinex", "Your application was sent to Mutinex"), LEDGER);
  check("sent to an employer the ledger does not hold is filed against nobody", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(...linkedIn("24 people viewed your profile", "Your profile is looking great"), LEDGER);
  check("a LinkedIn notification naming no employer is filed against nobody", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...linkedIn("Robin Example, President and co-founder, is popular in your network", "You are receiving People You May Know notification emails."),
    LEDGER,
  );
  check("nor is 'popular in your network'", m.entry === null, JSON.stringify(m));
}
{
  // A recruiter writing through LinkedIn is still read, on what they wrote.
  const m = attributeByName(
    ...linkedIn("Junior engineer role", "Hi Sam, I'm hiring for Fastlane and saw your profile.", "Jane Smith via LinkedIn", "inmail-hit-reply@linkedin.com"),
    LEDGER,
  );
  check("a person writing via LinkedIn is matched on their own words, not the footer", m.entry?.company === "Fastlane" && m.how === "employer-name", JSON.stringify(m));
}
{
  // Mail from the employer itself is unchanged.
  const subject = "Thank you for your Application";
  const body = "Thank you for applying to the Service Administrator role on Seek. West Recruitment";
  const m = attributeByName({ id: "2", subject, from: "West Recruitment", date: "2026-08-20" }, `From: West Recruitment <jobs@westrecruitment.com.au>\nSubject: ${subject}\n\n${body}`, body, LEDGER);
  check("West Recruitment's own mail is still filed against West Recruitment", m.entry?.company === "West Recruitment", JSON.stringify(m));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
