/**
 * Step 3a: what each employer says about itself, kept verbatim, for the letter
 * and the reviewer to use.
 *
 *   npm run research -- --profile <slug> [--limit 40] [--refresh-days 30]
 *
 * Added 12 October 2026. Danny's own letters engage with the employer -- what
 * it does, what it says it values -- and the generated ones named the company
 * and little else. Asking a model "what do you know about Partech" would hand
 * the writer whatever the model remembered, true or not, so this reads only
 * what the employer published:
 *
 * 1. **The advertisement's own "about us" text.** Already on disk, and the
 *    employer wrote it for exactly this reader.
 * 2. **The employer's website, only when the advertisement links it** and the
 *    link's host carries a distinctive word of the company's name. A domain
 *    built from a company name is a guess (CLAUDE.md: "An employers.json entry
 *    is a finding, not a guess"); a link the advertiser printed is not. The
 *    page is read only where robots.txt allows it, every redirect hop is
 *    checked, and an address on a private network is refused, because the link
 *    came out of scraped text.
 *
 * Nothing here is a claim about the candidate, and nothing about the candidate
 * may come from it. The writer is told to use it for why-this-employer and
 * never to quote a figure from it -- the letter door checks every number
 * against USER.md and would refuse "founded in 1998" as a fabrication.
 *
 * Writes `sync/<slug>/research/<key>.json`, a pipeline artefact that may be
 * regenerated. No model is called.
 */

import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { CONFIG } from "./config.js";
import { guardedFetch, robotsAllow, type FetchDeps } from "./extract/guarded-fetch.js";
import { sleep } from "./extract/http.js";
import { companyKey } from "./apply/ledger.js";
import { isGenericNameWord, PLACE_OR_COMMON_WORDS } from "./name-words.js";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { isEstimate } from "./scoring/instrument.js";
import { ledgerJobIds } from "./work-list.js";
import type { JobOpportunity, RawAd } from "./types.js";

export interface ResearchSnippet {
  /** Verbatim, from the source. */
  text: string;
  source: string;
  kind: "ad" | "site";
}

export interface CompanyResearch {
  company: string;
  key: string;
  researched_at: string;
  /** Every source tried, and what came of it, so an empty file says why. */
  sources: Array<{ url: string; kind: "ad" | "site"; outcome: string }>;
  snippets: ResearchSnippet[];
}

export const RESEARCH_DIR = "research";

