// Tier 3 — read the ad body out of a rendered page without naming a selector.
//
// This is the safety net under the two board scrapers that have no better tier
// available. Probing established that neither SEEK nor Jora publishes
// schema.org JobPosting markup, and neither exposes the ad through a client-side
// JSON payload — SEEK server-renders the body into the HTML and its GraphQL
// calls carry only badges and recommendations. So for those two the DOM is the
// only source, and the question is not how to avoid it but how to fail when a
// selector stops matching.
//
// Today that failure is silent in the way that matters: `fetchAdBody` returns
// "" and the ad is skipped with a warning, so a SEEK redesign reads as "no ads
// were listed tonight" and keeps reading that way until somebody notices the
// queue is empty. What this adds is a last resort that does not depend on the
// markup being recognisable: find the block on the page holding the most prose
// and take its text.
//
// It is deliberately the last tier. It has no way to know it read the right
// element, so a body it produces is worth strictly less than one read from a
// named selector — which is why the caller logs which tier fired.

import type { Page } from "playwright";

/** A body, and which strategy produced it. "" means every tier failed. */
export interface BodyResult {
  body: string;
  tier: "selector" | "json-ld" | "largest-block";
}

/**
 * The shortest run of text that could plausibly be a job ad.
 *
 * Set well below a real ad — the shortest genuine body in the existing corpus is
 * comfortably above this — because the cost of the two errors is asymmetric. A
 * short body that is real still gets scored; a cookie banner that slips through
 * is caught by the pre-filter and, failing that, by a human reading a two-line
 * evaluation that obviously is not a job.
 */
const MIN_BODY_CHARS = 400;

/**
 * Find the densest block of prose on the page.
 *
 * Everything inside `page.evaluate` is inlined rather than factored into
 * helpers. tsx compiles with esbuild's keepNames, which rewrites a named inner
 * function into a call to a `__name` helper that does not exist in the page, so
 * a tidier version of this fails at runtime with "__name is not defined". Both
 * existing scrapers carry the same warning.
 */
export async function largestTextBlock(page: Page, minChars = MIN_BODY_CHARS): Promise<string> {
  return page.evaluate((min: number) => {
    const candidates = Array.from(
      document.querySelectorAll("article, main, section, div, td"),
    ) as HTMLElement[];

    let best = "";
    let bestScore = 0;

    for (const element of candidates) {
      // Skip anything obviously not the ad. These are matched on the element's
      // own role and landmark attributes rather than on class names, which is
      // the whole point of this tier.
      if (element.closest("nav, header, footer, aside, form") !== null) continue;

      const text = element.innerText ?? "";
      if (text.length < min) continue;

      // Prefer the deepest element that still holds the whole body. Without
      // this, <body> always wins and the result is the ad plus the entire page
      // chrome. Scoring by text length divided by the number of descendant
      // elements favours a block that is mostly prose over one that is mostly
      // layout.
      const descendants = element.getElementsByTagName("*").length + 1;
      const density = text.length / Math.sqrt(descendants);
      if (density > bestScore) {
        bestScore = density;
        best = text;
      }
    }

    return best;
  }, minChars);
}

/**
 * Read an ad body through every tier in turn, reporting which one answered.
 *
 * `readSelector` is the board's own hand-written extraction — SEEK's
 * `data-automation` attributes, Jora's ordered selector list. It is tried first
 * and it is almost always what answers; the tiers under it exist so that the day
 * it stops matching produces a logged degradation rather than an empty queue.
 *
 * The JSON-LD tier does not fire on SEEK or Jora today. It is in the chain
 * because it costs one regex over HTML already in memory, and because a board
 * adding JobPosting markup is a change that would otherwise go unnoticed.
 */
export async function readAdBody(
  page: Page,
  url: string,
  readSelector: () => Promise<string>,
  postingsFromHtml: (html: string, url: string) => Array<{ body: string }>,
): Promise<BodyResult> {
  const selectorBody = await readSelector();
  if (selectorBody !== "") return { body: selectorBody, tier: "selector" };

  const html = await page.content();

  const postings = postingsFromHtml(html, url);
  const structured = postings.find((posting) => posting.body.length >= MIN_BODY_CHARS);
  if (structured !== undefined) return { body: structured.body, tier: "json-ld" };

  const block = await largestTextBlock(page);
  if (block.length >= MIN_BODY_CHARS) {
    return {
      body: block.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
      tier: "largest-block",
    };
  }

  return { body: "", tier: "selector" };
}
