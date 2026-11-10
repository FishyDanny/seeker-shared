// The thirteen coloured labels, the rules that need no model, and the record.
//
// Step 9d (mail-label.ts) puts one of these labels on each new message in the
// job mailbox, and a star on the ones that ask for something. This file holds
// everything about that which can be decided without a mailbox: which label a
// kind of mail gets, which messages a fixed rule can decide, what is recorded,
// and -- the part that carries the safety argument -- the only two functions
// allowed to build a Himalaya command line.
//
// ## Why a model writes to the mailbox at all
//
// CLAUDE.md said step 9 "writes email-signals.json and nothing else", and it
// still does. On 6 October 2026 an interview invitation arrived at 11:23, the
// sessions filled by 16:42, and step 9 saw it the next morning, in a mailbox
// where 13,838 of 15,826 threads were unread. Danny asked for labels like
// Gmail's own, applied automatically. docs/plans/2026-10-17-mail-labels-design.md
// records the design; the rules it rests on are enforced here:
//
//   - **Two writes and no others.** Copying an Inbox message into one of the
//     seven label folders (Gmail reads an IMAP COPY into a label's folder as
//     adding that label; the message stays in the Inbox, unread) and adding the
//     `flagged` flag (a star). `writeArgs` refuses anything else, and
//     `readArgs` builds only listings and reads. Nothing here can mark a message
//     read, delete, move or expunge it, remove a label or a star, or create a
//     folder.
//   - **Never fight the person.** A message in the record is not touched again,
//     so a label or star somebody removes stays removed.
//   - **No status.** A label is Gmail's record of what kind of mail this is,
//     never Seeker's record of what happened to an application.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import type { SignalKind } from "./email-signals.js";
import { type LabelKind, SCAN_KINDS } from "./mail-classify.js";
import {
  type Envelope,
  NOISE_SUBJECTS,
  SEEK_CONFIRMATION_SUBJECTS,
  SEEK_UNINFORMATIVE_SUBJECTS,
} from "./mail-rules.js";
import { quoteIsVerbatim } from "./mail-text.js";

/**
 * The labels, exactly as they are named in Gmail.
 *
 * The first four were left in the mailbox by a labelling service Danny tried in
 * 2025, already coloured; the last three were created on 17 October 2026 with
 * Gmail's own colour presets (green, light grey, teal). Colours cannot be set
 * over IMAP, so this file names labels and never colours them.
 */
export const LABELS = [
  "1: Job Alerts",
  "2: OA",
  "3: Interviews",
  "4: Rejections",
  "5: Offers",
  "6: Applied",
  "7: Recruiters",
  "8: Replies",
  "9: Updates",
  "10: Opportunities",
  "11: Newsletters",
  "12: Social",
  "13: Account",
] as const;

export type LabelName = (typeof LABELS)[number];

export function isLabelName(value: string): value is LabelName {
  return (LABELS as readonly string[]).includes(value);
}

interface LabelChoice {
  label: LabelName | null;
  /** Starred mail is mail that asks for something, and asks soon. */
  star: boolean;
}

const KIND_LABELS: Record<LabelKind, LabelChoice> = {
  acknowledgement: { label: "6: Applied", star: false },
  assessment: { label: "2: OA", star: true },
  interview: { label: "3: Interviews", star: true },
  offer: { label: "5: Offers", star: true },
  rejection: { label: "4: Rejections", star: false },
  recruiter: { label: "7: Recruiters", star: true },
  // A person writing to you is worth seeing whatever it is about: the Anotec
  // "Can you complete Monday morning?" had no label under the first seven.
  correspondence: { label: "8: Replies", star: true },
  other: { label: "9: Updates", star: false },
  "job-alert": { label: "1: Job Alerts", star: false },
  opportunity: { label: "10: Opportunities", star: false },
  newsletter: { label: "11: Newsletters", star: false },
  social: { label: "12: Social", star: false },
  account: { label: "13: Account", star: false },
  unrelated: { label: null, star: false },
};

export function labelFor(kind: LabelKind): LabelChoice {
  return KIND_LABELS[kind];
}

