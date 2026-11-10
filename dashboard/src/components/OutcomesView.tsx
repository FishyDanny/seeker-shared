// Does the score predict a reply?
//
// The presentation rule is the whole feature, and it is one line: **a rate is
// only ever drawn beside its denominator, and a cell too small to support one
// says so instead of printing a number.** A reply rate of 100% over two
// applications is exactly the figure somebody acts on.
//
// Everything here therefore renders `n of m` first and the percentage second,
// and `rate === null` is a distinct state with its own words rather than a
// dash. See server/src/outcomes.ts for why the two scoring instruments are
// never mixed and why an unlinked ledger entry is still counted.

import { useEffect, useState } from "react";
import type { OutcomesResponse, OutcomeCell } from "../types";
import { fetchOutcomes } from "../api";
import { useProfile } from "../profile-context";

function Rate({ cell }: { cell: OutcomeCell }) {
  if (cell.rate === null) {
    return (
      <span className="text-xs text-slate-500">
        {cell.applications === 0
          ? "none"
          : `${cell.replies} of ${cell.applications}` +
            (cell.interviews > 0 ? `, ${String(cell.interviews)} to interview` : "") +
            " — too few to rate"}
      </span>
    );
  }
  // `n of m` first and the percentage second, so the denominator is read
  // before the figure that depends on it.
  return (
    <span className="tabular-nums">
      <span className="font-medium text-slate-800">
        {cell.replies} of {cell.applications}
      </span>
      <span className="ml-1.5 text-xs text-slate-500">· {cell.rate}%</span>
      {cell.interviews > 0 && (
        <span className="ml-1.5 text-xs text-emerald-700">
          · {cell.interviews} interview{cell.interviews === 1 ? "" : "s"}
          {cell.interview_rate !== null ? ` (${String(cell.interview_rate)}%)` : ""}
        </span>
      )}
    </span>
  );
}

function Bar({ cell, minCell }: { cell: OutcomeCell; minCell: number }) {
  return (
    <div className="flex items-center gap-3 py-1">
      <span className="w-32 shrink-0 truncate text-sm text-slate-600" title={cell.label}>
        {cell.label}
      </span>
      {/* The bar length is the count, not the rate. With most rates unreportable
          a rate bar would be blank everywhere; how many applications sit in each
          cell is the thing actually worth seeing, and it is also what says why
          the rate is missing. */}
      <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
        <span
          className={`block h-full rounded-full ${
            cell.applications >= minCell ? "bg-brand-500" : "bg-slate-300"
          }`}
          style={{ width: `${Math.min(100, cell.applications * 4)}%` }}
        />
      </span>
      <span className="w-44 shrink-0 text-right">
        <Rate cell={cell} />
      </span>
    </div>
  );
}

function Section({
  title,
  blurb,
  cells,
  minCell,
}: {
  title: string;
  blurb: string;
  cells: OutcomeCell[];
  minCell: number;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
      <p className="mb-3 mt-0.5 text-xs leading-relaxed text-slate-500">{blurb}</p>
      {cells.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing to break down yet.</p>
      ) : (
        cells.map((cell) => <Bar key={cell.label} cell={cell} minCell={minCell} />)
      )}
    </section>
  );
}

/** Median and range, rather than a mean. With a handful of replies a mean stands in for two numbers. */
function describeDays(days: number[]): string {
  if (days.length === 0) return "No reply has a recorded date on both ends yet.";
  if (days.length === 1) return `One reply, ${days[0]} days after applying.`;
  const middle = days[Math.floor(days.length / 2)];
  return `${days.length} replies. Median ${middle} days, from ${days[0]} to ${days[days.length - 1]}.`;
}

