// The one work list every scorer reads, and it reads liveness.
//
//   npm run work-list -- --profile <slug> [--rescore] [--limit N] [--revisit-estimates DAYS]
//                                                                  prints ids, one per line
//
// score.ts, ai-score.ts and the skill each built their own list from
// queue.json, and none of them read liveness.json -- whose own header claimed
// "the scoring step reads this file". On 22 September 2026 ten evaluations,
// resumes and letters were written for ads of which six were already closed;
// they landed on the board at 63-78 marked New Match and looked exactly like
// live matches. Three lists, three places to forget the same file.
//
// Four rules:
//
//   - An id liveness marked dead is left out. An ABSENT liveness file leaves
//     nothing out and says so -- an absent file must never read as "everything
//     is closed", which would be a quiet night by another route.
//   - A duplicate copy is left out; its primary is scored once. Except a live
//     listing of a group whose scored listing is dead: that is a repost, the
//     documents are on the dead id, and the autopilot records skipped_no_letter
//     on the live one every night until somebody notices. One per group, the
//     primary when it qualifies, goes FIRST.
//   - A role already scored under another listing is not scored again. See
//     "A role is scored once" below.
//   - An already-scored id is left out unless `rescore` is asked for.
//   - Explicit ids bypass the queue entirely.
//   - A role a person pasted (`source: "pasted"`) that no model has scored is
//     listed FIRST, in every mode, whatever the pre-filter said and whatever
//     group dedupe put it in. See "A pasted role" below.
//
// ## A role is scored once
//
// dedupe.ts makes a queued listing the group's primary even over an older copy
// that is already scored, because every copy is skipped on the premise that
// the primary is in the work list (30 August 2026). This list then scored that
// primary as if the role were new. On 3 October 2026 the Pi's audit counted
// 1,281 "duplicate copies that were scored anyway"; of the 359 evaluated since
// 28 September, 205 were a second model score for a role whose first
// model-scored listing was not marked closed and inside the 21-day window
// (an upper bound: a scored listing has left the queue, so liveness never
// re-checks it, and "not marked closed" is not "open").
//
// So a listing is left out when another listing of the same group HOLDS the
// role: it has an evaluation, liveness has not marked it closed, and -- for a
// model scorer -- the evaluation is a real score (or an estimate the operator
// has acted on) on an ad still inside the policy's age window, dated the way
// the autopilot dates it: the last quick-apply confirmation, else the scrape.
// Past the window nothing would send the old listing, so the fresh one is
// scored; that was 35 of the 359. The deterministic scorer counts any
// evaluation and knows no window. `rescore` turns the rule off.
//
// This list copies nothing from a dead id to its repost. `carry-reposts.ts`
// does, before scoring, for an exact repost (identical body, same employer),
// through the landing doors and keeping the original digests -- so it never
// stamps fresh sot_block_hashes onto old prose, which was the objection to
// copying. A repost it could not carry still comes FIRST here, to be re-scored.
//
// ## Estimates, and why a model scorer revisits them
//
// "Already scored" used to mean any file in jobs/. A night with no model route
// scores through score.ts and writes `deterministic-lexical` estimates, and
// from then on every scorer -- the api-key, the router, the skill's own
// delegation -- left those ids alone, because a file existed. The autopilot
// refuses an estimate by policy (`requireScoredBy`), so the role sat at 70+ on
// the board, was never applied for, and aged past `maxAdAgeDays`. On 25
// September 2026 that was 1,029 roles. CLAUDE.md says an estimate "queues a
// role for model scoring"; nothing actually queued it.
//
// `revisitEstimates` is that queue. It is passed only by a model scorer: the
// deterministic scorer must never re-score anything a model wrote, and a
// deterministic re-score of its own estimate is the same number again. With it
// on, the list is ordered quick-apply first and newest first, so a capped run
// spends its budget on the ads that can still be applied for, and an estimate
// older than the policy's ad-age window is left out -- nothing will apply for
// it, so a real score would be judgement spent on a role nobody can send.
//
// ## A pasted role
//
// Ruling D2 (22 October 2026). On a host whose scoring is left to the Claude
// Code session, the session scores what this list hands it, and the list was
// the pre-filter's. A pasted "Business Analyst, Pricing" the title rules
// rejected reached no sitting, and its page said it waited for one for ever.
// A person chose a pasted role, so it is on this list, first, until a model
// has scored it: the pre-filter passes it and marks its verdict `pasted`
// (prefilter.ts); one pasted after the pre-filter ran is found among the raw
// ads the queue does not know, which are read to see; and its estimate is
// revisited whatever its age, on every list, the deterministic scorer's and a
// sitting's plain one included (re-review N3). A copy in a dedupe group is listed too, since its
// own id is the one the person's page asks about. One the operator has acted on
// is theirs, as any estimate is.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isClosedVerdict } from "./liveness-verdict.js";
import { isEstimate } from "./scoring/instrument.js";

