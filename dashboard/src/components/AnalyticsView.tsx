// Pipeline analytics: what the applications actually did.
//
// Charts are inline SVG rather than a charting library. The dashboard has two
// runtime dependencies and everything visual in it — the score ring, the router,
// the timeline — is hand-rolled; pulling in a charting package and its d3 tree
// for three simple shapes would be out of character for the repo.
//
// Every rate is null-safe. With no applications the panels say so instead of
// rendering 0%, because "0% response rate" and "nothing has been applied to yet"
// look identical on a chart and mean opposite things.

import type { Analytics, CompanyOutcome, FunnelStage, VelocityWeek } from "../types";
import { useHref } from "../profile-context";

interface AnalyticsViewProps {
  analytics: Analytics;
}

function formatPercent(value: number | null): string {
  return value === null ? "—" : `${value}%`;
}

function Stat({
  label,
  value,
  hint,
  tone = "plain",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "plain" | "good" | "bad";
}) {
  const valueColour =
    tone === "good" ? "text-emerald-600" : tone === "bad" ? "text-rose-600" : "text-slate-900";
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs font-semibold text-slate-700">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${valueColour}`}>{value}</p>
      <p className="mt-1 text-xs text-slate-500">{hint}</p>
    </div>
  );
}

function Panel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h3 className="text-sm font-semibold text-slate-700">{title}</h3>
      {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * Application funnel.
 *
 * Bars are widths, not areas — a stage that half the applications reached is
 * drawn half as wide. A tapered-polygon funnel looks better and reads worse,
 * because the eye compares areas and the numbers are counts.
 *
 * Empty middle stages are dropped rather than drawn at zero. Most software roles
 * have no online assessment, so Applied -> Interviewing is normal and would
 * otherwise render as a bar that falls to nothing and climbs back up — which
 * reads as a broken chart, not as data. A stage is only removed when a later one
 * is non-empty; a genuine drop-off at the end still shows.
 *
 * Conversion is stated against the previous *drawn* stage for the same reason:
 * "50% of previous" has to mean the bar directly above it.
 */
function Funnel({ stages }: { stages: FunnelStage[] }) {
  const top = stages[0]?.reached ?? 0;
  if (top === 0) {
    return <p className="text-sm text-slate-500">No applications sent yet.</p>;
  }

  const shown = stages.filter(
    (stage, i) => stage.reached > 0 || !stages.slice(i + 1).some((later) => later.reached > 0),
  );
  const skipped = stages.length - shown.length;

  return (
    <>
      <ol className="space-y-2">
        {shown.map((stage, i) => {
          const pct = (stage.reached / top) * 100;
          const previous = i === 0 ? null : shown[i - 1].reached;
          const conversion =
            previous && previous > 0 ? Math.round((stage.reached / previous) * 100) : null;
          return (
            <li key={stage.stage}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium text-slate-700">{stage.stage}</span>
                <span className="tabular-nums text-slate-600">
                  {stage.reached}
                  {conversion !== null && (
                    <span className="ml-2 text-xs text-slate-500">{conversion}% of previous</span>
                  )}
                </span>
              </div>
              <div className="mt-1 h-3 w-full overflow-hidden rounded bg-slate-100">
                <div
                  className="h-full rounded bg-brand-500"
                  style={{ width: `${Math.max(pct, stage.reached > 0 ? 2 : 0)}%` }}
                />
              </div>
            </li>
          );
        })}
      </ol>
      {skipped > 0 && (
        <p className="mt-3 text-xs text-slate-500">
          {skipped === 1 ? "1 stage that no" : `${skipped} stages that no`} application reached
          {skipped === 1 ? " is" : " are"} hidden.
        </p>
      )}
    </>
  );
}

/** Applications per week, as a plain SVG line with a point per week. */
function Velocity({ weeks }: { weeks: VelocityWeek[] }) {
  if (weeks.length === 0) {
    return <p className="text-sm text-slate-500">No weeks to show.</p>;
  }
  const width = 560;
  const height = 160;
  const padX = 28;
  const padY = 16;
  const max = Math.max(1, ...weeks.map((w) => w.applications));
  const stepX = weeks.length > 1 ? (width - padX * 2) / (weeks.length - 1) : 0;
  const y = (v: number): number => height - padY - (v / max) * (height - padY * 2);
  const points = weeks.map((w, i) => `${padX + i * stepX},${y(w.applications)}`);
  const total = weeks.reduce((sum, w) => sum + w.applications, 0);

  if (total === 0) {
    return (
      <p className="text-sm text-slate-500">
        No applications in the last {weeks.length} weeks. Move a role to Applied and it appears
        here.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-40 w-full min-w-[28rem]"
        role="img"
        aria-label={`Applications per week over the last ${weeks.length} weeks`}
      >
        <line
          x1={padX}
          y1={height - padY}
          x2={width - padX}
          y2={height - padY}
          stroke="#e2e8f0"
        />
        <polyline
          fill="none"
          stroke="#2563eb"
          strokeWidth={2}
          strokeLinejoin="round"
          points={points.join(" ")}
        />
        {weeks.map((w, i) => (
          <g key={w.week_start}>
            <circle cx={padX + i * stepX} cy={y(w.applications)} r={3} fill="#2563eb" />
            <text
              x={padX + i * stepX}
              y={y(w.applications) - 8}
              textAnchor="middle"
              className="fill-slate-500"
              fontSize={10}
            >
              {w.applications > 0 ? w.applications : ""}
            </text>
            <text
              x={padX + i * stepX}
              y={height - 3}
              textAnchor="middle"
              className="fill-slate-400"
              fontSize={9}
            >
              {w.week_start.slice(5)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function Companies({ rows }: { rows: CompanyOutcome[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">No applications sent yet.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
            <th className="pb-2 font-semibold">Company</th>
            <th className="pb-2 text-right font-semibold">Sent</th>
            <th className="pb-2 text-right font-semibold">Replied</th>
            <th className="pb-2 text-right font-semibold">Rejected</th>
            <th className="pb-2 text-right font-semibold">Ghosted</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.company} className="border-b border-slate-100 last:border-0">
              <td className="py-1.5 text-slate-800">{row.company}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-600">{row.applications}</td>
              <td className="py-1.5 text-right tabular-nums text-emerald-700">{row.responded}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-600">{row.rejected}</td>
              <td className="py-1.5 text-right tabular-nums text-slate-500">{row.ghosted}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AnalyticsView({ analytics: a }: AnalyticsViewProps) {
  const linkTo = useHref();
  if (!a.has_data) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-10 text-center">
          <p className="text-base font-medium text-slate-700">No applications tracked yet.</p>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            {a.total_scored} role{a.total_scored === 1 ? " has" : "s have"} been scored, but none
            has been moved to Applied. Response rate, ghost rate and velocity are all measured
            against applications sent, so there is nothing to divide by yet — which is why this
            page shows nothing rather than a row of zeroes.
          </p>
        </div>

        <Panel title="Scored roles by status">
          <ul className="flex flex-wrap gap-2">
            {a.status_counts.map((s) => (
              <li
                key={s.status}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-sm text-slate-700"
              >
                {s.status}
                <span className="ml-2 tabular-nums text-slate-500">{s.count}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {a.thin_sample && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Only {a.total_applied} application{a.total_applied === 1 ? "" : "s"} so far. The rates
          below are real but one outcome moves them a long way — treat them as a tally, not a
          trend.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Response rate"
          value={formatPercent(a.response_rate)}
          hint={`${a.response_sample} of ${a.total_applied} applications got a reply`}
          tone="good"
        />
        <Stat
          label="Ghost rate"
          value={formatPercent(a.ghost_rate)}
          hint="Marked Ghosted by you — never inferred from silence"
          tone="bad"
        />
        <Stat
          label="Offer rate"
          value={formatPercent(a.offer_rate)}
          hint={`Over ${a.total_applied} application${a.total_applied === 1 ? "" : "s"} sent`}
          tone="good"
        />
        <Stat
          label="Median reply time"
          value={a.median_days_to_response === null ? "—" : `${a.median_days_to_response}d`}
          hint={
            a.response_time_sample === 0
              ? "No reply with an application date to measure from"
              : `Across ${a.response_time_sample} repl${a.response_time_sample === 1 ? "y" : "ies"}`
          }
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Funnel" subtitle="How far applications got, counting every stage they passed through">
          <Funnel stages={a.funnel} />
        </Panel>

        <Panel title="Velocity" subtitle="Applications sent per week">
          <Velocity weeks={a.velocity} />
        </Panel>

        <Panel
          title="Score against outcome"
          subtitle="Whether the fitness score is predicting anything yet"
        >
          {a.average_score_responded === null && a.average_score_silent === null ? (
            <p className="text-sm text-slate-500">Not enough outcomes to compare.</p>
          ) : (
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-600">Average score, all scored roles</dt>
                <dd className="font-mono tabular-nums text-slate-900">{a.average_score ?? "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">Average score, got a reply</dt>
                <dd className="font-mono tabular-nums text-emerald-700">
                  {a.average_score_responded ?? "—"}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">Average score, no reply yet</dt>
                <dd className="font-mono tabular-nums text-slate-500">
                  {a.average_score_silent ?? "—"}
                </dd>
              </div>
              <p className="pt-2 text-xs text-slate-500">
                A gap between these two only means something once there are enough applications for
                the difference to survive one lucky reply.
              </p>
            </dl>
          )}
        </Panel>

        <Panel title="Awaiting a reply" subtitle="Applied, nothing back, longest wait first">
          {a.awaiting_response.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing outstanding.</p>
          ) : (
            <ul className="space-y-1.5">
              {a.awaiting_response.slice(0, 12).map((row) => (
                <li key={row.id} className="flex items-baseline justify-between gap-3 text-sm">
                  <a
                    href={linkTo({ name: "job", id: row.id })}
                    className="min-w-0 truncate text-slate-800 hover:text-brand-700 hover:underline"
                  >
                    {row.job_title}
                    <span className="text-slate-500"> · {row.company}</span>
                  </a>
                  <span
                    className={`flex-none tabular-nums ${
                      row.days >= 21 ? "text-rose-600" : "text-slate-500"
                    }`}
                  >
                    {row.days}d
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="By company" subtitle="Where the applications went and what came back">
        <Companies rows={a.companies} />
      </Panel>
    </div>
  );
}
