// Profile resolution. Seeker runs one pipeline over several people's job
// searches, so every step needs to know whose Source of Truth it is working
// against and which board configuration to use.
//
// A profile is a directory under profiles/ holding a USER.md (the Source of
// Truth) and a search.json (where to look and how to pre-filter). Its outputs
// live under sync/<slug>/, so two searches never share a raw ad, a queue, or a
// resume filename.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PROFILES_DIR, SYNC_DIR } from "./paths.js";

/** SEEK board configuration for one profile. */
export interface SeekConfig {
  enabled: boolean;
  classification: string;
  /**
   * Adjacent classifications to sweep after the main one. SEEK lists a role under
   * exactly one classification, so a search that spans disciplines — marketing
   * plus video production, say — misses half its roles from a single page. Each
   * extra slug is a separate pass over the same location, deduplicated by ad id.
   */
  extraClassifications: string[];
  /**
   * Phrases to search SEEK for instead of browsing a classification.
   *
   * Set when no classification fits the person's field, which is the ordinary
   * case for anyone outside the handful a scaffold can recognise. Each phrase is
   * its own pass, the same way each classification is.
   *
   * This was previously readable only from SEEK_KEYWORDS in the environment, so
   * the settings page could write words into a profile that nothing ever asked a
   * board for: the filter changed, the sweep did not, and the board stayed empty
   * while the run reported plenty of ads found.
   */
  keywords: string[];
  location: string;
  maxPages: number;
}

/** Jora board configuration for one profile. */
export interface JoraConfig {
  enabled: boolean;
  query: string;
  location: string;
  maxPages: number;
}

/**
 * Pre-filter configuration. This is per-profile because the discipline question
 * is entirely different for each: the marketing allowlist would reject every
 * software role outright, and vice versa.
 */
export interface PrefilterConfig {
  /** Plain-language name of the discipline, only ever quoted in a rejection reason. */
  discipline: string;
  /**
   * Regex source, and the whole of the filter: a title it does not match is out of
   * scope. Kept as a string so it lives in search.json rather than in code, because
   * this is the one knob the operator tunes when the queue is too wide or too thin.
   *
   * It decides rather than vetoes. Under the old model-backed filter this only
   * rescued an ad the classifier had rejected, so a term missing from it cost
   * nothing; now a missing term silently drops the role. Widen it on the side of
   * recall — a wasted evaluation is cheaper than an application never seen.
   */
  titleAllowlist: string;
  /**
   * Reject an ad whose stated pay tops out at or below this many dollars an hour
   * (a salary is converted over a 38-hour week). Absent means no floor. Danny set
   * 30 on 28 September 2026.
   */
  minHourlyPay?: number;
  /**
   * Reject titles naming a senior, lead or principal level. Danny asked for this
   * on 29 September 2026 after three such roles were sent in two days.
   */
  rejectSeniorTitles?: boolean;
}

/**
 * Workforce Australia board configuration for one profile.
 *
 * Occupation-code driven rather than keyword driven, because the board's own
 * search has no usable location parameter: location is an autocomplete that
 * resolves to an internal code. The search therefore runs nationally by ANZSCO
 * occupation code and `locationFilter` narrows the results from the location
 * text on each card, before any detail page is fetched.
 */
export interface WorkforceConfig {
  enabled: boolean;
  /** ANZSCO occupation codes, e.g. "261313" for Software Engineer. */
  occupationCodes: string[];
  /**
   * Phrases to search the board for, when no occupation code is known.
   *
   * Occupation codes are precise and nobody knows their own. A person signing up
   * types "graphic design", and there is no honest way to turn that into an
   * ANZSCO number without guessing at somebody's occupation — so the board is
   * asked for the words instead. With neither, the API returns the entire
   * national list, 570,879 vacancies when this was written, of which a sweep
   * reads the first sixty: an arbitrary slice that looks exactly like a search.
   *
   * Absent means absent, which is what every profile already had. `danny` names
   * codes and is untouched by this.
   */
  searchText: string[];
  /** Regex source matched against a card's location text, e.g. "NSW$". */
  locationFilter: string;
  /**
   * Keep ads that hand off to another board instead of being applied for here.
   * Off by default: a link-out has no employer name and only a truncated teaser
   * of the description, and it is syndicated from a board Seeker already
   * scrapes directly, so keeping it buys a duplicate scored against half an ad.
   */
  includeLinkOuts: boolean;
  pageSize: number;
  maxPages: number;
}

