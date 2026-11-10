// Pipeline step 1d — ingest employers' own job boards into sync/<profile>/raw/.
//
// The three board scrapers all read aggregators. That leaves a real gap: a role
// advertised only on the employer's own careers page never reaches this pipeline
// at all, and those are frequently the ones worth having, because the applicant
// pool is whoever thought to look rather than everyone on SEEK.
//
// This step closes it without a scraper per employer. Where a company runs a
// mainstream applicant tracking system, that ATS already publishes their whole
// board as JSON for aggregators to index — so the work is a fetch and a field
// mapping, not a browser. No Playwright is launched here at all.
//
//   npm run employers -- --profile danny
//   npm run employers -- --discover canva.com     find a company's board
//
// `--discover` never writes. profiles/<slug>/employers.json is authored input,
// like resume-variants/, and a pipeline step that edits authored input is how a
// guess quietly becomes a fact. It prints an entry for the operator to paste.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { adapterFor } from "./extract/ats.js";
import { detectAts } from "./extract/ats-detect.js";
import { employerRawAd } from "./extract/employer-ad.js";
import { REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { ATS_PROVIDERS, type AtsProvider, type EmployerSource, type ExtractedPosting } from "./extract/types.js";

/**
 * profiles/<slug>/employers.json.
 *
 * Kept out of search.json on purpose. search.json holds knobs an operator tunes
 * — a classification, a page count, a regex. This is a list of evidence-backed
 * findings that grows to dozens of entries, and burying it inside the file
 * holding the pre-filter regex would make both harder to read.
 */
interface EmployersFile {
  enabled: boolean;
  /**
   * Regex matched against a posting's location text. An ATS board is the whole
   * company worldwide, so without this a Sydney search ingests every role the
   * employer has open in Dublin and Austin.
   */
  locationFilter: string;
  /**
   * Keep a posting whose location the board left blank.
   *
   * Off by default. A blank location on a global board is usually a head-office
   * role somewhere else, and letting it through defeats the filter above.
   */
  includeUnlocated: boolean;
  sources: EmployerSource[];
}

const DEFAULTS: EmployersFile = {
  enabled: false,
  locationFilter: ".",
  includeUnlocated: false,
  sources: [],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceSource(raw: unknown, index: number, where: string): EmployerSource {
  if (!isRecord(raw)) throw new Error(`${where}.sources[${index}] must be an object`);

  const company = typeof raw.company === "string" ? raw.company.trim() : "";
  const slugValue = typeof raw.slug === "string" ? raw.slug.trim() : "";
  const ats = typeof raw.ats === "string" ? raw.ats.trim() : "";

  if (company === "") throw new Error(`${where}.sources[${index}].company is required`);
  if (slugValue === "") throw new Error(`${where}.sources[${index}].slug is required`);
  if (!ATS_PROVIDERS.includes(ats as AtsProvider)) {
    throw new Error(
      `${where}.sources[${index}].ats must be one of ${ATS_PROVIDERS.join(", ")} (got "${ats}")`,
    );
  }

  const source: EmployerSource = { company, ats: ats as AtsProvider, slug: slugValue };
  if (typeof raw.locationFilter === "string" && raw.locationFilter.trim() !== "") {
    source.locationFilter = raw.locationFilter;
    // Fail here rather than at the first posting, for the same reason the
    // pre-filter validates its allowlist on load: a broken regex would silently
    // stop filtering and the only symptom is interstate roles in the queue.
    new RegExp(source.locationFilter, "i");
  }
  return source;
}

async function loadEmployers(profile: Profile): Promise<EmployersFile> {
  const where = `profiles/${profile.slug}/employers.json`;
  let text: string;
  try {
    text = await readFile(profile.employersFile, "utf8");
  } catch {
    return DEFAULTS;
  }

  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);

  const config: EmployersFile = {
    enabled: raw.enabled === true,
    locationFilter: typeof raw.locationFilter === "string" ? raw.locationFilter : ".",
    includeUnlocated: raw.includeUnlocated === true,
    sources: (Array.isArray(raw.sources) ? raw.sources : []).map((entry, i) =>
      coerceSource(entry, i, where),
    ),
  };

  new RegExp(config.locationFilter, "i");
  return config;
}

async function existingIds(rawDir: string): Promise<Set<string>> {
  try {
    const files = await readdir(rawDir);
    return new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    return new Set<string>();
  }
}

interface SourceOutcome {
  company: string;
  listed: number;
  offLocation: number;
  offTitle: number;
  /** The titles the allowlist turned away, so the operator can widen it. */
  droppedTitles: string[];
  written: number;
  skipped: number;
  error?: string;
}

async function ingestSource(
  profile: Profile,
  config: EmployersFile,
  source: EmployerSource,
  seen: Set<string>,
  dryRun: boolean,
): Promise<SourceOutcome> {
  const outcome: SourceOutcome = {
    company: source.company,
    listed: 0,
    offLocation: 0,
    offTitle: 0,
    droppedTitles: [],
    written: 0,
    skipped: 0,
  };

  const adapter = adapterFor(source.ats);
  const locationFilter = new RegExp(source.locationFilter ?? config.locationFilter, "i");
  const titleAllowlist = new RegExp(profile.search.prefilter.titleAllowlist, "i");

  let postings: ExtractedPosting[];
  try {
    postings = await adapter.list(source.slug);
  } catch (err: unknown) {
    outcome.error = err instanceof Error ? err.message : String(err);
    return outcome;
  }
  outcome.listed = postings.length;

  /**
   * Judge a posting's location against the filter.
   *
   * Blank means the board did not state one, which `includeUnlocated` decides.
   */
  const inScope = (posting: ExtractedPosting): boolean => {
    const location = posting.location ?? "";
    return location === "" ? config.includeUnlocated : locationFilter.test(location);
  };

  for (const posting of postings) {
    // Location is normally checked before hydrating, because hydration costs a
    // request per posting and there is no point paying it for a role in Dublin.
    //
    // One case has to wait, though, and it is not an edge: Workday's list
    // response renders a multi-site posting as "6 Locations" and names none of
    // them, so its adapter reports no location and the places arrive only on the
    // detail call. Dropping those here would discard exactly the roles an
    // employer advertises most widely — the graduate campaign this provider was
    // added for is a six-location posting. So a blank location on a board that
    // can hydrate defers to the check after hydration, and the title allowlist
    // below still bounds the cost. A board that states a location is judged now,
    // as before.
    const deferLocation = posting.location === undefined && adapter.needsHydration;
    if (!deferLocation && !inScope(posting)) {
      outcome.offLocation += 1;
      continue;
    }

    // Intake scoping, not adjudication. A SEEK search is already narrowed by
    // classification before anything is fetched; an ATS board has no equivalent,
    // it is the employer's whole company — sales, finance, legal, one head chef.
    // The profile's own allowlist is the nearest thing to a classification, so
    // this step cannot narrow the search in a way the operator has not already
    // configured. It also keeps the cost sane for a provider that charges one
    // request per posting to read a body.
    //
    // Every drop is named rather than counted. The pre-filter records each of
    // its rejections in queue.json with a reason, and a role discarded here
    // never reaches that file at all — so if this list is not printed, widening
    // the allowlist is guesswork.
    if (!titleAllowlist.test(posting.title)) {
      outcome.offTitle += 1;
      outcome.droppedTitles.push(posting.title);
      continue;
    }

    let hydrated = posting;
    if (adapter.needsHydration) {
      try {
        hydrated = await adapter.hydrate(source.slug, posting);
      } catch (err: unknown) {
        console.warn(
          `  ${source.company}: could not read "${posting.title}" ` +
            `(${err instanceof Error ? err.message : String(err)})`,
        );
        continue;
      }
      await sleep(REQUEST_DELAY_MS);
    }

    if (deferLocation && !inScope(hydrated)) {
      outcome.offLocation += 1;
      continue;
    }

    if (hydrated.body === "") {
      console.warn(`  ${source.company}: "${posting.title}" has an empty body, skipped`);
      continue;
    }

    const ad = employerRawAd(hydrated, source.company);
    if (seen.has(ad.id)) {
      outcome.skipped += 1;
      continue;
    }

    if (dryRun) {
      console.log(
        `  would write ${ad.id}\n` +
          `      ${ad.job_title} | ${ad.location ?? "(no location)"} | ` +
          `${ad.employment_type ?? "no type"} | ${ad.body.length} chars`,
      );
    } else {
      await writeFile(join(profile.rawDir, `${ad.id}.json`), JSON.stringify(ad, null, 2), "utf8");
      console.log(`scraped ${ad.id}`);
    }
    seen.add(ad.id);
    outcome.written += 1;
  }

  return outcome;
}

/**
 * Print what `--discover` found, in the shape employers.json wants.
 *
 * Everything is reported, including the failures. A domain whose careers page
 * could not be read is a different situation from one that was read and had no
 * ATS on it, and collapsing both into "nothing found" hides which of the two
 * happened — and therefore whether trying again would help.
 */
/**
 * The same discovery, as one JSON object on stdout.
 *
 * For the dashboard, which cannot read the printed form without parsing prose
 * — and a parser over prose is how a GUESS becomes a LINKED result by accident.
 * The distinction is the whole safety property here, so it travels as structure
 * rather than as formatting. `readiness --json` exists for the same reason.
 *
 * This still writes nothing. It reports; a person chooses.
 */
async function discoverJson(domains: string[]): Promise<void> {
  const results = [];
  for (const domain of domains) {
    const r = await detectAts(domain);
    results.push({
      domain: r.domain,
      pages_read: r.pagesRead,
      pages_failed: r.pagesFailed,
      // `linked` and `guessed` are separate keys rather than one list with a
      // flag, so a caller cannot forget to read the flag.
      linked: r.verified.map((h) => ({
        company: h.boardName,
        ats: h.provider,
        slug: h.slug,
        postings: h.postings,
        found_on: h.foundOn,
        quote: h.quote,
      })),
      guessed: r.unconfirmed.map((h) => ({
        company: h.boardName,
        ats: h.provider,
        slug: h.slug,
        postings: h.postings,
        found_on: h.foundOn,
        quote: h.quote,
      })),
      rejected: r.rejected.map((m) => ({ ats: m.provider, slug: m.slug, reason: m.reason })),
    });
  }
  console.log(JSON.stringify({ results }));
}

async function discover(domains: string[]): Promise<void> {
  const entries: EmployerSource[] = [];
  const unconfirmed: EmployerSource[] = [];

  for (const domain of domains) {
    const result = await detectAts(domain);
    console.log(`\n${result.domain}`);
    console.log(`  pages read: ${result.pagesRead.length > 0 ? result.pagesRead.join(", ") : "none"}`);
    for (const failure of result.pagesFailed) {
      console.log(`  could not read ${failure.url} — ${failure.reason}`);
    }

    for (const hit of result.verified) {
      console.log(
        `  LINKED    ${hit.provider}/${hit.slug} — ${hit.postings} roles, board says ` +
          `"${hit.boardName}"`,
      );
      console.log(`            evidence: ${hit.quote} on ${hit.foundOn}`);
      entries.push({ company: hit.boardName, ats: hit.provider, slug: hit.slug });
    }

    // Printed apart from the linked results and never merged into them. The
    // board answering proves a board of that name exists, not that it is this
    // employer's, and only the operator can close that gap.
    for (const guess of result.unconfirmed) {
      console.log(
        `  GUESS     ${guess.provider}/${guess.slug} — ${guess.postings} roles, board says ` +
          `"${guess.boardName}"`,
      );
      console.log(
        `            slug was ${guess.foundOn}, not published by them. ` +
          `Confirm it is the right company before using it.`,
      );
      unconfirmed.push({ company: guess.boardName, ats: guess.provider, slug: guess.slug });
    }

    for (const miss of result.rejected) {
      console.log(`  rejected  ${miss.provider}/${miss.slug} — ${miss.reason}`);
    }
    if (result.verified.length === 0 && result.unconfirmed.length === 0) {
      console.log("  no applicant tracking system found");
    }
  }

  if (entries.length === 0 && unconfirmed.length === 0) {
    console.log(
      "\nNothing to add. That is a real answer, not a failure — most employers " +
        "either run a careers page this cannot read or have nothing open.",
    );
    return;
  }

  if (entries.length > 0) {
    console.log(
      "\nLinked from the employer's own site and confirmed against the board. " +
        'Paste into profiles/<slug>/employers.json under "sources":\n',
    );
    console.log(JSON.stringify(entries, null, 2));
  }

  if (unconfirmed.length > 0) {
    console.log(
      "\nFound by guessing the slug from the domain. A board answered, but " +
        "nothing ties it to this employer — check the board in a browser first, " +
        "then paste if it is really them:\n",
    );
    console.log(JSON.stringify(unconfirmed, null, 2));
  }
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const discoverAt = args.indexOf("--discover");
  const asJson = args.includes("--json");
  if (discoverAt !== -1) {
    const domains = args.slice(discoverAt + 1).filter((a) => !a.startsWith("--"));
    if (domains.length === 0) {
      throw new Error("--discover needs at least one domain, e.g. --discover canva.com");
    }
    await (asJson ? discoverJson(domains) : discover(domains));
    return;
  }

  const dryRun = args.includes("--dry-run");
  const profile = await loadProfile();
  const config = await loadEmployers(profile);

  if (!config.enabled) {
    console.log(
      `employers [${profile.slug}]: disabled in profiles/${profile.slug}/employers.json, ` +
        `nothing to do`,
    );
    return;
  }
  if (config.sources.length === 0) {
    console.log(
      `employers [${profile.slug}]: no sources configured. ` +
        `Find one with: npm run employers -- --discover <domain>`,
    );
    return;
  }

  await mkdir(profile.rawDir, { recursive: true });
  const seen = await existingIds(profile.rawDir);
  const outcomes: SourceOutcome[] = [];

  for (const source of config.sources) {
    console.log(`\n${source.company} (${source.ats}/${source.slug})`);
    const outcome = await ingestSource(profile, config, source, seen, dryRun);
    outcomes.push(outcome);

    if (outcome.error !== undefined) {
      console.warn(`  board unreadable: ${outcome.error}`);
    } else {
      console.log(
        `  ${outcome.listed} listed, ${outcome.written} new, ${outcome.skipped} already known, ` +
          `${outcome.offLocation} outside the location filter, ` +
          `${outcome.offTitle} outside the discipline`,
      );
      for (const title of outcome.droppedTitles) {
        console.log(`    off-discipline: ${title}`);
      }
    }
    await sleep(REQUEST_DELAY_MS);
  }

  const written = outcomes.reduce((sum, o) => sum + o.written, 0);
  const skipped = outcomes.reduce((sum, o) => sum + o.skipped, 0);
  const failed = outcomes.filter((o) => o.error !== undefined);

  console.log(
    `\n${dryRun ? "DRY RUN " : ""}employers [${profile.slug}]: ${written} new, ` +
      `${skipped} already known, ` +
      `${config.sources.length - failed.length}/${config.sources.length} boards read`,
  );

  // A board that stopped answering is reported loudly rather than folded into
  // the count. An employer whose slug changed looks exactly like an employer
  // who is not hiring, and the difference is a whole company's roles.
  for (const failure of failed) {
    console.warn(`  UNREAD ${failure.company}: ${failure.error}`);
  }
}

main().catch((err: unknown) => {
  console.error("employers step failed:", err);
  process.exit(1);
});
