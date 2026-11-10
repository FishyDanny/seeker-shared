// Pipeline step 2c — check whether each queued ad is still on offer.
//
// A scrape succeeding proves the ad PAGE exists, not that the vacancy does.
// SEEK keeps the URL and swaps the body for "This job is no longer advertised";
// Jora answers 410 Gone while its cached listing still appears in a digest sent
// that morning. Without this step the expensive work downstream — a bespoke
// resume and cover letter per role above the threshold — gets spent on vacancies
// that closed before anyone read them.
//
// Writes sync/<slug>/liveness.json and nothing else. It does NOT touch the queue,
// the evaluations, or any status: whether a dead link means Archived, Withdrawn
// or nothing at all is the operator's judgement, and the scoring step reads this
// file to decide what is worth tailoring for.
//
// Run:  npm run liveness -- --profile danny
//
// Deterministic. Safe to re-run; it rebuilds the report each time, keeping a
// closure it found and a live verdict it read within REUSE_HOURS (16 October
// 2026), carrying a closure the autopilot's sweep recorded (2 November 2026),
// and checking everything else.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { adapterFor } from "./extract/ats.js";
import { atsFromUrl, normaliseTitle } from "./extract/ats-url.js";
import { fetchJson, HttpError } from "./extract/http.js";
import { isClosedVerdict } from "./liveness-verdict.js";
import { loadProfile, resolveSlug, stripProfileArgs } from "./profile.js";
import type { LivenessReport, LivenessVerdict, Queue, RawAd } from "./types.js";

// Lighter than the scrapers' 2500ms: this loads a page but extracts no body, so
// it is a smaller ask of the board. Still spaced, still one request at a time.
const DELAY_MS = Number(process.env.LIVENESS_DELAY_MS ?? "1200");
const NAV_TIMEOUT_MS = 25_000;

/**
 * Phrases a board shows in place of a closed ad.
 *
 * Matched against the rendered text, because the page still answers 200 in these
 * cases and the HTTP status alone would call it live.
 */
const CLOSED_PHRASES =
  /no longer (advertised|available|accepting)|this (job|position|vacancy) (is|has)\s*(no longer|been)|applications (are )?closed|position (has been )?filled|expired|vacancy (is )?closed/i;

/**
 * Shortest body text this step will draw a conclusion from.
 *
 * A real ad page carries thousands of characters. Anything under this is a shell
 * that has not rendered, and a closed-phrase search over it is a search over
 * nothing. Measured against jobs.workable.com, which returns exactly 0.
 */
const MIN_READABLE_CHARS = 200;

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/**
 * The ads this step walks: everything but a pasted ad.
 *
 * A pasted ad's address was typed by a person, so it is never loaded in a
 * browser here, and no verdict is written for it: an absent verdict reads as
 * unknown, which is what it is. Returns the count left alone so the run can say so.
 */
export function withoutPasted(ads: RawAd[]): { kept: RawAd[]; pasted: number } {
  const kept = ads.filter((ad) => ad.source !== "pasted");
  return { kept, pasted: ads.length - kept.length };
}

/** Ids worth checking: everything the pre-filter passed, minus duplicate copies. */
async function workList(queueFile: string): Promise<string[]> {
  const queue: Queue = JSON.parse(await readFile(queueFile, "utf8")) as Queue;
  const copies = new Set<string>();
  for (const group of queue.duplicates ?? []) {
    for (const copy of group.copies) copies.add(copy);
  }
  return queue.pass.filter((id) => !copies.has(id));
}

/**
 * What one employer board says it currently has listed.
 *
 * Built once per board and reused for every ad from it, because listing a board
 * of 255 roles per advertisement would be 255 times the request for the same
 * answer.
 */
interface BoardListing {
  /** Normalised titles currently on offer. */
  titles: Set<string>;
  /** How many postings the board returned. Zero is reported, never assumed. */
  size: number;
  /** Set when the board could not be listed. Nothing is called dead then. */
  failure?: string;
}

