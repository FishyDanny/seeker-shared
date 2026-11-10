// His debriefs, after each interview or assessment.
//
// Added 9 November 2026. What was asked, what went well, what to change, and for
// an assessment its format and result, all typed by him. The next-steps document
// for the next round with this employer quotes them back word for word, labelled
// as his own notes. Nothing here is filled in for him, nothing reaches a model,
// and a question he answered poorly is his to turn into a story in his story
// bank, in his own words.

import { useEffect, useState } from "react";
import type { DebriefEntry, DebriefKind, RoleDebriefs } from "../types";
import { fetchDebriefs, saveDebriefs } from "../api";
import { useProfile } from "../profile-context";
import { today } from "./StagesPanel";
import { Why } from "../ui";

type TextField = "format" | "asked" | "went_well" | "change" | "result" | "notes";

/** The fields, in the order the next-steps document quotes them. */
const FIELDS: { field: TextField; label: string; placeholder: string }[] = [
  { field: "format", label: "Format", placeholder: "Panel, phone, numerical test, coding test..." },
  { field: "asked", label: "What was asked", placeholder: "The questions, as near as you remember them" },
  { field: "went_well", label: "What went well", placeholder: "What landed" },
  { field: "change", label: "What to change", placeholder: "What you would do differently next time" },
  { field: "result", label: "Result", placeholder: "What you heard, or your score" },
  { field: "notes", label: "Notes", placeholder: "Anything else" },
];

interface Draft {
  kind: DebriefKind;
  date: string;
  text: Record<TextField, string>;
}

const emptyText = (): Record<TextField, string> => ({ format: "", asked: "", went_well: "", change: "", result: "", notes: "" });

export default function DebriefsPanel({ jobId }: { jobId: string }) {
  const profile = useProfile();
  const [record, setRecord] = useState<RoleDebriefs | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft>({ kind: "interview", date: today(), text: emptyText() });

  useEffect(() => {
    let live = true;
    fetchDebriefs(profile, jobId)
      .then((r) => {
        if (live) setRecord(r);
      })
      .catch((e: unknown) => {
        if (live) setProblem(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [profile, jobId]);

  const entries = record?.entries ?? [];

  const persist = async (next: DebriefEntry[]): Promise<void> => {
    setSaving(true);
    setProblem(null);
    try {
      setRecord(await saveDebriefs(profile, jobId, next));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const add = (): void => {
    const entry: DebriefEntry = { id: `d${Date.now()}`, kind: draft.kind, date: draft.date };
    for (const { field } of FIELDS) {
      const value = draft.text[field].trim();
      if (value !== "") entry[field] = value;
    }
    void persist([...entries, entry]);
    setDraft({ ...draft, text: emptyText() });
  };

  const hasText = FIELDS.some(({ field }) => draft.text[field].trim() !== "");

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-semibold tracking-tight text-slate-950">Your debriefs</h2>
      <p className="mt-0.5 text-sm text-slate-600">
        After an interview or a test: what was asked, what went well, what to change. Twenty minutes, while you remember.
      </p>
      <Why className="mb-4 mt-2">
        <p>
          The next-steps document for your next round with this employer quotes these back to you word for word,
          labelled as your notes. Nothing is written for you, and nothing here is sent to an employer or a model.
          A question you answered poorly is worth a story in your story bank, in your own words.
        </p>
      </Why>

      {problem !== null && (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</div>
      )}

      {record === null && problem === null ? (
        <p className="mb-3 text-sm text-slate-500">Reading your debriefs...</p>
      ) : entries.length === 0 ? (
        problem === null && <p className="mb-3 text-sm text-slate-500">Nothing recorded yet.</p>
      ) : (
        <ol className="mb-4 flex flex-col gap-2">
          {entries.map((entry) => (
            <li key={entry.id} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-medium text-slate-800">{entry.kind === "interview" ? "Interview" : "Assessment"}</span>
                <span className="tabular-nums text-xs text-slate-500">{entry.date}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void persist(entries.filter((e) => e.id !== entry.id))}
                  className="text-xs text-slate-500 hover:text-red-700 hover:underline disabled:opacity-50"
                >
                  remove
                </button>
              </div>
              <dl className="mt-1 flex flex-col gap-1">
                {FIELDS.filter(({ field }) => entry[field] !== undefined).map(({ field, label }) => (
                  <div key={field}>
                    <dt className="text-xs font-medium text-slate-600">{label}</dt>
                    <dd className="whitespace-pre-wrap text-sm text-slate-700">{entry[field]}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ol>
      )}

      {/* While the file cannot be read, nothing is offered that would write over it. */}
      {record !== null && (
        <div className="rounded-lg border border-dashed border-slate-300 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as DebriefKind })}
              aria-label="Interview or assessment"
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
            >
              <option value="interview">Interview</option>
              <option value="assessment">Assessment</option>
            </select>
            <input
              type="date"
              value={draft.date}
              onChange={(e) => setDraft({ ...draft, date: e.target.value })}
              aria-label="Date"
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700"
            />
          </div>
          {FIELDS.map(({ field, label, placeholder }) => (
            <label key={field} className="mt-2 block text-xs font-medium text-slate-600">
              {label}
              <textarea
                value={draft.text[field]}
                onChange={(e) => setDraft({ ...draft, text: { ...draft.text, [field]: e.target.value } })}
                placeholder={placeholder}
                rows={field === "asked" ? 3 : 2}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm font-normal text-slate-700 placeholder:text-slate-500"
              />
            </label>
          ))}
          <button
            type="button"
            disabled={saving || draft.date === "" || !hasText}
            onClick={add}
            className="mt-2 rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            Add debrief
          </button>
        </div>
      )}
    </section>
  );
}
