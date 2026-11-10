// Pipeline step 1b — scrape Jora into the same sync/<profile>/raw/ directory.
//
// Jora aggregates listings from many boards, so it surfaces roles SEEK's own
// classification pages miss. It writes the identical RawAd shape, which means
// the pre-filter, the skill, and the dashboard need no knowledge of where an ad
// came from beyond the `source` field.
//
// Same restraint as the SEEK scraper: low volume, generous delays, personal use.

import { createHash } from "node:crypto";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { loadProfile, trackQuery, tracksOf } from "./profile.js";
import { readAdBody } from "./extract/dom.js";
import { postingsFromHtml } from "./extract/jobposting.js";
import type { RawAd } from "./types.js";

const BASE_URL = "https://au.jora.com/j";
const DELAY_MS = Number(process.env.SCRAPE_DELAY_MS ?? "2500");
const NAV_TIMEOUT_MS = 30_000;

interface Listing {
  url: string;
  job_title: string;
  company: string;
  location: string;
  salary_range: string;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function hash8(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/**
 * Read a field from a card, trying each selector in turn.
 *
 * Jora's markup is less stable than SEEK's and it has no data-automation
 * attributes, so each field gets a small ordered list of candidates rather than
 * one brittle selector.
 */
async function fieldText(card: Locator, selectors: string[]): Promise<string> {
  for (const selector of selectors) {
    const target = card.locator(selector).first();
    if ((await target.count()) === 0) continue;
    const value = await target.textContent();
    const trimmed = value?.trim() ?? "";
    if (trimmed !== "") return trimmed;
  }
  return "";
}

async function collectListings(
  page: Page,
  pageNum: number,
  query: string,
  location: string,
): Promise<Listing[]> {
  const url =
    `${BASE_URL}?q=${encodeURIComponent(query)}` +
    `&l=${encodeURIComponent(location)}&sp=search&p=${pageNum}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

  const cards = page.locator("div.job-card, article.job-card, [data-testid='job-card']");
  try {
    await cards.first().waitFor({ state: "attached", timeout: NAV_TIMEOUT_MS });
  } catch {
    return [];
  }

  const count = await cards.count();
  const listings: Listing[] = [];

  for (let i = 0; i < count; i += 1) {
    const card = cards.nth(i);
    const anchor = card.locator("a.job-link, a[data-testid='job-title'], h2 a, h3 a").first();
    if ((await anchor.count()) === 0) continue;

    const href = await anchor.getAttribute("href");
    const title = (await anchor.textContent())?.trim() ?? "";
    if (href === null || title === "") continue;

    listings.push({
      url: new URL(href, "https://au.jora.com").toString(),
      job_title: title,
      company: await fieldText(card, [".job-company", "[data-testid='company-name']", ".company"]),
      location: await fieldText(card, [".job-location", "[data-testid='location']", ".location"]),
      salary_range: await fieldText(card, [".job-salary", "[data-testid='salary']", ".salary"]),
    });
  }

  return listings;
}

/**
 * Drop Jora's alert and search-tracking query string.
 *
 * The same listing arrives with different `alert_id`, `sp` and `tk` parameters
 * depending on whether it came from a search page or a digest email, so hashing
 * the raw url files one role under several ids. The path alone identifies the ad.
 */
function canonicaliseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Read one ad body.
 *
 * Jora has no data-automation equivalent and its markup moves more than SEEK's,
 * which is why this already tried an ordered list of selectors rather than one.
 * The tiers below that list are the same safety net the SEEK scraper gained, and
 * they matter more here for the same reason the selector list does.
 */
async function fetchAdBody(page: Page, url: string): Promise<string> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
  const selectors = ["#job-description-container", ".job-description", "[data-testid='job-description']"];

  const result = await readAdBody(
    page,
    url,
    async () => {
      for (const selector of selectors) {
        const details = page.locator(selector).first();
        if ((await details.count()) === 0) continue;
        try {
          await details.waitFor({ state: "attached", timeout: 10_000 });
        } catch {
          continue;
        }
        const body = (await details.innerText()) ?? "";
        const cleaned = body.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
        if (cleaned !== "") return cleaned;
      }
      return "";
    },
    postingsFromHtml,
  );

  if (result.body !== "" && result.tier !== "selector") {
    console.warn(
      `  ${url}: none of ${selectors.join(", ")} matched — body read via ` +
        `${result.tier}. If this is every ad, Jora's markup has changed.`,
    );
  }
  return result.body;
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(rawDir);
    return new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set<string>();
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const { jora } = profile.search;

