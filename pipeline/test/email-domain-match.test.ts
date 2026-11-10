// Direct mail from an employer is matched by their own domain.
//
// On 2 October 2026 Chris Recruiter, Director of Tasman Asset Finance Studio, wrote from
// chris@tafs.com.au inviting a Loom video for the Junior Asset Finance Broker
// application -- the next step in a role the ad said would not be considered
// without one. Step 9 dropped it before reading it: the envelope's display name
// was "Chris Recruiter", the subject named the role and "TAFS", and no word of the
// company's name was in either. Rejections from Evolve Scientific and PRA and
// acknowledgements from Robert Walters and Rugby Australia were dropped the
// same way. Every one of those employers was in the ledger.

import { attributeByDomain, attributeByName, domainForms, senderDomainLabel } from "../src/email-scan.js";
import type { LedgerEntry } from "../src/email-scan.js";
import { companyKey } from "../src/apply/ledger.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

function entry(company: string, title: string, job_id: string): LedgerEntry {
  return { company, company_key: companyKey(company), title, job_id, submitted_at: "2026-09-30T00:00:00.000Z" };
}

const LEDGER: LedgerEntry[] = [
  entry("Tasman Asset Finance Studio", "Junior Asset Finance Broker", "the-asset-finance-shop-junior-asset-finance-broker-c43f289c"),
  entry("Evolve Scientific", "Science Graduate Administrator", "evolve-scientific-science-graduate-administrator-ed984487"),
  entry("Robert Walters", "Junior PMO Analyst/Coordinator", "robert-walters-junior-pmo-analyst-coordinator-f8171d99"),
  entry("Rugby Australia", "Full Stack Web Developer", "rugby-australia-full-stack-web-developer-58138d2f"),
  entry("PRA", "Frontend Developer", "pra-frontend-developer-b0e181ba"),
  entry("PRA", "Full Stack Engineer | Sydney | Permanent", "pra-full-stack-engineer-sydney-permanent-52fe3ce9"),
  entry("West Recruitment", "Service Administrator", "west-recruitment-service-administrator-5015fdd8"),
  entry("Labourpower Recruitment Services Pty Ltd", "PROCESS WORKERS - FOOD PRODUCTION - TAREN POINT", "labourpower-1"),
  entry("JobAdder Pty Ltd", "Account Executive", "jobadder-1"),
];

function message(from: string, subject: string, body: string): [
  { id: string; subject: string; from: string; date: string },
  string,
  string,
] {
  const display = from.replace(/\s*<.*$/, "");
  return [{ id: "1", subject, from: display, date: "2026-10-02" }, `From: ${from}\nSubject: ${subject}\n\n${body}`, body];
}

// The domain label, from the address and never the display name.
check("tafs.com.au is tafs", senderDomainLabel("Chris Recruiter <chris@tafs.com.au>") === "tafs");
check("a subdomain is skipped: jobs.auspost.com.au is auspost", senderDomainLabel("recruitment@jobs.auspost.com.au") === "auspost");
check("case is ignored: SNOOP.NET.Au is snoop", senderDomainLabel("pat.example@SNOOP.NET.Au") === "snoop");
check("a mail-sending subdomain is skipped", senderDomainLabel("bt.x@em7705.labourpower.com") === "labourpower");
check("free mail names nobody", senderDomainLabel("someone <someone@gmail.com>") === null);
check("no address, no label", senderDomainLabel("Chris Recruiter") === null);

// The forms an employer's domain takes.
check("Tasman Asset Finance Studio takes the form tafs", domainForms("Tasman Asset Finance Studio").includes("tafs"));
check("Evolve Scientific takes the form evolvescientific", domainForms("Evolve Scientific").includes("evolvescientific"));
check("PRA takes the form pra", domainForms("PRA").includes("pra"));

