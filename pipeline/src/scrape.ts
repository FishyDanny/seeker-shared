// Pipeline step 1 — scrape SEEK marketing roles into sync/raw/<id>.json.
//
// Deterministic on purpose. Browser automation driven by a language model is
// slow, costs tokens per page, and fails in ways that are hard to reproduce.
// A model never needs to read a job board; it needs the text off one.
//
// SEEK's terms restrict automated access. This runs at low volume for a single
// operator's personal job search. Keep SCRAPE_MAX_PAGES small and the delay
// generous; the operator is responsible for lawful use.

import { createHash } from "node:crypto";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { loadProfile, tracksOf } from "./profile.js";
import { readAdBody } from "./extract/dom.js";
import { postingsFromHtml } from "./extract/jobposting.js";
import type { RawAd } from "./types.js";

const SEEK_ORIGIN = "https://www.seek.com.au";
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
 * Strip the tracking noise SEEK hangs off a job link.
 *
 * A search-results href carries `?type=...&ref=...&origin=...#sol=...`; the same
 * ad reached from a recommendation email carries none of it. Hashing the raw url
 * therefore gives one ad two ids depending on how it was found, and the operator
 * sees the role twice with two evaluations and two resumes. The numeric job id is
 * the ad's real identity, so everything after it is discarded before hashing.
 */
function canonicaliseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const job = /\/job\/(\d+)/.exec(parsed.pathname);
    if (job !== null) return `https://www.seek.com.au/job/${job[1]}`;
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

function buildId(company: string, title: string, url: string): string {
  return `${slug(company)}-${slug(title)}-${hash8(canonicaliseUrl(url))}`;
}

/**
 * Read one field out of a card via the locator API.
 *
 * Deliberately avoids page.$$eval and other browser-context callbacks: tsx
 * compiles this file with esbuild's keepNames, which wraps every function in a
 * __name() helper that does not exist inside the page, so a serialised callback
 * dies with "__name is not defined". Reading through locators keeps all the code
 * in Node, where it can also be stepped through in a debugger.
 */
async function fieldText(card: Locator, selector: string): Promise<string> {
  const target = card.locator(selector).first();
  if ((await target.count()) === 0) return "";
  const value = await target.textContent();
  return value?.trim() ?? "";
}

