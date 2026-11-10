// Pipeline step 6 — work out who to send a follow-up to for one role.
//
// Deterministic, so it lives here rather than with the model: reading addresses
// out of an ad, asking DNS which domains accept mail, and combining a name with
// a naming convention are all mechanical. Nothing in this step requires
// judgement, and CLAUDE.md is explicit that mechanical work is code.
//
// The output is an evidence file, not an answer. Every candidate records where
// it came from and what was actually checked, and the ranking never lets a
// constructed address overtake one the employer published. That constraint is
// the same one the resume guardrails impose for the same reason: a plausible
// fabrication that looks like a finding is worse than an empty result, because
// the operator acts on it. An empty result here is a legitimate outcome and the
// dashboard says so plainly.
//
// Run:  npm run contacts -- --profile danny <job id>
//       npm run contacts -- --profile danny --all
//       npm run contacts -- --profile danny --sent-since 2
//       npm run contacts -- --verify jane.smith@acme.com.au
//
// Restraint, as with the scrapers: DNS lookups are cheap and go to the
// operator's own resolver, the provider is off by default, and the SMTP probe
// stays off unless it is deliberately turned on.

import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CONFIG } from "./config.js";
import { loadProfile, resolveSlug, stripProfileArgs, type Profile } from "./profile.js";
import { resolveProvider } from "./contact-provider.js";
import { readLedger, type LedgerEntry } from "./apply/ledger.js";
import { recruiterPosted } from "./role-families.js";
import { domainAcceptsMail, verifyAddress } from "./contact-verify.js";
import {
  domainMatchesCompany,
  domainOf,
  genericCandidates,
  guessDomains,
  harvestDomains,
  harvestEmails,
  harvestPeople,
  harvestPhones,
  isValidEmail,
  isWebmail,
  learnPattern,
  makeCandidate,
  patternCandidates,
  splitName,
  type HarvestedPerson,
  type NamePattern,
} from "./contact-sources.js";
import type {
  ContactAttempt,
  ContactCandidate,
  ContactReport,
  DomainCandidate,
  JobOpportunity,
  RawAd,
} from "./types.js";

/** How many constructed domains to keep after DNS has had its say. */
const MAX_CONSTRUCTED_DOMAINS = 2;
/** How many domains get pattern candidates built against them. */
const MAX_PATTERN_DOMAINS = 2;
/** Ceiling on DNS lookups per role, so a long company name cannot fan out. */
const MAX_DOMAIN_LOOKUPS = 40;
/** Concurrent DNS lookups. High enough to be quick, low enough to be polite. */
const DNS_CONCURRENCY = 8;

interface CorrespondenceEntry {
  direction?: unknown;
  from?: unknown;
  subject?: unknown;
  at?: unknown;
}

/**
 * Addresses that have already written about a role, read out of the
 * dashboard-owned correspondence log.
 *
 * Read-only here, exactly as cover-letter-edits.json is. This is the strongest
 * local source there is — an address that has already sent mail about this
 * application is not a guess about anything — and it is also what lets the
 * naming convention be learned rather than assumed.
 */
async function readCorrespondence(
  profile: Profile,
  jobId: string,
): Promise<{ email: string; subject: string; at: string }[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(profile.correspondenceFile, "utf8"));
  } catch {
    // No log is the normal state for a role nobody has written to yet.
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const entries = (parsed as Record<string, unknown>)[jobId];
  if (!Array.isArray(entries)) return [];

  const out: { email: string; subject: string; at: string }[] = [];
  for (const raw of entries as CorrespondenceEntry[]) {
    if (raw?.direction !== "received") continue;
    const from = typeof raw.from === "string" ? raw.from : "";
    // The field is free text, so an address is extracted from it rather than
    // assumed to be one: operators type "Jane Smith <jane@acme.com.au>".
    const match = from.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (!match) continue;
    const email = match[0].toLowerCase();
    if (!isValidEmail(email)) continue;
    out.push({
      email,
      subject: typeof raw.subject === "string" ? raw.subject : "",
      at: typeof raw.at === "string" ? raw.at : "",
    });
  }
  return out;
}

async function loadAd(profile: Profile, jobId: string): Promise<RawAd | null> {
  try {
    const parsed = JSON.parse(
      await readFile(join(profile.rawDir, `${jobId}.json`), "utf8"),
    ) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.body !== "string") return null;
    return parsed as RawAd;
  } catch {
    return null;
  }
}

