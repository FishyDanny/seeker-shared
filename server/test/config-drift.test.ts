// The two lists of judgement modes have to stay the same list.
//
// `server/src/settings.ts` writes `modelAccess` into config/seeker.json.
// `pipeline/src/config.ts` reads it. Neither imports the other -- the pipeline
// is a separate build that must run with no server present -- so the list of
// valid values exists twice. That is the arrangement `blockIds` has with
// `parseBlocks`, and CLAUDE.md records why it is only safe with something
// checking.
//
// Drift here is silent in the worst direction. Both sides coerce an unknown
// value to `api-key` rather than throwing, deliberately, because an absent
// field has to mean what every host did before the field existed. So a mode the
// server accepts and the pipeline does not produces no error anywhere: the
// settings page goes on reporting the mode somebody chose, and every run takes
// a different route. Nothing in a log would say so.
//
// The names are compared, not the documentation. Either side should be free to
// explain itself better without failing a test.

import { MODEL_ACCESS_MODES as SERVER_MODES, claudeCliCoverageFor as serverCliCoverage } from "../src/settings.js";
import {
  CONFIG as PIPELINE_CONFIG,
  MODEL_ACCESS_MODES as PIPELINE_MODES,
  coerceClaudeCli as pipelineCliModels,
  coerceClaudeCliProfiles as pipelineCliProfiles,
  coerceWritingBudget as pipelineWritingBudget,
} from "../../pipeline/src/config.js";
import { claudeCliRoute as pipelineCliRoute } from "../../pipeline/src/model-route.js";
import {
  CONFIG as SERVER_CONFIG,
  coerceClaudeCli as serverCliModels,
  coerceClaudeCliProfiles as serverCliProfiles,
  coerceWritingBudget as serverWritingBudget,
} from "../src/config.js";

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
console.log("The server and the pipeline agree on the judgement modes");
console.log("");

// The denominator. Two empty arrays agree perfectly, which is the failure shape
// docs/checks.md names and would make every line below hold by having nothing
// to compare.
check(
  "there are modes to compare at all",
  SERVER_MODES.length >= 2 && PIPELINE_MODES.length >= 2,
  `server ${String(SERVER_MODES.length)}, pipeline ${String(PIPELINE_MODES.length)}`,
);

const onlyServer = SERVER_MODES.filter((m) => !PIPELINE_MODES.includes(m));
const onlyPipeline = PIPELINE_MODES.filter((m) => !SERVER_MODES.includes(m));

check(
  "every mode the settings page can write, the pipeline accepts",
  onlyServer.length === 0,
  `the pipeline would reject: ${onlyServer.join(", ")}`,
);
check(
  "and the other way round",
  onlyPipeline.length === 0,
  `the settings page cannot write: ${onlyPipeline.join(", ")}`,
);

// The specific value this test was written for. Named rather than left implicit,
// because the whole point of the third mode is the host that has configured
// nothing, and that host is the one nobody is watching.
check(
  "the built-in router is one of them on both sides",
  SERVER_MODES.includes("local-router") && PIPELINE_MODES.includes("local-router"),
  `server ${SERVER_MODES.join("/")}, pipeline ${PIPELINE_MODES.join("/")}`,
);

// And the rule that must not be broken by adding to the list: an absent field
// still means `api-key`. CLAUDE.md states this outright -- defaulting to the
// safer-looking value is how a control switches itself off quietly, and the
// symptom would be a mailbox that stops being read while looking like a mailbox
// with no replies in it.
check(
  "api-key is still a mode, so an absent field still resolves to something real",
  SERVER_MODES.includes("api-key") && PIPELINE_MODES.includes("api-key"),
  `${SERVER_MODES.join("/")} | ${PIPELINE_MODES.join("/")}`,
);

// The daily ceiling on research and writing is read from the same file by both
// loaders. The pipeline enforces it; the server shows it. A bound that moved on
// one side only would let the screen say a figure the stop does not honour.
console.log("");
console.log("The server and the pipeline read the daily writing budget the same way");
console.log("");

check(
  "an absent value is five dollars on both sides",
  serverWritingBudget(undefined) === 5 && pipelineWritingBudget(undefined) === 5,
);
check(
  "and the two loaders read the same figure from config/seeker.json",
  SERVER_CONFIG.dailyWritingBudgetUsd === PIPELINE_CONFIG.dailyWritingBudgetUsd,
  `server ${String(SERVER_CONFIG.dailyWritingBudgetUsd)}, pipeline ${String(PIPELINE_CONFIG.dailyWritingBudgetUsd)}`,
);

const budgetProbes: unknown[] = [0, 0.5, 2.5, 5, 99.99, 100, -1, -0.01, 100.01, 250, Number.NaN, Infinity, "5", "", null, undefined, true, {}, []];
const budgetDisagree = budgetProbes.filter((v) => !Object.is(serverWritingBudget(v), pipelineWritingBudget(v)));
check(
  "both accept and refuse the same values",
  budgetDisagree.length === 0,
  `disagree on: ${budgetDisagree.map((v) => JSON.stringify(v) ?? String(v)).join(", ")}`,
);
check(
  "zero is a real ceiling (no research or writing), and a hundred is the top",
  serverWritingBudget(0) === 0 && pipelineWritingBudget(0) === 0 && serverWritingBudget(100) === 100 && pipelineWritingBudget(100) === 100,
);
check(
  "a value out of bounds falls back to the default rather than to a number nobody chose",
  serverWritingBudget(101) === 5 && pipelineWritingBudget(-1) === 5 && serverWritingBudget("20") === 5,
);

