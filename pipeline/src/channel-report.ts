// W10 -- which way of applying gets replies, by channel and by kind of role.
//
//   npx tsx src/channel-report.ts --profile danny
//
// Writes `sync/<slug>/reports/channel-<date>.md` and prints a summary. Reads
// the submission ledger, `email-signals.json` (replies, SEEK's confirmations
// and its screening feedback) and the person's own statuses; reads one
// evaluation per status-only role for its title. Nothing else is written: no
// policy, no status, no lesson. It reports. A narrowing that follows from it
// is a person's decision, as the rule `outcome-lessons.ts` follows.
//
// Added 16 October 2026, from the rejection diagnosis: about 130 Quick Apply
// sends to software, data, finance and actuarial roles had produced one
// interview, while applications sent to specific employers by hand did better.
// Nothing measured that week to week.
//
// ## Channels
//
// - `autopilot`: the ledger says the policy authorised it (SEEK Quick Apply).
// - `seeker-on-request`: the ledger says the person authorised it and Seeker's
//   driver sent it (no `imported_from`).
// - `hand-over`: "I sent it" on the hand-over list recorded it.
// - `by-hand`: the person sent it some other way -- an imported ledger row,
//   a SEEK confirmation in the mailbox no ledger row has, or a status their
//   own record says means applied (hand-sent.ts's rule).
//
// ## Outcomes
//
// Progressed: an interview, assessment or offer reply, or the person's status
// says Assessment, Interviewing or Offered. Rejected: a rejection reply or a
// Rejected status. Silent: neither, ten days or more after sending, an
// acknowledgement included. Waiting: neither, inside ten days. Silent is an
// analysis bucket and never a status; nothing here writes one.

import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { companyKey, titleKey } from "./apply/ledger.js";
import type { EmailSignal, EmailSignalsFile, MailboxApplication } from "./email-signals.js";
import { sentAt, type StatusOverrideRecord } from "./hand-sent.js";
import { questionFamily } from "./outcome-lessons.js";
import { loadProfile } from "./profile.js";
import { classifyRole } from "./role-families.js";

export type Channel = "autopilot" | "seeker-on-request" | "hand-over" | "by-hand";
export type ChannelOutcome = "progressed" | "rejected" | "silent" | "waiting";

export const CHANNELS: Channel[] = ["autopilot", "seeker-on-request", "hand-over", "by-hand"];

export const CHANNEL_LABEL: Record<Channel, string> = {
  autopilot: "Autopilot (SEEK Quick Apply, the policy authorised it)",
  "seeker-on-request": "Seeker sent it, you authorised it",
  "hand-over": "You sent it from the hand-over list",
  "by-hand": "You sent it another way (seen in the mailbox or your statuses)",
};

/** Days after sending before no reply counts as silent. The diagnosis's window. */
export const SILENT_DAYS = 10;

/** A channel or family with this many sends and none progressed is named. */
export const NAME_AT_SENDS = 30;

/**
 * How the `imported_from` that "I sent it" writes begins (`handSentEntry` in
 * server/src/handovers.ts); server/test/handover-import-drift.test.ts holds them together.
 */
export const HAND_OVER_IMPORT = 'sent by hand, recorded with "I sent it"';

const PROGRESSED_STATUSES = new Set(["Assessment", "Interviewing", "Offered"]);

export interface LedgerRow {
  company: string;
  title: string;
  job_id?: string;
  board_job_id?: string;
  submitted_at: string;
  authorised_by?: string;
  imported_from?: string;
}

/** A role applied to, once, however many records name it. */
export interface SentRole {
  key: string;
  company: string;
  title: string;
  /** yyyy-mm-dd of the first send. */
  sent_on: string;
  channel: Channel;
  family: string;
  outcome: ChannelOutcome;
}

export interface Tally {
  sent: number;
  progressed: number;
  rejected: number;
  silent: number;
  waiting: number;
}

export interface ReportInputs {
  ledger: LedgerRow[];
  signals: EmailSignal[];
  seen: MailboxApplication[];
  overrides: Record<string, StatusOverrideRecord>;
  /** Company and title of each evaluation a status names, by job id. */
  roles: Map<string, { company: string; job_title: string }>;
}

