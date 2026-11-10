// Speculative approaches: the employers worth a short letter, the address each
// published for hiring, and the letter, built and never written.
//
//   npm run speculative-targets -- --profile <slug> [--force] [--dry-run]
//
// W18 part 3 of docs/seeker-combined-spec.md and workflow J11 (9 November
// 2026). Danny sends up to five a week himself; the To do page picks them
// (server/src/speculative.ts). This step finds the candidates and writes
// `sync/<slug>/speculative-targets.json`. It sends nothing, writes no draft
// anywhere but that file, and calls no model.
//
// ## Who is a candidate
//
// An employer with a role in his four fields (software, data, insurance,
// finance, by `classifyRole`) first seen on the board in the last 90 days,
// and every employer `employers.json` or `programmes.json` names. Keyed by the
// ledger's `companyKey`; a name of only generic words, a nameless advertiser
// and a recruitment business are nobody to write to and are left out.
//
// ## Where the address comes from, and only from there
//
// The employer's own site, and only a host already established as the
// employer's: a page `research/employer-facts.ts` verified a quote on (it
// keeps a fact only from a page the employer-host rule accepts), or a domain
// `employers.json` or `programmes.json` names for it. Each is asked again of
// `hostNamesEmployer` here. No such host, no target: nothing constructs one
// from a name. Danny decided on 9 November 2026 that a speculative letter goes
// only to an address the employer published on its own site, never to one in
// a SEEK ad and never to a constructed or provider address.
//
// The home page, `/careers`, `/contact` and `/contact-us` are read, robots.txt
// first, through the guarded fetch (every hop resolved and checked, a private
// address refused), one request per host every `REQUEST_DELAY_MS`. At most 20
// employers are read a run, and each at most once every 30 days, remembered
// in the output file. Only a `mailto:` link counts, never an address in the
// page text, and only one on the employer's registered domain or under it.
// A local part must be a shared mailbox's (careers, graduates, talent,
// recruitment, hr, jobs, people, or a general one such as info or hello);
// anything else may be a person's, and a cold letter to a person who never
// published themselves for it is not sent. A plus-tag is refused too.
//
// ## The letter is assembled, not written
//
// A speculative letter has no role, so the letter door's checks (which rest on
// a scored evaluation) cannot run on it. So it is built the way `outreach.ts`
// builds a follow-up, and composes nothing. Every part is one of:
//
//   - scaffolding defined once below, which says nothing about him;
//   - a line of his USER.md, verbatim: the `Resume summary` written for the
//     employer's family where there is one, else the general one, and at most
//     two paid roles' `Role:` lines (blocks placed under EXPERIENCE, available
//     and not on the leave-off list, his family's first);
//   - one sentence the employer published, verbatim, from a fact
//     `employer-facts` verified on the employer's own page, with no figure in
//     it (the rule `research/for-writers.ts` applies).
//
// Every quote is introduced by a colon and never spliced into a sentence. A
// `[PLACEHOLDER]` in a needed line, or no summary, or no name or address to
// sign with, is no letter, said by name. `letter.parts` keeps which kind each
// piece is, so the page can show it and a test can check it.
//
// ## What it never does
//
// It reads none of his imported connections, writes no ledger and no outreach record, and
// fetches nothing but the four pages and robots.txt of a host already
// established as the employer's. A record that will not parse stops the run;
// only a missing file is an empty one, because read as empty it would read
// every employer's site again tomorrow.

import { lookup as dnsLookup } from "node:dns/promises";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { NAMELESS_EMPLOYER, companyKey } from "./apply/ledger.js";
import { writeFileAtomic } from "./atomic-write.js";
import { createPinnedFetch, guardedFetch, robotsAllow, type FetchDeps } from "./extract/guarded-fetch.js";
import { REQUEST_DELAY_MS, sleep } from "./extract/http.js";
import { OPT_OUT_LINE, senderFromProfile, type Sender } from "./followups.js";
import { statesFigure } from "./land/letter-numbers.js";
import { SYNC_DIR } from "./paths.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { loadProgrammes, type ProgrammeEntry } from "./programme-watch.js";
import { distinctiveTokens, hostNamesEmployer, registeredDomain } from "./research-company.js";
import { employerResearchable, loadVerifiedFacts, speaksInFirstPerson, throttledPerHost } from "./research/employer-facts.js";
import type { EmployerFacts } from "./research/types.js";
import { classifyRole, type RoleFamilyId } from "./role-families.js";
import { loadProfileIndex, type ProfileIndex } from "./scoring/profile-index.js";
import { sydneyToday } from "./unsw-employability.js";

export const TARGETS_FILE = "speculative-targets.json";

/** His four fields. Not the policy's `onlyFamilies`, which holds client and operations too. */
export const SPECULATIVE_FAMILIES: readonly RoleFamilyId[] = ["software", "data", "insurance", "finance"];

/** How far back the board is read for employers in his fields. */
export const BOARD_WINDOW_DAYS = 90;

/** How long an employer's pages are not read again. */
export const REVISIT_DAYS = 30;

/** The most employers whose pages are read in one run. */
export const MAX_EMPLOYERS_PER_RUN = 20;

/** The step does its work once a week; a run inside this many days of the last one skips. */
export const RUN_EVERY_DAYS = 6.5;

