// The note to the recruiter and the one follow-up, drafted for the To do page
// (9 November 2026, W18 parts 1 and 2; docs/seeker-combined-spec.md).
//
// ## Seeker drafts, and Danny sends
//
// Nothing here sends anything, and nothing may be added that does: there is
// no outbox, no SMTP, no Gmail draft written and no LinkedIn access of any
// kind. A draft is text on the page, a `mailto:` link that opens in his own
// mail client with the subject and body filled in, and a short version he
// pastes into LinkedIn himself. "I sent it" records that he did, in
// `outreach.json` (outreach-record.ts), and never the words.
//
// ## Only to someone the employer put forward
//
// A note goes only to an address of source `ad` in the role's contacts report:
// printed in the ad, read by pipeline step 6. Never `pattern`, never
// `provider`, never one he rejected, and never anyone because they are in his
// imported LinkedIn connections -- this file does not read `network.json`, and
// `server/test/outreach-drafts.test.ts` holds that. A phone number the ad
// printed is shown as printed. A person the ad named with no address is shown
// by name and employer, for him to look up on LinkedIn himself, with the short
// version. The follow-up a week later is pipeline step 9f's (`followups.ts`),
// to an address of source `ad` or `correspondence`; this file only reads what
// it wrote and drops what the record of approaches has since settled.
//
// ## Every sentence about him is quoted or his own record
//
// The draft is built the way `outreach.ts` builds a follow-up: a greeting, a
// sentence saying which role and that he applied, ONE talking point's `pitch`
// reproduced verbatim from the evaluation (which cites its Source of Truth
// block, so the note carries `source_of_truth_blocks`), a sentence offering to
// talk, the opt-out line, and a sign-off of his Name, Phone and Email from the
// Operator Profile. Four sentences and the sign-off. Nothing rewrites a pitch.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readContactStateStrict, readReport } from "./contacts.js";
import { ledgerEntriesFor } from "./ledger-routes.js";
import { companyKey } from "./ledger-keys.js";
import { sotPath } from "./operator-profile.js";
import { firstNameOf, mailtoUrl } from "./outreach.js";
import {
  personOptOutKey,
  readOutreachRecord,
  recordApproach,
  recordOptOut,
  sydneyDay,
  type AddressSource,
  type OutreachRecord,
} from "./outreach-record.js";
import type { ProfileDirs } from "./profiles.js";
import { familyOf } from "./role-family.js";
import { getDashboardJob, readAllOverrides } from "./store.js";
import { TERMINAL_STATUSES, type ContactPhone, type TalkingPoint } from "./types.js";

/** How long after a send its note is offered: the day it went and the next. */
export const NOTE_WINDOW_DAYS = 2;

/** LinkedIn's connection note is 200 characters on a free account. */
export const LINKEDIN_LIMIT = 200;

/** The line every draft carries. Mirrors `OPT_OUT_LINE` in pipeline/src/followups.ts. */
export const OPT_OUT_LINE = "If you'd rather I didn't write again, just say so.";

/** The offer to talk. Says nothing about his experience. */
const OFFER_LINE = "I'd be glad to talk about the role whenever suits you.";

const IN_FIELD: ReadonlySet<string> = new Set(["software", "data", "finance", "insurance"]);

const DAY_MS = 86_400_000;

/** He who signs, as the Operator Profile states him. Nothing else about him is used. */
export interface OutreachSender {
  name: string;
  phone: string;
  email: string;
}

interface ProfileEntry {
  label: string;
  text: string;
}

/**
 * The Operator Profile's bullets, read the way `parseOperatorProfile` in
 * pipeline/src/apply/answers.ts reads them, continuation lines joined on.
 */
function operatorEntries(markdown: string): ProfileEntry[] {
  const entries: ProfileEntry[] = [];
  let inSection = false;
  let current: ProfileEntry | null = null;
  const flush = (): void => {
    if (current && current.text.trim() !== "") entries.push(current);
    current = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      inSection = /^operator profile\b/i.test((heading[1] ?? "").trim());
      continue;
    }
    if (!inSection) continue;
    const bullet = /^-\s+([^:]{1,120}):\s*(.*)$/.exec(line);
    if (bullet) {
      flush();
      current = { label: (bullet[1] ?? "").trim(), text: bullet[2] ?? "" };
      continue;
    }
    if (current && /^\s+\S/.test(line)) {
      current.text = `${current.text} ${line.trim()}`;
      continue;
    }
    if (/^-\s+\S/.test(line)) flush();
  }
  flush();
  return entries;
}