/**
 * The kinds that start step 9 straight away rather than waiting for its next
 * timer: the ones the To do page lists and a next-steps document is written
 * for. A recruiter's approach is starred in Gmail but matches no application,
 * so there is nothing for step 9 to file it against.
 */
export function isUrgentKind(kind: LabelKind): boolean {
  return kind === "interview" || kind === "assessment" || kind === "offer";
}

/** An envelope as the labeller lists it: the JSON listing carries the RFC Message-ID. */
export interface ListedEnvelope extends Envelope {
  messageId: string | null;
}

/** The decisions a fixed rule can make without reading a body or asking a model. */
export type RuleName =
  | "job-alert"
  | "seek-submitted"
  | "seek-notice"
  | "notification"
  | "newsletter"
  | "own-mail"
  /** LinkedIn's Easy Apply confirmation, "Danny, your application was sent to Hays". */
  | "linkedin-submitted"
  /**
   * No longer produced. From 18 to 20 October 2026 it filed both LinkedIn
   * notices as Updates, and one of them is a rejection; entries recorded under
   * it keep the name.
   */
  | "linkedin-update";

export type RuleDecision =
  | { rule: RuleName; label: LabelName | null }
  /** A SEEK message whose body decides it: its rejection notice is a fixed template. */
  | { rule: "read-seek" }
  /** LinkedIn's "Your application to X at Y": its body says whether it is the rejection template. */
  | { rule: "read-linkedin" }
  /** No rule applies: the model decides. */
  | null;

/**
 * Subjects that are never decided by a rule, whoever sent them.
 *
 * The rules below file mail by its sender and the shape of its subject, and a
 * digest sender or a "new job" subject is usually exactly what it looks like.
 * Usually is not enough when the cost is asymmetric: an offer titled "Your new
 * job offer" filed under Job Alerts without anything reading it is the failure
 * this whole step exists to prevent, and a digest sent to the model costs a
 * fraction of a cent. So anything that might ask for something goes to the
 * model. "Your application" is here because LinkedIn sends application updates
 * ("Your application to Frontend Software Engineer, TikTok") from the same
 * jobs-noreply address as its digests, and the first dry run filed one as a
 * Job Alert.
 */
const NEVER_BY_RULE =
  /\b(?:interview|offer|assessments?|shortlist(?:ed)?|phone screen|screening|invitation|invite|next steps?|congratulations|your application|application (?:update|status|outcome|received))\b/i;

/**
 * Addresses that send nothing but lists of jobs, measured on the mailbox from
 * 13 to 17 October 2026 (214 messages). Narrower than step 9's NOISE_SENDERS on
 * purpose: "indeed" there matches any sender with the word in it, and an
 * employer replying through Indeed's relay is not a job alert.
 */
const ALERT_ADDRESSES = [
  /@(?:match|jobalert)\.indeed\.com$/,
  /^donotreply@jora\.com$/,
  /^noreply@glassdoor\.com$/,
  /^(?:jobs|jobalerts|jobs-listings)-noreply@linkedin\.com$/,
  /^jobs-listings@linkedin\.com$/,
  /@adzuna\./,
  /^hello@getro\.com$/,
  /^mail@gradconnection\.com$/,
];

/** Display names that say what they are. */
const ALERT_NAMES = /\bjob alerts?\b/i;

/** The part before the @ of an address no person types at: "noreply", "messages-noreply", "alerts". */
const AUTOMATED_LOCAL_PART = /(?:^|[-_.])(?:no-?reply|donotreply|do-not-reply|notifications?|alerts?|news|updates)(?:$|[-_.+])/;

/** Social notifications: somebody posted, viewed, congratulated. Not about any application. */
const NOTIFICATION_ADDRESSES = [/^notifications-noreply@linkedin\.com$/, /^updates-noreply@linkedin\.com$/];

function addressOf(env: Envelope): string {
  return (env.address ?? "").trim().toLowerCase();
}

/**
 * What a fixed rule can decide about a message from its envelope.
 *
 * Order matters and is the argument:
 *
 *   1. this system's own mail is left alone;
 *   2. SEEK's fixed templates are read as templates (`6: Applied`, or a
 *      notice that says nothing about the candidate);
 *   3. other mail from SEEK's own domain has its body read for the rejection
 *      template, and goes to the model if it is not one;
 *   4. anything whose subject might ask for something goes to the model;
 *   5. then digests, newsletters and social notifications;
 *   6. everything else goes to the model.
 */
