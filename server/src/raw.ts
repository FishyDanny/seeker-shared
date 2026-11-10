// Reads the pre-evaluation half of the sync directory: scraped ads, the
// pre-filter's verdicts, and whether each ad has been scored yet.
//
// The scored table only shows evaluated jobs, which makes everything before
// step 3 invisible — including ads the pre-filter wrongly discarded. This is the
// inspection surface for that part of the pipeline.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { DirIndex } from "./dir-index.js";
import { evaluationSnapshot } from "./store.js";
import { dedupeAds } from "./dedupe.js";
import type {
  DuplicateGroup,
  FilterVerdict,
  ScrapedAd,
  ScrapedAdSighting,
  ScrapeSummary,
} from "./raw-types.js";

export type {
  DuplicateGroup,
  FilterVerdict,
  ScrapedAd,
  ScrapedAdSighting,
  ScrapeSummary,
};

export interface QueueVerdictFile {
  id: string;
  in_scope: boolean;
  disqualifier: string;
  reason: string;
}

export interface QueueFile {
  generated_at?: string;
  /** What ran the pre-filter, e.g. "title rules". */
  filter?: string;
  /** The pre-2026-08 name for the same field, back when a model did the filtering. */
  model?: string;
  pass?: string[];
  reject?: string[];
  verdicts?: QueueVerdictFile[];
  /** Written by the pipeline's dedupe step; absent until it has run. */
  duplicates?: DuplicateGroup[];
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Tolerant parse — a malformed raw file is skipped, never fatal. */
function coerceAd(raw: unknown): Omit<ScrapedAd, "verdict" | "evaluated"> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== "string" ||
    typeof r.job_title !== "string" ||
    typeof r.company !== "string" ||
    typeof r.url !== "string" ||
    typeof r.body !== "string"
  ) {
    return null;
  }
  return {
    id: r.id,
    source: asString(r.source),
    job_title: r.job_title,
    company: r.company,
    location: asString(r.location),
    salary_range: asString(r.salary_range),
    url: r.url,
    body: r.body,
    body_chars: r.body.length,
    scraped_at: asString(r.scraped_at) ?? "",
  };
}

/** The last parse of each queue file, kept until the file's size or mtime moves. */
const queueHeld = new Map<string, { key: string; queue: QueueFile }>();

/**
 * The pre-filter's output. Three megabytes on the Pi, and read by the board and
 * by every role page, so the parse is kept until the file changes.
 */
export async function loadQueue(queueFile: string): Promise<QueueFile> {
  try {
    const info = await stat(queueFile);
    const key = `${info.size}:${info.mtimeMs}`;
    const held = queueHeld.get(queueFile);
    if (held !== undefined && held.key === key) return held.queue;
    const parsed = JSON.parse(await readFile(queueFile, "utf8")) as unknown;
    const queue = parsed && typeof parsed === "object" ? (parsed as QueueFile) : {};
    queueHeld.set(queueFile, { key, queue });
    return queue;
  } catch {
    // No pre-filter run yet, or the file is mid-write. Neither is an error.
    return {};
  }
}

/** An ad as held between requests: everything but the body, which is most of it. */
type HeldAd = Omit<ScrapedAd, "verdict" | "evaluated" | "body">;

const rawIndexes = new Map<string, DirIndex<HeldAd>>();

function rawIndex(dirs: ProfileDirs): DirIndex<HeldAd> {
  const held = rawIndexes.get(dirs.rawDir);
  if (held !== undefined) return held;
  const index = new DirIndex<HeldAd>(dirs.rawDir, {
    subject: `${dirs.slug} scraped ads`,
    parse: (text) => {
      const base = coerceAd(JSON.parse(text));
      if (base === null) return null;
      const { body: _body, ...rest } = base;
      return rest;
    },
    // ENOENT means no scrape has run yet, which is a real answer. Anything else
    // means the directory is there and cannot be read, which is not "no ads
    // tonight" and must not render as it.
    missingIsEmpty: true,
  });
  rawIndexes.set(dirs.rawDir, index);
  return index;
}

/** The summary without bodies, rebuilt only when an input moved. */
const summaryHeld = new Map<string, { key: string; summary: ScrapeSummary }>();

/**
 * How much of each ad to send.
 *
 * - `counts`: the totals only, with no rows. All the board reads; the rows
 *   were ten megabytes on its every poll.
 * - `rows`: every row, bodies blank (`body_chars` kept, so length sorts).
 * - `full`: every row with its body, for the Scraped ads tab's text search.
 *   Bodies are read from disk for this alone and never held.
 */
