// A daily digest of what the mailbox found, per account.
//
// Email signals are found by the nightly run and then wait to be discovered. For
// one person who checks daily that is fine. For several people sharing one
// install, some of whom will forget it exists for a week, an interview
// invitation noticed four days late is a real cost.
//
// ## The rule this must not break, and does not
//
// Step 9 reports; it does not decide. `email-scan.ts` writes
// `email-signals.json` and nothing else, and no future version may touch
// `status-overrides.json`. A notification is a report and is squarely inside
// that — but there is one specific thing a notification can do that the
// dashboard cannot, and it is forbidden here explicitly:
//
// **No status change is reachable from a digest.** No action link, no token, no
// one-click "mark as rejected". A status change made from an email is a status
// change made by somebody who has not read the message, and the whole reason the
// dashboard shows the employer's own sentence beside the proposal is that
// somebody reads it before clicking. An email that shortcuts that has moved the
// decision from the operator to the classifier.
//
// The digest therefore contains exactly one kind of link: the dashboard.
//
// ## What is here and what is not
//
// This module **builds** a digest. It does not send one. Sending needs a
// transport and a sender address, which are host configuration, and the two are
// separated for the reason `docs/auto-apply.md` separates a plan from a
// submission: building is safe to run anywhere, repeatedly, with nothing at
// stake, and the irreversible half should be small enough to read in one sitting.
//
// With no transport configured, `planDigests` still runs and reports what it
// would send. That is the same shape as `skipped_no_letter` — the work is done,
// the result waits for the missing piece, and nothing pretends it happened.

import { readFile } from "node:fs/promises";
import { renderNight, summariseNight } from "./night-summary.js";
import { join } from "node:path";
import { coerceNotify, type NotifyPrefs, type StoredUser } from "./auth.js";
import { listHandovers, topHandovers, type HandoverItem } from "./handovers.js";
import { profileDirs, listProfiles } from "./profiles.js";

/** One signal as `email-signals.json` records it. Read-only here. */
export interface StoredSignal {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  /** The employer's own sentence. The reason a digest is worth reading. */
  quote: string;
  job_id: string | null;
  match: string;
  company: string | null;
  proposed_status: string | null;
}

interface SignalsFile {
  slug?: unknown;
  scanned_at?: unknown;
  signals?: unknown;
}

/** One account's digest, built and ready to send. */
export interface Digest {
  /**
   * `signals` is the per-account digest of what employers wrote. `night` is
   * the operator's, listing every profile's last run and why nothing was sent
   * -- the message that used to not exist, so a night that failed was found
   * days later by looking at somebody's empty board. A night digest moves no
   * high-water mark.
   */
  kind: "signals" | "night" | "evening";
  username: string;
  /** Where it would go. Null when the account has recorded no address. */
  to: string | null;
  subject: string;
  /** Plain text. Deliberately not HTML: see the note on links above. */
  body: string;
  /** How many signals it covers, and over which profiles. */
  signals: number;
  profiles: string[];
  /** The most recent signal in it, which becomes the next high-water mark. */
  newest: string;
}

/** Why an account got no digest. Each is a distinct situation, never merged. */
export type SkipReason =
  | "not_opted_in"
  | "no_address"
  | "no_profiles"
  | "nothing_new"
  | "unreadable";

export interface DigestPlan {
  digests: Digest[];
  skipped: Array<{ username: string; reason: SkipReason; detail?: string }>;
  /** True when a transport is configured on this host. */
  transport: boolean;
}

/**
 * Read an account's preferences, defaulting to off at every step.
 *
 * The interface and the coercion live in auth.ts, beside the record they are
 * part of, because `coerceUser` builds field by field and a preference it does
 * not know about is dropped on the next save.
 */
export function readNotifyPrefs(user: StoredUser): NotifyPrefs {
  return coerceNotify(user.notify) ?? { signals: false, email: null };
}

function coerceSignal(value: unknown): StoredSignal | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.quote !== "string") return null;
  if (typeof r.received_at !== "string") return null;
  return {
    id: r.id,
    received_at: r.received_at,
    from: typeof r.from === "string" ? r.from : "",
    subject: typeof r.subject === "string" ? r.subject : "",
    kind: typeof r.kind === "string" ? r.kind : "other",
    quote: r.quote,
    job_id: typeof r.job_id === "string" ? r.job_id : null,
    match: typeof r.match === "string" ? r.match : "",
    company: typeof r.company === "string" ? r.company : null,
    proposed_status: typeof r.proposed_status === "string" ? r.proposed_status : null,
  };
}

