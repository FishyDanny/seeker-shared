// Pipeline step 9e: what Glassdoor's job alerts say about employers.
//
// From pipeline/ (on the Pi, inside the pipeline container, as pi-daily.sh runs it):
//
//   npx --no-install tsx src/employer-ratings.ts --profile danny                     (the last few days)
//   npx --no-install tsx src/employer-ratings.ts --profile danny --since 2026-04-20  (a backfill)
//   npx --no-install tsx src/employer-ratings.ts --profile danny --dry-run
//
// Glassdoor's alert emails print each employer's star rating beside its name
// ("RecordPoint 4.1 ★") and each listing's pay with whose figure it is
// ("A$78K - A$100K (Glassdoor est.)"). This step reads those emails, already
// sent to the person, and records both, so a role's page can show them.
//
// It reverses part of a decision the README recorded when JobAutoApp's
// features were reviewed: Glassdoor ratings were left out because scraping
// Glassdoor is against its terms, and because a rating is "a claim about a
// third party that Seeker would be republishing without being able to stand
// behind it". Reading mail addressed to the person answers the first reason; it
// is the act step 1e already relies on, and nothing here fetches a Glassdoor
// page. The second reason still stands and is met by how the figure is used:
//
//   - It is shown, never used. The only reader is the role page, through
//     server/src/employer-ratings.ts. No scorer, writer, letter, form or
//     autopilot reads this file, and pipeline/test/employer-ratings.test.ts
//     fails if one starts to. A rating says nothing about the person, and pay
//     marked "(Glassdoor est.)" is Glassdoor's guess about a listing, not what
//     the advertiser offers, so pay.ts must never see it.
//   - It is quoted, never restated. The rating and the pay are kept as the
//     card printed them, with the alert's date and subject, and the page shows
//     them as Glassdoor's words from that day.
//   - Nothing is matched here. Company and title are kept verbatim; the server
//     matches them to a role by the ledger's employer key, exactly, at read
//     time. A third copy of companyKey is what the drift tests exist to stop.
//
// Step 1e (alerts.ts) still writes nothing. This is a different step, and what
// it writes is not a RawAd and cannot become one: no body, no ad, no score.
//
// Reads only. Every Himalaya command line comes from readArgs in
// mail-labels.ts, through himalayaClient in mail-label.ts.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { acquireLock, LockHeldError } from "./apply/file-lock.js";
import { parseGlassdoorFacts } from "./alert-digests.js";
import { writeFileAtomic } from "./atomic-write.js";
import { mailAccountFor } from "./mail-account.js";
import { himalayaClient, type MailClient } from "./mail-label.js";
import { entryKey, type ListedEnvelope } from "./mail-labels.js";
import { ownedSlugs } from "./ownership.js";
import { ROOT } from "./paths.js";
import { loadProfile, stripProfileArgs } from "./profile.js";

/** How far back an ordinary run lists, in days. Alerts arrive daily, so this is margin. */
export const WINDOW_DAYS = 4;

/** How long an observation is kept. A rating older than this is not worth quoting. */
export const KEEP_DAYS = 180;

/** The most envelopes one run lists: the labeller's ceiling, for the same mailbox. */
const LIST_LIMIT = 4000;

/** Messages read at once. Each read is an IMAP login. */
const READ_CONCURRENCY = 4;

export type SalaryBasis = "glassdoor-estimate" | "employer-estimate";

/** One alert card that printed a rating, pay, or both. Cards with neither are not kept. */
export interface EmployerObservation {
  /** entryKey of the alert it came from. */
  message: string;
  /** The alert's own date in Sydney, YYYY-MM-DD; null when the listing gave none that parses. */
  message_date: string | null;
  /** The day this step read it, in Sydney. */
  read_on: string;
  subject: string;
  /** As the card printed it. */
  company: string;
  title: string;
  location?: string;
  rating?: number;
  /** "4.1 ★", as printed. */
  rating_text?: string;
  /** "A$78K - A$100K (Glassdoor est.)", as printed, label included. */
  salary_text?: string;
  salary_basis?: SalaryBasis;
}

export interface EmployerRatingsFile {
  version: 1;
  slug: string;
  updated_at: string;
  /** Alerts already read, by entryKey, with the day each was read. */
  read: Record<string, string>;
  observations: EmployerObservation[];
}

export function emptyRatings(slug: string): EmployerRatingsFile {
  return { version: 1, slug, updated_at: "", read: {}, observations: [] };
}

/**
 * YYYY-MM-DD in Sydney, which is the day the person would say it arrived.
 *
 * Checked rather than trusted: the server drops any observation whose date is
 * not in this shape, so a runtime whose `en-CA` formats differently would write
 * a record every role page then quietly ignores. It stops the run instead.
 */
