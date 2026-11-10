// What the system did last night, why it sent what it sent, and what needs a
// person.
//
// HAX G1/G11 and the automation-surprise literature ask three questions of an
// agent acting for somebody: what is it doing, why did it do that, what will
// it do next. This answers them from /api/night, and every "nothing sent"
// carries its reason. Nothing here is inferred from an absence: no run says
// "no run", a count the run did not measure says so.
//
// Two forms. `compact` is the one line at the top of Jobs, since Today and Jobs
// became one rail entry (14 October 2026); the full strip opens the Overnight
// tab. Both read the same summary, so the line and the report cannot disagree.

import { useEffect, useState } from "react";
import { fetchNight, type NightSummary } from "../api";
import { hrefFor } from "../router";
import { Badge, Button, Icon } from "../ui";

function relative(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const hours = (Date.now() - t) / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min ago`;
  if (hours < 48) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

interface Need {
  key: string;
  text: string;
  href?: string;
  label?: string;
}

function needsFrom(night: NightSummary | null, profile: string, applying: boolean): Need[] {
  const needs: Need[] = [];
  if (night === null) return needs;
  if (night.session.live === false && applying) {
    needs.push({
      key: "session",
      text: `Your SEEK sign-in has expired${night.session.checked_at ? ` (checked ${relative(night.session.checked_at)})` : ""}. Nothing is sent until you sign in again.`,
      href: hrefFor({ name: "settings", profile }),
      label: "Sign in again",
    });
  }
  if (night.blocked_on_questions.length > 0 && applying) {
    // The one "nothing sent" a person clears by typing. The answer is given on
    // the role's apply panel; nothing here or in the pipeline may supply it.
    const first = night.blocked_on_questions[0];
    const roles = night.blocked_on_questions.reduce((n, q) => Math.max(n, q.roles), 0);
    needs.push({
      key: "questions",
      text:
        `${roles} application${roles === 1 ? " is" : "s are"} waiting on a form question only you can answer: ` +
        `“${first.question}”` +
        (night.blocked_on_questions.length > 1 ? ` and ${night.blocked_on_questions.length - 1} more.` : "."),
      ...(first.job_id !== "" ? { href: hrefFor({ name: "job", id: first.job_id, profile }), label: "Open the role" } : {}),
    });
  }
  if (night.skipped_no_letter > 0) {
    needs.push({
      key: "letters",
      text: `${night.skipped_no_letter} strong match${night.skipped_no_letter === 1 ? " is" : "es are"} waiting for a cover letter.`,
      href: hrefFor({ name: "ai", profile }),
      label: "Write letters",
    });
  }
  for (const step of night.failed_steps) {
    needs.push({ key: `fail-${step.name}`, text: `Last night's ${step.name} step failed${step.reason ? `: ${step.reason}` : "."}` });
  }
  for (const step of night.skipped_steps) {
    needs.push({ key: `skip-${step.name}`, text: `The ${step.name} step was skipped${step.reason ? `: ${step.reason}` : "."}` });
  }
  return needs;
}

/** "742 ads found, 768 in scope, 120 scored, 3 sent", leaving out what the run did not measure. */
function counts(run: NonNullable<NightSummary["run"]>, sent: number | null): string {
  const parts: string[] = [];
  if (run.counts.scraped !== null) parts.push(`${run.counts.scraped.toLocaleString("en-AU")} ads found`);
  if (run.counts.queued !== null) parts.push(`${run.counts.queued.toLocaleString("en-AU")} in scope`);
  if (run.counts.scored !== null) parts.push(`${run.counts.scored.toLocaleString("en-AU")} scored`);
  parts.push(sent !== null ? `${sent} sent` : "apply step did not run");
  return parts.join(", ");
}

