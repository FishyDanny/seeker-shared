// Pipeline step 1g — roles from venture funds' portfolio job boards.
//
//   npm run vc-boards -- --profile danny
//   npm run vc-boards -- --profile danny --dry-run --max-pages 20
//
// Blackbird and Airtree each publish a board of every open role across the
// companies they have invested in. Those are mostly Australian startups that
// advertise on their own ATS and nowhere else, which is exactly the gap step 1d
// exists for -- except that 1d needs somebody to have typed each employer into
// employers.json first. A fund's board is a list of those employers that
// somebody else keeps up to date.
//
// `extract/getro.ts` records what the boards publish and why only these pages
// are read. The short version:
//
//   sitemap.xml            -> every job page on the board
//   title allowlist        -> which pages are worth one request each
//   job page               -> the link to the employer's own ATS posting
//   the ATS's board API    -> the ad itself, for exactly that posting id
//
// ## The body always comes from the employer
//
// A board's job record carries a description. It is never used. The RawAd is
// built from what the employer's ATS returns for the posting whose id is in the
// link, through the same adapters step 1d uses, so it is the same ad with the
// same body and the same id whichever route found it. A link whose posting the
// ATS does not list is counted and dropped -- the board remembering a role is not
// evidence the employer is still advertising it.
//
// ## What it never does
//
// It never writes employers.json. A fund linking to a company's Greenhouse board
// is good evidence that the posting is theirs; turning that into a standing
// employer entry is still the operator's act, for the reason CLAUDE.md gives for
// every other slug. It never fetches a link to a host `ats.ts` cannot read --
// LinkedIn in particular -- it counts those by host so the gap is visible.
//
// ## Cost
//
// One robots.txt and one sitemap per board, one page per in-scope role not seen
// before, and one board request per employer. `sync/vc-board-links.json`,
// shared by every profile, remembers what each page said, so a second night
// reads only the new roles. It is a regenerable cache: deleting it costs one
// slow night and loses nothing.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write.js";
import { adapterFor } from "./extract/ats.js";
import { atsFromUrl } from "./extract/ats-url.js";
import {
  boardJobFromHtml,
  boardJobsFromListingHtml,
  findPosting,
  isDisallowed,
  jobsFromSitemap,
  listingUrl,
  parseRobots,
  type RobotsRules,
  type SitemapJob,
} from "./extract/getro.js";
import { fetchText, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { employerRawAd } from "./extract/employer-ad.js";
import type { AtsProvider, ExtractedPosting } from "./extract/types.js";
import { SYNC_DIR } from "./paths.js";
import { loadProfile, stripProfileArgs, tracksOf, type Profile } from "./profile.js";

/** What one job page said, remembered so it is not read twice. */
interface CachedLink {
  title: string;
  url: string;
  locations: string[];
  company: string;
  status: string;
}

/** vc-board-links.json: host -> board job id -> what its page said. */
type LinkCache = Record<string, Record<string, CachedLink>>;

interface BoardOutcome {
  host: string;
  sitemapJobs: number;
  offTitle: number;
  pagesRead: number;
  /** Records taken from the filtered listing, which costs one request for twenty. */
  fromListing: number;
  fromCache: number;
  /** In scope, but past `--max-pages` this run. Read on a later run. */
  deferred: number;
  unreadablePages: string[];
  closed: number;
  offLocation: number;
  unlocated: number;
  /** Links to a host no adapter reads, by host. */
  unsupported: Map<string, number>;
  /** Links whose posting the employer's ATS does not list. */
  notOnAts: string[];
  /** Employer boards that could not be read, with why. */
  atsFailures: string[];
  written: number;
  known: number;
  error?: string;
}

function newOutcome(host: string): BoardOutcome {
  return {
    host,
    sitemapJobs: 0,
    offTitle: 0,
    pagesRead: 0,
    fromListing: 0,
    fromCache: 0,
    deferred: 0,
    unreadablePages: [],
    closed: 0,
    offLocation: 0,
    unlocated: 0,
    unsupported: new Map(),
    notOnAts: [],
    atsFailures: [],
    written: 0,
    known: 0,
  };
}

function reasonOf(err: unknown): string {
  if (err instanceof HttpError) return `HTTP ${err.status}`;
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(rawDir);
    return new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set<string>();
  }
}

