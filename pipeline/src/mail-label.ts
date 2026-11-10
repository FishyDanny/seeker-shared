// Step 9d -- put a coloured label on new mail in the job mailbox, and a star on
// mail that asks for something.
//
//   npm run mail-label -- --profile danny                 # the last two days
//   npm run mail-label -- --profile danny --then-scan     # and run step 9 if anything urgent landed
//   npm run mail-label -- --profile danny --since 2026-09-01 --max-calls 500
//   npm run mail-label -- --profile danny --dry-run       # decide; label and record nothing
//
// A dry run still asks the model (and its calls are metered in ai-usage.jsonl,
// because they are real spend) and still takes the lock; it writes nothing to
// the mailbox and nothing to mail-labels.json.
//
// Runs every 15 minutes on the Pi (deploy/seeker-mail-label.timer). Each new
// Inbox message gets one of thirteen labels, or none:
//
//   1: Job Alerts       digests, by sender and subject or by the model
//   2: OA               assessments, starred
//   3: Interviews       invitations to talk, starred
//   4: Rejections       SEEK's and LinkedIn's templates without a model, otherwise the model
//   5: Offers           starred
//   6: Applied          SEEK's and LinkedIn's confirmations without a model, otherwise the model
//   7: Recruiters       somebody reaching out first, starred
//   8: Replies          a person writing about work, starred
//   9: Updates          viewed, closed, reminders
//   10: Opportunities   programs, events, hackathons
//   11: Newsletters     newsletters and promotions
//   12: Social          LinkedIn and other social notifications
//   13: Account         sign-in codes, verification, statements
//
// What it may write, and why that is all, is the header of mail-labels.ts. The
// short form: an IMAP copy into one of those thirteen folders, and the flagged
// flag. A message it has recorded is never touched again, so whatever a person
// changes stays changed. It writes no status and nothing the dashboard owns.
//
// When it labels an interview, an assessment or an offer, `--then-scan` runs
// step 9 and then 9c straight away, so the reply reaches the To do page and
// gets its next-steps document within minutes rather than at the next scan.
// On 6 October 2026 an invitation arrived at 11:23 and the sessions it offered
// were full by 16:42; step 9 saw it the next morning.
//
// Exit codes: 0 finished (including a profile skipped because nothing names
// its mailbox), 1 the mailbox or the record failed, 4 another run holds the
// lock.

import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { setUsageContext } from "./ai/usage.js";
import { acquireLock, LockHeldError } from "./apply/file-lock.js";
import { CONFIG } from "./config.js";
import { loadEnv } from "./env.js";
import {
  type Classification,
  type ClassifyOutcome,
  classifyForLabel,
  CLASSIFIER_MODEL,
  type LabelKind,
  type PreviousAnswer,
} from "./mail-classify.js";
import { mailAccountFor } from "./mail-account.js";
import {
  emptyCounts,
  entryKey,
  evidenceText,
  subjectMayProve,
  isUrgentKind,
  MAX_SCAN_ATTEMPTS,
  TAXONOMY_VERSION,
  LABELS,
  labelFor,
  type LabelName,
  type ListedEnvelope,
  type MailLabelEntry,
  type MailLabelsFile,
  readArgs,
  readLabelRecord,
  ruleDecision,
  type RunCounts,
  writeArgs,
  writeLabelRecord,
} from "./mail-labels.js";
import { linkedInRejection, messageText, quoteIsVerbatim, seekTemplate } from "./mail-text.js";
import { modelRoute, NO_ROUTE_DETAIL } from "./model-route.js";
import { ownedSlugs } from "./ownership.js";
import { describeExecError } from "./retry.js";
import { REPO_ROOT, ROOT } from "./paths.js";
import { loadProfile, stripProfileArgs } from "./profile.js";

const execFileAsync = promisify(execFile);

const HIMALAYA = process.env.HIMALAYA_BIN ?? join(homedir(), ".local", "bin", "himalaya.exe");
const HIMALAYA_CONFIG = (process.env.HIMALAYA_CONFIG ?? "").trim();
const MAX_MESSAGE_BYTES = 4_000_000;

/** The most envelopes one run lists. Two days is about 120; a backfill of five weeks about 2,500. */
const LIST_LIMIT = 4000;

/** Model calls per run unless `--max-calls` says otherwise. About fifteen messages a day reach the model. */
export const DEFAULT_MAX_CALLS = 60;

/** Answers that could not be used, after which a message is left alone for good. */
export const MAX_ATTEMPTS = 3;

/** How many messages are read at once: what step 9 uses against this mailbox. */
const READ_CONCURRENCY = 6;