/** The pages read on an employer's site, in order. */
export const PAGES: readonly string[] = ["/", "/careers", "/contact", "/contact-us"];

const DAY_MS = 86_400_000;
const PLACEHOLDER = /\[[A-Z0-9_]+\]/;

// --- the scaffolding ---------------------------------------------------------

/**
 * Every fixed piece of a letter, for one employer. Nothing here says anything
 * about him, and nothing here holds a figure. Changing a line here changes
 * every letter, so it is held by a test.
 */
export function scaffolding(employer: string): {
  greeting: string;
  ask: string;
  quoteBefore: string;
  quoteAfter: string;
  summaryBefore: string;
  rolesBefore: string;
  lineBreak: string;
  close: string;
  optOut: string;
  signOff: string;
  subject: string;
} {
  return {
    greeting: `Hello ${employer} team,`,
    ask: `I am writing to ask whether you would be open to a short conversation about graduate or junior opportunities at ${employer}.`,
    quoteBefore: 'Your website says: "',
    quoteAfter: '"',
    summaryBefore: "A little about me: ",
    rolesBefore: "Paid roles I have held:",
    lineBreak: "\n",
    close: "I am not asking about a particular vacancy, and I would be glad to talk whenever suits you.",
    optOut: OPT_OUT_LINE,
    signOff: "Kind regards,",
    subject: `Graduate and junior opportunities at ${employer}`,
  };
}

// --- shapes ------------------------------------------------------------------

export type CandidateSource = "board" | "employers.json" | "programmes.json";
export type SiteSource = "employer-facts" | "employers.json" | "programmes.json";

/** One employer to consider. */
export interface Candidate {
  key: string;
  employer: string;
  /** The in-field family most of its roles were in; null when it has none on the board. */
  family: RoleFamilyId | null;
  /** In-field roles first seen in the window. */
  in_field_roles: number;
  /** When the newest of them was first seen. */
  last_seen: string | null;
  sources: CandidateSource[];
  /** A domain employers.json gives it, unchecked. */
  domain: string | null;
  /** A programme page programmes.json gives it, unchecked. */
  programme_url: string | null;
}

export interface Site {
  origin: string;
  host: string;
  /** The domain an address must be on, or under. */
  registered: string;
  from: SiteSource;
}

export interface PageCheck {
  url: string;
  outcome: "read" | "robots" | "failed" | "left-site";
  why: string;
  /** Addresses on the page that were kept. */
  kept: number;
}

export interface FoundAddress {
  email: string;
  /** The page it was linked from, as it was read. */
  page_url: string;
  /** Sydney day it was found. */
  found_on: string;
  /** A hiring mailbox (careers, graduates, talent ...) rather than a general one. */
  hiring: boolean;
}

export interface RefusedAddress {
  email: string;
  page_url: string;
  why: string;
}

export interface EmployerQuote {
  fact_id: string;
  quote: string;
  url: string;
  researched_at: string;
}

export interface LetterPart {
  kind: "scaffold" | "record" | "employer";
  text: string;
  /** For a record part: the USER.md field or block it is from. For an employer part: the page. */
  from?: string;
}

export interface SpeculativeLetter {
  subject: string;
  /** Greeting, body and sign-off, each the concatenation of its parts. */
  paragraphs: string[];
  parts: LetterPart[][];
  /** The blocks whose Role lines it quotes. */
  source_of_truth_blocks: string[];
}

export interface SpeculativeTarget {
  employer_key: string;
  employer: string;
  family: RoleFamilyId | null;
  in_field_roles: number;
  last_seen: string | null;
  sources: CandidateSource[];
  /** A candidate on the latest run; false for one remembered only for its last check. */
  candidate: boolean;
  site: Site | null;
  /** When its pages were last read. Null until they have been. */
  checked_at: string | null;
  pages: PageCheck[];
  address: FoundAddress | null;
  refused_addresses: RefusedAddress[];
  quote: EmployerQuote | null;
  letter: SpeculativeLetter | null;
  /** Why it is not ready: no site, no address, no letter. Null when it is. */
  why: string | null;
}

export interface TargetsRecord {
  version: 1;
  /** When the step last did its work. */
  generated_at: string | null;
  targets: SpeculativeTarget[];
}

// --- the record --------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(err: unknown): boolean {
  return isRecord(err) && err.code === "ENOENT";
}

function str(value: unknown, where: string): string {
  if (typeof value !== "string") throw new Error(`${where} is not text`);
  return value;
}

function strOrNull(value: unknown, where: string): string | null {
  return value === null ? null : str(value, where);
}

const SITE_SOURCES: readonly SiteSource[] = ["employer-facts", "employers.json", "programmes.json"];

function coerceSite(raw: unknown, where: string): Site | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);
  const from = str(raw.from, `${where}.from`);
  if (!(SITE_SOURCES as readonly string[]).includes(from)) throw new Error(`${where}.from is not a known source`);
  return { origin: str(raw.origin, `${where}.origin`), host: str(raw.host, `${where}.host`), registered: str(raw.registered, `${where}.registered`), from: from as SiteSource };
}

