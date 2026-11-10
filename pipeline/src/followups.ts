// Step 9f -- the follow-ups a person could send, drafted and never sent.
//
//   npm run followups -- --profile danny            # write sync/<slug>/followups.json and followups.md
//   npm run followups -- --profile danny --print    # print the markdown, write nothing
//   npm run followups -- --profile danny --report   # also write sync/<slug>/reports/<today>-followups.md
//
// ## What was missing, given the parts that already existed
//
// The dashboard's To do page lists the replies that ask for something, and the
// role pages carry a "follow up" reminder a week after a status is set to
// Applied. Two things left follow-ups out of the flow for most applications:
//
//   - A policy-authorised send never sets a status. The ledger records it and
//     the role stays New Match, so the reminder never fires for the 128 roles
//     the autopilot sent by 8 October 2026.
//   - `server/src/outreach.ts` drafts a follow-up only to a discovered email
//     address, and a SEEK application has none. But most of the replies that
//     matter arrive from a named person, in the SEEK message thread or from
//     their own address, and that message is the channel.
//
// On 8 October 2026 the Pi's mailbox held seven interview and five assessment
// replies, several asking for something still undone (a chat to start, a form
// to fill, a video to record, an interview on the 12th), and the follow-ups
// Danny asked for on 4 October had to be written by hand from the same files.
// This reads those files every night and writes the list.
//
// ## Every sentence is scaffolding or a quotation
//
// A follow-up is prose about a real person, so CLAUDE.md's guardrails bind it
// as they bind a letter. It obeys them by construction, the way outreach.ts
// does: the draft says which role, which message is being answered, that the
// person is still interested, and who they are (the Operator Profile's own
// Name, Phone and Email lines). It says nothing about their experience, cites
// no block, and leaves everything only they know in [BRACKETS]. The
// employer's words are quoted verbatim from the signal, never paraphrased.
//
// ## Nothing is sent, and nothing here decides anything
//
// Writes `sync/<slug>/followups.json` and `followups.md`, and with `--report` a
// dated copy under `reports/`. No status, no ledger entry, no mail. A role
// leaves the list when the person records something for it (a status, a
// "handled" mark on the To do page), when a rejection arrives, or when the
// application is too old to chase. Silence is never an outcome here: a SEEK
// quick-apply nobody has answered is listed as having nothing to reply to,
// which is a fact about the channel and not about the application.
//
// ## One follow-up to an address the employer printed (9 November 2026, W18)
//
// A role nobody has answered may still have a person to write to: the ad
// printed an address, or somebody wrote from one into the correspondence log.
// Such a role gets one follow-up, due 7 to 14 days after the send (careers
// services and employer surveys agree on that window), and listed in
// `printed`. Only an address of source `ad` or `correspondence` in the role's
// contacts report, never one constructed from a naming convention or supplied
// by a provider, and never one the person rejected. None once a reply, a
// rejection, an outcome status or an opt-out is on record, and none once the
// person said they sent one (`outreach.json`, which the server writes). In-field
// roles (software, data, finance, insurance) first. The draft carries the same
// sentences as a chase plus "If you'd rather I didn't write again, just say so."

