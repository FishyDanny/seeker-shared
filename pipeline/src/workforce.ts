// Pipeline step 1c — scrape Workforce Australia into sync/<profile>/raw/.
//
// Workforce Australia is the federal government's own job board. It matters here
// for a reason the other two boards do not cover: the application is completed on
// the platform itself rather than handed off to an employer ATS, so an ad found
// here is one that can actually be submitted end to end.
//
// This step used to drive a headless browser. The board is an Angular app, so
// curl returned a shell with no listings and Playwright looked like the only
// thing that could see the results at all. That was true of the HTML and false
// of the site: the Angular client populates itself from a plain REST API on the
// same origin, and reading that API directly is both simpler and strictly better
// informed than reading the DOM it renders.
//
//   /api/v1/global/vacancies/?occupationCodes=<code>&pageNumber=1&pageSize=100
//   /api/v1/global/vacancies/<vacancyId>
//
// What that bought, measured against the DOM version it replaces:
//
//   - No browser. The step is a few JSON requests, so it no longer depends on a
//     working Playwright install or a Chromium download.
//   - No per-ad detail page. The search response already carries the full
//     description, so the old "every ad needs its detail page fetched before it
//     can even be named" no longer holds — employerName is right there.
//   - The link-out flag is now structural. The board still publishes no such
//     flag in its HTML, which is why the old code inferred it from a missing
//     employer name; the API states it outright as `isExternalJob`. On a sample
//     of 50 the two agreed exactly (3 external, all three with no employer
//     name), so this is the same rule the docs recorded, read rather than
//     deduced.
//
// The only thing the search response does not carry is `applicationQuestions`,
// which is worth a request of its own — see the detail fetch below.
//
// Same restraint as the other two scrapers: low volume, generous delays,
// personal use.