export interface WorkListOptions {
  rescore?: boolean;
  limit?: number;
  ids?: string[];
  /** Where to say what was excluded and why. Defaults to console.log. */
  note?: (message: string) => void;
  /**
   * Model scorers only. An id whose evaluation is an estimate (score.ts, or no
   * `scored_by`) counts as unscored, provided the ad was scraped within
   * `maxAgeDays`; and the whole list is ordered quick-apply first, newest first.
   */
  revisitEstimates?: { maxAgeDays: number; now?: Date };
}

interface QueueShape {
  pass?: unknown;
  reject?: unknown;
  verdicts?: Array<{ id?: unknown; pasted?: unknown }>;
  duplicates?: Array<{ primary?: unknown; copies?: unknown }>;
}

/** Whether a raw ad was pasted in by a person. One that cannot be read is not known to be. */
async function isPastedAd(syncRoot: string, id: string): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(join(syncRoot, "raw", `${id}.json`), "utf8")) as { source?: unknown }).source === "pasted";
  } catch {
    return false;
  }
}

/**
 * The most raw ads the queue does not know that one work list reads to find a
 * paste. Between two pre-filter runs the desktop app can push hundreds of new
 * ads, and each would be a read on every call; past this many the rest wait
 * for the next pre-filter run, which passes a paste by its source.
 */
const UNQUEUED_READS = 500;

/**
 * The roles a person pasted that no model has scored (see "A pasted role"):
 * those the pre-filter marked, those pasted since it ran (the raw ads the queue
 * does not know and nothing has scored, read to see, at most
 * `UNQUEUED_READS` of them), and, for a model scorer, pasted estimates. In that
 * order, each once.
 */
