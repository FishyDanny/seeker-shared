// Inspector for the pre-evaluation half of the pipeline.
//
// Its main job is making pre-filter mistakes visible. A rejected ad never
// reaches the scored table, so without this view a filter that quietly discards
// good roles looks identical to a quiet day on SEEK.
//
// At a couple of dozen ads a flat list was still readable. Past that it stops
// being one, so the list can be sorted and grouped — the ads arrive in whatever
// order the scraper wrote them, which is no order at all.

import { useMemo, useState } from "react";
import RunStepButton from "./RunStepButton";
import type {
  FilterVerdict,
  ScrapedAd,
  ScrapedAdSighting,
  ScrapeSummary,
} from "../types";

interface Props {
  summary: ScrapeSummary;
  /** Which profile this board belongs to; needed to start a look-for-jobs run. */
  profile: string;
  /** Re-read the board once a run finishes. */
  onReload: () => void;
}

type VerdictFilter = "all" | FilterVerdict;
type SortKey = "newest" | "oldest" | "company" | "title" | "longest" | "shortest";
type GroupKey = "none" | "source" | "verdict" | "company";

interface SortOption {
  key: SortKey;
  label: string;
  compare: (a: ScrapedAd, b: ScrapedAd) => number;
}

interface AdGroup {
  key: string;
  label: string;
  ads: ScrapedAd[];
}

const VERDICT_STYLES: Record<FilterVerdict, { label: string; className: string }> = {
  pass: {
    label: "Passed filter",
    className: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  },
  reject: {
    label: "Rejected",
    className: "bg-red-50 text-red-700 ring-red-600/20",
  },
  unfiltered: {
    label: "Not filtered",
    className: "bg-slate-100 text-slate-600 ring-slate-500/20",
  },
};

