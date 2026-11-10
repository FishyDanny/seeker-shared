// What a model call is recorded as, against whose profile.
//
// The install's key now answers for several people and the record is how its
// cost gets settled. Three things have to be true of it and each is checked
// against the ordinary case working: a call is filed under the profile that
// made it, missing token counts are null rather than zero, and the time is a
// day rather than a moment (the privacy notice says no activity times are kept).
//
// Two things were added on 19 October 2026 and are checked here. The day is the
// LOCAL day: the daily run fires between 08:30 and 09:30 Sydney, which is the
// previous date in UTC, so a UTC day files a morning's spend under yesterday and
// the daily ceiling would read none of it. And each call carries the step that
// made it (`withUsageStep`) plus the web searches it ran, so research and
// writing can be told apart from scoring.

import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Set before any date is read, so the local day below is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-usage-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "sync"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });

const { recordUsage, setUsageContext, usageLine, withUsageStep } = await import("../src/ai/usage.js");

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

const route = { kind: "api-key", model: "gpt-4.1" };

setUsageContext({ profile: "alex", step: "score" });
const line = usageLine(route, { prompt_tokens: 1200, completion_tokens: 300 }, true, new Date("2026-09-29T13:45:12Z"));
check("the day is kept, not the moment", line.at === "2026-09-29", line.at);
check(
  "22:30 UTC on the 18th is the 19th in Sydney",
  usageLine({ kind: "api-key", model: "gpt-5.5" }, undefined, true, new Date("2026-10-18T22:30:00Z")).at === "2026-10-19",
);
check(
  "and 13:45 UTC on the 29th, before midnight there, is still the 29th",
  usageLine(route, undefined, true, new Date("2026-09-29T13:59:59Z")).at === "2026-09-29",
);
check(
  "a call at 14:00 UTC is already the next day in Sydney",
  usageLine(route, undefined, true, new Date("2026-09-29T14:00:00Z")).at === "2026-09-30",
);
check("a plain chat call ran no searches, and the line says nothing was counted", line.web_search_calls === null);
check(
  "a search call records how many searches it ran",
  usageLine(route, undefined, true, new Date("2026-10-19T00:00:00Z"), { webSearchCalls: 4 }).web_search_calls === 4,
);
check(
  "a search count that is not a count is null, never zero",
  usageLine(route, undefined, true, new Date("2026-10-19T00:00:00Z"), { webSearchCalls: -1 }).web_search_calls === null &&
    usageLine(route, undefined, true, new Date("2026-10-19T00:00:00Z"), { webSearchCalls: Number.NaN }).web_search_calls === null,
);
check(
  "a Responses API usage object is read as it arrives",
  (() => {
    const l = usageLine(route, { input_tokens: 9000, output_tokens: 700 }, true);
    return l.prompt_tokens === 9000 && l.completion_tokens === 700;
  })(),
);
check("the counts are kept as reported", line.prompt_tokens === 1200 && line.completion_tokens === 300);
check("it is filed under the profile that asked", line.profile === "alex" && line.step === "score");

const unmeasured = usageLine({ kind: "local-router", model: "auto/best-fast" }, undefined, true);
check("no counts reported is null, never zero", unmeasured.prompt_tokens === null && unmeasured.completion_tokens === null);
const nonsense = usageLine(route, { prompt_tokens: "12", completion_tokens: -4 }, true);
check("a count that is not a count is null", nonsense.prompt_tokens === null && nonsense.completion_tokens === null);

await recordUsage(route, { prompt_tokens: 10, completion_tokens: 5 }, true);
await recordUsage(route, { prompt_tokens: 20, completion_tokens: 6 }, false);
const written = (await readFile(join(ROOT, "sync", "alex", "ai-usage.jsonl"), "utf8")).trim().split("\n");
check("each response is a line", written.length === 2, String(written.length));
check("a response that was not usable still counts", JSON.parse(written[1] ?? "{}").ok === false);

setUsageContext({ profile: "../escape", step: "score" });
await recordUsage(route, { prompt_tokens: 1, completion_tokens: 1 }, true);
const stray = await readFile(join(ROOT, "sync", "_unattributed", "ai-usage.jsonl"), "utf8").catch(() => "");
check("a slug that is not a slug is filed as unattributed, not joined into a path", stray.trim() !== "");

