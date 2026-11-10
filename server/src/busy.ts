// A lock somebody else holds is a busy server, never a broken one.
//
// Both answers here are 503 with Retry-After: the request was fine and will
// work shortly, which is what 503 says and 500 does not. A 500 tells the person
// something broke and tells a worker not to bother retrying; neither is true of
// a run that is simply still going.

import { LockHeldError } from "./file-lock.js";
import { modelRunHolder } from "./model-run-lock.js";

export interface BusyReply {
  status: 503;
  /** Seconds, as the Retry-After header carries them. */
  retryAfter: string;
  body: { error: string; detail: string };
}

/**
 * Whether a run that spends the model is already going for this profile in
 * ANY process: the nightly, the apply cycle, the morning's fallback, or another
 * button. The server's own memory only ever knew about the last of those.
 *
 * Looks and never claims -- the spawned script claims the lock itself, and a
 * server that held it would refuse its own child. So a run can still start in
 * the moment between this answer and the spawn; the script then refuses with
 * exit 4, naming the holder, and that is what the run's output says.
 */
export async function modelRunBusy(syncRoot: string): Promise<BusyReply | null> {
  const held = await modelRunHolder(syncRoot);
  if (held === null) return null;
  return {
    status: 503,
    retryAfter: "60",
    body: {
      error: "model_busy",
      detail:
        `Something that uses the AI is already running for this profile (${held.holder}, since ${held.since}). ` +
        "Nothing was started. Try again when it finishes.",
    },
  };
}

/** A held submission-ledger lock, as a reply; null for any other error. */
export function lockBusy(err: unknown): BusyReply | null {
  if (!(err instanceof LockHeldError)) return null;
  return {
    status: 503,
    retryAfter: "15",
    body: { error: "ledger_busy", detail: "Another writer holds the submission ledger. Try again shortly." },
  };
}