export function ruleDecision(env: Envelope): RuleDecision {
  const name = env.from.trim().toLowerCase();
  const address = addressOf(env);
  const subject = env.subject;

  if (name === "seeker" || address.endsWith("@example.com")) {
    return { rule: "own-mail", label: null };
  }

  const fromSeek = /seek/i.test(name) || /(?:^|[@.])seek\.com\.au$/.test(address);
  if (fromSeek && SEEK_CONFIRMATION_SUBJECTS.some((re) => re.test(subject))) {
    return { rule: "seek-submitted", label: "6: Applied" };
  }
  if (fromSeek && SEEK_UNINFORMATIVE_SUBJECTS.some((re) => re.test(subject))) {
    // SEEK's sign-in code is an account notice; the rest (viewed, closed,
    // still accepting) are updates on an application that decide nothing.
    return /\bis your code for seek\b/i.test(subject)
      ? { rule: "seek-notice", label: "13: Account" }
      : { rule: "seek-notice", label: "9: Updates" };
  }

  // Other mail from SEEK's own domain has its body read: the rejection notice
  // is a fixed template ("Application update for ... at ..."), and anything
  // else -- an employer's message relayed through SEEK -- then goes to the
  // model. "SEEK Grad" digests come from gradconnection.com and are decided
  // below with the other digests.
  if (/(?:^|[@.])seek\.com\.au$/.test(address)) return { rule: "read-seek" };

  // LinkedIn's application notices carry one line of plain text, and the model,
  // with nothing to read, called them unrelated. Two of them are fixed
  // templates, decided before the check below sends "your application" on:
  //   - "Danny, your application was sent to Hays" is the Easy Apply
  //     confirmation, so Applied;
  //   - "Your application to Full Stack Engineer at Ridgeway Talent" is, so far,
  //     always the rejection, and its body names the template
  //     (email_jobs_application_rejected_01). The body is read rather than the
  //     subject trusted, so a different notice under the same subject goes to
  //     the model. From 18 to 20 October 2026 a rule filed both as Updates,
  //     and eight rejections were labelled as updates.
  if (address === "jobs-noreply@linkedin.com" && /\byour application was sent to\b/i.test(subject)) {
    return { rule: "linkedin-submitted", label: "6: Applied" };
  }
  if (address === "jobs-noreply@linkedin.com" && /^your application to .+ at .+/i.test(subject.trim())) {
    return { rule: "read-linkedin" };
  }

  if (NEVER_BY_RULE.test(subject)) return null;

  if (ALERT_ADDRESSES.some((re) => re.test(address)) || ALERT_NAMES.test(name)) {
    return { rule: "job-alert", label: "1: Job Alerts" };
  }
  if (AUTOMATED_LOCAL_PART.test(address.split("@")[0] ?? "") && NOISE_SUBJECTS.some((re) => re.test(subject))) {
    return { rule: "job-alert", label: "1: Job Alerts" };
  }
  if (/newsletter/.test(name) || /newsletter/.test(address) || /^no-reply@news/.test(address)) {
    return { rule: "newsletter", label: "11: Newsletters" };
  }
  if (NOTIFICATION_ADDRESSES.some((re) => re.test(address)) || / on linkedin$/.test(name)) {
    return { rule: "notification", label: "12: Social" };
  }
  return null;
}

/**
 * The key a message is recorded under.
 *
 * The RFC Message-ID when there is one, because it belongs to the message and
 * survives anything the IMAP server does to its numbering. Without one, the
 * mailbox's own id and the subject together, which is what step 9's `signalId`
 * already uses.
 */
export function entryKey(env: ListedEnvelope): string {
  if (env.messageId !== null && env.messageId.trim() !== "") return `mid:${env.messageId.trim()}`;
  const digest = createHash("sha1").update(`${env.id}|${env.subject}`).digest("hex").slice(0, 16);
  return `uid:${digest}`;
}

