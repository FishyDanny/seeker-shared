// Operator-entered detail about a role: priority, closing date, notes, and why
// a rejection happened.
//
// Dashboard-owned like status-overrides.json, correspondence.json and
// actions.json. None of this is derivable from an ad — the closing date
// especially is typed in rather than parsed, because a date extracted wrongly
// from ad prose does not degrade into a slightly-off label, it degrades into a
// missed application.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { isJobPriority } from "./types.js";
import type { JobMeta, JobMetaFile } from "./types.js";

// Read once per profile, then served from memory. The server is the only writer,
// so editing job-meta.json by hand while it is up has no effect until restart.
const cache = new Map<string, JobMetaFile>();

/** ISO calendar date, no time component. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function coerce(raw: unknown): JobMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const meta: JobMeta = {};
  if (isJobPriority(r.priority)) meta.priority = r.priority;
  if (typeof r.deadline === "string" && DATE_PATTERN.test(r.deadline)) {
    meta.deadline = r.deadline;
  }
  if (typeof r.notes === "string" && r.notes.trim() !== "") meta.notes = r.notes;
  if (typeof r.rejection_reason === "string" && r.rejection_reason.trim() !== "") {
    meta.rejection_reason = r.rejection_reason;
  }
  if (typeof r.resume_variant === "string" && r.resume_variant.trim() !== "") {
    meta.resume_variant = r.resume_variant;
  }
  if (typeof r.updated_at === "string") meta.updated_at = r.updated_at;
  return Object.keys(meta).length > 0 ? meta : null;
}

async function load(dirs: ProfileDirs): Promise<JobMetaFile> {
  const cached = cache.get(dirs.slug);
  if (cached) return cached;

  const parsed: JobMetaFile = {};
  try {
    const candidate = JSON.parse(await readFile(dirs.metaFile, "utf8")) as unknown;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      for (const [jobId, value] of Object.entries(candidate as Record<string, unknown>)) {
        const meta = coerce(value);
        if (meta) parsed[jobId] = meta;
      }
    }
  } catch {
    // No metadata yet is the normal state, not an error.
  }
  cache.set(dirs.slug, parsed);
  return parsed;
}

async function save(dirs: ProfileDirs, file: JobMetaFile): Promise<void> {
  cache.set(dirs.slug, file);
  await mkdir(dirname(dirs.metaFile), { recursive: true });
  await writeFile(dirs.metaFile, JSON.stringify(file, null, 2), "utf8");
}

export async function readMeta(dirs: ProfileDirs, jobId: string): Promise<JobMeta> {
  const file = await load(dirs);
  return file[jobId] ?? {};
}

export async function readAllMeta(dirs: ProfileDirs): Promise<JobMetaFile> {
  return await load(dirs);
}

export interface MetaPatch {
  priority?: string | null;
  deadline?: string | null;
  notes?: string | null;
  rejection_reason?: string | null;
  /**
   * Which pre-written variant is attached, or null for none. Set by the variant
   * endpoint rather than by the notes form — it records what the operator
   * attached, not something they typed.
   */
  resume_variant?: string | null;
}

/**
 * Apply a partial update.
 *
 * An explicit `null` clears a field; an absent key leaves it alone. Without that
 * distinction there is no way to remove a deadline once set, and "" would have
 * to double as both "clear this" and "the operator typed nothing", which are not
 * the same intent.
 */
export async function updateMeta(
  dirs: ProfileDirs,
  jobId: string,
  patch: MetaPatch
): Promise<JobMeta> {
  const file = await load(dirs);
  const next: JobMeta = { ...(file[jobId] ?? {}) };

  if ("priority" in patch) {
    if (patch.priority === null) delete next.priority;
    else if (isJobPriority(patch.priority)) next.priority = patch.priority;
  }
  if ("deadline" in patch) {
    if (patch.deadline === null) delete next.deadline;
    else if (typeof patch.deadline === "string" && DATE_PATTERN.test(patch.deadline)) {
      next.deadline = patch.deadline;
    }
  }
  if ("notes" in patch) {
    if (patch.notes === null || patch.notes?.trim() === "") delete next.notes;
    else if (typeof patch.notes === "string") next.notes = patch.notes;
  }
  if ("rejection_reason" in patch) {
    if (patch.rejection_reason === null || patch.rejection_reason?.trim() === "") {
      delete next.rejection_reason;
    } else if (typeof patch.rejection_reason === "string") {
      next.rejection_reason = patch.rejection_reason.trim();
    }
  }
  if ("resume_variant" in patch) {
    if (patch.resume_variant === null || patch.resume_variant?.trim() === "") {
      delete next.resume_variant;
    } else if (typeof patch.resume_variant === "string") {
      next.resume_variant = patch.resume_variant.trim();
    }
  }

  const hasContent = Object.keys(next).some((k) => k !== "updated_at");
  if (!hasContent) {
    delete file[jobId];
  } else {
    next.updated_at = new Date().toISOString();
    file[jobId] = next;
  }
  await save(dirs, file);
  return file[jobId] ?? {};
}

/**
 * Validate a request body into a patch.
 *
 * Returns null when a supplied value is malformed rather than dropping it: a
 * silently ignored deadline is worse than a rejected request, because the
 * operator believes it saved.
 */
export function coerceMetaPatch(body: unknown): MetaPatch | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const patch: MetaPatch = {};

  if ("priority" in b) {
    if (b.priority === null) patch.priority = null;
    else if (isJobPriority(b.priority)) patch.priority = b.priority;
    else return null;
  }
  if ("deadline" in b) {
    if (b.deadline === null || b.deadline === "") patch.deadline = null;
    else if (typeof b.deadline === "string" && DATE_PATTERN.test(b.deadline)) {
      // Reject a date that does not exist, e.g. 2026-02-31.
      const parsed = new Date(`${b.deadline}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime())) return null;
      if (parsed.toISOString().slice(0, 10) !== b.deadline) return null;
      patch.deadline = b.deadline;
    } else return null;
  }
  if ("notes" in b) {
    if (b.notes === null) patch.notes = null;
    else if (typeof b.notes === "string") patch.notes = b.notes;
    else return null;
  }
  if ("rejection_reason" in b) {
    if (b.rejection_reason === null) patch.rejection_reason = null;
    else if (typeof b.rejection_reason === "string") patch.rejection_reason = b.rejection_reason;
    else return null;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}
