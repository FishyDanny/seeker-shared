// The daily ceiling on research and writing, read from the usage record.
//
// Danny's budget is four to five dollars a day for NEW research and writing.
// Scoring, reviewing and mail sit outside it, so the ceiling reads two labels
// only and everything else is somebody else's line. Four properties are checked
// here, each against the case that would silently let money out:
//
// - an unreadable record stops the work, it does not read as nothing spent;
// - a call nobody can price counts as expensive, so an unknown model cannot be
//   a way round the ceiling;
// - yesterday's writing is not today's, and the day is the local day;
// - the stop is a refusal in code (`allows`), not a number printed in a log.
//
// Since 22 October 2026 (final review A, and Danny's decision that day):
//
// - the ceiling is one total for the host, across every profile's record, and
//   any profile's unreadable record stops it;
// - a call is reserved at the most it may cost before it is sent, so one that
//   got no answer still counts, and asking and reserving are one step under a
//   lock, so two runs cannot both spend the same room;
// - a record that cannot be written stops a call under the ceiling;
// - a line that will not read is named, with how it starts.

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Set before any date is read, so the local day below is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-budget-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "sync"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });

const { writingBudget, allows, lineCostUsd, claimCall, CEILING_STEPS, CALL_ESTIMATE_USD, CEILING_REFUSAL_START, USAGE_FAULTS_LOG } = await import("../src/spend.js");
const { localDay, recordUsage, reserveUsage, setUsageContext } = await import("../src/ai/usage.js");
// The fixtures below are each the record of a profile "t" on a host of its own,
// read as t's own run reads it: its own faults are named in full.
setUsageContext({ profile: "t", step: "score" });
const { BUILT_IN_PRICES, UNPRICED_CALL_USD, WEB_SEARCH_CALL_USD } = await import("../src/ai/prices.js");
type UsageLine = import("../src/ai/usage.js").UsageLine;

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

async function throws(work: () => Promise<unknown>): Promise<string | null> {
  try {
    await work();
    return null;
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }
}

function usage(partial: Partial<UsageLine> & Pick<UsageLine, "at" | "step" | "route" | "model">): UsageLine {
  return { profile: "t", prompt_tokens: null, completion_tokens: null, ok: true, web_search_calls: null, ...partial };
}