function coerceAddress(raw: unknown, where: string): FoundAddress | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);
  return { email: str(raw.email, `${where}.email`), page_url: str(raw.page_url, `${where}.page_url`), found_on: str(raw.found_on, `${where}.found_on`), hiring: raw.hiring === true };
}

function coerceTarget(raw: unknown, where: string): SpeculativeTarget {
  if (!isRecord(raw)) throw new Error(`${where} is not an object`);
  const pages = raw.pages;
  const refused = raw.refused_addresses;
  if (!Array.isArray(pages) || !Array.isArray(refused) || !Array.isArray(raw.sources)) {
    throw new Error(`${where} has no pages, refused addresses or sources`);
  }
  return {
    employer_key: str(raw.employer_key, `${where}.employer_key`),
    employer: str(raw.employer, `${where}.employer`),
    family: strOrNull(raw.family ?? null, `${where}.family`) as RoleFamilyId | null,
    in_field_roles: typeof raw.in_field_roles === "number" ? raw.in_field_roles : 0,
    last_seen: strOrNull(raw.last_seen ?? null, `${where}.last_seen`),
    sources: raw.sources.filter((s): s is CandidateSource => s === "board" || s === "employers.json" || s === "programmes.json"),
    candidate: raw.candidate === true,
    site: coerceSite(raw.site, `${where}.site`),
    checked_at: strOrNull(raw.checked_at ?? null, `${where}.checked_at`),
    pages: pages.map((p, i): PageCheck => {
      if (!isRecord(p)) throw new Error(`${where}.pages[${String(i)}] is not an object`);
      return {
        url: str(p.url, `${where}.pages[${String(i)}].url`),
        outcome: str(p.outcome, `${where}.pages[${String(i)}].outcome`) as PageCheck["outcome"],
        why: str(p.why, `${where}.pages[${String(i)}].why`),
        kept: typeof p.kept === "number" ? p.kept : 0,
      };
    }),
    address: coerceAddress(raw.address, `${where}.address`),
    refused_addresses: refused.map((r, i): RefusedAddress => {
      if (!isRecord(r)) throw new Error(`${where}.refused_addresses[${String(i)}] is not an object`);
      return { email: str(r.email, `${where}.refused.email`), page_url: str(r.page_url, `${where}.refused.page_url`), why: str(r.why, `${where}.refused.why`) };
    }),
    // Rebuilt every run from USER.md and the facts as they stand, so not read back.
    quote: null,
    letter: null,
    why: strOrNull(raw.why ?? null, `${where}.why`),
  };
}

/** The record from its text. Throws on anything that is not one. */
export function parseTargetsRecord(text: string, where: string): TargetsRecord {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where} will not parse (${err instanceof Error ? err.message : String(err)}); it is not treated as empty`);
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.targets)) {
    throw new Error(`${where} is not a speculative-targets record; it is not treated as empty`);
  }
  return {
    version: 1,
    generated_at: strOrNull(raw.generated_at ?? null, `${where}.generated_at`),
    targets: raw.targets.map((t, i) => coerceTarget(t, `${where}.targets[${String(i)}]`)),
  };
}

/** The record on disk. Only a missing file is empty. */
export async function readTargetsRecord(file: string): Promise<TargetsRecord> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return { version: 1, generated_at: null, targets: [] };
    throw new Error(`${file} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  return parseTargetsRecord(text, file);
}

// --- candidates --------------------------------------------------------------

/** What this step reads of an evaluation on the board. */
export interface BoardRow {
  company: string;
  job_title: string;
  /** `scraped_at`, else `date_found`. */
  first_seen: string;
}

/** An employer worth writing to by name: not generic, not nameless, not an agency. */
export function namesSomebody(company: string): boolean {
  const key = companyKey(company);
  if (key === "" || NAMELESS_EMPLOYER.test(key)) return false;
  if (distinctiveTokens(company).length === 0) return false;
  return employerResearchable(company, "").researchable;
}

export interface CandidateInputs {
  board: readonly BoardRow[];
  /** Companies employers.json lists, with the domain an entry gives, if any. */
  employers: ReadonlyArray<{ company: string; domain: string | null }>;
  programmes: readonly ProgrammeEntry[];
  now: Date;
}

