// The permanent record: what went out under the operator's name, and what came back.
//
// ## Why this is not part of the Today tab
//
// Today answers "is the machine working?" — session health, last night's run,
// the refusals worth turning into match rules. It is an operations screen and it
// is empty by mid-morning.
//
// This answers "what did I apply to, and has anyone replied?", which is a
// question about a career rather than about a run. It grows for as long as the
// system is used, it is read weeks later, and the thing somebody wants from it
// is usually one specific application rather than an overview. So the shape is
// different: today's group at the top because that is what changed since they
// last looked, then every earlier day underneath, and each card collapsed until
// asked.
//
// ## Collapsed by default, and the collapsed row carries the decision
//
// An expanded card is four hundred words — a cover letter, a table of screening
// answers, a filename. Twenty of those is a page nobody scrolls. So the collapsed
// row shows only what distinguishes one application from another (employer,
// role, when, current status) plus the one thing that might need action: an
// unread email signal.
//
// That last part is why the badge is on the collapsed row rather than inside.
// A rejection that only appears once you expand the right card is a rejection
// nobody sees.
//
// ## The confirm button is the whole argument about status
//
// `email-signals.json` is a pipeline artefact and the pipeline may not write the
// operator's status. So a signal arrives here as a *proposal*, shown beside the
// sentence the employer actually wrote, and applying it is a click that goes
// through the same endpoint the status dropdown uses. The record then says the
// operator set the status, because they did.
//
// The quote is not decoration. The note kept on this mailbox says most hits on
// "unsuccessful" and "other candidates" are boilerplate rather than rejections,
// and the first live run bore that out: two messages reading "the Full Stack
// Developer job with <employer> has closed" were classified as rejections
// until the prompt was corrected. Showing the sentence is what let that be seen
// in one glance, and it is what lets the operator overrule a wrong one without
// opening their mail.

import { STATUS_TONE } from "../ui";
const STATUS_CLASS: Record<string, string> = {
  neutral: "bg-slate-100 text-slate-700",
  info: "bg-sky-50 text-sky-800",
  success: "bg-emerald-50 text-emerald-800",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-red-50 text-red-800",
  accent: "bg-brand-50 text-brand-800",
};
import { useState } from "react";
import type { AutoApplication, AutoApplicationsView, JobStatus } from "../types";
import { patchStatus } from "../api";
import { useHref } from "../profile-context";

interface AutoAppliedProps {
  profile: string;
  view: AutoApplicationsView;
  onChanged: () => void;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
}

function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

// The status tones live in ui/index.tsx, shared with every other badge.

/** Signals that would change something. A proposal matching the current status is not news. */
function actionable(app: AutoApplication): AutoApplication["signals"] {
  return app.signals.filter(
    (s) => s.proposed_status !== null && s.proposed_status !== app.status,
  );
}

