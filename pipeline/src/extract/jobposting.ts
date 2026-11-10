// Tier 2 — schema.org/JobPosting embedded in the page as JSON-LD.
//
// Employers emit this markup so Google for Jobs will index them. That makes it
// the most durable handle a scraper can hold: it is a contract with a search
// engine rather than an implementation detail, so it survives the redesigns that
// break every CSS selector on a page, and it is already structured, so nothing
// has to guess which paragraph is the description.
//
// It is not universal, and the probing behind this file is worth recording
// because it decides where the tier is worth trying:
//
//   Ashby-hosted job page       JobPosting, rich (title, org, location, dates)
//   Lever-hosted job page       JobPosting, rich
//   SEEK job page               no JobPosting (a WebSite node only)
//   Jora job page               no JSON-LD at all
//   Workforce Australia         no JSON-LD at all
//   Greenhouse-hosted job page  WebPage only, no JobPosting
//   canva.com/careers/jobs/     JobPosting on the LISTING page, 6,700-char body
//
// The last one was found on 20 August 2026 and is the reason the media-type
// pattern below admits an entity-encoded `+`. It also makes a point the table
// above did not: an employer's own careers *listing* can carry the whole
// posting, body and all, so this tier is not only a per-page fallback.
//
// So this tier does not help the three boards Seeker already scrapes — they are
// handled by their own step — and it is not a substitute for the ATS APIs, which
// return whole boards in one request rather than one posting per page load. What
// it is good for is the long tail: an employer's own careers site, or an ATS this
// pipeline has no adapter for, where the alternative is a bespoke scraper.

import { toText } from "./html-text.js";
import type { ExtractedPosting } from "./types.js";

/** A decoded JSON-LD node. Values stay `unknown` until a guard narrows them. */
type JsonLdNode = Record<string, unknown>;

function isRecord(value: unknown): value is JsonLdNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a string field, tolerating the numbers and nulls publishers emit. */
function asString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/**
 * Treat a field as a list whether or not the publisher made it one.
 *
 * schema.org permits a single value anywhere a list is allowed, and job boards
 * exercise that freely — `jobLocation` is one object for an office role and an
 * array for a role open in three cities.
 */
function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
}

function typesOf(node: JsonLdNode): string[] {
  return asArray(node["@type"]).map((t) => asString(t)).filter((t) => t !== "");
}

/**
 * Walk a decoded JSON-LD document and yield every JobPosting node in it.
 *
 * Recursive rather than checking the top level, because the three containers
 * publishers use are all legal and all common: a bare object, a top-level array,
 * and a `@graph` holding the page's whole node set. A crawler that only reads the
 * first shape silently finds nothing on two thirds of the sites that emit
 * perfectly good markup.
 */
function collectPostings(value: unknown, found: JsonLdNode[], depth = 0): void {
  if (depth > 6) return;
  for (const entry of asArray(value)) {
    if (!isRecord(entry)) continue;
    if (typesOf(entry).some((t) => t === "JobPosting" || t.endsWith("/JobPosting"))) {
      found.push(entry);
    }
    if (entry["@graph"] !== undefined) collectPostings(entry["@graph"], found, depth + 1);
    if (Array.isArray(entry.itemListElement)) {
      collectPostings(entry.itemListElement, found, depth + 1);
    }
    if (isRecord(entry.item)) collectPostings(entry.item, found, depth + 1);
    if (isRecord(entry.mainEntity)) collectPostings(entry.mainEntity, found, depth + 1);
  }
}

/**
 * Pull every `<script type="application/ld+json">` payload out of an HTML string.
 *
 * A malformed block is skipped rather than thrown on. Publishers ship broken
 * JSON-LD routinely — a trailing comma in one analytics node should not cost the
 * posting node sitting beside it.
 */
export function findJobPostingNodes(html: string): JsonLdNode[] {
  const found: JsonLdNode[] = [];
  // The `+` is matched as itself OR as an HTML entity.
  //
  // Found by probing canva.com/careers/jobs/, which serves
  // `type="application/ld&#x2B;json"` — a perfectly valid attribute value that a
  // templating layer produced by escaping the `+`. The old pattern required a
  // literal plus, so every posting on that page was invisible.
  //
  // The failure is the one this repository keeps meeting: zero postings found
  // and an employer who is not hiring produce the same answer, so a page full of
  // roles read as a quiet week and nothing said otherwise. `&#43;` is the
  // decimal spelling of the same character and is admitted too.
  const blocks = html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld(?:\+|&#x2[bB];|&#43;)json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
  );
  for (const block of blocks) {
    const raw = block[1];
    if (raw === undefined || raw.trim() === "") continue;
    try {
      collectPostings(JSON.parse(raw), found);
    } catch {
      continue;
    }
  }
  return found;
}

/**
 * Read a field that schema.org allows to be either a bare string or a named
 * node — `addressCountry` is "Australia" on one site and
 * `{"@type":"Country","name":"Australia"}` on the next.
 */
