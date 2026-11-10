// Guardrail 5 over a cover letter: every figure in it is one the record states
// as fact, or one the advertisement's title states.
//
// Final review B, round 3 (22 October 2026). Task 9 let an employer's own figure
// into a letter from a research quote, provided the sentence carrying it was the
// employer's and not the applicant's, and two rounds of review then tried to
// decide whose a sentence was with patterns: a first person, his name, his
// employers' names, the employer's name, "your". Each round closed the bypasses
// the last review found and opened others, and the measurement got worse in both
// directions at once: an invented employer figure passed in a sentence the
// classifier read as his, and 148 of the workstation's 199 letters were refused
// for his own figures in sentences it read as theirs. A deterministic classifier
// cannot decide whose sentence a figure belongs to. So the door decides only
// what a string match decides exactly, and the reviewer reads the rest:
//
// - no employer figure enters a letter at all: the writer is handed no research
//   quote with a figure in it (research/for-writers.ts), which is the rule
//   research-company.ts applied before Task 9;
// - one figure rule, main's shape with round 1's reading: every figure in a
//   letter is in the record (`letterRecord`: every block's Role, dated and
//   verified lines, the education lines and the standing facts, never a
//   caution, a blockquote, the Open Questions or an instruction) or in the
//   advertisement's title, whoever the sentence is about;
// - one employer check: a sentence that names the employer (`namesEmployer`)
//   carries no figure but the title's.
//
// Accepted, and stated: a figure the record holds, written about something it
// does not count ("80 Zapier workflows" from his "80 D" in a course), passes
// here, as it did on main. The reviewer reads every figure against the blocks
// the letter cites before anything is sent (apply/auto-review.ts).
//
// A figure is what the sentence states, not its digits (round 1). "15 million",
// "fifteen million", "15m" and "15,000,000" are one figure, 15000000, and none
// of them is "15"; "40%" and "40 per cent" are one figure and neither is "40";
// "$10,000" is money and not 10,000 items. Read as digits alone, the record's
// "15" let "At Harbourline Tax I processed 15 million records" pass.

import type { CoverLetterRecord } from "../cover-letter.js";
import { normaliseForMatch } from "../research/verify.js";
import { extractNumbers } from "../sot.js";
import { companyKey } from "../apply/ledger.js";
import { isGenericNameWord, PLACE_OR_COMMON_WORDS } from "../name-words.js";
import { letterFacts } from "../letter-facts.js";
import { readEducation, type IndexedBlock } from "../scoring/profile-index.js";
import { blockContent, datedDurations, withoutPhrases, type LetterClaimRecord } from "./document-quality.js";
import { loadResearchNotes } from "./research-notes.js";

/**
 * Figures as this rule reads them (`figureKeys`): each the value it states, with
 * its magnitude folded in and its unit class kept on. A set of digits from
 * `extractNumbers` is not one, and the type says so: handed one, "15 million"
 * would be checked against a record's "15" again. `digitRuns` is every run of
 * digits in the text, as `extractNumbers` reads them, for the digits inside a
 * name ("COMP3900").
 */
export type FigureKeys = ReadonlySet<string> & { readonly figureKeys: true; readonly digitRuns: ReadonlySet<string> };

/**
 * The figures a letter may state (`letterRecord`). A type of its own, so
 * `figureKeys` of the whole of USER.md cannot be handed in its place: that
 * would read the file's cautions as the record.
 */
export type RecordFigures = ReadonlySet<string> & {
  readonly recordFigures: true;
  /**
   * Every run of digits in USER.md, for the digits inside a name ("COMP3900",
   * "EC2", "n8n"), which are no figure. Main checked those against the whole
   * file and so does this: an invented course code ("COMP4511") is refused.
   */
  readonly digitRuns: ReadonlySet<string>;
  /**
   * A stack's tools named with their version ("Next.js 16", "React 18"). The
   * version counts nothing, so it is no figure in the record, and named with
   * its tool it is no figure in a letter either.
   */
  readonly versions: readonly string[];
  /**
   * The words his record uses (every block's Role, dated and verified lines,
   * its stack and tags, the education lines), lower-cased. A short form of the
   * employer's name that is one of these is his word before it is their name
   * (`namesEmployer`): "AWS" is on his Harbourline Tax stack line.
   */
  readonly words: ReadonlySet<string>;
};

