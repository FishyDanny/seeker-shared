// Step 2d — carry a closed ad's documents to its repost.
//
//   npm run carry-reposts -- --profile danny
//   npm run carry-reposts -- --profile danny --dry-run
//
// An employer closes an ad and posts the same one again under a new id. The
// evaluation, the resume and the letter are on the dead id; the live one has
// nothing, so the autopilot records `skipped_no_letter` on it and the role waits
// for the next scoring run, which spends a model call to reach the same
// judgement about the same words. CLAUDE.md names this in "Four ways a run
// sends nothing".
//
// ## What counts as a repost, and why it is this narrow
//
// - The old id is marked closed by liveness, and has a model-scored evaluation.
// - The new ad's body is byte-for-byte the same (`body_hash`), its employer is
//   the same by the submission ledger's own key, and it is on the same board.
//   The same ad on SEEK and on Jora is a copy, not a repost, and when the SEEK
//   one closes the Jora one is usually a stale cache of it rather than an open
//   role: the first dry run on the live install found three such pairs and no
//   real repost. A similar body is a
//   different ad: one changed requirement and the old evaluation is a judgement
//   about something nobody is advertising.
// - The new id is not closed, and has no evaluation or only an estimate.
// - The old id is still New Match. A role the person applied to, was rejected
//   from or archived is one they have dealt with; carrying it would put a fresh
//   New Match with a full resume and letter in front of them, or in front of
//   the autopilot, for a role they already decided about. Those are named and
//   left alone.
//
// Found from the raw ads directly, not from `queue.json`'s duplicate groups,
// because those are built per run and miss a repost scraped on another night.
//
// ## It carries; it does not re-judge, and it says so
//
// Every evaluation lands through `land/evaluations.ts` and every letter through
// `land/cover-letters.ts`, and the research notes they were written from go
// first, through `land/research-notes.ts` (since 21 October 2026, when the
// autopilot began sending only documents written from current research), with
// every check those doors make -- a document that
// today's rules refuse is refused, and the role falls back to being re-scored
// first by the work list. What changes is the stamping: the carried records keep
// their original `evaluated_at`, `generated_at` and `sot_block_hashes`, and name
// the id they came from in `carried_from`. Fresh digests on old prose would claim
// it had been checked against USER.md as it stands today, which is the claim
// CLAUDE.md says nothing may make; `stale.ts` still compares the old digests.
//
// What it does not carry: anything the operator owns. A variant they attached,
// their edits to the old letter and the old id's status all stay where they are,
// and the run names them so the person can redo them on the new id.

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { companyKey } from "./apply/ledger.js";
import { BatchRefused, landEvaluations } from "./land/evaluations.js";
import { landCoverLetters } from "./land/cover-letters.js";
import { landResearchNotes, loadResearchNotes } from "./land/research-notes.js";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import type { NotesDraft } from "./research/role-notes.js";
import { isEstimate } from "./scoring/instrument.js";
import type { JobOpportunity, RawAd } from "./types.js";
import { deadIds } from "./work-list.js";

/** A body shorter than this is too generic to call two ads the same ad. */
const MIN_BODY = 400;

export interface CarryPlan {
  from: string;
  to: string;
}

export interface CarryPlans {
  plans: CarryPlan[];
  /** Reposts of a role the person already moved on, with the status it has. */
  skipped: Array<CarryPlan & { status: string }>;
}

interface AdFacts {
  id: string;
  bodyHash: string;
  bodyLength: number;
  company: string;
  /** The board's host, e.g. "seek.com.au". A repost is on the board it left. */
  board: string;
}

