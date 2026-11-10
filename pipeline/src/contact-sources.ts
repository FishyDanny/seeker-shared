// Local contact sources — everything Seeker can work out without asking anyone.
//
// Three quite different things happen in this file and the distinction between
// them is the whole point:
//
//   1. HARVESTING reads addresses and names the employer published in the ad.
//      That is evidence. It is quoted verbatim and never paraphrased.
//   2. DOMAIN RESOLUTION works out which mail domain the company uses. An
//      address seen in the ad settles it; otherwise the company name is turned
//      into candidate domains and DNS is asked which of them accept mail.
//   3. PATTERN GENERATION combines a name with a domain into addresses that
//      would exist if the organisation used a common naming convention.
//
// Only the first is knowledge. The third produces plausible strings, and a
// plausible string presented as a contact is the same failure mode the resume
// guardrails exist to prevent — it reads as something Seeker found out, when
// nothing was found out at all. So a constructed address carries source
// "pattern" from here to the screen, and no code path launders it into "ad".

import { createHash } from "node:crypto";
import type {
  ContactCandidate,
  ContactEvidence,
  ContactSourceKind,
  DomainCandidate,
} from "./types.js";

/** Matches an address anywhere in prose. Trailing punctuation is trimmed after. */
const EMAIL_PATTERN =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/g;

/** Strict form, for validating an address before it is trusted or shelled out. */
const STRICT_EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && STRICT_EMAIL.test(value);
}

/**
 * Domains that are never the employer's, however often they appear in an ad.
 *
 * The boards themselves head this list: every SEEK ad body can mention seek.com.au,
 * and pattern-generating against a job board would produce addresses at a company
 * the operator is not applying to.
 */
const NON_EMPLOYER_DOMAINS = new Set([
  "seek.com.au",
  "seek.com",
  "seek.co.nz",
  "jora.com",
  "jora.com.au",
  "indeed.com",
  "au.indeed.com",
  "linkedin.com",
  "workforceaustralia.gov.au",
  "example.com",
  "example.com.au",
  "yourcompany.com",
  "domain.com",
  "email.com",
  "company.com",
]);

/**
 * Free mail providers. An address at one of these is a perfectly real contact —
 * small employers and independent recruiters use them constantly — but the
 * domain says nothing about the company, so it must never become the domain
 * other addresses are patterned against. Guessing first.last@gmail.com is
 * guessing at a stranger.
 */
const WEBMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "hotmail.com.au",
  "outlook.com",
  "outlook.com.au",
  "live.com",
  "live.com.au",
  "yahoo.com",
  "yahoo.com.au",
  "icloud.com",
  "me.com",
  "bigpond.com",
  "bigpond.net.au",
  "optusnet.com.au",
  "iinet.net.au",
  "proton.me",
  "protonmail.com",
]);

export function isWebmail(domain: string): boolean {
  return WEBMAIL_DOMAINS.has(domain.toLowerCase());
}

/** Extensions that mean the match was a filename, not an address. */
const FILE_SUFFIX = /\.(png|jpe?g|gif|webp|svg|css|js|pdf|docx?)$/i;

/**
 * Legal and geographic decoration stripped when building a domain from a company
 * name. "Acme Digital Pty Ltd" is almost never acmedigitalptyltd.com.au.
 */
const NAME_NOISE = new Set([
  "pty",
  "ltd",
  "ltd.",
  "limited",
  "proprietary",
  "inc",
  "inc.",
  "incorporated",
  "llc",
  "plc",
  "corp",
  "corp.",
  "corporation",
  "company",
  "co",
  "co.",
  "the",
  "and",
  "&",
  "australia",
  "australian",
  "aus",
  "anz",
  "nz",
  "international",
  "global",
]);

/**
 * Words that mean a capitalised phrase is a role, a team or a place rather than
 * a person. "Please contact Human Resources" names no one.
 *
 * This is a blocklist rather than a name dictionary on purpose: a dictionary
 * would reject every name not in it, and rejecting a real recruiter's name is a
 * worse failure than passing one odd phrase through to a panel that shows the
 * sentence it came from.
 */
