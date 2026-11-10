// Applies the duplicate groups recorded in queue.json.
//
// The matching rule itself lives in pipeline/src/dedupe.ts and runs as a
// pipeline step. This module only consumes its output, so there is one
// definition of "same role" in the repository — a second implementation here
// would be a similarity threshold to keep in sync, and the two views would
// disagree the moment they drifted.
//
// Before that step has run, queue.json has no `duplicates` block and every ad
// stands alone. That is the correct fallback: showing a repost twice is a much
// smaller failure than guessing at a merge the pipeline did not sanction.

import type {
  DuplicateGroup,
  FilterVerdict,
  ScrapedAd,
  ScrapedAdSighting,
} from "./raw-types.js";

export interface DedupeResult {
  ads: ScrapedAd[];
  /** How many ad files were folded into another row. */
  collapsed: number;
}

function timestamp(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

function toSighting(ad: ScrapedAd): ScrapedAdSighting {
  return {
    id: ad.id,
    source: ad.source,
    url: ad.url,
    location: ad.location,
    scraped_at: ad.scraped_at,
  };
}

/**
 * A pass on any copy means the role reached the queue, so the row shows "pass".
 * This differs from the primary's own verdict only when the pre-filter judged
 * two copies of the same text differently, which is itself worth surfacing.
 */
function mergeVerdict(cluster: ScrapedAd[]): FilterVerdict {
  if (cluster.some((a) => a.verdict === "pass")) return "pass";
  if (cluster.some((a) => a.verdict === "reject")) return "reject";
  return "unfiltered";
}

/**
 * Collapse duplicate listings, returning one row per distinct role.
 *
 * Every row carries a `sightings` array naming each place the role was seen, so
 * nothing is hidden — a collapsed copy stays reachable by its own id and board
 * link, and `raw/` still holds every file.
 */
export function dedupeAds(
  ads: ScrapedAd[],
  groups: DuplicateGroup[] = [],
): DedupeResult {
  const byId = new Map(ads.map((ad) => [ad.id, ad]));

  // Which primary each collapsed copy belongs to. A group naming ids that are
  // no longer on disk is ignored rather than fatal: raw/ and queue.json are
  // written by different steps and can be a run apart.
  const absorbedBy = new Map<string, string>();
  for (const group of groups) {
    if (!byId.has(group.primary)) continue;
    for (const copy of group.copies) {
      if (copy !== group.primary && byId.has(copy)) absorbedBy.set(copy, group.primary);
    }
  }

  // Each primary's copies, built once. This was a scan of every absorbed copy
  // for every ad -- copied into a fresh array each time -- and on the Pi's
  // 19,415 ads it was most of the 6.4 seconds the board waited on (14 October
  // 2026). Same copies, same order: the map is filled in `absorbedBy`'s order.
  const copiesOf = new Map<string, string[]>();
  for (const [copy, primary] of absorbedBy) {
    const list = copiesOf.get(primary);
    if (list === undefined) copiesOf.set(primary, [copy]);
    else list.push(copy);
  }

  const out: ScrapedAd[] = [];
  let collapsed = 0;

  for (const ad of ads) {
    if (absorbedBy.has(ad.id)) {
      collapsed += 1;
      continue;
    }

    const cluster = [
      ad,
      ...(copiesOf.get(ad.id) ?? [])
        .map((copy) => byId.get(copy))
        .filter((c): c is ScrapedAd => c !== undefined),
    ];

    // Sightings run oldest first, so the list reads as the history of where
    // this role turned up.
    const sightings = [...cluster]
      .sort((a, b) => timestamp(a.scraped_at) - timestamp(b.scraped_at))
      .map(toSighting);

    out.push({
      ...ad,
      // A single-sighting role still carries the array, so the dashboard has one
      // shape to render rather than an optional special case.
      sightings,
      duplicate_count: cluster.length - 1,
      verdict: mergeVerdict(cluster),
    });
  }

  return { ads: out, collapsed };
}