export interface NumberContext {
  /** The figures the record states as fact (`letterRecord`). */
  record: RecordFigures;
  /** Figures in the advertisement's own title (`figureKeys`). */
  title: FigureKeys;
  /** The employer's name, as the evaluation records it. */
  employer: string;
  /**
   * What the letter's claims of time are read against, built from the blocks
   * the letter cites (`letterClaimRecord`), when its citations are known. A
   * length of time the cited blocks' dated ranges license (`datedDurations`)
   * states its count too: "nine months" of Minishift is not refused for a "9"
   * no block states. Absent for a form answer or an exemplar, which cite
   * nothing, and then no length is licensed.
   */
  claims?: LetterClaimRecord;
}

/** The greeting and the sign-off, which print on the letter beside its paragraphs. */
export interface LetterFraming {
  greeting?: string;
  signOff?: string;
}

/**
 * A break after . ! or ?, but not after a single letter ("e.g.", "J.") or an
 * abbreviation that does not end a sentence ("Dr.", "Prof.", "Pty."). A
 * company's "Ltd.", "Inc.", "Co." and "Corp." end one: the router's opening is
 * "I am applying for {role_title} at {company}. In brief: ", and joined to the
 * evidence quoted after it, an employer called "Acme Pty Ltd" refused that
 * quote's figures as figures about the employer, every run.
 */
const SENTENCE_BREAK =
  /(?<=[.!?])(?<!\b(?:[A-Za-z]|etc|approx|vs|Pty|Bros|No|St|Dr|Mr|Mrs|Ms|Prof|Dept|Jr|Sr|Univ|Assoc|Govt|Hon)\.)\s+(?=["'“‘(]?[A-Z])/;

/**
 * A paragraph's sentences, as this file splits them. Exported so the door for
 * form answers (form-answers.ts) judges each sentence by the same boundaries
 * its figures are checked within.
 */
export function sentencesOf(paragraph: string): string[] {
  // A leading list marker ("1. ") is not a figure, as validate has always read it.
  const text = paragraph
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+[.)]\s+/, ""))
    .join(" ");
  return text.split(SENTENCE_BREAK).filter((s) => s.trim() !== "");
}

/** The end of a sentence, as a token: no word, number or currency can read as it. */
const SENTENCE_END = "<end>";

/** A currency sign with the letters written against it: "$", "us$", "a$", "£". */
const CURRENCY = /^[a-z]{0,3}[$€£¥]$/;

/** Number words standing alone, and what each is worth. "zero" is left out: "zero downtime" counts nothing. */
const UNIT_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};

/** Tens, which take a unit after them: "twenty-five", "forty two". */
const TENS_WORDS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/**
 * Words that multiply the figure before them: "15 million", "two hundred", "a
 * dozen", "a hundred thousand". The plurals ("millions of", "dozens") are left
 * out: they state no figure.
 */
const MAGNITUDE_WORDS: Readonly<Record<string, number>> = {
  hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000, trillion: 1_000_000_000_000, dozen: 12,
};

/**
 * The same written against the digits: "15m", "500k", "2bn". Not a bare "b":
 * "1B" is a course (USER.md's "Mathematics for Actuarial Studies and Finance 1A
 * and 1B"), and read as a billion it put 1000000000 among the record's figures.
 */
const GLUED_MAGNITUDES: Readonly<Record<string, number>> = { k: 1_000, m: 1_000_000, mm: 1_000_000, mil: 1_000_000, mn: 1_000_000, bn: 1_000_000_000 };

/**
 * Abbreviations that multiply the digits before them across a space: "15 M",
 * "15 MM", "15 mil" (round 2). Text is lower-cased before it is read, so "15 m"
 * (metres) is read as fifteen million too: a refusal, never a pass.
 */
const SPACED_MAGNITUDES: Readonly<Record<string, number>> = { m: 1_000_000, mm: 1_000_000, mil: 1_000_000, mn: 1_000_000, bn: 1_000_000_000 };

/** Words before "one" that make it a pronoun rather than a count: "no one", "the one", "each one". */
const PRONOUN_ONE_BEFORE = new Set(["no", "any", "every", "some", "the", "this", "that", "each", "which", "another"]);

interface RawToken {
  text: string;
  start: number;
  end: number;
}

