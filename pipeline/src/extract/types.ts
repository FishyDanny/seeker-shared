// The vision-free extraction core.
//
// Every scraper in this pipeline already reads text rather than pixels, and
// scrape.ts states why in its header: a model never needs to read a job board,
// it needs the text off one. This directory generalises that from three
// hand-written board scrapers into a tiered strategy that can be pointed at an
// employer's own careers page without a new scraper being written for each one.
//
// The tiers are ordered by how much of the extraction the publisher has already
// done for you, which is the same as ordering them by how long they survive a
// redesign:
//
//   1. ats-api  — the applicant tracking system's own public JSON board. The
//                 employer's ATS vendor publishes this so job aggregators can
//                 index it, so it is a supported interface rather than a
//                 scrape. Cheapest and by far the most stable.
//   2. json-ld  — schema.org/JobPosting markup embedded in the page. Employers
//                 emit it so Google for Jobs will index them, which makes it a
//                 contract with Google rather than a class name. It survives
//                 redesigns that break every CSS selector on the page.
//   3. dom      — read the rendered text out of the page. The tier the three
//                 board scrapers use, and the only one that needs a browser.
//
// Nothing here calls a model, renders a screenshot, or asks anything to look at
// a page. Every tier is a deterministic function of bytes the publisher served,
// so a re-run produces the same artefact and a failure is reproducible.

/** Which strategy actually produced a posting. Recorded so a thin result is traceable. */
export type ExtractionTier = "ats-api" | "json-ld" | "dom";

/**
 * Applicant tracking systems whose public board API this pipeline can read.
 *
 * Deliberately short. Each entry here was verified against a live board with a
 * real payload before it was added, because an adapter written against a guessed
 * response shape fails exactly like a working one until the day it matters — it
 * returns nothing, and an empty board reads as "this employer is not hiring".
 * Adding a provider means probing it first, not pattern-matching the others.
 */
export type AtsProvider =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "smartrecruiters"
  | "workday";

export const ATS_PROVIDERS: AtsProvider[] = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workday",
];

/**
 * Providers whose slug cannot be constructed from an employer's domain.
 *
 * Workday is the only one. Its board is identified by a tenant host *and* a site
 * name the employer chose — "cba.wd3.myworkdayjobs.com/CommBank_Careers" — and
 * neither the shard number nor the site name is derivable from "commbank.com.au".
 * Guessing one would not produce a namesake's board the way a guessed Greenhouse
 * slug can; it produces a 404 every time, so putting Workday in the guess loop
 * would spend requests to learn nothing. It is found by link or not at all.
 */
export const UNGUESSABLE_ATS: AtsProvider[] = ["workday"];

/**
 * One job posting, normalised out of whichever tier found it.
 *
 * Deliberately not a `RawAd`. A RawAd is a pipeline artefact with an id, a body
 * hash and a scrape timestamp; this is just what a publisher said about a role.
 * Keeping them apart means the id scheme is applied in exactly one place rather
 * than in every adapter, so two adapters cannot disagree about a role's identity.
 */
export interface ExtractedPosting {
  title: string;
  company: string;
  location?: string;
  salary_range?: string;
  /** Canonical, publicly reachable url for the ad. */
  url: string;
  /** Plain text. Never HTML — the scoring step reads this as prose. */
  body: string;
  /** ISO date the publisher says it was listed, when they say. */
  posted_at?: string;
  /** Closing date as the publisher states it. */
  closes_at?: string;
  /** "Full-time", "Contract" — as published, never inferred. */
  employment_type?: string;
  /** Screening questions published on the ad itself, before the form opens. */
  application_questions?: string[];
  /**
   * True when the ad is applied for where it was found rather than handed off.
   *
   * Only set when the publisher stated it — schema.org's `directApply`, or a
   * board's own flag. Left undefined when nobody said, which is deliberately
   * distinct from false: an unread page is not evidence either way.
   */
  direct_apply?: boolean;
  tier: ExtractionTier;
}

/** One employer board to ingest, as configured in profiles/<slug>/employers.json. */
export interface EmployerSource {
  /** The employer's name as it should appear on the ad. */
  company: string;
  /**
   * Which ATS hosts their board, and the slug it is filed under.
   *
   * Both are required rather than inferred. A guessed slug is the contact-book
   * `pattern`-versus-`ad` distinction in another costume: five of the seven
   * slugs guessed while building this returned 404, and a 404 is indistinguishable
   * from an employer with nothing open. `--discover` finds these from the
   * employer's own careers page so the entry rests on evidence.
   *
   * For every provider but one the slug is a bare company handle. Workday needs
   * two things, so its slug is `<tenant-host>/<site>` — for example
   * `cba.wd3.myworkdayjobs.com/CommBank_Careers`. The tenant is read back off the
   * first label of that host, which is how Workday itself builds the address.
   */
  ats: AtsProvider;
  slug: string;
  /** Optional per-employer override of the profile's location filter. */
  locationFilter?: string;
}