/**
 * Workable's own board, read through its JSON endpoint. See workable.ts.
 *
 * Keyword and place driven rather than code driven, because unlike Workforce
 * Australia this endpoint takes both as plain text. `locationFilter` still
 * narrows from each ad's own stated location, because `location=australia`
 * means the whole country.
 */
export interface WorkableConfig {
  enabled: boolean;
  /** Place as the board's own search takes it, e.g. "australia" or "Sydney". */
  location: string;
  /** Free-text query, e.g. "software engineer". Empty means everything. */
  query: string;
  /** Regex source matched against the ad's stated location, e.g. "NSW". */
  locationFilter: string;
  maxPages: number;
}

/**
 * Venture funds' portfolio job boards. See vc-boards.ts.
 *
 * Off unless the profile asks for it, like every board added after the first.
 * `hosts` defaults to the two boards that were verified to be Getro boards with
 * a sitemap, so turning this on needs one field rather than knowing the list.
 */
export interface VcBoardsConfig {
  enabled: boolean;
  /** Board hostnames, e.g. "jobs.blackbird.vc". */
  hosts: string[];
  /**
   * The place the board's own listing is filtered to, in the board's words --
   * "Australia", "New South Wales, Australia". Only the listing uses it.
   */
  place: string;
  /**
   * Regex source matched against each role's stated locations. A fund's board is
   * its whole portfolio worldwide, so without this a Sydney search reads every
   * role in San Francisco and Berlin.
   */
  locationFilter: string;
}

/**
 * UNSW Connect, the university's careers portal. See unsw-connect.ts.
 *
 * Off unless the profile asks for it, like every board added after the first.
 * The portal filters by discipline itself, so the disciplines are its own slugs
 * (`computer-science`, `actuarial-studies`) rather than a free-text query, and
 * an empty list reads nothing rather than the whole portal.
 */
export interface UnswConnectConfig {
  enabled: boolean;
  /** The portal's country code, e.g. "AU". */
  country: string;
  /** The portal's region slug, e.g. "new-south-wales". Empty means every region. */
  region: string;
  /** The portal's discipline slugs. */
  disciplines: string[];
  /**
   * Job type slugs never written, e.g. "volunteer". Empty by default: which
   * kinds of listing a person is eligible for is theirs to say, not this code's.
   */
  skipJobTypes: string[];
  /** Pages of one hundred listings read per run. */
  maxPages: number;
}

/**
 * Employment Hero job pages, read from its sitemap. See employment-hero.ts.
 *
 * Off unless the profile asks for it. `tracks` narrows which of the profile's
 * tracks decide what is fetched: at ten seconds a page, a broad track (retail,
 * hospitality) would spend a night on pages nobody wanted.
 */
export interface EmploymentHeroConfig {
  enabled: boolean;
  /** Pages read per run. The site asks for ten seconds between requests. */
  maxPages: number;
  /** Postings older than this are not written; the sitemap keeps years-old ones. */
  maxAgeDays: number;
  /** Regex source matched against the posting's stated location. */
  locationFilter: string;
  /** Track ids that decide what is fetched. Empty means every track. */
  tracks: string[];
}

/**
 * The job list on UNSW's employability site, read for its links. See
 * unsw-employability.ts.
 *
 * Off unless the profile asks for it. The list names an employer, a role, a
 * closing date and a link, and no ad: each ad is read from the employer's own
 * page, and only when that page publishes it as structured data.
 */
export interface UnswEmployabilityConfig {
  enabled: boolean;
  /** Employer pages read per run. The list itself is two requests. */
  maxPages: number;
  /** Regex source matched against the posting's stated location. */
  locationFilter: string;
}

/** The boards verified on 1 October 2026 to be Getro boards publishing a sitemap. */
export const DEFAULT_VC_BOARD_HOSTS = ["jobs.blackbird.vc", "jobs.airtree.vc"];