export async function readSignals(slug: string): Promise<StoredSignal[] | null> {
  const dirs = profileDirs(slug);
  // Null means the slug did not pass the pattern or escaped the sync root. That
  // is unreadable rather than empty: a digest saying "nothing new" about a
  // profile it could not name would be the vacuous pass in an email.
  if (dirs === null) return null;
  try {
    const raw = await readFile(join(dirs.syncRoot, "email-signals.json"), "utf8");
    const parsed = JSON.parse(raw) as SignalsFile;
    if (!Array.isArray(parsed.signals)) return [];
    return parsed.signals.map(coerceSignal).filter((s): s is StoredSignal => s !== null);
  } catch (err) {
    // Missing is not unreadable. A profile whose nightly scan has not run yet
    // has no file, and reporting that as a failure would make a normal first day
    // look like a broken mailbox.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    return null;
  }
}

/** Human wording for a signal kind. Never a status, and never an instruction. */
function describeKind(kind: string): string {
  if (kind === "rejection") return "a rejection";
  if (kind === "interview-invitation") return "an interview invitation";
  if (kind === "assessment-invitation") return "an assessment invitation";
  if (kind === "availability-request") return "a request for your availability";
  if (kind === "offer") return "an offer";
  if (kind === "acknowledgement") return "an acknowledgement";
  return "something the classifier could not place";
}

/**
 * The digest text.
 *
 * The employer's own sentence is the payload. Everything else is scaffolding,
 * and the scaffolding says nothing about the candidate or about what to do —
 * for the same reason a letter shape contains no prose about the candidate.
 */
export function renderDigest(user: StoredUser, signals: StoredSignal[], dashboardUrl: string): string {
  const lines: string[] = [];
  lines.push(`Hello ${user.display_name},`);
  lines.push("");
  lines.push(
    signals.length === 1
      ? "One new message about an application you have sent:"
      : `${signals.length} new messages about applications you have sent:`,
  );
  lines.push("");

  // Invitations first: an interview invitation four days late is the cost this
  // whole feature exists to remove, and a rejection three days late is not.
  const weight = (s: StoredSignal): number => {
    if (s.kind === "offer") return 0;
    if (s.kind === "interview-invitation" || s.kind === "assessment-invitation") return 1;
    if (s.kind === "availability-request") return 2;
    if (s.kind === "rejection") return 3;
    return 4;
  };
  const ordered = [...signals].sort(
    (a, b) => weight(a) - weight(b) || b.received_at.localeCompare(a.received_at),
  );

  for (const signal of ordered) {
    const who = signal.company ?? signal.from ?? "an employer";
    lines.push(`  ${who} — ${describeKind(signal.kind)}`);
    lines.push(`    "${signal.quote}"`);
    lines.push(`    received ${signal.received_at}`);
    // How the message was matched to an application, verbatim from the signal.
    // A guess is labelled a guess here exactly as it is in the dashboard: a
    // digest that presented `employer-name` and `seek-tracking-link` the same
    // way would be asserting a match the scanner did not make.
    if (signal.match === "employer-name") {
      lines.push("    matched by employer name, which is a guess and is usually right");
    }
    lines.push("");
  }

  lines.push("Nothing here has changed any status.");
  lines.push(
    "A message is what an employer said; what you do about it is yours to decide, and " +
      "the place to decide it is the dashboard, beside the full message.",
  );
  lines.push("");
  lines.push(`  ${dashboardUrl}`);
  lines.push("");
  lines.push("To stop these, turn off signal notifications in Settings.");
  return lines.join("\n");
}

const FAMILY_LABEL: Record<string, string> = {
  insurance: "insurance & actuarial",
  finance: "finance",
  data: "data",
  software: "software",
  operations: "operations",
};

/**
 * The first five roles on a profile's hand-over list, as lines for the night
 * digest: employer, role, family, closing date and score. No link but the
 * dashboard's, at the end of the message, as the header above requires.
 * Added 16 October 2026: the roles that fit best are the ones only the person
 * can send, and the morning message is where they look first.
 */
export async function handoverLines(slug: string, now: Date = new Date()): Promise<string[]> {
  const dirs = profileDirs(slug);
  if (dirs === null) return [];
  let top: HandoverItem[];
  try {
    top = topHandovers((await listHandovers(dirs, now)).items, 5, now);
  } catch (err) {
    // Said, never skipped: a missing section reads as nothing to send.
    return [`  ${slug}: the list of roles to send yourself could not be read (${err instanceof Error ? err.message : String(err)}).`];
  }
  if (top.length === 0) return [`  ${slug}: nothing waiting for you to send.`];
  const lines = [`  ${slug}, to send yourself first:`];
  for (const item of top) {
    const closes =
      item.closes_on === null
        ? ""
        : `, closes ${new Date(`${item.closes_on}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" })}`;
    const family = item.family === null ? "" : `, ${FAMILY_LABEL[item.family] ?? item.family}`;
    lines.push(`    ${item.company} — ${item.title} (${item.score}${family}${closes})`);
  }
  return lines;
}