/** What the labeller needs from a mailbox. The real one is Himalaya; a test's is a fake. */
export interface MailClient {
  list(since: string, limit: number): Promise<ListedEnvelope[]>;
  /** The raw message, or "" when it could not be read. */
  read(uid: string): Promise<string>;
  mailboxes(): Promise<string[]>;
  /** Several messages per call: each call is an IMAP login. */
  addLabel(uids: string[], label: LabelName): Promise<void>;
  star(uids: string[]): Promise<void>;
}

/** `previous`, when given, is an answer whose quote was not in the message: see REASK in mail-classify.ts. */
export type Classifier = (
  subject: string,
  from: string,
  body: string,
  previous?: PreviousAnswer,
) => Promise<ClassifyOutcome<LabelKind>>;

/** Rules that leave the decision to the message's body. */
function readsBody(decision: ReturnType<typeof ruleDecision>): boolean {
  return decision !== null && (decision.rule === "read-seek" || decision.rule === "read-linkedin");
}

/**
 * Whether an answer may be applied: a label the model chose is shown in Gmail
 * as the reason to open the message, so it carries the same proof step 9
 * demands -- a sentence that is really in the message. An answer that applies
 * no label needs none, because it changes nothing. The subject stands in only
 * for a routine kind or an empty body; see subjectMayProve and evidenceText.
 */
function quoteHolds(answer: Classification<LabelKind>, subject: string, body: string): boolean {
  if (labelFor(answer.kind).label === null) return true;
  const evidence = subjectMayProve(answer.kind) ? `${subject}\n${body}` : evidenceText(subject, body);
  return quoteIsVerbatim(answer.quote, evidence);
}

export interface LabelOptions {
  since: string;
  maxCalls: number;
  dryRun: boolean;
  now: Date;
  log?: (line: string) => void;
  /** The pause before a failed write is tried once more. Tests pass 0. */
  retryDelayMs?: number;
}

export interface LabelRunResult {
  record: MailLabelsFile;
  counts: RunCounts;
  /** Interviews, assessments and offers labelled this run. */
  urgent: number;
  /** Set when a write to the mailbox failed part-way. The record up to that point is still worth saving. */
  error: string | null;
}

/** What was decided about a message, before anything is applied. */
interface Verdict {
  kind: MailLabelEntry["kind"];
  decided_by: string;
  label: LabelName | null;
  star: boolean;
  quote: string | null;
  urgent: boolean;
}

function when(env: ListedEnvelope): number {
  const t = Date.parse(env.date);
  return Number.isNaN(t) ? Number(env.id) : t;
}

async function readAll(client: MailClient, uids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const queue = [...uids];
  async function worker(): Promise<void> {
    for (let uid = queue.shift(); uid !== undefined; uid = queue.shift()) {
      // Once more on failure, as step 9 does: Himalaya returns a short error
      // object instead of the message often enough to matter.
      const raw = (await client.read(uid)) || (await client.read(uid));
      if (raw !== "") out.set(uid, raw);
    }
  }
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, () => worker()));
  return out;
}

/**
 * One pass over the mailbox.
 *
 * Oldest first, so a run that stops at its model budget leaves the newest mail
 * for the next run fifteen minutes later rather than the oldest for never.
 * Nothing is recorded for a message the run did not reach, so the next run
 * meets it as new.
 */
