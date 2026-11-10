// Pipeline step 1j -- the job list on UNSW's employability site, read for its links.
//
//   npm run unsw-employability -- --profile danny [--dry-run] [--max-pages 60]
//
// www.unsw.edu.au/employability/resources/job-opportunities lists opportunities
// employers have sent the university: graduate programmes, internships, casual
// work, many of them overseas. It is not UNSW Connect (step 1h), the careers
// portal on GradConnection's platform; the two are different lists.
//
// ## What it reads
//
// The page loads its list from a CSV the page names in `data-api-url`, under
// `/content/dam/`, with a month in the file name (`2026-10-...-v3.csv`), so
// the page is read each run for the current name and the file is read after
// it. robots.txt allows both and asks for ten seconds between requests, which
// these two requests honour. A run stops if robots.txt ever disallows either.
//
// ## A row is a mention, so the ad comes from the employer
//
// Each row is an employer, a role, a closing date and a link. No body, no
// location. CLAUDE.md's rule for a mention holds: never write a RawAd from
// one. So for each open row in scope for one of the profile's tracks, the link
// is followed to the employer, and an ad is written only when the employer
// publishes it as structured data:
//
//   an ATS link (Greenhouse, Lever, Ashby, Workday, ...)
//       -> that board's API, through the step 1d adapters, for exactly the
//          posting id in the link (`findPosting`), as step 1g reads a fund's
//          links. The same ad, with the same id, as 1d and 1g would write.
//   any other link
//       -> the page, through `robotsAllow` and `guardedFetch` (robots.txt
//          first, every hop resolved and checked, private addresses refused),
//          for a schema.org JobPosting.
//
// No DOM fallback. Measured on 3 November 2026: of 83 open rows in scope, 7
// links published the ad as structured data. Most of the rest were a careers
// index (Jane Street's "open roles", a company's /careers page), a form, a
// short link that would not resolve, or a page with no posting. A careers
// index read as one ad would be scored as one role, the "wrong body" CLAUDE.md
// calls worse than nothing, and with no location in the row a DOM read could
// not be held to the location filter either.
//
// Every row not written is named, with its reason and link, so he can paste
// the ones worth it on the launchpad, where a person reads the ad before it
// lands. The location filter applies to what the employer's posting states;
// a posting that states no location is named rather than guessed at.
//
// ## What it remembers
//
// `sync/unsw-list-links.json` holds what each link led to, so a link is read
// once and a link that led nowhere is read again a week later. A transport
// failure is not remembered, so it is retried the next run. It holds only what
// the employers publish, so one file serves every profile, and it is host-local
// in sync-pi.mjs.
//
// ## What it does not do
//
// It applies to nothing. An ATS ad is the employer's own form, which the
// hand-over list opens; a page ad is the employer's page. It never writes a
// row as an ad, never writes employers.json, and never fetches a SEEK link
// (SEEK's own step reads SEEK) or a LinkedIn one (behind a sign-in).

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write.js";
import { adapterFor } from "./extract/ats.js";
import { atsFromUrl } from "./extract/ats-url.js";
import type { AtsLocation } from "./extract/ats-url.js";
import { employerRawAd } from "./extract/employer-ad.js";
import { findPosting, isDisallowed, parseRobots } from "./extract/getro.js";
import { guardedFetch, robotsAllow } from "./extract/guarded-fetch.js";
import { fetchText, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { buildAdId, canonicaliseLinkUrl, hash8 } from "./extract/identity.js";
import { postingsFromHtml } from "./extract/jobposting.js";
import type { ExtractedPosting } from "./extract/types.js";
import { SYNC_DIR } from "./paths.js";
import { loadProfile, stripProfileArgs, tracksOf, type Profile } from "./profile.js";
import type { RawAd } from "./types.js";

export const HOST = "www.unsw.edu.au";
export const PAGE_PATH = "/employability/resources/job-opportunities";
const CACHE_PATH = join(SYNC_DIR, "unsw-list-links.json");

/** Same floor as the other json-ld sources: below it is a teaser, not an ad. */
export const MIN_BODY_CHARS = 600;

/** A link that led nowhere is followed again after this long. */
export const RECHECK_DAYS = 7;

/** The columns the list must have. A file without them has changed shape. */
const COLUMNS = ["Employer", "Role", "Closing Date", "Opportunity link"] as const;

/** One row of the list. */
export interface ListRow {
  employer: string;
  role: string;
  /** The closing date as YYYY-MM-DD, or "" when the row's date will not read. */
  closes: string;
  link: string;
}

/** Where a row's link leads, for deciding how its ad is read. */
export type Route =
  | { kind: "ats"; ats: AtsLocation }
  | { kind: "page" }
  | { kind: "no-reader"; why: string }
  | { kind: "bad-link" };

/** What one link led to, remembered. */
export interface LinkRecord {
  checked_at: string;
  status: "written" | "no-posting" | "unlocated" | "elsewhere" | "thin" | "not-on-ats" | "unreadable" | "no-reader";
  /** The reason, as said in the run. */
  why?: string;
  location?: string;
}

export type LinkCache = Record<string, LinkRecord>;

/**
 * The CSV the page loads its list from, as an absolute URL, or null.
 *
 * Only a file on this host under `/content/dam/` ending `.csv`: the value is
 * read out of a page, and nothing in a page may choose another host.
 */
export function listCsvUrl(html: string): string | null {
  const match = /\bdata-api-url="([^"]+)"/.exec(html);
  if (match === null) return null;
  const path = match[1].replace(/&amp;/g, "&");
  if (!/^\/content\/dam\/[A-Za-z0-9/_.-]+\.csv$/.test(path) || path.includes("..")) return null;
  return `https://${HOST}${path}`;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const t = text.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** `2/11/2026` as `2026-11-02`, or "" when it is not a d/m/yyyy date. */