/**
 * Ask each employer board once, for the ads that came from it.
 *
 * The whole `employer` intake tier is invisible to the DOM check below: Workday
 * and Ashby both render their listings on the client, so `innerText` is empty at
 * `domcontentloaded` and every one of their ads reports as unreadable. Measured
 * on 20 August 2026 across the roles with a stale artefact: 49 of 140 unreadable,
 * 38 of them Workday and 11 Ashby. Those ads could never expire.
 *
 * They do not need a browser at all. Seeker read them from a JSON board in the
 * first place, using a slug the operator confirmed, so the same board can be
 * asked what it still has.
 */
export async function listBoards(ads: RawAd[]): Promise<Map<string, BoardListing>> {
  const wanted = new Map<string, { provider: string; slug: string }>();
  for (const ad of ads) {
    const at = atsFromUrl(ad.url);
    if (at === null) continue;
    wanted.set(`${at.provider}:${at.slug}`, { provider: at.provider, slug: at.slug });
  }

  const listings = new Map<string, BoardListing>();
  for (const [key, at] of wanted) {
    try {
      const rows = await adapterFor(at.provider as never).list(at.slug);
      listings.set(key, {
        titles: new Set(rows.map((r) => normaliseTitle(r.title))),
        size: rows.length,
      });
      console.log(`  board ${key}: ${rows.length} role(s) listed`);
    } catch (err: unknown) {
      listings.set(key, {
        titles: new Set<string>(),
        size: 0,
        failure: String(err).slice(0, 100),
      });
      console.log(`  board ${key}: could not be listed (${String(err).slice(0, 60)})`);
    }
  }
  return listings;
}

/**
 * Whether the employer's own board still lists this role.
 *
 * Matching is by normalised title rather than by URL, because the stored URL for
 * a Workday ad is truncated before the requisition id -- it ends at the location
 * segment -- so a URL comparison would miss every time and report an entire
 * board as closed. Measured against CommBank's 255-role board: 78 of 100 stored
 * ads matched by title, and the 22 that did not are roles that have since gone.
 *
 * Returns null when this ad did not come from a board this can ask, so the DOM
 * path runs unchanged.
 */
function checkBoard(ad: RawAd, listings: Map<string, BoardListing>): LivenessVerdict | null {
  const at = atsFromUrl(ad.url);
  if (at === null) return null;
  const listing = listings.get(`${at.provider}:${at.slug}`);
  if (listing === undefined) return null;
  const base = { id: ad.id, url: ad.url, checked_at: new Date().toISOString() };

  if (listing.failure !== undefined || listing.size === 0) {
    // A board that could not be listed, or listed nothing, is not evidence that
    // every role on it closed -- it is the shape of a broken adapter, a moved
    // endpoint, or a slug that stopped resolving. Exactly the failure
    // docs/checks.md catalogues, and the one this whole file exists to avoid.
    return {
      ...base,
      live: true,
      http_status: 0,
      unchecked: true,
      reason:
        listing.failure !== undefined
          ? `the employer's board could not be listed (${listing.failure})`
          : "the employer's board listed nothing at all, which is not the same as this role closing",
    };
  }

  if (listing.titles.has(normaliseTitle(ad.job_title))) {
    return {
      ...base,
      live: true,
      http_status: 200,
      reason: `still listed on the employer's own board (${listing.size} role(s) there)`,
    };
  }
  return {
    ...base,
    live: false,
    http_status: 200,
    reason: `no longer listed on the employer's own board (${listing.size} role(s) there)`,
  };
}

/**
 * Workable states whether a role is still open, so ask it rather than look.
 *
 * `jobs.workable.com` renders its listing on the client, so the DOM check below
 * reads an empty body and can only ever answer "unreadable" — which is honest
 * and is not an answer. The board publishes the same fact structurally:
 *
 *   GET /api/v1/jobs/<id>  ->  { ..., "state": "published" }   (404 when gone)
 *
 * This is the tier rule `pipeline/src/extract/` already applies to intake,
 * applied to liveness: an interface the operator of the site publishes beats
 * reading the page they render, and it is the difference between a source whose
 * ads can expire and one whose ads accumulate in the queue forever.
 *
 * Returns null when this is not a Workable url, so the DOM path runs unchanged.
 */
