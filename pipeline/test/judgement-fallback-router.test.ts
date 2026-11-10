// That `judgementFallbackTo: local-router` sends the fallback to the router, not the key.
//
// Danny asked on 23 October 2026 for the router this install runs itself
// (omniroute on the Pi) to answer when his Claude subscription is not, instead
// of the key. The scratch config is the Pi's shape with that one field added:
// `modelAccess: api-key` for the mailbox, `judgementBy: claude-code`, a
// thirty-minute fallback, and a key in the environment. The key being set must
// not decide it: `modelRoute` prefers a key wherever one is set, and that is
// exactly the preference this setting exists to override for the fallback.
//
// Held here: a fallback scoring run asks only the router; a fallback review is
// refused rather than run on the router (a judge that changes per call is not a
// judge, `reviewWaiting`); prepare is never a fallback; with no router named,
// the run says it skipped and sends nothing; and an absent or unknown setting
// still means the key, so no host changes by upgrading.
//
// Nothing reaches the network: fetch is replaced and every URL it is asked for
// is recorded.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

const root = await mkdtemp(join(tmpdir(), "seeker-fallback-router-"));
process.env.SEEKER_ROOT = root;
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_FALLBACK_AI_URL = "http://router.test/v1";
for (const name of ["SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "SEEKER_WRITER_MODEL"]) delete process.env[name];

await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "seeker.json"),
  JSON.stringify({
    modelAccess: "api-key",
    judgementBy: "claude-code",
    judgementFallbackMinutes: 30,
    judgementFallbackTo: "local-router",
  }),
  "utf8",
);
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "j", profiles: ["j"] }] }), "utf8");
const dir = join(root, "profiles", "j");
const sync = join(root, "sync", "j");
await mkdir(dir, { recursive: true });
for (const d of ["raw", "jobs", "resumes", "cover-letters"]) await mkdir(join(sync, d), { recursive: true });
await writeFile(
  join(dir, "USER.md"),
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "",
    "## Achievement Blocks",
    "",
    "### block:work-a",
    "",
    "- Role: Engineer — Example Co",
    "- Section: experience",
    "- Metrics (VERIFIED): Built a platform.",
    "",
  ].join("\n"),
  "utf8",
);
await writeFile(join(dir, "search.json"), JSON.stringify({ name: "j", label: "j", prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
await writeFile(join(sync, "raw", "role.json"), JSON.stringify({ id: "role", job_title: "Engineer", company: "Acme", body: "Build things.", scraped_at: new Date().toISOString() }), "utf8");
// The last sitting ended two hours ago: past the thirty-minute fallback.
await writeFile(
  join(sync, "claude-session.json"),
  JSON.stringify({ at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), event: "end", by: "claude-code:test" }),
  "utf8",
);

const { CONFIG, coerceJudgementFallbackTo } = await import("../src/config.js");
const { fallbackInstrument, runAiScoring } = await import("../src/ai-score.js");
const { modelRoute, routerRoute } = await import("../src/model-route.js");
const { loadProfile } = await import("../src/profile.js");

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

const saved = globalThis.fetch;
const asked: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
  asked.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  return new Response("refused by the test", { status: 400 });
}) as typeof fetch;

try {
  console.log("");
  console.log("The setting and the decision");
  check("the scratch config is the one read", CONFIG.judgementFallbackTo === "local-router" && CONFIG.judgementFallbackMinutes === 30, JSON.stringify(CONFIG));
  check("absent means the key, as the fallback did before", coerceJudgementFallbackTo(undefined) === "api-key");
  check("an unknown value means the key too", coerceJudgementFallbackTo("omniroute") === "api-key");
  check("a run the session answers is no fallback", fallbackInstrument("session", {}, "local-router") === null);
  check("prepare is never a fallback, so it stays on the key", fallbackInstrument("fallback", { prepare: true }, "local-router") === null);
  check("a fallback run goes where the setting says", fallbackInstrument("fallback", {}, "local-router") === "local-router");
  check("and to the key when it says the key", fallbackInstrument("fallback", {}, "api-key") === "api-key");

  console.log("");
  console.log("The routes");
  check("with a key set, the ordinary route is still the key", modelRoute("gpt-4o-mini")?.kind === "api-key");
  const router = routerRoute();
  check("the router route ignores the key", router?.kind === "local-router" && router.apiKey === "" && router.url === "http://router.test/v1/chat/completions", JSON.stringify(router));

  console.log("");
  console.log("A fallback run on a host with a key");
  const profile = await loadProfile("j");
  const scored = await quietly(() => runAiScoring(profile, { ids: ["role"], dryRun: false, rescore: false }));
  check("it says the router answers", /the router answers: the last Claude Code sitting ended/.test(scored), scored);
  check("it asked something", asked.length > 0, scored);
  check("and asked only the router", asked.every((u) => u.startsWith("http://router.test/")), asked.join(", "));
  check("never the provider the key is for", !asked.some((u) => u.includes("api.openai.com")), asked.join(", "));

  asked.length = 0;
  const reviewed = await quietly(() => runAiScoring(profile, { review: true, ids: [], dryRun: false, rescore: false }));
  check("a fallback review is refused on the router, not run", /review skipped: the reviewer needs a provider key/.test(reviewed), reviewed);
  check("and sends nothing", asked.length === 0, asked.join(", "));

  asked.length = 0;
  delete process.env.SEEKER_FALLBACK_AI_URL;
  const noRouter = await quietly(() => runAiScoring(profile, { ids: ["role"], dryRun: false, rescore: false }));
  check("with no router named, it skips and says why", /^skipped: the fallback is set to the router/m.test(noRouter), noRouter);
  check("rather than falling through to the key", asked.length === 0, asked.join(", "));
} finally {
  globalThis.fetch = saved;
}

await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
