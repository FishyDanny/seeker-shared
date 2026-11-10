// A sentence a model says a page contains is used only after this install has
// read the page and found it there.
//
// The research step asks a model to look an employer up and to quote what the
// employer says about itself. The model's search runs on the provider's side,
// where this install's robots.txt and private-address rules do not reach, and
// a quote it hands back is a claim about a page, not evidence. Nothing a model
// proposes goes into a letter until `verifyQuote` has fetched the page through
// the same guarded fetch the rest of research uses and found the words in it.
//
// What counts as found is deliberately plain: the quote, normalised, is a
// substring of the page's text, normalised the same way. There is no fuzzy
// match and no similarity score. A paraphrase presented as a quote is worse than
// no quote, because it reads as confirmation while being the model's own
// sentence, and a threshold would decide how much of that to allow.

import { decodeEntities, htmlToText } from "../extract/html-text.js";
import { guardedFetch, robotsAllow, type FetchDeps } from "../extract/guarded-fetch.js";

/**
 * A quote shorter than this proves nothing: a short phrase is on most pages
 * ("our customers", "data governance") and finding it says nothing about what
 * the employer claimed.
 */
const MIN_QUOTE_CHARS = 40;

export type QuoteCheck = { verified: true; finalUrl: string } | { verified: false; why: string };

/**
 * Text as it is compared: entities decoded, one kind of quote and of dash, no
 * zero-width characters, whitespace collapsed, lower-cased.
 *
 * Only differences that are typography are removed. "Govern" and "governance"
 * stay different, and so do two words that merely look alike.
 */
export function normaliseForMatch(text: string): string {
  return decodeEntities(text)
    // Folds ligatures, full-width forms, non-breaking spaces and the ellipsis
    // character, so a page typeset one way matches a quote typed another.
    .normalize("NFKC")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[​-‍⁠﻿­]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Whether `quote` is on the page at `url`, read by this install.
 *
 * In order, and each step stops the next: the quote is long enough to prove
 * something (checked first, so a short one costs no request), robots.txt allows
 * the page, the guarded fetch reads it, and the page's text holds the quote.
 *
 * A redirect can end on a page the original host's robots.txt said nothing
 * about, so when the page that answered is not the one asked for, robots.txt is
 * read for that one too and the text is discarded if it forbids it.
 */
export async function verifyQuote(url: string, quote: string, deps?: FetchDeps): Promise<QuoteCheck> {
  const wanted = normaliseForMatch(quote);
  if (wanted.length < MIN_QUOTE_CHARS) {
    return { verified: false, why: `the quote is too short to prove anything (under ${String(MIN_QUOTE_CHARS)} characters)` };
  }

  const allowed = await robotsAllow(url, deps);
  if (!allowed.ok) return { verified: false, why: allowed.why };

  const page = await guardedFetch(url, deps);
  if (!page.ok) return { verified: false, why: page.why };

  if (page.finalUrl !== url) {
    const landed = await robotsAllow(page.finalUrl, deps);
    if (!landed.ok) return { verified: false, why: `after a redirect to ${page.finalUrl}: ${landed.why}` };
  }

  if (!normaliseForMatch(htmlToText(page.text)).includes(wanted)) {
    return { verified: false, why: "the quote is not on the page" };
  }
  return { verified: true, finalUrl: page.finalUrl };
}