export async function checkWorkable(ad: RawAd): Promise<LivenessVerdict | null> {
  const match = /jobs\.workable\.com\/view\/([A-Za-z0-9]+)/.exec(ad.url);
  if (match === null) return null;
  const base = { id: ad.id, url: ad.url, checked_at: new Date().toISOString() };
  try {
    const job = await fetchJson<{ state?: unknown }>(
      `https://jobs.workable.com/api/v1/jobs/${match[1]}`,
    );
    const state = typeof job.state === "string" ? job.state : "";
    if (state === "published") {
      return { ...base, live: true, http_status: 200, reason: "the board reports it published" };
    }
    // Any other state is the board saying it is not on offer. Reported with the
    // word it used rather than translated, because a state this code has not
    // seen before should read as unfamiliar rather than as a known closure.
    return {
      ...base,
      live: false,
      http_status: 200,
      reason: `the board reports state "${state === "" ? "(absent)" : state}"`,
    };
  } catch (err: unknown) {
    if (err instanceof HttpError && err.status === 404) {
      return { ...base, live: false, http_status: 404, reason: "the board no longer has this job" };
    }
    // Same rule as the DOM path: a request that failed is not evidence a role
    // closed, so nothing is dropped on a transient fault.
    return {
      ...base,
      live: true,
      http_status: 0,
      unchecked: true,
      reason: `the board could not be asked (${String(err).slice(0, 60)})`,
    };
  }
}

/**
 * Exported so the same logic can be pointed at a set of ads this step does not
 * normally walk. `main` reads the pre-filter queue, and a role that has been
 * scored has already left it — so "is this scored role still open" is a question
 * this file can answer and does not ask.
 */
export async function checkOne(
  page: Page,
  ad: RawAd,
  listings: Map<string, BoardListing> = new Map(),
): Promise<LivenessVerdict> {
  // An ad the person pasted in is not this step's to open. Its address was typed
  // by an account rather than found by a scraper, and a verdict that closed it
  // would file away a role he added by hand. Callers filter these out first
  // (`withoutPasted` here, `chooseRechecks` in recheck-closed.ts, which hands
  // the source across in `adForCheck`); this is the last line, and it asks
  // nothing of anyone.
  if (ad.source === "pasted") {
    return {
      id: ad.id,
      url: ad.url,
      checked_at: new Date().toISOString(),
      live: true,
      http_status: 0,
      unchecked: true,
      reason: "a pasted ad is not checked: the person added it by hand",
    };
  }

  // Before the browser. A board that publishes its own state is asked directly.
  const structural = await checkWorkable(ad);
  if (structural !== null) return structural;

  const fromBoard = checkBoard(ad, listings);
  if (fromBoard !== null) return fromBoard;

  const base = { id: ad.id, url: ad.url, checked_at: new Date().toISOString() };

  let status = 0;
  try {
    const response = await page.goto(ad.url, {
      waitUntil: "domcontentloaded",
      timeout: NAV_TIMEOUT_MS,
    });
    status = response === null ? 0 : response.status();
  } catch (err: unknown) {
    // A navigation failure is not evidence the role closed — the network, a
    // redirect loop, or a slow board all land here. Reported as an error and
    // treated as live so nothing is dropped on a transient fault.
    return { ...base, live: true, http_status: 0, reason: `check failed: ${String(err).slice(0, 80)}` };
  }

  if (status >= 400) {
    return { ...base, live: false, http_status: status, reason: `board returned ${status}` };
  }

  let text = "";
  try {
    text = await page.evaluate(() => document.body.innerText.slice(0, 3000));
  } catch {
    return { ...base, live: true, http_status: status, reason: "page text unreadable, assumed live" };
  }

  // An empty body is not an absent listing. Client-rendered boards -- Workable
  // among them -- have nothing in `innerText` at `domcontentloaded`, and the
  // closed check is a search for a phrase, so it finds nothing and the ad passes.
  // That is the vacuous pass `docs/checks.md` catalogues: an absence assertion
  // satisfied by there being nothing to assert over.
  //
  // Waiting longer is not the fix. The right answer for a board this step cannot
  // read is to say so, so that "0 dead" on a source is read as "not checked"
  // rather than as "all still open".
  if (text.trim().length < MIN_READABLE_CHARS) {
    return {
      ...base,
      live: true,
      http_status: status,
      unchecked: true,
      reason: `page served ${status} but rendered no readable text, so nothing was checked`,
    };
  }

  const closed = CLOSED_PHRASES.exec(text);
  if (closed !== null) {
    return { ...base, live: false, http_status: status, reason: `page says "${closed[0]}"` };
  }

  return { ...base, live: true, http_status: status, reason: "ad page still serving the listing" };
}

