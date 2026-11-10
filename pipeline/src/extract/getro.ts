// Reading a venture fund's job board, which lists its portfolio's roles.
//
// Blackbird (jobs.blackbird.vc) and Airtree (jobs.airtree.vc) both publish a
// board of every open role across the companies they invest in, hosted by Getro.
// Those companies are mostly Australian startups, and most of them are nowhere
// on SEEK: the applicant pool is whoever reads a VC's job board.
//
// ## What the board is used for, and what it is not
//
// The board is a list of **links**. Each job's `url` is the posting on the
// employer's own applicant tracking system -- on 1 October 2026, 245 of the 291
// Australian roles on Blackbird's board pointed at Greenhouse, Ashby,
// SmartRecruiters or Lever, all four of which `ats.ts` has an adapter for.
// SmartRecruiters is refused since 21 October 2026: its API host's robots.txt
// disallows every agent but LinkedIn's (`api-robots.ts`), so a link to it is
// reported by name in the run's board failures and its roles are not written.
//
// The board's own copy of the description is **never** used as an ad body. It is
// the fund's copy of the employer's text, refreshed on the fund's schedule, and
// CLAUDE.md is explicit that a RawAd is never written from a mention. The body
// always comes from the employer's own ATS, for the posting whose id appears in
// the link. A link whose posting the ATS no longer lists is dropped, not written
// from what the board remembers.
//
// ## Which pages are read, and why only those
//
// Getro serves a search API at api.getro.com, and its robots.txt is
// `Disallow: /` for every agent -- the same category as LinkedIn's guest
// endpoint, which this repository excluded for the same reason. So it is not
// used. The board sites themselves say `Allow: /` with `Crawl-delay: 1` and
// publish a sitemap listing every job page, and each job page server-renders the
// job's record (link, locations, status) into `__NEXT_DATA__`. That is what is
// read: the sitemap once, then one page per role whose title is in scope.
//
// Everything here is a pure function of bytes the board served, so it is tested
// without a network.

/** What a board's robots.txt says to every agent. */
export interface RobotsRules {
  /** Seconds between requests, or null when the file names none. */
  crawlDelaySeconds: number | null;
  /** `Disallow:` paths under `User-agent: *`, verbatim. */
  disallow: string[];
}

/**
 * Read the `User-agent: *` group of a robots.txt.
 *
 * Only the wildcard group matters: nothing here sends a named agent. A group
 * listing several agents including `*` counts.
 */
export function parseRobots(text: string): RobotsRules {
  const rules: RobotsRules = { crawlDelaySeconds: null, disallow: [] };
  let inWildcard = false;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (line === "") continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      // Consecutive User-agent lines form one group; a new one after a rule
      // starts a new group.
      if (!lastWasAgent) inWildcard = false;
      if (value === "*") inWildcard = true;
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!inWildcard) continue;
    if (field === "disallow" && value !== "") rules.disallow.push(value);
    if (field === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) rules.crawlDelaySeconds = seconds;
    }
  }
  return rules;
}

/**
 * Whether a path is disallowed, by prefix or by a `*` wildcard.
 *
 * Conservative in one direction only: an `Allow:` line is not consulted, so a
 * path both disallowed and re-allowed reads as disallowed. Refusing a page the
 * operator of the site would have permitted costs a role; reading one they
 * asked not to be read costs more.
 */
export function isDisallowed(path: string, rules: RobotsRules): boolean {
  return rules.disallow.some((rule) => {
    if (rule === "/") return true;
    const escaped = rule
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\\\$$/, "$");
    return new RegExp(`^${escaped}`).test(path);
  });
}

/** One job page listed in a board's sitemap. */
export interface SitemapJob {
  /** The board's page for this role. */
  pageUrl: string;
  /** Getro's numeric job id, the leading digits of the last path segment. */
  boardJobId: string;
  /** The company's slug on the board, e.g. "canva". */
  companySlug: string;
  /**
   * The title as the board slugged it, hyphens turned back into spaces.
   *
   * Lossy -- "C++" and "Full-Stack" lose their punctuation -- and used for one
   * thing only: deciding which pages are worth one request each. The title that
   * reaches a RawAd is the ATS's own.
   */
  titleWords: string;
}