/** What decided an entry: a rule, SEEK's template, or a model's name. */
export type EntryKind = LabelKind | RuleName;

/**
 * `done`: decided, and whatever it decided was applied. Never touched again.
 * `pending`: decided nothing usable yet, or decided and could not be applied;
 * the next run tries again. `gave-up`: three attempts without a usable answer.
 */
export type EntryState = "done" | "pending" | "gave-up";

export interface MailLabelEntry {
  /** The mailbox's own id (an IMAP UID in the Inbox) when it was recorded. */
  uid: string;
  message_id: string | null;
  received_at: string;
  from: string;
  subject: string;
  kind: EntryKind | null;
  /** `rule:<name>`, `seek-template`, `linkedin-template`, or the model that answered. */
  decided_by: string | null;
  label: LabelName | null;
  starred: boolean;
  /** The sentence the model decided on, verbatim from the message. */
  quote: string | null;
  decided_at: string;
  attempts: number;
  state: EntryState;
  /** Why an entry is not done, in words. */
  note?: string;
  /** The label set it was decided under; absent means the first, of seven. */
  taxonomy?: number;
  /**
   * What the model answered when its quote could not be found in the message,
   * on an entry that is therefore not done. Not a decision -- nothing is
   * applied on it -- but the To do page lists an unverified interview,
   * assessment or offer, because one given up in silence is the failure this
   * step exists to prevent.
   */
  claimed_kind?: LabelKind;
}

/**
 * The label set in force. 1 was the first seven labels (17 October 2026); 2
 * added Replies, Updates, Opportunities, Newsletters, Social and Account (18
 * October); 3 filed LinkedIn's one-line application notices as Updates by
 * rule, after the first re-decision left 29 of them and their kind
 * unlabelled; 4 let a routine kind's subject stand as its quote
 * (subjectMayProve) and retried what had been given up; 5 (20 October)
 * gave the model a job-alert answer, read LinkedIn's rejection template, and
 * re-asked once when a quote was not in the message -- Brightside Sales Company's
 * shortlist and phone call had been given up over a corrected typo. A message decided
 * under an older set and given NO label, or given up, is decided
 * once more under this one -- it has no label anybody could have removed, so
 * that is not fighting the person. A message that carries a label is never
 * touched again, whatever set decided it.
 */
export const TAXONOMY_VERSION = 5;

export interface RunCounts {
  listed: number;
  already_handled: number;
  by_rule: number;
  sent_to_model: number;
  labelled: Partial<Record<LabelName, number>>;
  starred: number;
  left_unlabelled: number;
  unclassified: number;
  gave_up: number;
  /** Left for the next run because this run's model calls were used up. */
  not_reached: number;
  /** Left because this host has no model to ask. */
  no_model: number;
  /** Left because the message could not be read this run. Not an attempt: nothing was learned. */
  unreadable: number;
  /** Calls the provider did not answer (network, timeout, HTTP error). Not attempts either. */
  model_unavailable: number;
  missing_labels: LabelName[];
}

export function emptyCounts(): RunCounts {
  return {
    listed: 0,
    already_handled: 0,
    by_rule: 0,
    sent_to_model: 0,
    labelled: {},
    starred: 0,
    left_unlabelled: 0,
    unclassified: 0,
    gave_up: 0,
    not_reached: 0,
    no_model: 0,
    unreadable: 0,
    model_unavailable: 0,
    missing_labels: [],
  };
}

export interface MailLabelsFile {
  version: 1;
  slug: string;
  last_run_at: string | null;
  last_error: string | null;
  last_counts: RunCounts | null;
  /** Set when a run labelled something urgent and step 9 has not yet run after it. */
  scan_owed_since: string | null;
  /**
   * Scans started for the owed one that failed. Capped at `MAX_SCAN_ATTEMPTS`:
   * each costs a whole step 9 run, and one retried every fifteen minutes would
   * be a loop that spends money with no stop. Its own timers still run.
   */
  scan_attempts: number;
  entries: Record<string, MailLabelEntry>;
}

export const MAX_SCAN_ATTEMPTS = 3;