/**
 * Name, Phone and Email from the Operator Profile, each the first plain value
 * on its line. Mirrors `senderFromProfile` in pipeline/src/followups.ts, and
 * `server/test/outreach-sender-drift.test.ts` runs both over the same files.
 */
export function senderFromProfileText(markdown: string): OutreachSender {
  const entries = operatorEntries(markdown);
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

async function readSender(dirs: ProfileDirs): Promise<OutreachSender> {
  try {
    return senderFromProfileText(await readFile(sotPath(dirs.slug), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { name: "", phone: "", email: "" };
    throw err;
  }
}

function signOff(sender: OutreachSender): string {
  return ["Kind regards,", sender.name, sender.phone, sender.email].filter((l) => l.trim() !== "").join("\n");
}

/** 9 November 2026, as a person in Sydney writes it. */
function longDate(day: string): string {
  const t = Date.parse(`${day}T12:00:00Z`);
  if (Number.isNaN(t)) return day;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
}

/** The pitch used: the first talking point that cites a block and says something. */
export function chosenPoint(points: readonly TalkingPoint[]): TalkingPoint | null {
  return points.find((p) => p.evidence_block_id.trim() !== "" && p.pitch.trim() !== "") ?? null;
}

export interface NoteDraft {
  subject: string;
  /** Greeting, the four sentences (three without a pitch), and the sign-off, in order. */
  paragraphs: string[];
  /** The four sentence parts alone, for the limit: opening, pitch, offer, opt-out. */
  sentences: string[];
  source_of_truth_blocks: string[];
}

export interface NoteFacts {
  job_title: string;
  company: string;
  /** Sydney day of the send, YYYY-MM-DD. */
  sent_on: string;
  /** Sydney day now. */
  today: string;
  recipient_name: string | null;
  points: readonly TalkingPoint[];
  sender: OutreachSender;
}

function appliedPhrase(facts: Pick<NoteFacts, "sent_on" | "today">): string {
  return facts.sent_on === facts.today ? "today" : `on ${longDate(facts.sent_on)}`;
}

/** The email note. Every sentence about him is the pitch, verbatim, or the sign-off. */
export function buildNoteDraft(facts: NoteFacts): NoteDraft {
  const first = firstNameOf(facts.recipient_name);
  const point = chosenPoint(facts.points);
  const sentences = [
    `I applied for the ${facts.job_title} role at ${facts.company} ${appliedPhrase(facts)}.`,
    // Verbatim. Trimmed of the white space around it and nothing else.
    ...(point === null ? [] : [point.pitch.trim()]),
    OFFER_LINE,
    OPT_OUT_LINE,
  ];
  return {
    subject: `My application for the ${facts.job_title} role`,
    paragraphs: [first === null ? "Hello," : `Hi ${first},`, ...sentences, signOff(facts.sender)],
    sentences,
    source_of_truth_blocks: point === null ? [] : [point.evidence_block_id],
  };
}

/**
 * The short version for LinkedIn, under 200 characters: the role, that he
 * applied, and his name. No talking point. Longest first, cutting the opt-out
 * line, then the employer, then the greeting, until one fits; null when even
 * the shortest will not, because a note cut mid-word is worse than none.
 */
export function buildLinkedInNote(facts: Omit<NoteFacts, "points">): string | null {
  const first = firstNameOf(facts.recipient_name);
  const hi = first === null ? "" : `Hi ${first}, `;
  const when = appliedPhrase(facts);
  const name = facts.sender.name.trim();
  const end = name === "" ? "" : ` ${name}`;
  const tiers = [
    `${hi}I applied for the ${facts.job_title} role at ${facts.company} ${when} and wanted to say hello. ${OPT_OUT_LINE}${end}`,
    `${hi}I applied for the ${facts.job_title} role at ${facts.company} ${when} and wanted to say hello.${end}`,
    `${hi}I applied for the ${facts.job_title} role at ${facts.company} ${when}.${end}`,
    `${hi}I applied for the ${facts.job_title} role ${when}.${end}`,
    `I applied for the ${facts.job_title} role ${when}.${end}`,
  ];
  return tiers.find((t) => t.length < LINKEDIN_LIMIT) ?? null;
}

export interface RecruiterNote {
  /** One per role. */
  job_id: string;
  company: string;
  job_title: string;
  employer_key: string;
  family: string | null;
  in_field: boolean;
  /** Sydney day the application went. */
  sent_on: string;
  /** An agency placed the ad, so a printed number is the usual way in. */
  recruiter_posted: boolean;
  /** The address the ad printed, or null when it printed none. */
  to: string | null;
  /** A shared mailbox (careers@) rather than a person's. */
  generic: boolean;
  recipient_name: string | null;
  recipient_title: string | null;
  /** The phone number the ad printed, as printed, with its sentence. */
  phone: ContactPhone | null;
  /** The ad's own sentence the address, number or name was read from. */
  quote: string;
  /** How he would reach them: by the printed address, by the printed number, or on LinkedIn by name. */
  reach: "email" | "phone" | "linkedin";
  draft: NoteDraft | null;
  mailto: string | null;
  linkedin: string | null;
  source_of_truth_blocks: string[];
  /** The keys "They asked me not to write again" may record for this note. */
  opt_out_keys: string[];
}

export interface DueFollowup {
  key: string;
  job_id: string;
  job_ids: string[];
  company: string;
  title: string;
  family: string | null;
  in_field: boolean;
  first_sent: string;
  due: string;
  until: string;
  to: string;
  recipient_name: string | null;
  address_source: "ad" | "correspondence";
  subject: string;
  body: string;
  mailto: string;
}

export interface RecentWithoutContacts {
  job_id: string;
  company: string;
  job_title: string;
  sent_on: string;
}

export interface OutreachView {
  generated_at: string;
  notes: RecruiterNote[];
  followups: DueFollowup[];
  /** Whether step 9f has written its list: `never` is not "nothing due". */
  followups_state: "read" | "never" | "unreadable";
  followups_generated_at: string | null;
  /** Sent in the window, and the ad has not been read for contacts since. */
  unread: RecentWithoutContacts[];
  /** The Operator Profile has no Name line, so the drafts are unsigned. */
  unsigned: boolean;
  counts: {
    sent_recently: number;
    notes: number;
    nothing_printed: number;
    unread: number;
    already_sent: number;
    opted_out: number;
  };
}

/** A request this refuses on its merits, as opposed to a file that failed. */
export class OutreachRequestError extends Error {}

interface LedgerRow {
  job_id?: unknown;
  submitted_at?: unknown;
  company?: unknown;
  title?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Who a recipient is, for the opt-out check: the address, and the person at the employer. */
function recipientKeys(employerKey: string, to: string | null, name: string | null): string[] {
  const keys: string[] = [];
  if (to !== null) keys.push(to.toLowerCase());
  if (name !== null && name.trim() !== "") keys.push(personOptOutKey(employerKey, name));
  return keys;
}

interface Recipient {
  to: string | null;
  generic: boolean;
  name: string | null;
  title: string | null;
  phone: ContactPhone | null;
  quote: string;
}

/**
 * Who the ad put forward, best first: a named person's printed address, a
 * shared mailbox it printed, a printed number, then a person it named with
 * neither. Only `source === "ad"`, and never a candidate he rejected.
 */
async function recipientFor(dirs: ProfileDirs, jobId: string): Promise<{ read: boolean; recipient: Recipient | null; recruiter: boolean }> {
  const [report, state] = await Promise.all([readReport(dirs, jobId), readContactStateStrict(dirs, jobId)]);
  if (report === null) return { read: false, recipient: null, recruiter: false };
  const printed = report.candidates
    .filter((c) => c.source === "ad")
    .filter((c) => state.verdicts[c.id]?.state !== "rejected")
    .sort((a, b) => Number(a.generic === true) - Number(b.generic === true) || Number(b.name !== undefined) - Number(a.name !== undefined));
  const phones = report.phones ?? [];
  const people = report.people ?? [];
  const best = printed[0];
  const phoneFor = (name: string | null): ContactPhone | null =>
    phones.find((p) => name !== null && p.name === name) ?? phones[0] ?? null;
  if (best !== undefined) {
    const name = best.name ?? null;
    return {
      read: true,
      recruiter: report.recruiter_posted === true,
      recipient: {
        to: best.email.toLowerCase(),
        generic: best.generic === true,
        name,
        title: best.role_title ?? null,
        phone: phoneFor(name),
        quote: best.evidence.quote ?? "",
      },
    };
  }
  const phone = phones[0];
  if (phone !== undefined) {
    const person = people.find((p) => p.name === phone.name);
    return {
      read: true,
      recruiter: report.recruiter_posted === true,
      recipient: { to: null, generic: false, name: phone.name ?? null, title: person?.role_title ?? null, phone, quote: phone.quote },
    };
  }
  const person = people[0];
  if (person !== undefined) {
    return {
      read: true,
      recruiter: report.recruiter_posted === true,
      recipient: { to: null, generic: false, name: person.name, title: person.role_title ?? null, phone: null, quote: person.quote },
    };
  }
  return { read: true, recipient: null, recruiter: report.recruiter_posted === true };
}

const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_STATUSES);

async function buildNotes(
  dirs: ProfileDirs,
  record: OutreachRecord,
  sender: OutreachSender,
  now: Date,
): Promise<{ notes: RecruiterNote[]; unread: RecentWithoutContacts[]; counts: OutreachView["counts"] }> {
  const entries = (await ledgerEntriesFor(dirs)) as LedgerRow[];
  const cutoff = now.getTime() - NOTE_WINDOW_DAYS * DAY_MS;
  const today = sydneyDay(now);
  // Newest send per id inside the window.
  const recent = new Map<string, string>();
  for (const entry of entries) {
    const id = str(entry.job_id);
    const at = Date.parse(str(entry.submitted_at));
    if (id === "" || Number.isNaN(at) || at < cutoff || at > now.getTime() + DAY_MS) continue;
    const held = recent.get(id);
    if (held === undefined || Date.parse(held) < at) recent.set(id, str(entry.submitted_at));
  }
  const overrides = await readAllOverrides(dirs);
  const optedOut = new Set(record.opt_outs.map((o) => o.address.toLowerCase()));
  const noted = new Set(record.approaches.filter((a) => a.kind === "recruiter-note").map((a) => a.job_id));
  const counts = { sent_recently: recent.size, notes: 0, nothing_printed: 0, unread: 0, already_sent: 0, opted_out: 0 };
  const notes: RecruiterNote[] = [];
  const unread: RecentWithoutContacts[] = [];
  const addressed = new Set<string>();

  for (const [jobId, sentAt] of [...recent].sort((a, b) => b[1].localeCompare(a[1]))) {
    const job = await getDashboardJob(dirs, jobId);
    // An imported id or a role whose evaluation is gone has no page and no talking point.
    if (job === null) continue;
    const status = overrides[jobId]?.status;
    if (status !== undefined && TERMINAL.has(status)) continue;
    if (noted.has(jobId)) {
      counts.already_sent += 1;
      continue;
    }
    const sentOn = sydneyDay(new Date(sentAt));
    const found = await recipientFor(dirs, jobId);
    if (!found.read) {
      unread.push({ job_id: jobId, company: job.company, job_title: job.job_title, sent_on: sentOn });
      continue;
    }
    const recipient = found.recipient;
    if (recipient === null) {
      counts.nothing_printed += 1;
      continue;
    }
    const employerKey = companyKey(job.company);
    const keys = recipientKeys(employerKey, recipient.to, recipient.name);
    if (keys.some((k) => optedOut.has(k))) {
      counts.opted_out += 1;
      continue;
    }
    // Two listings of one role, sent under two ids, print the same address: one note.
    const once = keys[0];
    if (once !== undefined && addressed.has(once)) continue;
    if (once !== undefined) addressed.add(once);

    const facts = {
      job_title: job.job_title,
      company: job.company,
      sent_on: sentOn,
      today,
      recipient_name: recipient.name,
      points: job.talking_points,
      sender,
    };
    const draft = recipient.to === null ? null : buildNoteDraft(facts);
    const family = familyOf(job.job_title, job.company);
    notes.push({
      job_id: jobId,
      company: job.company,
      job_title: job.job_title,
      employer_key: employerKey,
      family,
      in_field: family !== null && IN_FIELD.has(family),
      sent_on: sentOn,
      recruiter_posted: found.recruiter,
      to: recipient.to,
      generic: recipient.generic,
      recipient_name: recipient.name,
      recipient_title: recipient.title,
      phone: recipient.phone,
      quote: recipient.quote,
      reach: recipient.to !== null ? "email" : recipient.phone !== null ? "phone" : "linkedin",
      draft,
      mailto: draft === null || recipient.to === null ? null : mailtoUrl(recipient.to, draft.subject, draft.paragraphs),
      // Only where there is a person to find: a shared mailbox has no profile.
      linkedin: recipient.name === null ? null : buildLinkedInNote(facts),
      source_of_truth_blocks: draft?.source_of_truth_blocks ?? [],
      opt_out_keys: keys,
    });
  }
  notes.sort((a, b) => Number(b.in_field) - Number(a.in_field) || b.sent_on.localeCompare(a.sent_on));
  counts.notes = notes.length;
  counts.unread = unread.length;
  return { notes, unread, counts };
}

function coerceFollowup(raw: unknown): Omit<DueFollowup, "mailto"> | null {
  if (!isRecord(raw)) return null;
  const draft = isRecord(raw.draft) ? raw.draft : {};
  const to = str(raw.to).toLowerCase();
  const source = raw.address_source;
  // Checked again here: the pipeline writes only these two, and a file edited
  // by hand must not put a constructed address on the page.
  if (source !== "ad" && source !== "correspondence") return null;
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(to)) return null;
  const jobIds = Array.isArray(raw.job_ids) ? raw.job_ids.filter((x): x is string => typeof x === "string") : [];
  return {
    key: str(raw.key),
    job_id: str(raw.job_id),
    job_ids: jobIds,
    company: str(raw.company),
    title: str(raw.title),
    family: typeof raw.family === "string" ? raw.family : null,
    in_field: raw.in_field === true,
    first_sent: str(raw.first_sent),
    due: str(raw.due),
    until: str(raw.until),
    to,
    recipient_name: typeof raw.recipient_name === "string" ? raw.recipient_name : null,
    address_source: source,
    subject: str(draft.subject),
    body: str(draft.body),
  };
}

/**
 * Step 9f's follow-ups to a printed address that are due today, less what the
 * record of approaches has settled since it ran: one already sent, or an
 * address that asked not to be written to.
 */
async function readDueFollowups(
  dirs: ProfileDirs,
  record: OutreachRecord,
  now: Date,
): Promise<{ state: OutreachView["followups_state"]; generated_at: string | null; due: DueFollowup[] }> {
  let text: string;
  try {
    text = await readFile(join(dirs.syncRoot, "followups.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "never", generated_at: null, due: [] };
    console.error("[outreach] followups.json could not be read:", err);
    return { state: "unreadable", generated_at: null, due: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "unreadable", generated_at: null, due: [] };
  }
  if (!isRecord(parsed)) return { state: "unreadable", generated_at: null, due: [] };
  const today = sydneyDay(now);
  const optedOut = new Set(record.opt_outs.map((o) => o.address.toLowerCase()));
  const optedOutJobs = new Set(record.opt_outs.map((o) => o.job_id));
  const followedUp = new Set(record.approaches.filter((a) => a.kind === "follow-up").map((a) => a.job_id));
  const items = Array.isArray(parsed.printed) ? parsed.printed : [];
  const due = items
    .map(coerceFollowup)
    .filter((f): f is Omit<DueFollowup, "mailto"> => f !== null)
    .filter((f) => f.due <= today && today <= f.until)
    .filter((f) => !f.job_ids.some((id) => followedUp.has(id) || optedOutJobs.has(id)))
    .filter((f) => !optedOut.has(f.to) && !(f.recipient_name !== null && optedOut.has(personOptOutKey(companyKey(f.company), f.recipient_name))))
    .map((f) => ({ ...f, mailto: mailtoUrl(f.to, f.subject, f.body.split("\n\n")) }));
  return { state: "read", generated_at: typeof parsed.generated_at === "string" ? parsed.generated_at : null, due };
}

/** Everything the To do section shows. A record of approaches that will not read throws. */
export async function buildOutreachView(dirs: ProfileDirs, now: Date = new Date()): Promise<OutreachView> {
  const record = await readOutreachRecord(dirs);
  const sender = await readSender(dirs);
  const [{ notes, unread, counts }, followups] = await Promise.all([buildNotes(dirs, record, sender, now), readDueFollowups(dirs, record, now)]);
  return {
    generated_at: now.toISOString(),
    notes,
    followups: followups.due,
    followups_state: followups.state,
    followups_generated_at: followups.generated_at,
    unread,
    unsigned: sender.name === "",
    counts,
  };
}

export type SentVia = "email" | "phone" | "linkedin";

/**
 * "I sent it" on a note or a follow-up. Refuses one the page is not offering,
 * so a hand-rolled request cannot write arbitrary rows into his record.
 */
export async function markOutreachSent(dirs: ProfileDirs, body: unknown, now: Date = new Date()): Promise<OutreachView> {
  if (!isRecord(body)) throw new OutreachRequestError("Say which draft was sent.");
  const kind = body.kind;
  const jobId = str(body.job_id);
  if ((kind !== "recruiter-note" && kind !== "follow-up") || jobId === "") {
    throw new OutreachRequestError("Name the kind (recruiter-note or follow-up) and the role.");
  }
  const view = await buildOutreachView(dirs, now);
  if (kind === "recruiter-note") {
    const note = view.notes.find((n) => n.job_id === jobId);
    if (note === undefined) throw new OutreachRequestError("There is no note to the recruiter for that role on the page.");
    const via = body.via ?? note.reach;
    if (via !== "email" && via !== "phone" && via !== "linkedin") throw new OutreachRequestError("Say how it was sent: email, phone or linkedin.");
    if (via === "email" && note.to === null) throw new OutreachRequestError("The ad printed no address for that role.");
    if (via === "phone" && note.phone === null) throw new OutreachRequestError("The ad printed no number for that role.");
    if (via === "linkedin" && note.recipient_name === null) throw new OutreachRequestError("The ad named nobody to find on LinkedIn.");
    const source: AddressSource = via === "email" ? "ad" : via;
    await recordApproach(
      dirs,
      {
        kind,
        job_id: jobId,
        employer_key: note.employer_key,
        to: via === "email" ? note.to : null,
        person: note.recipient_name,
        address_source: source,
        sent_on: sydneyDay(now),
      },
      now,
    );
  } else {
    const due = view.followups.find((f) => f.job_id === jobId || f.job_ids.includes(jobId));
    if (due === undefined) throw new OutreachRequestError("There is no follow-up due for that role on the page.");
    await recordApproach(
      dirs,
      {
        kind,
        job_id: due.job_id,
        employer_key: companyKey(due.company),
        to: due.to,
        person: due.recipient_name,
        address_source: due.address_source,
        sent_on: sydneyDay(now),
      },
      now,
    );
  }
  return buildOutreachView(dirs, now);
}

/**
 * "They asked me not to write again." The address must be one the page offers
 * for that role, or one an approach on record went to: the reply asking him
 * to stop usually arrives after the note has left the list.
 */
export async function markOptedOut(dirs: ProfileDirs, body: unknown, now: Date = new Date()): Promise<OutreachView> {
  if (!isRecord(body)) throw new OutreachRequestError("Say who asked.");
  const jobId = str(body.job_id);
  const address = str(body.address).trim().toLowerCase();
  if (jobId === "" || address === "") throw new OutreachRequestError("Name the role and the address.");
  const [view, record] = await Promise.all([buildOutreachView(dirs, now), readOutreachRecord(dirs)]);
  const offered = new Map<string, string>();
  for (const n of view.notes) if (n.job_id === jobId) for (const k of n.opt_out_keys) offered.set(k, n.employer_key);
  for (const f of view.followups) {
    if (f.job_id !== jobId && !f.job_ids.includes(jobId)) continue;
    const key = companyKey(f.company);
    offered.set(f.to, key);
    if (f.recipient_name !== null) offered.set(personOptOutKey(key, f.recipient_name), key);
  }
  for (const a of record.approaches) {
    if (a.job_id !== jobId) continue;
    if (a.to !== null) offered.set(a.to.toLowerCase(), a.employer_key);
    if (a.person !== null) offered.set(personOptOutKey(a.employer_key, a.person), a.employer_key);
  }
  const employerKey = offered.get(address);
  if (employerKey === undefined) throw new OutreachRequestError("That address is not one a draft for this role went or would go to.");
  await recordOptOut(dirs, { address, job_id: jobId, employer_key: employerKey }, now);
  return buildOutreachView(dirs, now);
}