async function pastedRoles(
  syncRoot: string,
  queue: QueueShape,
  scored: ReadonlySet<string>,
  estimates: ReadonlySet<string>,
  note: (message: string) => void,
): Promise<string[]> {
  const known = new Set<string>();
  const marked: string[] = [];
  for (const verdict of queue.verdicts ?? []) {
    if (typeof verdict.id !== "string") continue;
    known.add(verdict.id);
    if (verdict.pasted === true) marked.push(verdict.id);
  }
  for (const list of [queue.pass, queue.reject]) {
    for (const entry of Array.isArray(list) ? list : []) if (typeof entry === "string") known.add(entry);
  }
  let rawIds: string[] = [];
  try {
    rawIds = (await readdir(join(syncRoot, "raw"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  } catch {
    rawIds = [];
  }
  const unqueued = rawIds.filter((id) => !known.has(id) && !scored.has(id));
  const since: string[] = [];
  for (const id of unqueued.slice(0, UNQUEUED_READS)) if (await isPastedAd(syncRoot, id)) since.push(id);
  if (unqueued.length > UNQUEUED_READS) {
    note(
      `[work-list] ${String(unqueued.length - UNQUEUED_READS)} ad(s) the pre-filter has not seen were not read for a paste; ` +
        "its next run passes any paste among them",
    );
  }
  const estimated: string[] = [];
  for (const id of estimates) if (await isPastedAd(syncRoot, id)) estimated.push(id);
  return [...new Set([...marked, ...since, ...estimated])].filter((id) => !scored.has(id) || estimates.has(id));
}

/**
 * The pasted roles whose only score is an estimate: the ones this list keeps
 * for a model to score. A step that cannot reach a model (run-steps.ts) does
 * not count them as work it left undone.
 */
export async function pastedEstimateIds(syncRoot: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of await estimateIds(syncRoot, await scoredIds(syncRoot))) {
    if (await isPastedAd(syncRoot, id)) out.add(id);
  }
  return out;
}

interface LivenessShape {
  verdicts?: Array<{ id?: unknown; live?: unknown; source?: unknown; reason?: unknown; url?: unknown }>;
}

async function scoredIds(syncRoot: string): Promise<Set<string>> {
  try {
    return new Set((await readdir(join(syncRoot, "jobs"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set();
  }
}

/** Of the scored ids, the ones whose evaluation is an estimate. */
async function estimateIds(syncRoot: string, scored: Set<string>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of scored) {
    try {
      const parsed = JSON.parse(await readFile(join(syncRoot, "jobs", `${id}.json`), "utf8")) as { scored_by?: unknown };
      if (isEstimate(typeof parsed.scored_by === "string" ? parsed.scored_by : undefined)) out.add(id);
    } catch {
      // Unreadable is not an estimate: nothing here knows what it is, and a
      // model run is not the place to overwrite it.
    }
  }
  return out;
}

/** When each ad was scraped, in milliseconds; absent when the raw ad cannot be read. */
async function scrapedAt(syncRoot: string, ids: Iterable<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const id of ids) {
    try {
      const parsed = JSON.parse(await readFile(join(syncRoot, "raw", `${id}.json`), "utf8")) as { scraped_at?: unknown };
      const t = typeof parsed.scraped_at === "string" ? Date.parse(parsed.scraped_at) : NaN;
      if (Number.isFinite(t)) out.set(id, t);
    } catch {
      // No raw ad: the scorer will report it as such.
    }
  }
  return out;
}

/** Ids applyability marked quick-apply. Empty when there is no report. */
export async function quickApplyIds(syncRoot: string): Promise<Set<string>> {
  return applyabilityIds(syncRoot, true);
}

/** Ids applyability marked as handing off to the employer. Empty when there is no report. */
export async function linkOutIds(syncRoot: string): Promise<Set<string>> {
  return applyabilityIds(syncRoot, false);
}

async function applyabilityIds(syncRoot: string, quick: boolean): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await readFile(join(syncRoot, "applyability.json"), "utf8")) as {
      verdicts?: Array<{ id?: unknown; quick_apply?: unknown }>;
    };
    const out = new Set<string>();
    for (const v of parsed.verdicts ?? []) {
      if (typeof v.id === "string" && v.quick_apply === quick) out.add(v.id);
    }
    return out;
  } catch {
    return new Set();
  }
}

/**
 * A role only a person can send: its ad is not a SEEK page, or SEEK says its
 * Apply hands off. The pipeline's side of the hand-over list's test
 * (server/src/handovers.ts), looser in one direction: a Jora role whose copy
 * is Quick Apply counts here too, and it needs its letter either way.
 */
export function needsAPerson(url: string, id: string, linkOut: ReadonlySet<string>): boolean {
  let seek = false;
  try {
    seek = /(^|\.)seek\.com(\.au)?$/i.test(new URL(url).hostname);
  } catch {
    seek = false;
  }
  return !seek || linkOut.has(id);
}

/** The share of each letters-only batch kept for roles only a person can send. */
export const HANDOVER_LETTER_SHARE = 1 / 3;

/**
 * A batch of `cap` from `ordered`: up to `share` of it from the reserved
 * items, the rest from the others, each side in the order given and a side
 * with too few giving its places to the other. Returned in the order given.
 */
export function withShare<T>(ordered: readonly T[], reserved: (item: T) => boolean, cap: number, share: number): T[] {
  const mine = ordered.filter(reserved);
  const rest = ordered.filter((item) => !reserved(item));
  const fromRest = Math.min(rest.length, cap - Math.min(mine.length, Math.ceil(cap * share)));
  const picked = new Set<T>([...mine.slice(0, cap - fromRest), ...rest.slice(0, fromRest)]);
  return ordered.filter((item) => picked.has(item));
}

/**
 * When applyability last confirmed each quick-apply ad, in milliseconds.
 *
 * The autopilot dates an ad from this confirmation when there is one and from
 * the scrape otherwise (`adAgeDays`), so "is this listing still inside the
 * window" is asked the same way here. Empty when there is no report.
 */
async function quickApplyConfirmedAt(syncRoot: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const parsed = JSON.parse(await readFile(join(syncRoot, "applyability.json"), "utf8")) as {
      verdicts?: Array<{ id?: unknown; quick_apply?: unknown; checked_at?: unknown }>;
    };
    for (const v of parsed.verdicts ?? []) {
      if (typeof v.id !== "string" || v.quick_apply !== true || typeof v.checked_at !== "string") continue;
      const t = Date.parse(v.checked_at);
      if (Number.isFinite(t)) out.set(v.id, t);
    }
  } catch {
    // No report: every listing is dated by its scrape.
  }
  return out;
}

