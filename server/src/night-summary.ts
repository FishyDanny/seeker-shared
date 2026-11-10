// What last night did for one profile, and why it sent what it sent.
//
// CLAUDE.md lists four ways a run sends nothing and reads like a quiet night:
// a dead session, an authorisation refused, a closed ad scored anyway, a repost
// carrying no documents. None is a bug and none produces an obviously wrong
// log, and all end in the same place -- a run that reports itself finished, a
// ledger that does not move, and nothing on screen saying which. This reads
// what the night actually wrote and names the binding reason in one sentence:
//
//   - the run report and its step lines   (pipeline/src/run-report.ts)
//   - the autopilot's own report            (sync/<slug>/apply-runs/)
//   - the saved session verdict             (sync/<slug>/session-state.json)
//   - the policy                            (config/auto-apply-policy.json)
//
// Nothing here is inferred from an absence. "No run report" is said as no run
// report, not as a quiet night; a count the run did not measure stays null.
// The digest, the Today tab and the MCP tool all read this one function.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { CONFIG } from "./config.js";
import { readReports, type RunReport, type RunStep } from "./run-status.js";
import { readPolicySettings } from "./settings.js";

export interface RunView {
  host: string;
  started_at: string;
  finished_at: string;
  status: number;
  counts: RunReport["counts"];
  /** "apply cycle" for the daytime cycle; absent on the nightly. */
  label?: string;
  aborted?: string;
  failed_step?: string;
}

/**
 * A form question the autopilot refused to answer, and how many roles it
 * stopped. This is the one "nothing sent" that a person can clear by typing:
 * the answer goes into the dashboard's apply panel, never into a rule here.
 */
export interface BlockedQuestion {
  question: string;
  /** Why the autopilot could not answer it, in assertAnswerable's words. */
  detail: string;
  roles: number;
  /** One role it blocked, so the strip can link somewhere useful. */
  job_id: string;
}

export interface NightSummary {
  slug: string;
  /** The most recent run report for this profile on any host, of any kind, or null. */
  run: RunView | null;
  /**
   * The most recent FULL run (no label) when `run` is a labelled one such as
   * the apply cycle, so the counts only a full run measures are not lost
   * behind a cycle that measured none. Null when `run` is itself the full run.
   */
  full_run: RunView | null;
  failed_steps: Array<{ name: string; reason?: string }>;
  skipped_steps: Array<{ name: string; reason?: string }>;
  /** From the autopilot's own report. Null when no autopilot report exists for the run. */
  sent: number | null;
  /** One sentence, or null when something was sent. */
  nothing_sent_because: string | null;
  /** Roles the autopilot would have sent and held back for want of a letter. */
  skipped_no_letter: number;
  /** Form questions the autopilot refused, grouped by wording, most roles first. */
  blocked_on_questions: BlockedQuestion[];
  session: SessionVerdict;
}

/**
 * The saved verdict of the last real check of the SEEK session, written by
 * `apply --heartbeat` and by the autopilot when it finds the session dead.
 * Null fields mean no check has been recorded, which is not "live".
 */
export interface SessionVerdict {
  checked_at: string | null;
  live: boolean | null;
  present: boolean | null;
  expires_at: string | null;
}

interface AutopilotRunShape {
  started_at?: string;
  inert?: boolean;
  paused?: boolean;
  dry_run?: boolean;
  submitted?: number;
  considered?: number;
  cap?: number;
  already_today?: number;
  dropped_before_considering?: Partial<
    Record<
      | "below_score"
      | "other_level"
      | "other_field"
      | "pay_basis"
      | "not_open"
      | "no_form"
      | "reserved"
      | "wrong_scorer"
      | "closed"
      | "unreadable",
      number
    >
  >;
  outcomes?: AutopilotOutcomeShape[];
  fatal?: string;
  fatal_is_benign?: boolean;
}

interface AutopilotOutcomeShape {
  outcome?: string;
  job_id?: string;
  refusals?: Array<{ code?: string; question?: string; detail?: string }>;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export async function readSessionVerdict(syncRoot: string): Promise<SessionVerdict> {
  const raw = await readJson<Partial<SessionVerdict>>(join(syncRoot, "session-state.json"));
  return {
    checked_at: typeof raw?.checked_at === "string" ? raw.checked_at : null,
    live: typeof raw?.live === "boolean" ? raw.live : null,
    present: typeof raw?.present === "boolean" ? raw.present : null,
    expires_at: typeof raw?.expires_at === "string" ? raw.expires_at : null,
  };
}

/** The newest autopilot report written at or after `since` (any, when since is null). */
async function autopilotReportSince(dir: string, since: string | null): Promise<AutopilotRunShape | null> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  } catch {
    return null;
  }
  for (const name of names.reverse()) {
    const run = await readJson<AutopilotRunShape>(join(dir, name));
    if (!run) continue;
    if (since !== null && typeof run.started_at === "string" && run.started_at < since) return null;
    return run;
  }
  return null;
}

