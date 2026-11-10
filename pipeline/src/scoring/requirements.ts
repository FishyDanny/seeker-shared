// What does this ad actually demand?
//
// The model-driven step answered this by reading. This answers it with two
// extractors that disagree usefully:
//
//   1. Lexicon hits — a known skill, tool or practice named anywhere in the ad.
//      Precise, and bounded by what `lexicon.ts` knows about.
//   2. Cue phrases — the grammar employers use to state a demand, "experience
//      with X", "proficiency in Y". Catches what the lexicon has never heard of,
//      which is the half that matters: an unrecognised requirement can never be
//      matched by the profile, so it lowers the score and surfaces as a gap.
//
// The second extractor is why this is not circular. A requirement set built only
// from terms the pipeline recognises would omit exactly the demands the
// candidate cannot meet, and every ad would score full coverage.
//
// Everything here is a pure function of the ad text. No network, no model, no
// randomness — the same ad produces the same requirement set on every run, which
// is what makes a score reproducible and a disagreement debuggable.

import {
  buildAliasIndex,
  matchHaystacks,
  normaliseForMatch,
  STOP_REQUIREMENTS,
  STOP_WORDS,
  type AliasIndexEntry,
  type LexiconEntry,
} from "./lexicon.js";

/** One thing the ad asks for. */
export interface Requirement {
  /** Canonical name, used in ad_keywords_matched / ad_keywords_missing. */
  term: string;
  /**
   * True when the term came from the lexicon, so the profile's vocabulary can be
   * compared against it directly. A cue-extracted phrase is matched by overlap
   * instead, and is much less likely to match — deliberately.
   */
  known: boolean;
  /**
   * The line of the ad it was read out of, trimmed. Quoted, never paraphrased —
   * it becomes a talking point's `pain_point`, and a paraphrase there would be
   * this pipeline putting words in the employer's mouth.
   */
  evidence: string;
}

/**
 * Phrases that introduce a demand.
 *
 * The capture runs to a clause boundary rather than a fixed word count, because
 * "experience with content scheduling and community management" is one
 * requirement in the employer's mind and two in a naive split.
 */
const CUE_PATTERNS: RegExp[] = [
  /\b(?:experience|expertise|background|proficiency|proficient|competency|skilled|familiarity|familiar|fluency|exposure)\s+(?:with|in|of|using|across)\s+([^.;:•\n]{3,80})/gi,
  /\b(?:knowledge|understanding|command|mastery)\s+of\s+([^.;:•\n]{3,80})/gi,
  /\b(?:ability|able)\s+to\s+([^.;:•\n]{3,80})/gi,
  /\b(?:demonstrated|proven|hands[- ]on|working)\s+(?:experience|knowledge|ability)\s+(?:with|in|of)?\s*([^.;:•\n]{3,80})/gi,
  /\b(?:must have|should have|required|requires|requirement)\s*:?\s*([^.;:•\n]{3,80})/gi,
  /\b(?:strong|solid|excellent|advanced|deep)\s+([a-z][^.;:•\n]{3,60})\s+skills\b/gi,
];

/** Trailing filler that survives a clause capture and adds nothing. */
const TRAILING_NOISE =
  /\b(?:is|are|would be|will be)?\s*(?:a\s+)?(?:must|plus|bonus|advantage|desirable|preferred|essential|highly regarded|well regarded)\b.*$/i;

function isShortAmbiguous(alias: string): boolean {
  return alias.length <= 3 && /^[a-z]+$/.test(alias);
}

/**
 * Normalise for token matching while keeping a map back to the original text.
 *
 * The characters kept beyond alphanumerics are the ones that carry meaning in a
 * technology name: `.` for Node.js, `#` for C#, `+` for C++, `/` for CI/CD and
 * UI/UX. Dropping them would collapse C, C++ and C# into one term.
 */
const normalise = normaliseForMatch;

/**
 * Find every lexicon term named in the text.
 *
 * Matching is on the normalised string with explicit boundary checks rather than
 * a regex per alias — there are several hundred aliases and an ad body is long,
 * so one pass over the text beats several hundred passes.
 */
function findLexiconTerms(
  body: string,
  lines: string[],
  index: AliasIndexEntry[],
): Map<string, string> {
  const found = new Map<string, string>();
  // Both hyphenations, so an ad writing "front end integration" and a lexicon
  // alias spelled "front-end" still meet. See matchHaystacks.
  const haystacks = matchHaystacks(body);

  for (const entry of index) {
    if (found.has(entry.term)) continue;

    for (const haystack of haystacks) {
      if (found.has(entry.term)) break;
      let from = 0;
      for (;;) {
      const at = haystack.indexOf(entry.alias, from);
      if (at === -1) break;
      from = at + 1;

      // Boundaries: the alias must not sit inside a longer token. "r" must not
      // fire inside "react", and "ai" must not fire inside "email".
      const before = at === 0 ? " " : haystack[at - 1];
      const afterAt = at + entry.alias.length;
      const after = afterAt >= haystack.length ? " " : haystack[afterAt];
      if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) continue;

      // A short all-letter alias must appear capitalised in the original, or
      // "r", "it" and "go" fire on ordinary prose in every ad ever written.
      if (isShortAmbiguous(entry.alias)) {
        const original = findOriginal(body, entry.alias, at, haystack);
        if (original === null || original === original.toLowerCase()) continue;
      }

      const line =
        lines.find((l) => matchHaystacks(l).some((h) => h.includes(entry.alias))) ?? "";
      found.set(entry.term, line.trim());
      break;
      }
    }
  }

  return found;
}