export async function labelMailbox(
  record: MailLabelsFile,
  client: MailClient,
  classifier: Classifier | null,
  options: LabelOptions,
): Promise<LabelRunResult> {
  const log = options.log ?? (() => undefined);
  const counts = emptyCounts();
  const entries: Record<string, MailLabelEntry> = { ...record.entries };
  const decidedAt = options.now.toISOString();

  const envelopes = (await client.list(options.since, LIST_LIMIT)).sort((a, b) => when(a) - when(b));
  counts.listed = envelopes.length;
  if (envelopes.length >= LIST_LIMIT) {
    // Said, as step 9 says it: the listing is newest first, so what was cut is
    // the oldest mail in the window, and a quiet cut reads as nothing there.
    log(`  the mailbox returned ${LIST_LIMIT} messages, the most one run lists; older mail since ${options.since} was not seen`);
  }
  const available = new Set(await client.mailboxes());
  const missing = new Set<LabelName>(LABELS.filter((l) => !available.has(l)));

  // Decide what each message needs before reading any, so bodies are read in
  // parallel and only for messages a rule cannot settle.
  interface Pending {
    env: ListedEnvelope;
    key: string;
    previous: MailLabelEntry | undefined;
  }
  const work: Pending[] = [];
  for (const env of envelopes) {
    const key = entryKey(env);
    const previous = entries[key];
    // Decided under an older label set with no label applied: decided once
    // more, as if new (see TAXONOMY_VERSION). Anything labelled stays as it is.
    // A message given up under an older set is tried again too: what counts
    // as proof changed with the set (subjectMayProve, 18 October 2026).
    const redecide =
      previous !== undefined &&
      ((previous.state === "done" && previous.label === null) || previous.state === "gave-up") &&
      (previous.taxonomy ?? 1) < TAXONOMY_VERSION;
    if (previous !== undefined && previous.state !== "pending" && !redecide) {
      counts.already_handled += 1;
      continue;
    }
    work.push({ env, key, previous: redecide ? undefined : previous });
  }

  let budget = options.maxCalls;
  const toRead: string[] = [];
  for (const item of work) {
    const decided = item.previous?.kind !== null && item.previous?.kind !== undefined && item.previous.label !== null;
    if (decided) continue;
    const decision = ruleDecision(item.env);
    if (decision !== null && !readsBody(decision)) continue;
    if (decision === null && (classifier === null || budget <= 0)) continue;
    if (decision === null) budget -= 1;
    toRead.push(item.env.id);
  }
  const readTried = new Set(toRead);
  const bodies = await readAll(client, toRead);

  let calls = 0;
  let urgent = 0;
  let error: string | null = null;
  // Set when the provider stops answering. The rest of the run asks nothing
  // more of it: the next run, fifteen minutes on, tries again.
  let modelDown = false;
  // Decisions waiting for their write, applied in batches once every message
  // has been decided (applyQueued).
  const queued: Queued[] = [];

  for (const { env, key, previous } of work) {
    const attempts = previous?.attempts ?? 0;
    let verdict: Verdict | null = null;
    let failure: string | null = null;
    // What the model answered when its quote could not be checked: recorded,
    // never applied (MailLabelEntry.claimed_kind).
    let claimed: LabelKind | null = null;

    // One message that cannot be judged -- a body that will not decode, a
    // template that throws -- is that message's failed attempt, not the end
    // of the run for every message after it. Anybody can send a message.
    try {
      if (previous !== undefined && previous.kind !== null && previous.label !== null && previous.decided_by !== null) {
        // Decided on an earlier run and not applied (a label folder was missing,
        // or the write failed). The decision stands; only the write is retried.
        verdict = {
          kind: previous.kind,
          decided_by: previous.decided_by,
          label: previous.label,
          star: previous.starred,
          quote: previous.quote,
          urgent: previous.kind !== null && isRuleFreeKind(previous.kind) && isUrgentKind(previous.kind),
        };
      } else {
        const decision = ruleDecision(env);
        if (decision !== null && decision.rule !== "read-seek" && decision.rule !== "read-linkedin") {
          verdict = { kind: decision.rule, decided_by: `rule:${decision.rule}`, label: decision.label, star: false, quote: null, urgent: false };
          counts.by_rule += 1;
        } else {
          const raw = bodies.get(env.id);
          const template = raw === undefined ? null : seekTemplate(env.from, env.subject, raw);
          const linkedIn = raw === undefined || decision?.rule !== "read-linkedin" ? null : linkedInRejection(env.address ?? "", raw);
          if (linkedIn !== null) {
            verdict = {
              kind: "rejection",
              decided_by: "linkedin-template",
              label: "4: Rejections",
              star: false,
              quote: linkedIn.quote === "" ? null : linkedIn.quote,
              urgent: false,
            };
            counts.by_rule += 1;
          } else if (template?.kind === "not-progressing") {
            verdict = {
              kind: "rejection",
              decided_by: "seek-template",
              label: "4: Rejections",
              star: false,
              quote: template.quote === "" ? null : template.quote,
              urgent: false,
            };
            counts.by_rule += 1;
          } else if (template?.kind === "submitted") {
            verdict = { kind: "seek-submitted", decided_by: "seek-template", label: "6: Applied", star: false, quote: null, urgent: false };
            counts.by_rule += 1;
          } else if (classifier === null) {
            counts.no_model += 1;
            continue;
          } else if (modelDown || calls >= options.maxCalls) {
            counts.not_reached += 1;
            continue;
          } else if (raw === undefined) {
            // Never read (past this run's budget) is not reached; read and
            // failed is unreadable. Neither is an attempt and neither is
            // recorded: nothing was learned about the message, and counting
            // either towards giving up would abandon mail for an IMAP hiccup.
            if (readTried.has(env.id)) {
              counts.unreadable += 1;
              log(`  unreadable    ${env.from} - ${env.subject.slice(0, 60)}  (left for the next run)`);
            } else {
              counts.not_reached += 1;
            }
            continue;
          } else {
            calls += 1;
            counts.sent_to_model += 1;
            const body = messageText(raw);
            let outcome: ClassifyOutcome<LabelKind>;
            try {
              outcome = await classifier(env.subject, env.from, body);
            } catch (err) {
              outcome = { status: "unavailable", detail: String(err).slice(0, 200) };
            }
            if (outcome.status === "unavailable") {
              counts.model_unavailable += 1;
              modelDown = true;
              log(`  no answer     ${env.from} - ${env.subject.slice(0, 60)}  (${outcome.detail}; the rest waits for the next run)`);
              continue;
            }
            if (outcome.status === "unusable") {
              failure = outcome.detail;
            } else {
              let answer = outcome.classification;
              if (!quoteHolds(answer, env.subject, body) && calls < options.maxCalls) {
                // Asked once more, naming the failure (REASK in mail-classify.ts):
                // a model that tidied a typo quotes the same tidied sentence on
                // every run, so a plain retry never passes. One attempt, two
                // calls. The second answer replaces the first whole and passes
                // the same check or nothing is applied.
                calls += 1;
                let again: ClassifyOutcome<LabelKind>;
                try {
                  again = await classifier(env.subject, env.from, body, { kind: answer.kind, quote: answer.quote });
                } catch (err) {
                  again = { status: "unavailable", detail: String(err).slice(0, 200) };
                }
                if (again.status === "answered") {
                  answer = again.classification;
                } else if (again.status === "unavailable") {
                  counts.model_unavailable += 1;
                  modelDown = true;
                }
              }
              const choice = labelFor(answer.kind);
              if (!quoteHolds(answer, env.subject, body)) {
                failure = `the quote given for "${answer.kind}" is not in the message: ${JSON.stringify(answer.quote.slice(0, 160))}`;
                claimed = answer.kind;
              } else {
                verdict = {
                  kind: answer.kind,
                  decided_by: answer.classified_by,
                  label: choice.label,
                  star: choice.star,
                  quote: answer.quote === "" ? null : answer.quote,
                  urgent: isUrgentKind(answer.kind),
                };
              }
            }
          }
        }
      }

    } catch (err) {
      verdict = null;
      failure = `the message could not be judged: ${String(err).slice(0, 160)}`;
    }

    const base = {
      uid: env.id,
      message_id: env.messageId,
      received_at: env.date,
      from: env.address !== undefined && env.address !== "" ? `${env.from} <${env.address}>` : env.from,
      subject: env.subject,
      decided_at: decidedAt,
      taxonomy: TAXONOMY_VERSION,
    };

    if (verdict === null) {
      const tries = attempts + 1;
      const gaveUp = tries >= MAX_ATTEMPTS;
      counts.unclassified += 1;
      if (gaveUp) counts.gave_up += 1;
      // An interview, assessment or offer that could not be checked is said in
      // capitals: nothing is applied on it, and the To do page lists it, but
      // the journal is where somebody looks when a reply is missing.
      const unverified = claimed !== null && isUrgentKind(claimed) ? ` UNVERIFIED ${claimed.toUpperCase()}` : "";
      log(`  ${gaveUp ? "gave up    " : "unclassified"}${unverified}  ${env.from} - ${env.subject.slice(0, 60)}  (${failure ?? "no answer"})`);
      if (!options.dryRun) {
        entries[key] = {
          ...base,
          kind: null,
          decided_by: null,
          label: null,
          starred: false,
          quote: null,
          attempts: tries,
          state: gaveUp ? "gave-up" : "pending",
          note: failure ?? "no answer",
          ...(claimed !== null ? { claimed_kind: claimed } : {}),
        };
      }
      continue;
    }

    const decidedEntry: MailLabelEntry = {
      ...base,
      kind: verdict.kind,
      decided_by: verdict.decided_by,
      label: verdict.label,
      starred: verdict.star,
      quote: verdict.quote,
      attempts: attempts + 1,
      state: "done",
    };

    if (verdict.label === null) {
      counts.left_unlabelled += 1;
      // Said for the model's answers only: a rule's no-label (a SEEK code, a
      // newsletter) is not worth a line, and the model's "other" is where a
      // real message no label covers would show up.
      if (!verdict.decided_by.startsWith("rule:") && verdict.decided_by !== "seek-template") {
        log(`  (${String(verdict.kind)})`.padEnd(17) + `${env.from} - ${env.subject.slice(0, 60)}`);
      }
      if (!options.dryRun) entries[key] = decidedEntry;
      continue;
    }

    if (missing.has(verdict.label)) {
      if (!counts.missing_labels.includes(verdict.label)) counts.missing_labels.push(verdict.label);
      log(`  missing     ${verdict.label} is not a folder in this mailbox; ${env.subject.slice(0, 50)} waits for it`);
      if (!options.dryRun) {
        entries[key] = { ...decidedEntry, state: "pending", note: `the label "${verdict.label}" does not exist in this mailbox` };
      }
      continue;
    }

    log(
      `  ${verdict.label.padEnd(14)}${verdict.star ? "*" : " "} ${env.from} - ${env.subject.slice(0, 60)}` +
        (verdict.quote !== null && !verdict.decided_by.startsWith("rule:") ? `  "${verdict.quote.slice(0, 90)}"` : ""),
    );
    if (options.dryRun) {
      counts.labelled[verdict.label] = (counts.labelled[verdict.label] ?? 0) + 1;
      if (verdict.star) counts.starred += 1;
      if (verdict.urgent) urgent += 1;
      continue;
    }

    // Decided, and recorded as decided-but-not-applied until the write below
    // lands, so a run that stops part-way leaves a decision the next run
    // applies without asking the model again.
    entries[key] = { ...decidedEntry, state: "pending", note: "decided; the label was not applied yet" };
    queued.push({ key, uid: env.id, label: verdict.label, star: verdict.star, urgent: verdict.urgent, entry: decidedEntry });
  }

  if (!options.dryRun && queued.length > 0) {
    const applied = await applyQueued(client, queued, options.retryDelayMs ?? 10_000, log);
    for (const item of queued) {
      if (applied.labelled.has(item.key)) {
        counts.labelled[item.label] = (counts.labelled[item.label] ?? 0) + 1;
        if (item.urgent) urgent += 1;
        if (!item.star) {
          entries[item.key] = item.entry;
        } else if (applied.starred.has(item.key)) {
          counts.starred += 1;
          entries[item.key] = item.entry;
        } else {
          // Labelled and not yet starred: the next run copies again (a no-op
          // for a label the message has) and stars it.
          entries[item.key] = { ...item.entry, state: "pending", note: "labelled; the star was not applied yet" };
        }
      }
    }
    error = applied.error;
  }

  const next: MailLabelsFile = options.dryRun ? record : { ...record, entries };
  return { record: next, counts, urgent, error };
}