/** A sentence's words, numbers, currency signs and "%", where each sits in `plain`. A number loses its commas. */
function rawTokensOf(plain: string): RawToken[] {
  const out: RawToken[] = [];
  // Commas only between groups of three: "13,135" is one number, and the comma
  // after "of 300," ends the clause rather than the figure.
  for (const m of plain.matchAll(/[a-z]{0,3}[$€£¥]|%|\d+(?:,\d{3})*(?:\.\d+)?|[\p{L}\p{N}]+/gu)) {
    const start = m.index ?? 0;
    out.push({ text: /^\d/.test(m[0]) ? m[0].replace(/,/g, "") : m[0], start, end: start + m[0].length });
  }
  return out;
}

/** A number word at `i` ("twelve", "forty", "twenty-five"), or null. A tens word takes a unit joined by a hyphen or a space. */
function wordValue(raw: readonly RawToken[], i: number, plain: string): { value: number; next: number } | null {
  const token = raw[i];
  if (token === undefined) return null;
  const tens = TENS_WORDS[token.text];
  if (tens !== undefined) {
    const after = raw[i + 1];
    const unit = after === undefined ? undefined : UNIT_WORDS[after.text];
    const joined = after !== undefined && /^[ -]$/.test(plain.slice(token.end, after.start));
    return unit !== undefined && unit < 10 && joined ? { value: tens + unit, next: i + 2 } : { value: tens, next: i + 1 };
  }
  const unit = UNIT_WORDS[token.text];
  return unit === undefined ? null : { value: unit, next: i + 1 };
}

/**
 * The figure that starts at `i`, read to its end: digits ("15", "1.5"), number
 * words ("fifteen", "twenty-five"), or "a" before a magnitude ("a million"),
 * then any magnitudes after it ("million", "hundred and fifty thousand", or one
 * glued on: "15m"). Null when no figure starts there. "one" is a figure only
 * where it counts something: "one of the", "no one" and "the one" are not.
 */
function readFigure(raw: readonly RawToken[], i: number, plain: string): { value: number; next: number } | null {
  const first = raw[i];
  if (first === undefined) return null;
  let value: number;
  let j: number;
  if (/^\d/.test(first.text)) {
    value = Number(first.text);
    if (!Number.isFinite(value)) return null;
    j = i + 1;
    const glued = raw[j];
    const by = glued !== undefined && glued.start === first.end ? GLUED_MAGNITUDES[glued.text] : undefined;
    if (by !== undefined) return { value: value * by, next: j + 1 };
    const spaced = glued === undefined ? undefined : SPACED_MAGNITUDES[glued.text];
    if (spaced !== undefined) return { value: value * spaced, next: j + 1 };
  } else if (first.text === "half" && raw[i + 1]?.text === "a" && MAGNITUDE_WORDS[raw[i + 2]?.text ?? ""] !== undefined) {
    // "half a million"
    value = 0.5 * (MAGNITUDE_WORDS[raw[i + 2]?.text ?? ""] ?? 0);
    j = i + 3;
  } else if (first.text === "a" || first.text === "an") {
    const magnitude = MAGNITUDE_WORDS[raw[i + 1]?.text ?? ""];
    if (magnitude === undefined) return null;
    value = magnitude;
    j = i + 2;
  } else {
    if (first.text === "one" && (PRONOUN_ONE_BEFORE.has(raw[i - 1]?.text ?? "") || ["of", "another"].includes(raw[i + 1]?.text ?? ""))) return null;
    const word = wordValue(raw, i, plain);
    if (word === null) return null;
    value = word.value;
    j = word.next;
  }
  // "one and a half million", "1 and a half million"
  const andAHalf = (at: number): boolean => raw[at]?.text === "and" && raw[at + 1]?.text === "a" && raw[at + 2]?.text === "half";
  if (andAHalf(j)) {
    value += 0.5;
    j += 3;
  }
  let last = 1;
  for (;;) {
    const magnitude = MAGNITUDE_WORDS[raw[j]?.text ?? ""];
    if (magnitude === undefined) break;
    value *= magnitude;
    last = magnitude;
    j += 1;
    if (magnitude === 100) {
      // "two hundred and fifty", "two hundred fifty"
      const k = raw[j]?.text === "and" ? j + 1 : j;
      const rest = wordValue(raw, k, plain);
      if (rest !== null) {
        value += rest.value;
        j = rest.next;
      }
    }
  }
  // "a million and a half"
  if (last >= 1_000 && andAHalf(j)) {
    value += 0.5 * last;
    j += 3;
  }
  return { value, next: j };
}

