// The scored-roles table.
//
// A row carries only what you scan by: fit, role, employer, where and how far,
// when it was found, and what state it is in, with the role's documents a
// click away. Everything else lives on the role's own page. The role title is
// the link, not the row: the row also holds a status select and document
// links, and a row-level click target would fight both.
//
// ## No horizontal scroll, at any width (14 October 2026)
//
// The table used to carry `min-w-[64rem]` and nine columns, so on a laptop
// with the rail open the status column sat off the right edge. It is now
// `table-fixed` with widths that add up at every breakpoint: titles and
// employers wrap to two lines instead of truncating to one, the documents sit
// under the status they belong to, and Found and Closes appear only where
// there is room for them (a closing date is shown in the role's line below
// that). Below 1024px the rows become cards.
//
// ## Windowed, so every row is the same height
//
// Measured before any of this was written: 1,340 rows drew 50,135 DOM nodes
// and typing eight characters into the filter took 533 ms. So only rows near
// the viewport are in the DOM, held open by two spacer rows, and sorting,
// filtering and selection all work on the whole list.
//
// Windowing needs to know where row 900 is without drawing it, so every row
// is exactly one height: every cell's content is bounded (two lines of title,
// two of employer, one meta line) and a `tr` height in table layout is a
// minimum, never a maximum. A cell that could grow a third line would push the
// last rows past the end of the scroll container, which is what a wrapped
// title once did.

import { useEffect, useMemo, useRef, useState } from "react";
import { isStudentOnly, restrictionLabel } from "../role-filters";
import type { BoardJob, DashboardJob, JobStatus } from "../types";
import { JOB_STATUSES } from "../types";
import { coverLetterUrl, patchStatus, resumeUrl } from "../api";
import { useProfile, useHref } from "../profile-context";
import { Badge, Button, Icon, fieldClass } from "../ui";
import ScoreMark, { isEstimate } from "./ScoreMark";
import ScoredByBadge from "./ScoredByBadge";
import DeadlineBadge from "./DeadlineBadge";
import LocationText, { distanceLabel } from "./LocationText";

interface JobTableProps {
  jobs: BoardJob[];
  onStatusChanged: (job: DashboardJob) => void;
  /**
   * What to say when there is nothing to show. An empty status view and a search
   * that matched nothing are different situations, and only the caller knows
   * which one this is.
   */
  emptyMessage?: React.ReactNode;
}

/** `null` keeps the server's order: priority, then fitness score, then date. */
type SortKey = "score" | "title" | "company" | "distance" | "deadline" | "found" | null;

function relativeDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function SortHeader({
  label,
  column,
  active,
  descending,
  onSort,
  className = "",
  title,
}: {
  label: string;
  column: Exclude<SortKey, null>;
  active: boolean;
  descending: boolean;
  onSort: (column: Exclude<SortKey, null>) => void;
  className?: string;
  title?: string;
}) {
  return (
    <th scope="col" aria-sort={active ? (descending ? "descending" : "ascending") : undefined} className={`px-3 py-2.5 ${className}`}>
      <button
        type="button"
        onClick={() => onSort(column)}
        title={title}
        className={`inline-flex items-center gap-1 rounded-sm font-semibold hover:text-slate-950 ${active ? "text-slate-950" : ""}`}
      >
        {label}
        <Icon name={active ? (descending ? "chevronDown" : "chevronUp") : "sort"} size={14} className={active ? "text-slate-950" : "text-slate-400"} />
      </button>
    </th>
  );
}

/**
 * The height every row is drawn at. Each cell's content is bounded to fit it
 * (see the header), and the windowing measures the first drawn row and uses
 * that, so this is a starting value rather than a promise.
 */
const ROW_HEIGHT = 80;

/** Rows rendered beyond each edge of the viewport, so a fast scroll does not show gaps. */
const OVERSCAN = 8;

/**
 * Below this, everything renders and there is no scroll container. A status
 * view with nine roles in it does not need a fixed height and an inner
 * scrollbar to get stuck in.
 */
const WINDOW_THRESHOLD = 60;

/**
 * How many cards the narrow layout draws. A cap rather than a window: a
 * virtual scroll that misbehaves under touch momentum is worse than a list that
 * ends. It says where it ends.
 */
const MOBILE_CAP = 200;

