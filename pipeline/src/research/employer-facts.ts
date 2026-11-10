// What an employer is doing, found on the web and checked against the page.
//
// A role's notes and letter want something specific to say about the employer,
// and a model with a search tool can find it. It can also be wrong, and a letter
// that tells a hiring manager something false about their own company is worse
// than one that says nothing. So nothing the model proposes is kept until this
// install has read the page and found the words on it.
//
// ## Two calls, because the API forbids one
//
// JSON mode is refused beside the search tool (measured, `ai/web-search.ts`), and
// only a prose answer carries `url_citation` annotations. So research is:
//
// 1. a search in prose. Its annotations are the only sources there are; a URL the
//    model typed is a claim and not a source.
// 2. a call with no tool, handed the first answer and the list of pages the
//    search cited, that sets the facts out as JSON.
//
// The code then drops, by name: a URL call 1 did not cite, a page that is not
// the employer's (`pageAboutEmployer`: its host carries no distinctive word of
// the employer's name and the advertisement does not link its site; such a
// page is never fetched), a fact in the first person, a claim that states a
// figure its own quote does not, and any quote the page does not hold
// (`verifyQuote`, which reads robots.txt first, checks every redirect hop and
// refuses private addresses). What is left is a fact.
//
// The page rule was added on 22 October 2026 (final review A, finding 3): a
// quote found on a page proves the page says it, not that the page is about
// this employer, and a namesake's press release would otherwise become a fact
// about this one, cached for 30 days for every role at the same key. A search
// that cited nothing is an answer with nothing verifiable in it and is reported
// as such: the ad's own about-us sentences may still be facts, and the notes are
// written without the rest.
//
// ## The page fetches are slow on purpose
//
// At most one fetch per host per second, counting robots.txt. A role's research
// reads a handful of pages, and being polite to a stranger's server costs
// seconds against two model calls that cost cents.
//
// ## One call, on Danny's subscription (23 October 2026)
//
// On the claude-cli route the CLI is given WebSearch and nothing else, and
// asked in one call for the same fact list the structuring call sets out: a
// claim, a quote copied from the page, and the page. It is never given
// WebFetch, which would read pages from inside this host's network, where a
// prompt in a page could point it at the router, the dashboard or the LAN: the
// only reader of a page is Seeker's own guarded fetch, below. The CLI returns no
// annotations, so every page it names is its own claim, and the check that a
// page was "cited by the search" has nothing to compare against on this route:
// it is satisfied by construction, and is not counted as a check here. What
// verifies a fact on this route is everything after it, unchanged and in the
// same order: the employer's-page rule before anything is fetched, the first
// person and figures rules, and the quote read on the page by this install's
// own guarded fetch. A fact that fails any of them is dropped by name, exactly
// as on the provider's route.
//
// ## What the model never decides
//
// Fact ids are assigned here, in the order facts were kept. The date a fact is
// labelled with comes from the search and is not checked against the page, so it
// is kept as a label (valid form, not in the future) and never as evidence. And
// nothing about the applicant is sent: the request holds the advertisement's
// employer, role, place and the website it links, and no candidate input exists
// to leak.