/** A value as one comparable string: "15000000", "68.2", "1.5". Floating noise from a magnitude is rounded away. */
function valueString(value: number): string {
  const whole = Math.round(value);
  return Math.abs(value - whole) < 1e-6 ? String(whole) : String(Number(value.toFixed(6)));
}

interface ReadSentence {
  /** The figures, with their key (the value and its unit class, `unitClass`) and the words they stood in. */
  figures: Array<{ key: string; shown: string }>;
  /** Words with digits in them ("comp3900", "ec2", "n8n"): names, whose digits are no figure but are still checked. */
  identifiers: string[];
}

/** Currency written as a code, or named, beside the figure: "AUD 500", "500 USD", "10,000 dollars". */
const CURRENCY_WORDS = new Set(["aud", "usd", "nzd", "eur", "gbp", "cad", "sgd", "hkd", "jpy", "cny", "inr", "dollars", "dollar", "bucks", "grand"]);

/**
 * The class of what a figure counts, kept on its key (round 2): "$" for money
 * in any currency, "%" for a percentage (per cent, pct, percentage points),
 * "x" for a multiplier (10x, 10-fold, 10 times), nothing for a plain count. So
 * "$1,000" never stands in for "1,000 users", nor "40%" for 40, nor "10x" for
 * 10. A currency named in words ("10,000 dollars") is money too.
 */
function unitClass(tokens: readonly string[], i: number): string {
  const before = tokens[i - 1] ?? "";
  const after = tokens[i + 1] ?? "";
  if (CURRENCY.test(before) || CURRENCY_WORDS.has(before) || CURRENCY_WORDS.has(after)) return "$";
  if (after === "%" || after === "percentage") return "%";
  if (after === "x" || after === "fold" || after === "times") return "x";
  return "";
}

/** Number words a "-fold" may be glued to ("tenfold", "a hundredfold"). */
const FOLD_WORDS = new Set([...Object.keys(UNIT_WORDS), ...Object.keys(TENS_WORDS), ...Object.keys(MAGNITUDE_WORDS)]);

/**
 * A figure's other spellings, written the way the rule reads them (final
 * review B, round 4, R3-7): "per cent", "percent", "pct" and a "pc" after
 * digits are "%"; a currency code glued to its digits ("aud500") stands apart
 * as a currency; a multiplier written before its digits ("x10") is "10x"; a
 * number word glued to "fold" ("tenfold") is "ten fold". Read as a name,
 * "AUD500" took its digits from the caution's AU$500 in USER.md, and "x10" and
 * "40pc" read as the plain 10 and 40 the record holds.
 */
function figureForms(lower: string): string {
  return lower
    .replace(/\bper\s?cent\b|\bpercent\b|\bpct\b|(?<=\d)\s?pc\b/g, "%")
    .replace(/\b(aud|usd|nzd|eur|gbp|cad|sgd|hkd|jpy|cny|inr|au|us|nz)(?=\d)/g, "$1 ")
    .replace(/(?<![a-z0-9.])x(\d+(?:\.\d+)?)(?![\d.])/g, "$1x")
    .replace(/\b([a-z]+)fold\b/g, (whole: string, word: string) => (FOLD_WORDS.has(word) ? `${word} fold` : whole));
}

/**
 * One sentence as the rule reads it: typography-free text, "per cent" read as
 * "%", every figure one key. "US$" stays one token, so it is never the same
 * currency as "A$" or a bare "$".
 */
function readSentence(sentence: string): ReadSentence {
  const plain = figureForms(normaliseForMatch(sentence));
  const raw = rawTokensOf(plain);
  const tokens: string[] = [];
  const spans: Array<{ index: number; shown: string }> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const read = readFigure(raw, i, plain);
    const token = raw[i] as RawToken;
    if (read === null) {
      tokens.push(token.text);
      continue;
    }
    spans.push({ index: tokens.length, shown: plain.slice(token.start, (raw[read.next - 1] as RawToken).end) });
    tokens.push(valueString(read.value));
    i = read.next - 1;
  }
  tokens.push(SENTENCE_END);
  const figures = spans.map(({ index, shown }) => ({ key: `${tokens[index] ?? ""}${unitClass(tokens, index)}`, shown }));
  const identifiers = tokens.filter((t) => /^\p{L}/u.test(t) && /\d/.test(t));
  return { figures, identifiers };
}

