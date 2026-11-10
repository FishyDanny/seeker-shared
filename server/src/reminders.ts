// Every closing date and follow-up that is due, across the whole board.
//
// ## What was missing, given the parts that already existed
//
// `actions.ts` has derived `apply_before_deadline` and `follow_up_email` per role
// for some time, complete with the local-midnight day arithmetic that makes "3
// days left" match what a person would say. The gap was reach: those actions only
// exist inside one role's detail page, so the only way to learn that something
// closes tomorrow is to already be looking at it.
//
// So this aggregates rather than reimplements. `recommendActions` is called with
// exactly the inputs the detail page gives it, and the results are filtered to
// the two time-driven actions. Two surfaces deriving the same reminder from two
// copies of the same rule is how they come to disagree about a date in front of
// somebody who is deciding whether to apply today.
//
// ## What it will not do
//
// A closing date is only ever the operator's own entry from `job-meta.json`. It
// is never parsed out of an ad body, and `meta.ts` already says why: a date
// extracted wrongly from prose does not degrade into a slightly-off label, it
// degrades into a missed application.
//
// Nothing here changes a status, and a role with no date simply has no deadline
// reminder — silence means nothing is known, not that there is no rush.

import type { ProfileDirs } from "./profiles.js";
import { listDashboardJobs, readAllOverrides, statusHistory } from "./store.js";
import { listCorrespondence } from "./correspondence.js";
import { readActionRecords, recommendActions } from "./actions.js";
import { readAllMeta } from "./meta.js";
import { getContacts } from "./contacts.js";
import { TERMINAL_STATUSES } from "./types.js";
import type { ActionId, JobStatus } from "./types.js";

/** Which of the derived actions are time-driven, and belong on this list. */
const TIMED_ACTIONS: ActionId[] = ["apply_before_deadline", "follow_up_email"];

export type ReminderBucket = "overdue" | "today" | "soon" | "later";

export interface Reminder {
  job_id: string;
  company: string;
  job_title: string;
  status: JobStatus;
  fitness_score: number;
  action_id: ActionId;
  label: string;
  detail: string;
  /** When it falls due, where the action carries one. */
  due_at?: string;
  /** Whole days from today to `due_at`; negative once it has passed. */
  days_until: number | null;
  bucket: ReminderBucket;
}

export interface RemindersView {
  generated_at: string;
  reminders: Reminder[];
  /** Counts per bucket, so a tab badge does not have to re-derive them. */
  counts: Record<ReminderBucket, number>;
  /**
   * Roles with no closing date recorded.
   *
   * Reported as a number rather than hidden. A reminder list is only as complete
   * as the dates behind it, and "3 things due" over a board where 200 roles have
   * no date is a different statement from the same number over a board where
   * every role has one.
   */
  without_deadline: number;
}

const DAY_MS = 86_400_000;

/**
 * Whole calendar days from today until an instant, in local time.
 *
 * Local midnights rather than a timestamp subtraction, matching `actions.ts` for
 * the reason recorded there: differencing raw timestamps reports 5 days left on
 * a date that is plainly 3 days away, because the offset between Sydney and UTC
 * pushes the ceiling over.
 */
function daysUntil(iso: string, now: Date): number | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const target = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / DAY_MS);
}

/** How far out the "soon" bucket reaches. Matches the deadline warning window. */
const SOON_DAYS = 7;

function bucketFor(days: number | null): ReminderBucket {
  if (days === null) return "today";
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= SOON_DAYS) return "soon";
  return "later";
}

export async function buildReminders(dirs: ProfileDirs): Promise<RemindersView> {
  const now = new Date();
  const [jobs, meta, overrides] = await Promise.all([
    listDashboardJobs(dirs),
    readAllMeta(dirs),
    readAllOverrides(dirs),
  ]);

  const reminders: Reminder[] = [];
  let withoutDeadline = 0;

  for (const job of jobs) {
    // A finished application needs no reminders, and `recommendActions` returns
    // nothing for one. Skipping first avoids reading correspondence and contacts
    // for hundreds of archived roles on every request.
    if (TERMINAL_STATUSES.includes(job.status)) continue;

    const jobMeta = meta[job.id] ?? {};
    if (job.status === "New Match" && jobMeta.deadline === undefined) withoutDeadline += 1;

    // Only roles that could produce a timed action are loaded in full. A New
    // Match with no closing date cannot raise a deadline reminder and is not yet
    // applied for, so it cannot raise a follow-up either.
    const couldHaveDeadline = job.status === "New Match" && jobMeta.deadline !== undefined;
    const couldHaveFollowUp = job.status === "Applied";
    if (!couldHaveDeadline && !couldHaveFollowUp) continue;

    const [correspondence, records, contacts] = await Promise.all([
      listCorrespondence(dirs, job.id),
      readActionRecords(dirs, job.id),
      getContacts(dirs, job.id),
    ]);
    const live = contacts.contacts.filter((c) => c.decision?.state !== "rejected");

    const actions = recommendActions({
      status: job.status,
      resumeReady: job.resume_ready,
      resumeSource: job.resume_source,
      coverLetterReady: job.cover_letter_ready,
      talkingPointCount: job.talking_points.length,
      correspondence,
      statusHistory: statusHistory(overrides[job.id]),
      records,
      deadline: jobMeta.deadline,
      establishedContacts: live.filter((c) => c.established).length,
      totalContacts: live.length,
      now,
    });

    for (const action of actions) {
      if (!TIMED_ACTIONS.includes(action.id)) continue;
      // Done and dismissed both drop out. A dismissed reminder that kept
      // reappearing on a summary page would make the dismiss button meaningless,
      // which is how people stop reading the page.
      if (action.state === "done" || action.state === "dismissed") continue;

      const days = action.due_at ? daysUntil(action.due_at, now) : null;
      reminders.push({
        job_id: job.id,
        company: job.company,
        job_title: job.job_title,
        status: job.status,
        fitness_score: job.fitness_score,
        action_id: action.id,
        label: action.label,
        detail: action.detail,
        due_at: action.due_at,
        days_until: days,
        bucket: bucketFor(days),
      });
    }
  }

  // Most urgent first, and within a day the strongest role first — the ordering
  // a person would use if they only had time for the top of the list.
  const order: ReminderBucket[] = ["overdue", "today", "soon", "later"];
  reminders.sort((a, b) => {
    const byBucket = order.indexOf(a.bucket) - order.indexOf(b.bucket);
    if (byBucket !== 0) return byBucket;
    const byDays = (a.days_until ?? 0) - (b.days_until ?? 0);
    if (byDays !== 0) return byDays;
    return b.fitness_score - a.fitness_score;
  });

  const counts: Record<ReminderBucket, number> = { overdue: 0, today: 0, soon: 0, later: 0 };
  for (const reminder of reminders) counts[reminder.bucket] += 1;

  return {
    generated_at: now.toISOString(),
    reminders,
    counts,
    without_deadline: withoutDeadline,
  };
}
