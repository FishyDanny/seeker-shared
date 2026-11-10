// Every recorded run for this profile, newest first, with what each step did.
//
// The board used to show only the latest report, so a night that failed
// vanished behind the next one that did not, and a count the run never
// measured was drawn as 0. Here each run is a row -- when, which host, exit
// status, the four counts, the step that failed -- and opens to its steps,
// each with its state and what it added. A count no step measured reads as
// "not measured", never as 0.

import { useEffect, useState } from "react";
import { fetchRuns, type RunReport, type RunStep } from "../api";
import { useProfile } from "../profile-context";

function when(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
}

function count(n: number | null): string {
  return n === null ? "—" : String(n);
}

function stateClass(state: RunStep["state"]): string {
  if (state === "fail") return "bg-red-50 text-red-800";
  if (state === "skipped") return "bg-amber-50 text-amber-800";
  return "text-slate-700";
}

function Steps({ steps }: { steps: RunStep[] }): JSX.Element {
  const shown = steps.filter((s) => s.name !== "run");
  if (shown.length === 0) {
    return <p className="px-3 py-2 text-sm text-slate-500">This run recorded no steps.</p>;
  }
  return (
    <ul className="divide-y divide-slate-100">
      {shown.map((s) => {
        const added = Object.entries(s.produced)
          .filter(([, n]) => n > 0)
          .map(([k, n]) => `${k} +${n}`)
          .join(", ");
        return (
          <li key={`${s.name}-${s.finished_at}`} className={`flex flex-wrap items-baseline gap-x-3 px-3 py-1.5 text-sm ${stateClass(s.state)}`}>
            <span className="w-16 shrink-0 text-xs font-medium">{s.state}</span>
            <span className="font-medium">{s.name}</span>
            {added && <span className="text-xs text-slate-500">{added}</span>}
            {s.reason && <span className="basis-full text-xs">{s.reason}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export default function RunsView(): JSX.Element {
  const profile = useProfile();
  const [runs, setRuns] = useState<RunReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    fetchRuns(profile)
      .then((r) => {
        if (!cancelled) setRuns(r.runs);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [profile]);

  if (error !== null) {
    return <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>;
  }
  if (runs === null) {
    return <p className="text-sm text-slate-500">Loading runs…</p>;
  }
  if (runs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
        No run has been recorded for this profile yet. That is not a quiet night; it means no run has
        happened, or none has been reported.
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Runs</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          The last {runs.length} recorded run{runs.length === 1 ? "" : "s"}, newest first. A dash is a count the run did not
          measure.
        </p>
      </div>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className="px-3 py-2">Finished</th>
            <th scope="col" className="px-3 py-2">Host</th>
            <th scope="col" className="px-3 py-2">Exit</th>
            <th scope="col" className="px-3 py-2 text-right">Found</th>
            <th scope="col" className="px-3 py-2 text-right">In scope</th>
            <th scope="col" className="px-3 py-2 text-right">Scored</th>
            <th scope="col" className="px-3 py-2 text-right">Sent</th>
            <th scope="col" className="px-3 py-2">What stopped it</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const key = `${r.host}-${r.started_at}`;
            const bad = r.status !== 0 || r.failed_step !== undefined || r.aborted !== undefined;
            return (
              <>
                <tr
                  key={key}
                  className={`cursor-pointer border-t border-slate-100 hover:bg-slate-50 ${bad ? "bg-red-50/40" : ""}`}
                  onClick={() => setOpen(open === key ? null : key)}
                >
                  <td className="px-3 py-2 whitespace-nowrap">{when(r.finished_at)}</td>
                  <td className="px-3 py-2">{r.host}</td>
                  <td className={`px-3 py-2 tabular-nums ${r.status === 0 ? "text-emerald-700" : "text-red-700"}`}>{r.status}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(r.counts.scraped)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(r.counts.queued)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(r.counts.scored)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{count(r.counts.sent)}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{r.aborted ?? r.failed_step ?? ""}</td>
                </tr>
                {open === key && (
                  <tr key={`${key}-steps`} className="border-t border-slate-100 bg-slate-50/60">
                    <td colSpan={8} className="p-0">
                      <Steps steps={r.steps ?? []} />
                    </td>
                  </tr>
                )}
              </>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