/**
 * Recover the original-case substring for a normalised match position.
 *
 * `normalise` maps runs of punctuation to a single space, so positions drift and
 * cannot be indexed directly. Rather than maintain an offset table for a check
 * that only applies to a handful of short aliases, this searches the original
 * text for the alias case-insensitively and returns what it finds.
 */
function findOriginal(
  body: string,
  alias: string,
  _at: number,
  _haystack: string,
): string | null {
  const pattern = new RegExp(`(?<![A-Za-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i");
  const match = pattern.exec(body);
  return match === null ? null : match[0];
}

/** Tidy a captured clause into something worth calling a requirement. */
function cleanClause(raw: string): string {
  let text = raw
    .replace(/\s+/g, " ")
    .replace(TRAILING_NOISE, "")
    .replace(/^[\s,;:\-–—]+|[\s,;:\-–—.]+$/g, "")
    .trim();

  // Drop a leading article or filler so "a strong understanding of X" and
  // "strong understanding of X" produce the same requirement.
  text = text.replace(/^(?:a|an|the|our|your|their|this|that|some|any)\s+/i, "");
  // Cut at a conjunction that starts a new demand rather than continuing one.
  text = text.replace(/\s+(?:as well as|along with|together with)\s+.*$/i, "");
  return text.trim();
}

/**
 * An eligibility condition, which no route counts as a requirement.
 *
 * "Must have Australian citizenship or permanent residency" reached the
 * requirement set through the "must have" cue and, matching no block, was
 * counted as a missing skill. The model routes keep eligibility out of R and
 * judge it against the Operator Profile (SCORING in ai/instructions.ts, 28
 * October 2026). This estimate judges no eligibility at all: a model scores the
 * role before anything is written for it.
 */
const ELIGIBILITY =
  /\b(?:citizen(?:s|ship)?|permanent residen(?:t|ts|cy)|(?:full\s+)?work(?:ing)?\s+rights|right\s+to\s+work|(?:work|working|valid)\s+visa|visa\s+sponsorship|(?:start|commence)\s+(?:immediately|asap)|available\s+immediately)\b/i;

function isUsableClause(text: string): boolean {
  if (text.length < 4 || text.length > 70) return false;
  if (STOP_REQUIREMENTS.has(text.toLowerCase())) return false;
  if (ELIGIBILITY.test(text)) return false;
  const words = text.split(/\s+/);
  if (words.length > 8) return false;
  // At least one word that is not filler, or it says nothing.
  return words.some((w) => !STOP_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, "")));
}

/** Content words of a phrase, for overlap comparison. */
export function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9+#./]+/)
      .map((w) => w.replace(/^[-.]+|[-.]+$/g, ""))
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  );
}

/**
 * The ad's requirement set.
 *
 * `extra` extends the lexicon with terms drawn from the profile's own Source of
 * Truth, so a technology the candidate lists but the general lexicon has never
 * heard of is still recognised when an ad names it. That direction is safe: it
 * can only add terms the profile can also match, and the cue extractor is what
 * keeps unmatched demands visible.
 */
export function extractRequirements(body: string, extra: LexiconEntry[] = []): Requirement[] {
  const index = buildAliasIndex(extra);
  const lines = body.split(/\r?\n/).filter((l) => l.trim() !== "");
  const requirements: Requirement[] = [];
  const seen = new Set<string>();

  for (const [term, evidence] of findLexiconTerms(body, lines, index)) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    requirements.push({ term, known: true, evidence });
  }

  // Cue phrases second, so a clause that merely restates a lexicon term already
  // counted does not count twice.
  const knownWords = new Set<string>();
  for (const requirement of requirements) {
    for (const word of contentWords(requirement.term)) knownWords.add(word);
  }

  for (const pattern of CUE_PATTERNS) {
    const scan = new RegExp(pattern.source, pattern.flags);
    let match = scan.exec(body);
    while (match !== null) {
      const clause = cleanClause(match[1] ?? "");
      const next = scan.exec(body);
      if (isUsableClause(clause)) {
        const key = clause.toLowerCase();
        const words = contentWords(clause);
        // Skip a clause whose content is already represented by a lexicon term.
        const covered =
          words.size > 0 && [...words].every((w) => knownWords.has(w));
        if (!seen.has(key) && !covered) {
          seen.add(key);
          const line =
            lines.find((l) => l.toLowerCase().includes(key)) ?? clause;
          requirements.push({ term: clause, known: false, evidence: line.trim() });
          for (const word of words) knownWords.add(word);
        }
      }
      match = next;
    }
  }

  return requirements;
}
