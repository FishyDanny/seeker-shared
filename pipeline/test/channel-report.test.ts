/**
 * The channel report counts each role once, under the way it was sent, and
 * names a channel or field that sent thirty with nothing back.
 *
 * Added 16 October 2026 (W10 of the rejection diagnosis). It reports only;
 * these check the counting, which is where a report like this goes wrong
 * quietly -- a role counted twice, or an unread reply counted as silence.
 */

import type { EmailSignal } from "../src/email-signals.js";
import {
  channelOf,
  failedQuestions,
  NAME_AT_SENDS,
  namedZeroes,
  renderReport,
  sentRoles,
  tally,
  within,
  type LedgerRow,
} from "../src/channel-report.js";

function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) throw new Error(`FAIL: ${name}${extra ? ` -- ${extra}` : ""}`);
  console.log(`ok - ${name}`);
}

const now = new Date("2026-10-16T09:00:00Z");

function signal(over: Partial<EmailSignal>): EmailSignal {
  return {
    id: Math.random().toString(36).slice(2),
    message_id: "1",
    received_at: "2026-10-10 10:00+11:00",
    from: "SEEK Applications",
    subject: "",
    kind: "acknowledgement",
    quote: "",
    job_id: null,
    match: "seek-tracking-link",
    company: null,
    proposed_status: null,
    classified_by: "seek-template",
    scanned_at: "2026-10-16T08:00:00Z",
    ...over,
  };
}

// Thirty-two autopilot sends to data roles a month ago, none progressed.
const ledger: LedgerRow[] = Array.from({ length: 32 }, (_, i) => ({
  company: `Data Co ${i}`,
  title: "Junior Data Analyst",
  job_id: `data-${i}`,
  board_job_id: String(9000 + i),
  submitted_at: "2026-09-20T01:00:00Z",
  authorised_by: "policy",
}));
ledger.push(
  { company: "Acme Pty Ltd", title: "Graduate Actuarial Analyst", job_id: "acme", submitted_at: "2026-10-12T01:00:00Z", authorised_by: "operator", imported_from: 'sent by hand, recorded with "I sent it" on the hand-over list' },
  { company: "Driver Co", title: "Graduate Accountant", job_id: "driver", board_job_id: "777", submitted_at: "2026-10-01T01:00:00Z", authorised_by: "operator" },
  { company: "Old Co", title: "Software Engineer", job_id: "imported:seek:555", submitted_at: "2026-08-05T00:00:00Z", authorised_by: "operator", imported_from: "seek.com.au/my-activity/applied-jobs" },
  // The same role sent twice: one role, first send's channel.
  { company: "Data Co 0 Pty Ltd", title: "Junior Data Analyst - Sydney", job_id: "data-0-again", submitted_at: "2026-10-02T01:00:00Z", authorised_by: "operator" },
);

const signals: EmailSignal[] = [
  signal({ kind: "interview", job_id: "acme" }),
  signal({ kind: "rejection", job_id: "data-1", screening_feedback: { no_match: ["How many years' experience do you have as a data analyst?"], partial_match: [] } }),
  signal({ kind: "rejection", job_id: "data-2", screening_feedback: { no_match: ["How many years' experience do you have as a data analyst?", "What's your expected annual base salary?"], partial_match: [] } }),
  // A relayed reply with no job id, matched by employer and role.
  signal({ kind: "assessment", company: "Northbeam Solutions", role: "Graduate Data Engineer", job_id: null, match: "employer-name" }),
  signal({ kind: "acknowledgement", job_id: "driver" }),
];
const seen = [
  // Confirms a ledger send by SEEK's number: not a second role.
  { message_id: "2", received_at: "2026-09-20 01:00+00:00", role: "Junior Data Analyst", company: "Data Co 3", seek_id: "9003" },
  // A SEEK application nothing recorded: sent by hand.
  { message_id: "3", received_at: "2026-10-14 01:00+00:00", role: "Junior Finance Analyst", company: "Hand Co", seek_id: "8888" },
];
const overrides = {
  northbeam: { status: "Interviewing", history: [{ status: "Applied", at: "2026-10-09T00:00:00Z" }, { status: "Interviewing", at: "2026-10-14T00:00:00Z" }] },
  // A status on a role the ledger already has: no second role, but its status counts.
  "data-4": { status: "Rejected", history: [{ status: "Rejected", at: "2026-10-01T00:00:00Z" }] },
  untouched: { status: "New Match", history: [] },
};
const roles = new Map([
  ["northbeam", { company: "Northbeam Solutions", job_title: "Graduate Data Engineer" }],
  ["data-4", { company: "Data Co 4", job_title: "Junior Data Analyst" }],
  ["untouched", { company: "Nobody", job_title: "Graduate Analyst" }],
]);

