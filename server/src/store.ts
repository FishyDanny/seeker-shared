// Reads a profile's sync directory, merges interactive status overrides, and
// persists them. Robust to malformed/partial pipeline output: bad files are
// skipped and logged, never thrown, so one broken JSON never breaks the dashboard.
//
// Every function takes the profile's directories rather than reading module-level
// constants, so two job searches can be served from one process without their
// jobs, resumes, or status overrides bleeding into each other.

import { readFile, readdir, mkdir, stat } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { join, relative, isAbsolute } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { JOB_STATUSES } from "./types.js";
import { listDirectory, reportPartialRead, StorageUnavailableError } from "./storage.js";
import { DirIndex, type DirSnapshot } from "./dir-index.js";
import { isSafeJobId } from "./pipeline-run.js";
import { readAllMeta } from "./meta.js";
import { listLetterIds } from "./cover-letters.js";
import { distanceFromHome, homeFrom } from "./distance.js";
import { sotPath } from "./operator-profile.js";
import { readClosures, type AdClosed } from "./closures.js";
import type {
  JobOpportunity,
  JobPriority,
  JobStatus,
  RawJobFile,
  RoleRestriction,
  ScoreBreakdown,
  StatusChange,
  StatusOverrideEntry,
  StatusOverrides,
} from "./types.js";

const VALID_STATUSES = JOB_STATUSES;

/**
 * Make sure the directories exist before reading them.
 *
 * The failure here is not "no evaluations yet" — that case is a successful mkdir
 * followed by an empty listing. A failure means the path exists and is not a
 * directory, or cannot be created: a bind mount that landed on a file, a
 * read-only filesystem, a permission change.
 *
 * It throws the storage error rather than letting mkdir's own escape, because a
 * bare EEXIST reaching the route handler answered 500 with a generic code, and
 * the whole point of the 503 is to say which of the two situations this is. The
 * storage smoke test caught exactly that and is why this is not a plain mkdir.
 */
async function ensureDirs(dirs: ProfileDirs): Promise<void> {
  try {
    await mkdir(dirs.jobsDir, { recursive: true });
    await mkdir(dirs.resumesDir, { recursive: true });
  } catch (err) {
    throw new StorageUnavailableError("filesystem", `${dirs.slug} sync directories`, err);
  }
}

// Cached per profile — a single shared cache would serve one profile's statuses
// to another. The cache is authoritative once loaded: the server is the only
// writer, so editing status-overrides.json by hand while it is up has no effect
// until the process restarts.
const overridesCache = new Map<string, StatusOverrides>();

async function loadOverrides(dirs: ProfileDirs): Promise<StatusOverrides> {
  // Named `held` rather than `cached`: this module now imports a function of
  // that name, and a local shadowing it here reads as though the two caches are
  // the same thing. They are not — this one is authoritative and never expires,
  // because the server is the only writer of status-overrides.json.
  const held = overridesCache.get(dirs.slug);
  if (held) return held;
  let parsed: StatusOverrides;
  try {
    const raw = await readFile(dirs.statusFile, "utf8");
    const candidate = JSON.parse(raw) as StatusOverrides;
    parsed = candidate && typeof candidate === "object" ? candidate : {};
  } catch {
    parsed = {};
  }
  overridesCache.set(dirs.slug, parsed);
  return parsed;
}

async function saveOverrides(dirs: ProfileDirs, ov: StatusOverrides): Promise<void> {
  overridesCache.set(dirs.slug, ov);
  // Atomically (22 October 2026): the autopilot now reads this file to know
  // which roles are still at New Match, strictly, and stops the run on one it
  // cannot read. A plain write it caught half-written would end a night's
  // sending over a status click.
  await writeFileAtomic(dirs.statusFile, JSON.stringify(ov, null, 2));
}

/**
 * Accept a score breakdown only if every component is a real number.
 *
 * A partial breakdown is worse than none: the UI would render whichever halves
 * survived as though the scorer had recorded them. All-or-nothing keeps the
 * "not recorded" state honest.
 */
function coerceBreakdown(raw: unknown): ScoreBreakdown | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.requirement_count !== "number" ||
    typeof r.matched_count !== "number" ||
    typeof r.keyword_score !== "number" ||
    typeof r.metric_score !== "number"
  ) {
    return undefined;
  }
  return {
    requirement_count: r.requirement_count,
    matched_count: r.matched_count,
    keyword_score: r.keyword_score,
    metric_score: r.metric_score,
    metric_rationale: typeof r.metric_rationale === "string" ? r.metric_rationale : undefined,
  };
}

