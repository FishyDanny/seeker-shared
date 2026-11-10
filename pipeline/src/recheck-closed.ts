// Step 2f: check whether older scored roles are still advertised.
//
// Added 14 October 2026 at Danny's request: "the board should automatically
// archive jobs that are closed", checking roles older than 30 days each day,
// with a 10-day pause before checking one that was still open, and no check at
// all for an ad with a rolling intake.
//
// `liveness.ts` checks the pre-filter queue, and a scored role has left the
// queue, so nothing ever looked at a scored role again: on the Pi that day,
// 4,692 roles more than 30 days old were still New Match on the board.
//
// What this writes, and what it does not:
//
// - It writes `sync/<slug>/scored-liveness.json` and nothing else. Not
//   `liveness.json`, which the nightly rebuilds from scratch and would take the
//   cooldowns with it.
// - **It never writes a status.** "Archived" is one of the outcome statuses the
//   operator records, and the analytics read it as one; a closed ad is a fact
//   about the employer, not a decision. The board files a closed role away by
//   reading this file (server/src/closures.ts), and only while its status is
//   still New Match: a role the person has acted on stays where they put it.
// - It fails open, as liveness does: a page that could not be read is
//   "unchecked", never closed, and waits for the next check.
//
// Run:  npm run recheck-closed -- --profile danny [--limit 300] [--dry-run]
//       npm run recheck-closed -- --profile danny --ids a,b,c
//
// `--ids` (9 November 2026) checks the named roles now, at most five, whatever
// their age and however recently they were checked: the hand-send queue
// (hand-send-queue.ts, W13) needs its five rechecked as live the day they are
// shown. This file stays the only writer of scored-liveness.json. A pasted ad,
// an ad with no readable raw file, a rolling intake and a role already found
// closed are still not opened, and each is named.
//
// On the Pi it runs on its own timer at 03:30 (deploy/seeker-recheck.timer,
// scripts/pi-recheck-closed.sh), not in the morning run, which already runs
// close to its four-hour limit.

import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type Browser } from "playwright";
import { atsFromUrl } from "./extract/ats-url.js";
import { checkOne, listBoards } from "./liveness.js";
import { loadProfile, resolveSlug, stripProfileArgs } from "./profile.js";
import { writeFileAtomic } from "./atomic-write.js";
import type { LivenessVerdict, RawAd } from "./types.js";

const DAY_MS = 86_400_000;
/** A role is checked once it was found this many days ago. */
export const OLDER_THAN_DAYS = 30;
/** A role found still open is not checked again for this many days. */
export const COOLDOWN_DAYS = 10;
/** At most this many checks a run, best fit first. A SEEK page is a few seconds. */
export const DEFAULT_LIMIT = 300;
const DELAY_MS = Number(process.env.LIVENESS_DELAY_MS ?? "1200");
/**
 * Minutes a run may spend loading pages before it stops and saves. The timer
 * gives each profile 25 under the unit's hour; a run stopped by the budget is
 * not a failure, it is tomorrow's work.
 */
const MAX_MINUTES = Number(process.env.RECHECK_MAX_MINUTES ?? "25") || 25;

/**
 * An ad that says it recruits continuously. Such an ad stays up by design, so
 * checking it says nothing about the role, and Danny asked for none.
 */
export const ROLLING_INTAKE =
  /\b(rolling (basis|intake|recruitment|applications?|review)|applications? (will be |are )?(reviewed|assessed|considered|processed) (on a rolling basis|as (they are )?received)|ongoing (recruitment|intake)|talent (pool|community|pipeline)|expressions? of interest|always (hiring|accepting))\b/i;

/** One role's last check, as held in scored-liveness.json. */
export interface HeldVerdict {
  live: boolean;
  reason: string;
  checked_at: string;
  url: string;
  http_status: number;
  unchecked?: boolean;
}

export interface ScoredLivenessFile {
  updated_at: string;
  verdicts: Record<string, HeldVerdict>;
}

/** The parts of an evaluation this step reads. */
export interface RecheckCandidate {
  id: string;
  url: string;
  job_title: string;
  company: string;
  fitness_score: number;
  /** When the role was found: `scraped_at`, or `date_found` when absent. */
  found: string;
  status: string;
  /** The raw ad has `source: "pasted"`. Such a role is never checked: its address was typed by a person. */
  pasted?: boolean;
  /**
   * The raw ad is missing or will not parse. Such a role is never checked either:
   * the job record keeps the ad's address but not where the ad came from, and the
   * raw ad is the only thing that says whether a person typed it. Not knowing is
   * not the same as it being safe to open.
   */
  rawUnreadable?: boolean;
}