/** Every candidate, by employer key. */
export function candidatesFrom(input: CandidateInputs): Candidate[] {
  const cutoff = input.now.getTime() - BOARD_WINDOW_DAYS * DAY_MS;
  const byKey = new Map<string, Candidate & { counts: Map<RoleFamilyId, number> }>();
  const entry = (company: string): (Candidate & { counts: Map<RoleFamilyId, number> }) | null => {
    if (!namesSomebody(company)) return null;
    const key = companyKey(company);
    let found = byKey.get(key);
    if (found === undefined) {
      found = { key, employer: company.trim(), family: null, in_field_roles: 0, last_seen: null, sources: [], domain: null, programme_url: null, counts: new Map() };
      byKey.set(key, found);
    }
    return found;
  };
  const addSource = (c: Candidate, s: CandidateSource): void => {
    if (!c.sources.includes(s)) c.sources.push(s);
  };
  for (const row of input.board) {
    const at = Date.parse(row.first_seen);
    if (Number.isNaN(at) || at < cutoff || at > input.now.getTime() + DAY_MS) continue;
    const family = classifyRole(row.job_title, row.company).family?.id ?? null;
    if (family === null || !SPECULATIVE_FAMILIES.includes(family)) continue;
    const c = entry(row.company);
    if (c === null) continue;
    addSource(c, "board");
    c.in_field_roles += 1;
    c.counts.set(family, (c.counts.get(family) ?? 0) + 1);
    if (c.last_seen === null || Date.parse(c.last_seen) < at) {
      c.last_seen = row.first_seen;
      // The name as its newest role gives it.
      c.employer = row.company.trim();
    }
  }
  for (const e of input.employers) {
    const c = entry(e.company);
    if (c === null) continue;
    addSource(c, "employers.json");
    if (c.domain === null && e.domain !== null) c.domain = e.domain;
  }
  for (const p of input.programmes) {
    const c = entry(p.employer);
    if (c === null) continue;
    addSource(c, "programmes.json");
    if (c.programme_url === null) c.programme_url = p.url;
  }
  const out: Candidate[] = [];
  for (const c of byKey.values()) {
    let best: RoleFamilyId | null = null;
    let most = 0;
    // Ties go to the earlier of his fields, so the answer does not depend on read order.
    for (const family of SPECULATIVE_FAMILIES) {
      const n = c.counts.get(family) ?? 0;
      if (n > most) {
        most = n;
        best = family;
      }
    }
    out.push({
      key: c.key,
      employer: c.employer,
      family: best,
      in_field_roles: c.in_field_roles,
      last_seen: c.last_seen,
      sources: c.sources,
      domain: c.domain,
      programme_url: c.programme_url,
    });
  }
  return out.sort((a, b) => b.in_field_roles - a.in_field_roles || a.key.localeCompare(b.key));
}

// --- the site ----------------------------------------------------------------

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function siteAt(host: string, employer: string, from: SiteSource): Site | null {
  if (!hostNamesEmployer(host, employer)) return null;
  const registered = registeredDomain(host);
  if (registered === null) return null;
  return { origin: `https://${host}`, host, registered, from };
}

/**
 * The employer's own site, or null. Only a host already established as the
 * employer's, asked of the employer-host rule again: the commonest host of
 * the web facts research verified, else a domain employers.json gives, else
 * the host of a programme page programmes.json gives.
 */
export function siteFor(candidate: Candidate, facts: EmployerFacts | null): Site | null {
  const tally = new Map<string, number>();
  for (const fact of facts?.facts ?? []) {
    if (fact.source !== "web") continue;
    const host = hostOf(fact.url);
    if (host === null || !hostNamesEmployer(host, candidate.employer)) continue;
    tally.set(host, (tally.get(host) ?? 0) + 1);
  }
  const ranked = [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [host] of ranked) {
    const site = siteAt(host, candidate.employer, "employer-facts");
    if (site !== null) return site;
  }
  if (candidate.domain !== null) {
    const host = hostOf(candidate.domain);
    const site = host === null ? null : siteAt(host, candidate.employer, "employers.json");
    if (site !== null) return site;
  }
  if (candidate.programme_url !== null) {
    const host = hostOf(candidate.programme_url);
    const site = host === null ? null : siteAt(host, candidate.employer, "programmes.json");
    if (site !== null) return site;
  }
  return null;
}

// --- addresses ---------------------------------------------------------------

/** Local-part words of a hiring mailbox, preferred. */
const HIRING_WORDS: ReadonlySet<string> = new Set([
  "careers", "career", "graduate", "graduates", "grad", "grads", "talent", "recruit", "recruitment", "recruiting",
  "hr", "jobs", "job", "people", "hiring", "employment", "internship", "internships", "earlycareers", "acquisition",
  "culture", "peopleandculture", "talentacquisition", "humanresources", "human", "resources", "work", "joinus", "join",
]);

/** Local-part words of a general shared mailbox: kept when there is no hiring one. */
const GENERAL_WORDS: ReadonlySet<string> = new Set([
  "info", "hello", "hi", "enquiries", "enquiry", "inquiries", "inquiry", "contact", "contactus", "admin", "office",
  "reception", "team", "general", "mail", "us",
]);

/** Words that join a shared mailbox's name ("people.and.culture", "careers-au"). */
const JOINING_WORDS: ReadonlySet<string> = new Set(["and", "au", "aus", "australia", "sydney", "nsw", "anz", "early"]);

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Every address in a page's `mailto:` links, lower case, each once, in page order. */
export function mailtoAddresses(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']\s*mailto:([^"'?#]*)/gi)) {
    let value = m[1] ?? "";
    try {
      value = decodeURIComponent(value);
    } catch {
      // A malformed escape: read it as written, and the address check decides.
    }
    for (const part of value.split(/[,;]/)) {
      const email = part
        .replace(/&amp;/g, "&")
        .replace(/&#64;|&#x40;/gi, "@")
        .trim()
        .toLowerCase();
      if (email !== "" && !out.includes(email)) out.push(email);
    }
  }
  return out;
}

/**
 * Whether an address may be written to, and whether it is a hiring mailbox.
 * Only one on the employer's registered domain or under it, with no plus-tag,
 * whose local part is a shared mailbox's name: anything else may be a person.
 */
