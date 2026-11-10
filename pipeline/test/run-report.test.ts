// The run report is derived from the step lines, not from arguments nobody passed.
//
// Driven through the CLI, the way the nightly drives it, against a scratch
// root. Asserted: the counts come from run-steps.jsonl; a count no step
// measured is null; `sent` is read from the autopilot's own report for this
// run; the failed step is named; and the file keeps a history rather than only
// the latest entry, so a night that failed does not vanish behind the next one.

import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-run-report-"));
const SYNC = join(ROOT, "sync", "tester");
for (const d of ["raw", "jobs", "apply-runs"]) await mkdir(join(SYNC, d), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# USER.md\n\n## Operator Profile\n\n- Name: Tester\n");
await writeFile(join(ROOT, "profiles", "tester", "search.json"), JSON.stringify({ name: "Tester", label: "tester", prefilter: { discipline: "testing", titleAllowlist: "test" } }));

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

const shell = process.platform === "win32";
function cli(args: string[]): { status: number | null; out: string } {
  // With `shell` on Windows, node concatenates arguments without quoting, so
  // an argument with spaces has to carry its own quotes here. The nightly
  // scripts do not go through a shell for this call.
  const quoted = shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args;
  const run = spawnSync("npx", ["tsx", "src/run-report.ts", "--profile", "tester", ...quoted], {
    env: { ...process.env, SEEKER_ROOT: ROOT, SEEKER_HOST: "testhost" },
    encoding: "utf8",
    shell,
  });
  return { status: run.status, out: run.stdout + run.stderr };
}

const STARTED = "2026-09-24T10:00:00Z";
const line = (name: string, state: string, produced: Partial<Record<string, number>>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    name,
    run_started_at: STARTED,
    finished_at: "2026-09-24T10:30:00Z",
    status: state === "fail" ? 1 : 0,
    state,
    snapshot: { raw: 100, jobs: 50, letters: 5, resumes: 50, queued: 40 },
    produced: { raw: 0, jobs: 0, letters: 0, resumes: 0, ...produced },
    ...extra,
  });

await writeFile(
  join(SYNC, "run-steps.jsonl"),
  [
    line("run", "ok", {}),
    line("scrape:seek", "ok", { raw: 12 }),
    line("scrape:jora", "fail", { raw: 0 }, { reason: "Host system is missing dependencies" }),
    line("prefilter", "ok", {}),
    line("score", "ok", { jobs: 7 }),
  ].join("\n") + "\n",
);
await writeFile(
  join(SYNC, "apply-runs", "autopilot-2026-09-24-11-00.json"),
  JSON.stringify({ slug: "tester", started_at: "2026-09-24T11:00:00Z", finished_at: "2026-09-24T11:05:00Z", submitted: 2, considered: 4 }),
);

{
  const run = cli(["--started", STARTED, "--status", "0"]);
  check("the report is written", run.status === 0, run.out.slice(-300));
  const file = JSON.parse(await readFile(join(ROOT, "sync", "run-status.json"), "utf8")) as {
    runs: Record<string, { counts: Record<string, number | null>; failed_step?: string; steps?: unknown[] }>;
    history?: Record<string, unknown[]>;
  };
  const report = file.runs["testhost/tester"];
  check("scraped is what the scrapes added", report?.counts.scraped === 12, JSON.stringify(report?.counts));
  check("queued is read from the last snapshot", report?.counts.queued === 40);
  check("scored is what scoring added", report?.counts.scored === 7);
  check("sent is the autopilot's number for this run", report?.counts.sent === 2, `${report?.counts.sent}`);
  check("the failed step is named", report?.failed_step === "scrape:jora", `${report?.failed_step}`);
  check("the steps travel with the report", Array.isArray(report?.steps) && report.steps.length === 5);
  check("a history is kept beside the latest", Array.isArray(file.history?.["testhost/tester"]) && file.history["testhost/tester"].length === 1);
}

// A run with no step lines: nothing measured, and it says so rather than 0.
{
  const run = cli(["--started", "2026-09-25T10:00:00Z", "--status", "2", "--aborted", "no SEEK session"]);
  check("an aborted run with no steps still writes", run.status === 0, run.out.slice(-200));
  const file = JSON.parse(await readFile(join(ROOT, "sync", "run-status.json"), "utf8")) as {
    runs: Record<string, { counts: Record<string, number | null>; aborted?: string }>;
    history?: Record<string, unknown[]>;
  };
  const report = file.runs["testhost/tester"];
  check("its counts are null, not 0", report?.counts.scraped === null && report?.counts.scored === null && report?.counts.sent === null, JSON.stringify(report?.counts));
  check("the abort reason is carried", report?.aborted === "no SEEK session");
  check("the history now holds both runs", file.history?.["testhost/tester"]?.length === 2, `${file.history?.["testhost/tester"]?.length}`);
}

// --- a labelled run sits beside the nightly, not over it ---------------------
//
// The apply cycle records itself with --label "apply cycle". It must not
// replace the morning's report: the strip reads the newest for what happened
// last and the nightly's for the counts, and the staleness check must still
// see the nightly's own date.
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-19-10.json"),
    JSON.stringify({ slug: "tester", started_at: "2026-09-24T19:10:00Z", submitted: 0, considered: 4, outcomes: [] }),
  );
  const run = cli(["--started", "2026-09-24T19:05:00Z", "--status", "0", "--label", "apply cycle"]);
  check("a labelled run is written", run.status === 0, run.out.slice(-200));
  const file = JSON.parse(await readFile(join(ROOT, "sync", "run-status.json"), "utf8")) as {
    runs: Record<string, { label?: string; counts: Record<string, number | null>; aborted?: string }>;
    history?: Record<string, unknown[]>;
  };
  check("under its own key", file.runs["testhost/tester/apply-cycle"] !== undefined, Object.keys(file.runs).join(","));
  check("carrying the label", file.runs["testhost/tester/apply-cycle"]?.label === "apply cycle");
  check("with sent read from the cycle's own autopilot report", file.runs["testhost/tester/apply-cycle"]?.counts.sent === 0, JSON.stringify(file.runs["testhost/tester/apply-cycle"]?.counts));
  check("and the nightly's report is still there, untouched", file.runs["testhost/tester"]?.aborted === "no SEEK session");
  check("with its own history", file.history?.["testhost/tester/apply-cycle"]?.length === 1 && file.history?.["testhost/tester"]?.length === 2);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