/** The board an ad is on, by its host with subdomains that vary folded away. */
export function boardOf(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (/(^|\.)seek\.com(\.au)?$/.test(host)) return "seek";
    if (/(^|\.)jora\.com$/.test(host)) return "jora";
    return host;
  } catch {
    return "";
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Which live ids are reposts of which closed, scored ids. Pure, so it is tested
 * without a disk.
 */
export function planCarries(
  ads: AdFacts[],
  dead: Set<string>,
  evaluations: Map<string, { scored_by?: string }>,
  statuses: Map<string, string> = new Map(),
): CarryPlans {
  const byBody = new Map<string, AdFacts[]>();
  for (const ad of ads) {
    if (ad.bodyHash === "" || ad.bodyLength < MIN_BODY) continue;
    byBody.set(ad.bodyHash, [...(byBody.get(ad.bodyHash) ?? []), ad]);
  }
  const modelScored = (id: string): boolean => {
    const e = evaluations.get(id);
    return e !== undefined && !isEstimate(e.scored_by);
  };

  const plans: CarryPlan[] = [];
  const skipped: CarryPlans["skipped"] = [];
  for (const group of byBody.values()) {
    if (group.length < 2) continue;
    // Any closed, model-scored copy at the same employer will do: the bodies are
    // identical, so so are the judgements about them.
    const sources = group.filter((a) => dead.has(a.id) && modelScored(a.id));
    if (sources.length === 0) continue;
    for (const target of group) {
      if (dead.has(target.id) || modelScored(target.id)) continue;
      const source = sources.find(
        (s) =>
          s.board !== "" &&
          s.board === target.board &&
          companyKey(s.company) !== "" &&
          companyKey(s.company) === companyKey(target.company),
      );
      if (source === undefined) continue;
      const status = statuses.get(source.id) ?? "New Match";
      if (status !== "New Match") {
        skipped.push({ from: source.id, to: target.id, status });
        continue;
      }
      plans.push({ from: source.id, to: target.id });
    }
  }
  return { plans, skipped };
}

/**
 * The research notes a carried evaluation was written from, under the new id.
 *
 * Since 21 October 2026 the autopilot sends only documents written from the
 * role's current research notes (research/fresh.ts), and the notes live under
 * the advertisement's id. Without them the carried evaluation names a digest
 * no notes under the new id carry, so the door refuses it; carried anyway, the
 * repost would be researched and written again for words already researched.
 * They go through their own door like the documents, and keep the date they
 * were written: the digest covers the content only, not the id, so it is the
 * same digest and the documents written from it stay fresh.
 *
 * Returns why they were not carried, or null when they were or there were none.
 */
async function carryResearchNotes(profile: Profile, syncRoot: string, from: string, to: string): Promise<string | null> {
  const notes = await loadResearchNotes(syncRoot, from);
  if (notes === null) return null;
  const draft: NotesDraft = {
    id: to,
    company: notes.company,
    job_title: notes.job_title,
    standard: notes.standard,
    written_at: notes.written_at,
    written_by: notes.written_by,
    researchable: notes.researchable,
    summary: notes.summary,
    angle: notes.angle,
    angle_fact_ids: notes.angle_fact_ids,
    facts: notes.facts,
    lead_with: notes.lead_with,
    gaps: notes.gaps,
    interview_prep: notes.interview_prep,
  };
  try {
    await landResearchNotes(profile, draft);
    return null;
  } catch (err) {
    return err instanceof BatchRefused ? err.message.split("\n")[0] ?? "refused" : String(err);
  }
}

/**
 * Find the reposts of closed, scored ads and carry their documents across.
 * `main` with the profile and the flag already read, so a test can run it.
 */
export async function carryReposts(profile: Profile, options: { dryRun: boolean }): Promise<void> {
  const { dryRun } = options;
  const syncRoot = dirname(profile.rawDir);

  const dead = await deadIds(syncRoot);
  if (dead === null) {
    // Without liveness nothing is known to be closed, and "closed" is the whole
    // premise. Said, not treated as zero reposts.
    console.log(`carry-reposts [${profile.slug}]: no liveness.json, so no ad is known to be closed; nothing carried`);
    return;
  }

  let rawFiles: string[] = [];
  try {
    rawFiles = (await readdir(profile.rawDir)).filter((f) => f.endsWith(".json"));
  } catch {
    console.log(`carry-reposts [${profile.slug}]: no raw ads`);
    return;
  }
  const ads: AdFacts[] = [];
  for (const file of rawFiles) {
    const ad = await readJson<RawAd>(join(profile.rawDir, file));
    if (ad === null || typeof ad.id !== "string") continue;
    ads.push({
      id: ad.id,
      bodyHash: typeof ad.body_hash === "string" ? ad.body_hash : "",
      bodyLength: typeof ad.body === "string" ? ad.body.length : 0,
      company: typeof ad.company === "string" ? ad.company : "",
      board: boardOf(typeof ad.url === "string" ? ad.url : ""),
    });
  }

  const evaluations = new Map<string, JobOpportunity>();
  for (const file of (await readdir(profile.jobsDir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
    const e = await readJson<JobOpportunity>(join(profile.jobsDir, file));
    if (e !== null) evaluations.set(file.slice(0, -5), e);
  }

  // The person's own status on each role: the evaluation's, with their
  // overrides over it, exactly as the dashboard reads it. Read, never written.
  const overrides = (await readJson<Record<string, { status?: unknown }>>(join(syncRoot, "status-overrides.json"))) ?? {};
  const statuses = new Map<string, string>();
  for (const [id, e] of evaluations) {
    const override = overrides[id]?.status;
    statuses.set(id, typeof override === "string" ? override : typeof e.status === "string" ? e.status : "New Match");
  }

  const { plans, skipped } = planCarries(ads, dead, evaluations, statuses);
  for (const s of skipped) {
    console.log(`not carried: ${s.to} reposts ${s.from}, which you already marked ${s.status}`);
  }
  if (plans.length === 0) {
    console.log(`carry-reposts [${profile.slug}]: no reposts of closed scored ads`);
    return;
  }

  const meta = (await readJson<Record<string, { resume_variant?: unknown }>>(join(syncRoot, "job-meta.json"))) ?? {};
  const edits = (await readJson<Record<string, unknown>>(join(syncRoot, "cover-letter-edits.json"))) ?? {};

  let carried = 0;
  let letters = 0;
  const refused: string[] = [];
  for (const { from, to } of plans) {
    const source = evaluations.get(from);
    if (source === undefined) continue;
    const resume = await readFile(join(profile.resumesDir, `${from}.txt`), "utf8").catch(() => undefined);
    const letter = await readJson<Record<string, unknown>>(join(profile.coverLettersDir, `${from}.json`));

    console.log(`repost: ${to} is ${from} advertised again (${source.company}, scored ${String(source.fitness_score)})`);
    if (dryRun) continue;

    // The notes first: the evaluation's door and the letter's check theirs.
    const notesRefused = await carryResearchNotes(profile, syncRoot, from, to);
    if (notesRefused !== null) refused.push(`${to}: research notes not carried -- ${notesRefused}`);

    const job: JobOpportunity = { ...source, id: to, carried_from: from };
    try {
      const entry = resume === undefined ? { job } : { job, resume };
      await landEvaluations(profile, [entry], { keepEvaluation: true });
      carried += 1;
    } catch (err) {
      // Refused on today's rules, or the original had no resume where its score
      // needs one. Either way the role is re-scored first by the work list.
      const reason = err instanceof BatchRefused ? err.message.split("\n")[0] : String(err);
      refused.push(`${to}: evaluation not carried -- ${reason}`);
      continue;
    }

    if (letter !== null) {
      try {
        // The printed date is the day it goes out, not the day it was first
        // written; `generated_at` keeps the original for the record.
        const date = new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
        await landCoverLetters(profile, [{ ...letter, id: to, carried_from: from, date }], { carried: true });
        letters += 1;
      } catch (err) {
        const reason = err instanceof BatchRefused ? err.message.split("\n")[0] : String(err);
        refused.push(`${to}: letter not carried -- ${reason}`);
      }
    }

    // The operator's own records stay on the old id, and the run says so.
    if (typeof meta[from]?.resume_variant === "string") {
      console.log(`  note: the variant you attached to ${from} is not carried; attach it to ${to} if you want it`);
    }
    if (edits[from] !== undefined) {
      console.log(`  note: your edits to ${from}'s letter are not carried; they are still on the old id`);
    }
  }

  console.log(
    `${dryRun ? "DRY RUN " : ""}carry-reposts [${profile.slug}]: ${String(plans.length)} repost(s) found, ` +
      `${String(carried)} evaluation(s) and ${String(letters)} letter(s) carried`,
  );
  for (const line of refused) console.log(`  ${line}`);
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  await carryReposts(await loadProfile(), { dryRun: argv.includes("--dry-run") });
}

// Run only as a script, so the planner can be imported by a test.
if (process.argv[1] !== undefined && /carry-reposts\.(ts|js|cjs)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("carry-reposts failed:", err);
    process.exit(1);
  });
}
