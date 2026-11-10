// The full record for one role: the documents written for it, why it scored
// what it scored, what is missing, how to apply and follow up, and what has
// happened since.
//
// ## The order is Danny's (14 October 2026)
//
// Documents first, because taking the resume and letter is what the page is
// usually opened for; then "Why this score" beside "Gaps"; then the talking
// points; the application form; the follow-up; the timeline; then everything
// else. Every role's page keeps these sections in these places, so two roles
// compare by position.
//
// Above them sits the application as a task list (resume, cover letter, the
// form, the follow-up), each line a plain status tag, each a jump to its
// section. It shows the evidence rather than the conclusion, including where
// there is none: the score panel has an explicit "not recorded" state instead
// of reconstructing the arithmetic from the keyword lists.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type {
  ActionId,
  ApplicationState,
  CorrespondenceEntry,
  DashboardJob,
  JobDetail as JobDetailData,
  JobMeta,
  JobPriority,
  JobStatus,
  LetterTemplate,
  NewCorrespondence,
  RecommendedAction,
  ScoreBreakdown,
  SeekerConfig,
  TimelineEvent,
} from "../types";
import { JOB_PRIORITIES, JOB_STATUSES } from "../types";
import {
  deleteCorrespondence,
  fetchConfig,
  fetchJobDetail,
  logCorrespondence,
  patchMeta,
  patchStatus,
  setAction,
  type MetaPatch,
} from "../api";
import { canHavePack, webLink } from "../application-state";
import { useHref } from "../profile-context";
import { BOARD_LABELS, boardOf, isStudentOnly } from "../role-filters";
import { Badge, Button, Icon, Notice, STATUS_TONE, Section, Why, buttonClass, fieldClass, type Tone } from "../ui";
import ScoreMark, { isEstimate } from "./ScoreMark";
import ScoredByBadge from "./ScoredByBadge";
import StatusBadge from "./StatusBadge";
import PriorityBadge from "./PriorityBadge";
import DeadlineBadge from "./DeadlineBadge";
import EmployerRating from "./EmployerRating";
import LocationText from "./LocationText";
import InterviewMode from "./InterviewMode";
import ResumePanel from "./ResumePanel";
import CoverLetterPanel from "./CoverLetterPanel";
import MakeApplicationPanel from "./MakeApplicationPanel";
import ContactsPanel from "./ContactsPanel";
import StagesPanel from "./StagesPanel";
import DebriefsPanel from "./DebriefsPanel";
import OutreachPanel from "./OutreachPanel";
import ApplyPanel from "./ApplyPanel";

// Used until /api/config answers, and if it never does. Same values the config
// file ships with, so a failed fetch degrades to a correct explanation rather
// than a blank one.
const FALLBACK_CONFIG: SeekerConfig = {
  tailorThreshold: 60,
  coverLetterThreshold: 60,
  letterTemplates: ["classic", "sans", "modern", "compact"] as LetterTemplate[],
  contacts: {
    provider: "none",
    smtpProbe: false,
    maxPatternCandidates: 6,
  },
};

const STATUSES: JobStatus[] = JOB_STATUSES;

interface JobDetailProps {
  profile: string;
  jobId: string;
  onStatusChanged: (job: DashboardJob) => void;
}

function formatDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown date";
  return new Date(t).toLocaleString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Scrolls to a section without touching the hash, which is the router's. */