export function emptyRecord(slug: string): MailLabelsFile {
  return {
    version: 1,
    slug,
    last_run_at: null,
    last_error: null,
    last_counts: null,
    scan_owed_since: null,
    scan_attempts: 0,
    entries: {},
  };
}

/**
 * A body this short is a notice, not a message: its point is in the subject.
 * Non-space characters, so a body of blank lines counts as empty.
 */
const SHORT_BODY_CHARS = 200;

/**
 * The text a quote must appear in.
 *
 * The body, unless the body is only a line or two: then the subject too,
 * because a calendar invitation or a booking confirmation carries its point
 * there. "Pre-screen with ORBIT - Customer Service Traineeship" (a phone
 * interview on 8 October 2026) had an empty body; "Sam Example - Phone Screening
 * with Northbeam Solutions" had one line about a bookings page. A real message
 * runs longer, and there a subject that merely mentions an interview
 * ("Interview tips for graduates", over a newsletter) must not stand in for
 * what the message says. Step 9 and step 9d both check against this, so an
 * answer one accepts the other accepts.
 */
/**
 * Kinds whose label marks a message as routine, and is starred for none of
 * them. For these the subject may stand as the quote whatever the body holds:
 * "22 people viewed your profile" is the honest proof that a LinkedIn notice
 * is social, though its body only says "22 profile views". The kinds that
 * star or that a person acts on -- interview, assessment, offer, rejection,
 * recruiter, a reply -- keep the stricter evidenceText, so "Interview tips for
 * graduates" over a newsletter's long body still cannot make an interview.
 */
export function subjectMayProve(kind: LabelKind): boolean {
  return (
    kind === "other" ||
    kind === "job-alert" ||
    kind === "opportunity" ||
    kind === "newsletter" ||
    kind === "social" ||
    kind === "account" ||
    kind === "acknowledgement"
  );
}

export function evidenceText(subject: string, body: string): string {
  return body.replace(/\s+/g, "").length < SHORT_BODY_CHARS ? `${subject}\n${body}` : body;
}

/**
 * The record, or an empty one when there is none yet.
 *
 * Only a missing file is empty. A record that exists and will not parse
 * throws, and the run stops: read as empty, it would re-label every message in
 * the window, including the ones somebody had un-labelled -- the one thing
 * this record exists to prevent. The ledger has the same rule for the same
 * reason (CLAUDE.md, "Nothing may treat an unreadable ledger as an empty one").
 */
