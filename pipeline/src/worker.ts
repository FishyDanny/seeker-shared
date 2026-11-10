// Do a night's work on this machine, for a profile that lives on the server.
//
//   npm run worker -- --server https://seeker.example --token seeker_pat_... --profile danny
//   npm run worker -- ... --dry-run          # scrape and report, push nothing
//
// This is the headless half of the desktop app: the part that actually does the
// work. The app around it is a wizard, a scheduler and a window; this is the
// protocol, and it exists on its own first so that the protocol can be wrong
// somewhere cheap rather than inside a signed installer.
//
// ## Which side owns the record
//
// The server does. This is a worker, and it holds nothing.
//
// It pulls what it needs at the start of every run and pushes results at the
// end. It keeps no board, no statuses, no ledger, and it never syncs anything
// back the other way. That answers "sync the dashboards between the app and the
// website" by there being one dashboard, which both look at.
//
// Two-way sync is refused deliberately rather than not-yet-built.
// `sync/<slug>/submission-ledger.json` is append-only and irreplaceable, and
// CLAUDE.md is exact about the cost of getting it wrong: overwriting one host's
// copy with another's "does not lose a file, it re-applies to an employer".
// `sync-pi.mjs` already needs three categories of file to move artefacts safely
// between two hosts. A third host, with an arbitrary number of them behind it,
// multiplies that -- and the failure is invisible until somebody applies to the
// same employer twice where they can see it.
//
// ## Why this earns no new privileges
//
// Everything it pushes goes through the endpoints the MCP server already uses,
// which hand off to the same scripts a person runs by hand. `write-raw.ts`
// applies the body floor and recomputes the hash; `write-evaluations.ts`
// enforces the thresholds in both directions, checks every number against
// USER.md, checks guardrail 8 placement and stamps `sot_block_hashes`. A worker
// cannot write a file the server would not have written itself.
//
// ## What it deliberately does not do
//
// It does not apply to anything. Step 8 is gated by a standing policy, an
// authorisation recorded against a specific plan, and that plan's hash, and a
// worker on somebody's laptop has none of the three. This is the same rule that
// keeps apply out of the dashboard's runnable-step table.

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { PROFILES_DIR, REPO_ROOT, ROOT } from "./paths.js";

interface WorkerOptions {
  server: string;
  token: string;
  slug: string;
  dryRun: boolean;
}

interface StepResult {
  name: string;
  ok: boolean;
  detail: string;
}

interface IngestReply {
  submitted?: number;
  written?: number;
  refused?: number;
  reasons?: string[];
  error?: string;
  detail?: string;
}

function usage(): never {
  console.error(
    "usage: worker.ts --server <url> --token <pat> --profile <slug> [--dry-run]\n" +
      "\n" +
      "  --server   where the dashboard lives, e.g. https://seeker.example\n" +
      "  --token    a personal access token, minted on the AI page\n" +
      "  --profile  which of your profiles to work on\n" +
      "  --dry-run  scrape and report; push nothing",
  );
  process.exit(1);
}

function parseArgs(): WorkerOptions {
  const argv = process.argv.slice(2);
  let server = process.env.SEEKER_URL ?? "";
  let token = process.env.SEEKER_TOKEN ?? "";
  let slug = "";
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const next = argv[i + 1];
    if (argv[i] === "--server" && next !== undefined) server = next;
    else if (argv[i] === "--token" && next !== undefined) token = next;
    else if (argv[i] === "--profile" && next !== undefined) slug = next;
    else if (argv[i] === "--dry-run") dryRun = true;
  }
  if (server === "" || token === "" || slug === "") usage();
  return { server: server.replace(/\/+$/, ""), token, slug, dryRun };
}

async function api(
  options: WorkerOptions,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: string }> {
  const url = `${options.server}${path}${path.includes("?") ? "&" : "?"}profile=${encodeURIComponent(options.slug)}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${options.token}`,
      accept: "application/json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.headers ?? {}),
    },
  });
  return { status: res.status, body: await res.text() };
}

/**
 * Run one pipeline script here, exactly as the nightly host would.
 *
 * Spawned rather than imported, for the reason every other caller in this
 * repository spawns them: they are the same scripts, run the same way, so there
 * is one implementation of a board sweep rather than a second one that drifts.
 */