function jumpTo(id: string): void {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

/** A filename that says what the document is when it lands in Downloads. */
function documentName(company: string, kind: "Resume" | "Cover letter"): string {
  const safe = company.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${kind} - ${safe === "" ? "role" : safe}.pdf`;
}

/**
 * The score panel. When the breakdown is absent it says so and stops: the
 * matched and missing arrays are keyword lists, not the requirement set the
 * scorer divided by, so a reconstruction would print a different number from
 * the one that produced the score while looking exactly as authoritative.
 */
function ScorePanel({ score, breakdown }: { score: number; breakdown?: ScoreBreakdown }) {
  if (!breakdown) {
    return (
      <div className="rounded border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-700">
        <p className="font-semibold text-slate-900">The working was not recorded.</p>
        <p className="mt-1">
          This role was scored before the breakdown was kept. Nothing is shown rather than a reconstruction; score it
          again to record it.
        </p>
      </div>
    );
  }

  const rows: { label: string; value: string; hint: string }[] = [
    {
      label: "Keyword fit",
      value: breakdown.keyword_score.toFixed(1),
      hint: `${breakdown.matched_count} of ${breakdown.requirement_count} requirements backed by a verified block, scaled to 60`,
    },
    {
      label: "Metric fit",
      value: breakdown.metric_score.toFixed(1),
      hint: breakdown.metric_rationale ?? "out of 40",
    },
  ];

  return (
    <dl className="divide-y divide-slate-200 text-sm">
      {rows.map((row) => (
        <div key={row.label} className="py-2.5 first:pt-0">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="font-semibold text-slate-900">{row.label}</dt>
            <dd className="tabular-nums text-slate-950">{row.value}</dd>
          </div>
          <p className="mt-0.5 text-slate-600">{row.hint}</p>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 pt-2.5">
        <dt className="font-bold text-slate-950">Fit</dt>
        <dd className="text-base font-bold tabular-nums text-slate-950">{score}</dd>
      </div>
    </dl>
  );
}

const TIMELINE_DOT: Record<TimelineEvent["kind"], string> = {
  scraped: "bg-slate-400",
  scored: "bg-brand-600",
  resume_rendered: "bg-brand-400",
  status: "bg-emerald-600",
  correspondence: "bg-amber-500",
  action: "bg-violet-500",
};

function Timeline({ events }: { events: TimelineEvent[] }) {
  if (events.length === 0) {
    return <p className="text-sm text-slate-600">Nothing recorded yet.</p>;
  }
  return (
    <ol className="space-y-0">
      {events.map((event, i) => (
        <li key={`${event.kind}-${event.at}-${i}`} className="flex gap-3">
          <span className="flex flex-col items-center pt-1.5">
            {/* An upcoming event is hollow: it is a date, not a record. */}
            <span className={`h-2.5 w-2.5 flex-none rounded-full ${event.upcoming ? "border-2 border-slate-400 bg-white" : TIMELINE_DOT[event.kind]}`} />
            {i < events.length - 1 && <span className="mt-1 w-px flex-1 bg-slate-200" />}
          </span>
          <div className="min-w-0 pb-4">
            <p className={`text-sm font-semibold ${event.upcoming ? "text-slate-600" : "text-slate-950"}`}>
              {event.label}
              {event.upcoming && (
                <Badge tone="neutral" className="ml-2">
                  Upcoming
                </Badge>
              )}
            </p>
            {event.detail && <p className="text-sm text-slate-700">{event.detail}</p>}
            <p className="text-xs tabular-nums text-slate-600">{formatDate(event.at)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The operator's own fields on a role. The closing date is a date input, not
 * something read off the ad: "applications close soon" is exactly the input
 * that produces a confidently wrong deadline.
 */
function MetaPanel({ meta, status, busy, onSave }: { meta: JobMeta; status: JobStatus; busy: boolean; onSave: (patch: MetaPatch) => void }) {
  const [notes, setNotes] = useState(meta.notes ?? "");
  const [reason, setReason] = useState(meta.rejection_reason ?? "");

  // Re-sync when the server returns a fresh copy, e.g. after another edit.
  useEffect(() => setNotes(meta.notes ?? ""), [meta.notes]);
  useEffect(() => setReason(meta.rejection_reason ?? ""), [meta.rejection_reason]);

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="text-sm font-semibold text-slate-900">Notes</span>
        <span className="mt-0.5 block text-sm text-slate-600">Salary, the interview process, who you spoke to: anything the ad does not say.</span>
        <textarea
          value={notes}
          disabled={busy}
          rows={5}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => {
            if (notes !== (meta.notes ?? "")) onSave({ notes: notes === "" ? null : notes });
          }}
          className={`${fieldClass} mt-1.5`}
        />
      </label>

      {status === "Rejected" && (
        <label className="block">
          <span className="text-sm font-semibold text-slate-900">Why it was rejected</span>
          <span className="mt-0.5 block text-sm text-slate-600">Their stated reason, if they gave one.</span>
          <input
            type="text"
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => {
              if (reason !== (meta.rejection_reason ?? "")) onSave({ rejection_reason: reason === "" ? null : reason });
            }}
            className={`${fieldClass} mt-1.5`}
          />
        </label>
      )}
    </div>
  );
}

const ACTION_STATE_TAG: Record<RecommendedAction["state"], { label: string; tone: Tone }> = {
  recommended: { label: "Suggested", tone: "info" },
  waiting: { label: "Waiting", tone: "neutral" },
  blocked: { label: "Not yet", tone: "neutral" },
  done: { label: "Done", tone: "accent" },
  dismissed: { label: "Not relevant", tone: "neutral" },
};

function relativeDue(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const days = Math.round((t - Date.now()) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}

/**
 * The recommended actions. Every row is recomputed server-side from the role's
 * current state, so ticking one records only that. Rows marked `automatic` are
 * observations rather than choices: they show a completed state but offer no
 * checkbox, because unticking a fact would be a lie the UI lets you tell.
 */
function ActionList({ actions, busy, onSet }: { actions: RecommendedAction[]; busy: boolean; onSet: (id: ActionId, state: "done" | "dismissed" | "open") => void }) {
  const [showDismissed, setShowDismissed] = useState(false);
  const dismissed = actions.filter((a) => a.state === "dismissed");
  const visible = actions.filter((a) => a.state !== "dismissed" || showDismissed);

  if (actions.length === 0) {
    return <p className="text-sm text-slate-600">Nothing suggested. Archived roles get no suggestions.</p>;
  }

  return (
    <div>
      <ul className="divide-y divide-slate-200">
      {visible.map((action) => {
        const isDone = action.state === "done";
        const tag = ACTION_STATE_TAG[action.state];
        return (
          <li key={action.id} className="flex items-start gap-3 py-3 first:pt-0">
            <input
              type="checkbox"
              checked={isDone}
              disabled={busy || action.automatic || action.state === "blocked"}
              onChange={() => onSet(action.id, isDone ? "open" : "done")}
              aria-label={action.label}
              className="mt-0.5 h-4 w-4 flex-none disabled:opacity-40"
            />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2">
                <span className={`text-sm font-semibold ${isDone || action.state === "dismissed" ? "text-slate-600 line-through" : "text-slate-950"}`}>{action.label}</span>
                <Badge tone={tag.tone}>{tag.label}</Badge>
              </p>
              <p className="text-sm text-slate-700">{action.detail}</p>
              {action.state === "waiting" && action.due_at && <p className="mt-0.5 text-sm text-slate-600">Due {relativeDue(action.due_at)}</p>}
              {action.automatic && <p className="mt-0.5 text-xs text-slate-600">Tracked from what you have logged.</p>}
            </div>
            {!action.automatic && action.state !== "done" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onSet(action.id, action.state === "dismissed" ? "open" : "dismissed")}
                className="flex-none text-sm font-semibold text-slate-600 hover:text-slate-950 disabled:opacity-50"
              >
                {action.state === "dismissed" ? "Restore" : "Not relevant"}
              </button>
            )}
          </li>
        );
      })}
      </ul>

      {dismissed.length > 0 && (
        <button type="button" onClick={() => setShowDismissed((v) => !v)} className="mt-2 text-sm font-semibold text-brand-700 hover:underline">
          {showDismissed ? "Hide dismissed" : `Show ${dismissed.length} dismissed`}
        </button>
      )}
    </div>
  );
}

function CorrespondenceForm({ onSubmit, busy }: { onSubmit: (entry: NewCorrespondence) => void; busy: boolean }) {
  const [direction, setDirection] = useState<"sent" | "received">("sent");
  const [at, setAt] = useState("");
  const [subject, setSubject] = useState("");
  const [from, setFrom] = useState("");
  const [body, setBody] = useState("");

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    if (subject.trim() === "") return;
    onSubmit({
      direction,
      // A blank date means "now", which is the common case when logging a
      // message as it happens.
      at: at === "" ? new Date().toISOString() : new Date(at).toISOString(),
      subject: subject.trim(),
      from: from.trim() === "" ? undefined : from.trim(),
      body: body.trim() === "" ? undefined : body,
    });
    setSubject("");
    setFrom("");
    setBody("");
    setAt("");
  };

  return (
    <form onSubmit={submit} className="mt-5 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-base font-semibold text-slate-950">Log a message</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="text-sm font-semibold text-slate-900">Direction</span>
          <select value={direction} onChange={(e) => setDirection(e.target.value === "received" ? "received" : "sent")} className={`${fieldClass} mt-1`}>
            <option value="sent">Sent</option>
            <option value="received">Received</option>
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-900">
            When <span className="font-normal text-slate-600">(optional)</span>
          </span>
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className={`${fieldClass} mt-1`} />
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-900">
            Who <span className="font-normal text-slate-600">(optional)</span>
          </span>
          <input type="text" value={from} onChange={(e) => setFrom(e.target.value)} className={`${fieldClass} mt-1`} />
        </label>
      </div>
      <label className="block">
        <span className="text-sm font-semibold text-slate-900">Subject</span>
        <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} className={`${fieldClass} mt-1`} />
      </label>
      <label className="block">
        <span className="text-sm font-semibold text-slate-900">
          Message <span className="font-normal text-slate-600">(optional)</span>
        </span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} className={`${fieldClass} mt-1`} />
      </label>
      <Button type="submit" busy={busy} disabled={subject.trim() === ""}>
        Log message
      </Button>
    </form>
  );
}

function CorrespondenceList({ entries, onRemove }: { entries: CorrespondenceEntry[]; onRemove: (id: string) => void }) {
  if (entries.length === 0) {
    return <p className="text-sm text-slate-600">Nothing logged. Messages you add here also appear in the timeline.</p>;
  }
  return (
    <ul className="space-y-3">
      {entries.map((entry) => (
        <li key={entry.id} className="rounded border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-950">{entry.subject}</p>
              <p className="text-sm text-slate-600">
                {entry.direction === "sent" ? "Sent" : "Received"}
                {entry.from ? `, ${entry.from}` : ""}, {formatDate(entry.at)}
              </p>
            </div>
            {/* Set apart from the text it removes, and named for what it does. */}
            <Button variant="danger" size="sm" className="ml-4 flex-none" onClick={() => onRemove(entry.id)}>
              Remove
            </Button>
          </div>
          {entry.body && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-800">{entry.body}</p>}
        </li>
      ))}
    </ul>
  );
}

/** One line of the application's task list: what it is, where it stands, and a jump to it. */
function TaskLine({ label, tone, state, done, target }: { label: string; tone: Tone; state: string; done: boolean; target: string }) {
  return (
    <button
      type="button"
      onClick={() => jumpTo(target)}
      className="focus-inset group flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span
          className={`flex h-5 w-5 flex-none items-center justify-center rounded-full ${done ? "bg-slate-900 text-white" : "border-2 border-slate-300 bg-white"}`}
          aria-hidden="true"
        >
          {done && <Icon name="check" size={13} />}
        </span>
        <span className="truncate text-sm font-semibold text-slate-950 group-hover:underline">{label}</span>
      </span>
      <Badge tone={tone}>{state}</Badge>
    </button>
  );
}

function followUpState(actions: RecommendedAction[]): { state: string; tone: Tone; done: boolean } {
  const follow = actions.find((a) => a.id === "follow_up_email");
  if (follow === undefined || follow.state === "blocked") return { state: "Not yet", tone: "neutral", done: false };
  if (follow.state === "done") return { state: "Done", tone: "accent", done: true };
  if (follow.state === "dismissed") return { state: "Not needed", tone: "neutral", done: true };
  if (follow.state === "waiting" && follow.due_at) return { state: `Due ${relativeDue(follow.due_at)}`, tone: "warning", done: false };
  return { state: "Suggested", tone: "info", done: false };
}

/**
 * A role with an ad on file and no evaluation yet: an ad pasted in, which
 * "Make my application" scores first, or one waiting for the Claude Code
 * session that does the scoring on this install. Without this the page would
 * say "no evaluation exists" while the run that makes one was going, and the
 * paste form sends people exactly here.
 *
 * The panel asks the server about the id: with an ad on file it draws, and the
 * page reads the role again when the run gets past scoring; with none (an id
 * from another profile, or one that was never here) the page says that.
 */
function UnscoredRole({ profile, jobId, back, onScored }: { profile: string; jobId: string; back: ReactNode; onScored: () => void }) {
  // Null while the panel is finding out; false when the server has no ad for the id either.
  const [known, setKnown] = useState<boolean | null>(null);
  useEffect(() => {
    setKnown(null);
  }, [profile, jobId]);
  return (
    <div className="space-y-5">
      {back}
      {known === false && (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-700">
          No evaluation exists for that id in this profile. It may belong to another profile, or scoring has not reached it yet.
        </div>
      )}
      {known === true && (
        <header className="rounded-lg border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="text-2xl font-bold tracking-tight text-slate-950">This ad has been taken in</h2>
          <p className="mt-1 text-sm text-slate-700">
            It has not been scored yet, so the rest of this page is not here. It appears once the role has been scored.
          </p>
        </header>
      )}
      <MakeApplicationPanel
        profile={profile}
        jobId={jobId}
        employer={null}
        status={null}
        onState={(next) => {
          if (next !== null) setKnown(true);
        }}
        onMissing={() => setKnown(false)}
        onScored={onScored}
        onFinished={onScored}
      />
    </div>
  );
}

export default function JobDetail({ profile, jobId, onStatusChanged }: JobDetailProps) {
  const linkTo = useHref();
  const [detail, setDetail] = useState<JobDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<SeekerConfig>(FALLBACK_CONFIG);
  // Whether an application can be made for this role (null: not known yet), so the
  // letter panel can step aside for it; and a count that remakes the document panels
  // once a run has finished writing into them.
  const [packPossible, setPackPossible] = useState<boolean | null>(null);
  const [documentsVersion, setDocumentsVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchConfig()
      .then((next) => {
        if (!cancelled) setConfig(next);
      })
      .catch(() => {
        // The fallback above already holds the shipped values.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // `quiet` reads the role again without blanking the page, for a page that is
  // already showing something (a run finishing, a pasted ad that has just been
  // scored). A quiet read that fails leaves the page as it was.
  const load = useCallback(
    async (quiet = false): Promise<void> => {
      if (!quiet) setLoading(true);
      try {
        setDetail(await fetchJobDetail(profile, jobId));
        setError(null);
      } catch (err) {
        if (!quiet) {
          setDetail(null);
          setError(err instanceof Error ? err.message : "fetch_failed");
        }
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [profile, jobId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Another role: the last one's answer about packs is not this one's.
  useEffect(() => {
    setPackPossible(null);
    setDocumentsVersion(0);
  }, [profile, jobId]);

  // A role opens at its title. Hash navigation keeps the window's scroll, so
  // a role opened from far down the table used to open at its job description.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [jobId]);

  const changeStatus = async (status: JobStatus): Promise<void> => {
    if (!detail) return;
    setBusy(true);
    try {
      const updated = await patchStatus(profile, detail.job.id, status);
      onStatusChanged(updated);
      // Re-read rather than patching locally: the status change adds a timeline
      // entry that only the server knows the timestamp of.
      setDetail(await fetchJobDetail(profile, detail.job.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "status_update_failed");
    } finally {
      setBusy(false);
    }
  };

  const addEntry = async (entry: NewCorrespondence): Promise<void> => {
    setBusy(true);
    try {
      setDetail(await logCorrespondence(profile, jobId, entry));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "log_failed");
    } finally {
      setBusy(false);
    }
  };

  const changeAction = async (actionId: ActionId, state: "done" | "dismissed" | "open"): Promise<void> => {
    setBusy(true);
    try {
      setDetail(await setAction(profile, jobId, actionId, state));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "action_update_failed");
    } finally {
      setBusy(false);
    }
  };

  const saveMeta = async (patch: MetaPatch): Promise<void> => {
    setBusy(true);
    try {
      setDetail(await patchMeta(profile, jobId, patch));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "meta_update_failed");
    } finally {
      setBusy(false);
    }
  };

  const removeEntry = async (entryId: string): Promise<void> => {
    setBusy(true);
    try {
      setDetail(await deleteCorrespondence(profile, jobId, entryId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "remove_failed");
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <a href={linkTo({ name: "board" })} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:text-brand-800">
      <Icon name="arrowLeft" size={15} />
      All jobs
    </a>
  );

  if (loading && detail === null) {
    return (
      <div className="space-y-4">
        {back}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-6" aria-busy="true" aria-label="Loading the role">
          <div className="h-7 w-2/3 animate-pulse rounded bg-slate-200" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-slate-100" />
          <div className="h-4 w-1/3 animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    );
  }

  if (detail === null) {
    // No evaluation yet: an ad pasted in, which the run scores first, or an id that is not here at all.
    if (error === "job_not_found") {
      return <UnscoredRole profile={profile} jobId={jobId} back={back} onScored={() => void load(true)} />;
    }
    return (
      <div className="space-y-4">
        {back}
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-slate-700">
          This role could not be loaded. Reload the page to try again.
        </div>
      </div>
    );
  }

  const { job, ad, filter, timeline, correspondence, actions, meta } = detail;
  const matched = job.ad_keywords_matched ?? [];
  const missing = job.ad_keywords_missing ?? [];
  const board = BOARD_LABELS[boardOf(job.url)];
  // The address that was checked is the one linked, trimmed as the check read it.
  const adHref = webLink(job.url);
  const follow = followUpState(actions);
  const applied = job.status !== "New Match";

  return (
    <div className="space-y-5">
      {back}

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          That change did not save. Try again; if it keeps failing, reload the page.
        </div>
      )}

      {/* ------------------------------------------------------- title block */}
      <header className="rounded-lg border border-slate-200 bg-white p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1">
            {/* h2, not h1: the shell owns the page's only h1. */}
            <h2 className="text-2xl font-bold tracking-tight text-slate-950">{job.job_title}</h2>
            <p className="mt-1 text-base font-semibold text-slate-800">{job.company}</p>
            <EmployerRating profile={profile} jobId={job.id} />
            <p className="mt-1 text-sm text-slate-700">
              <LocationText location={job.location} distanceKm={job.distance_km} />
              {job.salary_range ? <span> &middot; {job.salary_range}</span> : null}
            </p>
            <p className="mt-0.5 text-sm text-slate-600">
              Found {new Date(job.date_found).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" })} on {board}
              {ad?.source && ad.source.toLowerCase() !== board.toLowerCase() ? ` (${ad.source})` : ""}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge status={job.status} />
              <PriorityBadge priority={meta.priority} />
              {/* The track is read from the record; an unlabelled role stays
                  unlabelled rather than being attributed to a search. */}
              {job.track && <Badge tone="neutral">{job.track}</Badge>}
              <DeadlineBadge deadline={meta.deadline} />
            </div>
          </div>
          {/* The number and which instrument produced it, as one block. */}
          <div className="flex flex-none flex-col items-center gap-1.5">
            <ScoreMark score={job.fitness_score} estimate={isEstimate(job.scored_by)} size="lg" />
            <span className="text-xs font-semibold text-slate-700">Fit</span>
            <ScoredByBadge scoredBy={job.scored_by} />
          </div>
        </div>

        {/* The three things a person sets about a role, in one row, with the
            two ways out to the employer at the end. */}
        <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-slate-200 pt-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-900">Status</span>
            <select value={job.status} disabled={busy} onChange={(e) => void changeStatus(e.target.value as JobStatus)} className={`${fieldClass} mt-1 w-auto`}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-900">Priority</span>
            <select
              value={meta.priority ?? ""}
              disabled={busy}
              onChange={(e) => void saveMeta({ priority: e.target.value === "" ? null : (e.target.value as JobPriority) })}
              className={`${fieldClass} mt-1 w-auto`}
            >
              <option value="">Not set</option>
              {JOB_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-900">Applications close</span>
            <input
              type="date"
              value={meta.deadline ?? ""}
              disabled={busy}
              onChange={(e) => void saveMeta({ deadline: e.target.value === "" ? null : e.target.value })}
              className={`${fieldClass} mt-1 w-auto`}
            />
          </label>
          <div className="ml-auto flex flex-wrap gap-2">
            {/* A pasted ad with no link is stored under a stand-in address; nothing is drawn for it. */}
            {adHref !== null && (
              <a href={adHref} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                Open the ad
                <Icon name="external" size={14} />
              </a>
            )}
            <button type="button" onClick={() => jumpTo("apply")} className={buttonClass("primary")}>
              <Icon name="form" size={16} />
              Application form
            </button>
          </div>
        </div>

        {job.restricted ? (
          <div className="mt-5 rounded border border-violet-200 bg-violet-50 px-4 py-3 text-violet-950">
            <p className="text-sm font-semibold">{isStudentOnly(job.restricted) ? "This role is for current students." : "This role is reserved for a group."}</p>
            <p className="mt-1 text-sm">
              {isStudentOnly(job.restricted) ? "The ad is for people still studying, and your record says your degree is finished." : "The ad restricts who may apply."} No
              letter is written for it and the autopilot will not apply.
            </p>
            <blockquote className="mt-2 border-l border-violet-400 pl-3 text-sm italic">{job.restricted.evidence}</blockquote>
            <Why className="mt-2">
              <p>
                It scores well because the experience does match; nothing is wrong with the score, the role is simply not
                open. If that sentence does not actually restrict who may apply, the detector is wrong. It is{" "}
                <code>pipeline/src/restricted.ts</code>, and it should be corrected there rather than worked around.
              </p>
            </Why>
          </div>
        ) : null}

        {job.ad_closed ? (
          <div className="mt-5">
            <Notice tone="warning">
              <p className="font-semibold">This ad has closed.</p>
              <p className="mt-0.5">
                Seen{job.ad_closed.checked_at ? ` on ${new Date(job.ad_closed.checked_at).toLocaleDateString("en-AU", { day: "numeric", month: "long" })}` : ""}: {job.ad_closed.reason}.
                {job.status === "New Match" ? " It is filed under Closed on the Jobs page; give it a status to bring it back." : ""}
              </p>
            </Notice>
          </div>
        ) : null}
      </header>

      {/* ------------------------------------------- the application, as a task list */}
      <nav aria-label="Your application" className="overflow-hidden rounded-lg border border-slate-200 bg-slate-200">
        <h2 className="sr-only">Your application</h2>
        {/* Four across only where each line has room for its label and its
            tag; two by two below that. The 1px gaps are the rules. */}
        <div className="grid gap-px sm:grid-cols-2 xl:grid-cols-4 [&>*]:bg-white">
          <TaskLine
            label="Resume"
            target="documents"
            done={job.resume_ready}
            state={job.resume_source === "tailored" ? "Tailored" : job.resume_source === "variant" ? "Variant" : "Not written"}
            tone={job.resume_source === "tailored" ? "accent" : "neutral"}
          />
          <TaskLine
            label="Cover letter"
            target="documents"
            done={job.cover_letter_ready}
            state={job.cover_letter_ready ? "Ready" : "No PDF"}
            tone={job.cover_letter_ready ? "accent" : "neutral"}
          />
          <TaskLine label="Application form" target="apply" done={applied} state={applied ? job.status : "Not sent"} tone={applied ? STATUS_TONE[job.status] : "neutral"} />
          <TaskLine label="Follow-up" target="follow-up" done={follow.done} state={follow.state} tone={follow.tone} />
        </div>
      </nav>

      {/* ------------------------------------------- 0. make my application */}
      <MakeApplicationPanel
        profile={profile}
        jobId={job.id}
        employer={job.company}
        status={job.status}
        // A state that could not be read says nothing about packs: the letter panel keeps checking rather than
        // offering the old bare-letter button. A role the server has no record of can have no pack.
        onState={(next: ApplicationState | null) => {
          if (next !== null) setPackPossible(canHavePack(next));
        }}
        onMissing={() => setPackPossible(false)}
        onFinished={() => {
          // The run wrote a resume and a letter into this role: read it again, and remake the panels that showed it without them.
          setDocumentsVersion((n) => n + 1);
          void load(true);
        }}
        onSent={(updated) => {
          onStatusChanged(updated);
          void load(true);
        }}
      />

      {/* ------------------------------------------------------- 1. documents */}
      <section id="documents" aria-label="Documents" className="grid gap-5 scroll-mt-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <ResumePanel
            key={`resume-${String(documentsVersion)}`}
            profile={profile}
            jobId={job.id}
            resumePath={job.resume_path}
            resumeReady={job.resume_ready}
            resumeSource={job.resume_source}
            fitnessScore={job.fitness_score}
            attachedVariant={meta.resume_variant}
            tailorThreshold={config.tailorThreshold}
            fileName={documentName(job.company, "Resume")}
            onChanged={setDetail}
          />
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <CoverLetterPanel
            profile={profile}
            jobId={job.id}
            templates={config.letterTemplates}
            fileName={documentName(job.company, "Cover letter")}
            packPossible={packPossible}
            onShowApplication={() => jumpTo("application")}
            refreshToken={documentsVersion}
          />
        </div>
      </section>

      {/* ------------------------------------------- 2. why this score | gaps */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          title="Why this score"
          hint={<ScoredByBadge scoredBy={job.scored_by} variant="full" />}
          why={
            <p>
              Which instrument scored it qualifies everything below: a breakdown of keyword coverage means something
              different when a model judged the ad than when a lexical scorer counted it.
            </p>
          }
        >
          <ScorePanel score={job.fitness_score} breakdown={job.score_breakdown} />
          <dl className="mt-4 space-y-1.5 border-t border-slate-200 pt-3 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-700">Profile blocks cited</dt>
              <dd className="font-semibold tabular-nums text-slate-950">{job.source_of_truth_blocks.length}</dd>
            </div>
            {filter && (
              <div className="flex justify-between gap-4">
                <dt className="text-slate-700">Pre-filter</dt>
                <dd className="font-semibold text-slate-950">
                  {filter.in_scope ? "In scope" : "Out of scope"}
                  {/* The pre-filter writes the literal string "none" when nothing
                      disqualified the ad, which is not worth a parenthetical. */}
                  {filter.disqualifier && filter.disqualifier.toLowerCase() !== "none" ? ` (${filter.disqualifier})` : ""}
                </dd>
              </div>
            )}
          </dl>
          {filter?.reason && <p className="mt-1 text-sm text-slate-600">{filter.reason}</p>}
        </Section>

        <Section title="Gaps" hint="Requirements with no verified block behind them">
          {missing.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {missing.map((item) => (
                <li key={item}>
                  <Badge tone="neutral">{item}</Badge>
                </li>
              ))}
            </ul>
          )}
          <p className={`text-sm leading-relaxed text-slate-800 ${missing.length > 0 ? "mt-3" : ""}`}>{job.gap_analysis}</p>
          <p className="mt-3 text-sm text-slate-600">Gaps are recorded, never papered over. Nothing here is filled in for you.</p>
        </Section>
      </div>

      {/* ------------------------------------------------- 3. talking points */}
      <Section title="Talking points" hint="Each cites the block of your profile that backs it">
        <InterviewMode talkingPoints={job.talking_points} />
      </Section>

      {/* --------------------------------------------- 4. the application form */}
      <section id="apply" className="scroll-mt-6 rounded-lg border border-slate-200 bg-white p-5">
        <ApplyPanel profile={profile} jobId={job.id} />
      </section>

      {/* ------------------------------------------------------ 5. follow-up */}
      <Section
        id="follow-up"
        className="scroll-mt-6"
        title="Follow-up"
        hint="An email built from this role's talking points"
        why={<p>The talking points are quoted word for word. Nothing in it is newly written about you.</p>}
      >
        <OutreachPanel profile={profile} jobId={job.id} />
      </Section>

      {/* ------------------------------------------------------- 6. timeline */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Timeline">
          <Timeline events={timeline} />
        </Section>

        <Section
          title="Suggested next steps"
          hint="Worked out from this role's status and dates"
          why={<p>The suggestions are not stored: they are recomputed every time, and only what you tick is kept.</p>}
        >
          <ActionList actions={actions} busy={busy} onSet={(id, state) => void changeAction(id, state)} />
        </Section>
      </div>

      {/* ------------------------------------------------- everything else */}
      <Section title="Matched requirements" hint={`${matched.length} backed by something in your profile`}>
        {matched.length === 0 ? (
          <p className="text-sm text-slate-600">None recorded.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {matched.map((item) => (
              <li key={item}>
                <Badge tone="accent">{item}</Badge>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 border-t border-slate-200 pt-3 text-xs text-slate-600">
          Blocks cited: <span className="font-mono">{job.source_of_truth_blocks.join(", ") || "none"}</span>
        </p>
      </Section>

      {/* Once an application is out this is the live part of the page. */}
      <StagesPanel jobId={job.id} />

      {/* His notes after each interview or test, beside the stages they belong to. */}
      <DebriefsPanel jobId={job.id} />

      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          title="Contacts"
          hint="Read out of the ad and worked out from the domain"
          why={<p>An address constructed from a naming pattern is labelled a guess for its whole life, however plausible it looks.</p>}
        >
          <ContactsPanel profile={profile} jobId={job.id} contactsConfig={config.contacts} />
        </Section>

        <Section title="Your notes" hint="Yours to fill in; none of this comes from the ad">
          <MetaPanel meta={meta} status={job.status} busy={busy} onSave={(patch) => void saveMeta(patch)} />
        </Section>
      </div>

      <Section title="Correspondence" hint="Logged by hand; this page does not read your mailbox">
        <CorrespondenceList entries={correspondence} onRemove={(id) => void removeEntry(id)} />
        <CorrespondenceForm onSubmit={(entry) => void addEntry(entry)} busy={busy} />
      </Section>

      <Section title="Job description" hint={ad?.source ? `As scraped from ${ad.source}` : undefined}>
        {ad === null ? (
          <p className="text-sm text-slate-600">
            The scraped ad is no longer on disk for this role, so the description cannot be shown. Use Open the ad above.
          </p>
        ) : (
          <div className="max-h-[36rem] overflow-auto">
            <p className="max-w-prose whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{ad.body}</p>
          </div>
        )}
      </Section>
    </div>
  );
}