// Which profiles Danny's Claude subscription answers for, and with which
// models (23 October 2026). The pipeline resolves the route (`claudeCliRoute`);
// the server decides from the same two fields whether the button can make an
// application on a host with no key. Drift is silent in both directions: the
// page would refuse what the run could do, or offer what it cannot, and a
// reader that was looser than the pipeline's would put a friend's profile on
// the subscription as far as the page is concerned.
console.log("");
console.log("The server and the pipeline read the Claude CLI settings the same way");
console.log("");

const profileProbes: unknown[] = [undefined, null, "danny", 3, {}, [], ["danny"], [" danny ", "", "friend"], ["danny", 4, null], [""]];
const profilesDisagree = profileProbes.filter(
  (v) => JSON.stringify(serverCliProfiles(v)) !== JSON.stringify(pipelineCliProfiles(v)),
);
check("both read the allowlist alike", profilesDisagree.length === 0, `disagree on: ${profilesDisagree.map((v) => JSON.stringify(v)).join(", ")}`);
check("and absent or empty is nobody on both", serverCliProfiles(undefined).length === 0 && pipelineCliProfiles([]).length === 0);

// A step is an alias, as the Pi's file writes it, or `{ model, effort }`
// (23 October 2026). An effort outside the five levels is no effort, and a
// model outside the three aliases is no step, on both sides alike.
const modelProbes: unknown[] = [
  undefined,
  null,
  "opus",
  [],
  {},
  { score: "sonnet", research: "sonnet", write: "opus", review: "opus" },
  { score: "Sonnet", write: "gpt-5.5", review: "haiku", extra: "opus" },
  { research: 3, write: null },
  { score: { model: "haiku", effort: "medium" }, research: { model: "sonnet", effort: "medium" }, write: { model: "sonnet", effort: "medium" }, rewrite: { model: "haiku", effort: "medium" }, answer: { model: "haiku", effort: "low" }, review: { model: "sonnet", effort: "high" } },
  { score: { model: "haiku", effort: "turbo" }, research: { model: "sonnet", effort: "Medium" }, write: { model: "opus" }, review: { model: "opus", effort: 3 } },
  { score: { model: "gpt-5.5", effort: "low" }, research: { effort: "high" }, write: "haiku@medium", rewrite: ["haiku"], answer: { model: null } },
  { score: { model: "opus", effort: "xhigh" }, review: { model: "opus", effort: "max" }, other: { model: "haiku", effort: "low" } },
];
const modelsDisagree = modelProbes.filter((v) => JSON.stringify(serverCliModels(v)) !== JSON.stringify(pipelineCliModels(v)));
check("both read the models and efforts alike", modelsDisagree.length === 0, `disagree on: ${modelsDisagree.map((v) => JSON.stringify(v)).join(", ")}`);
check(
  "and the denominator: the Pi's settings read as four steps on both",
  Object.keys(serverCliModels(modelProbes[5])).length === 4 && Object.keys(pipelineCliModels(modelProbes[5])).length === 4,
);
check(
  "the arrangement reads as six steps, each with its effort, on both",
  Object.keys(serverCliModels(modelProbes[8])).length === 6 &&
    Object.values(serverCliModels(modelProbes[8])).every((s) => s?.effort !== null) &&
    JSON.stringify(serverCliModels(modelProbes[8])) === JSON.stringify(pipelineCliModels(modelProbes[8])),
);

const coverageProbes: Array<{ config: Record<string, unknown>; slug: string }> = [
  { config: {}, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: { score: "sonnet", research: "sonnet", write: "opus", review: "opus" } }, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: { score: "sonnet", research: "sonnet", write: "opus", review: "opus" } }, slug: "friend" },
  { config: { claudeCliProfiles: [], claudeCli: { write: "opus" } }, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: { write: "opus" } }, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: modelProbes[8] }, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: { score: { model: "haiku", effort: "medium" }, rewrite: "haiku" } }, slug: "danny" },
  { config: { claudeCliProfiles: ["danny"], claudeCli: { answer: { model: "haiku", effort: "low" } } }, slug: "danny" },
];
const STEPS = ["score", "research", "write", "rewrite", "answer", "review"] as const;
const coverageDisagree = coverageProbes.filter(({ config, slug }) => {
  const mine = serverCliCoverage(config, slug);
  const settings = { claudeCliProfiles: pipelineCliProfiles(config.claudeCliProfiles), claudeCli: pipelineCliModels(config.claudeCli) };
  return STEPS.some((step) => mine[step] !== (pipelineCliRoute(slug, step, settings) !== null));
});
check("the server's coverage is the pipeline's route, step by step", coverageDisagree.length === 0, JSON.stringify(coverageDisagree));
check("friend is covered for nothing", STEPS.every((step) => !serverCliCoverage(coverageProbes[2]?.config ?? {}, "friend")[step]));
const writeOnly = serverCliCoverage(coverageProbes[4]?.config ?? {}, "danny");
check(
  "a rewrite and an answer with no setting of their own take write's, and nothing else does",
  writeOnly.write && writeOnly.rewrite && writeOnly.answer && !writeOnly.score && !writeOnly.research && !writeOnly.review,
  JSON.stringify(writeOnly),
);
check("the six steps are compared, not four", Object.keys(writeOnly).length === STEPS.length, JSON.stringify(writeOnly));

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
