// A mirror, not a form.
//
// Every other check in Seeker runs over output. None of them can see what
// USER.md never recorded, and a document written from an incomplete block is not
// false — every sentence in it is true — it is thinner than the person. Validate
// is green, placement is green, stale says current, and the resume undersells
// three months of paid work.
//
// That has happened here, on the most-cited block in the profile, for months,
// and it surfaced only because somebody narrated the work out loud while
// preparing for an interview.
//
// ## What this can and cannot do
//
// Nothing can know what somebody did and did not write down. What it can do is
// put the absence in front of them, and there is exactly one safe way:
//
//   - It compares each block against **their own other blocks**, never against a
//     template. A fixed idea of what a good block contains is a claim about what
//     somebody's career ought to look like, and the two profiles here do not
//     even share a vocabulary.
//   - It **never suggests a fact**. There is no "did you also do X?" to click
//     yes on. That would invert guardrail 1: the file is the source, and a
//     suggestion is a claim looking for a yes.
//
// So this reports absences and counts, and every sentence about somebody's
// career stays written by them.

import { useEffect, useState } from "react";
import type { BlockMirrorReport } from "../types";
import { fetchBlockMirror } from "../api";

function Since({ iso }: { iso: string | null }) {
  if (iso === null) return <>unknown</>;
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (Number.isNaN(days)) return <>unknown</>;
  if (days <= 0) return <>today</>;
  if (days === 1) return <>yesterday</>;
  if (days < 60) return <>{days} days ago</>;
  return <>{Math.round(days / 30)} months ago</>;
}

export default function BlockMirror({ profile }: { profile: string }) {
  const [data, setData] = useState<BlockMirrorReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setProblem(null);
    fetchBlockMirror(profile)
      .then((d) => {
        if (live) setData(d);
      })
      .catch((err: unknown) => {
        if (live) setProblem(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [profile]);

  if (problem !== null) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {/* Not an empty panel. A mirror that could not run and a profile with
            nothing to notice look identical, and the second is the answer
            somebody wants to be true. */}
        The block mirror could not run, so nothing here is a statement about your profile ({problem}
        ).
      </div>
    );
  }
  if (data === null) return <p className="text-sm text-slate-500">Reading your blocks…</p>;

  if (data.blocks.length === 0) {
    return (
      <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        No blocks found in this profile. That is a file nothing can write from, not a file with
        nothing missing.
      </p>
    );
  }

  const interesting = data.blocks.filter(
    (b) =>
      b.missing.length > 0 || !b.has_numbers || !b.has_dates || b.placeholders.length > 0,
  );
  const shown = showAll ? data.blocks : interesting;

  // Most-cited first inside each group. An omission on a block eleven hundred
  // documents rest on has cost more than the same omission on one nothing cites.
  const ordered = [...shown].sort(
    (a, b) => (data.citations[b.id] ?? 0) - (data.citations[a.id] ?? 0),
  );

  return (
    <div>
      <p className="mb-4 text-sm leading-relaxed text-slate-600">
        {interesting.length} of {data.blocks.length} blocks are worth re-reading. Every one of them
        may be complete — only you can say. Nothing here is a requirement, nothing suggests a fact
        to you, and this compares each block against your own other blocks rather than against any
        idea of what a block ought to contain. Your file was last edited{" "}
        <Since iso={data.sot_modified} />.
      </p>

      <details className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-700">
          What your blocks record, and how often
        </summary>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          {data.vocabulary.map((entry) => (
            <li key={entry.label}>
              <span className="tabular-nums text-slate-500">
                {entry.used_by}/{data.blocks.length}
              </span>{" "}
              {entry.label}
            </li>
          ))}
        </ul>
      </details>

      <div className="flex flex-col gap-2">
        {ordered.map((block) => {
          const cited = data.citations[block.id] ?? 0;
          return (
            <div key={block.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
              <div className="flex flex-wrap items-baseline gap-2">
                <code className="font-mono text-xs text-slate-500">{block.id}</code>
                {cited > 0 && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs ${
                      cited >= 50 ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-600"
                    }`}
                    title="Documents already written that cite this block. An omission here has already cost this many."
                  >
                    cited by {cited}
                  </span>
                )}
              </div>
              {block.headline !== null && (
                <p className="mt-0.5 text-sm font-medium text-slate-800">{block.headline}</p>
              )}

              <ul className="mt-1.5 flex flex-col gap-0.5 text-sm text-slate-600">
                {block.missing.map((gap) => (
                  <li key={gap.label}>
                    no <span className="font-medium text-slate-800">{gap.label}:</span>{" "}
                    <span className="text-slate-500">
                      {gap.used_by} of your {gap.of} blocks record one
                    </span>
                  </li>
                ))}
                {!block.has_numbers && <li>states no number — no scale, no count, no duration</li>}
                {!block.has_dates && <li>names no date or span</li>}
                {block.placeholders.length > 0 && (
                  <li className="text-red-700">
                    unfilled: {block.placeholders.join(", ")} — this block cannot be cited at all
                  </li>
                )}
                {block.missing.length === 0 &&
                  block.has_numbers &&
                  block.has_dates &&
                  block.placeholders.length === 0 && (
                    <li className="text-slate-500">
                      Nothing stands out against your other blocks. That is not a statement that it
                      is complete.
                    </li>
                  )}
              </ul>

              {cited > 0 && (
                <a
                  href={`#/?profile=${encodeURIComponent(profile)}`}
                  onClick={() => {
                    // The strongest prompt available and the cheapest: reading
                    // the sentences that were actually made from a block is
                    // where somebody notices their own omission.
                    window.sessionStorage.setItem("seeker:search-block", block.id);
                  }}
                  className="mt-1.5 inline-block text-xs font-medium text-blue-700 hover:underline"
                >
                  Read the {cited} documents built from it →
                </a>
              )}
            </div>
          );
        })}
      </div>

      {interesting.length < data.blocks.length && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-3 text-xs font-medium text-blue-700 hover:underline"
        >
          {showAll
            ? `Show only the ${interesting.length} worth re-reading`
            : `Show all ${data.blocks.length} blocks`}
        </button>
      )}
    </div>
  );
}
