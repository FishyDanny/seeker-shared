// What the person has to do next: replies to act on, dates in the diary, and
// closing dates. See docs/plans/2026-10-07-todo-design.md.
//
// ## Why this exists, given the parts that already existed
//
// On 7 October 2026 the mailbox held nine replies from one week asking for
// something -- five interview invitations, four assessments -- and none had
// been acted on. They were on the Auto-applied tab, as status proposals among
// 49 rejections and 31 acknowledgements, under a badge that counted all of
// them alike. The diary and the closing-date reminders already existed. What
// was missing was one list saying "this needs you" that keeps saying it until
// the person has dealt with it.
//
// ## Nothing here clears an item but the person
//
// A role's replies stay listed until the person records something for that
// role after the newest of them: a change to its diary, a reply marked not a
// task, or an outcome status. All three are clicks, and all three count from
// when they were made, so a newer message reopens the item. Nothing here
// infers that something was dealt with, nothing reads a date out of an email,
// and nothing is produced by silence -- there is no item meaning "no reply".
//
// What this cannot promise is that a reply stays in `email-signals.json`.
// `email-scan.ts` rewrites it every run from a window reaching back 120 days
// at most and classifies every reply afresh, so a reply older than that, or
// one relabelled as an acknowledgement, leaves this list with nobody acting.
// The page says so. Keeping a copy of past signals here would be a second
// record of the mailbox, which is the thing the rest of this repository is
// written against.
//
// `replies-handled.json` is the person's own record of which replies they
// marked, owned by the dashboard like `stages.json` and held back by
// `sync-pi.mjs`. Only a missing file is an empty record: reading a broken one
// as empty would bring back every reply they dismissed.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { awaitingUnreadable, loadAwaitingAnswers, type AwaitingView } from "./awaiting-answers.js";
import { acquireLock } from "./file-lock.js";
import type { ProfileDirs } from "./profiles.js";
import { buildReminders, type RemindersView } from "./reminders.js";
import { loadTimelines, upcoming, type UpcomingStage } from "./stages.js";
import { listJobs, readAllOverrides } from "./store.js";
import { JOB_STATUSES, TERMINAL_STATUSES, type JobStatus } from "./types.js";

/**
 * The kinds of reply that ask the person for something.
 *
 * `other` is here because a reply that says none of the named things may still
 * need an answer, and a misread one costs a single "Not a task" click. An
 * acknowledgement or a rejection asks for nothing, so neither makes an item on
 * its own -- though either is shown on an item another reply made.
 */
const ACTION_KINDS: ReadonlySet<string> = new Set(["assessment", "interview", "offer", "other"]);

export const HANDLED_HOWS = ["not-a-task", "dealt-with"] as const;
export type HandledHow = (typeof HANDLED_HOWS)[number];

interface HandledEntry {
  how: HandledHow;
  at: string;
}

interface HandledFile {
  handled: Record<string, HandledEntry>;
}

/** One message, as `email-signals.json` holds it. */
interface SignalRecord {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  quote: string;
  match: string;
  job_id: string | null;
  proposed_status: JobStatus | null;
  company?: string;
  role?: string;
}

export interface TodoSignal {
  id: string;
  kind: string;
  received_at: string;
  from: string;
  subject: string;
  /** The employer's own sentence, verbatim. */
  quote: string;
  match: string;
  proposed_status: JobStatus | null;
}

export interface ReplyItem {
  /** `job:<id>` for a role's replies, `signal:<id>` for a reply matched to none. */
  key: string;
  job_id: string | null;
  /**
   * Whether the role has an evaluation on this board.
   *
   * The mailbox matches replies against the submission ledger, and a ledger
   * entry for an application recorded from SEEK's own activity page has a key
   * like `imported:seek:93511416` and no evaluation. Such a role has no page,
   * no diary and no status to record against -- the job-id guard refuses its
   * key on every route -- so it is cleared the way an unmatched reply is.
   */
  on_board: boolean;
  company: string;
  job_title: string;
  /** The role's current status; null when the role is not on the board. */
  status: JobStatus | null;
  /**
   * The proposal of the newest message in the window that makes one, offered
   * only when it differs from the status. Acknowledgements propose nothing, so
   * one arriving after an interview invitation does not hide its proposal.
   */
  proposed_status: JobStatus | null;
  /** Every message since the person last recorded something, newest first. */
  signals: TodoSignal[];
  latest_at: string;
  /**
   * The key of the next-steps document `pipeline/src/prep-docs.ts` wrote for
   * this reply, read by `GET /api/prep/:key`; null when none is on disk.
   */
  prep: string | null;
}