function Card({
  profile,
  app,
  onChanged,
}: {
  profile: string;
  app: AutoApplication;
  onChanged: () => void;
}): JSX.Element {
  const linkTo = useHref();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = actionable(app);

  async function confirm(status: JobStatus): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await patchStatus(profile, app.job_id, status);
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "could not update the status");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
        aria-expanded={open}
      >
        <span className="w-4 shrink-0 text-slate-500" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-slate-900">{app.title}</span>
          <span className="block truncate text-sm text-slate-500">{app.company}</span>
        </span>
        {pending.length > 0 && (
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
            {pending.length === 1 ? "1 update" : `${pending.length} updates`}
          </span>
        )}
        {/* Who authorised it. A decision a person made and a decision a rule
            made are both authorisations and they are not the same thing. */}
        <span
          className={`hidden shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ring-1 sm:inline ${
            app.authorised_by === "policy"
              ? "bg-violet-50 text-violet-700 ring-violet-200"
              : "bg-slate-100 text-slate-600 ring-slate-200"
          }`}
        >
          {app.authorised_by === "policy" ? "policy" : "you"}
        </span>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
            app.status === null
              ? "bg-slate-50 text-slate-500"
              : STATUS_CLASS[STATUS_TONE[app.status as JobStatus] ?? "neutral"]
          }`}
        >
          {/* Rendered rather than hidden. A blank where a status should be reads
              as a layout gap; "no status" is a fact about the record, and it is
              the normal state for an application imported from the hand-kept
              file, which has no evaluation to fall back to. */}
          {app.status ?? "no status"}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-slate-500">
          {timeOf(app.submitted_at)}
        </span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-slate-100 px-4 py-4 text-sm">
          {/* Proposals first: it is the only part of the card that asks for a decision. */}
          {pending.length > 0 && (
            <section className="rounded-md border border-amber-200 bg-amber-50 p-3">
              <h4 className="text-xs font-semibold text-amber-900">
                From your inbox
              </h4>
              {pending.map((signal) => (
                <div key={signal.id} className="mt-2 space-y-1">
                  <p className="text-slate-700">
                    <span className="font-medium">{signal.subject}</span>
                    <span className="text-slate-500">
                      {" "}
                      — {signal.from}, {new Date(signal.received_at).toLocaleDateString("en-AU")}
                    </span>
                  </p>
                  {signal.quote !== "" && (
                    <blockquote className="border-l-2 border-amber-300 pl-2 italic text-slate-600">
                      “{signal.quote}”
                    </blockquote>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void confirm(signal.proposed_status as JobStatus)}
                      className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                    >
                      Set status to {signal.proposed_status}
                    </button>
                    <span className="text-xs text-slate-500">
                      matched by {signal.match.replace(/-/g, " ")}
                    </span>
                  </div>
                </div>
              ))}
              {error !== null && <p className="mt-2 text-xs text-rose-700">{error}</p>}
              <p className="mt-2 text-xs text-amber-800">
                Nothing here has been applied. Read the sentence, then set the status yourself.
              </p>
            </section>
          )}

          <section>
            <h4 className="text-xs font-semibold text-slate-700">
              Documents
            </h4>
            <dl className="mt-1 space-y-1">
              <div className="flex gap-2">
                <dt className="w-28 shrink-0 text-slate-500">Resume</dt>
                <dd className="min-w-0 break-all font-mono text-xs text-slate-800">
                  {app.resume ?? <span className="font-sans italic text-slate-500">not recorded</span>}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-28 shrink-0 text-slate-500">Cover letter</dt>
                <dd className="min-w-0 flex-1">
                  {app.cover_letter === null ? (
                    <span className="italic text-slate-500">none was sent</span>
                  ) : (
                    <>
                      {app.cover_letter_edited && (
                        <span className="mb-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                          your edits applied
                        </span>
                      )}
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-sans text-xs leading-relaxed text-slate-700">
                        {app.cover_letter}
                      </pre>
                    </>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <section>
            <h4 className="text-xs font-semibold text-slate-700">
              Questions answered
            </h4>
            {/* "No record of the form" and "the form asked nothing" are different
                facts. Anything imported from the hand-kept markdown record has no
                run report and never will, and a card claiming zero questions
                would be asserting something about a form nobody read. */}
            {!app.has_run_record ? (
              <p className="mt-1 italic text-slate-500">
                No driver record for this application — it predates the run reports, or was sent by
                hand.
              </p>
            ) : app.questions.length === 0 ? (
              <p className="mt-1 italic text-slate-500">The form asked no screening questions.</p>
            ) : (
              <ul className="mt-1 space-y-2">
                {app.questions.map((q) => (
                  <li key={q.field_id} className="rounded bg-slate-50 p-2">
                    <p className="text-slate-700">{q.question}</p>
                    <p className="mt-0.5 font-medium text-slate-900">{q.intended}</p>
                    {/* The driver writes every field and reads it back. A mismatch
                        is the one thing on this card that means something went
                        wrong, so it is shown rather than summarised away. */}
                    {!q.verified && (
                      <p className="mt-0.5 text-xs text-rose-700">
                        not verified — the form held “{q.observed}” afterwards
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {app.errors.length > 0 && (
            <section>
              <h4 className="text-xs font-semibold text-rose-700">
                Logged by the driver
              </h4>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-rose-700">
                {app.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
            <a
              href={linkTo({ name: "job", id: app.job_id })}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
            >
              Open the full role
            </a>
            <span className="text-xs text-slate-500">
              {app.board} · authorised by {app.authorised_by}
              {app.authorised_by === "policy" && " (unattended)"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A proposal, lifted out of its card so it can sit at the top of the page.
 *
 * Inside the collapsed card it was reachable only by knowing which of forty
 * applications to expand, and the badge count on the tab was the only clue
 * that any existed. A rejection or an interview invitation is the most
 * important thing on this screen, so it is drawn first, with the sentence it
 * rests on, and the card underneath still carries the same controls.
 */
function Proposal({
  profile,
  app,
  signal,
  onChanged,
}: {
  profile: string;
  app: AutoApplication;
  signal: AutoApplication["signals"][number];
  onChanged: () => void;
}): JSX.Element {
  const linkTo = useHref();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proposed = signal.proposed_status;

  async function confirm(): Promise<void> {
    if (proposed === null) return;
    setBusy(true);
    setError(null);
    try {
      await patchStatus(profile, app.job_id, proposed);
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "could not update the status");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-amber-200 bg-white p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <a
          href={linkTo({ name: "job", id: app.job_id })}
          className="font-medium text-slate-800 hover:text-brand-700 hover:underline"
        >
          {app.company} — {app.title}
        </a>
        {/* How it was matched, verbatim. `seek-tracking-link` is a fact,
            `sender-domain` is strong, `employer-name` is a guess that is
            usually right, and the reader should know which before clicking. */}
        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
          {signal.match}
        </span>
      </div>
      {signal.quote !== "" && (
        <blockquote className="mt-2 border-l-2 border-slate-300 pl-3 text-sm italic text-slate-600">
          &ldquo;{signal.quote}&rdquo;
        </blockquote>
      )}
      <div className="mt-1 text-xs text-slate-500">
        {signal.from} · {new Date(signal.received_at).toLocaleDateString("en-AU")} ·{" "}
        {signal.subject}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-600">Proposed:</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            proposed === null ? "bg-slate-100 text-slate-600" : STATUS_TONE[proposed] ?? "bg-slate-100 text-slate-700"
          }`}
        >
          {proposed ?? "no change"}
        </span>
        <button
          type="button"
          disabled={busy || proposed === null}
          onClick={() => void confirm()}
          className="rounded-md bg-brand-600 px-3 py-1 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          Set it
        </button>
        {error !== null && <span className="text-xs text-rose-700">{error}</span>}
      </div>
    </div>
  );
}

