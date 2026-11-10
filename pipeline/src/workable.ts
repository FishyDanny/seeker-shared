// Pipeline step 1f — read Workable's own job board into sync/<profile>/raw/.
//
// Workable is an applicant tracking system, and `jobs.workable.com` is the board
// it publishes on behalf of every employer using it. That board is backed by a
// plain JSON endpoint on the same origin, which is the `ats-api` tier: the
// employer's system publishing their own roles in a machine-readable form for
// exactly this purpose. No browser, no DOM, no rendered page.
//
//   GET /api/v1/jobs?location=<place>&query=<terms>
//   -> { title, totalSize, nextPageToken, jobs: [...], autoAppliedFilters }
//
// ## What the probe found, on 20 August 2026
//
// Against `?location=australia`, unfiltered:
//
//   totalSize            3267
//   rows per page        20, with `nextPageToken` for the next
//   description length   min 1118, median 3073, max 6689 characters of HTML
//
// The description length is the number that decided this. `docs/alert-bridge.md`
// and CLAUDE.md both draw the line between an ad and a **mention** — a company,
// a title, a location and no body — and refuse to write a RawAd from the second,
// because a snippet satisfies the schema, passes `validate.ts`, earns a score
// and produces a tailored resume about a paragraph of marketing copy. Adzuna's
// `description` is capped at exactly 500 characters and ellipsised, which is
// what a mention looks like when measured. This is not that: the shortest body
// on the page is more than twice Adzuna's cap and the median is six times it,
// and spot-reading them shows full responsibilities and requirements sections.
//
// Each row also carries `company`, `locations`, `employmentType`, `workplace`,
// `created` and a canonical `url`. Nothing here is inferred from prose.
//
// ## Why this source is permitted where a board scrape is not
//
// `jobs.workable.com/robots.txt`, read the same day:
//
//   User-agent: *
//   Content-Signal: search=yes, ai-input=yes, ai-train=no
//   Allow: /search/*
//   Disallow: /search*?*    /search    */search/$    /profile*
//
// The disallowed paths are the human search UI and user profiles. `/api/v1/jobs`
// and `/view/*` are not among them, and the content signal states `ai-input=yes`
// — which is what this is — while forbidding training, which this is not. That
// is a narrower and more explicit permission than SEEK's, whose robots.txt
// disallows `*/job/` outright and whose terms prohibit automated applications.
//
// Same restraint as every other step 1 source: one page at a time, the shared
// `REQUEST_DELAY_MS` between them, a page cap, and personal use.
//
// ## What this deliberately does not do
//
// It does not fetch a detail page per ad. It does not need to — the body is in
// the list response — and a step that made 3,267 extra requests to learn nothing
// would be the cost with none of the benefit.
//
// It does not apply. Workable ads are applied for on the employer's own Workable
// form, which is out of scope for the autopilot exactly as every other
// non-SEEK board is.
//
// Run:  npm run workable -- --profile danny [--dry-run]

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, trackQuery, tracksOf } from "./profile.js";
import { toText } from "./extract/html-text.js";
import { fetchJson, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { buildAdId, hash8 } from "./extract/identity.js";
import type { RawAd } from "./types.js";

const API = "https://jobs.workable.com/api/v1/jobs";

/**
 * Shortest body this will accept as an advertisement rather than a mention.
 *
 * Set from the measurement above rather than chosen: the shortest real body on
 * the probed page was 1118 characters, and Adzuna's ellipsised snippet — the
 * thing this pipeline refuses to write — is capped at 500. 600 sits above the
 * snippet ceiling and far below the real floor, so it rejects a truncated
 * teaser without rejecting a genuinely short ad.
 *
 * Measured on the HTML, before `toText`, because that is what the cap applies to.
 */
export const MIN_BODY_CHARS = 600;

/** One row of the jobs array, as the endpoint returns it. */
export interface WorkableJob {
  /** The board's own extra keys. Declared so a real row type-checks whole. */
  department?: unknown;
  language?: unknown;
  location?: unknown;
  updated?: unknown;
  socialSharingDescription?: unknown;
  benefitsSection?: unknown;
  requirementsSection?: unknown;
  isFeatured?: unknown;
  id?: unknown;
  title?: unknown;
  description?: unknown;
  employmentType?: unknown;
  workplace?: unknown;
  url?: unknown;
  created?: unknown;
  locations?: unknown;
  company?: unknown;
  state?: unknown;
}

interface WorkableCompany {
  title?: unknown;
}

interface WorkablePage {
  totalSize?: unknown;
  nextPageToken?: unknown;
  jobs?: unknown;
}

const asString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The employer's own name for themselves, or nothing. Never guessed from a URL. */
export function companyName(job: WorkableJob): string {
  const company = job.company;
  if (typeof company === "object" && company !== null) {
    const title = asString((company as WorkableCompany).title);
    if (title !== "") return title;
  }
  return "";
}

/**
 * Whether this row is an advertisement or a mention.
 *
 * The single most consequential check in this file, and the reason it is its own
 * function rather than a comparison inside the loop: it is what stands between a
 * paragraph of marketing copy and a tailored resume written about it. See
 * MIN_BODY_CHARS for where the number comes from.
 */
export function isAdvertisement(job: WorkableJob): boolean {
  const html = typeof job.description === "string" ? job.description.trim() : "";
  return html.length >= MIN_BODY_CHARS;
}

/** First stated location, verbatim. The rows carry a full "City, State, Country". */
export function locationOf(job: WorkableJob): string {
  const list = job.locations;
  if (Array.isArray(list)) {
    for (const entry of list) {
      const text = asString(entry);
      if (text !== "") return text;
    }
  }
  return "";
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(rawDir);
    return new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set<string>();
  }
}

