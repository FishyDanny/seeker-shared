// The employers whose own job boards are read for this profile.
//
// This is the only screen from which an application can ever become possible.
// Of every board the pipeline reads, an employer's own applicant tracking system
// is the one that publishes a form which can be read and filled in — SEEK
// publishes none, and everything else is filled in the employer's own browser.
// Until this existed, having one meant editing a file on the server.
//
// The two kinds of result are drawn apart and labelled, never merged. A slug
// read out of a link the employer published is evidence; a slug constructed from
// their domain that some board answered to is a guess that is usually right and
// is occasionally another company with the same name. Only the person looking at
// it can close that gap, which is why the board's own reported name and the
// number of roles are shown beside every guess — those are what they check.

import { useCallback, useEffect, useState } from "react";
import {
  addEmployerBoard,
  fetchEmployers,
  searchEmployerBoards,
  type BoardSearch,
  type DiscoveredBoard,
  type EmployerEntry,
} from "../api";

interface EmployersPanelProps {
  profile: string;
}

export default function EmployersPanel({ profile }: EmployersPanelProps): JSX.Element {
  const [list, setList] = useState<EmployerEntry[] | null>(null);
  const [domain, setDomain] = useState("");
  const [found, setFound] = useState<BoardSearch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    void fetchEmployers(profile)
      .then((r) => setList(r.sources))
      .catch(() => setList([]));
  }, [profile]);

  useEffect(load, [load]);

  const search = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setFound(null);
    try {
      setFound(await searchEmployerBoards(profile, domain));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That search did not work.");
    } finally {
      setBusy(false);
    }
  };

  const add = async (board: DiscoveredBoard): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await addEmployerBoard(profile, found?.domain ?? domain, {
        company: board.company,
        ats: board.ats,
        slug: board.slug,
      });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That could not be added.");
    } finally {
      setBusy(false);
    }
  };

  const Row = ({ board, kind }: { board: DiscoveredBoard; kind: "linked" | "guessed" }) => (
    <li className="rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-slate-900">{board.company}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            {board.postings} role{board.postings === 1 ? "" : "s"} listed
          </p>
          {kind === "linked" ? (
            <p className="mt-1 text-xs text-emerald-800">
              Linked from their own website, so this is certainly theirs.
            </p>
          ) : (
            // Said as a question rather than as a warning, because the answer is
            // a fact this person has and the screen does not: whether that name
            // is the company they meant.
            <p className="mt-1 text-xs text-amber-800">
              Found by guessing the address from their website, not published by them. The board
              calls itself <strong>{board.company}</strong> — is that the company you mean?
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void add(board)}
          className="shrink-0 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          Add
        </button>
      </div>
    </li>
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-relaxed text-slate-700">
        Some employers publish their own job board. Those are the only roles Seeker can prepare an
        application for — everywhere else you apply on the employer’s own site. Add the companies
        you would like to work for.
      </p>

      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={domain}
          disabled={busy}
          onChange={(e) => setDomain(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && domain.trim() !== "") void search();
          }}
          placeholder="Their website, like example.com"
          className="w-full max-w-sm rounded-md border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-500"
        />
        <button
          type="button"
          disabled={busy || domain.trim() === ""}
          onClick={() => void search()}
          className="rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40"
        >
          {busy ? "Looking…" : "Look for their board"}
        </button>
      </div>

      {error !== null && <p className="text-sm text-rose-700">{error}</p>}

      {found !== null && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          {found.linked.length === 0 && found.guessed.length === 0 ? (
            // A real answer, said as one. Most employers run a careers page that
            // publishes nothing readable, and reporting that as an empty area
            // would read as a search that broke.
            <p className="text-sm text-slate-700">
              Nothing found for <strong>{found.domain}</strong>. Most companies do not publish a
              job board that can be read this way — it is not a fault, and you can still apply to
              them on their own site.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {found.linked.map((b) => (
                <Row key={`l-${b.ats}/${b.slug}`} board={b} kind="linked" />
              ))}
              {found.guessed.map((b) => (
                <Row key={`g-${b.ats}/${b.slug}`} board={b} kind="guessed" />
              ))}
            </ul>
          )}
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-slate-900">On your list</h3>
        {list === null ? (
          <p className="mt-1 text-sm text-slate-500">Checking…</p>
        ) : list.length === 0 ? (
          // Distinguished from "we looked and found none": nothing has been added
          // yet, which is a different thing needing a different next move.
          <p className="mt-1 text-sm text-slate-600">
            No employers yet. Until you add one, applications cannot be prepared for you — every
            other board is applied to on the employer’s own site.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1">
            {list.map((e) => (
              <li
                key={`${e.ats}/${e.slug}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm"
              >
                <span className="font-medium text-slate-800">{e.company}</span>
                <span className="text-xs text-slate-500">
                  {e.confirmed_by === "linked"
                    ? "from their own website"
                    : e.confirmed_by === "guessed"
                      ? "you confirmed this one"
                      : // Added before this was recorded. Not claimed as either,
                        // because guessing which it was is the exact mistake the
                        // two labels exist to prevent.
                        "added earlier"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