function runScript(script: string, args: string[]): Promise<StepResult> {
  return new Promise((resolve) => {
    const child = spawn("npx", ["tsx", join("src", script), ...args], {
      cwd: join(REPO_ROOT, "pipeline"),
      env: { ...process.env, SEEKER_ROOT: ROOT },
      windowsHide: true,
      shell: process.platform === "win32",
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString();
      process.stdout.write(c);
    });
    child.stderr.on("data", (c: Buffer) => {
      out += c.toString();
    });
    child.on("error", (err: Error) => {
      resolve({ name: script, ok: false, detail: `could not start: ${err.message}` });
    });
    child.on("close", (code) => {
      resolve({ name: script, ok: code === 0, detail: out.trim().split(/\r?\n/).slice(-1)[0] ?? "" });
    });
  });
}

/**
 * Pull the profile's configuration and Source of Truth onto this machine.
 *
 * Every run, rather than once at setup. The server's copy is the record: it is
 * what the person edits on the settings page, what the setup guide reports on,
 * and what MCP appends to. A local copy that went stale would produce documents
 * built on a version of somebody's career they had already corrected, which is
 * exactly the drift `npm run stale` exists to report and is better not to create.
 */
async function pullProfile(options: WorkerOptions): Promise<boolean> {
  const dir = join(PROFILES_DIR, options.slug);
  await mkdir(dir, { recursive: true });
  console.log(`[worker] writing into ${dir}`);

  const sot = await api(options, "/api/sot");
  if (sot.status !== 200) {
    console.error(`[worker] could not read your Source of Truth: HTTP ${String(sot.status)}`);
    if (sot.status === 401) console.error("[worker] the token was refused. Mint a new one on the AI page.");
    if (sot.status === 404) console.error(`[worker] this account does not own a profile called "${options.slug}".`);
    return false;
  }
  const sotBody = JSON.parse(sot.body) as { markdown?: unknown };
  if (typeof sotBody.markdown !== "string" || sotBody.markdown.trim() === "") {
    // An empty USER.md is not a reason to carry on quietly. Every later step
    // would run, produce nothing citable, and exit zero.
    console.error("[worker] your Source of Truth came back empty. Nothing can be written from it.");
    return false;
  }
  await writeFile(join(dir, "USER.md"), sotBody.markdown, "utf8");

  // ?raw=1: the file itself, not the settings panel's view of it. The pipeline
  // parses search.json with `coerceSearch`, and the view drops anything it does
  // not model -- a track lost on the way through is a whole discipline that
  // stops being searched for, with nothing to say so.
  const search = await api(options, "/api/search-config?raw=1");
  if (search.status !== 200) {
    console.error(`[worker] could not read your search settings: HTTP ${String(search.status)}`);
    return false;
  }
  await writeFile(join(dir, "search.json"), search.body, "utf8");

  console.log(`[worker] pulled USER.md (${String(sotBody.markdown.length)} chars) and search.json`);
  return true;
}

/** Every raw ad this machine has gathered for this profile. */
async function localRawAds(slug: string): Promise<unknown[]> {
  const dir = join(ROOT, "sync", slug, "raw");
  if (!existsSync(dir)) return [];
  const ads: unknown[] = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      ads.push(JSON.parse(await readFile(join(dir, name), "utf8")));
    } catch {
      // A file that will not parse is skipped and counted below rather than
      // aborting a whole night's push.
    }
  }
  return ads;
}

/**
 * Refuse to run against the repository checkout.
 *
 * This is the one destructive thing this program can do, and it would do it
 * before anything else: `pullProfile` OVERWRITES `profiles/<slug>/USER.md` with
 * the server's copy, and on a development machine `ROOT` is the checkout. So
 * running the worker for a profile that also exists locally replaces a career
 * record with whatever the server last had -- silently, and before `--dry-run`
 * is ever consulted, because the pull happens first.
 *
 * That is exactly the loss `deploy-pi.mjs` refuses to risk when it excludes
 * `profiles/` from every deploy and makes `--push-profiles` a separate, named,
 * one-directional act. This is the same hazard arriving through a different
 * door, so it gets the same answer: the destination has to be stated
 * deliberately, and a default that happens to be somebody's real files is not a
 * default.
 *
 * A bundled desktop app sets `SEEKER_ROOT` to its own application-data
 * directory, so this never fires there. It fires on a checkout, which is the
 * only place it can do harm.
 */