/**
 * One "last night" digest per administrator with an address, every night.
 *
 * Lists every profile on the host: the run's counts, what failed, what was
 * skipped, what was sent, and -- when nothing was -- the one reason. Sent
 * whether or not a profile failed, and especially then: the ExecStartPost that
 * used to carry the digest ran only when every profile succeeded, so the night
 * somebody most needed a message was the night none was sent.
 *
 * The address is the notification address if one is set, else the account's
 * own. No opt-in: whoever runs the install is the person this is for.
 */
export async function planNightDigests(users: StoredUser[], dashboardUrl: string): Promise<Digest[]> {
  const admins = users.filter((u) => u.admin);
  if (admins.length === 0) return [];
  const profiles = await listProfiles();
  const lines: string[] = [];
  let sent = 0;
  let failedSteps = 0;
  let noRun = 0;
  for (const summary of profiles) {
    const dirs = profileDirs(summary.slug);
    if (!dirs) continue;
    const night = await summariseNight(dirs);
    if (night.run === null) noRun += 1;
    sent += night.sent ?? 0;
    failedSteps += night.failed_steps.length;
    lines.push(...renderNight(night));
    lines.push("");
  }
  if (profiles.length === 0) lines.push("  No profiles on this host.");
  const bodyWith = (own: string[]): string =>
    [
      "Last night on this host:",
      "",
      ...lines,
      `Sent ${sent} in total across ${profiles.length} profile(s).` +
        (failedSteps > 0 ? ` ${failedSteps} step(s) failed.` : "") +
        (noRun > 0 ? ` ${noRun} profile(s) have no run recorded.` : ""),
      "",
      ...(own.length === 0 ? [] : [...own, ""]),
      `  ${dashboardUrl}`,
    ].join("\n");
  const subject =
    `Seeker last night: ${sent} sent` +
    (failedSteps > 0 ? `, ${failedSteps} failed step${failedSteps === 1 ? "" : "s"}` : "") +
    (noRun > 0 ? `, ${noRun} with no run` : "");
  const out: Digest[] = [];
  for (const user of admins) {
    const to = readNotifyPrefs(user).email ?? user.email ?? null;
    if (to === null) continue;
    // Only the profiles this administrator owns: being an administrator grants
    // no reading of anybody else's roles (CLAUDE.md).
    const own: string[] = [];
    for (const slug of user.profiles) own.push(...(await handoverLines(slug)));
    out.push({
      kind: "night",
      username: user.username,
      to,
      subject,
      body: bodyWith(own),
      signals: 0,
      profiles: profiles.map((p) => p.slug),
      newest: "",
    });
  }
  return out;
}

/**
 * Build a digest for every account that has asked for one.
 *
 * Reads only. Writing the high-water mark back is the sender's job, and only
 * after a successful send — a digest recorded as sent but never delivered is
 * how somebody silently stops being told about interview invitations.
 */
// Not sent since 20 October 2026: the evening email (evening-digest.ts) carries
// the same replies once a day beside the person's todos. Kept for its tests and
// for `renderDigest`, which documents the reply ordering the evening email keeps.
export async function planDigests(
  users: StoredUser[],
  dashboardUrl: string,
  transport: boolean,
): Promise<DigestPlan> {
  const digests: Digest[] = [];
  const skipped: DigestPlan["skipped"] = [];

  for (const user of users) {
    const prefs = readNotifyPrefs(user);
    if (!prefs.signals) {
      skipped.push({ username: user.username, reason: "not_opted_in" });
      continue;
    }
    if (prefs.email === null) {
      skipped.push({ username: user.username, reason: "no_address" });
      continue;
    }
    if (user.profiles.length === 0) {
      skipped.push({ username: user.username, reason: "no_profiles" });
      continue;
    }

    const collected: StoredSignal[] = [];
    let unreadable: string | null = null;
    for (const slug of user.profiles) {
      const signals = await readSignals(slug);
      if (signals === null) {
        unreadable = slug;
        break;
      }
      collected.push(...signals);
    }
    if (unreadable !== null) {
      // Loudly, and no digest. A partial digest would say "nothing new from
      // that profile", which is the one thing an unreadable file cannot support.
      skipped.push({
        username: user.username,
        reason: "unreadable",
        detail: `email-signals.json for ${unreadable} could not be read`,
      });
      continue;
    }

    const since = prefs.last_notified ?? "";
    const fresh = collected.filter((s) => s.received_at > since);
    if (fresh.length === 0) {
      skipped.push({ username: user.username, reason: "nothing_new" });
      continue;
    }

    const newest = fresh.reduce((max, s) => (s.received_at > max ? s.received_at : max), since);
    digests.push({
      kind: "signals",
      username: user.username,
      to: prefs.email,
      subject:
        fresh.length === 1
          ? "1 new message about an application"
          : `${fresh.length} new messages about applications`,
      body: renderDigest(user, fresh, dashboardUrl),
      signals: fresh.length,
      profiles: [...user.profiles],
      newest,
    });
  }

  return { digests, skipped, transport };
}