// The real messages.
{
  const m = attributeByName(
    ...message(
      "Chris Recruiter <chris@tafs.com.au>",
      "Junior Asset Finance Broker - TAFS",
      "Hi Sam,\nThanks for your interest in the Junior Finance Broker role at Tasman Asset Finance Studio.\nFor the next step of this job application process, I'd like to invite you to record a short Loom video",
    ),
    LEDGER,
  );
  check("Chris Recruiter's Loom invitation is filed against TAFS", m.entry?.company === "Tasman Asset Finance Studio" && m.how === "sender-domain", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...message(
      "Jordan Example <Jordan.Example@evolvescientific.com.au>",
      "Science Graduate role",
      "Thank you for your application for the Science Graduate role.\nUnfortunately in this particular instance you have not been selected for interview",
    ),
    LEDGER,
  );
  check("Evolve's rejection is filed against Evolve Scientific", m.entry?.company === "Evolve Scientific", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...message("Alex Sample <Alex.Sample@rugby.com.au>", "Full Stack Web Developer Application", "Thank you for applying for the Full Stack Web Developer - Rugby Australia opportunity."),
    LEDGER,
  );
  check("Rugby Australia's acknowledgement is filed against Rugby Australia", m.entry?.company === "Rugby Australia", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...message("taylor.example@pra.com.au", "Application Unsuccessful", "Thank you for the time you took to apply for the Frontend Developer position, with our client.\nRegrettably, you have not been shortlisted"),
    LEDGER,
  );
  check("PRA, two roles on file: the role the body names is chosen", m.entry?.job_id === "pra-frontend-developer-b0e181ba", JSON.stringify(m));
}
{
  const m = attributeByDomain("pra", "Application Unsuccessful. Regrettably, you have not been shortlisted.", LEDGER);
  check("PRA, two roles on file, none named: nothing is filed and it is counted ambiguous", m.entry === null && m.ambiguous, JSON.stringify(m));
}

{
  const studio = [
    ...LEDGER,
    entry(
      "Recruitment Studio - SEEK Winner Outstanding Progress Diversity Inclusion and Equity 2023 and SEEK Winner Small Agency of the Year 2025",
      "Recruitment Consultant",
      "recruitment-studio-1",
    ),
  ];
  const m = attributeByName(
    ...message(
      "Casey Example <casey@recruitmentstudio.co.nz>",
      "Recruitment Studio - Job Application",
      "We have received a large number of applications for the position and unfortunately you have not been selected to progress further.",
    ),
    studio,
  );
  check("Recruitment Studio's rejection is filed against it though its ledger name runs on", m.entry?.job_id === "recruitment-studio-1", JSON.stringify(m));
}