export function judgeAddress(email: string, registered: string): { ok: true; hiring: boolean } | { ok: false; why: string } {
  if (!EMAIL.test(email)) return { ok: false, why: "not an address" };
  const [local = "", domain = ""] = email.split("@");
  if (!(domain === registered || domain.endsWith(`.${registered}`))) {
    return { ok: false, why: `on ${domain}, not the employer's own domain ${registered}` };
  }
  if (local.includes("+")) return { ok: false, why: "a plus-tagged address" };
  const words = local.split(/[._-]+/).filter((w) => w !== "");
  const joined = words.join("");
  const known = (w: string): boolean => HIRING_WORDS.has(w) || GENERAL_WORDS.has(w) || JOINING_WORDS.has(w);
  const whole = HIRING_WORDS.has(joined) || GENERAL_WORDS.has(joined);
  if (!whole && (words.length === 0 || !words.every(known) || words.every((w) => JOINING_WORDS.has(w)))) {
    return { ok: false, why: "may be a person's address, not a shared mailbox" };
  }
  return { ok: true, hiring: HIRING_WORDS.has(joined) || words.some((w) => HIRING_WORDS.has(w)) };
}

/**
 * `deps` with each origin's robots.txt fetched once: `robotsAllow` asks for it
 * before every page, and four pages need one answer, not four requests. The
 * same text and status are handed back each time, so the verdict is the one
 * `robotsAllow` would reach anyway.
 */
export function robotsOnce(deps: FetchDeps): FetchDeps {
  const cache = new Map<string, Promise<{ status: number; headers: Headers; body: string }>>();
  return {
    lookup: deps.lookup,
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!/^https?:\/\/[^/]+\/robots\.txt$/i.test(url)) return deps.fetch(input, init);
      let held = cache.get(url);
      if (held === undefined) {
        held = deps.fetch(input, init).then(async (r) => ({ status: r.status, headers: r.headers, body: r.status >= 300 && r.status < 400 ? "" : await r.text() }));
        cache.set(url, held);
      }
      const { status, headers, body } = await held;
      return new Response(status === 204 || status === 304 || (status >= 300 && status < 400) ? null : body, { status, headers });
    },
  };
}

export interface AddressSearch {
  pages: PageCheck[];
  address: FoundAddress | null;
  refused: RefusedAddress[];
}

/**
 * Read the site's pages for an address, robots.txt first, through the guard.
 * Stops at the first page with a hiring mailbox; otherwise the first general
 * one found is kept. A result, never a throw.
 */
export async function findAddress(site: Site, employer: string, given: FetchDeps | undefined, now: Date): Promise<AddressSearch> {
  const deps = given === undefined ? undefined : robotsOnce(given);
  const pages: PageCheck[] = [];
  const refused: RefusedAddress[] = [];
  let general: FoundAddress | null = null;
  const day = sydneyToday(now);
  for (const path of PAGES) {
    const url = `${site.origin}${path}`;
    const allowed = await robotsAllow(url, deps);
    if (!allowed.ok) {
      pages.push({ url, outcome: "robots", why: allowed.why, kept: 0 });
      continue;
    }
    const page = await guardedFetch(url, deps);
    if (!page.ok) {
      pages.push({ url, outcome: "failed", why: page.why, kept: 0 });
      continue;
    }
    const landed = hostOf(page.finalUrl);
    if (landed === null || !hostNamesEmployer(landed, employer)) {
      pages.push({ url, outcome: "left-site", why: `redirected to ${landed ?? page.finalUrl}, which is not the employer's`, kept: 0 });
      continue;
    }
    if (new URL(page.finalUrl).origin !== site.origin) {
      const again = await robotsAllow(page.finalUrl, deps);
      if (!again.ok) {
        pages.push({ url, outcome: "robots", why: `after a redirect to ${landed}: ${again.why}`, kept: 0 });
        continue;
      }
    }
    let kept = 0;
    let hiring: FoundAddress | null = null;
    for (const email of mailtoAddresses(page.text)) {
      const verdict = judgeAddress(email, site.registered);
      if (!verdict.ok) {
        if (!refused.some((r) => r.email === email)) refused.push({ email, page_url: page.finalUrl, why: verdict.why });
        continue;
      }
      kept += 1;
      const found: FoundAddress = { email, page_url: page.finalUrl, found_on: day, hiring: verdict.hiring };
      if (verdict.hiring && hiring === null) hiring = found;
      if (!verdict.hiring && general === null) general = found;
    }
    pages.push({ url, outcome: "read", why: kept === 0 ? "read; no address kept" : `read; ${String(kept)} address(es) kept`, kept });
    if (hiring !== null) return { pages, address: hiring, refused };
  }
  return { pages, address: general, refused };
}

// --- the letter --------------------------------------------------------------

/** The lines of his record a letter may quote, chosen for one employer. */
export interface RecordLines {
  summary: { label: string; text: string } | null;
  roles: Array<{ block_id: string; text: string }>;
}

/**
 * The summary for the employer's family where USER.md has one, else the
 * general one; and at most two paid roles' Role lines: blocks placed under
 * EXPERIENCE (whatever their id says: danny's predate the `block:work-`
 * prefix), available, not on the leave-off list, his family's roles first and
 * then in the order USER.md holds them.
 */
