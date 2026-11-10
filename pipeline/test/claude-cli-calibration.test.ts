// The measurement taken before Haiku scores: `score:ai --compare-score`.
//
// The design (docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
// item 6). What is held here:
//
// - it takes the most recent roles that already carry a model score from the
//   key era, `api-key:gpt-5.5` and `skill` first, then any other key score,
//   and only those in the fields the policy sends, up to the limit; never an
//   estimate, a router score or one the CLI made;
// - it asks each named model and effort for a score through the same scoring
//   request the route uses, word for word, with `--effort` passed;
// - it writes nothing under jobs/, resumes/, cover-letters/, research-notes/
//   or form-answers/; each call is one line of ai-usage.jsonl, step
//   `calibration`, naming the model with its effort;
// - it prints a table per instrument: the mean absolute difference from the
//   recorded score, how many land on the same side of 60, how many cross it
//   each way, the mean tokens in and out, and the wall time;
// - it refuses a profile not on claudeCliProfiles and an instrument it cannot
//   read, asking nothing; it is not left to a Claude Code session on duty,
//   since it writes no score; and it stops cleanly on Claude's usage limit.
//
// Nothing here runs a real CLI: spawn is replaced (helpers/fake-claude.ts).

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude, cliResult, type FakeCall, type FakeReply } from "./helpers/fake-claude.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-claude-calibration-"));
process.env.SEEKER_ROOT = root;
// The Pi after 22 October 2026: no key, no router.
for (const name of ["OPENAI_API_KEY", "SEEKER_OPENAI_MODEL", "SEEKER_WRITER_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "SEEKER_CLAUDE_BIN"]) {
  delete process.env[name];
}

await mkdir(join(root, "config"), { recursive: true });
// Scoring left to the session, which is on duty below: the measurement writes
// no score, so it is not the session's to do and runs anyway.
await writeFile(
  join(root, "config", "seeker.json"),
  JSON.stringify({ modelAccess: "api-key", judgementBy: "claude-code", claudeCliProfiles: ["c"], claudeCli: { score: "sonnet" } }),
  "utf8",
);
await writeFile(join(root, "config", "auto-apply-policy.json"), JSON.stringify({ profiles: { c: { onlyFamilies: ["software", "data"] } } }), "utf8");

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-harbourlinetax",
  "",
  "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
  "- Section: experience",
  "- Started: 1 June 2026 – 5 August 2026",
  "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform where property clients view their reports and track expenses and events; migrated the company's Zapier workflows to self-hosted n8n.",
  "",
  "### block:study-capstone",
  "",
  "- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)",
  "- Section: projects",
  "- Metrics (VERIFIED): Delivered with a five-person COMP3900 team a full-stack scheduling system for ICC Sydney that reached 100% test coverage.",
  "",
].join("\n");

interface Role {
  id: string;
  title: string;
  scoredBy: string;
  score: number;
  /** Days ago it was scored: the most recent are measured first. */
  daysAgo: number;
  /** What each model answers for it, by alias. */
  haiku: number;
  sonnet: number;
  raw?: false;
}

