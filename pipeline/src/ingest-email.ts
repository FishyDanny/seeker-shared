// Pipeline step 1c — ingest job ads out of recommendation emails into the same
// sync/<profile>/raw/ directory the board scrapers write.
//
// SEEK and Jora both mail a daily digest of roles chosen for the operator. Those
// recommendations are not reachable from the public search pages step 1a and 1b
// walk: they are personalised, they surface roles filed under classifications
// the search config does not sweep, and they arrive whether or not a scrape ran.
// Reading them is the only way those roles enter the pipeline.
//
// The digests carry canonical job links directly, so no tracking redirect has to
// be resolved. SEEK writes https://au.seek.com/job/<numeric id>, Jora writes
// https://au.jora.com/job/<slug>. Both are normalised before hashing so the same
// role mailed on three consecutive days produces one id, not three.
//
// Mail is read through the Himalaya CLI rather than an IMAP client in this
// process. Himalaya already owns the account configuration and the app password
// lives outside the repository; shelling out keeps both out of the pipeline.
//
// Run:  npm run ingest-email -- --profile danny --since 2026-07-06
//
// `--url` names a canonical ad link on the command line instead of finding one
// in the mail, for the case where the operator saved a role on the board itself
// and it never appeared in a digest. The board scrapers cannot fetch a single ad
// — they walk a search — so without this the only way to bring one in is to read
// the page by hand, which is exactly what docs/vision-free-scraping.md forbids.
// Nothing else differs: the URL goes through the same canonicalisation, the same
// `fetchAd`, the same id, and the same duplicate checks, so an ad ingested this
// way is indistinguishable from the same ad mailed in a digest. Repeatable.
//
// Run:  npm run ingest-email -- --profile danny --url https://au.seek.com/job/93792802
//
// Same restraint as the board scrapers: low volume, generous delays, personal
// use. Ads whose body cannot be read (expired listings redirect to a stub page)
// are skipped and reported, never written half-formed.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { loadProfile, resolveSlug, stripProfileArgs } from "./profile.js";
import type { AdSource, RawAd } from "./types.js";

const execFileAsync = promisify(execFile);

const DELAY_MS = Number(process.env.SCRAPE_DELAY_MS ?? "2500");
const NAV_TIMEOUT_MS = 30_000;

/** Himalaya binary. Overridable because it is not installed by this repo. */
const HIMALAYA =
  process.env.HIMALAYA_BIN ?? join(homedir(), ".local", "bin", "himalaya.exe");

/** Himalaya account name holding the job-search mailbox. */
const MAIL_ACCOUNT = process.env.HIMALAYA_ACCOUNT ?? "work";

/** Mail larger than this is almost certainly not a digest; guards runaway reads. */
const MAX_MESSAGE_BYTES = 4_000_000;

/**
 * One kind of recommendation digest.
 *
 * `from` is matched against the sender by Himalaya's search DSL, which does
 * case-insensitive substring matching, so a single token is enough and is more
 * robust than the full display name.
 */
interface DigestSource {
  source: AdSource;
  from: string;
  /** Matches canonical ad links in the decoded message. */
  linkPattern: RegExp;
  /** Turns one match into the canonical URL used for hashing and fetching. */
  canonicalise: (match: RegExpMatchArray) => string;
}

const DIGESTS: DigestSource[] = [
  {
    source: "seek",
    from: "seek",
    // SEEK mails the au.seek.com host; the pipeline stores the www.seek.com.au
    // form so an email-sourced ad and a scraper-sourced one share a host.
    linkPattern: /https?:\/\/(?:au\.seek\.com|www\.seek\.com\.au)\/job\/(\d+)/gi,
    canonicalise: (match) => `https://www.seek.com.au/job/${match[1]}`,
  },
  {
    source: "jora",
    from: "jora",
    linkPattern: /https?:\/\/au\.jora\.com\/job\/([A-Za-z0-9._-]+)/gi,
    canonicalise: (match) => `https://au.jora.com/job/${match[1]}`,
  },
];

/** A candidate ad discovered in the mail, before its page has been read. */
interface Candidate {
  url: string;
  source: AdSource;
}

