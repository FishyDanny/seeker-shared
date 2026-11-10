// What happened after the application went out.
//
// Everything here is typed by the operator. Nothing infers a stage, nothing is
// produced by silence, and there is no stage meaning "no reply" — the same rule
// the email signals follow, for the same reason: that would be a decision about
// what to do rather than a report of what happened.
//
// The mailbox may propose one day, quoting the employer's own sentence, and the
// person clicks. Until then this is a diary that happens to sit next to the
// evidence — the talking points, the resume that was sent, the letter that was
// sent — which is the entire argument for it being here rather than in a notes
// file.

//
// Since 9 November 2026 a stage may carry a result he chooses and a start time
// with its zone, and each one downloads as a calendar file. Nothing fills in a
// result for him; the outcomes view counts interviews and offers from them.

import { useEffect, useState } from "react";
import type { RoleTimeline, Stage, StageKind, StageResult } from "../types";
import { fetchStages, saveStages, stageCalendarUrl } from "../api";
import { useProfile } from "../profile-context";
import { Why } from "../ui";

export const KINDS: { kind: StageKind; label: string }[] = [
  { kind: "applied", label: "Applied" },
  { kind: "acknowledged", label: "Acknowledged" },
  { kind: "screening-call", label: "Screening call" },
  { kind: "one-way-video", label: "One-way video" },
  { kind: "technical-assessment", label: "Technical assessment" },
  { kind: "take-home", label: "Take-home" },
  { kind: "assessment-centre", label: "Assessment centre" },
  { kind: "interview", label: "Interview" },
  { kind: "final-interview", label: "Final interview" },
  { kind: "reference-check", label: "Reference check" },
  { kind: "offer", label: "Offer" },
  { kind: "declined", label: "Declined" },
  { kind: "rejected", label: "Rejected" },
  { kind: "withdrawn", label: "Withdrawn" },
  { kind: "other", label: "Something else" },
];

/** The results he can choose. Absent is "nothing chosen yet", not a result. */
export const RESULTS: { result: StageResult; label: string }[] = [
  { result: "pending", label: "Waiting to hear" },
  { result: "progressed", label: "Went through" },
  { result: "unsuccessful", label: "Unsuccessful" },
  { result: "offer", label: "Offer" },
];

/** Zones offered beside a time. Sydney first: it is the default the server applies. */
export const ZONES = [
  "Australia/Sydney",
  "Australia/Brisbane",
  "Australia/Adelaide",
  "Australia/Perth",
  "Pacific/Auckland",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
  "UTC",
];

export function label(kind: StageKind): string {
  return KINDS.find((k) => k.kind === kind)?.label ?? kind;
}