function coerceRestriction(raw: unknown): RoleRestriction | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.rule !== "string" || typeof r.evidence !== "string") return undefined;
  return { rule: r.rule, evidence: r.evidence };
}

function coerceJob(raw: unknown): RawJobFile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  // Minimal structural validation — enough to trust, never enough to crash.
  if (
    typeof r.id !== "string" ||
    typeof r.job_title !== "string" ||
    typeof r.company !== "string" ||
    typeof r.url !== "string" ||
    typeof r.date_found !== "string" ||
    typeof r.fitness_score !== "number" ||
    typeof r.gap_analysis !== "string" ||
    !Array.isArray(r.talking_points) ||
    typeof r.resume_path !== "string" ||
    !Array.isArray(r.source_of_truth_blocks)
  ) {
    return null;
  }
  const score = Math.max(0, Math.min(100, Math.round(r.fitness_score)));
  const rawStatus = r.status as JobStatus | undefined;
  const status: JobStatus | undefined = VALID_STATUSES.includes(rawStatus as JobStatus)
    ? rawStatus
    : undefined;
  return {
    id: r.id,
    job_title: r.job_title,
    company: r.company,
    location: r.location as string | undefined,
    salary_range: r.salary_range as string | undefined,
    url: r.url,
    date_found: r.date_found,
    fitness_score: score,
    gap_analysis: r.gap_analysis,
    talking_points: r.talking_points as RawJobFile["talking_points"],
    resume_path: r.resume_path,
    status,
    source_of_truth_blocks: r.source_of_truth_blocks as string[],
    ad_keywords_matched: r.ad_keywords_matched as string[] | undefined,
    ad_keywords_missing: r.ad_keywords_missing as string[] | undefined,
    score_breakdown: coerceBreakdown(r.score_breakdown),
    scraped_at: r.scraped_at as string | undefined,
    evaluated_at: r.evaluated_at as string | undefined,
    // Carried through rather than dropped. This coercion builds the record field
    // by field, so a field absent here is invisible to the whole dashboard however
    // faithfully the pipeline wrote it — which is what happened to `scored_by`
    // from the day it was added until this line existed.
    scored_by: typeof r.scored_by === "string" && r.scored_by.trim() !== "" ? r.scored_by : undefined,
    // Carried through for the reason the line above exists: this coercion builds
    // the record field by field, so a field absent here is invisible to the
    // whole dashboard however faithfully the pipeline wrote it.
    restricted: coerceRestriction(r.restricted),
    // Third field to need this line, after `scored_by` and `restricted`. The
    // comment above is the whole reason: this builds the record field by field,
    // so anything not named here is invisible to the dashboard no matter what
    // the pipeline wrote.
    track: typeof r.track === "string" && r.track.trim() !== "" ? r.track : undefined,
  };
}

/**
 * Every profile's evaluations, parsed once and kept (see dir-index.ts).
 *
 * Not `return []` on an unreadable directory: `ensureDirs` has just created it
 * if it was absent, so a failure to list it is a bind mount that did not
 * attach, a permission change or a failing disk, and the index throws the
 * storage error for it. Returning an empty array made that render as a board
 * with no roles on it, which is what a quiet week looks like.
 */
const evaluationIndexes = new Map<string, DirIndex<RawJobFile>>();

function evaluationIndex(dirs: ProfileDirs): DirIndex<RawJobFile> {
  const held = evaluationIndexes.get(dirs.jobsDir);
  if (held !== undefined) return held;
  const index = new DirIndex<RawJobFile>(dirs.jobsDir, {
    subject: `${dirs.slug} evaluations`,
    parse: (text) => coerceJob(JSON.parse(text)),
    missingIsEmpty: false,
  });
  evaluationIndexes.set(dirs.jobsDir, index);
  return index;
}

/** The sorted list, rebuilt only when the index moved. */
const sortedEvaluations = new Map<string, { version: number; jobs: RawJobFile[] }>();

/**
 * Every evaluation on disk, best fit first.
 *
 * Split from `listJobs` so the expensive half is held and the cheap,
 * frequently-changing half is not: merging the operator's status overrides
 * costs approximately nothing and must never be served stale, because it is
 * the one part of the board somebody changed by hand thirty seconds ago.
 */
