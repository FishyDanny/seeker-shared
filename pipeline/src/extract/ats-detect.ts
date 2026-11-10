// Work out which applicant tracking system an employer runs, from evidence.
//
// The whole employer step depends on a `(provider, slug)` pair, and the tempting
// way to get one is to guess: lowercase the company name and try it against each
// vendor. That is the same move the contact rules forbid, and it fails the same
// way. A guessed slug that 404s is indistinguishable from an employer with
// nothing open, so a wrong guess reports "no roles" forever and nobody notices.
//
// So detection here is two steps, and both must pass:
//
//   1. Find a link to a known ATS host on a page the employer publishes. The
//      slug is read out of that url — it is quoted, not constructed.
//   2. Call that board's API and confirm it answers with postings.
//
// A candidate that fails either step is reported as a failure, not downgraded
// into a suggestion. An empty result is a legitimate outcome: plenty of
// employers run a careers page this cannot read, and saying so is more useful
// than a plausible slug that was never checked.

import { RobotsRefusal } from "./api-robots.js";
import { adapterFor } from "./ats.js";
import { fetchText, HttpError, REQUEST_DELAY_MS, sleep } from "./http.js";
import { ATS_PROVIDERS, UNGUESSABLE_ATS, type AtsProvider } from "./types.js";

/** One ATS link found on an employer's site, before it has been verified. */
export interface AtsCandidate {
  provider: AtsProvider;
  slug: string;
  /** The page the link was found on. Recorded so a wrong hit is traceable. */
  foundOn: string;
  /** The matched url, verbatim. */
  quote: string;
}

/** A board that answered, and what it said about itself. */
export interface AtsFinding extends AtsCandidate {
  postings: number;
  /** The employer name the board itself reports, where the vendor supplies one. */
  boardName: string;
}

export interface DetectionResult {
  domain: string;
  /**
   * Boards linked from the employer's own site whose API answered with roles.
   *
   * The strong result. The slug was read out of a url the employer published,
   * so it is quoted rather than constructed, and the board then confirmed it.
   */
  verified: AtsFinding[];
  /**
   * Boards found by trying the company's name as a slug, which then answered.
   *
   * Weaker, and kept separate for the reason the contact rules keep `pattern`
   * apart from `ad`: the board answering proves a board of that name exists, not
   * that it belongs to this employer. Two companies share a name often enough
   * that this has to be eyeballed — which is why `boardName` is reported, and
   * why these are printed under a heading that asks the operator to confirm.
   * Nothing promotes one of these into `verified`.
   */
  unconfirmed: AtsFinding[];
  /** Candidates that were tried and did not answer usefully. */
  rejected: Array<AtsCandidate & { reason: string }>;
  /** Every page that was actually fetched, so an empty result is readable. */
  pagesRead: string[];
  /** Pages that could not be fetched, with why. */
  pagesFailed: Array<{ url: string; reason: string }>;
}

/**
 * Where each vendor's public boards live, and where the slug sits in the path.
 *
 * Several hosts per vendor because they migrate: Greenhouse serves the same
 * board from `boards.` and the newer `job-boards.`, and an employer's careers
 * page frequently still links the old one.
 */
