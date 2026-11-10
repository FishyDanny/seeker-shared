// Which roles' ads are known to have closed, from the two files that say so.
//
// - `scored-liveness.json`, written by pipeline/src/recheck-closed.ts: scored
//   roles found more than 30 days ago, checked again on a schedule (added 14
//   October 2026).
// - `liveness.json`, written by the liveness step and the autopilot, read with
//   the shared `isClosedVerdict`.
//
// The board files a role away when its ad closed and its status is still New
// Match. Nothing here writes a status: a closed ad is a fact about the employer,
// and Archived is an outcome the person records, which the analytics count as
// one. A missing or unreadable file is "nothing known closed", which fails open:
// the role stays on the board, as it did before either file existed.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { isClosedVerdict, type LivenessEntry } from "./liveness-verdict.js";

export interface AdClosed {
  /** When the closed ad was seen. */
  checked_at: string;
  /** What the check saw, e.g. `page says "no longer advertised"`. */
  reason: string;
}

interface ScoredLivenessShape {
  verdicts?: Record<string, { live?: unknown; reason?: unknown; checked_at?: unknown; unchecked?: unknown }>;
}

const held = new Map<string, { key: string; closed: ReadonlyMap<string, AdClosed> }>();

async function fileKey(file: string): Promise<string> {
  try {
    const info = await stat(file);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "absent";
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Every role known closed, kept until either file changes. */
export async function readClosures(dirs: ProfileDirs): Promise<ReadonlyMap<string, AdClosed>> {
  const scoredFile = join(dirs.syncRoot, "scored-liveness.json");
  const livenessFile = join(dirs.syncRoot, "liveness.json");
  const key = `${await fileKey(scoredFile)}|${await fileKey(livenessFile)}`;
  const prior = held.get(dirs.syncRoot);
  if (prior !== undefined && prior.key === key) return prior.closed;

  const closed = new Map<string, AdClosed>();
  const liveness = await readJson<{ verdicts?: LivenessEntry[] }>(livenessFile);
  for (const v of liveness?.verdicts ?? []) {
    if (typeof v.id !== "string" || !isClosedVerdict(v)) continue;
    const entry = v as LivenessEntry & { checked_at?: unknown };
    closed.set(v.id, {
      checked_at: typeof entry.checked_at === "string" ? entry.checked_at : "",
      reason: typeof v.reason === "string" ? v.reason : "the ad is no longer advertised",
    });
  }
  // Where both files speak about one role, the later look wins.
  const scored = await readJson<ScoredLivenessShape>(scoredFile);
  for (const [id, v] of Object.entries(scored?.verdicts ?? {})) {
    const at = typeof v.checked_at === "string" ? v.checked_at : "";
    const earlier = closed.get(id);
    if (v.live === false) {
      closed.set(id, { checked_at: at, reason: typeof v.reason === "string" ? v.reason : "the ad is no longer advertised" });
    } else if (v.live === true && v.unchecked !== true && earlier !== undefined && Date.parse(at) > Date.parse(earlier.checked_at || "0")) {
      // A page that could not be read says nothing, so only a real "still open" undoes a closure.
      closed.delete(id);
    }
  }
  held.set(dirs.syncRoot, { key, closed });
  return closed;
}