export default function OutcomesView() {
  const profile = useProfile();
  const [data, setData] = useState<OutcomesResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setProblem(null);
    fetchOutcomes(profile)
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
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        Couldn’t read outcomes ({problem}).
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
        Reading the ledger, the signals and every evaluation…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-slate-900">
          {data.applications} applications on file
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          Three settings rest on the fitness score — the autopilot’s minimum, the tailoring
          threshold and the cover-letter threshold. This is the only place that asks whether the
          scale predicts anything. Nothing here changes a threshold: that is a judgement to make
          after looking, not a loop that quietly retunes what Seeker believes about your career.
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-slate-500">From your statuses</dt>
            <dd className="tabular-nums text-slate-800">{data.linkage.from_status}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">In the ledger</dt>
            <dd className="tabular-nums text-slate-800">{data.linkage.ledger_entries}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Of those, scored</dt>
            <dd className="tabular-nums text-slate-800">{data.linkage.ledger_linked}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">With a score at all</dt>
            <dd className="tabular-nums text-slate-800">{data.linkage.scored}</dd>
          </div>
        </dl>
      </section>

      {data.interviews !== undefined && data.offers !== undefined && (
        // Each role once, and beside it how many each source found, so a role
        // two sources agree on is visibly one role rather than two.
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-slate-900">Interviews and offers</h3>
          <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
            {(
              [
                ["Reached an interview", data.interviews],
                ["Reached an offer", data.offers],
              ] as const
            ).map(([title, count]) => (
              <div key={title}>
                <dt className="text-xs text-slate-500">{title}</dt>
                <dd className="tabular-nums text-slate-800">
                  {count.roles} {count.roles === 1 ? "application" : "applications"}
                </dd>
                <dd className="text-xs text-slate-600">
                  from your stages {count.by_source.stages}, your statuses {count.by_source.status}, the mailbox{" "}
                  {count.by_source.mailbox}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            A role two sources agree on is counted once. Record how an interview went on the role page, under what
            happened after you applied; nothing fills that in for you.
            {data.stages?.state === "read" && ` ${String(data.stages.with_result)} of your stages carry a result.`}
          </p>
        </section>
      )}

      {data.caveats.length > 0 && (
        // Above the charts rather than below them. A caveat under a graph is
        // read after the graph has already been believed.
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h3 className="text-sm font-semibold text-amber-900">Read this before the numbers</h3>
          <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-amber-900">
            {data.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        </section>
      )}

      {data.by_score.map((group) => (
        <Section
          key={group.scored_by}
          title={`Reply rate by score — ${
            group.scored_by === "unrecorded"
              ? "instrument not recorded"
              : group.scored_by === "deterministic-lexical"
                ? "scored without a model"
                : group.scored_by
          }`}
          blurb={
            group.scored_by === "unrecorded"
              ? "These evaluations predate the field that records which instrument scored them. They are kept apart rather than folded in with either, because not knowing is not the same as knowing it was one of them."
              : group.scored_by === "deterministic-lexical"
                ? "Scored by score.ts from keyword coverage and title seniority. A 68 here and a 68 from the model share a scale and are not the same measurement, which is why these are never combined."
                : "Scored by a model reading the ad against your profile."
          }
          cells={group.cells}
          minCell={data.min_cell}
        />
      ))}

      <Section
        title="Tailored resume, attached variant, or none"
        blurb="A tailored body was written for that ad. A variant is one you wrote once and attached to several."
        cells={data.by_document}
        minCell={data.min_cell}
      />
      <Section
        title="With a cover letter, or without"
        blurb="Letters are only written above the threshold, so this compares two groups that already differ in score. It is a hint, not a controlled comparison."
        cells={data.by_letter}
        minCell={data.min_cell}
      />
      <Section
        title="By letter shape"
        blurb="Which argument the letter made: a direct match, transferable experience, early career, or leading with what is coming. Only applications that had a letter."
        cells={data.by_shape}
        minCell={data.min_cell}
      />
      <Section
        title="How soon after the ad was found"
        blurb="Days from Seeker first seeing the ad to the application going out. First seen, not posted: no board states its posting date reliably, so a role found late reads as fresh here."
        cells={data.by_freshness}
        minCell={data.min_cell}
      />
      <Section
        title="By board"
        blurb="Where the role was found. Applications imported from a board's own applied-jobs list are counted here even though they carry no score."
        cells={data.by_board}
        minCell={data.min_cell}
      />

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-800">How long a reply takes</h3>
        <p className="mt-1 text-sm text-slate-600">{describeDays(data.days_to_reply)}</p>
        {data.days_to_reply.length > 0 && (
          <p className="mt-1 text-xs text-slate-500">
            Every value: {data.days_to_reply.join(", ")} days. Listed rather than averaged — with
            this many, a mean is one number standing in for two.
          </p>
        )}
      </section>

      <p className="text-xs leading-relaxed text-slate-500">
        A cell with fewer than {data.min_cell} applications reports its count and refuses a
        percentage. That is deliberate: one reply in three is 33%, and it reads as a finding when it
        is a coin landing once.
      </p>
    </div>
  );
}