/** The file name for an employer: its ledger key, made safe for a path. */
export function researchFileName(company: string): string {
  const slug = companyKey(company)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${slug === "" ? "unknown" : slug}.json`;
}

/** A heading that introduces the employer rather than the role. */
function isAboutHeading(line: string, company: string): boolean {
  const l = line.trim().replace(/[:\-*#]+$/g, "").replace(/^[#*\s]+/, "").trim().toLowerCase();
  if (l.length === 0 || l.length > 60) return false;
  const name = companyKey(company).toLowerCase();
  return (
    /^(about us|about the (company|organisation|organization|business|team|firm|group|client|employer)|who we are|our (company|story|mission|purpose|values|culture)|why (join|work (for|with)) us|the (company|organisation|organization|opportunity and organisation))$/.test(l) ||
    (name.length >= 3 && (l === `about ${name}` || l === `why ${name}` || l === `why join ${name}` || l === `working at ${name}`))
  );
}

/** A short line that starts another section of the ad. */
function isHeading(line: string): boolean {
  const t = line.trim();
  if (t === "" || t.length > 60) return false;
  if (/[:]\s*$/.test(t)) return true;
  if (/^#{1,6}\s/.test(t)) return true;
  // A short line with no full stop, mostly capitalised words: "Key Responsibilities".
  const words = t.split(/\s+/);
  return !/[.!?]$/.test(t) && words.length <= 6 && words.every((w) => /^[A-Z&(]/.test(w) || /^(and|of|the|to|for|we|you|a|at|in|on|with|our)$/i.test(w));
}

/** Sentences of a passage, trimmed, of a length worth quoting. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z"'])/)
    .map((s) => s.trim().replace(/^[-*•\s]+/, ""))
    .filter((s) => s.length >= 30 && s.length <= 400);
}

/**
 * Sentences that are in the employer's voice but are not about the employer.
 *
 * Found on the first run on the Pi (12 October 2026): half of what the about
 * passages yielded was equal-opportunity boilerplate, a call to apply, or the
 * role's hours. None of it is a reason to want this employer, and a letter
 * built on "we are an equal opportunity employer" reads as one that found
 * nothing to say.
 */
const NOT_ABOUT_EMPLOYER =
  /\b(you|your|you'll|you're|apply|applications?|applicants?|candidates?|equal opportunit\w*|diverse|diversity|inclusive|inclusion|discriminat\w*|harassment|accommodat\w*|aboriginal|torres strait|lgbt\w*|disabilit\w*|citizen\w*|working hours|hours of work|roster|salary|remuneration|benefits?|perks?|training provided|join our team|join us|opportunity for|this role|the role|this position|the position|what we offer|deals?|discount|beat any|privacy|cookies?)\b/i;

/** Whether a sentence says something about the employer itself. */
export function aboutTheEmployer(sentence: string): boolean {
  return !NOT_ABOUT_EMPLOYER.test(sentence) && !/[?!]$/.test(sentence.trim());
}

/**
 * What the advertisement says about the employer, verbatim.
 *
 * Under an "About us" style heading when there is one; otherwise sentences in
 * the employer's own voice about itself ("We are", "Our mission", "<Company>
 * is"). Duties and requirements are left alone: they are about the role.
 */
export function aboutFromAd(body: string, company: string): string[] {
  const lines = body.split(/\r?\n/);
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isAboutHeading(lines[i] ?? "", company)) continue;
    const passage: string[] = [];
    for (let j = i + 1; j < lines.length && passage.join(" ").length < 1500; j++) {
      const line = lines[j] ?? "";
      if (passage.length > 0 && isHeading(line)) break;
      if (line.trim() !== "") passage.push(line.trim());
    }
    found.push(...sentencesOf(passage.join(" ")).filter(aboutTheEmployer));
  }
  if (found.length === 0) {
    const name = companyKey(company).toLowerCase();
    for (const s of sentencesOf(body)) {
      const l = s.toLowerCase();
      const selfDescribing =
        /^(we are|we're|we have been|we help|we build|we provide|we exist|our (mission|purpose|vision|values|team|clients|business))/.test(l) ||
        (name.length >= 3 && (l.startsWith(`${name} is `) || l.startsWith(`at ${name}, we`) || l.startsWith(`at ${name} we`)));
      if (selfDescribing && aboutTheEmployer(s)) found.push(s);
    }
  }
  return [...new Set(found)].slice(0, 8);
}

/** Hosts that are a job board, an ATS or a link shortener, never the employer's own site. */
const NOT_EMPLOYER = /(^|\.)(seek\.com\.au|jora\.com|linkedin\.com|indeed\.com|glassdoor\.com|greenhouse\.io|lever\.co|workable\.com|smartrecruiters\.com|ashbyhq\.com|myworkdayjobs\.com|workday\.com|employmenthero\.com|jobadder\.com|pageuppeople\.com|applynow\.net\.au|livehire\.com|bamboohr\.com|teamtailor\.com|recruitee\.com|jobvite\.com|icims\.com|successfactors\.com|taleo\.net|forms\.gle|google\.com|bit\.ly|facebook\.com|instagram\.com|youtube\.com|twitter\.com|x\.com|tiktok\.com|adzuna\.com\.au|workforceaustralia\.gov\.au|loom\.com|calendly\.com)$/i;

/** The distinctive words of a company name: four letters or more, not generic (name-words.ts). */
export function distinctiveTokens(company: string): string[] {
  return companyKey(company)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !isGenericNameWord(w));
}

/**
 * Hosts anybody can publish on or mail from: a page there is somebody's, and
 * never the employer's by its host, whatever the name in front of it says.
 */
const SHARED_PLATFORM =
  /(^|\.)(wordpress\.com|medium\.com|github\.io|github\.com|substack\.com|tumblr\.com|wixsite\.com|weebly\.com|squarespace\.com|notion\.site|gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|live\.com|yahoo\.com|icloud\.com|bigpond\.com)$|(^|\.)blogspot\.[a-z.]+$/i;

/** A job board, an ATS, a social site, a shortener or a shared platform: never the employer's own. */
function sharedHost(host: string): boolean {
  return NOT_EMPLOYER.test(host) || SHARED_PLATFORM.test(host);
}

/** Two-part public suffixes, so `westpac.com.au` is Westpac's and `westpac.com.au.evil.com` is evil.com's. */
const TWO_PART_SUFFIXES = new Set([
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
  "co.nz", "net.nz", "org.nz", "govt.nz", "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.sg", "com.hk", "co.jp", "co.in", "com.br", "co.za",
]);

/** The label a host is registered under: the one before its public suffix, or null. */
function registeredLabel(host: string): string | null {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".").filter((l) => l !== "");
  if (labels.length < 2) return null;
  const suffix = labels.length >= 3 && TWO_PART_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
  return labels[labels.length - suffix - 1] ?? null;
}

/**
 * The domain a host is registered under: its registered label and public
 * suffix (`westpac.com.au` for `careers.westpac.com.au`), or null. The
 * speculative-letter step (speculative-targets.ts) keeps only an address on
 * this domain or under it, so the suffix table is shared rather than copied.
 */
export function registeredDomain(host: string): string | null {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".").filter((l) => l !== "");
  const label = registeredLabel(host);
  if (label === null) return null;
  const suffix = labels.length >= 3 && TWO_PART_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
  return labels.slice(labels.length - suffix - 1).join(".");
}

/** Words an acronym leaves out ("Bank of Queensland" is BOQ; "Commonwealth Bank of Australia" is CBA). */
const ACRONYM_STOP_WORDS: ReadonlySet<string> = new Set(["of", "the", "and", "for", "a", "an"]);

/**
 * Every label a host of the employer's may be registered under, and no other.
 * A single label qualifies only when it equals:
 *
 *  - the name's words joined, with or without hyphens ("recordpoint",
 *    "insigniafinancial", "bankofqueensland", "acme-software"), or its
 *    distinctive words joined when there are two or more ("bankqueensland");
 *  - the name's acronym, three letters or more ("nab" for National Australia
 *    Bank, "boq" for Bank of Queensland), with the small words in or out;
 *  - its first distinctive word, when that is not a place or a common word
 *    ("xero", "westpac", but not "queensland" or "bank").
 *
 * Until 22 October 2026 every distinctive word was a label, so queensland.com
 * was Bank of Queensland's and bank.com.au National Australia Bank's (final
 * review A re-review, N11).
 */
function employerLabels(company: string): Set<string> {
  const words = companyKey(company).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");
  const distinctive = distinctiveTokens(company);
  if (distinctive.length === 0) return new Set();
  const labels = new Set<string>([words.join(""), words.join("-")]);
  if (distinctive.length >= 2) {
    labels.add(distinctive.join(""));
    labels.add(distinctive.join("-"));
  }
  const first = distinctive[0];
  if (first !== undefined && !PLACE_OR_COMMON_WORDS.has(first)) labels.add(first);
  const initials = (list: string[]): string => list.map((w) => w.charAt(0)).join("");
  for (const acronym of [initials(words), initials(words.filter((w) => !ACRONYM_STOP_WORDS.has(w)))]) {
    if (acronym.length >= 3) labels.add(acronym);
  }
  return labels;
}

/** One link an advertisement prints: its host, and the sentence it stands in. */
interface AdLink {
  host: string;
  sentence: string;
}

/** The sentence of `line` that holds the character at `index`. */
function sentenceAt(line: string, index: number): string {
  let from = 0;
  for (const boundary of line.matchAll(/[.!?]+\s+/g)) {
    const to = (boundary.index ?? 0) + boundary[0].length;
    if (index < to) return line.slice(from, to);
    from = to;
  }
  return line.slice(from);
}

/**
 * The links an advertisement prints, in order, each with the sentence it stands
 * in, leaving out job boards, ATSs, social sites, shorteners and shared
 * platforms: a link there is to somebody else's page, whatever its path says.
 *
 * An email address's domain is matched too ("careers@partech.com"), and that is
 * fine: it is still a domain the employer printed (a gmail address is not).
 */
function linksInAd(body: string): AdLink[] {
  const links: AdLink[] = [];
  for (const line of body.split(/\r?\n/)) {
    const candidates = line.matchAll(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|com\.au|net|net\.au|org|org\.au|io|co|ai|edu\.au|gov\.au|au)\b(?:\/[^\s)"'<>]*)?/gi);
    for (const found of candidates) {
      const raw = found[0];
      let url: URL;
      try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      } catch {
        continue;
      }
      const host = url.hostname.toLowerCase();
      if (!sharedHost(host)) links.push({ host, sentence: sentenceAt(line, found.index ?? 0) });
    }
  }
  return links;
}

/** The hosts of the links an advertisement prints (`linksInAd`), in order. */
export function hostsLinkedFromAd(body: string): string[] {
  return linksInAd(body).map((l) => l.host);
}

/**
 * Whether a host is the employer's by its name: the label it is registered
 * under EQUALS a distinctive word of the company name, or the name's words
 * joined, and it is not a job board, a social site or a shared platform. A name
 * of only generic words names no host.
 *
 * Until 22 October 2026 this asked whether the host contained a word anywhere,
 * so atlassian.com was Atlas's, xerox.com Xero's, xero.wordpress.com Xero's
 * and westpac.com.au.evil.com Westpac's (final review A re-review, N1).
 */
export function hostNamesEmployer(host: string, company: string): boolean {
  const lower = host.toLowerCase();
  if (sharedHost(lower)) return false;
  const label = registeredLabel(lower);
  return label !== null && employerLabels(company).has(label);
}

/**
 * The hosts the advertisement presents as the employer's own site: a link in a
 * sentence that says "our website", "our site" or "visit us at", and never one
 * that speaks of a client. A link the ad merely mentions ("Read the story at
 * abc.net.au/...", "Visit our client's website at ...") is not one.
 *
 * Until 22 October 2026 any line with "our", "us" or "we" and a word like
 * "visit" or "learn more" qualified, so a recruiter's client and a press story
 * could read as the employer's (final review A re-review, N10).
 */
function ownSitesFromAd(body: string): string[] {
  const ownSite = /\b(?:our\s+(?:web\s?site|site)|visit\s+us\s+at)\b/i;
  return linksInAd(body)
    .filter((l) => ownSite.test(l.sentence) && !/client/i.test(l.sentence))
    .map((l) => l.host);
}

/**
 * The employer's own website, when the advertisement links it.
 *
 * Only a link whose host names the employer by the rule above (`partech.com`
 * for Partech), never a guess built from the name, and never a link to some
 * other site the ad happened to mention.
 */
export function employerSiteFromAd(body: string, company: string): string | null {
  const host = hostsLinkedFromAd(body).find((h) => hostNamesEmployer(h, company));
  return host === undefined ? null : `https://${host}/`;
}

