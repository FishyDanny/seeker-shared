// The RawAd for a posting read from an employer's own ATS board.
//
// Two steps reach those boards: 1d, from employers.json, and 1g, from a fund's
// portfolio board. They must file one posting under one id whichever of them
// found it -- two ids means the role is scored twice, on somebody's key, and
// shown twice. That is the argument `identity.ts` makes for `buildAdId`, and it
// holds one level up for the whole record, so there is one function here rather
// than a copy in each step.

import { buildAdId, canonicaliseUrl, hash8 } from "./identity.js";
import type { ExtractedPosting } from "./types.js";
import type { RawAd } from "../types.js";

/**
 * Build the RawAd for one ATS posting.
 *
 * `company` is the caller's name for the employer -- the operator's, from
 * employers.json, wherever that board is configured -- because it is hashed into
 * the id.
 */
export function employerRawAd(posting: ExtractedPosting, company: string): RawAd {
  return {
    id: buildAdId(company, posting.title, posting.url),
    source: "employer",
    job_title: posting.title,
    company,
    location: posting.location,
    salary_range: posting.salary_range,
    url: canonicaliseUrl(posting.url),
    body: posting.body,
    body_hash: hash8(posting.body),
    scraped_at: new Date().toISOString(),
    closes_at: posting.closes_at,
    employment_type: posting.employment_type,
    // An ATS board is the employer's own application form by definition — the
    // posting came from the system that receives the application. This is the
    // one source where "on-platform" is a structural fact rather than a guess.
    apply_mode: "on-platform",
  };
}