import { mkdir, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, tracksOf } from "./profile.js";
import { toText } from "./extract/html-text.js";
import { fetchJson, HttpError, REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { buildAdId, hash8 } from "./extract/identity.js";
import type { RawAd } from "./types.js";

const ORIGIN = "https://www.workforceaustralia.gov.au";
const API = `${ORIGIN}/api/v1/global/vacancies/`;

/** A `{ code, label }` pair, which is how the API returns every enumerated field. */
interface CodedValue {
  code?: unknown;
  label?: unknown;
}

/** One vacancy as the API returns it, in both the search and detail responses. */
interface Vacancy {
  vacancyId?: unknown;
  title?: unknown;
  employerName?: unknown;
  description?: unknown;
  location?: CodedValue;
  suburb?: unknown;
  state?: unknown;
  salary?: CodedValue;
  workType?: CodedValue;
  tenure?: CodedValue;
  expiryDate?: unknown;
  /**
   * True when the ad was syndicated from another board and is applied for there.
   *
   * The board's own equivalent of SEEK's isLinkOut. Dropped by default: a
   * link-out carries no employer name and only a truncated teaser of the
   * description, so scoring one produces a gap analysis derived from an ad
   * nobody has actually read, and it arrives via an aggregator feed from a board
   * Seeker already scrapes directly.
   */
  isExternalJob?: unknown;
  isApplyOnlineJob?: unknown;
  /** Only ever present on the detail response, never on a search result. */
  applicationQuestions?: unknown;
}

interface SearchResponse {
  totalCount?: unknown;
  results?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/**
 * Read a coded field's human label, discarding the board's "not stated" values.
 *
 * `salary` comes back as `{ code: "SLNS", label: "Not Specified" }` on most ads.
 * Carrying that through would put the words "Not Specified" in the dashboard's
 * salary column, which reads as a fact about the role rather than an absent one.
 */
function label(value: CodedValue | undefined): string {
  const text = str(value?.label);
  if (/^(not specified|not stated|unspecified|n\/a)$/i.test(text)) return "";
  return text;
}

/**
 * Drop the markdown heading markers the board renders away.
 *
 * Employers may write a description in markdown, and the API returns the source
 * where the page returns the rendered result — so one ad that the previous DOM
 * scraper stored as "Position Overview" arrives here as "## Position Overview".
 * Removing the markers is what makes the two paths agree: of 49 ads scraped the
 * old way, none contain an ATX heading, because the page had already resolved
 * them.
 *
 * Only `#` followed by whitespace is touched. One ad in the same corpus opens
 * with the hashtag "#Inadactin", and a blanket strip would silently eat the
 * first word of it.
 */
function renderBoardMarkdown(text: string): string {
  return text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
}

/** The canonical url for a vacancy, built from its id rather than from a link. */
function vacancyUrl(vacancyId: string): string {
  return `${ORIGIN}/individuals/jobs/details/${vacancyId}`;
}

/**
 * Render the expiry timestamp the way the board displays it.
 *
 * The API returns an ISO timestamp; the page shows "Closes 9 Aug 2026". The
 * display form is kept so ads written by the previous DOM-reading version of
 * this step and ads written by this one are comparable in the dashboard.
 */
function closingText(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const date = new Date(parsed);
  const month = date.toLocaleString("en-AU", { month: "short", timeZone: "Australia/Sydney" });
  const day = date.toLocaleString("en-AU", { day: "numeric", timeZone: "Australia/Sydney" });
  const year = date.toLocaleString("en-AU", { year: "numeric", timeZone: "Australia/Sydney" });
  return `Closes ${day} ${month} ${year}`;
}

function searchUrl(
  occupationCodes: string[],
  pageNum: number,
  pageSize: number,
  searchText = "",
): string {
  const params = new URLSearchParams({
    searchText,
    pageNumber: String(pageNum),
    pageSize: String(pageSize),
    sort: "None",
  });
  // Repeated key rather than an indexed one. The API accepts
  // `occupationCodes=a&occupationCodes=b`, which is what its own client sends.
  for (const code of occupationCodes) params.append("occupationCodes", code);
  return `${API}?${params.toString()}`;
}

/**
 * One page of search results.
 *
 * Each entry is `{ score, result }` — the relevance score and the vacancy — so
 * the vacancy is unwrapped here rather than everywhere downstream.
 */
async function searchPage(
  occupationCodes: string[],
  pageNum: number,
  pageSize: number,
  searchText = "",
): Promise<{ vacancies: Vacancy[]; totalCount: number }> {
  const payload = await fetchJson<SearchResponse>(
    searchUrl(occupationCodes, pageNum, pageSize, searchText),
  );
  const rows = Array.isArray(payload.results) ? payload.results : [];
  const vacancies = rows.flatMap((row): Vacancy[] => {
    if (!isRecord(row)) return [];
    const result = row.result;
    return isRecord(result) ? [result as Vacancy] : [];
  });
  const total = Number(str(payload.totalCount));
  return { vacancies, totalCount: Number.isFinite(total) ? total : 0 };
}

/**
 * Fetch the employer's own screening questions for one vacancy.
 *
 * The one field worth a second request. `application_questions` states the
 * employer's gate in their own words before any scoring effort is spent, and
 * `docs/browser-automation.md` records two ad shapes that are worth skipping
 * outright on the strength of it. Only ever called for an ad that has already
 * passed every filter and is about to be written, so it costs one request per
 * genuinely new role rather than one per listing.
 *
 * A failure here is not fatal. The questions are an enrichment; losing them
 * costs the operator a surprise at the form, losing the ad costs an application.
 */
async function fetchQuestions(vacancyId: string): Promise<string[]> {
  try {
    const detail = await fetchJson<Vacancy>(`${API}${encodeURIComponent(vacancyId)}`);
    if (!Array.isArray(detail.applicationQuestions)) return [];
    return detail.applicationQuestions.map((q) => str(q)).filter((q) => q !== "");
  } catch (err: unknown) {
    const reason = err instanceof HttpError ? `HTTP ${err.status}` : String(err);
    console.warn(`  vacancy ${vacancyId}: could not read application questions (${reason})`);
    return [];
  }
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
  const { workforce } = profile.search;

  // Read the board and report exactly what would be written, without writing.
  // Worth having on a step that talks to a live API: it is the only way to check
  // a changed occupation code or location filter before it fills the queue.
  const dryRun = stripProfileArgs().includes("--dry-run");

  if (!workforce.enabled) {
    console.log(`workforce [${profile.slug}]: disabled in search.json, nothing to do`);
    return;
  }

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const maxPages = Number(process.env.SCRAPE_MAX_PAGES ?? String(workforce.maxPages));
  // Every track's codes together with the board's own.
  //
  // A union rather than a pass per track: this board is queried by occupation
  // code and returns one flat national list, so a second pass would re-fetch
  // overlapping pages of the same result set. Deduplicated and order-preserving,
  // so a code named by two tracks is asked for once and the base config's codes
  // still come first.
  //
  // The environment variable still replaces the lot, which is what it is for.
  const trackCodes = tracksOf(profile.search).flatMap((t) => t.workforce?.occupationCodes ?? []);
  const configured = Array.from(new Set([...workforce.occupationCodes, ...trackCodes]));
  const codes = (process.env.WORKFORCE_OCCUPATION_CODES ?? configured.join(","))
    .split(",")
    .map((c) => c.trim())
    .filter((c) => c !== "");

  // Words to search for, when no occupation code is known.
  //
  // Codes are precise and nobody knows their own. Somebody signing up types
  // "graphic design", and turning that into an ANZSCO number means guessing at
  // their occupation. The board matches free text, so it is asked for the words.
  const phrases = (process.env.WORKFORCE_SEARCH_TEXT ?? workforce.searchText.join(","))
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");

  if (codes.length === 0 && phrases.length === 0) {
    // Refusing rather than sweeping. With neither, this API returns the whole
    // national list -- 570,879 vacancies when this was written -- of which a
    // sweep reads the first sixty. An arbitrary slice of everything looks
    // exactly like a search that found little, which is the one outcome this
    // pipeline must never produce quietly.
    throw new Error(
      "Workforce Australia needs to know what to look for. Add the words that " +
        "describe your field on the Profile page, under what you are looking for. " +
        "Without them this board would return every job in the country and read " +
        "an arbitrary handful of them.",
    );
  }

  // Codes win where somebody has them, and the phrases are then not sent at all.
  //
  // Both together would AND: the board would return only ads matching the code
  // AND the words, so a profile that already searches by code would quietly
  // narrow the day somebody saved an unrelated setting on the search page. A
  // code is the more precise statement of the same thing, so it is the one kept.
  //
  // One pass per phrase otherwise, the way SEEK runs one per classification.
  const passes: string[] = codes.length > 0 ? [""] : phrases;

  const locationFilter = new RegExp(
    process.env.WORKFORCE_LOCATION_FILTER ?? workforce.locationFilter,
    "i",
  );

  let written = 0;
  let skipped = 0;
  let offLocation = 0;
  let linkOuts = 0;
  let empty = 0;

  // The search has no usable location parameter — location is an autocomplete
  // resolving to an internal code — so it runs nationally by occupation code and
  // the results are narrowed here from each vacancy's own location label.
  const vacancies: Vacancy[] = [];
  let totalCount = 0;
  for (const phrase of passes) {
    let seenThisPass = 0;
    for (let page = 1; page <= maxPages; page += 1) {
      const { vacancies: found, totalCount: total } = await searchPage(
        codes,
        page,
        workforce.pageSize,
        phrase,
      );
      if (page === 1) totalCount += total;
      if (found.length === 0) break;
      vacancies.push(...found);
      seenThisPass += found.length;
      if (seenThisPass >= total && total > 0) break;
      await sleep(REQUEST_DELAY_MS);
    }
    // Printed per phrase including the zeroes: a phrase that returns nothing is
    // a word that needs changing, and it is indistinguishable from a quiet week
    // unless it is counted out loud.
    if (phrase !== "") {
      console.log(`workforce [${profile.slug}]: "${phrase}" — ${seenThisPass} listing(s)`);
    }
  }

  if (vacancies.length === 0) {
    console.warn(
      "workforce: the vacancies API returned no results. That is either a " +
        "genuinely empty search or a changed API contract — check " +
        `${searchUrl(codes, 1, 5)} by hand before assuming the former.`,
    );
  }

  for (const vacancy of vacancies) {
    const vacancyId = str(vacancy.vacancyId);
    const title = str(vacancy.title);
    if (vacancyId === "" || title === "") continue;

    const locationLabel = label(vacancy.location);
    if (!locationFilter.test(locationLabel)) {
      offLocation += 1;
      continue;
    }

    if (vacancy.isExternalJob === true && !workforce.includeLinkOuts) {
      linkOuts += 1;
      continue;
    }

    const body = renderBoardMarkdown(toText(str(vacancy.description)));
    if (body === "") {
      empty += 1;
      continue;
    }

    const company = str(vacancy.employerName) || "Unknown";
    const url = vacancyUrl(vacancyId);
    const id = buildAdId(company, title, url);
    if (seen.has(id)) {
      skipped += 1;
      continue;
    }

    const questions = dryRun ? [] : await fetchQuestions(vacancyId);
    if (!dryRun) await sleep(REQUEST_DELAY_MS);

    const suburb = str(vacancy.suburb);
    const employmentType = [label(vacancy.workType), label(vacancy.tenure)]
      .filter((p) => p !== "")
      .join(", ");

    const ad: RawAd = {
      id,
      source: "workforce",
      job_title: title,
      company,
      location:
        suburb === "" ? locationLabel || undefined : `${suburb}, ${locationLabel}`.trim(),
      salary_range: label(vacancy.salary) || undefined,
      url,
      body,
      body_hash: hash8(body),
      scraped_at: new Date().toISOString(),
      application_questions: questions.length > 0 ? questions : undefined,
      closes_at: closingText(str(vacancy.expiryDate)) || undefined,
      apply_mode: vacancy.isExternalJob === true ? "link-out" : "on-platform",
      employment_type: employmentType === "" ? undefined : employmentType,
    };
    if (dryRun) {
      console.log(
        `would write ${id}\n` +
          `    ${ad.job_title} — ${ad.company}\n` +
          `    ${ad.location ?? "(no location)"} | ${ad.salary_range ?? "no salary"} | ` +
          `${ad.employment_type ?? "no type"} | ${ad.closes_at ?? "no closing date"}\n` +
          `    ${ad.body.length} chars: ${JSON.stringify(ad.body.slice(0, 110))}`,
      );
    } else {
      await writeFile(join(profile.rawDir, `${id}.json`), JSON.stringify(ad, null, 2), "utf8");
      console.log(`scraped ${id}`);
    }
    seen.add(id);
    written += 1;
  }

  console.log(
    `${dryRun ? "DRY RUN " : ""}scrape [${profile.slug}] workforce: ${written} new, ${skipped} already known, ` +
      `${offLocation} outside ${locationFilter.source}, ${linkOuts} link-outs dropped, ` +
      `${empty} with no description (${vacancies.length} of ${totalCount} listings read)`,
  );
}

main().catch((err: unknown) => {
  console.error("workforce scrape failed:", err);
  process.exit(1);
});
