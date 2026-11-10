// Search what has already been written.
//
// Three questions this answers, in the order they come up:
//
//   - Before an interview: what did I claim to *this* employer?
//   - After editing a block: which documents actually assert the part that moved?
//   - Consistency: do two applications to the same employer contradict each other?
//
// The matched text is quoted with the match marked, and every hit links to the
// role. Quoting rather than summarising is the same rule the email signals and
// the reserved-role badge follow: the evidence goes beside the claim, because
// that is what makes a wrong answer visible at a glance.

import { useEffect, useRef, useState } from "react";
import type { SearchResponse, SearchHit } from "../types";
import { runSearch } from "../api";
import { useProfile, useHref } from "../profile-context";

const KIND_LABEL: Record<SearchHit["kind"], string> = {
  resume: "resume",
  "cover-letter": "letter",
  "cover-letter-edit": "your edit",
  evaluation: "evaluation",
  variant: "variant",
};

const KIND_STYLE: Record<SearchHit["kind"], string> = {
  resume: "bg-blue-100 text-blue-800",
  "cover-letter": "bg-emerald-100 text-emerald-800",
  "cover-letter-edit": "bg-amber-100 text-amber-900",
  evaluation: "bg-slate-100 text-slate-700",
  variant: "bg-violet-100 text-violet-800",
};

/** The snippet with the matched span marked, split on offsets rather than by re-searching the text. */
function Snippet({ text, at, length }: { text: string; at: number; length: number }) {
  const before = text.slice(0, at);
  const hit = text.slice(at, at + length);
  const after = text.slice(at + length);
  return (
    <p className="text-sm leading-relaxed text-slate-600">
      {before}
      <mark className="rounded bg-yellow-200 px-0.5 text-slate-900">{hit}</mark>
      {after}
    </p>
  );
}

export default function SearchView() {
  const profile = useProfile();
  const linkTo = useHref();
  const [query, setQuery] = useState("");
  // Prefilled when somebody arrived from the block mirror's "read the documents
  // built from it" link, which is the strongest prompt that panel has: reading
  // the sentences actually made from a block is where a person notices their
  // own omission. Read once and cleared, so a later visit is a clean search.
  const [block, setBlock] = useState(() => {
    const handed = window.sessionStorage.getItem("seeker:search-block");
    if (handed !== null) window.sessionStorage.removeItem("seeker:search-block");
    return handed ?? "";
  });
  const [data, setData] = useState<SearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Which request the latest response belongs to. Without it a slow search for
  // "eng" can land after a fast one for "engineer" and replace it, and the
  // results on screen no longer match the box they were typed into.
  const latest = useRef(0);

  useEffect(() => {
    const trimmedQuery = query.trim();
    if (trimmedQuery === "" && block === "") {
      setData(null);
      setBusy(false);
      return;
    }
    // Typing is debounced rather than searched per keystroke: each search reads
    // a few thousand files off an SD card, and eight of those in flight for
    // "engineer" is eight full passes to answer one question.
    const ticket = latest.current + 1;
    latest.current = ticket;
    setBusy(true);
    const timer = setTimeout(() => {
      runSearch(profile, trimmedQuery, block === "" ? null : block)
        .then((result) => {
          if (latest.current !== ticket) return;
          setData(result);
          setProblem(null);
          setBusy(false);
        })
        .catch((err: unknown) => {
          if (latest.current !== ticket) return;
          setProblem(err instanceof Error ? err.message : String(err));
          setBusy(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [profile, query, block]);

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="A phrase, a metric, an employer…"
            className="w-full max-w-md rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-500 focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
          />
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            citing block
            <select
              value={block}
              onChange={(e) => setBlock(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700"
            >
              <option value="">any</option>
              {/* The handed-in block is listed even before a response arrives,
                  because the options come from the last result and there is not
                  one yet. Without it the select would show "any" while filtering
                  on something, which is the control lying about its own state. */}
              {[...new Set([...(block === "" ? [] : [block]), ...(data?.known_blocks ?? [])])].map(
                (id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          Across every resume body, cover letter, edit you typed, evaluation and authored variant in
          this profile. Plain text matching — no index to go stale, and nothing here can reach
          another profile.
        </p>
      </div>

      {problem !== null && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          Search failed ({problem}).
        </div>
      )}

      {data !== null && (
        <p className="text-sm text-slate-500">
          {/* The denominator, every time. "Nothing found" across 2,083 documents
              and "nothing found" because a directory could not be read look
              identical without it. */}
          {busy ? "Searching…" : `${data.matched} of ${data.examined} documents matched`}
          {data.truncated && ` — showing the first ${data.hits.length}`}
          {data.block !== null && ` · citing ${data.block}`}
        </p>
      )}

      {data !== null && data.hits.length === 0 && !busy && (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Nothing in {data.examined} documents matches that.
        </div>
      )}

      {(data?.hits ?? []).map((hit, index) => (
        <article
          key={`${hit.kind}:${hit.job_id ?? hit.label}:${index}`}
          className="rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="flex flex-wrap items-baseline gap-2">
            <span
              className={`rounded px-1.5 py-0.5 text-xs font-medium ${KIND_STYLE[hit.kind]}`}
            >
              {KIND_LABEL[hit.kind]}
            </span>
            {hit.job_id === null ? (
              <span className="font-medium text-slate-800">{hit.label}</span>
            ) : (
              <a
                href={linkTo({ name: "job", id: hit.job_id })}
                className="font-medium text-slate-800 hover:text-brand-700 hover:underline"
              >
                {hit.label}
              </a>
            )}
          </div>
          <div className="mt-2 flex flex-col gap-2">
            {hit.snippets.length === 0 ? (
              // Reached by filtering on a block with no text query. There is no
              // matched phrase to quote, and inventing one would be worse than
              // saying so.
              <p className="text-sm text-slate-500">
                Cites this block. No phrase searched, so there is nothing to quote.
              </p>
            ) : (
              hit.snippets.map((snippet, i) => <Snippet key={i} {...snippet} />)
            )}
          </div>
          {hit.blocks.length > 0 && (
            <p className="mt-2 flex flex-wrap gap-1">
              {hit.blocks.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setBlock(id)}
                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600 hover:bg-slate-200"
                  title="Show everything citing this block"
                >
                  {id}
                </button>
              ))}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}