const NOT_A_PERSON = new Set([
  "team",
  "human",
  "resources",
  "hr",
  "recruitment",
  "recruiting",
  "recruiter",
  "talent",
  "acquisition",
  "hiring",
  "manager",
  "director",
  "careers",
  "career",
  "people",
  "culture",
  "department",
  "office",
  "group",
  "company",
  "employer",
  "position",
  "role",
  "job",
  "vacancy",
  "application",
  "applications",
  "applicant",
  "candidate",
  "candidates",
  "us",
  "our",
  "we",
  "you",
  "your",
  "please",
  "apply",
  "click",
  "here",
  "today",
  "now",
  "immediately",
  "confidential",
  "confidentially",
  "discussion",
  "conversation",
  "chat",
  "enquiries",
  "enquiry",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "sydney",
  "melbourne",
  "brisbane",
  "perth",
  "adelaide",
  "canberra",
  "hobart",
  "darwin",
  "australia",
  "australian",
  "nsw",
  "vic",
  "qld",
  "wa",
  "sa",
  "act",
  "nt",
  "tas",
  // Words that turn up in the competency prose ads are made of. Every one of
  // these was harvested as somebody's name before it was added.
  "detail",
  "details",
  "accuracy",
  "full",
  "work",
  "rights",
  "excellent",
  "strong",
  "experience",
  "skills",
  "ability",
  "attention",
  "via",
  "join",
  "about",
  "more",
  "further",
  "information",
  "all",
  "any",
  "this",
  "that",
  "if",
  "for",
  "with",
  "and",
  "the",
  "a",
  "an",
  "to",
  "of",
  "or",
  "on",
  "at",
  "is",
  "are",
  "be",
  // Departments and functions. An ad saying "email Finance" names a team.
  "finance",
  "sales",
  "marketing",
  "operations",
  "support",
  "admin",
  "administration",
  "legal",
  "payroll",
  "accounts",
  "queue",
  "queues",
  "roster",
  "allowance",
  "salary",
  "benefits",
  "training",
  "safety",
  "quality",
  "service",
  "services",
  "customer",
  "client",
  "project",
  "projects",
  "product",
  "business",
  "technology",
  "engineering",
  "data",
  "digital",
]);

/** A person's name: one to three capitalised words, allowing O'Brien and Smith-Jones. */
const NAME = "[A-Z][A-Za-z'’-]{1,20}(?: [A-Z][A-Za-z'’-]{1,20}){0,2}";

/**
 * Make a lead-in word match either case, without the `i` flag.
 *
 * The flag is not an option here and the reason is worth stating: NAME requires a
 * capital letter precisely so ordinary prose cannot satisfy it, and `i` lifts
 * that requirement from the name as well as the lead-in. The result is not a
 * near miss — run case-insensitively over 1,485 real ads, "attention to detail"
 * harvests a contact called "to detail" from a third of them.
 */
function caseFold(word: string): string {
  const first = word[0];
  return `[${first.toUpperCase()}${first.toLowerCase()}]${word.slice(1)}`;
}

/**
 * Lead-ins that introduce a contact person.
 *
 * Every one requires an explicit invitation to make contact. Patterns like
 * "<Name> said" or "reporting to <Name>" are deliberately absent: an ad that
 * mentions the CEO in passing has not offered them as the person to write to,
 * and harvesting them would produce a confident address for someone who never
 * asked to hear from applicants.
 */
const PERSON_PATTERNS: RegExp[] = [
  new RegExp(`(?:please\\s+)?(?:${["call", "phone", "email", "e-mail"].map(caseFold).join("|")})\\s+(${NAME})`, "g"),
  new RegExp(
    `(?:${["reach out", "speak", "talk", "chat"].map(caseFold).join("|")})\\s+(?:to|with)\\s+(${NAME})`,
    "g",
  ),
  new RegExp(
    `(?:${["enquiries", "questions", "queries"].map(caseFold).join("|")})[^.\\n]{0,40}?\\bto\\s+(${NAME})`,
    "g",
  ),
  // The colon is mandatory. "Attention to detail" is a competency in half the
  // ads on the board; "Attention: Jane Smith" is an instruction to write to her.
  new RegExp(`(?:${["attention", "attn"].map(caseFold).join("|")}):\\s*(${NAME})`, "g"),
  new RegExp(
    `(?:${["consultant", "recruiter", "hiring manager", "contact person", "contact"].map(caseFold).join("|")})\\s*[:\\u2013\\u2014-]\\s*(${NAME})`,
    "g",
  ),
  // "Jane Smith on 0400 000 000" — a name immediately in front of a phone number
  // is being offered as the person to ring.
  new RegExp(`(${NAME})\\s+(?:on|at)\\s+(?:\\+?61\\s?|0)[2-9][\\d\\s()-]{7,}`, "g"),
];

