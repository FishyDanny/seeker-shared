// What needs you: replies that ask for something, dates in the diary, and
// closing dates. See docs/plans/2026-10-07-todo-design.md.
//
// ## Why a page of its own
//
// On 7 October 2026 nine replies from one week asked for something -- five
// interview invitations and four assessments -- and none had been acted on.
// They were on the Applications tab as status proposals, among dozens of
// rejections and acknowledgements, under a badge that counted all of them
// alike. This page holds only what asks for something, and keeps holding it.
//
// ## Nothing here takes a reply off the list but the person
//
// Every button here records something through a route that already exists --
// the role's diary, its status -- or marks the reply in the person's own file.
// A reply leaves when something was recorded for its role after it arrived,
// so a newer email brings it back. Nothing reads a date out of an email: the
// quote is shown and the person types the date.
//
// The list is only as long as the mailbox record, though, and the header says
// so. `email-scan.ts` rewrites that record every run from a window reaching
// back 120 days at most, labelling every reply afresh, so a reply older than
// that -- or one relabelled as an acknowledgement -- leaves without anybody
// acting. Keeping a copy here would be a second record of the mailbox.

import { useCallback, useEffect, useState } from "react";
import { appendStage, fetchPrep, fetchTodo, markRepliesHandled, patchStatus } from "../api";
import { useHref } from "../profile-context";
import { hrefFor } from "../router";
import type {
  HandledHow,
  JobStatus,
  ReplyItem,
  StageKind,
  TodoSignal,
  TodoView as TodoData,
  UnverifiedMessage,
  UpcomingStage,
} from "../types";
import { Badge, Button, Card, Input, Section, Select, Skeleton, StatusPill, type Tone } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";
import AwaitingAnswers from "./AwaitingAnswers";
import HandoverPanel from "./HandoverPanel";
import ProgrammeWatch from "./ProgrammeWatch";
import HandSendQueue from "./HandSendQueue";
import ReferralTargets from "./ReferralTargets";
import SpeculativeLetters from "./SpeculativeLetters";
import OutreachDrafts from "./OutreachDrafts";
import RemindersPanel from "./RemindersPanel";
import { KINDS, today } from "./StagesPanel";

const SIGNAL_LABEL: Record<string, { label: string; tone: Tone }> = {
  interview: { label: "Interview", tone: "accent" },
  assessment: { label: "Assessment", tone: "info" },
  offer: { label: "Offer", tone: "success" },
  other: { label: "Reply", tone: "neutral" },
  rejection: { label: "Rejection", tone: "danger" },
  acknowledgement: { label: "Received", tone: "neutral" },
};

/** The replies that name something to do, newest of which picks the form's starting kind. */
const ASKING_KINDS: ReadonlySet<string> = new Set(["interview", "assessment", "offer"]);

/** The diary kind a reply most likely calls for. Only a starting point: the person picks. */
function stageKindFor(signalKind: string): StageKind {
  if (signalKind === "assessment") return "technical-assessment";
  if (signalKind === "interview") return "interview";
  if (signalKind === "offer") return "offer";
  return "other";
}

/**
 * When something that runs every few minutes last ran: a clock time today
 * ("at 11:38 am"), because "today" cannot tell a labeller that ran a minute ago
 * from one that stopped at breakfast.
 */
function lastRan(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return iso;
  if (age(iso) !== "today") return age(iso);
  return `at ${then.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}`;
}