export function recordLinesFor(index: Pick<ProfileIndex, "blocks" | "leaveOff" | "resumeSummary" | "resumeSummaries">, family: RoleFamilyId | null): RecordLines {
  const own = family === null ? undefined : index.resumeSummaries.get(family);
  const summary =
    own !== undefined && own.trim() !== ""
      ? { label: `Resume summary, for ${family ?? ""} roles`, text: own }
      : index.resumeSummary.trim() !== ""
        ? { label: "Resume summary", text: index.resumeSummary }
        : null;
  const paid = index.blocks.filter((b) => b.section === "experience" && b.available && !index.leaveOff.has(b.id) && b.role.trim() !== "");
  const ranked = paid
    .map((b, i) => ({ b, i, match: family !== null && classifyRole(b.role.split(/\s[—–-]\s/)[0] ?? b.role).family?.id === family }))
    .sort((x, y) => Number(y.match) - Number(x.match) || x.i - y.i)
    .slice(0, 2);
  return { summary, roles: ranked.map(({ b }) => ({ block_id: b.id, text: b.role })) };
}

/**
 * The employer's own sentence a letter may carry: the first fact research
 * verified on a page of the employer's (asked of the host rule again) on the
 * site the address came from (its registered domain or under it), with no
 * figure, no first person and no quotation mark in it. A fact on another of
 * the employer's domains is not used: the page would show the letter quoting
 * a site the address did not come from, and the server leaves such a card off.
 */