/**
 * Below Tailwind's `lg`, cards. With the rail open, a 1000px window leaves
 * about 700px for the table, which is the narrowest the fixed columns add up
 * at; under that the table would have to drop the employer or scroll.
 */
const NARROW_QUERY = "(max-width: 1023px)";

/**
 * What a bulk status change did. Held in its own state and drawn outside the
 * selection bar: the bar unmounts when the selection empties, and a report
 * inside it was destroyed at the moment it became meaningful.
 */
interface BulkReport {
  done: number;
  total: number;
  /** Roles that did not save, by title. Named rather than counted: a count is not something anybody can act on. */
  failed: { id: string; title: string }[];
  status: JobStatus;
  finished: boolean;
}

/**
 * Whether the viewport is narrow. Used to render one layout OR the other:
 * `hidden` in CSS still builds the nodes, and two hundred hidden cards with a
 * status select each undid most of what the windowing bought.
 */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (): void => setMatches(mq.matches);
    mq.addEventListener("change", onChange);
    onChange();
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

function useNarrowViewport(): boolean {
  return useMedia(NARROW_QUERY);
}

/**
 * How many columns are showing. The spacer rows must span exactly these: a
 * `colSpan` wider than the visible columns makes the table add an empty
 * column, which took a third of the Role column's width.
 */
function useVisibleColumns(): number {
  const xl = useMedia("(min-width: 1280px)");
  const xxl = useMedia("(min-width: 1536px)");
  return 6 + (xl ? 1 : 0) + (xxl ? 1 : 0);
}

interface Window {
  first: number;
  last: number;
  padTop: number;
  padBottom: number;
}

/**
 * Which slice of `count` rows is near the viewport.
 *
 * Listens on the scroll container rather than the page, so the header stays
 * put. The row height is measured off whatever is drawn and fed back in,
 * because the spacers above and below have to be the height those rows would
 * have taken, and the only honest source for that number is a row.
 */
function useWindowedRows(ref: React.RefObject<HTMLDivElement>, count: number, enabled: boolean): Window {
  // Bounded from the first render: a range starting at `count` drew every row
  // (8,234 of them, measured) until the first scroll event corrected it.
  const [range, setRange] = useState({ first: 0, last: Math.min(count, OVERSCAN * 4) });
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT);

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    const recompute = (): void => {
      const row = el.querySelector('tbody tr:not([aria-hidden="true"])');
      const measured = row ? Math.round(row.getBoundingClientRect().height) : 0;
      // Guarded: a row measured mid-transition, or while the table is not
      // displayed, reads as 0, and a zero height lands on row NaN.
      const height = measured > 8 ? measured : rowHeight;
      if (height !== rowHeight) setRowHeight(height);

      const first = Math.max(0, Math.floor(el.scrollTop / height) - OVERSCAN);
      const visible = Math.ceil(el.clientHeight / height);
      setRange({ first, last: Math.min(count, first + visible + OVERSCAN * 2) });
    };

    recompute();
    el.addEventListener("scroll", recompute, { passive: true });
    const observer = new ResizeObserver(recompute);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", recompute);
      observer.disconnect();
    };
  }, [ref, count, enabled, rowHeight]);

  if (!enabled) return { first: 0, last: count, padTop: 0, padBottom: 0 };
  // Clamped here rather than in state: sorting or filtering can shrink the list
  // under a scroll position that was valid a moment ago.
  const first = Math.min(range.first, Math.max(0, count - 1));
  const last = Math.min(range.last, count);
  return { first, last, padTop: first * rowHeight, padBottom: Math.max(0, (count - last) * rowHeight) };
}

/** The tags beside a title: a restriction first, because it decides whether the role is open at all. */
function RoleTags({ job, showDeadline }: { job: BoardJob; showDeadline: boolean }): JSX.Element {
  return (
    <>
      {job.restricted ? (
        // Its own state, not folded into the score: these roles score high
        // because the experience genuinely matches, and the role is simply not
        // open. The sentence that says so is on the role's own page.
        <Badge
          tone="restricted"
          title={
            isStudentOnly(job.restricted)
              ? "This ad is for current students, and your record says your degree is finished. Open it to read the sentence that says so."
              : "This ad reserves the role for a group. Open it to read the sentence that says so."
          }
        >
          {restrictionLabel(job.restricted)}
        </Badge>
      ) : null}
      {job.ad_closed ? (
        <Badge tone="neutral" title={`Seen closed${job.ad_closed.checked_at ? ` on ${shortDay(job.ad_closed.checked_at)}` : ""}: ${job.ad_closed.reason}`}>
          Ad closed
        </Badge>
      ) : null}
      {job.priority === "High" ? <Badge tone="danger">High priority</Badge> : null}
      {showDeadline && job.deadline ? <DeadlineBadge deadline={job.deadline} /> : null}
    </>
  );
}