// A step label per call. One process scores, then researches, then writes, and
// the ceiling reads only the research and write labels, so a label that leaked
// from one stretch of work into the next would file money under the wrong head.
setUsageContext({ profile: "alex", step: "score" });
const scoreStep = usageLine(route, undefined, true).step;
const inside = await withUsageStep("research", async () => {
  await Promise.resolve();
  return usageLine(route, undefined, true).step;
});
const after = usageLine(route, undefined, true).step;
check("a call is filed under the step it was made in", inside === "research", inside);
check("and the label before and after the work is the one it had", scoreStep === "score" && after === "score", `${scoreStep}/${after}`);
check("the profile is still the profile", usageLine(route, undefined, true).profile === "alex");

const nested = await withUsageStep("research", async () => {
  const outer1 = usageLine(route, undefined, true).step;
  const inner = await withUsageStep("write", async () => usageLine(route, undefined, true).step);
  const outer2 = usageLine(route, undefined, true).step;
  return [outer1, inner, outer2].join(",");
});
check("steps nest and unwind", nested === "research,write,research", nested);

let threw = false;
try {
  await withUsageStep("research", async () => {
    await Promise.resolve();
    throw new Error("the model call failed");
  });
} catch {
  threw = true;
}
check("work that throws still throws", threw);
check("and does not leave its label behind", usageLine(route, undefined, true).step === "score");
let early: Promise<unknown> | null = null;
try {
  early = withUsageStep("research", () => {
    throw new Error("thrown before the first await");
  });
} catch {
  early = null;
}
check("work that throws before its first await is a rejection, not a throw out of the wrapper", early !== null);
await early?.catch(() => undefined);

// Two stretches of work in flight together. A label held in one shared slot and
// put back by whichever finished last would leave the wrong one in force, and
// the next call would be misfiled; each stretch has to keep its own.
const slow = withUsageStep("research", async () => {
  await new Promise((r) => setTimeout(r, 30));
  return usageLine(route, undefined, true).step;
});
const fast = withUsageStep("write", async () => {
  await new Promise((r) => setTimeout(r, 5));
  return usageLine(route, undefined, true).step;
});
const [slowStep, fastStep] = await Promise.all([slow, fast]);
check("work in flight together keeps its own label", slowStep === "research" && fastStep === "write", `${slowStep}/${fastStep}`);
check("and the label outside is untouched afterwards", usageLine(route, undefined, true).step === "score");

await withUsageStep("research", () => recordUsage(route, { input_tokens: 100, output_tokens: 20 }, true, { webSearchCalls: 3 }));
const labelled = (await readFile(join(ROOT, "sync", "alex", "ai-usage.jsonl"), "utf8")).trim().split("\n");
const last = JSON.parse(labelled[labelled.length - 1] ?? "{}") as Record<string, unknown>;
check("a recorded line carries its step, its searches and its tokens", last.step === "research" && last.web_search_calls === 3 && last.prompt_tokens === 100 && last.completion_tokens === 20, JSON.stringify(last));
check("and the day, not the moment", typeof last.at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(last.at));
await recordUsage(route, { prompt_tokens: 1, completion_tokens: 1 }, true);
const plain = JSON.parse((await readFile(join(ROOT, "sync", "alex", "ai-usage.jsonl"), "utf8")).trim().split("\n").pop() ?? "{}") as Record<string, unknown>;
check("a call with no search count is written with none", plain.step === "score" && plain.web_search_calls === null, JSON.stringify(plain));

// Which label a run of ai-score files its calls under. The two the ceiling
// counts are never among them: a label the ceiling counts is claimed only
// around the calls that ask `allows()` first (research, and the writes prepare
// and the rewrites make), never as a whole run's label.
const { usageStepFor } = await import("../src/ai-score.js");
check("a scoring run is filed under score", usageStepFor({}) === "score" && usageStepFor({ lettersOnly: false, review: false }) === "score");
check("a letters-only run is filed under letters", usageStepFor({ lettersOnly: true }) === "letters");
check("a review run is filed under review", usageStepFor({ review: true }) === "review");
check("a standalone rewrite run is filed under rewrite, not as a score", usageStepFor({ rewriteFailing: true }) === "rewrite");
check("letters-only wins over review, as the dispatch does", usageStepFor({ lettersOnly: true, review: true }) === "letters");
check("review wins over rewrite, as the dispatch does", usageStepFor({ review: true, rewriteFailing: true }) === "review");
check(
  "no run of ai-score is filed under a label the ceiling counts",
  [{}, { lettersOnly: true }, { review: true }, { rewriteFailing: true }, { prepare: true }].every(
    (o) => !["research", "write"].includes(usageStepFor(o)),
  ),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
