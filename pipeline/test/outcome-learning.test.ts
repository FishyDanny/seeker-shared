/**
 * Reading employers' replies, and turning them into lessons.
 *
 * Every fixture here is built from a message or an ad that was actually
 * received, because the failure this covers was invisible from the code: step 9
 * classified the first 1,800 characters of each raw message, which were DKIM and
 * ARC headers, and invented the quote it gave as evidence. SEEK's "unlikely to
 * progress further" notice was labelled an acknowledgement four times in four.
 */

import { messageText, quoteIsVerbatim, seekRelay, seekTemplate } from "../src/mail-text.js";
import { applicationInstructions, statedYearsRequired } from "../src/screening.js";
import { checkMailboxDuplicate } from "../src/apply/mailbox-duplicates.js";
import { appliedRoles, lessonsFrom, lessonsPrompt, type AppliedRole, type OutcomeLessonsFile } from "../src/outcome-lessons.js";
import type { EmailSignal, MailboxApplication } from "../src/email-signals.js";

let failures = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

/** A Gmail-shaped message: a long header block, then a multipart body. */
function message(subject: string, from: string, parts: Array<{ type: string; encoding: string; body: string }>): string {
  const headers = [
    "Delivered-To: someone@example.com",
    "Received: by 2002:a05:6a11:86c9:b0:73a:f790:79b8 with SMTP id ry9csp1022863pxc; Wed, 30 Sep 2026 07:48:21 -0700 (PDT)",
    `ARC-Seal: i=1; a=rsa-sha256; t=1790779701; cv=none; d=google.com; s=arc-20260327; b=${"dmsEmjUi12ZNs4P4xsLBVYPepfQJsOFGGMD3KYCg5hBXZQW8wnfUp1keGcmhadYEfk".repeat(30)}`,
    `From: ${from}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="b1"',
  ].join("\r\n");
  const body = parts
    .map((p) => `--b1\r\nContent-Type: ${p.type}; charset="UTF-8"\r\nContent-Transfer-Encoding: ${p.encoding}\r\n\r\n${p.body}`)
    .join("\r\n");
  return `${headers}\r\n\r\n${body}\r\n--b1--\r\n`;
}

// The live Lumen notice's text/plain part, quoted-printable as SEEK sends it.
const LUMEN_PLAIN = [
  "Hi Sam, it appears your application for Staff Engineer: The Technical Anc=",
  "hor",
  "advertised by Lumen is unlikely to progress further",
  "%%str_to_replace_open_tracking%%",
  "",
  "Hi Sam,",
  "Thank you for your interest in the Staff Engineer: The Technical Anchor job=",
  " at",
  "Lumen. Unfortunately, the employer has indicated on SEEK that your applicat=",
  "ion",
  "is unlikely to progress further.",
  "We understand this can be disappointing, especially after the time you=E2=",
  "=80=99ve taken",
  "to apply.",
  "",
  "[https://au.seek.com/expiredjob/94614913?tracking=3DTMC-AppNotSuitable-anz-=",
  "1-jobapplied]",
  "",
  "Application feedback",
  "Your answers to the following questions did not match the employer's",
  "preferences:",
  "",
  "no match icon",
  "[https://seekcdn.com/notifications/apac-mail/shared/dont-match-icon.png]",
  "",
  "What's your expected annual base salary?",
  "",
  "no match icon",
  "",
  "How many years' experience do you have as a software engineer?",
  "",
  "Preference questions are only part of an employer's evaluation of your",
  "application.",
  "",
  "What skills are employers looking for?",
  "Employers on SEEK are searching for these Staff Engineer skills:",
  "Python Programming Language",
  "",
  "Jobs that match your experience",
  "[https://au.seek.com/job/94447751?tracking=3DTMC-AppNotSuitable-anz-1-similarjobs]",
].join("\r\n");

const lumen = message("Application update for Staff Engineer: The Technical Anchor at Lumen", "SEEK Applications <noreply@s.seek.com.au>", [
  { type: "text/plain", encoding: "quoted-printable", body: LUMEN_PLAIN },
  { type: "text/html", encoding: "quoted-printable", body: "<p>html copy</p>" },
]);

console.log("the body a person reads, never the headers");
const lumenText = messageText(lumen);
check("no header text reaches the classifier", /ARC-Seal|Received:|dmsEmjUi/.test(lumenText), false);
check("quoted-printable is undone and read as UTF-8", lumenText.includes("the time you’ve taken"), true);
check("tracking links are removed", /https?:/.test(lumenText), false);

const lynxxBody =
  "Hi Sam,\n\nThank you for your application and for your interest in joining Lynxx. " +
  "Unfortunately, your application did not follow the application instructions. As attention to detail " +
  "is an important part of this role, we've decided not to progress your application further.";
const lynxx = message("Lynxx has responded to your application for Junior (Graduate) Back-End Developer", "Quinn Example at Lynxx via SEEK <noreply@s.seek.com.au>", [
  { type: "text/plain", encoding: "base64", body: Buffer.from(lynxxBody, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n") },
]);
check("a base64 body is decoded (it never was)", messageText(lynxx).includes("did not follow the application instructions"), true);

console.log("a quote must be in the message");
check(
  "the sentence the employer wrote is verbatim, across a line break",
  quoteIsVerbatim("Unfortunately, the employer has indicated on SEEK that your application is unlikely to progress further.", lumenText),
  true,
);
check(
  "the sentence step 9 invented for this message is not",
  quoteIsVerbatim("We have received your application and it is currently under review.", lumenText),
  false,
);
check("curly and straight apostrophes are the same sentence", quoteIsVerbatim("after the time you've taken to apply", lumenText), true);
check("an empty quote is never evidence", quoteIsVerbatim("", lumenText), false);

console.log("SEEK's rejection notice, read without a model");
const notice = seekTemplate("SEEK Applications", "Application update for Staff Engineer: The Technical Anchor at Lumen", lumen);
check("it is recognised", notice?.kind, "not-progressing");
if (notice?.kind === "not-progressing") {
  check("the role, the last ' at ' splitting it from the employer", [notice.role, notice.company], ["Staff Engineer: The Technical Anchor", "Lumen"]);
  check("the ad id from the -jobapplied link, on an expired ad", notice.seek_id, "94614913");
  check("the similar-jobs link is not read as the ad", notice.seek_id === "94447751", false);
  check("the deciding sentence is quoted", notice.quote, "Unfortunately, the employer has indicated on SEEK that your application is unlikely to progress further.");
  check("the failed screening questions, verbatim", notice.feedback.no_match, [
    "What's your expected annual base salary?",
    "How many years' experience do you have as a software engineer?",
  ]);
}
check("an employer's own message through SEEK is left to the classifier", seekTemplate("Quinn Example at Lynxx via SEEK", "Lynxx has responded to your application", lynxx), null);
check("a notice from anybody but SEEK is never a template", seekTemplate("Lumen", "Application update for Staff Engineer at Lumen", lumen), null);

console.log("SEEK's confirmation, the evidence an application exists");
const confirmation = message("Your application was successfully submitted", "SEEK Applications <noreply@s.seek.com.au>", [
  {
    type: "text/plain",
    encoding: "quoted-printable",
    body: [
      "Hi Sam, your application for Service Administrator was successfully submi=",
      "tted",
      "to Acme Holdings Pty. Ltd.",
      "%%str_to_replace_open_tracking%%",
      "",
      "Hi Sam,",
      "Your application for Service Administrator was successfully submitted to Ac=",
      "me Holdings Pty. Ltd.. Each employer's recruitment process is different.",
      "[https://au.seek.com/job/94972018?tracking=3DTMC-AppConfirmed-anz-1-jobapplied]",
    ].join("\r\n"),
  },
]);
const sent = seekTemplate("SEEK Applications", "Your application was successfully submitted", confirmation);
check("role and employer from the preheader, a dotted company name intact", sent?.kind === "submitted" ? [sent.role, sent.company, sent.seek_id] : null, [
  "Service Administrator",
  "Acme Holdings Pty. Ltd",
  "94972018",
]);
check(
  "the verify-key-information variant is a confirmation too",
  seekTemplate("SEEK Applications", "Application submitted - verify key information to help it stand out", confirmation)?.kind,
  "submitted",
);

console.log("an employer's message relayed through SEEK, which carries no ad link");
check(
  "QBT Group, whose name has no distinctive word, by the envelope's own employer and role",
  seekRelay("Rowan Example at QBT Group via SEEK", "QBT Group has responded to your application for Junior Digital Developer – Web, App & eCommerce"),
  { company: "QBT Group", role: "Junior Digital Developer – Web, App & eCommerce" },
);
check(
  "a relay whose subject names no role still names the employer",
  seekRelay("Jamie Example at Taggle Systems via SEEK", "Application update:  QA Engineer - Junior to Intermediate"),
  { company: "Taggle Systems", role: null },
);
check("an employer writing directly is not a relay", seekRelay("Avery Example", "Your application with SNOOP"), null);

console.log("a stated years-of-experience requirement");
check("HowToo's, which the old check missed", statedYearsRequired("You'll bring 3+ years' experience shipping product.")?.years, 3);
check("Terra AI's two-year ask", statedYearsRequired("At least 2 years of professional experience in Python.")?.years, 2);
check("a range reads its lower end", statedYearsRequired("5-8+ years of relevant experience")?.years, 5);
check("the smallest of two requirements", statedYearsRequired("2+ years of commercial experience. 5+ years leading teams is a bonus.")?.years, 2);
check("years as a role", statedYearsRequired("4+ years as a full stack developer")?.years, 4);
check("a graduate programme's term is not a requirement", statedYearsRequired("Software Engineering Graduate - 2027 Program (2 year max term)"), null);
check("an employer's history is not a requirement", statedYearsRequired("With over 150 years of heritage and 25 years of unbroken profitability"), null);
check("'no experience required' states nothing", statedYearsRequired("Claims Consultant (no experience required)"), null);
check("one year screens out nobody", statedYearsRequired("1 year of experience in customer service"), null);
check("years with a named tool are not years in a job", statedYearsRequired("3+ years' experience with React and TypeScript"), null);
check("a list of tools is not a field", statedYearsRequired("4 years experience in Python, Django and AWS"), null);
check("a field is", statedYearsRequired("3+ years' experience in Software development")?.years, 3);

console.log("an ad that sets its own test");
check(
  "Lynxx's",
  applicationInstructions("Include the word NetworkSim in your cover letter section (to prove that you read to the end).") !== null,
  true,
);
check("a link in the letter field", applicationInstructions("Do not send us a cover letter. Instead, send us your code repo link.") !== null, true);
check("government targeted questions", applicationInstructions("Applications that do not include a response to the targeted questions will not be progressed.") !== null, true);
check("an eligibility line is not an instruction", applicationInstructions("Candidates without an active NV1 clearance cannot be considered."), null);
check("ordinary advice in an ad is not one", applicationInstructions("Tell us why you would love to work here when you apply."), null);

console.log("a duplicate the ledger cannot see");
const seen: MailboxApplication[] = [
  { message_id: "1", received_at: "2026-08-16 02:10+00:00", role: "AI-Native Full Stack Engineer", company: "HowToo", seek_id: "93999999" },
];
const now = new Date("2026-09-22T00:00:00Z");
check("the same employer and role inside the cooldown is a duplicate", checkMailboxDuplicate(seen, { company: "HowToo Pty Ltd", title: "AI-Native Full Stack Engineer" }, 180, now) !== null, true);
check("the exact ad id is a duplicate whatever the title says", checkMailboxDuplicate(seen, { company: "x", title: "y", board_job_id: "93999999" }, 180, now) !== null, true);
check("outside the cooldown it is not", checkMailboxDuplicate(seen, { company: "HowToo", title: "AI-Native Full Stack Engineer" }, 30, now), null);
check("another role at the same employer is not", checkMailboxDuplicate(seen, { company: "HowToo", title: "Senior AI-Native Full Stack Engineer" }, 180, now), null);

console.log("lessons, and only the ones the evidence supports");
function role(level: AppliedRole["level"], outcome: AppliedRole["outcome"], years: number | null = 0, n = 0, recruiter = false): AppliedRole {
  return {
    key: `${level}-${outcome}-${n}`,
    company: `Employer ${n}`,
    title: `${level} role`,
    first_sent: "2026-08-10",
    sends: 1,
    job_ids: [],
    seek_ids: [],
    outcome,
    level,
    recruiter,
    stated_years: years,
    instructions: false,
    body_known: years !== null,
  };
}
const roles: AppliedRole[] = [
  ...Array.from({ length: 9 }, (_, i) => role("senior", i < 3 ? "rejected" : "no_reply_21d", 5, i)),
  ...Array.from({ length: 10 }, (_, i) => role("early-career", i < 3 ? "progressed" : "no_reply_21d", 0, 100 + i)),
  ...Array.from({ length: 20 }, (_, i) => role("other", i < 1 ? "progressed" : "rejected", 0, 200 + i)),
  ...Array.from({ length: 30 }, (_, i) => role("senior", "pending", 5, 300 + i)),
];
const lessons = lessonsFrom(roles);
const byId = new Map(lessons.map((l) => [l.id, l]));
check("with no agency ads applied to, there is no agency lesson", byId.has("recruiter-ads"), false);
{
  // Eight agency ads, three of which progressed, against a base rate near a tenth.
  const withAgencies = [...roles, ...Array.from({ length: 8 }, (_, i) => role("other", i < 3 ? "progressed" : "no_reply_21d", 0, 400 + i, true))];
  const agency = new Map(lessonsFrom(withAgencies).map((l) => [l.id, l])).get("recruiter-ads");
  check("agencies' ads that progressed well above the base rate are favoured", agency?.direction, "favour");
  check("and the lesson is context, never a cap", agency?.gate, false);
  check("its wording is about the ads", /recruitment agency/.test(agency?.statement ?? ""), true);
}
check("senior titles with no progress are a lesson to avoid", byId.get("level-senior")?.direction, "avoid");
check("pending applications are in no rate", byId.get("level-senior")?.evidence.decided, 9);
check("early-career roles that progressed at well above the base rate are favoured", byId.get("level-early-career")?.direction, "favour");
check("a group that progressed at the base rate yields nothing", byId.has("level-other"), false);
check(
  "three-plus-year ads are drawn from the stated years, with the same evidence",
  byId.get("years-3-plus")?.evidence.progressed,
  0,
);
check("fewer than eight decided applications yields nothing", lessonsFrom(roles.slice(0, 7)).length, 0);
const avoidText = byId.get("level-senior")?.statement ?? "";
check("a lesson's wording says nothing about the person", /\b(he|she|they|danny|candidate|his|her)\b/i.test(avoidText), false);

console.log("signals shaped as the scanner writes them reach their applications");
{
  const ads = { byId: new Map(), bySeekId: new Map(), byKey: new Map() };
  const ledger = [
    { company: "Terra AI", title: "Graduate AI Engineer", job_id: "imported:seek:93511416", board_job_id: "93511416", submitted_at: "2026-08-07T00:00:00.000Z" },
    { company: "Revolution Software Services", title: "Software Engineering Graduate - 2027 Program (2 year max term)", job_id: "seek-activity:revolution software services|software engineering graduate 2027 program 2 year max term", submitted_at: "2026-08-05T00:00:00.000Z" },
  ];
  const seenHere: MailboxApplication[] = [
    { message_id: "9", received_at: "2026-08-05 10:48+00:00", role: "Graduate AI Engineer", company: "Terra AI", seek_id: "93511416" },
  ];
  const scanner = (jobId: string, company: string, kind: EmailSignal["kind"], role?: string): EmailSignal => ({
    id: jobId, message_id: jobId, received_at: "2026-08-07 06:00+00:00", from: "x", subject: "x", kind, quote: "x",
    job_id: jobId, match: "employer-name", company, proposed_status: null, classified_by: "gpt-4o-mini", scanned_at: "x",
    ...(role === undefined ? {} : { role }),
  });
  const joined = appliedRoles(
    ledger,
    seenHere,
    [
      // A signal written before roles were stamped: an imported job_id, no role.
      scanner("imported:seek:93511416", "Terra AI", "interview"),
      scanner(ledger[1].job_id, "Revolution Software Services", "assessment", ledger[1].title),
    ],
    ads,
    new Date("2026-10-01T00:00:00Z"),
  );
  const outcome = (company: string): string | undefined => joined.find((r) => r.company === company)?.outcome;
  check("an interview on an imported entry, with no role on the signal, is progress", outcome("Terra AI"), "progressed");
  check("an assessment on a seek-activity entry is progress", outcome("Revolution Software Services"), "progressed");
  check("a ledger entry and SEEK's confirmation of it are one role, not two", joined.filter((r) => r.company === "Terra AI").length, 1);
}

const file: OutcomeLessonsFile = {
  slug: "test",
  generated_at: "2026-10-01T00:00:00Z",
  digest: "abc123def456",
  applications: roles.length,
  decided: 39,
  progressed: 4,
  rejections_with_feedback: 0,
  screening: [],
  lessons,
};
const prompt = lessonsPrompt(file);
check("the scorer is told the ceiling", prompt.includes("do not score above 45"), true);
check("the scorer is told context never raises a score", prompt.includes("ever raises a score above what the evidence blocks support"), true);
check("a broad group is context and caps nothing", byId.get("level-early-career")?.gate, false);
check("a screening gate caps", byId.get("level-senior")?.gate, true);
check("the scorer is told years mean paid work", prompt.includes("only by paid employment"), true);
check("no lessons, no block: scored exactly as before", lessonsPrompt({ ...file, lessons: [], screening: [] }), "");

console.log(failures === 0 ? "\nall outcome-learning cases pass" : `\n${failures} failure(s)`);
if (failures > 0) process.exit(1);