/**
 * One kind of work this person is looking for.
 *
 * A double degree is the ordinary case rather than the exotic one: somebody with
 * an actuarial degree and a software degree is a real candidate for a
 * superannuation analyst role and for a backend engineering role, and neither
 * search finds the other. One keyword list covering both is not the same thing —
 * it produces a board where nothing says which discipline a role belongs to, and
 * a single allowlist wide enough for two fields is wide enough for a great deal
 * of noise in each.
 *
 * A track is therefore a whole search: the words that put a title in scope, and
 * optionally what to ask each board for. Boards run once per track.
 *
 * ## Every profile has at least one, whether or not it says so
 *
 * `tracksOf` derives a single track from `prefilter` when none are declared, so
 * a profile written before this existed behaves exactly as it did. That is not
 * politeness about migrations: an absent `tracks` array must not mean "no
 * searches", which would be a pipeline that scrapes nothing and reports a quiet
 * night. Same rule as `modelAccess` — the absent value is the one that was
 * already true.
 */
export interface TrackConfig {
  /**
   * Stable, and recorded on every ad this track brought in.
   *
   * It travels into `queue.json` and from there onto the evaluation, so renaming
   * one orphans the label on everything already scored. Change `label` instead;
   * that is what the board shows.
   */
  id: string;
  /** What the board calls it, e.g. "Actuarial & finance". */
  label: string;
  /**
   * The words behind `titleAllowlist`, when the app built it.
   *
   * Recorded rather than recovered, for the reason `server/src/search-config.ts`
   * records at length: parsing a pattern back into words works until a keyword
   * contains a metacharacter and then quietly does not. A hand-written allowlist
   * has none, and is shown read-only rather than rewritten.
   */
  keywords?: string[];
  /** Regex source. A title it does not match is out of scope FOR THIS TRACK. */
  titleAllowlist: string;
  /** What to ask each board for, where this track wants something different. */
  //
  // A list rather than one slug, because a discipline routinely spans several of
  // SEEK's classifications -- actuarial work is filed under insurance and
  // superannuation AND under banking and financial services, and picking one
  // means never seeing half the field.
  seek?: { classifications?: string[] };
  jora?: { query?: string };
  workable?: { query?: string };
  workforce?: { occupationCodes?: string[] };
}

export interface SearchConfig {
  label: string;
  seek: SeekConfig;
  jora: JoraConfig;
  workforce: WorkforceConfig;
  workable: WorkableConfig;
  /** Optional so a SearchConfig built in a test without it still type-checks. */
  vcBoards?: VcBoardsConfig;
  /** Optional for the same reason as `vcBoards`. */
  unswConnect?: UnswConnectConfig;
  /** Optional for the same reason as `vcBoards`. */
  employmentHero?: EmploymentHeroConfig;
  /** Optional for the same reason as `vcBoards`. */
  unswEmployability?: UnswEmployabilityConfig;
  prefilter: PrefilterConfig;
  /** Absent or empty means one track, derived from `prefilter`. See `tracksOf`. */
  tracks?: TrackConfig[];
}

/**
 * Every track this search actually runs, which is never none.
 *
 * The fallback is the whole compatibility story: a profile with no `tracks` gets
 * exactly one, built from the `prefilter` block it already had, so nothing about
 * its behaviour changes. A version of this that returned an empty array for such
 * a profile would produce a scraper loop that runs zero times and a prefilter
 * that matches nothing — and both of those look precisely like a week with no
 * jobs advertised.
 */
export function tracksOf(search: SearchConfig): TrackConfig[] {
  const declared = Array.isArray(search.tracks) ? search.tracks : [];
  const usable = declared.filter(
    (t) => typeof t?.id === "string" && t.id !== "" && typeof t.titleAllowlist === "string" && t.titleAllowlist !== "",
  );
  if (usable.length > 0) return usable;

  return [
    {
      id: "default",
      label: search.prefilter.discipline,
      titleAllowlist: search.prefilter.titleAllowlist,
    },
  ];
}

/**
 * What to ask one board for, on one track.
 *
 * The track's override where it has one, the board's own setting otherwise. A
 * track that names no query is not a track that searches for nothing — it is a
 * track that filters what the board's base search already returns, which is the
 * right default for a second discipline whose ads turn up in the same
 * classification.
 */
export function trackQuery(track: TrackConfig, board: "jora" | "workable", fallback: string): string {
  const override = board === "jora" ? track.jora?.query : track.workable?.query;
  return override !== undefined && override.trim() !== "" ? override : fallback;
}

