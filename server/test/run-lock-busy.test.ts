// A held lock is a busy server, never a broken one.
//
// Two routes answered 500 for a lock somebody else was holding:
//   - Score and Tailor checked only the server's own memory, so a run the
//     nightly or the apply cycle had going in the pipeline container was
//     invisible, and the button raced it. They now look at the profile's
//     model-run lock (the scripts claim it) and answer 503 with Retry-After,
//     naming who holds it.
//   - "I sent it" waits ten seconds for the ledger lock and then threw
//     LockHeldError, which fell through to 500 "failed_to_record". It is the
//     same 503 ledger_busy that POST /api/submission-ledger already gave.

import { readFileSync } from "node:fs";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LockHeldError } from "../src/file-lock.js";
import { acquireModelRunLock, modelRunLockPath, MODEL_RUN_STALE_MS } from "../src/model-run-lock.js";
import { lockBusy, modelRunBusy } from "../src/busy.js";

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

const SYNC = await mkdtemp(join(tmpdir(), "seeker-run-busy-"));

check("a profile nobody is scoring is not busy", (await modelRunBusy(SYNC)) === null);

{
  const held = await acquireModelRunLock(SYNC, "ai-score --letters-only (command line)");
  const busy = await modelRunBusy(SYNC);
  check("a run another process holds makes the profile busy", busy !== null);
  check("answered 503, not 500 and not a spawn", busy?.status === 503, JSON.stringify(busy));
  check("with Retry-After", (busy?.retryAfter ?? "") !== "", JSON.stringify(busy));
  check("as model_busy, naming who holds it", busy?.body.error === "model_busy" && busy.body.detail.includes("ai-score --letters-only (command line)"), JSON.stringify(busy?.body));
  await held.release();
  check("released, the profile is free again", (await modelRunBusy(SYNC)) === null);
}

{
  await writeFile(modelRunLockPath(SYNC), JSON.stringify({ holder: "score (crashed)", startedAt: "2026-10-01T00:00:00.000Z" }));
  const old = new Date(Date.now() - MODEL_RUN_STALE_MS - 60_000);
  await utimes(modelRunLockPath(SYNC), old, old);
  check("a lock left by a run that died does not hold the button off", (await modelRunBusy(SYNC)) === null);
}

{
  const busy = lockBusy(new LockHeldError("/x/.ledger.lock", "ledger POST pid 1", "2026-10-04T00:00:00.000Z"));
  check("a held ledger lock is 503 ledger_busy", busy?.status === 503 && busy.body.error === "ledger_busy", JSON.stringify(busy));
  check("with Retry-After", (busy?.retryAfter ?? "") !== "");
  check("any other error is not a lock and is left to the route", lockBusy(new Error("disk full")) === null);
}

// The routes use them. Read as text: index.ts starts a server on import.
const HERE = dirname(fileURLToPath(import.meta.url));
const index = readFileSync(join(HERE, "..", "src", "index.ts"), "utf8");
const route = (path: string): string => {
  const start = index.indexOf(`app.post("${path}"`);
  if (start === -1) return "";
  const next = index.indexOf("\napp.", start + 10);
  return index.slice(start, next === -1 ? undefined : next);
};
for (const path of ["/api/run/sequence/:name", "/api/run/:step"]) {
  const body = route(path);
  check(`${path} looks at the model-run lock before it spawns anything`, /modelRunBusy\(dirs\.syncRoot\)/.test(body) && body.indexOf("modelRunBusy") < body.indexOf("stepRuns.set("), body.slice(0, 120));
}
// Make my application spends the model for minutes, so it takes the same
// look at the lock, and before anything is spawned or taken from outside.
{
  const button = route("/api/jobs/:id/application");
  check(
    "/api/jobs/:id/application looks at the model-run lock before it starts the run",
    /modelRunBusy\(dirs\.syncRoot\)/.test(button) && button.indexOf("modelRunBusy") < button.indexOf("startApplicationRun("),
    button.slice(0, 120),
  );
  check("and answers it with the lock's own status and Retry-After", /res\.setHeader\("Retry-After", held\.retryAfter\)/.test(button) && /res\.status\(held\.status\)/.test(button));

  const fromAd = route("/api/applications/from-ad");
  check(
    "/api/applications/from-ad looks at the model-run lock before it ingests anything",
    /modelRunBusy\(dirs\.syncRoot\)/.test(fromAd) && fromAd.indexOf("modelRunBusy") < fromAd.indexOf("ingestAd("),
    fromAd.slice(0, 120),
  );
  check("and at this server's own runs, before it ingests anything", fromAd.indexOf("usesModel(r.step)") !== -1 && fromAd.indexOf("usesModel(r.step)") < fromAd.indexOf("ingestAd("));
  check("and again after the ad is taken, before the run starts", fromAd.indexOf("modelRunBusy", fromAd.indexOf("ingestAd(")) > fromAd.indexOf("ingestAd(") && fromAd.indexOf("modelRunBusy", fromAd.indexOf("ingestAd(")) < fromAd.indexOf("startApplicationRun("));
}
check("\"I sent it\" answers a held ledger lock with lockBusy", /lockBusy\(err\)/.test(route("/api/handovers/:id/sent")));
check("and so does the ledger POST it shares the lock with", /lockBusy\(err\)/.test(route("/api/submission-ledger")));

// A run the server starts says so in the lock it takes.
const runner = readFileSync(join(HERE, "..", "src", "pipeline-run.ts"), "utf8");
check("dashboard runs are marked as such for the lock's holder", /SEEKER_RUN_ORIGIN:\s*"dashboard"/.test(runner));
check(
  "so is the application run",
  /export async function makeApplicationFor[\s\S]*?SEEKER_RUN_ORIGIN:\s*"dashboard"/.test(runner),
);

await rm(SYNC, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
