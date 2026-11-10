// What closes soon, and what has been waiting for a reply.
//
// Both reminders already existed per role, derived by the server from the
// operator's own closing date and the date a role moved to Applied. The gap was
// reach: they only appeared on a role's own page, so the only way to learn that
// something closes tomorrow was to already be looking at it. This is the same
// derivation, gathered.
//
// ## Placed on Today, above the run
//
// Today's ordering is: can it run at all, then what did it do, then what needs a
// decision. A closing date is the strongest "needs a decision" there is, because
// it is the only thing on this dashboard that expires — an application not sent
// before the date is not delayed, it is gone. So it sits above the run list and
// below the session strip, which is the one thing that silently zeroes everything.
//
// ## Nothing is red unless it has passed
//
// Alert fatigue is the failure mode of the page this sits on, and its header
// comment already commits to one red condition at a time. A deadline three days
// out is not an emergency; a deadline that went by is a decision to make about a
// role that is now closed. Only the second is coloured.

import type { Reminder, RemindersView } from "../types";
import { useHref } from "../profile-context";
import ScoreMark from "./ScoreMark";

interface RemindersPanelProps {
  view: RemindersView;
}

/** Bucket order, and how each is introduced. */
const GROUPS: Array<{ key: Reminder["bucket"]; heading: string; tone: string }> = [
  { key: "overdue", heading: "Passed", tone: "text-red-800" },
  { key: "today", heading: "Today", tone: "text-slate-900" },
  { key: "soon", heading: "This week", tone: "text-slate-900" },
];

/**
 * How many rows one group prints before the rest become a count.
 *
 * Not cosmetic. Fifty-eight follow-ups all falling due in the same week is the
 * normal state of a board that has been applying five roles a day, and printing
 * all of them turns the panel above the run into the page. The overflow is
 * always stated, because a silently truncated list reads as a complete one.
 */
const GROUP_LIMIT = 6;

function when(reminder: Reminder): string {
  const days = reminder.days_until;
  if (days === null) return "";
  if (days < 0) return `${Math.abs(days)}d ago`;
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days}d`;
}

function Row({ reminder }: { reminder: Reminder }): JSX.Element {
  const linkTo = useHref();
  const overdue = reminder.bucket === "overdue";
  return (
    <li className="flex items-start gap-3 border-b border-slate-100 py-2 last:border-0">
      <span
        className={`mt-0.5 w-16 shrink-0 rounded px-1 py-0.5 text-center text-xs font-semibold ${
          overdue ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-600"
        }`}
      >
        {when(reminder)}
      </span>
      <div className="min-w-0 flex-1">
        <a
          href={linkTo({ name: "job", id: reminder.job_id })}
          className="font-semibold text-slate-950 hover:text-brand-800"
        >
          {reminder.company}
        </a>
        <span className="text-slate-700">, </span>
        <span className="text-slate-800">{reminder.job_title}</span>
        <p className="mt-0.5 text-sm text-slate-600">
          <span className="font-semibold text-slate-800">{reminder.label}.</span>{" "}
          {reminder.detail}
        </p>
      </div>
      <ScoreMark score={reminder.fitness_score} />
    </li>
  );
}

export default function RemindersPanel({ view }: RemindersPanelProps): JSX.Element | null {
  const due = view.reminders.filter((r) => r.bucket !== "later");

  // A panel that renders "nothing due" every day is a panel people stop seeing.
  // The coverage caveat below only matters when there is a list to caveat.
  if (due.length === 0) return null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight text-slate-950">Falling due</h2>
        <span className="text-sm text-slate-600">
          {view.counts.overdue > 0 && (
            <span className="font-semibold text-red-700">{view.counts.overdue} passed · </span>
          )}
          {view.counts.today} today · {view.counts.soon} this week
        </span>
      </div>

      {GROUPS.filter((group) => view.counts[group.key] > 0).map((group) => {
        const rows = due.filter((reminder) => reminder.bucket === group.key);
        const hidden = rows.length - GROUP_LIMIT;
        return (
          <div key={group.key} className="mt-3">
            <h3 className={`text-sm font-semibold ${group.tone}`}>
              {group.heading}
              <span className="ml-1.5 font-normal tabular-nums opacity-70">{rows.length}</span>
            </h3>
            <ul className="mt-1">
              {rows.slice(0, GROUP_LIMIT).map((reminder) => (
                <Row key={`${reminder.job_id}:${reminder.action_id}`} reminder={reminder} />
              ))}
            </ul>
            {hidden > 0 && (
              <p className="pt-1 text-xs text-slate-500">
                … and {hidden} more, strongest {GROUP_LIMIT} shown. The rest are on the{" "}
                <span className="font-medium">Roles</span> tab.
              </p>
            )}
          </div>
        );
      })}

      {/* Coverage, stated. A closing date is typed in by the operator and never
          parsed out of an ad — meta.ts is explicit that a date read wrongly from
          prose does not degrade into a slightly-off label, it degrades into a
          missed application. So "3 due" over a board where most roles carry no
          date is a different statement from the same number where they all do,
          and the reader needs the denominator to tell them apart. */}
      {view.without_deadline > 0 && (
        <p className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-500">
          {view.without_deadline} live role{view.without_deadline === 1 ? " has" : "s have"} no
          closing date recorded, so nothing here can be said about{" "}
          {view.without_deadline === 1 ? "it" : "them"}. Closing dates are typed in on a
          role’s page, never read out of the ad.
        </p>
      )}
    </section>
  );
}
