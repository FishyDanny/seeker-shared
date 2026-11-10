// Two questions about the file everything else is built on.
//
//   Is profiles/<slug>/USER.md complete enough to generate honest documents?
//   Do the documents already generated still match what it says?
//
// ## Why this needed a screen of its own
//
// Every other view here reports on output — roles, applications, scraped ads. All
// of them are downstream of one hand-written markdown file, and an incomplete one
// does not produce errors. It produces thin documents in which every individual
// sentence is true: a resume with no EXPERIENCE heading because the jobs declared
// no section, a block that renders as a heading with no bullets, an editorial
// note printed under EDUCATION on a PDF sent to an employer.
//
// Somebody writing their first profile is in that state by definition, and the
// pipeline's response is to quietly do its best. This is where it says so
// instead.
//
// ## The ordering
//
// Blockers first, because they change what a generated document says. Warnings
// next. Notes last, and several of them describe deliberate refusals rather than
// faults — "no PROFESSIONAL SUMMARY will be written" is this system declining to
// compose prose about a person, not a missing feature, and it reads as a note
// because that is what it is.
//
// Staleness sits under readiness rather than above it. A stale artefact is fixed
// by regenerating; an incomplete Source of Truth is fixed by writing, and would
// make anything regenerated in the meantime stale again.

import type { ProfileHealth, ReadinessFinding, ReadinessSeverity, StaleReport } from "../types";

interface ProfileHealthPanelsProps {
  profile: string;
  /** Already fetched by the settings page. Null while loading, or if it failed. */
  health: ProfileHealth | null;
  onReload: () => void;
}

const SEVERITY_STYLE: Record<ReadinessSeverity, { box: string; chip: string; word: string }> = {
  blocker: {
    box: "border-red-200 bg-red-50",
    chip: "bg-red-100 text-red-800",
    word: "Blocker",
  },
  warning: {
    box: "border-amber-200 bg-amber-50",
    chip: "bg-amber-100 text-amber-900",
    word: "Warning",
  },
  note: {
    box: "border-slate-200 bg-white",
    chip: "bg-slate-100 text-slate-600",
    word: "Note",
  },
};

/** How many offending items to print before collapsing the rest into a count. */
const ITEM_LIMIT = 8;