async function readEvaluations(dirs: ProfileDirs): Promise<RawJobFile[]> {
  await ensureDirs(dirs);
  const snap = await evaluationIndex(dirs).snapshot();
  const held = sortedEvaluations.get(dirs.jobsDir);
  if (held !== undefined && held.version === snap.version) return held.jobs;

  const jobs = [...snap.byId.values()];
  // A partial read is still a wrong answer, just a quieter one: the roles that
  // failed to parse are indistinguishable from roles that were never scraped.
  reportPartialRead("evaluations", dirs.slug, { found: jobs.length, skipped: snap.skipped });

  // Best fit first, then newest.
  //
  // Date ordering alone stops working at volume: a scrape writes dozens of ads
  // within the same minute, so "newest first" degrades to filesystem order and
  // buries the strong matches among the weak ones. Fitness is the reason the
  // score exists, so it leads; date_found only breaks ties, which is what
  // separates roles found on different days.
  jobs.sort((a, b) => {
    const byScore = b.fitness_score - a.fitness_score;
    if (byScore !== 0) return byScore;
    return safeTime(b.date_found) - safeTime(a.date_found);
  });
  sortedEvaluations.set(dirs.jobsDir, { version: snap.version, jobs });
  return jobs;
}

/**
 * The evaluations as held, for a reader that needs "is this ad scored" for
 * every ad: one lookup in `present` instead of a stat per ad.
 */
export async function evaluationSnapshot(dirs: ProfileDirs): Promise<DirSnapshot<RawJobFile>> {
  await ensureDirs(dirs);
  return await evaluationIndex(dirs).snapshot();
}

/**
 * One evaluation, read from its own file.
 *
 * The role page used to rebuild the whole board to find one row: 730ms warm on
 * the Pi, several seconds while the board's own requests held the process.
 * This reads one file. The id has already passed `isSafeJobId` in the route's
 * `app.param` guard, and is checked again here because this joins it into a
 * path.
 */
async function readEvaluation(dirs: ProfileDirs, id: string): Promise<RawJobFile | null> {
  if (!isSafeJobId(id)) return null;
  try {
    return coerceJob(JSON.parse(await readFile(join(dirs.jobsDir, `${id}.json`), "utf8")));
  } catch {
    return null;
  }
}

/**
 * Every evaluation, with the operator's status applied.
 *
 * The status is merged here rather than inside the cached read: a status is the
 * operator's own record, they changed it moments ago, and serving a cached one
 * would show them their click being undone.
 */
export async function listJobs(dirs: ProfileDirs): Promise<JobOpportunity[]> {
  const [raws, ov] = await Promise.all([readEvaluations(dirs), loadOverrides(dirs)]);
  return raws.map((raw) => {
    const status: JobStatus = ov[raw.id]?.status ?? raw.status ?? "New Match";
    return { ...raw, status };
  });
}

function safeTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Record a status change and return the job in the shape the dashboard holds.
 *
 * Returning the dashboard shape rather than the bare evaluation matters: the
 * client swaps this object into its list wholesale, so a reply missing
 * `resume_ready`, `priority` or `deadline` silently blanks all three — a role
 * with a rendered PDF would start reading "resume pending" the moment its status
 * was touched.
 */
export async function setStatus(
  dirs: ProfileDirs,
  jobId: string,
  status: JobStatus,
  at?: string
): Promise<DashboardJob | null> {
  if (!VALID_STATUSES.includes(status)) return null;
  // Persist the override only if the job actually exists, so unknown ids can't
  // litter status-overrides.json with orphan entries.
  const target = await getDashboardJob(dirs, jobId);
  if (!target) return null;
  const ov = await loadOverrides(dirs);
  const now = new Date().toISOString();
  // `at` is when the thing happened; `updated_at` is when it was written down.
  // They differ when the operator records something after the fact — an
  // application sent from the employer's own site days before this dashboard
  // heard about it. Keeping both is the point: a follow-up email quotes the
  // event date, and stamping it with the moment the record was made would put a
  // date the employer can disprove into a message addressed to them.
  const occurred = at ?? now;
  const previous = ov[jobId];
  // Oldest first, which `statusHistory` promises and every reader assumes. An
  // appended backdated entry lands out of order, so the sort is not cosmetic.
  const history = [...statusHistory(previous), { status, at: occurred }].sort(
    (a, b) => safeTime(a.at) - safeTime(b.at)
  );
  ov[jobId] = {
    status,
    updated_at: now,
    history,
  };
  await saveOverrides(dirs, ov);
  return { ...target, status };
}

/**
 * The status changes recorded for a job, oldest first.
 *
 * Entries written before `history` existed carry only the latest status and its
 * timestamp, so one is synthesised from those. That loses the earlier steps —
 * genuinely, they were never written down — rather than inventing them.
 */