export type ScrapedAdsDetail = "counts" | "rows" | "full";

export async function listScrapedAds(
  dirs: ProfileDirs,
  detail: ScrapedAdsDetail = "full",
): Promise<ScrapeSummary> {
  const [snap, evaluations, queue] = await Promise.all([
    rawIndex(dirs).snapshot(),
    evaluationSnapshot(dirs),
    loadQueue(dirs.queueFile),
  ]);
  const queueKey = queueHeld.get(dirs.queueFile)?.key ?? "none";
  const key = `${snap.version}:${evaluations.version}:${queueKey}`;
  let summary = summaryHeld.get(dirs.rawDir)?.key === key ? summaryHeld.get(dirs.rawDir)?.summary : undefined;
  if (summary === undefined) {
    summary = summarise(snap.byId, evaluations.present, queue);
    summaryHeld.set(dirs.rawDir, { key, summary });
  }

  if (detail === "counts") return { ...summary, ads: [], rows_omitted: true };
  if (detail === "rows") return summary;
  return { ...summary, ads: await withBodies(dirs, summary.ads) };
}

function summarise(
  held: ReadonlyMap<string, HeldAd>,
  evaluated: ReadonlySet<string>,
  queue: QueueFile,
): ScrapeSummary {
  const byId = new Map<string, QueueVerdictFile>();
  for (const v of queue.verdicts ?? []) {
    if (typeof v?.id === "string") byId.set(v.id, v);
  }
  // Fall back to the plain id lists when an older queue.json has no verdicts.
  const passSet = new Set(queue.pass ?? []);
  const rejectSet = new Set(queue.reject ?? []);

  const ads: ScrapedAd[] = [];
  // In file-name order, as the directory listing used to give them, so ties in
  // the date sort below come out the same on every request.
  for (const id of [...held.keys()].sort()) {
    const base = held.get(id) as HeldAd;
    const verdictRecord = byId.get(base.id);
    let verdict: FilterVerdict = "unfiltered";
    if (verdictRecord) {
      verdict = verdictRecord.in_scope ? "pass" : "reject";
    } else if (passSet.has(base.id)) {
      verdict = "pass";
    } else if (rejectSet.has(base.id)) {
      verdict = "reject";
    }

    ads.push({
      ...base,
      body: "",
      verdict,
      disqualifier: verdictRecord?.disqualifier,
      filter_reason: verdictRecord?.reason,
      evaluated: evaluated.has(base.id),
    });
  }

  // A role listed twice is one role. Collapse before counting so the stats
  // describe roles rather than files.
  const { ads: unique, collapsed } = dedupeAds(ads, queue.duplicates ?? []);

  // Newest first. The dashboard can re-sort, but this is the order that makes
  // sense with no sort chosen.
  const time = new Map(unique.map((a) => [a, safeTime(a.scraped_at)]));
  unique.sort((a, b) => (time.get(b) as number) - (time.get(a) as number));

  return {
    total: ads.length,
    unique: unique.length,
    duplicates_collapsed: collapsed,
    passed: unique.filter((a) => a.verdict === "pass").length,
    rejected: unique.filter((a) => a.verdict === "reject").length,
    unfiltered: unique.filter((a) => a.verdict === "unfiltered").length,
    evaluated: unique.filter((a) => a.evaluated).length,
    // `model` is the pre-2026-08 field name, kept as a fallback so a queue.json
    // written before the filter became rule-based still labels itself.
    filter_by: asString(queue.filter) ?? asString(queue.model) ?? null,
    filtered_at: asString(queue.generated_at) ?? null,
    ads: unique,
  };
}

function safeTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/** The rows with their bodies read back from disk, 64 files at a time. */
async function withBodies(dirs: ProfileDirs, ads: ScrapedAd[]): Promise<ScrapedAd[]> {
  const out: ScrapedAd[] = new Array<ScrapedAd>(ads.length);
  for (let i = 0; i < ads.length; i += 64) {
    await Promise.all(
      ads.slice(i, i + 64).map(async (ad, j) => {
        let body = "";
        try {
          const parsed = JSON.parse(await readFile(join(dirs.rawDir, `${ad.id}.json`), "utf8")) as { body?: unknown };
          if (typeof parsed.body === "string") body = parsed.body;
        } catch {
          // Removed since the index last looked; the row stays, bodiless.
        }
        out[i + j] = { ...ad, body };
      }),
    );
  }
  return out;
}
