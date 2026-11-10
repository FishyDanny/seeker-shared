// Special requests, as the dashboard sees them. See docs/special-requests.md.
//
// The server writes `sync/<slug>/special-requests.json`, which holds only what
// the person typed, and nothing else writes it. Results arrive through
// `pipeline/src/special-request.ts` (spawned by POST
// /api/special-requests/:id/result), which refuses one that names a role this
// host never scored. Here they are only read.
//
// Status is never stored. A request is done when its result file exists,
// withdrawn when the person withdrew it, and pending otherwise.
//
// The roles a result names are joined from their evaluations on every read,
// so a score, a resume or a status changed since the search shows as it is
// now. A role whose evaluation has since gone is returned as `missing` rather
// than dropped, because a result quietly listing fewer roles than it found is
// a result saying something it never said.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { acquireLock } from "./file-lock.js";
import type { ProfileDirs } from "./profiles.js";
import { readAllOverrides, resumeExists } from "./store.js";

/** Mirrors pipeline/src/special-requests.ts; server/test/special-requests.test.ts compares them. */
export const REQUEST_ID_PATTERN = /^r-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isSafeRequestId(id: string): boolean {
  return id.length <= 80 && REQUEST_ID_PATTERN.test(id);
}

export const TEXT_MAX = 1000;

export interface SpecialRequest {
  id: string;
  text: string;
  created_at: string;
  withdrawn_at: string | null;
}

interface RequestsFile {
  requests: SpecialRequest[];
}

export interface NotRead {
  source: string;
  url: string;
  reason: string;
}

interface StoredResult {
  request_id: string;
  completed_at: string;
  completed_by: string;
  summary: string;
  job_ids: string[];
  notes?: Record<string, string>;
  not_read?: NotRead[];
  queued?: number;
}

export interface RequestRole {
  id: string;
  /** The result named this role and its evaluation is no longer on this host. */
  missing?: boolean;
  job_title?: string;
  company?: string;
  location?: string;
  url?: string;
  fitness_score?: number;
  /** The operator's status where they set one, else the evaluation's. */
  status?: string;
  /** The rendered resume's file name, only when that PDF exists. */
  resume_path?: string | null;
  /** True when a rendered cover letter PDF exists. */
  letter?: boolean;
  note?: string;
}

export type RequestStatus = "pending" | "done" | "withdrawn";

export interface RequestView extends SpecialRequest {
  status: RequestStatus;
  result?: {
    completed_at: string;
    completed_by: string;
    summary: string;
    roles: RequestRole[];
    not_read: NotRead[];
    queued?: number;
  };
}

export class RequestNotFound extends Error {}
export class RequestAlreadyDone extends Error {}
export class BadRequestText extends Error {}

function requestsPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "special-requests.json");
}

