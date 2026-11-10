// Where "is the judgement left to the operator's Claude Code session?" is asked,
// and that it never stops prepare.
//
// Danny decided on 21 October 2026 that the key prepares each role's research,
// resume and letter unattended, capped at $5 a day, while his Claude Code
// session keeps the scoring. `judgementLeftToSession` is the one place ai-score.ts
// reads the setting: `judgementBy` in config/seeker.json (main, 12574ae), which
// falls back to `modelAccess` when absent. (score.ts reads it too, to write
// estimates rather than delegate.)
//
// The scratch config is the Pi's own shape since that day: `modelAccess:
// api-key`, so the mailbox keeps its small model, and `judgementBy:
// claude-code`. This holds that such a host spends nothing on scoring, a
// standalone review or letters, and still prepares; that the answer comes from
// `judgementBy` and not `modelAccess` (which says api-key here); that no second
// read of the setting in ai-score.ts can stop a prepare run, which is what main's
// own early return in `runAiScoring` would have done had the merge kept it; and
// that whether a host prepares (`preparesJustInTime`) does not depend on it.
//
// Nothing reaches the network: fetch is replaced and counted, and the prepare
// run is a dry run, which stops after it has passed every gate.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-judgement-"));
process.env.SEEKER_ROOT = root;
process.env.OPENAI_API_KEY = "test-key-not-real";
for (const name of ["SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC"]) delete process.env[name];

// Before any module reads the config: this host leaves judgement to the session
// and keeps the key for everything else, as the Pi does.
await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "seeker.json"),
  JSON.stringify({ modelAccess: "api-key", judgementBy: "claude-code" }),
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

const { CONFIG } = await import("../src/config.js");
const { judgementLeftToSession, runAiScoring } = await import("../src/ai-score.js");
const { preparesJustInTime } = await import("../src/research/fresh.js");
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
let fetches = 0;
globalThis.fetch = (async () => {
  fetches += 1;
  return new Response("refused by the test", { status: 400 });
}) as typeof fetch;

try {
  check(
    "the scratch config is the one read: the key for mail, the session for judgement",
    CONFIG.modelAccess === "api-key" && CONFIG.judgementBy === "claude-code",
    `modelAccess ${CONFIG.modelAccess}, judgementBy ${CONFIG.judgementBy}`,
  );
  // modelAccess says api-key here, so a function still reading it would say no.
  check("scoring is left to the session, read from judgementBy", judgementLeftToSession({}) && judgementLeftToSession({ prepare: false }));
  check("prepare never is", !judgementLeftToSession({ prepare: true }));
  check(
    "the setting passed in is the one obeyed",
    judgementLeftToSession({}, "claude-code") && !judgementLeftToSession({ prepare: true }, "claude-code"),
  );
  check("and on a host whose judgement is the key's, nothing is", !judgementLeftToSession({}, "api-key"));
  check("whether a host prepares does not depend on who judges", preparesJustInTime({ kind: "api-key" }));

  // One read of the setting in ai-score.ts, the default of judgementLeftToSession.
  // A second (main's early return, say) is a second door that can shut prepare.
  const source = await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ai-score.ts"), "utf8");
  const reads = source.match(/CONFIG\.judgementBy/g) ?? [];
  const modelAccessReads = source.match(/CONFIG\.modelAccess/g) ?? [];
  check(
    "ai-score.ts reads judgementBy once, and judges nothing by modelAccess",
    reads.length === 1 && modelAccessReads.length === 0,
    `judgementBy ${String(reads.length)}, modelAccess ${String(modelAccessReads.length)}`,
  );

  const profile = await loadProfile("j");
  const scoring = await quietly(() => runAiScoring(profile, { ids: ["role"], dryRun: false, rescore: false }));
  check("a scoring run sends nothing to a provider and says it skipped", fetches === 0 && /^skipped: scoring is left to the operator's Claude Code session/m.test(scoring), `${String(fetches)}\n${scoring}`);
  const review = await quietly(() => runAiScoring(profile, { review: true, ids: [], dryRun: false, rescore: false }));
  check("so does a standalone review", fetches === 0 && /^skipped: the document review/m.test(review), review);
  const letters = await quietly(() => runAiScoring(profile, { lettersOnly: true, ids: [], dryRun: false, rescore: false }));
  check("and the letters-only pass", fetches === 0 && /^skipped: cover letters/m.test(letters), letters);

  const prepared = await quietly(() => runAiScoring(profile, { prepare: true, ids: ["role"], dryRun: true, rescore: false }));
  check("prepare is not skipped: it passes every gate and reaches its dry run", !/skipped/.test(prepared) && /--dry-run, nothing was researched, written or reviewed/.test(prepared), prepared);
  check("and the dry run sent nothing", fetches === 0);
} finally {
  globalThis.fetch = saved;
}

await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
