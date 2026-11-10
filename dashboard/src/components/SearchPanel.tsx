// What jobs to look for, in words.
//
// The pre-filter is a regular expression. Nobody who is not a programmer will
// write one, and asking them to is the same as not offering the setting — so
// this takes keywords and the server builds the pattern, escaping each one so a
// full stop in "B.Eng" cannot change what it means.
//
// A profile whose allowlist was hand-written is shown read-only. Rewriting sixty
// deliberate terms into whatever this form could express would narrow somebody's
// search without telling them, which is the one failure that looks like a quiet
// week rather than a bug.
//
// ## One search, or several
//
// A double degree is the ordinary case rather than the exotic one. Somebody with
// an actuarial degree and a computing degree is a real candidate for a
// superannuation analyst role and for a backend engineering role, and neither
// search finds the other.
//
// So a profile may declare several **tracks**, each with its own words. A
// profile that declares none keeps the single box it always had — a "Track 1"
// heading over one field is worse than no heading, and most people have one
// discipline. Adding the first track is therefore a deliberate click rather
// than a shape everybody is put into.

import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "../ui/dialog";
import {
  fetchSearchConfig,
  saveSearchConfig,
  type SearchSettings,
  type TrackSettings,
} from "../api";

const BOARDS: Array<{ key: keyof SearchSettings["boards"]; label: string }> = [
  { key: "seek", label: "SEEK" },
  { key: "jora", label: "Jora" },
  { key: "workforce", label: "Workforce Australia" },
  { key: "workable", label: "Workable" },
];

