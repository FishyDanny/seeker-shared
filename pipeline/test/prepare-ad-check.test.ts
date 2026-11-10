// Prepare reads each chosen role's SEEK page before researching it.
//
// 29 October 2026, the 13:00 apply cycle on the Pi: prepare chose eight roles
// and wrote for all of them, and three were dead on arrival -- one handing off
// to the employer's site, two closed -- which only the autopilot's browser
// sweep found, afterwards. What is held here:
//
// - the page is read for one of four answers: closed (a 404, or marked
//   expired), handed off, Quick Apply, or unknown, and anything unreadable is
//   unknown, never a closure;
// - a role found closed or handed off is remembered in the no-form memory,
//   never in liveness.json, and replaced by the next role prepare would choose;
//   an unknown one is kept and prepared;
// - a role is read once, at most three choices are made, and only `limit`
//   roles are read;
// - prepare's own run says which roles it left out and why, and a dry run
//   reads no page.
//
// Nothing here touches the network: the page reader is a stub, and the model
// is never reached.

import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

const root = await mkdtemp(join(tmpdir(), "seeker-prepare-ad-check-"));
process.env.SEEKER_ROOT = root;
// A provider key that is not one, so prepare runs as it would on a host that
// prepares; nothing here gets as far as asking a model.
process.env.OPENAI_API_KEY = "test-key-not-real";
process.env.SEEKER_OPENAI_MODEL = "gpt-4.1";
process.env.SEEKER_WRITER_MODEL = "gpt-5.5";
for (const name of ["SEEKER_REVIEW_MODEL", "SEEKER_FALLBACK_AI_URL", "SEEKER_FALLBACK_AI_MODEL", "SEEKER_LEDGER_SYNC", "REVIEW_MAX_MINUTES"]) {
  delete process.env[name];
}

// --- the scratch install ---------------------------------------------------------------

const SOT = [
  "# USER.md",
  "",
  "## Operator Profile",
  "",
  "- Name: Test Person",
  "- Graduation: **December 2025.** UNSW.",
  "",
  "## Achievement Blocks",
  "",
  "### block:work-harbourlinetax",
  "",
  "- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW",
  "- Section: experience",
  "- Metrics (VERIFIED): Built harbourline.example, a client-facing platform.",
  "",
].join("\n");

const CONSENT = { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };
const POLICY = { enabled: true, consent: CONSENT, boards: ["seek"], dailyCap: 3, perBoardDailyCap: { seek: 3 }, minScore: 60, requireScoredBy: ["api-key"] };
await mkdir(join(root, "config"), { recursive: true });
await writeFile(join(root, "config", "users.json"), JSON.stringify({ users: [{ username: "t", profiles: ["t", "b", "l", "r"] }] }), "utf8");
await writeFile(join(root, "config", "auto-apply-policy.json"), JSON.stringify({ profiles: { t: POLICY, b: POLICY, l: POLICY, r: POLICY } }), "utf8");

/** Roles in the order the autopilot reads them: each scored one under the last. */
async function scratchProfile(slug: string, ids: string[]): Promise<string> {
  const dir = join(root, "profiles", slug);
  const sync = join(root, "sync", slug);
  await mkdir(dir, { recursive: true });
  for (const d of ["raw", "jobs", "resumes", "cover-letters", "apply-plans", "apply-runs"]) await mkdir(join(sync, d), { recursive: true });
  await writeFile(join(dir, "USER.md"), SOT, "utf8");
  await writeFile(join(dir, "search.json"), JSON.stringify({ name: slug, label: slug, prefilter: { discipline: "software", titleAllowlist: "engineer" } }), "utf8");
  await writeFile(join(sync, "queue.json"), JSON.stringify({ generated_at: "", pass: [], reject: [], errors: [], verdicts: [] }), "utf8");
  const now = new Date().toISOString();
  for (const [i, id] of ids.entries()) {
    const company = `${id.charAt(0).toUpperCase()}${id.slice(1)} Software`;
    const url = `https://www.seek.com.au/job/${String(98000000 + i)}`;
    await writeFile(
      join(sync, "raw", `${id}.json`),
      JSON.stringify({ id, source: "seek", job_title: "Graduate Software Engineer", company, location: "Sydney NSW", url, body: `${company} builds tools.`, body_hash: id, scraped_at: now }),
      "utf8",
    );
    await writeFile(
      join(sync, "jobs", `${id}.json`),
      JSON.stringify({
        id,
        job_title: "Graduate Software Engineer",
        company,
        location: "Sydney NSW",
        url,
        date_found: now,
        scraped_at: now,
        evaluated_at: now,
        fitness_score: 90 - i,
        gap_analysis: "",
        ad_keywords_matched: [],
        ad_keywords_missing: [],
        source_of_truth_blocks: ["block:work-harbourlinetax"],
        talking_points: [{ pain_point: "Builds services", evidence_block_id: "block:work-harbourlinetax", pitch: "Built a client-facing platform." }],
        resume_path: `${id}.pdf`,
        status: "New Match",
        scored_by: "api-key:gpt-4.1",
      }),
      "utf8",
    );
  }
  return sync;
}