/** Resolve `--limit <n>`, for sampling rather than sweeping the whole queue. */
function resolveLimit(argv: string[]): number {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--limit" && i + 1 < argv.length) return Number(argv[i + 1]);
    if (argv[i].startsWith("--limit=")) return Number(argv[i].slice("--limit=".length));
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * True when this ad is answered without loading a page.
 *
 * Workable is asked over its own API, which is one request; an employer board
 * was listed once for every ad on it. Neither needs the per-page courtesy pause,
 * and applying it anyway would add twenty minutes to a run for nothing.
 */
function answeredWithoutLoading(ad: RawAd): boolean {
  return atsFromUrl(ad.url) !== null || /jobs\.workable\.com\/view\//.test(ad.url);
}

/**
 * How long a live verdict is kept before the ad is loaded again. 0 checks
 * every ad every run, as every run did until 16 October 2026.
 *
 * The apply cycle runs this four times a day. On 16 October it visited the
 * same 792 ads at 16:05 and at 19:04, 28 minutes each time, and found one more
 * closed ad the second time; those minutes come out of the autopilot's share
 * of the cycle's two hours, and three runs that week stopped at a 38 to
 * 44-minute budget. A closure is kept for good: SEEK does not reopen an ad.
 */
const REUSE_HOURS = Number(process.env.LIVENESS_REUSE_HOURS ?? "20");

/** The verdicts the last run wrote, by id. An absent or unreadable file is none. */
async function previousVerdicts(file: string): Promise<Map<string, LivenessVerdict>> {
  try {
    const report = JSON.parse(await readFile(file, "utf8")) as { verdicts?: LivenessVerdict[] };
    return new Map((report.verdicts ?? []).filter((v) => typeof v.id === "string").map((v) => [v.id, v]));
  } catch {
    return new Map();
  }
}

/**
 * Which ads need loading, and which keep the verdict this step gave them last.
 *
 * Kept: a closure this step found (not one the autopilot recorded, which
 * `isClosedVerdict` reads with its own rules), and a live verdict that was
 * actually read within `hours`. Never kept: an unreadable or unreachable page,
 * which was never evidence, and anything for an ad whose URL has changed.
 */
export function splitByLastCheck(
  ads: RawAd[],
  previous: Map<string, LivenessVerdict>,
  now: Date,
  hours: number,
): { reused: LivenessVerdict[]; toCheck: RawAd[] } {
  const reused: LivenessVerdict[] = [];
  const toCheck: RawAd[] = [];
  for (const ad of ads) {
    const v = previous.get(ad.id);
    const fromThisStep = v !== undefined && v.source === undefined;
    const read = v !== undefined && v.unchecked !== true && v.http_status !== 0 && v.url === ad.url;
    const age = v === undefined ? NaN : now.getTime() - Date.parse(v.checked_at);
    const fresh = Number.isFinite(age) && age >= 0 && age < hours * 3_600_000;
    if (hours > 0 && v !== undefined && fromThisStep && read && (v.live === false || fresh)) reused.push(v);
    else toCheck.push(ad);
  }
  return { reused, toCheck };
}

/**
 * How long a closure the autopilot's sweep recorded is carried across this
 * step's rewrites, from the last time the sweep saw it.
 *
 * Bounded where this step's own closures are kept for good, because the sweep's
 * finding is weaker: "no apply control on the ad" is also what a slow render
 * looks like. The bound costs nothing while an ad stays closed, since the sweep
 * loads a role it would send every run and records it again.
 */
export const SWEEP_CLOSURE_DAYS = 14;

/**
 * The closures the autopilot's sweep recorded, which this step's rewrite must not lose.
 *
 * This step checks the queue's work list, and a scored role is not on it (41 of
 * 19,801 on the Pi on 2 November 2026), so it never gives a verdict for the
 * roles the autopilot sends. It rebuilds the file from what it checked, and
 * every cycle runs it, then prepare, then the autopilot: a closure the sweep
 * recorded was gone before prepare could read it. `chooseForDocuments` counted
 * those closed ads as prepared and waiting to be sent, so up to ten of the
 * day's fifteen slots were held by roles that could never go, and prepare wrote for
 * fewer roles than the cap allowed (CLAUDE.md, "A closed ad holds no slot").
 *
 * Only an entry `isClosedVerdict` reads as closed, not a hand-off. A verdict
 * this step just wrote for the role wins, as newer evidence. Nothing here can
 * cost a send: the autopilot does not read this file to decide, it loads the
 * page, so an ad the sweep misread goes out on the next run that sees its
 * control. Only prepare and the board read a closure.
 */
export function carriedClosures(
  previous: ReadonlyMap<string, LivenessVerdict>,
  written: readonly LivenessVerdict[],
  now: Date,
  days: number = SWEEP_CLOSURE_DAYS,
): LivenessVerdict[] {
  const looked = new Set(written.map((v) => v.id));
  const oldest = now.getTime() - days * 86_400_000;
  return [...previous.values()].filter((v) => {
    if (v.source !== "autopilot" || looked.has(v.id) || !isClosedVerdict(v)) return false;
    const at = Date.parse(v.checked_at);
    return Number.isFinite(at) && at >= oldest;
  });
}

/**
 * Write the report: this run's verdicts, and the sweep's closures carried over.
 *
 * The file is read here rather than when the run began: a run can take half an
 * hour, and an autopilot that finished meanwhile recorded what it found.
 */
export async function writeLivenessReport(outFile: string, own: LivenessVerdict[], now: Date): Promise<LivenessReport> {
  const verdicts = [...own, ...carriedClosures(await previousVerdicts(outFile), own, now)];
  const dead = verdicts.filter((v) => !v.live).length;
  const report: LivenessReport = {
    generated_at: now.toISOString(),
    checked: verdicts.length,
    live: verdicts.length - dead,
    dead,
    errors: verdicts.filter((v) => v.http_status === 0).length,
    unchecked: verdicts.filter((v) => v.unchecked === true).length,
    verdicts,
  };
  await mkdir(join(outFile, ".."), { recursive: true });
  await writeFile(outFile, JSON.stringify(report, null, 2) + "\n", "utf8");
  return report;
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());
  const limit = resolveLimit(stripProfileArgs());

  const ids = (await workList(profile.queueFile)).slice(0, limit);
  const known = new Set(
    (await readdir(profile.rawDir)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)),
  );

  // Read every ad before checking any, so each employer board is asked once
  // rather than once per role. See listBoards.
  const read: RawAd[] = [];
  for (const id of ids) {
    if (!known.has(id)) continue;
    read.push(JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd);
  }
  const { kept: ads, pasted } = withoutPasted(read);
  if (pasted > 0) console.log(`liveness [${profile.slug}]: ${pasted} pasted ad(s) left alone (the person added them by hand)`);

  const outFile = join(profile.queueFile, "..", "liveness.json");
  const { reused, toCheck } = splitByLastCheck(ads, await previousVerdicts(outFile), new Date(), REUSE_HOURS);
  if (reused.length > 0) {
    console.log(
      `liveness [${profile.slug}]: ${reused.length} verdict(s) kept from the last run (a closure, or live and checked in the ` +
        `past ${REUSE_HOURS} hours); ${toCheck.length} to check`,
    );
  }

  const listings = await listBoards(toCheck);

  let browser: Browser | null = null;
  const verdicts: LivenessVerdict[] = [...reused];

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      locale: "en-AU",
    });
    const page = await context.newPage();

    for (const ad of toCheck) {
      const verdict = await checkOne(page, ad, listings);
      verdicts.push(verdict);
      if (!verdict.live) console.log(`dead  ${ad.id} (${verdict.reason})`);
      // Only pause when a page was actually loaded. An ad answered from a board
      // listing cost this run no request at all -- the listing was fetched once,
      // above -- and the delay is a courtesy to a server rather than a rate
      // limit on ourselves.
      if (!answeredWithoutLoading(ad)) await sleep(DELAY_MS);
    }
  } finally {
    await browser?.close();
  }

  const report = await writeLivenessReport(outFile, verdicts, new Date());
  const unchecked = report.unchecked ?? 0;

  console.log(
    `liveness [${profile.slug}]: ${report.checked} verdicts, ${toCheck.length} visited this run, ` +
      `${report.checked - unchecked} actually checked, ${report.live - unchecked} live, ` +
      `${report.dead} dead, ${report.errors} unreachable, ${unchecked} unreadable`,
  );
  if (unchecked > 0) {
    // Named by host, because this is a property of a board rather than of an ad,
    // and the useful next move is either a wait strategy for that board or an
    // acceptance that this step cannot speak for it.
    const hosts = new Map<string, number>();
    for (const v of verdicts) {
      if (v.unchecked !== true) continue;
      let host = v.url;
      try {
        host = new URL(v.url).host;
      } catch {
        // Leave the raw url; a malformed one is worth seeing whole.
      }
      hosts.set(host, (hosts.get(host) ?? 0) + 1);
    }
    console.log(
      "  unreadable (treated as live, but nothing was checked): " +
        [...hosts.entries()].map(([h, n]) => `${n} ${h}`).join(", "),
    );
  }
}

