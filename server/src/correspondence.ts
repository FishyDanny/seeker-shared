// Per-job correspondence log — the emails and messages exchanged about a role.
//
// Dashboard-owned, like status-overrides.json: the pipeline never writes here.
// Entries are added by hand today. The shape is deliberately the one a mail
// ingestion would produce (direction, date, subject, sender, body) so connecting
// a real mailbox later means adding a producer, not migrating the file. Entries
// carry `origin` so a manually typed note stays distinguishable from a fetched
// message once both exist.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { ProfileDirs } from "./profiles.js";
import type { CorrespondenceEntry } from "./types.js";

export interface CorrespondenceFile {
  // job id -> its messages, oldest first
  [jobId: string]: CorrespondenceEntry[];
}

export interface NewCorrespondence {
  direction: "sent" | "received";
  at: string;
  subject: string;
  from?: string;
  body?: string;
}

// Read once per profile, then served from memory. The server is the only writer,
// so this stays correct in normal operation — but editing correspondence.json by
// hand while the server is up will not be picked up until it restarts.
const cache = new Map<string, CorrespondenceFile>();

function isEntry(raw: unknown): raw is CorrespondenceEntry {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    (r.direction === "sent" || r.direction === "received") &&
    typeof r.at === "string" &&
    typeof r.subject === "string"
  );
}

async function load(dirs: ProfileDirs): Promise<CorrespondenceFile> {
  const cached = cache.get(dirs.slug);
  if (cached) return cached;

  let parsed: CorrespondenceFile = {};
  try {
    const candidate = JSON.parse(await readFile(dirs.correspondenceFile, "utf8")) as unknown;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      for (const [jobId, entries] of Object.entries(candidate as Record<string, unknown>)) {
        if (Array.isArray(entries)) parsed[jobId] = entries.filter(isEntry);
      }
    }
  } catch {
    // No log yet is the normal state, not an error.
    parsed = {};
  }
  cache.set(dirs.slug, parsed);
  return parsed;
}

async function save(dirs: ProfileDirs, file: CorrespondenceFile): Promise<void> {
  cache.set(dirs.slug, file);
  await mkdir(dirname(dirs.correspondenceFile), { recursive: true });
  await writeFile(dirs.correspondenceFile, JSON.stringify(file, null, 2), "utf8");
}

function sortByDate(entries: CorrespondenceEntry[]): CorrespondenceEntry[] {
  return [...entries].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
  });
}

export async function listCorrespondence(
  dirs: ProfileDirs,
  jobId: string
): Promise<CorrespondenceEntry[]> {
  const file = await load(dirs);
  return sortByDate(file[jobId] ?? []);
}

/**
 * Derive the id from the whole message rather than a counter, so logging the
 * identical message twice folds into one row instead of producing two that
 * differ only by id.
 *
 * The body is part of the hash deliberately. Hashing only direction, date and
 * subject would collapse two genuinely different messages that happen to share
 * a subject line — a forwarded thread and the reply to it, logged in the same
 * minute — and the second one would vanish with no error.
 */
function entryId(jobId: string, entry: NewCorrespondence): string {
  return createHash("sha256")
    .update(
      `${jobId}|${entry.direction}|${entry.at}|${entry.subject}|${entry.from ?? ""}|${entry.body ?? ""}`
    )
    .digest("hex")
    .slice(0, 10);
}

export async function addCorrespondence(
  dirs: ProfileDirs,
  jobId: string,
  input: NewCorrespondence
): Promise<CorrespondenceEntry> {
  const file = await load(dirs);
  const entry: CorrespondenceEntry = {
    id: entryId(jobId, input),
    direction: input.direction,
    at: input.at,
    subject: input.subject,
    from: input.from,
    body: input.body,
    origin: "manual",
    logged_at: new Date().toISOString(),
  };
  const existing = file[jobId] ?? [];
  file[jobId] = [...existing.filter((e) => e.id !== entry.id), entry];
  await save(dirs, file);
  return entry;
}

/** Returns whether anything was actually removed. */
export async function removeCorrespondence(
  dirs: ProfileDirs,
  jobId: string,
  entryId: string
): Promise<boolean> {
  const file = await load(dirs);
  const existing = file[jobId] ?? [];
  const kept = existing.filter((e) => e.id !== entryId);
  if (kept.length === existing.length) return false;
  if (kept.length === 0) delete file[jobId];
  else file[jobId] = kept;
  await save(dirs, file);
  return true;
}