/**
 * Every figure a text states, as keys: the value with its magnitude folded in
 * and its unit class kept on. "15 million" and "fifteen million" are
 * "15000000"; "40 per cent" is "40%"; "$1,000" is "1000$". What an ad's title
 * is read as.
 */
export function figureKeys(text: string): FigureKeys {
  const keys = new Set(readSentence(text).figures.map((f) => f.key));
  return Object.assign(keys, { figureKeys: true as const, digitRuns: extractNumbers(text) });
}

/** A stack entry named with its version ("Next.js 16 (App Router)" gives "Next.js 16"). */
function stackVersions(blocks: readonly IndexedBlock[]): string[] {
  const out = new Set<string>();
  for (const b of blocks) {
    if (b.available === false) continue;
    for (const entry of b.stack ?? []) {
      const m = /^(.*?[A-Za-z][^\d]*?)\s+(\d+(?:\.\d+)*)\b/.exec(entry.trim());
      if (m !== null && m[1] !== undefined && m[2] !== undefined) out.add(`${m[1].trim()} ${m[2]}`);
    }
  }
  return [...out];
}

/**
 * The figures a letter may state (round 3): what every block records as fact
 * (`blockContent`: its Role line, its dated lines and its verified sentences),
 * the education lines, and the availability and work rights the Operator
 * Profile records, read with their words. Plus any `recorded` line the
 * document restates verbatim (a why-this-role answer's motivation line).
 *
 * Every block, not the ones the letter cites: which of his figures a sentence
 * may use is what it measured, and that is the reviewer's to read. Never the
 * rest of USER.md. Main read every digit in the file, and the file's cautions
 * are written in digits as often as in words: the Minishift block says its
 * "AU$500/month" is a target, "deliberately not recorded here so it can never
 * be quoted"; the Open Questions table's "1000+ evaluations" would have let Harbourline
 * Tax cut "$1,000 a month"; the road-safety block writes the dataset it once
 * overstated as "a hundred thousand" so that nothing may quote it. The
 * education lines are in because his letters cite his WAM and his marks (24 of
 * the 199 on the workstation), and they are the record of those.
 */
export function letterRecord(sot: string, blocks: readonly IndexedBlock[], recorded: readonly string[] = []): RecordFigures {
  const facts = letterFacts(sot, null);
  const text = [blockContent(blocks), ...readEducation(sot), facts.availability ?? "", facts.workRights ?? "", ...recorded].join("\n");
  const keys = new Set(readSentence(text).figures.map((f) => f.key));
  const digitRuns = new Set([...extractNumbers(sot), ...recorded.flatMap((line) => [...extractNumbers(line)])]);
  const vocabulary = [text, ...blocks.filter((b) => b.available !== false).flatMap((b) => [...(b.stack ?? []), ...(b.tags ?? [])])].join("\n");
  const words = new Set(vocabulary.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== ""));
  return Object.assign(keys, { recordFigures: true as const, digitRuns, versions: stackVersions(blocks), words });
}

/**
 * The employer's name as a letter writes it, in words read in any case: its
 * ledger key ("RecordPoint" for "RecordPoint Pty Ltd", "Health Partners"), the
 * name with a one-word key read with the word the key lost ("Standards
 * Australia"), and the key without a trailing "Group", "Holdings" or
 * connective ("Westpac" for "Westpac Group", "Commonwealth Bank" for
 * "Commonwealth Bank of Australia"). A single word of the name is read only as
 * the name writes it (`writtenForms`).
 */