/** "3 Oct", for a tag's hover text. */
function shortDay(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

/** The documents for a role, as two links. Three states for the resume, not two: see below. */
function DocumentLinks({ job, profile }: { job: BoardJob; profile: string }): JSX.Element {
  return (
    <span className="flex items-center gap-3 text-xs">
      {job.resume_ready ? (
        <a
          href={resumeUrl(profile, job.resume_path)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:text-brand-800"
          title={job.resume_source === "variant" ? "A pre-written variant you attached (opens the PDF)" : "Written for this ad (opens the PDF)"}
        >
          <Icon name="doc" size={13} />
          {job.resume_source === "variant" ? "Variant" : "Resume"}
        </a>
      ) : (
        // Below the tailoring threshold no resume is coming, so this says
        // "none" rather than "pending", which would promise a file.
        <span className="text-slate-500" title="No resume attached">
          No resume
        </span>
      )}
      {job.cover_letter_ready && (
        <a
          href={coverLetterUrl(profile, job.id)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:text-brand-800"
          title="Generated cover letter (opens the PDF)"
        >
          <Icon name="mail" size={13} />
          Letter
        </a>
      )}
    </span>
  );
}

export default function JobTable({ jobs, onStatusChanged, emptyMessage = "Nothing in this view." }: JobTableProps) {
  const profile = useProfile();
  const linkTo = useHref();
  const [sort, setSort] = useState<SortKey>(null);
  const [descending, setDescending] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Selected ids rather than selected rows: sorting and filtering move rows
  // around underneath, and a selection that survives a sort is the whole reason
  // to have one.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkStatus, setBulkStatus] = useState<JobStatus>("Archived");
  const [bulk, setBulk] = useState<BulkReport | null>(null);
  // A ref rather than the button's `disabled`: the button lives inside the
  // selection bar, which can unmount mid-run as rows leave the filtered view.
  const running = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const narrow = useNarrowViewport();
  const columns = useVisibleColumns();

  const handleSort = (column: Exclude<SortKey, null>): void => {
    if (sort === column) {
      // Third click on the same column returns to the server's own ordering.
      if (!descending) {
        setSort(null);
        return;
      }
      setDescending(false);
      return;
    }
    setSort(column);
    // Distance reads nearest first; everything else largest or newest first.
    setDescending(column !== "distance");
  };

  const handleStatus = async (job: BoardJob, next: JobStatus): Promise<void> => {
    if (next === job.status) return;
    setSaving(job.id);
    setError(null);
    try {
      onStatusChanged(await patchStatus(profile, job.id, next));
    } catch (err) {
      setError(err instanceof Error ? err.message : "update_failed");
    } finally {
      setSaving(null);
    }
  };

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * Set one status across the selection, through `patchStatus`, one role at a
   * time, exactly as the dropdown does. There is deliberately no bulk
   * endpoint: `status-overrides.json` is the operator's own record, and a
   * second write path into it is a second thing that has to get the merge
   * right. Sequential, because concurrent writes to a read-modify-written file
   * lose updates; a failure does not stop the run and is listed by name.
   */
  const applyBulk = async (): Promise<void> => {
    if (running.current) return;
    const targets = jobs.filter((j) => selected.has(j.id) && j.status !== bulkStatus);
    if (targets.length === 0) return;
    running.current = true;
    setError(null);
    setBulk({ done: 0, total: targets.length, failed: [], status: bulkStatus, finished: false });
    const failed: { id: string; title: string }[] = [];
    try {
      for (let i = 0; i < targets.length; i += 1) {
        const job = targets[i];
        try {
          onStatusChanged(await patchStatus(profile, job.id, bulkStatus));
        } catch {
          failed.push({ id: job.id, title: job.job_title });
        }
        setBulk({ done: i + 1, total: targets.length, failed: [...failed], status: bulkStatus, finished: i === targets.length - 1 });
      }
    } finally {
      running.current = false;
    }
    // The ones that did not save stay selected, so a retry is one click.
    setSelected(new Set(failed.map((f) => f.id)));
  };

  // Memoised: re-sorting 1,340 roles on every render made typing into the
  // filter take half a second per keystroke.
  const sorted = useMemo(() => {
    // The server's order (priority, then score, then date) with every estimate
    // moved under every model score: an estimated 99 from keyword overlap is
    // not the first thing to read (CLAUDE.md, "An estimate is not a fit
    // score"). Array.sort is stable, so the server's order holds within each.
    if (sort === null) {
      return [...jobs].sort((a, b) => Number(isEstimate(a.scored_by)) - Number(isEstimate(b.scored_by)));
    }
    const direction = descending ? -1 : 1;
    const text = (a: string, b: string): number => a.localeCompare(b) * direction * -1;
    // A role with no closing date, or no distance, sorts last in either
    // direction: "unknown" is not "far away".
    const missingLast = (value: string | undefined): string => value ?? "￿";
    const far = (job: BoardJob): number => job.distance_km ?? Number.POSITIVE_INFINITY;

    return [...jobs].sort((a, b) => {
      switch (sort) {
        case "score": {
          // An estimate is not a fit score: sorted below every model score
          // whichever way the column points.
          const est = (j: BoardJob): number => (isEstimate(j.scored_by) ? 1 : 0);
          if (est(a) !== est(b)) return est(a) - est(b);
          return (a.fitness_score - b.fitness_score) * direction;
        }
        case "title":
          return text(a.job_title, b.job_title);
        case "company":
          return text(a.company, b.company);
        case "distance": {
          const fa = far(a);
          const fb = far(b);
          if (fa === fb) return 0;
          if (!Number.isFinite(fa)) return 1;
          if (!Number.isFinite(fb)) return -1;
          return (fa - fb) * -direction;
        }
        case "deadline":
          return missingLast(a.deadline).localeCompare(missingLast(b.deadline)) * direction * -1;
        case "found":
          return (Date.parse(a.date_found) - Date.parse(b.date_found)) * direction;
        default:
          return 0;
      }
    });
  }, [jobs, sort, descending]);

  const windowed = !narrow && sorted.length > WINDOW_THRESHOLD;
  const view = useWindowedRows(scroller, sorted.length, windowed);
  const rows = windowed ? sorted.slice(view.first, view.last) : sorted;

  const selectedHere = sorted.filter((j) => selected.has(j.id));
  const allSelected = sorted.length > 0 && selectedHere.length === sorted.length;
  const selecting = selectedHere.length > 0;

  if (jobs.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-700">
        <div className="mx-auto max-w-md">{emptyMessage}</div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {error && (
        <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-900">
          That status did not save. Try again; if it keeps failing, reload the page.
        </div>
      )}

      {/* The report of what a bulk change did, on its own state rather than
          inside the selection bar. Dismissed deliberately: it is the only
          record of which roles did not save. */}
      {bulk && (
        <div
          role="status"
          className={`flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm ${
            bulk.failed.length > 0 ? "border-red-200 bg-red-50 text-red-900" : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          <span className="font-semibold">
            {bulk.done} of {bulk.total} set to {bulk.status}
            {bulk.finished ? "" : "…"}
          </span>
          {bulk.failed.length > 0 && (
            <span>
              {bulk.failed.length} did not save and {bulk.failed.length === 1 ? "is" : "are"} still selected:{" "}
              {bulk.failed.map((f) => f.title).join(", ")}
            </span>
          )}
          {bulk.finished && (
            <button type="button" onClick={() => setBulk(null)} className="ml-auto font-semibold underline">
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* The bulk bar appears only when something is selected, so the table has
          no permanent chrome for a thing most visits do not do. */}
      {selecting && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-950 px-4 py-2.5 text-sm text-white">
          <span className="font-semibold tabular-nums">{selectedHere.length} selected</span>
          <label className="flex items-center gap-2 whitespace-nowrap">
            Set status to
            <select
              value={bulkStatus}
              onChange={(e) => setBulkStatus(e.target.value as JobStatus)}
              className={`${fieldClass} w-auto py-1 text-slate-900`}
            >
              {JOB_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <Button variant="secondary" size="sm" disabled={bulk !== null && !bulk.finished} onClick={() => void applyBulk()}>
            Apply to {selectedHere.length}
          </Button>
          <button type="button" onClick={() => setSelected(new Set())} className="ml-auto font-semibold text-slate-200 underline hover:text-white">
            Clear selection
          </button>
        </div>
      )}

      {/* Below 1024px a role is a card: the same facts stacked, so nothing is
          dropped and nothing needs a sideways scroll. Windowing is not used
          here (touch momentum and a virtual list do not mix); the list is
          capped and says so. */}
      {narrow && (
        <ul className="divide-y divide-slate-200">
          {sorted.slice(0, MOBILE_CAP).map((job) => (
            <li key={job.id} className="px-4 py-4">
              <div className="flex items-start gap-3">
                <div className="flex shrink-0 flex-col items-center gap-1 pt-0.5">
                  <ScoreMark score={job.fitness_score} estimate={isEstimate(job.scored_by)} />
                  <ScoredByBadge scoredBy={job.scored_by} />
                </div>
                <div className="min-w-0 flex-1">
                  <a href={linkTo({ name: "job", id: job.id })} className="block text-base font-semibold leading-snug text-slate-950 hover:text-brand-800">
                    {job.job_title}
                  </a>
                  <p className="mt-0.5 text-sm text-slate-800">{job.company}</p>
                  <p className="text-sm text-slate-600">
                    <LocationText location={job.location} distanceKm={job.distance_km} /> &middot; {relativeDate(job.date_found)}
                  </p>
                  {job.salary_range && <p className="text-sm text-slate-600">{job.salary_range}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <RoleTags job={job} showDeadline />
                    {job.track ? <Badge tone="neutral">{job.track}</Badge> : null}
                    <DocumentLinks job={job} profile={profile} />
                  </div>
                  <select
                    value={job.status}
                    disabled={saving === job.id}
                    onChange={(e) => void handleStatus(job, e.target.value as JobStatus)}
                    aria-label={`Status for ${job.job_title}`}
                    className={`${fieldClass} mt-3`}
                  >
                    {JOB_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </li>
          ))}
          {sorted.length > MOBILE_CAP && (
            // Said out loud rather than trailing off: a list that silently stops
            // at two hundred reads as a list of two hundred roles.
            <li className="px-4 py-3 text-sm text-slate-600">
              Showing the first {MOBILE_CAP} of {sorted.length.toLocaleString("en-AU")}. Narrow them with the filters
              above, or widen the window for the full table.
            </li>
          )}
        </ul>
      )}

      {!narrow && (
        // `relative` is load-bearing. The fit and scorer labels carry
        // screen-reader text (`sr-only`, absolutely positioned), and with no
        // positioned ancestor its containing block was the page, not this box:
        // it escaped the clipping and stretched the page by however far the
        // table had been scrolled, so scrolling went on into blank space with
        // the sidebar gone (14 October 2026).
        <div ref={scroller} className={windowed ? "relative max-h-[72vh] overflow-y-auto" : ""}>
          <table className="w-full table-fixed text-sm">
            {/* Widths live on the header cells, and the spacer rows span only
                the columns showing (see useVisibleColumns). */}
            <thead className={`border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-700 ${windowed ? "sticky top-0 z-10" : ""}`}>
              <tr>
                <th scope="col" className="w-11 px-3 py-2.5">
                  {/* Selects every row in the current view, which is what
                      somebody means by it: they have filtered to what they want
                      and now want all of that. It never reaches beyond the filter. */}
                  <input
                    type="checkbox"
                    checked={allSelected}
                    aria-label={`Select all ${sorted.length} roles in this view`}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(sorted.map((j) => j.id)))}
                    className="h-4 w-4"
                  />
                </th>
                <SortHeader label="Fit" column="score" active={sort === "score"} descending={descending} onSort={handleSort} className="w-[4.5rem]" />
                <SortHeader label="Role" column="title" active={sort === "title"} descending={descending} onSort={handleSort} />
                <SortHeader label="Employer" column="company" active={sort === "company"} descending={descending} onSort={handleSort} className="w-[16%] xl:w-[15%]" />
                <SortHeader
                  label="Location"
                  column="distance"
                  active={sort === "distance"}
                  descending={descending}
                  onSort={handleSort}
                  title="Sort by distance from home, nearest first"
                  className="w-[16%] xl:w-[15%]"
                />
                <SortHeader label="Closes" column="deadline" active={sort === "deadline"} descending={descending} onSort={handleSort} className="hidden w-[6.5rem] 2xl:table-cell" />
                <SortHeader label="Found" column="found" active={sort === "found"} descending={descending} onSort={handleSort} className="hidden w-[6.5rem] xl:table-cell" />
                <th scope="col" className="w-[9.5rem] px-3 py-2.5 font-semibold">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {/* Two spacer rows hold the scroll height open for the rows not in
                  the DOM, so the scrollbar is the length it would be if they all were. */}
              {view.padTop > 0 && (
                <tr aria-hidden="true" style={{ height: view.padTop }}>
                  <td colSpan={columns} />
                </tr>
              )}
              {rows.map((job) => {
                const isSelected = selected.has(job.id);
                return (
                  <tr
                    key={job.id}
                    style={{ height: ROW_HEIGHT }}
                    className={`border-b border-slate-100 align-top last:border-0 ${
                      isSelected
                        ? "bg-brand-100"
                        : selecting
                          ? // The rest of the table recedes while a selection is
                            // being made. A grey wash rather than faded text,
                            // so every row still reads at full contrast
                            // (secondary text is 4.8:1 on this grey).
                            "bg-slate-100"
                          : "hover:bg-slate-50"
                    }`}
                  >
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={isSelected} onChange={() => toggle(job.id)} aria-label={`Select ${job.job_title}`} className="mt-1 h-4 w-4" />
                    </td>
                    <td className="px-3 py-2">
                      {/* Which instrument produced the number is a qualifier on it,
                          so it sits under the mark. */}
                      <div className="flex flex-col items-start gap-1">
                        <ScoreMark score={job.fitness_score} estimate={isEstimate(job.scored_by)} />
                        <ScoredByBadge scoredBy={job.scored_by} />
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <a
                        href={linkTo({ name: "job", id: job.id })}
                        title={job.job_title}
                        className="line-clamp-2 font-semibold leading-5 text-slate-950 no-underline hover:text-brand-800 hover:underline"
                      >
                        {job.job_title}
                      </a>
                      <div className="mt-1 flex h-[1.125rem] items-center gap-1.5 overflow-hidden whitespace-nowrap">
                        <RoleTags job={job} showDeadline />
                        {/* Which of the searches found it. Grey, because it is a
                            fact and not a ranking. */}
                        {job.track ? <span className="truncate text-xs capitalize text-slate-600">{job.track}</span> : null}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <p className="line-clamp-2 leading-5 text-slate-900" title={job.company}>
                        {job.company}
                      </p>
                      {job.salary_range && (
                        <p className="mt-1 truncate text-xs text-slate-600" title={job.salary_range}>
                          {job.salary_range}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {/* The distance on its own line, outside the clamp: inside it,
                          a long place name at 1024px pushed the km out of sight,
                          and the km is the part Danny asked for. */}
                      <p className="line-clamp-2 leading-5 text-slate-800" title={job.location}>
                        {job.location ?? <span className="text-slate-500">Not stated</span>}
                      </p>
                      {job.distance_km !== undefined && (
                        <p className="mt-0.5 flex items-center gap-1 text-xs tabular-nums text-slate-600" title="From home, in a straight line">
                          <Icon name="pin" size={12} />
                          {distanceLabel(job.distance_km)}
                        </p>
                      )}
                    </td>
                    <td className="hidden px-3 py-2 2xl:table-cell">
                      {job.deadline ? <DeadlineBadge deadline={job.deadline} /> : <span className="text-slate-400">&ndash;</span>}
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2 text-slate-700 xl:table-cell">{relativeDate(job.date_found)}</td>
                    <td className="px-3 py-2">
                      <select
                        value={job.status}
                        disabled={saving === job.id}
                        onChange={(e) => void handleStatus(job, e.target.value as JobStatus)}
                        aria-label={`Status for ${job.job_title}`}
                        className={`${fieldClass} py-1 pl-2 pr-1`}
                      >
                        {JOB_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <div className="mt-1.5">
                        <DocumentLinks job={job} profile={profile} />
                      </div>
                    </td>
                  </tr>
                );
              })}
              {view.padBottom > 0 && (
                <tr aria-hidden="true" style={{ height: view.padBottom }}>
                  <td colSpan={columns} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {windowed && (
        <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-600">
          Rows {view.first + 1}&ndash;{view.last} of {sorted.length.toLocaleString("en-AU")} drawn. Sorting, filtering and
          selection cover all of them.
        </p>
      )}
    </div>
  );
}