async function readCache(path: string): Promise<LinkCache> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(raw)) return {};
    const out: LinkCache = {};
    for (const [host, entries] of Object.entries(raw)) {
      if (!isRecord(entries)) continue;
      out[host] = {};
      for (const [id, entry] of Object.entries(entries)) {
        if (!isRecord(entry) || typeof entry.url !== "string") continue;
        out[host][id] = {
          title: typeof entry.title === "string" ? entry.title : "",
          url: entry.url,
          locations: Array.isArray(entry.locations)
            ? entry.locations.filter((l): l is string => typeof l === "string")
            : [],
          company: typeof entry.company === "string" ? entry.company : "",
          status: typeof entry.status === "string" ? entry.status : "",
        };
      }
    }
    return out;
  } catch {
    // Absent or torn: a cache, so the cost is re-reading pages, not losing data.
    return {};
  }
}

/**
 * Employer names already configured in employers.json, keyed `provider:slug`.
 *
 * Read so a role reached both ways gets one id. `buildAdId` hashes the company
 * name, and step 1d names a company as the operator typed it; if this step named
 * it as the fund's board does, one posting would be filed twice, scored twice
 * on somebody's key and shown twice.
 */
async function configuredEmployerNames(profile: Profile): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const raw: unknown = JSON.parse(await readFile(profile.employersFile, "utf8"));
    const sources = isRecord(raw) && Array.isArray(raw.sources) ? raw.sources : [];
    for (const entry of sources) {
      if (!isRecord(entry)) continue;
      const { ats, slug, company } = entry;
      if (typeof ats === "string" && typeof slug === "string" && typeof company === "string") {
        names.set(`${ats}:${slug.toLowerCase()}`, company.trim());
      }
    }
  } catch {
    // No employers.json is the ordinary state for most profiles.
  }
  return names;
}

function arg(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(`--${name}`);
  if (index !== -1 && index + 1 < argv.length) return argv[index + 1];
  const inline = argv.find((a) => a.startsWith(`--${name}=`));
  return inline === undefined ? undefined : inline.slice(name.length + 3);
}

interface RunOptions {
  dryRun: boolean;
  /** The place the board's listing is filtered to, in the board's own words. */
  place: string;
  maxPages: number;
  titleAllowlist: RegExp[];
  locationFilter: RegExp;
  employerNames: Map<string, string>;
  seen: Set<string>;
  cache: LinkCache;
}

/** One in-scope role, resolved to the employer board its link points at. */
interface ResolvedLink {
  boardJobId: string;
  link: CachedLink;
  provider: AtsProvider;
  slug: string;
}