function employerNames(employer: string): string[] {
  let key = companyKey(employer);
  if (key === "") return [];
  // The ledger key also takes off "Australia" and its kin, which can leave an
  // ordinary word: "Standards Australia" keys as "standards", and "architecture
  // standards" in a letter about his own project then named the employer. A
  // name left as one word by that is read in any case only with the word it
  // lost; alone, it is one of the written forms.
  const legal = employer
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/(?: (?:pty ltd|pty limited|pty|proprietary limited|limited|ltd|incorporated|inc|llc|plc))+$/, "");
  if (!key.includes(" ") && legal.split(" ").length > 1) key = legal;
  const names = [key];
  let short = key;
  for (;;) {
    const trimmed = short.replace(/ (?:group|holdings|corporation|company|co|of|and|the)$/, "");
    if (trimmed === short || trimmed === "") break;
    short = trimmed;
  }
  // "Health" of "Health Group" is a word, not the name: a shortened name made
  // only of words that identify nobody is no name.
  if (short !== key && !short.split(" ").every((w) => isGenericNameWord(w))) names.push(short);
  return names;
}

/**
 * Capitals that name a place or a kind of business rather than an employer:
 * "NSW Health" is not named by the "Homebush NSW" of his own Role line.
 */
const GENERIC_ACRONYMS = new Set(["NSW", "VIC", "QLD", "TAS", "ACT", "WA", "SA", "NT", "AU", "NZ", "UK", "US", "USA", "EU", "APAC", "IT", "HR", "AI", "PTY", "LTD", "INC", "CBD"]);

/**
 * A name's words in capitals as written ("TAL", "QBE" of "QBE Insurance",
 * "EY", and since round 4 a capitals name with a digit, "O3"), which only
 * their capitals name: "tal" is no employer. A place or kind of business in
 * capitals names it only when the name is nothing else.
 */
function acronymsOf(employer: string): string[] {
  const words = employer.split(/[^A-Za-z0-9]+/).filter((w) => w !== "");
  const capitals = words.filter((w) => /^(?=[A-Z0-9]*[A-Z])[A-Z0-9]{2,6}$/.test(w));
  const own = capitals.filter((w) => !GENERIC_ACRONYMS.has(w));
  return own.length > 0 || words.length > capitals.length ? own : capitals;
}

/** Legal words at the end of a name, which no initialism carries ("Acme Pty Ltd" is not "APL"). */
const LEGAL_TAIL = /^(?:pty|ltd|limited|proprietary|inc|incorporated|llc|plc)$/i;

/** Words an initialism leaves out: "Reserve Bank of Australia" is RBA. */
const INITIALISM_STOP = new Set(["of", "the", "and", "for", "a", "an"]);

/**
 * The initialism of a name's capitalised words, in capitals (round 4, R3-2):
 * "National Australia Bank" is NAB, "Australian Broadcasting Corporation" ABC,
 * "Reserve Bank of Australia" RBA, "Ernst & Young" EY, and "Bank of
 * Queensland" BOQ with its small word in. Three letters or more, or two for a
 * name of exactly two words ("EY"), but not a word and its country ("PwC
 * Australia" is no "PA"); never one of `GENERIC_ACRONYMS`. Read only in
 * capitals: "to" is no "Tech One".
 */
function initialismsOf(employer: string): string[] {
  const words = employer.split(/[^A-Za-z0-9]+/).filter((w) => w !== "");
  while (words.length > 1 && LEGAL_TAIL.test(words[words.length - 1] ?? "")) words.pop();
  if (words.length === 2 && /^(?:australia|aust|au|nz)$/i.test(words[1] ?? "")) return [];
  const capitalised = words.filter((w) => !INITIALISM_STOP.has(w.toLowerCase()));
  if (capitalised.length < 2 || !capitalised.every((w) => /^[A-Z]/.test(w))) return [];
  const out = new Set<string>();
  const without = capitalised.map((w) => w.charAt(0)).join("").toUpperCase();
  if (without.length >= 3 || words.length === 2) out.add(without);
  const withSmall = words.map((w) => w.charAt(0)).join("").toUpperCase();
  if (withSmall.length >= 3) out.add(withSmall);
  return [...out].filter((a) => !GENERIC_ACRONYMS.has(a));
}

/**
 * Single words of the name as the name writes them (round 4, R3-2): a key left
 * as one word ("PwC" of "PwC Australia", "Prysmian", "Konami"), and the first
 * distinctive word of the name when that is not a place or a common word
 * ("Westpac" of "Westpac Banking Corporation", "Zurich", "Howden", "Allianz",
 * "nib", "Origin"; never "Bank" of "Bank of Queensland"). Each is read as the
 * name writes it, capitalised, or in capitals, and never in lower case unless
 * the name writes it so: "standards", "origin" and "reserve" are words, and
 * "Standards Australia", "Origin Energy" and "Reserve Bank of Australia" write
 * theirs with a capital.
 */