/** What the ad page itself said, once fetched. */
interface AdFields {
  job_title: string;
  company: string;
  location: string;
  salary_range: string;
  body: string;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function hash8(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

function buildId(company: string, title: string, url: string): string {
  return `${slug(company)}-${slug(title)}-${hash8(url)}`;
}

/**
 * Undo quoted-printable transfer encoding.
 *
 * Digest mail is quoted-printable, which wraps long lines with a trailing `=`
 * and escapes bytes as `=XX`. A URL that straddles a wrap is split across two
 * lines, so matching links without decoding first silently finds only the ones
 * that happened to fit.
 */
function decodeQuotedPrintable(text: string): string {
  return text
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_whole, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
}

async function himalaya(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    HIMALAYA,
    ["-a", MAIL_ACCOUNT, ...args],
    { maxBuffer: MAX_MESSAGE_BYTES, windowsHide: true },
  );
  return stdout;
}

/**
 * Message ids for one digest sender since a date.
 *
 * Himalaya renders a box-drawn table; the id is the first column of every data
 * row. Parsing the table rather than asking for JSON keeps this working across
 * the backends Himalaya supports, all of which render the same table.
 */
async function findDigestIds(from: string, since: string): Promise<string[]> {
  const stdout = await himalaya([
    "envelope",
    "search",
    "-s",
    "200",
    `from ${from} and after ${since}`,
  ]);

  const ids: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^│\s*(\d+)\s*┆/);
    if (match !== null) ids.push(match[1]);
  }
  return ids;
}

async function readMessage(id: string): Promise<string> {
  try {
    return await himalaya(["message", "read", id, "--raw"]);
  } catch (err: unknown) {
    console.warn(`  could not read message ${id}: ${String(err).slice(0, 120)}`);
    return "";
  }
}

function extractCandidates(decoded: string, digest: DigestSource): string[] {
  const urls = new Set<string>();
  for (const match of decoded.matchAll(digest.linkPattern)) {
    urls.add(digest.canonicalise(match));
  }
  return [...urls];
}

/** Read a field from the ad page, trying each selector in turn. */
async function fieldText(page: Page, selectors: string[]): Promise<string> {
  for (const selector of selectors) {
    const target: Locator = page.locator(selector).first();
    if ((await target.count()) === 0) continue;
    const value = await target.textContent();
    const trimmed = value?.trim() ?? "";
    if (trimmed !== "") return trimmed;
  }
  return "";
}

const SEEK_SELECTORS = {
  title: ["[data-automation='job-detail-title']", "h1"],
  company: ["[data-automation='advertiser-name']", "[data-automation='jobCompany']"],
  location: ["[data-automation='job-detail-location']"],
  salary: ["[data-automation='job-detail-salary']"],
  body: ["[data-automation='jobAdDetails']"],
};

// Jora's ad page uses bare class names with no automation attributes. `.company`
// is the one that actually carries the employer: the plural-looking `.company-name`
// and `.job-company` used by the search-card scraper do not exist on the ad page,
// so leaving them first silently produced "Unknown" for every Jora ad.
const JORA_SELECTORS = {
  title: ["h1.job-title", "h1", "[data-testid='job-title']"],
  company: [".company", ".company-name", ".job-company", "[data-testid='company-name']"],
  location: [".location", ".job-location", "[data-testid='location']"],
  salary: [".salary", ".job-salary", "[data-testid='salary']"],
  body: ["#job-description-container", ".job-description", "[data-testid='job-description']"],
};

/**
 * Fetch one ad page and read its fields.
 *
 * Unlike the board scrapers, there is no search-results card to take the title
 * and company from — a digest gives only the link — so every field comes off the
 * ad page itself. An empty body means the listing is gone (expired ads redirect
 * to a stub), and the caller drops it rather than writing a shell of a record.
 */
async function fetchAd(page: Page, candidate: Candidate): Promise<AdFields | null> {
  const selectors = candidate.source === "seek" ? SEEK_SELECTORS : JORA_SELECTORS;

  try {
    await page.goto(candidate.url, {
      waitUntil: "domcontentloaded",
      timeout: NAV_TIMEOUT_MS,
    });
  } catch {
    return null;
  }

  const bodyRaw = await fieldText(page, selectors.body);
  if (bodyRaw === "") return null;

  const title = await fieldText(page, selectors.title);
  if (title === "") return null;

  return {
    job_title: title,
    company: await fieldText(page, selectors.company),
    location: await fieldText(page, selectors.location),
    salary_range: await fieldText(page, selectors.salary),
    body: bodyRaw.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
  };
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(rawDir);
    return new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set<string>();
  }
}

/**
 * URLs already held in raw/.
 *
 * An id cannot be computed until the ad page has been read, because the company
 * and title come off that page rather than off a search card. Checking the id
 * alone therefore skips the write but not the page load, so re-running over the
 * same digests would refetch every ad. The URL is known before any network call,
 * which makes a second run cost only the ads it has not seen.
 */
async function existingUrls(rawDir: string): Promise<Set<string>> {
  const urls = new Set<string>();
  let files: string[];
  try {
    files = await readdir(rawDir);
  } catch {
    return urls;
  }

  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const parsed: unknown = JSON.parse(await readFile(join(rawDir, file), "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as RawAd).url === "string"
      ) {
        urls.add((parsed as RawAd).url);
      }
    } catch {
      // A raw file that will not parse is the scrapers' problem, not this step's.
      continue;
    }
  }
  return urls;
}

