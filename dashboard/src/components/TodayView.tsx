// The overnight report: what the unattended run did, and the switch that stops it.
//
// Reached as the Overnight tab of Jobs since Today and Jobs became one rail
// entry (14 October 2026); the one-line summary above the roles reads the same
// summary, so the line and this report cannot disagree.
//
// ## The ordering is the design
//
// Can it run at all, then what did it do, then what needs a decision, then
// everything else. Session health comes first because it is the only thing
// that silently zeroes everything else: "nothing to apply to today" and
// "signed out four days ago" produce the same empty screen. Recurring refusals
// come before the role list because they are the only thing here that is
// genuinely actionable.
//
// ## One warning at a time
//
// Exactly one condition is red: a missing session, which stops everything and
// needs a person. Paused is amber, because somebody chose it. A disabled policy
// is neither: it is the shipped default, and drawing it as a fault would make
// the safe state look like one.
//
// ## There is deliberately no "run now" button
//
// Every safety property of an unattended application lives in the CLI path
// and the systemd unit. A button here would be a second entry point with none
// of them. Pausing is a primary control; starting is not a control at all.

import { useEffect, useState } from "react";
import NightStrip from "./NightStrip";
import type { AutopilotOutcome, AutopilotView, RemindersView, TodoView, UpcomingStage } from "../types";
import { fetchTodo, fetchUpcoming, setAutopilotPause, type RunStatusView } from "../api";
import { useHref } from "../profile-context";
import RemindersPanel from "./RemindersPanel";
import { hrefFor } from "../router";
import { Badge, Button, Icon, Section, Stat, Why, fieldClass } from "../ui";
import ScoreMark from "./ScoreMark";

interface TodayViewProps {
  profile: string;
  view: AutopilotView;
  onChanged: (view: AutopilotView) => void;
  /**
   * Closing dates and follow-ups falling due. Null while loading or if the
   * fetch failed: the panel is additive, and its absence must not blank the
   * page somebody opened to check whether the run is healthy.
   */
  reminders: RemindersView | null;
  /** The nightly search report, per host. Null while loading or if it failed. */
  runStatus: RunStatusView | null;
}

function relative(iso: string | undefined): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "never";
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/**
 * Outcomes grouped into the three things a reader wants to tell apart: what
 * went out, what was refused for a reason worth reading, and what was filtered
 * before anything was touched. The third is the largest and least interesting,
 * and collapsing it is what makes the middle group visible.
 */
export function groupOf(outcome: AutopilotOutcome): "sent" | "refused" | "filtered" {
  if (outcome.outcome === "submitted" || outcome.outcome === "would_send") return "sent";
  if (
    outcome.outcome === "skipped_duplicate" ||
    outcome.outcome === "skipped_same_employer" ||
    outcome.outcome === "skipped_held_for_person" ||
    outcome.outcome === "skipped_pasted" ||
    outcome.outcome === "skipped_status" ||
    outcome.outcome === "skipped_stale_ad" ||
    outcome.outcome === "skipped_old_ad" ||
    outcome.outcome === "skipped_blocklist" ||
    outcome.outcome === "skipped_sales_title" ||
    outcome.outcome === "skipped_score"
  ) {
    return "filtered";
  }
  return "refused";
}

