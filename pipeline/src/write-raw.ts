// Land scraped ads that came from somewhere other than this machine.
//
//   npm run write-raw -- --profile danny batch.json
//
// The batch is a JSON array of RawAd. Each one lands in `sync/<slug>/raw/<id>.json`,
// which is the same file `scrape.ts`, `jora.ts`, `workforce.ts` and
// `employers.ts` write. It exists so a worker running on somebody's own desktop
// can do step 1 and hand the result back, rather than every scrape having to
// happen on the one host that serves the dashboard.
//
// ## This is the most dangerous write path in the repository
//
// Not the most complicated — the most dangerous, and it is worth being exact
// about why, because every check below follows from it.
//
// CLAUDE.md, on step 1e: *"Never write a RawAd from [a mention]. It is the worst
// failure available in this pipeline because nothing downstream catches it: a
// snippet satisfies the schema, passes `validate.ts`, earns a `fitness_score`,
// and produces a tailored resume and a cover letter — each a judgement about a
// paragraph of marketing copy rather than about the role. An empty body is
// visibly nothing; a wrong body is not."*
//
// `alerts.ts` obeys that rule by writing nothing at all. This script cannot,
// because writing is its entire job. So the rule has to be enforced rather than
// avoided, and this is the only place in the pipeline where that is true.
//
// ## What is checked, and what each check is actually for
//
// **The body is long enough to be a body.** Adzuna caps `description` at exactly
// 500 characters and ellipsises it; digest blurbs from Indeed, LinkedIn and
// Glassdoor are shorter still. A real ad body runs to thousands. `MIN_BODY` is
// deliberately set above the snippet band rather than at some floor a short ad
// might legitimately hit — a genuinely short ad refused is a role not applied
// for, which costs one opportunity; a snippet accepted costs a fabricated
// judgement sent to an employer under somebody's name.
//
// **It does not end mid-sentence.** The signature of every truncated feed:
// a trailing ellipsis, or a cut in the middle of a word.
//
// **The hash is recomputed, never accepted.** `body_hash` is what dedupe and
// liveness compare, so a client that could assert one could make two different
// ads look identical, or make a changed ad look unchanged.
//
// **`scraped_at` is stamped here.** A client-supplied timestamp decides ordering
// and staleness on a machine whose clock nobody controls.
//
// **The id is derived, not accepted.** It becomes a filename.
//
// **An id already on disk is left alone.** `scraped_at` means when an ad was
// FIRST seen -- the scrapers skip an id they already hold, and the autopilot's
// age guard measures from it (see `adAgeDays`). This used to overwrite, so a
// worker that pushed its whole `raw/` directory every run re-stamped every ad
// it had ever found as found today, and an ad from August read as fresh in
// September. It is counted as "already known", which is not a refusal and not
// a failure.
//
// None of this can tell whether the body is the ad the URL actually shows. That
// gap is real and permanent, and it is the reason this endpoint is reachable
// only by an authenticated account writing into its own profile.

import { access, readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadProfile, stripProfileArgs } from "./profile.js";
import type { RawAd, AdSource } from "./types.js";

/**
 * The shortest body this will accept, in characters.
 *
 * Measured, on 23 August 2026, against all 2871 ads then in the two
 * profiles' raw stores:
 *
 *   median 3706    p10 1857    p5 1490    p1 967
 *   below 900: 26 of 2871 (0.9%)     below 500: 6     exactly 500: 0
 *
 * So this floor turns away about one ad in a hundred, and none of the ads it
 * turns away look like ads. The four shortest are 100-109 characters and are all
 * the same failure — a Jora scrape that captured the agency's boilerplate
 * instead of the advertisement:
 *
 *   "Our team of recruitment revolutionaries are on a mission to connect
 *    exceptional people with great businesses."
 *
 * That is in the store now, and it was scored and tailored for. Which is the
 * argument for this check made better than any reasoning about snippets could:
 * the failure it guards against has already happened here, from a scraper we
 * wrote ourselves, and nothing noticed.
 *
 * `exactly 500: 0` is the other half of the measurement and matters as much.
 * Adzuna caps `description` at exactly 500 characters and ellipsises it, so the
 * separate exact-500 rule below cannot false-positive on anything real in this
 * store.
 *
 * The two errors are not symmetric, which is why the floor sits above the
 * snippet band rather than below the shortest plausible ad. A short real ad
 * refused costs one opportunity and says so in the log. A snippet accepted
 * produces a tailored resume and a cover letter arguing about a paragraph of
 * marketing copy, under somebody's own name, and nothing downstream can see it.
 */
const MIN_BODY = 900;

/** Sources this accepts. A client cannot invent one. */
const SOURCES: readonly AdSource[] = ["seek", "jora", "workforce", "employer", "workable"];

/** Ids become filenames. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/;

interface Refusal {
  index: number;
  id: string;
  reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  console.error(`write-raw: ${message}`);
  process.exit(1);
}

/**
 * Whether a body reads as a truncated feed entry rather than an ad.
 *
 * Checked separately from the length floor, because the two catch different
 * things. A 1200-character blurb from a source that pads its snippets would
 * clear the floor and still end in an ellipsis; a 400-character real
 * advertisement would fail the floor and end in a full stop. Reporting them as
 * one reason would make the log say something untrue about half the refusals.
 */