import { readFile, readdir, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { parseOperatorProfile } from "./apply/answers.js";
import { companyKey, titleKey } from "./apply/ledger.js";
import type { EmailSignal, EmailSignalsFile, MailboxApplication } from "./email-signals.js";
import { loadEnv } from "./env.js";
import { mailAccountFor } from "./mail-account.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { personOptOutKey, readOutreachRecord, type OutreachRecord } from "./outreach-record.js";
import { classifyRole } from "./role-families.js";

/** Days after applying before an unanswered application is worth chasing. */
export const CHASE_AFTER_DAYS = 14;
/** Days after an employer's own message before chasing them again. */
export const REPLY_WAIT_DAYS = 7;
/**
 * Applications older than this are not chased: the role has moved on. An ask
 * older than this is still listed, because only the person knows whether it
 * was answered, but its draft says so rather than confirming a time.
 */
export const STALE_AFTER_DAYS = 45;
/** The window for the one follow-up to a printed address: due on day 7 after the send, gone after day 14. */
export const PRINTED_DUE_DAYS = 7;
export const PRINTED_UNTIL_DAYS = 14;

/** The line every outreach draft carries, so a person can say stop and be heard. */
export const OPT_OUT_LINE = "If you'd rather I didn't write again, just say so.";

/** The families a role is in-field for, read first. */
const IN_FIELD: ReadonlySet<string> = new Set(["software", "data", "finance", "insurance"]);

/** A status that means the employer has answered, so there is nothing to chase. */
const HEARD_BACK = new Set(["Assessment", "Interviewing", "Offered"]);

const TERMINAL = new Set(["Rejected", "Ghosted", "Withdrawn", "Archived"]);
const ACTION_KINDS = new Set(["interview", "assessment", "offer", "other"]);

/** The person, as the Operator Profile states them. Nothing else about them is used. */
export interface Sender {
  name: string;
  phone: string;
  email: string;
}

interface LedgerRow {
  company: string;
  title: string;
  job_id: string;
  board_job_id?: string;
  submitted_at: string;
}

interface StatusOverride {
  status?: string;
  updated_at?: string;
}

interface HandledEntry {
  at: string;
}

/** An address the employer printed in the ad, or wrote to the person from, for one role. */
export interface PrintedAddress {
  email: string;
  /** The person, when the ad named them beside it. */
  name: string | null;
  source: "ad" | "correspondence";
}

export interface FollowupInputs {
  ledger: LedgerRow[];
  seen: MailboxApplication[];
  signals: EmailSignal[];
  statuses: Record<string, StatusOverride>;
  handled: Record<string, HandledEntry>;
  sender: Sender;
  now: Date;
  /**
   * Per job id, the printed addresses its contacts report holds, strongest
   * first. Only `ad` and `correspondence`: the caller drops every other source
   * and every candidate the person rejected, and `buildFollowups` checks the
   * source again. Absent means no report was read.
   */
  printed?: Record<string, PrintedAddress[]>;
  /** The record of approaches (`outreach.json`): what was sent, and who said stop. */
  outreach?: OutreachRecord;
}

export type ChannelType = "email" | "seek-message";

export interface Channel {
  type: ChannelType;
  /** The sender line of the message to reply to, verbatim. */
  from: string;
  /** Their first name where the sender line states one, else null. */
  first_name: string | null;
  /** When their message arrived. */
  message_at: string;
}

export interface QuotedSignal {
  received_at: string;
  from: string;
  kind: string;
  subject: string;
  quote: string;
}

export interface FollowupItem {
  key: string;
  company: string;
  title: string;
  job_ids: string[];
  first_sent: string;
  sends: number;
  /** `act`: they asked for something. `chase`: nothing since their last message. */
  kind: "act" | "chase";
  channel: Channel;
  /** The day to send, as YYYY-MM-DD. For `act` it is today. */
  due: string;
  overdue: boolean;
  /** Days since their newest message, or since applying when there is none. */
  age_days: number;
  /** Their messages still open, newest first, each with its verbatim quote. */
  signals: QuotedSignal[];
  draft: { subject: string; body: string };
}

/** The one follow-up to an address the employer printed or wrote from. */
export interface PrintedFollowup {
  key: string;
  company: string;
  title: string;
  /** The role's id whose contacts report holds the address. */
  job_id: string;
  job_ids: string[];
  /** The role's family by `classifyRole`, or null. */
  family: string | null;
  in_field: boolean;
  first_sent: string;
  /** Day 7 after the send (or after a recorded note, when later), YYYY-MM-DD. */
  due: string;
  /** Day 14, the last day it is offered. */
  until: string;
  /** True from the due day. */
  overdue: boolean;
  to: string;
  recipient_name: string | null;
  address_source: "ad" | "correspondence";
  draft: { subject: string; body: string };
}

export interface NoChannelRole {
  company: string;
  title: string;
  first_sent: string;
}

export interface FollowupsFile {
  slug: string;
  generated_at: string;
  sources: { ledger_entries: number; seek_confirmations: number; signals: number; mailbox_scanned_at: string | null };
  act: FollowupItem[];
  chase: FollowupItem[];
  no_channel: NoChannelRole[];
  /** Follow-ups to a printed address, in-field first, due or not yet due. */
  printed: PrintedFollowup[];
  counts: {
    act: number;
    chase_due: number;
    chase_waiting: number;
    no_channel: number;
    rejected: number;
    closed_by_person: number;
    too_recent: number;
    stale: number;
    /** A chase the record of approaches settled: someone asked to stop, or one was already sent. */
    chase_opted_out: number;
    chase_already_sent: number;
    printed_due: number;
    printed_waiting: number;
    /** Past day 14 with no follow-up sent: the window closed. */
    printed_window_passed: number;
    /** A follow-up is already recorded as sent: one per application. */
    printed_already_sent: number;
    /** The address, or the role, has an opt-out on record. */
    printed_opted_out: number;
    /** A reply of any kind, or a status saying they answered, is on record. */
    printed_replied: number;
  };
}

const DAY_MS = 86_400_000;

function day(value: string): string {
  return value.replace(" ", "T").slice(0, 10);
}

function time(value: string | undefined): number {
  if (value === undefined) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(value.replace(" ", "T"));
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function roleKey(company: string, title: string): string {
  return `${companyKey(company)}|${titleKey(title)}`;
}

/** A date as a person in Sydney would write it: a message at 14:40 UTC on the 29th arrived on the 30th. */
function longDate(iso: string): string {
  const t = Date.parse(iso.replace(" ", "T"));
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
}

/**
 * Senders nobody can reply to. SEEK's own notices are read without a model and
 * carry `classified_by: "seek-template"`; the rest are the system addresses the
 * mailbox actually received replies from.
 */
const UNANSWERABLE_FROM =
  /no[-_ ]?reply|do[-_ ]?not[-_ ]?reply|notifications?@|mailer|automated|applicant@|\brms\b|workday|successfactors|pageup|livehire|smartrecruiters|greenhouse|lever\.co|ashbyhq|elmotalent|jobvite|icims|taleo|broadbean|jobadder|@s\.seek\.com|^seek\b/i;

/** The "Jane Doe at Company via SEEK" envelope SEEK relays an employer's message in. */
const SEEK_RELAY = /^(.+?)\s+at\s+(.+?)\s+via\s+SEEK\b/i;

/** Which channel a message opens, or null when it opens none. */
export function channelOf(signal: EmailSignal): Channel | null {
  if (signal.classified_by === "seek-template") return null;
  const from = signal.from.trim();
  if (from === "") return null;
  const relay = SEEK_RELAY.exec(from);
  if (relay !== null) {
    return { type: "seek-message", from, first_name: firstNameOf(relay[1] ?? ""), message_at: signal.received_at };
  }
  if (UNANSWERABLE_FROM.test(from)) return null;
  return { type: "email", from, first_name: firstNameOf(from.replace(/<.*$/, "")), message_at: signal.received_at };
}

/** Words a company or a mailbox is called, which a person is not. */
const ORGANISATION_WORD =
  /^(team|recruitment|recruiting|recruiter|talent|careers?|hr|hiring|people|power|group|club|services?|australia|pty|ltd|limited|the|of|and|labour|labor|workforce|staffing|solutions|resources|partners|consulting|office|support|admin|administration|applications?|jobs?|noreply|no|reply|bank|insurance|brokers?|technology|software|digital|data|systems?|global|international|national|university|college|school|council|department|agency|studio|contact|info|mail|notifications?)$/i;

/**
 * A first name, only where the sender line is plainly a person: two or three
 * capitalised words, none of them a word a company or a mailbox is called.
 * "Labour Power" and "Recruitment Team" are two capitalised words each and
 * neither is a person, so they get a placeholder rather than a guess. A wrong
 * greeting costs more than a bracket.
 */
export function firstNameOf(sender: string): string | null {
  const words = sender.trim().split(/\s+/);
  if (words.length < 2 || words.length > 3) return null;
  if (!words.every((w) => /^[A-Z][a-z'’-]+$/.test(w))) return null;
  if (words.some((w) => ORGANISATION_WORD.test(w))) return null;
  return words[0] ?? null;
}

function quoted(s: EmailSignal): QuotedSignal {
  return { received_at: s.received_at, from: s.from, kind: s.kind, subject: s.subject, quote: s.quote };
}

function signOff(sender: Sender): string {
  return ["Kind regards,", sender.name, sender.phone, sender.email].filter((l) => l.trim() !== "").join("\n");
}

function greeting(channel: Channel, company: string): string {
  const name = channel.first_name;
  // A "first name" that is the company's own first word is a company.
  if (name !== null && !company.toLowerCase().startsWith(name.toLowerCase())) return `Hi ${name},`;
  return "Hi [THEIR FIRST NAME],";
}

/**
 * The reply to a message that asked for something. It answers the ask in a
 * bracket, because only the person knows the answer, and claims nothing.
 */
export function draftReply(item: Pick<FollowupItem, "company" | "title" | "channel" | "signals" | "age_days">, sender: Sender): { subject: string; body: string } {
  const newest = item.signals[0];
  const when = newest === undefined ? "" : ` of ${longDate(newest.received_at)}`;
  // A message weeks old cannot be answered as if it arrived today. Only the
  // person knows what happened since, so the draft asks them, and gives no
  // reason for the delay because none is on record.
  const ask =
    item.age_days > STALE_AFTER_DAYS
      ? "[SAY WHAT HAPPENED SINCE THEIR MESSAGE, AND WHETHER YOU CAN STILL TAKE THE STEP THEY OFFERED]"
      : newest?.kind === "assessment"
        ? "[SAY THAT THE FORM OR ASSESSMENT IS DONE, OR WHEN IT WILL BE]"
        : newest?.kind === "interview"
          ? "[CONFIRM THE TIME THEY OFFERED, OR OFFER TWO TIMES]"
          : "[YOUR ANSWER TO WHAT THEY ASKED]";
  const body = [
    greeting(item.channel, item.company),
    `Thank you for your message${when} about the ${item.title} role at ${item.company}. ${ask}.`,
    "I am still interested in the role.",
    signOff(sender),
  ].join("\n\n");
  return { subject: `${item.title}: your message${when}`, body };
}

/** The chase: nothing since their last message, and the application is old enough. */
export function draftChase(item: Pick<FollowupItem, "company" | "title" | "channel" | "signals" | "first_sent">, sender: Sender): { subject: string; body: string } {
  const theirs = item.signals[0];
  const opening =
    theirs === undefined
      ? `I applied for the ${item.title} role at ${item.company} on ${longDate(item.first_sent)} and wanted to ask whether there is any update.`
      : `Thank you for your message of ${longDate(theirs.received_at)} about my application for the ${item.title} role at ${item.company}. I wanted to ask whether there is any update.`;
  // A chase is an approach nobody asked for, so it offers to stop, as the
  // printed follow-up and the recruiter note do (W18, 9 November 2026). A reply
  // to the employer's own message does not: it answers them.
  const body = [greeting(item.channel, item.company), opening, "I am still interested in the role.", OPT_OUT_LINE, signOff(sender)].join("\n\n");
  return { subject: `${item.title} application: ${longDate(item.first_sent)}`, body };
}

/** "Jane" from "Jane Smith", only where it is plainly a name. */
function firstWord(name: string | null): string | null {
  if (name === null) return null;
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^[A-Z][a-z'’-]+$/.test(first) ? first : null;
}

/** The one follow-up to a printed address. Says nothing about the person's experience. */
export function draftPrintedFollowup(
  item: Pick<PrintedFollowup, "company" | "title" | "first_sent" | "recipient_name">,
  sender: Sender,
): { subject: string; body: string } {
  const name = firstWord(item.recipient_name);
  const body = [
    name === null ? "Hello," : `Hi ${name},`,
    `I applied for the ${item.title} role at ${item.company} on ${longDate(item.first_sent)} and wanted to ask whether there is any update.`,
    "I am still interested in the role.",
    OPT_OUT_LINE,
    signOff(sender),
  ].join("\n\n");
  return { subject: `${item.title} application: ${longDate(item.first_sent)}`, body };
}

/** YYYY-MM-DD plus whole days. */
function addDays(isoDay: string, days: number): string {
  return new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

interface RoleDraft {
  company: string;
  title: string;
  first: string;
  sentDays: Set<string>;
  jobIds: Set<string>;
  seekIds: Set<string>;
}

/** Every role applied to, from the ledger and SEEK's confirmations, as outcome-lessons.ts joins them. */
function gatherRoles(ledger: LedgerRow[], seen: MailboxApplication[]): Map<string, RoleDraft> {
  const drafts = new Map<string, RoleDraft>();
  const add = (company: string, title: string, at: string, jobId: string | null, seekId: string | null): void => {
    const key = roleKey(company, title);
    if (key.startsWith("|") || key.endsWith("|")) return;
    const d = drafts.get(key) ?? { company, title, first: at, sentDays: new Set<string>(), jobIds: new Set<string>(), seekIds: new Set<string>() };
    d.sentDays.add(day(at));
    if (time(at) < time(d.first)) d.first = at;
    if (jobId !== null && jobId !== "") d.jobIds.add(jobId);
    const imported = jobId?.match(/^imported:seek:(\d+)$/)?.[1] ?? null;
    for (const id of [seekId, imported]) if (id !== null && id !== "") d.seekIds.add(id);
    drafts.set(key, d);
  };
  for (const e of ledger) add(e.company, e.title, e.submitted_at, e.job_id, e.board_job_id ?? null);
  for (const a of seen) add(a.company, a.role, a.received_at, null, a.seek_id);
  return drafts;
}

export function buildFollowups(slug: string, inputs: FollowupInputs, mailboxScannedAt: string | null): FollowupsFile {
  const { ledger, seen, signals, statuses, handled, sender, now } = inputs;
  const printedByJob = inputs.printed ?? {};
  const outreach = inputs.outreach ?? { version: 1, approaches: [], opt_outs: [], skips: [] };
  const optedOut = new Set(outreach.opt_outs.map((o) => o.address.toLowerCase()));
  const optedOutJobs = new Set(outreach.opt_outs.map((o) => o.job_id));
  const roles = gatherRoles(ledger, seen);
  const act: FollowupItem[] = [];
  const chase: FollowupItem[] = [];
  const noChannel: NoChannelRole[] = [];
  const printed: PrintedFollowup[] = [];
  const counts = {
    act: 0,
    chase_due: 0,
    chase_waiting: 0,
    no_channel: 0,
    rejected: 0,
    closed_by_person: 0,
    too_recent: 0,
    stale: 0,
    chase_opted_out: 0,
    chase_already_sent: 0,
    printed_due: 0,
    printed_waiting: 0,
    printed_window_passed: 0,
    printed_already_sent: 0,
    printed_opted_out: 0,
    printed_replied: 0,
  };
  const today = now.toISOString().slice(0, 10);

  /** Whether the record of approaches has settled a chase: an opt-out, or a follow-up already sent. */
  const chaseSettled = (d: RoleDraft, channel: Channel): boolean => {
    const ids = [...d.jobIds];
    const address = (/<([^>]+)>/.exec(channel.from)?.[1] ?? channel.from).trim().toLowerCase();
    const employerKey = companyKey(d.company);
    const person = channel.from.replace(/<.*$/, "").trim();
    if (
      ids.some((id) => optedOutJobs.has(id)) ||
      optedOut.has(address) ||
      (person !== "" && optedOut.has(personOptOutKey(employerKey, person)))
    ) {
      counts.chase_opted_out += 1;
      return true;
    }
    if (outreach.approaches.some((a) => a.kind === "follow-up" && a.job_id !== null && ids.includes(a.job_id))) {
      counts.chase_already_sent += 1;
      return true;
    }
    return false;
  };

  /**
   * The one follow-up to a printed address, or why there is none. Returns
   * true when the role is accounted for here, so it is not also listed as
   * having nothing to reply to.
   */
  const considerPrinted = (key: string, d: RoleDraft, mine: EmailSignal[], overrides: StatusOverride[]): boolean => {
    const ids = [...d.jobIds];
    const candidates = ids.flatMap((id) =>
      (printedByJob[id] ?? [])
        // Checked here as well as by the caller: nothing constructed, nothing from a provider.
        .filter((a) => a.source === "ad" || a.source === "correspondence")
        .map((a) => ({ id, address: a })),
    );
    if (candidates.length === 0) return false;
    const employerKey = companyKey(d.company);
    const personKeys = candidates.flatMap((c) => (c.address.name === null ? [] : [personOptOutKey(employerKey, c.address.name)]));
    if (ids.some((id) => optedOutJobs.has(id)) || candidates.some((c) => optedOut.has(c.address.email.toLowerCase())) || personKeys.some((k) => optedOut.has(k))) {
      counts.printed_opted_out += 1;
      return true;
    }
    if (mine.some((s) => s.kind !== "acknowledgement") || overrides.some((o) => o.status !== undefined && HEARD_BACK.has(o.status))) {
      counts.printed_replied += 1;
      return true;
    }
    const mineApproaches = outreach.approaches.filter((a) => a.job_id !== null && ids.includes(a.job_id));
    if (mineApproaches.some((a) => a.kind === "follow-up")) {
      counts.printed_already_sent += 1;
      return true;
    }
    // A note recorded as sent moves the window: the follow-up waits a week on it.
    const noteDays = mineApproaches.filter((a) => a.kind === "recruiter-note").map((a) => a.sent_on);
    const base = [day(d.first), ...noteDays].sort().at(-1) ?? day(d.first);
    const due = addDays(base, PRINTED_DUE_DAYS);
    const until = addDays(base, PRINTED_UNTIL_DAYS);
    if (today > until) {
      counts.printed_window_passed += 1;
      return false;
    }
    const chosen = candidates[0];
    if (chosen === undefined) return false;
    const family = classifyRole(d.title, d.company).family?.id ?? null;
    const item: PrintedFollowup = {
      key,
      company: d.company,
      title: d.title,
      job_id: chosen.id,
      job_ids: ids,
      family,
      in_field: family !== null && IN_FIELD.has(family),
      first_sent: day(d.first),
      due,
      until,
      overdue: today >= due,
      to: chosen.address.email.toLowerCase(),
      recipient_name: chosen.address.name,
      address_source: chosen.address.source,
      draft: { subject: "", body: "" },
    };
    item.draft = draftPrintedFollowup(item, sender);
    printed.push(item);
    return true;
  };

  for (const [key, d] of roles) {
    const mine = signals
      .filter(
        (s) =>
          (s.job_id !== null && d.jobIds.has(s.job_id)) ||
          (s.role !== undefined && s.company !== null && roleKey(s.company, s.role) === key),
      )
      .sort((a, b) => time(b.received_at) - time(a.received_at));

    // The person's own record wins: an outcome they set, or a mark on the To do page.
    const overrides = [...d.jobIds].map((id) => statuses[id]).filter((o): o is StatusOverride => o !== undefined);
    if (overrides.some((o) => o.status !== undefined && TERMINAL.has(o.status))) {
      counts.closed_by_person += 1;
      continue;
    }
    if (mine.some((s) => s.kind === "rejection")) {
      counts.rejected += 1;
      continue;
    }
    const recordedAt = Math.max(
      ...overrides.map((o) => time(o.updated_at)),
      ...mine.map((s) => time(handled[s.id]?.at)),
      Number.NEGATIVE_INFINITY,
    );
    const open = mine.filter((s) => time(s.received_at) > recordedAt);
    const ageDays = (now.getTime() - time(d.first)) / DAY_MS;

    const base = {
      key,
      company: d.company,
      title: d.title,
      job_ids: [...d.jobIds],
      first_sent: day(d.first),
      sends: d.sentDays.size,
    };

    // They asked for something and the person has not recorded dealing with it.
    const asks = open.filter((s) => ACTION_KINDS.has(s.kind));
    const askChannel = asks.map(channelOf).find((c): c is Channel => c !== null) ?? null;
    if (asks.length > 0 && askChannel !== null) {
      const item: FollowupItem = {
        ...base,
        kind: "act",
        channel: askChannel,
        due: today,
        overdue: true,
        age_days: Math.floor((now.getTime() - time(asks[0]?.received_at)) / DAY_MS),
        signals: asks.map(quoted),
        draft: { subject: "", body: "" },
      };
      item.draft = draftReply(item, sender);
      act.push(item);
      continue;
    }

    if (ageDays > STALE_AFTER_DAYS) {
      counts.stale += 1;
      continue;
    }

    // Nothing asked. Is there a person to write to?
    const theirs = mine.map((s) => ({ s, c: channelOf(s) })).find((x): x is { s: EmailSignal; c: Channel } => x.c !== null) ?? null;
    if (theirs === null) {
      if (considerPrinted(key, d, mine, overrides)) continue;
      if (ageDays >= CHASE_AFTER_DAYS) {
        noChannel.push({ company: d.company, title: d.title, first_sent: day(d.first) });
      } else {
        counts.too_recent += 1;
      }
      continue;
    }
    // The record of approaches binds a chase too (9 November 2026): an address
    // that asked not to be written to gets nothing more, and a follow-up the
    // person recorded as sent is the one follow-up. A reply to an ask (above)
    // is not outreach and is left alone.
    if (chaseSettled(d, theirs.c)) continue;
    const dueMs = Math.max(time(d.first) + CHASE_AFTER_DAYS * DAY_MS, time(theirs.s.received_at) + REPLY_WAIT_DAYS * DAY_MS);
    const item: FollowupItem = {
      ...base,
      kind: "chase",
      channel: theirs.c,
      due: new Date(dueMs).toISOString().slice(0, 10),
      overdue: now.getTime() >= dueMs,
      age_days: Math.floor((now.getTime() - time(theirs.s.received_at)) / DAY_MS),
      signals: [quoted(theirs.s)],
      draft: { subject: "", body: "" },
    };
    item.draft = draftChase(item, sender);
    chase.push(item);
  }

  act.sort((a, b) => time(b.signals[0]?.received_at) - time(a.signals[0]?.received_at));
  chase.sort((a, b) => a.due.localeCompare(b.due) || a.first_sent.localeCompare(b.first_sent));
  noChannel.sort((a, b) => a.first_sent.localeCompare(b.first_sent));
  printed.sort((a, b) => Number(b.in_field) - Number(a.in_field) || a.due.localeCompare(b.due) || a.company.localeCompare(b.company));
  counts.printed_due = printed.filter((p) => p.overdue).length;
  counts.printed_waiting = printed.length - counts.printed_due;
  counts.act = act.length;
  counts.chase_due = chase.filter((c) => c.overdue).length;
  counts.chase_waiting = chase.length - counts.chase_due;
  counts.no_channel = noChannel.length;

  return {
    slug,
    generated_at: now.toISOString(),
    sources: { ledger_entries: ledger.length, seek_confirmations: seen.length, signals: signals.length, mailbox_scanned_at: mailboxScannedAt },
    act,
    chase,
    no_channel: noChannel,
    printed,
    counts,
  };
}

function block(text: string): string {
  return text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

function itemMarkdown(n: number, item: FollowupItem): string {
  const channel = item.channel.type === "seek-message" ? `Reply in the SEEK message thread from "${item.channel.from}"` : `Reply to "${item.channel.from}"`;
  const lines = [
    `### ${String(n)}. ${item.company}: ${item.title}`,
    "",
    "| | |",
    "|---|---|",
    `| Applied | ${item.first_sent}${item.sends > 1 ? ` (${String(item.sends)} sends)` : ""}${item.job_ids.length > 0 ? `; ${item.job_ids.map((id) => `\`${id}\``).join(", ")}` : ""} |`,
    `| Channel | ${channel} |`,
    `| Send | ${
      item.kind === "act"
        ? item.age_days > STALE_AFTER_DAYS
          ? `Only if it still applies: their message is ${String(item.age_days)} days old.`
          : "Now."
        : item.overdue
          ? `Now (due ${item.due}).`
          : `Around ${item.due}.`
    } |`,
    "",
  ];
  for (const s of item.signals) {
    lines.push(`Their message, ${longDate(s.received_at)}, ${s.kind}, from ${s.from}:`, "", block(s.quote), "");
  }
  lines.push(`Subject: ${item.draft.subject}`, "", block(item.draft.body), "");
  return lines.join("\n");
}

/** The whole list as one document a person reads and copies from. */
export function followupsMarkdown(file: FollowupsFile): string {
  const out: string[] = [
    `# Follow-ups, ${longDate(file.generated_at)}`,
    "",
    "Drafts only. **Nothing here has been sent, and nothing in Seeker sends it.** Each one",
    "is for you to read, fill in the [BRACKETS], and send yourself, or bin. Every sentence",
    "about you is the sign-off from your Operator Profile; the rest is the employer's own",
    "words, quoted, and the role and dates from the record. Nothing claims a skill,",
    "a project or a result, because a follow-up does not need one.",
    "",
    `Sources: the submission ledger (${String(file.sources.ledger_entries)} entries), SEEK's own confirmations ` +
      `(${String(file.sources.seek_confirmations)}), and the mailbox scan of ${file.sources.mailbox_scanned_at ?? "(never)"} ` +
      `(${String(file.sources.signals)} replies). Written by \`npm run followups\`.`,
    "",
    `## Replies that ask for something (${String(file.act.length)})`,
    "",
    file.act.length === 0 ? "None open." : "They wrote to you and nothing is recorded since. Newest first.",
    "",
  ];
  file.act.forEach((item, i) => out.push(itemMarkdown(i + 1, item)));
  out.push(`## Applications to chase (${String(file.chase.length)})`, "");
  out.push(
    file.chase.length === 0
      ? "None."
      : `A person wrote back and nothing since; ${String(file.counts.chase_due)} are due, ${String(file.counts.chase_waiting)} not yet. ` +
          `Due is ${String(CHASE_AFTER_DAYS)} days after applying or ${String(REPLY_WAIT_DAYS)} after their message, whichever is later.`,
    "",
  );
  file.chase.forEach((item, i) => out.push(itemMarkdown(i + 1, item)));
  out.push(`## One follow-up to an address the employer printed (${String(file.printed.length)})`, "");
  out.push(
    file.printed.length === 0
      ? "None."
      : `${String(file.counts.printed_due)} due, ${String(file.counts.printed_waiting)} not yet. Due ${String(PRINTED_DUE_DAYS)} days after the send, ` +
          `offered until day ${String(PRINTED_UNTIL_DAYS)}, once. In-field roles first. The To do page has the same drafts, with "I sent it".`,
    "",
  );
  file.printed.forEach((p, i) => {
    out.push(
      `### ${String(i + 1)}. ${p.company}: ${p.title}`,
      "",
      `To ${p.to} (${p.address_source === "ad" ? "printed in the ad" : "wrote to you from it"}). ` +
        `${p.overdue ? `Due now, until ${p.until}.` : `Due ${p.due}.`}`,
      "",
      `Subject: ${p.draft.subject}`,
      "",
      block(p.draft.body),
      "",
    );
  });
  out.push(`## Nothing to reply to (${String(file.no_channel.length)})`, "");
  out.push(
    file.no_channel.length === 0
      ? "None."
      : `Applied ${String(CHASE_AFTER_DAYS)}+ days ago, and the only mail is SEEK's own confirmation or none at all. ` +
          "A SEEK quick apply with no reply has no thread to write in; if the ad named a contact, that is the channel.",
    "",
  );
  for (const r of file.no_channel) out.push(`- ${r.first_sent}: ${r.company}, ${r.title}`);
  if (file.no_channel.length > 0) out.push("");
  out.push(
    "## Not listed",
    "",
    `- ${String(file.counts.rejected)} rejected by the employer.`,
    `- ${String(file.counts.closed_by_person)} closed by you (a status that ends the application).`,
    `- ${String(file.counts.too_recent)} applied inside the last ${String(CHASE_AFTER_DAYS)} days with no reply yet.`,
    `- ${String(file.counts.stale)} older than ${String(STALE_AFTER_DAYS)} days with nothing asked; the role has moved on.`,
    `- ${String(file.counts.printed_already_sent)} with a follow-up already sent to a printed address, ` +
      `${String(file.counts.printed_opted_out)} where someone asked not to be written to, ` +
      `${String(file.counts.printed_window_passed)} past day ${String(PRINTED_UNTIL_DAYS)} with none sent.`,
    "",
    "After sending one, record it on the role's page so this list knows. Nothing here infers that anything was sent.",
    "",
  );
  return out.join("\n");
}

/** Name, Phone and Email from the Operator Profile, each the first plain value on its line. */
export function senderFromProfile(markdown: string): Sender {
  const entries = parseOperatorProfile(markdown);
  const value = (label: string): string => {
    const entry = entries.find((e) => e.label.toLowerCase() === label);
    if (entry === undefined) return "";
    const text = entry.text.replace(/\*\*/g, "").trim();
    if (label === "email") return text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? "";
    if (label === "phone") return text.match(/\+?[\d][\d\s]{6,}\d/)?.[0]?.trim() ?? "";
    return text.split(/[.(]| Supplied /)[0]?.trim() ?? "";
  };
  return { name: value("name"), phone: value("phone"), email: value("email") };
}

/** A job id as the server's `isSafeJobId` accepts one. Anything else is never joined into a path. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

interface ReportCandidate {
  id?: unknown;
  email?: unknown;
  name?: unknown;
  source?: unknown;
  generic?: unknown;
}

interface ContactStateEntry {
  verdicts?: Record<string, { state?: unknown }>;
}

/**
 * The printed addresses for the given roles, strongest first: an address that
 * wrote to the person, then one the ad printed beside a name, then any other
 * the ad printed. A report that will not parse is a pipeline artefact and is
 * counted rather than stopping the list; the person's own verdicts are not,
 * and a contact-state.json that will not read stops the run.
 */
async function readPrinted(syncRoot: string, jobIds: Iterable<string>): Promise<{ printed: Record<string, PrintedAddress[]>; unreadable: number }> {
  const state = (await readJson<Record<string, ContactStateEntry>>(join(syncRoot, "contact-state.json"))) ?? {};
  let names: Set<string>;
  try {
    names = new Set(await readdir(join(syncRoot, "contacts")));
  } catch {
    names = new Set();
  }
  const printed: Record<string, PrintedAddress[]> = {};
  let unreadable = 0;
  for (const id of jobIds) {
    if (!SAFE_JOB_ID.test(id) || !names.has(`${id}.json`)) continue;
    let report: { candidates?: ReportCandidate[] };
    try {
      report = JSON.parse(await readFile(join(syncRoot, "contacts", `${id}.json`), "utf8")) as { candidates?: ReportCandidate[] };
    } catch {
      unreadable += 1;
      continue;
    }
    const verdicts = state[id]?.verdicts ?? {};
    const rank = (c: PrintedAddress): number => (c.source === "correspondence" ? 0 : c.name !== null ? 1 : 2);
    const addresses = (report.candidates ?? [])
      .filter((c) => (c.source === "ad" || c.source === "correspondence") && typeof c.email === "string")
      .filter((c) => !(typeof c.id === "string" && verdicts[c.id]?.state === "rejected"))
      .map((c): PrintedAddress => ({
        email: String(c.email).toLowerCase(),
        name: typeof c.name === "string" && c.name.trim() !== "" ? c.name.trim() : null,
        source: c.source as PrintedAddress["source"],
      }))
      .sort((a, b) => rank(a) - rank(b));
    if (addresses.length > 0) printed[id] = addresses;
  }
  return { printed, unreadable };
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${path} exists and could not be read: ${String(err)}`);
  }
}

function skip(reason: string): void {
  console.log(`[followups] skipped: ${reason}`);
}

async function main(): Promise<void> {
  loadEnv();
  const profile = await loadProfile();
  const args = stripProfileArgs();
  const syncRoot = dirname(profile.jobsDir);
  const now = new Date();

  // No mailbox, no replies, and a chase list built from silence would say
  // "nothing to reply to" about everything. Same rule as outcome-lessons.
  const mailbox = mailAccountFor(profile.slug);
  if (mailbox.account === null) {
    skip(`no mailbox is read for this profile, so no reply is known. ${mailbox.reason}`);
    return;
  }
  const signalsFile = await readJson<EmailSignalsFile>(join(syncRoot, "email-signals.json"));
  if (signalsFile === null) {
    skip("no email-signals.json yet, so no reply is known. Run email-scan first.");
    return;
  }
  const ledgerFile = await readJson<{ entries?: LedgerRow[] }>(join(syncRoot, "submission-ledger.json"));
  const statuses = (await readJson<Record<string, StatusOverride>>(join(syncRoot, "status-overrides.json"))) ?? {};
  const handledFile = await readJson<{ handled?: Record<string, HandledEntry> }>(join(syncRoot, "replies-handled.json"));
  const sender = senderFromProfile(await readFile(profile.sotPath, "utf8"));
  if (sender.name === "") {
    skip("the Operator Profile has no Name line, so a draft could not be signed.");
    return;
  }
  // Strict, both: an opt-out that will not read must not be read as nobody asking.
  const outreach = await readOutreachRecord(syncRoot);
  const ledgerIds = (ledgerFile?.entries ?? []).map((e) => e.job_id).filter((id): id is string => typeof id === "string");
  const { printed, unreadable } = await readPrinted(syncRoot, new Set(ledgerIds));
  if (unreadable > 0) console.log(`[followups] ${String(unreadable)} contacts report(s) would not parse; those roles get no follow-up to a printed address`);

  const file = buildFollowups(
    profile.slug,
    {
      ledger: ledgerFile?.entries ?? [],
      seen: signalsFile.applications_seen ?? [],
      signals: signalsFile.signals,
      statuses,
      handled: handledFile?.handled ?? {},
      sender,
      now,
      printed,
      outreach,
    },
    signalsFile.scanned_at,
  );
  const markdown = followupsMarkdown(file);

  console.log(
    `followups [${profile.slug}]: ${String(file.counts.act)} reply(ies) to act on, ${String(file.counts.chase_due)} to chase now and ` +
      `${String(file.counts.chase_waiting)} later, ${String(file.counts.no_channel)} with nothing to reply to; ` +
      `${String(file.counts.rejected)} rejected, ${String(file.counts.closed_by_person)} closed by you, ` +
      `${String(file.counts.too_recent)} too recent, ${String(file.counts.stale)} stale; ` +
      `${String(file.counts.printed_due)} follow-up(s) to a printed address due and ${String(file.counts.printed_waiting)} waiting.`,
  );
  if (args.includes("--print")) {
    console.log(markdown);
    return;
  }
  await writeFileAtomic(join(syncRoot, "followups.json"), `${JSON.stringify(file, null, 2)}\n`);
  await writeFileAtomic(join(syncRoot, "followups.md"), markdown);
  console.log(`followups [${profile.slug}]: wrote followups.json and followups.md`);
  if (args.includes("--report")) {
    const reports = join(syncRoot, "reports");
    await mkdir(reports, { recursive: true });
    const dated = join(reports, `${now.toISOString().slice(0, 10)}-followups.md`);
    await writeFileAtomic(dated, markdown);
    console.log(`followups [${profile.slug}]: wrote ${dated}`);
  }
}

// Run only as a script, so the tests can import the functions.
if (/[\\/]followups\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("followups failed:", err);
    process.exit(1);
  });
}
