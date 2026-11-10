// A paid call under the daily ceiling is on the record before it is sent.
//
// Final review A, finding 4 (22 October 2026): a call was recorded only when
// its answer came back. A request our own 180-second timeout aborted, or whose
// connection dropped after the provider had started, was billed and recorded as
// nothing, so the retry passed the ceiling on a record that said there was
// room, and a slow provider day could spend dozens of research calls the
// ceiling never saw. Now every attempt is reserved at the most it may cost
// (`claimCall`), and the line for its answer settles it.
//
// Held here against a stubbed fetch, through the two clients that make the
// ceiling's calls: `askJson` under `underCeiling`, and the web search.

import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-ceiling-accounting-"));
process.env.SEEKER_ROOT = root;
await mkdir(join(root, "sync", "t"), { recursive: true });

const { askJson } = await import("../src/ai/client.js");
const { askWithWebSearch } = await import("../src/ai/web-search.js");
const { underCeiling } = await import("../src/ai-score.js");
const { setUsageContext, withUsageStep } = await import("../src/ai/usage.js");
const { writingBudget } = await import("../src/spend.js");
const { BUILT_IN_PRICES, maxCallCostUsd, SEARCH_INPUT_TOKENS } = await import("../src/ai/prices.js");
type ModelRoute = import("../src/model-route.js").ModelRoute;

const route: ModelRoute = { kind: "api-key", url: "https://api.openai.com/v1/chat/completions", apiKey: "test-key-not-real", model: "gpt-5.5" };
const usageFile = join(root, "sync", "t", "ai-usage.jsonl");

interface Row {
  step: string;
  call?: string;
  reserved_usd?: number;
  prompt_tokens: number | null;
}