/** A decision waiting for its write. */
interface Queued {
  key: string;
  uid: string;
  label: LabelName;
  star: boolean;
  urgent: boolean;
  entry: MailLabelEntry;
}

/** The most messages one Himalaya command names. */
const BATCH_SIZE = 50;

/**
 * Apply the run's labels and stars, many messages per command.
 *
 * Every Himalaya command is its own process and its own IMAP login. The first
 * catch-up on 17 October 2026 made one per message, about a thousand in half
 * an hour, and Gmail began refusing about one in thirty with nothing on stderr;
 * each refused copy worked by hand a minute later. One command per label per
 * fifty messages is about twenty logins for the same work.
 *
 * Both writes are idempotent -- copying into a label a message already has, or
 * starring a starred message, changes nothing -- so a refused batch is tried
 * twice more after growing pauses, and only then does the run stop, leaving the
 * rest decided and pending.
 */
async function applyQueued(
  client: MailClient,
  queued: Queued[],
  retryDelayMs: number,
  log: (line: string) => void,
): Promise<{ labelled: Set<string>; starred: Set<string>; error: string | null }> {
  const labelled = new Set<string>();
  const starred = new Set<string>();

  const attempt = async (what: string, work: () => Promise<void>): Promise<string | null> => {
    const delays = [retryDelayMs, retryDelayMs * 4];
    for (let tryNo = 0; ; tryNo += 1) {
      try {
        await work();
        return null;
      } catch (err) {
        const said = describeExec(err);
        if (tryNo >= delays.length) return `${what} failed three times: ${said}`;
        log(`  retrying      ${what}  (${said.slice(0, 200)})`);
        await new Promise((resolve) => setTimeout(resolve, delays[tryNo]));
      }
    }
  };

  for (const label of LABELS) {
    const items = queued.filter((q) => q.label === label);
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const batch = items.slice(i, i + BATCH_SIZE);
      const failed = await attempt(`labelling ${batch.length} message(s) ${label}`, () =>
        client.addLabel(batch.map((q) => q.uid), label),
      );
      if (failed !== null) return { labelled, starred, error: failed };
      for (const q of batch) labelled.add(q.key);
    }
  }

  const toStar = queued.filter((q) => q.star && labelled.has(q.key));
  for (let i = 0; i < toStar.length; i += BATCH_SIZE) {
    const batch = toStar.slice(i, i + BATCH_SIZE);
    const failed = await attempt(`starring ${batch.length} message(s)`, () => client.star(batch.map((q) => q.uid)));
    if (failed !== null) return { labelled, starred, error: failed };
    for (const q of batch) starred.add(q.key);
  }
  return { labelled, starred, error: null };
}