/** A slug from a label, for a track somebody is naming for the first time. */
function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export default function SearchPanel({ profile }: { profile: string }): JSX.Element {
  const [state, setState] = useState<SearchSettings | null>(null);
  const [words, setWords] = useState("");
  // Track keywords as typed, keyed by track id. Held separately from `state` so
  // a half-typed comma list is not sent on every keystroke.
  const [trackWords, setTrackWords] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await fetchSearchConfig(profile);
      setState(next);
      setWords(next.keywords.join(", "));
      setTrackWords(Object.fromEntries(next.tracks.map((t) => [t.id, t.keywords.join(", ")])));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not be read");
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state === null) {
    return <p className="text-sm text-slate-500">{problem ?? "Loading..."}</p>;
  }

  const current = state;

  const save = async (next: {
    boards?: SearchSettings["boards"];
    location?: string;
    keywords?: string[];
    tracks?: TrackSettings[];
  }): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      // A track with no words yet is held back rather than sent.
      //
      // The server refuses a wordless track, correctly -- it would be a
      // discipline that silently stops being searched for. But a person who has
      // just added one and then touches any other field would have had the
      // whole save refused, which reads as the app breaking rather than as a
      // field waiting to be filled in.
      const tracks = (next.tracks ?? current.tracks).filter(
        (t) =>
          t.customPattern !== null ||
          (trackWords[t.id] ?? t.keywords.join(", ")).trim() !== "",
      );
      const result = await saveSearchConfig(profile, {
        boards: next.boards ?? current.boards,
        location: next.location ?? current.location,
        keywords: (next.keywords ?? words.split(",")).map((w) => w.trim()).filter((w) => w !== ""),
        // Omitted entirely when there are none, so a profile with one search
        // never writes an empty `tracks: []` into its file. An empty array and
        // an absent key mean the same thing to the pipeline today, and the
        // absent one is the shape that was already there.
        ...(tracks.length > 0
          ? {
              tracks: tracks.map((t) => ({
                id: t.id,
                label: t.label,
                // Sent as typed for the track being edited, and as loaded for
                // the rest. A hand-written track sends nothing, which is what
                // makes the server leave its pattern alone.
                keywords: (trackWords[t.id] ?? t.keywords.join(", "))
                  .split(",")
                  .map((w) => w.trim())
                  .filter((w) => w !== ""),
              })),
            }
          : {}),
      });
      setState(result);
      setWords(result.keywords.join(", "));
      setTrackWords(Object.fromEntries(result.tracks.map((t) => [t.id, t.keywords.join(", ")])));
      setSaved(true);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not be saved");
    } finally {
      setBusy(false);
    }
  };

  const addTrack = async (): Promise<void> => {
    const label = newLabel.trim();
    if (label === "") return;
    const id = slugify(label);
    if (id === "" || current.tracks.some((t) => t.id === id)) {
      setProblem(
        id === "" ? "Give it a name with a letter or number in it." : "You already have a track with that name.",
      );
      return;
    }

    // The first track added has to carry the existing search across, or adding
    // a second discipline would silently replace the first one. This is the
    // whole reason adding a track is a distinct action rather than an empty
    // list somebody fills in.
    const seeded: TrackSettings[] =
      current.tracks.length === 0
        ? [
            {
              id: "main",
              label: current.customPattern !== null ? "Your existing search" : "Main",
              keywords: current.keywords,
              customPattern: current.customPattern,
            },
          ]
        : current.tracks;

    const next: TrackSettings[] = [...seeded, { id, label, keywords: [], customPattern: null }];
    setTrackWords((prev) => ({
      ...prev,
      main: prev.main ?? current.keywords.join(", "),
      [id]: "",
    }));
    setNewLabel("");
    setAdding(false);
    setState({ ...current, tracks: next });
    // Not saved yet: a track with no words is refused by the server, correctly,
    // so it is saved once somebody types into it.
    setProblem(`Now say which words find "${label}" roles, then it will save.`);
  };

  const removeTrack = async (id: string): Promise<void> => {
    if (current.tracks.length <= 1) {
      setProblem("Removing the last track would leave nothing to search for.");
      return;
    }
    if (!(await confirmDialog({ title: `Stop searching for "${current.tracks.find((t) => t.id === id)?.label}" roles?`, body: "Ads already found stay on the board; no new ones of this kind are fetched.", confirmLabel: "Stop searching", destructive: true }))) {
      return;
    }
    await save({ tracks: current.tracks.filter((t) => t.id !== id) });
  };

  return (
    <div className="space-y-5">
      <div>
        <label className="block text-sm font-medium text-slate-700" htmlFor="search-where">
          Where
        </label>
        <input
          id="search-where"
          className="mt-1 w-full max-w-sm rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={current.location}
          disabled={busy}
          placeholder="Sydney NSW"
          onChange={(e) => setState({ ...current, location: e.target.value })}
          onBlur={() => void save({ location: current.location })}
        />
      </div>

      {current.tracks.length === 0 ? (
        <div>
          <label className="block text-sm font-medium text-slate-700" htmlFor="search-words">
            Job titles and words to look for
          </label>
          {current.customPattern === null ? (
            <>
              <input
                id="search-words"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                value={words}
                disabled={busy}
                placeholder="engineer, developer, analyst"
                onChange={(e) => setWords(e.target.value)}
                onBlur={() => void save({})}
              />
              <p className="mt-1 text-xs text-slate-500">
                Separated by commas. A job is only looked at if its title contains one of these.
              </p>
            </>
          ) : (
            <div className="mt-1">
              <code className="block overflow-x-auto rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700">
                {current.customPattern}
              </code>
              <p className="mt-1 text-xs text-slate-500">
                This was written by hand and is more precise than this box can express, so it is
                left alone rather than overwritten. Ask whoever set up this installation if you
                need it changed.
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <span className="block text-sm font-medium text-slate-700">
              What kinds of work you are looking for
            </span>
            <p className="mt-1 text-xs text-slate-500">
              Each one is searched for separately, and every job on your board says which of them
              found it.
            </p>
          </div>

          {current.tracks.map((track) => (
            <div key={track.id} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="flex items-start justify-between gap-3">
                <input
                  className="min-w-0 flex-1 rounded-md border border-transparent px-1 py-0.5 text-sm font-semibold text-slate-800 hover:border-slate-200 focus:border-slate-300"
                  value={track.label}
                  disabled={busy}
                  aria-label={`Name of the ${track.label} track`}
                  onChange={(e) =>
                    setState({
                      ...current,
                      tracks: current.tracks.map((t) =>
                        t.id === track.id ? { ...t, label: e.target.value } : t,
                      ),
                    })
                  }
                  onBlur={() => void save({})}
                />
                <button
                  type="button"
                  disabled={busy || current.tracks.length <= 1}
                  onClick={() => void removeTrack(track.id)}
                  className="shrink-0 text-xs font-medium text-slate-500 hover:text-rose-700 disabled:opacity-40"
                  title={
                    current.tracks.length <= 1
                      ? "This is your only search. Removing it would leave nothing to look for."
                      : "Stop searching for these roles"
                  }
                >
                  Remove
                </button>
              </div>

              {track.customPattern === null ? (
                <>
                  <input
                    className="mt-2 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    value={trackWords[track.id] ?? ""}
                    disabled={busy}
                    placeholder="actuarial, superannuation, pricing, risk"
                    aria-label={`Words that find ${track.label} roles`}
                    onChange={(e) =>
                      setTrackWords((prev) => ({ ...prev, [track.id]: e.target.value }))
                    }
                    onBlur={() => void save({})}
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    Separated by commas. A job joins this group if its title contains one of them.
                  </p>
                </>
              ) : (
                <div className="mt-2">
                  <code className="block overflow-x-auto rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    {track.customPattern}
                  </code>
                  <p className="mt-1 text-xs text-slate-500">
                    Written by hand and more precise than this box can express, so it is left
                    alone. The name above is still yours to change.
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {adding ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-3">
          <label className="block text-sm font-medium text-slate-700" htmlFor="new-track">
            What is the other kind of work?
          </label>
          <input
            id="new-track"
            autoFocus
            className="mt-1 w-full max-w-sm rounded-md border border-slate-300 px-3 py-2 text-sm"
            value={newLabel}
            disabled={busy}
            placeholder="Actuarial & finance"
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addTrack();
              if (e.key === "Escape") setAdding(false);
            }}
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy || newLabel.trim() === ""}
              onClick={() => void addTrack()}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              Add it
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setNewLabel("");
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => setAdding(true)}
          className="text-sm font-medium text-brand-700 hover:underline disabled:opacity-50"
        >
          + Look for another kind of work
        </button>
      )}

      <div>
        <span className="block text-sm font-medium text-slate-700">Where to look</span>
        <div className="mt-2 flex flex-wrap gap-4">
          {BOARDS.map((board) => (
            <label key={board.key} className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={current.boards[board.key]}
                disabled={busy}
                onChange={(e) =>
                  void save({ boards: { ...current.boards, [board.key]: e.target.checked } })
                }
              />
              {board.label}
            </label>
          ))}
        </div>
      </div>

      {problem !== null && <p className="text-sm text-rose-700">{problem}</p>}
      {saved && problem === null && <p className="text-sm text-emerald-700">Saved.</p>}
    </div>
  );
}
