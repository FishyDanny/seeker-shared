// Assembles everything known about one job into a single response.
//
// A table row is deliberately a summary; this is the place that joins the
// evaluation back to the ad it came from, the pre-filter's verdict on it, what
// has happened to it since, and any correspondence logged against it. Each piece
// is optional and missing pieces are reported as missing — a job whose raw ad
// has been cleaned up, or which was scored before score_breakdown existed, still
// renders, it just says less.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { getDashboardJob, readOverride, resumeExists, statusHistory } from "./store.js";
import { loadQueue } from "./raw.js";
import { listCorrespondence } from "./correspondence.js";
import { readActionRecords, recommendActions } from "./actions.js";
import { readMeta } from "./meta.js";
import { getContacts } from "./contacts.js";
import type {
  CorrespondenceEntry,
  JobAd,
  JobDetail,
  JobFilterVerdict,
  RecommendedAction,
  TimelineEvent,
} from "./types.js";

async function loadAd(dirs: ProfileDirs, id: string): Promise<JobAd | null> {
  try {
    const parsed = JSON.parse(await readFile(join(dirs.rawDir, `${id}.json`), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const r = parsed as Record<string, unknown>;
    if (typeof r.body !== "string") return null;
    return {
      id,
      source: typeof r.source === "string" ? r.source : undefined,
      url: typeof r.url === "string" ? r.url : "",
      body: r.body,
      scraped_at: typeof r.scraped_at === "string" ? r.scraped_at : undefined,
    };
  } catch {
    // Seed jobs have never had a raw ad, and a cleaned-up raw/ is legitimate.
    return null;
  }
}

async function loadFilterVerdict(
  dirs: ProfileDirs,
  id: string
): Promise<JobFilterVerdict | null> {
  const queue = await loadQueue(dirs.queueFile);
  const record = (queue.verdicts ?? []).find((v) => v?.id === id);
  if (record) {
    return {
      in_scope: record.in_scope,
      disqualifier: record.disqualifier,
      reason: record.reason,
    };
  }
  // Older queue files carry only the id lists, with no recorded reasoning.
  if ((queue.pass ?? []).includes(id)) {
    return { in_scope: true, disqualifier: "", reason: "" };
  }
  if ((queue.reject ?? []).includes(id)) {
    return { in_scope: false, disqualifier: "", reason: "" };
  }
  return null;
}

async function resumeRenderedAt(dirs: ProfileDirs, resumePath: string): Promise<string | null> {
  if (!(await resumeExists(dirs, resumePath))) return null;
  try {
    const s = await stat(join(dirs.resumesDir, resumePath));
    return s.mtime.toISOString();
  } catch {
    return null;
  }
}

function correspondenceLabel(entry: CorrespondenceEntry): string {
  return entry.direction === "sent" ? "Email sent" : "Email received";
}

export async function getJobDetail(
  dirs: ProfileDirs,
  id: string
): Promise<JobDetail | null> {
  const job = await getDashboardJob(dirs, id);
  if (!job) return null;

  const [ad, filter, correspondence, override, renderedAt, records, meta, contacts] =
    await Promise.all([
      loadAd(dirs, id),
      loadFilterVerdict(dirs, id),
      listCorrespondence(dirs, id),
      readOverride(dirs, id),
      resumeRenderedAt(dirs, job.resume_path),
      readActionRecords(dirs, id),
      readMeta(dirs, id),
      getContacts(dirs, id),
    ]);

  // Rejected candidates are excluded from both counts. A row the operator has
  // already ruled out is not a contact they have, and it is not a lead either.
  const live = contacts.contacts.filter((c) => c.decision?.state !== "rejected");

  const history = statusHistory(override);
  const actions = recommendActions({
    status: job.status,
    resumeReady: job.resume_ready,
    resumeSource: job.resume_source,
    coverLetterReady: job.cover_letter_ready,
    talkingPointCount: job.talking_points.length,
    correspondence,
    statusHistory: history,
    records,
    deadline: meta.deadline,
    establishedContacts: live.filter((c) => c.established).length,
    totalContacts: live.length,
    now: new Date(),
  });

  const events: TimelineEvent[] = [];

  const foundAt = job.scraped_at ?? job.date_found;
  if (foundAt) {
    events.push({
      kind: "scraped",
      at: foundAt,
      label: "Ad found",
      detail: ad?.source ? `Scraped from ${ad.source}` : undefined,
    });
  }
  if (job.evaluated_at) {
    events.push({
      kind: "scored",
      at: job.evaluated_at,
      label: `Scored ${job.fitness_score}`,
      detail: `${job.source_of_truth_blocks.length} source-of-truth blocks cited`,
    });
  }
  if (renderedAt) {
    // The PDF's mtime, so a re-render moves this event forward. "written" rather
    // than "rendered" because it dates the file on disk now, not the first render.
    events.push({ kind: "resume_rendered", at: renderedAt, label: "Resume PDF written" });
  }
  for (const change of history) {
    events.push({ kind: "status", at: change.at, label: `Moved to ${change.status}` });
  }
  for (const entry of correspondence) {
    events.push({
      kind: "correspondence",
      at: entry.at,
      label: correspondenceLabel(entry),
      detail: entry.subject,
    });
  }
  events.push(...actionEvents(actions));

  // Oldest first, with anything still ahead falling naturally at the end.
  events.sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
  });

  return { job, ad, filter, timeline: events, correspondence, actions, meta };
}

/**
 * Actions that belong on the timeline: the ones already completed, dated when
 * they were, and the ones with a due date still ahead, dated when they fall due.
 *
 * A recommendation with no date is not an event — it sits in the action list and
 * would only clutter the timeline with an undated "should do this" entry.
 */
function actionEvents(actions: RecommendedAction[]): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const action of actions) {
    if (action.state === "done" && action.completed_at) {
      events.push({ kind: "action", at: action.completed_at, label: action.label });
      continue;
    }
    if (action.state === "waiting" && action.due_at) {
      events.push({
        kind: "action",
        at: action.due_at,
        label: action.label,
        detail: "Falls due",
        upcoming: true,
      });
    }
  }
  return events;
}