const HOST_PATTERNS: Array<{
  provider: AtsProvider;
  pattern: RegExp;
  /**
   * Build the slug from the match, where the first capture is not the whole of
   * it. Only Workday needs this: its board is a host *and* a site name, so the
   * slug is assembled from two captures rather than read from one.
   */
  compose?: (match: RegExpExecArray) => string;
}> = [
  {
    provider: "greenhouse",
    pattern: /https?:\/\/(?:boards|job-boards)\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/gi,
  },
  {
    provider: "greenhouse",
    pattern: /https?:\/\/boards-api\.greenhouse\.io\/v1\/boards\/([a-z0-9_-]+)/gi,
  },
  { provider: "lever", pattern: /https?:\/\/jobs\.(?:eu\.)?lever\.co\/([a-z0-9_-]+)/gi },
  { provider: "lever", pattern: /https?:\/\/api\.lever\.co\/v0\/postings\/([a-z0-9_-]+)/gi },
  { provider: "ashby", pattern: /https?:\/\/jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/gi },
  {
    provider: "ashby",
    pattern: /https?:\/\/api\.ashbyhq\.com\/posting-api\/job-board\/([a-z0-9_.-]+)/gi,
  },
  {
    provider: "smartrecruiters",
    pattern: /https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/gi,
  },
  {
    provider: "smartrecruiters",
    pattern: /https?:\/\/api\.smartrecruiters\.com\/v1\/companies\/([a-zA-Z0-9_-]+)/gi,
  },
  {
    // Workday serves each customer from a numbered shard — cba.wd3, other
    // tenants on wd1, wd5, wd103 — and puts an optional locale segment before
    // the site name. Both captures are needed: the host identifies the tenant,
    // the site identifies which of their boards this is (an employer commonly
    // runs a separate one for internal transfers).
    provider: "workday",
    pattern:
      /https?:\/\/([a-z0-9-]+\.wd\d+\.myworkdayjobs\.com)\/(?:[a-zA-Z]{2}-[a-zA-Z]{2}\/)?([A-Za-z0-9_-]+)/g,
    compose: (match) => `${match[1]}/${match[2]}`,
  },
];

/**
 * Path segments worth trying on an employer's own domain.
 *
 * Ordered by how often they are the real careers page. Kept short deliberately:
 * this walks somebody's website, and the restraint the board scrapers hold
 * themselves to applies at least as strongly to a small employer's server.
 */
const CAREERS_PATHS = ["/careers", "/jobs", "/careers/", "/about/careers", "/company/careers", "/"];

/** Slugs that are a vendor's own marketing pages rather than an employer board. */
const NOT_A_BOARD = new Set([
  "embed",
  "job_board",
  "www",
  "about",
  "pricing",
  "customers",
  "blog",
  "login",
  "signup",
  "static",
  "assets",
  // Workday's own API prefix, which appears in a page that calls the board
  // directly and is a path segment rather than a site name.
  "wday",
]);

/** The part of a slug that names the board, for the not-a-board check. */
function boardName(slug: string): string {
  const parts = slug.split("/");
  return (parts[parts.length - 1] ?? slug).toLowerCase();
}

/**
 * Every ATS board link in some text, quoted as printed. Exported for
 * `ats-links.ts`, which reads the same links out of ads already on disk.
 */
export function findCandidates(html: string, foundOn: string): AtsCandidate[] {
  const seen = new Set<string>();
  const candidates: AtsCandidate[] = [];

  for (const { provider, pattern, compose } of HOST_PATTERNS) {
    // A fresh regex per pass: these carry the g flag and lastIndex is stateful.
    const scan = new RegExp(pattern.source, pattern.flags);
    let match = scan.exec(html);
    while (match !== null) {
      const slug = compose === undefined ? match[1] : compose(match);
      if (slug !== undefined && slug !== "") {
        const key = `${provider}:${slug.toLowerCase()}`;
        if (!NOT_A_BOARD.has(boardName(slug)) && !seen.has(key)) {
          seen.add(key);
          candidates.push({ provider, slug, foundOn, quote: match[0] });
        }
      }
      match = scan.exec(html);
    }
  }

  return candidates;
}