/**
 * The prep document key for a reply matched to no role. Mirrors `unmatchedKey`
 * in `pipeline/src/prep-docs.ts`.
 */
export function prepKeyForSignal(signalId: string): string {
  return `mail-${signalId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 190)}`;
}

/** The prep documents on disk, by key. Absent directory: none. */
async function prepKeys(dirs: ProfileDirs): Promise<Set<string>> {
  try {
    return new Set((await readdir(join(dirs.syncRoot, "prep"))).filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3)));
  } catch {
    return new Set();
  }
}

export interface MailboxState {
  /** `never`: no record of the mailbox exists. `unreadable`: one exists and will not parse. */
  state: "read" | "never" | "unreadable";
  scanned_at: string | null;
}

/**
 * Whether the mail labeller (pipeline step 9d) is running, from its own record.
 *
 * `never`: no record, which is ordinary for a profile whose mailbox it does not
 * label. `ran`: its last run and that run's error, if any. `unreadable`: a
 * record exists and will not parse -- which also stops the labeller itself, so
 * it is worth saying here rather than looking like a quiet inbox.
 */
export interface LabellerState {
  state: "ran" | "never" | "unreadable";
  last_run_at: string | null;
  last_error: string | null;
  /** Mail it read as asking for something and could not check: no label, no star, listed here instead. */
  unverified: UnverifiedMessage[];
}

/**
 * A message the labeller's model read as an interview, an assessment or an
 * offer, whose quote was not in the message, so nothing was applied to it.
 *
 * Added 20 October 2026. One employer's shortlist and phone call was
 * given up after three runs over a typo the model corrected in its quote, with
 * no label, no star and nothing anywhere saying so -- the failure step 9d
 * exists to prevent, arrived at by a check doing its job. The check stays; the
 * silence goes. Shown as a pointer to the message, never as a reply: the
 * reading is unchecked, so it is not counted in `needs_you` and its quote is
 * not shown.
 */
export interface UnverifiedMessage {
  received_at: string;
  from: string;
  subject: string;
  read_as: "interview" | "assessment" | "offer";
}

const UNVERIFIED_KINDS: ReadonlySet<string> = new Set(["interview", "assessment", "offer"]);

/** How far back an unverified message is listed: a fortnight, as the To do page's replies are read. */
const UNVERIFIED_DAYS = 14;

/**
 * What step 9f (`pipeline/src/followups.ts`) last wrote: the drafts a person
 * could send. Counts only; the drafts themselves are in `followups.md`, which
 * is a document for a person and not a thing this view re-renders. Null when
 * the step has never run for the profile, which is not the same as nothing
 * to follow up.
 */
export interface FollowupsSummary {
  generated_at: string;
  /** Replies that ask for something, with nothing recorded since. */
  act: number;
  /** Named replies gone quiet, past their due date. */
  chase_due: number;
  chase_waiting: number;
  /** Applications with only SEEK's confirmation, or nothing, to show for them. */
  no_channel: number;
  /** Where the drafts are, relative to the profile's sync directory. */
  file: string;
}

export interface TodoView {
  generated_at: string;
  mailbox: MailboxState;
  labeller: LabellerState;
  replies: ReplyItem[];
  /** Every expected date in the diary, past ones included. */
  diary: UpcomingStage[];
  reminders: RemindersView;
  followups: FollowupsSummary | null;
  /**
   * Form questions holding prepared applications back (awaiting-answers.ts).
   * Not in `needs_you`, as the hand-over list is not: that count stays replies
   * and near diary dates, so the badge, the Today line and the email's subject
   * keep agreeing with each other.
   */
  awaiting: AwaitingView;
  /**
   * One number for the badge, the Today line and the page, so they cannot
   * disagree: replies to act on and diary dates up to tomorrow.
   *
   * Reminders are listed on the page and not counted. On the Pi on 7 October
   * 2026 sixty overdue follow-up emails, the oldest 63 days, made this read 68
   * over eight interview and assessment replies -- the badge that counts
   * everything alike, which is what this page was built to replace.
   */
  needs_you: number;
  counts: { replies: number; diary: number };
}

