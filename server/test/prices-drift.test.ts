// The server's price table and the pipeline's copy have to stay the same table.
//
// `server/src/usage.ts` prices the usage record for display. The pipeline's
// daily ceiling on research and writing (`pipeline/src/spend.ts`) prices the
// same record to decide whether the next paid call may be made. Neither imports
// the other -- the pipeline is a separate build that must run with no server
// present -- so the table exists twice, the arrangement `blockIds` has with
// `parseBlocks` and the mode list has with `MODEL_ACCESS_MODES`.
//
// Drift is silent and goes the expensive way. If the server's table gains a
// model the pipeline's lacks, the screen says a night cost two dollars while
// the ceiling counts every call to that model at the unpriced amount; if the
// search fee moves on one side, the screen and the stop disagree about how much
// a role's research cost. Nothing in a log would say so.
//
// What is compared is the numbers, not the prose around them.

import {
  BUILT_IN_PRICES as SERVER_PRICES,
  UNPRICED_CALL_USD as SERVER_UNPRICED,
  WEB_SEARCH_CALL_USD as SERVER_SEARCH,
  parseUsageLog,
  priceFor as serverPriceFor,
  summarise,
} from "../src/usage.js";
import {
  BUILT_IN_PRICES as PIPELINE_PRICES,
  UNPRICED_CALL_USD as PIPELINE_UNPRICED,
  WEB_SEARCH_CALL_USD as PIPELINE_SEARCH,
  priceFor as pipelinePriceFor,
} from "../../pipeline/src/ai/prices.js";

