// One run that spends the model per profile at a time, whoever started it.
//
// Scoring and letter writing (score.ts, ai-score.ts, ai-score.ts
// --letters-only) are started by the nightly, the apply cycle, the morning's
// fallback and by buttons on the dashboard. The server refused a second one
// from the web with 409 model_busy, but that check lived in its own memory and
// the timers run in the pipeline container: a Tailor pressed at 13:00 could
// race the 13:00 cycle over one work list, writing the same evaluations and
// paying for them twice on a key somebody else pays for. This is the lock both
// sides take -- the scripts claim it, the server only looks.
//
// It is a file in sync/<slug>/, which the app and pipeline containers share
// through the same bind mount, and it is apply/file-lock.ts underneath: the
// holder is named, a second claim is refused at once rather than queued, and
// the lock is refreshed while held so only a run that died lets it go stale.
//
// MIRRORED: pipeline/src/apply/model-run-lock.ts and server/src/model-run-lock.ts are byte-identical.
// server/test/file-lock-drift.test.ts asserts it; edit both or neither.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { acquireLock, peekLock, type HeldLock, type LockHolder } from "./file-lock.js";

export const MODEL_RUN_LOCK_FILE = ".model-run.lock";

/**
 * How long a lock may go unrefreshed before it is presumed abandoned. A held
 * lock is touched every quarter of this, so a long run is never taken over.
 */
export const MODEL_RUN_STALE_MS = 15 * 60 * 1000;

export function modelRunLockPath(syncRoot: string): string {
  return join(syncRoot, MODEL_RUN_LOCK_FILE);
}

/** Claim the profile's model-run lock, or throw LockHeldError naming who has it. */
export async function acquireModelRunLock(
  syncRoot: string,
  holder: string,
  onStale?: (message: string) => void,
): Promise<HeldLock> {
  await mkdir(syncRoot, { recursive: true });
  return acquireLock(modelRunLockPath(syncRoot), {
    staleAfterMs: MODEL_RUN_STALE_MS,
    holder,
    ...(onStale === undefined ? {} : { onStale }),
  });
}

/** Who holds the profile's model-run lock, or null. Never claims it. */
export function modelRunHolder(syncRoot: string): Promise<LockHolder | null> {
  return peekLock(modelRunLockPath(syncRoot), MODEL_RUN_STALE_MS);
}