function Finding({ finding }: { finding: ReadinessFinding }): JSX.Element {
  const style = SEVERITY_STYLE[finding.severity];
  return (
    <li className={`rounded-lg border p-3 ${style.box}`}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${style.chip}`}>
          {style.word}
        </span>
        <h4 className="font-medium text-slate-900">{finding.title}</h4>
      </div>
      <p className="mt-1 text-sm text-slate-600">{finding.detail}</p>
      {finding.items.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {finding.items.slice(0, ITEM_LIMIT).map((item) => (
            <li
              key={item}
              className="truncate font-mono text-xs text-slate-500"
              title={item}
            >
              {item}
            </li>
          ))}
          {finding.items.length > ITEM_LIMIT && (
            <li className="text-xs text-slate-500">
              … and {finding.items.length - ITEM_LIMIT} more
            </li>
          )}
        </ul>
      )}
      {finding.remedy && (
        <p className="mt-2 text-sm font-medium text-slate-700">Fix: {finding.remedy}</p>
      )}
    </li>
  );
}

/**
 * The staleness counts, with `unknown` given equal billing.
 *
 * An artefact predating digest recording is not known to be wrong and is not
 * known to be right. Folding it into "current" would report a clean bill of
 * health over a corpus nothing has actually checked, which is the failure the
 * digests exist to prevent — so the three columns stay side by side.
 */
function Staleness({ report }: { report: StaleReport }): JSX.Element {
  const kinds = Object.entries(report.counts);
  const stale = report.findings.filter((f) => f.verdict === "stale");

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-900">Do the documents still match?</h3>
      <p className="mt-1 max-w-3xl text-xs text-slate-500">
        Every document records a fingerprint of each part of your profile it used. A
        block edited afterwards — a corrected job title, an end date that is no longer
        “present” — leaves the document asserting the old text, and nothing else in the
        check can see that: the numbers are checked against what your profile says now, never
        the ones that used to be.
      </p>

      {kinds.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">Nothing generated yet.</p>
      ) : (
        <table className="mt-3 w-full max-w-lg text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="py-1 font-semibold">Artefact</th>
              <th className="py-1 text-right font-semibold">Stale</th>
              <th className="py-1 text-right font-semibold">Unknown</th>
              <th className="py-1 text-right font-semibold">Current</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map(([kind, bucket]) => (
              <tr key={kind} className="border-t border-slate-100">
                <td className="py-1 text-slate-700">{kind}</td>
                <td
                  className={`py-1 text-right tabular-nums ${
                    bucket.stale > 0 ? "font-semibold text-red-700" : "text-slate-500"
                  }`}
                >
                  {bucket.stale}
                </td>
                <td className="py-1 text-right tabular-nums text-slate-500">{bucket.unknown}</td>
                <td className="py-1 text-right tabular-nums text-slate-500">{bucket.current}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {stale.length > 0 && (
        <>
          <h4 className="mt-4 text-xs font-semibold text-slate-700">
            Regenerate these ({stale.length})
          </h4>
          <ul className="mt-1 space-y-1">
            {stale.slice(0, 20).map((finding) => (
              <li key={`${finding.kind}:${finding.id}`} className="text-sm">
                <span className="mr-2 rounded bg-slate-100 px-1 text-xs text-slate-600">
                  {finding.kind}
                </span>
                <span className="text-slate-700">{finding.id}</span>
                <p className="text-xs text-slate-500">{finding.detail}</p>
              </li>
            ))}
            {stale.length > 20 && (
              <li className="text-xs text-slate-500">… and {stale.length - 20} more</li>
            )}
          </ul>
        </>
      )}

      <p className="mt-3 text-xs text-slate-500">
        “Unknown” means the artefact predates digest recording, or cites nothing that can be
        compared. Not known to be wrong, and not known to be right.
      </p>
    </section>
  );
}

export default function ProfileHealthPanels({
  profile,
  health,
  onReload,
}: ProfileHealthPanelsProps): JSX.Element {
  if (health === null) {
    return (
      <section className="rounded-xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
        Checking whether this profile is complete…
      </section>
    );
  }

  const readiness = health.readiness;
  const blockers = readiness?.findings.filter((f) => f.severity === "blocker") ?? [];
  const warnings = readiness?.findings.filter((f) => f.severity === "warning") ?? [];
  const notes = readiness?.findings.filter((f) => f.severity === "note") ?? [];

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Is this profile complete?</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-500">
              An unfinished profile does not fail — it produces documents that say less
              than you did, in which every sentence is still true. This is where that shows up.
            </p>
          </div>
          <button
            type="button"
            onClick={onReload}
            className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Re-check
          </button>
        </div>

        {readiness && (
          <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 border-t border-slate-200/70 pt-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Blocks usable</dt>
              <dd className="font-semibold tabular-nums text-slate-800">
                {readiness.blocks_available} of {readiness.blocks_total}
              </dd>
            </div>
            <div>
              {/* Available and placed are different questions, and the gap
                  between them is the one that ships bad resumes silently. */}
              <dt className="text-xs text-slate-500">
                Will render in a resume
              </dt>
              <dd
                className={`font-semibold tabular-nums ${
                  readiness.blocks_placeable < readiness.blocks_available
                    ? "text-red-700"
                    : "text-slate-800"
                }`}
              >
                {readiness.blocks_placeable} of {readiness.blocks_available}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">
                Form answers from your profile
              </dt>
              <dd className="font-semibold tabular-nums text-slate-800">
                {readiness.answers_answered} of {readiness.answers_total}
              </dd>
            </div>
          </dl>
        )}

        {health.readiness_error && (
          <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
            Couldn’t read your profile: {health.readiness_error}
          </p>
        )}
      </section>

      {readiness && readiness.findings.length === 0 && (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          Nothing outstanding. Every block is citable, placed, and carries something to cite.
        </section>
      )}

      {[
        { title: "Blockers", items: blockers },
        { title: "Worth fixing", items: warnings },
        { title: "Notes", items: notes },
      ]
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <section key={group.title}>
            <h3 className="mb-2 text-sm font-semibold text-slate-900">{group.title}</h3>
            <ul className="space-y-2">
              {group.items.map((finding) => (
                <Finding key={finding.code} finding={finding} />
              ))}
            </ul>
          </section>
        ))}

      {health.staleness && <Staleness report={health.staleness} />}
      {health.staleness_error && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
          {/* Stated rather than left as an empty section. The readiness half above
              is still rendered — a slow staleness sweep must not take the page
              somebody opened for the other half down with it. */}
          Couldn’t check whether documents are still current: {health.staleness_error}
        </section>
      )}
    </div>
  );
}