/**
 * What a failed Himalaya command said: its stderr when it has any, and
 * otherwise its exit status and the last of its stdout, because the refusals
 * seen on 17 October 2026 left stderr empty.
 */
function describeExec(err: unknown): string {
  const failure = err as { code?: unknown; signal?: unknown; killed?: unknown; stdout?: unknown };
  const parts = [describeExecError(err).split("\n").slice(1).join(" ").trim()];
  if (failure.killed === true) parts.push("killed after its timeout");
  if (typeof failure.code === "number") parts.push(`exit ${failure.code}`);
  if (typeof failure.signal === "string") parts.push(`signal ${failure.signal}`);
  const stdout = typeof failure.stdout === "string" ? failure.stdout.trim() : "";
  if (stdout !== "") parts.push(`stdout: ${stdout.slice(-200)}`);
  const said = parts.filter((p) => p !== "").join("; ");
  return said === "" ? String(err).slice(0, 200) : said.replace(/\s+/g, " ");
}

/** A recorded kind that came from the model or a template rather than a rule name. */
function isRuleFreeKind(kind: NonNullable<MailLabelEntry["kind"]>): kind is LabelKind {
  return ![
    "job-alert",
    "seek-submitted",
    "seek-notice",
    "notification",
    "newsletter",
    "own-mail",
    "linkedin-submitted",
    "linkedin-update",
  ].includes(kind);
}

