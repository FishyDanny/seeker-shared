// Write a file so that it is either the old content or the new, never a
// truncated middle.
//
// `writeFile` on the final path truncates first and writes second. A process
// that dies in between -- or a reader that arrives in between -- sees an empty
// or partial file. For most files that is a nuisance. For the submission
// ledger it is the irreplaceable record destroyed; for users.json it is every
// account locked out, because a corrupt user file refuses to start the server
// on purpose.
//
// Temp file in the same directory (so the rename is within one filesystem),
// fsync, then rename over the destination, which is atomic on every platform
// this runs on. The temp name carries the pid and a random suffix so two
// concurrent writers never share one, which the fixed `${path}.tmp` some
// callers used to use did not guarantee.
//
// MIRRORED: pipeline/src/atomic-write.ts and server/src/atomic-write.ts are byte-identical.
// server/test/file-lock-drift.test.ts asserts it; edit both or neither.

import { open, mkdir, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export async function writeFileAtomic(
  path: string,
  data: string | Buffer,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  // The mode is set on the temp file, so a key file is never briefly readable
  // under its real name. A no-op on Windows, which has no mode bits.
  const handle = await open(temp, "w", options.mode);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await renameWithRetry(temp, path);
  } catch (err) {
    await unlink(temp).catch(() => undefined);
    throw err;
  }
}

/**
 * On Windows a rename over a file another process is replacing or reading
 * fails transiently with EPERM or EBUSY. It is retried with a short backoff,
 * the way graceful-fs does; on Linux the first attempt is the only one.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  let delay = 10;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if ((code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") || attempt >= 12) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 200);
    }
  }
}