export function sydneyDate(at: Date): string {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`a Sydney date came out as ${JSON.stringify(day)}, not YYYY-MM-DD`);
  return day;
}

/**
 * Mail Glassdoor itself sent, judged on the address, never the display name.
 *
 * The listing is of the whole Inbox, so this is the only thing standing between
 * a rating on a role's page and anybody who puts "Glassdoor" in a From name.
 */
export function isGlassdoorSender(env: ListedEnvelope): boolean {
  return /@(?:[a-z0-9-]+\.)*glassdoor\.com(?:\.au)?$/i.test((env.address ?? "").trim());
}

/**
 * The record, or an empty one when there is none.
 *
 * Only ENOENT is empty. A record that exists and will not parse stops the run:
 * read as empty, the next write would replace six months of alerts with one
 * night's, and the role pages would quietly lose their ratings.
 */
export async function readRatings(path: string, slug: string): Promise<EmployerRatingsFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyRatings(slug);
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} will not parse (${(err as Error).message}); it is not read as empty`);
  }
  const shape = parsed as Partial<EmployerRatingsFile> | null;
  if (
    typeof shape !== "object" ||
    shape === null ||
    shape.version !== 1 ||
    typeof shape.read !== "object" ||
    shape.read === null ||
    Array.isArray(shape.read) ||
    !Array.isArray(shape.observations)
  ) {
    throw new Error(`${path} is not a version 1 employer ratings record; it is not read as empty`);
  }
  return { ...emptyRatings(slug), ...(shape as EmployerRatingsFile), slug: shape.slug || slug };
}

/** Observations and read marks younger than KEEP_DAYS, by the alert's date where it has one. */
export function pruneRatings(file: EmployerRatingsFile, now: Date): EmployerRatingsFile {
  const cutoff = sydneyDate(new Date(now.getTime() - KEEP_DAYS * 86_400_000));
  const read: Record<string, string> = {};
  for (const [key, day] of Object.entries(file.read)) if (day >= cutoff) read[key] = day;
  const observations = file.observations.filter((o) => (o.message_date ?? o.read_on) >= cutoff);
  return { ...file, read, observations };
}

/** What one alert adds: one observation per card that printed a rating or pay. */
export function observationsFrom(
  env: ListedEnvelope,
  raw: string,
  readOn: string,
): { observations: EmployerObservation[]; cards: number; unparsed: number } {
  const parsed = parseGlassdoorFacts(raw);
  const at = Date.parse(env.date);
  const messageDate = Number.isNaN(at) ? null : sydneyDate(new Date(at));
  const observations: EmployerObservation[] = [];
  for (const card of parsed.cards) {
    if (card.ratingText === undefined && card.salaryText === undefined) continue;
    const observation: EmployerObservation = {
      message: entryKey(env),
      message_date: messageDate,
      read_on: readOn,
      subject: env.subject,
      company: card.company,
      title: card.title,
    };
    if (card.location !== undefined) observation.location = card.location;
    if (card.ratingText !== undefined && card.rating !== undefined) {
      observation.rating = card.rating;
      observation.rating_text = card.ratingText;
    }
    if (card.salaryText !== undefined && card.salaryBasis !== undefined) {
      observation.salary_text = card.salaryText;
      observation.salary_basis = card.salaryBasis;
    }
    observations.push(observation);
  }
  return { observations, cards: parsed.cards.length, unparsed: parsed.unparsed };
}

export interface CollectCounts {
  listed: number;
  /** Glassdoor's own mail among what was listed. */
  glassdoor: number;
  alreadyRead: number;
  readNow: number;
  /** Reads that returned nothing. Left unmarked, so the next run tries again. */
  failed: number;
  cards: number;
  withRating: number;
  withPay: number;
  unparsed: number;
  /** The listing came back at its ceiling, so older mail in the window was not seen. */
  truncated: boolean;
}

/**
 * Read every Glassdoor alert since `since` that the record has not read, and
 * return the record with what they printed added.
 *
 * A message that would not read is not marked read: marking it would skip it
 * for good, and its employers would never get a rating. A message that read
 * and held no cards (Glassdoor sends profile notices from the same address) is
 * marked, so it is not read every run.
 */
export async function collectRatings(
  client: MailClient,
  record: EmployerRatingsFile,
  since: string,
  now: Date,
): Promise<{ record: EmployerRatingsFile; counts: CollectCounts }> {
  const listed = await client.list(since, LIST_LIMIT);
  const glassdoor = listed.filter(isGlassdoorSender);
  const fresh = glassdoor.filter((env) => record.read[entryKey(env)] === undefined);
  const readOn = sydneyDate(now);

  const counts: CollectCounts = {
    listed: listed.length,
    glassdoor: glassdoor.length,
    alreadyRead: glassdoor.length - fresh.length,
    readNow: 0,
    failed: 0,
    cards: 0,
    withRating: 0,
    withPay: 0,
    unparsed: 0,
    truncated: listed.length >= LIST_LIMIT,
  };

  const read = { ...record.read };
  // Re-reading an alert replaces what it said rather than adding a second copy.
  const freshKeys = new Set(fresh.map(entryKey));
  const observations = record.observations.filter((o) => !freshKeys.has(o.message));

  for (let i = 0; i < fresh.length; i += READ_CONCURRENCY) {
    const batch = fresh.slice(i, i + READ_CONCURRENCY);
    const raws = await Promise.all(batch.map((env) => client.read(env.id)));
    batch.forEach((env, j) => {
      const raw = raws[j];
      if (raw === "") {
        counts.failed += 1;
        return;
      }
      const found = observationsFrom(env, raw, readOn);
      counts.readNow += 1;
      counts.cards += found.cards;
      counts.unparsed += found.unparsed;
      counts.withRating += found.observations.filter((o) => o.rating !== undefined).length;
      counts.withPay += found.observations.filter((o) => o.salary_text !== undefined).length;
      observations.push(...found.observations);
      read[entryKey(env)] = readOn;
    });
  }

  return {
    record: pruneRatings({ ...record, read, observations, updated_at: now.toISOString() }, now),
    counts,
  };
}

/** Distinct employers with a rating on file, by name as printed. For the report only. */
function employersRated(file: EmployerRatingsFile): number {
  return new Set(file.observations.filter((o) => o.rating !== undefined).map((o) => o.company.toLowerCase())).size;
}

function arg(name: string, args: string[]): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const slug = profile.slug;
  const args = stripProfileArgs();
  const dryRun = args.includes("--dry-run");
  const now = new Date();
  const since = arg("since", args) ?? sydneyDate(new Date(now.getTime() - WINDOW_DAYS * 86_400_000));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    console.error(`employer-ratings: --since must be YYYY-MM-DD, not ${since}`);
    process.exit(1);
  }

  // Whose mailbox, said before anything reads it, as mail-label.ts does.
  const resolved = mailAccountFor(slug);
  if (resolved.account === null) {
    console.log(`[employer-ratings] skipped: ${resolved.reason}`);
    return;
  }
  const owners = await ownedSlugs(join(ROOT, "config", "users.json"));
  if (!owners.has(slug)) {
    console.log(`[employer-ratings] skipped: no account owns the profile "${slug}", so its mailbox is not read.`);
    return;
  }

  const syncRoot = dirname(profile.jobsDir);
  let lock;
  try {
    lock = await acquireLock(join(syncRoot, ".employer-ratings.lock"), {
      staleAfterMs: 30 * 60_000,
      holder: `employer-ratings pid ${process.pid}`,
      onStale: (message) => console.warn(`employer-ratings: ${message}`),
    });
  } catch (err) {
    if (err instanceof LockHeldError) {
      console.log(`employer-ratings [${slug}]: another run holds the lock (${err.holder} since ${err.since}); this one stops.`);
      process.exit(4);
    }
    throw err;
  }

  const recordPath = join(syncRoot, "employer-ratings.json");
  try {
    const before = await readRatings(recordPath, slug);
    const { record, counts } = await collectRatings(himalayaClient(resolved.account), before, since, now);

    const log = (line: string): void => console.log(`[employer-ratings] ${slug}: ${line}`);
    log(
      `${counts.glassdoor} Glassdoor message(s) among ${counts.listed} since ${since}; ` +
        `${counts.alreadyRead} already read, ${counts.readNow} read now, ${counts.failed} would not read`,
    );
    log(`${counts.cards} card(s): ${counts.withRating} with a rating, ${counts.withPay} with pay; ${counts.unparsed} could not be split`);
    if (counts.truncated) {
      log(`the mailbox returned ${LIST_LIMIT} messages, the most one run lists; older mail since ${since} was not seen`);
    }
    if (counts.failed > 0) log(`${counts.failed} message(s) left unread are tried again next run`);
    if (counts.readNow > 0 && counts.cards === 0) {
      log("read Glassdoor mail and found no listing cards in it; if these were job alerts, the parser no longer matches them");
    }
    log(
      `on file: ${employersRated(record)} employer(s) with a rating, ` +
        `${record.observations.filter((o) => o.salary_text !== undefined).length} listing(s) with pay, ` +
        `from ${new Set(record.observations.map((o) => o.message)).size} alert(s)`,
    );

    if (dryRun) {
      log("dry run: nothing written");
      return;
    }
    await writeFileAtomic(recordPath, JSON.stringify(record, null, 1) + "\n");
  } finally {
    await lock.release();
  }
}

// Only when run as a CLI, so a test can import the pieces without a mailbox.
if (process.argv[1] !== undefined && /employer-ratings\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("employer-ratings failed:", err);
    process.exit(1);
  });
}