function reasonOf(err: unknown): string {
  if (err instanceof HttpError) return `HTTP ${err.status}`;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Slugs worth trying against every vendor when the employer's site links none.
 *
 * Derived from the domain only — "canva.com" gives "canva" — because that is
 * what an ATS slug nearly always is. This is a guess and is treated as one: a
 * hit lands in `unconfirmed`, never in `verified`, however many roles it returns.
 */
function slugGuesses(host: string): string[] {
  const bare = host.replace(/^www\./, "").split(".")[0] ?? "";
  if (bare === "" || bare.length < 3) return [];
  const guesses = new Set<string>([bare, bare.replace(/-/g, "")]);
  return [...guesses].filter((g) => g.length >= 3);
}

/** Ask one board whether it exists, and what it calls itself. */
async function probeBoard(
  provider: AtsProvider,
  slug: string,
): Promise<{ postings: number; boardName: string } | null> {
  const postings = await adapterFor(provider).list(slug);
  if (postings.length === 0) return null;
  // Greenhouse and SmartRecruiters return the employer's real name; Lever and
  // Ashby publish none at board level, so their adapters fall back to the slug.
  // Reporting whichever is available is what lets the operator spot a namesake.
  return { postings: postings.length, boardName: postings[0].company };
}

/**
 * Look for an ATS board belonging to one domain.
 *
 * `domain` is a bare hostname, e.g. "canva.com". Both the apex and `www` are
 * tried because a redirect between them is the single most common reason a
 * careers page appears unreachable.
 */
export async function detectAts(domain: string): Promise<DetectionResult> {
  const host = domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim().toLowerCase();
  const result: DetectionResult = {
    domain: host,
    verified: [],
    unconfirmed: [],
    rejected: [],
    pagesRead: [],
    pagesFailed: [],
  };
  if (host === "") return result;

  const candidates = new Map<string, AtsCandidate>();

  for (const path of CAREERS_PATHS) {
    const url = `https://${host}${path}`;
    try {
      const html = await fetchText(url);
      result.pagesRead.push(url);
      for (const candidate of findCandidates(html, url)) {
        const key = `${candidate.provider}:${candidate.slug.toLowerCase()}`;
        if (!candidates.has(key)) candidates.set(key, candidate);
      }
    } catch (err: unknown) {
      result.pagesFailed.push({ url, reason: reasonOf(err) });
    }
    await sleep(REQUEST_DELAY_MS);
    // Stop as soon as something is found rather than reading every path. One
    // verified board is the answer; the remaining paths are only there because
    // employers disagree about where a careers page lives.
    if (candidates.size > 0) break;
  }

  for (const candidate of candidates.values()) {
    try {
      const board = await probeBoard(candidate.provider, candidate.slug);
      if (board === null) {
        result.rejected.push({ ...candidate, reason: "board answered but listed no roles" });
      } else {
        result.verified.push({ ...candidate, ...board });
      }
    } catch (err: unknown) {
      result.rejected.push({ ...candidate, reason: reasonOf(err) });
    }
    await sleep(REQUEST_DELAY_MS);
  }

  // Only when the employer's own pages linked nothing. A site that names its
  // board has already answered the question, and guessing on top of a real
  // answer could only add a namesake to the list.
  if (result.verified.length > 0) return result;

  for (const guess of slugGuesses(host)) {
    // Workday sits out this loop by construction rather than by luck: its slug
    // needs a shard number and a site name that no domain implies, so every
    // guess would be a 404. See UNGUESSABLE_ATS.
    for (const provider of ATS_PROVIDERS.filter((p) => !UNGUESSABLE_ATS.includes(p))) {
      const candidate: AtsCandidate = {
        provider,
        slug: guess,
        foundOn: `constructed from ${host}`,
        quote: `${provider}/${guess}`,
      };
      try {
        const board = await probeBoard(provider, guess);
        if (board !== null) result.unconfirmed.push({ ...candidate, ...board });
      } catch (err: unknown) {
        // A 404 here is the expected answer for most vendors and is not worth
        // reporting: every domain is probed against every provider, so listing
        // the misses would bury the hit under three lines of noise per guess.
        // A robots.txt refusal is different: it says a board may exist that
        // this pipeline will not read, so it is said once per vendor.
        if (err instanceof RobotsRefusal && !result.rejected.some((r) => r.provider === provider)) {
          result.rejected.push({ ...candidate, reason: err.message });
        }
      }
      await sleep(REQUEST_DELAY_MS);
    }
  }

  return result;
}