/**
 * Whether a page may be a source of facts about the employer: its host names
 * the employer (`hostNamesEmployer`), or it is on a site the advertisement
 * presents as the employer's own (`ownSitesFromAd`, compared with any `www.`
 * taken off). Never a shared platform, whatever the ad prints. The research
 * step asks it of the page cited and again of the page a redirect ends on.
 *
 * Added 22 October 2026 for the research step (research/employer-facts.ts),
 * which kept any page a quote was found on, so a namesake's press release or a
 * news story about a different company of the same name could become a fact
 * about this one (final review A, finding 3), and made strict the same day
 * (re-review, N1 and N4). It cannot tell apart two companies registered under
 * the same word, and says no more than it can.
 */
export function pageAboutEmployer(url: string, company: string, adBody: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (sharedHost(host)) return false;
  if (hostNamesEmployer(host, company)) return true;
  const bare = (h: string): string => h.replace(/^www\./, "");
  return ownSitesFromAd(adBody).some((linked) => bare(linked) === bare(host));
}

// The address test and the fetch that applies it live in extract/guarded-fetch.ts,
// shared with the quote verification, and this module keeps exporting the test
// so everything that imported it from here still finds it.
export { isPrivateAddress } from "./extract/guarded-fetch.js";

/** The text of a page's description and paragraphs, tags removed. */
export function siteSentences(html: string, company: string): string[] {
  const decode = (s: string): string =>
    s
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;|&#8217;|&rsquo;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#\d+;/g, " ");
  const metas = [...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*>/gi)]
    .map((m) => /content=["']([^"']*)["']/i.exec(m[0])?.[1] ?? "")
    .map(decode);
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .match(/<p[^>]*>[\s\S]*?<\/p>/gi) ?? [];
  const paragraphs = body.map((p) => decode(p.replace(/<[^>]+>/g, " ")));
  const name = companyKey(company).toLowerCase();
  const tokens = distinctiveTokens(company);
  const picked: string[] = [];
  for (const s of [...metas.flatMap(sentencesOf), ...paragraphs.flatMap(sentencesOf)]) {
    const l = s.toLowerCase();
    const aboutItself = /\b(we|our|us)\b/.test(l) || l.includes(name) || tokens.some((t) => l.includes(t));
    if (!aboutItself || !aboutTheEmployer(s) || /javascript|browser|subscribe|sign up|log in|copyright/i.test(s)) continue;
    picked.push(s);
  }
  return [...new Set(picked)].slice(0, 6);
}