console.log("\nThe ceiling reads research and writing, today, and nothing else\n");
{
  const syncRoot = join(ROOT, "hosts", "ordinary", "t");
  await mkdir(syncRoot, { recursive: true });
  const lines = [
    { at: "2026-10-19", step: "score", route: "api-key", model: "gpt-4.1", prompt_tokens: 1_000_000, completion_tokens: 100_000, ok: true },
    { at: "2026-10-19", step: "research", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, web_search_calls: 4 },
    { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-10-19", step: "write", route: "local-router", model: "auto/best-fast", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-10-19", step: "review", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
    { at: "2026-10-19", step: "letters", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
    { at: "2026-10-19", step: "email-scan", route: "api-key", model: "gpt-4.1-mini", prompt_tokens: 500_000, completion_tokens: 5_000, ok: true },
    { at: "2026-10-18", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
  ];
  await writeFile(join(syncRoot, "ai-usage.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

  // 02:00 UTC on the 19th is 13:00 in Sydney on the 19th.
  const b = await writingBudget(dirname(syncRoot), new Date("2026-10-19T02:00:00Z"));
  check("only research and write, today", Math.abs(b.spentUsd - (0.5 + 0.3 + 0.04 + 0.5)) < 1e-9, String(b.spentUsd));
  check("the day is the local day", b.day === "2026-10-19", b.day);
  check("the ceiling is $5 by default", b.ceilingUsd === 5);
  check("and what is left is the ceiling less what was spent", Math.abs(b.remainingUsd - (5 - 1.34)) < 1e-9, String(b.remainingUsd));
  check("a $0.60 call is allowed at $1.34", allows(b, 0.6));
  check("a $4 call is not", !allows(b, 4));

  // 22:30 UTC on the 18th is the morning of the 19th in Sydney: the daily run
  // lands there, and a UTC day would have counted it as yesterday's.
  const early = await writingBudget(dirname(syncRoot), new Date("2026-10-18T22:30:00Z"));
  check("22:30 UTC on the 18th reads the 19th's lines", early.day === "2026-10-19" && Math.abs(early.spentUsd - 1.34) < 1e-9, `${early.day} ${String(early.spentUsd)}`);

  const yesterday = await writingBudget(dirname(syncRoot), new Date("2026-10-18T05:00:00Z"));
  check("the day before reads only its own write", yesterday.day === "2026-10-18" && Math.abs(yesterday.spentUsd - 0.8) < 1e-9, `${yesterday.day} ${String(yesterday.spentUsd)}`);

  check("the labels the ceiling reads are research and write", CEILING_STEPS.length === 2 && CEILING_STEPS.includes("research") && CEILING_STEPS.includes("write"));
}

console.log("\nA record that cannot be read stops the work\n");
{
  const none = join(ROOT, "hosts", "nobody", "t");
  await mkdir(none, { recursive: true });
  const absent = await writingBudget(dirname(none), new Date("2026-10-19T02:00:00Z"));
  check("an absent file is nothing spent", absent.spentUsd === 0 && absent.remainingUsd === 5);

  const blank = join(ROOT, "hosts", "blank", "t");
  await mkdir(blank, { recursive: true });
  await writeFile(join(blank, "ai-usage.jsonl"), "\n  \n", "utf8");
  const empty = await writingBudget(dirname(blank), new Date("2026-10-19T02:00:00Z"));
  check("a file with no lines is nothing spent", empty.spentUsd === 0);

  const dir = join(ROOT, "hosts", "dir", "t");
  await mkdir(join(dir, "ai-usage.jsonl"), { recursive: true });
  const dirProblem = await throws(() => writingBudget(dirname(dir), new Date("2026-10-19T02:00:00Z")));
  check("a directory where the file should be throws, and does not read as zero", dirProblem !== null);

  const good = JSON.stringify({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true });

  // The mail labeller appends to this file every fifteen minutes and holds no
  // lock on it, so a reader can arrive while a line is half written. That one
  // fragment, with no newline after it, is a call in progress and not a record
  // that cannot be read.
  const fragment = join(ROOT, "hosts", "fragment", "t");
  await mkdir(fragment, { recursive: true });
  await writeFile(join(fragment, "ai-usage.jsonl"), `${good}\n{"at":"2026-10-19","step":"wri`, "utf8");
  const fragmentBudget = await writingBudget(dirname(fragment), new Date("2026-10-19T02:00:00Z"));
  check("a half-written last line is a call in progress, and the lines before it still count", Math.abs(fragmentBudget.spentUsd - 0.8) < 1e-9, String(fragmentBudget.spentUsd));

  const midFile = join(ROOT, "hosts", "midfile", "t");
  await mkdir(midFile, { recursive: true });
  await writeFile(join(midFile, "ai-usage.jsonl"), `${good}\n{"at":"2026-10-19","step":"wri\n${good}\n`, "utf8");
  const midProblem = await throws(() => writingBudget(dirname(midFile), new Date("2026-10-19T02:00:00Z")));
  check("a line that will not parse, with more after it, throws and names the line", midProblem !== null && /line 2/.test(midProblem), String(midProblem));
  check("and says how the line starts, so a person can find it and delete it", midProblem !== null && /starts "\{"at":"2026-10-19","step":"wri"/.test(midProblem) && /deleted or repaired/.test(midProblem), String(midProblem));

  const oldGarbage = join(ROOT, "hosts", "oldgarbage", "t");
  await mkdir(oldGarbage, { recursive: true });
  await writeFile(join(oldGarbage, "ai-usage.jsonl"), `not json at all\n${good}\n`, "utf8");
  const oldProblem = await throws(() => writingBudget(dirname(oldGarbage), new Date("2026-10-19T02:00:00Z")));
  check("garbage is garbage whatever day it would have been", oldProblem !== null && /line 1/.test(oldProblem), String(oldProblem));

  const shapeless = join(ROOT, "hosts", "shapeless", "t");
  await mkdir(shapeless, { recursive: true });
  await writeFile(join(shapeless, "ai-usage.jsonl"), `${good}\n[1,2,3]\n`, "utf8");
  const shapeProblem = await throws(() => writingBudget(dirname(shapeless), new Date("2026-10-19T02:00:00Z")));
  check("a line that is not a usage record throws too", shapeProblem !== null, String(shapeProblem));

  const complete = join(ROOT, "hosts", "complete", "t");
  await mkdir(complete, { recursive: true });
  await writeFile(join(complete, "ai-usage.jsonl"), `${good}\n${good}`, "utf8");
  const completeBudget = await writingBudget(dirname(complete), new Date("2026-10-19T02:00:00Z"));
  check("a whole last line with no newline after it is read like any other", Math.abs(completeBudget.spentUsd - 1.6) < 1e-9, String(completeBudget.spentUsd));

  const older = join(ROOT, "hosts", "older", "t");
  await mkdir(older, { recursive: true });
  await writeFile(
    join(older, "ai-usage.jsonl"),
    `${JSON.stringify({ at: "2026-10-19", profile: "older", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true })}\n`,
    "utf8",
  );
  const olderBudget = await writingBudget(dirname(older), new Date("2026-10-19T02:00:00Z"));
  check("a line written before web_search_calls existed still reads, and is priced", Math.abs(olderBudget.spentUsd - 0.8) < 1e-9, String(olderBudget.spentUsd));
}

console.log("\nWhat a line costs\n");
{
  const priced = lineCostUsd(
    usage({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5-2026-10-01", prompt_tokens: 100_000, completion_tokens: 10_000 }),
    BUILT_IN_PRICES,
  );
  check("a dated snapshot of a model is priced as the model", Math.abs(priced - 0.8) < 1e-9, String(priced));

  // Final review A, finding 8: a longest-prefix match priced gpt-5-pro as
  // gpt-5, about a twelfth of its list price, so pointing SEEKER_WRITER_MODEL
  // at it let the ceiling spend about twelve times what it counted.
  for (const model of ["gpt-5-pro", "gpt-5.5-pro", "o4-mini-deep-research", "gpt-4.1-mini-tts", "gpt-5-2026-10", "gpt-4o-2026-10-01-preview"]) {
    const cost = lineCostUsd(usage({ at: "2026-10-19", step: "write", route: "api-key", model, prompt_tokens: 100, completion_tokens: 100 }), BUILT_IN_PRICES);
    check(`${model} is not priced as the model its name begins with: it is unpriced`, cost === UNPRICED_CALL_USD, String(cost));
  }

  const searched = lineCostUsd(
    usage({ at: "2026-10-19", step: "research", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, web_search_calls: 4 }),
    BUILT_IN_PRICES,
  );
  check("each search is charged on top of the tokens", Math.abs(searched - (0.8 + 4 * WEB_SEARCH_CALL_USD)) < 1e-9, String(searched));

  const router = lineCostUsd(
    usage({ at: "2026-10-19", step: "write", route: "local-router", model: "auto/best-fast", prompt_tokens: 5_000_000, completion_tokens: 5_000_000 }),
    BUILT_IN_PRICES,
  );
  check("the local router is free, counted or not", router === 0);

  const noTokens = lineCostUsd(usage({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5" }), BUILT_IN_PRICES);
  check("an api-key call with no token counts costs the unpriced amount", noTokens === UNPRICED_CALL_USD, String(noTokens));

  const half = lineCostUsd(usage({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 10, completion_tokens: null }), BUILT_IN_PRICES);
  check("one count missing is still unpriced", half === UNPRICED_CALL_USD, String(half));

  const unknown = lineCostUsd(
    usage({ at: "2026-10-19", step: "write", route: "api-key", model: "mystery-model", prompt_tokens: 10, completion_tokens: 10 }),
    BUILT_IN_PRICES,
  );
  check("a model with no price costs the unpriced amount, so it is no way round the ceiling", unknown === UNPRICED_CALL_USD, String(unknown));

  const unpricedSearch = lineCostUsd(
    usage({ at: "2026-10-19", step: "research", route: "api-key", model: "mystery-model", web_search_calls: 3 }),
    BUILT_IN_PRICES,
  );
  check("an unpriced call that searched still pays for its searches", Math.abs(unpricedSearch - (UNPRICED_CALL_USD + 3 * WEB_SEARCH_CALL_USD)) < 1e-9, String(unpricedSearch));
}

console.log("\nAn unknown model is no way round it\n");
{
  const syncRoot = join(ROOT, "hosts", "mystery", "t");
  await mkdir(syncRoot, { recursive: true });
  // Eleven calls to a model the table has never heard of, none reporting tokens.
  const row = JSON.stringify({ at: "2026-10-19", step: "write", route: "api-key", model: "brand-new-model", prompt_tokens: null, completion_tokens: null, ok: true });
  await writeFile(join(syncRoot, "ai-usage.jsonl"), `${Array.from({ length: 11 }, () => row).join("\n")}\n`, "utf8");
  const b = await writingBudget(dirname(syncRoot), new Date("2026-10-19T02:00:00Z"));
  check("eleven unpriced calls count as five and a half dollars", Math.abs(b.spentUsd - 5.5) < 1e-9, String(b.spentUsd));
  check("and nothing with a cost is allowed after them", !allows(b, CALL_ESTIMATE_USD.answer) && b.remainingUsd === 0);
}

console.log("\nOne total for the host, across every profile\n");
{
  const host = join(ROOT, "hosts", "shared");
  const write = (slug: string, rows: Array<Record<string, unknown>>): Promise<void> =>
    mkdir(join(host, slug), { recursive: true }).then(() =>
      writeFile(join(host, slug, "ai-usage.jsonl"), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8"),
    );
  const row = (over: Record<string, unknown>): Record<string, unknown> => ({ at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, ...over });
  await write("danny", [row({}), row({ step: "score" })]);
  await write("friend", [row({ step: "research", web_search_calls: 2 }), row({ at: "2026-10-18" })]);
  await write("_unattributed", [row({})]);
  await mkdir(join(host, "never-used"), { recursive: true });
  await writeFile(join(host, "employment-hero-pages.json"), "{}", "utf8");
  const b = await writingBudget(host, new Date("2026-10-19T02:00:00Z"));
  check(
    "every profile's research and writing today counts, and nothing else",
    Math.abs(b.spentUsd - (0.8 + 0.8 + 2 * WEB_SEARCH_CALL_USD + 0.8)) < 1e-9,
    String(b.spentUsd),
  );
  check("one profile may use all of it: the room is the host's", Math.abs(b.remainingUsd - (5 - 2.42)) < 1e-9, String(b.remainingUsd));

  await write("torn", [row({}), { not: "a usage record" }, row({})]);
  const own = await throws(() => writingBudget(host, new Date("2026-10-19T02:00:00Z"), "torn"));
  check("a profile's own record that will not read stops its run, naming the line", own !== null && /torn/.test(own) && /line 2/.test(own), String(own));

  // Another account's record: it stops this run too (fail closed), and the
  // refusal reaches this account's run output, so it names nothing of it. The
  // detail goes to the operator's log, which no route serves.
  await mkdir(join(host, "other-secret"), { recursive: true });
  await writeFile(join(host, "other-secret", "ai-usage.jsonl"), `${JSON.stringify(row({}))}\n{"at":"2026-10-19","step":"wri SECRETWORD\n${JSON.stringify(row({}))}\n`, "utf8");
  await writeFile(join(host, "torn", "ai-usage.jsonl"), `${JSON.stringify(row({}))}\n`, "utf8");
  const theirs = await throws(() => writingBudget(host, new Date("2026-10-19T02:00:00Z"), "danny"));
  check("another account's record that will not read stops this account's run too", theirs !== null, String(theirs));
  check(
    "and the refusal names none of it: not the slug, the path, the line or its text",
    theirs !== null && !theirs.includes("other-secret") && !theirs.includes("SECRETWORD") && !/line \d/.test(theirs) && !theirs.includes(host),
    String(theirs),
  );
  check("it says another account's record could not be read", theirs !== null && /another account's record/.test(theirs), String(theirs));
  const logged = await readFile(join(host, USAGE_FAULTS_LOG), "utf8").catch(() => "");
  check("the detail is in the operator's log at the top of the sync root", /other-secret/.test(logged) && /line 2/.test(logged), logged);
  const unknown = await throws(() => writingBudget(host, new Date("2026-10-19T02:00:00Z"), null));
  check("with no profile on the context, every record is another account's", unknown !== null && !unknown.includes("other-secret"), String(unknown));
  await writeFile(join(host, "other-secret", "ai-usage.jsonl"), "", "utf8");
  const missingHost = await writingBudget(join(ROOT, "hosts", "no-such-host"), new Date("2026-10-19T02:00:00Z"));
  check("a sync root that does not exist is nothing spent", missingHost.spentUsd === 0);
}

console.log("\nA call is counted before it is sent\n");
{
  const host = join(ROOT, "hosts", "reserved");
  await mkdir(join(host, "t"), { recursive: true });
  const at = new Date("2026-10-19T02:00:00Z");
  const reservation = (call: string, usd: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    at: "2026-10-19", profile: "t", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: false, web_search_calls: null, call, reserved_usd: usd, ...over,
  });
  const answer = (call: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    at: "2026-10-19", profile: "t", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, web_search_calls: null, call, ...over,
  });
  const put = (rows: Array<Record<string, unknown>>): Promise<void> => writeFile(join(host, "t", "ai-usage.jsonl"), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");

  await put([reservation("a", 0.62)]);
  check("a call that got no answer counts at its maximum", Math.abs((await writingBudget(host, at)).spentUsd - 0.62) < 1e-9);
  await put([reservation("a", 0.62), answer("a")]);
  check("once its answer is recorded it counts as the answer, not the maximum", Math.abs((await writingBudget(host, at)).spentUsd - 0.8) < 1e-9, String((await writingBudget(host, at)).spentUsd));
  await put([reservation("a", 0.62), answer("a", { at: "2026-10-20" })]);
  check("an answer recorded after midnight still settles it: the reservation counts on neither day", (await writingBudget(host, at)).spentUsd === 0);
  await put([reservation("a", 0.62), answer("b")]);
  check("an answer for another call does not", Math.abs((await writingBudget(host, at)).spentUsd - (0.62 + 0.8)) < 1e-9);
  await put([reservation("a", 0.62, { step: "score" })]);
  check("a reservation for scoring is not the ceiling's", (await writingBudget(host, at)).spentUsd === 0);
}

console.log("\nAsking and reserving are one step\n");
{
  const sync = join(ROOT, "sync");
  const today = localDay(new Date());
  setUsageContext({ profile: "claims", step: "write" });
  await mkdir(join(sync, "claims"), { recursive: true });
  // $3.90 spent today. Room for one call expected at $0.60, reserved at $1.00.
  await writeFile(
    join(sync, "claims", "ai-usage.jsonl"),
    `${JSON.stringify({ at: today, profile: "claims", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 0, completion_tokens: 130_000, ok: true })}\n`,
    "utf8",
  );
  const route = { kind: "api-key", model: "gpt-5.5" };
  const claim = () => claimCall({ route, estimateUsd: 0.6, maxCostUsd: 1.0, what: "a test call" }, sync);
  const both = await Promise.all([claim(), claim()]);
  const granted = both.filter((c) => "call" in c);
  const refused = both.filter((c) => "refused" in c);
  check("two runs asking at once for the last of the room: exactly one gets it", granted.length === 1 && refused.length === 1, JSON.stringify(both));
  check("the other is told the ceiling has no room", refused.every((r) => "refused" in r && r.refused.startsWith(CEILING_REFUSAL_START)), JSON.stringify(refused));
  const after = await writingBudget(sync);
  check("the one granted is on the record at its maximum before anything is sent", Math.abs(after.spentUsd - 4.9) < 1e-9, String(after.spentUsd));

  const call = granted[0] !== undefined && "call" in granted[0] ? granted[0].call : "";
  await recordUsage(route, { prompt_tokens: 1000, completion_tokens: 1000 }, true, undefined, call);
  const settled = await writingBudget(sync);
  check("its answer settles it at what it cost", Math.abs(settled.spentUsd - (3.9 + (1000 * 5 + 1000 * 30) / 1_000_000)) < 1e-9, String(settled.spentUsd));
}

console.log("\nA record that cannot be written stops a call under the ceiling\n");
{
  const sync = join(ROOT, "sync");
  // A directory where the file should be: every append to it fails.
  await mkdir(join(sync, "unwritable", "ai-usage.jsonl"), { recursive: true });
  setUsageContext({ profile: "unwritable", step: "write" });
  const route = { kind: "api-key", model: "gpt-5.5" };
  const reserved = await throws(() => reserveUsage(route, 0.5));
  check("a reservation that cannot be written throws, and the call is not made", reserved !== null && /not made/.test(reserved), String(reserved));
  const settling = await throws(() => recordUsage(route, { prompt_tokens: 1, completion_tokens: 1 }, true, undefined, "some-call"));
  check("an answer under the ceiling that cannot be recorded throws: the run stops", settling !== null && /stop/.test(settling), String(settling));
  const quiet = console.error;
  console.error = () => undefined;
  const scoring = await throws(() => recordUsage(route, { prompt_tokens: 1, completion_tokens: 1 }, true));
  console.error = quiet;
  check("any other answer that cannot be recorded does not: metering never stops a night's scoring", scoring === null, String(scoring));
  await rm(join(sync, "unwritable"), { recursive: true, force: true });
}

console.log("\nThe stop\n");
{
  const budget = { day: "2026-10-19", ceilingUsd: 5, spentUsd: 4.4, remainingUsd: 0.6 };
  check("a call that fits is allowed", allows(budget, 0.5));
  check("a call that would pass the ceiling is refused", !allows(budget, 0.7));
  check("a call that lands exactly on the ceiling is allowed", allows({ ...budget, spentUsd: 4.5, remainingUsd: 0.5 }, 0.5));
  check("an estimate that is not a number is refused", !allows(budget, Number.NaN));
  check("a spent day refuses everything with a cost", !allows({ ...budget, spentUsd: 5, remainingUsd: 0 }, 0.15));
  check(
    "the estimates are the planned ones",
    CALL_ESTIMATE_USD.facts === 0.6 &&
      CALL_ESTIMATE_USD.notes === 0.3 &&
      CALL_ESTIMATE_USD.resume === 0.5 &&
      CALL_ESTIMATE_USD.letter === 0.4 &&
      CALL_ESTIMATE_USD.answer === 0.15,
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