function singleWordsOf(employer: string): string[] {
  const key = companyKey(employer);
  const tokens = key.split(" ").filter((w) => w !== "");
  const picks = new Set<string>();
  if (tokens.length === 1) picks.add(tokens[0] ?? "");
  const first = tokens.find((w) => !isGenericNameWord(w));
  if (first !== undefined && first.length >= 3 && !PLACE_OR_COMMON_WORDS.has(first)) picks.add(first);
  const out = new Set<string>();
  for (const pick of picks) {
    if (pick.length < 2) continue;
    const written = new RegExp(`(?<![A-Za-z0-9])(${pick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![A-Za-z0-9])`, "i").exec(employer)?.[1];
    if (written === undefined) continue;
    out.add(written);
    out.add(written.charAt(0).toUpperCase() + written.slice(1));
    out.add(written.toUpperCase());
  }
  return [...out];
}

/**
 * Every form of the name that is read as written, case and all: its capitals,
 * and its initialism and single words less any his record uses as a word
 * (`recordWords`). The round 2 ruling, kept for the forms round 4 adds: "AWS"
 * of Amazon Web Services is on his own stack line, and "On AWS, as a Software
 * Engineer at Harbourline Tax in 2026" is about his work. The capitals a name is
 * written in, and the name itself, name the employer whatever his record says.
 */
function writtenForms(employer: string, recordWords: ReadonlySet<string> = new Set()): string[] {
  const short = [...initialismsOf(employer), ...singleWordsOf(employer)].filter((form) => !recordWords.has(form.toLowerCase()));
  return [...new Set([...acronymsOf(employer), ...short])];
}

/**
 * Whether a sentence names the employer: its name (`employerNames`) as words, in
 * any case, or a form of it read as written (`writtenForms`: its capitals, its
 * initialism, a single word of it). A name written all in capitals is matched
 * only as written: "TAL" is not the "tal" of a sentence.
 *
 * A word of the name that is not its first distinctive one is not the name
 * ("Software" of "Acme Software"), and neither is "the company", "they",
 * "your" or a brand the name does not hold ("CommBank" for Commonwealth
 * Bank): a figure the record holds in one of those sentences passes, which is
 * accepted and the reviewer's.
 */