async function rows(): Promise<Row[]> {
  try {
    return (await readFile(usageFile, "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Row);
  } catch {
    return [];
  }
}

async function withFetch<T>(answer: () => Promise<Response>, work: () => Promise<T>): Promise<{ value: T; sent: number }> {
  const saved = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async () => {
    sent += 1;
    return answer();
  }) as typeof fetch;
  try {
    return { value: await work(), sent };
  } finally {
    globalThis.fetch = saved;
  }
}

const timedOut = async (): Promise<Response> => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

setUsageContext({ profile: "t", step: "score" });

console.log("\nA writing call our own timeout aborted still counts\n");
{
  const options = { system: "s".repeat(3000), user: "u".repeat(9000), maxTokens: 16_000 };
  const { value, sent } = await withFetch(timedOut, () => underCeiling("letter", () => askJson(route, options)));
  check("it was tried twice, as a dropped connection always is", sent === 2, String(sent));
  check("and failed as a request that got no answer", !value.ok && value.problem === "request_failed", JSON.stringify(value));
  const lines = await rows();
  const reserved = lines.filter((r) => r.reserved_usd !== undefined);
  check("both attempts were on the record before they were sent", reserved.length === 2 && reserved.every((r) => r.step === "write" && typeof r.call === "string"), JSON.stringify(lines));
  const most = maxCallCostUsd("gpt-5.5", BUILT_IN_PRICES, 12_000, 16_000);
  check("each at the most it could cost", reserved.every((r) => Math.abs((r.reserved_usd ?? 0) - most) < 1e-9), `${JSON.stringify(reserved)} vs ${String(most)}`);
  check("and nothing settled either", lines.every((r) => r.reserved_usd !== undefined));
  const budget = await writingBudget();
  check("so the ceiling counts both, at their maximum", Math.abs(budget.spentUsd - 2 * most) < 1e-9, String(budget.spentUsd));
}

console.log("\nAn answered call is counted as what it cost\n");
{
  const before = (await rows()).length;
  const spentBefore = (await writingBudget()).spentUsd;
  const answer = async (): Promise<Response> =>
    new Response(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const { value } = await withFetch(answer, () => underCeiling("letter", () => askJson(route, { system: "s", user: "u" })));
  check("it answered", value.ok, JSON.stringify(value));
  const added = (await rows()).slice(before);
  check("two lines: the reservation, then the answer that settles it", added.length === 2 && added[0]?.reserved_usd !== undefined && added[1]?.call === added[0]?.call && added[1]?.reserved_usd === undefined, JSON.stringify(added));
  const spent = (await writingBudget()).spentUsd - spentBefore;
  check("the ceiling counts the answer, not the reservation", Math.abs(spent - (1000 * 5 + 1000 * 30) / 1_000_000) < 1e-9, String(spent));
}

console.log("\nA call the provider refused costs nothing\n");
{
  const spentBefore = (await writingBudget()).spentUsd;
  const busy = async (): Promise<Response> => new Response("busy", { status: 503 });
  const { value, sent } = await withFetch(busy, () => underCeiling("letter", () => askJson(route, { system: "s", user: "u" })));
  check("tried twice and refused", sent === 2 && !value.ok && value.problem === "provider_error", JSON.stringify(value));
  const spent = (await writingBudget()).spentUsd - spentBefore;
  check("each reservation settled at no tokens, so nothing is counted", Math.abs(spent) < 1e-12, String(spent));
}

console.log("\nWith the record full of calls that got no answer, the next one is not made\n");
{
  // Enough timed-out letters to fill the $5 ceiling at their maximum.
  let made = 0;
  for (let i = 0; i < 20; i++) {
    const { sent } = await withFetch(timedOut, () => underCeiling("letter", () => askJson(route, { system: "s".repeat(3000), user: "u".repeat(9000), maxTokens: 16_000 })));
    made += sent;
    if (sent === 0) break;
  }
  const budget = await writingBudget();
  check("calls stopped being sent once the record said the ceiling was spent", budget.spentUsd <= budget.ceilingUsd + 1 && made < 40, `${String(made)} sent, ${String(budget.spentUsd)} spent`);
  const { value, sent } = await withFetch(timedOut, () => underCeiling("letter", () => askJson(route, { system: "s", user: "u" })));
  check("the next is refused before it is sent", sent === 0 && !value.ok && value.problem === "over_budget", JSON.stringify(value));
}

console.log("\nA research search that got no answer still counts, searches and all\n");
{
  const fresh = join(root, "sync", "r");
  await mkdir(fresh, { recursive: true });
  // Start from an empty host so this case has room of its own.
  const { rm } = await import("node:fs/promises");
  await rm(usageFile, { force: true });
  setUsageContext({ profile: "r", step: "score" });
  const { value, sent } = await withFetch(timedOut, () =>
    withUsageStep("research", () => askWithWebSearch<string>(route, { system: "find", user: "Employer: Acme", jsonMode: false })),
  );
  check("tried twice and got no answer", sent === 2 && !value.ok, JSON.stringify(value));
  const lines = (await readFile(join(fresh, "ai-usage.jsonl"), "utf8")).split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Row);
  check("both attempts on the record as research", lines.length === 2 && lines.every((r) => r.step === "research" && r.reserved_usd !== undefined), JSON.stringify(lines));
  check(
    "each reserved with room for the searches it may run and what they read",
    lines.every((r) => (r.reserved_usd ?? 0) >= (3 * SEARCH_INPUT_TOKENS * 5) / 1_000_000),
    JSON.stringify(lines.map((r) => r.reserved_usd)),
  );
}

console.log("\nThe built-in router is free, so its attempts are reserved at nothing\n");
{
  // Re-review N5 (22 October 2026): a router attempt was reserved at the
  // unpriced $0.50, because the router's model has no price, though its answer
  // is counted at nothing; one that timed out stood at $0.50 on the host's day.
  const fresh = join(root, "sync", "router");
  await mkdir(fresh, { recursive: true });
  setUsageContext({ profile: "router", step: "score" });
  const router: ModelRoute = { kind: "local-router", url: "http://router.local/v1/chat/completions", apiKey: "", model: "auto/best-fast" };
  const before = (await writingBudget()).spentUsd;
  const { sent } = await withFetch(timedOut, () => underCeiling("letter", () => askJson(router, { system: "s", user: "u" })));
  check("the router was tried, as any route is", sent === 2, String(sent));
  const lines = (await readFile(join(fresh, "ai-usage.jsonl"), "utf8")).split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Row);
  check("each attempt was still reserved before it was sent", lines.length === 2 && lines.every((r) => r.reserved_usd !== undefined), JSON.stringify(lines));
  check("at nothing", lines.every((r) => r.reserved_usd === 0), JSON.stringify(lines.map((r) => r.reserved_usd)));
  check("so the host's day is not charged for the router's timeouts", Math.abs((await writingBudget()).spentUsd - before) < 1e-12);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
