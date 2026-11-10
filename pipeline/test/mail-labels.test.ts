/**
 * The labels, the rules that need no model, the record, and the argument
 * builders that are the whole safety argument for writing to a mailbox.
 *
 * Every envelope here is a real sender and subject from the job mailbox between
 * 13 and 17 October 2026, except the invented "Your new job offer", which is
 * the case the rules are most likely to get wrong and most expensive to.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LABEL_KINDS } from "../src/mail-classify.js";
import {
  emptyRecord,
  evidenceText,
  entryKey,
  labelFor,
  type ListedEnvelope,
  type MailLabelEntry,
  pruneEntries,
  readArgs,
  readLabelRecord,
  reusableFor,
  ruleDecision,
  writeArgs,
  writeLabelRecord,
} from "../src/mail-labels.js";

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

function env(from: string, address: string, subject: string, id = "100", messageId: string | null = null): ListedEnvelope {
  return { id, from, address, subject, date: "2026-10-17T01:00:00Z", messageId };
}

function rule(e: ListedEnvelope): string {
  const d = ruleDecision(e);
  if (d === null) return "model";
  if (d.rule === "read-seek" || d.rule === "read-linkedin") return d.rule;
  return `${d.rule}:${d.label ?? "none"}`;
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

// --- Rules -----------------------------------------------------------------

const alerts: ListedEnvelope[] = [
  env("Jora Job Alert", "donotreply@jora.com", "NEXTGEN is hiring for Developer + 12 other similar jobs in Sydney"),
  env("Glassdoor Jobs", "noreply@glassdoor.com", "DevOps Engineer at Corto and 8 more jobs in Sydney for you. Apply Now."),
  env("LinkedIn", "jobs-noreply@linkedin.com", "Sam, apply now to 'Search Engineer at Xero'"),
  env("LinkedIn Job Alerts", "jobalerts-noreply@linkedin.com", "Macquarie Group is hiring a Application Support Engineer"),
  env("Blackbird via Getro", "hello@getro.com", "New jobs for you in Blackbird's job board"),
  env("SEEK Grad", "mail@gradconnection.com", "Top jobs from EY and more"),
  env("Indeed", "donotreply@match.indeed.com", "Graduate Developer @ NextGen"),
  env("LinkedIn", "messages-noreply@linkedin.com", "Betashares is hiring for Software Engineer - AI Platform"),
];
for (const a of alerts) {
  check(`a digest is a Job Alert: ${a.from} / ${a.subject.slice(0, 40)}`, rule(a) === "job-alert:1: Job Alerts", rule(a));
}

check(
  "SEEK's submitted notice is Applied, without a model",
  rule(env("SEEK Applications", "noreply@s.seek.com.au", "Your application was successfully submitted")) === "seek-submitted:6: Applied",
);
check(
  "SEEK's other submitted wording is Applied too",
  rule(env("SEEK Applications", "noreply@s.seek.com.au", "Application submitted - verify key information to help it stand out")) ===
    "seek-submitted:6: Applied",
);
check(
  "SEEK's sign-in code is an Account notice, without a model",
  rule(env("SEEK Customer Service", "noreply@seek.com.au", "437375 is your code for SEEK")) === "seek-notice:13: Account",
);
for (const subject of [
  "Fenway Accounting has viewed your application",
  "Windcave Limited and 5 others are still accepting applications - don't forget to submit yours.",
  "Hi Sam, the Systems Developer job with Acme has closed",
]) {
  check(`a SEEK notice is an Update, without a model: ${subject.slice(0, 40)}`, rule(env("SEEK", "noreply@s.seek.com.au", subject)) === "seek-notice:9: Updates");
}
check(
  "SEEK relaying an employer's approach is read first, then goes to the model",
  rule(env("Award Global via SEEK", "noreply@seek.com.au", "Sam, Award Global has approached you with a job opportunity")) === "read-seek",
);
check(
  "SEEK's application update is read for the rejection template",
  rule(env("SEEK Applications", "noreply@s.seek.com.au", "Application update for Junior Data Analyst at RDA Research")) === "read-seek",
);

const toModel: ListedEnvelope[] = [
  env("Kim Recruiter", "krecruiter@northbeamsolutions.com", "Northbeam Solutions - Phone Screen Setup"),
  env("Lee Example", "Lee@northside.com.au", "Re: Thanks for today!"),
  env("HR", "hr@acme.com.au", "Your new job offer"),
  // A digest sender's subject that might ask for something still goes to the model.
  env("LinkedIn", "jobs-noreply@linkedin.com", "Your interview with Xero is confirmed"),
  env("Consultant", "consultant@allanhallhr.com.au", "Your job application for MMEM Grad - N3 (Macarthur Region)"),
  env("", "careers@momentumconsulting.com.au", "Thank You For Your Application"),
  env("LinkedIn", "invitations@linkedin.com", "You have an invitation"),
  env("Indeed", "donotreply@match.indeed.com", "Your application has been submitted"),
];

// LinkedIn's application notices come from its digest address: the first dry
// run on 17 October 2026 filed one as a Job Alert, and the model, given its one
// line of body, called them unrelated. From 18 to 20 October a rule filed both
// as Updates, and "Your application to X at Y" is the rejection template.
check(
  "LinkedIn's 'Your application to X at Y' is read for the rejection template, not filed by its subject",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Your application to Full Stack Engineer at Ridgeway Talent")) === "read-linkedin",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Your application to Full Stack Engineer at Ridgeway Talent")),
);
check(
  "LinkedIn's 'sent to' notice is the Easy Apply confirmation, Applied",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Sam, your application was sent to Hays")) === "linkedin-submitted:6: Applied",
);
check(
  "a reminder to finish a LinkedIn application still reaches the model",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Sam, don't forget to complete your application to BizCover")) === "model",
);
check(
  "LinkedIn's 'was viewed by' notice still reaches the model",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Your application was viewed by Medow Health")) === "model",
);
check(
  "the same subject from anybody but LinkedIn's address is not read as LinkedIn's template",
  rule(env("Recruiter", "jane@acme.com.au", "Your application to Analyst at Acme")) === "model",
);
check(
  "but an interview subject from the same address still reaches the model",
  rule(env("LinkedIn", "jobs-noreply@linkedin.com", "Your interview with Xero is confirmed")) === "model",
);
for (const m of toModel) {
  check(`decided by the model: ${m.from} / ${m.subject.slice(0, 40)}`, rule(m) === "model", rule(m));
}

check("this system's own digest is left alone", rule(env("Seeker", "noreply@example.com", "Seeker last night: 2 sent")) === "own-mail:none");
check(
  "a LinkedIn social notification is Social, without a model",
  rule(env("Pat Example on LinkedIn", "notifications-noreply@linkedin.com", "Congratulate Pat Example for starting a new position")) === "notification:12: Social",
);
check("a newsletter is a Newsletter, without a model", rule(env("Mobbin", "newsletter@mobbin.com", "Wednesday Web Drop")) === "newsletter:11: Newsletters");
check(
  "a person writing from a hello@ address about a role is not filed as a digest",
  rule(env("Sam at Acme", "hello@acme.io", "Acme is hiring for a Graduate Engineer")) === "model",
);

// --- Labels ----------------------------------------------------------------

check("an interview is 3: Interviews, starred", labelFor("interview").label === "3: Interviews" && labelFor("interview").star);
check("an assessment is 2: OA, starred", labelFor("assessment").label === "2: OA" && labelFor("assessment").star);
check("an offer is 5: Offers, starred", labelFor("offer").label === "5: Offers" && labelFor("offer").star);
check("a recruiter is 7: Recruiters, starred", labelFor("recruiter").label === "7: Recruiters" && labelFor("recruiter").star);
check("a rejection is 4: Rejections, not starred", labelFor("rejection").label === "4: Rejections" && !labelFor("rejection").star);
check("an acknowledgement is 6: Applied, not starred", labelFor("acknowledgement").label === "6: Applied" && !labelFor("acknowledgement").star);
check("other is an Update, not starred", labelFor("other").label === "9: Updates" && !labelFor("other").star);
check("a person writing is a Reply, starred", labelFor("correspondence").label === "8: Replies" && labelFor("correspondence").star);
check("an opportunity is labelled, not starred", labelFor("opportunity").label === "10: Opportunities" && !labelFor("opportunity").star);
check("a newsletter is labelled, not starred", labelFor("newsletter").label === "11: Newsletters" && !labelFor("newsletter").star);
check("a social notice is labelled, not starred", labelFor("social").label === "12: Social" && !labelFor("social").star);
check("an account notice is labelled, not starred", labelFor("account").label === "13: Account" && !labelFor("account").star);
check("a job alert the model finds is 1: Job Alerts, not starred", labelFor("job-alert").label === "1: Job Alerts" && !labelFor("job-alert").star);
check("every kind but unrelated has a label", LABEL_KINDS.every((k) => k === "unrelated" || labelFor(k).label !== null));
check("unrelated gets no label", labelFor("unrelated").label === null && !labelFor("unrelated").star);

// --- The only command lines ------------------------------------------------

check(
  "a label is an IMAP copy from the Inbox into that label's folder",
  JSON.stringify(writeArgs({ op: "label", uids: ["17040"], label: "1: Job Alerts" })) ===
    JSON.stringify(["message", "copy", "--from", "Inbox", "--to", "1: Job Alerts", "17040"]),
);
check(
  "a star is the flagged flag and nothing else",
  JSON.stringify(writeArgs({ op: "star", uids: ["16906"] })) === JSON.stringify(["flag", "add", "--flag", "flagged", "16906"]),
);
check("copying into the Inbox is refused", throws(() => writeArgs({ op: "label", uids: ["1"], label: "Inbox" })));
check("copying into the Trash is refused", throws(() => writeArgs({ op: "label", uids: ["1"], label: "[Gmail]/Trash" })));
check("a label that is nearly right is refused", throws(() => writeArgs({ op: "label", uids: ["1"], label: "3: interviews" })));
check("an id that is not a number is refused", throws(() => writeArgs({ op: "star", uids: ["2", "1; rm -rf"] })));
check(
  "several messages are named in one command, so one login does a batch",
  JSON.stringify(writeArgs({ op: "label", uids: ["1", "2", "3"], label: "6: Applied" })) ===
    JSON.stringify(["message", "copy", "--from", "Inbox", "--to", "6: Applied", "1", "2", "3"]),
);
check("a write that names no message is refused", throws(() => writeArgs({ op: "star", uids: [] })));
check(
  "a write naming more than a hundred messages is refused",
  throws(() => writeArgs({ op: "star", uids: Array.from({ length: 101 }, (_, i) => String(i + 1)) })),
);
check("an id that is not a number is refused for reads too", throws(() => readArgs({ op: "read", uid: "../x" })));
check("a listing date that is not a date is refused", throws(() => readArgs({ op: "list", since: "yesterday", limit: 10 })));
check(
  "every read is a listing, a raw read or a mailbox list",
  readArgs({ op: "list", since: "2026-10-15", limit: 2000 }).slice(0, 3).join(" ") === "--json envelope search" &&
    readArgs({ op: "read", uid: "5" }).join(" ") === "message read 5 --raw" &&
    readArgs({ op: "mailboxes" }).join(" ") === "--json mailbox list",
);

// --- Keys ------------------------------------------------------------------

const a1 = env("Jora Job Alert", "donotreply@jora.com", "Same subject", "1", "<a@x>");
const a2 = env("Jora Job Alert", "donotreply@jora.com", "Same subject", "2", "<b@x>");
check("the Message-ID is the key when there is one", entryKey(a1) === "mid:<a@x>");
check("two messages with one subject are two entries", entryKey(a1) !== entryKey(a2));
check(
  "without a Message-ID the key is the id and the subject",
  entryKey(env("x", "y@z", "S", "9", null)) === entryKey(env("x", "y@z", "S", "9", null)) &&
    entryKey(env("x", "y@z", "S", "9", null)) !== entryKey(env("x", "y@z", "T", "9", null)),
);

// --- The record ------------------------------------------------------------

const dir = await mkdtemp(join(tmpdir(), "seeker-mail-labels-"));
try {
  const missing = await readLabelRecord(join(dir, "none.json"), "danny");
  check("a missing record is an empty one", Object.keys(missing.entries).length === 0 && missing.slug === "danny");

  await writeFile(join(dir, "broken.json"), "{not json");
  let refused = false;
  try {
    await readLabelRecord(join(dir, "broken.json"), "danny");
  } catch {
    refused = true;
  }
  check("a record that will not parse stops the run instead of reading as empty", refused);

  await writeFile(join(dir, "wrong.json"), JSON.stringify({ version: 2, entries: [] }));
  let wrong = false;
  try {
    await readLabelRecord(join(dir, "wrong.json"), "danny");
  } catch {
    wrong = true;
  }
  check("a record of the wrong shape stops the run too", wrong);

  const now = new Date("2026-10-17T00:00:00Z");
  function entry(daysAgo: number): MailLabelEntry {
    const when = new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
    return {
      uid: "1", message_id: null, received_at: when, from: "x", subject: "s", kind: "unrelated",
      decided_by: "m", label: null, starred: false, quote: null, decided_at: when, attempts: 1, state: "done",
    };
  }
  const old = { ...emptyRecord("danny"), entries: { old: entry(131), recent: entry(129) } };
  const pruned = pruneEntries(old, now);
  check("an entry 131 days old is pruned", !("old" in pruned.entries));
  check("an entry 129 days old is kept", "recent" in pruned.entries);

  await writeLabelRecord(join(dir, "round.json"), old, now);
  const back = await readLabelRecord(join(dir, "round.json"), "danny");
  check("a written record reads back, pruned", Object.keys(back.entries).join() === "recent");

  // --- Step 9's reuse ------------------------------------------------------

  const body = "Hello Sam, Thank you for your application. You have been short listed to progress to the next stage.";
  const reuse = {
    ...emptyRecord("danny"),
    entries: {
      "mid:<inv@x>": {
        ...entry(1), message_id: "<inv@x>", subject: "Interview Invitation", kind: "interview" as const,
        decided_by: "gpt-4o-mini", label: "3: Interviews" as const, starred: true,
        quote: "You have been short listed to progress to the next stage.",
      },
      "mid:<rec@x>": {
        ...entry(1), message_id: "<rec@x>", subject: "Opportunity", kind: "recruiter" as const,
        decided_by: "gpt-4o-mini", label: "7: Recruiters" as const, starred: true,
        quote: "You have been short listed to progress to the next stage.",
      },
    },
  };
  const hit = reusableFor(reuse, "<inv@x>", "5", "Interview Invitation", body);
  check("step 9 reuses an interview whose quote is in the body", hit?.kind === "interview" && hit.classified_by === "gpt-4o-mini");
  check("a different subject is not the same message", reusableFor(reuse, "<inv@x>", "5", "Something else", body) === null);
  check("a quote no longer in the body is not reused", reusableFor(reuse, "<inv@x>", "5", "Interview Invitation", "A different body.") === null);
  check("recruiter answered a different question and is not reused", reusableFor(reuse, "<rec@x>", "6", "Opportunity", body) === null);
  check("an unknown message is not reused", reusableFor(reuse, "<nope@x>", "7", "Interview Invitation", body) === null);

  // A calendar invitation: empty body, the subject is the message.
  const calendar = {
    ...emptyRecord("danny"),
    entries: {
      "mid:<cal@x>": {
        ...entry(1), message_id: "<cal@x>", subject: "Pre-screen with ORBIT - Customer Service Traineeship", kind: "interview" as const,
        decided_by: "gpt-4o-mini", label: "3: Interviews" as const, starred: true,
        quote: "Pre-screen with ORBIT - Customer Service Traineeship",
      },
    },
  };
  check(
    "step 9 reuses a subject quote for an invitation with an empty body",
    reusableFor(calendar, "<cal@x>", "8", "Pre-screen with ORBIT - Customer Service Traineeship", "  \n ")?.kind === "interview",
  );
  check(
    "but not when the body has something to quote",
    reusableFor(calendar, "<cal@x>", "8", "Pre-screen with ORBIT - Customer Service Traineeship", "Please book a time below that suits you for a short call with our team about the role and the next steps. We will confirm by email once you have picked a slot, and you can change it from the same page at any time before the call. Thank you for your interest.") === null,
  );
  check("evidenceText is the body when there is a real one", evidenceText("S", "Please book a time below that suits you for a short call with our team about the role and the next steps. We will confirm by email once you have picked a slot, and you can change it from the same page at any time before the call. Thank you for your interest.") === "Please book a time below that suits you for a short call with our team about the role and the next steps. We will confirm by email once you have picked a slot, and you can change it from the same page at any time before the call. Thank you for your interest.");
  check("and the subject too when the body is a line", evidenceText("Phone Screening", "Booked from the bookings page.").startsWith("Phone Screening"));
  check("and the subject with it when the body is empty", evidenceText("Subject line", "  \n").startsWith("Subject line"));
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log(`\nmail-labels: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