export function quoteFor(facts: EmployerFacts | null, employer: string, registered: string): EmployerQuote | null {
  if (facts === null || !facts.researchable) return null;
  for (const fact of facts.facts) {
    if (fact.source !== "web") continue;
    const host = hostOf(fact.url);
    if (host === null || !hostNamesEmployer(host, employer)) continue;
    if (!(host === registered || host.endsWith(`.${registered}`))) continue;
    const quote = fact.quote.trim();
    if (quote === "" || quote.length > 400 || /["\n]/.test(quote)) continue;
    if (statesFigure(quote) || speaksInFirstPerson(quote)) continue;
    return { fact_id: fact.id, quote, url: fact.url, researched_at: facts.researched_at };
  }
  return null;
}

/** The letter, or why there is none. Every part is scaffolding, his record verbatim, or the employer's words verbatim. */
export function buildSpeculativeLetter(input: {
  employer: string;
  lines: RecordLines;
  quote: EmployerQuote | null;
  sender: Sender;
}): { letter: SpeculativeLetter | null; why: string | null } {
  const { employer, lines, quote, sender } = input;
  if (lines.summary === null) return { letter: null, why: "USER.md records no Resume summary to introduce him with" };
  const placeholder = PLACEHOLDER.exec(lines.summary.text);
  if (placeholder !== null) return { letter: null, why: `the ${lines.summary.label} line still holds ${placeholder[0]}` };
  for (const role of lines.roles) {
    const p = PLACEHOLDER.exec(role.text);
    if (p !== null) return { letter: null, why: `the Role line of ${role.block_id} still holds ${p[0]}` };
  }
  if (sender.name.trim() === "" || sender.email.trim() === "") {
    return { letter: null, why: "the Operator Profile records no Name or Email to sign with" };
  }
  for (const [label, value] of [["Name", sender.name], ["Phone", sender.phone], ["Email", sender.email]] as const) {
    const p = PLACEHOLDER.exec(value);
    if (p !== null) return { letter: null, why: `the Operator Profile's ${label} still holds ${p[0]}` };
  }
  const s = scaffolding(employer);
  const scaffold = (text: string): LetterPart => ({ kind: "scaffold", text });
  const parts: LetterPart[][] = [[scaffold(s.greeting)], [scaffold(s.ask)]];
  if (quote !== null) parts.push([scaffold(s.quoteBefore), { kind: "employer", text: quote.quote, from: quote.url }, scaffold(s.quoteAfter)]);
  parts.push([scaffold(s.summaryBefore), { kind: "record", text: lines.summary.text, from: lines.summary.label }]);
  if (lines.roles.length > 0) {
    const roles: LetterPart[] = [scaffold(s.rolesBefore)];
    for (const role of lines.roles) roles.push(scaffold(s.lineBreak), { kind: "record", text: role.text, from: role.block_id });
    parts.push(roles);
  }
  parts.push([scaffold(s.close)], [scaffold(s.optOut)]);
  const signOff: LetterPart[] = [scaffold(s.signOff)];
  for (const [label, value] of [["Name", sender.name], ["Phone", sender.phone], ["Email", sender.email]] as const) {
    if (value.trim() === "") continue;
    signOff.push(scaffold(s.lineBreak), { kind: "record", text: value.trim(), from: `Operator Profile ${label}` });
  }
  parts.push(signOff);
  return {
    letter: {
      subject: s.subject,
      paragraphs: parts.map((p) => p.map((x) => x.text).join("")),
      parts,
      source_of_truth_blocks: lines.roles.map((r) => r.block_id),
    },
    why: null,
  };
}

// --- the run -----------------------------------------------------------------

export interface RunInputs {
  candidates: readonly Candidate[];
  previous: TargetsRecord;
  /** The verified facts for an employer, by its name. */
  facts: (company: string) => Promise<EmployerFacts | null>;
  index: Pick<ProfileIndex, "blocks" | "leaveOff" | "resumeSummary" | "resumeSummaries">;
  sender: Sender;
  now: Date;
  /** The fetch, injected by a test. Default the real, guarded one, throttled per host. */
  fetchDeps?: FetchDeps;
}

export interface RunCounts {
  candidates: number;
  no_site: number;
  read: number;
  waiting: number;
  over_cap: number;
  with_address: number;
  with_letter: number;
}

/**
 * The new record. Pages are read for at most `MAX_EMPLOYERS_PER_RUN`
 * employers with a site whose pages were not read in the last 30 days,
 * never-read first, then the longest ago; the rest keep what their last
 * read found. Every letter is rebuilt from USER.md and the facts as they
 * stand. An employer that is no longer a candidate is kept, marked so, for
 * its 30 days, so a candidate again next week is not read again early.
 */
export async function runTargets(input: RunInputs): Promise<{ record: TargetsRecord; counts: RunCounts; lines: string[] }> {
  const { now } = input;
  const at = now.toISOString();
  const previous = new Map(input.previous.targets.map((t) => [t.employer_key, t]));
  const counts: RunCounts = { candidates: input.candidates.length, no_site: 0, read: 0, waiting: 0, over_cap: 0, with_address: 0, with_letter: 0 };
  const lines: string[] = [];
  const deps = input.fetchDeps;
  // Never read sorts first, then the longest ago.
  const lastRead = (t: SpeculativeTarget | undefined): number => {
    const last = t === undefined || t.checked_at === null ? Number.NaN : Date.parse(t.checked_at);
    return Number.isNaN(last) ? -1 : last;
  };
  const due = (t: SpeculativeTarget | undefined): boolean => {
    if (t === undefined || t.checked_at === null) return true;
    const last = Date.parse(t.checked_at);
    return Number.isNaN(last) || now.getTime() - last >= REVISIT_DAYS * DAY_MS;
  };

  const prepared: Array<{ candidate: Candidate; site: Site | null; facts: EmployerFacts | null; old: SpeculativeTarget | undefined }> = [];
  for (const candidate of input.candidates) {
    const facts = await input.facts(candidate.employer);
    prepared.push({ candidate, site: siteFor(candidate, facts), facts, old: previous.get(candidate.key) });
  }
  const toRead = prepared
    .filter((p) => p.site !== null && due(p.old))
    .sort((a, b) => lastRead(a.old) - lastRead(b.old) || b.candidate.in_field_roles - a.candidate.in_field_roles || a.candidate.key.localeCompare(b.candidate.key))
    .slice(0, MAX_EMPLOYERS_PER_RUN);
  const reading = new Set(toRead.map((p) => p.candidate.key));

  const targets: SpeculativeTarget[] = [];
  for (const { candidate, site, facts, old } of prepared) {
    const target: SpeculativeTarget = {
      employer_key: candidate.key,
      employer: candidate.employer,
      family: candidate.family,
      in_field_roles: candidate.in_field_roles,
      last_seen: candidate.last_seen,
      sources: candidate.sources,
      candidate: true,
      site,
      checked_at: old?.checked_at ?? null,
      pages: old?.pages ?? [],
      address: old?.address ?? null,
      refused_addresses: old?.refused_addresses ?? [],
      quote: null,
      letter: null,
      why: null,
    };
    if (site === null) {
      counts.no_site += 1;
      target.checked_at = null;
      target.pages = [];
      target.address = null;
      target.refused_addresses = [];
      target.why = "no site of the employer's is established (research has verified none, and no list names one)";
      targets.push(target);
      continue;
    }
    if (reading.has(candidate.key)) {
      const found = await findAddress(site, candidate.employer, deps, now);
      counts.read += 1;
      target.checked_at = at;
      target.pages = found.pages;
      target.address = found.address;
      target.refused_addresses = found.refused;
      lines.push(`  read ${candidate.employer} (${site.host}): ${found.address === null ? "no address kept" : found.address.email}`);
    } else if (due(old)) {
      counts.over_cap += 1;
    } else {
      counts.waiting += 1;
    }
    // An address found on a different site from the one now established is
    // not the employer's by today's evidence, so it is not used.
    if (target.address !== null && !judgeAddress(target.address.email, site.registered).ok) target.address = null;
    if (target.address === null) {
      target.why =
        target.checked_at === null
          ? `${site.host} has not been read yet (at most ${String(MAX_EMPLOYERS_PER_RUN)} employers a run)`
          : `no hiring or general mailbox is linked from ${site.host}'s home, careers or contact pages`;
      targets.push(target);
      continue;
    }
    counts.with_address += 1;
    const quote = quoteFor(facts, candidate.employer, site.registered);
    const built = buildSpeculativeLetter({ employer: candidate.employer, lines: recordLinesFor(input.index, candidate.family), quote, sender: input.sender });
    target.quote = quote;
    target.letter = built.letter;
    target.why = built.why;
    if (built.letter !== null) counts.with_letter += 1;
    else lines.push(`  no letter for ${candidate.employer}: ${built.why ?? ""}`);
    targets.push(target);
  }
  // Remembered, not candidates: kept for their 30 days so they are not read early.
  const seen = new Set(targets.map((t) => t.employer_key));
  for (const old of input.previous.targets) {
    if (seen.has(old.employer_key) || due(old)) continue;
    targets.push({ ...old, candidate: false, quote: null, letter: null, why: "not a candidate on the latest run" });
  }
  targets.sort((a, b) => Number(b.candidate) - Number(a.candidate) || b.in_field_roles - a.in_field_roles || a.employer_key.localeCompare(b.employer_key));
  return { record: { version: 1, generated_at: at, targets }, counts, lines };
}

/** Whether the step already did its work this week. */
export function ranRecently(previous: TargetsRecord, now: Date): boolean {
  if (previous.generated_at === null) return false;
  const last = Date.parse(previous.generated_at);
  return !Number.isNaN(last) && now.getTime() - last < RUN_EVERY_DAYS * DAY_MS;
}

// --- reading the inputs ------------------------------------------------------

/** The board's evaluations, as this step reads them. A file that will not parse is counted, not fatal. */
export async function readBoard(jobsDir: string): Promise<{ rows: BoardRow[]; unreadable: number }> {
  let names: string[];
  try {
    names = (await readdir(jobsDir)).filter((n) => n.endsWith(".json"));
  } catch (err) {
    if (isMissing(err)) return { rows: [], unreadable: 0 };
    throw err;
  }
  const rows: BoardRow[] = [];
  let unreadable = 0;
  for (const name of names) {
    try {
      const raw: unknown = JSON.parse(await readFile(join(jobsDir, name), "utf8"));
      if (!isRecord(raw)) {
        unreadable += 1;
        continue;
      }
      const company = typeof raw.company === "string" ? raw.company : "";
      const title = typeof raw.job_title === "string" ? raw.job_title : "";
      const first = typeof raw.scraped_at === "string" ? raw.scraped_at : typeof raw.date_found === "string" ? raw.date_found : "";
      if (company !== "" && title !== "" && first !== "") rows.push({ company, job_title: title, first_seen: first });
    } catch {
      unreadable += 1;
    }
  }
  return { rows, unreadable };
}

/** The companies employers.json lists, each with an optional `domain`. Absent file, none. */
export async function readEmployerNames(file: string): Promise<Array<{ company: string; domain: string | null }>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || !Array.isArray(raw.sources)) return [];
  return raw.sources.filter(isRecord).flatMap((s) =>
    typeof s.company === "string" && s.company.trim() !== ""
      ? [{ company: s.company.trim(), domain: typeof s.domain === "string" && s.domain.trim() !== "" ? s.domain.trim() : null }]
      : [],
  );
}