async function loadEvaluation(profile: Profile, jobId: string): Promise<JobOpportunity | null> {
  try {
    return JSON.parse(
      await readFile(join(profile.jobsDir, `${jobId}.json`), "utf8"),
    ) as JobOpportunity;
  } catch {
    return null;
  }
}

/** Run an async mapper over a list with a fixed concurrency ceiling. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

interface DomainResolution {
  domains: DomainCandidate[];
  attempts: ContactAttempt[];
}

/**
 * Work out which mail domains belong to this employer.
 *
 * Observed domains come first and are not DNS-checked for ranking purposes —
 * an address printed in the ad is evidence whatever DNS says today. Constructed
 * domains are only kept when DNS confirms they accept mail, because a
 * constructed domain with no MX is a string, not a lead.
 */
async function resolveDomains(
  company: string,
  adBody: string,
  correspondence: { email: string }[],
): Promise<DomainResolution> {
  const observed = new Map<string, DomainCandidate>();
  const attempts: ContactAttempt[] = [];

  const note = (domain: string, origin: string, confidence: number): void => {
    const existing = observed.get(domain);
    if (existing && existing.confidence >= confidence) return;
    observed.set(domain, { domain, origin, mx: null, confidence });
  };

  for (const found of harvestEmails(adBody)) {
    const domain = domainOf(found.email);
    // A webmail address in an ad is a real contact and is harvested as one
    // elsewhere. It is not a company domain, and patterning other people's
    // addresses against gmail.com would be guessing at strangers.
    if (domain === "" || isWebmail(domain)) continue;
    note(domain, "read from an address printed in the ad", 95);
  }

  for (const entry of correspondence) {
    const domain = domainOf(entry.email);
    if (domain === "" || isWebmail(domain)) continue;
    note(domain, "the domain someone has already written to you from", 90);
  }

  for (const found of harvestDomains(adBody)) {
    // A linked domain that shares nothing with the employer's name is usually
    // somebody else's — a portal, a parent brand, an award scheme. It stays in
    // the list, because the operator may recognise it, but it is not treated as
    // the company's own domain and nothing is patterned against it by preference.
    const owned = domainMatchesCompany(found.domain, company);
    note(
      found.domain,
      owned
        ? "a web address in the ad that matches the company name"
        : "a web address in the ad, though it does not match the company name",
      owned ? 68 : 34,
    );
  }

  attempts.push({
    source: "domain",
    detail: "domains observed in the ad and in logged correspondence",
    found: observed.size,
  });

  // Only guess when nothing was observed. A company that printed its own domain
  // has already answered the question, and adding constructed alternatives to a
  // known answer only creates ways to be wrong.
  const guessed = observed.size > 0 ? [] : guessDomains(company).slice(0, MAX_DOMAIN_LOOKUPS);
  let kept = 0;
  if (guessed.length > 0) {
    const checks = await mapLimit(guessed, DNS_CONCURRENCY, async (candidate) => ({
      candidate,
      mx: await domainAcceptsMail(candidate.domain),
    }));
    for (const check of checks) {
      if (check.mx !== true) continue;
      if (kept >= MAX_CONSTRUCTED_DOMAINS) break;
      observed.set(check.candidate.domain, {
        domain: check.candidate.domain,
        origin: `${check.candidate.origin}, and it accepts mail`,
        mx: true,
        // Deliberately far below an observed domain. DNS confirms the domain
        // receives mail; it does not confirm the domain belongs to this company,
        // and plenty of unrelated businesses own the obvious name.
        confidence: 42,
      });
      kept += 1;
    }
    attempts.push({
      source: "domain",
      detail: `${guessed.length} domains constructed from "${company}" and checked for MX`,
      found: kept,
    });
  }

  const domains = [...observed.values()].sort((a, b) => b.confidence - a.confidence);

  // Fill in MX for the observed ones too, so the panel can warn about a domain
  // that does not accept mail rather than silently offering dead addresses.
  await mapLimit(
    domains.filter((d) => d.mx === null),
    DNS_CONCURRENCY,
    async (domain) => {
      domain.mx = await domainAcceptsMail(domain.domain);
    },
  );

  return { domains, attempts };
}