export function statusHistory(entry: StatusOverrideEntry | undefined): StatusChange[] {
  if (!entry) return [];
  if (Array.isArray(entry.history)) {
    return entry.history.filter(
      (h): h is StatusChange =>
        !!h && typeof h.at === "string" && VALID_STATUSES.includes(h.status)
    );
  }
  return [{ status: entry.status, at: entry.updated_at }];
}

export async function readOverride(
  dirs: ProfileDirs,
  jobId: string
): Promise<StatusOverrideEntry | undefined> {
  const ov = await loadOverrides(dirs);
  return ov[jobId];
}

/** Every job's operator state at once, for callers that aggregate across roles. */
export async function readAllOverrides(dirs: ProfileDirs): Promise<StatusOverrides> {
  return await loadOverrides(dirs);
}

// Safe resume path resolver — never lets a request escape the profile's dir.
export async function resolveResume(
  dirs: ProfileDirs,
  filename: string
): Promise<{ path: string; exists: boolean } | null> {
  const clean = filename.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("/") || clean.includes("..") || isAbsolute(clean)) {
    return null;
  }
  const target = join(dirs.resumesDir, clean);
  const rel = relative(dirs.resumesDir, target);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  try {
    const s = await stat(target);
    return { path: target, exists: s.isFile() };
  } catch {
    return { path: target, exists: false };
  }
}

// Whether the resume PDF for a job currently exists on disk.
export async function resumeExists(
  dirs: ProfileDirs,
  resumePath: string
): Promise<boolean> {
  if (!resumePath) return false;
  const clean = resumePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("..") || isAbsolute(clean) || clean.includes("/")) return false;
  try {
    const s = await stat(join(dirs.resumesDir, clean));
    return s.isFile();
  } catch {
    return false;
  }
}

// Attach a `resume_ready` flag and the operator's own metadata to each job for
// the dashboard, without exposing internal paths. Keeps the API surface minimal.
export interface DashboardJob extends JobOpportunity {
  /**
   * Carried from the evaluation by the spread in `listDashboardJobs`: the ad
   * reserves the role for a group, or for current students when USER.md
   * records a finished degree. The dashboard has always read it; declared here
   * so the server can too.
   */
  restricted?: RoleRestriction;
  resume_ready: boolean;
  /**
   * Where the attached resume came from.
   *
   * `resume_ready` alone cannot answer this, and since the tailoring threshold
   * landed it matters: a resume on a role scoring 12 is a pre-written variant the
   * operator attached, not something written for that ad. Labelling both
   * "Tailored resume" would be a claim the file does not support.
   */
  resume_source: "tailored" | "variant" | "none";
  /** A generated cover letter has been rendered to PDF for this role. */
  cover_letter_ready: boolean;
  priority?: JobPriority;
  deadline?: string;
  /**
   * Straight-line kilometres from the suburb in USER.md's `- Location:` line
   * to the suburb the ad names. Absent when the ad names only a region
   * ("Sydney NSW") or USER.md names no placeable suburb; see distance.ts.
   */
  distance_km?: number;
  /**
   * The ad was seen closed (closures.ts). While the status is still New Match
   * the board files the role under Closed; nothing writes a status for it.
   */
  ad_closed?: AdClosed;
}

