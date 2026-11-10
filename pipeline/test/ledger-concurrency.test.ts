// Two appends to the submission ledger at once both survive.
//
// `appendToLedger` re-read before writing, which narrowed the race and did not
// close it: two writers that both read, both merge and both write leave the
// file holding whichever finished last. On the ledger that is an application
// forgotten, which is an application sent twice where an employer can see it.
// The append now takes the profile's ledger lock and writes atomically.
//
// Also asserted: a run holding the autopilot lock stops a second run. Driven
// through the CLI, the way the timers drive it, against a scratch profile the
// accounts file lists as owned.

import { mkdtemp, mkdir, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-ledger-race-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester"), { recursive: true });

const { appendToLedger, readLedger } = await import("../src/apply/ledger.js");
import type { LedgerEntry } from "../src/apply/ledger.js";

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

function entry(n: number): LedgerEntry {
  return {
    id: `entry-${n}`,
    employer: `Employer ${n}`,
    role: `Role ${n}`,
    submitted_at: `2026-09-24T00:00:${String(n).padStart(2, "0")}Z`,
    board: "seek",
  } as unknown as LedgerEntry;
}

const SYNC = join(ROOT, "sync", "tester");
{
  const writes = Array.from({ length: 12 }, (_, i) => appendToLedger(SYNC, [entry(i)]));
  await Promise.all(writes);
  const ledger = await readLedger(SYNC);
  check("twelve concurrent appends all survive", ledger.entries.length === 12, `${ledger.entries.length} entries`);
  const again = await appendToLedger(SYNC, [entry(3)]);
  check("an entry appended twice is kept once", again.entries.filter((e) => e.id === "entry-3").length === 1);
}

// --------------------------------------------------------------------------
// The autopilot lock, through the CLI
// --------------------------------------------------------------------------
{
  const { spawnSync } = await import("node:child_process");
  const shell = process.platform === "win32";
  const scaffold = spawnSync(
    "npx",
    ["tsx", "src/profile-new.ts", "--slug", "locked", "--name", "Locked Person", "--discipline", "testing"],
    { env: { ...process.env, SEEKER_ROOT: ROOT }, encoding: "utf8", shell },
  );
  check("fixture: a profile was scaffolded", scaffold.status === 0, scaffold.stderr.slice(-300));
  await writeFile(
    join(ROOT, "config", "users.json"),
    JSON.stringify({ version: 1, users: [{ id: "usr_a", username: "locked", profiles: ["locked"] }] }),
  );
  const lockPath = join(ROOT, "sync", "locked", ".autopilot.lock");
  await mkdir(join(ROOT, "sync", "locked"), { recursive: true });
  await writeFile(lockPath, JSON.stringify({ holder: "the-other-timer", host: "pi", pid: 1, startedAt: "2026-09-24T08:30:00Z" }));

  const held = spawnSync("npx", ["tsx", "src/apply.ts", "--profile", "locked", "--autopilot"], {
    env: { ...process.env, SEEKER_ROOT: ROOT },
    encoding: "utf8",
    shell,
  });
  const output = held.stderr + held.stdout;
  check("a second run exits 4 while the lock is held", held.status === 4, `status ${held.status}: ${output.slice(-300)}`);
  check("and names who holds it", output.includes("the-other-timer"));

  // The same lock, four hours old: the run that held it died. Taken over and
  // said so; the run then goes on to the next refusal (no SEEK session, exit 2).
  const old = (Date.now() - 4 * 60 * 60 * 1000) / 1000;
  await utimes(lockPath, old, old);
  const stale = spawnSync("npx", ["tsx", "src/apply.ts", "--profile", "locked", "--autopilot"], {
    env: { ...process.env, SEEKER_ROOT: ROOT },
    encoding: "utf8",
    shell,
  });
  const staleOut = stale.stderr + stale.stdout;
  check("a stale lock is taken over rather than refused", stale.status !== 4, `status ${stale.status}`);
  check("and the takeover is reported", /stale lock/i.test(staleOut), staleOut.slice(-300));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
