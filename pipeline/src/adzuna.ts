// Adzuna's search API, as a source of MENTIONS.
//
// Adzuna is the one aggregator in this pipeline with a documented public API and
// no terms-of-service problem: the operator holds their own application key, and
// the endpoint is the one Adzuna publishes for exactly this. That makes it the
// sanctioned alternative to Glassdoor (403 on its own alert links, and
// `Disallow: /partner/` in robots.txt) and to LinkedIn (whose terms prohibit
// automated access whatever robots says).
//
// IT IS NOT AN AD SOURCE, AND THIS IS THE WHOLE REASON IT LIVES HERE RATHER THAN
// IN extract/. Measured against the live API on 18 August 2026, across every
// result of a 880-role Sydney query: `description` is capped at exactly 500
// characters and ends in an ellipsis. Every one. It is a search-results snippet,
// not an ad body.
//
// So Adzuna gives precisely what an email digest gives — a company, a title, a
// location, and no body — and it is treated as precisely that. Writing a RawAd
// from a 500-character snippet would be the worst failure available here: it
// would pass validate.ts, it would be scored, it would produce a tailored resume
// and a cover letter, and every one of those would be a judgement about a
// truncated paragraph of marketing copy rather than about the role. The ad body
// is what the scoring step reads, and a body that is not the ad is worse than no
// body at all, because no body is visibly nothing.
//
// The snippet is therefore never stored and never scored. What Adzuna supplies
// is the employer's NAME, which alerts.ts then bridges to their own board.
//
// Do not "fix" this by fetching `redirect_url`. That is Adzuna's own site, and
// reading it is the scrape the API exists to make unnecessary.

import { requireEnv } from "./env.js";
import { REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import type { AlertMention } from "./alert-digests.js";

/** Adzuna caps this at 50; asking for more is silently clamped. */
const PAGE_SIZE = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Read `a.b` where either level may be missing or the wrong type. */
function nested(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

export interface AdzunaQuery {
  /** Keywords, e.g. "software engineer". */
  what: string;
  /** Place, e.g. "Sydney NSW". */
  where: string;
  pages: number;
  /** Ignore anything older than this. Adzuna's index keeps stale roles for months. */
  maxDaysOld: number;
}

export interface AdzunaResult {
  mentions: AlertMention[];
  /** What Adzuna says the whole query matched, before paging. */
  total: number;
  /** Results returned that could not be reduced to a company and a title. */
  unparsed: number;
}

/**
 * Fetch mentions for one query.
 *
 * `message` on each mention records the Adzuna listing id rather than a mail id,
 * so a mention is always traceable back to the thing that stated it — the same
 * job the Himalaya message id does for a digest.
 */
export async function fetchAdzunaMentions(query: AdzunaQuery): Promise<AdzunaResult> {
  const appId = requireEnv("ADZUNA_APP_ID");
  const appKey = requireEnv("ADZUNA_APP_KEY");

  const mentions: AlertMention[] = [];
  let total = 0;
  let unparsed = 0;

  for (let page = 1; page <= query.pages; page += 1) {
    const url =
      `https://api.adzuna.com/v1/api/jobs/au/search/${page}` +
      `?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}` +
      `&results_per_page=${PAGE_SIZE}` +
      `&what=${encodeURIComponent(query.what)}` +
      `&where=${encodeURIComponent(query.where)}` +
      `&max_days_old=${query.maxDaysOld}` +
      `&content-type=application/json`;

    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) {
      throw new Error(
        `Adzuna answered ${response.status} on page ${page}. ` +
          `Check ADZUNA_APP_ID and ADZUNA_APP_KEY in the repository's .env.`,
      );
    }

    const payload: unknown = await response.json();
    const results = nested(payload, "results");
    if (!Array.isArray(results) || results.length === 0) break;

    const reported = Number(nested(payload, "count"));
    if (Number.isFinite(reported) && reported > total) total = reported;

    for (const entry of results) {
      if (!isRecord(entry)) continue;
      const title = str(entry.title);
      const company = str(nested(entry.company, "display_name"));
      // Both are needed. A result missing either cannot be bridged to a board and
      // is counted rather than filled in with something plausible.
      if (title === "" || company === "") {
        unparsed += 1;
        continue;
      }

      mentions.push({
        source: "adzuna",
        company,
        title,
        location: str(nested(entry.location, "display_name")) || undefined,
        message: `adzuna:${str(entry.id)}`,
      });
    }

    if (results.length < PAGE_SIZE) break;
    await sleep(REQUEST_DELAY_MS);
  }

  return { mentions, total, unparsed };
}
