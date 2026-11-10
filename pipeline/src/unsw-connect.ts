// Pipeline step 1h -- read UNSW Connect's careers listings into sync/<profile>/raw/.
//
//   npm run unsw-connect -- --profile danny [--dry-run]
//
// UNSW Connect is the university's careers portal, run on GradConnection's
// campus platform. Its listings are graduate programs, internships and
// entry-level roles filtered by discipline, which is the band where every
// application that progressed in October 2026 came from, and much of it never
// reaches SEEK.
//
// ## What it reads
//
// One page per hundred listings of `/careers`, with the profile's disciplines
// and region as the portal's own filters, and the store the server rendered
// into that page. `extract/campus.ts` records why that store and not the API,
// which robots.txt disallows. robots.txt is read at the start of every run, and
// a run stops if `/careers` is ever disallowed.
//
// Measured on 12 October 2026, against the nineteen disciplines in danny's
// search, New South Wales: 214 listings, bodies from 485 to 18,512 characters of
// HTML with a median of 3,729, every one with a closing date and an application
// target -- 181 an employer's own link, 33 an email address.
//
// ## What it writes
//
// A RawAd per listing, through the shared id scheme, so a role also on Jora or
// GradConnection's own board dedupes against it. The body is the ad as the
// portal publishes it, followed by a labelled block of the portal's structured
// fields -- job type, graduation window, work rights, closing date, where to
// apply -- because an internship for students graduating next year reads as a
// strong fit from the body alone. See `listingFacts`.
//
// ## What it does not do
//
// It does not apply. Every listing hands off to the employer's own system or to
// an email address, which is the hand-over list's, never the autopilot's. It
// never reads a detail page: the body is already in the listing. And it never
// writes a mention: a body under the floor is counted and named, not written.

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { loadProfile, stripProfileArgs } from "./profile.js";
import { campusPageFrom, extractCampusState, hasClosed, listingFacts } from "./extract/campus.js";
import type { CampusListing, CampusPage } from "./extract/campus.js";
import { isDisallowed, parseRobots } from "./extract/getro.js";
import type { RobotsRules } from "./extract/getro.js";
import { fetchText, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { toText } from "./extract/html-text.js";
import { buildAdId, hash8 } from "./extract/identity.js";
import type { RawAd } from "./types.js";

export const HOST = "unswconnect.unsw.edu.au";

/** Listings per page. The portal honours it server-side; 100 measured at about 4 MB. */
export const PAGE_SIZE = 100;

/**
 * Shortest body, in characters of text, this writes as an advertisement.
 *
 * Measured on 12 October 2026: one listing in 214 was under 500 characters of
 * HTML, and it was a two-line teaser. The floor sits above the job-alert
 * snippet band Adzuna's 500-character cap marks out, and well below the median.
 */
export const MIN_BODY_CHARS = 600;

/** The `/careers` address for one page of this search. */
export function careersUrl(
  search: { country: string; region: string; disciplines: string[] },
  offset: number,
): string {
  const params = new URLSearchParams();
  if (search.country !== "") params.append("country", search.country);
  for (const d of search.disciplines) params.append("disciplines", d);
  if (search.region !== "") params.append("region", search.region);
  params.append("limit", String(PAGE_SIZE));
  params.append("offset", String(offset));
  return `https://${HOST}/careers?${params.toString()}`;
}

/**
 * Where the listing says to apply, as a link the hand-over list can open.
 *
 * The listing page's own Apply button goes to the portal's sign-in first, so
 * the employer's link is the useful one. Only an http(s) link or a plausible
 * email address is kept: this value becomes an `href` on the dashboard, and a
 * scraped string that turned out to be `javascript:` must never get that far.
 */
export function applyUrlOf(listing: CampusListing): string | undefined {
  const target = listing.applyTarget.trim();
  if (listing.applyBy === "url" && /^https?:\/\/[^\s]+$/i.test(target)) return target;
  if (listing.applyBy === "email" && /^[^\s@:/?#]+@[^\s@:/?#]+\.[a-z]{2,}$/i.test(target)) return `mailto:${target}`;
  return undefined;
}

/** The RawAd for one listing, or the reason it is not written. */
export function adFromListing(
  listing: CampusListing,
  now: Date,
): { ad: RawAd } | { skip: "not-published" | "closed" | "unnamed" | "thin" } {
  if (listing.state !== "published") return { skip: "not-published" };
  if (hasClosed(listing, now)) return { skip: "closed" };
  // No name, no ad. The submission ledger keys on employer and role, and a
  // placeholder employer would be a guess.
  if (listing.title === "" || listing.company === "" || listing.pageUrl === "") return { skip: "unnamed" };

  const text = toText(listing.bodyHtml).trim();
  if (text.length < MIN_BODY_CHARS) return { skip: "thin" };

  const facts = listingFacts(listing);
  const body = facts === "" ? text : `${text}\n\n${facts}`;
  const type = [listing.jobType, listing.jobTime].filter((s) => s !== "").join(", ");
  return {
    ad: {
      id: buildAdId(listing.company, listing.title, listing.pageUrl),
      source: "unsw-connect",
      job_title: listing.title,
      company: listing.company,
      location: listing.locations.length > 0 ? listing.locations.join("; ") : undefined,
      url: listing.pageUrl,
      body,
      body_hash: hash8(body),
      scraped_at: now.toISOString(),
      closes_at: listing.closesAt === "" ? undefined : `Closes ${listing.closesAt.slice(0, 10)}`,
      employment_type: type === "" ? undefined : type,
      apply_mode: "link-out",
      apply_url: applyUrlOf(listing),
    },
  };
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    return new Set((await readdir(rawDir)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set();
  }
}

async function readRobots(): Promise<RobotsRules> {
  try {
    return parseRobots(await fetchText(`https://${HOST}/robots.txt`));
  } catch (err: unknown) {
    // A 404 is "no rules", which is what the standard says it means. Anything
    // else is a file that could not be read, and a site whose rules cannot be
    // read is not read.
    if (err instanceof HttpError && err.status === 404) return { crawlDelaySeconds: null, disallow: [] };
    throw err;
  }
}

interface Counts {
  rows: number;
  written: number;
  known: number;
  notPublished: number;
  closed: number;
  unnamed: number;
  thin: number;
  skippedType: number;
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const config = profile.search.unswConnect;
  const dryRun = stripProfileArgs().includes("--dry-run");

  if (config === undefined || !config.enabled) {
    console.log(`unsw-connect [${profile.slug}]: disabled in profiles/${profile.slug}/search.json, nothing to do`);
    return;
  }
  if (config.disciplines.length === 0) {
    // Every discipline at once is the whole portal; the profile has to say which.
    console.log(`unsw-connect [${profile.slug}]: unswConnect.disciplines is empty, nothing to do`);
    return;
  }

  const rules = await readRobots();
  if (isDisallowed("/careers", rules)) {
    console.error(`unsw-connect [${profile.slug}]: robots.txt now disallows /careers, not read`);
    process.exit(1);
  }
  const delayMs = Math.max(REQUEST_DELAY_MS, (rules.crawlDelaySeconds ?? 0) * 1000);

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const skipTypes = new Set(config.skipJobTypes);
  const now = new Date();
  const counts: Counts = { rows: 0, written: 0, known: 0, notPublished: 0, closed: 0, unnamed: 0, thin: 0, skippedType: 0 };
  const thinNames: string[] = [];
  let reported: number | null = null;
  let pages = 0;
  let failed = false;

  for (let offset = 0; pages < config.maxPages; offset += PAGE_SIZE) {
    const url = careersUrl(config, offset);
    let page: CampusPage;
    try {
      const state = extractCampusState(await fetchText(url));
      if (state === null) throw new Error("the page carries no __CAMPUS_STATE__; the portal has changed shape");
      page = campusPageFrom(state);
    } catch (err: unknown) {
      const reason = err instanceof HttpError ? `HTTP ${err.status}` : err instanceof Error ? err.message : String(err);
      console.error(`unsw-connect [${profile.slug}]: page at offset ${offset} failed (${reason})`);
      // Not swallowed into a zero: a page that failed and a page with nothing
      // on it are the same number written and different nights.
      failed = true;
      break;
    }
    pages += 1;
    if (reported === null) reported = page.count;
    if (page.missing.length > 0) {
      console.warn(`  offset ${offset}: ${page.missing.length} listing id(s) with no entity in the store`);
    }
    if (page.listings.length === 0) {
      // A search the portal says has listings, read as none, is this reader
      // failing rather than a quiet week.
      if (offset === 0 && (page.count ?? 0) > 0) {
        console.error(
          `unsw-connect [${profile.slug}]: the portal reports ${page.count} listing(s) and none were read`,
        );
        failed = true;
      }
      break;
    }

    for (const listing of page.listings) {
      counts.rows += 1;
      if (skipTypes.has(listing.jobTypeSlug)) {
        counts.skippedType += 1;
        continue;
      }
      const result = adFromListing(listing, now);
      if ("skip" in result) {
        if (result.skip === "not-published") counts.notPublished += 1;
        if (result.skip === "closed") counts.closed += 1;
        if (result.skip === "unnamed") counts.unnamed += 1;
        if (result.skip === "thin") {
          counts.thin += 1;
          thinNames.push(`${listing.company || "(no employer)"} - ${listing.title}`);
        }
        continue;
      }
      if (seen.has(result.ad.id)) {
        // `scraped_at` means first seen, so an ad already held is left alone.
        counts.known += 1;
        continue;
      }
      seen.add(result.ad.id);
      if (!dryRun) {
        await writeFile(join(profile.rawDir, `${result.ad.id}.json`), JSON.stringify(result.ad, null, 2), "utf8");
      }
      counts.written += 1;
    }

    const read = offset + page.listings.length;
    if (page.listings.length < PAGE_SIZE || (page.count !== null && read >= page.count)) break;
    await sleep(delayMs);
  }

  for (const name of thinNames) console.log(`  not written, body under ${MIN_BODY_CHARS} characters: ${name}`);
  // Every count, every run, including the zeroes. docs/checks.md rule 2.
  console.log(
    `unsw-connect [${profile.slug}]: ${counts.written} written${dryRun ? " (DRY RUN, nothing saved)" : ""}, ` +
      `${counts.known} already known, from ${counts.rows} listing(s) over ${pages} page(s)` +
      (reported === null ? "" : ` of ${reported} the portal reports`) +
      `; skipped ${counts.closed} closed, ${counts.thin} thin, ${counts.unnamed} unnamed, ` +
      `${counts.notPublished} unpublished, ${counts.skippedType} by job type`,
  );
  if (failed) process.exit(1);
}

// Command and library both, like every other step 1 source. Without the guard,
// importing this for its pure parts would run a scrape.
if (/[\\/]unsw-connect\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("unsw-connect step failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