async function readBoard(profile: Profile, host: string, options: RunOptions): Promise<BoardOutcome> {
  const outcome = newOutcome(host);

  // robots.txt first, and a board whose rules cannot be read is not read. A 404
  // is "no rules", which is what the standard says it means.
  let rules: RobotsRules = { crawlDelaySeconds: null, disallow: [] };
  try {
    rules = parseRobots(await fetchText(`https://${host}/robots.txt`));
  } catch (err: unknown) {
    if (!(err instanceof HttpError && err.status === 404)) {
      outcome.error = `robots.txt unreadable (${reasonOf(err)}), board not read`;
      return outcome;
    }
  }
  if (
    isDisallowed("/sitemap.xml", rules) ||
    isDisallowed("/jobs", rules) ||
    isDisallowed("/companies/x/jobs/1-x", rules)
  ) {
    outcome.error = "robots.txt disallows the sitemap, the listing or the job pages, board not read";
    return outcome;
  }
  const delayMs = Math.max(REQUEST_DELAY_MS, (rules.crawlDelaySeconds ?? 0) * 1000);

  let jobs: SitemapJob[];
  try {
    jobs = jobsFromSitemap(await fetchText(`https://${host}/sitemap.xml`), host);
  } catch (err: unknown) {
    outcome.error = `sitemap unreadable (${reasonOf(err)})`;
    return outcome;
  }
  outcome.sitemapJobs = jobs.length;
  // Zero is a failure, not a quiet board: a fund's portfolio is never empty, so
  // none listed means the sitemap changed shape or moved.
  if (jobs.length === 0) {
    outcome.error = "sitemap listed no job pages -- its shape has changed, or it moved";
    return outcome;
  }

  // The newest roles in the place, twenty for one request, and fresher than
  // anything remembered. A listing that renders nothing is not an error on its
  // own -- the sitemap below still covers the board -- but it is said.
  const previous: Record<string, CachedLink> = { ...(options.cache[host] ?? {}) };
  try {
    await sleep(delayMs);
    const listed = boardJobsFromListingHtml(await fetchText(listingUrl(host, options.place)));
    const inSitemap = new Set(jobs.map((j) => j.boardJobId));
    for (const job of listed) {
      previous[job.id] = {
        title: job.title,
        url: job.url,
        locations: job.locations,
        company: job.company,
        status: job.status,
      };
      // The sitemap trails the board by a day or so -- 272 of 291 on the day
      // this was measured -- and the newest roles are exactly the ones missing.
      if (!inSitemap.has(job.id)) {
        jobs.push({ pageUrl: "", boardJobId: job.id, companySlug: "", titleWords: job.title });
      }
    }
    outcome.fromListing = listed.length;
  } catch (err: unknown) {
    outcome.unreadablePages.push(`${listingUrl(host, options.place)} (${reasonOf(err)})`);
  }

  const current: Record<string, CachedLink> = {};
  const resolved: ResolvedLink[] = [];

  for (const job of jobs) {
    // In scope for ANY track is in scope, as everywhere else.
    if (!options.titleAllowlist.some((re) => re.test(job.titleWords))) {
      outcome.offTitle += 1;
      continue;
    }

    let link = previous[job.boardJobId];
    if (link !== undefined) {
      outcome.fromCache += 1;
    } else {
      if (outcome.pagesRead >= options.maxPages) {
        outcome.deferred += 1;
        continue;
      }
      await sleep(delayMs);
      outcome.pagesRead += 1;
      let html: string;
      try {
        html = await fetchText(job.pageUrl);
      } catch (err: unknown) {
        outcome.unreadablePages.push(`${job.pageUrl} (${reasonOf(err)})`);
        continue;
      }
      const record = boardJobFromHtml(html);
      if (record === null) {
        outcome.unreadablePages.push(`${job.pageUrl} (no job record on the page)`);
        continue;
      }
      link = {
        title: record.title,
        url: record.url,
        locations: record.locations,
        company: record.company,
        status: record.status,
      };
    }
    current[job.boardJobId] = link;

    if (link.status !== "" && link.status !== "active") {
      outcome.closed += 1;
      continue;
    }
    if (link.locations.length === 0) {
      // Unstated, which on a global portfolio is usually a head office
      // elsewhere. The same default step 1d applies.
      outcome.unlocated += 1;
      continue;
    }
    if (!link.locations.some((place) => options.locationFilter.test(place))) {
      outcome.offLocation += 1;
      continue;
    }
    const ats = atsFromUrl(link.url);
    if (ats === null) {
      let linkHost = "(not a url)";
      try {
        linkHost = new URL(link.url).hostname;
      } catch {
        // counted under the placeholder
      }
      outcome.unsupported.set(linkHost, (outcome.unsupported.get(linkHost) ?? 0) + 1);
      continue;
    }
    resolved.push({ boardJobId: job.boardJobId, link, provider: ats.provider, slug: ats.slug });
  }

  // Keep every remembered role the board still lists -- including ones outside
  // this profile's discipline, because the file is shared by every profile and
  // another one wanted them -- and drop what the board no longer lists, so the
  // cache is never a record of roles the board itself has forgotten.
  const stillListed = new Set(jobs.map((j) => j.boardJobId));
  for (const [id, link] of Object.entries(previous)) {
    if (stillListed.has(id) && current[id] === undefined) current[id] = link;
  }
  options.cache[host] = current;

  // One board request per employer, however many of their roles are in scope.
  const byBoard = new Map<string, ResolvedLink[]>();
  for (const entry of resolved) {
    const key = `${entry.provider}:${entry.slug}`;
    byBoard.set(key, [...(byBoard.get(key) ?? []), entry]);
  }

  for (const [key, entries] of byBoard) {
    const { provider, slug } = entries[0];
    const adapter = adapterFor(provider);
    let postings: ExtractedPosting[];
    try {
      postings = await adapter.list(slug);
    } catch (err: unknown) {
      outcome.atsFailures.push(`${key} (${reasonOf(err)})`);
      await sleep(REQUEST_DELAY_MS);
      continue;
    }
    await sleep(REQUEST_DELAY_MS);

    const company =
      options.employerNames.get(`${provider}:${slug.toLowerCase()}`) ??
      (entries[0].link.company || slug);

    for (const entry of entries) {
      const found = findPosting(postings, entry.link.url);
      if (found === null) {
        outcome.notOnAts.push(`${entry.link.title} -> ${entry.link.url}`);
        continue;
      }
      let posting = found;
      if (adapter.needsHydration) {
        try {
          posting = await adapter.hydrate(slug, found);
        } catch (err: unknown) {
          outcome.atsFailures.push(`${key} "${found.title}" (${reasonOf(err)})`);
          continue;
        }
        await sleep(REQUEST_DELAY_MS);
      }
      if (posting.body === "") {
        outcome.notOnAts.push(`${entry.link.title} -> ${entry.link.url} (empty body on the ATS)`);
        continue;
      }

      const ad = employerRawAd(posting, company);
      if (options.seen.has(ad.id)) {
        outcome.known += 1;
        continue;
      }
      if (options.dryRun) {
        console.log(
          `  would write ${ad.id}\n` +
            `      ${ad.job_title} | ${ad.location ?? entry.link.locations.join("; ")} | ` +
            `${provider} | ${ad.body.length} chars`,
        );
      } else {
        await writeFile(join(profile.rawDir, `${ad.id}.json`), JSON.stringify(ad, null, 2), "utf8");
        console.log(`scraped ${ad.id}`);
      }
      options.seen.add(ad.id);
      outcome.written += 1;
    }
  }

  return outcome;
}

