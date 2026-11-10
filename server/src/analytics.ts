// Pipeline analytics: response rate, ghost rate, velocity, and where
// applications actually stall.
//
// Everything here is computed from the operator's own status history — the
// record of what they did and what came back. Nothing is inferred from silence:
// an application with no reply counts as awaiting a response, not as ghosted,
// because "ghosted" is a judgement about an employer and only the operator can
// make it. A dashboard that decided that for them would be inventing an outcome.
//
// Rates over a handful of applications are noise. Rather than print a confident
// 0% over an empty pipeline, the response carries the denominator it used and a
// `has_data` flag, so the UI can say "not enough applications yet" instead of
// drawing a chart of zeroes.

import type { ProfileDirs } from "./profiles.js";
import { listDashboardJobs, statusHistory } from "./store.js";
import { readAllOverrides } from "./store.js";
import { RESPONDED_STATUSES } from "./types.js";
import type { DashboardJob } from "./store.js";
import type { JobStatus, StatusChange } from "./types.js";

/** Below this many applications, rates are reported but flagged as thin. */
const MIN_SAMPLE = 5;
const DAY_MS = 86_400_000;
const VELOCITY_WEEKS = 8;

export interface StatusCount {
  status: JobStatus;
  count: number;
}

export interface VelocityWeek {
  /** ISO date of the Monday that starts the week. */
  week_start: string;
  applications: number;
}

export interface CompanyOutcome {
  company: string;
  applications: number;
  responded: number;
  ghosted: number;
  rejected: number;
}

export interface FunnelStage {
  stage: string;
  /** How many applications reached this stage at any point, not how many sit there. */
  reached: number;
}

export interface Analytics {
  /** Every scored role, whether applied to or not. */
  total_scored: number;
  /** Roles that have ever reached Applied. The denominator for every rate. */
  total_applied: number;
  /** True once there is enough history for the rates to mean anything. */
  has_data: boolean;
  /** Whether total_applied is below MIN_SAMPLE, so rates are noisy. */
  thin_sample: boolean;
  /** Applications that got any reply, over applications sent. Null with no data. */
  response_rate: number | null;
  ghost_rate: number | null;
  offer_rate: number | null;
  /** Median days from applying to the first reply, over applications that got one. */
  median_days_to_response: number | null;
  /** How many applications got a reply at all. The numerator of response_rate. */
  response_sample: number;
  /**
   * How many of those had a recorded application date, so the gap could be
   * timed. Smaller than response_sample when a role skipped straight past
   * Applied and its date had to be deduced.
   */
  response_time_sample: number;
  status_counts: StatusCount[];
  funnel: FunnelStage[];
  velocity: VelocityWeek[];
  companies: CompanyOutcome[];
  /** Roles sitting in Applied with no reply, longest wait first. */
  awaiting_response: { id: string; company: string; job_title: string; days: number }[];
  average_score: number | null;
  /** Average score of applications that got a reply, versus those that did not. */
  average_score_responded: number | null;
  average_score_silent: number | null;
}