const sent = sentRoles({ ledger, signals, seen, overrides, roles }, now);
const find = (company: string): (typeof sent)[number] | undefined => sent.find((r) => r.company === company);

check("the policy's sends are the autopilot's", channelOf({ company: "a", title: "b", submitted_at: "", authorised_by: "policy" }) === "autopilot");
check("thirty-two data roles, one of them sent twice, count once each", sent.filter((r) => r.channel === "autopilot").length === 32);
check("a repeat send keeps the first send's channel", find("Data Co 0")?.channel === "autopilot");
check("I sent it is the hand-over channel", find("Acme Pty Ltd")?.channel === "hand-over");
check("a driver send the person authorised is its own channel", find("Driver Co")?.channel === "seeker-on-request");
check("an imported record is sent by hand", find("Old Co")?.channel === "by-hand");
check("a SEEK confirmation of a ledger send is not a second role", sent.filter((r) => r.key.startsWith("data co 3|")).length === 1);
check("a SEEK confirmation nobody recorded is sent by hand", find("Hand Co")?.channel === "by-hand");
check("a status that says applied adds the role, by hand", find("Northbeam Solutions")?.channel === "by-hand");
check("a status that says nothing was sent adds nothing", find("Nobody") === undefined);
check("an interview reply is progress", find("Acme Pty Ltd")?.outcome === "progressed");
check("a relayed assessment, or the person's own status, is progress", find("Northbeam Solutions")?.outcome === "progressed");
check("a rejection reply is a rejection", find("Data Co 1")?.outcome === "rejected");
check("a Rejected status is a rejection", find("Data Co 4")?.outcome === "rejected");
check("an acknowledgement alone, after ten days, is silent", find("Driver Co")?.outcome === "silent");
check("inside ten days with no reply is waiting, not silent", find("Hand Co")?.outcome === "waiting");
check("the family is the title's", find("Acme Pty Ltd")?.family === "insurance" && find("Old Co")?.family === "software");

const last30 = within(sent, 30, now);
check("the 30-day window leaves out August", !last30.some((r) => r.company === "Old Co") && last30.length === sent.length - 1);
check("the 7-day window holds the newest", within(sent, 7, now).every((r) => r.sent_on >= "2026-10-09"));
const auto = tally(last30.filter((r) => r.channel === "autopilot"));
check("tally adds up", auto.sent === auto.progressed + auto.rejected + auto.silent + auto.waiting, JSON.stringify(auto));

const named = namedZeroes(last30, "last 30 days");
check(`a channel with ${NAME_AT_SENDS}+ sends and none progressed is named`, named.some((n) => n.startsWith("channel autopilot: 0 progressed in 32")), named.join("; "));
check("a field one hand-sent role progressed in is not, however many the autopilot sent", !named.some((n) => n.startsWith("family data")), named.join("; "));
check("a channel with progress is not", !named.some((n) => n.startsWith("channel hand-over")));
check("but the channel's sends to a field with none are", named.some((n) => n.startsWith("autopilot to data: 0 progressed in 32")), named.join("; "));

const failed = failedQuestions(signals, "2026-09-16");
check("the most failed question comes first, verbatim", failed[0]?.question === "How many years' experience do you have as a data analyst?" && failed[0]?.count === 2);
check("with the family it belongs to", failed.find((q) => /salary/.test(q.question))?.family === "expected salary");

const md = renderReport("tester", sent, signals, "2026-10-16T08:00:00Z", now);
check("the report has all three windows", /## Last 7 days/.test(md) && /## Last 30 days/.test(md) && /## Everything on record/.test(md));
check("and names the channel with nothing back", /channel autopilot: 0 progressed/.test(md));
