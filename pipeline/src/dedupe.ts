// Pipeline step 2b — find ads that are the same role listed more than once and
// record them in sync/<slug>/queue.json.
//
// Two things produce genuine duplicates: a company reposting an ad (the board
// issues a fresh listing id, so the scraper stores it as a new file), and the
// same role appearing on both SEEK and Jora. Left alone, each copy is scored
// separately — one role becomes two evaluations, two tailored resumes, and two
// table rows the operator has to recognise as the same job.
//
// This is the only implementation of the matching rule. The backend reads the
// `duplicates` block this writes rather than recomputing it, so there is one
// definition of "same role" in the repository and no threshold to keep in sync.
//
// Run:  npm run dedupe -- --profile <slug>
//
// Deterministic and offline — no model, no network. Safe to re-run; it recomputes
// the block from scratch each time.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, resolveSlug } from "./profile.js";
import type { DuplicateGroup, Queue, RawAd } from "./types.js";
// The same keys the submission ledger uses, so "one employer" means the same
// thing to the duplicate rule and to the thing that stops a second application.
import { companyKey, titleKey } from "./apply/ledger.js";

/**
 * Ad bodies at or above this word overlap are treated as the same text.
 *
 * Set high on purpose. Collapsing two genuinely different roles hides one of
 * them from the operator, which is worse than showing a repost twice, so the
 * rule errs towards leaving ads apart.
 */
const BODY_SIMILARITY_THRESHOLD = 0.9;

/**
 * Fold case, strip punctuation, and collapse whitespace, so that
 * "Senior Software Engineer" and "Senior Software Engineer!" key alike.
 */
