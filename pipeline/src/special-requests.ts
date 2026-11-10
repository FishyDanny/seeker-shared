// Special requests: searches SEEK, Jora, Workforce Australia and the employer
// boards in employers.json do not cover, asked for on the dashboard and done
// later by a Claude session. See docs/special-requests.md.
//
// Two files, split by who owns them, on the pattern contacts/<id>.json and
// contact-state.json already use:
//
//   sync/<slug>/special-requests.json        what the person typed. Written by
//                                            the server only; read here.
//   sync/<slug>/special-requests/<id>.json   one request's result. Written here
//                                            only, through `recordResult`.
//
// A request's status is never stored. It is done when its result file exists,
// withdrawn when the person withdrew it, and pending otherwise, so there is no
// field that can disagree with the files.
//
// This writes no prose about the person. Every role a result names was scored,
// and its resume and letter written, through their own doors before this ran;
// a result only says which roles a search found and what it could not read.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

/**
 * A request id, as joined into a path. Mirrored in server/src/special-requests.ts;
 * server/test/special-requests.test.ts compares the two.
 */
export const REQUEST_ID_PATTERN = /^r-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isSafeRequestId(id: string): boolean {
  return id.length <= 80 && REQUEST_ID_PATTERN.test(id);
}

export interface SpecialRequest {
  id: string;
  text: string;
  created_at: string;
  withdrawn_at: string | null;
}

export interface RequestsFile {
  requests: SpecialRequest[];
}

/** A source the search could not read, so the person can look themselves. */
export interface NotRead {
  source: string;
  url: string;
  reason: string;
}

export interface SpecialRequestResult {
  request_id: string;
  completed_at: string;
  /** Which instrument did the search and scoring, as `scored_by` names one. */
  completed_by: string;
  summary: string;
  job_ids: string[];
  /** A catch worth knowing about one role, keyed by its id. */
  notes: Record<string, string>;
  not_read: NotRead[];
  /** Roles ingested for this request and not yet scored. */
  queued?: number;
}

export const SUMMARY_MAX = 2000;

export function requestsFilePath(syncRoot: string): string {
  return join(syncRoot, "special-requests.json");
}