/**
 * Read the employer's homepage when robots.txt allows it.
 *
 * Where the homepage ends up is asked as the cited pages of the research step
 * are (final review A re-review, N9, 22 October 2026): a site that redirects to
 * another company's page is not the employer's, and what it says is not kept as
 * the employer's own words. A redirect to another origin is read only if that
 * origin's robots.txt allows it too.
 */
export async function readEmployerSite(
  url: string,
  company: string,
  adBody: string,
  deps?: FetchDeps,
): Promise<{ outcome: string; sentences: string[] }> {
  const origin = new URL(url).origin;
  // A missing robots.txt permits everything; an unreadable answer is treated
  // as missing only when the host clearly answered (a 404 or 410).
  const robots = await robotsAllow(`${origin}/`, deps);
  if (!robots.ok) return { outcome: `${robots.why}; not read`, sentences: [] };
  const page = await guardedFetch(`${origin}/`, deps);
  if (!page.ok) return { outcome: page.why, sentences: [] };
  if (!pageAboutEmployer(page.finalUrl, company, adBody)) {
    return { outcome: `the page redirected to ${new URL(page.finalUrl).host}, which is not the employer's; not read`, sentences: [] };
  }
  if (new URL(page.finalUrl).origin !== origin) {
    const landed = await robotsAllow(page.finalUrl, deps);
    if (!landed.ok) return { outcome: `after a redirect to ${new URL(page.finalUrl).host}: ${landed.why}; not read`, sentences: [] };
  }
  const sentences = siteSentences(page.text, company);
  return { outcome: sentences.length === 0 ? "read; nothing about the employer found" : `read ${String(sentences.length)} sentence(s)`, sentences };
}