/**
 * Which naming convention this domain uses, if a real address proves one.
 *
 * Needs a real address AND the name of its owner, which is why it is tried
 * against harvested people: "jane.smith@acme.com.au" next to "contact Jane
 * Smith" establishes first.last for the whole domain. Without both halves this
 * returns null and the generator falls back to ranked priors.
 */
function inferPattern(
  domain: string,
  knownAddresses: string[],
  people: HarvestedPerson[],
): NamePattern | null {
  for (const email of knownAddresses) {
    if (domainOf(email) !== domain) continue;
    for (const person of people) {
      const pattern = learnPattern(email, person.name);
      if (pattern) return pattern;
    }
  }
  return null;
}

export interface DiscoverOptions {
  profile: Profile;
  jobId: string;
  /** Overrides config, for a one-off run that wants the probe. */
  smtpProbe?: boolean;
}

/**
 * Find contacts for one role and write the report.
 *
 * Returns null when there is nothing to work from — no ad on disk and no
 * evaluation — rather than writing an empty report that would read as "we looked
 * and there is nobody".
 */
export async function discoverContacts(options: DiscoverOptions): Promise<ContactReport | null> {
  const { profile, jobId } = options;
  const ad = await loadAd(profile, jobId);
  const evaluation = await loadEvaluation(profile, jobId);
  if (!ad && !evaluation) return null;

  const company = evaluation?.company ?? ad?.company ?? "";
  const body = ad?.body ?? "";
  const now = new Date().toISOString();
  const smtpProbe = options.smtpProbe ?? CONFIG.contacts.smtpProbe;

  const attempts: ContactAttempt[] = [];
  const candidates: ContactCandidate[] = [];
  const correspondence = await readCorrespondence(profile, jobId);

  // 1. What the ad actually printed. The only unqualified evidence in the file.
  const adEmails = body === "" ? [] : harvestEmails(body);
  const people = body === "" ? [] : harvestPeople(body, company);

  for (const found of adEmails) {
    // A person named in the same sentence as an address is that address's owner
    // far more often than not, but "far more often than not" is not knowledge —
    // so the name is attached only when the ad put them in the same breath, and
    // the quote below it shows the operator the sentence to judge for themselves.
    const nearby = people.find((p) => found.quote.includes(p.name));
    candidates.push(
      makeCandidate({
        jobId,
        email: found.email,
        domain: domainOf(found.email),
        source: "ad",
        confidence: 95,
        name: nearby?.name,
        role_title: nearby?.role_title,
        generic: GENERIC_LOCAL.test(found.email),
        evidence: {
          summary: "printed in the ad body",
          quote: found.quote,
          url: ad?.url,
        },
        now,
      }),
    );
  }
  attempts.push({
    source: "ad",
    detail:
      body === ""
        ? "the scraped ad is no longer on disk, so nothing could be read from it"
        : `read the ad body for addresses and named contacts (${people.length} ${people.length === 1 ? "person" : "people"} named)`,
    found: adEmails.length,
  });

  // 2. Anyone who has already written about this role.
  for (const entry of correspondence) {
    candidates.push(
      makeCandidate({
        jobId,
        email: entry.email,
        domain: domainOf(entry.email),
        source: "correspondence",
        confidence: 98,
        evidence: {
          summary: "has already written to you about this role",
          quote: entry.subject === "" ? undefined : `Subject: ${entry.subject}`,
        },
        now,
      }),
    );
  }
  attempts.push({
    source: "correspondence",
    detail: "addresses that have written to you about this role",
    found: correspondence.length,
  });

  // 3. Which domain is the employer's.
  const { domains, attempts: domainAttempts } = await resolveDomains(company, body, correspondence);
  attempts.push(...domainAttempts);

  // 4. A provider, if one is configured and has a domain to work with.
  const providerName = CONFIG.contacts.provider;
  const provider = resolveProvider(providerName);
  if (provider && domains.length > 0) {
    const result = await provider.lookup({
      jobId,
      domain: domains[0].domain,
      company,
      people: people.map((p) => ({ name: p.name, role_title: p.role_title })),
      now,
    });
    candidates.push(...result.candidates);
    attempts.push({
      source: "provider",
      detail: result.detail,
      found: result.candidates.length,
      error: result.error,
    });
  } else if (providerName !== "none") {
    attempts.push({
      source: "provider",
      detail:
        domains.length === 0
          ? `${providerName} was not called: no domain could be established for "${company}"`
          : `${providerName} is not available`,
      found: 0,
    });
  }

  // 5. Constructed addresses. Everything below this line is a guess and is
  //    labelled as one for the rest of its life.
  const known = [...adEmails.map((e) => e.email), ...correspondence.map((c) => c.email)];

  // Nobody needs a guess at an address they already have. The ad that names
  // "Lisa Duffy" and prints Lisa.Duffy1@ is the common case, and generating six
  // near-misses beneath the real thing buries it — worse, one of the six looks
  // like a tidier version of the address that actually works.
  const unaddressed = people.filter(
    (person) => !adEmails.some((found) => addressBelongsTo(found, person)),
  );
  const alreadyAddressed = people.length - unaddressed.length;

  // A domain the ad linked but that shares nothing with the employer's name is
  // ranked below this floor deliberately, and patterning staff addresses at
  // somebody else's domain is the one thing worse than finding nothing.
  const PATTERN_DOMAIN_FLOOR = 40;

  let constructed = 0;
  for (const domain of domains.slice(0, MAX_PATTERN_DOMAINS)) {
    if (domain.mx === false || domain.confidence < PATTERN_DOMAIN_FLOOR) continue;
    const pattern = inferPattern(domain.domain, known, people);
    for (const person of unaddressed) {
      const built = patternCandidates({
        jobId,
        person,
        domain,
        known: pattern,
        limit: CONFIG.contacts.maxPatternCandidates,
        now,
      });
      candidates.push(...built);
      constructed += built.length;
    }
  }
  attempts.push({
    source: "pattern",
    detail:
      people.length === 0
        ? "no contact person was named in the ad, so no addresses could be constructed for a person"
        : unaddressed.length === 0
          ? `every named contact already has a published address, so nothing was constructed`
          : `constructed addresses for ${unaddressed.length} named ${unaddressed.length === 1 ? "person" : "people"}` +
            (alreadyAddressed > 0
              ? ` (${alreadyAddressed} skipped — the ad printed their address)`
              : ""),
    found: constructed,
  });

  // Shared mailboxes, against the best domain only, and only when the ad did not
  // already print one. An ad that says "write to recruitment@" has answered this
  // question, and seven guesses underneath the answer are noise.
  const best = domains[0];
  const publishedGeneric = adEmails.some(
    (found) => domainOf(found.email) === best?.domain && GENERIC_LOCAL.test(found.email),
  );
  if (best && best.mx !== false && !publishedGeneric) {
    candidates.push(...genericCandidates(jobId, best, now));
  }

  // 6. Verify. Deduplicate first: verifying the same address once per source
  //    would triple the lookups and could report two different answers for one
  //    address depending on which row you happened to read.
  const unique = dedupe(candidates);
  const verified = await mapLimit(unique, 4, async (candidate) => {
    const result = await verifyAddress(candidate.email, smtpProbe);
    // A verification the provider already supplied is better evidence than an MX
    // lookup and is not overwritten by one. Only "unchecked" gets filled in.
    if (candidate.verification !== "unchecked" && result.verification === "mx_ok") {
      return candidate;
    }
    return { ...candidate, verification: result.verification, verified_at: now };
  });

  // A domain with no MX cannot receive mail, so every address at it is dead and
  // showing it would be offering the operator a guaranteed bounce.
  const deliverable = verified.filter((c) => c.verification !== "no_mx");
  const dropped = verified.length - deliverable.length;
  if (dropped > 0) {
    attempts.push({
      source: "domain",
      detail: "addresses discarded because their domain publishes no MX records",
      found: dropped,
    });
  }

  // What the ad printed beyond addresses (9 November 2026, W18): the people it
  // invited contact with, its phone numbers, and whether an agency placed it.
  // All three are read out of the ad and quoted; none is built.
  const phones = body === "" ? [] : harvestPhones(body);
  const report: ContactReport = {
    job_id: jobId,
    company,
    domains,
    candidates: rank(deliverable),
    attempted: attempts,
    generated_at: now,
    provider: provider ? provider.name : "none",
    people: people.map((p) => ({ name: p.name, role_title: p.role_title, quote: p.quote })),
    phones: phones.map((phone) => {
      const named = people.find((p) => phone.quote.includes(p.name));
      return { number: phone.number, name: named?.name, quote: phone.quote };
    }),
    recruiter_posted: recruiterPosted(company, body),
  };

  await mkdir(profile.contactsDir, { recursive: true });
  await writeFile(
    join(profile.contactsDir, `${jobId}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  return report;
}

/** Shared mailboxes, as a local part. Used to spot one the ad already printed. */
const GENERIC_LOCAL = /^(careers|jobs|recruitment|recruit|hr|info|admin|hiring|people|talent|talentacquisition|apply|applications)@/;

/**
 * Is this published address the one belonging to this named person?
 *
 * Two independent signals, either of which is enough. The local part carrying
 * both name parts catches Lisa.Duffy1@ against "Lisa Duffy" — the trailing digit
 * defeats an exact convention match but not this. The quote naming them catches
 * the case the ad states plainly and the local part does not, such as an
 * initials-only or nickname address.
 */
function addressBelongsTo(
  found: { email: string; quote: string },
  person: HarvestedPerson,
): boolean {
  const split = splitName(person.name);
  if (!split) return false;
  const local = found.email.slice(0, found.email.lastIndexOf("@")).toLowerCase().replace(/[^a-z]/g, "");
  if (split.last !== "" && local.includes(split.first) && local.includes(split.last)) return true;
  return found.quote.includes(person.name);
}

/** Source strength, highest first. Nothing may reorder these. */
const SOURCE_RANK: Record<ContactCandidate["source"], number> = {
  correspondence: 5,
  ad: 4,
  operator: 3,
  provider: 2,
  pattern: 1,
};

/**
 * One row per address, keeping the strongest source for each.
 *
 * The direction matters: an address that appears both in the ad and as a
 * constructed guess is an ad address that a guess happened to hit, not a guess
 * the ad happened to confirm. Keeping the weaker row would understate what is
 * known; keeping both would show the operator the same mailbox twice.
 */
function dedupe(candidates: ContactCandidate[]): ContactCandidate[] {
  const best = new Map<string, ContactCandidate>();
  for (const candidate of candidates) {
    const existing = best.get(candidate.email);
    if (!existing) {
      best.set(candidate.email, candidate);
      continue;
    }
    const better =
      SOURCE_RANK[candidate.source] > SOURCE_RANK[existing.source] ||
      (SOURCE_RANK[candidate.source] === SOURCE_RANK[existing.source] &&
        candidate.confidence > existing.confidence);
    if (better) {
      // Carry across a name the weaker row had and the stronger one lacks: the
      // source ranking is about the address, and dropping a name nobody
      // disputes would lose information for no reason.
      best.set(candidate.email, {
        ...candidate,
        name: candidate.name ?? existing.name,
        role_title: candidate.role_title ?? existing.role_title,
      });
    } else if (!existing.name && candidate.name) {
      best.set(candidate.email, { ...existing, name: candidate.name });
    }
  }
  return [...best.values()];
}

/** Source first, then confidence. A guess never sorts above published evidence. */
function rank(candidates: ContactCandidate[]): ContactCandidate[] {
  return [...candidates].sort((a, b) => {
    const bySource = SOURCE_RANK[b.source] - SOURCE_RANK[a.source];
    if (bySource !== 0) return bySource;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.email.localeCompare(b.email);
  });
}

/** Every role with an evaluation on disk. */
async function listJobIds(profile: Profile): Promise<string[]> {
  try {
    const files = await readdir(profile.jobsDir);
    return files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  } catch {
    return [];
  }
}

/** A job id as the server's `isSafeJobId` accepts one. Anything else is never joined into a path. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

const DAY_MS = 86_400_000;

/**
 * The roles the ledger records as sent in the last `days` days, with the newest
 * send for each id (9 November 2026, W18).
 *
 * The note to the recruiter is drafted the day an application goes, from what
 * the ad printed, and until then contacts were read only when somebody pressed
 * the button on a role's page. This is the cheapest way to have them for the
 * roles that just went: no model, no provider beyond what config already says,
 * the same discovery as the button. An id the server would refuse, and an
 * imported id with no ad behind it, are left out rather than joined into a path.
 */
export function sentSince(entries: readonly LedgerEntry[], days: number, now: Date): { jobId: string; sentAt: string }[] {
  const cutoff = now.getTime() - days * DAY_MS;
  const newest = new Map<string, string>();
  for (const entry of entries) {
    const id = entry.job_id;
    if (typeof id !== "string" || !SAFE_JOB_ID.test(id)) continue;
    const at = Date.parse(entry.submitted_at);
    if (Number.isNaN(at) || at < cutoff) continue;
    const held = newest.get(id);
    if (held === undefined || Date.parse(held) < at) newest.set(id, entry.submitted_at);
  }
  return [...newest].map(([jobId, sentAt]) => ({ jobId, sentAt })).sort((a, b) => a.jobId.localeCompare(b.jobId));
}

/** When this role's report was last written, or null when there is none. */
async function reportWrittenAt(profile: Profile, jobId: string): Promise<number | null> {
  try {
    return (await stat(join(profile.contactsDir, `${jobId}.json`))).mtimeMs;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const slug = resolveSlug();

  // A one-off verification, used by the dashboard's per-address recheck. Prints
  // JSON so the caller does not have to parse prose.
  const verifyIndex = argv.indexOf("--verify");
  if (verifyIndex >= 0) {
    const email = argv[verifyIndex + 1] ?? "";
    if (!isValidEmail(email)) {
      console.error(`not a valid address: ${email}`);
      process.exitCode = 1;
      return;
    }
    const probe = argv.includes("--probe") || CONFIG.contacts.smtpProbe;
    const result = await verifyAddress(email, probe);
    console.log(JSON.stringify({ email, ...result }));
    return;
  }

  const profile = await loadProfile(slug);
  const all = argv.includes("--all");
  const sinceIndex = argv.indexOf("--sent-since");
  let ids: string[];
  if (sinceIndex >= 0) {
    const days = Number(argv[sinceIndex + 1]);
    if (!Number.isFinite(days) || days <= 0 || days > 60) {
      console.error(`--sent-since takes a number of days from 1 to 60, not "${argv[sinceIndex + 1] ?? ""}"`);
      process.exitCode = 1;
      return;
    }
    // Strict: a ledger that will not read stops here rather than reading as
    // "nothing was sent", which would quietly leave every note undrafted.
    const ledger = await readLedger(dirname(profile.contactsDir));
    const recent = sentSince(ledger.entries, days, new Date());
    ids = [];
    for (const { jobId, sentAt } of recent) {
      const written = await reportWrittenAt(profile, jobId);
      // A report written after the send already read the ad as it stood.
      if (written !== null && written >= Date.parse(sentAt)) continue;
      ids.push(jobId);
    }
    console.log(
      `[contacts] ${recent.length} role${recent.length === 1 ? "" : "s"} sent in the last ${days} day${days === 1 ? "" : "s"}, ` +
        `${ids.length} without a report written since`,
    );
    if (ids.length === 0) return;
  } else {
    ids = all ? await listJobIds(profile) : argv.filter((arg) => !arg.startsWith("--"));
  }

  if (ids.length === 0) {
    console.error(
      "usage: npm run contacts -- --profile <slug> <job id> [...]\n" +
        "       npm run contacts -- --profile <slug> --all\n" +
        "       npm run contacts -- --verify <address>",
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `[contacts] profile ${profile.slug}, ${ids.length} role${ids.length === 1 ? "" : "s"}, ` +
      `provider ${CONFIG.contacts.provider}, SMTP probe ${CONFIG.contacts.smtpProbe ? "on" : "off"}`,
  );

  let failures = 0;
  for (const jobId of ids) {
    try {
      const report = await discoverContacts({ profile, jobId });
      if (!report) {
        console.warn(`[contacts] ${jobId}: no ad and no evaluation on disk, skipped`);
        failures += 1;
        continue;
      }
      const published = report.candidates.filter(
        (c) => c.source === "ad" || c.source === "correspondence",
      ).length;
      console.log(
        `[contacts] ${jobId}: ${report.candidates.length} candidate${report.candidates.length === 1 ? "" : "s"} ` +
          `(${published} published, ${report.candidates.length - published} constructed or provider-supplied)`,
      );
    } catch (err: unknown) {
      console.error(`[contacts] ${jobId} failed:`, err);
      failures += 1;
    }
  }

  // A run where every role failed exits non-zero so a nightly wrapper notices;
  // a partial failure is reported and does not fail the batch, matching how the
  // scrapers treat an ad they could not read.
  if (failures === ids.length) process.exitCode = 1;
}

// Run only as a script, so the tests can import the functions. Until 9
// November 2026 this ran on import, and importing the file ran discovery.
if (/[\\/]contacts\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("contacts failed:", err);
    process.exitCode = 1;
  });
}