export function today(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

export default function StagesPanel({ jobId }: { jobId: string }) {
  const profile = useProfile();
  const [timeline, setTimeline] = useState<RoleTimeline | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<{
    kind: StageKind;
    on: string;
    time: string;
    tz: string;
    expected: boolean;
    note: string;
    prepare: string;
  }>({
    kind: "interview",
    on: today(),
    time: "",
    tz: ZONES[0] as string,
    expected: true,
    note: "",
    prepare: "",
  });

  useEffect(() => {
    let live = true;
    fetchStages(profile, jobId)
      .then((t) => {
        if (live) setTimeline(t);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [profile, jobId]);

  const persist = async (stages: Stage[]): Promise<void> => {
    setSaving(true);
    setProblem(null);
    try {
      setTimeline(await saveStages(profile, jobId, stages));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const add = (): void => {
    const stages = [
      ...(timeline?.stages ?? []),
      {
        id: `s${Date.now()}`,
        kind: draft.kind,
        on: draft.on,
        expected: draft.expected,
        ...(draft.note.trim() === "" ? {} : { note: draft.note.trim() }),
        ...(draft.prepare.trim() === "" ? {} : { prepare: draft.prepare.trim() }),
        // A zone goes only with a time; the server refuses one without.
        ...(draft.time === "" ? {} : { time: draft.time, tz: draft.tz }),
      },
    ];
    void persist(stages);
    setDraft({ ...draft, time: "", note: "", prepare: "" });
  };

  const stages = timeline?.stages ?? [];

  /** Set or clear the result he chose for one stage. */
  const setResult = (id: string, result: StageResult | ""): void => {
    void persist(
      stages.map((s) => {
        if (s.id !== id) return s;
        const { result: _old, ...rest } = s;
        void _old;
        return result === "" ? rest : { ...rest, result };
      }),
    );
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-semibold tracking-tight text-slate-950">What happened after you applied</h2>
      <p className="mt-0.5 text-sm text-slate-600">Yours entirely: nothing here is filled in for you.</p>
      <Why className="mb-4 mt-2">
        <p>
          Nothing is guessed from an email, and nothing appears because time passed. It is kept here rather than in
          a notes file because the resume and letter that were actually sent are on this page.
        </p>
      </Why>

      {problem !== null && (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </div>
      )}

      {stages.length === 0 ? (
        <p className="mb-3 text-sm text-slate-500">Nothing recorded yet.</p>
      ) : (
        <ol className="mb-4 flex flex-col gap-2">
          {stages.map((stage, index) => (
            <li
              key={stage.id}
              className={`rounded-lg border px-3 py-2 ${
                stage.expected ? "border-blue-200 bg-blue-50" : "border-slate-200 bg-slate-50"
              }`}
            >
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-medium text-slate-800">{label(stage.kind)}</span>
                <span className="tabular-nums text-xs text-slate-500">
                  {stage.on}
                  {stage.time !== undefined && ` ${stage.time}${stage.tz !== undefined && stage.tz !== ZONES[0] ? ` (${stage.tz})` : ""}`}
                </span>
                {stage.expected && (
                  <span className="rounded bg-blue-100 px-1.5 py-0.5 text-xs font-medium text-blue-800">
                    in the diary
                  </span>
                )}
                <span className="flex-1" />
                <a
                  href={stageCalendarUrl(profile, jobId, index)}
                  download
                  className="text-xs font-medium text-blue-700 hover:underline"
                  title={stage.time !== undefined ? "A timed calendar entry" : "An all-day calendar entry"}
                >
                  add to calendar
                </a>
                {stage.expected && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void persist(
                        stages.map((s) => (s.id === stage.id ? { ...s, expected: false } : s)),
                      )
                    }
                    className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-50"
                  >
                    it happened
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void persist(stages.filter((s) => s.id !== stage.id))}
                  className="text-xs text-slate-500 hover:text-red-700 hover:underline disabled:opacity-50"
                >
                  remove
                </button>
              </div>
              <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
                How it went
                <select
                  value={stage.result ?? ""}
                  disabled={saving}
                  onChange={(e) => setResult(stage.id, e.target.value as StageResult | "")}
                  className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-700"
                >
                  <option value="">Nothing chosen yet</option>
                  {RESULTS.map((r) => (
                    <option key={r.result} value={r.result}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              {stage.note && <p className="mt-1 text-sm text-slate-600">{stage.note}</p>}
              {stage.prepare && (
                <p className="mt-1 text-sm text-slate-700">
                  <span className="font-medium">To have ready:</span> {stage.prepare}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}

      <div className="rounded-lg border border-dashed border-slate-300 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={draft.kind}
            onChange={(e) => setDraft({ ...draft, kind: e.target.value as StageKind })}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
          >
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={draft.on}
            onChange={(e) => setDraft({ ...draft, on: e.target.value })}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
          />
          <input
            type="time"
            value={draft.time}
            onChange={(e) => setDraft({ ...draft, time: e.target.value })}
            aria-label="Start time (optional)"
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
          />
          {draft.time !== "" && (
            <select
              value={draft.tz}
              onChange={(e) => setDraft({ ...draft, tz: e.target.value })}
              aria-label="Time zone"
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
            >
              {ZONES.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1.5 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={draft.expected}
              onChange={(e) => setDraft({ ...draft, expected: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-slate-300"
            />
            still to come
          </label>
        </div>
        <input
          type="text"
          value={draft.note}
          onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          placeholder="What happened, or what you know about it"
          className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm placeholder:text-slate-500"
        />
        <input
          type="text"
          value={draft.prepare}
          onChange={(e) => setDraft({ ...draft, prepare: e.target.value })}
          placeholder="To have ready (optional)"
          className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm placeholder:text-slate-500"
        />
        <button
          type="button"
          disabled={saving || draft.on === ""}
          onClick={add}
          className="mt-2 rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
        >
          Add
        </button>
      </div>
    </section>
  );
}
