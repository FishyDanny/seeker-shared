// Emit the next tranche of unscored ads from the queue, compactly.
//
// The scoring step reads every queued ad. Reading each raw file whole spends most
// of a context window on boilerplate an evaluation never cites, so this prints a
// trimmed view: the fields the score depends on, plus a truncated body.
//
// Not a pipeline step and makes no judgement. It only chooses the ORDER work is
// read in and how much of each ad is shown; the queue, the duplicate groups, and
// the skip rules stay exactly as prefilter and dedupe wrote them.
//
//   node scripts/next-batch.mjs <slug> [count] [bodyChars]

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const slug = process.argv[2] ?? "danny";
const count = Number(process.argv[3] ?? "20");
const bodyChars = Number(process.argv[4] ?? "2600");
// Optional board filter. SEEK ads are the only ones whose application can be
// completed end to end from the operator's own session, so scoring them first
// turns evaluations into submitted applications rather than into a backlog.
const sourceFilter = process.argv[5] ?? "";

const root = join(import.meta.dirname, "..", "sync", slug);
const queue = JSON.parse(readFileSync(join(root, "queue.json"), "utf8"));

const scored = new Set(
  readdirSync(join(root, "jobs"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5)),
);

// A duplicate copy is the same role as its primary, which is already on the work
// list. Scoring both spends a tailoring pass on a role the operator then sees
// twice under two ids.
const copies = new Set();
for (const group of queue.duplicates ?? []) {
  for (const copy of group.copies) copies.add(copy);
}

// Ads the liveness sweep found closed. Writing a bespoke resume and cover letter
// for a vacancy that no longer exists is the most expensive way to waste a pass,
// so they come off the work list entirely. Absent file means the sweep has not
// run and every queued ad stands.
const closed = new Set();
try {
  const report = JSON.parse(readFileSync(join(root, "liveness.json"), "utf8"));
  for (const verdict of report.verdicts ?? []) {
    if (!verdict.live) closed.add(verdict.id);
  }
} catch {
  // No sweep yet.
}

function readAd(id) {
  return JSON.parse(readFileSync(join(root, "raw", `${id}.json`), "utf8"));
}

/**
 * The board's own identity for an ad, independent of how it was found.
 *
 * Ads captured before the scrapers canonicalised their urls carry the tracking
 * query string, so the same listing was hashed into two different ids and dedupe
 * promoted one of them to primary. Without this, the copy reads as fresh work and
 * the operator applies to the same role twice under the same employer.
 */
function boardKey(ad) {
  try {
    const parsed = new URL(ad.url);
    const job = /\/job\/(\d+)/.exec(parsed.pathname);
    return job !== null ? `seek:${job[1]}` : `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return ad.url;
  }
}

// Board identities already evaluated, whichever id they were filed under.
const scoredBoardKeys = new Set();
for (const id of scored) {
  try {
    scoredBoardKeys.add(boardKey(readAd(id)));
  } catch {
    // Evaluated ad whose raw file is gone; nothing to compare against.
  }
}

const seenBoardKeys = new Set(scoredBoardKeys);
const remaining = queue.pass.filter((id) => {
  if (scored.has(id) || copies.has(id) || closed.has(id)) return false;
  let ad;
  try {
    ad = readAd(id);
  } catch {
    return false;
  }
  if (sourceFilter !== "" && ad.source !== sourceFilter) return false;
  // Same listing under a second id, or two copies both left in `pass`.
  const key = boardKey(ad);
  if (seenBoardKeys.has(key)) return false;
  seenBoardKeys.add(key);
  return true;
});

// Newest first. The queue is keyed by id, so its natural order is alphabetical
// by company — which buries a role scraped an hour ago behind hundreds captured
// weeks earlier. Recency is the one ordering that correlates with both the ad
// still being open and the operator still being able to apply in time. It only
// changes the order work is read in; nothing is filtered out by it.
const scrapedAt = new Map();
for (const id of remaining) {
  try {
    scrapedAt.set(id, readAd(id).scraped_at ?? "");
  } catch {
    scrapedAt.set(id, "");
  }
}
remaining.sort((a, b) => (scrapedAt.get(b) ?? "").localeCompare(scrapedAt.get(a) ?? ""));

const batch = remaining.slice(0, count);

console.log(
  `## remaining ${remaining.length} of ${queue.pass.length} queued ` +
    `(${scored.size} scored, ${copies.size} duplicate copies skipped, ${closed.size} closed)`,
);
console.log(`## this batch: ${batch.length}\n`);

for (const id of batch) {
  const ad = readAd(id);
  const body = ad.body.length > bodyChars ? `${ad.body.slice(0, bodyChars)}\n[...truncated]` : ad.body;
  console.log(`===== ${ad.id}`);
  console.log(`title: ${ad.job_title}`);
  console.log(`company: ${ad.company}`);
  console.log(`location: ${ad.location ?? "-"}  salary: ${ad.salary_range ?? "-"}  source: ${ad.source ?? "-"}`);
  console.log(`body:\n${body}\n`);
}