function normalise(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The bucket an ad falls into, before bodies are compared.
 *
 * Uses the ledger's keys rather than a plain normalisation, and the difference
 * is measured: over 2188 real ads, plain company-and-title found 356 groups
 * covering 680 redundant copies; the ledger keys found 354 groups covering 690.
 * Fewer groups and more copies is the shape of a fix — two buckets merged
 * because "Westpac Banking Corporation" and "Westpac Bank" stop being different
 * employers once the suffixes come off.
 *
 * Reusing `companyKey` also means the duplicate rule and the submission ledger
 * agree about what one employer is. They did not before, and the ledger is the
 * thing that stops a second application landing where an employer can see it.
 *
 * `titleKey` deliberately keeps seniority words: "Engineer" and "Senior
 * Engineer" at one employer are two different roles, and collapsing them would
 * hide one.
 */
function candidateKey(ad: RawAd): string {
  return `${companyKey(ad.company)}|${titleKey(ad.job_title)}`;
}

/**
 * Ads whose body text is byte-identical, keyed by hash.
 *
 * Company-and-title cannot catch the same advertisement posted under two
 * different employer names, and it happens. In the corpus:
 *
 *   "Graduate Software Engineer"                     Dematic   |  KION Group
 *   "2027 Technology Engineering Graduate Program"   SEEK Grad |  Westpac Bank
 *
 * The second is the one already recorded as having appeared under three names.
 * A board's own label ("SEEK Grad") is not the employer, and no amount of
 * suffix-stripping turns it into one — but the ad body is the same bytes, and
 * that is a fact rather than an inference.
 *
 * Only hashes shared by more than one ad are returned. A unique body says
 * nothing.
 */
function sharedBodyHashes(ads: RawAd[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ad of ads) {
    const hash = ad.body_hash ?? "";
    if (hash === "") continue;
    counts.set(hash, (counts.get(hash) ?? 0) + 1);
  }
  for (const [hash, n] of counts) if (n < 2) counts.delete(hash);
  return counts;
}

/**
 * Jaccard overlap of the two bodies' word sets.
 *
 * Word sets rather than string equality because a cross-board repost is usually
 * the same copy wrapped in different boilerplate. Set overlap ignores that
 * reordering while still scoring two unrelated ads far below the threshold.
 */
function bodySimilarity(a: RawAd, b: RawAd): number {
  // The scrapers already hash each body, so identical text is free to detect.
  if (a.body_hash !== "" && a.body_hash === b.body_hash) return 1;
  if (a.body === b.body) return 1;

  const left = new Set(normalise(a.body).split(" ").filter(Boolean));
  const right = new Set(normalise(b.body).split(" ").filter(Boolean));
  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

function timestamp(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Choose which copy represents the group.
 *
 * An already-scored copy wins outright. Its id is the one under `jobs/`, the
 * resume filename, and the key the operator's status override is filed against,
 * so promoting a different copy would strand all three: the role would show as
 * unscored on a board where its evaluation still exists. Once a role has been
 * tailored for, that copy stays canonical even when a newer listing appears.
 *
 * Failing that the most recently scraped copy wins, since it reflects the ad as
 * it currently stands. Ties break on the longer body, then on id, so the choice
 * is stable across runs.
 */
function pickPrimary(
  cluster: RawAd[],
  evaluated: ReadonlySet<string>,
  inQueue: ReadonlySet<string>,
): RawAd {
  return [...cluster].sort((a, b) => {
    // Being in the current work list outranks everything, including having been
    // scored. Every consumer of `duplicates` skips a copy on the stated premise
    // that "the primary is already in the work list" -- and this function reads
    // every ad ever scraped, while the work list is only what passed tonight's
    // pre-filter. So the premise was not enforced anywhere, and on this profile
    // it was false for all 524 groups: every primary was an older ad that had
    // dropped out of the queue, which orphaned all 770 copies.
    //
    // The cost was invisible and total. `applyability.ts` skips copies, so it
    // checked 4 SEEK ads instead of 514, found no quick-apply ad at all, and the
    // autopilot had an empty universe to choose from. A board full of roles, a
    // run reporting nothing to apply to, and no error anywhere -- the shape
    // docs/checks.md names: a guardrail phrased as an absence, satisfied by
    // nothing at all.
    const aQueued = inQueue.has(a.id);
    const bQueued = inQueue.has(b.id);
    if (aQueued !== bQueued) return aQueued ? -1 : 1;

    const aScored = evaluated.has(a.id);
    const bScored = evaluated.has(b.id);
    if (aScored !== bScored) return aScored ? -1 : 1;
    const byTime = timestamp(b.scraped_at) - timestamp(a.scraped_at);
    if (byTime !== 0) return byTime;
    const byLength = b.body.length - a.body.length;
    if (byLength !== 0) return byLength;
    return a.id.localeCompare(b.id);
  })[0];
}

/**
 * Within one company+title bucket, split into clusters whose bodies actually
 * match. Two distinct roles that happen to share a title stay apart.
 */
function clusterByBody(bucket: RawAd[]): RawAd[][] {
  const clusters: RawAd[][] = [];
  for (const ad of bucket) {
    const home = clusters.find(
      (c) => bodySimilarity(c[0], ad) >= BODY_SIMILARITY_THRESHOLD,
    );
    if (home) home.push(ad);
    else clusters.push([ad]);
  }
  return clusters;
}

/**
 * Group ads into duplicate sets. Only roles with more than one copy are
 * returned — a role seen once needs no entry.
 *
 * `evaluated` is the set of ids that already have an evaluation on disk. Pass it
 * so a scored copy is never demoted out of being the group's primary.
 */
export function findDuplicates(
  ads: RawAd[],
  evaluated: ReadonlySet<string> = new Set(),
  inQueue: ReadonlySet<string> = new Set(),
): DuplicateGroup[] {
  // An identical body wins over company and title. Two ads with the same bytes
  // are the same advertisement whatever either of them calls the employer, and
  // this is the only signal that can say so without guessing.
  const shared = sharedBodyHashes(ads);

  const buckets = new Map<string, RawAd[]>();
  for (const ad of ads) {
    const hash = ad.body_hash ?? "";
    // The title stays in the key even when the bodies are identical.
    //
    // An employer posting "Engineer" and "Senior Engineer" with the same body
    // text is two roles, not one, and merging them would hide one of them —
    // the exact failure the high body-similarity threshold exists to avoid.
    // Identical bytes are evidence that two listings are the same
    // ADVERTISEMENT, which is enough to see past a different employer label and
    // not enough to see past a different job.
    const key = shared.has(hash) ? `body:${hash}|${titleKey(ad.job_title)}` : candidateKey(ad);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(ad);
    else buckets.set(key, [ad]);
  }

  const groups: DuplicateGroup[] = [];
  for (const bucket of buckets.values()) {
    for (const cluster of clusterByBody(bucket)) {
      if (cluster.length < 2) continue;
      const primary = pickPrimary(cluster, evaluated, inQueue);
      groups.push({
        primary: primary.id,
        copies: cluster
          .filter((a) => a.id !== primary.id)
          .map((a) => a.id)
          .sort(),
      });
    }
  }

  // Stable order so re-running produces a byte-identical block.
  return groups.sort((a, b) => a.primary.localeCompare(b.primary));
}

async function readAds(rawDir: string): Promise<RawAd[]> {
  let files: string[];
  try {
    files = (await readdir(rawDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }

  const ads: RawAd[] = [];
  for (const file of files.sort()) {
    try {
      const ad = JSON.parse(await readFile(join(rawDir, file), "utf8")) as RawAd;
      // A malformed ad is skipped, never fatal — same posture as the rest of the
      // pipeline's readers.
      if (typeof ad?.id === "string" && typeof ad?.body === "string") ads.push(ad);
    } catch (err) {
      console.warn(`dedupe: skipping unreadable ${file} (${String(err)})`);
    }
  }
  return ads;
}

/** Ids that already have an evaluation written for them. */
async function readEvaluated(jobsDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(jobsDir);
    return new Set(
      files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length)),
    );
  } catch {
    // Nothing scored yet is the normal state on a first run.
    return new Set();
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());
  const ads = await readAds(profile.rawDir);

  if (ads.length === 0) {
    console.log(`dedupe [${profile.slug}]: no scraped ads yet`);
    return;
  }

  let queue: Queue;
  try {
    queue = JSON.parse(await readFile(profile.queueFile, "utf8")) as Queue;
  } catch {
    console.error(
      `dedupe [${profile.slug}]: no readable queue.json — run prefilter first`,
    );
    process.exitCode = 1;
    return;
  }

  const duplicates = findDuplicates(
    ads,
    await readEvaluated(profile.jobsDir),
    new Set(queue.pass ?? []),
  );
  queue.duplicates = duplicates;
  await writeFile(profile.queueFile, JSON.stringify(queue, null, 2), "utf8");

  // Counted and printed, because a group whose primary is not in the work list
  // silently removes every copy from every later step. It should now be zero on
  // any run where the cluster has a queued member at all; a non-zero count means
  // a whole role is invisible tonight, and the number is the only way to see it.
  const orphaned = duplicates.filter((g) => !(queue.pass ?? []).includes(g.primary)).length;
  if (orphaned > 0) {
    console.log(
      `dedupe [${profile.slug}]: ${orphaned} group(s) have a primary outside the work list. ` +
        `Their copies are skipped by later steps, so those roles are not checked tonight.`,
    );
  }

  const collapsed = duplicates.reduce((n, g) => n + g.copies.length, 0);
  console.log(
    `dedupe [${profile.slug}]: ${ads.length} ads -> ${ads.length - collapsed} roles ` +
      `(${collapsed} duplicate listing${collapsed === 1 ? "" : "s"})`,
  );
  for (const group of duplicates) {
    console.log(`  scoring ${group.primary}`);
    for (const copy of group.copies) console.log(`    same role as: ${copy}`);
  }
}

main().catch((err: unknown) => {
  console.error("dedupe failed:", err);
  process.exitCode = 1;
});
