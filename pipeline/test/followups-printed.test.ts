// The one follow-up to an address the employer printed (9 November 2026, W18).
//
// Due 7 to 14 days after the send, only to an address of source `ad` or
// `correspondence`, at most once per application, and none once a reply, a
// rejection, an outcome or an opt-out is on record. In-field roles first.
// Every draft says nothing about the person's experience and carries the
// opt-out line.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildFollowups,
  OPT_OUT_LINE,
  PRINTED_DUE_DAYS,
  PRINTED_UNTIL_DAYS,
  type FollowupInputs,
  type PrintedAddress,
  type Sender,
} from "../src/followups.js";
import { parseOutreachRecord, readOutreachRecord, emptyOutreachRecord, type OutreachRecord } from "../src/outreach-record.js";
import { findTells } from "../src/ai-tells.js";
import type { EmailSignal } from "../src/email-signals.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` -- ${extra}`}`);
}

const NOW = new Date("2026-11-09T02:00:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const sender: Sender = { name: "Test Person", phone: "0400 000 000", email: "test@example.test" };

function signal(partial: Partial<EmailSignal> & { id: string; kind: EmailSignal["kind"] }): EmailSignal {
  return {
    message_id: partial.id,
    received_at: daysAgo(3),
    from: "SEEK Applications <noreply@s.seek.com.au>",
    subject: "About a role",
    quote: "Quote.",
    job_id: null,
    match: "seek-tracking-link",
    company: null,
    proposed_status: null,
    classified_by: "seek-template",
    scanned_at: NOW.toISOString(),
    ...partial,
  };
}

const jane: PrintedAddress = { email: "Jane.Smith@acme.com.au", name: "Jane Smith", source: "ad" };

function inputs(over: Partial<FollowupInputs> & { sentDaysAgo?: number } = {}): FollowupInputs {
  const sent = over.sentDaysAgo ?? 8;
  return {
    ledger: [{ company: "Acme Pty Ltd", title: "Graduate Software Engineer", job_id: "acme-grad", submitted_at: daysAgo(sent) }],
    seen: [],
    signals: [],
    statuses: {},
    handled: {},
    sender,
    now: NOW,
    printed: { "acme-grad": [jane] },
    outreach: emptyOutreachRecord(),
    ...over,
  };
}

console.log("the window: due on day 7, offered to day 14, gone after");
{
  const day6 = buildFollowups("t", inputs({ sentDaysAgo: 6 }), NOW.toISOString());
  check("day 6: listed as not yet due", day6.printed.length === 1 && day6.printed[0]?.overdue === false, JSON.stringify(day6.printed));
  check("day 6: counted as waiting", day6.counts.printed_waiting === 1 && day6.counts.printed_due === 0);
  const day7 = buildFollowups("t", inputs({ sentDaysAgo: 7 }), NOW.toISOString());
  check("day 7: due", day7.printed[0]?.overdue === true && day7.counts.printed_due === 1);
  const day14 = buildFollowups("t", inputs({ sentDaysAgo: 14 }), NOW.toISOString());
  check("day 14: still offered", day14.printed[0]?.overdue === true);
  const day16 = buildFollowups("t", inputs({ sentDaysAgo: 16 }), NOW.toISOString());
  check("day 16: the window has closed", day16.printed.length === 0 && day16.counts.printed_window_passed === 1, JSON.stringify(day16.counts));
  const item = day7.printed[0];
  check("due and until are 7 and 14 days after the send", item !== undefined && item.due === daysAgo(0).slice(0, 10) && PRINTED_DUE_DAYS === 7 && PRINTED_UNTIL_DAYS === 14, JSON.stringify(item));
  check("a role with a printed address is not also listed as having nothing to reply to", day7.no_channel.length === 0 && day16.no_channel.length === 1);
}

console.log("only an address the employer printed or wrote from");
{
  const pattern = buildFollowups(
    "t",
    inputs({ printed: { "acme-grad": [{ email: "jane.smith@acme.com.au", name: "Jane Smith", source: "pattern" as unknown as "ad" }] } }),
    NOW.toISOString(),
  );
  check("a constructed (pattern) address gets no follow-up, whatever the caller passed", pattern.printed.length === 0, JSON.stringify(pattern.printed));
  const provider = buildFollowups(
    "t",
    inputs({ printed: { "acme-grad": [{ email: "jane@acme.com.au", name: null, source: "provider" as unknown as "ad" }] } }),
    NOW.toISOString(),
  );
  check("a provider-supplied address gets no follow-up", provider.printed.length === 0);
  const none = buildFollowups("t", inputs({ printed: {} }), NOW.toISOString());
  check("no contacts report, no follow-up", none.printed.length === 0);
  const wrote = buildFollowups(
    "t",
    inputs({ printed: { "acme-grad": [{ email: "talent@acme.com.au", name: null, source: "correspondence" }] } }),
    NOW.toISOString(),
  );
  check("an address that wrote to the person is a channel", wrote.printed[0]?.address_source === "correspondence");
}

console.log("once, and never after a reply, a rejection or an opt-out");
{
  const once: OutreachRecord = {
    version: 1,
    approaches: [{ kind: "follow-up", job_id: "acme-grad", employer_key: "acme", to: "jane.smith@acme.com.au", person: "Jane Smith", address_source: "ad", sent_on: daysAgo(1).slice(0, 10), recorded_at: daysAgo(1) }],
    opt_outs: [],
  };
  const sentOnce = buildFollowups("t", inputs({ outreach: once }), NOW.toISOString());
  check("a follow-up already recorded as sent is not drafted again", sentOnce.printed.length === 0 && sentOnce.counts.printed_already_sent === 1);

  const reply = buildFollowups("t", inputs({ signals: [signal({ id: "a", kind: "interview", job_id: "acme-grad", company: "Acme Pty Ltd", role: "Graduate Software Engineer" })] }), NOW.toISOString());
  check("a reply on record ends it", reply.printed.length === 0);
  const rejection = buildFollowups("t", inputs({ signals: [signal({ id: "r", kind: "rejection", job_id: "acme-grad", company: "Acme Pty Ltd", role: "Graduate Software Engineer" })] }), NOW.toISOString());
  check("a rejection ends it", rejection.printed.length === 0 && rejection.counts.rejected === 1);
  const ack = buildFollowups("t", inputs({ signals: [signal({ id: "k", kind: "acknowledgement", job_id: "acme-grad", company: "Acme Pty Ltd", role: "Graduate Software Engineer" })] }), NOW.toISOString());
  check("SEEK's own acknowledgement is not a reply", ack.printed.length === 1);
  const interviewing = buildFollowups("t", inputs({ statuses: { "acme-grad": { status: "Interviewing", updated_at: daysAgo(1) } } }), NOW.toISOString());
  check("a status saying they answered ends it", interviewing.printed.length === 0 && interviewing.counts.printed_replied === 1);

  const stopAddress: OutreachRecord = { version: 1, approaches: [], opt_outs: [{ address: "jane.smith@acme.com.au", job_id: "other-role", employer_key: "acme", recorded_on: "2026-11-01", recorded_at: daysAgo(8) }] };
  const optedOut = buildFollowups("t", inputs({ outreach: stopAddress }), NOW.toISOString());
  check("an opt-out for the address ends it, whichever role it was recorded on", optedOut.printed.length === 0 && optedOut.counts.printed_opted_out === 1);
  const stopPerson: OutreachRecord = { version: 1, approaches: [], opt_outs: [{ address: "person:acme:jane smith", job_id: "x", employer_key: "acme", recorded_on: "2026-11-01", recorded_at: daysAgo(8) }] };
  check("an opt-out recorded for the person by name ends it too", buildFollowups("t", inputs({ outreach: stopPerson }), NOW.toISOString()).printed.length === 0);
}

console.log("the record of approaches binds a chase as well");
{
  const wroteBack = signal({
    id: "w",
    kind: "acknowledgement",
    job_id: "acme-grad",
    company: "Acme Pty Ltd",
    role: "Graduate Software Engineer",
    from: "Jane Smith <jane.smith@acme.com.au>",
    classified_by: "gpt-4o-mini",
    received_at: daysAgo(9),
  });
  const base = { sentDaysAgo: 20, signals: [wroteBack], printed: {} };
  const open = buildFollowups("t", inputs(base), NOW.toISOString());
  check("a person who wrote back and went quiet gets a chase", open.chase.length === 1, JSON.stringify(open.counts));
  const stop: OutreachRecord = { version: 1, approaches: [], opt_outs: [{ address: "jane.smith@acme.com.au", job_id: "other", employer_key: "acme", recorded_on: "2026-11-01", recorded_at: daysAgo(8) }] };
  const stopped = buildFollowups("t", inputs({ ...base, outreach: stop }), NOW.toISOString());
  check("an opt-out for their address stops the chase", stopped.chase.length === 0 && stopped.counts.chase_opted_out === 1, JSON.stringify(stopped.counts));
  const sent: OutreachRecord = { version: 1, approaches: [{ kind: "follow-up", job_id: "acme-grad", employer_key: "acme", to: "jane.smith@acme.com.au", person: null, address_source: "correspondence", sent_on: "2026-11-05", recorded_at: daysAgo(4) }], opt_outs: [] };
  const once = buildFollowups("t", inputs({ ...base, outreach: sent }), NOW.toISOString());
  check("a follow-up recorded as sent is the one follow-up", once.chase.length === 0 && once.counts.chase_already_sent === 1);
}

console.log("a note recorded as sent moves the window");
{
  const note: OutreachRecord = {
    version: 1,
    approaches: [{ kind: "recruiter-note", job_id: "acme-grad", employer_key: "acme", to: "jane.smith@acme.com.au", person: "Jane Smith", address_source: "ad", sent_on: daysAgo(3).slice(0, 10), recorded_at: daysAgo(3) }],
    opt_outs: [],
  };
  const moved = buildFollowups("t", inputs({ sentDaysAgo: 8, outreach: note }), NOW.toISOString());
  check("the follow-up waits a week on the note", moved.printed[0]?.overdue === false && moved.printed[0]?.due === daysAgo(-4).slice(0, 10), JSON.stringify(moved.printed[0]));
}

console.log("in-field roles first");
{
  const both = buildFollowups(
    "t",
    inputs({
      ledger: [
        { company: "Shop Co", title: "Retail Sales Assistant", job_id: "shop", submitted_at: daysAgo(10) },
        { company: "Acme Pty Ltd", title: "Graduate Software Engineer", job_id: "acme-grad", submitted_at: daysAgo(8) },
      ],
      printed: { shop: [{ email: "hr@shop.com.au", name: null, source: "ad" }], "acme-grad": [jane] },
    }),
    NOW.toISOString(),
  );
  check("the software role is listed before the retail one", both.printed[0]?.job_id === "acme-grad" && both.printed[0]?.in_field === true && both.printed[1]?.in_field === false, JSON.stringify(both.printed.map((p) => [p.job_id, p.family])));
}

console.log("the draft says nothing about his experience");
{
  const item = buildFollowups("t", inputs({ sentDaysAgo: 9 }), NOW.toISOString()).printed[0];
  const body = item?.draft.body ?? "";
  check("it greets the person the ad named", body.startsWith("Hi Jane,"));
  check("it names the role and the day", body.includes("Graduate Software Engineer role at Acme Pty Ltd on 31 October 2026"), body);
  check("it carries the opt-out line", body.includes(OPT_OUT_LINE));
  check("it is signed with the Operator Profile's name, phone and email only", body.endsWith("Kind regards,\nTest Person\n0400 000 000\ntest@example.test"));
  check("nothing on the AI-tells list", findTells(body).length === 0, JSON.stringify(findTells(body)));
  check("the address is lower case", item?.to === "jane.smith@acme.com.au");
}

console.log("the record of approaches reads strictly");
{
  const root = await mkdtemp(join(tmpdir(), "outreach-record-"));
  const empty = await readOutreachRecord(root);
  check("a missing record is an empty one", empty.approaches.length === 0 && empty.opt_outs.length === 0);
  await writeFile(join(root, "outreach.json"), "{ not json");
  let threw = false;
  try {
    await readOutreachRecord(root);
  } catch {
    threw = true;
  }
  check("a record that will not parse throws, never reads as empty", threw);
  let shapeThrew = false;
  try {
    parseOutreachRecord(JSON.stringify({ approaches: [{ kind: "cold-email" }], opt_outs: [] }));
  } catch {
    shapeThrew = true;
  }
  check("an approach of an unknown kind is refused", shapeThrew);
}

console.log(failures === 0 ? "\nall passed" : `\n${String(failures)} failed`);
if (failures > 0) process.exit(1);