export function resultPath(syncRoot: string, requestId: string): string {
  if (!isSafeRequestId(requestId)) throw new Error(`not a request id: ${requestId}`);
  return join(syncRoot, "special-requests", `${requestId}.json`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The requests on file.
 *
 * Only a missing file is an empty list. A file that exists and will not parse
 * throws: reading it as empty would let the next request written over it
 * destroy every request somebody typed, the failure the submission ledger was
 * once lost to.
 */
export async function readRequests(syncRoot: string): Promise<RequestsFile> {
  let text: string;
  try {
    text = await readFile(requestsFilePath(syncRoot), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { requests: [] };
    throw err;
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.requests)) {
    throw new Error(`${requestsFilePath(syncRoot)} has no requests array`);
  }
  return { requests: parsed.requests as SpecialRequest[] };
}

/** One request's result, or null when it has none. Unreadable throws, as above. */
export async function readResult(syncRoot: string, requestId: string): Promise<SpecialRequestResult | null> {
  try {
    return JSON.parse(await readFile(resultPath(syncRoot, requestId), "utf8")) as SpecialRequestResult;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export type RequestStatus = "pending" | "done" | "withdrawn";

export function statusOf(request: SpecialRequest, hasResult: boolean): RequestStatus {
  if (hasResult) return "done";
  return request.withdrawn_at ? "withdrawn" : "pending";
}

export interface CheckContext {
  requestId: string;
  requests: RequestsFile;
  /** True when this host holds an evaluation for the job id. */
  jobExists: (id: string) => Promise<boolean>;
  now: Date;
}

/**
 * Check a result before it is written, naming every problem rather than the
 * first. Returns the record to write when there are none.
 */
export async function checkResult(
  input: unknown,
  ctx: CheckContext,
): Promise<{ result: SpecialRequestResult | null; problems: string[] }> {
  const problems: string[] = [];

  if (!isSafeRequestId(ctx.requestId)) {
    return { result: null, problems: [`"${ctx.requestId}" is not a request id`] };
  }
  const request = ctx.requests.requests.find((r) => r.id === ctx.requestId);
  if (request === undefined) problems.push(`no request ${ctx.requestId} is on file`);
  else if (request.withdrawn_at) problems.push(`request ${ctx.requestId} was withdrawn`);

  if (!isRecord(input)) {
    problems.push("the result must be an object");
    return { result: null, problems };
  }

  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  if (summary === "") problems.push("summary is empty");
  else if (summary.length > SUMMARY_MAX) problems.push(`summary is over ${SUMMARY_MAX} characters`);

  const jobIds: string[] = [];
  if (!Array.isArray(input.job_ids)) {
    problems.push("job_ids must be an array of job ids");
  } else {
    for (const id of input.job_ids) {
      if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id)) {
        problems.push(`job id ${JSON.stringify(id)} is not a job id`);
        continue;
      }
      if (jobIds.includes(id)) continue;
      // A request that links to a role nobody scored would put a link on the
      // page that opens nothing, and a role with no evaluation has no score,
      // resume or letter to show beside it.
      if (!(await ctx.jobExists(id))) problems.push(`job ${id} has no evaluation on this host`);
      jobIds.push(id);
    }
  }

  const notes: Record<string, string> = {};
  if (input.notes !== undefined) {
    if (!isRecord(input.notes)) {
      problems.push("notes must be an object of job id to text");
    } else {
      for (const [id, note] of Object.entries(input.notes)) {
        if (!jobIds.includes(id)) problems.push(`note for ${id}, which is not in job_ids`);
        else if (typeof note !== "string" || note.trim() === "") problems.push(`note for ${id} is empty`);
        else notes[id] = note.trim();
      }
    }
  }

  const notRead: NotRead[] = [];
  if (input.not_read !== undefined) {
    if (!Array.isArray(input.not_read)) {
      problems.push("not_read must be an array");
    } else {
      input.not_read.forEach((entry: unknown, i: number) => {
        if (!isRecord(entry)) {
          problems.push(`not_read[${i}] is not an object`);
          return;
        }
        const source = typeof entry.source === "string" ? entry.source.trim() : "";
        const url = typeof entry.url === "string" ? entry.url.trim() : "";
        const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
        if (source === "") problems.push(`not_read[${i}] has no source`);
        if (reason === "") problems.push(`not_read[${i}] has no reason`);
        let protocol = "";
        try {
          protocol = new URL(url).protocol;
        } catch {
          protocol = "";
        }
        if (protocol !== "http:" && protocol !== "https:") {
          problems.push(`not_read[${i}] url ${JSON.stringify(url)} is not an http or https address`);
        }
        notRead.push({ source, url, reason });
      });
    }
  }

  let queued: number | undefined;
  if (input.queued !== undefined) {
    if (typeof input.queued !== "number" || !Number.isInteger(input.queued) || input.queued < 0) {
      problems.push("queued must be a whole number of roles");
    } else {
      queued = input.queued;
    }
  }

  const completedBy =
    typeof input.completed_by === "string" && input.completed_by.trim() !== "" ? input.completed_by.trim() : "skill";

  if (problems.length > 0) return { result: null, problems };
  const result: SpecialRequestResult = {
    request_id: ctx.requestId,
    completed_at: ctx.now.toISOString(),
    completed_by: completedBy,
    summary,
    job_ids: jobIds,
    notes,
    not_read: notRead,
  };
  if (queued !== undefined) result.queued = queued;
  return { result, problems };
}

/**
 * Check and write one request's result. Overwrites a previous result for the
 * same request, which is how a request is redone. Writes nothing on a problem.
 */
export async function recordResult(
  syncRoot: string,
  requestId: string,
  input: unknown,
  now: Date = new Date(),
): Promise<{ problems: string[]; result: SpecialRequestResult | null }> {
  const requests = await readRequests(syncRoot);
  const jobExists = async (id: string): Promise<boolean> => {
    try {
      await readFile(join(syncRoot, "jobs", `${id}.json`), "utf8");
      return true;
    } catch {
      return false;
    }
  };
  const { result, problems } = await checkResult(input, { requestId, requests, jobExists, now });
  if (result === null) return { problems, result: null };
  await writeFileAtomic(resultPath(syncRoot, requestId), `${JSON.stringify(result, null, 2)}\n`);
  return { problems: [], result };
}

/** Requests still waiting: neither done nor withdrawn. */
export async function pendingRequests(syncRoot: string): Promise<SpecialRequest[]> {
  const { requests } = await readRequests(syncRoot);
  const out: SpecialRequest[] = [];
  for (const request of requests) {
    if (!isSafeRequestId(request.id)) continue;
    if (statusOf(request, (await readResult(syncRoot, request.id)) !== null) === "pending") out.push(request);
  }
  return out;
}