/** The research on file for an employer, or null. */
export async function loadResearch(syncRoot: string, company: string): Promise<CompanyResearch | null> {
  try {
    return JSON.parse(await readFile(join(syncRoot, RESEARCH_DIR, researchFileName(company)), "utf8")) as CompanyResearch;
  } catch {
    return null;
  }
}

/**
 * Research as a writer is shown it: sentences with no figure in them.
 *
 * A figure from the employer's page in a letter is refused at the door (every
 * number must be in USER.md), so offering one only costs the letter.
 */
export function researchForWriter(research: CompanyResearch | null): string[] {
  return (research?.snippets ?? []).map((s) => s.text).filter((t) => !/\d/.test(t));
}

/** Research one employer from one of its ads. */
export async function researchEmployer(company: string, ad: RawAd, readSites: boolean, deps?: FetchDeps): Promise<CompanyResearch> {
  const research: CompanyResearch = {
    company,
    key: companyKey(company),
    researched_at: new Date().toISOString(),
    sources: [],
    snippets: [],
  };
  const fromAd = aboutFromAd(ad.body ?? "", company);
  research.sources.push({ url: ad.url, kind: "ad", outcome: `${String(fromAd.length)} sentence(s) about the employer` });
  research.snippets.push(...fromAd.map((text) => ({ text, source: ad.url, kind: "ad" as const })));
  const site = employerSiteFromAd(ad.body ?? "", company);
  if (site !== null && readSites) {
    const read = await readEmployerSite(site, company, ad.body ?? "", deps);
    research.sources.push({ url: site, kind: "site", outcome: read.outcome });
    research.snippets.push(...read.sentences.map((text) => ({ text, source: site, kind: "site" as const })));
  } else if (site !== null) {
    // Either --no-sites or this run's site budget was spent; the next run
    // reads it, because a file without a site sentence is refreshed later.
    research.sources.push({ url: site, kind: "site", outcome: "linked; not read this run" });
  }
  return research;
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const profile: Profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);
  const valueOf = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  // Caps the employer sites read, which cost a request each. Reading the ad
  // costs nothing and is done for every employer due.
  const limit = Number(valueOf("--limit") ?? "40") || 40;
  const refreshDays = Number(valueOf("--refresh-days") ?? "30") || 30;
  const readSites = !args.includes("--no-sites");
  const sent = await ledgerJobIds(syncRoot);

  // The employers a letter may be written to: model-scored, unsent, at or
  // above the letter threshold. Highest score first, one ad per employer.
  const byEmployer = new Map<string, { company: string; id: string; score: number }>();
  for (const file of await readdir(profile.jobsDir).catch(() => [] as string[])) {
    if (!file.endsWith(".json")) continue;
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    if (sent.has(job.id) || typeof job.fitness_score !== "number" || isEstimate(job.scored_by)) continue;
    if (job.fitness_score < CONFIG.coverLetterThreshold || (job.company ?? "").trim() === "") continue;
    const name = researchFileName(job.company);
    const held = byEmployer.get(name);
    if (held === undefined || held.score < job.fitness_score) byEmployer.set(name, { company: job.company, id: job.id, score: job.fitness_score });
  }

  await mkdir(join(syncRoot, RESEARCH_DIR), { recursive: true });
  const due: Array<{ file: string; company: string; id: string; score: number }> = [];
  for (const [file, entry] of byEmployer) {
    try {
      const path = join(syncRoot, RESEARCH_DIR, file);
      const age = (Date.now() - (await stat(path)).mtimeMs) / 86_400_000;
      const held = JSON.parse(await readFile(path, "utf8")) as CompanyResearch;
      // A site the ad linked and a run had no budget to read is read next run,
      // not in thirty days.
      const siteWaiting = held.sources.some((s) => s.kind === "site" && s.outcome.startsWith("linked; not read"));
      if (age < refreshDays && !(siteWaiting && readSites)) continue;
    } catch {
      // None on file, or one that will not parse: research it again.
    }
    due.push({ file, ...entry });
  }
  // The employers whose letters are about to be written or reviewed come
  // first: the roles the newest autopilot run held back.
  const waiting = await waitingIds(join(syncRoot, "apply-runs"));
  due.sort((a, b) => Number(waiting.has(b.id)) - Number(waiting.has(a.id)) || b.score - a.score);
  console.log(
    `research [${profile.slug}]: ${String(byEmployer.size)} employer(s) with a role at or above the letter threshold, ` +
      `${String(due.length)} without research from the last ${String(refreshDays)} days ` +
      `(${String(due.filter((d) => waiting.has(d.id)).length)} the autopilot is waiting on); sites read for at most ${String(limit)}`,
  );
  let withSnippets = 0;
  let sitesRead = 0;
  let siteBudget = limit;
  for (const entry of due) {
    let ad: RawAd;
    try {
      ad = JSON.parse(await readFile(join(profile.rawDir, `${entry.id}.json`), "utf8")) as RawAd;
    } catch {
      console.log(`  ${entry.company}: no raw ad for ${entry.id}; skipped`);
      continue;
    }
    const linked = employerSiteFromAd(ad.body ?? "", entry.company) !== null;
    const research = await researchEmployer(entry.company, ad, readSites && siteBudget > 0);
    if (readSites && linked && siteBudget > 0) siteBudget -= 1;
    if (research.snippets.length > 0) withSnippets += 1;
    if (research.snippets.some((s) => s.kind === "site")) sitesRead += 1;
    await writeFileAtomic(join(syncRoot, RESEARCH_DIR, entry.file), `${JSON.stringify(research, null, 2)}\n`);
    if (research.snippets.length > 0 || waiting.has(entry.id)) {
      console.log(`  ${entry.company}: ${research.sources.map((s) => `${s.kind} ${s.outcome}`).join("; ")}`);
    }
    if (research.sources.some((s) => s.kind === "site")) await sleep(1500);
  }
  // Counted out loud: a run that found nothing about anybody is a parser that
  // stopped matching, not a set of employers with nothing to say.
  console.log(
    `research [${profile.slug}]: ${String(withSnippets)} of ${String(due.length)} employer(s) have something in their own words; ` +
      `${String(sitesRead)} from their own site`,
  );
}

/** Ids the newest autopilot run held back for want of a review or a letter. */
async function waitingIds(applyRunsDir: string): Promise<Set<string>> {
  const names = (await readdir(applyRunsDir).catch(() => [] as string[]))
    .filter((n) => n.startsWith("autopilot-") && n.endsWith(".json"))
    .sort();
  const newest = names[names.length - 1];
  if (newest === undefined) return new Set();
  try {
    const run = JSON.parse(await readFile(join(applyRunsDir, newest), "utf8")) as {
      outcomes?: Array<{ job_id?: string; outcome?: string }>;
    };
    return new Set(
      (run.outcomes ?? [])
        .filter((o) => o.outcome === "skipped_unreviewed" || o.outcome === "skipped_no_letter")
        .map((o) => o.job_id ?? "")
        .filter((id) => id !== ""),
    );
  } catch {
    return new Set();
  }
}

if (process.argv[1]?.endsWith("research-company.ts") === true || process.argv[1]?.endsWith("research-company.js") === true) {
  main().catch((err: unknown) => {
    console.error("research failed:", err);
    process.exit(1);
  });
}