/** A request this refuses on its merits, as opposed to a file that failed. */
export class TodoRequestError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function signalsPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "email-signals.json");
}

function handledPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "replies-handled.json");
}

/**
 * The labeller's last run, and the messages it could not check. Replies are
 * still listed from email-signals.json alone, as they always have been: the
 * labeller's entries are the pipeline's record of the mailbox, and only an
 * unverified interview, assessment or offer is read out of them.
 */
async function readLabeller(dirs: ProfileDirs, now: Date): Promise<LabellerState> {
  let text: string;
  try {
    text = await readFile(join(dirs.syncRoot, "mail-labels.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "never", last_run_at: null, last_error: null, unverified: [] };
    console.error("[todo] mail-labels.json could not be read:", err);
    return { state: "unreadable", last_run_at: null, last_error: null, unverified: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "unreadable", last_run_at: null, last_error: null, unverified: [] };
  }
  if (!isRecord(parsed)) return { state: "unreadable", last_run_at: null, last_error: null, unverified: [] };
  return {
    state: "ran",
    last_run_at: typeof parsed.last_run_at === "string" ? parsed.last_run_at : null,
    last_error: typeof parsed.last_error === "string" && parsed.last_error !== "" ? parsed.last_error : null,
    unverified: unverifiedOf(parsed.entries, now),
  };
}

/** Entries not done whose model read them as an interview, an assessment or an offer, newest first. */
export function unverifiedOf(entries: unknown, now: Date): UnverifiedMessage[] {
  if (!isRecord(entries)) return [];
  const cutoff = now.getTime() - UNVERIFIED_DAYS * 86_400_000;
  const out: UnverifiedMessage[] = [];
  for (const entry of Object.values(entries)) {
    if (!isRecord(entry) || entry.state === "done") continue;
    const kind = entry.claimed_kind;
    if (typeof kind !== "string" || !UNVERIFIED_KINDS.has(kind)) continue;
    const received = time(str(entry.received_at));
    if (received < cutoff) continue;
    out.push({
      received_at: str(entry.received_at),
      from: str(entry.from),
      subject: str(entry.subject),
      read_as: kind as UnverifiedMessage["read_as"],
    });
  }
  return out.sort((a, b) => time(b.received_at) - time(a.received_at));
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * The follow-ups step's last word. Absent means the step has not run, and is
 * reported as null rather than as zeros; a file that will not parse is logged
 * and reported the same way, because a broken file is not "nothing to send".
 */
async function readFollowups(dirs: ProfileDirs): Promise<FollowupsSummary | null> {
  let text: string;
  try {
    text = await readFile(join(dirs.syncRoot, "followups.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error("[todo] followups.json could not be read:", err);
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    console.error(`[todo] followups.json for ${dirs.slug} will not parse: ${(err as Error).message}`);
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.counts) || typeof parsed.generated_at !== "string") return null;
  const counts = parsed.counts;
  return {
    generated_at: parsed.generated_at,
    act: num(counts.act),
    chase_due: num(counts.chase_due),
    chase_waiting: num(counts.chase_waiting),
    no_channel: num(counts.no_channel),
    file: "followups.md",
  };
}

function asStatus(value: unknown): JobStatus | null {
  return typeof value === "string" && (JOB_STATUSES as string[]).includes(value) ? (value as JobStatus) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Built field by field, so nothing the file carries beyond these reaches a client. */
function coerceSignal(raw: unknown): SignalRecord | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const receivedAt = str(raw.received_at);
  if (id === "" || Number.isNaN(Date.parse(receivedAt))) return null;
  return {
    id,
    received_at: receivedAt,
    from: str(raw.from),
    subject: str(raw.subject),
    kind: str(raw.kind),
    quote: str(raw.quote),
    match: str(raw.match),
    job_id: typeof raw.job_id === "string" && raw.job_id !== "" ? raw.job_id : null,
    proposed_status: asStatus(raw.proposed_status),
    company: str(raw.company),
    role: str(raw.role),
  };
}

interface SignalsRead {
  mailbox: MailboxState;
  signals: SignalRecord[];
}

/**
 * The mailbox's record. Absent and broken are kept apart, because the first
 * means nobody has read the mailbox and the second means somebody should look
 * -- and neither may be drawn as an empty list.
 */
async function readSignals(dirs: ProfileDirs): Promise<SignalsRead> {
  let text: string;
  try {
    text = await readFile(signalsPath(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { mailbox: { state: "never", scanned_at: null }, signals: [] };
    }
    console.error("[todo] email-signals.json could not be read:", err);
    return { mailbox: { state: "unreadable", scanned_at: null }, signals: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    console.error(`[todo] email-signals.json for ${dirs.slug} will not parse: ${(err as Error).message}`);
    return { mailbox: { state: "unreadable", scanned_at: null }, signals: [] };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.signals)) {
    return { mailbox: { state: "unreadable", scanned_at: null }, signals: [] };
  }
  const signals = parsed.signals.map(coerceSignal).filter((s): s is SignalRecord => s !== null);
  const scannedAt = typeof parsed.scanned_at === "string" ? parsed.scanned_at : null;
  return { mailbox: { state: "read", scanned_at: scannedAt }, signals };
}

/** The person's marks. Only a missing file is an empty record. */
async function readHandled(dirs: ProfileDirs): Promise<HandledFile> {
  let text: string;
  try {
    text = await readFile(handledPath(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { handled: {} };
    throw err;
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !isRecord(parsed.handled)) {
    throw new Error(`${handledPath(dirs)} has no handled map`);
  }
  return { handled: parsed.handled as Record<string, HandledEntry> };
}

function time(iso: string | undefined): number {
  if (iso === undefined) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function toView(s: SignalRecord): TodoSignal {
  return {
    id: s.id,
    kind: s.kind,
    received_at: s.received_at,
    from: s.from,
    subject: s.subject,
    quote: s.quote,
    match: s.match,
    proposed_status: s.proposed_status,
  };
}

function newestFirst(a: SignalRecord, b: SignalRecord): number {
  return time(b.received_at) - time(a.received_at);
}

export async function buildTodo(dirs: ProfileDirs, now: Date = new Date()): Promise<TodoView> {
  const [read, handled, timelines, jobs, overrides, reminders, labeller, followups, awaiting] = await Promise.all([
    readSignals(dirs),
    readHandled(dirs),
    loadTimelines(dirs),
    listJobs(dirs),
    readAllOverrides(dirs),
    buildReminders(dirs),
    readLabeller(dirs, now),
    readFollowups(dirs),
    loadAwaitingAnswers(dirs, now).catch((err: unknown) => {
      console.error(`[todo] the questions waiting for ${dirs.slug} could not be read:`, err);
      return awaitingUnreadable();
    }),
  ]);
  const preps = await prepKeys(dirs);
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const terminal: ReadonlySet<string> = new Set(TERMINAL_STATUSES);

  const replies: ReplyItem[] = [];
  const byRole = new Map<string, SignalRecord[]>();
  for (const signal of read.signals) {
    if (signal.job_id === null) {
      // A reply matched to no role has nowhere to record a stage or a status,
      // so it is open until the person marks it.
      if (!ACTION_KINDS.has(signal.kind) || handled.handled[signal.id] !== undefined) continue;
      replies.push({
        key: `signal:${signal.id}`,
        job_id: null,
        on_board: false,
        company: signal.company || signal.from,
        job_title: signal.role || signal.subject,
        status: null,
        proposed_status: null,
        signals: [toView(signal)],
        latest_at: signal.received_at,
        prep: preps.has(prepKeyForSignal(signal.id)) ? prepKeyForSignal(signal.id) : null,
      });
      continue;
    }
    const list = byRole.get(signal.job_id) ?? [];
    list.push(signal);
    byRole.set(signal.job_id, list);
  }

  for (const [jobId, all] of byRole) {
    // The last thing the person recorded for this role. Each counts from when
    // it was made, so a message arriving afterwards is news again.
    const override = overrides[jobId];
    const marks = all.map((s) => time(handled.handled[s.id]?.at));
    const since = Math.max(
      time(timelines[jobId]?.updated_at),
      ...marks,
      override !== undefined && terminal.has(override.status) ? time(override.updated_at) : Number.NEGATIVE_INFINITY,
    );
    const open = all.filter((s) => time(s.received_at) > since).sort(newestFirst);
    if (!open.some((s) => ACTION_KINDS.has(s.kind))) continue;

    const role = byId.get(jobId);
    const newest = open[0];
    if (newest === undefined) continue;
    const status = role?.status ?? null;
    const proposal = open.find((s) => s.proposed_status !== null)?.proposed_status ?? null;
    replies.push({
      key: `job:${jobId}`,
      job_id: jobId,
      on_board: role !== undefined,
      company: role?.company ?? (newest.company || newest.from),
      job_title: role?.job_title ?? (newest.role || jobId),
      status,
      // Only a role on the board has a status to set.
      proposed_status: role !== undefined && proposal !== status ? proposal : null,
      signals: open.map(toView),
      latest_at: newest.received_at,
      prep: preps.has(jobId) ? jobId : null,
    });
  }
  replies.sort((a, b) => time(b.latest_at) - time(a.latest_at));

  const titles = new Map(jobs.map((j) => [j.id, { title: j.job_title, company: j.company }]));
  const diary = await upcoming(dirs, titles);
  // Today, tomorrow, or already past: the dates that need something now
  // rather than something in the next fortnight.
  const nearDiary = diary.filter((d) => d.days_away <= 1).length;

  return {
    generated_at: now.toISOString(),
    mailbox: read.mailbox,
    labeller,
    replies,
    diary,
    reminders,
    followups,
    awaiting,
    needs_you: replies.length + nearDiary,
    counts: { replies: replies.length, diary: nearDiary },
  };
}

/**
 * Record that the person marked these replies, and return the list as it now
 * stands.
 *
 * Refuses an id the mailbox never held, so a hand-rolled request cannot write
 * arbitrary keys into the person's own file -- the position `employers-edit.ts`
 * takes about an entry discovery did not return.
 */
export async function markHandled(
  dirs: ProfileDirs,
  signalIds: unknown,
  how: unknown,
  now: Date = new Date(),
): Promise<TodoView> {
  if (typeof how !== "string" || !(HANDLED_HOWS as readonly string[]).includes(how)) {
    throw new TodoRequestError(`Say how it was handled: ${HANDLED_HOWS.join(" or ")}.`);
  }
  if (!Array.isArray(signalIds) || signalIds.length === 0 || !signalIds.every((s) => typeof s === "string" && s !== "")) {
    throw new TodoRequestError("Name at least one reply.");
  }
  const ids = [...new Set(signalIds as string[])];
  const read = await readSignals(dirs);
  if (read.mailbox.state !== "read") {
    throw new TodoRequestError("The mailbox record cannot be read, so no reply can be marked against it.");
  }
  const known = new Set(read.signals.map((s) => s.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new TodoRequestError(`Not a reply on record: ${unknown.join(", ")}.`);
  }

  const lock = await acquireLock(`${handledPath(dirs)}.lock`, {
    staleAfterMs: 30_000,
    holder: `server:${process.pid}`,
    // Two tabs marking at once is ordinary, so wait briefly rather than refuse.
    waitMs: 3_000,
  });
  try {
    const file = await readHandled(dirs);
    const at = now.toISOString();
    for (const id of ids) file.handled[id] = { how: how as HandledHow, at };
    await writeFileAtomic(handledPath(dirs), `${JSON.stringify(file, null, 2)}\n`);
  } finally {
    await lock.release();
  }
  return buildTodo(dirs, now);
}