/** Home, from USER.md. Null when the file cannot be read or names no suburb. */
async function readHome(slug: string): Promise<ReturnType<typeof homeFrom>> {
  try {
    return homeFrom(await readFile(sotPath(slug), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Sort weight for a priority.
 *
 * Medium ranks the same as unset deliberately: Medium is the neutral choice, so
 * picking it should not shuffle a role above every role the operator has not got
 * to yet. High promotes and Low demotes; everything else keeps score order.
 */
function priorityRank(priority: JobPriority | undefined): number {
  if (priority === "High") return 0;
  if (priority === "Low") return 2;
  return 1;
}

/**
 * The file names in the resumes directory, read once per board.
 *
 * A stat per role was 13,000 stats a request on the Pi. One listing answers
 * the same question, and an unreadable directory is still the storage error
 * rather than "no resume on any role".
 */
async function resumeFiles(dirs: ProfileDirs): Promise<ReadonlySet<string>> {
  return new Set(await listDirectory(dirs.resumesDir, `${dirs.slug} resumes`, readdir));
}

/** A resume path that names a file directly inside the resumes directory. */
function cleanResumePath(resumePath: string): string | null {
  if (!resumePath) return null;
  const clean = resumePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("..") || isAbsolute(clean) || clean.includes("/")) return null;
  return clean;
}

interface Decoration {
  meta: Awaited<ReturnType<typeof readAllMeta>>;
  letters: ReadonlySet<string>;
  closures: ReadonlyMap<string, AdClosed>;
  home: ReturnType<typeof homeFrom>;
  resumeReady: (resumePath: string) => boolean;
  /** Set when a caller places many roles at once and remembers each place. */
  distanceOf?: (location: string | undefined) => number | undefined;
}

function decorate(j: JobOpportunity, d: Decoration): DashboardJob {
  const ready = d.resumeReady(j.resume_path);
  const variant = d.meta[j.id]?.resume_variant;
  return {
    ...j,
    resume_ready: ready,
    // A recorded variant wins over the file's existence: it is the only
    // evidence of where the body came from.
    resume_source: variant !== undefined ? "variant" : ready ? "tailored" : "none",
    cover_letter_ready: d.letters.has(j.id),
    priority: d.meta[j.id]?.priority,
    deadline: d.meta[j.id]?.deadline,
    distance_km: d.distanceOf !== undefined ? d.distanceOf(j.location) : distanceFromHome(d.home, j.location),
    ad_closed: d.closures.get(j.id),
  };
}

export async function listDashboardJobs(dirs: ProfileDirs): Promise<DashboardJob[]> {
  const [jobs, meta, letters, home, resumes, closures] = await Promise.all([
    listJobs(dirs),
    readAllMeta(dirs),
    listLetterIds(dirs),
    readHome(dirs.slug),
    resumeFiles(dirs),
    readClosures(dirs),
  ]);
  const resumeReady = (path: string): boolean => {
    const clean = cleanResumePath(path);
    return clean !== null && resumes.has(clean);
  };
  // Thirteen thousand roles carry a few thousand distinct location strings, so
  // each is placed once per listing rather than once per role.
  const distances = new Map<string, number | undefined>();
  const distanceOf = (location: string | undefined): number | undefined => {
    if (location === undefined) return distanceFromHome(home, location);
    if (!distances.has(location)) distances.set(location, distanceFromHome(home, location));
    return distances.get(location);
  };
  const decorated = jobs.map((j) => decorate(j, { meta, letters, closures, home, resumeReady, distanceOf }));

  // Priority outranks score. The score is Seeker's opinion about a role; the
  // priority is the operator's, and where they disagree the operator wins —
  // otherwise marking something High does nothing visible and the control is a
  // lie. listJobs has already ordered by score then date, so a stable sort on
  // priority alone preserves that as the tie-break.
  return decorated.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
}

/**
 * One role, in the shape the board holds, without building the board.
 *
 * The role page and every per-role route that needs the dashboard shape read
 * through this: one evaluation file, one resume stat, the letter listing.
 */
export async function getDashboardJob(dirs: ProfileDirs, id: string): Promise<DashboardJob | null> {
  const raw = await readEvaluation(dirs, id);
  if (raw === null) return null;
  const [ov, meta, letters, home, closures] = await Promise.all([
    loadOverrides(dirs),
    readAllMeta(dirs),
    listLetterIds(dirs),
    readHome(dirs.slug),
    readClosures(dirs),
  ]);
  const ready = await resumeExists(dirs, raw.resume_path);
  const status: JobStatus = ov[raw.id]?.status ?? raw.status ?? "New Match";
  return decorate({ ...raw, status }, { meta, letters, closures, home, resumeReady: () => ready });
}

/**
 * The fields the jobs table reads, and nothing else.
 *
 * The full list was 37 MB on the Pi: every role's gap analysis, talking points,
 * cited blocks and keyword lists, sent every minute for a table that shows
 * none of them. The role page reads those from `/api/jobs/:id`. The MCP tool
 * still asks for the full shape, which is why this is a separate view rather
 * than a change to the default.
 */
export type BoardJob = Omit<
  DashboardJob,
  | "gap_analysis"
  | "talking_points"
  | "source_of_truth_blocks"
  | "ad_keywords_matched"
  | "ad_keywords_missing"
  | "score_breakdown"
>;

export function toBoardJob(job: DashboardJob): BoardJob {
  const {
    gap_analysis: _gap,
    talking_points: _points,
    source_of_truth_blocks: _blocks,
    ad_keywords_matched: _matched,
    ad_keywords_missing: _missing,
    score_breakdown: _breakdown,
    ...rest
  } = job;
  return rest;
}