async function main(): Promise<void> {
  const argv = stripProfileArgs();
  const dryRun = argv.includes("--dry-run");
  const force = argv.includes("--force");
  const profile = await loadProfile();
  const syncRoot = join(SYNC_DIR, profile.slug);
  const recordFile = join(syncRoot, TARGETS_FILE);
  const previous = await readTargetsRecord(recordFile);
  const now = new Date();
  if (!force && ranRecently(previous, now)) {
    // run-steps.ts reads a leading "skipped:" as a skip, not a quiet success.
    console.log(`skipped: speculative targets were found on ${(previous.generated_at ?? "").slice(0, 10)}, and the step runs weekly (--force to run now)`);
    return;
  }
  const board = await readBoard(profile.jobsDir);
  const employers = await readEmployerNames(profile.employersFile);
  const programmes = (await loadProgrammes(profile.programmesFile, `profiles/${profile.slug}/programmes.json`)) ?? [];
  const candidates = candidatesFrom({ board: board.rows, employers, programmes, now });
  const markdown = await readFile(profile.sotPath, "utf8");
  const index = await loadProfileIndex(profile.sotPath);
  const sender = senderFromProfile(markdown);
  // One request per host every REQUEST_DELAY_MS, robots.txt included.
  const fetchDeps = throttledPerHost({ lookup: (host) => dnsLookup(host, { all: true }), fetch: createPinnedFetch() }, { gapMs: REQUEST_DELAY_MS, sleep });
  const { record, counts, lines } = await runTargets({
    candidates,
    previous,
    facts: (company) => loadVerifiedFacts(syncRoot, company),
    index,
    sender,
    now,
    fetchDeps,
  });
  for (const line of lines) console.log(line);
  if (!dryRun) await writeFileAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`);
  // Every count, every run, including the zeroes. docs/checks.md rule 2.
  console.log(
    `speculative-targets [${profile.slug}]: ${String(counts.candidates)} candidates (${String(board.rows.length)} board rows read, ` +
      `${String(board.unreadable)} unreadable), ${String(counts.no_site)} with no established site, ${String(counts.read)} sites read, ` +
      `${String(counts.waiting)} read inside ${String(REVISIT_DAYS)} days, ${String(counts.over_cap)} over this run's cap, ` +
      `${String(counts.with_address)} with an address, ${String(counts.with_letter)} with a letter` +
      (dryRun ? " (DRY RUN, nothing saved)" : ""),
  );
}

// Command and library both. Without the guard, importing this for its pure
// parts would read employers' sites.
if (/[\\/]speculative-targets\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("speculative-targets failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
