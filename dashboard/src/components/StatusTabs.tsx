// Status views over the scored roles.
//
// Styled deliberately unlike the tab bar above it: that row is navigation between
// views, this row is a filter over one of them, so it is a segmented control
// rather than a second row of tabs.
//
// Seven views, not ten. The four outcome statuses share "Closed" and Offered
// keeps its own, matching how the statuses are grouped elsewhere — a tab per
// status would not be focused, which is the whole point of the change.

import type { BoardJob, JobStatus } from "../types";

export interface StatusView {
  key: string;
  label: string;
  /** Empty means "everything", used by the All view. */
  statuses: JobStatus[];
}

export const STATUS_VIEWS: StatusView[] = [
  { key: "all", label: "All", statuses: [] },
  { key: "new", label: "New", statuses: ["New Match"] },
  { key: "applied", label: "Applied", statuses: ["Applied"] },
  { key: "assessment", label: "Assessment", statuses: ["Assessment"] },
  { key: "interviewing", label: "Interviewing", statuses: ["Interviewing"] },
  { key: "offered", label: "Offered", statuses: ["Offered"] },
  {
    key: "closed",
    label: "Closed",
    statuses: ["Rejected", "Ghosted", "Withdrawn", "Archived"],
  },
];

/**
 * A role whose ad closed before the person did anything with it. The board
 * files it under Closed by itself (14 October 2026); its status is untouched,
 * so setting one brings it back wherever that status belongs.
 */
export function filedAway(job: Pick<BoardJob, "status" | "ad_closed">): boolean {
  return job.status === "New Match" && job.ad_closed !== undefined;
}

export function jobsInView<J extends Pick<BoardJob, "status" | "ad_closed">>(jobs: J[], view: StatusView): J[] {
  if (view.key === "closed") return jobs.filter((j) => view.statuses.includes(j.status) || filedAway(j));
  const open = jobs.filter((j) => !filedAway(j));
  if (view.statuses.length === 0) return open;
  return open.filter((j) => view.statuses.includes(j.status));
}

interface StatusTabsProps {
  jobs: Array<Pick<BoardJob, "status" | "ad_closed">>;
  active: string;
  onChange: (key: string) => void;
}

export default function StatusTabs({ jobs, active, onChange }: StatusTabsProps) {
  return (
    // A segmented control rather than a second tab bar: the tabs above move
    // between views, this narrows the one on screen.
    <div role="group" aria-label="Filter by status" className="inline-flex flex-wrap overflow-hidden rounded border border-slate-300 bg-white">
      {STATUS_VIEWS.map((view) => {
        const count = jobsInView(jobs, view).length;
        const isActive = view.key === active;
        return (
          <button
            key={view.key}
            type="button"
            aria-pressed={isActive}
            onClick={() => onChange(view.key)}
            className={`focus-inset border-r border-slate-200 px-3 py-1.5 text-sm transition-colors last:border-r-0 ${
              isActive ? "bg-slate-900 font-semibold text-white" : "text-slate-700 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            {view.label}
            {/* An empty view still shows its zero: a tab that hides when it has
                nothing makes the pipeline look shorter than it is. */}
            <span className={`ml-1.5 tabular-nums ${isActive ? "text-slate-200" : count === 0 ? "text-slate-400" : "text-slate-500"}`}>{count}</span>
          </button>
        );
      })}
    </div>
  );
}