export default function NightStrip({
  profile,
  applying,
  paused,
  sentToday,
  cap,
  compact = false,
  sessionMissing = false,
  onDetails,
  needsYou = null,
  showStatus = true,
}: {
  profile: string;
  applying: boolean;
  paused: boolean;
  sentToday: number;
  cap: number | null;
  /** The one-line form at the top of Jobs. */
  compact?: boolean;
  /** Applying is on and there is no SEEK session at all. Red, because it stops everything. */
  sessionMissing?: boolean;
  /** Opens the full overnight report. */
  onDetails?: () => void;
  /** How many things are on the To do page, for the one-line form. Null hides it. */
  needsYou?: number | null;
  /** False where the applying state is stated by the page around it. */
  showStatus?: boolean;
}): JSX.Element | null {
  const [night, setNight] = useState<NightSummary | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchNight(profile)
      .then((n) => {
        if (!cancelled) setNight(n);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const status = paused
    ? "Applying is paused."
    : applying
      ? `Applying is on. Sent ${sentToday}${cap !== null ? ` of ${cap}` : ""} today.`
      : "Applying is off. Seeker finds and scores jobs; nothing is sent.";

  const needs = needsFrom(night, profile, applying);

  if (compact) {
    // One red at a time: a dead or missing session stops everything and is the
    // only red state. Paused is amber because somebody chose it.
    const stopped = sessionMissing || (night?.session.live === false && applying);
    const tone = stopped
      ? "border-red-200 bg-red-50"
      : paused
        ? "border-amber-200 bg-amber-50"
        : "border-slate-200 bg-white";
    const mark = stopped ? "bg-red-600" : paused ? "bg-amber-500" : applying ? "bg-emerald-600" : "bg-slate-400";
    return (
      <section aria-label="Last night" className={`flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border px-4 py-3 text-sm ${tone}`}>
        <p className="flex items-center gap-2 font-semibold text-slate-950">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${mark}`} aria-hidden="true" />
          {stopped && sessionMissing ? "Applying is on, and Seeker is not signed in to SEEK." : status}
        </p>
        <p className="min-w-[16rem] flex-1 text-slate-700">
          {night === null
            ? "Reading last night…"
            : night.run === null
              ? "No run has been recorded for this profile yet."
              : `Last ${night.run.label ?? "run"} ${relative(night.run.finished_at)}: ${counts(night.run, night.sent)}.`}
          {night?.run && night.nothing_sent_because ? ` Nothing sent: ${night.nothing_sent_because}.` : ""}
        </p>
        {needsYou !== null && needsYou > 0 && (
          <a href={hrefFor({ name: "todo", profile })} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-950 no-underline hover:underline">
            <Badge tone="warning">{needsYou}</Badge>
            on your To do list
            <Icon name="chevronRight" size={14} />
          </a>
        )}
        {onDetails && (
          <Button variant={needs.length > 0 ? "secondary" : "ghost"} size="sm" onClick={onDetails}>
            {needs.length > 0 ? (
              <>
                <Badge tone="warning">{needs.length}</Badge>
                {needs.length === 1 ? "thing needs you" : "things need you"}
              </>
            ) : (
              "Overnight report"
            )}
            <Icon name="chevronRight" size={14} />
          </Button>
        )}
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-semibold tracking-tight text-slate-950">{showStatus ? status : "Last night"}</h2>
      {night === null ? (
        <p className="mt-1 text-sm text-slate-600">Reading last night…</p>
      ) : night.run === null ? (
        <p className="mt-1 text-sm text-slate-700">
          No run has been recorded for this profile yet. That is not a quiet night: nothing has looked for jobs.
        </p>
      ) : (
        <div className="mt-1 space-y-0.5 text-sm text-slate-700">
          <p>
            Last {night.run.label ?? "run"} finished {relative(night.run.finished_at)}: {counts(night.run, night.sent)}.
          </p>
          {night.nothing_sent_because !== null && <p className="font-medium text-slate-900">Nothing sent: {night.nothing_sent_because}.</p>}
          {night.full_run !== null && (
            <p className="text-slate-600">
              Last full run finished {relative(night.full_run.finished_at)}: {counts(night.full_run, null).replace(", apply step did not run", "")}
              {night.full_run.aborted ? `, stopped early: ${night.full_run.aborted}` : night.full_run.status !== 0 ? `, exit ${night.full_run.status}` : ""}.
            </p>
          )}
        </div>
      )}
      {needs.length > 0 && (
        <div className="mt-4 border-t border-slate-200 pt-4">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-slate-950">Needs you</h3>
            <Badge tone="warning">{needs.length}</Badge>
          </div>
          <ul className="mt-2 divide-y divide-amber-200 overflow-hidden rounded border border-amber-200 bg-amber-50">
            {needs.map((n) => (
              <li key={n.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm text-amber-950">
                <span>{n.text}</span>
                {n.href && (
                  <a href={n.href} className="font-semibold text-brand-800 underline">
                    {n.label}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