// Recorded scores and what each instrument answers. Haiku: r1 2 under, r2
// crosses 60 upward, r4 crosses it downward, the rest agree. Sonnet agrees.
const ROLES: Role[] = [
  { id: "r1", title: "Graduate Software Engineer", scoredBy: "api-key:gpt-5.5", score: 72, daysAgo: 1, haiku: 70, sonnet: 72 },
  { id: "r2", title: "Junior Software Developer", scoredBy: "api-key:gpt-5.5", score: 55, daysAgo: 2, haiku: 62, sonnet: 55 },
  { id: "r3", title: "Graduate Data Analyst", scoredBy: "skill", score: 40, daysAgo: 3, haiku: 40, sonnet: 40 },
  { id: "r4", title: "Software Engineer", scoredBy: "api-key:gpt-5.5", score: 64, daysAgo: 4, haiku: 58, sonnet: 64 },
  { id: "r5", title: "Graduate Data Engineer", scoredBy: "skill", score: 80, daysAgo: 5, haiku: 80, sonnet: 80 },
  // Key-era, not preferred: measured after every preferred role, however recent.
  { id: "r6", title: "Graduate Software Engineer", scoredBy: "api-key:gpt-4o-mini", score: 66, daysAgo: 0, haiku: 66, sonnet: 66 },
  // Never measured.
  { id: "r7", title: "Graduate Software Engineer", scoredBy: "deterministic-lexical", score: 70, daysAgo: 0, haiku: 0, sonnet: 0 },
  { id: "r8", title: "Graduate Software Engineer", scoredBy: "claude-cli:sonnet", score: 75, daysAgo: 0, haiku: 0, sonnet: 0 },
  { id: "r9", title: "Graduate Software Engineer", scoredBy: "local-router:auto/best-fast", score: 61, daysAgo: 0, haiku: 0, sonnet: 0 },
  { id: "r10", title: "Retail Assistant", scoredBy: "api-key:gpt-5.5", score: 90, daysAgo: 0, haiku: 0, sonnet: 0 },
  { id: "r11", title: "Graduate Software Engineer", scoredBy: "api-key:gpt-5.5", score: 70, daysAgo: 0, haiku: 0, sonnet: 0, raw: false },
];

async function scratchProfile(slug: string, roles: Role[]): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), SOT, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  for (const role of roles) {
    const when = new Date(Date.now() - role.daysAgo * 86_400_000).toISOString();
    const url = `https://www.seek.com.au/job/9100${role.id.slice(1).padStart(4, "0")}`;
    if (role.raw !== false) {
      await writeFile(
        join(sync, "raw", `${role.id}.json`),
        JSON.stringify({ id: role.id, source: "seek", job_title: role.title, company: "Acme", url, body: `Role ${role.id}: build and test services.`, body_hash: role.id, scraped_at: when }),
        "utf8",
      );
    }
    await writeFile(
      join(sync, "jobs", `${role.id}.json`),
      JSON.stringify({
        id: role.id,
        job_title: role.title,
        company: "Acme",
        url,
        date_found: when,
        evaluated_at: when,
        fitness_score: role.score,
        scored_by: role.scoredBy,
        gap_analysis: "Nothing recorded shows Kubernetes.",
        ad_keywords_matched: ["testing"],
        ad_keywords_missing: ["Kubernetes"],
        source_of_truth_blocks: ["block:work-harbourlinetax"],
        talking_points: [],
        resume_path: `${role.id}.pdf`,
        status: "New Match",
      }),
      "utf8",
    );
    if (role.score >= 60) await writeFile(join(sync, "resumes", `${role.id}.txt`), `Test Person\n${role.title}\n`, "utf8");
  }
  return sync;
}

const syncC = await scratchProfile("c", ROLES);
await scratchProfile("p", ROLES.slice(0, 2));
// A Claude Code sitting a minute ago: the session is on duty.
await writeFile(join(syncC, "claude-session.json"), JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString(), event: "start", by: "claude-code:test" }), "utf8");

const { loadProfile } = await import("../src/profile.js");
const { compareScoreRefusal, readOptions, runAiScoring, runLabel } = await import("../src/ai-score.js");
const { useClaudeCliSpawn, resetClaudeCliBreaker } = await import("../src/ai/claude-cli.js");
type UsageLine = import("../src/ai/usage.js").UsageLine;
type AiScoreOptions = import("../src/ai-score.js").AiScoreOptions;

