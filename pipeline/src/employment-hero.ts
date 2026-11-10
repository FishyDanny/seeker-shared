// Pipeline step 1i -- read Employment Hero's job pages into sync/<profile>/raw/.
//
//   npm run employment-hero -- --profile danny [--dry-run] [--max-pages 40]
//   npm run employment-hero -- --profile danny --once --tracks software,data
//
// ## What is allowed, measured 13 October 2026
//
// employmenthero.com/robots.txt disallows `/wp-json/`, and that is where the
// search page loads its results from (`/wp-json/eh-api/v1`). So the search is
// not used. What robots.txt allows is the sitemap and the job pages it lists,
// `/jobs/position/<slug>/`, each carrying a schema.org JobPosting -- the
// json-ld tier, read by the shared `postingsFromHtml`. It also asks for
// `Crawl-delay: 10`, which this honours.
//
// ## Why it reads a little each night
//
// The two positions sitemaps list 17,623 pages, and the list is not a list of
// live ads: of five sampled, one was "Job Not Found", one carried no posting,
// and the rest were posted in May 2026, January 2025 and July 2022. Nothing in
// the sitemap says which is which -- every `lastmod` is the moment it was
// generated -- and the URL carries the title but not the location. So a page
// has to be fetched to be judged, at ten seconds a page.
//
// Hence: only pages whose URL title matches one of the profile's tracks, at
// most `maxPages` a run, and `sync/employment-hero-pages.json` remembers what
// every fetched page said so no page is fetched twice. The cache holds only what
// the site publishes, no profile's data, so one file serves every profile.
//
// ## What it does not do
//
// It does not apply. Employment Hero puts a sign-in wall in front of reCAPTCHA
// (measured 1 October 2026), so these roles reach the hand-over list only. It
// writes no ad older than `maxAgeDays` or outside `locationFilter`, and never a
// body under the mention floor.

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write.js";
import { isDisallowed, parseRobots } from "./extract/getro.js";
import type { RobotsRules } from "./extract/getro.js";
import { fetchText, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { buildAdId, hash8 } from "./extract/identity.js";
import { postingsFromHtml } from "./extract/jobposting.js";
import type { ExtractedPosting } from "./extract/types.js";
import { SYNC_DIR } from "./paths.js";
import { loadProfile, stripProfileArgs, tracksOf } from "./profile.js";
import type { RawAd } from "./types.js";

export const SITE = "https://employmenthero.com";
const CACHE_PATH = join(SYNC_DIR, "employment-hero-pages.json");

/** The site's stated crawl delay, applied to this reader regardless of grouping. */
export const MIN_DELAY_MS = 10_000;

/** Same floor as the other json-ld sources: below it is a teaser, not an ad. */
export const MIN_BODY_CHARS = 600;

/** What one fetched page said. Only what the site publishes. */
export interface PageRecord {
  checked_at: string;
  /** `gone`: 404. `none`: a page with no JobPosting. `posting`: an ad. */
  status: "gone" | "none" | "posting";
  posted_at?: string;
  location?: string;
  title?: string;
  /** The ad was written to raw/ (or was already there) on some run. */
  written?: boolean;
}

export type PageCache = Record<string, PageRecord>;

/** The `<loc>` entries of a sitemap or a sitemap index. */
export function sitemapLocations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
}

/**
 * The title a position URL spells out, for deciding which pages are worth one
 * request. Lossy and includes the employer's name, so a match here only earns
 * a fetch; the posting's own title is checked again once read.
 */
export function slugTitle(url: string): string {
  const slug = url.replace(/\/+$/, "").split("/").pop() ?? "";
  return slug.replace(/-[a-z0-9]{5}$/, "").replace(/-/g, " ").trim();
}

/** Days between a posting date and now, or null when the page states none. */
export function ageInDays(postedAt: string | undefined, now: Date): number | null {
  if (postedAt === undefined || postedAt === "") return null;
  const t = Date.parse(postedAt);
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / 86_400_000) : null;
}

