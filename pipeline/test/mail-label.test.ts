/**
 * One labelling pass, against a fake mailbox and a fake model.
 *
 * What matters here is what reaches the mailbox: which labels are copied, which
 * messages are starred, and that nothing is written on a dry run, for a
 * message already recorded, or for an answer whose quote is not in the message.
 */

import type { Classification, ClassifyOutcome, LabelKind } from "../src/mail-classify.js";
import { type Classifier, defaultSince, labelMailbox, type MailClient } from "../src/mail-label.js";
import { emptyRecord, LABELS, type LabelName, type ListedEnvelope, type MailLabelsFile } from "../src/mail-labels.js";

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

interface Msg {
  env: ListedEnvelope;
  raw: string;
}

function rawMail(body: string): string {
  return `From: x@y\r\nSubject: s\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;
}

let seq = 100;
function msg(from: string, address: string, subject: string, body: string, date = "2026-10-17T01:00:00Z"): Msg {
  seq += 1;
  return { env: { id: String(seq), from, address, subject, date, messageId: `<m${seq}@test>` }, raw: rawMail(body) };
}

class FakeMailbox implements MailClient {
  writes: string[] = [];
  reads = 0;
  failLabel = false;
  /** Refuse this many label writes, then accept. */
  failTimes = 0;
  constructor(
    readonly messages: Msg[],
    readonly folders: string[] = [...LABELS, "Inbox"],
  ) {}
  async list(): Promise<ListedEnvelope[]> {
    return this.messages.map((m) => m.env);
  }
  async read(uid: string): Promise<string> {
    this.reads += 1;
    return this.messages.find((m) => m.env.id === uid)?.raw ?? "";
  }
  async mailboxes(): Promise<string[]> {
    return this.folders;
  }
  /** Commands, one per call, to see that writes are batched. */
  calls = 0;
  async addLabel(uids: string[], label: LabelName): Promise<void> {
    this.calls += 1;
    if (this.failLabel) throw new Error("IMAP said no");
    if (this.failTimes > 0) {
      this.failTimes -= 1;
      throw new Error("NO [OVERQUOTA] try again later");
    }
    for (const uid of uids) this.writes.push(`label ${uid} ${label}`);
  }
  async star(uids: string[]): Promise<void> {
    this.calls += 1;
    for (const uid of uids) this.writes.push(`star ${uid}`);
  }
}

/** A fake model: an answer, null for an unusable reply, "down" for no reply, "throw" for a crash. */
type FakeAnswer = Classification<LabelKind> | null | "down" | "throw";

function model(answers: Record<string, FakeAnswer>): Classifier & { calls: number } {
  const fn = async (subject: string): Promise<ClassifyOutcome<LabelKind>> => {
    fn.calls += 1;
    const answer = answers[subject] ?? null;
    if (answer === "throw") throw new Error("socket hang up");
    if (answer === "down") return { status: "unavailable", detail: "classification HTTP 503" };
    if (answer === null) return { status: "unusable", detail: "the model gave no usable answer" };
    return { status: "answered", classification: answer };
  };
  fn.calls = 0;
  return fn;
}

const NOW = new Date("2026-10-17T02:00:00Z");
const OPTIONS = { since: "2026-10-15", maxCalls: 60, dryRun: false, now: NOW, retryDelayMs: 0 };

const INVITE_BODY = "Hello Sam, Thank you for your application. You have been short listed to progress to the next stage.";
const INVITE_QUOTE = "You have been short listed to progress to the next stage.";

// --- An alert is labelled by rule, with no model and no star ------------------

{
  const alert = msg("Jora Job Alert", "donotreply@jora.com", "NEXTGEN is hiring for Developer + 12 other similar jobs in Sydney", "jobs");
  const box = new FakeMailbox([alert]);
  const ai = model({});
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check("an alert is copied into 1: Job Alerts", box.writes.join("|") === `label ${alert.env.id} 1: Job Alerts`, box.writes.join("|"));
  check("an alert asks no model and reads no body", ai.calls === 0 && box.reads === 0);
  check("an alert is recorded done, by rule", Object.values(out.record.entries)[0]?.decided_by === "rule:job-alert");
}

// --- An interview is labelled, starred, and counted urgent --------------------

{
  const invite = msg("Blake Example", "bexample@kestrelgroup.com.au", "Interview Invitation with The Kestrel Group", INVITE_BODY);
  const box = new FakeMailbox([invite]);
  const ai = model({ [invite.env.subject]: { kind: "interview", quote: INVITE_QUOTE, classified_by: "gpt-4o-mini" } });
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check(
    "an interview is copied into 3: Interviews and then starred",
    box.writes.join("|") === `label ${invite.env.id} 3: Interviews|star ${invite.env.id}`,
    box.writes.join("|"),
  );
  check("an interview counts as urgent, which starts step 9", out.urgent === 1);
  const entry = Object.values(out.record.entries)[0];
  check("the quote and the model are recorded", entry?.quote === INVITE_QUOTE && entry.decided_by === "gpt-4o-mini" && entry.state === "done");

  // A second run over the same mailbox touches nothing.
  const again = new FakeMailbox([invite]);
  const ai2 = model({ [invite.env.subject]: { kind: "interview", quote: INVITE_QUOTE, classified_by: "gpt-4o-mini" } });
  const second = await labelMailbox(out.record, again, ai2, OPTIONS);
  check("a recorded message is not written to again", again.writes.length === 0);
  check("a recorded message is not sent to the model again", ai2.calls === 0 && second.counts.already_handled === 1);
}

// --- A quote that is not in the message applies nothing -----------------------

{
  const invite = msg("Somebody", "a@b.com", "Catch up?", INVITE_BODY);
  let record: MailLabelsFile = emptyRecord("danny");
  const invented = { kind: "interview" as const, quote: "We would love to interview you on Monday.", classified_by: "m" };
  let box = new FakeMailbox([invite]);
  let out = await labelMailbox(record, box, model({ "Catch up?": invented }), OPTIONS);
  record = out.record;
  const first = Object.values(record.entries)[0];
  check("an invented quote applies no label", box.writes.length === 0);
  check("an invented quote leaves the message pending, one attempt", first?.state === "pending" && first.attempts === 1);
  for (let i = 0; i < 2; i += 1) {
    box = new FakeMailbox([invite]);
    out = await labelMailbox(record, box, model({ "Catch up?": invented }), OPTIONS);
    record = out.record;
  }
  check("after three unusable answers the message is given up", Object.values(record.entries)[0]?.state === "gave-up");
  const ai = model({ "Catch up?": invented });
  box = new FakeMailbox([invite]);
  await labelMailbox(record, box, ai, OPTIONS);
  check("a message given up is not sent to the model again", ai.calls === 0 && box.writes.length === 0);
}

// --- A calendar invitation with an empty body is judged on its subject -----------

{
  const invite = msg("Jess Example", "jess@orbit.com.au", "Pre-screen with ORBIT - Customer Service Traineeship", "");
  const box = new FakeMailbox([invite]);
  const fromSubject = model({ [invite.env.subject]: { kind: "interview", quote: "Pre-screen with ORBIT - Customer Service Traineeship", classified_by: "m" } });
  await labelMailbox(emptyRecord("danny"), box, fromSubject, OPTIONS);
  check("a quote of the subject labels an empty-bodied invitation", box.writes.join("|") === `label ${invite.env.id} 3: Interviews|star ${invite.env.id}`, box.writes.join("|"));

  const invented = new FakeMailbox([invite]);
  const madeUp = model({
    [invite.env.subject]: { kind: "interview", quote: "We would like to invite you to a pre-screen interview for the position.", classified_by: "m" },
  });
  await labelMailbox(emptyRecord("danny"), invented, madeUp, OPTIONS);
  check("an invented sentence about the same invitation is still refused", invented.writes.length === 0);
}

// --- A subject stands in only for an empty body ------------------------------------

{
  const tips = msg("Built In", "support@builtin.com", "Interview tips for graduates", "Five things to do before your next interview. Research the company and its products. Prepare two stories about work you are proud of. Read the job ad again and match your examples to it. Plan your journey and arrive ten minutes early. Write down three questions to ask at the end. Sent to everyone on the Built In mailing list.");
  const box = new FakeMailbox([tips]);
  await labelMailbox(emptyRecord("danny"), box, model({ [tips.env.subject]: { kind: "interview", quote: "Interview tips for graduates", classified_by: "m" } }), OPTIONS);
  check("with a body to quote, the subject is not proof of an interview", box.writes.length === 0);
}

// --- A booking notice of one line is judged on its subject ----------------------------

{
  const booking = msg("Kim Recruiter", "krecruiter@northbeamsolutions.com", "Sam Example - Phone Screening with Northbeam Solutions", "This meeting was scheduled from the bookings page of Kim Recruiter. Use the following link to reschedule or cancel this meeting: Manage meeting");
  const box = new FakeMailbox([booking]);
  await labelMailbox(emptyRecord("danny"), box, model({ [booking.env.subject]: { kind: "interview", quote: "Sam Example - Phone Screening with Northbeam Solutions", classified_by: "m" } }), OPTIONS);
  check("a one-line booking notice is labelled from its subject", box.writes.join("|") === `label ${booking.env.id} 3: Interviews|star ${booking.env.id}`, box.writes.join("|"));
}

// --- Entities in a plain-text body do not defeat a true quote ----------------------

{
  const kpmg = msg("KPMG Australia Hiring Team", "notifications@smartrecruiters.com", "An update on your KPMG application", "&nbsp; Dear Sam,&nbsp; We&rsquo;re pleased to let you know you&rsquo;ve met the criteria for online assessments - well done! You are currently in our candidate pool, and we will continue to consider you if a suitable role becomes available.");
  const box = new FakeMailbox([kpmg]);
  await labelMailbox(emptyRecord("danny"), box, model({ [kpmg.env.subject]: { kind: "acknowledgement", quote: "We’re pleased to let you know you’ve met the criteria for online assessments - well done!", classified_by: "m" } }), OPTIONS);
  check("a quote matches a body that spells its apostrophes as &rsquo;", box.writes.join("|") === `label ${kpmg.env.id} 6: Applied`, box.writes.join("|"));
}

// --- A body with an impossible entity is still judged, and stops nothing -----------

{
  const odd = msg("Recruiter", "r@agency.com.au", "Graduate role", "&#99999999; &#x110000; We would like to invite you to interview for the graduate role next week.", "2026-10-16T01:00:00Z");
  const after = msg("Jora Job Alert", "donotreply@jora.com", "X is hiring for Y + 3 other similar jobs", "x", "2026-10-16T02:00:00Z");
  const box = new FakeMailbox([odd, after]);
  const out = await labelMailbox(emptyRecord("danny"), box, model({ "Graduate role": { kind: "interview", quote: "We would like to invite you to interview for the graduate role next week.", classified_by: "m" } }), OPTIONS);
  check("an entity past U+10FFFF does not throw out of the run", out.error === null);
  check("the message is labelled and so is the one after it", box.writes.includes(`label ${odd.env.id} 3: Interviews`) && box.writes.includes(`label ${after.env.id} 1: Job Alerts`), box.writes.join("|"));
}

// --- A provider that does not answer costs no attempt and stops asking -------------

{
  const one = msg("A", "a@a.com", "First", INVITE_BODY, "2026-10-16T01:00:00Z");
  const two = msg("B", "b@b.com", "Second", INVITE_BODY, "2026-10-16T02:00:00Z");
  const box = new FakeMailbox([one, two]);
  const ai = model({ First: "down", Second: { kind: "interview", quote: INVITE_QUOTE, classified_by: "m" } });
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check("an unanswered call records nothing, so it is not an attempt", Object.keys(out.record.entries).length === 0);
  check("and the rest of the run asks nothing more of a provider that is down", ai.calls === 1 && out.counts.not_reached === 1);
  check("and it is counted as unanswered", out.counts.model_unavailable === 1);

  const crashed = new FakeMailbox([one]);
  const out2 = await labelMailbox(emptyRecord("danny"), crashed, model({ First: "throw" }), OPTIONS);
  check("a classifier that throws is treated as no answer, not as the end of the run", out2.counts.model_unavailable === 1 && Object.keys(out2.record.entries).length === 0);
}

// --- An earlier label survives a later call that fails ------------------------------

{
  const first = msg("Jora Job Alert", "donotreply@jora.com", "X is hiring for Y + 3 other similar jobs", "x", "2026-10-16T01:00:00Z");
  const second = msg("C", "c@c.com", "Later", INVITE_BODY, "2026-10-16T02:00:00Z");
  const box = new FakeMailbox([first, second]);
  const out = await labelMailbox(emptyRecord("danny"), box, model({ Later: "throw" }), OPTIONS);
  check("the label applied before a failed call is recorded", Object.values(out.record.entries).some((e) => e.state === "done" && e.label === "1: Job Alerts"));
}

// --- A message that cannot be read is not an attempt, and the budget is honest ------

{
  const a = msg("A", "a@a.com", "One", INVITE_BODY, "2026-10-16T01:00:00Z");
  const b = msg("B", "b@b.com", "Two", INVITE_BODY, "2026-10-16T02:00:00Z");
  const c = msg("C", "c@c.com", "Three", INVITE_BODY, "2026-10-16T03:00:00Z");
  a.raw = "";
  const box = new FakeMailbox([a, b, c]);
  const ai = model({ Two: { kind: "unrelated", quote: "", classified_by: "m" }, Three: { kind: "unrelated", quote: "", classified_by: "m" } });
  const out = await labelMailbox(emptyRecord("danny"), box, ai, { ...OPTIONS, maxCalls: 2 });
  check("a message that would not read is not recorded", !Object.values(out.record.entries).some((e) => e.subject === "One"));
  check("and is counted unreadable, not given an attempt", out.counts.unreadable === 1);
  check("the next message within the budget is still asked about", Object.values(out.record.entries).some((e) => e.subject === "Two"));
  check("and the one past the budget is left for the next run", out.counts.not_reached === 1 && ai.calls === 1);
}

// --- A dry run writes nothing anywhere -------------------------------------------

{
  const invite = msg("Mark", "m@acme.com.au", "Interview Invitation", INVITE_BODY);
  const alert = msg("Glassdoor Jobs", "noreply@glassdoor.com", "DevOps Engineer at Corto and 8 more jobs in Sydney for you", "x");
  const box = new FakeMailbox([invite, alert]);
  const record = emptyRecord("danny");
  const out = await labelMailbox(record, box, model({ "Interview Invitation": { kind: "interview", quote: INVITE_QUOTE, classified_by: "m" } }), {
    ...OPTIONS,
    dryRun: true,
  });
  check("a dry run copies and stars nothing", box.writes.length === 0);
  check("a dry run records nothing", Object.keys(out.record.entries).length === 0);
  check("a dry run still counts what it would do", out.counts.labelled["3: Interviews"] === 1 && out.counts.labelled["1: Job Alerts"] === 1);
}

// --- The model budget stops the run, and what it did not reach stays new -----------

{
  const a = msg("A", "a@a.com", "First", INVITE_BODY, "2026-10-16T01:00:00Z");
  const b = msg("B", "b@b.com", "Second", INVITE_BODY, "2026-10-16T02:00:00Z");
  const c = msg("C", "c@c.com", "Third", INVITE_BODY, "2026-10-16T03:00:00Z");
  const box = new FakeMailbox([c, b, a]);
  const ai = model({ First: { kind: "unrelated", quote: "", classified_by: "m" } });
  const out = await labelMailbox(emptyRecord("danny"), box, ai, { ...OPTIONS, maxCalls: 1 });
  check("one model call when the budget is one", ai.calls === 1);
  check("the oldest message is the one asked about", Object.values(out.record.entries)[0]?.subject === "First");
  check("the two not reached are not recorded, so the next run meets them as new", Object.keys(out.record.entries).length === 1 && out.counts.not_reached === 2);
  check("unrelated mail is left unlabelled and recorded done", out.counts.left_unlabelled === 1 && box.writes.length === 0);
}

// --- A label folder that does not exist waits, and the decision is kept ---------

{
  const offer = msg("HR", "hr@acme.com.au", "Your new job offer", "We are pleased to offer you the position of Graduate Engineer.");
  const box = new FakeMailbox([offer], LABELS.filter((l) => l !== "5: Offers"));
  const decided = { kind: "offer" as const, quote: "We are pleased to offer you the position of Graduate Engineer.", classified_by: "m" };
  const ai = model({ "Your new job offer": decided });
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  const entry = Object.values(out.record.entries)[0];
  check("an offer with no 5: Offers folder is not written", box.writes.length === 0);
  check("the run names the missing folder", out.counts.missing_labels.join() === "5: Offers");
  check("the decision is kept, pending", entry?.state === "pending" && entry.kind === "offer" && entry.label === "5: Offers");

  // Once the folder exists the next run applies it without asking again.
  const later = new FakeMailbox([offer]);
  const ai2 = model({});
  const next = await labelMailbox(out.record, later, ai2, OPTIONS);
  check("once the folder exists the offer is labelled and starred", later.writes.join("|") === `label ${offer.env.id} 5: Offers|star ${offer.env.id}`);
  check("without asking the model a second time", ai2.calls === 0 && next.urgent === 1);
}

// --- A mailbox that keeps refusing stops the run and keeps every decision --------

{
  const one = msg("A", "a@a.com", "Interview Invitation", INVITE_BODY, "2026-10-16T01:00:00Z");
  const two = msg("Jora Job Alert", "donotreply@jora.com", "X is hiring for Y + 3 other similar jobs", "x", "2026-10-16T02:00:00Z");
  const box = new FakeMailbox([one, two]);
  box.failLabel = true;
  const out = await labelMailbox(emptyRecord("danny"), box, model({ "Interview Invitation": { kind: "interview", quote: INVITE_QUOTE, classified_by: "m" } }), OPTIONS);
  check("a failed write is reported", out.error !== null && /IMAP said no/.test(out.error));
  const entries = Object.values(out.record.entries);
  check(
    "every decision waits, pending, for a mailbox that refuses",
    entries.length === 2 && entries.every((e) => e.state === "pending") && entries.some((e) => e.kind === "interview"),
  );
  check("nothing was written", box.writes.length === 0);
  check("and the refused batch was tried three times, not forever", box.calls === 3, String(box.calls));
}

// --- A write refused once is tried again, and lands ---------------------------------

{
  const alerts = [1, 2, 3].map((n) =>
    msg("Jora Job Alert", "donotreply@jora.com", `X${n} is hiring for Y + 3 other similar jobs`, "x", `2026-10-16T0${n}:00:00Z`),
  );
  const box = new FakeMailbox(alerts);
  box.failTimes = 1;
  const out = await labelMailbox(emptyRecord("danny"), box, model({}), OPTIONS);
  check("one refused write does not stop the run", out.error === null && box.writes.length === 3, `${out.error} / ${box.writes.length}`);
  check("three alerts are one command, retried once: two logins, not three or six", box.calls === 2, String(box.calls));
  check("and every message is recorded done", Object.values(out.record.entries).every((e) => e.state === "done"));
}

// --- SEEK's rejection notice is read as a template -------------------------------

{
  const notice = msg(
    "SEEK Applications",
    "noreply@s.seek.com.au",
    "Application update for Junior Data Analyst at RDA Research",
    "Thanks for applying. Unfortunately, your application for Junior Data Analyst is unlikely to progress further.",
  );
  const box = new FakeMailbox([notice]);
  const ai = model({});
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check("SEEK's rejection notice is labelled 4: Rejections", box.writes.join("|") === `label ${notice.env.id} 4: Rejections`, box.writes.join("|"));
  check("without a model call", ai.calls === 0 && Object.values(out.record.entries)[0]?.decided_by === "seek-template");
}

// --- With no model, the rules still run and the rest waits -----------------------

{
  const alert = msg("Jora Job Alert", "donotreply@jora.com", "X is hiring for Y + 3 other similar jobs", "x");
  const person = msg("Somebody", "s@acme.com", "Quick question", "Are you free to talk on Monday about the role?");
  const box = new FakeMailbox([alert, person]);
  const out = await labelMailbox(emptyRecord("danny"), box, null, OPTIONS);
  check("with no model the alert is still labelled", box.writes.join("|") === `label ${alert.env.id} 1: Job Alerts`);
  check("with no model the rest is left for later and not recorded", out.counts.no_model === 1 && Object.keys(out.record.entries).length === 1);
}

// --- A recruiter is starred but does not start step 9 -------------------------------

{
  const approach = msg("Award Global via SEEK", "noreply@seek.com.au", "Sam, Award Global has approached you with a job opportunity", "Award Global has approached you about a Graduate Analyst role.");
  const box = new FakeMailbox([approach]);
  const out = await labelMailbox(
    emptyRecord("danny"),
    box,
    model({ [approach.env.subject]: { kind: "recruiter", quote: "Award Global has approached you about a Graduate Analyst role.", classified_by: "m" } }),
    OPTIONS,
  );
  check("a recruiter is labelled 7: Recruiters and starred", box.writes.join("|") === `label ${approach.env.id} 7: Recruiters|star ${approach.env.id}`);
  check("a recruiter is not urgent for step 9", out.urgent === 0);
}

// --- A pending message older than the window is still reached -------------------

{
  const now = new Date("2026-10-18T00:00:00Z");
  const pending = (receivedAt: string, state: "pending" | "done") => ({
    uid: "1", message_id: null, received_at: receivedAt, from: "x", subject: "s", kind: null, decided_by: null,
    label: null, starred: false, quote: null, decided_at: receivedAt, attempts: 1, state,
  });
  check("with nothing pending the window is the last two days", defaultSince(emptyRecord("danny"), now) === "2026-10-15");
  check(
    "a pending message from 14 October pulls the window back to reach it",
    defaultSince({ ...emptyRecord("danny"), entries: { a: pending("2026-10-14T21:23:34Z", "pending") } }, now) === "2026-10-13",
  );
  check(
    "a done message does not",
    defaultSince({ ...emptyRecord("danny"), entries: { a: pending("2026-10-14T21:23:34Z", "done") } }, now) === "2026-10-15",
  );
  check(
    "nor does a pending one older than a fortnight",
    defaultSince({ ...emptyRecord("danny"), entries: { a: pending("2026-09-20T00:00:00Z", "pending") } }, now) === "2026-10-15",
  );
}

// --- A routine kind may be proved by its subject; a stray bracket is no obstacle ---

{
  const views = msg("LinkedIn", "messages-noreply@linkedin.com", "22 people viewed your profile", "Your profile is looking great. Your work and accomplishments are being recognized. 22 profile views. This email was intended for Sam Example (Software Engineer | Full-stack & Data | Python, React, TypeScript). Learn why we included this.", "2026-10-16T01:00:00Z");
  const sale = msg("Dana Example", "dana@interviewing.io", "Last day of the Labor Day Sale", "Hey there, Today is the last day of our Labor Day ( sale on dedicated coaching packages! It runs til 11:59 pm PT tonight. If you have interviews coming up, this is the best way to get ready for them with a coach who has done this.", "2026-10-16T02:00:00Z");
  const box = new FakeMailbox([views, sale]);
  await labelMailbox(emptyRecord("danny"), box, model({
    [views.env.subject]: { kind: "social", quote: "22 people viewed your profile", classified_by: "m" },
    [sale.env.subject]: { kind: "newsletter", quote: "Today is the last day of our Labor Day sale on dedicated coaching packages!", classified_by: "m" },
  }), OPTIONS);
  check("a social notice may quote its subject over a long body", box.writes.includes(`label ${views.env.id} 12: Social`), box.writes.join("|"));
  check("a quote matches across a bracket a removed link left behind", box.writes.includes(`label ${sale.env.id} 11: Newsletters`), box.writes.join("|"));
}

// --- Mail left unlabelled by the first label set is decided once more -------------

{
  const northside = msg("Lee Example", "lee@northside.com.au", "Re: Thanks for today!", "Thanks mate I managed to find the key. Can you complete Monday morning?");
  const labelled = msg("Jora Job Alert", "donotreply@jora.com", "X is hiring for Y + 3 other similar jobs", "x");
  const old = {
    uid: northside.env.id, message_id: northside.env.messageId, received_at: northside.env.date, from: "Lee Example", subject: northside.env.subject,
    kind: "unrelated" as const, decided_by: "m", label: null, starred: false, quote: null, decided_at: "2026-10-17T00:00:00Z", attempts: 1, state: "done" as const,
  };
  const removedByPerson = {
    ...old, uid: labelled.env.id, message_id: labelled.env.messageId, subject: labelled.env.subject, kind: "job-alert" as const,
    decided_by: "rule:job-alert", label: "1: Job Alerts" as const,
  };
  const record = { ...emptyRecord("danny"), entries: { [`mid:${northside.env.messageId}`]: old, [`mid:${labelled.env.messageId}`]: removedByPerson } };
  const box = new FakeMailbox([northside, labelled]);
  const ai = model({ "Re: Thanks for today!": { kind: "correspondence", quote: "Can you complete Monday morning?", classified_by: "m" } });
  const out = await labelMailbox(record, box, ai, OPTIONS);
  check("an unlabelled message from the old set is decided again and becomes a starred Reply", box.writes.join("|") === `label ${northside.env.id} 8: Replies|star ${northside.env.id}`, box.writes.join("|"));
  check("a message that already had a label is not touched, even under the new set", out.counts.already_handled === 1);
  const again = new FakeMailbox([northside, labelled]);
  await labelMailbox(out.record, again, model({}), OPTIONS);
  check("and once decided under the new set it is not decided a third time", again.writes.length === 0);
}

// --- A quote the model tidied is asked for once more, naming the failure --------
//
// Brightside Sales Company, 19 October 2026: a shortlist and a phone call within days,
// given up after three runs because the model quoted "consultants" where the
// email says "consulatnts".

const SALES_BODY =
  "Hi Sam,\n\nWe've had a masive respone for this opportunity, but your background stood out, and we're thrilled to let you know " +
  "you've made our shortlist here at BrightsideSalesCompany.\n\nWhats next?&gt; One of our consulatnts will be giving you a call over the " +
  "next couple days. We want to get to know the person behind the resumeand see if you're the perfect fit for the role.";

{
  const sales = msg("recruitment@brightsidesalescompany.com.au", "recruitment@brightsidesalescompany.com.au", "Job Application! - Brightside Sales Company", SALES_BODY);
  const handedBack: Array<string | undefined> = [];
  const ai: Classifier = async (_subject, _from, _body, previous) => {
    handedBack.push(previous?.quote);
    const quote =
      previous === undefined
        ? "One of our consultants will be giving you a call over the next couple days."
        : "One of our consulatnts will be giving you a call over the next couple days.";
    return { status: "answered", classification: { kind: "interview", quote, classified_by: "m" } };
  };
  const box = new FakeMailbox([sales]);
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check(
    "a quote that is not in the message is asked for again, with the failed quote handed back",
    handedBack.length === 2 && handedBack[0] === undefined && handedBack[1]?.includes("consultants") === true,
    JSON.stringify(handedBack),
  );
  check(
    "and the second answer, copied as written, labels and stars it",
    box.writes.join("|") === `label ${sales.env.id} 3: Interviews|star ${sales.env.id}`,
    box.writes.join("|"),
  );
  check("which is one attempt", Object.values(out.record.entries)[0]?.attempts === 1);
  check("and urgent, so step 9 is owed", out.urgent === 1);
}

// --- An interview that still cannot be checked is recorded as one, never applied ---

{
  const sales = msg("x", "recruitment@brightsidesalescompany.com.au", "Job Application! - Brightside Sales Company", SALES_BODY);
  let calls = 0;
  const ai: Classifier = async () => {
    calls += 1;
    return { status: "answered", classification: { kind: "interview", quote: "One of our consultants will call you soon.", classified_by: "m" } };
  };
  const box = new FakeMailbox([sales]);
  const first = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  const entry = Object.values(first.record.entries)[0];
  check("an interview whose quote never holds applies nothing", box.writes.length === 0, box.writes.join("|"));
  check("it is recorded pending, with what the model read it as", entry?.state === "pending" && entry.claimed_kind === "interview", JSON.stringify(entry));
  check("the note carries the failed quote, so the next one can be diagnosed", entry?.note?.includes("One of our consultants will call you soon.") === true, entry?.note);
  check("two calls for the one attempt", calls === 2 && entry?.attempts === 1, `${calls} calls`);
  let record = first.record;
  for (let i = 0; i < 2; i += 1) record = (await labelMailbox(record, box, ai, OPTIONS)).record;
  const last = Object.values(record.entries)[0];
  check(
    "given up after three attempts, and still saying it was read as an interview",
    last?.state === "gave-up" && last.claimed_kind === "interview" && box.writes.length === 0,
    JSON.stringify(last),
  );
}

{
  const invite = msg("A", "a@acme.com.au", "Interview time", "Could you come in on Monday at 10am?");
  let calls = 0;
  const ai: Classifier = async () => {
    calls += 1;
    return { status: "answered", classification: { kind: "interview", quote: "Could you come in Monday?", classified_by: "m" } };
  };
  await labelMailbox(emptyRecord("danny"), new FakeMailbox([invite]), ai, { ...OPTIONS, maxCalls: 1 });
  check("the second ask is a model call and stays inside the run's budget", calls === 1, `${calls} calls`);
}

{
  const screen = msg("Kim", "j@northbeamsolutions.com", "Phone screen", INVITE_BODY);
  const ai = model({ "Phone screen": { kind: "interview", quote: INVITE_QUOTE, classified_by: "m" } });
  await labelMailbox(emptyRecord("danny"), new FakeMailbox([screen]), ai, OPTIONS);
  check("an answer whose quote is in the message is asked once", ai.calls === 1, `${ai.calls} calls`);
}

// --- LinkedIn's rejection template is read without a model -----------------------
//
// "Your application to Full Stack Engineer at Ridgeway Talent": the plain part says
// only "Your update from Ridgeway Talent"; the HTML part holds the sentence; the
// template name is in every link (live mailbox, 9 October 2026).

function linkedInRaw(company: string, template: string): string {
  return [
    "From: LinkedIn <jobs-noreply@linkedin.com>",
    `Subject: Your application to Full Stack Engineer at ${company}`,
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
    `<html><body><p>Your update from ${company}</p><p>Thank you for your interest in the Full Stack Engineer position at ${company} ` +
      `in Sydney. Unfortunately, we will not be moving forward with your application, but we appreciate your time and interest in ` +
      `${company}.</p><a href="https://www.linkedin.com/comm/x?trk=eml-email_${template}-help">Help</a></body></html>`,
    "--b1--",
    "",
  ].join("\r\n");
}

{
  const rejected: Msg = {
    env: { id: "900", from: "LinkedIn", address: "jobs-noreply@linkedin.com", subject: "Your application to Full Stack Engineer at Ridgeway Talent", date: "2026-10-17T01:00:00Z", messageId: "<li900@test>" },
    raw: linkedInRaw("Ridgeway Talent", "jobs_application_rejected_01"),
  };
  const viewed: Msg = {
    env: { ...rejected.env, id: "901", subject: "Your application to Data Engineer at Viable Solutions", messageId: "<li901@test>" },
    raw: linkedInRaw("Viable Solutions", "jobs_application_viewed_01"),
  };
  const sent = msg("LinkedIn", "jobs-noreply@linkedin.com", "Sam, your application was sent to Hays", "Your application was sent to Hays");
  const ai = model({ [viewed.env.subject]: { kind: "other", quote: "Your update from Viable Solutions", classified_by: "m" } });
  const box = new FakeMailbox([rejected, viewed, sent]);
  const out = await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  const entry = out.record.entries["mid:<li900@test>"];
  check("LinkedIn's rejection template is a Rejection", box.writes.includes("label 900 4: Rejections"), box.writes.join("|"));
  check(
    "decided by the template, quoting LinkedIn's own sentence",
    entry?.decided_by === "linkedin-template" &&
      entry.quote === "Unfortunately, we will not be moving forward with your application, but we appreciate your time and interest in Ridgeway Talent.",
    JSON.stringify(entry),
  );
  check("the same subject without the template name goes to the model", ai.calls === 1 && box.writes.includes("label 901 9: Updates"), box.writes.join("|"));
  check("LinkedIn's Easy Apply confirmation is Applied, without a model", box.writes.includes(`label ${sent.env.id} 6: Applied`), box.writes.join("|"));
}

// --- A digest from a sender no rule lists is a Job Alert when the model says so ---

{
  const builtin = msg("Built In", "support@builtin.com", "New Software Engineering Job Matches", "Find top Jobs at Built In. Software Engineer at Canva. Data Engineer at Atlassian. Graduate Developer at Xero. View all of your matches on Built In.");
  const ai = model({ [builtin.env.subject]: { kind: "job-alert", quote: "New Software Engineering Job Matches", classified_by: "m" } });
  const box = new FakeMailbox([builtin]);
  await labelMailbox(emptyRecord("danny"), box, ai, OPTIONS);
  check("a digest the model finds is a Job Alert, proved by its subject, not starred", box.writes.join("|") === `label ${builtin.env.id} 1: Job Alerts`, box.writes.join("|"));
}

console.log(`\nmail-label: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