export interface Profile {
  slug: string;
  search: SearchConfig;
  /** profiles/<slug>/USER.md */
  sotPath: string;
  rawDir: string;
  jobsDir: string;
  resumesDir: string;
  queueFile: string;
  /**
   * profiles/<slug>/resume-variants — pre-written resume bodies the operator can
   * attach to a role that did not earn a bespoke one. Kept beside USER.md rather
   * than under sync/ because they are authored input, not pipeline output.
   */
  variantsDir: string;
  /**
   * profiles/<slug>/employers.json — the employers whose own ATS boards are
   * ingested by step 1d. Authored input beside USER.md, not pipeline output:
   * every entry is a `(provider, slug)` pair that was verified against a live
   * board, and nothing in the pipeline may write to it.
   */
  employersFile: string;
  /**
   * profiles/<slug>/programmes.json — the graduate programmes step 1k watches.
   * Authored input like employers.json: the person writes it, nothing in the
   * pipeline does, and an absent file means no programme is watched.
   */
  programmesFile: string;
  /** sync/<slug>/cover-letters */
  coverLettersDir: string;
  /** sync/<slug>/cover-letter-edits.json — dashboard-owned, read-only here. */
  coverLetterEditsFile: string;
  /** sync/<slug>/contacts — one discovery report per role. Regenerable output. */
  contactsDir: string;
  /**
   * sync/<slug>/correspondence.json — dashboard-owned, read-only here.
   *
   * Contact discovery reads it because an address that has already written about
   * a role is the strongest lead there is, and because a real address paired
   * with a real name is what lets a domain's naming convention be learned rather
   * than assumed. It is never written from the pipeline.
   */
  correspondenceFile: string;
  /**
   * sync/<slug>/apply-answers.json — dashboard-owned, read-only here.
   *
   * The answers to application questions that USER.md deliberately does not
   * carry: a salary band, a clearance number. Read when a fill plan is built and
   * never written, for the same reason the correspondence file is never written
   * — the operator typed it, and a pipeline step that could overwrite it would
   * eventually overwrite it.
   */
  applyAnswersFile: string;
  /** sync/<slug>/apply-plans — one fill plan per role. Regenerable output. */
  applyPlansDir: string;
}

const DEFAULT_PROFILE = process.env.SEEKER_PROFILE ?? "danny";

/**
 * Read the profile slug from `--profile <slug>` or `--profile=<slug>`, falling
 * back to SEEKER_PROFILE then to "danny" (the profile this copy ships with, so
 * a command run without `--profile` reads it).
 */
export function resolveSlug(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile" && i + 1 < argv.length) return argv[i + 1];
    if (arg.startsWith("--profile=")) return arg.slice("--profile=".length);
  }
  return DEFAULT_PROFILE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where}.${key} must be a non-empty string`);
  }
  return value;
}

/**
 * Read an optional array of SEEK path slugs. A malformed entry throws rather than
 * being dropped: `collectListings` warns and returns nothing for a slug SEEK does
 * not recognise, so a silently discarded one reads as "that classification had no
 * jobs today" instead of "your config is wrong".
 */
function coerceSlugList(raw: unknown, where: string, field: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error(`${where}.${field} must be an array of strings`);
  }
  return raw.map((entry: unknown, i: number) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`${where}.${field}[${i}] must be a non-empty string`);
    }
    return entry.trim();
  });
}

/**
 * The declared tracks, or undefined for a profile that declares none.
 *
 * **Refuses rather than skips.** A malformed track dropped quietly is an entire
 * discipline that stops being searched for, and the only symptom is a board with
 * nothing from that field on it -- which reads exactly like a fortnight with no
 * vacancies. Same reasoning as the allowlist regex check below it: fail at load,
 * where somebody is looking, rather than at the first ad, where nobody is.
 *
 * Undefined rather than an empty array when there are none, so `tracksOf` can
 * tell "this profile declares no tracks" from "this profile declares zero",
 * which are the same thing today and would not be if a UI ever wrote `[]`.
 */
function coerceTracks(raw: unknown, where: string): TrackConfig[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${where}.tracks must be an array`);
  if (raw.length === 0) return undefined;

  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const at = `${where}.tracks[${i}]`;
    if (!isRecord(entry)) throw new Error(`${at} is not an object`);

    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) {
      throw new Error(`${at}.id must be a slug (letters, numbers, - and _)`);
    }
    // A duplicate id is not a duplicate search -- it is two different searches
    // whose ads all get labelled with the same name, which makes the label
    // useless on exactly the profile that needed labels.
    if (seen.has(id)) throw new Error(`${at}.id "${id}" is used twice`);
    seen.add(id);

    const titleAllowlist = typeof entry.titleAllowlist === "string" ? entry.titleAllowlist : "";
    if (titleAllowlist === "") throw new Error(`${at}.titleAllowlist is required`);
    try {
      new RegExp(titleAllowlist, "i");
    } catch (err: unknown) {
      throw new Error(`${at}.titleAllowlist is not a valid regex: ${String(err)}`);
    }

    const board = (key: string): Record<string, unknown> =>
      isRecord(entry[key]) ? (entry[key] as Record<string, unknown>) : {};
    const strings = (value: unknown): string[] | undefined =>
      Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "")
        : undefined;
    const str = (value: unknown): string | undefined =>
      typeof value === "string" && value.trim() !== "" ? value : undefined;

    return {
      id,
      label: typeof entry.label === "string" && entry.label.trim() !== "" ? entry.label : id,
      keywords: strings(entry.keywords),
      titleAllowlist,
      seek: { classifications: strings(board("seek").classifications) },
      jora: { query: str(board("jora").query) },
      workable: { query: str(board("workable").query) },
      workforce: { occupationCodes: strings(board("workforce").occupationCodes) },
    };
  });
}

