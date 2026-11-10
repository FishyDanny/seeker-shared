// A model and an effort for each step of the Claude CLI route, and the
// instrument that names both.
//
// The design (docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
// items 2 and 3). What is held here:
//
// - `claudeCli` takes, for each step, an alias string as before or an object
//   `{ model, effort }`; the Pi's file of 23 October 2026 (an alias per step)
//   reads exactly as it did, with no effort;
// - the steps are score, research, write, rewrite, answer and review. A
//   rewrite or an answer with no setting of its own takes write's; any other
//   step with none keeps the route it had;
// - an effort outside the five levels is no effort, and nothing passes
//   `--effort`; a model outside the three aliases is still no model;
// - the call passes `--effort <level>` when one is set, and only then;
// - with an effort set, the instrument reads `claude-cli:<model>@<effort>` in
//   the answer, in `instrumentName` and in the usage record, and the alias
//   stands in for the model when the CLI names none;
// - every reader that matches the claude-cli family accepts the suffix: the
//   autopilot's `requireScoredBy`, `isEstimate`, the review's check of a model
//   reviewer, and the daily ceiling's price for the route.
//
// Nothing here runs a real CLI: spawn is replaced (helpers/fake-claude.ts).

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClaude, cliResult, type FakeCall, type FakeReply } from "./helpers/fake-claude.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-claude-effort-"));
process.env.SEEKER_ROOT = root;
for (const name of ["OPENAI_API_KEY", "SEEKER_FALLBACK_AI_URL", "SEEKER_CLAUDE_BIN", "SEEKER_LEDGER_SYNC"]) delete process.env[name];

// The arrangement the design proposes for the Pi, in the file's new shape,
// with one step still written the old way.
await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "seeker.json"),
  JSON.stringify({
    claudeCliProfiles: ["e"],
    claudeCli: {
      score: { model: "haiku", effort: "medium" },
      research: "sonnet",
      write: { model: "sonnet", effort: "medium" },
      answer: { model: "haiku", effort: "low" },
      review: { model: "sonnet", effort: "high" },
    },
  }),
  "utf8",
);

const { CONFIG, coerceClaudeCli } = await import("../src/config.js");
const { claudeCliRoute } = await import("../src/model-route.js");
const { claudeCliArgs, useClaudeCliSpawn, resetClaudeCliBreaker } = await import("../src/ai/claude-cli.js");
const { askJson, instrumentName } = await import("../src/ai/client.js");
const { setUsageContext } = await import("../src/ai/usage.js");
const { lineCostUsd } = await import("../src/spend.js");
const { BUILT_IN_PRICES } = await import("../src/ai/prices.js");
const { isEstimate } = await import("../src/scoring/instrument.js");
const { isReviewerInstrument } = await import("../src/apply/document-review.js");
const { coerceProfile } = await import("../src/apply/policy.js");
const { readCandidates } = await import("../src/apply/autopilot.js");
type ModelRoute = import("../src/model-route.js").ModelRoute;
type UsageLine = import("../src/ai/usage.js").UsageLine;
type Profile = import("../src/profile.js").Profile;

/** The CLI's JSON, naming the model that answered in modelUsage. */
function answeredBy(model: string | null, result: string): string {
  const payload = JSON.parse(cliResult({ result })) as Record<string, unknown>;
  return JSON.stringify(model === null ? payload : { ...payload, modelUsage: { [model]: { inputTokens: 1200, outputTokens: 300 } } });
}

let reply: (call: FakeCall) => FakeReply = () => ({ stdout: answeredBy("claude-haiku-5-5", '{"fitness_score": 64}') });
const fake = fakeClaude((call) => reply(call));
useClaudeCliSpawn(fake.spawn);
setUsageContext({ profile: "e", step: "score" });

