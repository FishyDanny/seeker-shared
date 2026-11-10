// Every step of a nightly run leaves a line, and the report is built from them.
//
// The run report took its counts as arguments and neither caller passed any, so
// every report said 0/0/0/0 and the Today tab showed those zeros as fact. A
// step that produced nothing reported OK: one profile's scoring landed nothing on
// 23 September 2026 and the log said OK; email-scan said "skipped: no mailbox"
// and the log said OK.
//
// `recordStep` snapshots the sync directory after each step, so "what this
// step added" is measured on disk rather than parsed out of its output. The
// rules asserted here, each with its presence half:
//
//   - a step that exits non-zero is `fail`;
//   - a step told to expect jobs, with work pending, that produced none, is
//     `fail` with a reason saying so -- and the same step producing one is `ok`;
//   - a step whose output says it skipped is `skipped`, never `ok`;
//   - counts a run did not measure are null, never 0.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-run-steps-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
for (const d of ["raw", "jobs", "cover-letters", "resumes", "apply-runs"]) await mkdir(join(SYNC, d), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });

const { recordStep, readSteps, deriveCounts, stepsPath } = await import("../src/run-steps.js");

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

const RUN_STARTED = "2026-09-24T10:00:00Z";
async function addRaw(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) await writeFile(join(SYNC, "raw", `ad-${Date.now()}-${i}.json`), "{}");
}

// --------------------------------------------------------------------------
// A scrape that found ads
// --------------------------------------------------------------------------
{
  // The baseline line a run writes before its first step, so the first step's
  // "produced" is measured against the directory as it was, not against itself.
  const base = await recordStep(SYNC, { name: "run", status: 0, started_at: RUN_STARTED });
  check("the baseline produces nothing", base.produced.raw === 0 && base.state === "ok");
  await addRaw(5);
  const rec = await recordStep(SYNC, { name: "scrape:seek", status: 0, started_at: RUN_STARTED });
  check("a clean step is ok", rec.state === "ok", rec.state);
  check("and its produced.raw is what it added", rec.produced.raw === 5, `${rec.produced.raw}`);
}

// --------------------------------------------------------------------------
// A scoring step with work to do that landed nothing
// --------------------------------------------------------------------------
{
  // Three ads in the queue, none scored.
  await writeFile(join(SYNC, "queue.json"), JSON.stringify({ pass: [{ id: "a1" }, { id: "a2" }, { id: "a3" }], reject: [] }));
  const nothing = await recordStep(SYNC, { name: "score", status: 0, started_at: RUN_STARTED, expect: "jobs" });
  check("a scoring step that landed nothing with work pending is fail", nothing.state === "fail", nothing.state);
  check("and the reason says how many were pending", /3 to do/.test(nothing.reason ?? "") && /landed 0/.test(nothing.reason ?? ""), nothing.reason ?? "");

  await writeFile(join(SYNC, "jobs", "a1.json"), JSON.stringify({ id: "a1", fitness_score: 50 }));
  const one = await recordStep(SYNC, { name: "score", status: 0, started_at: RUN_STARTED, expect: "jobs" });
  check("the same step that landed one is ok", one.state === "ok", `${one.state}: ${one.reason ?? ""}`);
  check("and produced.jobs is 1", one.produced.jobs === 1, `${one.produced.jobs}`);
}