function OutcomeRow({ outcome }: { outcome: AutopilotOutcome }): JSX.Element {
  const linkTo = useHref();
  const sent = outcome.outcome === "submitted";
  return (
    <li className="flex items-start gap-3 py-2.5">
      {/* The autopilot only considers model-scored roles, so this is never an estimate. */}
      <ScoreMark score={outcome.score} />
      <div className="min-w-0 flex-1 text-sm">
        <a href={linkTo({ name: "job", id: outcome.job_id })} className="font-semibold text-slate-950 hover:text-brand-800">
          {outcome.company}
        </a>
        <span className="text-slate-700">, {outcome.title}</span>
        {/* The outcome code, verbatim: it is what the run log says and what a
            person searches the docs for. */}
        {!sent && <span className="ml-2 rounded-sm bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{outcome.outcome}</span>}
        <p className="mt-0.5 text-slate-600">{outcome.reason}</p>
      </div>
    </li>
  );
}

/**
 * How much is on the To do page. Hidden at zero and on a failed read: a line
 * that says "nothing needs you" every day is a line people stop reading.
 */
function NeedsYouLine({ profile }: { profile: string }) {
  const [todo, setTodo] = useState<TodoView | null>(null);
  const linkTo = useHref();

  useEffect(() => {
    let live = true;
    fetchTodo(profile)
      .then((t) => {
        if (live) setTodo(t);
      })
      .catch(() => {
        if (live) setTodo(null);
      });
    return () => {
      live = false;
    };
  }, [profile]);

  if (todo === null || todo.needs_you === 0) return null;

  const parts: string[] = [];
  const { replies, diary } = todo.counts;
  if (replies > 0) parts.push(`${replies} repl${replies === 1 ? "y" : "ies"}`);
  if (diary > 0) parts.push(`${diary} diary date${diary === 1 ? "" : "s"}`);

  return (
    <a
      href={linkTo({ name: "todo" })}
      className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 no-underline hover:bg-amber-100"
    >
      <span>
        <span className="font-semibold">{parts.join(" and ")}</span> {todo.needs_you === 1 ? "needs" : "need"} you.
      </span>
      <span className="inline-flex items-center gap-1 font-semibold">
        Open To do <Icon name="chevronRight" size={14} />
      </span>
    </a>
  );
}

/**
 * Dates in the diary, including ones that have passed and were not marked as
 * happened: an interview that was yesterday and still sits in the diary is
 * the most important thing on this page. Everything here was typed in by the
 * operator. Nothing infers a stage.
 */
function UpcomingSection({ profile }: { profile: string }) {
  const [stages, setStages] = useState<UpcomingStage[] | null>(null);
  const linkTo = useHref();

  useEffect(() => {
    let live = true;
    fetchUpcoming(profile)
      .then((s) => {
        if (live) setStages(s);
      })
      .catch(() => {
        // Silent, and only here: taking the report down because a diary could
        // not be read would be the wrong trade.
        if (live) setStages([]);
      });
    return () => {
      live = false;
    };
  }, [profile]);

  if (stages === null || stages.length === 0) return null;

  const overdue = stages.filter((s) => s.days_away < 0);
  const soon = stages.filter((s) => s.days_away >= 0);

  const when = (days: number): string => {
    if (days < -1) return `${Math.abs(days)} days ago`;
    if (days === -1) return "Yesterday";
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    return `In ${days} days`;
  };

  return (
    <section className={`rounded-lg border p-5 ${overdue.length > 0 ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-950">
        In the diary
        {overdue.length > 0 && <Badge tone="warning">{overdue.length} past its date</Badge>}
      </h2>
      <ul className="mt-3 divide-y divide-slate-200">
        {[...overdue, ...soon].map((stage) => (
          <li key={`${stage.job_id}:${stage.id}`} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
            <span className={`w-28 shrink-0 tabular-nums ${stage.days_away < 0 ? "font-semibold text-amber-950" : "text-slate-700"}`}>{when(stage.days_away)}</span>
            <a href={linkTo({ name: "job", id: stage.job_id })} className="font-semibold text-slate-950 hover:text-brand-800">
              {stage.company}, {stage.job_title}
            </a>
            {stage.prepare && <span className="text-slate-700">Have ready: {stage.prepare}</span>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-slate-600">You typed each of these on a role&rsquo;s page. A date that has passed stays until you say what happened.</p>
    </section>
  );
}

export default function TodayView({ profile, view, onChanged, reminders, runStatus }: TodayViewProps): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const run = view.last_run;
  // A missing SEEK session only matters to somebody applying is on for: a
  // brand-new account with nothing agreed was once shown a red card for a
  // feature that was off.
  const sessionMissing = !view.session.exists && view.policy_enabled && !view.policy_consent_missing;

  const togglePause = async (next: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setAutopilotPause(profile, next, next ? reason : undefined));
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "pause_failed");
    } finally {
      setBusy(false);
    }
  };

  const outcomes = run?.outcomes ?? [];
  const sent = outcomes.filter((o) => groupOf(o) === "sent");
  const refused = outcomes.filter((o) => groupOf(o) === "refused");
  const filtered = outcomes.filter((o) => groupOf(o) === "filtered");

  const stateTitle = sessionMissing
    ? "Not signed in to SEEK"
    : view.pause.paused
      ? "Paused"
      : view.policy_enabled
        ? "Running"
        : view.policy_consent_missing
          ? "Not agreed to"
          : "Not enabled";

  return (
    <div className="flex flex-col gap-5">
      <NeedsYouLine profile={profile} />
      <NightStrip
        profile={profile}
        applying={view.policy_enabled && !view.policy_consent_missing}
        paused={view.pause.paused}
        sentToday={view.sent_today}
        cap={view.policy?.daily_cap ?? null}
        showStatus={false}
      />
      <UpcomingSection profile={profile} />

      {/* ---------------------------------------------------------- state */}
      <section
        className={`rounded-lg border p-5 ${
          sessionMissing ? "border-red-200 bg-red-50" : view.pause.paused ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold tracking-tight text-slate-950">Applying: {stateTitle}</h2>

            {/* Paused always shows, whatever else is true: a paused install with
                an expired cookie must not read as merely signed out. */}
            {view.pause.paused && sessionMissing && (
              <p className="mt-1">
                <Badge tone="warning">Also paused by you{view.pause.since ? ` ${relative(view.pause.since)}` : ""}; signing in will not resume it</Badge>
              </p>
            )}

            {sessionMissing ? (
              <p className="mt-1 max-w-2xl text-sm text-red-900">
                Seeker cannot send anything until it is signed in to SEEK.{" "}
                <a href={hrefFor({ name: "settings", profile })} className="font-semibold underline">
                  Sign in to SEEK
                </a>
                ; it emails you a code and reads it for you.
              </p>
            ) : view.pause.paused ? (
              <>
                <p className="mt-1 max-w-2xl text-sm text-amber-950">
                  You stopped unattended applications {view.pause.since ? relative(view.pause.since) : ""}
                  {view.pause.reason ? `: ${view.pause.reason}` : "."} Nothing is sent until you resume.
                </p>
                {/* Asked after pausing, not before: the moment to write the note
                    is after the urgency, not during it. */}
                {view.pause.reason === undefined && (
                  <form
                    className="mt-3 flex max-w-md items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void togglePause(true);
                    }}
                  >
                    <label className="flex-1 text-sm font-semibold text-amber-950">
                      Note for later <span className="font-normal">(optional)</span>
                      <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} className={`${fieldClass} mt-1 font-normal`} />
                    </label>
                    <Button type="submit" variant="secondary" disabled={busy || reason.trim() === ""}>
                      Save note
                    </Button>
                  </form>
                )}
              </>
            ) : view.policy_enabled ? (
              <p className="mt-1 max-w-2xl text-sm text-slate-700">
                The standing policy is on. Session saved {view.session.age_hours === null ? "at an unknown time" : `${Math.round(view.session.age_hours)}h ago`}.{" "}
                {view.sent_today} sent today, {view.sent_total} in total.
              </p>
            ) : view.policy_consent_missing ? (
              // The file asks to apply and nobody has agreed, so nothing is sent.
              <p className="mt-1 max-w-2xl text-sm text-slate-700">
                The policy is switched on, but nobody has agreed to automatic applying for this profile, so nothing is
                sent.{" "}
                <a href={hrefFor({ name: "settings", profile })} className="font-semibold text-brand-700 underline">
                  Read what it means and agree
                </a>{" "}
                to start it.
              </p>
            ) : (
              <p className="mt-1 max-w-2xl text-sm text-slate-700">
                Nothing is sent automatically. You can read and agree to the standing rules on{" "}
                <a href={hrefFor({ name: "settings", profile })} className="font-semibold text-brand-700 underline">
                  Settings
                </a>
                .
              </p>
            )}
          </div>

          {/* The stop switch: one click, no fields to fill first. The reason is
              asked for afterwards, while paused. */}
          {/* Only where there is something to stop or resume: pausing a policy
              that sends nothing would be a control that does nothing. Set apart
              from the explanation by a rule and space. */}
          {(view.pause.paused || (view.policy_enabled && !view.policy_consent_missing)) && (
          <div className="flex shrink-0 flex-col items-stretch gap-2 sm:border-l sm:border-slate-200 sm:pl-5">
            {view.policy_enabled &&
              !view.policy_consent_missing &&
              (() => {
                // The saved verdict of the last real check wins over the file's
                // age; only one of them has actually looked.
                const verdict = view.session.live;
                const good = verdict === null ? view.session.exists : verdict;
                const checked = view.session.checked_at ? relative(view.session.checked_at) : null;
                const label =
                  verdict === true
                    ? `Signed in, checked ${checked ?? "recently"}`
                    : verdict === false
                      ? `Session dead, checked ${checked ?? "recently"}`
                      : view.session.exists
                        ? "Saved, never checked"
                        : "Not signed in";
                return (
                  <div className={`rounded border px-3 py-2 ${good ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-100"}`}>
                    <div className={`text-xs font-semibold ${good ? "text-emerald-800" : "text-red-800"}`}>SEEK session</div>
                    <div className={`text-sm font-semibold ${good ? "text-emerald-900" : "text-red-900"}`}>{label}</div>
                  </div>
                );
              })()}
            {view.pause.paused ? (
              <Button busy={busy} onClick={() => void togglePause(false)}>
                Resume applications
              </Button>
            ) : (
              <Button variant="secondary" busy={busy} onClick={() => void togglePause(true)}>
                Pause applications
              </Button>
            )}
          </div>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-700">
            That did not change. Try again; if it keeps failing, reload the page.
          </p>
        )}

        {/* The operative numbers, always, on or off: "what will it do?" is the
            question either way, and before this line the only answer was a
            JSON file on another host. */}
        {view.policy && (
          <>
            <dl className="mt-4 grid grid-cols-1 gap-x-8 border-t border-slate-200 pt-3 text-sm sm:grid-cols-3">
              <div className="flex justify-between gap-4 py-1 sm:block">
                <dt className="text-slate-700">At most</dt>
                <dd className="font-semibold tabular-nums text-slate-950">{view.policy.daily_cap} a day</dd>
              </div>
              <div className="flex justify-between gap-4 py-1 sm:block">
                <dt className="text-slate-700">Only roles scoring</dt>
                <dd className="font-semibold tabular-nums text-slate-950">{view.policy.min_score} or more</dd>
              </div>
              <div className="flex justify-between gap-4 py-1 sm:block">
                <dt className="text-slate-700">On</dt>
                <dd className="font-semibold text-slate-950">{view.policy.boards.length === 0 ? "No boards" : view.policy.boards.join(", ")}</dd>
              </div>
            </dl>
            <p className="mt-2 text-sm text-slate-600">
              Never a form it could not fill completely. Each of these can only stop an application.{" "}
              <a href={hrefFor({ name: "settings", profile })} className="font-semibold text-brand-700 underline">
                Change them on Settings
              </a>
            </p>
          </>
        )}
      </section>

      {/* A closing date is the only thing here that expires, so it comes before
          the refusals. */}
      {reminders !== null && <RemindersPanel view={reminders} />}

      {view.recurring_refusals.length > 0 && (
        <Section
          title="Questions nothing can answer yet"
          hint="Each refused an application that was otherwise ready"
          why={<p>Either a match rule to add, or a fact to record in your profile. A question refusing several roles costs applications every day it goes unanswered.</p>}
        >
          <ul className="divide-y divide-slate-200">
            {view.recurring_refusals.map((r) => (
              <li key={r.question} className="flex items-baseline gap-3 py-2.5 text-sm">
                <Badge tone="neutral">{r.count}&times;</Badge>
                <div>
                  <p className="text-slate-950">&ldquo;{r.question}&rdquo;</p>
                  <p className="mt-0.5 text-slate-600">Not in your record, and nothing here will guess one. Answer it on the role&rsquo;s application form, or add the fact to your profile.</p>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* The nightly report's counts, one host at a time: the half of the night
          that finds and scores. They come from a different file from the run
          below and can disagree; a search that found 176 ads and sent nothing is
          an ordinary night. */}
      {runStatus !== null && runStatus.runs.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          {runStatus.runs.map((r) => (
            <div key={`${r.host}/${r.slug}`} className="[&+&]:mt-5 [&+&]:border-t [&+&]:border-slate-200 [&+&]:pt-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold tracking-tight text-slate-950">Last search{runStatus.runs.length > 1 ? ` (${r.host})` : ""}</h2>
                <span className="text-sm text-slate-600">
                  {relative(r.finished_at)}
                  {r.aborted ? ", stopped early" : ""}
                </span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="ads found" value={r.counts.scraped} />
                <Stat label="kept for scoring" value={r.counts.queued} />
                <Stat label="scored" value={r.counts.scored} />
                <Stat label="sent" value={r.counts.sent} />
              </div>
              {r.aborted && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-900">{r.aborted}</p>}
              {r.steps && r.steps.some((s) => s.state !== "ok") && (
                <ul className="mt-3 space-y-1 text-sm">
                  {r.steps
                    .filter((s) => s.state !== "ok")
                    .map((s) => (
                      <li key={`${s.name}-${s.finished_at}`} className={`rounded px-3 py-1.5 ${s.state === "fail" ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-950"}`}>
                        <span className="font-semibold">{s.state === "fail" ? "Failed" : "Skipped"}:</span> {s.name}
                        {s.reason ? `: ${s.reason}` : ""}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          ))}
        </section>
      )}

      {/* ---------------------------------------------------------- last run */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight text-slate-950">{run === null ? "No run yet" : run.dry_run ? "Last run (rehearsal)" : "Last run"}</h2>
          {run && (
            <span className="text-sm text-slate-600">
              {relative(run.started_at)}, policy {run.policy_hash}, cap {run.cap}
            </span>
          )}
        </div>

        {run === null ? (
          <p className="mt-2 text-sm text-slate-700">Nothing has applied for anything yet. Each run keeps a record of what it considered and sent, and it appears here.</p>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="considered" value={run.considered} />
              <Stat label={run.dry_run ? "would have sent" : "sent"} value={run.dry_run ? (run.would_send ?? 0) : run.submitted} />
              <Stat label="refused after reading" value={refused.length} />
              <Stat label="filtered before opening" value={filtered.length} />
            </div>

            {/* A benign stop and a real failure must not share a colour:
                spending the day's budget is the system working. */}
            {run.fatal && <p className={`mt-3 rounded px-3 py-2 text-sm ${run.fatal_is_benign ? "bg-slate-50 text-slate-700" : "bg-red-50 text-red-900"}`}>{run.fatal}</p>}

            {sent.length > 0 && (
              <ul className="mt-4 divide-y divide-slate-200">
                {sent.map((o) => (
                  <OutcomeRow key={o.job_id} outcome={o} />
                ))}
              </ul>
            )}

            {refused.length > 0 && (
              <>
                <h3 className="mt-5 text-base font-semibold text-slate-950">Refused after reading the form ({refused.length})</h3>
                <p className="text-sm text-slate-600">Each is worth a rule or a recorded answer.</p>
                <ul className="mt-1 divide-y divide-slate-200">
                  {refused.map((o) => (
                    <OutcomeRow key={o.job_id} outcome={o} />
                  ))}
                </ul>
              </>
            )}

            {/* Collapsed, not hidden: a count that disappears reads as a run that
                considered fewer roles than it did. */}
            {filtered.length > 0 && (
              <details className="group mt-5">
                <summary className="inline-flex items-center gap-1 rounded-sm text-sm font-semibold text-brand-700 hover:underline">
                  Filtered before the form was opened ({filtered.length})
                  <Icon name="chevronDown" size={14} className="transition-transform group-open:rotate-180" />
                </summary>
                <ul className="mt-1 divide-y divide-slate-200">
                  {filtered.map((o) => (
                    <OutcomeRow key={o.job_id} outcome={o} />
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        <Why className="mt-4" label="Why is there no Run now button?">
          <p>
            Every safety property of an unattended application (the plan-hash binding, the refusal to supply an answer,
            the read-back, the daily cap counted from the ledger) lives in the scheduled run. A button here would be a
            second way in with none of them. Pausing is a control; starting is not.
          </p>
        </Why>
      </section>
    </div>
  );
}