// Set before any date is read, so the local day and month below are Sydney's on
// every host. The containers run with TZ=Australia/Sydney.
process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra === "" ? "" : ` -- ${extra}`}`);
  }
}

console.log("");
console.log("The server and the pipeline price a call the same way");
console.log("");

// The denominator. Two empty tables agree perfectly, which is the failure shape
// docs/checks.md names and would make every line below hold by having nothing to
// compare.
check(
  "there are prices to compare at all",
  Object.keys(SERVER_PRICES).length >= 5 && Object.keys(PIPELINE_PRICES).length >= 5,
  `server ${String(Object.keys(SERVER_PRICES).length)}, pipeline ${String(Object.keys(PIPELINE_PRICES).length)}`,
);

const serverModels = Object.keys(SERVER_PRICES).sort();
const pipelineModels = Object.keys(PIPELINE_PRICES).sort();
const onlyServer = serverModels.filter((m) => !pipelineModels.includes(m));
const onlyPipeline = pipelineModels.filter((m) => !serverModels.includes(m));
check("every model the server prices, the pipeline prices", onlyServer.length === 0, `missing from the pipeline: ${onlyServer.join(", ")}`);
check("and the other way round", onlyPipeline.length === 0, `missing from the server: ${onlyPipeline.join(", ")}`);

const differing = serverModels.filter((m) => {
  const a = SERVER_PRICES[m];
  const b = PIPELINE_PRICES[m];
  return a === undefined || b === undefined || a.input !== b.input || a.output !== b.output;
});
check("the input and output price of each is the same number", differing.length === 0, `differ: ${differing.join(", ")}`);

check("a search is charged the same on both sides", SERVER_SEARCH === PIPELINE_SEARCH && SERVER_SEARCH > 0, `${String(SERVER_SEARCH)} / ${String(PIPELINE_SEARCH)}`);
check("a call nobody can price counts the same on both sides", SERVER_UNPRICED === PIPELINE_UNPRICED && SERVER_UNPRICED > 0, `${String(SERVER_UNPRICED)} / ${String(PIPELINE_UNPRICED)}`);

// A model is priced by its own name, or a dated snapshot of it, on both sides:
// gpt-4.1-mini must not take gpt-4.1's price, and since final review A
// (finding 8) gpt-5-pro must not take gpt-5's. Anything else is unpriced.
const probes = [
  "gpt-4.1-mini-2026-01-01",
  "gpt-4.1",
  "gpt-5.5-2026-10-01",
  "gpt-5",
  "gpt-5-nano",
  "o4-mini",
  "mystery-model",
  "",
  "gpt-5-pro",
  "gpt-5.5-pro",
  "o4-mini-deep-research",
  "gpt-4o-2026-10-01-preview",
];
const disagree = probes.filter((m) => {
  const a = serverPriceFor(m, SERVER_PRICES);
  const b = pipelinePriceFor(m, PIPELINE_PRICES);
  return (a === null) !== (b === null) || (a !== null && b !== null && (a.input !== b.input || a.output !== b.output));
});
check("both resolve a model name to the same price", disagree.length === 0, `disagree on: ${disagree.join(", ")}`);
check(
  "a dated snapshot is priced as its model, on both sides",
  serverPriceFor("gpt-4.1-mini-2026-01-01", SERVER_PRICES)?.input === SERVER_PRICES["gpt-4.1-mini"]?.input &&
    pipelinePriceFor("gpt-4.1-mini-2026-01-01", PIPELINE_PRICES)?.input === PIPELINE_PRICES["gpt-4.1-mini"]?.input,
);
const variants = ["gpt-5-pro", "gpt-5.5-pro", "o4-mini-deep-research", "gpt-4o-2026-10-01-preview"];
check(
  "a variant a table entry's name begins with is unpriced on both sides, never priced as that entry",
  variants.every((m) => serverPriceFor(m, SERVER_PRICES) === null && pipelinePriceFor(m, PIPELINE_PRICES) === null),
  variants.map((m) => `${m}: ${JSON.stringify(serverPriceFor(m, SERVER_PRICES))}/${JSON.stringify(pipelinePriceFor(m, PIPELINE_PRICES))}`).join(" "),
);
check("and a name that is a property of every object is no price", serverPriceFor("constructor", SERVER_PRICES) === null && pipelinePriceFor("constructor", PIPELINE_PRICES) === null);
check("and a name no prefix matches resolves to no price on both", serverPriceFor("mystery-model", SERVER_PRICES) === null && pipelinePriceFor("mystery-model", PIPELINE_PRICES) === null);

console.log("");
console.log("The screen prices what the ceiling prices");
console.log("");

{
  const lines = parseUsageLog(
    [
      // 0.5 + 0.3 for tokens at gpt-5.5, and four searches.
      { at: "2026-10-19", step: "research", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, web_search_calls: 4 },
      // A line written before web_search_calls existed.
      { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
      { at: "2026-10-19", step: "research", route: "api-key", model: "mystery-model", prompt_tokens: null, completion_tokens: null, ok: true, web_search_calls: 2 },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n"),
  );
  check("a line with a search count keeps it, and an older line reads it as null", lines[0]?.web_search_calls === 4 && lines[1]?.web_search_calls === null);
  const summary = summarise("t", lines, SERVER_PRICES, "built-in estimate", new Date("2026-10-19T02:00:00Z"));
  // Tokens: 0.8 + 0.8 priced; searches: (4 + 2) * 0.01, the second being on a
  // call whose tokens nobody can price but whose searches were still paid for.
  const expected = 0.8 + 0.8 + 6 * SERVER_SEARCH;
  check(
    "searches are priced at the search fee, on a priced call and an unpriced one",
    Math.abs(summary.this_month.estimated_usd - expected) < 1e-6,
    `${String(summary.this_month.estimated_usd)} != ${String(expected)}`,
  );
  check("a call with no price is still counted as unpriced", summary.this_month.unpriced_calls === 1);
  check("the research and write steps are broken out", summary.by_step.research?.calls === 2 && summary.by_step.write?.calls === 1);
}

// A call under the ceiling is a reservation and then its answer. On the usage
// screen a settled reservation is not a call of its own, and one nothing
// settled is a request that may have been billed: a call, unpriced.
{
  const lines = parseUsageLog(
    [
      { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: false, call: "a", reserved_usd: 0.6 },
      { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, call: "a" },
      { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: false, call: "b", reserved_usd: 0.6 },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n"),
  );
  const summary = summarise("t", lines, SERVER_PRICES, "built-in estimate", new Date("2026-10-19T02:00:00Z"));
  check("a settled reservation is not a call; its answer is", summary.this_month.calls === 2 && summary.this_month.priced_calls === 1, JSON.stringify(summary.this_month));
  check("a reservation nothing settled is a call, unpriced", summary.this_month.unpriced_calls === 1 && Math.abs(summary.this_month.estimated_usd - 0.8) < 1e-6, JSON.stringify(summary.this_month));
}

// The line's day is the local day, so "this month" has to be the local month.
// At 05:00 on 1 November in Sydney it is still 31 October in UTC; counting the
// month from the UTC date would leave a line dated the 1st out of its own month.
{
  const lines = parseUsageLog(
    [
      { at: "2026-11-01", step: "write", route: "api-key", model: "gpt-4.1", prompt_tokens: 1000, completion_tokens: 100, ok: true },
      { at: "2026-10-31", step: "write", route: "api-key", model: "gpt-4.1", prompt_tokens: 1000, completion_tokens: 100, ok: true },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n"),
  );
  const summary = summarise("t", lines, SERVER_PRICES, "built-in estimate", new Date("2026-10-31T18:00:00Z"));
  check("the month is the local month", summary.this_month.calls === 1, `this month had ${String(summary.this_month.calls)} call(s)`);
}

console.log("");
console.log("The server's budget reader and the pipeline's ceiling count the same record the same way");
console.log("");

{
  // The route for "Make my application" says the day's limit is reached before
  // it starts a run that the pipeline's ceiling would refuse at its first call.
  // That is only honest while both read a record alike: the same steps, the same
  // price for a call, the same day, and the same refusal to guess at a line that
  // cannot be read.
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { CEILING_STEPS: SERVER_STEPS, writingBudgetToday } = await import("../src/writing-budget.js");
  const { CEILING_STEPS: PIPELINE_STEPS, writingBudget } = await import("../../pipeline/src/spend.js");

  check("both count the same steps", JSON.stringify([...SERVER_STEPS]) === JSON.stringify([...PIPELINE_STEPS]), `${SERVER_STEPS.join()} / ${PIPELINE_STEPS.join()}`);
  check("and the steps are not an empty list", SERVER_STEPS.length >= 2);

  const dir = await mkdtemp(join(tmpdir(), "seeker-budget-drift-"));
  const line = (over: Record<string, unknown>): string =>
    JSON.stringify({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, ...over });
  const NL = "\n";
  const fixtures: Array<{ name: string; content: string; at: Date }> = [
    {
      name: "an ordinary day",
      content: [line({ step: "research", web_search_calls: 4 }), line({}), line({ step: "score" }), line({ step: "review" })].join(NL) + NL,
      at: new Date("2026-10-19T02:00:00Z"),
    },
    {
      name: "every kind of price",
      content:
        [
          line({ model: "gpt-4.1-mini-2026-01-01" }),
          line({ model: "mystery-model" }),
          line({ prompt_tokens: null, completion_tokens: null }),
          line({ route: "local-router", model: "auto/best-fast", prompt_tokens: null, completion_tokens: null }),
          line({ step: "research", model: "mystery-model", prompt_tokens: null, completion_tokens: null, web_search_calls: 3 }),
          line({ model: "gpt-5-nano", web_search_calls: null }),
        ].join(NL) + NL,
      at: new Date("2026-10-19T02:00:00Z"),
    },
    {
      name: "the morning run's day, which is the previous date in UTC",
      content: [line({}), line({ at: "2026-10-18" })].join(NL) + NL,
      at: new Date("2026-10-18T22:30:00Z"),
    },
    { name: "yesterday's lines only", content: [line({ at: "2026-10-18" }), line({ at: "2026-10-20" })].join(NL) + NL, at: new Date("2026-10-19T02:00:00Z") },
    { name: "a line cut off at the end", content: `${line({})}${NL}{"at":"2026-10-19","step":"wri`, at: new Date("2026-10-19T02:00:00Z") },
    { name: "no lines", content: `${NL}  ${NL}`, at: new Date("2026-10-19T02:00:00Z") },
    // Danny's Claude subscription through the CLI (23 October 2026): research
    // and writing at no cost, searches included, beside one paid call so the
    // day is not zero on either side by having nothing in it.
    {
      name: "the Claude subscription beside a paid call",
      content:
        [
          line({ route: "claude-cli", model: "sonnet", step: "research", web_search_calls: 6, cost_usd: 0 }),
          line({ route: "claude-cli", model: "opus", prompt_tokens: 2_000_000, completion_tokens: 400_000, cost_usd: 0 }),
          line({ route: "claude-cli", model: "opus", prompt_tokens: null, completion_tokens: null, cost_usd: 0 }),
          // With an effort set, the model on the record carries it (23 October 2026).
          line({ route: "claude-cli", model: "claude-haiku-5-5@medium", prompt_tokens: 3_000_000, completion_tokens: 500_000, cost_usd: 0 }),
          line({}),
        ].join(NL) + NL,
      at: new Date("2026-10-19T02:00:00Z"),
    },
    // A call reserved before it was sent (since 22 October 2026): unsettled it
    // counts at its maximum, settled it counts as its answer, wherever the
    // answer's day falls, and a reservation outside the ceiling's steps is not
    // the ceiling's.
    {
      name: "reservations, settled and not",
      content:
        [
          line({ call: "a", reserved_usd: 0.62, prompt_tokens: null, completion_tokens: null, ok: false }),
          line({ call: "a" }),
          line({ call: "b", reserved_usd: 0.41, prompt_tokens: null, completion_tokens: null, ok: false }),
          line({ call: "c", reserved_usd: 0.33, prompt_tokens: null, completion_tokens: null, ok: false }),
          line({ call: "c", at: "2026-10-20" }),
          line({ call: "d", step: "score", reserved_usd: 0.9, prompt_tokens: null, completion_tokens: null, ok: false }),
        ].join(NL) + NL,
      at: new Date("2026-10-19T02:00:00Z"),
    },
  ];
  // Each fixture is one profile's record on a host of its own: the ceiling is
  // the host's, so both readers are asked about the sync root above it.
  const folder = (name: string): string => join(dir, name.replace(/[^a-z]+/gi, "-"));
  for (const f of fixtures) {
    await mkdir(join(folder(f.name), "p"), { recursive: true });
    await writeFile(join(folder(f.name), "p", "ai-usage.jsonl"), f.content, "utf8");
    const mine = await writingBudgetToday(folder(f.name), f.at);
    const theirs = await writingBudget(folder(f.name), f.at);
    check(`${f.name}: the same spend`, Math.abs(mine.spent_usd - theirs.spentUsd) < 1e-9 && mine.ceiling_usd === theirs.ceilingUsd, `${String(mine.spent_usd)} / ${String(theirs.spentUsd)}`);
  }
  {
    const at = new Date("2026-10-19T02:00:00Z");
    const mine = await writingBudgetToday(folder("the Claude subscription beside a paid call"), at);
    const theirs = await writingBudget(folder("the Claude subscription beside a paid call"), at);
    check(
      "and the subscription's calls count as nothing on either side: the day is the one paid call",
      Math.abs(mine.spent_usd - 0.8) < 1e-9 && Math.abs(theirs.spentUsd - 0.8) < 1e-9,
      `${String(mine.spent_usd)} / ${String(theirs.spentUsd)}`,
    );
  }
  check(
    "and the reservations are what both say they are: an unsettled one at its maximum, a settled one as its answer",
    Math.abs((await writingBudget(folder("reservations, settled and not"), new Date("2026-10-19T02:00:00Z"))).spentUsd - (0.8 + 0.41)) < 1e-9,
  );

  // Several profiles on one host: both readers add every profile's record.
  {
    const host = join(dir, "host-with-three");
    for (const [slug, rows] of [
      ["danny", [line({}), line({ step: "score" })]],
      ["friend", [line({ step: "research", web_search_calls: 3 })]],
      ["_unattributed", [line({ call: "x", reserved_usd: 0.5, prompt_tokens: null, completion_tokens: null, ok: false })]],
    ] as const) {
      await mkdir(join(host, slug), { recursive: true });
      await writeFile(join(host, slug, "ai-usage.jsonl"), `${rows.join(NL)}${NL}`, "utf8");
    }
    await mkdir(join(host, "never-used"), { recursive: true });
    const at = new Date("2026-10-19T02:00:00Z");
    const mine = await writingBudgetToday(host, at);
    const theirs = await writingBudget(host, at);
    check("several profiles on one host: the same total", Math.abs(mine.spent_usd - theirs.spentUsd) < 1e-9, `${String(mine.spent_usd)} / ${String(theirs.spentUsd)}`);
    check("and it is every profile's", Math.abs(theirs.spentUsd - (0.8 + 0.8 + 0.03 + 0.5)) < 1e-9, String(theirs.spentUsd));
  }
  // The denominator: two zeroes agree, so the fixtures must be spending something.
  check(
    "and the ordinary day is not zero on either side",
    (await writingBudgetToday(folder("an ordinary day"), new Date("2026-10-19T02:00:00Z"))).spent_usd > 1 &&
      (await writingBudget(folder("an ordinary day"), new Date("2026-10-19T02:00:00Z"))).spentUsd > 1,
  );

  // A record that cannot be read stops both.
  const refusals: Array<{ name: string; content: string }> = [
    { name: "a bad line in the middle", content: [line({}), "{ not json", line({})].join(NL) + NL },
    { name: "a line that is not a usage record", content: [line({}), '{"step":"write"}', line({})].join(NL) + NL },
  ];
  for (const f of refusals) {
    // A good profile beside the bad one: the bad one stops the host.
    await mkdir(join(folder(f.name), "fine"), { recursive: true });
    await writeFile(join(folder(f.name), "fine", "ai-usage.jsonl"), `${line({})}${NL}`, "utf8");
    await mkdir(join(folder(f.name), "p"), { recursive: true });
    await writeFile(join(folder(f.name), "p", "ai-usage.jsonl"), f.content, "utf8");
    const at = new Date("2026-10-19T02:00:00Z");
    const stopped = (work: () => Promise<unknown>): Promise<boolean> => work().then(() => false, () => true);
    check(`${f.name}: both refuse`, (await stopped(() => writingBudgetToday(folder(f.name), at))) && (await stopped(() => writingBudget(folder(f.name), at))));
  }
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