/** Why a read posting is not written, or null when it is. */
export function rejectPosting(
  posting: ExtractedPosting,
  options: { now: Date; maxAgeDays: number; location: RegExp; titles: RegExp[] },
): "stale" | "undated" | "elsewhere" | "off-track" | "thin" | null {
  const age = ageInDays(posting.posted_at, options.now);
  // An undated posting is not believed to be live: the sitemap is full of old ones.
  if (age === null) return "undated";
  if (age > options.maxAgeDays) return "stale";
  if (!options.location.test(posting.location ?? "")) return "elsewhere";
  if (!options.titles.some((t) => t.test(posting.title))) return "off-track";
  if (posting.body.length < MIN_BODY_CHARS) return "thin";
  return null;
}

function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

async function readCache(): Promise<PageCache> {
  try {
    return JSON.parse(await readFile(CACHE_PATH, "utf8")) as PageCache;
  } catch (err: unknown) {
    // Only a missing file is an empty cache. A torn one is reported and the run
    // stops, rather than re-reading thousands of pages at ten seconds each.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${CACHE_PATH} will not parse: ${String(err)}`);
  }
}

async function readRobots(): Promise<RobotsRules> {
  try {
    return parseRobots(await fetchText(`${SITE}/robots.txt`));
  } catch (err: unknown) {
    if (err instanceof HttpError && err.status === 404) return { crawlDelaySeconds: null, disallow: [] };
    throw err;
  }
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const profile = await loadProfile();
  const config = profile.search.employmentHero;
  const once = argv.includes("--once");
  const dryRun = argv.includes("--dry-run");

  if ((config === undefined || !config.enabled) && !once) {
    console.log(`employment-hero [${profile.slug}]: disabled in profiles/${profile.slug}/search.json, nothing to do`);
    return;
  }
  const maxPages = Number(arg("max-pages", argv) ?? config?.maxPages ?? 300);
  const maxAgeDays = config?.maxAgeDays ?? 60;
  const location = new RegExp(config?.locationFilter ?? "NSW|New South Wales|Sydney", "i");
  const wanted = (arg("tracks", argv) ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
  const trackIds = wanted.length > 0 ? wanted : (config?.tracks ?? []);
  const tracks = tracksOf(profile.search).filter((t) => trackIds.length === 0 || trackIds.includes(t.id));
  if (tracks.length === 0) {
    console.error(`employment-hero [${profile.slug}]: no track matches ${trackIds.join(", ")}`);
    process.exit(1);
  }
  const titles = tracks.map((t) => new RegExp(t.titleAllowlist, "i"));

  const rules = await readRobots();
  for (const path of ["/wp-sitemap.xml", "/jobs/position/x/"]) {
    if (isDisallowed(path, rules)) {
      console.error(`employment-hero: robots.txt now disallows ${path}, not read`);
      process.exit(1);
    }
  }
  // Ten seconds whatever the parser finds. The file's `Crawl-delay: 10` sits
  // under its Facebook-bots group, so read strictly it binds nobody else and the
  // first live run went at the default 2.5 seconds. It reads as the site's
  // wish for everyone, and honouring it costs only time.
  const delayMs = Math.max(REQUEST_DELAY_MS, (rules.crawlDelaySeconds ?? 0) * 1000, MIN_DELAY_MS);

  const index = sitemapLocations(await fetchText(`${SITE}/wp-sitemap.xml`)).filter((u) =>
    /wp-sitemap-positions-\d+\.xml$/.test(u),
  );
  const urls: string[] = [];
  for (const sitemap of index) {
    await sleep(delayMs);
    urls.push(...sitemapLocations(await fetchText(sitemap)).filter((u) => u.includes("/jobs/position/")));
  }
  if (urls.length === 0) {
    // A sitemap that lists nothing is the site changing shape, not a quiet week.
    console.error(`employment-hero: ${index.length} positions sitemap(s) listed no job pages`);
    process.exit(1);
  }

  const cache = await readCache();
  // A page already read whose posting was turned away, and would now be kept
  // (the age, place or tracks changed), is read again first. Without this a
  // setting changed after a page was seen would never reach it.
  const listed = new Set(urls);
  const recheck = Object.entries(cache)
    .filter(([u, r]) => listed.has(u) && r.status === "posting" && r.written !== true)
    .filter(([, r]) => {
      const age = ageInDays(r.posted_at, new Date());
      return age !== null && age <= maxAgeDays && location.test(r.location ?? "") && titles.some((t) => t.test(r.title ?? ""));
    })
    .map(([u]) => u);
  const fresh = urls.filter((u) => cache[u] === undefined && titles.some((t) => t.test(slugTitle(u))));
  const candidates = [...recheck, ...fresh];
  await mkdir(profile.rawDir, { recursive: true });

  const counts: Record<string, number> = { written: 0, known: 0, gone: 0, none: 0, failed: 0 };
  let read = 0;
  for (const url of candidates) {
    if (read >= maxPages) break;
    await sleep(delayMs);
    read += 1;
    let html: string;
    try {
      html = await fetchText(url);
    } catch (err: unknown) {
      if (err instanceof HttpError && err.status === 404) {
        cache[url] = { checked_at: new Date().toISOString(), status: "gone" };
        counts.gone += 1;
      } else {
        counts.failed += 1;
      }
      continue;
    }
    const posting = postingsFromHtml(html, url)[0];
    if (posting === undefined) {
      cache[url] = { checked_at: new Date().toISOString(), status: "none" };
      counts.none += 1;
      continue;
    }
    cache[url] = {
      checked_at: new Date().toISOString(),
      status: "posting",
      posted_at: posting.posted_at,
      location: posting.location,
      title: posting.title,
    };
    const why = rejectPosting(posting, { now: new Date(), maxAgeDays, location, titles });
    if (why !== null) {
      counts[why] = (counts[why] ?? 0) + 1;
      continue;
    }
    const id = buildAdId(posting.company, posting.title, url);
    if (existsSync(join(profile.rawDir, `${id}.json`))) {
      counts.known += 1;
      cache[url].written = true;
      continue;
    }
    const ad: RawAd = {
      id,
      source: "employment-hero",
      job_title: posting.title,
      company: posting.company,
      location: posting.location,
      salary_range: posting.salary_range,
      url,
      body: posting.body,
      body_hash: hash8(posting.body),
      scraped_at: new Date().toISOString(),
      employment_type: posting.employment_type,
      apply_mode: "link-out",
    };
    if (!dryRun) await writeFile(join(profile.rawDir, `${id}.json`), JSON.stringify(ad, null, 2), "utf8");
    counts.written += 1;
    cache[url].written = true;
    console.log(`  + ${posting.company} - ${posting.title} (${posting.location ?? "no location"}, posted ${posting.posted_at})`);
    // Saved as it goes, so a run stopped halfway does not read those pages again.
    if (!dryRun && read % 25 === 0) await writeFileAtomic(CACHE_PATH, JSON.stringify(cache));
  }
  if (!dryRun) await writeFileAtomic(CACHE_PATH, JSON.stringify(cache));

  const left = candidates.length - read;
  console.log(
    `employment-hero [${profile.slug}]: ${counts.written} written${dryRun ? " (DRY RUN, nothing saved)" : ""}, ` +
      `${read} page(s) read of ${candidates.length} (${recheck.length} rechecked, ${fresh.length} new in-scope, ${urls.length} listed); ` +
      Object.entries(counts)
        .filter(([k]) => k !== "written")
        .map(([k, v]) => `${v} ${k}`)
        .join(", ") +
      (left > 0 ? `; ${left} left for later runs` : ""),
  );
  if (read > 0 && counts.failed === read) process.exit(1);
}

if (/[\\/]employment-hero\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("employment-hero step failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
