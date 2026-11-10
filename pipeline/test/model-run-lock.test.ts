// One model-spending run per profile at a time, across processes.
//
// The server refused a second Score or Tailor started from the web (409
// model_busy), but that check lived in the server's memory. The nightly, the
// apply cycle and the morning's fallback run score.ts and ai-score.ts in the
// pipeline container, and nothing stood between them and a button: a Tailor
// pressed at 13:00 could race the 13:00 cycle over one work list, writing the
// same evaluations and paying for them twice (CLAUDE.md, "The dashboard can run
// a pipeline step"). Both scripts now take sync/<slug>/.model-run.lock, the
// shape apply/file-lock.ts already gives the autopilot, and a second run is
// refused at once with exit 4, naming the first.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LockHeldError } from "../src/apply/file-lock.js";
import {
  acquireModelRunLock,
  modelRunHolder,
  modelRunLockPath,
  MODEL_RUN_STALE_MS,
} from "../src/apply/model-run-lock.js";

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

const PIPELINE = join(fileURLToPath(import.meta.url), "..", "..");
const ROOT = await mkdtemp(join(tmpdir(), "seeker-model-lock-"));
const SYNC = join(ROOT, "sync", "tester");

// --- the lock itself ---------------------------------------------------------
{
  check("nobody holds a lock that was never taken", (await modelRunHolder(SYNC)) === null);
  const held = await acquireModelRunLock(SYNC, "score (nightly)");
  const seen = await modelRunHolder(SYNC);
  check("a held lock names its holder to anyone who looks", seen?.holder === "score (nightly)", JSON.stringify(seen));
  let refused: unknown = null;
  try {
    await acquireModelRunLock(SYNC, "ai-score (dashboard)");
  } catch (err) {
    refused = err;
  }
  check("a second run is refused at once, naming the first", refused instanceof LockHeldError && refused.holder === "score (nightly)", String(refused));
  await held.release();
  check("released, it is free again", (await modelRunHolder(SYNC)) === null && !existsSync(modelRunLockPath(SYNC)));
}

{
  // A run that died leaves its lock. Past the stale bound nobody holds it.
  await writeFile(modelRunLockPath(SYNC), JSON.stringify({ holder: "score (crashed)", host: "pi", pid: 1, startedAt: "2026-10-01T00:00:00.000Z" }));
  const old = new Date(Date.now() - MODEL_RUN_STALE_MS - 60_000);
  await utimes(modelRunLockPath(SYNC), old, old);
  check("a lock older than the stale bound holds nothing", (await modelRunHolder(SYNC)) === null);
  const taken = await acquireModelRunLock(SYNC, "score (next)", () => undefined);
  check("and the next run takes it over", (await modelRunHolder(SYNC))?.holder === "score (next)");
  await taken.release();
}

// --- both scripts take it ----------------------------------------------------
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });
await writeFile(
  join(ROOT, "profiles", "tester", "search.json"),
  JSON.stringify({ name: "Tester", label: "tester", prefilter: { discipline: "testing", titleAllowlist: "\\b(test)\\b" } }),
);
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# USER.md\n\n## Operator Profile\n\n- Name: Tester\n");

const env: NodeJS.ProcessEnv = { ...process.env, SEEKER_ROOT: ROOT, OPENAI_API_KEY: "", SEEKER_FALLBACK_AI_URL: "" };
function run(script: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync("npx", ["tsx", join("src", script), "--profile", "tester", ...args], {
    cwd: PIPELINE,
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

{
  const held = await acquireModelRunLock(SYNC, "ai-score --letters-only (apply cycle)");
  for (const [script, args] of [
    ["score.ts", ["--deterministic"]],
    ["ai-score.ts", []],
    ["ai-score.ts", ["--letters-only"]],
  ] as const) {
    const r = run(script, [...args]);
    const label = `${script} ${args.join(" ")}`.trim();
    check(`${label} refuses with exit 4 while another run holds the lock`, r.status === 4, `exit ${String(r.status)}: ${r.out.slice(-300)}`);
    check(`${label} names the run that holds it`, r.out.includes("ai-score --letters-only (apply cycle)"), r.out.slice(-300));
  }
  check("a refused run leaves the holder's lock in place", (await modelRunHolder(SYNC))?.holder === "ai-score --letters-only (apply cycle)");
  await held.release();
}

{
  const r = run("score.ts", ["--deterministic"]);
  check("with nobody holding it, score.ts runs", r.status !== 4, `exit ${String(r.status)}: ${r.out.slice(-300)}`);
  check("and leaves no lock behind", !existsSync(modelRunLockPath(SYNC)));
}

await rm(ROOT, { recursive: true, force: true });

// The workstation pushes sync/ to the Pi. A lock copied across would hold the
// Pi's runs off on behalf of a process that is not there.
{
  const { readFileSync } = await import("node:fs");
  const sync = readFileSync(join(PIPELINE, "..", "scripts", "sync-pi.mjs"), "utf8");
  const never = /const NEVER_SYNC = new Set\(\[([\s\S]*?)\]\)/.exec(sync)?.[1] ?? "";
  check("sync-pi never pushes a lock file", [".model-run.lock", ".ledger.lock", ".autopilot.lock"].every((f) => never.includes(`"${f}"`)), never);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