import { lookup as dnsLookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { askClaudeCli } from "../ai/claude-cli.js";
import { parseCliJsonAnswer, type AskFailure } from "../ai/client.js";
import { askWithWebSearch, type WebCitation } from "../ai/web-search.js";
import { withUsageStep } from "../ai/usage.js";
import { NAMELESS_EMPLOYER, companyKey } from "../apply/ledger.js";
import { writeFileAtomic } from "../atomic-write.js";
import { createPinnedFetch, type FetchDeps } from "../extract/guarded-fetch.js";
import { sleep } from "../extract/http.js";
import type { ModelRoute } from "../model-route.js";
import { aboutFromAd, employerSiteFromAd, pageAboutEmployer, researchFileName } from "../research-company.js";
import type { RawAd } from "../types.js";
import { UNRESEARCHED_BY, type EmployerFact, type EmployerFacts } from "./types.js";
import { normaliseForMatch, verifyQuote } from "./verify.js";

export const EMPLOYER_FACTS_DIR = "employer-facts";

/** How long what was found about an employer is believed. */
export const EMPLOYER_FACTS_MAX_AGE_DAYS = 30;

/** The most facts the search may offer. */
const MAX_WEB_FACTS = 8;

/** The shortest a fact's quote may be; `verifyQuote` refuses shorter ones for the web, and this holds the ad's to the same floor. */
const MIN_QUOTE_CHARS = 40;

// --- who can be researched -----------------------------------------------------------

/**
 * Words that make a company name read as a recruitment business.
 *
 * `role-families.ts` keeps its recruitment words in a title pattern
 * (`CLIENT`), which describes a job, not an employer, and is not exported. These
 * are the same words applied to a name, plus the household names of the
 * agencies that advertise in Danny's fields without saying who the client is.
 */
const RECRUITMENT_NAME =
  /\b(?:recruit\w*|resourc(?:er|ers|ing)|talent|staffing|personnel|labou?r\s+hire|executive\s+search|search\s*(?:&|and)\s*selection|hays|randstad|robert\s+half|michael\s+page|adecco|manpower|kelly\s+services|peoplebank|harvey\s+nash|sharp\s*(?:&|and)\s*carter|greythorn|paxus|chandler\s+macleod|six\s+degrees)\b/i;

/** How an agency writes an advertisement for somebody it will not name. */
const UNNAMED_CLIENT: ReadonlyArray<RegExp> = [
  /\bon\s+behalf\s+of\s+(?:our|my|a|an|one\s+of\s+our)\s+(?:[\w'-]+\s+){0,3}clients?\b/i,
  /\bour\s+client\s+(?:is|are|was|has|have|will|wants|needs|requires|operates|provides|offers|seeks|is\s+seeking)\b/i,
  /\bour\s+client\s*,/i,
  /\bmy\s+client\b/i,
  /\b(?:a|an|one\s+of\s+our)\s+confidential\s+client\b/i,
  /\b(?:we|i)\s+(?:are|am)\s+(?:currently\s+)?(?:recruiting|hiring|seeking|looking)\s+(?:for\s+)?(?:on\s+behalf|(?:for\s+)?(?:our|a|an)\s+(?:[\w'-]+\s+){0,3}client)\b/i,
];

/**
 * Whether there is an employer to find out about.
 *
 * No for a name that identifies nobody ("Private Advertiser", "Confidential";
 * tested against the ledger's normalised key, which that pattern is written for)
 * and no for an agency, which is advertising for somebody the ad will not name.
 * Researching the agency would put facts about the wrong company in the notes,
 * and a letter would then say them to a hiring manager as though they were
 * about theirs. The cost of a wrong "no" is a letter argued from the advertisement
 * alone, which is what such an employer was always going to get.
 */
export function employerResearchable(company: string, body: string): { researchable: boolean; why: string } {
  const name = company.trim();
  if (name === "") return { researchable: false, why: "the advertisement names no employer" };
  if (NAMELESS_EMPLOYER.test(companyKey(name)) || NAMELESS_EMPLOYER.test(name)) {
    return { researchable: false, why: `"${name}" identifies nobody, so there is no employer to research` };
  }
  for (const pattern of UNNAMED_CLIENT) {
    if (pattern.test(body)) {
      return { researchable: false, why: "the advertisement is placed for a client the agency does not name" };
    }
  }
  if (RECRUITMENT_NAME.test(name)) {
    return { researchable: false, why: `"${name}" is a recruitment business advertising for its clients, not an employer to research` };
  }
  return { researchable: true, why: "a named employer" };
}

// --- reading what a model proposes -------------------------------------------------

/**
 * Whether a sentence is written by "I".
 *
 * Singular only, and deliberately. An advertisement's own about-us text is in
 * the employer's voice ("We help ...", "Our mission ..."), which is exactly what
 * is wanted here; first person singular is a person talking about themselves,
 * which is what a fact about an employer must never be. It reads a few
 * roman-numeral uses ("Series I") as first person, and the cost of that is one
 * fact left out.
 */
export function speaksInFirstPerson(text: string): boolean {
  return /(?<![\w./'’-])I(?:['’](?:m|ve|ll|d))?(?![\w./'’-])|\b(?:me|myself)\b(?!\.\w)|\b[Mm]y\b(?!\.\w)/.test(text);
}

/** Digits and magnitude words in a text, normalised so "1,000" and "1000" are one figure. */
function figuresIn(text: string): Set<string> {
  const plain = normaliseForMatch(text);
  const out = new Set<string>();
  for (const match of plain.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) out.add(match.replace(/,/g, ""));
  for (const word of plain.match(/\b(?:hundred|thousand|million|billion|trillion|dozen)s?\b/g) ?? []) out.add(word.replace(/s$/, ""));
  return out;
}

/** The figures a claim states that its quote does not. */
function unquotedFigures(claim: string, quote: string): string[] {
  const quoted = figuresIn(quote);
  return [...figuresIn(claim)].filter((figure) => !quoted.has(figure));
}

/** A page address in the form citations are compared in: no tracking, no fragment, no trailing slash. */
function canonicalUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.searchParams.get("utm_source") === "openai") url.searchParams.delete("utm_source");
  url.hash = "";
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
}

/** A publication date in a valid form that is not in the future; anything else is no date. */
function labelDate(value: unknown, today: Date): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(text)) return null;
  const now = today.toISOString().slice(0, 10);
  return text > now.slice(0, text.length) ? null : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function host(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

// --- the fetch limit ---------------------------------------------------------------

export interface ThrottleOptions {
  /** Least time between the starts of two fetches to one host. Default one second. */
  gapMs?: number;
  /** Waits. Injected by a test so that it does not. */
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds, for the gap. Injected with `sleep`. */
  clock?: () => number;
}

export interface ResearchOptions extends ThrottleOptions {
  /** The moment of the research. Default now. */
  now?: () => Date;
}

/**
 * `deps` with its fetch spaced out, per host.
 *
 * Counted on every fetch, robots.txt included, because that is what the other
 * server sees. Requests to one host queue behind each other so two callers in
 * flight cannot both start inside the gap; different hosts do not wait for one
 * another.
 */
export function throttledPerHost(deps: FetchDeps, options: ThrottleOptions = {}): FetchDeps {
  const gap = options.gapMs ?? 1000;
  const wait = options.sleep ?? sleep;
  const clock = options.clock ?? Date.now;
  const earliest = new Map<string, number>();
  const tails = new Map<string, Promise<void>>();
  return {
    lookup: deps.lookup,
    fetch: async (input, init) => {
      let key = "";
      try {
        key = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).hostname.toLowerCase();
      } catch {
        key = "";
      }
      const before = tails.get(key) ?? Promise.resolve();
      let release: () => void = () => undefined;
      tails.set(
        key,
        before.then(() => new Promise<void>((resolve) => (release = resolve))),
      );
      await before;
      try {
        const due = (earliest.get(key) ?? 0) - clock();
        if (due > 0) await wait(due);
        earliest.set(key, clock() + gap);
        return await deps.fetch(input, init);
      } finally {
        release();
      }
    },
  };
}

function realDeps(): FetchDeps {
  // The same pair `guardedFetch` defaults to: a lookup that returns every answer,
  // and the request that connects only to the address it checked.
  return { lookup: (name) => dnsLookup(name, { all: true }), fetch: createPinnedFetch() };
}

// --- the two calls -----------------------------------------------------------------

const SEARCH_SYSTEM = [
  "You find out what an employer has been doing, so that a person deciding how to apply to it can say something specific and true.",
  "",
  "Search the web for the employer named below and report what you find about THE EMPLOYER ONLY: recent news, product or service launches, funding, acquisitions, leadership changes, what the team the role sits in does, and things its own people have said in public. Nothing about any job applicant belongs in your answer.",
  "",
  "Rules:",
  `- Report at most ${String(MAX_WEB_FACTS)} facts. Fewer is fine and none is fine. If you find nothing recent, say so in one line.`,
  "- Cite only the employer's own site (its news, press releases and about pages) and the website given below. A page on any other site, news sites and social media included, is not kept, so do not cite one. Prefer the last 18 months, and say when each item was published.",
  "- Write each fact as one sentence in the third person, then quote the exact words from the page that support it, in quotation marks, copied character for character. A quote is a whole sentence or clause of at least eight words.",
  "- Cite the page each fact came from. A fact you cannot cite is not reported.",
  "- Use the location and the website given to tell this employer from others with the same name. If you cannot tell which one it is, say so and report nothing.",
  "- State no figure, date or name that is not in the page's own words.",
].join("\n");

const STRUCTURE_SYSTEM = [
  "You set out a researcher's notes as a JSON object. You add nothing to them.",
  "",
  'Return exactly this JSON: {"facts": [{"url": string, "claim": string, "quote": string, "published": string or null}]}',
  "",
  '- "url" is copied exactly from the numbered list of pages the researcher cited. A fact whose page is not in that list is left out. Never write a URL that is not in the list.',
  '- "quote" is copied exactly, character for character, from the researcher\'s notes, where the notes quote the page. If the notes give no quote for a fact, leave the fact out. Never write a quote of your own.',
  '- "claim" is one sentence in the third person saying what the quote shows. It repeats no figure that the quote does not contain, and carries no date.',
  '- "published" is the publication date the notes give, as YYYY, YYYY-MM or YYYY-MM-DD, or null when they give none.',
  `- At most ${String(MAX_WEB_FACTS)} facts, one for each distinct statement, none about any job applicant.`,
].join("\n");

/**
 * The search and the structuring in one, for the CLI, which searches (WebSearch
 * only, never WebFetch) and copies its quotes from what the search showed of
 * each page. Seeker then reads each page itself to check the quote. The same
 * rules as `SEARCH_SYSTEM`, and the shape `STRUCTURE_SYSTEM` asks for.
 */
const CLI_RESEARCH_SYSTEM = [
  "You find out what an employer has been doing, so that a person deciding how to apply to it can say something specific and true.",
  "",
  "Use WebSearch to find pages about the employer named below. Report what you find about THE EMPLOYER ONLY: recent news, product or service launches, funding, acquisitions, leadership changes, what the team the role sits in does, and things its own people have said in public. Nothing about any job applicant belongs in your answer.",
  "",
  "Rules:",
  `- Report at most ${String(MAX_WEB_FACTS)} facts. Fewer is fine and none is fine.`,
  "- Cite only the employer's own site (its news, press releases and about pages) and the website given below. A page on any other site, news sites and social media included, is not kept, so do not cite one. Prefer the last 18 months.",
  "- Each fact's quote is copied character for character from the page as the search showed it: a whole sentence or clause of at least eight words. Every page is read afterwards to check the quote is on it, and a fact whose quote is not is dropped, so report only words you saw from that page.",
  "- The claim is one sentence in the third person saying what the quote shows. It repeats no figure the quote does not contain, and carries no date.",
  "- Use the location and the website given to tell this employer from others with the same name. If you cannot tell which one it is, report nothing.",
  "",
  'Return exactly this JSON and nothing else: {"facts": [{"url": string, "claim": string, "quote": string, "published": string or null}]}',
  '"published" is the page\'s publication date as YYYY, YYYY-MM or YYYY-MM-DD, or null when it gives none.',
].join("\n");

function searchRequest(ad: RawAd): string {
  const site = employerSiteFromAd(ad.body ?? "", ad.company);
  return [
    `Employer: ${oneLine(ad.company)}`,
    `Role being advertised: ${oneLine(ad.job_title ?? "")}`,
    ad.location === undefined || ad.location.trim() === "" ? "" : `Location: ${oneLine(ad.location)}`,
    site === null ? "" : `Website linked in the advertisement: ${site}`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function structureRequest(ad: RawAd, prose: string, citations: WebCitation[]): string {
  const pages = citations.map((c, i) => {
    const cited = c.text === "" ? "" : `\n    cited for: ${c.text}`;
    return `[${String(i + 1)}] ${c.url}\n    ${c.title === "" ? host(c.url) : c.title}${cited}`;
  });
  // The word JSON is in the request itself as well as the instructions: JSON
  // mode refuses a request that never says it.
  return [
    `Employer: ${oneLine(ad.company)}`,
    "",
    "Pages the researcher cited:",
    ...pages,
    "",
    "The researcher's notes:",
    "<<<",
    prose,
    ">>>",
    "",
    "Set these notes out as the JSON object described.",
  ].join("\n");
}

interface Proposal {
  url: string;
  claim: string;
  quote: string;
  published: unknown;
}

function proposalsOf(value: unknown): unknown[] | null {
  if (!isRecord(value) || !Array.isArray(value.facts)) return null;
  return value.facts;
}

function failure(problem: AskFailure["problem"], detail: string): AskFailure {
  return { ok: false, problem, detail };
}

/**
 * Find out about an employer from an advertisement it placed.
 *
 * The result is `EmployerFacts` whatever was found, an empty one included, or
 * the model call's failure (no key, no profile on the usage context, the daily
 * ceiling spent, the provider down) for the caller to act on. Nothing is read
 * from or written to disk here; `loadEmployerFacts` and `saveEmployerFacts` do
 * that, so the caller decides whether a result is worth keeping.
 *
 * Every model call is filed under `research`, runs only for a profile that has
 * a ceiling, and asks the ceiling before each attempt (`askWithWebSearch`).
 */
export async function researchEmployer(
  route: ModelRoute,
  ad: RawAd,
  deps?: FetchDeps,
  options: ResearchOptions = {},
): Promise<EmployerFacts | AskFailure> {
  const now = options.now ?? (() => new Date());
  const company = ad.company ?? "";
  const base = { company, key: companyKey(company), researched_at: now().toISOString() };

  const gate = employerResearchable(company, ad.body ?? "");
  if (!gate.researchable) {
    return { ...base, researched_by: UNRESEARCHED_BY, researchable: false, why_not: gate.why, facts: [], dropped: [] };
  }

  if (route.kind === "claude-cli") return researchOnClaudeCli(route, ad, deps, options, base, now);

  return withUsageStep("research", async () => {
    const search = await askWithWebSearch<string>(route, { system: SEARCH_SYSTEM, user: searchRequest(ad), jsonMode: false });
    if (!search.ok) return search;
    const { citations } = search.value;
    const dropped: EmployerFacts["dropped"] = [];
    const web: EmployerFact[] = [];
    let instrument = search.instrument;

    if (citations.length === 0) {
      // Not an error: a search can come back with prose and no source. Nothing
      // in it can be checked, so nothing in it is used, and no second call is
      // paid for to set out facts that cannot be kept.
      dropped.push({
        claim: "(the search cited no page)",
        url: "",
        why: "the search returned no url_citation annotation, so nothing in its answer can be verified",
      });
    } else {
      const structured = await askWithWebSearch<unknown>(route, {
        system: STRUCTURE_SYSTEM,
        user: structureRequest(ad, search.value.value, citations),
        jsonMode: true,
      });
      if (!structured.ok) return structured;
      instrument = structured.instrument;
      const proposals = proposalsOf(structured.value.value);
      if (proposals === null) {
        return failure("unparseable", 'the structuring call did not return {"facts": [...]}');
      }
      await keepVerified(proposals, citations, ad, throttledPerHost(deps ?? realDeps(), options), now(), web, dropped);
    }

    return withAdvertisementFacts(ad, base, instrument, web, dropped);
  });
}

/**
 * `researchEmployer` on Danny's subscription: one CLI call with WebSearch
 * alone, asked for the facts and their pages, then every fact through the
 * same checks as the provider's (see the header). Filed under `research`, at
 * no cost (ai/claude-cli.ts).
 */
async function researchOnClaudeCli(
  route: ModelRoute,
  ad: RawAd,
  deps: FetchDeps | undefined,
  options: ResearchOptions,
  base: Pick<EmployerFacts, "company" | "key" | "researched_at">,
  now: () => Date,
): Promise<EmployerFacts | AskFailure> {
  return withUsageStep("research", async () => {
    const answer = await askClaudeCli(route, { system: CLI_RESEARCH_SYSTEM, prompt: searchRequest(ad), tools: "research" });
    if (!answer.ok) return answer;
    const parsed = parseCliJsonAnswer<unknown>(answer.text, answer.instrument);
    if (!parsed.ok) return parsed;
    const proposals = proposalsOf(parsed.value);
    if (proposals === null) return failure("unparseable", 'the research did not return {"facts": [...]}');

    // The pages it names, as the citations `keepVerified` compares against.
    // Each is the model's own claim; see the header for why that check counts
    // for nothing here and what does the verifying instead.
    const citations: WebCitation[] = [];
    const seen = new Set<string>();
    for (const entry of proposals.slice(0, MAX_WEB_FACTS)) {
      if (!isRecord(entry) || typeof entry.url !== "string") continue;
      const key = canonicalUrl(entry.url);
      if (key === null || seen.has(key)) continue;
      seen.add(key);
      citations.push({ url: entry.url.trim(), title: "", text: "" });
    }

    const dropped: EmployerFacts["dropped"] = [];
    const web: EmployerFact[] = [];
    if (proposals.length === 0) {
      dropped.push({ claim: "(the research named no page)", url: "", why: "the research reported no fact, so nothing in it could be verified" });
    } else {
      await keepVerified(proposals, citations, ad, throttledPerHost(deps ?? realDeps(), options), now(), web, dropped);
    }
    return withAdvertisementFacts(ad, base, answer.instrument, web, dropped);
  });
}

/** What was kept from the web, then the advertisement's own sentences, numbered in that order. */
function withAdvertisementFacts(
  ad: RawAd,
  base: Pick<EmployerFacts, "company" | "key" | "researched_at">,
  instrument: string,
  web: EmployerFact[],
  dropped: EmployerFacts["dropped"],
): EmployerFacts {
  const kept = factsFromAdvertisement(ad, new Set(web.map((f) => normaliseForMatch(f.quote))), dropped);
  const facts = [...web, ...kept].map((fact, i) => ({ ...fact, id: `F${String(i + 1)}` }));
  return { ...base, researched_by: instrument, researchable: true, facts, dropped };
}

/** Check each proposal in turn and keep what survives. Sequential, so the fetch limit is plain. */
async function keepVerified(
  proposals: unknown[],
  citations: WebCitation[],
  ad: RawAd,
  deps: FetchDeps,
  today: Date,
  kept: EmployerFact[],
  dropped: EmployerFacts["dropped"],
): Promise<void> {
  const cited = new Map<string, WebCitation>();
  for (const citation of citations) {
    const key = canonicalUrl(citation.url);
    if (key !== null && !cited.has(key)) cited.set(key, citation);
  }
  const seen = new Set<string>();

  for (const [index, entry] of proposals.entries()) {
    const shown = isRecord(entry) ? { claim: String(entry.claim ?? "").slice(0, 200), url: String(entry.url ?? "").slice(0, 300) } : { claim: "", url: "" };
    const drop = (why: string): void => {
      dropped.push({ ...shown, why });
    };
    if (index >= MAX_WEB_FACTS) {
      // One line for the lot: a model that offers a thousand facts must not be
      // able to fill the record with a thousand drops.
      dropped.push({ claim: "(not read)", url: "", why: `more than ${String(MAX_WEB_FACTS)} facts were offered; ${String(proposals.length - MAX_WEB_FACTS)} were not read` });
      break;
    }
    if (!isRecord(entry) || typeof entry.url !== "string" || typeof entry.claim !== "string" || typeof entry.quote !== "string") {
      drop("incomplete: a fact needs a url, a claim and a quote");
      continue;
    }
    const proposal: Proposal = { url: entry.url, claim: oneLine(entry.claim), quote: oneLine(entry.quote), published: entry.published };
    if (proposal.claim === "" || proposal.quote === "") {
      drop("incomplete: a fact needs a url, a claim and a quote");
      continue;
    }
    const citation = cited.get(canonicalUrl(proposal.url) ?? "");
    if (citation === undefined) {
      drop("a page the search did not cite (a URL the model wrote itself)");
      continue;
    }
    // Before anything is fetched: a page that is not the employer's is not read.
    if (!pageAboutEmployer(citation.url, ad.company ?? "", ad.body ?? "")) {
      drop("a page that is not the employer's: its host carries no distinctive word of the employer's name, and the advertisement does not link its site");
      continue;
    }
    if (speaksInFirstPerson(proposal.claim) || speaksInFirstPerson(proposal.quote)) {
      drop("written in the first person, so not a statement about the employer");
      continue;
    }
    const unsupported = unquotedFigures(proposal.claim, proposal.quote);
    if (unsupported.length > 0) {
      drop(`the claim states ${unsupported.join(", ")} and its quote does not`);
      continue;
    }
    const duplicate = `${canonicalUrl(citation.url) ?? citation.url}\n${normaliseForMatch(proposal.quote)}`;
    if (seen.has(duplicate)) {
      drop("the same quote from the same page, already kept");
      continue;
    }
    const check = await verifyQuote(citation.url, proposal.quote, deps);
    if (!check.verified) {
      drop(check.why);
      continue;
    }
    // Asked again of the page a redirect ended on: an employer's address that
    // forwards to another company's page is that company's page (re-review N4).
    if (!pageAboutEmployer(check.finalUrl, ad.company ?? "", ad.body ?? "")) {
      drop(`the page redirected to ${host(check.finalUrl)}, which is not the employer's`);
      continue;
    }
    seen.add(duplicate);
    kept.push({
      id: "",
      claim: proposal.claim,
      quote: proposal.quote,
      url: citation.url,
      title: citation.title === "" ? host(citation.url) : citation.title,
      published: labelDate(proposal.published, today),
      source: "web",
    });
  }
}

/**
 * The advertisement's own sentences about the employer, as facts.
 *
 * They are the employer's words about itself, on a page this install already
 * holds, so there is nothing to fetch: each is checked against the ad's body and
 * kept only if it is there, long enough to mean something, and not "I".
 *
 * `sentences` is what `aboutFromAd` found; it is a parameter so that the checks
 * can be tested with a sentence that finder would never hand over, which is the
 * only way to show they are doing anything.
 */
export function factsFromAdvertisement(
  ad: RawAd,
  alreadyHave: Set<string>,
  dropped: EmployerFacts["dropped"],
  sentences: string[] = aboutFromAd(ad.body ?? "", ad.company),
): EmployerFact[] {
  const body = normaliseForMatch(ad.body ?? "");
  const out: EmployerFact[] = [];
  for (const sentence of sentences) {
    const text = oneLine(sentence);
    const plain = normaliseForMatch(text);
    const drop = (why: string): void => {
      dropped.push({ claim: text.slice(0, 200), url: ad.url, why });
    };
    if (plain.length < MIN_QUOTE_CHARS) drop(`too short to prove anything (under ${String(MIN_QUOTE_CHARS)} characters)`);
    else if (speaksInFirstPerson(text)) drop("written in the first person, so not a statement about the employer");
    else if (!body.includes(plain)) drop("not in the advertisement");
    else if (alreadyHave.has(plain)) continue;
    else {
      alreadyHave.add(plain);
      out.push({
        id: "",
        claim: text,
        quote: text,
        url: ad.url,
        title: `${oneLine(ad.job_title ?? "")} (advertisement)`.trim(),
        published: null,
        source: "ad",
      });
    }
  }
  return out;
}

// --- keeping it ----------------------------------------------------------------------

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** An `EmployerFact` from parsed JSON, or null when it is not one. */
export function coerceEmployerFact(value: unknown): EmployerFact | null {
  if (!isRecord(value)) return null;
  const id = textOf(value.id);
  const claim = textOf(value.claim);
  const quote = textOf(value.quote);
  const url = textOf(value.url);
  const title = textOf(value.title);
  const published = value.published === null ? null : textOf(value.published);
  if (id === null || claim === null || quote === null || url === null || title === null) return null;
  if (value.published !== null && published === null) return null;
  if (value.source !== "web" && value.source !== "ad") return null;
  return { id, claim, quote, url, title, published, source: value.source };
}

/** An `EmployerFacts` from parsed JSON, or null when it is not one. */
export function coerceEmployerFacts(value: unknown): EmployerFacts | null {
  if (!isRecord(value) || !Array.isArray(value.facts) || !Array.isArray(value.dropped)) return null;
  const company = textOf(value.company);
  const key = textOf(value.key);
  const researchedAt = textOf(value.researched_at);
  const researchedBy = textOf(value.researched_by);
  if (company === null || key === null || researchedAt === null || researchedBy === null || typeof value.researchable !== "boolean") return null;
  const facts: EmployerFact[] = [];
  for (const entry of value.facts) {
    const fact = coerceEmployerFact(entry);
    if (fact === null) return null;
    facts.push(fact);
  }
  const dropped: EmployerFacts["dropped"] = [];
  for (const entry of value.dropped) {
    if (!isRecord(entry) || typeof entry.claim !== "string" || typeof entry.url !== "string" || typeof entry.why !== "string") return null;
    dropped.push({ claim: entry.claim, url: entry.url, why: entry.why });
  }
  const out: EmployerFacts = { company, key, researched_at: researchedAt, researched_by: researchedBy, researchable: value.researchable, facts, dropped };
  if (typeof value.why_not === "string") out.why_not = value.why_not;
  return out;
}

/**
 * What was found about an employer within the last 30 days, or null.
 *
 * A file that is absent, will not parse, is not an `EmployerFacts` or was written
 * for another employer is null: this is a cache of something that can be found
 * again, and the cost of a wrong null is one more search. Any other failure to
 * read it (a permissions fault, a disk error) is thrown, not hidden behind a
 * second search that would be paid for.
 */
export async function loadEmployerFacts(syncRoot: string, company: string, now: Date = new Date()): Promise<EmployerFacts | null> {
  const facts = await loadVerifiedFacts(syncRoot, company);
  if (facts === null) return null;
  const at = Date.parse(facts.researched_at);
  if (Number.isNaN(at) || now.getTime() - at > EMPLOYER_FACTS_MAX_AGE_DAYS * 86_400_000) return null;
  return facts;
}

/**
 * What was verified about an employer, however long ago, or null.
 *
 * `loadEmployerFacts` without its 30 days: the age says whether to search
 * again, not whether a quote was read on its page. A role's notes carried to a
 * repost keep the facts they were written from (carry-reposts.ts), and the
 * notes door checks them against this (land/research-notes.ts). Null for a file
 * that is absent, will not parse, is not an `EmployerFacts` or is another
 * employer's; any other failure to read it is thrown.
 */
export async function loadVerifiedFacts(syncRoot: string, company: string): Promise<EmployerFacts | null> {
  let text: string;
  try {
    text = await readFile(join(syncRoot, EMPLOYER_FACTS_DIR, researchFileName(company)), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const facts = coerceEmployerFacts(parsed);
  return facts === null || facts.key !== companyKey(company) ? null : facts;
}

/** Keep what was found, atomically, under the employer's file name. */
export async function saveEmployerFacts(syncRoot: string, facts: EmployerFacts): Promise<void> {
  await writeFileAtomic(join(syncRoot, EMPLOYER_FACTS_DIR, researchFileName(facts.company)), `${JSON.stringify(facts, null, 2)}\n`);
}
