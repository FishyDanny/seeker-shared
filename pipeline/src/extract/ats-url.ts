// Which applicant tracking system published this advertisement, read off its URL.
//
// Every other part of this repository learns an ATS slug from the operator:
// `employers.json` is authored input, and `--discover` prints an entry to paste
// rather than writing one, because a slug constructed from a company name is a
// guess even when a board answers to it.
//
// This is a different question and the rule does not apply to it. The URL here
// came out of a board Seeker already read, using a slug the operator already
// confirmed, so the host and path are a **record of where the ad was found**
// rather than a guess about where it might be. Nothing here reaches a new
// employer or promotes anything: it turns a URL Seeker wrote back into the board
// it was written from, so that board can be asked whether the role is still
// listed.
//
// Since 1 October 2026 it has a second caller, and the sentence above is not
// true of it. `vc-boards.ts` hands it links a venture fund's portfolio board
// published, which no operator confirmed. What makes that safe is not this
// function but what the caller does next: it asks the board for the one posting
// whose id is in the link, takes the ad from the employer's own answer, and
// never records the slug anywhere as a standing employer. The link is evidence
// about one posting, checked against the ATS, and nothing more.
//
// It deliberately returns nothing rather than something plausible. A URL shape
// that is not recognised yields null and the caller falls back to reading the
// page, which is the behaviour that existed before this file.

import type { AtsProvider } from "./types.js";

export interface AtsLocation {
  provider: AtsProvider;
  /** The slug `adapterFor(provider).list()` takes. */
  slug: string;
}

/**
 * Recognise a board from an advertisement's URL.
 *
 * The patterns are written from URLs actually present in the raw directories,
 * not from each vendor's documentation, because what matters is the shape Seeker
 * stored rather than the shape the vendor prefers.
 */
export function atsFromUrl(url: string): AtsLocation | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter((s) => s !== "");

  // Workday: the slug is host plus the tenant's site name, which is the first
  // path segment. Recorded in the adapter as "host/site".
  if (host.endsWith(".myworkdayjobs.com") || host.endsWith(".myworkdaysite.com")) {
    const site = segments[0];
    if (site === undefined) return null;
    return { provider: "workday", slug: `${host}/${site}` };
  }

  // Ashby: jobs.ashbyhq.com/<org>/<job-id>
  if (host === "jobs.ashbyhq.com") {
    const org = segments[0];
    if (org === undefined) return null;
    return { provider: "ashby", slug: org };
  }

  // Greenhouse, in both the hosted and the embedded shapes.
  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
    const org = segments[0];
    if (org === undefined) return null;
    return { provider: "greenhouse", slug: org };
  }

  // Lever: jobs.lever.co/<org>/<job-id>
  if (host === "jobs.lever.co") {
    const org = segments[0];
    if (org === undefined) return null;
    return { provider: "lever", slug: org };
  }

  // SmartRecruiters: careers.smartrecruiters.com/<Org>/<posting>
  if (host === "careers.smartrecruiters.com" || host === "jobs.smartrecruiters.com") {
    const org = segments[0];
    if (org === undefined) return null;
    return { provider: "smartrecruiters", slug: org };
  }

  return null;
}

/**
 * Compare two job titles for "is this the same posting".
 *
 * Deliberately loose — case, punctuation and spacing are all normalised away —
 * because the two strings come from the same board at different times and the
 * failure that matters is a false *miss*, which reads as a role having closed.
 * A false match reads as a role still being open, which costs a wasted look.
 */
export function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
