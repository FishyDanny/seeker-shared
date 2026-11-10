// Read the listings a GradConnection "campus" careers portal renders into its
// own page. UNSW Connect (unswconnect.unsw.edu.au) is one; the shape is
// GradConnection's, and every listing on it says `author: "Gradconnection"`.
//
// ## Which tier this is, and why it is not the API
//
// The portal is a single-page app whose client calls `/api/campaigns/...`, and
// its robots.txt, read on 12 October 2026, says:
//
//   User-agent: *
//   Allow: /
//   Disallow: /admin/
//   Disallow: /api/
//
// So the API is not read, for the reason Ashby's and Getro's are not. What is
// left is the page itself: `/careers` is server-rendered, and the server writes
// the whole store it rendered from into the page as
// `window.__CAMPUS_STATE__ = {...}`. That is markup the operator of the site
// embeds in a page robots.txt allows -- the same standing as JSON-LD -- and it
// carries every listing's full body, so nothing here ever needs a detail page.
//
// The page honours `limit` and `offset` server-side (measured: `limit=100`
// returned 100 listings and `offset=100` the next 100, against a reported
// `count` of 214), so a whole filtered search is a handful of page loads.
//
// ## It is a JavaScript literal, not JSON
//
// The store contains bare `undefined` where a value was never set, which
// `JSON.parse` refuses. `extractCampusState` walks the literal, rewrites
// `undefined` outside strings to `null`, and stops at the end of the assignment.
// It never evaluates the page's script: a scraper that ran third-party
// JavaScript to read a listing would be trusting the site with this process.
//
// Everything here is a pure function of the bytes served, so it is tested
// without a network.

/** One listing, as this pipeline needs it. Every field is as the portal states it. */
export interface CampusListing {
  /** The portal's own id for the listing. */
  id: string;
  title: string;
  /** The employer's name as the portal records it. Empty when it names none. */
  company: string;
  /** The public page for the listing, under `/campaign/`. */
  pageUrl: string;
  /** The ad body, as HTML. */
  bodyHtml: string;
  /** The portal's one-paragraph summary, used only when it has no body. */
  summary: string;
  locations: string[];
  /** e.g. "Graduate Jobs", "Internships". */
  jobType: string;
  /** e.g. "graduate-jobs". */
  jobTypeSlug: string;
  /** e.g. "full-time". */
  jobTime: string;
  /** When applications close, as an ISO timestamp, or "" when it states none. */
  closesAt: string;
  /** The graduation window the listing is open to, as stated, or null. */
  graduationWindow: { start: string; end: string } | null;
  /** Work rights the listing accepts, by name. Empty means it states none. */
  workRights: string[];
  /** How the application is made: at a link, or by email. */
  applyBy: "url" | "email" | "unknown";
  /** The employer's own application link, or the address to email. */
  applyTarget: string;
  /** "published" when live. Anything else is skipped rather than interpreted. */
  state: string;
}

/** What one page of results says about itself, beside its listings. */
export interface CampusPage {
  /** The total the portal reports for this search, or null when absent. */
  count: number | null;
  /** The listings on this page, in the portal's order. */
  listings: CampusListing[];
  /**
   * Ids the page listed but carried no entity for. A non-zero count here is the
   * store changing shape, and it is reported rather than treated as no listing.
   */
  missing: string[];
}

/** The parts of the portal's store this reads. Everything else is ignored. */
interface CampusStateShape {
  careers?: { headers?: { count?: unknown }; result?: unknown };
  entities?: { campaigns?: unknown; employers?: unknown };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Pull `window.__CAMPUS_STATE__` out of a page and parse it.
 *
 * Returns null when the page carries no store at all, and throws when it
 * carries one that will not parse. The two are different failures and the
 * caller reports them differently: no store means the page changed shape, a
 * broken store means this reader did.
 */
export function extractCampusState(html: string): Json | null {
  const marker = html.indexOf("window.__CAMPUS_STATE__");
  if (marker === -1) return null;
  const equals = html.indexOf("=", marker);
  if (equals === -1) return null;
  const close = html.indexOf("</script>", equals);
  const src = html.slice(equals + 1, close === -1 ? html.length : close);

  let out = "";
  let inString = false;
  let depth = 0;
  let started = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += src[i + 1] ?? "";
        i += 1;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === "{" || c === "[") {
      depth += 1;
      started = true;
    } else if (c === "}" || c === "]") {
      depth -= 1;
    }
    if (src.startsWith("undefined", i)) {
      out += "null";
      i += "undefined".length - 1;
      continue;
    }
    out += c;
    // The assignment ends where the outermost object closes.
    if (started && depth === 0) break;
  }
  return JSON.parse(out) as Json;
}