export function closingDate(value: string): string {
  const match = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(value);
  if (match === null) return "";
  const [, d, m, y] = match;
  const day = Number(d);
  const month = Number(m);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/** Today's date in Sydney, which is the calendar the list's dates are in. */
export function sydneyToday(now: Date): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });
}

/** The rows of the list, or the columns it is missing. */
export function listRows(text: string): { rows: ListRow[] } | { missing: string[] } {
  const table = parseCsv(text);
  const header = (table.shift() ?? []).map((h) => h.trim());
  const at = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = COLUMNS.filter((c) => at[c] === undefined);
  if (missing.length > 0) return { missing: [...missing] };
  const cell = (r: string[], c: (typeof COLUMNS)[number]): string => (r[at[c]] ?? "").trim();
  return {
    rows: table.map((r) => ({
      employer: cell(r, "Employer"),
      role: cell(r, "Role"),
      closes: closingDate(cell(r, "Closing Date")),
      link: cell(r, "Opportunity link"),
    })),
  };
}

/** How a row's link is read. */
export function routeFor(link: string): Route {
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return { kind: "bad-link" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { kind: "bad-link" };
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (/(^|\.)seek\.(com\.au|com|co\.nz)$/.test(host)) return { kind: "no-reader", why: "a SEEK ad, which SEEK's own step reads" };
  if (/(^|\.)linkedin\.com$/.test(host)) return { kind: "no-reader", why: "LinkedIn, behind its sign-in" };
  const ats = atsFromUrl(link);
  if (ats !== null) return { kind: "ats", ats };
  return { kind: "page" };
}

/** Whether a remembered link is followed again this run. */
export function wantsRead(record: LinkRecord | undefined, now: Date, location: RegExp): boolean {
  if (record === undefined) return true;
  if (record.status === "written") return false;
  // A filter widened since the link was read reaches it at once.
  if (record.status === "elsewhere" && location.test(record.location ?? "")) return true;
  const age = (now.getTime() - Date.parse(record.checked_at)) / 86_400_000;
  return !(age < RECHECK_DAYS);
}

/**
 * Whether a failed fetch is worth remembering. A refusal or a missing page is;
 * a request that timed out or a server error is retried the next run.
 */
export function isLasting(why: string): boolean {
  return /^HTTP 4\d\d$|too many redirects|robots\.txt disallows|private address|redirect with no location|not a URL|not http|credentials/.test(why);
}

/** Why a posting read from the employer is not written, or null when it is. */
export function rejectPosting(posting: ExtractedPosting, location: RegExp): "unlocated" | "elsewhere" | "thin" | null {
  if ((posting.location ?? "").trim() === "") return "unlocated";
  if (!location.test(posting.location ?? "")) return "elsewhere";
  if (posting.body.length < MIN_BODY_CHARS) return "thin";
  return null;
}

/**
 * The RawAd for a JobPosting read off an employer's own page.
 *
 * Built as `ingest-url` builds one for a link, so the same link read either
 * way is one id. `apply_mode` is left unset: unlike an ATS board, a page is
 * not known to be the form.
 */
export function adFromPagePosting(posting: ExtractedPosting, row: ListRow, link: string, now: Date): RawAd {
  const company = posting.company !== "" && posting.company !== "Unknown" ? posting.company : row.employer;
  const closes = posting.closes_at !== undefined && posting.closes_at !== "" ? posting.closes_at.slice(0, 10) : row.closes;
  return {
    id: buildAdId(company, posting.title, link, canonicaliseLinkUrl),
    source: "employer",
    job_title: posting.title,
    company,
    location: posting.location,
    salary_range: posting.salary_range,
    url: canonicaliseLinkUrl(link),
    body: posting.body,
    body_hash: hash8(posting.body),
    scraped_at: now.toISOString(),
    closes_at: closes === "" ? undefined : `Closes ${closes}`,
    employment_type: posting.employment_type,
  };
}

function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readCache(): Promise<LinkCache> {
  try {
    const parsed: unknown = JSON.parse(await readFile(CACHE_PATH, "utf8"));
    return isRecord(parsed) ? (parsed as LinkCache) : {};
  } catch (err: unknown) {
    // Only a missing file is an empty cache; a torn one stops the run rather
    // than following every link again.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${CACHE_PATH} will not parse: ${String(err)}`);
  }
}

/**
 * Employer names already configured in employers.json, keyed `provider:slug`.
 *
 * `buildAdId` hashes the company name, and step 1d names a company as the
 * operator typed it, so an ATS posting reached from this list takes that name
 * where there is one and is filed under the id 1d would give it.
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

interface Named {
  row: ListRow;
  why: string;
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const profile = await loadProfile();
  const config = profile.search.unswEmployability;
  const dryRun = argv.includes("--dry-run");

  if (config === undefined || !config.enabled) {
    console.log(`unsw-employability [${profile.slug}]: disabled in profiles/${profile.slug}/search.json, nothing to do`);
    return;
  }
  const maxPages = Number(arg("max-pages", argv) ?? config.maxPages);
  const location = new RegExp(config.locationFilter, "i");
  const titles = tracksOf(profile.search).map((t) => new RegExp(t.titleAllowlist, "i"));
  const now = new Date();
  const today = sydneyToday(now);

  // robots.txt first, and a site whose rules cannot be read is not read. A 404
  // is "no rules", which is what the standard says it means.
  let rules = parseRobots("");
  try {
    rules = parseRobots(await fetchText(`https://${HOST}/robots.txt`));
  } catch (err: unknown) {
    if (!(err instanceof HttpError && err.status === 404)) {
      console.error(`unsw-employability [${profile.slug}]: robots.txt could not be read (${String(err)}), not read`);
      process.exit(1);
    }
  }
  const unswDelay = Math.max(REQUEST_DELAY_MS, (rules.crawlDelaySeconds ?? 0) * 1000);
  if (isDisallowed(PAGE_PATH, rules)) {
    console.error(`unsw-employability [${profile.slug}]: robots.txt now disallows ${PAGE_PATH}, not read`);
    process.exit(1);
  }

  await sleep(unswDelay);
  const csvUrl = listCsvUrl(await fetchText(`https://${HOST}${PAGE_PATH}`));
  if (csvUrl === null) {
    // The page changing how it loads the list is a failure, not an empty list.
    console.error(`unsw-employability [${profile.slug}]: the page names no list file (data-api-url); it has changed shape`);
    process.exit(1);
  }
  if (isDisallowed(new URL(csvUrl).pathname, rules)) {
    console.error(`unsw-employability [${profile.slug}]: robots.txt now disallows ${new URL(csvUrl).pathname}, not read`);
    process.exit(1);
  }
  await sleep(unswDelay);
  const list = listRows(await fetchText(csvUrl));
  if ("missing" in list) {
    console.error(`unsw-employability [${profile.slug}]: ${csvUrl} has no ${list.missing.join(", ")} column; it has changed shape`);
    process.exit(1);
  }
  if (list.rows.length === 0) {
    console.error(`unsw-employability [${profile.slug}]: ${csvUrl} lists no roles; a list that was never empty before is a failure`);
    process.exit(1);
  }

  const cache = await readCache();
  const employerNames = await configuredEmployerNames(profile);
  await mkdir(profile.rawDir, { recursive: true });

  const counts = { rows: list.rows.length, closed: 0, offTrack: 0, written: 0, known: 0, remembered: 0, read: 0, deferred: 0 };
  const named: Named[] = [];
  const atsRows = new Map<string, { ats: AtsLocation; rows: ListRow[] }>();
  const pageRows: ListRow[] = [];
  const seenLinks = new Set<string>();

  const remember = (row: ListRow, record: LinkRecord): void => {
    cache[row.link] = record;
    if (record.status !== "written") named.push({ row, why: record.why ?? record.status });
  };

  for (const row of list.rows) {
    // A row closing today is open today: the dates are Sydney calendar dates.
    if (row.closes !== "" && row.closes < today) {
      counts.closed += 1;
      continue;
    }
    if (!titles.some((t) => t.test(row.role))) {
      counts.offTrack += 1;
      continue;
    }
    // One posting listed twice (the list has rows that share a link) is one read.
    if (seenLinks.has(row.link)) continue;
    seenLinks.add(row.link);
    const route = routeFor(row.link);
    if (route.kind === "bad-link") {
      named.push({ row, why: "the link is not a web address" });
      continue;
    }
    if (route.kind === "no-reader") {
      named.push({ row, why: route.why });
      continue;
    }
    const record = cache[row.link];
    if (!wantsRead(record, now, location)) {
      counts.remembered += 1;
      if (record !== undefined && record.status !== "written") named.push({ row, why: record.why ?? record.status });
      continue;
    }
    if (route.kind === "ats") {
      const key = `${route.ats.provider}:${route.ats.slug}`;
      const entry = atsRows.get(key) ?? { ats: route.ats, rows: [] };
      entry.rows.push(row);
      atsRows.set(key, entry);
    } else {
      pageRows.push(row);
    }
  }

  const write = async (ad: RawAd, row: ListRow): Promise<void> => {
    cache[row.link] = { checked_at: now.toISOString(), status: "written" };
    const file = join(profile.rawDir, `${ad.id}.json`);
    if (existsSync(file)) {
      // `scraped_at` means first seen, so an ad already held is left alone.
      counts.known += 1;
      return;
    }
    if (!dryRun) await writeFile(file, JSON.stringify(ad, null, 2), "utf8");
    counts.written += 1;
    console.log(`  + ${ad.company} - ${ad.job_title} (${ad.location ?? "no location"}, ${ad.closes_at ?? "no closing date"})`);
  };

  // One board request per employer, however many of their roles are listed.
  for (const [key, { ats, rows }] of atsRows) {
    if (counts.read >= maxPages) {
      counts.deferred += rows.length;
      continue;
    }
    counts.read += 1;
    const adapter = adapterFor(ats.provider);
    let postings: ExtractedPosting[];
    try {
      postings = await adapter.list(ats.slug);
    } catch (err: unknown) {
      // Not remembered: a board that failed tonight is asked again tomorrow.
      for (const row of rows) named.push({ row, why: `${key} could not be read (${err instanceof Error ? err.message : String(err)})` });
      await sleep(REQUEST_DELAY_MS);
      continue;
    }
    await sleep(REQUEST_DELAY_MS);
    const company = employerNames.get(`${ats.provider}:${ats.slug.toLowerCase()}`);
    for (const row of rows) {
      const found = findPosting(postings, row.link);
      if (found === null) {
        remember(row, { checked_at: now.toISOString(), status: "not-on-ats", why: `${key} does not list this posting` });
        continue;
      }
      let posting = found;
      if (adapter.needsHydration) {
        try {
          posting = await adapter.hydrate(ats.slug, found);
        } catch (err: unknown) {
          named.push({ row, why: `${key} could not be read (${err instanceof Error ? err.message : String(err)})` });
          continue;
        }
        await sleep(REQUEST_DELAY_MS);
      }
      const why = posting.body === "" ? "thin" : rejectPosting(posting, location);
      if (why !== null) {
        remember(row, { checked_at: now.toISOString(), status: why, why: why === "elsewhere" ? `posted for ${posting.location}` : why === "unlocated" ? "the posting states no location" : "the posting's body is too short to be an ad", location: posting.location });
        continue;
      }
      const ad = employerRawAd(posting, company ?? (row.employer !== "" ? row.employer : posting.company));
      if (ad.closes_at === undefined && row.closes !== "") ad.closes_at = `Closes ${row.closes}`;
      await write(ad, row);
    }
  }

  for (const row of pageRows) {
    if (counts.read >= maxPages) {
      counts.deferred += 1;
      continue;
    }
    counts.read += 1;
    await sleep(REQUEST_DELAY_MS);
    const allowed = await robotsAllow(row.link);
    if (!allowed.ok) {
      const record: LinkRecord = { checked_at: now.toISOString(), status: "unreadable", why: allowed.why };
      if (isLasting(allowed.why)) remember(row, record);
      else named.push({ row, why: allowed.why });
      continue;
    }
    const page = await guardedFetch(row.link);
    if (!page.ok) {
      const record: LinkRecord = { checked_at: now.toISOString(), status: "unreadable", why: page.why };
      if (isLasting(page.why)) remember(row, record);
      else named.push({ row, why: page.why });
      continue;
    }
    // A redirect lands on a host whose robots.txt was not the one read, so it
    // is read for where the page came from, and a refusal discards the page.
    if (page.finalUrl !== row.link) {
      const landed = routeFor(page.finalUrl);
      if (landed.kind === "no-reader" || landed.kind === "bad-link") {
        remember(row, { checked_at: now.toISOString(), status: "no-reader", why: `redirected to ${new URL(page.finalUrl).hostname}` });
        continue;
      }
      const landedAllowed = await robotsAllow(page.finalUrl);
      if (!landedAllowed.ok) {
        remember(row, { checked_at: now.toISOString(), status: "unreadable", why: `redirected to a page ${landedAllowed.why}` });
        continue;
      }
    }
    const posting = postingsFromHtml(page.text, page.finalUrl)[0];
    if (posting === undefined) {
      remember(row, { checked_at: now.toISOString(), status: "no-posting", why: "the page publishes no JobPosting" });
      continue;
    }
    const why = rejectPosting(posting, location);
    if (why !== null) {
      remember(row, { checked_at: now.toISOString(), status: why, why: why === "elsewhere" ? `posted for ${posting.location}` : why === "unlocated" ? "the posting states no location" : "the posting's body is too short to be an ad", location: posting.location });
      continue;
    }
    await write(adFromPagePosting(posting, row, row.link, now), row);
  }

  if (!dryRun) await writeFileAtomic(CACHE_PATH, JSON.stringify(cache, null, 2));

  // Named, not counted: each of these is a role on the list this step could
  // not read, and "could not read" and "not advertised" look identical in a total.
  named.sort((a, b) => (a.row.closes || "9999").localeCompare(b.row.closes || "9999"));
  if (named.length > 0) console.log(`  not read, to paste on the launchpad if worth it:`);
  for (const { row, why } of named) {
    console.log(`    ${row.closes || "no date"}  ${row.employer} - ${row.role}: ${why}\n      ${row.link}`);
  }
  // Every count, every run, including the zeroes. docs/checks.md rule 2.
  console.log(
    `unsw-employability [${profile.slug}]: ${counts.written} written${dryRun ? " (DRY RUN, nothing saved)" : ""}, ` +
      `${counts.known} already known, from ${counts.rows} row(s) in ${new URL(csvUrl).pathname.split("/").pop()}; ` +
      `${counts.closed} closed, ${counts.offTrack} outside every track, ${named.length} not read and named, ` +
      `${counts.read} board or page request(s), ${counts.remembered} remembered` +
      (counts.deferred > 0 ? `, ${counts.deferred} left for later runs` : ""),
  );
}

// Command and library both, like every other step 1 source. Without the guard,
// importing this for its pure parts would run a read.
if (/[\\/]unsw-employability\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("unsw-employability step failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