function timestamp(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

const SORT_OPTIONS: SortOption[] = [
  { key: "newest", label: "Newest first", compare: (a, b) => timestamp(b.scraped_at) - timestamp(a.scraped_at) },
  { key: "oldest", label: "Oldest first", compare: (a, b) => timestamp(a.scraped_at) - timestamp(b.scraped_at) },
  { key: "company", label: "Company A–Z", compare: (a, b) => a.company.localeCompare(b.company) },
  { key: "title", label: "Title A–Z", compare: (a, b) => a.job_title.localeCompare(b.job_title) },
  { key: "longest", label: "Longest ad", compare: (a, b) => b.body_chars - a.body_chars },
  { key: "shortest", label: "Shortest ad", compare: (a, b) => a.body_chars - b.body_chars },
];

const GROUP_OPTIONS: { key: GroupKey; label: string }[] = [
  { key: "none", label: "No grouping" },
  { key: "source", label: "Group by board" },
  { key: "verdict", label: "Group by verdict" },
  { key: "company", label: "Group by company" },
];

/**
 * Whether an ad's address is a page that opens. A pasted ad with no link of its
 * own is filed under `pasted:<hash>`, which opens nowhere, so it gets a label
 * and no anchor.
 */
export function isWebLink(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function sourceLabel(source: string | undefined): string {
  if (source === "jora") return "Jora";
  if (source === "seek") return "SEEK";
  if (source === "workforce") return "Workforce Australia";
  // Also not a board in the SEEK sense: Workable is an applicant tracking
  // system, and jobs.workable.com is the shared board it publishes for every
  // employer using it. The application is completed on the employer's own
  // Workable form, so the autopilot does not handle these and the policy's
  // KNOWN_BOARDS deliberately does not list it.
  if (source === "workable") return "Workable";
  // Not a board. The ad came from the employer's own applicant tracking system,
  // so it was never syndicated and the application goes straight to them.
  if (source === "employer") return "Employer board";
  // The university's careers portal. Every listing hands off to the employer's
  // own form or an email address, so these go to the hand-over list.
  if (source === "unsw-connect") return "UNSW Connect";
  // Read from its sitemap; applying sits behind its own sign-in and reCAPTCHA.
  if (source === "employment-hero") return "Employment Hero";
  // Not a board either: an ad he put in himself, from a link or pasted text,
  // for a role no scraper reaches. It is his to check and send; the autopilot
  // never sends one.
  if (source === "pasted") return "Pasted by you";
  return "Unknown board";
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function VerdictBadge({ verdict }: { verdict: FilterVerdict }) {
  const style = VERDICT_STYLES[verdict];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${style.className}`}
    >
      {style.label}
    </span>
  );
}

/**
 * Where a collapsed role was listed. Shown only when there is more than one
 * sighting — the point is to prove nothing was thrown away, so every id stays
 * clickable.
 */
function Sightings({ sightings }: { sightings: ScrapedAdSighting[] }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
      <span className="font-medium text-slate-600">Listed {sightings.length}×:</span>
      {sightings.map((s) =>
        isWebLink(s.url) ? (
          <a
            key={s.id}
            href={s.url}
            target="_blank"
            rel="noreferrer noopener"
            title={`${s.id}${s.location ? ` · ${s.location}` : ""}`}
            className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-800"
          >
            {sourceLabel(s.source)}
            {s.location ? ` · ${s.location}` : ""} ↗
          </a>
        ) : (
          <span key={s.id} title={s.id} className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
            {sourceLabel(s.source)}
            {s.location ? ` · ${s.location}` : ""}
          </span>
        ),
      )}
    </div>
  );
}

function AdRow({ ad }: { ad: ScrapedAd }) {
  const [open, setOpen] = useState(false);
  const duplicates = ad.duplicate_count ?? 0;

  return (
    <li className="border-b border-slate-100 last:border-b-0">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-0.5 w-5 shrink-0 text-slate-500 hover:text-slate-700"
          title={open ? "Collapse ad text" : "Expand ad text"}
        >
          {open ? "▾" : "▸"}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-900">{ad.job_title}</span>
            <VerdictBadge verdict={ad.verdict} />
            {ad.evaluated && (
              <span className="inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 ring-1 ring-inset ring-brand-600/20">
                Scored
              </span>
            )}
            {duplicates > 0 && (
              <span
                className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-600/20"
                title="Same role listed more than once. The copies are collapsed into this row."
              >
                +{duplicates} duplicate{duplicates > 1 ? "s" : ""}
              </span>
            )}
          </div>

          <div className="mt-0.5 text-sm text-slate-600">
            {ad.company}
            {ad.location ? ` · ${ad.location}` : ""}
            {ad.salary_range ? ` · ${ad.salary_range}` : ""}
            {ad.source ? (
              <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500">
                {ad.source}
              </span>
            ) : null}
          </div>

          {duplicates > 0 && ad.sightings && <Sightings sightings={ad.sightings} />}

          {ad.verdict === "reject" && ad.filter_reason && (
            <div className="mt-1.5 rounded-md bg-red-50 px-2 py-1 text-xs text-red-800">
              <span className="font-semibold">
                {ad.disqualifier ?? "rejected"}
              </span>
              {" — "}
              {ad.filter_reason}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500">
          <span title={ad.scraped_at}>{relativeTime(ad.scraped_at)}</span>
          <span>{ad.body_chars.toLocaleString()} chars</span>
          {isWebLink(ad.url) ? (
            <a
              href={ad.url}
              target="_blank"
              rel="noreferrer noopener"
              className="font-medium text-brand-600 hover:text-brand-700 hover:underline"
            >
              {ad.source === undefined ? "View" : sourceLabel(ad.source)} ↗
            </a>
          ) : (
            <span className="font-medium text-slate-600">{sourceLabel(ad.source)}</span>
          )}
        </div>
      </div>

      {open && (
        <div className="border-t border-slate-100 bg-slate-50 px-4 py-3">
          <div className="mb-2 font-mono text-xs text-slate-500">{ad.id}</div>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-slate-700">
            {ad.body}
          </pre>
        </div>
      )}
    </li>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
      <div className="text-lg font-semibold tabular-nums text-slate-900">{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}

/**
 * Split ads into labelled sections. Sections are ordered by size so the bulk of
 * the list is up top, except for verdict grouping where a fixed order keeps
 * "Rejected" in the same place run to run.
 */
function groupAds(ads: ScrapedAd[], groupBy: GroupKey): AdGroup[] {
  if (groupBy === "none") return [{ key: "all", label: "", ads }];

  const buckets = new Map<string, AdGroup>();
  for (const ad of ads) {
    let key: string;
    let label: string;
    if (groupBy === "source") {
      key = ad.source ?? "unknown";
      label = sourceLabel(ad.source);
    } else if (groupBy === "verdict") {
      key = ad.verdict;
      label = VERDICT_STYLES[ad.verdict].label;
    } else {
      key = ad.company.toLowerCase();
      label = ad.company;
    }

    const bucket = buckets.get(key);
    if (bucket) bucket.ads.push(ad);
    else buckets.set(key, { key, label, ads: [ad] });
  }

  const groups = [...buckets.values()];
  if (groupBy === "verdict") {
    const order: FilterVerdict[] = ["pass", "reject", "unfiltered"];
    return groups.sort((a, b) => order.indexOf(a.key as FilterVerdict) - order.indexOf(b.key as FilterVerdict));
  }
  return groups.sort((a, b) => b.ads.length - a.ads.length || a.label.localeCompare(b.label));
}

export default function ScrapedAds({ summary, profile, onReload }: Props) {
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("newest");
  const [groupBy, setGroupBy] = useState<GroupKey>("none");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = summary.ads.filter((ad) => {
      if (verdictFilter !== "all" && ad.verdict !== verdictFilter) return false;
      if (q === "") return true;
      return (
        ad.job_title.toLowerCase().includes(q) ||
        ad.company.toLowerCase().includes(q) ||
        (ad.location ?? "").toLowerCase().includes(q) ||
        ad.body.toLowerCase().includes(q)
      );
    });

    const compare =
      SORT_OPTIONS.find((o) => o.key === sortKey)?.compare ?? SORT_OPTIONS[0].compare;
    return [...filtered].sort(compare);
  }, [summary.ads, verdictFilter, query, sortKey]);

  const groups = useMemo(() => groupAds(visible, groupBy), [visible, groupBy]);

  const tabs: { key: VerdictFilter; label: string; count: number }[] = [
    { key: "all", label: "All", count: summary.unique },
    { key: "pass", label: "Passed", count: summary.passed },
    { key: "reject", label: "Rejected", count: summary.rejected },
    { key: "unfiltered", label: "Not filtered", count: summary.unfiltered },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
        <Stat label="ads scraped" value={summary.total} />
        <Stat label="distinct roles" value={summary.unique} />
        <Stat label="duplicates" value={summary.duplicates_collapsed} />
        <Stat label="passed filter" value={summary.passed} />
        <Stat label="rejected" value={summary.rejected} />
        <Stat label="scored" value={summary.evaluated} />
      </div>

      {summary.rejected > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          The pre-filter discarded {summary.rejected} of {summary.unique} roles. It fails
          open by design, so anything here was an explicit decision — check the
          Rejected tab to confirm it did not drop something worth applying for.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-md border border-slate-300 bg-white p-0.5">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setVerdictFilter(tab.key)}
              className={`rounded px-3 py-1 text-sm font-medium transition ${
                verdictFilter === tab.key
                  ? "bg-brand-600 text-white"
                  : "text-slate-600 hover:bg-slate-50"
              }`}
            >
              {tab.label}
              <span className="ml-1.5 tabular-nums opacity-70">{tab.count}</span>
            </button>
          ))}
        </div>

        <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value as SortKey)}
          aria-label="Sort ads"
          className="rounded-md border border-slate-300 bg-white px-2 py-2 text-sm font-medium text-slate-700 focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
        >
          {SORT_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>

        <select
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value as GroupKey)}
          aria-label="Group ads"
          className="rounded-md border border-slate-300 bg-white px-2 py-2 text-sm font-medium text-slate-700 focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
        >
          {GROUP_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>

        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search title, company, location, or ad text…"
          className="w-full max-w-md rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-500 focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
        />

        {/* Reachable whether or not the list is empty. It was drawn only inside
            the empty state, so the one screen that shows what the last search
            found had no way to start the next one. */}
        {summary.total > 0 && (
          <div className="ml-auto">
            <RunStepButton
              profile={profile}
              step="scrape_seek"
              label="Look for jobs now"
              hint="It usually takes a few minutes."
              onFinished={onReload}
            />
          </div>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
          {summary.total === 0 ? (
            <div className="mx-auto max-w-md">
              <p className="font-medium text-slate-700">No job ads yet.</p>
              <p className="mt-1 text-sm">
                Nothing has looked at the job boards for you yet. This checks SEEK for roles
                matching what you are looking for.
              </p>
              <div className="mt-4 flex justify-center">
                <RunStepButton
                  profile={profile}
                  step="scrape_seek"
                  label="Look for jobs now"
                  hint="It usually takes a few minutes."
                  onFinished={onReload}
                />
              </div>
            </div>
          ) : (
            "No ads match that filter."
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((group) => (
            <div key={group.key}>
              {group.label !== "" && (
                <h3 className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-slate-700">
                  {group.label}
                  <span className="tabular-nums font-normal text-slate-500">
                    {group.ads.length}
                  </span>
                </h3>
              )}
              <ul className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                {group.ads.map((ad) => (
                  <AdRow key={ad.id} ad={ad} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      <p className="text-xs text-slate-500">
        {summary.filter_by
          ? `Pre-filtered by ${summary.filter_by}${
              summary.filtered_at ? ` at ${new Date(summary.filtered_at).toLocaleString()}` : ""
            }.`
          : "No pre-filter run recorded yet."}{" "}
        {summary.duplicates_collapsed > 0
          ? `${summary.duplicates_collapsed} duplicate listing${
              summary.duplicates_collapsed > 1 ? "s" : ""
            } collapsed into the roles above. `
          : ""}
        Every ad found is kept, including the ones ruled out, so you can see what was passed
        over and why.
      </p>
    </div>
  );
}