function roleKey(company: string, title: string): string {
  return `${companyKey(company)}|${titleKey(title)}`;
}

function day(value: string): string {
  return value.replace(" ", "T").slice(0, 10);
}

export function channelOf(row: LedgerRow): Channel {
  if (row.authorised_by === "policy") return "autopilot";
  const from = row.imported_from ?? "";
  if (from.startsWith(HAND_OVER_IMPORT)) return "hand-over";
  return from === "" ? "seeker-on-request" : "by-hand";
}

/**
 * Every role sent, with its channel, family and outcome.
 *
 * A role is its employer and title, as the ledger keys it; the first send
 * decides its channel and date. A SEEK confirmation is matched to a ledger row
 * by SEEK's job number, then by employer and title, and adds a role only when
 * no row has it. A status the person set adds a role only when neither does.
 */
export function sentRoles(inputs: ReportInputs, now: Date): SentRole[] {
  interface Draft {
    company: string;
    title: string;
    first: string;
    channel: Channel;
    jobIds: Set<string>;
  }
  const drafts = new Map<string, Draft>();
  const seekIds = new Set<string>();
  const add = (company: string, title: string, at: string, channel: Channel, jobId: string | null): void => {
    const key = roleKey(company, title);
    if (key.startsWith("|") || key.endsWith("|") || day(at) === "") return;
    const d = drafts.get(key);
    if (d === undefined) {
      drafts.set(key, { company, title, first: day(at), channel, jobIds: new Set(jobId ? [jobId] : []) });
      return;
    }
    if (jobId) d.jobIds.add(jobId);
    if (day(at) < d.first) {
      d.first = day(at);
      d.channel = channel;
    }
  };

  for (const row of inputs.ledger) {
    add(row.company, row.title, row.submitted_at, channelOf(row), row.job_id ?? null);
    if (row.board_job_id) seekIds.add(row.board_job_id);
    const imported = row.job_id?.match(/^imported:seek:(\d+)$/)?.[1];
    if (imported) seekIds.add(imported);
  }
  for (const a of inputs.seen) {
    if (a.seek_id !== null && seekIds.has(a.seek_id)) continue;
    if (drafts.has(roleKey(a.company, a.role))) continue;
    add(a.company, a.role, a.received_at, "by-hand", null);
  }
  const ids = new Set([...drafts.values()].flatMap((d) => [...d.jobIds]));
  for (const [id, record] of Object.entries(inputs.overrides)) {
    const at = sentAt(record);
    const facts = inputs.roles.get(id);
    if (at === null || facts === undefined || ids.has(id)) continue;
    if (drafts.has(roleKey(facts.company, facts.job_title))) {
      drafts.get(roleKey(facts.company, facts.job_title))?.jobIds.add(id);
      continue;
    }
    add(facts.company, facts.job_title, at, "by-hand", id);
  }

  const silentBefore = new Date(now.getTime() - SILENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const out: SentRole[] = [];
  for (const [key, d] of drafts) {
    const replies = inputs.signals.filter(
      (s) =>
        (s.job_id !== null && d.jobIds.has(s.job_id)) ||
        (s.role !== undefined && s.company !== null && roleKey(s.company, s.role) === key),
    );
    const statuses = [...d.jobIds].flatMap((id) => {
      const r = inputs.overrides[id];
      if (r === undefined) return [];
      const history = Array.isArray(r.history) ? r.history.map((h) => (h as { status?: unknown }).status) : [];
      return [r.status, ...history].filter((s): s is string => typeof s === "string");
    });
    let outcome: ChannelOutcome;
    if (replies.some((s) => s.kind === "interview" || s.kind === "assessment" || s.kind === "offer") || statuses.some((s) => PROGRESSED_STATUSES.has(s))) {
      outcome = "progressed";
    } else if (replies.some((s) => s.kind === "rejection") || statuses.includes("Rejected")) {
      outcome = "rejected";
    } else {
      outcome = d.first <= silentBefore ? "silent" : "waiting";
    }
    out.push({
      key,
      company: d.company,
      title: d.title,
      sent_on: d.first,
      channel: d.channel,
      family: classifyRole(d.title, d.company).family?.id ?? "none",
      outcome,
    });
  }
  return out.sort((a, b) => b.sent_on.localeCompare(a.sent_on));
}

export function tally(roles: readonly SentRole[]): Tally {
  const t: Tally = { sent: roles.length, progressed: 0, rejected: 0, silent: 0, waiting: 0 };
  for (const r of roles) t[r.outcome] += 1;
  return t;
}

/** Roles first sent on or after `days` days before `now`; all of them for null. */
export function within(roles: readonly SentRole[], days: number | null, now: Date): SentRole[] {
  if (days === null) return [...roles];
  const from = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  return roles.filter((r) => r.sent_on >= from);
}

/**
 * "channel autopilot: 0 progressed in 41 sends" for every channel, family and
 * channel-to-family pair that qualifies. `none` is a title naming no field.
 */
export function namedZeroes(roles: readonly SentRole[], window: string): string[] {
  const out: string[] = [];
  const families = [...new Set(roles.map((r) => r.family))].sort();
  // The pairs too: on 16 October 2026 the autopilot's progress was all in
  // off-target roles, which hides a field it never once got a reply in.
  const groups: Array<[string, SentRole[]]> = [
    ...CHANNELS.map((c): [string, SentRole[]] => [`channel ${c}`, roles.filter((r) => r.channel === c)]),
    ...families.map((f): [string, SentRole[]] => [`family ${f}`, roles.filter((r) => r.family === f)]),
    ...CHANNELS.flatMap((c) =>
      families.map((f): [string, SentRole[]] => [`${c} to ${f}`, roles.filter((r) => r.channel === c && r.family === f)]),
    ),
  ];
  for (const [name, members] of groups) {
    const t = tally(members);
    if (t.sent >= NAME_AT_SENDS && t.progressed === 0) {
      out.push(`${name}: 0 progressed in ${t.sent} sends (${window}; ${t.rejected} rejected, ${t.silent} silent, ${t.waiting} waiting)`);
    }
  }
  return out;
}

/** The screening questions SEEK said failed most often, verbatim, received on or after `from`. */
export function failedQuestions(signals: readonly EmailSignal[], from: string): Array<{ question: string; family: string; count: number }> {
  const counts = new Map<string, number>();
  for (const s of signals) {
    if (s.screening_feedback === undefined || day(s.received_at) < from) continue;
    for (const q of new Set([...s.screening_feedback.no_match, ...s.screening_feedback.partial_match])) {
      counts.set(q, (counts.get(q) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([question, count]) => ({ question, family: questionFamily(question), count }))
    .sort((a, b) => b.count - a.count || a.question.localeCompare(b.question));
}

function row(name: string, t: Tally): string {
  return `| ${name} | ${t.sent} | ${t.progressed} | ${t.rejected} | ${t.silent} | ${t.waiting} |`;
}

const HEAD = ["| | Sent | Progressed | Rejected | Silent | Waiting |", "|---|---|---|---|---|---|"];

/** The whole report as markdown. */
export function renderReport(slug: string, roles: readonly SentRole[], signals: readonly EmailSignal[], scannedAt: string, now: Date): string {
  const lines: string[] = [
    `# Channels and fields, ${slug}, ${now.toISOString().slice(0, 10)}`,
    "",
    `Written by channel-report.ts from the ledger, the mailbox (last read ${scannedAt || "never"}) and your statuses. ` +
      `It changes nothing. Silent means no reply ${SILENT_DAYS} days or more after sending; waiting means inside that.`,
    "",
    "Channels:",
    ...CHANNELS.map((c) => `- \`${c}\`: ${CHANNEL_LABEL[c]}`),
    "",
  ];
  for (const [label, days] of [["Last 7 days", 7], ["Last 30 days", 30], ["Everything on record", null]] as Array<[string, number | null]>) {
    const inWindow = within(roles, days, now);
    lines.push(`## ${label}`, "", "By channel:", "", ...HEAD);
    for (const c of CHANNELS) lines.push(row(c, tally(inWindow.filter((r) => r.channel === c))));
    lines.push(row("all", tally(inWindow)), "", "By kind of role:", "", ...HEAD);
    const families = [...new Set(inWindow.map((r) => r.family))].sort();
    for (const f of families) lines.push(row(f, tally(inWindow.filter((r) => r.family === f))));
    if (days !== 7) {
      lines.push("", "By channel and kind of role:", "", ...HEAD);
      for (const c of CHANNELS) {
        for (const f of families) {
          const t = tally(inWindow.filter((r) => r.channel === c && r.family === f));
          if (t.sent > 0) lines.push(row(`${c} to ${f}`, t));
        }
      }
    }
    lines.push("");
  }

  const named = [...namedZeroes(within(roles, 30, now), "last 30 days"), ...namedZeroes(roles, "everything on record")];
  lines.push("## Nothing progressed", "");
  if (named.length === 0) {
    lines.push(`No channel, kind of role, or channel to a kind of role has ${NAME_AT_SENDS} or more sends with none progressed.`);
  }
  else for (const n of named) lines.push(`- ${n}`);
  lines.push("");

  const from30 = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const failed = failedQuestions(signals, from30).slice(0, 10);
  lines.push("## Screening questions SEEK said failed, last 30 days", "");
  if (failed.length === 0) lines.push("None named in that window.");
  else for (const q of failed) lines.push(`- ${q.count}x "${q.question}" (${q.family})`);
  lines.push("");

  const progressed = roles.filter((r) => r.outcome === "progressed").slice(0, 15);
  lines.push("## What progressed, newest first", "");
  if (progressed.length === 0) lines.push("Nothing on record.");
  else for (const r of progressed) lines.push(`- ${r.sent_on} ${r.company} - ${r.title} (${r.channel}, ${r.family})`);
  lines.push("");
  return lines.join("\n");
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${path} exists and could not be read: ${String(err)}`);
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);
  const now = new Date();

  // An unreadable record stops the run, never reads as empty: a report built on
  // a ledger read as empty would say a channel sent nothing.
  const signalsFile = await readJson<EmailSignalsFile>(join(syncRoot, "email-signals.json"));
  if (signalsFile === null) {
    // Said in the words run-steps.ts reads as SKIPPED. Without the mailbox
    // every outcome would read as silent, which is the claim this must not make.
    console.log(`[channel-report] skipped: no email-signals.json for ${profile.slug}, so no reply is known. Run email-scan first.`);
    return;
  }
  const ledger = (await readJson<{ entries?: LedgerRow[] }>(join(syncRoot, "submission-ledger.json")))?.entries ?? [];
  const overrides = (await readJson<Record<string, StatusOverrideRecord>>(join(syncRoot, "status-overrides.json"))) ?? {};
  const roles = new Map<string, { company: string; job_title: string }>();
  for (const [id, record] of Object.entries(overrides)) {
    if (sentAt(record) === null || !/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id)) continue;
    const job = await readJson<{ company?: unknown; job_title?: unknown }>(join(profile.jobsDir, `${id}.json`)).catch(() => null);
    if (typeof job?.company === "string" && typeof job.job_title === "string") roles.set(id, { company: job.company, job_title: job.job_title });
  }

  const sent = sentRoles(
    { ledger, signals: signalsFile.signals ?? [], seen: signalsFile.applications_seen ?? [], overrides, roles },
    now,
  );
  const report = renderReport(profile.slug, sent, signalsFile.signals ?? [], signalsFile.scanned_at ?? "", now);
  const dir = join(syncRoot, "reports");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `channel-${now.toISOString().slice(0, 10)}.md`);
  await writeFileAtomic(file, report);

  const last30 = within(sent, 30, now);
  console.log(`channel-report [${profile.slug}]: ${sent.length} role(s) sent on record, ${last30.length} in the last 30 days.`);
  for (const c of CHANNELS) {
    const t = tally(last30.filter((r) => r.channel === c));
    if (t.sent > 0) console.log(`  ${c.padEnd(18)} 30d: ${t.sent} sent, ${t.progressed} progressed, ${t.rejected} rejected, ${t.silent} silent, ${t.waiting} waiting`);
  }
  for (const n of [...namedZeroes(last30, "last 30 days"), ...namedZeroes(sent, "everything on record")]) console.log(`  named: ${n}`);
  console.log(`channel-report [${profile.slug}]: wrote ${file}`);
}

// Run only as a script, so the test can import the functions.
if (/[\\/]channel-report\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("channel-report failed:", err);
    process.exit(1);
  });
}
