// Pipeline step 1e — bridge job-alert digests to the employers who sent them.
//
//   npm run alerts -- --profile danny --since 2026-08-01
//
// Indeed, LinkedIn, Glassdoor and the rest mail the operator roles this pipeline
// never sees: they are personalised, and none of those boards can be read
// directly. Glassdoor answers 403 on the `/partner/` path its own alerts link
// and disallows it in robots.txt; LinkedIn disallows `/jobs-guest/` and `/comm/`
// and prohibits automated access in its terms regardless. Reading the mail they
// addressed to the operator is a different act from reading their site, and it
// is the only one of the two this repository is willing to do.
//
// What comes back is a MENTION — a company, a title, a location, no body. So the
// bridge does not ingest anything. It names employers worth reaching through
// their own board, and employers.ts then reads that board properly.
//
// THE CHAIN IS ONLY AS GOOD AS ITS FIRST LINK, and that is the whole design.
//
//   detectAts(domain) is trustworthy because the operator supplies the domain.
//   Hand it a domain constructed from a company name and the chain reads:
//   guess -> somebody's real careers page -> their real ATS link -> a board that
//   answers with 200 roles. Every step after the first is solid evidence about
//   the wrong company, and the result is a guess laundered into a finding. That
//   is worse than a 404, because a 404 is obviously nothing and this is
//   obviously something.
//
// So a constructed domain CAPS THE WHOLE CHAIN at `constructed`, however
// convincingly a board answers, and nothing here promotes one tier into another.
// It is the same rule contacts.ts holds for a `pattern` address and employers.ts
// holds for a guessed slug, and it is load-bearing in the same way.
//
// Nothing is written. profiles/<slug>/employers.json is authored input and a
// step that edits authored input is how a guess quietly becomes a fact; this
// prints entries for the operator to paste, exactly as `employers --discover`
// does. The operator confirming a board is what turns it into a source.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  ALERT_SOURCES,
  DIGEST_READERS,
  type AlertMention,
  type AlertSource,
} from "./alert-digests.js";
import { fetchAdzunaMentions } from "./adzuna.js";
import { guessDomains } from "./contact-sources.js";
import { adapterFor } from "./extract/ats.js";
import { detectAts } from "./extract/ats-detect.js";
import { REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import {
  ATS_PROVIDERS,
  UNGUESSABLE_ATS,
  type AtsProvider,
  type EmployerSource,
} from "./extract/types.js";
import { loadProfile, resolveSlug, stripProfileArgs, type Profile } from "./profile.js";

const execFileAsync = promisify(execFile);

const HIMALAYA =
  process.env.HIMALAYA_BIN ?? join(homedir(), ".local", "bin", "himalaya.exe");
const MAIL_ACCOUNT = process.env.HIMALAYA_ACCOUNT ?? "work";
const MAX_MESSAGE_BYTES = 8_000_000;

/**
 * How a company's board was arrived at. Never promoted, only reported.
 *
 * `configured` and `employer-link` are established; `constructed` is not, and
 * the gap between them is the point of this file.
 */
type BridgeTier = "configured" | "employer-link" | "constructed" | "unresolved";

interface BoardFinding {
  provider: AtsProvider;
  slug: string;
  postings: number;
  /** What the board calls the employer. The fastest way to spot a namesake. */
  boardName: string;
  /**
   * Roles this board lists that the operator was actually mailed about.
   *
   * Corroboration, and the single most useful thing on the report: a namesake
   * company's board will list roles, but it will not list *the role Indeed
   * mailed you under this employer's name*. It makes a guess quick to confirm
   * instead of quick to accept, which is a different thing.
   *
   * It does NOT promote the tier, and no count of matches may be made to. Two
   * staffing firms advertising the same contract role would corroborate each
   * other perfectly, which is exactly the case that has to stay a guess.
   */
  matchedTitles: string[];
}

interface CompanyOutcome {
  company: string;
  /** Distinct roles mentioned, and where they came from. */
  titles: string[];
  sources: Set<AlertSource>;
  tier: BridgeTier;
  /** The host the chain started from, and whether the operator published it. */
  domain?: string;
  findings: BoardFinding[];
  note?: string;
}

async function himalaya(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(HIMALAYA, ["-a", MAIL_ACCOUNT, ...args], {
    maxBuffer: MAX_MESSAGE_BYTES,
    windowsHide: true,
  });
  return stdout;
}

/** Message ids from one sender since a date. Himalaya renders a box-drawn table. */
async function findMessages(from: string, since: string): Promise<string[]> {
  let stdout: string;
  try {
    stdout = await himalaya(["envelope", "search", "-s", "200", `from ${from} and after ${since}`]);
  } catch {
    return [];
  }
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
  } catch {
    return "";
  }
}

