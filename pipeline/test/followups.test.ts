// Step 9f drafts the follow-ups a person could send, and sends none.
//
// The fixtures are shaped like the Pi's own record on 8 October 2026: a
// policy-sent application that got a named acknowledgement through SEEK's
// relay, an interview confirmed from a person's own address, an assessment
// asked for twice, a labour-hire agency's reminders, SEEK's template-only
// confirmations, a rejection, and a role the person closed.

import { channelOf, buildFollowups, draftChase, draftReply, firstNameOf, followupsMarkdown, senderFromProfile, type FollowupInputs, type Sender } from "../src/followups.js";
import { findTells } from "../src/ai-tells.js";
import type { EmailSignal, MailboxApplication } from "../src/email-signals.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` -- ${extra}`}`);
}

const NOW = new Date("2026-10-08T12:00:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const sender: Sender = { name: "Test Person", phone: "0400 000 000", email: "test@example.test" };

function signal(partial: Partial<EmailSignal> & { id: string; received_at: string; from: string; kind: EmailSignal["kind"] }): EmailSignal {
  return {
    message_id: partial.id,
    subject: `About ${partial.role ?? "a role"}`,
    quote: `Quote ${partial.id}.`,
    job_id: null,
    match: "employer-name",
    company: null,
    proposed_status: null,
    classified_by: "gpt-4o-mini",
    scanned_at: NOW.toISOString(),
    ...partial,
  };
}

const ledger = [
  // Policy-sent, acknowledged by a named person through SEEK's relay 9 days ago, nothing since.
  { company: "Howden Insurance Brokers (Australia)", title: "Junior Software Engineer", job_id: "howden-junior", submitted_at: daysAgo(16) },
  // Interview confirmed from a person's own address yesterday.
  { company: "Coastline Freight", title: "Sales Cadetship", job_id: "coastlinefreight-cadet", submitted_at: daysAgo(7) },
  // Asked twice for a form, through SEEK's relay.
  { company: "E-FRAN AUS Pty Ltd", title: "Luxury Sales Associate", job_id: "efran-sales", submitted_at: daysAgo(9) },
  // A labour-hire agency's reminders, which the person marked handled after the last one.
  { company: "Labourpower Recruitment Services Pty Ltd", title: "Process Workers", job_id: "labourpower-process", submitted_at: daysAgo(8) },
  // Rejected by the employer.
  { company: "Rejecto", title: "Analyst", job_id: "rejecto-analyst", submitted_at: daysAgo(20) },
  // Only SEEK's own confirmation, four weeks ago.
  { company: "Quiet Co", title: "Developer", job_id: "quiet-dev", submitted_at: daysAgo(28) },
  // Too recent to chase, nothing back.
  { company: "Fresh Co", title: "Graduate Engineer", job_id: "fresh-grad", submitted_at: daysAgo(2) },
  // Closed by the person.
  { company: "Hand Co", title: "Junior Analyst", job_id: "hand-junior", submitted_at: daysAgo(20) },
  // Too old to chase, nothing asked.
  { company: "Old Co", title: "Engineer", job_id: "old-eng", submitted_at: daysAgo(70) },
  // An interview invitation two months ago that nothing records an answer to.
  { company: "Earth Co", title: "Graduate Engineer", job_id: "imported:seek:1", submitted_at: daysAgo(62) },
  // Applied twice: one item.
  { company: "Twice Co", title: "Junior Developer", job_id: "twice-a", submitted_at: daysAgo(30) },
  { company: "Twice Co", title: "Junior Developer", job_id: "twice-b", submitted_at: daysAgo(15) },
];

// A SEEK confirmation for a role in no ledger, as the mailbox produces them.
const seen: MailboxApplication[] = [
  { message_id: "m1", received_at: daysAgo(18), role: "Master Data Administrator", company: "Tech & Data People", seek_id: "94802627" },
];

const signals: EmailSignal[] = [
  signal({ id: "s-howden", received_at: daysAgo(9), from: "Riley Example at Howden Insurance Brokers (Australia) via SEEK", kind: "acknowledgement", job_id: "howden-junior", company: "Howden Insurance Brokers (Australia)", role: "Junior Software Engineer", quote: "Our recruitment process is continuing, and the hiring team is currently reviewing applications." }),
  signal({ id: "s-main", received_at: daysAgo(1), from: "Drew Example", kind: "interview", job_id: "coastlinefreight-cadet", company: "Coastline Freight", role: "Sales Cadetship", quote: "Confirming your interview time at 2pm on the 14/10.", proposed_status: "Interviewing" }),
  signal({ id: "s-efran-1", received_at: daysAgo(5), from: "Recruit Australia at E-FRAN AUS Pty Ltd via SEEK", kind: "assessment", job_id: "efran-sales", company: "E-FRAN AUS Pty Ltd", role: "Luxury Sales Associate", quote: "we kindly request that you complete the following form provided at the URL below." }),
  signal({ id: "s-efran-2", received_at: daysAgo(4), from: "Recruit Australia at E-FRAN AUS Pty Ltd via SEEK", kind: "assessment", job_id: "efran-sales", company: "E-FRAN AUS Pty Ltd", role: "Luxury Sales Associate", quote: "To proceed with the screening of your application, we kindly request that you complete the following form provided at the URL below." }),
  signal({ id: "s-lp-1", received_at: daysAgo(6), from: "Labour Power", kind: "interview", job_id: "labourpower-process", company: "Labourpower Recruitment Services Pty Ltd", role: "Process Workers", quote: "please click on link below for a quick online chat with me to progress your application." }),
  signal({ id: "s-lp-2", received_at: daysAgo(2), from: "Labour Power", kind: "assessment", job_id: "labourpower-process", company: "Labourpower Recruitment Services Pty Ltd", role: "Process Workers", quote: "We have noticed you have not started your chat with us yet." }),
  signal({ id: "s-rej", received_at: daysAgo(3), from: "SEEK Applications <noreply@s.seek.com.au>", kind: "rejection", job_id: "rejecto-analyst", company: "Rejecto", role: "Analyst", classified_by: "seek-template", quote: "is unlikely to progress further" }),
  signal({ id: "s-quiet", received_at: daysAgo(28), from: "SEEK Applications <noreply@s.seek.com.au>", kind: "acknowledgement", job_id: "quiet-dev", company: "Quiet Co", role: "Developer", classified_by: "seek-template", quote: "Your application was successfully submitted" }),
  signal({ id: "s-hand", received_at: daysAgo(10), from: "Someone at Hand Co via SEEK", kind: "interview", job_id: "hand-junior", company: "Hand Co", role: "Junior Analyst" }),
  signal({ id: "s-old", received_at: daysAgo(60), from: "Jane Smith", kind: "acknowledgement", job_id: "old-eng", company: "Old Co", role: "Engineer" }),
  signal({ id: "s-earth", received_at: daysAgo(62), from: "Contact Earth at Earth Co via SEEK", kind: "interview", job_id: "imported:seek:1", company: "Earth Co", role: "Graduate Engineer", quote: "We would like to invite you to schedule an interview with our team." }),
  signal({ id: "s-twice", received_at: daysAgo(10), from: "Recruitment Team <recruitment@twice.example>", kind: "acknowledgement", job_id: "twice-b", company: "Twice Co", role: "Junior Developer" }),
  // Matched by employer and role only: the ledger has no entry for it.
  signal({ id: "s-tdp", received_at: daysAgo(8), from: "Sam Recruiter <sam@techdatapeople.example>", kind: "acknowledgement", job_id: null, company: "Tech & Data People", role: "Master Data Administrator" }),
];

const base: FollowupInputs = {
  ledger,
  seen,
  signals,
  statuses: { "hand-junior": { status: "Withdrawn", updated_at: daysAgo(9) } },
  handled: { "s-lp-2": { at: daysAgo(1) } },
  sender,
  now: NOW,
};

console.log("channels");
check("SEEK's own template notices open no channel", channelOf(signals.find((s) => s.id === "s-quiet") as EmailSignal) === null);
const relay = channelOf(signals.find((s) => s.id === "s-howden") as EmailSignal);
check("a relayed employer message is a SEEK thread, with the sender's first name", relay?.type === "seek-message" && relay.first_name === "Riley", JSON.stringify(relay));
const direct = channelOf(signals.find((s) => s.id === "s-main") as EmailSignal);
check("a person's own address is an email channel", direct?.type === "email" && direct.first_name === "Drew", JSON.stringify(direct));
check("a system sender is no channel", channelOf(signal({ id: "x", received_at: NOW.toISOString(), from: "MEGT RMS - No Reply", kind: "acknowledgement" })) === null);
check("a workday mailer is no channel", channelOf(signal({ id: "y", received_at: NOW.toISOString(), from: "Westpac <westpac@myworkday.com>", kind: "acknowledgement" })) === null);
check("a company name is not a first name", firstNameOf("Labour Power") === null && firstNameOf("Recruitment Team") === null && firstNameOf("Calendar Club") === null);
check("a person's name is", firstNameOf("Riley Example") === "Riley" && firstNameOf("Drew Example") === "Drew");
check("a name with a title is not guessed", firstNameOf("Dr Jane Smith PhD") === null);
check("an address is not a name", firstNameOf("sam@techdatapeople.example") === null);

console.log("what is listed");
const file = buildFollowups("tester", base, NOW.toISOString());
const actKeys = file.act.map((i) => i.company);
check("replies that ask for something are listed, newest first", actKeys.join("|") === "Coastline Freight|E-FRAN AUS Pty Ltd|Earth Co", actKeys.join("|"));
const earth = file.act.find((i) => i.company === "Earth Co");
check("an old ask is kept, because only the person knows whether it was answered", earth !== undefined && earth.age_days === 62);
check("but its draft does not confirm a time two months late", /\[SAY WHAT HAPPENED SINCE THEIR MESSAGE, AND WHETHER YOU CAN STILL TAKE THE STEP THEY OFFERED\]/.test(earth?.draft.body ?? ""), earth?.draft.body);
check("a fresh ask is answered as one", file.act.find((i) => i.company === "Coastline Freight")?.age_days === 1);
check("a reply the person marked handled after it arrived is not", !actKeys.includes("Labourpower Recruitment Services Pty Ltd"));
const efran = file.act.find((i) => i.company === "E-FRAN AUS Pty Ltd");
check("both open asks are shown on one item, newest first, verbatim", efran?.signals.length === 2 && efran.signals[0]?.quote.startsWith("To proceed") === true, JSON.stringify(efran?.signals.map((s) => s.quote)));
check("an ask is due today", efran?.due === "2026-10-08" && efran.overdue === true);

const chaseKeys = file.chase.map((i) => `${i.company}:${i.overdue ? "due" : "wait"}:${i.due}`);
check(
  "a named acknowledgement with nothing since is chased when due",
  chaseKeys.includes("Howden Insurance Brokers (Australia):due:2026-10-06"),
  chaseKeys.join(" ; "),
);
check("a role SEEK confirmed that no ledger holds is still chased", chaseKeys.some((k) => k.startsWith("Tech & Data People:")), chaseKeys.join(" ; "));
check("two sends of one role are one item", file.chase.filter((i) => i.company === "Twice Co").length === 1 && file.chase.find((i) => i.company === "Twice Co")?.sends === 2);
check("a system address at the employer still counts as their reply but not as a person", file.chase.find((i) => i.company === "Twice Co")?.channel.first_name === null);
check("due is the later of apply + 14 and their message + 7", file.chase.find((i) => i.company === "Tech & Data People")?.due === "2026-10-07");
check(
  "chase items come most overdue first",
  file.chase[0]?.company === "Twice Co" && file.chase.every((i, n) => n === 0 || (file.chase[n - 1]?.due ?? "") <= i.due),
  file.chase.map((i) => `${i.company}@${i.due}`).join(","),
);

check("a template-only application 14+ days old has nothing to reply to", file.no_channel.some((r) => r.company === "Quiet Co"));
check("a fresh application is too recent, not a gap", !file.no_channel.some((r) => r.company === "Fresh Co") && file.counts.too_recent === 1, String(file.counts.too_recent));
check("a rejected role is left out and counted", !file.chase.some((i) => i.company === "Rejecto") && file.counts.rejected === 1);
check("a role the person closed is left out and counted, whatever the mailbox says", !file.act.some((i) => i.company === "Hand Co") && file.counts.closed_by_person === 1);
check("an old application with nothing asked is stale, not chased", !file.chase.some((i) => i.company === "Old Co") && file.counts.stale === 1);
check("the counts add up", file.counts.act === 3 && file.counts.chase_due + file.counts.chase_waiting === file.chase.length && file.counts.no_channel === file.no_channel.length);

console.log("a handled mark that predates a newer message does not clear it");
const reopened = buildFollowups("tester", { ...base, handled: { "s-lp-1": { at: daysAgo(5) } } }, NOW.toISOString());
const lp = reopened.act.find((i) => i.company === "Labourpower Recruitment Services Pty Ltd");
check("the later reminder is open on its own", lp?.signals.length === 1 && lp.signals[0]?.quote.startsWith("We have noticed") === true, JSON.stringify(lp?.signals));
check("a labour-hire sender gets a placeholder, not a guessed first name", lp?.draft.body.startsWith("Hi [THEIR FIRST NAME],") === true, lp?.draft.body.split("\n")[0]);

console.log("the drafts claim nothing");
const everyDraft = [...file.act, ...file.chase].map((i) => i.draft.body);
check("there are drafts to check", everyDraft.length >= 4);
for (const body of everyDraft) {
  check("no AI tell", findTells(body).length === 0, findTells(body).map((t) => t.matched).join(","));
  check("no block id or system vocabulary", !/block:|on my record|in my record|source of truth/i.test(body));
  check("no claim about experience or skills", !/\b(experience|skills?|built|developed|years|project|degree|graduated|proficient|strong)\b/i.test(body), body);
  check("signed from the Operator Profile", body.endsWith(`Kind regards,\n${sender.name}\n${sender.phone}\n${sender.email}`));
}
const howden = file.chase.find((i) => i.company === "Howden Insurance Brokers (Australia)");
check("the relay's first name opens the chase", howden?.draft.body.startsWith("Hi Riley,") === true, howden?.draft.body.split("\n")[0]);
check("the chase names their message's date and the role", /message of 29 September 2026 about my application for the Junior Software Engineer role at Howden/.test(howden?.draft.body ?? ""), howden?.draft.body);
const main = file.act.find((i) => i.company === "Coastline Freight");
check("an interview reply asks the person to confirm the time", /\[CONFIRM THE TIME THEY OFFERED, OR OFFER TWO TIMES\]/.test(main?.draft.body ?? ""));
check("an assessment reply asks the person to say it is done", /\[SAY THAT THE FORM OR ASSESSMENT IS DONE, OR WHEN IT WILL BE\]/.test(efran?.draft.body ?? ""));
const chaseNoMessage = draftChase({ company: "X Co", title: "Role", first_sent: "2026-09-20", channel: { type: "email", from: "A B", first_name: null, message_at: "" }, signals: [] }, sender);
check("a chase with no message to answer names the application date instead", /applied for the Role role at X Co on 20 September 2026/.test(chaseNoMessage.body));
const reply = draftReply({ company: "X Co", title: "Role", channel: { type: "email", from: "Jo Bloggs", first_name: "Jo", message_at: "" }, signals: [{ received_at: "2026-10-07T00:00:00Z", from: "Jo Bloggs", kind: "other", subject: "", quote: "q" }] }, sender);
check("an unclassified ask leaves the answer to the person", /\[YOUR ANSWER TO WHAT THEY ASKED\]/.test(reply.body) && reply.body.startsWith("Hi Jo,"));

console.log("the document");
const md = followupsMarkdown(file);
check("it says nothing has been sent", md.includes("Nothing here has been sent, and nothing in Seeker sends it"));
check("each section is headed with its count", md.includes("## Replies that ask for something (3)") && md.includes("## Applications to chase (") && md.includes("## Nothing to reply to ("));
check("the employer's words are quoted", md.includes("> Confirming your interview time at 2pm on the 14/10."));
check("a message is dated as Sydney would date it, not in UTC", md.includes("Their message, 7 October 2026, interview, from Drew Example:") && !md.includes(" UTC,"));
check("an old ask says so in its Send cell", /Only if it still applies: their message is 62 days old\./.test(md));
check("the channel is named", md.includes('Reply in the SEEK message thread from "Riley Example at Howden Insurance Brokers (Australia) via SEEK"'));
check("the not-listed counts are printed", /- 1 rejected by the employer\./.test(md) && /- 1 closed by you/.test(md));
check("nothing to reply to lists the role and date", md.includes(`- ${file.no_channel[0]?.first_sent ?? ""}: Quiet Co, Developer`));

console.log("the sender comes from the Operator Profile and nothing else");
const sot = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Sam Example",
  "- Location: Somewhere, NSW",
  "- Phone: 0411 222 333",
  "- Email: sam@example.test",
  "- Resume summary: Something long that must not be used.",
  "",
  "## Achievement Blocks",
  "",
  "- Name: Not This One",
].join("\n");
const from = senderFromProfile(sot);
check("name, phone and email are read from their own lines", from.name === "Sam Example" && from.phone === "0411 222 333" && from.email === "sam@example.test", JSON.stringify(from));
const bold = senderFromProfile("## Operator Profile\n- Name: **Sam Bold** (as on LinkedIn)\n- Phone: **+61 400 000 000**. Supplied 1 Jan.\n- Email: see **sam@bold.test** for mail\n");
check("bold markup and provenance notes are stripped", bold.name === "Sam Bold" && bold.phone === "+61 400 000 000" && bold.email === "sam@bold.test", JSON.stringify(bold));
check("a profile with no Operator Profile yields nobody", senderFromProfile("# nothing").name === "");

console.log("no mailbox record means no list, not an empty one");
const empty = buildFollowups("tester", { ...base, signals: [], seen: [] }, null);
check("with no signals every old application has nothing to reply to", empty.act.length === 0 && empty.chase.length === 0 && empty.no_channel.length > 0);
check("and the markdown says the mailbox was never read", followupsMarkdown(empty).includes("mailbox scan of (never)"));

console.log("a chase offers to stop; a reply to their message does not");
check("the chase carries the opt-out line", chaseNoMessage.body.includes("If you'd rather I didn't write again, just say so."));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