export interface RecheckPlan {
  chosen: RecheckCandidate[];
  /** Untouched roles older than the age limit. */
  old: number;
  alreadyClosed: number;
  inCooldown: number;
  rolling: number;
  /** Untouched roles whose ad was pasted in by the person, never checked. */
  pasted: number;
  /** Untouched roles whose raw ad could not be read, never checked. */
  noRawAd: number;
  /** Over the limit, left for the next run. */
  deferred: number;
}

/**
 * Which roles to check this run.
 *
 * Only roles still New Match: one the person has acted on is not filed away
 * whatever its ad does, so checking it would spend a page load on nothing.
 */
export function chooseRechecks(
  roles: RecheckCandidate[],
  held: Record<string, HeldVerdict>,
  isRolling: (id: string) => boolean,
  now: number,
  limit: number,
): RecheckPlan {
  const plan: RecheckPlan = { chosen: [], old: 0, alreadyClosed: 0, inCooldown: 0, rolling: 0, pasted: 0, noRawAd: 0, deferred: 0 };
  const due: RecheckCandidate[] = [];
  for (const role of roles) {
    if (role.status !== "New Match") continue;
    // Before anything else: a pasted ad's address was typed by a person and is
    // never loaded here, whatever its age, and no verdict can file the role away.
    if (role.pasted === true) {
      plan.pasted += 1;
      continue;
    }
    // Fail closed: a role whose raw ad cannot be read might be a pasted one.
    if (role.rawUnreadable === true) {
      plan.noRawAd += 1;
      continue;
    }
    const found = Date.parse(role.found);
    if (Number.isNaN(found) || now - found < OLDER_THAN_DAYS * DAY_MS) continue;
    plan.old += 1;
    const last = held[role.id];
    if (last !== undefined && !last.live) {
      plan.alreadyClosed += 1;
      continue;
    }
    if (last !== undefined && now - Date.parse(last.checked_at) < COOLDOWN_DAYS * DAY_MS) {
      plan.inCooldown += 1;
      continue;
    }
    if (isRolling(role.id)) {
      plan.rolling += 1;
      continue;
    }
    due.push(role);
  }
  due.sort((a, b) => b.fitness_score - a.fitness_score || Date.parse(a.found) - Date.parse(b.found));
  plan.chosen = due.slice(0, limit);
  plan.deferred = due.length - plan.chosen.length;
  return plan;
}

/** At most this many roles may be named with `--ids`: the hand-send queue's five. */
export const MAX_NAMED = 5;

/** The roles named with `--ids`, and why each one not checked is not, by id. */
export interface NamedRecheckPlan {
  chosen: RecheckCandidate[];
  /** Named, with no evaluation on disk. */
  unknown: string[];
  /** Moved past New Match: not filed away whatever its ad does. */
  notNewMatch: string[];
  /** Already found closed: a closed ad is never checked again. */
  alreadyClosed: string[];
  /** The ad recruits continuously, so its page says nothing about the role. */
  rolling: string[];
  /** Pasted by the person: its address was typed, and is never opened here. */
  pasted: string[];
  /** No readable raw ad on disk: it might be pasted, so it is not opened. */
  noRawAd: string[];
}

/**
 * The roles to check now, from the ids named with `--ids` (the hand-send queue,
 * W13, 9 November 2026). Age and the cooldown are waived: the queue needs these
 * five checked today, and a role found this week is younger than the age limit
 * by design. Everything that keeps a page from being opened is not waived:
 * a pasted ad, an ad with no readable raw file, a rolling intake, a role
 * already found closed, and one the person has moved on.
 */
export function chooseNamedRechecks(
  roles: RecheckCandidate[],
  ids: readonly string[],
  held: Record<string, HeldVerdict>,
  isRolling: (id: string) => boolean,
): NamedRecheckPlan {
  const plan: NamedRecheckPlan = { chosen: [], unknown: [], notNewMatch: [], alreadyClosed: [], rolling: [], pasted: [], noRawAd: [] };
  const byId = new Map(roles.map((r) => [r.id, r]));
  for (const id of ids) {
    const role = byId.get(id);
    if (role === undefined) plan.unknown.push(id);
    else if (role.status !== "New Match") plan.notNewMatch.push(id);
    else if (role.pasted === true) plan.pasted.push(id);
    else if (role.rawUnreadable === true) plan.noRawAd.push(id);
    else if (held[id] !== undefined && !held[id].live) plan.alreadyClosed.push(id);
    else if (isRolling(id)) plan.rolling.push(id);
    else plan.chosen.push(role);
  }
  return plan;
}