/** The Monday of the week containing `date`, as an ISO date string. */
function weekStart(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // getUTCDay is 0 for Sunday; shift so Monday starts the week.
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function time(iso: string | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** The first time this role reached the given status, if it ever did. */
function firstAt(history: StatusChange[], status: JobStatus): string | null {
  return history.find((h) => h.status === status)?.at ?? null;
}

/**
 * The first reply, as a timestamp.
 *
 * A reply is any move into a status that only an employer can cause. A move to
 * Withdrawn is the operator's own doing, and Archived says nothing about the
 * employer, so neither counts.
 */
function firstResponseAt(history: StatusChange[]): string | null {
  const hit = history.find((h) => RESPONDED_STATUSES.includes(h.status));
  return hit ? hit.at : null;
}

function round(value: number, places = 1): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export async function buildAnalytics(dirs: ProfileDirs): Promise<Analytics> {
  const [jobs, overrides] = await Promise.all([
    listDashboardJobs(dirs),
    readAllOverrides(dirs),
  ]);

  const now = Date.now();

  interface Applied {
    job: DashboardJob;
    appliedAt: number;
    responseAt: number | null;
    history: StatusChange[];
    /** True when the application date was deduced rather than recorded. */
    inferred: boolean;
  }

  const applied: Applied[] = [];
  for (const job of jobs) {
    const history = statusHistory(overrides[job.id]);
    const explicit = time(firstAt(history, "Applied") ?? undefined);

    // A role dragged straight to Interviewing has no Applied entry, but reaching
    // a later stage means an application was sent at or before that moment — so
    // the earliest such entry stands in. Dropping these instead would quietly
    // remove real applications from every rate on the page. The date is only
    // approximate, which is why anything inferred is kept out of the
    // time-to-response median below.
    //
    // Ghosted and Withdrawn belong here alongside the responded statuses: you
    // cannot be ghosted by, or withdraw from, an application you never sent.
    // Leaving Ghosted out would drop such a role from the denominator AND from
    // the ghosted count, quietly understating the ghost rate. Archived stays out
    // — a role can be archived without ever being applied to.
    const impliesApplication = (status: JobStatus): boolean =>
      RESPONDED_STATUSES.includes(status) || status === "Ghosted" || status === "Withdrawn";

    const deduced =
      explicit === null ? time(history.find((h) => impliesApplication(h.status))?.at) : null;

    // An override written before status history existed carries only a status
    // and a timestamp; use that rather than losing the role.
    const legacy =
      explicit === null && deduced === null && history.length === 0 && job.status !== "New Match"
        ? time(overrides[job.id]?.updated_at)
        : null;

    const appliedAt = explicit ?? deduced ?? legacy;
    if (appliedAt === null) continue;
    applied.push({
      job,
      appliedAt,
      responseAt: time(firstResponseAt(history) ?? undefined),
      history,
      inferred: explicit === null,
    });
  }

  const totalApplied = applied.length;
  const hasData = totalApplied > 0;

  const responded = applied.filter((a) => a.responseAt !== null);
  const ghosted = applied.filter((a) => a.job.status === "Ghosted");
  const offered = applied.filter((a) => a.job.status === "Offered");

  const statusCounts: StatusCount[] = [];
  for (const job of jobs) {
    const row = statusCounts.find((s) => s.status === job.status);
    if (row) row.count += 1;
    else statusCounts.push({ status: job.status, count: 1 });
  }

  // Reached-ever, not currently-in: a role now sitting at Rejected still passed
  // through Applied, and a funnel that forgot that would report an empty top.
  const reachedEver = (status: JobStatus): number =>
    applied.filter(
      (a) => a.job.status === status || a.history.some((h) => h.status === status),
    ).length;

  const funnel: FunnelStage[] = [
    { stage: "Applied", reached: totalApplied },
    { stage: "Assessment", reached: reachedEver("Assessment") },
    { stage: "Interviewing", reached: reachedEver("Interviewing") },
    { stage: "Offered", reached: reachedEver("Offered") },
  ];

  const velocityMap = new Map<string, number>();
  for (let i = VELOCITY_WEEKS - 1; i >= 0; i -= 1) {
    velocityMap.set(weekStart(new Date(now - i * 7 * DAY_MS)), 0);
  }
  for (const a of applied) {
    const key = weekStart(new Date(a.appliedAt));
    if (velocityMap.has(key)) velocityMap.set(key, (velocityMap.get(key) ?? 0) + 1);
  }
  const velocity: VelocityWeek[] = [...velocityMap.entries()].map(([week_start, applications]) => ({
    week_start,
    applications,
  }));

  const companyMap = new Map<string, CompanyOutcome>();
  for (const a of applied) {
    const row = companyMap.get(a.job.company) ?? {
      company: a.job.company,
      applications: 0,
      responded: 0,
      ghosted: 0,
      rejected: 0,
    };
    row.applications += 1;
    if (a.responseAt !== null) row.responded += 1;
    if (a.job.status === "Ghosted") row.ghosted += 1;
    if (a.job.status === "Rejected") row.rejected += 1;
    companyMap.set(a.job.company, row);
  }
  const companies = [...companyMap.values()].sort(
    (a, b) => b.applications - a.applications || a.company.localeCompare(b.company),
  );

  const awaiting = applied
    .filter((a) => a.responseAt === null && a.job.status === "Applied")
    .map((a) => ({
      id: a.job.id,
      company: a.job.company,
      job_title: a.job.job_title,
      days: Math.floor((now - a.appliedAt) / DAY_MS),
    }))
    .sort((a, b) => b.days - a.days);

  // Only roles with a recorded application date. Where the date was deduced from
  // a later stage it is the interview's timestamp, not the application's, and
  // averaging that in would report a reply time of roughly zero days.
  const timed = responded.filter((a) => !a.inferred);
  const daysToResponse = timed
    .map((a) => (a.responseAt as number) - a.appliedAt)
    .filter((ms) => ms >= 0)
    .map((ms) => ms / DAY_MS);

  const scoreOf = (list: Applied[]): number | null =>
    list.length === 0
      ? null
      : round(list.reduce((sum, a) => sum + a.job.fitness_score, 0) / list.length);

  return {
    total_scored: jobs.length,
    total_applied: totalApplied,
    has_data: hasData,
    thin_sample: hasData && totalApplied < MIN_SAMPLE,
    response_rate: hasData ? round((responded.length / totalApplied) * 100) : null,
    ghost_rate: hasData ? round((ghosted.length / totalApplied) * 100) : null,
    offer_rate: hasData ? round((offered.length / totalApplied) * 100) : null,
    median_days_to_response: (() => {
      const m = median(daysToResponse);
      return m === null ? null : round(m);
    })(),
    response_sample: responded.length,
    response_time_sample: timed.length,
    status_counts: statusCounts.sort((a, b) => b.count - a.count),
    funnel,
    velocity,
    companies,
    awaiting_response: awaiting,
    average_score:
      jobs.length === 0
        ? null
        : round(jobs.reduce((sum, j) => sum + j.fitness_score, 0) / jobs.length),
    average_score_responded: scoreOf(responded),
    average_score_silent: scoreOf(applied.filter((a) => a.responseAt === null)),
  };
}