function age(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return iso;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const day = new Date(then);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((start.getTime() - day.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
}

const READ_AS: Record<UnverifiedMessage["read_as"], string> = {
  interview: "an interview invitation",
  assessment: "an assessment or test",
  offer: "a job offer",
};

/**
 * Mail the labeller read as an interview, a test or an offer and could not
 * check, so it has no label and no star. Not a reply: the reading is
 * unchecked, so it is listed as a pointer to open the message, without the
 * model's quote and outside the count.
 */
function Unverified({ messages }: { messages: UnverifiedMessage[] }): JSX.Element {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-semibold">
        {messages.length === 1 ? "One email" : `${messages.length} emails`} may ask for something. Open{" "}
        {messages.length === 1 ? "it" : "them"} in Gmail.
      </p>
      <p className="mt-1">
        The labeller read {messages.length === 1 ? "this" : "these"} as asking for something, but could not find the
        sentence it based that on, so {messages.length === 1 ? "it has" : "they have"} no label and no star.
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {messages.map((m) => (
          <li key={`${m.received_at}|${m.subject}`}>
            <span className="font-semibold">{shortDate(m.received_at)}</span> · {m.from} · &ldquo;{m.subject}&rdquo;{" "}
            <span className="text-amber-800">(read as {READ_AS[m.read_as]})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function when(days: number): string {
  if (days < -1) return `${Math.abs(days)} days ago`;
  if (days === -1) return "yesterday";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function Message({ signal }: { signal: TodoSignal }): JSX.Element {
  const kind = SIGNAL_LABEL[signal.kind] ?? { label: signal.kind, tone: "neutral" as Tone };
  return (
    <li className="border-t border-slate-100 pt-2 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Badge tone={kind.tone}>{kind.label}</Badge>
        <span className="tabular-nums">
          {shortDate(signal.received_at)} ({age(signal.received_at)})
        </span>
        <span>&middot; {signal.from}</span>
      </div>
      <p className="mt-1 text-sm text-slate-700">{signal.subject}</p>
      {signal.quote !== "" && (
        <blockquote className="mt-1 border-l-2 border-slate-300 pl-3 text-sm italic text-slate-600">
          &ldquo;{signal.quote}&rdquo;
        </blockquote>
      )}
    </li>
  );
}

type FormMode = "date" | "done";

interface StageFormProps {
  mode: FormMode;
  initialKind: StageKind;
  busy: boolean;
  onSave: (kind: StageKind, on: string, prepare: string) => void;
  onCancel: () => void;
}

function StageForm({ mode, initialKind, busy, onSave, onCancel }: StageFormProps): JSX.Element {
  const [kind, setKind] = useState<StageKind>(initialKind);
  const [on, setOn] = useState(mode === "done" ? today() : "");
  const [prepare, setPrepare] = useState("");
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (on !== "") onSave(kind, on, prepare.trim());
      }}
    >
      <label className="flex w-56 flex-col gap-1 text-xs text-slate-600">
        What
        <Select value={kind} onChange={(e) => setKind(e.target.value as StageKind)}>
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex w-44 flex-col gap-1 text-xs text-slate-600">
        {mode === "done" ? "Done on" : "On or by"}
        <Input type="date" required value={on} onChange={(e) => setOn(e.target.value)} />
      </label>
      {mode === "date" && (
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-slate-600">
          Have ready (optional)
          <Input value={prepare} maxLength={2000} onChange={(e) => setPrepare(e.target.value)} placeholder="e.g. the Loom link, a quiet room" />
        </label>
      )}
      <Button type="submit" size="sm" busy={busy} disabled={on === ""}>
        {mode === "done" ? "Record it" : "Add to the diary"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
    </form>
  );
}

/**
 * The next-steps document for a reply, shown on request.
 *
 * Written on the Pi by `prep-docs.ts` when an employer asks for an interview,
 * an assessment or an offer: the email and the record quoted, questions to
 * prepare. Shown as text; it is markdown meant to be read, not rendered.
 */
function PrepPanel({ profile, prepKey }: { profile: string; prepKey: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next && text === null) {
      fetchPrep(profile, prepKey)
        .then(setText)
        .catch((e: unknown) => setFailed(errorText(e)));
    }
  };
  return (
    <div className="mt-3">
      <Button size="sm" variant="secondary" onClick={toggle}>
        {open ? "Hide next steps" : "Next steps document"}
      </Button>
      {open && (
        <div className="mt-2 max-h-96 overflow-auto rounded border border-slate-200 bg-slate-50 p-3">
          {failed !== null ? (
            <p className="text-sm text-slate-600">Could not load it: {failed}</p>
          ) : text === null ? (
            <Skeleton className="h-24" />
          ) : (
            <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800">{text}</pre>
          )}
        </div>
      )}
    </div>
  );
}

interface ReplyCardProps {
  item: ReplyItem;
  profile: string;
  onView: (view: TodoData) => void;
}

function ReplyCard({ item, profile, onView }: ReplyCardProps): JSX.Element {
  const linkTo = useHref();
  const [mode, setMode] = useState<FormMode | null>(null);
  const [busy, setBusy] = useState(false);
  const newest = item.signals[0];
  // Only a role on the board has a page, a diary and a status to record against.
  const jobId = item.on_board ? item.job_id : null;

  // Every action ends by reading the list again, so the card leaves only when
  // the server agrees something was recorded -- never because the button was
  // pressed.
  const act = async (work: () => Promise<TodoData | void>, done: string): Promise<void> => {
    setBusy(true);
    try {
      const returned = await work();
      onView(returned ?? (await fetchTodo(profile)));
      toast(done, "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const mark = (how: HandledHow): void => {
    void act(
      () => markRepliesHandled(profile, item.signals.map((s) => s.id), how),
      how === "not-a-task" ? "Marked as not a task." : "Marked as dealt with.",
    );
  };

  const withdraw = async (): Promise<void> => {
    if (jobId === null) return;
    const ok = await confirmDialog({
      title: "Not pursuing this role?",
      body: `Sets ${item.company} - ${item.job_title} to Withdrawn. Its replies leave this list; a new email from them brings it back.`,
      confirmLabel: "Withdraw",
      destructive: true,
    });
    if (!ok) return;
    await act(async () => {
      await patchStatus(profile, jobId, "Withdrawn");
    }, "Set to Withdrawn.");
  };

  const setStatus = (status: JobStatus): void => {
    if (jobId === null) return;
    void act(async () => {
      await patchStatus(profile, jobId, status);
    }, `Status set to ${status}.`);
  };

  const saveStage = (kind: StageKind, on: string, prepare: string): void => {
    if (jobId === null || mode === null) return;
    const expected = mode === "date";
    void act(async () => {
      await appendStage(profile, jobId, {
        id: `s${Date.now()}`,
        kind,
        on,
        expected,
        ...(expected && prepare !== "" ? { prepare } : {}),
      });
      setMode(null);
    }, expected ? "Added to the diary." : "Recorded.");
  };

  return (
    <Card as="article">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-slate-500">{item.company}</p>
          {jobId !== null ? (
            <a href={linkTo({ name: "job", id: jobId })} className="font-medium text-slate-900 hover:underline">
              {item.job_title}
            </a>
          ) : (
            <p className="font-medium text-slate-900">{item.job_title}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {item.status !== null ? (
            <StatusPill status={item.status} />
          ) : item.job_id !== null ? (
            <Badge
              tone="warning"
              title="This application is in the record of what was sent, but has no scored role here, so there is no diary or status to record against."
            >
              Not on your board
            </Badge>
          ) : (
            <Badge tone="warning" title="The mailbox could not tie this reply to an application.">
              Not matched to a role
            </Badge>
          )}
        </div>
      </header>

      <ul className="mt-3 flex flex-col gap-2">
        {item.signals.map((signal) => (
          <Message key={signal.id} signal={signal} />
        ))}
      </ul>

      {typeof item.prep === "string" && item.prep !== "" && <PrepPanel profile={profile} prepKey={item.prep} />}

      {mode !== null && newest !== undefined && (
        <StageForm
          mode={mode}
          initialKind={stageKindFor(item.signals.find((s) => ASKING_KINDS.has(s.kind))?.kind ?? newest.kind)}
          busy={busy}
          onSave={saveStage}
          onCancel={() => setMode(null)}
        />
      )}

      {mode === null && (
        <div className="mt-3 flex flex-wrap gap-2">
          {jobId !== null ? (
            <>
              <Button size="sm" onClick={() => setMode("date")} disabled={busy}>
                Add a date
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setMode("done")} disabled={busy}>
                Done it
              </Button>
              {item.proposed_status !== null && (
                <Button size="sm" variant="secondary" onClick={() => setStatus(item.proposed_status as JobStatus)} disabled={busy}>
                  Set status to {item.proposed_status}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => void withdraw()} disabled={busy}>
                Not pursuing
              </Button>
              <Button size="sm" variant="ghost" onClick={() => mark("not-a-task")} disabled={busy}>
                Not a task
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={() => mark("dealt-with")} disabled={busy}>
                Dealt with
              </Button>
              <Button size="sm" variant="ghost" onClick={() => mark("not-a-task")} disabled={busy}>
                Not a task
              </Button>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function Replies({ view, profile, onView }: { view: TodoData; profile: string; onView: (v: TodoData) => void }): JSX.Element {
  if (view.mailbox.state === "never") {
    return (
      <p className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-3 text-sm text-slate-600">
        This profile&rsquo;s mailbox has never been read, so replies cannot be listed here. Nothing below
        means nobody wrote.{" "}
        <a href={hrefFor({ name: "settings", profile })} className="font-medium text-brand-600 hover:underline">
          Mail settings
        </a>
      </p>
    );
  }
  if (view.mailbox.state === "unreadable") {
    return (
      <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        The record of what the mailbox said could not be read, so replies cannot be listed. This is not an
        empty inbox. The next mailbox scan rewrites it; until then, check your mail directly.
      </p>
    );
  }
  if (view.replies.length === 0) {
    return <p className="text-sm text-slate-500">No reply is waiting on you.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {view.replies.map((item) => (
        <ReplyCard key={item.key} item={item} profile={profile} onView={onView} />
      ))}
    </div>
  );
}

function Diary({ stages }: { stages: UpcomingStage[] }): JSX.Element {
  const linkTo = useHref();
  if (stages.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        Nothing in the diary. Add a date from a reply above, or from a role&rsquo;s own page.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {stages.map((stage) => (
        <li key={`${stage.job_id}:${stage.id}`} className="text-sm">
          <span className={`tabular-nums ${stage.days_away < 0 ? "font-medium text-amber-900" : "text-slate-500"}`}>
            {when(stage.days_away)}
          </span>{" "}
          <span className="text-slate-500">{KINDS.find((k) => k.kind === stage.kind)?.label ?? stage.kind}:</span>{" "}
          <a href={linkTo({ name: "job", id: stage.job_id })} className="font-medium text-slate-800 hover:underline">
            {stage.company} &mdash; {stage.job_title}
          </a>
          {stage.prepare && <span className="ml-1 text-slate-600">&middot; have ready: {stage.prepare}</span>}
          {stage.days_away < 0 && (
            <span className="ml-1 text-xs text-amber-800">
              &middot; passed without being marked as happened
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export interface TodoViewProps {
  profile: string;
  /** Called with the new count whenever the list changes, so the rail's badge keeps up. */
  onCount?: (needsYou: number) => void;
}

export default function TodoView({ profile, onCount }: TodoViewProps): JSX.Element {
  const [view, setView] = useState<TodoData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const show = useCallback(
    (next: TodoData): void => {
      setView(next);
      setProblem(null);
      onCount?.(next.needs_you);
    },
    [onCount],
  );

  useEffect(() => {
    let live = true;
    setView(null);
    fetchTodo(profile)
      .then((v) => {
        if (live) show(v);
      })
      .catch((e: unknown) => {
        if (live) setProblem(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [profile, show]);

  if (problem !== null) {
    return (
      <Card>
        <p className="text-sm text-red-800">The list could not be built: {problem}</p>
        <p className="mt-1 text-xs text-slate-500">
          This is not an empty list. Nothing on it can be trusted until it loads.
        </p>
      </Card>
    );
  }
  if (view === null) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const dueReminders = view.reminders.reminders.some((r) => r.bucket !== "later");

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">To do</h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-600">
          {view.needs_you === 0
            ? (view.labeller?.unverified ?? []).length > 0
              ? "Nothing on this list needs you, but look at the emails below."
              : "Nothing needs you right now."
            : `${view.needs_you} thing${view.needs_you === 1 ? " needs" : "s need"} you.`}{" "}
          Something leaves this list when you record it, and a new email brings it back. It shows
          what the last mailbox scan found, which reaches back 120 days and labels every reply again
          each night, so an older reply, or one relabelled as an acknowledgement, can drop off on its
          own.
          {view.mailbox.scanned_at !== null && <> Mailbox last read {age(view.mailbox.scanned_at)}.</>}
          {view.labeller?.state === "ran" && view.labeller.last_error === null && view.labeller.last_run_at !== null && (
            <> Gmail labels last applied {lastRan(view.labeller.last_run_at)}.</>
          )}
          {view.labeller?.state === "ran" && view.labeller.last_error !== null && (
            <>
              {" "}
              The Gmail labeller&rsquo;s last run
              {view.labeller.last_run_at !== null && <> {lastRan(view.labeller.last_run_at)}</>} did not finish, so the
              newest mail may not have its label yet. It tries again every 15 minutes.
            </>
          )}
          {view.labeller?.state === "unreadable" && (
            <> The Gmail labeller&rsquo;s record could not be read, so new mail is not being labelled.</>
          )}
        </p>
        {view.followups !== null && (
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Follow-up drafts, written {age(view.followups.generated_at)} to{" "}
            <code className="text-xs">sync/{profile}/{view.followups.file}</code>:{" "}
            {view.followups.act} repl{view.followups.act === 1 ? "y" : "ies"} to answer,{" "}
            {view.followups.chase_due} application{view.followups.chase_due === 1 ? "" : "s"} to chase now and{" "}
            {view.followups.chase_waiting} later, {view.followups.no_channel} with nothing to reply to. Nothing in them
            has been sent.
          </p>
        )}
      </div>

      {(view.labeller?.unverified ?? []).length > 0 && <Unverified messages={view.labeller?.unverified ?? []} />}

      <Section
        title={`Replies to act on${view.replies.length > 0 ? ` (${view.replies.length})` : ""}`}
        hint="Interviews, assessments, offers and other replies, newest first, each with the employer's own words."
      >
        <Replies view={view} profile={profile} onView={show} />
      </Section>

      <HandSendQueue profile={profile} />
      <OutreachDrafts profile={profile} />
      <AwaitingAnswers profile={profile} awaiting={view.awaiting} onView={show} />
      <ReferralTargets profile={profile} />
      <SpeculativeLetters profile={profile} />
      <ProgrammeWatch profile={profile} />

      {/* Not in needs_you: that count is replies and near diary dates only.
          Fifteen since 22 October 2026, when Danny asked to send many more of
          these by hand; the emails keep their five. */}
      <HandoverPanel profile={profile} limit={15} />


      <Section title="In the diary" hint="Dates you entered. A past one stays until you mark it as happened on the role's page.">
        <Diary stages={view.diary} />
      </Section>

      {dueReminders ? (
        <RemindersPanel view={view.reminders} />
      ) : (
        <Section title="Closing soon and follow-ups">
          <p className="text-sm text-slate-500">Nothing falling due.</p>
        </Section>
      )}
    </div>
  );
}