function resultPath(dirs: ProfileDirs, id: string): string {
  if (!isSafeRequestId(id)) throw new RequestNotFound(id);
  return join(dirs.syncRoot, "special-requests", `${id}.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The requests on file. Only a missing file is an empty list: writing a new
 * request over a file that would not parse would destroy every request in it.
 */
async function readRequests(dirs: ProfileDirs): Promise<RequestsFile> {
  let text: string;
  try {
    text = await readFile(requestsPath(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { requests: [] };
    throw err;
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.requests)) {
    throw new Error(`${requestsPath(dirs)} has no requests array`);
  }
  return { requests: parsed.requests as SpecialRequest[] };
}

async function readResult(dirs: ProfileDirs, id: string): Promise<StoredResult | null> {
  if (!isSafeRequestId(id)) return null;
  try {
    return JSON.parse(await readFile(resultPath(dirs, id), "utf8")) as StoredResult;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Run `edit` against the requests file under a lock, writing what it returns. */
async function withRequests<T>(dirs: ProfileDirs, edit: (file: RequestsFile) => Promise<T> | T): Promise<T> {
  const lock = await acquireLock(`${requestsPath(dirs)}.lock`, {
    staleAfterMs: 30_000,
    holder: `server:${process.pid}`,
    // Two tabs adding at once is ordinary, so wait briefly rather than refuse.
    waitMs: 3_000,
  });
  try {
    const file = await readRequests(dirs);
    const out = await edit(file);
    await writeFileAtomic(requestsPath(dirs), `${JSON.stringify(file, null, 2)}\n`);
    return out;
  } finally {
    await lock.release();
  }
}

/** `r-<yyyymmdd>-<first words>`, with `-2`, `-3` on a clash. */
export function requestIdFor(text: string, now: Date, taken: Set<string>): string {
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "")
    .slice(0, 5);
  const slug = words.join("-").slice(0, 50).replace(/-+$/, "") || "request";
  let id = `r-${date}-${slug}`;
  for (let n = 2; taken.has(id); n += 1) id = `r-${date}-${slug}-${n}`;
  return id;
}

export async function createRequest(dirs: ProfileDirs, rawText: unknown, now: Date = new Date()): Promise<SpecialRequest> {
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text === "") throw new BadRequestText("Say what to search for.");
  if (text.length > TEXT_MAX) throw new BadRequestText(`Keep a request under ${TEXT_MAX} characters.`);
  return withRequests(dirs, (file) => {
    const request: SpecialRequest = {
      id: requestIdFor(text, now, new Set(file.requests.map((r) => r.id))),
      text,
      created_at: now.toISOString(),
      withdrawn_at: null,
    };
    file.requests.push(request);
    return request;
  });
}

/** Withdraw a pending request. A request with a result cannot be withdrawn. */
export async function withdrawRequest(dirs: ProfileDirs, id: string, now: Date = new Date()): Promise<SpecialRequest> {
  if (!isSafeRequestId(id)) throw new RequestNotFound(id);
  if ((await readResult(dirs, id)) !== null) throw new RequestAlreadyDone(id);
  return withRequests(dirs, (file) => {
    const request = file.requests.find((r) => r.id === id);
    if (request === undefined) throw new RequestNotFound(id);
    if (!request.withdrawn_at) request.withdrawn_at = now.toISOString();
    return request;
  });
}

interface EvaluationLite {
  job_title?: string;
  company?: string;
  location?: string;
  url?: string;
  fitness_score?: number;
  status?: string;
  resume_path?: string;
}

async function joinRole(
  dirs: ProfileDirs,
  id: string,
  note: string | undefined,
  overrides: Record<string, { status?: string } | undefined>,
): Promise<RequestRole> {
  let job: EvaluationLite;
  try {
    job = JSON.parse(await readFile(join(dirs.jobsDir, `${id}.json`), "utf8")) as EvaluationLite;
  } catch {
    return note === undefined ? { id, missing: true } : { id, missing: true, note };
  }
  const hasResume = typeof job.resume_path === "string" && (await resumeExists(dirs, job.resume_path));
  let letter = false;
  try {
    letter = (await stat(join(dirs.coverLettersDir, `${id}.pdf`))).isFile();
  } catch {
    letter = false;
  }
  const role: RequestRole = {
    id,
    job_title: job.job_title,
    company: job.company,
    location: job.location,
    url: job.url,
    fitness_score: job.fitness_score,
    status: overrides[id]?.status ?? job.status,
    resume_path: hasResume ? (job.resume_path ?? null) : null,
    letter,
  };
  if (note !== undefined) role.note = note;
  return role;
}

/** Every request, newest first, with status worked out and results joined. */
export async function listRequests(dirs: ProfileDirs): Promise<{ requests: RequestView[]; pending: number }> {
  const { requests } = await readRequests(dirs);
  const overrides = (await readAllOverrides(dirs)) as Record<string, { status?: string } | undefined>;
  const views: RequestView[] = [];
  for (const request of requests) {
    if (!isSafeRequestId(request.id)) continue;
    const stored = await readResult(dirs, request.id);
    const view: RequestView = { ...request, status: stored === null ? (request.withdrawn_at ? "withdrawn" : "pending") : "done" };
    if (stored !== null) {
      const roles: RequestRole[] = [];
      for (const id of stored.job_ids) roles.push(await joinRole(dirs, id, stored.notes?.[id], overrides));
      roles.sort((a, b) => (b.fitness_score ?? -1) - (a.fitness_score ?? -1));
      view.result = {
        completed_at: stored.completed_at,
        completed_by: stored.completed_by,
        summary: stored.summary,
        roles,
        not_read: stored.not_read ?? [],
      };
      if (typeof stored.queued === "number") view.result.queued = stored.queued;
    }
    views.push(view);
  }
  views.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { requests: views, pending: views.filter((v) => v.status === "pending").length };
}