/** The `contact <Name>` case needs its own capture because of the optional "our". */
const CONTACT_PATTERN = new RegExp(
  `(?:[Pp]lease\\s+)?[Cc]ontact\\s+(?:our\\s+)?(${NAME})`,
  "g",
);

/** Role words that make a trailing phrase a job title rather than more prose. */
const TITLE_HINT =
  /(manager|director|consultant|recruiter|partner|lead|head|officer|coordinator|specialist|advisor|adviser|principal|associate|executive|founder|owner|ceo|cto|coo)/i;

/**
 * Words that end a job title and start the next clause.
 *
 * Without this the title runs on into whatever followed it: a real ad yielded
 * "Digital Talent Acquisition Lead via email ************@abc.ne", which is a
 * title, a preposition and SEEK's redaction of an address all in one field.
 */
const TITLE_STOP = new Set([
  "via",
  "on",
  "at",
  "for",
  "to",
  "or",
  "and",
  "by",
  "with",
  "email",
  "e-mail",
  "phone",
  "tel",
  "mob",
  "mobile",
  "call",
  "contact",
  "if",
  "about",
]);

/** Titles longer than this are prose that happened to contain a role word. */
const TITLE_MAX_WORDS = 6;

/**
 * Cut a captured phrase down to the title itself.
 *
 * Returns null when nothing survives, which is the right answer more often than
 * a truncated guess: the title is decoration on a contact row, and a wrong one
 * misdescribes a real person's job to their face in the email that follows.
 */
function trimTitle(raw: string): string | null {
  const words: string[] = [];
  for (const word of raw.trim().split(/\s+/)) {
    if (TITLE_STOP.has(word.toLowerCase())) break;
    // Nobody's job title contains an address or a URL. Signature blocks run the
    // two together with no separator a word list can catch — one real ad gives
    // "Talent Acquisition Partner e:recruiter.example@unsw.edu.au", where the stop
    // word would have to be the whole address.
    if (word.includes("@") || word.includes("://")) break;
    // Contact-detail prefixes from the same signature blocks: "e:", "t:", "m:".
    if (/^[a-z]:/i.test(word)) break;
    words.push(word);
    if (words.length >= TITLE_MAX_WORDS) break;
  }
  const title = words.join(" ").replace(/[,;:.–—-]+$/, "").trim();
  if (title.length < 3 || !TITLE_HINT.test(title)) return null;
  return title;
}

/**
 * Strings that look like domains and are not.
 *
 * Framework names are the whole problem: "ASP.NET" in a requirements list parses
 * as a hostname under any pattern loose enough to catch "acme.com.au" written
 * without a scheme, and it was duly offered as an employer domain before this
 * list existed.
 */
const NOT_A_DOMAIN = new Set([
  "asp.net",
  "vb.net",
  "ado.net",
  "ml.net",
  "dot.net",
  "socket.io",
  "node.js",
  "next.js",
  "nuxt.js",
  "vue.js",
  "three.js",
  "d3.js",
  "express.co",
  "sass.io",
  "k8s.io",
  "kubernetes.io",
  "docker.io",
  "github.io",
  "github.com",
  "gitlab.com",
  "stackoverflow.com",
  "google.com",
  "microsoft.com",
  "apple.com",
  "facebook.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "instagram.com",
]);

export interface HarvestedEmail {
  email: string;
  /** The sentence it sits in, quoted exactly. */
  quote: string;
  /** A name mentioned in the same sentence, when one is. */
  name?: string;
}

export interface HarvestedPerson {
  name: string;
  role_title?: string;
  quote: string;
}

/**
 * Pull the sentence around a match, so the panel can show what was actually
 * written rather than an address floating free of its context.
 *
 * Bounded to a window rather than split on punctuation: ad bodies routinely
 * arrive as one unbroken block with no full stops at all, and a sentence
 * splitter on that text returns the entire ad.
 */