// What must stay unmatched.
{
  const m = attributeByName(...message("Westpac Talent <talent@westpac.com.au>", "Your application", "Thank you for applying."), LEDGER);
  check("westpac is not West Recruitment: the domain is compared whole", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(...message("noreply@jobadder.com", "Showcase your application", "Record a short video."), LEDGER);
  check("a relay's own domain names no employer, even one called JobAdder", m.entry === null, JSON.stringify(m));
}
{
  const shared = [entry("Hays", "Office Support", "hays-1"), entry("Hays Specialist Recruitment", "Junior Admin", "hays-2")];
  const m = attributeByDomain("hays", "Thank you for applying", shared);
  check("a label two employers on file share is filed against neither", m.entry === null && m.ambiguous, JSON.stringify(m));
}
{
  const m = attributeByName(...message("Someone <someone@gmail.com>", "Hello", "A message from a personal address."), LEDGER);
  check("a personal address matches nobody", m.entry === null, JSON.stringify(m));
}

// The wrong matches the first calibration run found, 4 October 2026.
function dated(from: string, subject: string, body: string, date: string): ReturnType<typeof message> {
  const [envelope, raw, text] = message(from, subject, body);
  return [{ ...envelope, date }, raw, text];
}
function sentOn(company: string, title: string, job_id: string, submitted_at: string): LedgerEntry {
  return { ...entry(company, title, job_id), submitted_at };
}
const LATER: LedgerEntry[] = [
  sentOn("Harbourline Group", "Customer Service Representative - No Experience + Paid training", "harbourline-group-csr", "2026-10-02T05:00:00.000Z"),
  sentOn("Hays | Banking", "Financial Services Operations Administrator", "hays-banking-1", "2026-09-29T08:00:00.000Z"),
  sentOn("Hays | Contact Centres", "Customer Service Officer", "hays-cc-1", "2026-09-29T09:00:00.000Z"),
  sentOn("Hays | Office Support", "Junior Admin", "hays-os-1", "2026-10-02T07:00:00.000Z"),
  sentOn("China Unicom (Australia) Operations", "ICT System Engineer", "china-unicom-1", "2026-08-07T00:00:00.000Z"),
  sentOn("Sydney Academy of Chess Pty Ltd", "Software Engineer", "chess-1", "2026-09-30T00:00:00.000Z"),
];
{
  const m = attributeByName(
    ...dated("Harbourline Group HR <hr@harbourlinegroup.example>", "Re: offboarding", "Thanks for the reach out, we have now commenced and are in midst completing your offboarding.", "2026-08-11 02:12+00:00"),
    LATER,
  );
  check("Harbourline Group's August offboarding note is not filed against an application sent in October", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Hays <noreply@hays.com.au>", "Thank You for Applying", "Your application for Financial Services Operations Administrator (Ref: 3017921) has been submitted to one of our consultants.", "2026-09-29 08:17+00:00"),
    LATER,
  );
  check("a Hays acknowledgement naming the role is filed against that Hays role, not China Unicom", m.entry?.job_id === "hays-banking-1", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Hays <noreply@hays.com.au>", "Thank You for Applying", "Your application for Customer Service Officer (Ref: 3020459) has been submitted to one of our consultants.", "2026-09-29 09:03+00:00"),
    LATER,
  );
  check("a second Hays acknowledgement goes to the Hays division whose role it names", m.entry?.job_id === "hays-cc-1", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Google <no-reply@accounts.google.com>", "You shared some Google Account data with LinkedIn", "There's nothing you need to do right now. Visit Google Support for help.", "2026-10-04 00:32-07:00"),
    LATER,
  );
  check("a Google account notice is filed against no Hays role on the word 'support'", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Google Cloud Gen AI Academy <googlecloud@google.com>", "Cohort 3 is filling fast", "Join the Gen AI Academy.", "2026-08-27 08:13+00:00"),
    LATER,
  );
  check("a Google Cloud academy newsletter is not Sydney Academy of Chess", m.entry === null, JSON.stringify(m));
}

// The name tier asks for the employer's name, not one common word from it.
const NAMED: LedgerEntry[] = [
  sentOn("Green Building Council of Australia", "Full Stack Developer", "gbca-1", "2026-08-08T00:00:00.000Z"),
  sentOn("Change Recruitment", "Software Engineer", "change-1", "2026-08-10T00:00:00.000Z"),
  sentOn("BluePrint Medical PTY LTD", "Junior Recruitment Consultant", "blueprint-1", "2026-09-20T00:00:00.000Z"),
  sentOn("Action Workforce", "Warehouse Storeperson", "action-1", "2026-09-20T00:00:00.000Z"),
  sentOn("Bluefin Resources", "Release Manager", "bluefin-1", "2026-08-06T00:00:00.000Z"),
  sentOn("Terra AI", "Graduate Software Engineer", "terra-1", "2026-08-05T00:00:00.000Z"),
];
{
  const m = attributeByName(
    ...dated("The Alpaca Team <newsletter@alpaca.markets>", "The Alpaca Community: Building AI and Agentic Trading", "In this edition, we've featured community members building with Alpaca APIs.", "2026-08-28 14:18+00:00"),
    NAMED,
  );
  check("'building' in a newsletter does not name the Green Building Council", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("GBCA Recruitment <recruitment@gbca.org.au>", "Green Building Council of Australia - Unsuccessful", "Unfortunately you have not been successful on this occasion.", "2026-08-24 01:00+00:00"),
    NAMED,
  );
  check("the Green Building Council's own mail still names it", m.entry?.job_id === "gbca-1", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("AustralianSuper <noreply@email.australiansuper.com>", "Important changes to your super account", "We're informing you about some changes to your super account. You can change your investment options online.", "2026-08-13 23:04+00:00"),
    NAMED,
  );
  check("'change' in a super fund notice is not Change Recruitment", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Westpac Talent Acquisition Team <careers@westpac.com.au>", "Thank you for your application with Westpac - 2027 Westpac Graduate Program", "In this instance we're sorry to tell you we won't be progressing with your application. Our graduates receive medical and wellbeing support.", "2026-09-29 07:45+00:00"),
    NAMED,
  );
  check("a Westpac rejection mentioning 'medical' is not BluePrint Medical's", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("no-reply@employmenthero.com", "Action Required for Software Developer at Hallett Business Services Pty Ltd", "We still need you to answer the screening questions.", "2026-09-29 06:07+00:00"),
    NAMED,
  );
  check("'Action Required' for another employer is not Action Workforce", m.entry === null, JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Morgan Example <morgan@bfr.com.au>", "Application Acknowledgment – Bluefin Resources P/L", "Thank you for submitting your CV to Bluefin Resources P/L.", "2026-08-06 16:45+00:00"),
    NAMED,
  );
  check("Bluefin Resources, named in full, is still matched", m.entry?.job_id === "bluefin-1", JSON.stringify(m));
}
{
  const m = attributeByName(
    ...dated("Contact Terra-AI <hello@terra-ai.example>", "Terra AI has responded to your application", "We would like to invite you to schedule an interview with our team.", "2026-08-07 02:00+00:00"),
    NAMED,
  );
  check("a short name is matched in full: Terra AI", m.entry?.job_id === "terra-1", JSON.stringify(m));
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