export async function readLabelRecord(path: string, slug: string): Promise<MailLabelsFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyRecord(slug);
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} will not parse (${(err as Error).message}); it is not read as empty`);
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { entries?: unknown }).entries !== "object" ||
    (parsed as { entries?: unknown }).entries === null ||
    Array.isArray((parsed as { entries?: unknown }).entries)
  ) {
    throw new Error(`${path} is not a version 1 mail label record; it is not read as empty`);
  }
  const file = parsed as MailLabelsFile;
  return { ...emptyRecord(slug), ...file, slug: file.slug || slug };
}

/** How long an entry is kept: step 9's 120-day window, and ten days' margin. */
export const KEEP_DAYS = 130;

/**
 * Drop entries older than `KEEP_DAYS`.
 *
 * Safe because only the last two days are ever listed on a normal run, so an
 * entry this old can never be met again; it is kept this long only so step 9
 * can reuse its answer across its whole window.
 */
export function pruneEntries(file: MailLabelsFile, now: Date): MailLabelsFile {
  const cutoff = now.getTime() - KEEP_DAYS * 86_400_000;
  const entries: Record<string, MailLabelEntry> = {};
  for (const [key, entry] of Object.entries(file.entries)) {
    const received = Date.parse(entry.received_at);
    const when = Number.isNaN(received) ? Date.parse(entry.decided_at) : received;
    if (Number.isNaN(when) || when >= cutoff) entries[key] = entry;
  }
  return { ...file, entries };
}

export async function writeLabelRecord(path: string, file: MailLabelsFile, now: Date): Promise<void> {
  await writeFileAtomic(path, JSON.stringify(pruneEntries(file, now), null, 1) + "\n");
}

/** The Inbox, by the alias every Himalaya account here defines. */
const INBOX = "Inbox";

export type ReadOp =
  | { op: "list"; since: string; limit: number }
  | { op: "read"; uid: string }
  | { op: "mailboxes" };

export type WriteOp = { op: "label"; uids: string[]; label: string } | { op: "star"; uids: string[] };

/** The most ids one write names. The labeller sends fifty; this is the wall behind it. */
export const MAX_WRITE_IDS = 100;

function assertUid(uid: string): void {
  if (!/^\d+$/.test(uid)) throw new Error(`refusing a mailbox id that is not a number: ${JSON.stringify(uid)}`);
}

function assertUids(uids: string[]): void {
  if (uids.length === 0) throw new Error("refusing a write that names no message");
  if (uids.length > MAX_WRITE_IDS) throw new Error(`refusing a write that names ${uids.length} messages; at most ${MAX_WRITE_IDS}`);
  for (const uid of uids) assertUid(uid);
}

/**
 * The only reads the labeller makes.
 *
 * `message read --raw` does not mark a message read: measured on 17 October
 * 2026 against an unread message in the live mailbox, which stayed unread.
 */
export function readArgs(op: ReadOp): string[] {
  switch (op.op) {
    case "list":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(op.since)) throw new Error(`refusing a listing date that is not YYYY-MM-DD: ${op.since}`);
      if (!Number.isInteger(op.limit) || op.limit < 1) throw new Error(`refusing a listing limit of ${op.limit}`);
      return ["--json", "envelope", "search", "-s", String(op.limit), `after ${op.since}`];
    case "read":
      assertUid(op.uid);
      return ["message", "read", op.uid, "--raw"];
    case "mailboxes":
      return ["--json", "mailbox", "list"];
  }
}

/**
 * The only writes the labeller makes, and the reason this step is safe to run
 * unattended against somebody's mailbox.
 *
 * A label must be one of the seven by exact name -- "Inbox", "[Gmail]/Trash" or
 * a typo are refused, so no argument can turn a COPY into anything but adding
 * one of these labels. A star is the `flagged` flag and nothing else: `seen`,
 * `deleted` and the rest are not reachable from here.
 */
export function writeArgs(op: WriteOp): string[] {
  assertUids(op.uids);
  if (op.op === "label") {
    if (!isLabelName(op.label)) throw new Error(`refusing to copy into a folder that is not one of the seven labels: ${op.label}`);
    return ["message", "copy", "--from", INBOX, "--to", op.label, ...op.uids];
  }
  return ["flag", "add", "--flag", "flagged", ...op.uids];
}

/** What step 9 may take from the record instead of asking the model again. */
export interface ReusedClassification {
  kind: SignalKind;
  quote: string;
  classified_by: string;
}

/**
 * The labeller's answer for a message step 9 is about to classify, when it can
 * stand in for step 9's own.
 *
 * Three conditions, and each closes a way of reusing the wrong answer:
 *
 *   - the same message: by Message-ID when step 9 has one, and the subject
 *     must match too, so a renumbered mailbox cannot hand one message's answer
 *     to another;
 *   - one of step 9's six kinds: `recruiter` and `unrelated` answered a
 *     different question, so step 9 asks its own;
 *   - the quote still verbatim in the body step 9 read, the check step 9
 *     applies to every answer it records.
 */
export function reusableFor(
  file: MailLabelsFile,
  messageId: string | null,
  uid: string,
  subject: string,
  body: string,
): ReusedClassification | null {
  let entry: MailLabelEntry | undefined;
  if (messageId !== null && messageId.trim() !== "") {
    entry = file.entries[`mid:${messageId.trim()}`];
  } else {
    entry = file.entries[entryKey({ id: uid, subject, from: "", date: "", messageId: null })];
  }
  if (entry === undefined || entry.subject !== subject) return null;
  if (entry.state !== "done" || entry.kind === null || entry.quote === null || entry.decided_by === null) return null;
  if (!(SCAN_KINDS as readonly string[]).includes(entry.kind)) return null;
  if (entry.decided_by.startsWith("rule:")) return null;
  if (!quoteIsVerbatim(entry.quote, evidenceText(subject, body))) return null;
  return { kind: entry.kind as SignalKind, quote: entry.quote, classified_by: entry.decided_by };
}