export default function AutoApplied({
  profile,
  view,
  onChanged,
}: AutoAppliedProps): JSX.Element {
  const everything = [...view.today, ...view.history.flatMap((g) => g.applications)];
  const replies = everything.filter((a) => a.signals.length > 0).length;
  const proposals = everything.flatMap((app) =>
    actionable(app).map((signal) => ({ app, signal })),
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-lg font-semibold tabular-nums text-slate-900">{view.total}</div>
          <div className="text-xs text-slate-500">sent, all time</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-lg font-semibold tabular-nums text-slate-900">{view.today.length}</div>
          <div className="text-xs text-slate-500">sent today</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-lg font-semibold tabular-nums text-slate-900">{replies}</div>
          <div className="text-xs text-slate-500">with a reply on record</div>
        </div>
        <div
          className={`rounded-lg border px-3 py-2 ${
            view.pending_signals > 0
              ? "border-amber-200 bg-amber-50"
              : "border-slate-200 bg-white"
          }`}
        >
          <div
            className={`text-lg font-semibold tabular-nums ${
              view.pending_signals > 0 ? "text-amber-900" : "text-slate-900"
            }`}
          >
            {view.pending_signals}
          </div>
          <div className={`text-xs ${view.pending_signals > 0 ? "text-amber-700" : "text-slate-500"}`}>
            proposals waiting on you
          </div>
        </div>
      </div>

      {proposals.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="text-sm font-semibold text-amber-900">The mailbox found something</h2>
          <p className="mt-1 text-sm text-amber-800">
            A proposal, with the sentence it came from. Nothing changes until you click.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {proposals.map(({ app, signal }) => (
              <Proposal
                key={`${app.job_id}:${signal.id}`}
                profile={profile}
                app={app}
                signal={signal}
                onChanged={onChanged}
              />
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900">
            Today
            <span className="ml-2 text-sm font-normal text-slate-500">
              {view.today.length} sent
            </span>
          </h2>
          {/* "No employer has replied" and "nobody has looked" produce the same
              empty screen, and only one of them is good news. */}
          <p className="text-xs text-slate-500">
            {view.email_scanned_at === null
              ? "Your inbox has not been checked yet, so nothing here means nobody has replied."
              : `Inbox last read ${new Date(view.email_scanned_at).toLocaleString("en-AU")}`}
            {view.pending_signals > 0 && (
              <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-900">
                {view.pending_signals} awaiting your decision
              </span>
            )}
          </p>
        </div>

        {view.today.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-slate-300 bg-white px-4 py-6 text-center text-sm text-slate-500">
            Nothing has been sent today. That is the normal state before the nightly run, and it is
            also what a paused or disabled policy looks like — the Today tab says which.
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            {view.today.map((app) => (
              <Card key={app.job_id} profile={profile} app={app} onChanged={onChanged} />
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-slate-900">
          History
          <span className="ml-2 text-sm font-normal text-slate-500">
            {view.total - view.today.length} earlier
          </span>
        </h2>
        {view.history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nothing earlier is on record.</p>
        ) : (
          <div className="mt-2 space-y-5">
            {view.history.map((group) => (
              <div key={group.day}>
                <h3 className="mb-1.5 text-xs font-semibold text-slate-700">
                  {dayLabel(group.day)}
                  <span className="ml-2 font-normal normal-case tracking-normal text-slate-500">
                    {group.applications.length} sent
                  </span>
                </h3>
                <div className="space-y-2">
                  {group.applications.map((app) => (
                    <Card key={app.job_id} profile={profile} app={app} onChanged={onChanged} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