function asNamed(value: unknown): string {
  if (isRecord(value)) return asString(value.name);
  return asString(value);
}

/** `hiringOrganization` is a string on some sites and an Organization on others. */
function readOrganisation(node: JsonLdNode): string {
  const org = node.hiringOrganization;
  if (typeof org === "string") return org.trim();
  if (isRecord(org)) return asString(org.name) || asString(org.legalName);
  return "";
}

/**
 * Flatten `jobLocation` into the one line the rest of the pipeline uses.
 *
 * Locality, region and country in that order, dropping the parts the publisher
 * left null — Lever emits `addressRegion: null` beside a real `addressLocality`,
 * and rendering that as "Arlington, TX, null" would put the word null into a
 * dashboard column and into a resume's context.
 */
function readLocation(node: JsonLdNode): string {
  const parts: string[] = [];
  for (const place of asArray(node.jobLocation)) {
    if (!isRecord(place)) continue;
    const address = isRecord(place.address) ? place.address : place;
    const line = [
      asNamed(address.addressLocality),
      asNamed(address.addressRegion),
      asNamed(address.addressCountry),
    ]
      .filter((p) => p !== "")
      .join(", ");
    if (line !== "") parts.push(line);
  }

  // A remote role often carries jobLocationType instead of a place, and saying
  // so is more useful to the operator than an empty column.
  if (parts.length === 0 && /telecommute/i.test(asString(node.jobLocationType))) {
    return "Remote";
  }
  return [...new Set(parts)].join(" / ");
}

const SALARY_PERIOD: Record<string, string> = {
  HOUR: "per hour",
  DAY: "per day",
  WEEK: "per week",
  MONTH: "per month",
  YEAR: "per year",
};

/**
 * Render `baseSalary` as the text a human would read.
 *
 * Numbers are reproduced exactly as published and never rounded, converted or
 * annualised. Guardrail 5 makes numbers sacred in generated prose, and a salary
 * that this step quietly turns from monthly into yearly would be a fabricated
 * number entering the corpus at the earliest possible point, where nothing
 * downstream could catch it.
 */
function readSalary(node: JsonLdNode): string {
  const salary = node.baseSalary;
  if (!isRecord(salary)) {
    const plain = asString(salary);
    return plain;
  }

  const currency = asString(salary.currency) || asString(salary.currencyCode);
  const amount = isRecord(salary.value) ? salary.value : salary;

  const min = asString(amount.minValue);
  const max = asString(amount.maxValue);
  const exact = asString(amount.value);
  const unit = SALARY_PERIOD[asString(amount.unitText).toUpperCase()] ?? "";

  let figure = "";
  if (min !== "" && max !== "" && min !== max) figure = `${min} - ${max}`;
  else if (exact !== "") figure = exact;
  else if (min !== "") figure = min;
  else if (max !== "") figure = max;

  if (figure === "") return "";
  return [currency, figure, unit].filter((p) => p !== "").join(" ");
}

function readEmploymentType(node: JsonLdNode): string {
  const types = asArray(node.employmentType)
    .map((t) => asString(t))
    .filter((t) => t !== "");
  return [...new Set(types)].join(", ");
}

/**
 * Convert one JobPosting node into an ExtractedPosting.
 *
 * Returns null when the node carries no title or no description. A JobPosting
 * with an empty body is not a thin result to score — it is markup for a page the
 * crawler could not read, and queueing it produces a gap analysis derived from an
 * ad nobody has seen. The same reasoning drops truncated Workforce link-outs.
 */
export function postingFromNode(
  node: JsonLdNode,
  url: string,
  fallbackCompany = "",
): ExtractedPosting | null {
  const title = asString(node.title) || asString(node.name);
  const body = toText(asString(node.description));
  if (title === "" || body === "") return null;

  const company = readOrganisation(node) || fallbackCompany;
  const location = readLocation(node);
  const salary = readSalary(node);
  const employmentType = readEmploymentType(node);
  const directApply = typeof node.directApply === "boolean" ? node.directApply : undefined;

  return {
    title,
    company: company === "" ? "Unknown" : company,
    location: location === "" ? undefined : location,
    salary_range: salary === "" ? undefined : salary,
    url: asString(node.url) || url,
    body,
    posted_at: asString(node.datePosted) || undefined,
    closes_at: asString(node.validThrough) || undefined,
    employment_type: employmentType === "" ? undefined : employmentType,
    direct_apply: directApply,
    tier: "json-ld",
  };
}

/** Every readable JobPosting in one HTML document. */
export function postingsFromHtml(
  html: string,
  url: string,
  fallbackCompany = "",
): ExtractedPosting[] {
  return findJobPostingNodes(html)
    .map((node) => postingFromNode(node, url, fallbackCompany))
    .filter((posting): posting is ExtractedPosting => posting !== null);
}