// ---------------------------------------------------------------------------
// The real mailbox
// ---------------------------------------------------------------------------

/** The part of Himalaya's `--json envelope search` output read here. */
interface JsonEnvelope {
  id?: string | number;
  "message-id"?: string | null;
  subject?: string | null;
  from?: { name?: string | null; email?: string | null }[];
  date?: string | null;
}

interface JsonMailbox {
  name?: string;
  id?: string;
}

/**
 * How long one Himalaya call may take. A hung IMAP connection used to hang the
 * run with it, and a hung run holds its lock -- refreshed by its own heartbeat
 * -- so every later run would exit 4 and log a skip, indefinitely, while the
 * container outlived the unit's timeout. A listing gets longer than a read.
 */
const LIST_TIMEOUT_MS = 180_000;
const CALL_TIMEOUT_MS = 60_000;

export function himalayaClient(account: string): MailClient {
  const run = async (args: string[], timeout = CALL_TIMEOUT_MS): Promise<string> => {
    const configArgs = HIMALAYA_CONFIG === "" ? [] : ["-c", HIMALAYA_CONFIG];
    const { stdout } = await execFileAsync(HIMALAYA, [...configArgs, "-a", account, ...args], {
      maxBuffer: MAX_MESSAGE_BYTES * 4,
      windowsHide: true,
      timeout,
    });
    return stdout;
  };
  return {
    async list(since, limit) {
      const parsed = JSON.parse(await run(readArgs({ op: "list", since, limit }), LIST_TIMEOUT_MS)) as {
        envelopes?: JsonEnvelope[];
      };
      return (parsed.envelopes ?? [])
        .filter((e) => e.id !== undefined)
        .map((e) => ({
          id: String(e.id),
          subject: e.subject ?? "",
          from: e.from?.[0]?.name ?? e.from?.[0]?.email ?? "",
          address: e.from?.[0]?.email ?? undefined,
          date: e.date ?? "",
          messageId: typeof e["message-id"] === "string" && e["message-id"] !== "" ? e["message-id"] : null,
        }));
    },
    async read(uid) {
      try {
        const raw = await run(readArgs({ op: "read", uid }));
        // Himalaya returns a short JSON error object often enough to matter.
        if (raw.length < 400 && raw.trimStart().startsWith("{")) return "";
        return raw;
      } catch {
        return "";
      }
    },
    async mailboxes() {
      const parsed = JSON.parse(await run(readArgs({ op: "mailboxes" }))) as { mailboxes?: JsonMailbox[] };
      return (parsed.mailboxes ?? []).map((m) => m.name ?? m.id ?? "").filter((n) => n !== "");
    },
    async addLabel(uids, label) {
      await run(writeArgs({ op: "label", uids, label }));
    },
    async star(uids) {
      await run(writeArgs({ op: "star", uids }));
    },
  };
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

function arg(name: string, args: string[]): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

/** How far back an ordinary run lists, in days. */
export const WINDOW_DAYS = 2;

/** How far back a run reaches for a message it decided but could not finish. */
export const PENDING_LOOKBACK_DAYS = 14;

/**
 * The listing date for a run with no --since.
 *
 * Two days, or back to the oldest message still pending if that is older --
 * within a fortnight. Without the second part "pending, the next run tries
 * again" was only true for a message under two days old: the first catch-up
 * left Northbeam Solutions' phone-screen booking pending, and every run after it
 * listed a window the booking was no longer in. Himalaya's `after` excludes
 * the day it names, so the date is one day earlier than the oldest wanted.
 */
export function defaultSince(record: MailLabelsFile, now: Date): string {
  const day = 86_400_000;
  const floor = now.getTime() - PENDING_LOOKBACK_DAYS * day;
  let earliest = now.getTime() - WINDOW_DAYS * day;
  for (const entry of Object.values(record.entries)) {
    if (entry.state !== "pending") continue;
    const at = Date.parse(entry.received_at);
    if (Number.isNaN(at) || at < floor) continue;
    if (at < earliest) earliest = at;
  }
  return new Date(earliest - day).toISOString().slice(0, 10);
}

function summary(slug: string, counts: RunCounts, urgent: number, dryRun: boolean): string {
  const labelled = LABELS.map((l) => `${l} ${counts.labelled[l] ?? 0}`).join(", ");
  return (
    `mail-label [${slug}]${dryRun ? " DRY RUN" : ""}: ${counts.listed} listed, ${counts.already_handled} already handled, ` +
    `${counts.by_rule} decided by rule, ${counts.sent_to_model} sent to the model, ${counts.starred} starred, ` +
    `${counts.left_unlabelled} left unlabelled, ${counts.unclassified} unclassified (${counts.gave_up} given up), ` +
    `${counts.not_reached} left for the next run, ${counts.unreadable} unreadable, ` +
    `${counts.model_unavailable} model call(s) unanswered, ${counts.no_model} waiting for a model, ${urgent} urgent. ` +
    `Labelled: ${labelled}.` +
    (counts.missing_labels.length > 0 ? ` Missing label folders: ${counts.missing_labels.join(", ")}.` : "")
  );
}

/**
 * Run one pipeline step for this profile in the same container, and say how it
 * ended.
 *
 * Asynchronously, and that matters: the lock this run holds is kept fresh by a
 * timer in this process, and a synchronous spawn would stop the timer for as
 * long as step 9 takes. Past the lock's fifteen minutes the next run would take
 * it as abandoned, and this one would then write over that one's record.
 */
function runStep(script: string, slug: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("npm", ["run", "--silent", script, "--", "--profile", slug], {
      cwd: join(REPO_ROOT, "pipeline"),
      stdio: "inherit",
      shell: process.platform === "win32",
      env: process.env,
    });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<void> {
  loadEnv();
  const profile = await loadProfile();
  const slug = profile.slug;
  const args = stripProfileArgs();
  const dryRun = args.includes("--dry-run");
  const thenScan = args.includes("--then-scan");
  const now = new Date();
  const sinceArg = arg("since", args);
  const maxCalls = Number(arg("max-calls", args) ?? DEFAULT_MAX_CALLS);
  if (!Number.isInteger(maxCalls) || maxCalls < 0) {
    console.error(`mail-label: --max-calls must be a whole number, not ${arg("max-calls", args)}`);
    process.exit(1);
  }

  // Whose mailbox, said before anything reads it. A profile nothing names is
  // skipped and exits 0, as step 9 does: reading a default mailbox would be
  // reading somebody else's, which mail-account.ts records as the bug it closed.
  const resolved = mailAccountFor(slug);
  if (resolved.account === null) {
    console.log(`[mail-label] skipped: ${resolved.reason}`);
    return;
  }
  const owners = await ownedSlugs(join(ROOT, "config", "users.json"));
  if (!owners.has(slug)) {
    console.log(`[mail-label] skipped: no account owns the profile "${slug}", so its mailbox is not labelled.`);
    return;
  }

  const syncRoot = dirname(profile.jobsDir);
  let lock;
  try {
    lock = await acquireLock(join(syncRoot, ".mail-label.lock"), {
      staleAfterMs: 15 * 60_000,
      holder: `mail-label pid ${process.pid}`,
      onStale: (message) => console.warn(`mail-label: ${message}`),
    });
  } catch (err) {
    if (err instanceof LockHeldError) {
      console.log(`mail-label [${slug}]: another run holds the lock (${err.holder} since ${err.since}); this one stops.`);
      process.exit(4);
    }
    throw err;
  }

  const recordPath = join(syncRoot, "mail-labels.json");
  try {
    const record = await readLabelRecord(recordPath, slug);
    const since = sinceArg ?? defaultSince(record, now);

    const withheld = CONFIG.modelAccess === "claude-code";
    const apiKey = (process.env.OPENAI_API_KEY ?? "").trim();
    let classifier: Classifier | null = null;
    if (withheld) {
      console.log("mail-label: judgement is set to claude-code, so only the rules that need no model are applied.");
    } else if (apiKey === "" && modelRoute(CLASSIFIER_MODEL) === null) {
      console.log(`mail-label: ${NO_ROUTE_DETAIL} Only the rules that need no model are applied.`);
    } else {
      setUsageContext({ profile: slug, step: "mail-label" });
      classifier = (subject, from, body, previous) => classifyForLabel(apiKey, subject, from, body, previous);
    }

    console.log(
      `mail-label [${slug}]: reading account "${resolved.account}" since ${since}, at most ${maxCalls} model call(s)` +
        (dryRun ? ", DRY RUN: nothing is labelled or recorded" : ""),
    );

    let result: LabelRunResult;
    try {
      result = await labelMailbox(record, himalayaClient(resolved.account), classifier, {
        since,
        maxCalls,
        dryRun,
        now,
        log: (line) => console.log(line),
      });
    } catch (err) {
      // The listing or the label folders could not be read. Recorded, so the
      // To do page says the labeller is failing rather than looking idle.
      const message = `the mailbox could not be read: ${String(err).slice(0, 300)}`;
      console.error(`mail-label [${slug}]: ${message}`);
      if (!dryRun) {
        await writeLabelRecord(recordPath, { ...record, last_run_at: now.toISOString(), last_error: message }, now);
      }
      process.exitCode = 1;
      return;
    }

    console.log(summary(slug, result.counts, result.urgent, dryRun));
    if (dryRun) return;

    const freshUrgent = result.urgent > 0 && result.record.scan_owed_since === null;
    const next: MailLabelsFile = {
      ...result.record,
      last_run_at: now.toISOString(),
      last_error: result.error,
      last_counts: result.counts,
      scan_owed_since: freshUrgent ? now.toISOString() : result.record.scan_owed_since,
      scan_attempts: freshUrgent ? 0 : result.record.scan_attempts,
    };
    await writeLabelRecord(recordPath, next, now);
    if (result.error !== null) {
      console.error(`mail-label [${slug}]: ${result.error}`);
      process.exitCode = 1;
    }

    // Step 9, then 9c, for anything urgent this run or one before it that a
    // scan has not yet followed. Kept owed until a scan finishes, so an
    // invitation that landed while the 07:15 scan held its lock is picked up
    // fifteen minutes later rather than at the next timer -- but a scan that
    // fails is retried at most MAX_SCAN_ATTEMPTS times, because each is a whole
    // step 9 run and step 9's own timers will still come.
    if (thenScan && next.scan_owed_since !== null) {
      console.log(`mail-label [${slug}]: something urgent was labelled; running step 9 now.`);
      const scan = await runStep("email-scan", slug);
      // Re-read under the lock rather than writing the copy held since before
      // the scan, so nothing written meanwhile is lost.
      const fresh = await readLabelRecord(recordPath, slug);
      if (scan === 0) {
        const prep = await runStep("prep-docs", slug);
        if (prep !== 0) console.warn(`mail-label [${slug}]: prep-docs exited ${prep}; the reply is on To do without its document.`);
        await writeLabelRecord(recordPath, { ...fresh, scan_owed_since: null, scan_attempts: 0 }, now);
      } else if (scan === 4) {
        console.warn(`mail-label [${slug}]: another scan is running; this one is still owed and the next run tries again.`);
      } else {
        const tries = (fresh.scan_attempts ?? 0) + 1;
        const givingUp = tries >= MAX_SCAN_ATTEMPTS;
        console.warn(
          `mail-label [${slug}]: step 9 exited ${scan} (attempt ${tries} of ${MAX_SCAN_ATTEMPTS})` +
            (givingUp ? "; no more are started for it, and step 9's own timers will read it" : "; the next run tries again"),
        );
        await writeLabelRecord(
          recordPath,
          givingUp ? { ...fresh, scan_owed_since: null, scan_attempts: 0 } : { ...fresh, scan_attempts: tries },
          now,
        );
      }
    }
  } finally {
    await lock.release();
  }
}

// Only when run as a CLI, so a test can import labelMailbox without a mailbox.
if (process.argv[1] !== undefined && /mail-label\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("mail-label failed:", err);
    process.exit(1);
  });
}