function quoteAround(text: string, index: number, length: number): string {
  const WINDOW = 140;
  let start = Math.max(0, index - WINDOW);
  let end = Math.min(text.length, index + length + WINDOW);

  // Prefer a sentence or line boundary inside the window.
  const before = text.slice(start, index);
  const boundary = Math.max(
    before.lastIndexOf(". "),
    before.lastIndexOf("\n"),
    before.lastIndexOf("! "),
    before.lastIndexOf("? "),
  );
  if (boundary >= 0) start += boundary + 1;

  const after = text.slice(index + length, end);
  const stop = after.search(/[.!?\n]/);
  if (stop >= 0) end = index + length + stop + 1;

  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).trim().replace(/\s+/g, " ")}${suffix}`;
}

/** Split an address off its trailing punctuation: "jane@acme.com." keeps the dot. */
function trimAddress(raw: string): string {
  return raw.replace(/[.,;:)\]}>'"]+$/, "");
}

export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).toLowerCase();
}

/**
 * Is this phrase plausibly a person's name?
 *
 * Every word is checked against the not-a-person list, so "Talent Acquisition"
 * fails on both words and "Jane Smith" fails on neither. A single capitalised
 * word is allowed — plenty of ads say "contact Sarah" and nothing else.
 */
function looksLikePerson(name: string, company: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length === 0 || words.length > 3) return false;
  // "Smith-Jones" is a surname; "End-to-end" is a bullet point. A real
  // hyphenated name capitalises both halves.
  if (/-[a-z]/.test(name)) return false;
  for (const word of words) {
    const bare = word.toLowerCase().replace(/[^a-z]/g, "");
    if (bare.length < 2) return false;
    if (NOT_A_PERSON.has(bare)) return false;
  }
  // A phrase that is part of the company name is the employer, not an employee.
  const flatCompany = company.toLowerCase().replace(/[^a-z]/g, "");
  const flatName = name.toLowerCase().replace(/[^a-z]/g, "");
  if (flatCompany !== "" && flatCompany.includes(flatName)) return false;
  return true;
}

/**
 * Read every address the ad published, with the text around each one.
 *
 * Addresses are deduplicated case-insensitively — an ad that repeats the same
 * mailbox in the body and again in a signature block should produce one contact,
 * not two identical rows.
 */
export function harvestEmails(body: string): HarvestedEmail[] {
  const seen = new Map<string, HarvestedEmail>();
  EMAIL_PATTERN.lastIndex = 0;

  for (const match of body.matchAll(EMAIL_PATTERN)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const email = trimAddress(raw).toLowerCase();
    if (!isValidEmail(email)) continue;
    if (FILE_SUFFIX.test(email)) continue;
    if (NON_EMPLOYER_DOMAINS.has(domainOf(email))) continue;
    if (seen.has(email)) continue;

    const quote = quoteAround(body, index, raw.length);
    seen.set(email, { email, quote });
  }
  return [...seen.values()];
}

/**
 * Read the people the ad invited applicants to contact.
 *
 * Conservative by construction — see PERSON_PATTERNS. A name that appears with
 * no invitation attached is left where it is.
 */
export function harvestPeople(body: string, company: string): HarvestedPerson[] {
  const seen = new Map<string, HarvestedPerson>();

  const consider = (name: string, index: number, length: number): void => {
    const cleaned = name.trim();
    if (!looksLikePerson(cleaned, company)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;

    const quote = quoteAround(body, index, length);
    // A title sitting immediately after the name, separated by a comma, pipe or
    // dash, is the person's role. Only kept when it reads like one.
    const after = body.slice(index + length, index + length + 80);
    const titleMatch = after.match(/^\s*[,|–—-]\s*([A-Z][^,|\n]{2,60})/);
    const title = titleMatch ? trimTitle(titleMatch[1]) : null;

    seen.set(key, { name: cleaned, role_title: title ?? undefined, quote });
  };

  for (const pattern of PERSON_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of body.matchAll(pattern)) {
      const captured = match[1];
      if (typeof captured !== "string") continue;
      const at = (match.index ?? 0) + match[0].indexOf(captured);
      consider(captured, at, captured.length);
    }
  }

  CONTACT_PATTERN.lastIndex = 0;
  for (const match of body.matchAll(CONTACT_PATTERN)) {
    const captured = match[1];
    if (typeof captured !== "string") continue;
    const at = (match.index ?? 0) + match[0].indexOf(captured);
    consider(captured, at, captured.length);
  }

  return [...seen.values()];
}

/**
 * An Australian phone number as an ad prints one: a mobile (0412 345 678,
 * +61 412 345 678), a landline with or without its area code in brackets
 * ((02) 9123 4567), or a 1300 or 1800 number. Digits are counted after the
 * match, so a run of digits that only looks like a number (a salary, a job
 * reference, a postcode beside a street number) is left alone.
 */
const PHONE_PATTERN = /(?:\+61[\s-]?\(?0?\)?[\s-]?[2-478]|\(0[2-478]\)|\b0[2-478]|\b1[38]00)[\d\s()-]{6,14}\d/g;

/** Whether these digits are a whole Australian number: 0 and nine more, 61 and nine more, or 1300/1800 and six more. */
function isAustralianNumber(digits: string): boolean {
  if (/^0[2-478]\d{8}$/.test(digits)) return true;
  if (/^61[2-478]\d{8}$/.test(digits)) return true;
  return /^1[38]00\d{6}$/.test(digits);
}

export interface HarvestedPhone {
  /** As printed, with its white space collapsed. */
  number: string;
  /** The sentence it sits in, quoted exactly. */
  quote: string;
}

/**
 * Read every phone number the ad printed (9 November 2026, for the note to the
 * recruiter). Agency consultants are reached by phone far more often than by
 * mail, and an ad that says "call Jane on 0412 345 678" has offered the call.
 *
 * Read, never built: a number is kept only as the ad printed it, and the same
 * number printed twice is one row.
 */
export function harvestPhones(body: string): HarvestedPhone[] {
  const seen = new Map<string, HarvestedPhone>();
  PHONE_PATTERN.lastIndex = 0;
  for (const match of body.matchAll(PHONE_PATTERN)) {
    const raw = match[0].trim();
    // "+61 (0)412 ..." carries the trunk zero inside the international form.
    const digits = raw.replace(/\D/g, "").replace(/^610/, "61");
    if (!isAustralianNumber(digits)) continue;
    const key = digits.startsWith("61") ? `0${digits.slice(2)}` : digits;
    if (seen.has(key)) continue;
    seen.set(key, { number: raw.replace(/\s+/g, " "), quote: quoteAround(body, match.index ?? 0, match[0].length) });
  }
  return [...seen.values()];
}

/** Bare domains and URLs written into the ad, e.g. "see www.acme.com.au/careers". */
export function harvestDomains(body: string): { domain: string; quote: string }[] {
  const out = new Map<string, string>();
  const pattern =
    /\b(?:https?:\/\/)?(?:www\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z]{2,}){1,3})\b/gi;

  for (const match of body.matchAll(pattern)) {
    const domain = match[1].toLowerCase();
    if (NON_EMPLOYER_DOMAINS.has(domain) || WEBMAIL_DOMAINS.has(domain)) continue;
    if (NOT_A_DOMAIN.has(domain)) continue;
    // A trailing ".com" is required somewhere: this pattern otherwise matches
    // ordinary prose like "sales.We" once an ad loses its spacing.
    if (!/\.(com|net|org|io|co|gov|edu|com\.au|net\.au|org\.au|edu\.au|gov\.au)$/.test(domain)) {
      continue;
    }
    if (out.has(domain)) continue;
    out.set(domain, quoteAround(body, match.index ?? 0, match[0].length));
  }
  return [...out.entries()].map(([domain, quote]) => ({ domain, quote }));
}

/** Combining diacritical marks, spelled as escapes so the source stays ASCII. */
const COMBINING_MARKS = new RegExp("[\\u0300-\\u036f]", "g");

/** Fold accents and drop anything that cannot appear in a hostname label. */
function slugWord(word: string): string {
  return word
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Does this domain plausibly belong to this company?
 *
 * An ad routinely links somewhere that is not the employer — a government
 * portal, an award scheme, a parent brand. One real ad from the Aged Care
 * Quality and Safety Commission links to apsc.gov.au, which is a real domain
 * that accepts mail and belongs to a different agency entirely. Constructing
 * staff addresses there would produce confident, well-formed, wrong contacts, so
 * a linked domain that shares nothing with the company name is ranked below one
 * that does rather than treated as the employer's.
 */
export function domainMatchesCompany(domain: string, company: string): boolean {
  const stem = domain.split(".")[0];
  if (stem.length < 3) return false;
  const words = company
    .split(/[\s/,]+/)
    .map(slugWord)
    .filter((w) => w.length >= 3 && !NAME_NOISE.has(w));
  if (words.length === 0) return false;

  const flat = words.join("");
  if (stem === flat || flat.includes(stem) || stem.includes(flat)) return true;
  // An acronym domain against a multi-word name: "dcj" for "Department of
  // Communities and Justice".
  const initials = words.map((w) => w[0]).join("");
  if (initials.length >= 2 && stem === initials) return true;
  return words.some((word) => stem.includes(word) || word.includes(stem));
}

/** Australian-first, because that is where every configured board searches. */
const TLDS = ["com.au", "com", "net.au", "org.au", "io", "co", "au"];

/**
 * Turn a company name into domains worth asking DNS about.
 *
 * These are guesses and stay guesses even when DNS answers — plenty of unrelated
 * businesses own the obvious domain for a name. MX only proves the domain
 * receives mail, which is why a constructed domain never outranks one read out
 * of the ad, and why nothing built on one is presented as established.
 */
export function guessDomains(company: string): { domain: string; origin: string }[] {
  const words = company
    .split(/[\s/,]+/)
    .map(slugWord)
    .filter((w) => w.length > 0);
  if (words.length === 0) return [];

  const meaningful = words.filter((w) => !NAME_NOISE.has(w));
  const base = meaningful.length > 0 ? meaningful : words;

  const stems = new Set<string>();
  stems.add(base.join(""));
  if (base.length > 1) stems.add(base.slice(0, 2).join(""));
  if (base.length > 1) stems.add(base[0]);
  if (base.length >= 3) stems.add(base.map((w) => w[0]).join(""));
  // The unstripped form too: some companies really do own "smithandco.com.au".
  stems.add(words.join(""));

  const out: { domain: string; origin: string }[] = [];
  for (const stem of stems) {
    // A one- or two-character stem matches half the internet; skip it rather
    // than send DNS on a fishing trip whose hits would be meaningless anyway.
    if (stem.length < 3 || stem.length > 40) continue;
    for (const tld of TLDS) {
      out.push({
        domain: `${stem}.${tld}`,
        origin: `constructed from the company name "${company}"`,
      });
    }
  }
  return out;
}

/**
 * The naming conventions worth trying, most common first.
 *
 * The confidence attached to each is a prior on how often organisations use that
 * convention — nothing more. It is not a probability that the person exists, and
 * the panel labels the whole group as constructed so the number cannot be read
 * as one.
 */
export interface NamePattern {
  key: string;
  build: (first: string, last: string) => string | null;
  confidence: number;
}

const NAME_PATTERNS: NamePattern[] = [
  { key: "first.last", build: (f, l) => (l ? `${f}.${l}` : null), confidence: 34 },
  { key: "first", build: (f) => f, confidence: 30 },
  { key: "flast", build: (f, l) => (l ? `${f[0]}${l}` : null), confidence: 26 },
  { key: "firstlast", build: (f, l) => (l ? `${f}${l}` : null), confidence: 22 },
  { key: "first_last", build: (f, l) => (l ? `${f}_${l}` : null), confidence: 16 },
  { key: "firstl", build: (f, l) => (l ? `${f}${l[0]}` : null), confidence: 14 },
  { key: "f.last", build: (f, l) => (l ? `${f[0]}.${l}` : null), confidence: 12 },
  { key: "last", build: (_f, l) => l || null, confidence: 10 },
  { key: "lastfirst", build: (f, l) => (l ? `${l}${f}` : null), confidence: 8 },
  { key: "last.first", build: (f, l) => (l ? `${l}.${f}` : null), confidence: 8 },
];

/** Shared mailboxes worth trying once a domain is known. These name nobody. */
const GENERIC_LOCAL_PARTS = [
  "careers",
  "jobs",
  "recruitment",
  "hr",
  "people",
  "talent",
  "hiring",
  "info",
];

export interface SplitName {
  first: string;
  last: string;
}

/** Split a harvested name into the parts a convention needs. */
export function splitName(name: string): SplitName | null {
  const parts = name
    .split(/\s+/)
    .map(slugWord)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return null;
  if (parts.length === 1) return { first: parts[0], last: "" };
  // Middle names are dropped: no convention in NAME_PATTERNS uses one, and
  // keeping them would produce "jane.elizabeth.smith" as a serious suggestion.
  return { first: parts[0], last: parts[parts.length - 1] };
}

/**
 * Work out which convention a known address at this domain follows.
 *
 * This is the one thing that turns guessing into inference: if hr@ wrote from
 * jane.smith@acme.com.au, then acme.com.au uses first.last, and the other nine
 * candidates for every other person at that domain can be dropped rather than
 * shown. Returns null when the known address matches no convention — a shared
 * mailbox like careers@ tells you nothing about how people are named.
 */
export function learnPattern(knownEmail: string, knownName: string): NamePattern | null {
  const local = knownEmail.slice(0, knownEmail.lastIndexOf("@")).toLowerCase();
  const split = splitName(knownName);
  if (!split) return null;
  for (const pattern of NAME_PATTERNS) {
    const built = pattern.build(split.first, split.last);
    if (built !== null && built === local) return pattern;
  }
  return null;
}

/** Stable id, so a re-run produces the same row rather than a duplicate. */
export function candidateId(jobId: string, email: string, source: ContactSourceKind): string {
  return createHash("sha256")
    .update(`${jobId}|${email.toLowerCase()}|${source}`)
    .digest("hex")
    .slice(0, 12);
}

export interface BuildCandidate {
  jobId: string;
  email: string;
  domain: string;
  source: ContactSourceKind;
  confidence: number;
  evidence: ContactEvidence;
  name?: string;
  role_title?: string;
  generic?: boolean;
  now: string;
}

export function makeCandidate(input: BuildCandidate): ContactCandidate {
  return {
    id: candidateId(input.jobId, input.email, input.source),
    email: input.email.toLowerCase(),
    name: input.name,
    role_title: input.role_title,
    domain: input.domain,
    source: input.source,
    confidence: Math.max(0, Math.min(100, Math.round(input.confidence))),
    verification: "unchecked",
    evidence: input.evidence,
    found_at: input.now,
    generic: input.generic,
  };
}

export interface PatternInput {
  jobId: string;
  person: HarvestedPerson;
  domain: DomainCandidate;
  /** The convention this domain is known to use, when one has been established. */
  known: NamePattern | null;
  limit: number;
  now: string;
}

/**
 * Build constructed addresses for one person at one domain.
 *
 * Scaled by the domain's own confidence: a person guessed at a domain that was
 * itself guessed is two guesses deep, and its score has to say so. Without the
 * scaling a made-up address at a made-up domain would sort alongside one built
 * on a domain the ad actually printed.
 */
export function patternCandidates(input: PatternInput): ContactCandidate[] {
  const split = splitName(input.person.name);
  if (!split) return [];

  const scale = Math.max(0.2, Math.min(1, input.domain.confidence / 100));
  const patterns = input.known ? [input.known] : NAME_PATTERNS;
  const out: ContactCandidate[] = [];

  for (const pattern of patterns) {
    if (out.length >= input.limit) break;
    const local = pattern.build(split.first, split.last);
    if (local === null || local.length < 2) continue;

    const email = `${local}@${input.domain.domain}`;
    if (!isValidEmail(email)) continue;

    const summary = input.known
      ? `constructed as ${pattern.key}@${input.domain.domain}, the convention a known address at this domain follows`
      : `constructed as ${pattern.key}@${input.domain.domain} — a guess at the naming convention, not an address anyone published`;

    out.push(
      makeCandidate({
        jobId: input.jobId,
        email,
        domain: input.domain.domain,
        source: "pattern",
        // A learned convention is worth far more than a blind prior, but it is
        // still only evidence about the domain's naming — not that this person
        // has a mailbox there at all.
        confidence: (input.known ? 62 : pattern.confidence) * scale,
        name: input.person.name,
        role_title: input.person.role_title,
        evidence: {
          summary,
          quote: input.person.quote,
        },
        now: input.now,
      }),
    );
  }
  return out;
}

/**
 * Shared recruitment mailboxes at a known domain.
 *
 * Still constructed, so still source "pattern" — but these claim nothing about
 * a person, which is why they are worth offering even when no name was found.
 * The worst case is mail to an address nobody reads, not mail addressed to
 * someone who does not exist.
 */
export function genericCandidates(
  jobId: string,
  domain: DomainCandidate,
  now: string,
): ContactCandidate[] {
  const scale = Math.max(0.2, Math.min(1, domain.confidence / 100));
  return GENERIC_LOCAL_PARTS.map((local) =>
    makeCandidate({
      jobId,
      email: `${local}@${domain.domain}`,
      domain: domain.domain,
      source: "pattern",
      confidence: 20 * scale,
      generic: true,
      evidence: {
        summary: `standard recruitment mailbox at ${domain.domain} — constructed, and it names no one`,
      },
      now,
    }),
  );
}
