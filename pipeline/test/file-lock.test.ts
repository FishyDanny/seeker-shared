// A per-profile lock, and a write that either lands whole or not at all.
//
// The autopilot ran from two timers (seeker-daily and seeker-skill-apply) with
// no lock between them, and after a Persistent= catch-up both could run at
// once. The ledger duplicate check reads and then appends, so two runs could
// both see "not applied" and both send. Two things close that:
//
//   - `acquireLock`: O_EXCL on a lockfile that names its holder. A second
//     acquirer is told who holds it. A lock older than its bound is reported and
//     taken over, never silently.
//   - `writeFileAtomic`: temp file in the same directory, fsync, rename. A
//     writer that dies mid-write leaves the previous file intact rather than a
//     truncated one -- and the ledger, users.json and the policy are all files
//     whose truncation is worse than their absence.
//
// Every refusal is paired with the ordinary path succeeding in the same block.

import { mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-lock-"));

const { acquireLock, LockHeldError } = await import("../src/apply/file-lock.js");
const { writeFileAtomic } = await import("../src/atomic-write.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

// --------------------------------------------------------------------------
// The lock
// --------------------------------------------------------------------------
const LOCK = join(ROOT, ".autopilot.lock");
{
  const first = await acquireLock(LOCK, { staleAfterMs: 60_000, holder: "run-one" });
  check("the first acquirer gets the lock", first !== null);
  let held: unknown = null;
  try {
    await acquireLock(LOCK, { staleAfterMs: 60_000, holder: "run-two" });
  } catch (err) {
    held = err;
  }
  check("a second acquirer is refused while it is held", held instanceof LockHeldError);
  check(
    "and is told who holds it",
    held instanceof LockHeldError && held.message.includes("run-one"),
    held instanceof Error ? held.message : String(held),
  );
  await first.release();
  const again = await acquireLock(LOCK, { staleAfterMs: 60_000, holder: "run-three" });
  check("after release the next acquirer succeeds", again !== null);
  await again.release();
}
{
  // A lock whose holder died: the file is there, and older than the bound.
  await writeFile(LOCK, JSON.stringify({ holder: "crashed-run", startedAt: "2026-01-01T00:00:00Z" }));
  const old = (Date.now() - 4 * 60 * 60 * 1000) / 1000;
  await utimes(LOCK, old, old);
  const notes: string[] = [];
  const taken = await acquireLock(LOCK, { staleAfterMs: 3 * 60 * 60 * 1000, holder: "run-four", onStale: (m) => notes.push(m) });
  check("a stale lock is taken over", taken !== null);
  check("and the takeover is reported, naming the dead holder", notes.some((n) => n.includes("crashed-run")), notes.join(" | "));
  await taken.release();
}
{
  let threw = false;
  try {
    const lock = await acquireLock(LOCK, { staleAfterMs: 60_000, holder: "run-five" });
    try {
      throw new Error("the run failed");
    } finally {
      await lock.release();
    }
  } catch {
    threw = true;
  }
  const after = await acquireLock(LOCK, { staleAfterMs: 60_000, holder: "run-six" });
  check("a run that throws still releases the lock", threw && after !== null);
  await after.release();
}

// --------------------------------------------------------------------------
// The atomic write
// --------------------------------------------------------------------------
const FILE = join(ROOT, "ledger.json");
{
  await writeFileAtomic(FILE, '{"entries":[1]}');
  check("the file holds what was written", (await readFile(FILE, "utf8")) === '{"entries":[1]}');
  await writeFileAtomic(FILE, '{"entries":[1,2]}');
  check("a second write replaces it whole", (await readFile(FILE, "utf8")) === '{"entries":[1,2]}');
  const names = await readdir(ROOT);
  check("no temp file is left behind", !names.some((n) => n.includes(".tmp")), names.join(", "));
}
{
  // The shape a crash leaves: a temp file beside the real one. It must not be
  // mistaken for the real one, and the real one must still be intact.
  await writeFile(join(ROOT, "ledger.json.99999.deadbeef.tmp"), "{ truncated");
  check("a leftover temp file leaves the real file intact", (await readFile(FILE, "utf8")) === '{"entries":[1,2]}');
  await writeFileAtomic(FILE, '{"entries":[1,2,3]}');
  check("and the next write still lands", (await readFile(FILE, "utf8")) === '{"entries":[1,2,3]}');
}
{
  const writes = Array.from({ length: 20 }, (_, i) => writeFileAtomic(FILE, JSON.stringify({ n: i })));
  await Promise.all(writes);
  const final = JSON.parse(await readFile(FILE, "utf8")) as { n: number };
  check("twenty concurrent writes leave one whole file", typeof final.n === "number");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