// Command and library both, like every other step that has a testable part.
//
// Without this guard, importing anything from this file RUNS A FULL SWEEP: 776
// page loads through a real browser, started by nothing more than a type
// import. That is not hypothetical — it happened while checking the Workable
// path above, and it ran for two minutes before anybody noticed what had
// started it. Every other step in this pipeline carries the same guard.
if (/[\\/]liveness\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("liveness failed:", err);
    process.exit(1);
  });
}

/**
 * Merge verdicts learned outside the liveness step into liveness.json.
 *
 * The autopilot loads every candidate's page each night to check the apply
 * control, and until 24 September 2026 threw the result away: an ad it found
 * closed was scored and written for again the next night. Written here by id,
 * newest wins, and the report's counts are recomputed.
 */
export async function recordVerdicts(
  syncRoot: string,
  learned: Array<{ id: string; live: boolean; reason: string; url?: string }>,
): Promise<void> {
  if (learned.length === 0) return;
  const path = join(syncRoot, "liveness.json");
  let report: { generated_at?: string; verdicts?: Array<Record<string, unknown>> } = {};
  try {
    report = JSON.parse(await readFile(path, "utf8")) as typeof report;
  } catch {
    report = {};
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const v of report.verdicts ?? []) if (typeof v.id === "string") byId.set(v.id, v);
  const now = new Date().toISOString();
  for (const v of learned) {
    byId.set(v.id, { ...(byId.get(v.id) ?? {}), id: v.id, url: v.url ?? byId.get(v.id)?.url ?? "", live: v.live, http_status: 200, reason: v.reason, checked_at: now, source: "autopilot" });
  }
  const verdicts = [...byId.values()];
  const dead = verdicts.filter((v) => v.live === false).length;
  const merged = {
    ...report,
    generated_at: report.generated_at ?? now,
    updated_at: now,
    checked: verdicts.length,
    live: verdicts.length - dead,
    dead,
    verdicts,
  };
  await mkdir(syncRoot, { recursive: true });
  await writeFile(path, JSON.stringify(merged, null, 2) + "\n", "utf8");
}