  if (!jora.enabled) {
    console.log(`jora [${profile.slug}]: disabled in search.json, nothing to do`);
    return;
  }

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const maxPages = Number(process.env.SCRAPE_MAX_PAGES ?? String(jora.maxPages));

  // One search term finds one shape of role. Overriding the query lets a run
  // sweep several phrasings ("graduate software engineer", "backend developer")
  // without editing search.json each time, which is how the board's coverage
  // actually widens — Jora aggregates from many underlying sites, so a
  // different query reaches different sources, not just a different page.
  const location = process.env.JORA_LOCATION ?? jora.location;

  // One query per track, deduplicated.
  //
  // A track with no query of its own falls back to the board's, so a profile
  // with one track asks exactly what it always asked -- and two tracks that
  // happen to share a query run once rather than twice, because Jora returns
  // the same listings both times and the second pass is pure politeness spent
  // on somebody else's server.
  //
  // JORA_QUERY still overrides everything, which is what it is for: sweeping a
  // phrasing that is not in any track without editing search.json.
  const override = process.env.JORA_QUERY;
  const queries =
    override !== undefined && override !== ""
      ? [{ id: "override", query: override }]
      : Array.from(
          new Map(
            tracksOf(profile.search)
              .map((t) => ({ id: t.id, query: trackQuery(t, "jora", jora.query) }))
              .map((q) => [q.query, q]),
          ).values(),
        );

  let browser: Browser | null = null;
  let written = 0;
  let skipped = 0;

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      locale: "en-AU",
    });
    const page = await context.newPage();

    const listings: Listing[] = [];
    for (const q of queries) {
      const before = listings.length;
      for (let p = 1; p <= maxPages; p += 1) {
        const found = await collectListings(page, p, q.query, location);
        if (found.length === 0) break;
        listings.push(...found);
        await sleep(DELAY_MS);
      }
      // Per query, including the zeroes. A track whose query returns nothing is
      // the failure this whole change is meant to make visible, and it is
      // indistinguishable from a quiet fortnight unless it is counted out loud.
      console.log(
        `jora [${q.id}] "${q.query}": ${listings.length - before} listing(s)`,
      );
    }

    if (listings.length === 0) {
      console.warn(
        "jora: no listings found. Jora's markup has no stable automation " +
          "attributes, so this most likely means the card selectors need updating.",
      );
    }

    for (const listing of listings) {
      const id = `${slug(listing.company || "unknown")}-${slug(listing.job_title)}-${hash8(canonicaliseUrl(listing.url))}`;
      if (seen.has(id)) {
        skipped += 1;
        continue;
      }

      const body = await fetchAdBody(page, listing.url);
      await sleep(DELAY_MS);
      if (body === "") {
        console.warn(`skipped ${id}: ad body empty`);
        continue;
      }

      const ad: RawAd = {
        id,
        source: "jora",
        job_title: listing.job_title,
        company: listing.company || "Unknown",
        location: listing.location || undefined,
        salary_range: listing.salary_range || undefined,
        url: canonicaliseUrl(listing.url),
        body,
        body_hash: hash8(body),
        scraped_at: new Date().toISOString(),
      };
      await writeFile(join(profile.rawDir, `${id}.json`), JSON.stringify(ad, null, 2), "utf8");
      seen.add(id);
      written += 1;
      console.log(`scraped ${id}`);
    }
  } finally {
    await browser?.close();
  }

  console.log(`scrape [${profile.slug}] jora: ${written} new, ${skipped} already known`);
}

main().catch((err: unknown) => {
  console.error("jora scrape failed:", err);
  process.exit(1);
});
