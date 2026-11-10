// The CLI side of the model-run lock (apply/model-run-lock.ts).
//
// score.ts and ai-score.ts run their whole body under it. Taken at the entry
// point, not inside runAiScoring: score.ts delegates to that in-process, and a
// second claim from the same run would refuse itself.
//
// A refusal exits 4, the code the autopilot uses for its own lock, and names
// the run that holds it -- "nothing was scored" with no reason is the quiet
// night this repository keeps being written against.

import { dirname } from "node:path";
import { LockHeldError, type HeldLock } from "./apply/file-lock.js";
import { acquireModelRunLock } from "./apply/model-run-lock.js";
import { loadProfile, resolveSlug, type Profile } from "./profile.js";

export const LOCK_HELD_EXIT = 4;

/**
 * Run `body` holding the profile's model-run lock, or refuse with exit 4.
 *
 * The profile is loaded first so an unknown slug fails as it always did, before
 * a lock directory is made for it, and is handed to `body`. `SEEKER_RUN_ORIGIN`
 * (the server sets "dashboard") says in the lock who started the run. `slug`
 * defaults to the process's own `--profile`; make-application.ts passes the
 * one it parsed, so the same entry point runs from a test.
 */
export async function withModelRunLock(
  script: string,
  body: (profile: Profile) => Promise<void>,
  slug: string = resolveSlug(),
): Promise<void> {
  const profile = await loadProfile(slug);
  const origin = (process.env.SEEKER_RUN_ORIGIN ?? "").trim() || "command line";
  let lock: HeldLock;
  try {
    lock = await acquireModelRunLock(dirname(profile.jobsDir), `${script} (${origin})`, (message) =>
      console.error(`[${script}] ${message}`),
    );
  } catch (err) {
    if (err instanceof LockHeldError) {
      console.error(
        `[${script}] another run that uses the AI is already going for ${profile.slug}: ${err.holder}, ` +
          `since ${err.since}. This one did nothing; run it again when that one finishes.`,
      );
      process.exitCode = LOCK_HELD_EXIT;
      return;
    }
    throw err;
  }
  try {
    await body(profile);
  } finally {
    await lock.release();
  }
}