const JOB_PATH = /^\/companies\/([^/]+)\/jobs\/(\d+)-([^/?#]*)$/;

/** Every job page in a Getro board's sitemap, on the given host only. */
export function jobsFromSitemap(xml: string, host: string): SitemapJob[] {
  const out: SitemapJob[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    let parsed: URL;
    try {
      parsed = new URL(match[1]);
    } catch {
      continue;
    }
    if (parsed.hostname.toLowerCase() !== host.toLowerCase()) continue;
    const path = JOB_PATH.exec(parsed.pathname);
    if (path === null) continue;
    const boardJobId = path[2];
    if (seen.has(boardJobId)) continue;
    seen.add(boardJobId);
    out.push({
      pageUrl: parsed.toString(),
      boardJobId,
      companySlug: path[1],
      titleWords: decodeURIComponent(path[3]).replace(/-+/g, " ").trim(),
    });
  }
  return out;
}

/** The part of a board's job record this step uses. */
export interface BoardJob {
  id: string;
  title: string;
  /** The link the board publishes: the employer's ATS posting, or anything else. */
  url: string;
  /** Place names as the board stated them. Empty when it stated none. */
  locations: string[];
  /** `active` when the board still lists it. */
  status: string;
  /** The company's name as the board shows it. */
  company: string;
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
 * The job record a Getro job page renders into `__NEXT_DATA__`, or null.
 *
 * Null covers every way the page might not be what was expected -- no data
 * block, unparsable JSON, a record with no link. The caller counts those by
 * name rather than treating them as "no role here".
 */
export function boardJobFromHtml(html: string): BoardJob | null {
  const block = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (block === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(block[1]);
  } catch {
    return null;
  }
  const props = isRecord(data) && isRecord(data.props) ? data.props.pageProps : undefined;
  const state = isRecord(props) ? props.initialState : undefined;
  const jobs = isRecord(state) ? state.jobs : undefined;
  const job = isRecord(jobs) ? jobs.currentJob : undefined;
  if (!isRecord(job)) return null;

  const url = str(job.url);
  const title = str(job.title);
  if (url === "" || title === "") return null;

  const locations: string[] = [];
  if (Array.isArray(job.locations)) {
    for (const entry of job.locations) {
      // Seen as objects with `name` on job pages and as bare strings on list
      // responses; both are accepted so a page change does not read as "nowhere".
      const name = isRecord(entry) ? str(entry.name) : str(entry);
      if (name !== "") locations.push(name);
    }
  }

  return {
    id: str(job.id),
    title,
    url,
    locations,
    status: str(job.status),
    company: isRecord(job.organization) ? str(job.organization.name) : "",
  };
}

/**
 * The posting identifier inside an ATS link, or null.
 *
 * Greenhouse and SmartRecruiters use a long number, Lever and Ashby a UUID. The
 * last such token in the path wins, because the path is where each vendor puts
 * it; a Greenhouse link on a custom domain carries it as `gh_jid` in the query
 * instead, so that is read too.
 */
export function postingToken(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const ghJid = parsed.searchParams.get("gh_jid");
  if (ghJid !== null && /^\d{5,}$/.test(ghJid)) return ghJid;
  const tokens = parsed.pathname
    .split("/")
    .filter((s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /^\d{6,}$/.test(s));
  return tokens.length === 0 ? null : tokens[tokens.length - 1].toLowerCase();
}

/**
 * Find the posting a board link points at, among what the ATS lists.
 *
 * Matched on the posting identifier, never on the title: two roles with one
 * title on one board are common ("Software Engineer" twice, for two teams), and
 * a title match would attach one ad's body to the other's link.
 */
export function findPosting<T extends { url: string }>(postings: T[], boardLink: string): T | null {
  const token = postingToken(boardLink);
  if (token === null) return null;
  const hits = postings.filter((p) => {
    const own = postingToken(p.url);
    return own !== null ? own === token : p.url.toLowerCase().includes(token);
  });
  // Two postings answering to one id is a board this does not understand, and
  // picking one would be a guess.
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The board's own listing, filtered to one place, as a URL.
 *
 * The listing page server-renders its first twenty results and honours the
 * `filter` parameter while doing so -- measured on 1 October 2026, Australia on
 * Blackbird's board gave 291 against 1079 unfiltered. It does not render a
 * second page (`page=2` returns the same twenty), so this is a feed of the
 * newest roles in a place, not a way to read the whole board.
 */
export function listingUrl(host: string, place: string): string {
  const filter = Buffer.from(JSON.stringify({ searchable_locations: [place] })).toString("base64");
  return `https://${host}/jobs?filter=${encodeURIComponent(filter)}`;
}

/** The job records a listing page server-renders. Empty when it rendered none. */
export function boardJobsFromListingHtml(html: string): BoardJob[] {
  const block = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (block === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(block[1]);
  } catch {
    return [];
  }
  const props = isRecord(data) && isRecord(data.props) ? data.props.pageProps : undefined;
  const state = isRecord(props) ? props.initialState : undefined;
  const jobs = isRecord(state) ? state.jobs : undefined;
  const found = isRecord(jobs) && Array.isArray(jobs.found) ? jobs.found : [];
  const out: BoardJob[] = [];
  for (const job of found) {
    if (!isRecord(job)) continue;
    const url = str(job.url);
    const title = str(job.title);
    const id = str(job.id);
    if (url === "" || title === "" || id === "") continue;
    const locations = Array.isArray(job.locations)
      ? job.locations.map((l) => (isRecord(l) ? str(l.name) : str(l))).filter((l) => l !== "")
      : [];
    out.push({
      id,
      title,
      url,
      locations,
      // A listing shows only what the board still lists.
      status: "active",
      company: isRecord(job.organization) ? str(job.organization.name) : "",
    });
  }
  return out;
}