/**
 * A list of board hostnames, or the verified defaults when absent.
 *
 * A malformed entry is refused rather than skipped: a board dropped quietly is a
 * whole portfolio that stops being searched, and the only symptom is fewer roles.
 */
function coerceBoardHosts(value: unknown, where: string): string[] {
  if (value === undefined) return [...DEFAULT_VC_BOARD_HOSTS];
  if (!Array.isArray(value)) throw new Error(`${where}.hosts must be an array of hostnames`);
  return value.map((entry, i) => {
    const host = typeof entry === "string" ? entry.trim().toLowerCase() : "";
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
      throw new Error(`${where}.hosts[${i}] is not a hostname (got ${JSON.stringify(entry)})`);
    }
    return host;
  });
}

function coerceSearch(raw: unknown, slug: string): SearchConfig {
  if (!isRecord(raw)) throw new Error(`profiles/${slug}/search.json is not an object`);

  const seekRaw = isRecord(raw.seek) ? raw.seek : {};
  const joraRaw = isRecord(raw.jora) ? raw.jora : {};
  const workforceRaw = isRecord(raw.workforce) ? raw.workforce : {};
  const workableRaw = isRecord(raw.workable) ? raw.workable : {};
  const vcRaw = isRecord(raw.vcBoards) ? raw.vcBoards : {};
  const unswRaw = isRecord(raw.unswConnect) ? raw.unswConnect : {};
  const ehRaw = isRecord(raw.employmentHero) ? raw.employmentHero : {};
  const unswListRaw = isRecord(raw.unswEmployability) ? raw.unswEmployability : {};
  const preRaw = isRecord(raw.prefilter) ? raw.prefilter : {};
  const where = `profiles/${slug}/search.json`;

  const config: SearchConfig = {
    label: typeof raw.label === "string" ? raw.label : slug,
    seek: {
      enabled: seekRaw.enabled !== false,
      classification:
        typeof seekRaw.classification === "string"
          ? seekRaw.classification
          : "information-communication-technology",
      // Free text, not slugs: these become a SEEK phrase search, so spaces and
      // capitals are meaningful in a way a classification slug never is.
      keywords: Array.isArray(seekRaw.keywords)
        ? seekRaw.keywords.filter((k): k is string => typeof k === "string")
        : [],
      extraClassifications: coerceSlugList(
        seekRaw.extraClassifications,
        `${where}.seek`,
        "extraClassifications",
      ),
      location: typeof seekRaw.location === "string" ? seekRaw.location : "All-Australia",
      maxPages: typeof seekRaw.maxPages === "number" ? seekRaw.maxPages : 3,
    },
    jora: {
      enabled: joraRaw.enabled === true,
      query: typeof joraRaw.query === "string" ? joraRaw.query : "",
      location: typeof joraRaw.location === "string" ? joraRaw.location : "Australia",
      maxPages: typeof joraRaw.maxPages === "number" ? joraRaw.maxPages : 3,
    },
    workforce: {
      enabled: workforceRaw.enabled === true,
      // Free text, not slugs: this is a phrase the board matches against ad
      // text, so spaces and capitals mean something.
      searchText: Array.isArray(workforceRaw.searchText)
        ? workforceRaw.searchText.filter((k: unknown): k is string => typeof k === "string")
        : [],
      occupationCodes: coerceSlugList(
        workforceRaw.occupationCodes,
        `${where}.workforce`,
        "occupationCodes",
      ),
      locationFilter:
        typeof workforceRaw.locationFilter === "string" ? workforceRaw.locationFilter : ".",
      includeLinkOuts: workforceRaw.includeLinkOuts === true,
      pageSize: typeof workforceRaw.pageSize === "number" ? workforceRaw.pageSize : 20,
      maxPages: typeof workforceRaw.maxPages === "number" ? workforceRaw.maxPages : 3,
    },
    workable: {
      // Off unless the profile asks for it, like workforce. A source that turned
      // itself on at the next deploy would add a board to somebody's search
      // without them choosing it.
      enabled: workableRaw.enabled === true,
      location: typeof workableRaw.location === "string" ? workableRaw.location : "australia",
      query: typeof workableRaw.query === "string" ? workableRaw.query : "",
      locationFilter:
        typeof workableRaw.locationFilter === "string" ? workableRaw.locationFilter : ".",
      maxPages: typeof workableRaw.maxPages === "number" ? workableRaw.maxPages : 3,
    },
    vcBoards: {
      enabled: vcRaw.enabled === true,
      hosts: coerceBoardHosts(vcRaw.hosts, `${where}.vcBoards`),
      place:
        typeof vcRaw.place === "string" && vcRaw.place.trim() !== "" ? vcRaw.place.trim() : "Australia",
      // Absent means Australia rather than everywhere. Every profile on this
      // install is searching in Australia, and "." here would read a fund's
      // whole global portfolio one page at a time.
      locationFilter:
        typeof vcRaw.locationFilter === "string" && vcRaw.locationFilter.trim() !== ""
          ? vcRaw.locationFilter
          : "Australia",
    },
    unswConnect: {
      enabled: unswRaw.enabled === true,
      country: typeof unswRaw.country === "string" ? unswRaw.country.trim() : "AU",
      region: typeof unswRaw.region === "string" ? unswRaw.region.trim() : "",
      disciplines: coerceSlugList(unswRaw.disciplines, `${where}.unswConnect`, "disciplines"),
      skipJobTypes: coerceSlugList(unswRaw.skipJobTypes, `${where}.unswConnect`, "skipJobTypes"),
      maxPages: typeof unswRaw.maxPages === "number" && unswRaw.maxPages > 0 ? unswRaw.maxPages : 5,
    },
    employmentHero: {
      enabled: ehRaw.enabled === true,
      maxPages: typeof ehRaw.maxPages === "number" && ehRaw.maxPages > 0 ? ehRaw.maxPages : 300,
      maxAgeDays: typeof ehRaw.maxAgeDays === "number" && ehRaw.maxAgeDays > 0 ? ehRaw.maxAgeDays : 60,
      locationFilter:
        typeof ehRaw.locationFilter === "string" && ehRaw.locationFilter.trim() !== ""
          ? ehRaw.locationFilter
          : "NSW|New South Wales|Sydney",
      tracks: coerceSlugList(ehRaw.tracks, `${where}.employmentHero`, "tracks"),
    },
    unswEmployability: {
      enabled: unswListRaw.enabled === true,
      maxPages: typeof unswListRaw.maxPages === "number" && unswListRaw.maxPages > 0 ? unswListRaw.maxPages : 60,
      locationFilter:
        typeof unswListRaw.locationFilter === "string" && unswListRaw.locationFilter.trim() !== ""
          ? unswListRaw.locationFilter
          : "NSW|New South Wales|Sydney",
    },
    prefilter: {
      discipline: requireString(preRaw, "discipline", `${where}.prefilter`),
      titleAllowlist: requireString(preRaw, "titleAllowlist", `${where}.prefilter`),
      ...(preRaw.rejectSeniorTitles === true ? { rejectSeniorTitles: true } : {}),
      ...(typeof preRaw.minHourlyPay === "number" && preRaw.minHourlyPay > 0
        ? { minHourlyPay: preRaw.minHourlyPay }
        : {}),
    },
    tracks: coerceTracks(raw.tracks, where),
  };

  // Fail here rather than at the first ad: a broken allowlist would silently
  // stop vetoing bad rejections, which is exactly the failure it exists to catch.
  try {
    new RegExp(config.prefilter.titleAllowlist, "i");
  } catch (err: unknown) {
    throw new Error(`${where}.prefilter.titleAllowlist is not a valid regex: ${String(err)}`);
  }

  try {
    new RegExp(config.vcBoards?.locationFilter ?? ".", "i");
  } catch (err: unknown) {
    throw new Error(`${where}.vcBoards.locationFilter is not a valid regex: ${String(err)}`);
  }
  try {
    new RegExp(config.unswEmployability?.locationFilter ?? ".", "i");
  } catch (err: unknown) {
    throw new Error(`${where}.unswEmployability.locationFilter is not a valid regex: ${String(err)}`);
  }

  if (config.jora.enabled && config.jora.query === "") {
    throw new Error(`${where}.jora.query is required when jora is enabled`);
  }

  // Either codes or words, and the parenthetical this used to carry — "the board
  // has no keyword-only search worth running" — was wrong. Measured against the
  // live API on 24 August 2026: no filter returns 570,879 vacancies, and
  // `searchText=graphic designer` returns 2,610. That is a search.
  //
  // It matters because occupation codes are ANZSCO numbers and nobody knows
  // their own. Requiring them meant this board could only ever be turned on by
  // somebody willing to look up a classification standard, which is not a person
  // who has just signed up — and it is the only board here whose ads publish an
  // application form that can be read without a browser.
  if (
    config.workforce.enabled &&
    config.workforce.occupationCodes.length === 0 &&
    config.workforce.searchText.length === 0
  ) {
    throw new Error(
      `${where}.workforce needs either occupationCodes or searchText when enabled. ` +
        `With neither, the board returns every vacancy in the country and a sweep ` +
        `reads an arbitrary handful of them.`,
    );
  }

  // Same reasoning as the allowlist above: a broken location filter would scrape
  // the whole country instead of one state, and the only symptom would be a very
  // long run.
  try {
    new RegExp(config.workforce.locationFilter, "i");
  } catch (err: unknown) {
    throw new Error(`${where}.workforce.locationFilter is not a valid regex: ${String(err)}`);
  }

  return config;
}