const { classifySeekPage } = await import("../src/applyability.js");
const { chooseForDocuments, chooseOpenForDocuments } = await import("../src/apply/autopilot.js");
const { recentlyNoForm } = await import("../src/apply/no-form-memory.js");
const { loadProfile } = await import("../src/profile.js");
const { runAiScoring } = await import("../src/ai-score.js");
type SeekJobPage = import("../src/applyability.js").SeekJobPage;

/** Pages as measured on 29 October 2026, cut to the fields read. */
const QUICK: SeekJobPage = { status: 200, html: '<script>{"isExpired":false,"status":"Active","isLinkOut":false}</script>' };
const LINK_OUT: SeekJobPage = { status: 200, html: '<script>{"isExpired":false,"status":"Active","isLinkOut":true}</script>' };
const EXPIRED: SeekJobPage = { status: 200, html: '<script>{"isExpired":true,"status":"Expired","isLinkOut":false}</script>' };
const GONE: SeekJobPage = { status: 404, html: "<html>Sorry, this job is no longer advertised</html>" };
const SHELL: SeekJobPage = { status: 200, html: "<html><script src=/app.js></script></html>" };

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** A reader answering by job number, counting what it was asked. */
function reader(pages: Record<string, SeekJobPage | "throw">): { read: (n: string) => Promise<SeekJobPage>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    read: async (n: string) => {
      asked.push(n);
      const page = pages[n] ?? QUICK;
      if (page === "throw") throw new Error("curl: (28) Operation timed out");
      return page;
    },
  };
}