// --------------------------------------------------------------------------
// A paste waiting for a model score is not work the scoring step left undone
// --------------------------------------------------------------------------
{
  // Final review A-N7 (22 October 2026): a role a person pasted, whose only
  // score is an estimate, stays on the work list "until a model scores it".
  // On a host whose step cannot reach a model (no key, no router, or a
  // sitting of the person's Claude doing the judging) the deterministic score
  // step wrote the estimate and has nothing more to do, so counting the paste
  // as pending made a quiet night read FAIL.
  const PASTE = join(ROOT, "sync", "paste");
  for (const d of ["raw", "jobs", "cover-letters", "resumes"]) await mkdir(join(PASTE, d), { recursive: true });
  await writeFile(join(PASTE, "queue.json"), JSON.stringify({ pass: [], reject: [] }));
  await writeFile(join(PASTE, "raw", "his-paste.json"), JSON.stringify({ id: "his-paste", source: "pasted", scraped_at: new Date().toISOString() }));
  await writeFile(join(PASTE, "jobs", "his-paste.json"), JSON.stringify({ id: "his-paste", fitness_score: 64, scored_by: "deterministic-lexical" }));
  const STARTED = "2026-10-22T10:00:00Z";
  const saved = { key: process.env.OPENAI_API_KEY, url: process.env.SEEKER_FALLBACK_AI_URL };
  delete process.env.OPENAI_API_KEY;
  delete process.env.SEEKER_FALLBACK_AI_URL;
  try {
    const quiet = await recordStep(PASTE, { name: "score", status: 0, started_at: STARTED, expect: "jobs" });
    check("with no model to reach, a paste awaiting one is not work left undone", quiet.state === "ok", `${quiet.state}: ${quiet.reason ?? ""}`);

    await writeFile(join(PASTE, "queue.json"), JSON.stringify({ pass: [{ id: "queued-one" }], reject: [] }));
    const real = await recordStep(PASTE, { name: "score", status: 0, started_at: STARTED, expect: "jobs" });
    check("but a queued ad nothing scored still is", real.state === "fail" && /1 to do/.test(real.reason ?? ""), `${real.state}: ${real.reason ?? ""}`);

    await writeFile(join(PASTE, "queue.json"), JSON.stringify({ pass: [], reject: [] }));
    process.env.OPENAI_API_KEY = "sk-test-not-a-key";
    const withKey = await recordStep(PASTE, { name: "score", status: 0, started_at: STARTED, expect: "jobs" });
    check("with a key, the same estimate is work the step should have done", withKey.state === "fail" && /1 to do/.test(withKey.reason ?? ""), `${withKey.state}: ${withKey.reason ?? ""}`);

    // Danny's Claude subscription through the CLI scores for the profiles
    // config/seeker.json lists, with no key and no router (review M10, 23
    // October 2026). For a listed profile the step reaches a model, so the
    // paste is still work it should have done; for any other it is not.
    delete process.env.OPENAI_API_KEY;
    const { CONFIG } = await import("../src/config.js");
    const before = { profiles: CONFIG.claudeCliProfiles, models: CONFIG.claudeCli };
    try {
      CONFIG.claudeCliProfiles = ["paste"];
      CONFIG.claudeCli = { score: { model: "sonnet", effort: null } };
      const onCli = await recordStep(PASTE, { name: "score", status: 0, started_at: STARTED, expect: "jobs" });
      check("with the Claude CLI scoring for this profile, the estimate is work the step should have done", onCli.state === "fail" && /1 to do/.test(onCli.reason ?? ""), `${onCli.state}: ${onCli.reason ?? ""}`);
      CONFIG.claudeCliProfiles = ["someone-else"];
      const notListed = await recordStep(PASTE, { name: "score", status: 0, started_at: STARTED, expect: "jobs" });
      check("but not for a profile the CLI is not listed for", notListed.state === "ok", `${notListed.state}: ${notListed.reason ?? ""}`);
    } finally {
      CONFIG.claudeCliProfiles = before.profiles;
      CONFIG.claudeCli = before.models;
    }
  } finally {
    if (saved.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved.key;
    if (saved.url !== undefined) process.env.SEEKER_FALLBACK_AI_URL = saved.url;
  }
}

// --------------------------------------------------------------------------
// A non-zero exit, and a skip
// --------------------------------------------------------------------------
{
  const logFile = join(ROOT, "step.log");
  await writeFile(logFile, "[email-scan] skipped: no mailbox is configured for \"tester\". Set HIMALAYA_ACCOUNT_TESTER.\n");
  const skipped = await recordStep(SYNC, { name: "email-scan", status: 0, started_at: RUN_STARTED, log: logFile });
  check("a step whose output says it skipped is skipped", skipped.state === "skipped", skipped.state);
  check("and the reason is the step's own sentence", /no mailbox/.test(skipped.reason ?? ""), skipped.reason ?? "");

  await writeFile(logFile, "Error: browserType.launch: Host system is missing dependencies\n    at Object.launch (file:///app/x.js:1:1)\n");
  const crashed = await recordStep(SYNC, { name: "scrape:jora", status: 1, started_at: RUN_STARTED, log: logFile });
  check("a non-zero exit is fail", crashed.state === "fail");
  check("and carries the first readable line, not the stack", /missing dependencies/.test(crashed.reason ?? "") && !/at Object/.test(crashed.reason ?? ""), crashed.reason ?? "");
}

// --------------------------------------------------------------------------
// The file, and the counts derived from it
// --------------------------------------------------------------------------
{
  const steps = await readSteps(SYNC, RUN_STARTED);
  check("every step of the run is on file", steps.filter((s) => s.name !== "run").length === 5, `${steps.length} at ${stepsPath(SYNC)}`);
  const counts = deriveCounts(steps, null);
  check("scraped is the sum of what the scrapes added", counts.scraped === 5, `${counts.scraped}`);
  check("scored is what scoring added", counts.scored === 1, `${counts.scored}`);
  check("queued is read from the queue", counts.queued === 3, `${counts.queued}`);
  check("sent is null when no autopilot ran, never 0", counts.sent === null, `${counts.sent}`);
  check("sent is the autopilot's number when it ran", deriveCounts(steps, 2).sent === 2);
}
{
  const none = deriveCounts([], null);
  check("with no steps at all every count is null", none.scraped === null && none.queued === null && none.scored === null && none.sent === null);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