/** Job ids already in the submission ledger. Only a missing ledger reads as empty. */
export async function ledgerJobIds(syncRoot: string): Promise<Set<string>> {
  const sent = new Set<string>();
  try {
    const ledger = JSON.parse(await readFile(join(syncRoot, "submission-ledger.json"), "utf8")) as {
      entries?: Array<{ job_id?: unknown }>;
    };
    for (const e of ledger.entries ?? []) if (typeof e.job_id === "string") sent.add(e.job_id);
  } catch (err: unknown) {
    // CLAUDE.md: never read an unreadable ledger as an empty one.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return sent;
}

/**
 * Roles the autopilot could send today: quick-apply on SEEK, not marked closed,
 * not already in the ledger. For ordering and narrowing work that costs time or
 * money; a stale report costs that work a role, never an application a claim.
 */
export async function sendableIds(syncRoot: string): Promise<Set<string>> {
  const quick = await quickApplyIds(syncRoot);
  const dead = (await deadIds(syncRoot)) ?? new Set<string>();
  const sent = await ledgerJobIds(syncRoot);
  return new Set([...quick].filter((id) => !dead.has(id) && !sent.has(id)));
}

/** Ids liveness marked dead, or null when there is no liveness report. */
export async function deadIds(syncRoot: string): Promise<Set<string> | null> {
  let raw: LivenessShape;
  try {
    raw = JSON.parse(await readFile(join(syncRoot, "liveness.json"), "utf8")) as LivenessShape;
  } catch {
    return null;
  }
  const dead = new Set<string>();
  for (const v of raw.verdicts ?? []) {
    if (typeof v.id === "string" && isClosedVerdict(v)) dead.add(v.id);
  }
  return dead;
}

/**
 * Ids the operator has acted on: a status they advanced in status-overrides.json,
 * or a resume variant they attached, recorded in job-meta.json. Both files are
 * owned by the dashboard (CLAUDE.md, Persistence) and are only read here. An
 * absent file is an empty set; an unreadable one is not, because "nobody has
 * touched anything" is not what a parse error says.
 */
async function operatorTouched(syncRoot: string): Promise<Set<string>> {
  const out = new Set<string>();
  const overrides = await readOperatorFile(syncRoot, "status-overrides.json");
  for (const id of Object.keys(overrides)) out.add(id);
  const meta = await readOperatorFile(syncRoot, "job-meta.json");
  for (const [id, entry] of Object.entries(meta)) {
    const variant = (entry as { resume_variant?: unknown } | null)?.resume_variant;
    if (typeof variant === "string" && variant.trim() !== "") out.add(id);
  }
  return out;
}

async function readOperatorFile(syncRoot: string, name: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(join(syncRoot, name), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  const parsed = JSON.parse(text) as unknown;
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

export async function buildWorkList(syncRoot: string, options: WorkListOptions): Promise<string[]> {
  const note = options.note ?? ((m: string) => console.log(m));
  if (options.ids && options.ids.length > 0) return [...options.ids];

  let queue: QueueShape;
  try {
    queue = JSON.parse(await readFile(join(syncRoot, "queue.json"), "utf8")) as QueueShape;
  } catch {
    note("[work-list] no queue.json: the pre-filter has not run, so there is nothing to score");
    return [];
  }
  // Ids as strings, or as { id } objects -- both shapes have been written.
  const pass = Array.isArray(queue.pass)
    ? queue.pass
        .map((entry) => (typeof entry === "object" && entry !== null ? (entry as { id?: unknown }).id : entry))
        .filter((id): id is string => typeof id === "string")
    : [];
  const scored = await scoredIds(syncRoot);
  const revisit = options.revisitEstimates;
  const estimates = revisit === undefined ? new Set<string>() : await estimateIds(syncRoot, scored);
  const dead = await deadIds(syncRoot);
  if (dead === null) {
    note("[work-list] no liveness.json: nothing is excluded for being closed. Run liveness before scoring to stop spending tailoring on closed ads.");
  }
  const isDead = (id: string): boolean => dead !== null && dead.has(id);

  // The queue the pre-filter writes never lists an estimate: prefilter.ts skips
  // every id that has a jobs/ file. So a revisit that walked `pass` alone
  // revisited nothing -- 175 estimates on the Pi, "0 estimate(s) queued" --
  // and the estimates are walked here as well, after the queue, in the order
  // the directory listed them. A closed one, a copy and one outside the window
  // are excluded below exactly as a queued id is.
  const inQueue = new Set(pass);
  // An estimate the operator has acted on is theirs. Re-scoring rewrites the
  // evaluation, which the Persistence rules forbid once they have advanced the
  // status, and below the threshold removes the resume -- and the only resume
  // an estimate ever has is a variant they attached. Both files are theirs
  // and are read here, never written.
  const operators = revisit === undefined ? new Set<string>() : await operatorTouched(syncRoot);
  const now = (revisit?.now ?? new Date()).getTime();
  const ageLimitMs = revisit === undefined ? 0 : revisit.maxAgeDays * 86_400_000;

  const groups: string[][] = [];
  const copies = new Set<string>();
  for (const group of queue.duplicates ?? []) {
    const primary = typeof group.primary === "string" ? group.primary : null;
    const groupCopies = Array.isArray(group.copies) ? group.copies.filter((c): c is string => typeof c === "string") : [];
    for (const copy of groupCopies) copies.add(copy);
    groups.push(primary === null ? groupCopies : [primary, ...groupCopies]);
  }

  // Which scored listings hold their role. Dated only for a model scorer, and
  // only for the scored members of a group, so the cost is a read per
  // duplicate that already has an evaluation.
  const scoredMembers = groups.flat().filter((id) => scored.has(id));
  const memberSeen = revisit === undefined ? new Map<string, number>() : await scrapedAt(syncRoot, scoredMembers);
  const confirmed = revisit === undefined ? new Map<string, number>() : await quickApplyConfirmedAt(syncRoot);
  const holdsRole = (id: string): boolean => {
    if (!scored.has(id) || isDead(id)) return false;
    if (revisit === undefined) return true;
    if (estimates.has(id) && !operators.has(id)) return false;
    if (ageLimitMs <= 0) return true;
    // Unknown age is too old, as it is for an estimate below: nothing can say
    // the listing is still worth sending.
    const dates = [memberSeen.get(id), confirmed.get(id)].filter((t): t is number => t !== undefined);
    return dates.length > 0 && now - Math.max(...dates) <= ageLimitMs;
  };

  const reposts: string[] = [];
  const roleHeld = new Set<string>();
  for (const members of groups) {
    const holder = members.find(holdsRole);
    if (holder !== undefined) {
      for (const id of members) if (id !== holder) roleHeld.add(id);
      continue;
    }
    // A repost: a listing of the role was scored and is now closed, and
    // another is live and unscored. One per group, the primary when it
    // qualifies, so two live copies of one dead ad are not both scored.
    if (members.some((id) => scored.has(id) && isDead(id))) {
      const live = members.filter((id) => !isDead(id) && !scored.has(id) && inQueue.has(id));
      if (live.length > 0) reposts.push(live[0]);
    }
  }

  // A person chose these: listed first, whatever the pre-filter and dedupe
  // said, and in every mode while their only score is an estimate (re-review
  // N3, 22 October 2026): the skill's Step 2 asks for this list without
  // `--model-scorer`, and an estimated paste left off it never reached the
  // sitting its page promised. So the estimates and the operator's own files
  // are read here even when nothing else in this mode needs them; that is a
  // read of every evaluation, which a model scorer's list already makes.
  const pasteEstimates = revisit === undefined ? await estimateIds(syncRoot, scored) : estimates;
  const pasteOperators = revisit === undefined ? await operatorTouched(syncRoot) : operators;
  const pasted = (await pastedRoles(syncRoot, queue, scored, pasteEstimates, note)).filter(
    (id) => !pasteOperators.has(id) && !isDead(id) && !reposts.includes(id),
  );
  const pastedFirst = new Set(pasted);

  let theirs = 0;
  const revisitable = [...estimates].filter((id) => {
    if (inQueue.has(id)) return false;
    if (operators.has(id)) {
      theirs += 1;
      return false;
    }
    return true;
  });
  const walk = revisit === undefined ? pass : [...pass, ...revisitable];

  const rest: string[] = [];
  let closed = 0;
  let revisited = 0;
  let tooOld = 0;
  let heldQueued = 0;
  let heldEstimates = 0;
  const when = revisit === undefined ? new Map<string, number>() : await scrapedAt(syncRoot, walk);
  for (const id of walk) {
    if (reposts.includes(id) || pastedFirst.has(id)) continue;
    if (copies.has(id)) continue;
    if (isDead(id)) {
      // Counted only for the queue's own ids: the note below says "queued".
      if (inQueue.has(id)) closed += 1;
      continue;
    }
    if (!options.rescore && roleHeld.has(id)) {
      if (inQueue.has(id)) heldQueued += 1;
      else heldEstimates += 1;
      continue;
    }
    if (!options.rescore && scored.has(id)) {
      if (!estimates.has(id)) continue;
      // An estimate is unscored to a model, but only while something could
      // still apply for the role. Unknown age counts as too old: the raw ad is
      // missing, so the scorer could not read it anyway.
      const t = when.get(id);
      if (ageLimitMs > 0 && (t === undefined || now - t > ageLimitMs)) {
        tooOld += 1;
        continue;
      }
      revisited += 1;
    }
    rest.push(id);
  }
  if (closed > 0) note(`[work-list] ${closed} queued ad(s) left out because liveness marked them closed`);
  if (heldQueued > 0 || heldEstimates > 0) {
    note(
      `[work-list] ${heldQueued} queued ad(s) left out because the same role is already scored under another listing` +
        (heldEstimates > 0 ? `; ${heldEstimates} estimate(s) not revisited for the same reason` : ""),
    );
  }
  if (reposts.length > 0) note(`[work-list] ${reposts.length} live repost(s) of closed scored ads put first: ${reposts.join(", ")}`);
  if (pasted.length > 0) note(`[work-list] ${pasted.length} role(s) a person pasted put first, whatever the pre-filter said: ${pasted.join(", ")}`);
  if (revisit !== undefined) {
    note(
      `[work-list] ${revisited} estimate(s) queued for a real score` +
        (tooOld > 0 ? `; ${tooOld} older than ${revisit.maxAgeDays} days left as estimates` : "") +
        (theirs > 0 ? `; ${theirs} left alone because the operator advanced the status or attached a resume` : ""),
    );
    // Quick-apply first, then newest first, then queue order. A capped run
    // spends its budget on the ads that can still be applied for and were
    // posted most recently, which is the only order under which "scored
    // within a day" is true of a fresh ad.
    const quick = await quickApplyIds(syncRoot);
    const position = new Map(rest.map((id, i) => [id, i]));
    rest.sort((a, b) => {
      const q = Number(quick.has(b)) - Number(quick.has(a));
      if (q !== 0) return q;
      const t = (when.get(b) ?? 0) - (when.get(a) ?? 0);
      if (t !== 0) return t;
      return (position.get(a) ?? 0) - (position.get(b) ?? 0);
    });
  }

  const ids = [...reposts, ...pasted, ...rest];
  const limit = options.limit ?? 0;
  return limit > 0 ? ids.slice(0, limit) : ids;
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const { resolveSlug, loadProfile } = await import("./profile.js");
  const profile = await loadProfile(await resolveSlug(argv));
  const { dirname } = await import("node:path");
  // `--model-scorer` is the list ai-score.ts itself would score: estimates
  // revisited within the policy's ad-age window. For a caller that hands ids to
  // a model by another route -- pi-skill-apply.sh's claude workers -- and must
  // not build a second list with its own idea of what is unscored.
  let modelWindow: number | undefined;
  if (argv.includes("--model-scorer")) {
    const { loadPolicy } = await import("./apply/policy.js");
    modelWindow = (await loadPolicy(profile.slug)).policy.maxAdAgeDays;
  } else if (flag(argv, "revisit-estimates") !== undefined) {
    // `--revisit-estimates N` lists what a model scorer would face, with N the
    // ad-age window in days. Off by default: the CLI has no way to know which
    // instrument will read the list.
    modelWindow = Number(flag(argv, "revisit-estimates")) || 0;
  }
  const ids = await buildWorkList(dirname(profile.jobsDir), {
    rescore: argv.includes("--rescore"),
    limit: Number(flag(argv, "limit") ?? "0") || 0,
    note: (m) => console.error(m),
    ...(modelWindow === undefined ? {} : { revisitEstimates: { maxAgeDays: modelWindow } }),
  });
  for (const id of ids) console.log(id);
}

if (process.argv[1] && /work-list\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("work-list failed:", err);
    process.exit(1);
  });
}