/** The listing ids on the page, in order, across however many result chunks it holds. */
function resultIds(result: unknown): string[] {
  if (!Array.isArray(result)) return [];
  const ids: string[] = [];
  for (const chunk of result) {
    if (!isRecord(chunk) || !Array.isArray(chunk.data)) continue;
    for (const id of chunk.data) if (typeof id === "string") ids.push(id);
  }
  return ids;
}

function listingFrom(raw: Record<string, unknown>, employers: Record<string, unknown>): CampusListing {
  const content = isRecord(raw.content) ? raw.content : {};
  const employerId = str(raw.customer_organization) || str(raw.customer_organization_id);
  const employer = isRecord(employers[employerId]) ? (employers[employerId] as Record<string, unknown>) : {};
  const jobType = isRecord(raw.job_type) ? raw.job_type : {};
  const interval = isRecord(raw.interval) ? raw.interval : {};
  const graduation = isRecord(raw.graduation_dates) ? raw.graduation_dates : null;
  const mode = str(raw.target_mode);

  return {
    id: str(raw.id),
    title: str(raw.title).trim(),
    company: str(employer.name).trim(),
    pageUrl: str(raw.front_end_url),
    bodyHtml: str(content.body),
    summary: str(raw.description),
    locations: Array.isArray(raw.locations)
      ? raw.locations.filter((l): l is string => typeof l === "string" && l.trim() !== "")
      : [],
    jobType: str(jobType.name),
    jobTypeSlug: str(jobType.slug),
    jobTime: str(raw.job_time),
    closesAt: str(interval.end),
    graduationWindow:
      graduation !== null && (str(graduation.start) !== "" || str(graduation.end) !== "")
        ? { start: str(graduation.start), end: str(graduation.end) }
        : null,
    workRights: Array.isArray(raw.work_rights)
      ? raw.work_rights
          .map((w) => (isRecord(w) ? str(w.name) : ""))
          .filter((name) => name !== "")
      : [],
    applyBy: mode === "url" ? "url" : mode === "email" ? "email" : "unknown",
    applyTarget: mode === "url" ? str(raw.target_url) : mode === "email" ? str(raw.target_email) : "",
    state: str(raw.state),
  };
}

/** The listings on one page of `/careers`, with the total the page reports. */
export function campusPageFrom(state: Json): CampusPage {
  const shape: CampusStateShape = isRecord(state) ? (state as CampusStateShape) : {};
  const careers = isRecord(shape.careers) ? shape.careers : {};
  const headers = isRecord(careers.headers) ? careers.headers : {};
  const entities = isRecord(shape.entities) ? shape.entities : {};
  const campaigns = isRecord(entities.campaigns) ? entities.campaigns : {};
  const employers = isRecord(entities.employers) ? entities.employers : {};

  const page: CampusPage = {
    count: typeof headers.count === "number" ? headers.count : null,
    listings: [],
    missing: [],
  };
  for (const id of resultIds(careers.result)) {
    const raw = campaigns[id];
    if (!isRecord(raw)) {
      page.missing.push(id);
      continue;
    }
    page.listings.push(listingFrom(raw, employers));
  }
  return page;
}

/**
 * Who the portal says may apply, as a labelled block appended to the ad body.
 *
 * These are structured fields on the listing rather than prose in the ad, and
 * the scorer reads only the body: an internship open to students graduating
 * next year, or a role for citizens only, reads as a strong fit from the body
 * alone, and somebody who finished their degree last year is not in that
 * window. Each line quotes the field; nothing is inferred, and a field the
 * listing leaves empty produces no line.
 *
 * Only eligibility, deliberately. The closing date, the job type and where to
 * apply go in the RawAd's own fields (`closes_at`, `employment_type`,
 * `apply_url`), and every extra word here costs the duplicate rule: dedupe
 * compares bodies by word overlap at 0.9. Measured on 12 October 2026 over the
 * 89 listings that share an employer and title with another ad, against a copy
 * of that rule without its identical-body bucket (so a floor): no block left 4
 * apart, this block 6, this block plus the apply link 9, and a fuller one (job
 * type, closing date, apply link) 16 -- each one apart is a role scored twice.
 */
export function listingFacts(listing: CampusListing): string {
  const lines: string[] = [];
  if (listing.graduationWindow !== null) {
    lines.push(
      `Open to graduates finishing between ${listing.graduationWindow.start.slice(0, 10)} ` +
        `and ${listing.graduationWindow.end.slice(0, 10)}`,
    );
  }
  if (listing.workRights.length > 0) lines.push(`Work rights accepted: ${listing.workRights.join(", ")}`);
  if (lines.length === 0) return "";
  return ["As listed on the careers portal:", ...lines].join("\n");
}

/** Whether applications have closed, by the listing's own closing date. */
export function hasClosed(listing: CampusListing, now: Date): boolean {
  if (listing.closesAt === "") return false;
  const closes = Date.parse(listing.closesAt);
  return Number.isFinite(closes) && closes < now.getTime();
}