/** Run `work` with everything it prints kept. */
async function quietly<T>(work: () => Promise<T>): Promise<{ value: T; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
  console.error = console.log;
  try {
    return { value: await work(), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

try {
  console.log("\nThe page, read\n");
  {
    check("a 404 is closed", classifySeekPage(GONE).kind === "closed");
    check("an ad SEEK marks expired is closed", classifySeekPage(EXPIRED).kind === "closed");
    check("isLinkOut true hands off to the employer", classifySeekPage(LINK_OUT).kind === "link-out");
    check("isLinkOut false and not expired is Quick Apply", classifySeekPage(QUICK).kind === "quick-apply");
    check("an empty page is unknown", classifySeekPage({ status: 200, html: "" }).kind === "unknown");
    check("a shell page with neither field is unknown", classifySeekPage(SHELL).kind === "unknown");
    check(
      "isLinkOut false with no isExpired is unknown, not Quick Apply",
      classifySeekPage({ status: 200, html: '{"isLinkOut":false}' }).kind === "unknown",
    );
    check("a 403 is unknown, whatever it holds", classifySeekPage({ status: 403, html: EXPIRED.html }).kind === "unknown");
    check("no status is unknown", classifySeekPage({ status: null, html: QUICK.html }).kind === "unknown");
    check("a 500 is unknown", classifySeekPage({ status: 500, html: "" }).kind === "unknown");
  }

  console.log("\nClosed and handed-off roles are remembered and replaced; an unreadable one is kept\n");
  {
    // Six roles, a cap of three: alpha closed, beta handed off, gamma
    // unreadable, delta open, epsilon expired, zeta open.
    const syncT = await scratchProfile("t", ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"]);
    const t = await loadProfile("t");
    const before = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("unchecked, the first three would be prepared", before.chosen.map((c) => c.id).join(",") === "alpha,beta,gamma", before.chosen.map((c) => c.id).join(","));

    const pages = reader({ "98000000": GONE, "98000001": LINK_OUT, "98000002": "throw", "98000004": EXPIRED });
    const open = await chooseOpenForDocuments({ profile: t, syncRoot: syncT, readPage: pages.read });
    const chosen = open.chosen.map((c) => c.id);
    check("the closed, handed-off and expired roles are left out", !chosen.some((id) => ["alpha", "beta", "epsilon"].includes(id)), chosen.join(","));
    check("the unreadable role is kept", chosen.includes("gamma"), chosen.join(","));
    check("and the gaps are filled by the next roles, up to the cap", chosen.join(",") === "gamma,delta,zeta", chosen.join(","));
    check("each says why", open.gone.map((g) => `${g.candidate.id}: ${g.why}`).join("; ") === "alpha: SEEK answers 404 for the ad; beta: Apply hands off to the employer's own system; epsilon: SEEK marks the ad expired", JSON.stringify(open.gone.map((g) => [g.candidate.id, g.why])));
    check("each page is read once, through the role's own SEEK job number", pages.asked.join(",") === "98000000,98000001,98000002,98000003,98000004,98000005", pages.asked.join(","));

    const noForm = await recentlyNoForm(t.applyPlansDir);
    check("the three are in the no-form memory", ["alpha", "beta", "epsilon"].every((id) => noForm.has(id)), [...noForm].join(","));
    check("the kept ones are not", !["gamma", "delta", "zeta"].some((id) => noForm.has(id)), [...noForm].join(","));
    check("nothing is written to liveness.json", !(await exists(join(syncT, "liveness.json"))));
    const again = await chooseForDocuments({ profile: t, syncRoot: syncT });
    check("the next choice passes over them as having no form", again.skipped.no_form === 3 && again.chosen.map((c) => c.id).join(",") === "gamma,delta,zeta", JSON.stringify(again));
  }

  console.log("\nThe check is bounded\n");
  {
    // Every page closed, and more roles than three choices can reach.
    const ids = ["ba", "bb", "bc", "bd", "be", "bf", "bg", "bh", "bi", "bj", "bk", "bl"];
    const syncB = await scratchProfile("b", ids);
    const b = await loadProfile("b");
    const asked: string[] = [];
    const open = await chooseOpenForDocuments({
      profile: b,
      syncRoot: syncB,
      readPage: async (n) => {
        asked.push(n);
        return GONE;
      },
    });
    check("three choices at most: nine pages read for a cap of three", asked.length === 9, String(asked.length));
    check("and nothing is chosen that was not read and found open", open.chosen.length === 0, open.chosen.map((c) => c.id).join(","));

    const syncL = await scratchProfile("l", ["la", "lb", "lc", "ld"]);
    const l = await loadProfile("l");
    const limited = reader({ "98000000": LINK_OUT });
    const one = await chooseOpenForDocuments({ profile: l, syncRoot: syncL, limit: 1, readPage: limited.read });
    check("with a limit, only that many are read and returned", one.chosen.map((c) => c.id).join(",") === "lb" && limited.asked.join(",") === "98000000,98000001", `${one.chosen.map((c) => c.id).join(",")} / ${limited.asked.join(",")}`);
  }

  console.log("\nPrepare's own run\n");
  {
    // Every chosen page closed: nothing is left to research, so the run stops
    // before any model is asked.
    const saved = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      throw new Error("no network in this test");
    }) as typeof fetch;
    try {
      await scratchProfile("r", ["ra", "rb"]);
      const r = await loadProfile("r");
      const asked: string[] = [];
      const readPage = async (n: string): Promise<SeekJobPage> => {
        asked.push(n);
        return GONE;
      };
      const dry = await quietly(() => runAiScoring(r, { prepare: true, ids: [], dryRun: true, rescore: false, seekPage: readPage }));
      check("a dry run reads no page", asked.length === 0, dry.out);
      check("and remembers nothing", (await recentlyNoForm(r.applyPlansDir)).size === 0);

      const run = await quietly(() => runAiScoring(r, { prepare: true, ids: [], dryRun: false, rescore: false, seekPage: readPage }));
      check("a run reads each chosen role's page", asked.join(",") === "98000000,98000001", `${asked.join(",")}\n${run.out}`);
      check("names each role it leaves out, and why", /ra \(Ra Software, Graduate Software Engineer\): SEEK answers 404 for the ad, so nothing is researched or written for it/.test(run.out), run.out);
      check("and researches nothing", /0 role\(s\)\./.test(run.out) && fetched === 0, `${String(fetched)}\n${run.out}`);
      check("both are remembered as having no form", (await recentlyNoForm(r.applyPlansDir)).size === 2);

      const named = await quietly(() => runAiScoring(r, { prepare: true, ids: ["ra"], dryRun: true, rescore: false, seekPage: readPage }));
      check("a role named by a person is not read", asked.length === 2, named.out);
    } finally {
      globalThis.fetch = saved;
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