function refuseToClobberCheckout(): string | null {
  if (ROOT !== REPO_ROOT) return null;
  return (
    "Refusing to run: this would write into the repository checkout at\n" +
    `  ${REPO_ROOT}\n` +
    "and the first thing it does is overwrite profiles/<slug>/USER.md with the\n" +
    "server's copy. If a profile of that name exists here, that is somebody's\n" +
    "career record replaced by whatever the server last had.\n" +
    "\n" +
    "Point it at a working directory of its own:\n" +
    "  SEEKER_ROOT=/some/empty/dir npm run worker -- --server ... --token ... --profile ...\n" +
    "The directory has to exist already, and needs profiles/ and sync/ inside it."
  );
}

async function main(): Promise<void> {
  const options = parseArgs();

  const clobber = refuseToClobberCheckout();
  if (clobber !== null) {
    console.error(clobber);
    process.exit(1);
  }

  console.log(`[worker] ${options.slug} against ${options.server}`);

  if (!(await pullProfile(options))) process.exit(1);

  // The boards, in the order the nightly host runs them. Each no-ops when this
  // profile's search.json has it switched off, so a profile that only wants
  // Workforce is not four failures and one success.
  //
  // No apply step, and none may be added: see the header.
  const steps: Array<[string, string[]]> = [
    ["scrape.ts", ["--profile", options.slug]],
    ["jora.ts", ["--profile", options.slug]],
    ["workforce.ts", ["--profile", options.slug]],
    ["employers.ts", ["--profile", options.slug]],
    ["workable.ts", ["--profile", options.slug]],
  ];

  const results: StepResult[] = [];
  for (const [script, args] of steps) {
    console.log(`\n[worker] --- ${script} ---`);
    results.push(await runScript(script, args));
  }

  const ads = await localRawAds(options.slug);
  console.log(`\n[worker] ${String(ads.length)} ad(s) on this machine for ${options.slug}`);

  if (ads.length === 0) {
    // Said out loud and exited non-zero. A worker that scraped nothing and a
    // worker that pushed nothing look identical from the server, and both look
    // like a board with nothing on it.
    console.error("[worker] nothing was gathered. Check that a board is enabled in your search settings.");
    for (const r of results) {
      console.error(`[worker]   ${r.name}: ${r.ok ? "ok" : "FAILED"} — ${r.detail.slice(0, 120)}`);
    }
    process.exit(1);
  }

  if (options.dryRun) {
    console.log("[worker] --dry-run: nothing was pushed.");
    return;
  }

  const push = await api(options, "/api/raw", { method: "POST", body: JSON.stringify({ ads }) });
  let reply: IngestReply;
  try {
    reply = JSON.parse(push.body) as IngestReply;
  } catch {
    console.error(`[worker] the server answered HTTP ${String(push.status)} with something unreadable.`);
    console.error(push.body.slice(0, 300));
    process.exit(1);
  }

  // Refusals are printed in full rather than counted. They are the server
  // telling this machine that something it gathered does not look like an
  // advertisement, and a count alone would leave somebody with no idea whether
  // their scraper is broken or the employer's page is.
  for (const reason of reply.reasons ?? []) console.log(`[worker] refused: ${reason}`);

  if (push.status === 422) {
    console.error(
      `[worker] the server accepted none of ${String(reply.submitted ?? ads.length)} ads. ` +
        "The reasons are above; nothing was written.",
    );
    process.exit(1);
  }
  if (push.status !== 200) {
    console.error(`[worker] push failed: HTTP ${String(push.status)} ${reply.error ?? ""} ${reply.detail ?? ""}`);
    process.exit(1);
  }

  console.log(
    `[worker] done: ${String(reply.submitted ?? 0)} submitted, ` +
      `${String(reply.written ?? 0)} written, ${String(reply.refused ?? 0)} refused`,
  );
  console.log("[worker] open the dashboard to see them; scoring happens there or through your own Claude.");
}

main().catch((err: unknown) => {
  console.error("[worker] failed:", err);
  process.exit(1);
});