/**
 * An outcome in words, where its code would leave somebody looking it up. The
 * rest read well enough with the underscores taken out ("1 skipped duplicate").
 */
function outcomePhrase(outcome: string): string {
  switch (outcome) {
    case "skipped_same_employer":
      return "held back because the employer had an application inside the cooldown";
    case "skipped_held_for_person":
      return "left to you, because an application was made for you to send yourself";
    case "skipped_status":
      return "left to you, because you moved the role past New Match";
    case "skipped_needs_documents":
      return "waiting for documents written from current research";
    case "skipped_old_ad":
      return "left alone because the ad was first seen too long ago";
    case "skipped_sales_title":
      return "left alone because the title names sales work";
    default:
      return outcome.replace(/_/g, " ");
  }
}

function tally(outcomes: Array<{ outcome?: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const o of outcomes) counts.set(o.outcome ?? "unknown", (counts.get(o.outcome ?? "unknown") ?? 0) + 1);
  return counts;
}

/**
 * The questions behind every skipped_honesty row, grouped by wording.
 *
 * A refusal with no question (an empty plan, a years gate) is a refusal about
 * the role rather than a question somebody could answer, and is left out here;
 * it still counts in the outcome tally.
 */
function blockedQuestions(outcomes: AutopilotOutcomeShape[]): BlockedQuestion[] {
  const byQuestion = new Map<string, BlockedQuestion>();
  for (const o of outcomes) {
    if (o.outcome !== "skipped_honesty") continue;
    const seen = new Set<string>();
    for (const r of o.refusals ?? []) {
      const question = (r.question ?? "").trim();
      if (question === "" || seen.has(question)) continue;
      seen.add(question);
      const existing = byQuestion.get(question);
      if (existing) {
        existing.roles += 1;
      } else {
        byQuestion.set(question, { question, detail: r.detail ?? "", roles: 1, job_id: o.job_id ?? "" });
      }
    }
  }
  return [...byQuestion.values()].sort((a, b) => b.roles - a.roles || a.question.localeCompare(b.question));
}

function view(report: RunReport): RunView {
  return {
    host: report.host,
    started_at: report.started_at,
    finished_at: report.finished_at,
    status: report.status,
    counts: report.counts,
    ...(report.label ? { label: report.label } : {}),
    ...(report.aborted ? { aborted: report.aborted } : {}),
    ...(report.failed_step ? { failed_step: report.failed_step } : {}),
  };
}