export function namesEmployer(sentence: string, employer: string, recordWords: ReadonlySet<string> = new Set()): boolean {
  const allCapitals = employer.trim() !== "" && employer === employer.toUpperCase();
  for (const form of writtenForms(employer, recordWords)) {
    if (new RegExp(`(?<![A-Za-z0-9])${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(sentence)) return true;
  }
  if (allCapitals) return false;
  const said = ` ${sentence.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim()} `;
  return employerNames(employer).some((name) => name.length >= 2 && said.includes(` ${name} `));
}

function clip(sentence: string): string {
  const flat = sentence.trim();
  return flat.length <= 160 ? flat : `${flat.slice(0, 160)} ...`;
}

/**
 * Every figure in the letter that nothing allows, naming the part, the figure
 * and why. Empty means none. The greeting and the sign-off are read with the
 * paragraphs: they print on the letter too (round 2, R2-9).
 *
 * In each sentence:
 *
 * - the employer's name and a stack tool's version, named as written, are taken
 *   out first: "7-Eleven", "O3" and "Next.js 16" state no figure, and, where the
 *   letter's citations are known (`NumberContext.claims`), so is a length of
 *   time their dated ranges license (`datedDurations`): "nine months" of a
 *   project that has run nine months, but not a second figure beside it;
 * - a sentence naming the employer (`namesEmployer`) carries no figure but the
 *   ad title's, and the digits inside a name there come from the title alone
 *   ("RecordPoint's FY2026 results" takes no 2026 from his dates);
 * - every other figure is the record's (`letterRecord`) or the title's, read
 *   with its magnitude, its words and its class, and the digits inside a name
 *   are USER.md's or the title's.
 */
export function letterNumberProblems(paragraphs: string[], ctx: NumberContext, framing: LetterFraming = {}): string[] {
  const parts: Array<{ where: string; text: string }> = [
    ...(framing.greeting === undefined ? [] : [{ where: "the greeting", text: framing.greeting }]),
    ...paragraphs.map((text, i) => ({ where: `paragraph ${String(i + 1)}`, text })),
    ...(framing.signOff === undefined ? [] : [{ where: "the sign-off", text: framing.signOff }]),
  ];
  const ownName = employerNames(ctx.employer);
  const problems: string[] = [];
  for (const { where, text } of parts) {
    for (const sentence of sentencesOf(text)) {
      const names = namesEmployer(sentence, ctx.employer, ctx.record.words);
      // Only the name's own digits come out ("7-Eleven", "O3"): its single words
      // and initialism carry none, and taking out "Seven" of Seven West Media
      // took the figure out of "seven million" (round 4).
      // A length of time the cited blocks' dates license is taken out too, but
      // not in a sentence that names the employer, which carries no figure but
      // the title's whatever it measures.
      const licensed = names || ctx.claims === undefined ? [] : datedDurations(sentence, ctx.claims);
      const read = withoutPhrases(sentence, [...ownName, ...acronymsOf(ctx.employer), ...ctx.record.versions, ...licensed]);
      const { figures, identifiers } = readSentence(read);
      const knownRuns = names ? ctx.title.digitRuns : new Set([...ctx.record.digitRuns, ...ctx.title.digitRuns]);
      for (const name of new Set(identifiers)) {
        const unknown = [...extractNumbers(name)].filter((run) => !knownRuns.has(run));
        if (unknown.length > 0) {
          const sources = names ? "the ad's title (the sentence names the employer)" : "USER.md and the ad's title";
          problems.push(`${where}: "${name}" carries ${unknown.join(", ")}, which ${sources} never state: ${clip(sentence)}`);
        }
      }
      const seen = new Set<string>();
      for (const figure of figures) {
        if (seen.has(figure.key)) continue;
        seen.add(figure.key);
        if (ctx.title.has(figure.key)) continue;
        if (names) {
          problems.push(
            `${where}: "${figure.shown}" is in a sentence that names the employer, which carries no figure but the ad's ` +
              `title's. A letter states no figure about the employer, and states the person's own figures in a sentence ` +
              `of their own: ${clip(sentence)}`,
          );
        } else if (!ctx.record.has(figure.key)) {
          problems.push(
            `${where}: "${figure.shown}" is not a figure the record states (its blocks' Role, dated and verified lines, ` +
              `the education lines) or the ad's title does, as written: its magnitude and its class (money, a ` +
              `percentage, a multiplier or a plain count) are part of it: ${clip(sentence)}`,
          );
        }
      }
    }
  }
  return problems;
}

/**
 * Whether the facts a letter carries are the facts it was written from.
 *
 * A letter that names research notes must match the notes on file for its role,
 * digest for digest (recomputed from what is on disk, so notes edited by hand
 * no longer match), and every fact it embeds must be in them with the same quote
 * and page. A letter that names no notes may carry no facts: nothing would say
 * where they came from.
 */
export async function researchLinkProblems(record: CoverLetterRecord, syncRoot: string): Promise<string[]> {
  const facts = record.employer_facts ?? [];
  if (record.research_digest === undefined) {
    return facts.length === 0
      ? []
      : [`carries ${String(facts.length)} employer fact(s) and no research_digest, so nothing says which research notes they came from`];
  }
  const notes = await loadResearchNotes(syncRoot, record.id);
  if (notes === null) return [`was written from research notes ${record.research_digest}, and there are none on file for this role`];
  if (notes.digest !== record.research_digest) {
    return [`the research notes have changed since the letter was written from them (letter ${record.research_digest}, notes on file ${notes.digest})`];
  }
  const problems: string[] = [];
  for (const fact of facts) {
    const kept = notes.facts.find((f) => f.id === fact.id);
    if (kept === undefined) problems.push(`employer fact ${fact.id} is not in the research notes`);
    else if (kept.quote !== fact.quote || kept.url !== fact.url) {
      problems.push(`employer fact ${fact.id} does not carry the quote and page the research notes hold for it`);
    }
  }
  return problems;
}

/**
 * Whether a text states a figure, as this rule reads one: a digit anywhere, or
 * a figure in words ("fifteen offices", "a million users"). A research quote
 * that does is never handed to a writer (research/for-writers.ts).
 */
export function statesFigure(text: string): boolean {
  return /\d/.test(text) || readSentence(text).figures.length > 0;
}