function report(outcome: BoardOutcome): void {
  if (outcome.error !== undefined) {
    console.warn(`  UNREAD ${outcome.host}: ${outcome.error}`);
    return;
  }
  console.log(
    `  ${outcome.sitemapJobs} on the board, ${outcome.offTitle} outside the discipline, ` +
      `${outcome.fromListing} from the listing, ${outcome.pagesRead} pages read, ${outcome.fromCache} known without a read, ` +
      `${outcome.deferred} left for the next run`,
  );
  console.log(
    `  ${outcome.closed} closed, ${outcome.offLocation} outside the location filter, ` +
      `${outcome.unlocated} with no location stated`,
  );
  console.log(`  ${outcome.written} new, ${outcome.known} already known`);
  // Named, not counted: each of these is a role this step could not reach, and
  // "could not reach" and "not advertised" look identical in a total.
  for (const [host, count] of [...outcome.unsupported].sort((a, b) => b[1] - a[1])) {
    console.log(`    no reader for ${host}: ${count}`);
  }
  for (const line of outcome.notOnAts) console.log(`    not on the employer's ATS: ${line}`);
  for (const line of outcome.atsFailures) console.warn(`    employer board unreadable: ${line}`);
  for (const line of outcome.unreadablePages) console.warn(`    page unreadable: ${line}`);
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const profile = await loadProfile();
  const config = profile.search.vcBoards;

  if (config === undefined || !config.enabled) {
    console.log(
      `vc-boards [${profile.slug}]: disabled in profiles/${profile.slug}/search.json, nothing to do`,
    );
    return;
  }
  if (config.hosts.length === 0) {
    console.log(`vc-boards [${profile.slug}]: vcBoards.hosts is empty, nothing to do`);
    return;
  }

  const maxPagesArg = Number(arg("max-pages", argv) ?? "200");
  // One file for the install rather than one per profile. What a board's job
  // page says does not depend on who is asking, and every profile reading the
  // same thousand pages separately would multiply the load on the board by the
  // number of accounts. It holds only what the boards publish -- no profile's
  // data -- so sharing it crosses no ownership line.
  const cachePath = join(SYNC_DIR, "vc-board-links.json");
  const options: RunOptions = {
    dryRun: argv.includes("--dry-run"),
    place: config.place,
    maxPages: Number.isFinite(maxPagesArg) && maxPagesArg >= 0 ? maxPagesArg : 200,
    titleAllowlist: tracksOf(profile.search).map((t) => new RegExp(t.titleAllowlist, "i")),
    locationFilter: new RegExp(config.locationFilter, "i"),
    employerNames: await configuredEmployerNames(profile),
    seen: await existingIds(profile.rawDir),
    cache: await readCache(cachePath),
  };

  await mkdir(profile.rawDir, { recursive: true });
  const outcomes: BoardOutcome[] = [];
  for (const host of config.hosts) {
    console.log(`\n${host}`);
    const outcome = await readBoard(profile, host, options);
    report(outcome);
    outcomes.push(outcome);
  }

  if (!options.dryRun) {
    // Atomic, because a torn write here would cost the next profile a slow night.
    await writeFileAtomic(cachePath, JSON.stringify(options.cache, null, 2));
  }

  const written = outcomes.reduce((sum, o) => sum + o.written, 0);
  const known = outcomes.reduce((sum, o) => sum + o.known, 0);
  const deferred = outcomes.reduce((sum, o) => sum + o.deferred, 0);
  const failed = outcomes.filter((o) => o.error !== undefined);
  console.log(
    `\n${options.dryRun ? "DRY RUN " : ""}vc-boards [${profile.slug}]: ${written} new, ` +
      `${known} already known, ${config.hosts.length - failed.length}/${config.hosts.length} boards read` +
      (deferred > 0 ? `, ${deferred} pages left for the next run` : ""),
  );
  // Every board failing is a failed step, not a night with nothing new.
  if (failed.length === config.hosts.length) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("vc-boards step failed:", err);
  process.exit(1);
});