/**
 * The ids `--ids a,b,c` names, or null when the flag is absent. Throws on an id
 * that is not one, or on more than `MAX_NAMED`: each becomes a path.
 */
export function namedIds(argv: string[]): string[] | null {
  const i = argv.indexOf("--ids");
  if (i === -1) return null;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error("--ids needs a comma-separated list of job ids");
  const ids = [...new Set(value.split(",").map((s) => s.trim()).filter((s) => s !== ""))];
  if (ids.length === 0) throw new Error("--ids needs a comma-separated list of job ids");
  if (ids.length > MAX_NAMED) throw new Error(`--ids names ${String(ids.length)} roles; at most ${String(MAX_NAMED)} are checked on demand`);
  // The job-id rule `isSafeNotesId` (research/role-notes.ts) applies, restated
  // so this step does not load the research modules to check a string.
  const bad = ids.find((id) => !/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id));
  if (bad !== undefined) throw new Error(`"${bad}" is not a job id`);
  return ids;
}

/**
 * The ad a check is made on, from what this step holds of a role.
 *
 * Only what a check reads: the url decides the board, and the title is matched
 * against an employer board's listing. The source goes with it when it is
 * `pasted`, so `checkOne` refuses to open the ad even if a pasted role were
 * ever handed to it here.
 */