/** Collect every `--url <link>` / `--url=<link>` given on the command line. */
function resolveUrls(argv: string[]): string[] {
  const urls: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--url" && i + 1 < argv.length) urls.push(argv[i + 1]);
    else if (argv[i].startsWith("--url=")) urls.push(argv[i].slice("--url=".length));
  }
  return urls;
}

/**
 * Turn one operator-supplied link into a candidate.
 *
 * Matched against the same `linkPattern` a digest is matched against, which is
 * what makes a `--url` ad and a mailed ad share an id: both are canonicalised
 * before hashing, so `au.seek.com/job/123?ref=saved` and the digest's
 * `au.seek.com/job/123` collapse to one record rather than two. A link no
 * pattern recognises returns null and is reported, because the alternative is
 * guessing which board it belongs to and recording the wrong `source`.
 */
function candidateFromUrl(url: string): Candidate | null {
  for (const digest of DIGESTS) {
    for (const match of url.matchAll(digest.linkPattern)) {
      return { url: digest.canonicalise(match), source: digest.source };
    }
  }
  return null;
}

/** Resolve `--since <yyyy-mm-dd>`, defaulting to 30 days back. */
function resolveSince(argv: string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--since" && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith("--since=")) return argv[i].slice("--since=".length);
  }
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  return cutoff.toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());
  const argv = stripProfileArgs();
  const since = resolveSince(argv);
  const explicitUrls = resolveUrls(argv);

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const seenUrls = await existingUrls(profile.rawDir);

  // Collect across every digest first so a role mailed by both boards is fetched
  // once. The first sender to mention it decides which source it is recorded as.
  const candidates = new Map<string, Candidate>();

  // `--url` replaces the mail step rather than adding to it. Reading the mailbox
  // as well would turn "bring in this one role" into a full digest sweep, which
  // is a different job with a different runtime and needs Himalaya configured.
  if (explicitUrls.length > 0) {
    for (const given of explicitUrls) {
      const candidate = candidateFromUrl(given);
      if (candidate === null) {
        console.warn(`  not a recognised SEEK or Jora ad link, skipped: ${given}`);
        continue;
      }
      if (seenUrls.has(candidate.url)) {
        console.log(`  already in raw/, skipped: ${candidate.url}`);
        continue;
      }
      candidates.set(candidate.url, candidate);
    }
    console.log(
      `ingest-email [${profile.slug}] --url: ` +
        `${explicitUrls.length} link(s) given, ${candidates.size} to fetch`,
    );
  }

  for (const digest of explicitUrls.length > 0 ? [] : DIGESTS) {
    const ids = await findDigestIds(digest.from, since);
    let found = 0;
    for (const id of ids) {
      const raw = await readMessage(id);
      if (raw === "") continue;
      for (const url of extractCandidates(decodeQuotedPrintable(raw), digest)) {
        if (candidates.has(url) || seenUrls.has(url)) continue;
        candidates.set(url, { url, source: digest.source });
        found += 1;
      }
    }
    console.log(
      `ingest-email [${profile.slug}] ${digest.source}: ` +
        `${ids.length} digest(s) since ${since}, ${found} new link(s)`,
    );
  }

  let browser: Browser | null = null;
  let written = 0;
  let skippedKnown = 0;
  let skippedGone = 0;

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      locale: "en-AU",
    });
    const page = await context.newPage();

    for (const candidate of candidates.values()) {
      const fields = await fetchAd(page, candidate);
      await sleep(DELAY_MS);

      if (fields === null) {
        skippedGone += 1;
        continue;
      }

      const company = fields.company === "" ? "Unknown" : fields.company;
      const id = buildId(company, fields.job_title, candidate.url);
      if (seen.has(id)) {
        skippedKnown += 1;
        continue;
      }

      const ad: RawAd = {
        id,
        source: candidate.source,
        job_title: fields.job_title,
        company,
        location: fields.location === "" ? undefined : fields.location,
        salary_range: fields.salary_range === "" ? undefined : fields.salary_range,
        url: candidate.url,
        body: fields.body,
        body_hash: hash8(fields.body),
        scraped_at: new Date().toISOString(),
      };

      await writeFile(
        join(profile.rawDir, `${id}.json`),
        JSON.stringify(ad, null, 2),
        "utf8",
      );
      seen.add(id);
      written += 1;
      console.log(`ingested ${id}`);
    }
  } finally {
    await browser?.close();
  }

  console.log(
    `ingest-email [${profile.slug}]: ${candidates.size} link(s) seen, ` +
      `${written} new, ${skippedKnown} already known, ${skippedGone} unreadable or expired`,
  );
}

main().catch((err: unknown) => {
  console.error("ingest-email failed:", err);
  process.exit(1);
});