function slugOf(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Ask one board whether it exists and what it calls itself.
 *
 * Returns null when the board answered with nothing, which is deliberately
 * distinct from throwing: a 404 means no such board, and an empty board means
 * this employer has nothing open. Only the second is worth reporting.
 */
async function probeBoard(
  provider: AtsProvider,
  slug: string,
  mentioned: string[],
): Promise<BoardFinding | null> {
  const postings = await adapterFor(provider).list(slug);
  if (postings.length === 0) return null;

  const listed = postings.map((p) => normaliseTitle(p.title));
  const matchedTitles = mentioned.filter((title) => {
    const wanted = normaliseTitle(title);
    if (wanted.length < 6) return false;
    return listed.some((have) => have === wanted || have.includes(wanted) || wanted.includes(have));
  });

  return {
    provider,
    slug,
    postings: postings.length,
    boardName: postings[0].company,
    matchedTitles,
  };
}

/** Compare titles on words, so "Software Engineer, Backend" meets "Software Engineer". */
function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Try a company NAME as a board slug, against every guessable provider.
 *
 * Cheap on purpose — four requests, no careers page fetched. Walking a guessed
 * domain's website would cost six requests to produce a *better-looking* answer
 * that is exactly as unfounded, and looking better is the failure mode here.
 * Workday sits out for the reason UNGUESSABLE_ATS records: its slug needs a
 * shard number and a site name no company name implies.
 */
async function probeConstructed(company: string, mentioned: string[]): Promise<BoardFinding[]> {
  const stems = new Set<string>();
  for (const { domain } of guessDomains(company)) {
    const stem = domain.split(".")[0];
    if (stem !== undefined && stem.length >= 3) stems.add(stem);
  }

  const findings: BoardFinding[] = [];
  // Only the two strongest stems. guessDomains also emits initialisms, and an
  // initialism as an ATS slug matches an unrelated company far more often than
  // it matches the right one.
  for (const stem of [...stems].slice(0, 2)) {
    for (const provider of ATS_PROVIDERS.filter((p) => !UNGUESSABLE_ATS.includes(p))) {
      try {
        const found = await probeBoard(provider, stem, mentioned);
        if (found !== null) findings.push(found);
      } catch {
        // A 404 is the expected answer for most vendors on most slugs. Reporting
        // each would bury the hits under three lines of noise per company.
      }
      await sleep(REQUEST_DELAY_MS);
    }
  }
  return findings;
}

interface EmployersFileShape {
  sources?: unknown;
}

/** Companies already configured, so the bridge can say "nothing to do" for them. */
async function loadConfigured(profile: Profile): Promise<Map<string, EmployerSource>> {
  const configured = new Map<string, EmployerSource>();
  let text: string;
  try {
    text = await readFile(profile.employersFile, "utf8");
  } catch {
    return configured;
  }
  const parsed: unknown = JSON.parse(text);
  const sources = (parsed as EmployersFileShape).sources;
  if (!Array.isArray(sources)) return configured;
  for (const entry of sources) {
    if (typeof entry !== "object" || entry === null) continue;
    const source = entry as EmployerSource;
    if (typeof source.company === "string") configured.set(slugOf(source.company), source);
  }
  return configured;
}

function resolveArg(argv: string[], name: string, fallback: string): string {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return fallback;
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());
  const argv = stripProfileArgs();

  const since = resolveArg(
    argv,
    "since",
    new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const limit = Number(resolveArg(argv, "limit", "15"));
  const offline = argv.includes("--no-probe");

  const titleAllowlist = new RegExp(profile.search.prefilter.titleAllowlist, "i");

  // ---------------------------------------------------------------- read mail

  const mentions: AlertMention[] = [];
  const unparsedBySource = new Map<AlertSource, number>();
  const messagesBySource = new Map<AlertSource, number>();

  for (const reader of DIGEST_READERS) {
    const ids = await findMessages(reader.from, since);
    messagesBySource.set(reader.source, ids.length);
    let unparsed = 0;
    for (const id of ids) {
      const raw = await readMessage(id);
      if (raw === "") continue;
      const parsed = reader.parse(raw, id);
      mentions.push(...parsed.mentions);
      unparsed += parsed.unparsed;
    }
    unparsedBySource.set(reader.source, unparsed);
  }

  // Adzuna is queried rather than waited for, which is the practical difference
  // between it and the digests: it answers for the whole board on demand instead
  // of for whatever an alert happened to mail. Same mention, same handling.
  let adzunaTotal = 0;
  if (!argv.includes("--no-adzuna")) {
    const days = Math.max(
      1,
      Math.ceil((Date.now() - new Date(since).getTime()) / (24 * 60 * 60 * 1000)),
    );
    try {
      const result = await fetchAdzunaMentions({
        what: profile.search.jora.query,
        where: profile.search.jora.location,
        pages: Number(resolveArg(argv, "adzuna-pages", "3")),
        maxDaysOld: days,
      });
      mentions.push(...result.mentions);
      unparsedBySource.set("adzuna", result.unparsed);
      messagesBySource.set("adzuna", result.mentions.length);
      adzunaTotal = result.total;
    } catch (err: unknown) {
      // A missing key stops Adzuna, not the run. The digests are the other half
      // of this step and they need no credential at all.
      console.warn(`  adzuna unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`alerts [${profile.slug}] — mentions since ${since}\n`);
  for (const source of ALERT_SOURCES) {
    const found = mentions.filter((m) => m.source === source).length;
    const unparsed = unparsedBySource.get(source) ?? 0;
    // Both numbers, every run. A parser that stopped matching reads exactly like
    // a sender who stopped mailing, and only the unparsed count tells them apart.
    const where =
      source === "adzuna"
        ? `${String(adzunaTotal).padStart(4)} matching`
        : `${String(messagesBySource.get(source) ?? 0).padStart(4)} message(s)`;
    console.log(
      `  ${source.padEnd(10)} ${where}, ${String(found).padStart(4)} mention(s), ` +
        `${unparsed} unparsed`,
    );
  }

  if (mentions.length === 0) {
    console.log("\nNo mentions found. If mail arrived, the parsers have stopped matching.");
    return;
  }

  // Every mention as the parser read it. The counts above say a parser is
  // running; only this says it is reading the right fields, and the difference
  // is a company called "Parramatta, NSW" sitting in a list of real ones.
  if (argv.includes("--dump-mentions")) {
    console.log();
    for (const m of mentions) {
      console.log(
        `  ${m.source.padEnd(10)} | ${m.company.slice(0, 38).padEnd(38)} | ` +
          `${m.title.slice(0, 44).padEnd(44)} | ${m.location ?? ""} | msg ${m.message}`,
      );
    }
  }

  // ------------------------------------------------------------- in discipline

  const inScope = mentions.filter((m) => titleAllowlist.test(m.title));
  console.log(
    `\n${mentions.length} mention(s), ${inScope.length} within ${profile.search.prefilter.discipline}, ` +
      `${mentions.length - inScope.length} outside it`,
  );

  // --------------------------------------------------------- group by company

  const byCompany = new Map<string, CompanyOutcome>();
  for (const mention of inScope) {
    const key = slugOf(mention.company);
    if (key === "") continue;
    const existing = byCompany.get(key);
    if (existing === undefined) {
      byCompany.set(key, {
        company: mention.company,
        titles: [mention.title],
        sources: new Set([mention.source]),
        tier: "unresolved",
        findings: [],
        domain:
          mention.employerUrl === undefined
            ? undefined
            : new URL(mention.employerUrl).host,
      });
      continue;
    }
    if (!existing.titles.includes(mention.title)) existing.titles.push(mention.title);
    existing.sources.add(mention.source);
    if (existing.domain === undefined && mention.employerUrl !== undefined) {
      existing.domain = new URL(mention.employerUrl).host;
    }
  }

  const configured = await loadConfigured(profile);
  const outcomes = [...byCompany.values()].sort((a, b) => b.titles.length - a.titles.length);

  for (const outcome of outcomes) {
    const key = slugOf(outcome.company);
    if (configured.has(key)) {
      outcome.tier = "configured";
      outcome.note = "already in employers.json";
      continue;
    }

    // "Commonwealth Bank of Australia" and the configured "Commonwealth Bank"
    // are one employer, and probing the first from scratch wastes eight requests
    // to rediscover the second. Matched on WHOLE-NAME containment only — never
    // on shared tokens, which is how "Westpac Banking Corporation" came to match
    // "BNK Banking Corporation Limited" on two industry words in email-scan.ts.
    // The floor keeps a short name from swallowing an unrelated longer one.
    for (const [configuredKey, source] of configured) {
      if (configuredKey.length < 8 && key.length < 8) continue;
      if (!key.startsWith(configuredKey) && !configuredKey.startsWith(key)) continue;
      // Reported, not merged. Two employers really can share a prefix, and only
      // the operator can say whether these are the same company.
      outcome.note = `looks like the configured "${source.company}" (${source.ats}/${source.slug}) — confirm before adding a second entry`;
      break;
    }
  }

  // ------------------------------------------------------------------- probe

  // A near-name match is not probed: rediscovering a board the operator already
  // configured costs eight requests to produce a duplicate entry.
  const nearNames = outcomes.filter(
    (o) => o.tier !== "configured" && o.note?.startsWith("looks like") === true,
  );
  const pending = outcomes.filter(
    (o) => o.tier !== "configured" && o.note?.startsWith("looks like") !== true,
  );
  const probed = offline ? [] : pending.slice(0, limit);

  if (!offline) {
    console.log(`\nProbing ${probed.length} of ${pending.length} unconfigured companies...\n`);
  }

  for (const outcome of probed) {
    if (outcome.domain !== undefined) {
      // The employer published this host in mail they sent. Reading their own
      // careers page from it is a verified chain, so detectAts' own verdict
      // stands here — this is the one path where it may.
      try {
        const detection = await detectAts(outcome.domain);
        for (const hit of detection.verified) {
          outcome.findings.push({
            provider: hit.provider,
            slug: hit.slug,
            postings: hit.postings,
            boardName: hit.boardName,
            matchedTitles: [],
          });
        }
        outcome.tier = outcome.findings.length > 0 ? "employer-link" : "unresolved";
        if (outcome.findings.length === 0) {
          outcome.note =
            `${outcome.domain} is theirs and was read, but runs no ATS this pipeline ` +
            `supports (SuccessFactors and similar are not implemented)`;
        }
      } catch (err: unknown) {
        outcome.note = `could not read ${outcome.domain}: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
      continue;
    }

    outcome.findings = await probeConstructed(outcome.company, outcome.titles);
    // Capped here and nowhere else. A board answering with 600 roles does not
    // make the slug theirs.
    outcome.tier = outcome.findings.length > 0 ? "constructed" : "unresolved";
  }

  // ------------------------------------------------------------------ report

  const configuredOut = outcomes.filter((o) => o.tier === "configured");
  const linked = probed.filter((o) => o.tier === "employer-link");
  const guessed = probed.filter((o) => o.tier === "constructed");
  const unresolved = probed.filter((o) => o.tier === "unresolved");

  if (configuredOut.length > 0) {
    console.log(`Already configured — employers.ts reads these tonight:`);
    for (const o of configuredOut) {
      console.log(`  ${o.company} — ${o.titles.length} role(s) mentioned`);
    }
  }

  if (nearNames.length > 0) {
    console.log(`\nProbably already configured under a slightly different name:`);
    for (const o of nearNames) {
      console.log(`  ${o.company} — ${o.titles.length} role(s)\n      ${o.note}`);
    }
  }

  if (linked.length > 0) {
    console.log(
      `\nLINKED — the employer published this host themselves, and their own ` +
        `careers page names the board. Paste into profiles/${profile.slug}/employers.json:\n`,
    );
    for (const o of linked) {
      for (const f of o.findings) {
        console.log(
          `  ${o.company} via ${o.domain} -> ${f.provider}/${f.slug} ` +
            `(${f.postings} roles, board says "${f.boardName}")`,
        );
      }
    }
    console.log();
    console.log(
      JSON.stringify(
        linked.flatMap((o) =>
          o.findings.map(
            (f): EmployerSource => ({ company: f.boardName, ats: f.provider, slug: f.slug }),
          ),
        ),
        null,
        2,
      ),
    );
  }

  if (guessed.length > 0) {
    console.log(
      `\nGUESS — the slug was built from the company name and a board answered to ` +
        `it. That proves a board of that name exists, NOT that it is theirs. Check ` +
        `the name the board reports against the employer before pasting any of these:\n`,
    );
    // Corroborated first: a board that lists the very role the operator was
    // mailed is far quicker to confirm than one that merely answers to the name.
    const ranked = [...guessed].sort(
      (a, b) =>
        b.findings.reduce((n, f) => n + f.matchedTitles.length, 0) -
        a.findings.reduce((n, f) => n + f.matchedTitles.length, 0),
    );
    for (const o of ranked) {
      console.log(`  ${o.company}  [${[...o.sources].join(", ")}]`);
      for (const title of o.titles.slice(0, 3)) console.log(`      mentioned: ${title}`);
      for (const f of o.findings) {
        console.log(
          `      -> ${f.provider}/${f.slug} — ${f.postings} roles, board says "${f.boardName}"`,
        );
        for (const title of f.matchedTitles.slice(0, 3)) {
          console.log(`         CORROBORATED: this board lists "${title}", which you were mailed`);
        }
      }
    }
  }

  if (unresolved.length > 0) {
    console.log(`\nNo board found — reachable only through the aggregator that mailed them:`);
    for (const o of unresolved) {
      console.log(
        `  ${o.company} — ${o.titles.length} role(s)${o.note === undefined ? "" : ` (${o.note})`}`,
      );
    }
  }

  // Never a silent cap. A company dropped here looks identical to one that was
  // checked and found nothing, and the two mean opposite things.
  if (!offline && pending.length > probed.length) {
    console.log(
      `\n${pending.length - probed.length} more compan(ies) mentioned but not probed ` +
        `(--limit ${limit}). They are not "nothing found":`,
    );
    for (const o of pending.slice(limit)) {
      console.log(`  ${o.company} — ${o.titles.length} role(s)`);
    }
  }

  console.log(
    `\nNothing was written. Confirm a board, paste it into ` +
      `profiles/${profile.slug}/employers.json, then run: npm run employers -- --profile ${profile.slug}`,
  );
}

main().catch((err: unknown) => {
  console.error("alerts step failed:", err);
  process.exit(1);
});