/**
 * Remove the profile selector from argv so positional arguments still line up.
 * Without this, `render -- --profile danny` reads "danny" as a job id.
 */
export function stripProfileArgs(argv: string[] = process.argv.slice(2)): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--profile") {
      i += 1; // also skip its value
      continue;
    }
    if (argv[i].startsWith("--profile=")) continue;
    out.push(argv[i]);
  }
  return out;
}

export async function loadProfile(slug: string = resolveSlug()): Promise<Profile> {
  const dir = join(PROFILES_DIR, slug);
  let text: string;
  try {
    text = await readFile(join(dir, "search.json"), "utf8");
  } catch {
    const available = await listProfiles();
    throw new Error(
      `unknown profile "${slug}" (no profiles/${slug}/search.json). ` +
        `Available: ${available.length > 0 ? available.join(", ") : "none"}`,
    );
  }

  const search = coerceSearch(JSON.parse(text), slug);
  const syncRoot = join(SYNC_DIR, slug);

  return {
    slug,
    search,
    sotPath: join(dir, "USER.md"),
    rawDir: join(syncRoot, "raw"),
    jobsDir: join(syncRoot, "jobs"),
    resumesDir: join(syncRoot, "resumes"),
    queueFile: join(syncRoot, "queue.json"),
    variantsDir: join(dir, "resume-variants"),
    employersFile: join(dir, "employers.json"),
    programmesFile: join(dir, "programmes.json"),
    coverLettersDir: join(syncRoot, "cover-letters"),
    coverLetterEditsFile: join(syncRoot, "cover-letter-edits.json"),
    contactsDir: join(syncRoot, "contacts"),
    correspondenceFile: join(syncRoot, "correspondence.json"),
    applyAnswersFile: join(syncRoot, "apply-answers.json"),
    applyPlansDir: join(syncRoot, "apply-plans"),
  };
}

export async function listProfiles(): Promise<string[]> {
  try {
    const entries = await readdir(PROFILES_DIR, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
}
