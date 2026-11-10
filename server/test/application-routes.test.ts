// "Make my application": what the server decides before it spends, what it
// reads back, and the files it serves.
//
// The routes themselves sit in index.ts, which starts a server on import, so
// what is held here is everything they stand on: the blocker the page shows
// instead of a refused button, the day's spending read the way the pipeline's
// ceiling reads it, the pack record and the names it may serve, the note about
// the same employer, how a run's step and reason are read off its output, the
// paste route's request checks and rate limit, and the two child processes
// (`ingestAd`, `makeApplicationFor`) run for real, offline, against a scratch
// install. The route wiring that cannot be called from here is read as text,
// the way run-lock-busy.test.ts does.
//
// Every refusal is paired with the ordinary case succeeding, so a function that
// refused everything could not pass: the vacuous pass docs/checks.md names.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Set before any date is read, so the local day is Sydney's on every host.
process.env.TZ = "Australia/Sydney";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-application-routes-"));
process.env.SEEKER_ROOT = ROOT;
// The children this runs have no route to any model.
for (const name of ["OPENAI_API_KEY", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_RUN_ORIGIN"]) delete process.env[name];

const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });
await writeFile(
  join(ROOT, "profiles", "tester", "search.json"),
  JSON.stringify({ name: "tester", label: "tester", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# USER.md\n\n## Operator Profile\n\n- Name: Test Person\n", "utf8");

const { profileDirs } = await import("../src/profiles.js");
const { CONFIG } = await import("../src/config.js");
const pack = await import("../src/application-pack.js");
const budgets = await import("../src/writing-budget.js");
const runner = await import("../src/pipeline-run.js");
const { listHandovers } = await import("../src/handovers.js");
const { companyKey, titleKey } = await import("../src/ledger-keys.js");
const { acquireModelRunLock, modelRunHolder } = await import("../src/model-run-lock.js");
const { readPack } = await import("../../pipeline/src/application-pack.js");
const { NAMELESS_EMPLOYER: PIPELINE_NAMELESS } = await import("../../pipeline/src/apply/ledger.js");
const { isEstimate: pipelineIsEstimate } = await import("../../pipeline/src/scoring/instrument.js");
type DashboardJob = import("../src/store.js").DashboardJob;
type PackManifest = import("../src/application-pack.js").PackManifest;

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

const dirs = profileDirs("tester");
if (dirs === null) throw new Error("fixture slug did not resolve");

function job(over: Partial<DashboardJob> = {}): DashboardJob {
  return {
    id: "acme-analyst-1",
    job_title: "Graduate Data Analyst",
    company: "Acme Pty Ltd",
    url: "https://jobs.example/acme/1",
    date_found: "2026-10-20",
    fitness_score: 72,
    gap_analysis: "",
    talking_points: [],
    resume_path: "acme-analyst-1.pdf",
    status: "New Match",
    source_of_truth_blocks: ["block:work-a"],
    scored_by: "api-key:gpt-4.1",
    resume_ready: false,
    resume_source: "none",
    cover_letter_ready: false,
    ...over,
  };
}
const budget = { spent_usd: 1, ceiling_usd: 5 };

console.log("\nThe blocker the page shows instead of a button that is then refused\n");
{
  const blocked = pack.applicationBlocker(job({ fitness_score: 45, scored_by: "api-key:gpt-4.1" }), "api-key", budget);
  check("a 45 is blocked with the threshold named", blocked?.code === "below_threshold", JSON.stringify(blocked));
  check(
    "in the words the page shows: the threshold and the score",
    blocked?.detail === `Seeker writes a tailored resume for roles scoring ${String(CONFIG.tailorThreshold)} or more; this one scored 45.`,
    blocked?.detail,
  );
  check("a score at the threshold is not blocked", pack.applicationBlocker(job({ fitness_score: CONFIG.tailorThreshold }), "api-key", budget) === null);
  check("an ordinary scored role is not blocked at all", pack.applicationBlocker(job(), "api-key", budget) === null);
  check(
    "an estimate is not blocked: the run scores it first",
    pack.applicationBlocker(job({ fitness_score: 70, scored_by: "deterministic-lexical" }), "api-key", budget) === null,
  );
  check(
    "and not even when its estimate is far under the threshold",
    pack.applicationBlocker(job({ fitness_score: 12, scored_by: "deterministic-semantic" }), "api-key", budget) === null,
  );
  check("a score with no producer recorded is an estimate too", pack.applicationBlocker(job({ fitness_score: 12, scored_by: undefined }), "api-key", budget) === null);
  check("a spent budget blocks", pack.applicationBlocker(job({}), "api-key", { spent_usd: 5, ceiling_usd: 5 })?.code === "budget_spent");
  check("an overspent one too", pack.applicationBlocker(job({}), "api-key", { spent_usd: 5.4, ceiling_usd: 5 })?.code === "budget_spent");
  check("a budget with room is not a blocker", pack.applicationBlocker(job({}), "api-key", { spent_usd: 4.99, ceiling_usd: 5 }) === null);
  check("the router route blocks", pack.applicationBlocker(job({}), "local-router", budget)?.code === "no_provider_key");
  check("so does no route at all", pack.applicationBlocker(job({}), "none", budget)?.code === "no_provider_key");
  check("and the two are told apart", /built-in model/.test(pack.applicationBlocker(job({}), "local-router", budget)?.detail ?? "") && /no AI set up/.test(pack.applicationBlocker(job({}), "none", budget)?.detail ?? ""));
  check(
    "a host with no key is told so before the role is judged",
    pack.applicationBlocker(job({ fitness_score: 10, restricted: { rule: "x", evidence: "y" } }), "local-router", { spent_usd: 9, ceiling_usd: 5 })?.code === "no_provider_key",
  );

  const reserved = pack.applicationBlocker(job({ restricted: { rule: "identity:women-in-stem", evidence: "This role is open to women only." } }), "api-key", budget);
  check("a reserved role is blocked, with the ad's own sentence", reserved?.code === "restricted" && /open to women only/.test(reserved.detail), JSON.stringify(reserved));
  check(
    "a reserved role is blocked even when its score is an estimate",
    pack.applicationBlocker(job({ scored_by: "deterministic-lexical", restricted: { rule: "x", evidence: "reserved" } }), "api-key", budget)?.code === "restricted",
  );
  check("a role citing no evidence is blocked", pack.applicationBlocker(job({ source_of_truth_blocks: [] }), "api-key", budget)?.code === "no_evidence");
  check("but an estimate citing none is not: it has not been judged yet", pack.applicationBlocker(job({ source_of_truth_blocks: [], scored_by: "deterministic-lexical" }), "api-key", budget) === null);

  const letterThreshold = CONFIG.coverLetterThreshold;
  CONFIG.coverLetterThreshold = 80;
  try {
    const noLetter = pack.applicationBlocker(job({ fitness_score: 70 }), "api-key", budget);
    check("a role under the letter threshold is blocked: a pack needs a letter", noLetter?.code === "below_letter_threshold" && /scored 70/.test(noLetter.detail), JSON.stringify(noLetter));
  } finally {
    CONFIG.coverLetterThreshold = letterThreshold;
  }

  // The estimate rule is the pipeline's, copied.
  const probes = [undefined, "", "  ", "skill", "api-key:gpt-4.1", "local-router:auto/best-fast", "deterministic-lexical", "deterministic-semantic"];
  const unlike = probes.filter((p) => (pack.applicationBlocker(job({ fitness_score: 10, scored_by: p }), "api-key", budget) === null) !== pipelineIsEstimate(p));
  check("an estimate is whatever the pipeline calls one", unlike.length === 0, `differ on: ${unlike.map(String).join(", ")}`);
}

console.log("\nScoring left to the session: the page says so, where the run would refuse\n");
{
  const left = { scoringLeftToSession: true, ledger: null };
  const notLeft = { scoringLeftToSession: false, ledger: null };
  const code = (j: DashboardJob | null, context: typeof left): string => (j === null ? pack.blockerFor(null, "api-key", { budget: { ...budget, remaining_usd: 4, prices_note: null }, blocker: null }, context) : pack.applicationBlocker(j, "api-key", budget, context))?.code ?? "none";

  // The rule is the pipeline's, row for row: a role needs a score when it has no evaluation or its
  // score is an estimate, and only then does a session that scores stop the run.
  const probes: Array<string | undefined> = [undefined, "", "  ", "skill", "api-key:gpt-4.1", "local-router:auto/best-fast", "deterministic-lexical", "deterministic-semantic"];
  const rows = probes.map((p) => ({ p, expected: pipelineIsEstimate(p) }));
  check(
    "a role is stopped by it exactly when the pipeline would say it needs a score",
    rows.every(({ p, expected }) => (code(job({ fitness_score: 70, scored_by: p }), left) === "scoring_left_to_session") === expected),
    rows.map(({ p, expected }) => `${String(p)}:${String(expected)}:${code(job({ scored_by: p }), left)}`).join(" "),
  );
  check("and the table is not all one answer", rows.some((r) => r.expected) && rows.some((r) => !r.expected));
  check("a model-scored role is never stopped by it: preparing is not left to the session", code(job(), left) === "none" && code(job({ scored_by: "skill" }), left) === "none");
  check("a role that has no evaluation yet is stopped by it", code(null, left) === "scoring_left_to_session");
  check("with scoring not left to the session none of those is stopped", code(job({ scored_by: "deterministic-lexical" }), notLeft) === "none" && code(null, notLeft) === "none");
  check("the words say where to score it", /Claude Code session/.test(pack.applicationBlocker(job({ scored_by: "deterministic-lexical" }), "api-key", budget, left)?.detail ?? ""));
  check("a reserved role is told it is reserved before it is told to score it", code(job({ scored_by: "deterministic-lexical", restricted: { rule: "x", evidence: "reserved" } }), left) === "restricted");
  check("a host with no key is told so before that", pack.applicationBlocker(job({ scored_by: "deterministic-lexical" }), "none", budget, left)?.code === "no_provider_key");
  check("the threshold still stops a scored role whatever the session does", pack.applicationBlocker(job({ fitness_score: 20 }), "api-key", budget, left)?.code === "below_threshold");

  // The setting is read as the pipeline reads it: judgementBy, else modelAccess.
  const { resolveJudgementBy } = await import("../src/settings.js");
  const cases: Array<{ config: Record<string, unknown>; left: boolean }> = [
    { config: {}, left: false },
    { config: { modelAccess: "claude-code" }, left: true },
    { config: { judgementBy: "claude-code" }, left: true },
    { config: { judgementBy: "claude-code", modelAccess: "api-key" }, left: true },
    { config: { judgementBy: "api-key", modelAccess: "claude-code" }, left: false },
    { config: { judgementBy: "bogus", modelAccess: "claude-code" }, left: true },
    { config: { judgementBy: "local-router" }, left: false },
    { config: { modelAccess: "bogus" }, left: false },
  ];
  const ranHere = cases.map((c) => resolveJudgementBy(c.config) === "claude-code");
  check("the server reads each setting as expected", ranHere.every((r, i) => r === cases[i]?.left), ranHere.join());
  const aiScore = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pipeline", "src", "ai-score.ts")).href;
  const asked = await Promise.all(
    cases.map(async (c, i) => {
      const root = join(ROOT, "judgement", String(i));
      await mkdir(join(root, "config"), { recursive: true });
      await mkdir(join(root, "profiles"), { recursive: true });
      await writeFile(join(root, "config", "seeker.json"), JSON.stringify(c.config));
      const child = spawnSync(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", `import { judgementLeftToSession } from ${JSON.stringify(aiScore)}; console.log("answer:" + String(judgementLeftToSession({})));`],
        { env: { ...process.env, SEEKER_ROOT: root }, encoding: "utf8", cwd: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pipeline") },
      );
      return /answer:(true|false)/.exec(child.stdout)?.[1] ?? `no answer: ${child.stderr.slice(0, 200)}`;
    }),
  );
  check("and as the pipeline's own check does, case for case", asked.every((a, i) => a === String(cases[i]?.left)), asked.join());

  // Ruling D2 (22 October 2026): a session quiet past judgementFallbackMinutes
  // hands scoring to the key, so the page leaves nothing to the session then.
  // The server's rule is a mirror of make-application's (judgementLeftToSession
  // and judgementRoute), run here over the same files on both sides.
  const { scoringLeftToSessionFor } = await import("../src/settings.js");
  const NOW = new Date("2026-10-22T03:00:00Z");
  const sat = (minutesAgo: number): string => JSON.stringify({ at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), event: "end", by: "claude-code:x" });
  const routes: Array<{ name: string; config: Record<string, unknown>; heartbeat: string | null; left: boolean }> = [
    { name: "the key's host", config: { judgementBy: "api-key" }, heartbeat: sat(5), left: false },
    { name: "a session and no fallback", config: { judgementBy: "claude-code" }, heartbeat: null, left: true },
    { name: "a session that sat 12 minutes ago", config: { judgementBy: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: sat(12), left: true },
    { name: "exactly at the threshold", config: { judgementBy: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: sat(30), left: true },
    { name: "a session quiet for two hours", config: { judgementBy: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: sat(120), left: false },
    { name: "no sitting ever recorded", config: { judgementBy: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: null, left: false },
    { name: "a heartbeat that will not read", config: { judgementBy: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: "{ not json", left: false },
    { name: "a threshold out of bounds is never", config: { judgementBy: "claude-code", judgementFallbackMinutes: 0 }, heartbeat: sat(500), left: true },
    { name: "modelAccess alone hands it over", config: { modelAccess: "claude-code", judgementFallbackMinutes: 30 }, heartbeat: sat(500), left: false },
  ];
  const { readHeartbeat } = await import("../src/judgement-route.js");
  const judgementRoute = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pipeline", "src", "judgement-route.ts")).href;
  const here: boolean[] = [];
  const there: string[] = [];
  for (const [i, c] of routes.entries()) {
    const root = join(ROOT, "routes", String(i));
    const sync = join(root, "sync", "p");
    await mkdir(join(root, "config"), { recursive: true });
    await mkdir(join(root, "profiles"), { recursive: true });
    await mkdir(sync, { recursive: true });
    await writeFile(join(root, "config", "seeker.json"), JSON.stringify(c.config));
    if (c.heartbeat !== null) await writeFile(join(sync, "claude-session.json"), c.heartbeat);
    here.push(scoringLeftToSessionFor(c.config, await readHeartbeat(sync), NOW));
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `import { judgementLeftToSession } from ${JSON.stringify(aiScore)}; import { judgementRoute } from ${JSON.stringify(judgementRoute)}; ` +
          `const r = await judgementRoute(${JSON.stringify(sync)}, new Date(${JSON.stringify(NOW.toISOString())})); ` +
          `console.log("answer:" + String(judgementLeftToSession({}) && r.route === "session"));`,
      ],
      { env: { ...process.env, SEEKER_ROOT: root }, encoding: "utf8", cwd: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pipeline") },
    );
    there.push(/answer:(true|false)/.exec(child.stdout)?.[1] ?? `no answer: ${child.stderr.slice(0, 200)}`);
  }
  check("the server leaves scoring to the session exactly when expected", here.every((h, i) => h === routes[i]?.left), routes.map((r, i) => `${r.name}: ${String(here[i])}`).join(" | "));
  check("and exactly when make-application would, case for case", there.every((t, i) => t === String(here[i])), routes.map((r, i) => `${r.name}: ${there[i] ?? ""}`).join(" | "));
  check("and the table is not all one answer", routes.some((r) => r.left) && routes.some((r) => !r.left));
}

console.log("\nA role the ledger already records\n");
{
  const entry = (id: string, company: string, title: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: `e-${id}`,
    company_key: companyKey(company),
    title_key: titleKey(title),
    company,
    title,
    board: "seek",
    job_id: id,
    submitted_at: "2026-10-18T01:00:00.000Z",
    authorised_by: "operator",
    ...over,
  });
  const ledger = join(SYNC, "submission-ledger.json");
  await writeFile(
    ledger,
    JSON.stringify({
      version: 1,
      entries: [entry("sent-1", "Acme Pty Ltd", "Graduate Data Analyst - Sydney"), entry("sent-2", "Private Advertiser", "Graduate Engineer")],
    }),
  );
  const sent = async (id: string, company: string, title: string) => (await pack.ledgerBlocker(dirs, id, company, title))?.code ?? "none";
  check("a role whose id the ledger records is already sent", (await sent("sent-1", "Acme Pty Ltd", "Graduate Data Analyst - Sydney")) === "already_sent");
  check("so is the same employer and role under another id: a repost", (await sent("repost-of-1", "ACME Limited", "Graduate Data Analyst")) === "already_sent");
  check("another role at the employer is not", (await sent("other", "Acme Pty Ltd", "Senior Actuary")) === "none");
  check("the same role at another employer is not", (await sent("other", "Globex", "Graduate Data Analyst")) === "none");
  check("an advertiser that will not say who it is matches by id alone", (await sent("anon-2", "Private Advertiser", "Graduate Engineer")) === "none" && (await sent("sent-2", "Private Advertiser", "Graduate Engineer")) === "already_sent");
  check("the words say it was recorded and when", /recorded on 2026-10-18/.test((await pack.ledgerBlocker(dirs, "sent-1", "Acme", "x"))?.detail ?? ""), (await pack.ledgerBlocker(dirs, "sent-1", "Acme", "x"))?.detail);
  check("with no company or title given the id still matches", (await sent("sent-1", "", "")) === "already_sent" && (await sent("nobody", "", "")) === "none");

  await writeFile(ledger, "{ not json");
  const broken = await pack.ledgerBlocker(dirs, "sent-1", "Acme", "x");
  check("a ledger that will not read stops the run and is never read as empty", broken?.code === "ledger_unreadable", JSON.stringify(broken));
  check("without showing where it lives", !(broken?.detail ?? "").includes(ROOT));
  await rm(ledger);
  check("no ledger is nothing sent", (await sent("sent-1", "Acme Pty Ltd", "Graduate Data Analyst")) === "none");

  const stopped = { scoringLeftToSession: false, ledger: { code: "already_sent", detail: "sent" } };
  check("it leads the blockers: a sent role is told so before anything else", pack.applicationBlocker(job({ fitness_score: 10 }), "none", budget, stopped)?.code === "already_sent");
  check("and for an ad with no evaluation as well", pack.blockerFor(null, "none", { budget: null, blocker: { code: "budget_unreadable", detail: "x" } }, stopped)?.code === "already_sent");
}

console.log("\nWhich route the host would take, and the unreadable budget\n");
{
  const router = { configured: true, url: "http://router", model: "auto/best-fast" };
  const noRouter = { configured: false, url: null, model: null };
  const key = { present: true, fingerprint: "abcd", source: "environment" as const };
  const noKey = { present: false, fingerprint: null, source: "none" as const };
  check("a key is the api-key route even where a router is configured", pack.providerRouteKind({ key, router }) === "api-key");
  check("no key and a router is the router", pack.providerRouteKind({ key: noKey, router }) === "local-router");
  check("neither is none", pack.providerRouteKind({ key: noKey, router: noRouter }) === "none");

  // Danny's Claude subscription, through the CLI, for a profile it researches
  // and writes for (23 October 2026): the button works with no key, mirroring
  // `preparingRoute` in the pipeline.
  const both = { research: true, write: true };
  check("the CLI researching and writing is the claude-cli route, with no key", pack.providerRouteKind({ key: noKey, router }, both) === "claude-cli");
  check("and with a key as well: the CLI answers first", pack.providerRouteKind({ key, router }, both) === "claude-cli");
  check("research alone on the CLI, with a key to write: the key's route", pack.providerRouteKind({ key, router }, { research: true, write: false }) === "api-key");
  check("research alone on the CLI, with no key: nothing can write", pack.providerRouteKind({ key: noKey, router }, { research: true, write: false }) === "local-router");
  check("writing alone on the CLI, with no key: nothing can research", pack.providerRouteKind({ key: noKey, router: noRouter }, { research: false, write: true }) === "none");
  check("the CLI route is not refused for want of a key", pack.applicationBlocker(job(), "claude-cli", budget) === null);
  check("nor by a day whose dollars are spent: it spends none", pack.applicationBlocker(job(), "claude-cli", { spent_usd: 9, ceiling_usd: 5 }) === null);
  check(
    "nor by a record of dollars that cannot be read",
    pack.blockerFor(job(), "claude-cli", { budget: null, blocker: { code: "budget_unreadable", detail: "unreadable" } }) === null,
  );
  check("and the role is still judged", pack.applicationBlocker(job({ fitness_score: 5 }), "claude-cli", budget)?.code === "below_threshold");

  // What the AI page and the launchpad say is answering (review M10,
  // 23 October 2026): Danny's subscription through the CLI, for the profile
  // the page is about, before a key or the router, as the pipeline resolves it.
  const { judgementInForce } = await import("../src/settings.js");
  check("a profile the CLI scores for: Claude through the CLI is in force, before a key", judgementInForce("api-key", true, true, true) === "claude-cli");
  check("and with no key and no router", judgementInForce("api-key", false, false, true) === "claude-cli");
  check("another profile on the same host keeps the key", judgementInForce("api-key", true, true, false) === "api-key");
  check("or the router, with no key", judgementInForce("api-key", false, true, false) === "local-router");
  check("or nothing", judgementInForce("api-key", false, false, false) === "none");
  check("a person's own Claude, where that is the mode, is still said first", judgementInForce("claude-code", true, true, true) === "claude-code");

  // Re-review Minor 2 (23 October 2026): configured is not signed in. The CLI
  // is in force only where the server holds a token for it, checked for
  // presence and never read back.
  const { claudeCliSignedIn, claudeCliStatusFor, inForceForProfile } = await import("../src/settings.js");
  const TOKEN = "sk-ant-oat01-application-routes-not-real";
  check("a token in the environment is a sign-in", claudeCliSignedIn({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN }));
  check("none, an empty one (compose passes empty when .env has none) or blanks is not", !claudeCliSignedIn({}) && !claudeCliSignedIn({ CLAUDE_CODE_OAUTH_TOKEN: "" }) && !claudeCliSignedIn({ CLAUDE_CODE_OAUTH_TOKEN: "   " }));
  const cliConfig = { claudeCliProfiles: ["tester"], claudeCli: { score: "sonnet", write: "opus" } };
  const signedIn = claudeCliStatusFor(cliConfig, "tester", { CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  const unsigned = claudeCliStatusFor(cliConfig, "tester", {});
  check("configured and signed in", signedIn.scores && signedIn.signed_in, JSON.stringify(signedIn));
  check("configured with no sign-in", unsigned.scores && !unsigned.signed_in, JSON.stringify(unsigned));
  check("the status never carries the token", !JSON.stringify(signedIn).includes(TOKEN) && !JSON.stringify(signedIn).includes("oat01"));
  check("another profile is not configured for it", !claudeCliStatusFor(cliConfig, "friend", { CLAUDE_CODE_OAUTH_TOKEN: TOKEN }).scores);
  check("signed in: Claude through the CLI is in force", inForceForProfile("api-key", true, true, signedIn) === "claude-cli");
  check("no sign-in: what answers instead is in force, the key here", inForceForProfile("api-key", true, true, unsigned) === "api-key");
  check("or the router", inForceForProfile("api-key", false, true, unsigned) === "local-router");
  check("read for the host, with no profile, it never is", inForceForProfile("api-key", true, true, null) === "api-key");
  // A model and an effort per step (23 October 2026): the AI page reads a step
  // written as `{ model, effort }` as one the CLI answers, as the pipeline's
  // route does, and an effort it does not know still leaves the step answered.
  const effortConfig = { claudeCliProfiles: ["tester"], claudeCli: { score: { model: "haiku", effort: "medium" }, write: { model: "sonnet", effort: "turbo" } } };
  const withEffort = claudeCliStatusFor(effortConfig, "tester", { CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  check("a step with a model and an effort is one the CLI scores", withEffort.scores, JSON.stringify(withEffort));
  check("so the AI page says Claude through the CLI is in force", inForceForProfile("api-key", true, true, withEffort) === "claude-cli");
  check("a step whose model is not one of the three is not", !claudeCliStatusFor({ claudeCliProfiles: ["tester"], claudeCli: { score: { model: "gpt-5.5", effort: "low" } } }, "tester", { CLAUDE_CODE_OAUTH_TOKEN: TOKEN }).scores);
  // The server's own reading of an estimate, which the button's blockers use:
  // a score with an effort on its instrument is a model's score.
  const haikuScored = job({ scored_by: "claude-cli:claude-haiku-5-5@medium" });
  check(
    "a role Haiku scored at an effort is not sent back for scoring while the session is on duty",
    pack.applicationBlocker(haikuScored, "claude-cli", budget, { scoringLeftToSession: true, ledger: null }) === null,
    JSON.stringify(pack.applicationBlocker(haikuScored, "claude-cli", budget, { scoringLeftToSession: true, ledger: null })),
  );
  check("and its score rules apply to it", pack.applicationBlocker(job({ scored_by: "claude-cli:claude-haiku-5-5@medium", fitness_score: 5 }), "claude-cli", budget)?.code === "below_threshold");
  const indexText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts"), "utf8");
  const handler = (route: string): string => {
    const at = indexText.indexOf(`app.get("${route}"`);
    return at < 0 ? "" : indexText.slice(at, indexText.indexOf("\napp.", at + 1));
  };
  check("the AI page asks for the profile it shows", /readJudgement\(dirs\.slug\)/.test(handler("/api/settings")), handler("/api/settings").slice(0, 200));
  check("and so does the launchpad", /readJudgement\(dirs\.slug\)/.test(handler("/api/launchpad")), handler("/api/launchpad").slice(0, 200));
  const guideText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "setup-guide.ts"), "utf8");
  check("and the setup guide's AI step, which says what answers it", /readJudgement\(slug\)/.test(guideText) && /inForce === "claude-cli"/.test(guideText));
  check("the launchpad tells the page when the CLI has no sign-in", /claude_cli_unsigned:/.test(handler("/api/launchpad")));
  check("and the setup guide says it, with what answers instead", /cliUnsigned/.test(guideText) && /no sign-in/.test(guideText) && /answers instead/.test(guideText));

  const unreadable = { budget: null, blocker: { code: "budget_unreadable", detail: "unreadable" } };
  check("with no figures the role is still judged first", pack.blockerFor(job({ fitness_score: 5 }), "api-key", unreadable)?.code === "below_threshold");
  check("and an unreadable record is what is said when nothing else is wrong", pack.blockerFor(job(), "api-key", unreadable)?.code === "budget_unreadable");
  check("a readable one with room blocks nothing", pack.blockerFor(job(), "api-key", { budget: { ...budget, remaining_usd: 4, prices_note: null }, blocker: null }) === null);
  check("an ad with no evaluation yet is judged on the key and the day only", pack.blockerFor(null, "api-key", { budget: { ...budget, remaining_usd: 4, prices_note: null }, blocker: null }) === null);
  check("and is blocked without a key", pack.blockerFor(null, "none", { budget: { ...budget, remaining_usd: 4, prices_note: null }, blocker: null })?.code === "no_provider_key");
  check("and by a spent day", pack.blockerFor(null, "api-key", { budget: { spent_usd: 5, ceiling_usd: 5, remaining_usd: 0, prices_note: null }, blocker: null })?.code === "budget_spent");
}

console.log("\nThe run spends the model, and is named for its role\n");
{
  check("the run name carries the role", runner.applicationRunName("acme") === "make_application:acme");
  check("the run name spends the model", runner.usesModel(runner.applicationRunName("acme")));
  check("so does the letter run it sits beside", runner.usesModel(runner.letterRunName("acme")));
  check("a step that does not is still not counted", !runner.usesModel("validate") && !runner.usesModel("render_resumes"));
}

console.log("\nA file is served only if the pack lists it\n");
{
  const manifest: PackManifest = {
    id: "acme",
    company: "Acme",
    role: "Analyst",
    made_at: "2026-10-21T00:00:00.000Z",
    made_by: "api-key:gpt-5.5",
    research_digest: null,
    apply_url: "",
    files: [
      { name: "JD.txt", kind: "jd", bytes: 10 },
      { name: "Application answers.md", kind: "answers", bytes: 10 },
      { name: "Sam-Example-Analyst-Acme.pdf", kind: "resume-pdf", bytes: 10 },
    ],
  };
  check("a listed file is allowed", pack.packFileAllowed(manifest, "JD.txt"));
  check("including one with spaces in its name", pack.packFileAllowed(manifest, "Application answers.md"));
  check("a traversal is not", !pack.packFileAllowed(manifest, "../jobs/acme.json"));
  check("nor one that only ends in a listed name", !pack.packFileAllowed(manifest, "../JD.txt") && !pack.packFileAllowed(manifest, "x/JD.txt") && !pack.packFileAllowed(manifest, "x\\JD.txt"));
  check("a name not listed is not", !pack.packFileAllowed(manifest, "USER.md"));
  check("a name must match exactly, case included", !pack.packFileAllowed(manifest, "jd.txt") && !pack.packFileAllowed(manifest, "JD.txt "));
  check("the pack's own record is not a document", !pack.packFileAllowed(manifest, "pack.json"));
  check("nor is the mark of a run in progress", !pack.packFileAllowed(manifest, "pending.json"));
  check(
    "not even if a record claimed to list them",
    !pack.packFileAllowed({ ...manifest, files: [...manifest.files, { name: "pending.json", kind: "jd", bytes: 1 }, { name: "pack.json", kind: "jd", bytes: 1 }] }, "pending.json") &&
      !pack.packFileAllowed({ ...manifest, files: [...manifest.files, { name: "pack.json", kind: "jd", bytes: 1 }] }, "pack.json"),
  );
  check("an empty name is not", !pack.packFileAllowed(manifest, ""));
}

// --- the pack on disk --------------------------------------------------------------------

/** A pack record as the pipeline writes one. */
function record(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    company: "Acme Pty Ltd",
    role: "Graduate Data Analyst",
    made_at: "2026-10-20T01:00:00.000Z",
    made_by: "api-key:gpt-5.5",
    research_digest: "abc123",
    apply_url: "https://acme.example/apply",
    files: [
      { name: "JD.txt", kind: "jd", bytes: 12 },
      { name: "Sam-Example-Graduate-Data-Analyst-Acme.pdf", kind: "resume-pdf", bytes: 99 },
    ],
    ...over,
  };
}
async function putPack(id: string, over: Record<string, unknown> = {}): Promise<void> {
  const dir = join(SYNC, "applications", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "pack.json"), `${JSON.stringify(record(id, over), null, 2)}\n`);
}

console.log("\nThe pack on file\n");
{
  const hold = await import("../src/held.js");
  check("the hold's reader and the page's reader do not share a name", typeof hold.readHoldPack === "function" && !("readPackOnServer" in hold) && typeof pack.readPackOnServer === "function");
  check("no applications directory is no pack", (await pack.readPackOnServer(dirs, "acme")) === null);
  check("and no packs", JSON.stringify(await pack.listPacksOnServer(dirs)) === JSON.stringify({ packs: [], unreadable: [] }));

  await putPack("acme");
  const read = await pack.readPackOnServer(dirs, "acme");
  check("a pack is read whole, files included", read?.id === "acme" && read.files.length === 2 && read.made_by === "api-key:gpt-5.5" && read.research_digest === "abc123", JSON.stringify(read));
  const theirs = await readPack(SYNC, "acme");
  check("and is the record the pipeline reads", JSON.stringify(read) === JSON.stringify(theirs), JSON.stringify(theirs));
  check("an id that is not a job id is no pack", (await pack.readPackOnServer(dirs, "../acme")) === null);

  await putPack("lists-its-mark", { files: [{ name: "pending.json", kind: "jd", bytes: 1 }] });
  check("a pack that lists pending.json is not a pack record: it throws", (await throws(() => pack.readPackOnServer(dirs, "lists-its-mark"))) !== null);
  await putPack("lists-itself", { files: [{ name: "pack.json", kind: "jd", bytes: 1 }] });
  check("nor one that lists its own record", (await throws(() => pack.readPackOnServer(dirs, "lists-itself"))) !== null);
  await putPack("walks-out", { files: [{ name: "../jobs/acme.json", kind: "jd", bytes: 1 }] });
  check("nor one that lists a path", (await throws(() => pack.readPackOnServer(dirs, "walks-out"))) !== null);
  await mkdir(join(SYNC, "applications", "broken"), { recursive: true });
  await writeFile(join(SYNC, "applications", "broken", "pack.json"), "{ not json");
  check("a record that will not parse throws, and never reads as no pack", (await throws(() => pack.readPackOnServer(dirs, "broken"))) !== null);
  await putPack("other-id", { id: "somebody-else" });
  check("a record naming another role throws", (await throws(() => pack.readPackOnServer(dirs, "other-id"))) !== null);

  await mkdir(join(SYNC, "applications", "mark-only"), { recursive: true });
  await writeFile(join(SYNC, "applications", "mark-only", "pending.json"), "{}");
  await putPack("older", { made_at: "2026-10-01T00:00:00.000Z" });
  await putPack("newest", { made_at: "2026-10-21T00:00:00.000Z" });
  const listed = await pack.listPacksOnServer(dirs);
  check("the list is newest first", listed.packs.map((p) => p.id).join() === "newest,acme,older", listed.packs.map((p) => p.id).join());
  check("a record that will not read is named, not dropped", listed.unreadable.sort().join() === "broken,lists-its-mark,lists-itself,other-id,walks-out", listed.unreadable.join());
  check("a directory holding only a mark is no pack", !listed.packs.some((p) => p.id === "mark-only") && !listed.unreadable.includes("mark-only"));
  for (const id of ["acme", "lists-its-mark", "lists-itself", "walks-out", "broken", "other-id", "mark-only", "older", "newest"]) {
    await rm(join(SYNC, "applications", id), { recursive: true, force: true });
  }
}

console.log("\nThe day's spending, read as the pipeline's ceiling reads it\n");
{
  const syncRoot = join(ROOT, "hosts", "budget", "budget");
  await mkdir(syncRoot, { recursive: true });
  const lines = [
    { at: "2026-10-19", step: "score", route: "api-key", model: "gpt-4.1", prompt_tokens: 1_000_000, completion_tokens: 100_000, ok: true },
    { at: "2026-10-19", step: "research", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true, web_search_calls: 4 },
    { at: "2026-10-19", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-10-19", step: "write", route: "local-router", model: "auto/best-fast", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-10-19", step: "review", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
    { at: "2026-10-18", step: "write", route: "api-key", model: "gpt-5.5", prompt_tokens: 100_000, completion_tokens: 10_000, ok: true },
  ];
  await writeFile(join(syncRoot, "ai-usage.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

  // 02:00 UTC on the 19th is 13:00 in Sydney on the 19th.
  const today = await budgets.writingBudgetToday(dirname(syncRoot), new Date("2026-10-19T02:00:00Z"));
  check("only research and writing today are counted, an unpriced call at the unpriced amount", Math.abs(today.spent_usd - (0.84 + 0.5)) < 1e-9, String(today.spent_usd));
  check("the ceiling is the configured one", today.ceiling_usd === CONFIG.dailyWritingBudgetUsd);
  const early = await budgets.writingBudgetToday(dirname(syncRoot), new Date("2026-10-18T22:30:00Z"));
  check("22:30 UTC on the 18th is the morning of the 19th in Sydney", Math.abs(early.spent_usd - today.spent_usd) < 1e-9, String(early.spent_usd));
  const yesterday = await budgets.writingBudgetToday(dirname(syncRoot), new Date("2026-10-18T05:00:00Z"));
  check("the day before counts only its own line", Math.abs(yesterday.spent_usd - 0.8) < 1e-9, String(yesterday.spent_usd));
  check("the steps it counts are research and write", budgets.CEILING_STEPS.join() === "research,write");

  const none = join(ROOT, "hosts", "never-used", "never-used");
  await mkdir(none, { recursive: true });
  check("an absent record is nothing spent", (await budgets.writingBudgetToday(dirname(none), new Date("2026-10-19T02:00:00Z"))).spent_usd === 0);

  const good = JSON.stringify(lines[1]);
  const torn = join(ROOT, "hosts", "torn", "torn");
  await mkdir(torn, { recursive: true });
  await writeFile(join(torn, "ai-usage.jsonl"), `${good}\n{"at":"2026-10-19","step":"wri`);
  check("a last line cut short is a call in progress, and the lines before it count", Math.abs((await budgets.writingBudgetToday(dirname(torn), new Date("2026-10-19T02:00:00Z"))).spent_usd - 0.84) < 1e-9);

  const middle = join(ROOT, "hosts", "middle", "middle");
  await mkdir(middle, { recursive: true });
  await writeFile(join(middle, "ai-usage.jsonl"), `${good}\n{ not json\n${good}\n`);
  check("a line in the middle that will not parse stops the work", (await throws(() => budgets.writingBudgetToday(dirname(middle), new Date("2026-10-19T02:00:00Z")))) !== null);
  const notARecord = join(ROOT, "hosts", "not-a-record", "not-a-record");
  await mkdir(notARecord, { recursive: true });
  await writeFile(join(notARecord, "ai-usage.jsonl"), `${good}\n{"step":"write"}\n${good}\n`);
  check("so does one that parses and is not a usage record", (await throws(() => budgets.writingBudgetToday(dirname(notARecord), new Date("2026-10-19T02:00:00Z")))) !== null);
  const dir = join(ROOT, "hosts", "dir-record", "dir-record");
  await mkdir(join(dir, "ai-usage.jsonl"), { recursive: true });
  check("and so does a directory where the record should be", (await throws(() => budgets.writingBudgetToday(dirname(dir), new Date("2026-10-19T02:00:00Z")))) !== null);

  // The parsed record is kept between asks, and must never outlive a change to the file.
  {
    const at = new Date("2026-10-19T02:00:00Z");
    const first = await budgets.writingBudgetToday(dirname(syncRoot), at);
    const again = await budgets.writingBudgetToday(dirname(syncRoot), at);
    check("asked twice, the answer is the same", first.spent_usd === again.spent_usd);
    await appendFile(join(syncRoot, "ai-usage.jsonl"), `${JSON.stringify({ at: "2026-10-19", step: "write", route: "api-key", model: "mystery-model", prompt_tokens: null, completion_tokens: null, ok: true })}\n`);
    const grown = await budgets.writingBudgetToday(dirname(syncRoot), at);
    check("a line appended since is counted at once", Math.abs(grown.spent_usd - first.spent_usd - 0.5) < 1e-9, `${String(first.spent_usd)} -> ${String(grown.spent_usd)}`);
    await writeFile(join(syncRoot, "ai-usage.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
    check("and the file put back is read back, not remembered", Math.abs((await budgets.writingBudgetToday(dirname(syncRoot), at)).spent_usd - first.spent_usd) < 1e-9);

    const broken = join(ROOT, "hosts", "broken-after-good", "broken-after-good");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "ai-usage.jsonl"), `${good}\n`);
    const fine = await budgets.writingBudgetToday(dirname(broken), at);
    await writeFile(join(broken, "ai-usage.jsonl"), `${good}\n{ not json\n${good}\n`);
    check("a file that was readable and no longer is stops the work: the earlier answer is not kept", fine.spent_usd > 0 && (await throws(() => budgets.writingBudgetToday(dirname(broken), at))) !== null);
    check("and it keeps stopping it on the next ask", (await throws(() => budgets.writingBudgetToday(dirname(broken), at))) !== null);
  }

  // What the page is given.
  const reading = await pack.readBudget(dirname(syncRoot), "budget", new Date("2026-10-19T02:00:00Z"));
  check("the page's figures are the same, with what is left", reading.budget !== null && Math.abs(reading.budget.spent_usd - 1.34) < 1e-9 && Math.abs(reading.budget.remaining_usd - (CONFIG.dailyWritingBudgetUsd - 1.34)) < 1e-9 && reading.blocker === null, JSON.stringify(reading));
  check("with no note while the built-in prices are the only ones", reading.budget?.prices_note === null);
  const bad = await pack.readBudget(dirname(middle), "middle", new Date("2026-10-19T02:00:00Z"));
  check("an unreadable record gives no figures and says why", bad.budget === null && bad.blocker?.code === "budget_unreadable", JSON.stringify(bad));
  check("without showing the path it lives at", !(bad.blocker?.detail ?? "").includes(ROOT) && !(bad.blocker?.detail ?? "").includes("middle"));
  check("naming the line of the person's own record to delete or repair", /line 2 of your record/.test(bad.blocker?.detail ?? "") && /delete or repair/.test(bad.blocker?.detail ?? ""), bad.blocker?.detail);

  // The ceiling is the host's: another profile's torn record stops this one too,
  // and the page says so without saying whose it is.
  const shared = join(ROOT, "hosts", "shared");
  await mkdir(join(shared, "budget"), { recursive: true });
  await mkdir(join(shared, "someone-else"), { recursive: true });
  await writeFile(join(shared, "budget", "ai-usage.jsonl"), `${good}\n`);
  await writeFile(join(shared, "someone-else", "ai-usage.jsonl"), `${good}\n{ not json\n${good}\n`);
  const theirs = await pack.readBudget(shared, "budget", new Date("2026-10-19T02:00:00Z"));
  check("another account's unreadable record stops this account's work too", theirs.budget === null && theirs.blocker?.code === "budget_unreadable", JSON.stringify(theirs));
  check(
    "naming nothing of it: not whose it is, nor its line, nor its text",
    /another account's record/.test(theirs.blocker?.detail ?? "") &&
      !(theirs.blocker?.detail ?? "").includes("someone-else") &&
      !/line \d/.test(theirs.blocker?.detail ?? "") &&
      !(theirs.blocker?.detail ?? "").includes("not json"),
    theirs.blocker?.detail,
  );
  await writeFile(join(shared, "someone-else", "ai-usage.jsonl"), `${good}\n`);
  const together = await pack.readBudget(shared, "budget", new Date("2026-10-19T02:00:00Z"));
  check("and the figure is the host's: both profiles' spending together", Math.abs((together.budget?.spent_usd ?? 0) - 2 * 0.84) < 1e-6, JSON.stringify(together.budget));

  await writeFile(join(ROOT, "config", "usage-prices.json"), JSON.stringify({ "gpt-5.5": { input: 1, output: 1 } }));
  const overridden = await pack.readBudget(dirname(syncRoot), "budget", new Date("2026-10-19T02:00:00Z"));
  check(
    "when config/usage-prices.json overrides a price the page says the limit still counts the built-in ones",
    /built-in prices/.test(overridden.budget?.prices_note ?? "") && /usage-prices\.json/.test(overridden.budget?.prices_note ?? ""),
    overridden.budget?.prices_note ?? "none",
  );
  check("and the figure is still the built-in one, not the override's", Math.abs((overridden.budget?.spent_usd ?? 0) - 1.34) < 1e-9, String(overridden.budget?.spent_usd));
  await rm(join(ROOT, "config", "usage-prices.json"));
}

console.log("\nThe same employer in the last fortnight\n");
{
  const now = new Date("2026-10-21T02:00:00Z");
  const day = (daysAgo: number): string => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
  const entry = (n: string, companyKey: string, company: string, daysAgo: number | null, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: `e${n}`,
    company_key: companyKey,
    title_key: "role",
    company,
    title: `Role ${n}`,
    board: "seek",
    job_id: `job-${n}`,
    submitted_at: daysAgo === null ? "not a date" : day(daysAgo),
    authorised_by: "operator",
    ...over,
  });
  await writeFile(
    join(SYNC, "submission-ledger.json"),
    JSON.stringify({
      version: 1,
      entries: [
        entry("1", "acme", "Acme Pty Ltd", 3),
        entry("2", "acme", "Acme Pty Ltd", 20),
        entry("3", "globex", "Globex", 2),
        entry("4", "acme", "Acme Pty Ltd", null),
        entry("5", "acme", "Acme Pty Ltd", 1, { job_id: "this-role" }),
        entry("6", "private advertiser", "Private Advertiser", 1),
      ],
    }),
  );
  await putPack("p-recent", { company: "ACME Limited", role: "Junior Analyst", made_at: day(2) });
  await putPack("p-old", { company: "Acme", made_at: day(30) });
  await putPack("p-other", { company: "Initech", made_at: day(1) });
  await putPack("this-role", { company: "Acme", made_at: day(1) });

  const notes = await pack.sameEmployer(dirs, "Acme Pty Ltd", now, "this-role");
  const whats = notes.map((n) => n.what).join(" | ");
  check("a send to the employer inside the fortnight is listed", notes.some((n) => /Role 1/.test(n.what) && n.when === day(3).slice(0, 10)), whats);
  check("and a pack made for it, however the name is written", notes.some((n) => /Junior Analyst/.test(n.what)), whats);
  check("one older than the fortnight is not", !notes.some((n) => /Role 2/.test(n.what)) && !notes.some((n) => n.when === day(30).slice(0, 10)), whats);
  check("another employer's is not", !notes.some((n) => /Role 3|Initech/.test(n.what)), whats);
  check("an entry that cannot be dated counts, as in the pipeline", notes.some((n) => /Role 4/.test(n.what) && n.when === ""), whats);
  check("the role asked about keeps its own send in the note: the page must not hide it", notes.some((n) => /Role 5/.test(n.what) && n.when === day(1).slice(0, 10)), whats);
  check("but its own pack is left out of the note, the page shows that itself", notes.length === 4 && !notes.some((n) => /Made for you.*Graduate Data Analyst/.test(n.what)), `${String(notes.length)}: ${whats}`);
  check("newest first, the undated last", notes.map((n) => n.when).join() === `${day(1).slice(0, 10)},${day(2).slice(0, 10)},${day(3).slice(0, 10)},`, notes.map((n) => n.when).join());
  check("without the exception the role's own pack is listed too", (await pack.sameEmployer(dirs, "Acme", now)).some((n) => /Made for you.*Graduate Data Analyst/.test(n.what)));
  check("an employer that will not say who it is matches nothing", (await pack.sameEmployer(dirs, "Private Advertiser", now)).length === 0);
  check("and an empty name matches nothing", (await pack.sameEmployer(dirs, "", now)).length === 0);

  const source = PIPELINE_NAMELESS.source;
  check("the nameless rule is the pipeline's", pack.NAMELESS_EMPLOYER.source === source, `${pack.NAMELESS_EMPLOYER.source} / ${source}`);

  // A run in progress counts while its run holds the lock.
  const lock = await acquireModelRunLock(SYNC, "make-application (test)");
  try {
    await mkdir(join(SYNC, "applications", "making"), { recursive: true });
    await writeFile(
      join(SYNC, "applications", "making", "pending.json"),
      JSON.stringify({ id: "making", company: "Initech Pty Ltd", made_at: now.toISOString(), run_since: (await modelRunHolder(SYNC))?.since ?? "" }),
    );
    const making = await pack.sameEmployer(dirs, "Initech", now);
    check("an application being made now is listed", making.some((n) => /being made for you now/.test(n.what)) && making.some((n) => /Role|Made for you/.test(n.what)), JSON.stringify(making));
  } finally {
    await lock.release();
  }

  await writeFile(join(SYNC, "submission-ledger.json"), "{ not json");
  const hidden = await pack.sameEmployer(dirs, "Acme", now);
  check("a ledger that will not read is said, never read as empty", hidden.some((n) => /ledger could not be read/.test(n.what)), JSON.stringify(hidden));
  check("and the packs are still listed beside it", hidden.some((n) => /Junior Analyst/.test(n.what)));
  await rm(join(SYNC, "submission-ledger.json"));
  check("no ledger at all is simply no sends", !(await pack.sameEmployer(dirs, "Globex", now)).length);
  for (const id of ["acme", "p-recent", "p-old", "p-other", "this-role", "making"]) await rm(join(SYNC, "applications", id), { recursive: true, force: true });
}

console.log("\nReading a run: its step, and why it stopped\n");
{
  check("the step is the last step: line", pack.lastStep("step: score\n  scored\nstep: research\n  reading acme.example\n") === "research");
  check("a run that has printed none is at no step", pack.lastStep("warming up\n") === null && pack.lastStep("") === null);
  check("a step line with a carriage return is read", pack.lastStep("step: letter\r\n") === "letter");
  check("text that merely mentions a step is not one", pack.lastStep("the next step: pack\n") === null);

  const stderr = "make-application: it scored 45, under the tailoring threshold of 60\n(node:1) ExperimentalWarning: something about tsx\n";
  check("the reason is found by its prefix, not its position", pack.runReason(stderr) === "it scored 45, under the tailoring threshold of 60", String(pack.runReason(stderr)));
  check("the last such line is the verdict", pack.runReason("make-application: first\nmake-application: second\nnoise\n") === "second");
  check("the lock's refusal is a reason too", /another run that uses the AI/.test(pack.runReason("[make-application] another run that uses the AI is already going for tester: ai-score, since 2026\n") ?? ""));
  check("a run that printed no reason has none", pack.runReason("(node:1) ExperimentalWarning: x\n") === null && pack.runReason("") === null);
  check("another script's prefix is not this one's", pack.runReason("ai-score: no route\n") === null);
  check("a reason in the middle of CRLF output is found", pack.runReason("make-application: no advertisement\r\nwarning\r\n") === "no advertisement");
  check("the tail kept is the end", pack.keepTail("abcdef", 3) === "def" && pack.keepTail("abc", 3) === "abc");
  check("a run record keeps at most 20 000 characters of each stream", pack.RUN_OUTPUT_LIMIT === 20_000 && pack.keepTail("x".repeat(50_000)).length === 20_000 && pack.keepTail("x".repeat(500)).length === 500);

  // When there is no reason of the script's own, what is shown is the first readable line, with no path in it.
  check("a path the child printed is not shown (Windows)", !/Users|Program Files/.test(pack.reasonFromOutput("could not start make-application.ts: spawn C:\\Program Files\\nodejs\\node.exe ENOENT")), pack.reasonFromOutput("could not start make-application.ts: spawn C:\\Program Files\\nodejs\\node.exe ENOENT"));
  check("nor one on a Linux host", !/\/home\/pi/.test(pack.reasonFromOutput("Error: ENOENT: no such file or directory, open '/home/pi/seeker/sync/danny/raw/x.json'")), pack.reasonFromOutput("Error: ENOENT: no such file or directory, open '/home/pi/seeker/sync/danny/raw/x.json'"));
  check("but the sentence around it is", /no such file or directory/.test(pack.reasonFromOutput("Error: ENOENT: no such file or directory, open '/home/pi/seeker/sync/danny/raw/x.json'")));
  check("only the first readable line, not the output", pack.reasonFromOutput("the first thing that went wrong\nat main (C:\\repo\\x.ts:1:1)\nthe second thing\n") === "the first thing that went wrong", pack.reasonFromOutput("the first thing that went wrong\nat main (C:\\repo\\x.ts:1:1)\nthe second thing\n"));
  check("a stack frame is not a reason", !/at main/.test(pack.reasonFromOutput("    at main (C:\\repo\\x.ts:1:1)\nreal reason here\n")));
  check("a link is not taken for a path", pack.redactPaths("see https://acme.example/jobs/12 and C:\\x\\y.ts") === "see https://acme.example/jobs/12 and <path>", pack.redactPaths("see https://acme.example/jobs/12 and C:\\x\\y.ts"));
  check("and a word with a slash in it is left alone", pack.redactPaths("and/or either/or") === "and/or either/or");
  check("a run that said nothing says so", pack.reasonFromOutput("") === "it stopped without saying why");
}

console.log("\nThe run records are bounded\n");
{
  type Record = { step: string; slug: string; finishedAt: number | null };
  const now = 100 * 86_400_000;
  const runs = new Map<string, Record>();
  for (let i = 0; i < 30; i += 1) runs.set(`a:make_application:r${String(i)}`, { step: `make_application:r${String(i)}`, slug: "a", finishedAt: now - 60_000 - i * 1000 });
  runs.set("a:make_application:going", { step: "make_application:going", slug: "a", finishedAt: null });
  runs.set("a:make_application:ancient", { step: "make_application:ancient", slug: "a", finishedAt: now - 3 * 86_400_000 });
  runs.set("a:write_letter:old", { step: "write_letter:old", slug: "a", finishedAt: now - 9 * 86_400_000 });
  runs.set("a:score", { step: "score", slug: "a", finishedAt: now - 9 * 86_400_000 });
  const removed = pack.evictFinishedRuns(runs, now);
  const kept = [...runs.keys()];
  check("the oldest finished application runs past twenty go, and so does one past a day", removed === 11 && kept.filter((k) => k.includes("make_application:r")).length === 20 && !kept.includes("a:make_application:ancient"), `${String(removed)} removed, ${kept.length} kept`);
  check("the newest twenty are the ones kept", kept.includes("a:make_application:r0") && kept.includes("a:make_application:r19") && !kept.includes("a:make_application:r20"));
  check("a run still going is never evicted", kept.includes("a:make_application:going"));
  check("and records that are not application runs are left to whoever keeps them", kept.includes("a:write_letter:old") && kept.includes("a:score"));
  check("asked again it finds nothing more to remove", pack.evictFinishedRuns(runs, now) === 0);
  check("a small count and a short age can be given", pack.evictFinishedRuns(runs, now, { keep: 5, maxAgeMs: 60_000 + 3000 }) === 16 && [...runs.keys()].filter((k) => k.includes("make_application:r")).length === 4);
}

console.log("\nThe paste route's request, and its rate limit\n");
{
  const start = (body: unknown): string => {
    const parsed = pack.parseStartBody(body);
    return parsed.ok ? `again=${String(parsed.again)}` : "refused";
  };
  check("the button's request may be empty, or say again", start(undefined) === "again=false" && start({}) === "again=false" && start({ again: true }) === "again=true" && start({ again: false }) === "again=false");
  check("anything else is refused, not ignored", start({ again: "yes" }) === "refused" && start({ again: 1 }) === "refused" && start({ id: "other" }) === "refused" && start([true]) === "refused" && start("again") === "refused");

  const ok = pack.parseFromAd({ title: "Engineer", company: "Acme", text: "an ad" }, 100);
  check("a title, company and text is taken as it stands", ok.ok && ok.input.title === "Engineer" && ok.input.text === "an ad");
  check("a link alone is taken", pack.parseFromAd({ url: "https://acme.example/jobs/1" }, 40).ok);
  const refused = (body: unknown, bytes = 10): string => {
    const parsed = pack.parseFromAd(body, bytes);
    return parsed.ok ? "taken" : `${String(parsed.status)} ${parsed.code}`;
  };
  check("a body over 64 KB is 413", refused({ text: "x" }, 64 * 1024 + 1) === "413 too_large");
  check("and one at 64 KB is not", refused({ text: "x" }, 64 * 1024) === "taken");
  check("a body that declares no length is measured as it was read", refused({ text: "x".repeat(70 * 1024) }, 0) === "413 too_large" && refused({ text: "x".repeat(70 * 1024) }, Number.NaN) === "413 too_large");
  check("and one that declares a small length it does not keep is still 413", refused({ text: "x".repeat(70 * 1024) }, 10) === "413 too_large");
  check("an ad of ordinary size is taken whatever it declares", refused({ text: "x".repeat(20 * 1024) }, 0) === "taken" && refused({ text: "x".repeat(20 * 1024) }, Number.NaN) === "taken");
  check("an unknown field is refused, not ignored", refused({ text: "x", source: "employer" }) === "400 bad_request");
  check("a field that is not text is refused", refused({ text: 5 }) === "400 bad_request" && refused({ url: ["https://a.example"] }) === "400 bad_request");
  check("no link and no text is refused", refused({ title: "Engineer", company: "Acme" }) === "400 bad_request" && refused({ text: "   " }) === "400 bad_request");
  check("a title or company over 200 characters is refused for a link and for text alike", refused({ url: "https://a.example/x", title: "t".repeat(201) }) === "400 bad_request" && refused({ url: "https://a.example/x", company: "c".repeat(201) }) === "400 bad_request" && refused({ text: "x", title: "t".repeat(201), company: "c" }) === "400 bad_request");
  check("and one at 200 is taken", refused({ url: "https://a.example/x", title: "t".repeat(200), company: "c".repeat(200) }) === "taken");
  check("a body that is not an object is refused", refused("text") === "400 bad_request" && refused(null) === "400 bad_request" && refused([{ text: "x" }]) === "400 bad_request");

  const window = new pack.RateWindow(3, 60_000);
  const t0 = 1_000_000;
  check("the first uses are allowed", window.take("a", t0).allowed && window.take("a", t0 + 1).allowed && window.take("a", t0 + 2).allowed);
  const fourth = window.take("a", t0 + 3);
  check("the next is refused, saying how long to wait", !fourth.allowed && fourth.retryAfterSeconds >= 59 && fourth.retryAfterSeconds <= 60, JSON.stringify(fourth));
  check("a refused use is not counted against the window", !window.take("a", t0 + 4).allowed);
  check("another key has its own window", window.take("b", t0 + 4).allowed);
  check("the window slides: allowed again once the first use has aged out", window.take("a", t0 + 60_001).allowed);
  check("the profile's limit is twelve in ten minutes", (() => {
    const w = new pack.RateWindow(12, 10 * 60 * 1000);
    for (let i = 0; i < 12; i += 1) if (!w.take("k", i).allowed) return false;
    return !w.take("k", 13).allowed;
  })());
}

// --- the children, run for real ----------------------------------------------------------------

console.log("\nTaking an ad: the child is run for real, offline\n");
{
  check("a web address is http(s), short, and has no spaces", runner.isPlainWebAddress("https://acme.example/jobs/1?a=1&b=2") && runner.isPlainWebAddress("http://acme.example/"));
  const notAddresses = ["ftp://acme.example/x", "javascript:alert(1)", "https://acme.example/a b", "https://acme.example/a\nb", "acme.example/jobs", "", `https://acme.example/${"a".repeat(2100)}`, "https://"];
  check("and nothing else is", notAddresses.every((u) => !runner.isPlainWebAddress(u)), notAddresses.filter((u) => runner.isPlainWebAddress(u)).join(" | "));

  const pasteDirs = async (): Promise<string[]> => (await readdir(tmpdir())).filter((n) => n.startsWith("seeker-paste-")).sort();
  const before = await pasteDirs();
  const adText =
    "We are looking for a Graduate Software Engineer to join the platform team. You will build and run services in TypeScript, " +
    "work with the data team on pipelines, review code, and take part in the on-call roster. Your degree is in computer science or similar. ";
  const taken = await runner.ingestAd("tester", { title: "Graduate Software Engineer", company: "Acme Pty Ltd", text: adText.repeat(2) });
  check("pasted text becomes a role: the child ran and named its id", taken.ok && taken.id !== null, taken.output.slice(-300));
  if (taken.id !== null) {
    const raw = JSON.parse(await readFile(join(SYNC, "raw", `${taken.id}.json`), "utf8")) as { source?: string; url?: string; company?: string; body?: string };
    check("the raw ad is written as pasted, with the person's text and no link", raw.source === "pasted" && /^pasted:/.test(raw.url ?? "") && raw.company === "Acme Pty Ltd" && (raw.body ?? "").startsWith("We are looking"), JSON.stringify(raw).slice(0, 200));
    check("the id is one the routes will open", runner.isSafeJobId(taken.id));
  }
  check("and the file the text travelled in is gone", JSON.stringify(await pasteDirs()) === JSON.stringify(before), (await pasteDirs()).join());

  const short = await runner.ingestAd("tester", { title: "Engineer", company: "Acme", text: "too short" });
  check("a paste that is too short is refused, with the ingest's own words", !short.ok && short.id === null && /too short/.test(runner.ingestMessage(short.output)), runner.ingestMessage(short.output));
  check("and the file is gone then too", JSON.stringify(await pasteDirs()) === JSON.stringify(before));
  const noTitle = await runner.ingestAd("tester", { company: "Acme", text: adText.repeat(2) });
  check("a paste with no title is refused as the ingest words it", !noTitle.ok && /job title/.test(runner.ingestMessage(noTitle.output)), runner.ingestMessage(noTitle.output));

  const rawBefore = (await readdir(join(SYNC, "raw"))).length;
  const seek = await runner.ingestAd("tester", { url: "https://www.seek.com.au/job/12345678?type=standard&ref=search&calc=1" });
  check("a SEEK link is not fetched, and the message says to paste the text", !seek.ok && /SEEK/.test(runner.ingestMessage(seek.output)) && /paste the ad text/.test(runner.ingestMessage(seek.output)), runner.ingestMessage(seek.output));
  check("a link with & in it reached the child as one argument and was refused for what it is", !/not recognized|is not recognised/i.test(seek.output) && !/'ref'/.test(seek.output), seek.output.slice(0, 300));
  const privateLink = await runner.ingestAd("tester", { url: "http://10.1.2.3/jobs/1" });
  check("a private address is refused by the guard, not fetched", !privateLink.ok && privateLink.id === null && /private|not read|could not fetch/i.test(runner.ingestMessage(privateLink.output)), runner.ingestMessage(privateLink.output));
  const refusedLinks = await Promise.all(["ftp://acme.example/x", "https://acme.example/a b"].map((url) => runner.ingestAd("tester", { url })));
  check("a link that is not a plain web address is refused before any child is started", refusedLinks.every((r) => !r.ok && /web address/.test(r.output)), refusedLinks.map((r) => r.output).join(" | "));
  check("a title that starts with a dash is refused for a link", !(await runner.ingestAd("tester", { url: "https://acme.example/job", title: "--company" })).ok);
  // A link from the paste form is his role, as pasted text is (final review
  // D1 = C6): stored as pasted, so nothing opens or sends it unattended. The
  // child fetches over the network, so it is not run here; the arguments the
  // server builds for it are, through the ingest's own reader of them (final
  // review C-N3: this was a match on the source text).
  const { inputFromArgs } = await import("../../pipeline/src/ingest-url.js");
  const linkInput = inputFromArgs(runner.linkIngestArgs("tester", { url: "https://acme.example/jobs/1?a=1&b=2", title: "Data Analyst", company: "Acme" }));
  check(
    "a link is handed to the ingest marked as pasted, with its title and company",
    linkInput.pasted === true && linkInput.url === "https://acme.example/jobs/1?a=1&b=2" && linkInput.title === "Data Analyst" && linkInput.company === "Acme",
    JSON.stringify(linkInput),
  );
  check("and a bare link likewise", inputFromArgs(runner.linkIngestArgs("tester", { url: "https://acme.example/jobs/1" })).pasted === true);

  // Final review D, M7: what the page shows beside the field is the ingest's own
  // sentence, or nothing, never the output of a child that crashed.
  check("the ingest's own sentence is what is shown", runner.ingestMessage("noise\n[ingest-url] That page is too short to be an ad.\nWarning: x") === "That page is too short to be an ad.");
  check(
    "a crash's output is not shown",
    runner.ingestMessage("Error: boom\n    at main (/app/pipeline/src/ingest-url.ts:1:1)\n  code: 'ENOENT',\n") === "",
    runner.ingestMessage("Error: boom\n    at main (/app/pipeline/src/ingest-url.ts:1:1)"),
  );
  check("nor is a timeout's", runner.ingestMessage("timed out after 90000 ms; process killed") === "");
  const serverRefusal = await runner.ingestAd("tester", { url: "ftp://acme.example/x" });
  check("a refusal the server makes is worded as the ingest's are, so it is shown", /web address/.test(runner.ingestMessage(serverRefusal.output)), serverRefusal.output);
  check("an empty request is refused", !(await runner.ingestAd("tester", {})).ok);
  check("nothing was written for any of those refusals", (await readdir(join(SYNC, "raw"))).length === rawBefore);
  check("an unusable profile slug is refused", !(await runner.ingestAd("../tester", { text: adText })).ok);
}

console.log("\nMaking an application: the child is run for real, with no model to reach\n");
{
  check("an id that is not a job id never reaches a child", !(await runner.makeApplicationFor("tester", "../x")).ok && /unsafe job id/.test((await runner.makeApplicationFor("tester", "a b")).output));
  check("nor does a slug that is not one", !(await runner.makeApplicationFor("../tester", "acme")).ok);

  const chunks: Array<{ text: string; stream: string }> = [];
  const made = await runner.makeApplicationFor("tester", "no-such-role", (text, stream) => chunks.push({ text, stream }));
  check("a role with no advertisement is refused by the script", !made.ok, made.output.slice(0, 300));
  check("its output reached the caller as it was printed", chunks.length > 0 && chunks.map((c) => c.text).join("") === made.output, `${String(chunks.length)} chunks`);
  const stderr = chunks.filter((c) => c.stream === "stderr").map((c) => c.text).join("");
  const reason = pack.runReason(stderr);
  check("and the reason is read off stderr by its prefix", reason !== null && /no-such-role has no advertisement on disk/.test(reason), String(reason));
  check("while stdout alone holds no reason", pack.runReason(chunks.filter((c) => c.stream === "stdout").map((c) => c.text).join("")) === null);
}

console.log("\nA pasted role is a hand-over role, whatever its host\n");
{
  const SEEK = "https://www.seek.com.au/job/98765432";
  async function role(id: string, source: string, url: string): Promise<void> {
    await writeFile(
      join(SYNC, "jobs", `${id}.json`),
      JSON.stringify({
        id,
        job_title: "Graduate Data Analyst",
        company: `Company ${id}`,
        url,
        date_found: "2026-10-20",
        fitness_score: 80,
        gap_analysis: "",
        talking_points: [],
        resume_path: `${id}.pdf`,
        status: "New Match",
        source_of_truth_blocks: ["block:work-a"],
        scored_by: "api-key:gpt-4.1",
        scraped_at: "2026-10-20T00:00:00.000Z",
      }),
    );
    await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, source, url, job_title: "Graduate Data Analyst", company: `Company ${id}`, body: "x".repeat(300) }));
  }
  await role("pasted-seek", "pasted", SEEK);
  await role("scraped-seek", "seek", "https://www.seek.com.au/job/98765433");
  await role("pasted-nolink", "pasted", "pasted:1a2b3c4d");
  await role("pasted-employer", "pasted", "https://employer.example/careers/12");
  await writeFile(join(SYNC, "applyability.json"), JSON.stringify({ verdicts: [{ id: "pasted-seek", quick_apply: true }, { id: "scraped-seek", quick_apply: true }] }));

  const view = await listHandovers(dirs, new Date("2026-10-21T02:00:00Z"));
  const item = (id: string) => view.items.find((i) => i.id === id);
  check("a pasted SEEK link is on the list: the autopilot will never send it", item("pasted-seek") !== undefined, JSON.stringify(view.items.map((i) => i.id)));
  check("while the same link from a scraper is the autopilot's and left off (the control)", item("scraped-seek") === undefined && view.left_out.seek_quick_apply >= 1, JSON.stringify(view.left_out));
  check("it links to the page the person gave", item("pasted-seek")?.apply_url === SEEK && /seek\.com\.au/.test(item("pasted-seek")?.where ?? ""), JSON.stringify(item("pasted-seek")));
  check("a pasted ad with no link has no link to follow, and says so", item("pasted-nolink")?.apply_url === "" && /no link/.test(item("pasted-nolink")?.where ?? ""), JSON.stringify(item("pasted-nolink")));
  check("a pasted ad on an employer's site lists as any employer role does", item("pasted-employer")?.apply_url === "https://employer.example/careers/12");
  for (const id of ["pasted-seek", "scraped-seek", "pasted-nolink", "pasted-employer"]) {
    await rm(join(SYNC, "jobs", `${id}.json`));
    await rm(join(SYNC, "raw", `${id}.json`));
  }
}

console.log("\nThe routes\n");
{
  const HERE = dirname(fileURLToPath(import.meta.url));
  const index = readFileSync(join(HERE, "..", "src", "index.ts"), "utf8");
  const route = (verb: "get" | "post", path: string): string => {
    const start = index.indexOf(`app.${verb}("${path}"`);
    if (start === -1) return "";
    const next = index.indexOf("\napp.", start + 10);
    return index.slice(start, next === -1 ? undefined : next);
  };
  const state = route("get", "/api/jobs/:id/application");
  const start = route("post", "/api/jobs/:id/application");
  const files = route("get", "/api/jobs/:id/application/files/:name");
  const fromAd = route("post", "/api/applications/from-ad");
  const list = route("get", "/api/applications");
  check("the five routes exist", [state, start, files, fromAd, list].every((r) => r !== ""));
  check("every one resolves its directories through resolveDirs and nothing else", [state, start, files, fromAd, list].every((r) => /await resolveDirs\(req, res\)/.test(r) && !/profileDirs\(/.test(r)));
  check("an id comes from the route, never the body", ![state, start, files].some((r) => /req\.body[^;]*\bid\b/.test(r.replace(/again/g, ""))) && /req\.params/.test(start));
  check("the button asks the day's spending fresh, before it records or spawns anything", start.indexOf("applicationState(") !== -1 && start.indexOf("applicationState(") < start.indexOf("startApplicationRun("));
  check("it looks at the model-run lock before it spawns anything", start.indexOf("modelRunBusy(dirs.syncRoot)") !== -1 && start.indexOf("modelRunBusy(dirs.syncRoot)") < start.indexOf("startApplicationRun("));
  check("and asks the server's own memory again after the awaits", (start.match(/applicationConflict\(/g) ?? []).length >= 2);
  check("a pack already made needs the person to say again", /pack_exists/.test(start) && /again/.test(start));
  check("the paste route takes the checks before it ingests anything", fromAd.indexOf("modelRunBusy(dirs.syncRoot)") !== -1 && fromAd.indexOf("modelRunBusy(dirs.syncRoot)") < fromAd.indexOf("ingestAd(") && fromAd.indexOf("usesModel(r.step)") < fromAd.indexOf("ingestAd("));
  check("and is rate limited before it spawns a process", fromAd.indexOf("pasteLimiter.take(") !== -1 && fromAd.indexOf("pasteLimiter.take(") < fromAd.indexOf("ingestAd(") && /429/.test(fromAd) && /Retry-After/.test(fromAd));
  check("it refuses an oversize body and reads the declared size", /parseFromAd\(req\.body, Number\(req\.headers\["content-length"\]/.test(fromAd));
  check("it fetches nothing itself", !/fetch\(|http\.request|https\.request|guardedFetch/.test(fromAd));
  check("the file route says so in the log when a pack will not read, as the state route does", /catch \(err/.test(files.slice(0, files.indexOf("packFileAllowed"))) && /console\.error\(/.test(files.slice(0, files.indexOf("packFileAllowed"))) && !/\.catch\(\(\) => null\)/.test(files));
  check("one ad is taken at a time for a profile, claimed before the turn and given back after the ingest", /ingestingFor\.has\(dirs\.slug\)/.test(fromAd) && fromAd.indexOf("ingestingFor.has(") < fromAd.indexOf("pasteLimiter.take(") && fromAd.indexOf("ingestingFor.delete(") > fromAd.indexOf("ingestAd(") && /finally/.test(fromAd) && /paste_in_progress/.test(fromAd));
  check("a paste that waits for the session's scoring is not run, and says so", /started: false/.test(fromAd) && /scoring_left_to_session/.test(fromAd) && fromAd.indexOf("started: false") < fromAd.indexOf("startApplicationRun("));
  check("a finished record is dropped from the run table when another starts", /evictFinishedRuns\(stepRuns/.test(index));
  check("the file route serves only what the pack lists, as an attachment", /packFileAllowed\(pack, name\)/.test(files) && /res\.attachment\(name\)/.test(files) && /nosniff/.test(files));
  check("the run is started with the dashboard as its origin", /SEEKER_RUN_ORIGIN:\s*"dashboard"/.test(readFileSync(join(HERE, "..", "src", "pipeline-run.ts"), "utf8").slice(readFileSync(join(HERE, "..", "src", "pipeline-run.ts"), "utf8").indexOf("export async function makeApplicationFor"))));
}

await rm(ROOT, { recursive: true, force: true }).catch(() => undefined);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