function buildUrl(location: string, query: string, token: string | null): string {
  const params = new URLSearchParams();
  if (location !== "") params.set("location", location);
  if (query !== "") params.set("query", query);
  if (token !== null) params.set("pageToken", token);
  return `${API}?${params.toString()}`;
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const config = profile.search.workable;
  const dryRun = stripProfileArgs().includes("--dry-run");

  if (!config.enabled) {
    console.log(`workable [${profile.slug}]: disabled in search.json, nothing to do`);
    return;
  }

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const locationFilter = new RegExp(config.locationFilter, "i");
  const maxPages = Number(process.env.SCRAPE_MAX_PAGES ?? String(config.maxPages));

  // One sweep per distinct query, for the reason Jora's loop gives: a track
  // with no query of its own falls back to the board's, so a single-track
  // profile asks exactly what it always asked, and two tracks sharing a query
  // run once rather than twice.
  const queries = Array.from(
    new Map(
      tracksOf(profile.search)
        .map((t) => ({ id: t.id, query: trackQuery(t, "workable", config.query) }))
        .map((q) => [q.query, q]),
    ).values(),
  );

  let token: string | null = null;
  let pages = 0;
  let rows = 0;
  let written = 0;
  let duplicate = 0;
  let offLocation = 0;
  let thin = 0;
  let unnamed = 0;
  let notPublished = 0;
  let reportedTotal: number | null = null;

  for (const q of queries) {
  // Reset per query. `pages` is the shared budget counter reported at the end,
  // so it is the paging cursor that resets rather than the total: a per-query
  // limit of `maxPages` is what the setting means, and carrying the count
  // across would give the second track one page and call it a quiet field.
  const startedAt = pages;
  token = null;
  for (; pages - startedAt < maxPages; pages += 1) {
    const url = buildUrl(config.location, q.query, token);
    let page: WorkablePage;
    try {
      page = await fetchJson<WorkablePage>(url);
    } catch (err) {
      const reason = err instanceof HttpError ? `HTTP ${err.status}` : String(err);
      console.error(`workable [${profile.slug}]: page ${pages + 1} failed (${reason})`);
      // Deliberately not swallowed into a zero. A failed page and a page with no
      // roles on it are the same number of ads written and completely different
      // situations, and the second is the one that reads as a quiet week.
      process.exitCode = 1;
      break;
    }

    if (reportedTotal === null && typeof page.totalSize === "number") {
      reportedTotal = page.totalSize;
    }
    const jobs: WorkableJob[] = Array.isArray(page.jobs) ? (page.jobs as WorkableJob[]) : [];
    if (jobs.length === 0) {
      console.log(`  page ${pages + 1}: no roles listed, stopping`);
      break;
    }

    for (const job of jobs) {
      rows += 1;

      // `state` is the board's own word for whether the ad is live. Anything
      // other than published is skipped rather than interpreted.
      if (asString(job.state) !== "published") {
        notPublished += 1;
        continue;
      }

      const title = asString(job.title);
      const company = companyName(job);
      const url = asString(job.url);
      if (title === "" || company === "" || url === "") {
        // No name, no ad. An employer this pipeline cannot name is one the
        // submission ledger cannot key on, and a placeholder would be a guess.
        unnamed += 1;
        continue;
      }

      const location = locationOf(job);
      if (!locationFilter.test(location)) {
        offLocation += 1;
        continue;
      }

      if (!isAdvertisement(job)) {
        // The mention rule, enforced rather than assumed. See MIN_BODY_CHARS.
        thin += 1;
        continue;
      }

      const body = toText(asString(job.description));
      const id = buildAdId(company, title, url);
      if (seen.has(id)) {
        duplicate += 1;
        continue;
      }
      seen.add(id);

      const ad: RawAd = {
        id,
        source: "workable",
        job_title: title,
        company,
        location: location === "" ? undefined : location,
        url,
        body,
        body_hash: hash8(body),
        scraped_at: new Date().toISOString(),
        employment_type: asString(job.employmentType) || undefined,
      };

      if (!dryRun) {
        await writeFile(join(profile.rawDir, `${id}.json`), JSON.stringify(ad, null, 2), "utf8");
      }
      written += 1;
    }

    const next = asString(page.nextPageToken);
    if (next === "") break;
    token = next;
    await sleep(REQUEST_DELAY_MS);
  }
  // Per query, including the zero. A track whose query returns nothing is the
  // failure this change exists to make visible.
  console.log(`workable [${q.id}] "${q.query}": ${pages - startedAt} page(s) read`);
  }

  // Every count, every run, including the zeroes.
  //
  // `docs/checks.md` rule 2: an absence is satisfied by nothing at all, and
  // nothing at all is what a broken step produces. "0 written" is the same line
  // whether the board listed nothing, every role was interstate, every body was
  // a teaser, or the endpoint moved — and those have four different next moves.
  console.log(
    `workable [${profile.slug}]: ${written} written${dryRun ? " (DRY RUN, nothing saved)" : ""} ` +
      `from ${rows} row(s) over ${pages} page(s)` +
      (reportedTotal === null ? "" : ` of ${reportedTotal} the board reports`),
  );
  console.log(
    `  skipped: ${duplicate} already held, ${offLocation} outside /${config.locationFilter}/i, ` +
      `${thin} body under ${MIN_BODY_CHARS} chars, ${unnamed} with no employer or title, ` +
      `${notPublished} not published`,
  );
  console.log("  tier: ats-api (the board's own JSON). No fallback tier exists for this source.");
  if (rows === 0) {
    console.log(
      "  NOTHING WAS READ. That is not the same as nothing being advertised — check the " +
        "endpoint and the location parameter before reading this as a quiet week.",
    );
  }
}

// Command and library both, like every other step 1 source. Without the guard,
// importing this for its types would run a scrape.
if (/[\\/]workable\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