export async function summariseNight(dirs: ProfileDirs): Promise<NightSummary> {
  const reports = (await readReports(dirs.jobsDir, dirs.slug)).sort((a, b) => b.finished_at.localeCompare(a.finished_at));
  // Newest of any kind for "what happened last"; newest full run for the
  // counts only a full run measures. The apply cycle records itself under its
  // own key (pipeline/src/run-report.ts), so both are here when both have run.
  const latest = reports[0] ?? null;
  const fullRun = reports.find((r) => r.label === undefined || r.label === "") ?? null;
  const steps: RunStep[] = latest?.steps ?? [];
  const session = await readSessionVerdict(dirs.syncRoot);
  const policy = await readPolicySettings(dirs.slug);

  const failed = steps.filter((s) => s.state === "fail").map((s) => ({ name: s.name, ...(s.reason ? { reason: s.reason } : {}) }));
  const skipped = steps.filter((s) => s.state === "skipped").map((s) => ({ name: s.name, ...(s.reason ? { reason: s.reason } : {}) }));

  // With no run report there is no window to read an autopilot report in;
  // reading the newest one ever would assert a send that was not this night's.
  const autopilot = latest === null ? null : await autopilotReportSince(join(dirs.syncRoot, "apply-runs"), latest.started_at);
  const sent = typeof autopilot?.submitted === "number" ? autopilot.submitted : null;
  const outcomes = tally(autopilot?.outcomes ?? []);
  const skippedNoLetter = outcomes.get("skipped_no_letter") ?? 0;
  const needsDocuments = outcomes.get("skipped_needs_documents") ?? 0;
  const blocked = blockedQuestions(autopilot?.outcomes ?? []);
  const honesty = outcomes.get("skipped_honesty") ?? 0;

  let because: string | null = null;
  if (sent !== null && sent > 0) {
    because = null;
  } else if (latest === null) {
    because = "no run has been recorded for this profile on any host, which is not the same as a quiet night";
  } else if (latest.aborted !== undefined) {
    because = latest.aborted;
  } else if (autopilot === null) {
    const autopilotStep = steps.find((s) => s.name === "autopilot");
    if (autopilotStep !== undefined && autopilotStep.status === 2) {
      because = "the SEEK session on the machine that drives is not signed in; nothing can be sent until it is";
    } else if (autopilotStep !== undefined && autopilotStep.status === 4) {
      because = "another autopilot run held the lock, so this one sent nothing";
    } else if (autopilotStep !== undefined && autopilotStep.status === 3) {
      because = "no account owns this profile, so nothing is sent in its name";
    } else if (autopilotStep !== undefined && autopilotStep.status !== 0) {
      // Exit 1 with no report of its own: the step died before it could say
      // what it decided. Until now this fell through to the session and policy
      // guesses below, and read as "did not run" -- which is what a switched-off
      // host also reads as.
      because =
        `the apply step failed (exit ${autopilotStep.status}) before writing its report` +
        (autopilotStep.reason ? `: ${autopilotStep.reason}` : "");
    } else if (steps.length === 0 && latest.status !== 0) {
      // A labelled run (the apply cycle) records no step lines. A non-zero exit
      // with no autopilot report is the same shape as the branch above.
      because = `the ${latest.label ?? "run"} exited ${latest.status} without writing an apply report`;
    } else if (session.live === false) {
      because = `the SEEK session was found dead when last checked${session.checked_at ? ` (${session.checked_at.slice(0, 16).replace("T", " ")})` : ""}; the apply step did not run`;
    } else if (!policy.applying) {
      because = "applying is off for this profile, so the run stops before the apply step";
    } else {
      because = "the apply step did not run this night, and the run did not say why";
    }
  } else if (autopilot.inert === true || autopilot.paused === true) {
    because = autopilot.paused === true ? "applying is paused" : "applying is off for this profile";
  } else if (autopilot.dry_run === true) {
    because = "the run was a dry run; nothing is ever sent by one";
  } else if (autopilot.fatal !== undefined && autopilot.fatal_is_benign === true) {
    because = autopilot.fatal;
  } else if (autopilot.fatal !== undefined) {
    because = `the apply step stopped: ${autopilot.fatal}`;
  } else if ((autopilot.considered ?? 0) === 0) {
    const d = autopilot.dropped_before_considering ?? {};
    const parts: string[] = [];
    // The floor the autopilot applies, which is the tailoring threshold where
    // that is higher than the policy's minScore (readCandidates): "scored
    // under 50" read as a bar a 55 cleared, when the run's bar was 60.
    const floor = Math.max(policy.minScore, CONFIG.tailorThreshold);
    if ((d.below_score ?? 0) > 0) parts.push(`${d.below_score} scored under ${floor}`);
    if ((d.other_level ?? 0) > 0) parts.push(`${d.other_level} are not graduate or junior roles and under the higher bar set for other levels`);
    // The policy's own choices, counted since 18 October 2026. Unnamed, a night
    // when every role was outside them read as "no role was eligible".
    if ((d.other_field ?? 0) > 0) parts.push(`${d.other_field} are outside the fields the policy sends`);
    if ((d.pay_basis ?? 0) > 0) parts.push(`${d.pay_basis} pay by the hour or are casual, outside those fields`);
    if ((d.not_open ?? 0) > 0) parts.push(`${d.not_open} are for current students only`);
    if ((d.no_form ?? 0) > 0) parts.push(`${d.no_form} had no SEEK form when last read`);
    if ((d.wrong_scorer ?? 0) > 0) parts.push(`${d.wrong_scorer} carry only an estimated score`);
    if ((d.closed ?? 0) > 0) parts.push(`${d.closed} were closed`);
    if ((d.reserved ?? 0) > 0) parts.push(`${d.reserved} are reserved roles`);
    if ((d.unreadable ?? 0) > 0) parts.push(`${d.unreadable} could not be read`);
    because = parts.length === 0
      ? "no role was eligible to consider"
      : `no role was eligible to consider: ${parts.join(", ")}`;
  } else if (skippedNoLetter > 0 && skippedNoLetter >= (autopilot.considered ?? 0)) {
    because = `${skippedNoLetter} role${skippedNoLetter === 1 ? "" : "s"} cleared the bar and ${skippedNoLetter === 1 ? "is" : "are"} waiting for a cover letter`;
  } else if (honesty > 0) {
    // Named as what it is: questions on the form that only a person can
    // answer. "4 skipped honesty" was true and told nobody what to do; the
    // question wording is the thing somebody can act on. This is not "no
    // supply" and it is not a dead session, and it used to print in the same
    // sentence shape as both.
    const named = blocked.slice(0, 3).map((q) => `"${q.question}"`).join(", ");
    const rest = [...outcomes.entries()]
      .filter(([k]) => k !== "submitted" && k !== "skipped_honesty")
      .map(([k, n]) => `${n} ${outcomePhrase(k)}`);
    because =
      `${honesty} role${honesty === 1 ? "" : "s"} blocked on form questions the profile does not answer` +
      (named === "" ? "" : `: ${named}`) +
      (blocked.length > 3 ? ` and ${blocked.length - 3} more` : "") +
      (rest.length === 0 ? "" : `; also ${rest.join(", ")}`);
  } else if (needsDocuments > 0) {
    // Since 21 October 2026 the autopilot on a host that prepares sends only
    // documents written from the role's current research, and on the day that
    // began every role's documents were old-style. Like a missing letter, this
    // resolves by itself: the next prepare step writes them.
    const rest = [...outcomes.entries()]
      .filter(([k]) => k !== "submitted" && k !== "skipped_needs_documents")
      .map(([k, n]) => `${n} ${outcomePhrase(k)}`);
    because =
      `${needsDocuments} role${needsDocuments === 1 ? "" : "s"} cleared the bar and ${needsDocuments === 1 ? "is" : "are"} ` +
      "waiting for documents written from current research, which the next prepare step writes" +
      (rest.length === 0 ? "" : `; also ${rest.join(", ")}`);
  } else {
    const parts = [...outcomes.entries()].filter(([k]) => k !== "submitted").map(([k, n]) => `${n} ${outcomePhrase(k)}`);
    because = parts.length === 0
      ? `${autopilot.considered} considered and none sent`
      : `${autopilot.considered} considered and none sent: ${parts.join(", ")}`;
  }

  return {
    slug: dirs.slug,
    run: latest === null ? null : view(latest),
    full_run: latest !== null && fullRun !== null && fullRun !== latest ? view(fullRun) : null,
    failed_steps: failed,
    skipped_steps: skipped,
    sent,
    nothing_sent_because: because,
    skipped_no_letter: skippedNoLetter,
    blocked_on_questions: blocked,
    session,
  };
}