const SCORE = (fitness: number): string =>
  JSON.stringify({
    fitness_score: fitness,
    gap_analysis: "Nothing recorded shows Kubernetes.",
    ad_keywords_matched: ["testing"],
    ad_keywords_missing: ["Kubernetes"],
    source_of_truth_blocks: ["block:work-harbourlinetax", "block:study-capstone"],
    talking_points: [
      { pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform where property clients view their reports." },
      { pain_point: "Tests software", evidence_block_id: "block:study-capstone", pitch: "Reached 100% test coverage on a full-stack scheduling system." },
      { pain_point: "Integrates tools", evidence_block_id: "block:work-harbourlinetax", pitch: "Migrated the company's Zapier workflows to self-hosted n8n." },
    ],
  });

const MODEL_IDS: Record<string, string> = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5" };
function roleOf(call: FakeCall): Role | undefined {
  return ROLES.find((r) => call.stdin.includes(`Role ${r.id}:`));
}
let answer: (call: FakeCall) => FakeReply = (call) => {
  const alias = call.flag("--model") ?? "";
  const role = roleOf(call);
  const fitness = role === undefined ? 50 : alias === "haiku" ? role.haiku : role.sonnet;
  const payload = JSON.parse(cliResult({ result: SCORE(fitness) })) as Record<string, unknown>;
  return { stdout: JSON.stringify({ ...payload, modelUsage: { [MODEL_IDS[alias] ?? alias]: { inputTokens: 1200, outputTokens: 300 } } }) };
};
const normal = answer;
const fake = fakeClaude((call) => answer(call));
useClaudeCliSpawn(fake.spawn);

async function quietly(work: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
  console.error = console.log;
  try {
    await work();
  } finally {
    console.log = log;
    console.error = error;
  }
  return lines.join("\n");
}

/** Every file under the directories the measurement must not touch: name, size, mtime and a digest. */
async function snapshot(sync: string): Promise<string> {
  const out: string[] = [];
  for (const dir of ["jobs", "resumes", "cover-letters", "research-notes", "form-answers"]) {
    let names: string[];
    try {
      names = (await readdir(join(sync, dir))).sort();
    } catch {
      out.push(`${dir}: absent`);
      continue;
    }
    for (const name of names) {
      const path = join(sync, dir, name);
      const info = await stat(path);
      out.push(`${dir}/${name} ${String(info.size)} ${String(info.mtimeMs)} ${createHash("sha256").update(await readFile(path)).digest("hex")}`);
    }
  }
  return out.join("\n");
}

async function usageLines(sync: string): Promise<UsageLine[]> {
  try {
    return (await readFile(join(sync, "ai-usage.jsonl"), "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageLine);
  } catch {
    return [];
  }
}

const compare = (spec: string, limit = 30): AiScoreOptions => ({ ids: [], dryRun: false, rescore: false, compareScore: spec, limit });

/** The block a run prints for one instrument, from its heading line to the blank line after it. */
function block(out: string, instrument: string): string {
  const lines = out.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(instrument) && !l.startsWith("  "));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && l.trim() === "");
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

try {
  console.log("");
  console.log("Reading the flag");
  const opts = readOptions(["--compare-score", "haiku@medium,sonnet@low", "--limit", "30"]);
  check("the instruments are the flag's value", opts.compareScore === "haiku@medium,sonnet@low", JSON.stringify(opts));
  check("and are not read as a role id", opts.ids.length === 0, JSON.stringify(opts.ids));
  check("the limit is read beside it", opts.limit === 30);

  // Fix round 1, I1: the flag in any form is the measurement. A value it
  // cannot find is no instrument, never a fall-through to an ordinary scoring
  // run that lands evaluations.
  const eq = readOptions(["--compare-score=haiku@medium,sonnet@low"]);
  check("the = form is the measurement too", eq.compareScore === "haiku@medium,sonnet@low" && eq.ids.length === 0, JSON.stringify(eq));
  check("the bare flag is the measurement, naming no instrument", readOptions(["--compare-score"]).compareScore === "");
  check("so is the bare flag after a limit", readOptions(["--limit", "30", "--compare-score"]).compareScore === "");
  const beforeFlag = readOptions(["--compare-score", "--dry-run"]);
  check("another flag after it is not its value", beforeFlag.compareScore === "" && beforeFlag.dryRun, JSON.stringify(beforeFlag));
  check("an empty = is no instrument", readOptions(["--compare-score="]).compareScore === "");
  check("no flag is no measurement", readOptions(["--limit", "30"]).compareScore === undefined);
  const bare = compareScoreRefusal(["--limit", "30", "--compare-score"]);
  check("the bare flag is refused before anything runs, naming the problem", bare !== null && /names no instrument/.test(bare) && /Nothing was asked/.test(bare), String(bare));
  check("a readable one is not refused", compareScoreRefusal(["--compare-score", "haiku@medium,sonnet@low"]) === null && compareScoreRefusal(["--compare-score=sonnet"]) === null);
  check("and an ordinary run is not the measurement", compareScoreRefusal(["--limit", "30"]) === null);
  check(
    "the lock is labelled the measurement in every form, and only then",
    runLabel(["--compare-score"]) === "ai-score --compare-score" &&
      runLabel(["--compare-score=haiku@medium"]) === "ai-score --compare-score" &&
      runLabel(["--prepare"]) === "ai-score --prepare" &&
      runLabel([]) === "ai-score",
  );

  console.log("");
  console.log("--profile c --limit 30 --compare-score, with no value: nothing is scored, written or locked");
  {
    const profileC = await loadProfile("c");
    const untouched = await snapshot(syncC);
    const usageAt = (await usageLines(syncC)).length;
    fake.calls.length = 0;
    process.exitCode = undefined;
    const said = await quietly(() => runAiScoring(profileC, readOptions(["--limit", "30", "--compare-score"])));
    check("nothing was asked of Claude", fake.calls.length === 0, `${String(fake.calls.length)} | ${said}`);
    check("nothing was scored or written", (await snapshot(syncC)) === untouched && (await usageLines(syncC)).length === usageAt, said);
    check("the run fails, saying the flag names no instrument", process.exitCode === 1 && /names no instrument/.test(said), `${String(process.exitCode)} | ${said}`);
    process.exitCode = undefined;

    // The script itself, as Danny would type it, with the model-run lock held
    // by another run: a refusal before the lock exits 1 and names the flag; a
    // run that reached the lock would exit 4 naming the holder. The CLI is
    // pointed at nothing, so no real one is ever started.
    const { spawnSync } = await import("node:child_process");
    const lockPath = join(syncC, ".model-run.lock");
    await writeFile(lockPath, JSON.stringify({ holder: "the-other-run", host: "pi", pid: 1, startedAt: new Date().toISOString() }), "utf8");
    const pipelineDir = join(fileURLToPath(import.meta.url), "..", "..");
    for (const argv of [["--limit", "30", "--compare-score"], ["--compare-score="], ["--compare-score", "--dry-run"]]) {
      const run = spawnSync("npx", ["tsx", "src/ai-score.ts", "--profile", "c", ...argv], {
        cwd: pipelineDir,
        env: { ...process.env, SEEKER_ROOT: root, SEEKER_CLAUDE_BIN: join(root, "no-claude-here") },
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      const output = `${run.stdout}${run.stderr}`;
      check(
        `${argv.join(" ")}: refused before the lock, exit 1, naming the problem`,
        run.status === 1 && /names no instrument/.test(output) && !output.includes("the-other-run"),
        `status ${String(run.status)}: ${output.slice(-400)}`,
      );
    }
    check("and still nothing was written", (await snapshot(syncC)) === untouched && (await usageLines(syncC)).length === usageAt);
    await rm(lockPath, { force: true });
  }

  console.log("");
  console.log("Two instruments over the chosen roles");
  const profile = await loadProfile("c");
  const before = await snapshot(syncC);
  const usageBefore = (await usageLines(syncC)).length;
  process.exitCode = undefined;
  const out = await quietly(() => runAiScoring(profile, compare("haiku@medium,sonnet@low")));
  const asked = (alias: string): FakeCall[] => fake.calls.filter((c) => c.flag("--model") === alias);

  check("the session on duty does not stop it: it writes no score", !/^skipped:/m.test(out) && fake.calls.length > 0, out);
  const measured = [...new Set(fake.calls.map((c) => roleOf(c)?.id ?? "?"))];
  check(
    "it measured the key era's roles in the chosen fields, gpt-5.5 and skill first, then the rest of the key, most recent first",
    measured.join() === "r1,r2,r3,r4,r5,r6",
    `${measured.join()} | ${out}`,
  );
  check("each was asked of each instrument once", asked("haiku").length === 6 && asked("sonnet").length === 6, String(fake.calls.length));
  check("Haiku at medium effort", asked("haiku").every((c) => c.flag("--effort") === "medium"));
  check("Sonnet at low", asked("sonnet").every((c) => c.flag("--effort") === "low"));
  check("on the JSON shape, with no tools", fake.calls.every((c) => c.flag("--tools") === "" && c.flag("--output-format") === "json"));
  check("never an estimate, a router score, a CLI score, a role outside the fields, or one with no ad", !measured.some((id) => ["r7", "r8", "r9", "r10", "r11"].includes(id)), measured.join());

  check("it wrote nothing under jobs/, resumes/, cover-letters/, research-notes/ or form-answers/", (await snapshot(syncC)) === before, out);
  const lines = (await usageLines(syncC)).slice(usageBefore);
  check("each call is one usage line", lines.length === fake.calls.length, `${String(lines.length)} lines, ${String(fake.calls.length)} calls`);
  check("filed under calibration", lines.every((l) => l.step === "calibration"), JSON.stringify(lines.map((l) => l.step)));
  check("on the CLI at no cost", lines.every((l) => l.route === "claude-cli" && l.cost_usd === 0));
  check(
    "naming the model that answered and the effort",
    lines.filter((l) => l.model === "claude-haiku-5-5@medium").length === 6 && lines.filter((l) => l.model === "claude-sonnet-5-5@low").length === 6,
    JSON.stringify(lines.map((l) => l.model)),
  );

  const haiku = block(out, "claude-cli:claude-haiku-5-5@medium");
  const sonnet = block(out, "claude-cli:claude-sonnet-5-5@low");
  check("a table for each instrument, named as the record names it", haiku !== "" && sonnet !== "", out);
  check("how many answered", /answered\s+6 of 6/.test(haiku) && /answered\s+6 of 6/.test(sonnet), `${haiku}\n${sonnet}`);
  check("the mean absolute difference from the recorded score", /mean \|difference\|\s+2\.5 points/.test(haiku) && /mean \|difference\|\s+0\.0 points/.test(sonnet), `${haiku}\n${sonnet}`);
  check("how many land on the same side of 60", /same side of 60\s+4 of 6/.test(haiku) && /same side of 60\s+6 of 6/.test(sonnet), `${haiku}\n${sonnet}`);
  check("how many cross it upward, and downward", /crossed 60 upward\s+1/.test(haiku) && /crossed 60 downward\s+1/.test(haiku) && /crossed 60 upward\s+0/.test(sonnet), haiku);
  check("the mean tokens in and out", /mean tokens\s+1,210 in, 300 out/.test(haiku), haiku);
  check("and the wall time", /wall time\s+\S+.*a call/.test(haiku), haiku);
  check("each role's scores side by side", /r2\s.*55.*62.*55/.test(out), out);
  check("the run did not fail", process.exitCode !== 1, `${String(process.exitCode)} | ${out}`);
  // Fix round 1, M2 and M3: the figures are over the roles every instrument
  // answered, and the instruments are compared with each other as well.
  check("each table is over the roles every instrument answered", /compared over\s+6 role/.test(haiku) && /compared over\s+6 role/.test(sonnet), `${haiku}\n${sonnet}`);
  check("no role was left out", !/left out/.test(out), out);
  check("the instruments are compared with each other, over those roles", /between the instruments, over the 6 role\(s\) every instrument answered/.test(out), out);
  check(
    "each pair: the mean difference between them, and how often both land on the same side of 60",
    /haiku@medium and sonnet@low\s+mean \|difference\| 2\.5 points, same side of 60 for 4 of 6/.test(out),
    out,
  );

  console.log("");
  console.log("The same scoring request the route uses");
  // The route's own request for r1, word for word: the system prompt and the
  // user's part are the measurement's. It lands a score, so it runs last on r1.
  const calibrationCall = asked("sonnet").find((c) => roleOf(c)?.id === "r1");
  const { CONFIG } = await import("../src/config.js");
  CONFIG.judgementBy = "api-key";
  fake.calls.length = 0;
  resetClaudeCliBreaker();
  await quietly(() => runAiScoring(profile, { ids: ["r1"], dryRun: true, rescore: true }));
  CONFIG.judgementBy = "claude-code";
  const routeCall = fake.calls.find((c) => roleOf(c)?.id === "r1");
  check("the route asked for r1", routeCall !== undefined, String(fake.calls.length));
  check("the same system prompt", routeCall?.flag("--system-prompt") === calibrationCall?.flag("--system-prompt"));
  check("the same request", routeCall !== undefined && routeCall.stdin === calibrationCall?.stdin, `${routeCall?.stdin.length ?? 0} vs ${calibrationCall?.stdin.length ?? 0}`);

  console.log("");
  console.log("The limit, and what it refuses");
  fake.calls.length = 0;
  resetClaudeCliBreaker();
  const three = await quietly(() => runAiScoring(profile, compare("haiku@medium", 3)));
  check("--limit 3: the three most recent preferred roles", [...new Set(fake.calls.map((c) => roleOf(c)?.id))].join() === "r1,r2,r3", `${fake.calls.map((c) => roleOf(c)?.id).join()} | ${three}`);
  check("one instrument named alone is measured alone", fake.calls.every((c) => c.flag("--model") === "haiku" && c.flag("--effort") === "medium"));

  fake.calls.length = 0;
  const plain = await quietly(() => runAiScoring(profile, compare("sonnet", 1)));
  check("an instrument with no effort passes none", fake.calls.length === 1 && !fake.calls[0]?.has("--effort"), plain);

  for (const bad of ["haiku@turbo", "gpt-5.5@low", "", "haiku@medium,,sonnet", "Haiku@medium"]) {
    fake.calls.length = 0;
    process.exitCode = undefined;
    const refused = await quietly(() => runAiScoring(profile, compare(bad)));
    check(`"${bad}" is refused, naming what it could not read, and nothing is asked`, fake.calls.length === 0 && process.exitCode === 1 && /compare-score/.test(refused), refused);
  }

  fake.calls.length = 0;
  process.exitCode = undefined;
  const other = await loadProfile("p");
  const notListed = await quietly(() => runAiScoring(other, compare("haiku@medium,sonnet@low")));
  check("a profile not on claudeCliProfiles is refused, and nothing is asked", fake.calls.length === 0 && process.exitCode === 1 && /claudeCliProfiles/.test(notListed), notListed);
  process.exitCode = undefined;

  console.log("");
  console.log("Claude's usage limit stops it cleanly");
  fake.calls.length = 0;
  resetClaudeCliBreaker();
  let n = 0;
  answer = (call) => {
    n += 1;
    return n === 4 ? { stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", is_error: true }), code: 1 } : normal(call);
  };
  const beforeLimit = await snapshot(syncC);
  const limited = await quietly(() => runAiScoring(profile, compare("haiku@medium,sonnet@low")));
  check("nothing is asked after the limit", fake.calls.length === 4, `${String(fake.calls.length)} | ${limited}`);
  check("one line says so", limited.split(/\r?\n/).filter((l) => /usage limit/i.test(l)).length >= 1, limited);
  check("it is not a fault: the run finishes", process.exitCode !== 1, `${String(process.exitCode)} | ${limited}`);
  check("what was measured is still reported", /answered\s+2 of 6/.test(block(limited, "claude-cli:claude-haiku-5-5@medium")), limited);
  check("but compared only over the role both answered", /compared over\s+1 role/.test(block(limited, "claude-cli:claude-haiku-5-5@medium")), limited);
  check("the half-measured role is named as left out, and why", /left out: r2 \(no score from sonnet@low\)/.test(limited), limited);
  check("and the stop line counts it apart", /r2 was measured by only some instruments, and 4 role\(s\) were not measured/.test(limited), limited);
  check("and still nothing was written", (await snapshot(syncC)) === beforeLimit);
  answer = normal;

  console.log("");
  console.log("A role one instrument gave no score for is left out of every comparison");
  fake.calls.length = 0;
  resetClaudeCliBreaker();
  process.exitCode = undefined;
  answer = (call) =>
    call.flag("--model") === "sonnet" && roleOf(call)?.id === "r3" ? { stdout: cliResult({ result: "I cannot score this one." }) } : normal(call);
  const gap = await quietly(() => runAiScoring(profile, compare("haiku@medium,sonnet@low", 3)));
  answer = normal;
  const gapHaiku = block(gap, "claude-cli:claude-haiku-5-5@medium");
  check("every role was asked of both", fake.calls.length === 6, `${String(fake.calls.length)} | ${gap}`);
  check("Haiku answered all three, and is compared over the two both answered", /answered\s+3 of 3/.test(gapHaiku) && /compared over\s+2 role/.test(gapHaiku), gapHaiku);
  check("so its difference is over r1 and r2 alone", /mean \|difference\|\s+4\.5 points/.test(gapHaiku), gapHaiku);
  check("the role is named as left out, and why", /left out: r3 \(no score from sonnet@low\)/.test(gap), gap);
  check("the pair is compared over the same two", /between the instruments, over the 2 role\(s\)/.test(gap) && /same side of 60 for 1 of 2/.test(gap), gap);

  // --recorded-at-least (27 October 2026): the first measurement took 30 roles
  // all under 60, so it could not tell whether an instrument scores strong roles
  // lower. Only the roles the key era put at or above the figure are measured.
  console.log("");
  console.log("--recorded-at-least 60: only the strong roles");
  const opts60 = readOptions(["--compare-score", "sonnet@low", "--recorded-at-least", "60"]);
  check("it is read as a number beside the measurement, and not as a role id", opts60.recordedAtLeast === 60 && opts60.ids.length === 0, JSON.stringify(opts60));
  check("a value outside 1 to 100 is no filter", readOptions(["--compare-score", "sonnet@low", "--recorded-at-least", "500"]).recordedAtLeast === undefined);
  check("and without it there is none", readOptions(["--compare-score", "sonnet@low"]).recordedAtLeast === undefined);
  const callsBefore = fake.calls.length;
  process.exitCode = undefined;
  const high = await quietly(async () => runAiScoring(await loadProfile("c"), { ...compare("sonnet@low"), recordedAtLeast: 60 }));
  const highIds = [...new Set(fake.calls.slice(callsBefore).map((c) => roleOf(c)?.id ?? "?"))];
  check("only roles recorded at 60 or more are measured, in the same order", highIds.join() === "r1,r4,r5,r6", `${highIds.join()} | ${high}`);
  check("and the run says so", /only roles the key-era model put at 60 or more/.test(high), high);
} finally {
  useClaudeCliSpawn(null);
}

process.exitCode = undefined;
await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