async function usageLines(): Promise<UsageLine[]> {
  try {
    return (await readFile(join(root, "sync", "e", "ai-usage.jsonl"), "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageLine);
  } catch {
    return [];
  }
}

try {
  console.log("");
  console.log("Reading the settings");
  const pi = coerceClaudeCli({ score: "sonnet", research: "sonnet", write: "opus", review: "opus" });
  check(
    "the Pi's file, an alias per step, reads as it did: four steps, each with its model and no effort",
    Object.keys(pi).length === 4 &&
      pi.score?.model === "sonnet" && pi.research?.model === "sonnet" && pi.write?.model === "opus" && pi.review?.model === "opus" &&
      Object.values(pi).every((s) => s?.effort === null),
    JSON.stringify(pi),
  );
  const shaped = coerceClaudeCli({ score: { model: "haiku", effort: "medium" }, review: { model: "opus", effort: "max" } });
  check("an object names a model and an effort", shaped.score?.model === "haiku" && shaped.score.effort === "medium" && shaped.review?.effort === "max", JSON.stringify(shaped));
  const levels = coerceClaudeCli(
    Object.fromEntries((["low", "medium", "high", "xhigh", "max"] as const).map((level, i) => [["score", "research", "write", "rewrite", "answer"][i] as string, { model: "sonnet", effort: level }])),
  );
  check("all five levels are efforts", ["low", "medium", "high", "xhigh", "max"].every((level) => Object.values(levels).some((s) => s?.effort === level)), JSON.stringify(levels));
  const loose = coerceClaudeCli({
    score: { model: "haiku", effort: "turbo" },
    research: { model: "sonnet", effort: "Medium" },
    write: { model: "opus", effort: 3 },
    review: { model: "sonnet" },
  });
  check(
    "an effort outside the five levels is no effort, and the model still stands",
    loose.score?.model === "haiku" && loose.score.effort === null && loose.research?.effort === null && loose.write?.effort === null && loose.review?.model === "sonnet" && loose.review.effort === null,
    JSON.stringify(loose),
  );
  const noModel = coerceClaudeCli({ score: { model: "gpt-5.5", effort: "low" }, research: { effort: "high" }, write: "haiku@medium", review: { model: "Sonnet" } });
  check("a model outside the three aliases is no model, effort or not", Object.keys(noModel).length === 0, JSON.stringify(noModel));
  const steps = coerceClaudeCli({ rewrite: "haiku", answer: { model: "haiku", effort: "low" }, other: "opus" });
  check("rewrite and answer are steps", steps.rewrite?.model === "haiku" && steps.answer?.effort === "low", JSON.stringify(steps));
  check("and nothing else is", !("other" in steps), JSON.stringify(steps));
  check("absent is no step at all", Object.keys(coerceClaudeCli(undefined)).length === 0 && Object.keys(coerceClaudeCli("haiku")).length === 0);
  check("the file is read the same way", CONFIG.claudeCli.score?.model === "haiku" && CONFIG.claudeCli.score.effort === "medium" && CONFIG.claudeCli.research?.effort === null, JSON.stringify(CONFIG.claudeCli));

  console.log("");
  console.log("The route each step resolves to");
  const score = claudeCliRoute("e", "score");
  check("a step's route carries its model and its effort", score?.kind === "claude-cli" && score.model === "haiku" && score.effort === "medium", JSON.stringify(score));
  const research = claudeCliRoute("e", "research");
  check("a step written as an alias has no effort", research?.model === "sonnet" && research.effort === undefined, JSON.stringify(research));
  const rewrite = claudeCliRoute("e", "rewrite");
  check("a rewrite with no setting of its own takes write's", rewrite?.model === "sonnet" && rewrite.effort === "medium", JSON.stringify(rewrite));
  const answer = claudeCliRoute("e", "answer");
  check("an answer with a setting of its own takes it", answer?.model === "haiku" && answer.effort === "low", JSON.stringify(answer));
  const own = { claudeCliProfiles: ["e"], claudeCli: coerceClaudeCli({ write: "opus", rewrite: { model: "haiku", effort: "medium" } }) };
  check("a rewrite with its own setting does not take write's", claudeCliRoute("e", "rewrite", own)?.model === "haiku" && claudeCliRoute("e", "answer", own)?.model === "opus");
  const scoreOnly = { claudeCliProfiles: ["e"], claudeCli: coerceClaudeCli({ score: "haiku" }) };
  check("with no write, a rewrite and an answer keep the route they had", claudeCliRoute("e", "rewrite", scoreOnly) === null && claudeCliRoute("e", "answer", scoreOnly) === null);
  const writeOnly = { claudeCliProfiles: ["e"], claudeCli: coerceClaudeCli({ write: "sonnet" }) };
  check("no other step takes write's: research and review keep theirs", claudeCliRoute("e", "research", writeOnly) === null && claudeCliRoute("e", "review", writeOnly) === null && claudeCliRoute("e", "score", writeOnly) === null);
  check("a profile not on the list reaches none of it", (["score", "research", "write", "rewrite", "answer", "review"] as const).every((step) => claudeCliRoute("friend", step) === null));

  console.log("");
  console.log("The argv");
  const json = { system: "You score advertisements.", tools: "none" as const };
  const withEffort = claudeCliArgs("haiku", json, "medium");
  const at = withEffort.indexOf("--effort");
  check("an effort is passed as --effort <level>, each its own entry", at > 0 && withEffort[at + 1] === "medium", withEffort.join(" | "));
  check("beside the model", withEffort[withEffort.indexOf("--model") + 1] === "haiku");
  check("no effort: nothing passes --effort", !claudeCliArgs("haiku", json).includes("--effort") && !claudeCliArgs("haiku", json, null).includes("--effort"));
  check(
    "an effort that is not one of the five never reaches the command line",
    !claudeCliArgs("haiku", json, "turbo" as unknown as "low").includes("--effort"),
    claudeCliArgs("haiku", json, "turbo" as unknown as "low").join(" | "),
  );
  check("research takes an effort too", claudeCliArgs("sonnet", { system: "s", tools: "research" }, "high").includes("high"));

  console.log("");
  console.log("A call with an effort");
  const HAIKU_MEDIUM: ModelRoute = { url: "", apiKey: "", model: "haiku", effort: "medium", kind: "claude-cli" };
  const scored = await askJson<{ fitness_score: number }>(HAIKU_MEDIUM, { system: "You score advertisements.", user: "THE ADVERTISEMENT\nGraduate Engineer" });
  const call = fake.calls[fake.calls.length - 1];
  check("the CLI was asked with the model and the effort", call?.flag("--model") === "haiku" && call.flag("--effort") === "medium", call?.args.join(" | "));
  check(
    "the instrument names the model that answered and the effort: claude-cli:<model>@<effort>",
    scored.ok && scored.instrument === "claude-cli:claude-haiku-5-5@medium",
    scored.ok ? scored.instrument : JSON.stringify(scored),
  );
  check("and so does instrumentName, for a record written after the answer", instrumentName(HAIKU_MEDIUM) === "claude-cli:claude-haiku-5-5@medium", instrumentName(HAIKU_MEDIUM));
  const lines = await usageLines();
  const line = lines[lines.length - 1];
  check("the usage record names it the same way", line?.route === "claude-cli" && line.model === "claude-haiku-5-5@medium", JSON.stringify(line));
  check("at no cost, as every line of the route", line?.cost_usd === 0 && lineCostUsd(line as UsageLine, BUILT_IN_PRICES) === 0, JSON.stringify(line));

  const HAIKU: ModelRoute = { url: "", apiKey: "", model: "haiku", kind: "claude-cli" };
  const plain = await askJson<{ fitness_score: number }>(HAIKU, { system: "s", user: "u" });
  check("no effort: no --effort, and no suffix", fake.calls[fake.calls.length - 1]?.has("--effort") === false && plain.ok && plain.instrument === "claude-cli:claude-haiku-5-5", plain.ok ? plain.instrument : "");
  check("instrumentName agrees", instrumentName(HAIKU) === "claude-cli:claude-haiku-5-5");

  reply = () => ({ stdout: answeredBy(null, '{"fitness_score": 64}') });
  const SONNET_LOW: ModelRoute = { url: "", apiKey: "", model: "sonnet", effort: "low", kind: "claude-cli" };
  const unnamed = await askJson<{ fitness_score: number }>(SONNET_LOW, { system: "s", user: "u" });
  check("a CLI that names no model: the alias stands in, with the effort", unnamed.ok && unnamed.instrument === "claude-cli:sonnet@low", unnamed.ok ? unnamed.instrument : "");
  check("in the usage record too", (await usageLines()).slice(-1)[0]?.model === "sonnet@low");
  resetClaudeCliBreaker();

  console.log("");
  console.log("Every reader of the claude-cli family accepts the suffix");
  const SUFFIXED = "claude-cli:claude-haiku-5-5@medium";
  check("it is not an estimate", !isEstimate(SUFFIXED));
  check("a model reviewer may be named with it", isReviewerInstrument(`model:${"claude-cli:claude-sonnet-5-5@high"}`) && isReviewerInstrument("model:api-key:gpt-5.5"));
  check(
    "and the check still refuses what is not a model's name",
    !isReviewerInstrument("claude-cli:claude-sonnet-5-5@high") && !isReviewerInstrument("model:claude cli") && !isReviewerInstrument("model:") && !isReviewerInstrument(`model:${"x".repeat(90)}`),
  );
  const scratch = join(root, "candidates");
  await mkdir(join(scratch, "jobs"), { recursive: true });
  await mkdir(join(scratch, "raw"), { recursive: true });
  await writeFile(join(scratch, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  await writeFile(
    join(scratch, "raw", "haiku-role.json"),
    JSON.stringify({ id: "haiku-role", source: "seek", job_title: "Graduate Software Engineer", company: "Example", url: "https://www.seek.com.au/job/91000002", body: "We build software.", body_hash: "y", scraped_at: new Date().toISOString() }),
    "utf8",
  );
  await writeFile(
    join(scratch, "jobs", "haiku-role.json"),
    JSON.stringify({ job_title: "Graduate Software Engineer", company: "Example", fitness_score: 75, scored_by: SUFFIXED, source_of_truth_blocks: ["block:work-harbourlinetax"] }),
    "utf8",
  );
  const candidatesOf = { slug: "e", jobsDir: join(scratch, "jobs"), rawDir: join(scratch, "raw"), queueFile: join(scratch, "queue.json") } as unknown as Profile;
  const byDefault = await readCandidates(candidatesOf, 60, coerceProfile({}).requireScoredBy);
  check("the autopilot's default requireScoredBy takes a Haiku score with its effort", byDefault.candidates.some((c) => c.id === "haiku-role") && byDefault.dropped.wrong_scorer === 0, JSON.stringify(byDefault.dropped));
  const named = await readCandidates(candidatesOf, 60, ["claude-cli"]);
  check("so does a policy that names the family alone", named.candidates.some((c) => c.id === "haiku-role"), JSON.stringify(named.dropped));
  const exact = await readCandidates(candidatesOf, 60, ["claude-cli:claude-haiku-5-5"]);
  check("but two efforts are two instruments: a policy naming the model without it does not", exact.dropped.wrong_scorer === 1, JSON.stringify(exact.dropped));

  // Fix round 1, M5: a revision writes on the rewrite route, and the writers
  // come back after it however it ends, so nothing written after a revision
  // in the same process is written on the rewrite's model by accident.
  console.log("");
  console.log("The writers come back after a revision, however it ends");
  const { asRewrite, useWritersForTest, writersInForce } = await import("../src/ai-score.js");
  const SONNET_MEDIUM: ModelRoute = { url: "", apiKey: "", model: "sonnet", effort: "medium", kind: "claude-cli" };
  const HAIKU_REWRITE: ModelRoute = { url: "", apiKey: "", model: "haiku", effort: "medium", kind: "claude-cli" };
  const inForce = (): string => {
    const w = writersInForce();
    return `${w.writer === null ? "none" : `${w.writer.model}@${w.writer.effort ?? ""}`}/${w.resumeWriter === null ? "none" : `${w.resumeWriter.model}@${w.resumeWriter.effort ?? ""}`}`;
  };
  const endings: Array<{ how: string; end: () => Promise<string> }> = [
    { how: "stopped by Claude's usage limit", end: async () => "usage_limit" },
    { how: "refused by the API", end: async () => "request_refused" },
    {
      how: "thrown",
      end: async () => {
        throw new Error("the disk filled while landing");
      },
    },
  ];
  for (const { how, end } of endings) {
    useWritersForTest({ writer: SONNET_MEDIUM, resumeWriter: SONNET_MEDIUM, rewriter: HAIKU_REWRITE });
    let during = "";
    try {
      await asRewrite(async () => {
        during = inForce();
        return end();
      });
    } catch {
      // The throw is the case under test; what matters is what is left after it.
    }
    check(`${how}: the revision wrote on the rewrite route`, during === "haiku@medium/haiku@medium", during);
    check(`${how}: and the writers are write's again after it`, inForce() === "sonnet@medium/sonnet@medium", inForce());
  }
  useWritersForTest({ writer: SONNET_MEDIUM, resumeWriter: null, rewriter: null });
  let unswapped = "";
  await asRewrite(async () => {
    unswapped = inForce();
  });
  check("with no rewrite route, a revision keeps the writers it had", unswapped === "sonnet@medium/none" && inForce() === "sonnet@medium/none", `${unswapped} | ${inForce()}`);
  useWritersForTest({ writer: null, resumeWriter: null, rewriter: null });
} finally {
  useClaudeCliSpawn(null);
}

await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