async function collectListings(
  page: Page,
  pageNum: number,
  classification: string,
  location: string,
  keywords: string,
): Promise<Listing[]> {
  // Path form, not `/jobs?classification=<slug>`. The query-param form silently
  // returns zero results for most classifications — it appeared to work only
  // because marketing-communications happens to be handled. The canonical
  // `/jobs-in-<classification>/in-<location>` path works for every classification.
  //
  // A keyword phrase uses SEEK's other canonical path, `/<phrase>-jobs/in-<loc>`.
  // Sweeping a whole classification returns every seniority in it, so a search
  // aimed at junior roles drowns in principal and head-of listings; a keyword
  // pass is the only way to bias the intake toward the level being targeted.
  const scope =
    keywords === ""
      ? `jobs-in-${classification}`
      : `${keywords.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}-jobs`;
  const url =
    `${SEEK_ORIGIN}/${scope}/in-${location}` +
    `?sortmode=ListedDate&page=${pageNum}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

  const cards = page.locator("[data-card-type='JobCard']");
  try {
    await cards.first().waitFor({ state: "attached", timeout: NAV_TIMEOUT_MS });
  } catch {
    console.warn(`no job cards at ${url} — check the classification and location slugs`);
    return [];
  }

  const count = await cards.count();
  const listings: Listing[] = [];

  for (let i = 0; i < count; i += 1) {
    const card = cards.nth(i);
    const anchor = card.locator("a[data-automation='jobTitle']").first();
    if ((await anchor.count()) === 0) continue;

    const href = await anchor.getAttribute("href");
    const title = await anchor.textContent();

    listings.push({
      url: href === null ? "" : new URL(href, "https://www.seek.com.au").toString(),
      job_title: title?.trim() ?? "",
      company: await fieldText(card, "[data-automation='jobCompany']"),
      location: await fieldText(card, "[data-automation='jobLocation']"),
      salary_range: await fieldText(card, "[data-automation='jobSalary']"),
    });
  }

  return listings;
}

/**
 * Read one ad body.
 *
 * `data-automation` is SEEK's own test hook rather than a styling class, so it
 * is the most stable handle the page offers and it stays the primary read. The
 * fallback chain under it exists because the failure mode when it stops matching
 * is invisible: every ad returns an empty body, each one is skipped with a
 * warning, and the run reports success with an empty queue. A degraded read that
 * says which tier answered is worth far more than a clean nothing.
 */
async function fetchAdBody(page: Page, url: string): Promise<string> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

  const result = await readAdBody(
    page,
    url,
    async () => {
      const details = page.locator("[data-automation='jobAdDetails']").first();
      try {
        await details.waitFor({ state: "attached", timeout: 15_000 });
      } catch {
        return "";
      }
      const body = (await details.innerText()) ?? "";
      return body.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    },
    postingsFromHtml,
  );

  if (result.body !== "" && result.tier !== "selector") {
    console.warn(
      `  ${url}: data-automation='jobAdDetails' did not match — body read via ` +
        `${result.tier}. If this is every ad, SEEK's markup has changed.`,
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
  const { seek } = profile.search;

  if (!seek.enabled) {
    console.log(`scrape [${profile.slug}]: SEEK disabled in search.json, nothing to do`);
    return;
  }

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const maxPages = Number(process.env.SCRAPE_MAX_PAGES ?? String(seek.maxPages));

  // SEEK files each role under exactly one classification, so a search spanning
  // disciplines needs a pass per classification. SEEK_CLASSIFICATION overrides the
  // whole set with a single slug, for probing one page without editing search.json.
  const override = process.env.SEEK_CLASSIFICATION;
  // A track's own classification joins the sweep. Deduplicated, because two
  // tracks naming the same one would otherwise browse it twice and write the
  // same ads the second time -- SEEK files each role under exactly one
  // classification, so a repeated pass reaches nothing new.
  const fromTracks = tracksOf(profile.search)
    .flatMap((t) => t.seek?.classifications ?? [])
    .filter((c) => typeof c === "string" && c !== "");
  const classifications =
    override === undefined || override === ""
      ? Array.from(new Set([seek.classification, ...seek.extraClassifications, ...fromTracks]))
      : [override];
  if (fromTracks.length > 0) {
    console.log(`scrape [${profile.slug}]: classifications — ${classifications.join(", ")}`);
  }
  const location = process.env.SEEK_LOCATION ?? seek.location;

  // Comma-separated keyword phrases. Each is its own pass over the location, the
  // same way each classification is: SEEK ranks a phrase search differently from
  // a classification browse, so two phrases reach different ads rather than two
  // pages of one list. Empty means browse the classifications instead.
  // The environment wins, as it does for SEEK_CLASSIFICATION, because it is the
  // probe override. Otherwise the profile's own words are used -- which is what
  // makes the settings page and the signup scaffold reach a board at all. Until
  // this read the config, keywords existed only as an env var, so a profile
  // could carry words that nothing ever searched for.
  const envKeywords = (process.env.SEEK_KEYWORDS ?? "")
    .split(",")
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase !== "");
  const keywordSets =
    envKeywords.length > 0
      ? envKeywords
      : seek.keywords.map((phrase) => phrase.trim()).filter((phrase) => phrase !== "");
  const passes: Array<{ classification: string; keywords: string }> =
    keywordSets.length > 0
      ? keywordSets.map((keywords) => ({ classification: "", keywords }))
      : classifications.map((classification) => ({ classification, keywords: "" }));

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

    // One role can be cross-listed, so collect by url first. Fetching the same ad
    // body twice would cost a page load and produce the same id anyway.
    const byUrl = new Map<string, Listing>();
    for (const pass of passes) {
      const before = byUrl.size;
      for (let p = 1; p <= maxPages; p += 1) {
        const found = await collectListings(page, p, pass.classification, location, pass.keywords);
        if (found.length === 0) break;
        const sizeBefore = byUrl.size;
        for (const listing of found) {
          if (listing.url !== "") byUrl.set(listing.url, listing);
        }
        // Per page, so maxPages can be set from what the last page yields
        // rather than guessed: a third page still adding a dozen new listings
        // is a fourth page worth reading.
        console.log(`    page ${String(p)}: ${String(found.length)} card(s), ${String(byUrl.size - sizeBefore)} new`);
        await sleep(DELAY_MS);
      }
      const label = pass.keywords === "" ? pass.classification : `"${pass.keywords}"`;
      console.log(`  ${label}: ${byUrl.size - before} new listing(s)`);
    }
    const listings = [...byUrl.values()];

    for (const listing of listings) {
      if (listing.url === "" || listing.job_title === "") continue;
      const id = buildId(listing.company, listing.job_title, listing.url);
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
        source: "seek",
        job_title: listing.job_title,
        company: listing.company,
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

  console.log(`scrape [${profile.slug}] seek: ${written} new, ${skipped} already known`);
}

main().catch((err: unknown) => {
  console.error("scrape failed:", err);
  process.exit(1);
});