export function adForCheck(role: RecheckCandidate): RawAd {
  return {
    id: role.id,
    ...(role.pasted === true ? { source: "pasted" as const } : {}),
    url: role.url,
    job_title: role.job_title,
    company: role.company,
    body: "",
    body_hash: "",
    scraped_at: role.found,
  };
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());
  const argv = stripProfileArgs();
  const limit = Number(flag(argv, "limit") ?? DEFAULT_LIMIT) || DEFAULT_LIMIT;
  const dryRun = argv.includes("--dry-run");
  // The hand-send queue's ids, checked now (W13). Null runs the nightly sweep.
  const ids = namedIds(argv);
  const syncRoot = dirname(profile.jobsDir);
  const outFile = join(syncRoot, "scored-liveness.json");

  // Read-only: the operator's statuses decide what is still untouched.
  const overrides = (await readJson<Record<string, { status?: unknown }>>(join(syncRoot, "status-overrides.json"))) ?? {};
  const file = (await readJson<ScoredLivenessFile>(outFile)) ?? { updated_at: "", verdicts: {} };
  const held = file.verdicts ?? {};

  const roles: RecheckCandidate[] = [];
  // Named roles read only their own evaluations; the sweep reads every one.
  const names = ids !== null ? ids.map((id) => `${id}.json`) : (await readdir(profile.jobsDir)).filter((n) => n.endsWith(".json"));
  for (const name of names) {
    const job = await readJson<Record<string, unknown>>(join(profile.jobsDir, name));
    if (job === null || typeof job.id !== "string" || typeof job.url !== "string") continue;
    const override = overrides[job.id]?.status;
    roles.push({
      id: job.id,
      url: job.url,
      job_title: typeof job.job_title === "string" ? job.job_title : "",
      company: typeof job.company === "string" ? job.company : "",
      fitness_score: typeof job.fitness_score === "number" ? job.fitness_score : 0,
      found: typeof job.scraped_at === "string" && job.scraped_at !== "" ? job.scraped_at : String(job.date_found ?? ""),
      status: typeof override === "string" ? override : typeof job.status === "string" ? job.status : "New Match",
    });
  }

  // The ad text decides rolling intake, and the ad's source decides whether a
  // person typed its address. Read once per candidate that got this far, from the
  // raw ad on disk. An ad that is missing or will not parse is not checked: the
  // job record keeps the address and not where it came from (14 October 2026 it
  // was checked as usual; a pasted link with no raw ad was then opened).
  const bodies = new Map<string, string>();
  const isRolling = (id: string): boolean => ROLLING_INTAKE.test(bodies.get(id) ?? "");
  for (const role of roles) {
    if (role.status !== "New Match") continue;
    const ad = await readJson<{ body?: unknown; source?: unknown }>(join(profile.rawDir, `${role.id}.json`));
    if (ad === null || typeof ad !== "object" || Array.isArray(ad)) {
      role.rawUnreadable = true;
      continue;
    }
    if (typeof ad.body === "string") bodies.set(role.id, ad.body);
    if (ad.source === "pasted") role.pasted = true;
  }

  const now = Date.now();
  let chosen: RecheckCandidate[];
  if (ids !== null) {
    const named = chooseNamedRechecks(roles, ids, held, isRolling);
    // Each role not checked, by name: an unchecked role must not read as checked.
    const notChecked: Array<[string, string[]]> = [
      ["no evaluation on disk", named.unknown],
      ["moved past New Match", named.notNewMatch],
      ["already found closed", named.alreadyClosed],
      ["rolling intake (never checked)", named.rolling],
      ["pasted by you (never checked)", named.pasted],
      ["no readable ad on disk (never checked)", named.noRawAd],
    ];
    for (const [why, list] of notChecked) {
      if (list.length > 0) console.log(`recheck-closed [${profile.slug}]: not checked, ${why}: ${list.join(", ")}`);
    }
    console.log(`recheck-closed [${profile.slug}]: ${String(ids.length)} role(s) named, checking ${String(named.chosen.length)} now`);
    chosen = named.chosen;
  } else {
    const plan = chooseRechecks(roles, held, isRolling, now, limit);
    console.log(
      `recheck-closed [${profile.slug}]: ${plan.old} untouched role(s) older than ${OLDER_THAN_DAYS} days: ` +
        `${plan.alreadyClosed} already found closed, ${plan.inCooldown} checked in the last ${COOLDOWN_DAYS} days, ` +
        `${plan.rolling} rolling intake (never checked), ${plan.pasted} pasted by you (never checked), ` +
        `${plan.noRawAd} with no readable ad on disk (never checked), checking ${plan.chosen.length}` +
        (plan.deferred > 0 ? `, ${plan.deferred} left for the next run` : ""),
    );
    chosen = plan.chosen;
  }
  if (dryRun || chosen.length === 0) return;

  const ads: RawAd[] = chosen.map(adForCheck);
  const listings = await listBoards(ads);

  let browser: Browser | null = null;
  const verdicts: LivenessVerdict[] = [];
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      locale: "en-AU",
    });
    const page = await context.newPage();
    const stopAt = Date.now() + MAX_MINUTES * 60_000;
    for (const ad of ads) {
      if (Date.now() > stopAt) {
        console.log(`recheck-closed [${profile.slug}]: stopped at the ${MAX_MINUTES}-minute budget; the rest wait for the next run`);
        break;
      }
      const verdict = await checkOne(page, ad, listings);
      verdicts.push(verdict);
      held[ad.id] = {
        live: verdict.live,
        reason: verdict.reason,
        checked_at: verdict.checked_at,
        url: verdict.url,
        http_status: verdict.http_status,
        ...(verdict.unchecked === true ? { unchecked: true } : {}),
      };
      if (!verdict.live) console.log(`closed  ${ad.id} (${verdict.reason})`);
      // Saved as it goes, so a run cut short keeps what it learned.
      if (verdicts.length % 25 === 0) await save(outFile, held);
      if (atsFromUrl(ad.url) === null && !/jobs\.workable\.com\/view\//.test(ad.url)) {
        await new Promise((done) => setTimeout(done, DELAY_MS));
      }
    }
  } finally {
    await browser?.close();
    await save(outFile, held);
  }

  const closed = verdicts.filter((v) => !v.live).length;
  const unchecked = verdicts.filter((v) => v.unchecked === true || v.http_status === 0).length;
  console.log(
    `recheck-closed [${profile.slug}]: checked ${verdicts.length}: ${closed} closed, ` +
      `${verdicts.length - closed - unchecked} still open, ${unchecked} could not be read (treated as open)`,
  );
}

async function save(path: string, verdicts: Record<string, HeldVerdict>): Promise<void> {
  const body: ScoredLivenessFile = { updated_at: new Date().toISOString(), verdicts };
  await writeFileAtomic(path, `${JSON.stringify(body, null, 2)}\n`);
}

// Command and library both; importing this for a test must not start a sweep.
if (/[\\/]recheck-closed\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("recheck-closed failed:", err);
    process.exit(1);
  });
}
