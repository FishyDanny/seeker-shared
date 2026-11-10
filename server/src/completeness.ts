// Whether Seeker knows enough about somebody to do good work for them, and what
// to tell them when it does not.
//
// ## Why this exists beside readiness and the setup guide
//
// `readiness.ts` says what is wrong with the file, and the setup guide says what
// to do next, step by step. Neither says the one thing a person handed a
// launchpad needs to hear before they press a button that spends somebody's
// model on them: *this will produce thin documents, because we barely know
// you.* Every sentence in a thin resume is true. It is just not them.
//
// So this reads the same readiness report -- it never re-derives a finding --
// and reduces it to a level and a banner.
//
// ## It measures the record, not the uploads
//
// Ten uploaded documents and no entries added from them is still an empty
// profile, because nothing generated may quote an upload (see uploads.ts). The
// count of documents is shown, and it is the number of **placeable entries in
// USER.md** that decides the level. A banner that went quiet on upload would
// teach people that uploading was the whole job, and then hand them thin
// letters anyway.
//
// ## It is cached
//
// Readiness spawns a child process. The launchpad and the board both ask for
// this, and a spawn per page load per person on a Raspberry Pi is not free. The
// cache key is what the answer depends on -- USER.md's size and mtime and the
// uploads directory's -- so an edit is seen on the next request and nothing
// else is re-run.

import { stat } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot } from "./profiles.js";
import { readReadiness } from "./pipeline-run.js";
import { listUploads } from "./uploads.js";
import type { ReadinessReport } from "./profile-health.js";

export type CompletenessLevel = "empty" | "thin" | "good";

export interface CompletenessReport {
  level: CompletenessLevel;
  /** One sentence for the banner's heading. */
  headline: string;
  /** Specific things that are missing, most important first. */
  missing: string[];
  counts: {
    /** Entries that are complete and will appear on a resume. */
    entries_ready: number;
    entries_total: number;
    /** Entries held back by a `[PLACEHOLDER]`. */
    entries_waiting: number;
    uploads: number;
    answers_total: number;
    answers_missing: number;
  };
  /** Readiness could not be read; the level is a floor rather than a finding. */
  error: string | null;
}

/**
 * How many ready entries it takes to stop warning.
 *
 * A resume selects three to six entries for one ad. With fewer than three there
 * is nothing to select between, and every resume is the same list whatever the
 * job -- which is the thin document this banner is about.
 */
export const GOOD_ENTRY_COUNT = 3;

/** Pure, so the thresholds can be tested without a spawn. */
export function assess(report: ReadinessReport | null, uploads: number, error: string | null): CompletenessReport {
  // A check that did not run is not an empty profile. Saying "we know nothing
  // about you" to somebody with a full record, because a child process failed,
  // would be the banner lying in the other direction.
  if (report === null) {
    return {
      level: "thin",
      headline: "We couldn't check how complete your profile is just now.",
      missing: [error ?? "The profile check did not report."],
      counts: {
        entries_ready: 0,
        entries_total: 0,
        entries_waiting: 0,
        uploads,
        answers_total: 0,
        answers_missing: 0,
      },
      error: error ?? "no report",
    };
  }
  const counts = {
    entries_ready: report?.blocks_placeable ?? 0,
    entries_total: report?.blocks_total ?? 0,
    entries_waiting: report?.blocks_blocked.length ?? 0,
    uploads,
    answers_total: report?.answers_total ?? 0,
    answers_missing: report?.answers_unanswered.length ?? 0,
  };

  const missing: string[] = [];
  if (counts.entries_ready === 0) {
    missing.push(
      uploads > 0
        ? `You have uploaded ${uploads} document${uploads === 1 ? "" : "s"}, but no entries have been added from ${uploads === 1 ? "it" : "them"} yet. Open each one on your Profile page and add the drafts you agree with.`
        : "Nothing about your work, study or projects has been recorded yet.",
    );
  } else if (counts.entries_ready < GOOD_ENTRY_COUNT) {
    missing.push(
      `Only ${counts.entries_ready} entr${counts.entries_ready === 1 ? "y is" : "ies are"} ready. Tailoring picks the best few for each job, so with this few every resume is the same one.`,
    );
  }
  if (counts.entries_waiting > 0) {
    missing.push(
      `${counts.entries_waiting} entr${counts.entries_waiting === 1 ? "y is" : "ies are"} waiting on a detail marked [LIKE_THIS]. Fill it in or leave it out; nothing is guessed.`,
    );
  }
  for (const finding of report?.findings ?? []) {
    if (finding.severity !== "blocker") continue;
    // The ones already said above in plainer words.
    if (finding.code === "no-available-blocks" || finding.code === "blocked-blocks") continue;
    missing.push(finding.title);
  }
  if (counts.answers_total > 0 && counts.answers_missing > counts.answers_total / 2) {
    missing.push(
      `${counts.answers_missing} of the ${counts.answers_total} questions application forms ask (work rights, availability and the like) have no answer yet, so applications will pause on them.`,
    );
  }
  if (uploads === 0) {
    missing.push("No documents uploaded. Your resume, a transcript or a LinkedIn PDF are the quickest start.");
  }

  const hasBlocker = (report?.findings ?? []).some((f) => f.severity === "blocker");
  const level: CompletenessLevel =
    counts.entries_ready === 0
      ? "empty"
      : counts.entries_ready < GOOD_ENTRY_COUNT || hasBlocker || counts.answers_missing > counts.answers_total / 2
        ? "thin"
        : "good";

  const headline =
    level === "empty"
      ? "We don't know anything about you yet, so the AI has nothing to work with."
      : level === "thin"
        ? "We only know a little about you, so what the AI writes will be thin."
        : "Your profile has enough in it for the AI to do good work.";

  return { level, headline, missing, counts, error };
}

interface CacheEntry {
  key: string;
  at: number;
  report: CompletenessReport;
}

const cache = new Map<string, CacheEntry>();
/** A ceiling as well as the key, so a change the key cannot see still ages out. */
const MAX_AGE_MS = 10 * 60 * 1000;

async function mtimeKey(path: string): Promise<string> {
  try {
    const s = await stat(path);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "absent";
  }
}

function parseReadiness(output: string): ReadinessReport {
  const line = output
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith("{"));
  if (line === undefined) throw new Error("readiness printed no report");
  return JSON.parse(line) as ReadinessReport;
}

export async function readCompleteness(slug: string): Promise<CompletenessReport> {
  const root = profileRoot(slug);
  const key = `${await mtimeKey(join(root, "USER.md"))}|${await mtimeKey(join(root, "uploads"))}`;
  const hit = cache.get(slug);
  if (hit !== undefined && hit.key === key && Date.now() - hit.at < MAX_AGE_MS) return hit.report;

  const uploads = (await listUploads(slug)).length;
  let report: ReadinessReport | null = null;
  let error: string | null = null;
  const run = await readReadiness(slug);
  if (run.ok) {
    try {
      report = parseReadiness(run.output);
    } catch (err) {
      error = String(err);
    }
  } else {
    error = "The profile check could not run, so this is a floor rather than a finding.";
  }

  const result = assess(report, uploads, error);
  cache.set(slug, { key, at: Date.now(), report: result });
  return result;
}