/** The night in plain text, for the digest. */
export function renderNight(s: NightSummary): string[] {
  const lines: string[] = [];
  if (s.run === null) {
    lines.push(`  ${s.slug}: no run recorded. That is not a quiet night; it is a run that did not happen.`);
    return lines;
  }
  const c = s.run.counts;
  const show = (n: number | null): string => (n === null ? "not measured" : String(n));
  lines.push(
    `  ${s.slug}: ${s.run.label ?? "run"} finished ${s.run.finished_at.slice(0, 16).replace("T", " ")} on ${s.run.host}, exit ${s.run.status}. ` +
      `${show(c.scraped)} ads found, ${show(c.queued)} in scope, ${show(c.scored)} scored, ${s.sent === null ? "apply step did not run" : `${s.sent} sent`}.`,
  );
  if (s.nothing_sent_because !== null) lines.push(`    Nothing sent: ${s.nothing_sent_because}.`);
  for (const q of s.blocked_on_questions) lines.push(`    Blocked on: "${q.question}" (${q.roles} role${q.roles === 1 ? "" : "s"}; ${q.detail})`);
  if (s.full_run !== null) {
    const f = s.full_run.counts;
    lines.push(
      `    Last full run finished ${s.full_run.finished_at.slice(0, 16).replace("T", " ")} on ${s.full_run.host}, exit ${s.full_run.status}: ` +
        `${show(f.scraped)} ads found, ${show(f.queued)} in scope, ${show(f.scored)} scored.`,
    );
  }
  for (const step of s.failed_steps) lines.push(`    FAILED ${step.name}${step.reason ? `: ${step.reason}` : ""}`);
  for (const step of s.skipped_steps) lines.push(`    skipped ${step.name}${step.reason ? `: ${step.reason}` : ""}`);
  if (s.skipped_no_letter > 0) lines.push(`    ${s.skipped_no_letter} waiting for a cover letter`);
  if (s.session.live === false) lines.push(`    SEEK session: dead when last checked${s.session.checked_at ? ` at ${s.session.checked_at.slice(0, 16).replace("T", " ")}` : ""}. Sign in again from Settings.`);
  return lines;
}