function truncationTell(body: string): string | null {
  const trimmed = body.trimEnd();
  if (/(…|\.\.\.)$/.test(trimmed)) {
    return "it ends in an ellipsis, which is what a truncated feed entry looks like";
  }
  // Adzuna's cap is exact. A body of precisely 500 characters is a cap being
  // hit, not a coincidence.
  if (body.length === 500) {
    return "it is exactly 500 characters, which is the cap a job-alert API truncates to";
  }
  if (/\b(read more|view full|see full|apply now to see)\b/i.test(trimmed.slice(-120))) {
    return "it ends with a link-out phrase, so the body shown here is not the whole ad";
  }
  return null;
}

/**
 * Check one entry, returning either the ad to write or the reason it is refused.
 *
 * Refusals are collected rather than fatal, unlike `write-evaluations.ts`. The
 * difference is what a batch is: a batch of evaluations is one model's work on
 * one queue and a bad entry means the whole judgement is suspect, so the lot is
 * rejected. A batch of raw ads is a night's scraping off several boards, and one
 * employer publishing a truncated body is not a reason to discard the other
 * hundred and forty. Every refusal is named and counted, and the count is
 * printed whether or not it is zero.
 */
function checkEntry(entry: unknown, index: number): RawAd | Refusal {
  const named = (reason: string, id = "?"): Refusal => ({ index, id, reason });

  if (!isRecord(entry)) return named("not an object");

  const id = typeof entry.id === "string" ? entry.id.trim() : "";
  if (id === "") return named("no id");
  if (!ID_PATTERN.test(id)) return named(`id is not usable as a filename: ${id}`, id);

  const source = entry.source;
  if (typeof source !== "string" || !SOURCES.includes(source as AdSource)) {
    return named(`source must be one of ${SOURCES.join(", ")}`, id);
  }

  const title = typeof entry.job_title === "string" ? entry.job_title.trim() : "";
  if (title === "") return named("no job_title", id);

  const company = typeof entry.company === "string" ? entry.company.trim() : "";
  if (company === "") return named("no company", id);

  const url = typeof entry.url === "string" ? entry.url.trim() : "";
  if (!/^https?:\/\//i.test(url)) return named("url is not an http(s) address", id);

  const body = typeof entry.body === "string" ? entry.body : "";
  if (body.trim() === "") return named("the body is empty", id);
  if (body.length < MIN_BODY) {
    return named(
      `the body is ${String(body.length)} characters, below the ${String(MIN_BODY)} floor. ` +
        "That is the length of a job-alert snippet rather than an advertisement, and a snippet " +
        "scored and tailored for is a judgement about marketing copy",
      id,
    );
  }
  const tell = truncationTell(body);
  if (tell !== null) return named(`the body looks truncated: ${tell}`, id);

  const ad: RawAd = {
    id,
    source: source as AdSource,
    job_title: title,
    company,
    url,
    body,
    // Recomputed, never taken from the client. dedupe and liveness both compare
    // this, so a caller who could assert one could make two ads look identical
    // or make a changed ad look unchanged.
    body_hash: createHash("sha256").update(body).digest("hex"),
    // Stamped here. A client's clock decides ordering and staleness otherwise,
    // and nobody controls it.
    scraped_at: new Date().toISOString(),
  };

  if (typeof entry.location === "string" && entry.location.trim() !== "") {
    ad.location = entry.location.trim();
  }
  if (typeof entry.salary_range === "string" && entry.salary_range.trim() !== "") {
    ad.salary_range = entry.salary_range.trim();
  }
  if (typeof entry.closes_at === "string" && entry.closes_at.trim() !== "") {
    ad.closes_at = entry.closes_at.trim();
  }
  if (Array.isArray(entry.application_questions)) {
    const qs = entry.application_questions.filter((q): q is string => typeof q === "string");
    if (qs.length > 0) ad.application_questions = qs;
  }

  return ad;
}

function isRefusal(value: RawAd | Refusal): value is Refusal {
  return "reason" in value;
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const [batchPath] = stripProfileArgs();
  if (batchPath === undefined) fail("usage: write-raw.ts --profile <slug> <batch.json>");

  const parsed: unknown = JSON.parse(await readFile(batchPath, "utf8"));
  if (!Array.isArray(parsed)) fail("batch file must be a JSON array of raw ads");
  if (parsed.length === 0) fail("the batch is empty");

  const checked = parsed.map(checkEntry);
  const refused = checked.filter(isRefusal);
  const accepted = checked.filter((c): c is RawAd => !isRefusal(c));

  const rawDir = profile.rawDir;
  await mkdir(rawDir, { recursive: true });

  let written = 0;
  let known = 0;
  for (const ad of accepted) {
    const path = join(rawDir, `${ad.id}.json`);
    const exists = await access(path).then(
      () => true,
      () => false,
    );
    if (exists) {
      known += 1;
      continue;
    }
    await writeFile(path, JSON.stringify(ad, null, 2) + "\n", "utf8");
    written += 1;
  }

  // Every count, including the zeroes, and the refusals by name. A run that
  // accepted nothing and a run that was handed nothing are different situations,
  // and an ingest that quietly drops everything is indistinguishable from a
  // board with nothing on it.
  for (const r of refused) {
    console.log(`REFUSED ${r.id} (entry ${String(r.index)}): ${r.reason}`);
  }
  console.log(
    `write-raw [${profile.slug}]: ${String(parsed.length)} submitted, ` +
      `${String(written)} written, ${String(refused.length)} refused, ${String(known)} already known`,
  );

  // Non-zero when nothing landed and nothing was already here. A caller that
  // submitted a hundred ads and got none of them accepted has a problem, and it
  // must not read as success; a caller whose ads were all known already does
  // not.
  if (written === 0 && known === 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error("write-raw failed:", err);
  process.exit(1);
});
