// Checks on the prose of a resume or a cover letter, shared by every door a
// generated document comes through and by the autopilot before it sends one.
//
// Written on 29 September 2026 after reading the resumes and letters queued for
// the next forty applications. Every check below was a fault on at least one of
// them, and each is a false or damaging statement on a document an employer
// reads:
//
//   - "I am completing a Bachelor of Science", nine months after he graduated.
//   - A customer-service resume with no Harbourline Tax on it, reading as though he had
//     done nothing since May 2026, and a letter describing "my paid work" as the
//     retail job from 2021.
//   - "PowerPoint" and "Bash" in a SKILLS section, when neither appears anywhere
//     in USER.md.
//   - "My record does not include these", which is the pipeline talking.
//   - "recognize", "analyzing": American spelling on an Australian application.
//   - "Delivered exceptional service", "demonstrating strong teamwork": praise the
//     record does not contain, stapled to the end of a true sentence.
//
// Like resume-quality.ts, each check is phrased as a presence, so a document that
// is empty or unreadable cannot pass by having nothing to look at -- except the
// graduation check, which needs the record to state a date, and says so.

import { readEducation, readLeaveOff, recordedSummaries, type IndexedBlock } from "../scoring/profile-index.js";
import { buildAliasIndex, matchHaystacks, type AliasIndexEntry } from "../scoring/lexicon.js";
import { letterFacts, motivationLines, senderName, startsImmediately } from "../letter-facts.js";
import { buildSignatures, checkExperienceEntries } from "../guardrail8.js";

export interface DocumentContext {
  blocks: IndexedBlock[];
  /** USER.md as it stands. Some checks ask whether the record says a thing at all. */
  sot: string;
  /** When the degree was completed, or null when the record does not say. */
  graduated: Date | null;
  /** The moment to judge tense against. Defaults to now. */
  now?: Date;
}

const MONTHS = [
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/** Month index for "June", "Jun", "Sept". Undefined when the word is not a month. */
function monthOf(word: string): number | undefined {
  const i = MONTHS.indexOf(word.slice(0, 3).toLowerCase());
  return i === -1 ? undefined : i;
}

/**
 * When a period ends, as a month count, or Infinity for an ongoing one.
 * Undefined when the period names no year at all.
 */
export function periodEnd(period: string): number | undefined {
  if (/\b(present|current|ongoing|now)\b/i.test(period)) return Infinity;
  const dated = [...period.matchAll(/\b([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})\b/g)]
    .map((m) => ({ month: monthOf(m[1] ?? ""), year: Number(m[2]) }))
    .filter((d): d is { month: number; year: number } => d.month !== undefined);
  const last = dated[dated.length - 1];
  if (last !== undefined) return last.year * 12 + last.month;
  const years = [...period.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => Number(m[1]));
  const year = years[years.length - 1];
  return year === undefined ? undefined : year * 12 + 11;
}

/** The organisation in a Role line: "Software Engineer — Harbourline Tax (Harbourline Group), ..." gives "Harbourline Tax". */
export function organisationOf(role: string): string {
  const after = role.split(/\s[—–-]\s/)[1] ?? "";
  return after.split(/[(,]/)[0].trim();
}

/**
 * The paid role that ended last, or is still going.
 *
 * Paid means the block's section is `experience`, which is the placement
 * guardrail 8 already relies on. Null when no paid block has a readable period,
 * and the checks that need it then say nothing rather than guess.
 */
export function mostRecentPaidRole(blocks: IndexedBlock[]): { block: IndexedBlock; organisation: string } | null {
  let best: { block: IndexedBlock; organisation: string; end: number } | null = null;
  for (const block of blocks) {
    if (block.section !== "experience" || !block.available) continue;
    const end = periodEnd(block.period);
    const organisation = organisationOf(block.role);
    if (end === undefined || organisation.length < 3) continue;
    if (best === null || end > best.end) best = { block, organisation, end };
  }
  return best === null ? null : { block: best.block, organisation: best.organisation };
}

/** "- Graduation: **December 2025.**" in the Operator Profile, as the last day of that month. */
export function graduationFrom(sot: string): Date | null {
  const m = /^-\s*Graduation:\s*\**\s*([A-Za-z]+)\s+((?:19|20)\d{2})/m.exec(sot);
  if (m === null) return null;
  const month = monthOf(m[1] ?? "");
  if (month === undefined) return null;
  return new Date(Date.UTC(Number(m[2]), month + 1, 0, 23, 59, 59));
}

/**
 * Wording that says the degree is still under way.
 *
 * "I am completing a Bachelor of Science (Computer Science) & Bachelor of
 * Actuarial Studies" was on four of the first nine letters read, for somebody who
 * graduated in December 2025. It is a false statement, and it is the easiest one
 * for an employer to check.
 */
const STILL_STUDYING =
  /\b(?:I am|I'm|am|currently)\s+(?:currently\s+)?(?:completing|studying|undertaking|finishing|enrolled in|pursuing)\b|\bgraduating\b|\bwill graduate\b|\bexpected to graduate\b|\bfinal[- ]year student\b|\bcurrent(?:ly)? (?:a )?(?:university )?student\b|\b(?:will|shall|due to|expect(?:ed)? to|set to)\s+(?:be\s+)?(?:complete|completing|finish|finishing)\b/i;

/**
 * The pipeline's own vocabulary leaking into a document.
 *
 * "These are not in my record" and "My record does not include these" were
 * written by a model told that everything it says must come from "the record".
 * A reader hears a form letter.
 */
// Not "source of truth" on its own: a verified block says Northwind Technologies
// kept its linter configuration "as a single source of truth", and 1,257 resumes
// quote it correctly.
const RECORD_TALK =
  /\b(?:in|on|from) my record\b|\bmy record (?:does|doesn't|shows|includes|contains|has)\b|\bnot (?:in|on) (?:my )?record\b|\bmy source of truth\b|\bmy (?:recorded|verified) (?:experience|evidence|blocks?)\b|\b(?:do not|don't) have evidence\b|\bno evidence (?:of|that)\b|\bnot evidenced\b/i;

/**
 * The profile's own targeting notes, copied into a letter to an employer.
 * "I am targeting junior-to-mid individual contributor roles" went to a
 * Technical Support Analyst ad: true, and a note to himself.
 */
const INTERNAL_NOTE = /\bindividual contributor\b|\bjunior[- ]to[- ]mid\b/i;

/** Number words a duration or a team is counted in, to ninety-nine: "four", "twelve", "twenty-five". */
const COUNT_UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const COUNT_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const COUNT_WORD = `(?:(?:${COUNT_TENS.join("|")})(?:[- ](?:${COUNT_UNITS.slice(0, 9).join("|")}))?|${COUNT_UNITS.join("|")})`;

/** The value of a count written in digits or words ("12", "twelve", "twenty-five"), or null. */
function countValue(raw: string): number | null {
  const word = raw.toLowerCase().trim();
  if (/^\d+$/.test(word)) return Number(word);
  const [tens = "", unit = ""] = word.split(/[- ]/);
  const t = COUNT_TENS.indexOf(tens);
  if (t >= 0) {
    const u = unit === "" ? 0 : COUNT_UNITS.indexOf(unit) + 1;
    return u >= 0 ? (t + 2) * 10 + u : null;
  }
  const u = COUNT_UNITS.indexOf(word);
  return u >= 0 ? u + 1 : null;
}

/**
 * A length of time, as a claim: a count of years, months or decades, in digits
 * or words, with whatever stands between the count and the unit ("4+ years",
 * "four-plus years", "eight or more years", "two-year", "a decade", "two
 * decades"). A decade is ten years.
 */
const CLAIMED_DURATION = new RegExp(
  `\\b(?:(a|an|one)[ \\t]+decades?|(\\d{1,3}|${COUNT_WORD})[ \\t]*(?:\\+|[ \\t-]*plus|[ \\t]+or[ \\t]+(?:more|so))?[\\s-]+(years?|yrs?|months?|mos?|decades?))\\b`,
  "gi",
);

/**
 * A length of time as the record states one: a count, a space, the unit ("for
 * eight months"). Never a compound: the "10-year" of "3-, 5- and 10-year lagged
 * temperature" describes a model and states nobody's time (Task 11, rounds 4
 * and 5).
 */
const RECORDED_DURATION = new RegExp(`\\b(\\d{1,3}|${COUNT_WORD})[ \\t]+(years?|yrs?|months?|mos?|decades?)\\b`, "gi");

/** A duration as one comparable form: "10 year", "8 month". A decade is ten years. */
function durationKey(count: number, unitWord: string): string {
  const unit = unitWord.toLowerCase();
  if (unit.startsWith("decade")) return `${String(count * 10)} year`;
  return `${String(count)} ${unit.startsWith("y") ? "year" : "month"}`;
}

/** Every duration a text states as the record states one, as `durationKey`s. */
function recordedDurations(text: string): Set<string> {
  const keys = new Set<string>();
  for (const m of text.matchAll(RECORDED_DURATION)) {
    const n = countValue(m[1] ?? "");
    if (n !== null) keys.add(durationKey(n, m[2] ?? ""));
  }
  return keys;
}

/**
 * What a duration or a claim to have led people may rest on (final review B,
 * finding 5, 22 October 2026): each available block's Role line, its dated
 * lines and its verified sentences, and the resume summaries the person
 * recorded. Never the rest of USER.md. The duration check used to accept any
 * "N years" anywhere in the file, and the file's own Operator Profile says
 * "about four years of practice" in the line that goes on to forbid "a claim of
 * four years of employment": "I have four years of commercial software
 * development experience" passed every door on the strength of the caution
 * written against it. A blockquote ("two months and five days") and a form
 * answer ("three years" of AI-assisted development, recorded for a form's "how
 * many years" question) are no record of a duration either.
 *
 * The recorded summaries are in on purpose. They are the person's own words
 * for a document, copied onto resumes verbatim, and the summary check already
 * lets them state years (Task 11, round 4); refusing a duration they state
 * would refuse every resume that carries one, at send.
 */
export function claimEvidence(ctx: Pick<DocumentContext, "sot" | "blocks">): string {
  return [blockContent(ctx.blocks), ...recordedSummaries(ctx.sot)].join("\n");
}

/** A dated line's dates, without what its author wrote after them ("Period: November 2025 – 31 May 2026. **This role has ended.**"). */
function datesOnly(line: string): string {
  const value = line.replace(/^\s*[-*]\s*\**[^:]*:\s*/, "");
  const cut = value.search(/\*\*|(?<=[.!])\s+(?=[A-Z])/);
  return (cut === -1 ? value : value.slice(0, cut)).trim();
}

/**
 * What every available block records as fact, line by line: its Role line, its
 * period and dated lines (Started, Period, Dates, Ended), and its verified
 * sentences. Never its notes: the cautions and provenance a block carries
 * ("**No revenue figure exists.** The repository names a revenue target of
 * AU$500/month") are written about the record, not as it. Never its stack
 * either: "React 18" counts nothing, and as a figure it let "I shipped 18
 * features" pass (final review B, round 2).
 *
 * Final review B, round 3: every block, whatever a letter cites. Rounds 1 and 2
 * read only the cited blocks and a sentence's subject, and the precision of
 * both measured worse with each round; what a figure or a duration measured is
 * the reviewer's to read, against the blocks the letter cites.
 */
export function blockContent(blocks: readonly IndexedBlock[]): string {
  const lines: string[] = [];
  for (const b of blocks) {
    if (b.available === false) continue;
    const dated = (b.text ?? "")
      .split(/\r?\n/)
      .filter((l) => /^\s*[-*]\s*\**(?:Started|Period|Dates?|Ended|Finished)\b[^:]*:/i.test(l))
      .map(datesOnly);
    lines.push(b.role ?? "", b.period ?? "", ...dated, ...(Array.isArray(b.metrics) ? b.metrics : []));
  }
  return lines.join("\n");
}

/**
 * A phrase as a pattern over prose: its words in order, with anything that is
 * not a letter or a digit between them, in any case and on word boundaries. So
 * "Data Analyst - 12-month Contract" finds "Data Analyst – 12-month contract".
 * Null for a phrase with no words.
 */
export function phrasePattern(phrase: string): RegExp | null {
  const body = phraseBody(phrase);
  return body === null ? null : new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu");
}

/** A phrase's words in order as a pattern's source, anything not a letter or a digit between them (`phrasePattern`). Null for a phrase with no words. */
function phraseBody(phrase: string): string | null {
  const words = phrase.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  if (words.length === 0) return null;
  return words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+");
}

/** The text with every occurrence of each phrase (`phrasePattern`) taken out. */
export function withoutPhrases(text: string, phrases: ReadonlyArray<string | undefined>): string {
  let out = text;
  for (const phrase of phrases) {
    const pattern = phrasePattern(phrase ?? "");
    if (pattern !== null) out = out.replace(pattern, " ");
  }
  return out;
}

/** Words that put a claim in the advertisement's mouth: "The role asks for 3+ years". */
const ABOUT_THE_AD = /\b(?:asks?|asking|requires?|required|requirement|looking for|seeks|seeking|advertis\w*|the role|the position|minimum|at least)\b/i;

/** The applicant, in a clause: his claim, whatever words of the ad it uses. */
const APPLICANT_IN_CLAUSE = /\b(?:I|I'm|I've|I'd|[Mm]y|[Mm]e|[Ww]e|[Oo]ur)\b/;

/**
 * Whether the words before a claim, in its own clause, make it no claim about
 * him: a negation ("I do not have five years in banking" states a gap), or the
 * ad's words with no "I" ("The role asks for 3+ years"). Clause by clause, not
 * sentence by sentence: "I have four years of experience with no gaps in it" is
 * a claim, and "I bring at least four years" is his, not the ad's. Both passed
 * when any "no" or "at least" anywhere in the sentence excused it.
 */
function excusedClaim(sentence: string, at: number): boolean {
  const clause = sentence.slice(0, at).split(/[,;:]/).pop() ?? "";
  if (NEGATION.test(clause)) return true;
  return ABOUT_THE_AD.test(clause) && !APPLICANT_IN_CLAUSE.test(clause);
}

/**
 * Whether a duration sits inside a quotation of the record: the two words
 * before it and the two after it, with it, are a phrase the evidence holds
 * (`phrasePattern`). A resume bullet copied from the econometrics block ("3-,
 * 5- and 10-year lagged temperature, high- versus low-income") quotes the
 * record, and its "10-year" describes a model and states nobody's time. The
 * Hilton and Travelex resumes were held at send for it on 23 October 2026.
 *
 * Two words each side, never the compound and its next word: "10-year lagged
 * professional experience" passed on that (round 5), and "with 10-year lagged
 * professional" is in no block. A duration with fewer than two words on a side
 * is not read as a quotation.
 */
function quotesTheRecord(sentence: string, at: number, end: number, evidence: string): boolean {
  const words = (s: string): string[] => s.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  const before = words(sentence.slice(0, at)).slice(-2);
  const after = words(sentence.slice(end)).slice(0, 2);
  if (before.length < 2 || after.length < 2) return false;
  const pattern = phrasePattern([...before, sentence.slice(at, end), ...after].join(" "));
  return pattern !== null && pattern.test(evidence);
}

/**
 * An amount of experience the record never states.
 *
 * "I have over two years of experience in customer service roles" went on a
 * letter whose customer-facing jobs add up to months. Guardrail 5 checks
 * digits; a number written as a word passed it. `evidence` is `claimEvidence`:
 * only what the record states as a duration backs one, or a quotation of the
 * record that carries one (`quotesTheRecord`).
 */
export function unrecordedDurations(text: string, evidence: string, quoted = ""): string[] {
  // The ad's own title ("12 Month Contract") is copied onto line 2 as written.
  const fromAd = recordedDurations(quoted.replace(/-/g, " "));
  const recorded = recordedDurations(evidence);
  const found: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    for (const m of sentence.matchAll(CLAIMED_DURATION)) {
      const at = m.index ?? 0;
      if (excusedClaim(sentence, at)) continue;
      const n = m[1] !== undefined ? 1 : countValue(m[2] ?? "");
      if (n === null) continue;
      const key = durationKey(n, m[1] !== undefined ? "decade" : (m[3] ?? ""));
      if (recorded.has(key) || fromAd.has(key)) continue;
      if (quotesTheRecord(sentence, at, at + m[0].length, evidence)) continue;
      found.push(m[0].trim());
    }
  }
  return [...new Set(found)];
}

/**
 * The level words a title claims, as guardrail 6 reads them on a headline and
 * a letter: senior, lead, principal, head, chief, director, vice president.
 * Not "executive" or "staff": "Marketing Executive" and "Staff Writer" are
 * entry-level titles in Australian marketing and journalism. Lives here so the
 * letter door and the headline check (scoring/resume.ts, which imports this
 * file) read one list.
 */
export const SENIORITY_WORDS = /\b(senior|snr|sr|lead|principal|head|chief|director|vp|vice president)\b\.?/gi;

/**
 * Typography the claim reader would otherwise not see through (final review
 * B, round 4, R3-5): compatibility forms (NFKC folds full-width digits and
 * brackets and ligatures), no-break, narrow and other fixed-width spaces, every
 * hyphen and dash, and zero-width characters. Case is kept, so a finding still
 * quotes the letter as it reads. "two years" with a no-break space and
 * "two-year" with a non-breaking hyphen were read as no length of time at all,
 * while the figure rule, which reads `normaliseForMatch`, saw them.
 */
export function foldTypography(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u00a0\u2007\u202f\u2000-\u200a\u205f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "");
}

/**
 * A count as a letter may write one before a unit: digits, a word, a word "and
 * a half", or a vague quantity. "few" and "couple of" are read whatever stands
 * before them (round 4): "the past few years" and "the last couple of years"
 * passed when only "a few" and "a couple" were.
 */
const LETTER_COUNT = String.raw`(?:\d{1,3}(?:\.\d+)?|${COUNT_WORD}(?:[ \t]+and[ \t]+a[ \t]+half)?|(?:a[ \t]+)?couple(?:[ \t]+of)?|(?:a[ \t]+)?few|several|many|multiple|numerous)`;

/**
 * Words that may stand between a count and its unit and leave it a length of
 * time: "four full years", "four straight years". Only these: any word allowed
 * there read "15 releases a month" and "80 engineers this year" as durations
 * (final review B, round 2, B3).
 */
const DURATION_MODIFIER = String.raw`(?:full|straight|long|solid|consecutive|whole|good|additional|more|further|calendar)`;

/**
 * A length of time as a letter may state one (final review B, rounds 1 to 4):
 * a count before years, yrs, months or decades, glued ("4yrs"), with a "+",
 * "plus" or "or more" ("4+ years"), with up to two modifiers between ("four
 * full years"), with "and a half" after ("two years and a half"), or as a
 * compound ("a 10-year lagged", whose next word is read with it). Never inside
 * a longer number: "13,135 country-year observations" counts no years. Read
 * with indices, so what follows the unit can be read for study.
 */
const LETTER_DURATION = new RegExp(
  String.raw`(?<![\d,.])\b(?<count>${LETTER_COUNT})(?:[ \t]*(?:\+|-?[ \t]*plus|[ \t]+or[ \t]+(?:more|so)))?` +
    String.raw`(?<sep>[ \t]*-[ \t]*|(?:[ \t]+${DURATION_MODIFIER}){0,2}[ \t]+|)(?<unit>years?|yrs?|months?|mos?|decades?)\b(?<half>[ \t]+and[ \t]+a[ \t]+half\b)?(?:[ \t]+(?<next>[a-z]+))?`,
  "gid",
);

/**
 * "a year", "a full year", "a year and a half", "half a year" (round 4): a
 * length of time with an article for its count. Read only where the words
 * around it make it one: "half" before it, a modifier between ("a full year"),
 * "and a half" after, or "of" or "'s" after ("a year of commercial
 * experience", "a year's"). So "26 test files a month" and "once a year" stay
 * rates. Not read: "I spent a year at Riverbend", which the reviewer reads.
 */
const LETTER_ARTICLE_DURATION = new RegExp(
  String.raw`\b(?<half>half[ \t]+)?an?(?<mods>(?:[ \t]+${DURATION_MODIFIER})*)[ \t]+(?<unit>years?|yrs?|months?|mos?)\b(?<andhalf>[ \t]+and[ \t]+a[ \t]+half\b)?`,
  "gid",
);

/** A decade with no count before it: "a decade", "the last decade", "the better part of a decade". */
const LETTER_DECADE = /\b(?:a|an|one|the[ \t]+(?:last|past)|the[ \t]+better[ \t]+part[ \t]+of[ \t]+a)[ \t]+decades?\b/gi;

/** "since 2022", "since January 2022", "since my first year at UNSW in 2022": a start, and so a duration. */
const LETTER_SINCE = /\bsince[ \t]+(?:[\w'-]+[ \t]+){0,6}?((?:19|20)\d{2})\b/gi;

const MONTH_WORD = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
/** A date as a range may begin or end on: "2022", "June 2026", "1 June 2026", "early 2022". */
const RANGE_DATE = String.raw`(?:(?:early|mid|late)[ \t-]+)?(?:(?:\d{1,2}[ \t]+)?${MONTH_WORD}[ \t]+)?`;

/** A start written another way than "since" (round 4): "from 2022 onwards", "from 2022 on", "starting in 2022", "beginning in 2022". */
const LETTER_START = new RegExp(
  String.raw`\bfrom[ \t]+${RANGE_DATE}((?:19|20)\d{2})[ \t]+on(?:wards?)?\b` +
    String.raw`|\b(?:starting|beginning)[ \t]+(?:in|from)[ \t]+${RANGE_DATE}((?:19|20)\d{2})\b`,
  "gi",
);

/**
 * A range of years: "from 2022 to 2026", "between June 2022 and 2026",
 * "2022–2026", "Oct 2023 – Oct 2024", "January 2026 – present". The two
 * years, the second "present" for one still under way.
 */
const YEAR_RANGE = new RegExp(
  String.raw`\b(?:from|between)[ \t]+${RANGE_DATE}((?:19|20)\d{2})[ \t]*(?:to|and|until|till|through|–|—|-)[ \t]*${RANGE_DATE}((?:19|20)\d{2}|present|now|today|current)\b` +
    String.raw`|\b${RANGE_DATE}((?:19|20)\d{2})[ \t]*(?:–|—|-|to)[ \t]*${RANGE_DATE}((?:19|20)\d{2}|present|current)\b`,
  "gi",
);

/** A range whose end is written in two digits (round 4): "2022–26", "from 2022-26". Any dash is "-" by now (`foldTypography`). */
const TWO_DIGIT_RANGE = new RegExp(String.raw`\b${RANGE_DATE}((?:19|20)\d{2})[ \t]*[-–—][ \t]*(\d{2})\b(?![\d,]|\.\d)`, "gi");

/** Every range of years a text states, as "2025-2026" or "2026-present". */
function yearRanges(text: string): Array<{ key: string; shown: string; at: number }> {
  const out: Array<{ key: string; shown: string; at: number }> = [];
  for (const m of text.matchAll(YEAR_RANGE)) {
    const from = m[1] ?? m[3] ?? "";
    const raw = (m[2] ?? m[4] ?? "").toLowerCase();
    const to = /^\d/.test(raw) ? raw : "present";
    out.push({ key: `${from}-${to}`, shown: m[0].trim(), at: m.index ?? 0 });
  }
  for (const m of text.matchAll(TWO_DIGIT_RANGE)) {
    const from = Number(m[1]);
    let to = Math.floor(from / 100) * 100 + Number(m[2]);
    if (to < from) to += 100;
    out.push({ key: `${String(from)}-${String(to)}`, shown: m[0].trim(), at: m.index ?? 0 });
  }
  return out;
}

/** One end of a dated range: its year, and its month and day where written. */
interface RangeEnd {
  year: number;
  month: number | null;
  day: number | null;
}

/** A dated range as a block's Role or dated lines write one: "1 June 2026 – 5 August 2026", "Sep 2025 – Dec 2025", "January 2026 – present", "2023 – 2024". */
const DATED_RANGE = new RegExp(
  String.raw`(?:\b(\d{1,2})[ \t]+)?(?:\b(${MONTH_WORD})[ \t]+)?\b((?:19|20)\d{2})[ \t]*(?:-|–|—|to|until)[ \t]*` +
    String.raw`(?:(?:\b(\d{1,2})[ \t]+)?(?:\b(${MONTH_WORD})[ \t]+)?\b((?:19|20)\d{2})\b|\b(present|current|now|today)\b)`,
  "gi",
);

function rangeEnd(day: string | undefined, month: string | undefined, year: string | undefined): RangeEnd {
  const m = month === undefined ? undefined : monthOf(month);
  return { year: Number(year), month: m === undefined ? null : m + 1, day: day === undefined ? null : Number(day) };
}

/**
 * Whole months from one end of a range to the other, floored (the B3 ruling):
 * 1 June to 5 August 2026 is two months, so "two months" stands and "three
 * months" does not. Without a month at both ends, whole years only: "2023 –
 * 2024" is twelve months, never twenty-three.
 */
function floorMonths(from: RangeEnd, to: RangeEnd): number {
  if (from.month === null || to.month === null) return Math.max(0, (to.year - from.year) * 12);
  let months = (to.year - from.year) * 12 + (to.month - from.month);
  if (from.day !== null && to.day !== null && to.day < from.day) months -= 1;
  return Math.max(0, months);
}

/** The longest dated range a text states, in whole months (`floorMonths`); 0 when it states none. A range still under way runs to `now`. */
function longestRangeMonths(text: string, now: Date): number {
  let longest = 0;
  for (const m of text.matchAll(DATED_RANGE)) {
    const from = rangeEnd(m[1], m[2], m[3]);
    const to = m[7] !== undefined ? { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() } : rangeEnd(m[4], m[5], m[6]);
    longest = Math.max(longest, floorMonths(from, to));
  }
  return longest;
}

/** The value of a letter's count, as a key: "4", "3.5", "~" for a vague quantity. */
function letterCountKey(raw: string): string {
  const text = raw.toLowerCase().replace(/[ \t]+/g, " ").trim();
  if (/^\d/.test(text)) return String(Number(text));
  const half = /^(.+) and a half$/.exec(text);
  if (half !== null) {
    const whole = countValue(half[1] ?? "");
    return whole === null ? "~" : String(whole + 0.5);
  }
  const value = countValue(text);
  return value === null ? "~" : String(value);
}

/** A unit as one form: "year", "month", or ten years for a decade. */
function unitKey(count: string, unit: string): string {
  const u = unit.toLowerCase();
  if (u.startsWith("decade")) return count === "~" ? "~ year" : `${String(Number(count) * 10)} year`;
  return `${count} ${u.startsWith("y") ? "year" : "month"}`;
}

/** A duration key's length in months ("2 month" is 2, "1.5 year" is 18, "3-year degree" is 36), or null for a vague one. */
function keyMonths(key: string): number | null {
  const m = /^(\d+(?:\.\d+)?)[ -](year|month)/.exec(key);
  if (m === null) return null;
  return Number(m[1]) * (m[2] === "year" ? 12 : 1);
}

/** A duration a letter states: the key the record is searched for, the words, where it starts, and where its unit ends. */
interface DurationClaim {
  key: string;
  shown: string;
  at: number;
  end: number;
}

/**
 * Every duration a letter states, each as the key the record is searched for:
 * "4 year" for "four years", "10-year lagged" for a compound with the word
 * after it, "~ year" for a vague quantity (which no record states).
 */
function letterDurationClaims(text: string): DurationClaim[] {
  const out: DurationClaim[] = [];
  for (const m of text.matchAll(LETTER_DURATION)) {
    let count = letterCountKey(m.groups?.count ?? "");
    if (m.groups?.half !== undefined && count !== "~") count = String(Number(count) + 0.5);
    const unit = unitKey(count, m.groups?.unit ?? "");
    const compound = /-/.test(m.groups?.sep ?? "");
    const next = (m.groups?.next ?? "").toLowerCase();
    const key = compound ? `${unit.replace(" ", "-")} ${next}`.trim() : unit;
    // The word after the unit is read only to key a compound; it is not part of the claim shown.
    const shown = compound || next === "" ? m[0].trim() : m[0].slice(0, m[0].length - (m.groups?.next ?? "").length).trim();
    const unitAt = m.indices?.groups?.unit;
    out.push({ key, shown, at: m.index ?? 0, end: unitAt === undefined ? (m.index ?? 0) + m[0].length : unitAt[1] });
  }
  for (const m of text.matchAll(LETTER_ARTICLE_DURATION)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    const after = text.slice(m.indices?.groups?.unit?.[1] ?? end);
    const half = m.groups?.half !== undefined;
    const andHalf = m.groups?.andhalf !== undefined;
    const counted = half || andHalf || (m.groups?.mods ?? "") !== "" || /^(?:[ \t]+of\b|['’]s\b)/i.test(after);
    if (!counted) continue;
    const count = half ? "0.5" : andHalf ? "1.5" : "1";
    out.push({ key: unitKey(count, m.groups?.unit ?? ""), shown: m[0].trim(), at, end: m.indices?.groups?.unit?.[1] ?? end });
  }
  for (const m of text.matchAll(LETTER_DECADE)) out.push({ key: "10 year", shown: m[0].trim(), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  return out;
}

/** People a team claim counts, and the groups they make up. */
const PEOPLE = String.raw`(?:engineers?|developers?|programmers?|people|persons?|staff|employees?|members?|analysts?|volunteers?|students?|colleagues?|reports?|consultants?|interns?|testers?|designers?|workers?|juniors?|graduates?|hires?)`;
const GROUP = String.raw`(?:teams?|group|squad|crew|department|unit)`;
/** A count of people, with what may stand around it: "over 12", "up to 12", "10-15", "twelve", "a dozen". */
const PEOPLE_COUNT = String.raw`(?:(?:over|up[ \t]+to|around|about|nearly|more[ \t]+than|at[ \t]+least|some|roughly|approximately)[ \t]+)?(?<size>\d{1,3}(?:[ \t]*(?:-|–|to)[ \t]*\d{1,3})?|${COUNT_WORD}|a[ \t]+dozen)\+?`;
const SIZE_SUFFIX = String.raw`(?:[ \t]*-[ \t]*(?:person|member|strong|man|people)|[ \t]+(?:person|member|strong))?`;
/** A verb or phrase that puts a person over others: "managed", "led", "oversaw", "ran", "was responsible for". */
const LEAD = String.raw`(?<verb>manag(?:e|ed|es|ing)|lead(?:s|ing)?|led|supervis(?:e|ed|es|ing)|head(?:ed|s|ing)?|direct(?:ed|s|ing)?|overs(?:aw|ee|ees|eeing|een)|mentor(?:ed|s|ing)?|ran|run(?:s|ning)?|responsible[ \t]+for|in[ \t]+charge[ \t]+of)`;
const LEAD_PAST = String.raw`(?<verb>managed|led|ran|supervised|headed|directed|oversaw|mentored|was[ \t]+responsible[ \t]+for|was[ \t]+in[ \t]+charge[ \t]+of)`;
/** A noun that puts a person over others: "team leader", "manager", "head", "tech lead". */
const LEAD_NOUN = String.raw`(?<noun>(?:(?:team|tech|technical|engineering|project|squad)[ \t]+)?(?:lead|leader|manager|head|supervisor))`;

/**
 * A claim to have led people, in each order it is written (final review B,
 * rounds 1 to 4):
 *
 * - the verb first, over a count of people or a team ("led over 12 engineers",
 *   "managed a 12-strong team", "was responsible for five engineers", "tech lead
 *   of a 5-person team", "led the engineering team");
 * - a noun ("team leader for five engineers", "the manager of five engineers");
 * - the count first ("a team of five engineers that I ran", "the five
 *   engineers I managed", "those 10 colleagues, all of whom I supervised"), or
 *   the people or team with no count ("my team at Harbourline Tax was one I managed");
 * - people under him ("five engineers reported to me", "worked under my
 *   direction", "five direct reports", and since round 4 "five engineers
 *   reporting to me" and "five engineers under me").
 *
 * Coordinating, collaborating and working "with a five-person team" claim no
 * lead and are not read.
 */
const TEAM_CLAIMS: readonly RegExp[] = [
  new RegExp(String.raw`\b${LEAD}\b(?:[ \t]+[\w'-]+){0,4}?[ \t]+${PEOPLE_COUNT}${SIZE_SUFFIX}(?:[ \t]+[\w-]+){0,3}?[ \t]+(?:${PEOPLE}|${GROUP})\b`, "gi"),
  new RegExp(String.raw`\b${LEAD}\b[ \t]+(?:(?:a|an|the|my|our|his|two|three|several)[ \t]+)?(?:[\w'-]+[ \t]+){0,2}?${GROUP}\b(?:[ \t]+of[ \t]+${PEOPLE_COUNT})?`, "gi"),
  new RegExp(String.raw`\b${LEAD_NOUN}[ \t]+(?:of|for|over)[ \t]+(?:(?:a|an|the|my|our|his)[ \t]+)?(?:${PEOPLE_COUNT}${SIZE_SUFFIX}[ \t]+)?(?:[\w-]+[ \t]+){0,2}?(?:${PEOPLE}|${GROUP})\b`, "gi"),
  new RegExp(
    String.raw`\b${PEOPLE_COUNT}${SIZE_SUFFIX}(?:[ \t]+[\w-]+){0,3}?[ \t]+(?:${PEOPLE}|${GROUP})(?:[ \t,]+[\w'-]+){0,5}?[ \t,]+(?:(?:that|whom|who|which)[ \t]+)?I[ \t]+(?:had[ \t]+|have[ \t]+)?${LEAD_PAST}\b`,
    "gi",
  ),
  // With no count, only a group a determiner makes his to lead ("my team",
  // "the engineers"): "Director and Volunteer at Example Rotary Club I ran
  // charity events" names a title, not people under him.
  new RegExp(
    String.raw`\b(?:the|my|our|a|those|these)[ \t]+(?:[\w-]+[ \t]+){0,2}?(?:${GROUP}|engineers|developers|people|staff|employees|analysts|volunteers|interns)(?:[ \t,]+[\w'-]+){0,5}?[ \t,]+(?:(?:that|whom|who|which)[ \t]+)?I[ \t]+(?:had[ \t]+|have[ \t]+)?${LEAD_PAST}\b`,
    "gi",
  ),
  new RegExp(
    String.raw`\b${PEOPLE_COUNT}(?:[ \t]+[\w-]+){0,3}?[ \t]+${PEOPLE}(?:[ \t]+[\w'-]+){0,3}?[ \t]+(?<under>(?:reported|reporting)[ \t]+(?:[\w-]+[ \t]+)?to[ \t]+me|(?:worked|working|were|was)[ \t]+(?:[\w-]+[ \t]+)?under[ \t]+my[ \t]+(?:direction|supervision|management|leadership|lead)|(?:(?:worked|working|were|was|serving)[ \t]+)?under[ \t]+me)\b`,
    "gi",
  ),
  new RegExp(String.raw`\b${PEOPLE_COUNT}[ \t]+direct[ \t]+reports?\b`, "gi"),
];

/** The verb's or noun's stem as one form, so "managed", "managing" and "manager" are one claim and "led" is "lead". */
function leadStem(word: string): string {
  const w = word.toLowerCase().replace(/^was[ \t]+/, "").replace(/^(?:team|tech|technical|engineering|project|squad)[ \t]+/, "");
  if (w === "" || w === "led" || w.startsWith("lead")) return "lead";
  if (w === "ran" || w.startsWith("run")) return "run";
  if (w === "oversaw" || w.startsWith("overs")) return "oversee";
  if (w.startsWith("responsible") || w.startsWith("in charge")) return "lead";
  if (w.startsWith("manag")) return "manage";
  if (w.startsWith("supervis")) return "supervise";
  if (w.startsWith("direct")) return "direct";
  if (w.startsWith("head")) return "head";
  if (w.startsWith("mentor")) return "mentor";
  return w;
}

/** Every claim to have led people in a text: the stem and the count ("lead 5"), or "-" where it names none. */
function teamClaims(text: string): Array<{ key: string; shown: string; at: number }> {
  const out: Array<{ key: string; shown: string; at: number }> = [];
  for (const pattern of TEAM_CLAIMS) {
    for (const m of text.matchAll(pattern)) {
      const raw = (m.groups?.size ?? "").toLowerCase().replace(/[ \t]+/g, " ").trim();
      const size = raw === "" ? "-" : raw === "a dozen" ? "12" : /^\d/.test(raw) ? raw.replace(/[ \t]*(?:–|to)[ \t]*/, "-") : String(countValue(raw) ?? raw);
      out.push({ key: `${leadStem(m.groups?.verb ?? m.groups?.noun ?? "")} ${size}`, shown: m[0].trim(), at: m.index ?? 0 });
    }
  }
  return out;
}

/** What a letter's claims of time, of people and of level are read against (`letterClaimRecord`). */
export interface LetterClaimRecord {
  /** Durations the record states as one, a count and a space and the unit ("8 month"). */
  durations: ReadonlySet<string>;
  /** Compounds the record writes with the word after them ("10-year lagged"). */
  compounds: ReadonlySet<string>;
  /** Ranges of years the record states ("2025-2026", "2026-present"). */
  ranges: ReadonlySet<string>;
  /** Years a range still under way began in: "since" may name only one of these. */
  openStarts: ReadonlySet<string>;
  /** Claims to have led people the record makes, as keys ("lead 5"). */
  teams: ReadonlySet<string>;
  /** Level words a Role line or a verified sentence holds ("director", "vice president"). */
  levels: ReadonlySet<string>;
  /**
   * The shortest dated range among the blocks the letter cites, in whole
   * months (round 4, the B3 ruling): a duration no longer than it stands
   * whatever the sentence is about. 0 where the letter's citations are not
   * known or none has a range, so nothing stands on it.
   */
  citedMonths: number;
  /**
   * Each cited block's dated range with the organisation its Role line names
   * ("Harbourline Tax", "Minishift", "Wattle Living"): a sentence naming one stands on
   * that block's range (the shortest, if it names several).
   */
  citedSpans: ReadonlyArray<{ name: string; months: number }>;
  /** The longest range the education lines state, in whole months: a length of study no longer than it stands. */
  studyMonths: number;
  /** Ranges of years the education lines state: they stand in a sentence about study. */
  studyRanges: ReadonlySet<string>;
}

/**
 * The shortest dated range among the cited blocks a sentence names by their
 * organisation ("six months at Wattle Living"), in whole months; 0 when it
 * names none.
 */
function namedSpan(sentence: string, record: LetterClaimRecord): number {
  const named = record.citedSpans.filter((span) => phrasePattern(span.name)?.test(sentence) === true).map((span) => span.months);
  return named.length === 0 ? 0 : Math.min(...named);
}

/**
 * Whether the dated-range rule licenses a duration (the B3 ruling): its length
 * in whole months is no longer than the shortest dated range among the cited
 * blocks, or than the range of a cited block the sentence names. The one line
 * both rules ask: the claim rule (`letterClaims`) so the length is not refused
 * as an amount of experience, and the figure rule (`datedDurations`) so the
 * count it states is not refused as a figure the record does not hold.
 */
function datedRangeLicenses(key: string, sentence: string, record: LetterClaimRecord): boolean {
  const months = keyMonths(key);
  return months !== null && months > 0 && months <= Math.max(record.citedMonths, namedSpan(sentence, record));
}

/**
 * The lengths of time in one sentence that the dated-range rule licenses, as
 * the words the sentence uses ("nine months", "9 months", "two-month"): what
 * the figure rule (land/letter-numbers.ts) takes out before it reads that
 * sentence's figures, so "I spent nine months building Minishift" is not
 * refused for a "9" no block states when the cited block's own dates run nine
 * months. Only the length: a second figure beside it is still read. A
 * sentence is read as the claim rule reads one (typography folded), a vague
 * length ("several years") and a rate ("26 test files a month") are never
 * licensed, and nothing is licensed where the letter's citations are not known
 * (a `record` built without them).
 */
export function datedDurations(sentence: string, record: LetterClaimRecord): string[] {
  const text = foldTypography(sentence);
  return letterDurationClaims(text)
    .filter((claim) => datedRangeLicenses(claim.key, text, record))
    .map((claim) => claim.shown);
}

/** What `letterClaimRecord` is told beside the blocks. */
export interface LetterClaimSources {
  /** The ids the letter cites. Absent: no block's dates back a duration. */
  cited?: readonly string[];
  /** The education lines (`readEducation`). */
  education?: readonly string[];
  /** The day a range still under way runs to. Defaults to now. */
  now?: Date;
}

/** A block's own dates: its Role line and its dated lines, never a range its verified lines report ("January 1989 - May 2025" of a dataset). */
function blockDates(block: IndexedBlock): string {
  const dated = (block.text ?? "")
    .split(/\r?\n/)
    .filter((l) => /^\s*[-*]\s*\**(?:Started|Period|Dates?|Ended|Finished)\b[^:]*:/i.test(l))
    .map(datesOnly);
  return [block.role ?? "", block.period ?? "", ...dated].join("\n");
}

/**
 * The record a letter's claims are read against (final review B, rounds 3
 * and 4): every available block's Role line, its dated lines and its verified
 * sentences, and nothing else of USER.md. Not the Operator Profile, whose own
 * caution says "about four years of practice" in the line that forbids a claim
 * of four years of employment, and whose form answers record "three years" of
 * AI-assisted development; not a recorded summary or a stack line; not a
 * blockquote ("two months and five days").
 *
 * Round 4 adds two sources, each for what it dates:
 *
 * - the blocks the letter cites back a duration no longer than the shortest
 *   of their dated ranges, floored, and a sentence naming one of them by its
 *   organisation backs one no longer than that block's (the B3 ruling): Harbourline
 *   Tax's 1 June to 5 August 2026 backs "two months" and not "three months".
 *   The shortest, not any: nearly every letter cites Harbourline Tax beside a longer
 *   block (Minishift, nine months), and "a cited block's range" read as any of
 *   them passed the 61 "three months" letters the ruling keeps refused;
 * - the education lines back a length of study no longer than the degree's
 *   range, and the degree's own range of years, where the sentence is about
 *   study (`STUDY_AFTER`, `STUDY_CLAUSE`): "a three-year degree" stands, "three
 *   years of commercial experience" does not.
 *
 * A level word stands where a Role line holds it ("Director" of the Rotary
 * club), and where a verified sentence names it as a title the person held
 * ("Vice President (Socials & HR) of the Harbour Cultural Society"):
 * his society titles are recorded there, not on the Role line.
 */
export function letterClaimRecord(blocks: readonly IndexedBlock[], sources: LetterClaimSources = {}): LetterClaimRecord {
  const now = sources.now ?? new Date();
  const text = blockContent(blocks);
  const durations = recordedDurations(text);
  const compounds = new Set(letterDurationClaims(text).filter((c) => / /.test(c.key) && /-/.test(c.key)).map((c) => c.key));
  const ranges = new Set(yearRanges(text).map((r) => r.key));
  const openStarts = new Set([...ranges].filter((r) => r.endsWith("-present")).map((r) => r.slice(0, 4)));
  const teams = new Set(teamClaims(text).map((c) => c.key));
  const titled = blocks.filter((b) => b.available !== false).flatMap((b) => [b.role ?? "", ...(Array.isArray(b.metrics) ? b.metrics : [])]);
  const levels = new Set(titled.flatMap((line) => [...line.matchAll(SENIORITY_WORDS)].map((m) => (m[1] ?? "").toLowerCase())));
  const cited = new Set(sources.cited ?? []);
  // A block with no range ("Temp Gateway (April 2026)") dates no length of time, so it sets no bound.
  const spans = blocks
    .filter((b) => b.available !== false && cited.has(b.id))
    .map((b) => ({ name: organisationOf(b.role ?? ""), months: longestRangeMonths(blockDates(b), now) }))
    .filter((span) => span.months > 0);
  const citedMonths = spans.length === 0 ? 0 : Math.min(...spans.map((span) => span.months));
  const education = foldTypography((sources.education ?? []).join("\n"));
  return {
    durations,
    compounds,
    ranges,
    openStarts,
    teams,
    levels,
    citedMonths,
    citedSpans: spans.filter((span) => span.name.length >= 3),
    studyMonths: longestRangeMonths(education, now),
    studyRanges: new Set(yearRanges(education).map((r) => r.key)),
  };
}

/**
 * What a length of time is about, read right after its unit: study ("a
 * three-year degree", "three years of study", "four years at university").
 * Only those words, right there: "three years of commercial experience
 * alongside my degree" is about work.
 */
const STUDY_AFTER = new RegExp(
  String.raw`^(?:[ \t]*-)?[ \t]+(?:(?:of|at|in|towards?|for)[ \t]+)?(?:(?:my|a|an|the|his|full-time|part-time|undergraduate|university|double|combined|dual|joint|honours)[ \t]+){0,3}(?:degrees?|stud(?:y|ies)|university|coursework|courses?|bachelor(?:['’]s)?|undergraduate)\b`,
  "i",
);

/** A clause about study, for a range of years the education lines state: "I studied my double degree at UNSW from February 2022 to December 2025". */
const STUDY_CLAUSE = /\b(?:degrees?|stud(?:y|ied|ies|ying)|bachelor(?:['’]s)?|undergraduate|coursework)\b/i;

/**
 * Whether the words before a claim, in its own clause, put it in the
 * advertisement's mouth with no first person in them (round 4, R3-3): the ad,
 * the advertisement, the listing, the role or position description, the role,
 * the position or the employer as "you", as the subject of a verb that says
 * what it asks ("The role asks for 3+ years", "the ad lists three years of
 * SQL", "the position description requires a minimum of two years", "You ask
 * for one to two years"). Words that only sound like the ad excuse nothing:
 * "at least", "a minimum of" and "in the role of" opened claims of his own
 * ("With at least two years of commercial software engineering behind me")
 * and excused them in round 3. In a letter nothing
 * else excuses a claim: a negation earlier in the clause ("I have no doubt
 * that my five years ...") excused one in rounds 1 and 2, and a stated lack is
 * refused as a gap in its own right (`GAP_STATEMENT`). Clause by clause: "Like
 * your team, I managed a team" is his.
 *
 * `yours` widens it to "your" for a range of years alone: "inside your June 2024
 * to June 2026 window" is the employer's eligibility window, refused in two of
 * the workstation's letters. Not for a duration, a team or a level: "Your team
 * would gain four years of commercial experience" is a claim about him.
 */
function theAdsClaim(sentence: string, at: number, yours = false): boolean {
  const clause = sentence.slice(0, at).split(/[,;:]/).pop() ?? "";
  return (THE_AD_SAYS.test(clause) || (yours && /\byours?\b/i.test(clause))) && !APPLICANT_IN_CLAUSE.test(clause);
}

/** The advertisement as the subject of a verb saying what it asks for (`theAdsClaim`). */
const THE_AD_SAYS = new RegExp(
  String.raw`\b(?:(?:the|this|your)[ \t]+(?:(?:job|role|position)[ \t]+)?(?:ad|advert|advertisement|listing|posting|description|role|position|vacancy|opening)|you)[ \t]+` +
    String.raw`(?:(?:also|clearly|specifically|explicitly)[ \t]+)?(?:asks?|asked|requires?|required|mentions?|mentioned|lists?|listed|says?|said|seeks?|sought|wants?|wanted|needs?|needed|calls?[ \t]+for|called[ \t]+for|specif(?:y|ies|ied)|states?|stated|stipulates?|stipulated|is[ \t]+looking[ \t]+for|(?:are|['’]re)[ \t]+looking[ \t]+for|looks?[ \t]+for|expects?|expected|names?|named)\b`,
  "i",
);

/** Level words that are a title on their own: "director", "vice president", "head of", "chief ... officer". */
const LEVEL_TITLE = /\b(director|vp|vice[ \t]+president|head[ \t]+of|chief[ \t]+(?:[\p{L}-]+[ \t]+){0,2}officer)\b/giu;

/** A lead as a title in its own right: "team lead", "tech leader", "project lead". */
const LEVEL_LEAD_TITLE = /\b(?:team|tech|technical|project|engineering|squad)[ \t]+(lead|leader)\b/gi;

/** Nouns that make a level word before them a title: "Senior Software Engineer", "Lead Data Analyst", "head engineer", "senior role". */
const ROLE_NOUN = String.raw`(?:engineers?|developers?|programmers?|analysts?|designers?|consultants?|scientists?|architects?|managers?|officers?|specialists?|associates?|advis[eo]rs?|accountants?|actuar(?:y|ies)|administrators?|coordinators?|executives?|researchers?|technicians?|lecturers?|leads?|leaders?|directors?|partners?|members?|roles?|positions?|titles?)`;

/** Words that end the title a level word opens: "the principal reason I am applying" is no title. */
const TITLE_STOP = String.raw`(?:a|an|the|and|or|but|of|to|in|on|for|with|at|by|from|as|is|am|are|was|were|be|been|i|we|my|our|me|us|you|your|it|its|this|that|these|those|who|which|when|while|among|than|then|so|not|no)`;

/** A level word before a role noun, up to three words of the title between ("Senior Front End Software Engineer"). */
const LEVEL_BEFORE_ROLE = new RegExp(
  String.raw`\b(senior|snr|sr|lead|principal|chief|head)\b\.?(?:[ \t-]+(?!${TITLE_STOP}\b)[\p{L}][\p{L}\p{N}.'-]*){0,3}?[ \t-]+${ROLE_NOUN}\b`,
  "giu",
);

/** A level word after "as": "as a senior", "as lead", "as the company's Lead", "As Team Leader". */
const LEVEL_AFTER_AS = new RegExp(
  String.raw`\bas[ \t]+(?:(?:a|an|the|my|our|their)[ \t]+)?(?:[\p{L}]+['’]s[ \t]+)?(?:(?:most|very|team|tech|technical|project|engineering)[ \t]+)?(senior|snr|sr|lead|leader|principal|chief|head|director|vp|vice[ \t]+president)\b`,
  "giu",
);

/**
 * Every level word a sentence claims as a title (guardrail 6; final review B,
 * round 4, R3-5), each with the word the record is searched for: a word that
 * is a title by itself (`LEVEL_TITLE`, `LEVEL_LEAD_TITLE`), a level word before
 * a role noun (`LEVEL_BEFORE_ROLE`), or after "as" (`LEVEL_AFTER_AS`). So "lead
 * time", "take the lead", "principal component analysis", "the principal
 * reason" and "chief among" claim nothing, and were refused in round 3, which
 * read every "principal" and "chief" and "the lead" as one.
 *
 * Never about the reader: a level word straight after "to the", "to your" or
 * "Dear" ("reporting to the Head of Data", "Dear Senior Talent Partner"), and
 * the greeting is not read for level words at all (`letterClaims`). About
 * anybody else it still reads as one ("a senior engineer reviewed my early
 * work"), as ruled for round 3: a string cannot tell whose title it is.
 */
function levelClaims(sentence: string): Array<{ word: string; shown: string; at: number }> {
  const out: Array<{ word: string; shown: string; at: number }> = [];
  const add = (word: string, shown: string, at: number): void => {
    if (/\b(?:to[ \t]+(?:the|your)|dear)[ \t]+$/i.test(sentence.slice(0, at))) return;
    out.push({ word: word.toLowerCase().replace(/[ \t]+/g, " ").replace(/^head of$/, "head").replace(/^chief .*officer$/, "chief").replace(/^leader$/, "lead"), shown: shown.trim(), at });
  };
  for (const m of sentence.matchAll(LEVEL_TITLE)) add(m[1] ?? "", m[0], m.index ?? 0);
  for (const m of sentence.matchAll(LEVEL_LEAD_TITLE)) add(m[1] ?? "", m[0], m.index ?? 0);
  for (const m of sentence.matchAll(LEVEL_BEFORE_ROLE)) add(m[1] ?? "", m[0], m.index ?? 0);
  for (const m of sentence.matchAll(LEVEL_AFTER_AS)) add(m[1] ?? "", m[0], (m.index ?? 0) + m[0].length - (m[1] ?? "").length);
  return out;
}

/**
 * The advertised title as a letter may name it: whole, and each part of it of
 * two words or more ("Senior Front End Software Engineer" of "Senior Front End
 * Software Engineer | Digital Archiving Platforms"). A letter names the role it
 * applies for as it reads, and naming it claims nothing.
 */
function titleParts(title: string | undefined): string[] {
  if (title === undefined || title.trim() === "") return [];
  const parts = title
    .split(/\s*(?:\||[-–—]\s|[(),/])\s*/)
    .map((part) => part.trim())
    .filter((part) => part.split(/\s+/).length >= 2);
  return [title, ...parts];
}

/**
 * The text with the advertised title taken out where it names the role
 * applied for, and nowhere else (final review B, round 4, R3-1): after "the",
 * "this" or "your" and before role, position, program(me), opening or vacancy
 * ("the Senior Data Analyst role"), and after "apply for", "applying for",
 * "applied for", "application for" or "considered for" ("applying for the
 * Senior Data Analyst", and the router's own "I would like to be considered
 * for {role_title} at {company}").
 *
 * Round 3 took it out of every sentence, so "As a Senior Software Engineer at
 * Harbourline Tax" claimed the title's level freely under an ad of that title, and a
 * sign-off "Sam Example, Senior Software Engineer" did too.
 */
function withoutTitleFrames(text: string, title: string | undefined): string {
  let out = text;
  for (const part of titleParts(title)) {
    const body = phraseBody(part);
    if (body === null) continue;
    out = out
      .replace(
        new RegExp(String.raw`\b(?:the|this|your)[^\p{L}\p{N}]+${body}[^\p{L}\p{N}]+(?:role|position|program|programme|opening|vacancy)(?![\p{L}\p{N}])`, "giu"),
        " the role ",
      )
      .replace(new RegExp(String.raw`\b(?:appl(?:y|ying|ied)|application|considered)[ \t]+for[ \t]+(?:(?:the|this|your)[ \t]+)?${body}(?![\p{L}\p{N}])`, "giu"), " apply for the role ");
  }
  return out;
}

/** What a letter claims of time, of people and of level that the record does not. */
export interface LetterClaims {
  durations: string[];
  teams: string[];
  levels: string[];
}

/**
 * Every duration, team claim and level word in a letter's text that the record
 * (`letterClaimRecord`) does not state (final review B, rounds 3 and 4).
 *
 * The employer's name is taken out first, as written, and the advertised title
 * where it names the role applied for (`withoutTitleFrames`): naming either
 * claims nothing. Nothing else excuses a claim but the advertisement's own
 * words, attributed to it, with no "I" (`theAdsClaim`).
 *
 * - A duration ("four years", "4yrs", "three and a half years", "a decade", "a
 *   year of", "half a year") stands where the record states the same count of
 *   the same unit, and a compound ("10-year lagged") where the record writes it
 *   with the same word after it. A vague one ("several years", "the past few
 *   years") never does. Since round 4 one also stands where it is no longer
 *   than a cited block's dates, or, about study, than the degree's.
 * - "since <year>", "from <year> onwards" and "starting in <year>" stand where
 *   a range still under way began that year.
 * - A range of years stands where the record states the same two years, or the
 *   education lines do in a clause about study.
 * - A team claim stands where the record makes the same claim over the same count.
 * - A level word stands where the record holds it as a title; `levels: false`
 *   reads none (the greeting addresses the reader).
 *
 * What a recorded claim measured is not read: Minishift's eight months back
 * "eight months" said of anything, and a sentence can only be refused, never
 * understood. That is the reviewer's, against the cited blocks.
 */
export function letterClaims(
  text: string,
  record: LetterClaimRecord,
  named: { title?: string; employer?: string } = {},
  options: { levels?: boolean } = {},
): LetterClaims {
  const durations: string[] = [];
  const teams: string[] = [];
  const levels: string[] = [];
  const read = withoutTitleFrames(withoutPhrases(foldTypography(text), [named.employer]), named.title);
  for (const sentence of read.split(/(?<=[.!?])\s+|\n+/)) {
    for (const claim of letterDurationClaims(sentence)) {
      if (theAdsClaim(sentence, claim.at)) continue;
      const compound = / /.test(claim.key) && /-/.test(claim.key);
      // "inside your three-year window": a compound that "your" opens is the
      // employer's own thing, as written in two of the workstation's letters.
      // Only directly after "your": "Your team would gain four years" is his.
      if (compound && /\byour[ \t]+$/i.test(sentence.slice(0, claim.at))) continue;
      if (compound ? record.compounds.has(claim.key) : record.durations.has(claim.key)) continue;
      if (datedRangeLicenses(claim.key, sentence, record)) continue;
      const months = keyMonths(claim.key);
      if (months !== null && months > 0 && months <= record.studyMonths && STUDY_AFTER.test(sentence.slice(claim.end))) continue;
      durations.push(claim.shown);
    }
    for (const m of [...sentence.matchAll(LETTER_SINCE), ...sentence.matchAll(LETTER_START)]) {
      if (theAdsClaim(sentence, m.index ?? 0)) continue;
      if (!record.openStarts.has(m[1] ?? m[2] ?? "")) durations.push(m[0].trim());
    }
    for (const range of yearRanges(sentence)) {
      if (theAdsClaim(sentence, range.at, true)) continue;
      if (record.ranges.has(range.key)) continue;
      const clause = sentence.slice(0, range.at).split(/[,;:]/).pop() ?? "";
      if (record.studyRanges.has(range.key) && STUDY_CLAUSE.test(clause)) continue;
      durations.push(range.shown);
    }
    for (const claim of teamClaims(sentence)) {
      if (theAdsClaim(sentence, claim.at)) continue;
      if (!record.teams.has(claim.key)) teams.push(claim.shown);
    }
    if (options.levels === false) continue;
    for (const claim of levelClaims(sentence)) {
      if (theAdsClaim(sentence, claim.at)) continue;
      if (!record.levels.has(claim.word)) levels.push(claim.shown);
    }
  }
  return { durations: [...new Set(durations)], teams: [...new Set(teams)], levels: [...new Set(levels)] };
}

/** A bracketed slot: "[Employer]", "[the advertised title]", any "[ ... ]" on one line. */
const BRACKET_SLOT = /\[[^\]]{1,80}\]|\{[^}]{1,80}\}|<[^>]{1,80}>|［[^］]{1,80}］|｛[^｝]{1,80}｝|＜[^＞]{1,80}＞|【[^】]{1,80}】|〈[^〉]{1,80}〉|《[^》]{1,80}》/g;

/**
 * A slot in any other bracket pair Unicode has, an opening punctuation mark
 * (\p{Ps}) to a closing one (\p{Pe}): "⟨Employer⟩", "〔Employer〕", "「Employer」"
 * (round 4, R3-8). Never parentheses, which an employer reads as ordinary
 * prose ("(COMP3900)", "(2022–2025)"), nor the low quotation marks „ and ‚,
 * which Unicode also files as opening punctuation.
 */
const ANY_BRACKET_SLOT = /(?![(（﹙⁽₍„‚])\p{Ps}[^\p{Pe}]{1,80}?(?![)）﹚⁾₎])\p{Pe}/gu;

/**
 * The bracketed slots in a letter's text, less any `allowed` (a staged
 * exemplar's own three, which it carries by design and a letter never does).
 *
 * Final review B, finding 6 (22 October 2026): the writer is shown exemplars
 * with "[Employer]", "[the advertised title]" and "[a recent fact about the
 * employer, from its research notes]" in them, and the only placeholder check
 * read capitals ("[WORK_RIGHTS]"), so a letter carrying "[Employer]" passed the
 * door and the send. Any bracket is refused: an employer reads it as written.
 *
 * Round 2: in any bracket kind a slot is written with ([], {}, <>, and the
 * full-width and lenticular forms ［］ ｛｝ ＜＞ 【】 〈〉 《》), across a line
 * break too ("[the\nadvertised title]"), up to 80 characters inside. Round 4:
 * and in any other pair Unicode files as brackets (`ANY_BRACKET_SLOT`).
 */
export function placeholderSlots(text: string, allowed: readonly string[] = []): string[] {
  const found = [...text.matchAll(BRACKET_SLOT), ...text.matchAll(ANY_BRACKET_SLOT)].map((m) => m[0]);
  return [...new Set(found.filter((s) => !allowed.includes(s)))];
}

type LanguageSkill = "speaking" | "reading" | "writing";

const LANGUAGE_SKILLS: readonly LanguageSkill[] = ["speaking", "reading", "writing"];

/**
 * How high a level word sits. "Proficiency" alone names the scale rather than
 * a level, so "limited proficiency" ranks as limited. Fluent and native sit
 * above advanced: a record of advanced speaking does not make "fluent" true.
 */
function languageRank(words: string): number | null {
  if (/\b(?:fluent|fluency|native|bilingual)\b/i.test(words)) return 4;
  if (/\b(?:proficient|advanced|full working)\b/i.test(words)) return 3;
  if (/\bintermediate\b/i.test(words)) return 2;
  if (/\b(?:limited|basic|elementary|beginner|some|conversational)\b/i.test(words)) return 1;
  return null;
}

/** The skills a phrase names; none named means the phrase is about the language as a whole. */
function languageSkillsNamed(words: string): LanguageSkill[] {
  const named: LanguageSkill[] = [];
  if (/\b(?:speaking|spoken|speak|oral|verbal)\b/i.test(words)) named.push("speaking");
  if (/\b(?:reading|read|literacy)\b/i.test(words)) named.push("reading");
  if (/\b(?:writing|written|write|literacy)\b/i.test(words)) named.push("writing");
  return named;
}

/**
 * A recorded level, skill by skill. "Advanced speaking; basic reading and
 * writing" (Danny's Cantonese since 16 October 2026) is two levels; read as
 * one, its "basic" made "Cantonese (advanced speaking)" read as inflated.
 */
function recordedLanguageLevels(level: string): Map<LanguageSkill, number> {
  const levels = new Map<LanguageSkill, number>();
  for (const segment of level.split(/[;,]/)) {
    const rank = languageRank(segment);
    if (rank === null) continue;
    const skills = languageSkillsNamed(segment);
    for (const skill of skills.length > 0 ? skills : LANGUAGE_SKILLS) {
      levels.set(skill, Math.max(levels.get(skill) ?? 0, rank));
    }
  }
  return levels;
}

/**
 * A language written above the level the record gives it. The record says
 * Mandarin is limited; a Bank of China resume said "Mandarin (fluent)".
 *
 * A claim naming a skill ("advanced speaking", "fluent written Cantonese") is
 * held to that skill's recorded level; a claim naming none ("Cantonese
 * (fluent)", "at an advanced level") to the highest level the record gives.
 */
export function inflatedLanguages(text: string, sot: string): string[] {
  const found: string[] = [];
  for (const m of sot.matchAll(/^-\s*([A-Z][a-z]+) language proficiency:\s*\**\s*([^.*\n]+)/gm)) {
    const language = m[1] ?? "";
    const level = (m[2] ?? "").toLowerCase();
    if (!/\b(limited|basic|elementary|beginner|some|conversational)\b/.test(level)) continue;
    const recorded = recordedLanguageLevels(level);
    if (recorded.size === 0) continue;
    const highest = Math.max(...recorded.values());
    // The reversed form is "fluent in Mandarin" or "advanced written Mandarin":
    // "Cantonese (fluent), Mandarin" is Cantonese's level, not Mandarin's.
    const high = "fluent|fluency|native|bilingual|proficient|advanced|full working";
    const near = new RegExp(
      `\\b${language}\\b[^.,;\\n]{0,25}\\b(?:${high})\\b|\\b(?:${high})\\s+(?:(?:spoken|written|reading|writing|speaking)\\s+)?(?:in\\s+)?${language}\\b`,
      "gi",
    );
    for (const hit of text.matchAll(near)) {
      if (/\b(?:limited|basic|elementary|beginner|conversational)\b/i.test(hit[0])) continue;
      // The skill a forward claim names follows its level word: "(advanced speaking)".
      const after = /^[^.,;)\n]{0,30}/.exec(text.slice((hit.index ?? 0) + hit[0].length))?.[0] ?? "";
      const claim = `${hit[0]}${after}`;
      const rank = languageRank(claim.slice(claim.search(new RegExp(`\\b(?:${high})\\b`, "i")))) ?? 0;
      const skills = languageSkillsNamed(claim);
      const allowed = skills.length > 0 ? Math.min(...skills.map((s) => recorded.get(s) ?? highest)) : highest;
      if (rank > allowed) {
        found.push(`"${hit[0]}" (the record says ${language} is ${level.trim()})`);
        break;
      }
    }
  }
  return found;
}

/**
 * Two sentences stating the same gap. A letter that lists the missing systems in
 * its first paragraph and again in its last reads as padding, and a reader
 * notices the second one.
 */
export function repeatedGaps(text: string): string[] {
  const stop = new Set([
    "worked", "working", "experience", "experienced", "directly", "previously", "formal", "professional",
    "industry", "before", "roles", "position", "positions", "environment", "environments", "completed",
    "within", "their", "there", "which", "these", "those", "about", "would", "could", "should", "other",
    "including", "specific", "particular", "currently", "background", "capacity", "advertisement",
  ]);
  const negative = /\b(?:have not|haven't|do not|don't|never|nor|not yet|am not)\b/i;
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => negative.test(s));
  const tokens = sentences.map(
    (s) => new Set((s.toLowerCase().match(/[a-z][a-z-]{4,}/g) ?? []).filter((t) => !stop.has(t))),
  );
  for (let i = 0; i < sentences.length; i++) {
    for (let j = i + 1; j < sentences.length; j++) {
      const shared = [...(tokens[i] ?? [])].filter((t) => tokens[j]?.has(t));
      if (shared.length >= 2) return [shared.slice(0, 4).join(", ")];
    }
  }
  return [];
}

/**
 * Praise the record never states, and the filler clause that carries it.
 *
 * Checked on a bullet or sentence basis rather than per word, so "Microsoft
 * Excel (advanced)" is untouched and "Delivered exceptional service" is not.
 */
const PUFFERY =
  /\b(?:exceptional|outstanding|exemplary|impeccable|flawless|top[- ]notch|stellar|high[- ]quality|excellent|superior|invaluable)\b/i;

/** ", demonstrating strong teamwork and communication." A true sentence with a claim stapled on. */
// Any ", demonstrating ..." tail: ", demonstrating resilience and adaptability"
// named no skill and was still a claim the sentence before it never made.
const FILLER_TAIL =
  /,\s+(?:demonstrating|showcasing|highlighting|underscoring|exemplifying)\b[^.]*|,\s+showing\b[^.]*\b(?:ability|abilities|skills?|strong|commitment|capacity|capability|attention|focus|dedication|understanding|readiness|willingness|aptitude|application)\b/i;

/** A purpose given to a directory service: "Azure AD for identity and security". */
const DIRECTORY_PURPOSE =
  /\b(?:Azure AD|Entra ID)\b[^.\n]{0,25}?\bfor (?:identity|security|single sign-on|SSO|authentication|access management|user management)\b|\b(?:identity|SSO|single sign-on|authentication) (?:with|via|using|through) (?:Azure AD|Entra ID)\b|\b(?:authentication|identity|security|SSO|access)\b[^.\n]{0,40}?\b(?:with|via|using|through) (?:Azure AD|Entra ID)\b/i;

/**
 * "This experience shows my ability to...": the sentence that grades its own
 * evidence. The second form is the same claim with words between: "This work
 * was assessed as part of my coursework and demonstrates my ability to analyse".
 */
const SELF_GRADING =
  /\b(?:this|these|that|those|the) (?:experiences?|roles?|work|projects?)\s+(?:show|shows|showed|demonstrates?|demonstrated|highlights?|showcases?|proves?|reflects?)\s+(?:my|strong|that I)\b|\b(?:demonstrates?|demonstrated|showcases?|proves?|highlights?|shows?|showed)\s+my\s+(?:ability|abilities|capacity|capability|skills?|strengths?|commitment|attention)\b|\b(?:strengthened|sharpened|honed|developed|built|deepened|improved)\s+my\s+(?:attention|ability|abilities|capacity|skills?|understanding|knowledge)\b|\bcontributed to my (?:final )?(?:grade|mark|result)\b|\b(?:strengthened|sharpened|honed|developed|built|deepened|improved|enhanced)\s+my\s+(?:[a-z-]+\s+){1,3}(?:skills?|abilities|ability|capabilities)\b|\bthis (?:work|experience|role) built the\b|\bmaking me (?:well[- ]placed|well[- ]suited|a strong (?:fit|candidate)|an ideal (?:fit|candidate))\b|\bwell[- ](?:placed|suited|positioned) (?:for|to)\b|\b(?:this|the|that) (?:project|experience|role|work|position) (?:gave|has given|provided) me (?:direct |hands-on |valuable |practical |solid |strong )?(?:experience|exposure|skills?|a foundation|an understanding)\b/i;

/**
 * "This role required strong communication and people skills": a sentence
 * about the person's qualities, framed as a fact about the job. The record
 * holds what he did, never his traits, so it is the ", demonstrating strong
 * teamwork" tail again with the claim moved into its own sentence. In 293 of
 * 1,192 letters on 4 October 2026, among them "This experience required
 * accurate data entry, strong attention to detail" (Brighte), where no block
 * records data entry. A "required" naming work rather than a trait ("This work
 * required the use of R and Tableau") is left to the grounding checks.
 */
const TRAIT_REQUIRED =
  /\b(?:this|that|the role|the work|this work|this experience|this role|these roles|these responsibilities|this position)\s+(?:also\s+)?required\b[^.]{0,100}?\b(?:skills?|attention to detail|communication|patience|empathy|accura\w+|strong|ability|abilities|standards|organisation|organization|planning|problem[- ]solving|analytical|precision|resilience|adaptability|teamwork|collaboration|data entry|calm)\b/i;

/**
 * The pipeline's own citation ids, typed into a document an employer reads.
 * "[block:retail-sales]" and "(source: block:harbourlinetax-systems-developer)" went out
 * in five letters on 29 September 2026: the instructions ask for every claim to
 * cite its block, and a model put the citation in the prose.
 */
const CITATION_LEAK = /\bblock:[a-z0-9][a-z0-9-]*/i;

/**
 * American spellings a model reaches for, with the Australian form.
 *
 * A word is exempt when USER.md itself uses it, because a product or course
 * name spelt the American way ("Authorization header", "Bayesian optimization")
 * is quoted correctly, and a rule that fires on the Source of Truth is switched
 * off rather than obeyed.
 */
const AMERICAN_WORDS: Record<string, string> = {
  behavior: "behaviour",
  behaviors: "behaviours",
  behavioral: "behavioural",
  color: "colour",
  colors: "colours",
  favor: "favour",
  favorite: "favourite",
  honor: "honour",
  labor: "labour",
  center: "centre",
  centers: "centres",
  centered: "centred",
  modeling: "modelling",
  modeled: "modelled",
  labeled: "labelled",
  labeling: "labelling",
  traveled: "travelled",
  traveling: "travelling",
  canceled: "cancelled",
  catalog: "catalogue",
  enrollment: "enrolment",
  fulfillment: "fulfilment",
  defense: "defence",
  license: "licence",
  analog: "analogue",
};

/** Words ending in -ize that are not the American -ise. */
const NOT_AMERICAN = new Set([
  "size", "sized", "sizes", "sizing", "resize", "resized", "resizing", "prize", "prizes", "prized",
  "seize", "seized", "seizing", "capsize", "downsize", "downsized", "downsizing", "oversize",
  "oversized", "upsize", "bite-size", "bite-sized",
]);

export function americanSpellings(text: string, sot: string, quoted = ""): string[] {
  // Quoted: the ad's own title and company, which a document names as written.
  const inSot = (word: string): boolean => new RegExp(`\\b${word}\\b`, "i").test(`${sot}\n${quoted}`);
  const found = new Set<string>();
  for (const m of text.matchAll(/\b[A-Za-z]+(?:iz|yz)(?:e|es|ed|ing|ation|ations|er|ers)\b/g)) {
    const word = m[0];
    const lower = word.toLowerCase();
    if (NOT_AMERICAN.has(lower) || lower.length < 6 || inSot(word)) continue;
    found.add(word);
  }
  for (const m of text.matchAll(/\b[A-Za-z]+\b/g)) {
    const word = m[0];
    if (AMERICAN_WORDS[word.toLowerCase()] !== undefined && !inSot(word)) found.add(word);
  }
  return [...found];
}

/** The lines of a named section, up to the next capitalised heading. */
function sectionLines(lines: string[], heading: RegExp): string[] | null {
  const at = lines.findIndex((l) => heading.test(l.trim()));
  if (at === -1) return null;
  const out: string[] = [];
  for (let i = at + 1; i < lines.length && !/^[A-Z][A-Z &/]{3,}$/.test(lines[i]?.trim() ?? ""); i++) {
    out.push(lines[i] ?? "");
  }
  return out;
}

/**
 * A skill that reads as a named tool and is not in USER.md at all.
 *
 * Only named things are checked: an item with a capital after its first letter
 * ("PowerPoint"), a digit ("WCAG 2.1"), or a single capitalised word ("Bash").
 * "rapport building" is a description, and describing is what a resume does;
 * "PowerPoint" is a claim that he uses a product, and nothing records that.
 */
export function unrecordedSkills(resume: string, sot: string): string[] {
  const lines = resume.split(/\r?\n/);
  const skills = sectionLines(lines, /^skills\b/i);
  if (skills === null) return [];
  const haystack = sot.toLowerCase();
  const recorded = (term: string): boolean => {
    const lower = term.toLowerCase();
    if (lower.length < 2) return true;
    if (haystack.includes(lower)) return true;
    // "Onboarding" where the record says "onboarded".
    const stem = lower.replace(/(?:ing|ed|es|s)$/, "");
    return stem.length >= 4 && haystack.includes(stem);
  };
  const missing: string[] = [];
  for (const line of skills) {
    const body = line.includes(":") ? line.slice(line.indexOf(":") + 1) : line;
    // Brackets become separators: "multilingual (Mandarin, Cantonese)" is three
    // items, and "Python (advanced)" is Python plus a level.
    for (const raw of body.replace(/[()]/g, ",").split(/[,;]/)) {
      const item = raw
        .trim()
        .replace(/[.]$/, "")
        .replace(QUALIFIER_PREFIX, "")
        .replace(QUALIFIER_SUFFIX, "")
        // "deployment via Linux" names Linux; the lower-case words before it describe.
        .replace(/^(?:[a-z][a-z-]*\s+)+(?=[A-Z])/, "")
        .trim();
      if (item === "") continue;
      // "JavaScript/TypeScript", "English and Mandarin", "eDMs in Klaviyo": each
      // side is its own claim.
      const parts = item.split(/\/|\s+(?:and|&|in|for|with|via)\s+/);
      // "Verbal and written communication": a lower-case side makes the whole
      // item prose, and its capital is only the start of a phrase.
      const prose = parts.some((p) => /^[a-z]/.test(p.trim()));
      for (const raw2 of parts) {
        const part = raw2.trim().replace(QUALIFIER_PREFIX, "").replace(QUALIFIER_SUFFIX, "").trim();
        if (part === "" || ALWAYS_RECORDED.has(part.toLowerCase())) continue;
        const tokens = part.split(/\s+/);
        // A sentence-case first word ("Confident communication") is where the
        // phrase starts, not a name. Internal capitals ("YouTube") always count.
        const capitalised = tokens.filter(
          (t, i) => /[A-Z]/.test(t.slice(1)) || /\d/.test(t) || (/^[A-Z]/.test(t) && i > 0 && !prose),
        );
        const single = tokens.length === 1 && /^[A-Z][A-Za-z+#.]*$/.test(part) && !prose;
        const named = /[A-Z]/.test(part.slice(1)) || /\d/.test(part) || single || capitalised.length >= 1;
        if (!named) continue;
        if (recorded(part) || recorded(part.replace(/\d+$/, "").trim())) continue;
        // A description around a name ("YouTube content", "TikTok formats") claims
        // the name; a name of several words ("Microsoft Office", "Power Apps")
        // is one product and has to be recorded as one.
        const descriptive = tokens.length > 1 && tokens.some((t) => /^[a-z]/.test(t));
        if (descriptive) {
          for (const t of capitalised) {
            if (!ALWAYS_RECORDED.has(t.toLowerCase()) && !recorded(t)) missing.push(t);
          }
        } else {
          missing.push(part);
        }
      }
    }
  }
  return [...new Set(missing)];
}

/** Level and framing words around a skill: "Advanced Excel" claims Excel. */
const QUALIFIER_PREFIX = /^(?:advanced|intermediate|basic|strong|proficient(?: in)?|fluent(?: in)?|written and oral|familiarity with)\s+/i;
const QUALIFIER_SUFFIX = /\s+(?:familiarity|systems?|tools?|platforms?|suite|workflows?|design|administration|deployment|frameworks?|advanced|intermediate|basic|content|formats?|copy)$/i;

/**
 * Terms that need no record. English: Danny stated on 29 September 2026 that he
 * is a native speaker, and a SKILLS line saying so is not a claim about a tool.
 */
const ALWAYS_RECORDED = new Set(["english"]);

/**
 * Words that name a kind of work, which a bullet may only use about a job whose
 * own block uses them.
 *
 * A rewritten Risk Analyst resume said Harbourline Tax's platform was "supporting
 * business reporting and compliance activities" and "risk and compliance
 * reporting", while the letter sent with it said, correctly, that he had never
 * worked in risk or compliance. Mirroring the ad's vocabulary is allowed where
 * the block's words mean the same thing (guardrail 7); naming a function the job
 * never had is the fabrication guardrail 7 forbids.
 */
const DOMAIN_CLAIMS = [
  "compliance", "governance", "regulatory", "risk management", "risk and compliance", "audit",
  "anti-money laundering", "aml", "kyc", "fraud", "underwriting", "claims handling", "claims processing",
  "payroll", "bookkeeping", "accounts payable", "accounts receivable", "reconciliation",
  "technical support", "it support", "systems support", "help desk", "helpdesk", "service desk",
  "merchandising", "planogram", "investor services", "financial planning", "wealth management",
  "policy administration", "stakeholder management", "project management",
  // A Fraud and Scams Officer resume said Harbourline Tax's integrations enabled
  // "investigation and monitoring of suspicious activity", and Hearth's retail
  // floor became "supporting customers in challenging situations".
  "suspicious", "investigation", "investigating", "scams", "collections", "hardship", "vulnerable",
  "stressful", "challenging situations", "difficult situations", "de-escalation",
  // A Business Support Officer resume: Harbourline Tax's integrations were "supporting
  // incident monitoring", and its platform "digital transformation".
  "incident", "incidents", "digital transformation",
];

/** EXPERIENCE entries: the heading line and the bullets under it. */
function experienceEntries(lines: string[]): Array<{ heading: string; bullets: string[] }> {
  const section = sectionLines(lines, /^(?:professional |work |relevant )?experience\b|^employment\b/i) ?? [];
  const entries: Array<{ heading: string; bullets: string[] }> = [];
  for (const line of section) {
    if (line.trim() === "") continue;
    if (/^\s*[-•*]\s+/.test(line)) entries[entries.length - 1]?.bullets.push(line.trim());
    else entries.push({ heading: line.trim(), bullets: [] });
  }
  return entries;
}

/** Bullets that name a kind of work their own job's block never mentions. */
export function stretchedClaims(resume: string, blocks: IndexedBlock[]): string[] {
  const found: string[] = [];
  for (const entry of experienceEntries(resume.split(/\r?\n/))) {
    const heading = entry.heading.toLowerCase();
    const block = blocks.find((b) => {
      const org = organisationOf(b.role).toLowerCase();
      return org.length >= 3 && heading.includes(org);
    });
    if (block === undefined) continue;
    const record = `${block.role}\n${block.text}`.toLowerCase();
    for (const bullet of entry.bullets) {
      const lower = bullet.toLowerCase();
      for (const term of DOMAIN_CLAIMS) {
        if (new RegExp(`\\b${term}\\b`).test(lower) && !record.includes(term)) {
          found.push(`"${term}" at ${organisationOf(block.role)}, which that job's record never mentions`);
        }
      }
    }
  }
  return [...new Set(found)];
}

/** Words that carry no claim: connectives, and verbs any bullet may use. */
const GROUNDING_STOPWORDS = new Set(
  (
    "with from into onto that this these those their them they across using used within through while where " +
    "which also over under after before about between other more most than such each every both into upon " +
    "including include included includes ensure ensured ensuring support supported supporting supports " +
    "build built building builds create created creating delivered deliver delivering maintain maintained " +
    "maintaining improve improved improving enable enabled enabling help helped helping work worked working " +
    "team teams role roles daily weekly multiple various several systems system company company's tools tool " +
    "process processes processing manage managed managing provide provided providing based level high " +
    "efficiency efficient effectively accurate accuracy quality operations operational business " +
    "developed develop developing achieved achieving conducted applied analysed analyzed evaluated produced reported score"
  ).split(" "),
);

function stemsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9+#.-]*[a-z0-9+#]|[a-z]/g) ?? []) {
    if (w.length >= 4) out.add(w.slice(0, 5));
  }
  return out;
}

/**
 * Share of a bullet's content words found in its job's own record, with the
 * words that were not. Words the record never uses are what an ad's vocabulary
 * looks like when it is written over the top of a job that did something else.
 */
export function bulletGrounding(bullet: string, record: string): { share: number; missing: string[] } {
  const recordStems = stemsOf(record);
  const words = (bullet.replace(/^\s*[-•*]\s+/, "").toLowerCase().match(/[a-z][a-z'+#-]*[a-z+#]/g) ?? []).filter(
    (w) => w.length >= 4 && !GROUNDING_STOPWORDS.has(w),
  );
  if (words.length === 0) return { share: 1, missing: [] };
  const missing = words.filter((w) => !recordStems.has(w.slice(0, 5)));
  return { share: 1 - missing.length / words.length, missing };
}

/** Least share of a summary sentence's content words the record must use. */
const MIN_SUMMARY_GROUNDING = 0.6;

/**
 * Numbers written as words, with the value each stands for. Guardrail 5 reads
 * digits, so "twelve engineers" and "four years" passed it by not being digits.
 */
const UNIT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  hundred: 100, thousand: 1000, million: 1000000, dozen: 12,
};
const TENS_WORDS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** "twenty-five", "twelve", "dozens": a tens word with an optional unit, or one word, with an optional plural. */
const NUMBER_PHRASE = new RegExp(
  `\\b(?:(?:${Object.keys(TENS_WORDS).join("|")})(?:[-\\s](?:one|two|three|four|five|six|seven|eight|nine))?|${Object.keys(UNIT_WORDS).join("|")})s?\\b`,
  "g",
);

/**
 * A figure a sentence states: the value it stands for, the unit it counts when
 * the words after it say one (`year`, `person`, `%`, `$`), and the words it
 * stood in.
 */
interface Figure {
  value: string;
  unit: string | null;
  shown: string;
  /**
   * A figure of years stated as a length of time: "6 years", "6yrs", "one year",
   * "a year and a half", "half a year". Never a compound adjective ("3-, 5- and
   * 10-year lagged temperature", "an 8-year placement", "a year-long career")
   * and never a singular count above one ("an 8 year placement"), which describe
   * a thing and say nothing about how long anybody worked. False for any other
   * unit.
   */
  duration: boolean;
}

/** A value as a comparable string: no thousands commas, no sign, no percent. "57,430" and "57430" are one figure. */
function figureValue(raw: string): string {
  const plain = raw.replace(/[$,%]/g, "");
  return plain.includes(".") ? plain.replace(/0+$/, "").replace(/\.$/, "") : plain;
}

/**
 * A figure that is its own token. "EC2", "S3", "n8n", "COMP3900", "1A" and
 * "v2.1" each hold a digit that is no figure at all, and used to back "two",
 * "three" and "eight" years of experience (the digits of an identifier are
 * what a stand-alone figure is not). Decimals, percentages and amounts of
 * money are figures, and so is a year.
 */
const STAND_ALONE_FIGURE = /(?<![A-Za-z0-9.,])\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![A-Za-z0-9])(%?)/g;

/**
 * A figure with its unit glued on: "4yrs", "5yr", "3mo", "10x", "500k". The
 * stand-alone pattern refuses a figure followed by a letter, which is right for
 * "EC2" and wrong for "4yrs of professional experience".
 */
const GLUED_FIGURE =
  /(?<![A-Za-z0-9.,])(\$?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(yrs?|years?|mos?|months?|wks?|weeks?|days?|hrs?|hours?|k|x)(?![A-Za-z0-9])/gi;

const UNIT_ALIASES: Record<string, string> = {
  people: "person", persons: "person", yrs: "year", yr: "year", mos: "month", mo: "month", wks: "week", wk: "week",
  hrs: "hour", hr: "hour", percent: "%",
};

/**
 * Units a figure is bound to. "eight months", "eight Jest test suites" and
 * "eight engineers" state no "eight years", and the claim of years of
 * experience is the one this check exists to refuse, so a summary figure
 * followed by one of these must find the same figure with the same unit in the
 * evidence. Singular and plural are one unit; so are digits and words. Any
 * other word after a figure ("eight Jest suites", "25 accounts") is
 * unconstrained: a paraphrase of the noun is not a different claim, and the
 * words check already judges the noun.
 */
const BOUND_UNITS = new Set([
  "year", "month", "week", "day", "hour", "decade", "%", "$", "x",
  "person", "engineer", "developer", "member", "team", "client", "customer", "user", "student", "staff", "employee",
  "analyst", "colleague", "volunteer",
]);

/** A unit word as one comparable form: "years", "yrs" and "year" are "year"; "people" is "person". */
function canonUnit(word: string): string {
  const w = word.toLowerCase();
  const alias = UNIT_ALIASES[w];
  if (alias !== undefined) return alias;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);
  return w;
}

/** Units that count years. A figure counting one says how long the person has done something. */
const YEAR_UNITS = new Set(["year", "decade"]);

/**
 * Words that stand between a figure and what it counts without changing what is
 * counted: "8+ years", "eight-plus years", "8 plus years", "eight or more years",
 * "five-odd years", "eight long years", "eight and a half years". They used to
 * be read as the unit, so "eight-plus years building X" counted "plus" and was
 * backed by any "eight" in the evidence (Task 11 round 3, 35% of live citation
 * sets). The list is not what refuses a qualifier it lacks ("eight glorious
 * years"): that leaves "years" with no figure, which the years claim refuses.
 */
const COUNT_QUALIFIER =
  /^(?:\+|[ \t]*-[ \t]*(?:plus|odd)\b|[ \t]+(?:plus|odd|long|full|whole|solid)\b|[ \t]+or[ \t]+(?:more|so)\b|[ \t]+and[ \t]+a[ \t]+half\b)/i;

/** What a figure counts, as read off the words after it. */
interface UnitReading {
  unit: string;
  end: number;
  /** The unit is hyphened onto the figure ("10-year", "five-person"): a compound adjective. */
  compound: boolean;
  /** The unit word was plural or an abbreviated plural ("years", "yrs"). */
  plural: boolean;
}

/**
 * The word a figure counts and where it ends: past any qualifiers, then a
 * hyphen or a space on the same line (nothing after a "+"), then letters. A
 * figure with nothing countable after its qualifiers is read as before, so
 * "8 plus" counts "plus".
 */
function unitAfter(text: string, end: number): UnitReading | null {
  return readUnit(text, end, true) ?? readUnit(text, end, false);
}

function readUnit(text: string, end: number, pastQualifiers: boolean): UnitReading | null {
  let at = end;
  if (pastQualifiers) {
    for (let i = 0; i < 3; i += 1) {
      const q = COUNT_QUALIFIER.exec(text.slice(at));
      if (q === null) break;
      at += q[0].length;
    }
  } else if (text[at] === "+") {
    at += 1;
  }
  const m = /^(-|[ \t]*)([A-Za-z]+)/.exec(text.slice(at));
  if (m === null) return null;
  const separator = m[1] ?? "";
  // Letters straight after a figure are part of a name ("EC2" never gets here); after a "+" they are its unit.
  if (separator === "" && text[at - 1] !== "+") return null;
  const word = m[2] ?? "";
  const unit = canonUnit(word);
  return { unit, end: at + m[0].length, compound: separator === "-", plural: /s$/i.test(word) && unit !== word.toLowerCase() };
}

/**
 * A year stated with no numeral: "a year", "a full year", "a year and a half",
 * "half a year", "a year-long career". Each counts years as "1 year", "1.5
 * years" or "0.5 years" would, and is held to the same rule (Task 11 round 5:
 * "a year building X" and "a year-long career" passed for 3,000 of 3,000 live
 * citation sets). A rate is not a length of time and a school year is not a
 * duration, so "$5,000 a year", "twice a year", "year-on-year", "a year-end
 * report" and "a Year 12 student" are none.
 */
const YEAR_PHRASE =
  /(?<!(?:[\d%][ \t]*|\b(?:once|twice|thrice|times|per)[ \t]+))\b(?:(?:a|one)[ \t]+year(?:[ \t]+and[ \t]+a[ \t]+half|-and-a-half)|half[ \t]+a[ \t]+year|(?:a[ \t]+)?year-long|an?[ \t]+(?:full[ \t]+|whole[ \t]+|entire[ \t]+)?year)\b(?!-(?:on|over|to|end)\b|[ \t]*\d)/gi;

/**
 * Every figure a text states, in digits or in words, each with the unit it
 * counts. As evidence, a one- or two-digit whole number straight after a
 * capitalised name and before the end of a line or list item ("Microeconomics 1
 * and Macroeconomics 1", "Python 3", "Next.js 15", "React 18" on a line each) is
 * a course or a version and not a figure. In a summary every stand-alone figure
 * counts: "Engineer 4 years" is a claim whoever capitalised the noun.
 */
function figuresIn(text: string, asEvidence: boolean): Figure[] {
  const found: Figure[] = [];
  for (const m of text.matchAll(STAND_ALONE_FIGURE)) {
    const [whole, integer = "", fraction = "", percent = ""] = m;
    const start = m.index ?? 0;
    if (asEvidence && fraction === "" && percent === "" && !whole.startsWith("$") && integer.length <= 2) {
      const before = text.slice(0, start);
      const after = text.slice(start + whole.length);
      if (/\b[A-Z][A-Za-z]*(?:\.[A-Za-z]+)*[ \t]+$/.test(before) && /^[ \t]*(?:\r?\n|$|[,.;:)(&]|and\b|or\b)/.test(after)) continue;
    }
    const value = figureValue(integer + fraction);
    if (percent === "%") {
      found.push({ value, unit: "%", shown: whole, duration: false });
    } else if (whole.startsWith("$")) {
      found.push({ value, unit: "$", shown: whole, duration: false });
    } else {
      found.push(counted(text, start, start + whole.length, value));
    }
  }
  for (const m of text.matchAll(GLUED_FIGURE)) {
    const [whole, dollar = "", integer = "", fraction = "", suffix = ""] = m;
    const lower = suffix.toLowerCase();
    if (lower === "k") {
      const value = figureValue(String(Number(`${integer.replace(/,/g, "")}${fraction}`) * 1000));
      found.push({ value, unit: dollar === "$" ? "$" : null, shown: whole, duration: false });
    } else {
      const unit = dollar === "$" ? "$" : canonUnit(lower);
      const value = figureValue(integer + fraction);
      found.push({ value, unit, shown: whole, duration: YEAR_UNITS.has(unit) && ((/s$/.test(lower) && unit !== lower) || value === "1") });
    }
  }
  for (const m of text.matchAll(YEAR_PHRASE)) {
    const phrase = m[0].toLowerCase();
    const value = phrase.startsWith("half") ? "0.5" : phrase.includes("half") ? "1.5" : "1";
    found.push({ value, unit: "year", shown: m[0], duration: !phrase.includes("year-long") });
  }
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(NUMBER_PHRASE)) {
    const phrase = m[0].replace(/s$/, "");
    const parts = phrase.split(/[-\s]/);
    const value = parts.reduce((sum, p) => sum + (TENS_WORDS[p] ?? UNIT_WORDS[p] ?? 0), 0);
    if (value === 0) continue;
    const start = m.index ?? 0;
    // "one" counts only something: "one of the", "no one", "everyone" are not figures.
    if (phrase === "one") {
      const before = lower.slice(0, start).match(/[a-z]+\s+$/)?.[0].trim() ?? "";
      if (/^\s*of\b/.test(lower.slice(start + m[0].length)) || ["no", "any", "every", "some"].includes(before)) continue;
    }
    found.push(counted(text, start, start + m[0].length, String(value)));
  }
  return found;
}

/** A figure from `start` to `end` of `text`, with whatever the words after it count. */
function counted(text: string, start: number, end: number, value: string): Figure {
  const next = unitAfter(text, end);
  if (next === null) return { value, unit: null, shown: text.slice(start, end), duration: false };
  const duration = YEAR_UNITS.has(next.unit) && !next.compound && (next.plural || value === "1");
  return { value, unit: next.unit, shown: text.slice(start, next.end), duration };
}

/**
 * Whether the evidence states this figure. A value in the evidence is enough for
 * a figure with no unit or an unconstrained one; a figure counting a bound unit
 * (years, months, people, engineers, a percentage, an amount of money) needs the
 * same value counting the same unit.
 */
function figureBacked(figure: Figure, evidence: readonly Figure[]): boolean {
  const same = evidence.filter((e) => e.value === figure.value);
  if (same.length === 0) return false;
  if (figure.unit === null || !BOUND_UNITS.has(figure.unit)) return true;
  return same.some((e) => e.unit === figure.unit);
}

/** A figure counting years or decades: in a summary, a claim about how long the person has done something. */
function countsYears(figure: Figure): boolean {
  return figure.unit !== null && YEAR_UNITS.has(figure.unit);
}

/**
 * Whether a summary's figure of years is one the record states (Task 11 rounds 4
 * and 5): only the same figure, stated as a duration, in a recorded resume
 * summary or a paid role the resume cites (`durations`). Nothing else backs it,
 * a compound quoted word for word included: the live econometrics block's
 * "10-year lagged temperature" backed "ten years of professional experience" for
 * 88 of 3,000 citation sets, and a quoting exception kept for it still backed
 * "10-year lagged professional experience" for the same 88.
 */
function yearsBacked(figure: Figure, durations: readonly Figure[]): boolean {
  return durations.some((e) => e.value === figure.value && e.unit === figure.unit);
}

/**
 * A sentence that claims years of experience: it names years (or a decade) and
 * either says "experience" or leaves the number vague ("several years in
 * software", "a decade"). It needs a figure counting years that the record
 * states; a vague quantity states none and is refused whatever else it says.
 */
function claimsYearsOfExperience(sentence: string): boolean {
  return (
    /\b(?:years?|yrs?|decades?)\b/i.test(sentence) &&
    /\bexperience\b|\b(?:several|many|multiple|numerous|countless|various|few|couple|decades?)\b/i.test(sentence)
  );
}

/**
 * Whether a sentence still claims years once every figure of years it states
 * has been taken out: "years", "yrs" or "decades" with no figure in front ("with
 * years building", "for years", "eight glorious years"), or round 3's claim of
 * years of experience in the singular ("a year of experience", "a decade").
 * "Year 6" and "Years 7 to 12" are school years, not a duration.
 */
function claimsYearsWithoutFigure(sentence: string, yearFigures: readonly Figure[]): boolean {
  const rest = yearFigures.reduce((s, f) => s.replace(f.shown, " "), sentence);
  return /\b(?:years|yrs|decades)\b(?![ \t]+\d)/i.test(rest) || claimsYearsOfExperience(rest);
}

/**
 * Words that claim a level of responsibility. A short word ("led") or a stopword
 * ("team") is invisible to the grounding measure, and these are exactly the
 * words that turn a graduate into a lead. A summary may use one only where the
 * evidence it rests on uses the same word.
 */
const LEVEL_WORDS = new Set([
  "led", "lead", "leads", "leading", "leader", "managed", "manage", "manages", "managing", "manager",
  "supervised", "supervising", "supervisor", "mentored", "mentoring", "headed", "directed", "senior", "principal",
]);

/** What a fresh summary is held to (summaryEvidence). */
export interface SummaryEvidence {
  /** Everything a clause, a word or a figure may rest on. */
  record: string;
  /**
   * The only text that may state a figure of years: the recorded resume
   * summaries and the paid roles the resume cites. Never a project, a course,
   * an unpaid role or another Operator Profile line.
   */
  years: string;
}

/**
 * The evidence a fresh resume's summary may rest on: the blocks the resume
 * cites (their role, verified sentences, stack and tags), the recorded
 * summaries, the education lines, and the availability and work rights the
 * Operator Profile records. Not the whole of USER.md: its cautions, its other
 * blocks and its notes to the writer would ground a word the resume never had
 * a source for, including the very claims they forbid.
 *
 * A figure of years is held to less: the recorded summaries and the cited
 * blocks that are paid roles (section `experience`, the test guardrail 8's
 * `checkExperienceEntries` applies). Years in a summary are a claim about the
 * person's working life, and USER.md says in so many words that four years of
 * practice must never become a claim of four years of employment.
 */
export function summaryEvidence(ctx: Pick<DocumentContext, "sot" | "blocks">, cited: readonly string[]): SummaryEvidence {
  const ids = new Set(cited);
  const facts = letterFacts(ctx.sot, null);
  const blocks = ctx.blocks.filter((b) => ids.has(b.id) && b.available);
  const textOf = (b: IndexedBlock): string => [b.role, ...b.metrics, ...b.stack, ...b.tags].join("\n");
  const summaries = recordedSummaries(ctx.sot);
  return {
    record: [...blocks.map(textOf), ...summaries, ...readEducation(ctx.sot), facts.availability ?? "", facts.workRights ?? ""].join("\n"),
    years: [...blocks.filter((b) => b.section === "experience").map(textOf), ...summaries].join("\n"),
  };
}

/**
 * A heading that introduces a summary of the person, however it is spelled:
 * SUMMARY, PROFESSIONAL SUMMARY, PROFILE, CAREER PROFILE, SUMMARY OF
 * QUALIFICATIONS, Professional Profile. A short line, no closing punctuation,
 * in capitals or with a capital first word and only words after it.
 */
/**
 * Round 2: any of these words makes a heading a summary's, and a heading may
 * carry punctuation ("SUMMARY:", "Summary.", "PROFILE — SOFTWARE").
 */
const SUMMARY_WORDS = /\b(?:summary|profile|about me|overview|objective|personal statement)\b/i;

function summaryHeading(line: string): boolean {
  const t = line.trim();
  if (t.length < 3 || t.length > 48 || !SUMMARY_WORDS.test(t)) return false;
  const words = t.replace(/[:.!?—–-]+/g, " ").trim().split(/\s+/);
  if (words.length > 6 || /[.!?]\s+\S/.test(t)) return false;
  // In capitals, or a capital first word and words after it: a heading, not a sentence.
  return t === t.toUpperCase() || words.every((w, i) => /^[A-Za-z&/]+$/.test(w) && (i > 0 || /^[A-Z]/.test(w)));
}

/**
 * The lines under every summary heading (`summaryHeading`), each section up to
 * the next capitalised heading or the next summary heading.
 *
 * Final review B, finding 4 (22 October 2026): the check read the first heading
 * spelled "PROFESSIONAL SUMMARY" or "CAREER SUMMARY" and nothing else, so
 * "Software engineer with four years of commercial experience leading platform
 * teams." passed under PROFILE or SUMMARY OF QUALIFICATIONS, and a second
 * summary section under any heading was never read. The writer is told the
 * heading; nothing made it use it.
 */
function summarySections(lines: string[]): string[][] {
  const sections: string[][] = [];
  // Round 2: prose between the contact line and the first heading is a summary
  // with its heading left off, and is held to the same rule.
  const unheaded: string[] = [];
  for (let i = 3; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (/^[A-Z][A-Z &/]{3,}$/.test(line) || summaryHeading(line)) break;
    unheaded.push(lines[i] ?? "");
  }
  if (unheaded.some((l) => l.trim() !== "")) sections.push(unheaded);
  lines.forEach((line, at) => {
    // Lines 1-3 are the name, the headline and the contact line: a headline
    // naming a "Profile" role is not a summary heading.
    if (at < 3 || !summaryHeading(line)) return;
    const out: string[] = [];
    for (let i = at + 1; i < lines.length; i++) {
      const next = (lines[i] ?? "").trim();
      if (/^[A-Z][A-Z &/]{3,}$/.test(next) || summaryHeading(next)) break;
      out.push(lines[i] ?? "");
    }
    sections.push(out);
  });
  return sections;
}

/**
 * Sentences of a summary (any `summaryHeading`) that say things the evidence does not.
 *
 * A summary written for one role (not copied from the recorded one) is new prose
 * about a person, so every clause has to rest on something: a block, the
 * education lines or a recorded summary. `evidence.record` is that evidence
 * (summaryEvidence), and nothing else in USER.md. A sentence is refused when:
 *
 *   - fewer than 0.6 of its content words are in the record and three or more
 *     are missing (the measure of an EXPERIENCE bullet, bulletGrounding, with a
 *     stricter floor);
 *   - it states a figure, in digits ("4 years", "4yrs") or in words ("four
 *     years", "twelve engineers"), that the record does not state as a
 *     stand-alone figure in either form. A digit inside "EC2", "S3", "n8n" or
 *     "COMP3900", or the numeral of a course or a version ("Microeconomics 1",
 *     "Python 3"), states nothing, so it backs nothing: the guardrail 5 door
 *     compares digits with the whole of USER.md, which holds a "4" somewhere,
 *     and USER.md forbids the claim of four years of commercial experience in
 *     so many words. A figure counting years, months, weeks, days, people, a
 *     team, a percentage or an amount of money must find the same figure
 *     counting the same unit: "eight months" is not "eight years";
 *   - it states a figure of years ("ten years", "eight-plus years", "8 plus
 *     years", "eight or more years", "over five years", "4-year", "a year",
 *     "a year and a half", "half a year", "a year-long career"), whatever stands
 *     between the figure and "years" and whatever follows, that no recorded
 *     summary and no cited paid role states as a duration (`evidence.years`). A
 *     project, a course or an unpaid role states no years of anybody's working
 *     life, and a compound such as "10-year lagged" states no duration at all,
 *     even quoted word for word (Task 11 rounds 4 and 5);
 *   - it claims years with no figure ("several years of experience", "a
 *     decade", "with years building", "for years"): a vague quantity states
 *     nothing and the claim it makes is exactly the one that must not be made;
 *   - it uses a level word ("led", "managed", "senior") the record never uses.
 *
 * Words, not meanings. It cannot tell that a sentence built from true words
 * makes a false claim, which is why it is one of several checks and why a
 * summary may not be composed from nothing (the writer is told to omit the
 * section when no summary is recorded). A resume with no PROFESSIONAL SUMMARY
 * has nothing to refuse.
 */
export function summaryProblems(resume: string, evidence: SummaryEvidence): string[] {
  const text = summarySections(resume.split(/\r?\n/))
    .map((lines) => lines.join(" "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return [];
  const { record } = evidence;
  const recordWords = new Set(record.toLowerCase().match(/[a-z]+/g) ?? []);
  const recordFigures = figuresIn(record, true);
  const durations = figuresIn(evidence.years, true).filter((f) => f.duration);
  const problems: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const reasons: string[] = [];
    const { share, missing } = bulletGrounding(sentence, record);
    if (share < MIN_SUMMARY_GROUNDING && missing.length >= 3) reasons.push(`unsupported words: ${missing.slice(0, 5).join(", ")}`);
    const stated = figuresIn(sentence, false);
    const yearFigures = stated.filter(countsYears);
    const unbacked = stated.filter((f) => (countsYears(f) ? !yearsBacked(f, durations) : !figureBacked(f, recordFigures)));
    const figures = [...new Set(unbacked.map((f) => f.shown))];
    if (figures.length > 0) {
      const where = unbacked.some(countsYears) ? ' (years are stated only by a recorded summary or a paid role, as "N years")' : "";
      reasons.push(`a figure the record does not state: ${figures.join(", ")}${where}`);
    }
    if (claimsYearsWithoutFigure(sentence, yearFigures)) {
      reasons.push("a claim of years of experience with no figure of years the record states");
    }
    const levels = [...new Set((sentence.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => LEVEL_WORDS.has(w) && !recordWords.has(w)))];
    if (levels.length > 0) reasons.push(`a level the record never claims: ${levels.join(", ")}`);
    if (reasons.length > 0) {
      problems.push(
        `has a summary sentence the record does not support: "${sentence.slice(0, 80)}" (${reasons.join("; ")}). ` +
          "Every clause of a summary rests on a block this resume cites, the education lines or the recorded summary.",
      );
    }
  }
  return problems;
}

const NOTE_LINE =
  /\b(?:Danny|supplied by|confirmed|recorded|USER\.md|profile|evidence|caution|never let|do not|placeholder|interview|asked)\b|^\s*>/i;

/** A block's text without its provenance and editorial lines. */
function withoutNotes(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !NOTE_LINE.test(line))
    .join("\n");
}

/** Every EXPERIENCE bullet with its grounding against all blocks of its organisation. */
export function experienceGrounding(
  resume: string,
  blocks: IndexedBlock[],
): Array<{ organisation: string; bullet: string; share: number; missing: string[] }> {
  const out: Array<{ organisation: string; bullet: string; share: number; missing: string[] }> = [];
  for (const entry of experienceEntries(resume.split(/\r?\n/))) {
    const heading = entry.heading.toLowerCase();
    const own = blocks.filter((b) => {
      const org = organisationOf(b.role).toLowerCase();
      return org.length >= 3 && heading.includes(org);
    });
    // A job with no recorded text cannot ground or refuse anything.
    if (own.length === 0 || own.every((b) => (b.text ?? "").trim() === "")) continue;
    // Provenance notes are not evidence: "the profile is simply not updated
    // yet" lent "updated" to a bullet about updating customer records.
    const record = own
      .map((b) => `${b.role}\n${withoutNotes(b.text ?? "")}\n${(b.stack ?? []).join(" ")}\n${(b.tags ?? []).join(" ")}`)
      .join("\n");
    const organisation = organisationOf(own[0]?.role ?? "");
    for (const bullet of entry.bullets) out.push({ organisation, bullet, ...bulletGrounding(bullet, record) });
  }
  // PROJECTS, matched by the course code a study block must name. "Developed a
  // comprehensive software solution addressing real-world problems through
  // collaborative teamwork" went out under COMP3900 on 1 October 2026; the
  // capstone's block records a roster system for the ICC, and none of that.
  const projects = sectionLines(resume.split(/\r?\n/), /^projects?\b/i) ?? [];
  let current: { organisation: string; record: string } | null = null;
  for (const line of projects) {
    if (line.trim() === "") continue;
    if (!/^\s*[-•*]\s+/.test(line)) {
      const code = /\b[A-Z]{4}\d{4}\b/.exec(line)?.[0];
      const own =
        code === undefined
          ? []
          : blocks.filter((b) => (b.role.includes(code) || withoutNotes(b.text ?? "").includes(code)) && (b.text ?? "").trim() !== "");
      current =
        own.length === 0
          ? null
          : {
              organisation: code ?? "",
              record: own.map((b) => `${b.role}\n${withoutNotes(b.text ?? "")}\n${(b.stack ?? []).join(" ")}\n${(b.tags ?? []).join(" ")}`).join("\n"),
            };
      continue;
    }
    if (current !== null) out.push({ organisation: current.organisation, bullet: line.trim(), ...bulletGrounding(line, current.record) });
  }
  return out;
}

/**
 * Things the record answers Yes to, for catching a letter that denies them.
 *
 * "The advertisement asks for ... a valid driver's licence, which I have not
 * done" went out on a letter for somebody who holds one: the gap analysis is
 * built from the blocks, and the licence lives in the Operator Profile.
 */
function recordedYes(sot: string): string[] {
  const terms: string[] = [];
  for (const m of sot.matchAll(/^-\s*Domain exposure\s*[—–-]\s*(.+?):\s*\*\*Yes/gim)) {
    const term = (m[1] ?? "").trim().toLowerCase();
    if (term !== "") terms.push(term);
  }
  if (/^-\s*Driver'?s licence:\s*\**\s*yes/im.test(sot)) terms.push("driver's licence", "drivers licence", "driver licence");
  if (/^-\s*Car access:\s*\**\s*(?:yes|owns)/im.test(sot)) terms.push("own car", "own vehicle", "access to a car");
  // A Bank of China letter: "The advertisement asks for ... Australian or New
  // Zealand citizenship or permanent residency. I do not have evidence of these."
  if (/^-\s*Work rights:[^\n]*\bcitizen/im.test(sot)) {
    terms.push("citizenship", "citizen", "permanent residency", "permanent resident", "work rights", "right to work");
  }
  return terms;
}

const NEGATION = /\b(?:not|never|no|nor|lack|lacking|without|don't|do not|haven't|have not|hasn't)\b/i;

/** Sentences that deny something the record says he has. */
export function deniedStrengths(text: string, sot: string): string[] {
  const yes = recordedYes(sot);
  const found: string[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  sentences.forEach((sentence, i) => {
    if (!NEGATION.test(sentence)) return;
    // "I do not have evidence of these": the thing denied is in the sentence before.
    const pointsBack = /\b(?:these|this|them|those)\b/i.test(sentence) && sentence.split(/\s+/).length <= 14;
    const scope = pointsBack ? `${sentences[i - 1] ?? ""} ${sentence}` : sentence;
    const lower = scope.toLowerCase().replace(/[’]/g, "'");
    for (const term of yes) {
      // Whole words: the declaration "OCR" is inside "process".
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`\\b${escaped}\\b`).test(lower)) continue;
      // "As a citizen I do not need sponsorship" states the right, not its lack.
      if (["citizen", "citizenship", "work rights", "right to work"].includes(term) && /\bsponsor/i.test(lower)) continue;
      // "I have not worked in customer service in healthcare" denies the
      // setting, which may be true, not the declared kind of work.
      if (new RegExp(`\\b${escaped}\\s+(?:in|within|for)\\s+(?:an?\\s+|the\\s+)?[a-z]`).test(lower)) continue;
      found.push(term);
    }
  });
  return [...new Set(found)];
}

/**
 * A sentence telling the employer what the candidate lacks.
 *
 * Danny, 1 October 2026, having read the letters sent: stop telling them what I
 * don't have. Every gap is still recorded in the evaluation's gap_analysis for
 * him to read; guardrail 4 forbids papering over one with invented experience,
 * and that is untouched. A letter simply argues from what he has.
 */
const GAP_STATEMENT =
  /\bI(?:'ve| have)?\s+(?:not|never)\s+(?:yet\s+)?(?:worked|used|held|done|had|been|completed|managed|led|built|prepared|performed|liaised|handled|maintained|obtained)\b|\bI (?:do not|don't|did not|didn't) (?:have|hold|yet have)\b|\bI (?:haven't|lack)\b|\bnor (?:have|do|did) I\b|\b(?:no|limited|little) (?:direct |prior |formal |previous |commercial |professional )?experience (?:in|with|of)\b|\bis not something I\b|\bwhat I have not\b|\bnot something I have\b|\b(?:while|although|though)\b[^.]{0,120}\brather than\b|\bearly in my (?:[a-z]+ ){0,3}career\b|\b(?:at|in) the (?:very )?(?:start|beginning|early stages?) of my (?:[a-z]+ ){0,2}career\b|\bI am (?:new to|still learning)\b|\bmy (?:background|experience|career) (?:is|was|has been) not (?:in|from|within)\b/i;

/**
 * Wanting to gain experience or skills, which reads as not having them.
 *
 * Part of GAP_STATEMENT until 16 October 2026, and still refused, with one
 * exception: a sentence that restates the person's own recorded motivation
 * line (letter-facts.ts). If Danny writes "I want to gain experience in
 * actuarial pricing, where my two degrees meet" as his reason for wanting
 * insurance roles, a letter may say it, tied to the employer, because it is his
 * and it is true. Restating means carrying most of the line's own words.
 */
const GAIN_EXPERIENCE =
  /\b(?:seeking|looking|hoping|hope|eager|keen|want|wanting|would like) to (?:build|gain|develop|grow|broaden|deepen) (?:my )?(?:practical |hands-on |real-world |professional |industry |commercial )?(?:skills?|experience|knowledge)\b/i;

/**
 * Wanting to learn something. Danny's own October letters say "I would like to
 * learn trust administration from a team known for..." in 18 of 53, as a
 * reason for wanting the role, so the phrase alone is not refused. What is
 * refused is wanting to learn a requirement the evaluation found no evidence
 * for: "I want to learn Power BI" to an ad asking for Power BI is a gap
 * statement however it is phrased.
 */
const LEARN = /\b(?:seeking|looking|hoping|hope|eager|keen|want|wanting|would like) to (?:learn|pick up)\b/i;

const MOTIVE_STOP = new Set(
  "the and for with that this into from have want wanting would like looking seeking hoping eager keen gain build develop grow learn pick experience skills skill knowledge more about where which what their them they work role roles my our your can also".split(
    " ",
  ),
);

/** The five-letter stems of a sentence's content words: what two sentences are compared on. */
export function motiveStems(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z'+#-]*[a-z+#]/g) ?? [])
      .filter((w) => w.length >= 3 && !MOTIVE_STOP.has(w))
      .map((w) => w.slice(0, 5)),
  );
}

/**
 * Whether `sentence` carries at least `share` of the content words of any one of
 * `lines`: the share of the LINE's stems found in the SENTENCE, not the other
 * way round, so a sentence that says more than the line still restates it and a
 * line that says more than the sentence does not.
 *
 * 0.6 is what `wantsToLearn` has always used to tell a letter sentence
 * restating the person's recorded motivation from a new wish. Drafting those
 * lines (motivation-draft.ts) asks the same question of a draft line and the
 * sentence it was taken from, with a stricter share. A line with no content
 * word restates nothing.
 */
export function restatesLine(sentence: string, lines: readonly string[], share = 0.6): boolean {
  const said = motiveStems(sentence);
  return lines.some((line) => {
    const own = [...motiveStems(line)];
    return own.length > 0 && own.filter((s) => said.has(s)).length / own.length >= share;
  });
}

function namesAny(text: string, terms: string[]): boolean {
  return terms.some((raw) => {
    const term = raw.trim();
    if (term.length < 2) return false;
    // A short term is matched as written: "Go" the language, not "go" the verb.
    const flags = term.length < 4 ? "" : "i";
    return new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, flags).test(text);
  });
}

/** Sentences wanting to gain or learn what reads as missing, other than a restated motivation line. */
export function wantsToLearn(text: string, motivations: string[], missing: string[] = []): string[] {
  const found: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const learn = LEARN.exec(sentence);
    if (learn !== null && namesAny(sentence.slice(learn.index + learn[0].length), missing)) {
      found.push(learn[0]);
      continue;
    }
    const gain = GAIN_EXPERIENCE.exec(sentence);
    if (gain === null) continue;
    const restated = !namesAny(sentence.slice(gain.index + gain[0].length), missing) && restatesLine(sentence, motivations);
    if (!restated) found.push(gain[0]);
  }
  return found;
}

/**
 * What only some callers know about a letter. The door and the autopilot have
 * the resume and the evaluation; a caller without them gets every other check.
 */
export interface LetterChecks {
  /** The role's resume body. Without it the recital check says nothing. */
  resume?: string;
  /** Requirements the evaluation found no evidence for (`ad_keywords_missing`). */
  missing?: string[];
  /**
   * The autopilot's last look before sending a letter already written. The
   * checks of 16 October 2026 that are about the standard (a pasted heading,
   * day dates, a recited resume, "glad" twice) are left out there: nothing
   * rewrites a held letter on its own, so holding one costs an application,
   * and 755 unsent letters on the Pi would have been held. What is false or
   * visibly broken still stops a send.
   */
  atSend?: boolean;
  /**
   * Bracketed slots this text may carry: a staged exemplar's own three
   * (stage-exemplars.ts), which it carries by design. A letter never does, so
   * no door passes any.
   */
  slots?: readonly string[];
  /**
   * The advertised title and the employer, as the evaluation records them.
   * Named as written, neither claims anything ("the Senior Data Analyst role",
   * "the Data Analyst - 12-month Contract role"), so both are taken out before
   * a letter's durations, team claims and level words are read.
   */
  title?: string;
  employer?: string;
  /**
   * The block ids the letter cites (`source_of_truth_blocks`). A duration no
   * longer than the shortest of their dated ranges, or than the range of one
   * the sentence names, stands (final review B, round 4, the B3 ruling);
   * absent, no block's dates back one.
   */
  cited?: readonly string[];
  /**
   * The greeting and the sign-off, which print on the letter too (final review
   * B, round 2, R2-9). The false claims a paragraph may not make, and slots,
   * are refused in them; the checks about how a paragraph is written are not
   * theirs ("Kind regards," is the sign-off, not one typed into the body).
   */
  framing?: { greeting?: string; signOff?: string };
}

/**
 * A sign-off typed into the body. One sent letter (Fast Automation, October
 * 2026) carried "Kind regards, Sam Example" inside its last paragraph and again
 * below it, where the template puts it.
 */
const SIGN_OFF =
  /\b(?:kind|best|warm|warmest) regards\b|\byours (?:sincerely|faithfully|truly)\b|(?:^|[.!?]\s+)(?:Regards|Sincerely|Cheers),/i;

/** A resume entry's date range, "(Jun 2026 - Aug 2026)", in a sentence. */
const HEADING_DATES =
  /\((?:[A-Z][a-z]{2,8}\.?\s+)?(?:19|20)\d{2}\s*[-–—]\s*(?:(?:[A-Z][a-z]{2,8}\.?\s+)?(?:19|20)\d{2}|present|current)\)/i;

function normaliseHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+[—–-]\s+/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resume entry headings typed into prose: "Software Engineer at Harbourline Tax (Harbourline
 * Group), Homebush NSW", "In the Personal Project — Automated Stock Trading
 * System, I built". Read from the blocks' own Role lines, so it holds for
 * every profile: the part after the dash when it carries a bracket or a
 * place, and "Title — Organisation" with its dash. 11 of 70 letters sent since
 * 1 October had one; none of Danny's 53.
 */
export function pastedHeadings(text: string, blocks: IndexedBlock[]): string[] {
  const prose = normaliseHeading(text);
  const found: string[] = [];
  for (const b of blocks) {
    const role = (b.role ?? "").replace(/\s*\([^()]*\d{4}[^()]*\)\s*$/, "").trim();
    const parts = role.split(/\s[—–-]\s/);
    if (parts.length < 2) continue;
    const head = (parts[0] ?? "").trim();
    const tail = parts.slice(1).join(" - ").trim();
    const name = tail.split(/[(,]/)[0]?.trim() ?? "";
    const candidates = [`${head} - ${name}`];
    if (/[(,]/.test(tail)) candidates.push(tail);
    for (const c of candidates) {
      const n = normaliseHeading(c);
      if (n.length >= 12 && prose.includes(n)) found.push(c);
    }
  }
  const dates = HEADING_DATES.exec(text);
  if (dates !== null) found.push(dates[0]);
  return [...new Set(found)];
}

const DAY_MONTH_YEAR = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+((?:19|20)\d{2})\b/g;

function dayDates(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DAY_MONTH_YEAR)) {
    const month = monthOf(m[2] ?? "");
    if (month !== undefined) out.push(`${Number(m[1])}-${month}-${m[3]}`);
  }
  return out;
}

/**
 * A paid role dated to the day. "From 1 June 2026 to 5 August 2026" was in the
 * opening of 13 of 17 sent letters, and reads as a count: nine weeks. Only a
 * date a paid block's own period holds is refused, so an ad's closing date
 * passes. By month it is the same fact: "June to August 2026".
 */
export function paidRoleDayDates(text: string, blocks: IndexedBlock[]): string[] {
  const inLetter = new Set(dayDates(text));
  const found: string[] = [];
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  for (const b of blocks) {
    if (b.section !== "experience") continue;
    if (!dayDates(b.period ?? "").some((d) => inLetter.has(d))) continue;
    // The same period by month, to say what to write instead.
    const ends = [...(b.period ?? "").matchAll(/\b([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})\b/g)]
      .map((m) => ({ month: monthOf(m[1] ?? ""), year: m[2] ?? "" }))
      .filter((d): d is { month: number; year: string } => d.month !== undefined);
    const [from, to] = [ends[0], ends[ends.length - 1]];
    const months =
      from === undefined || to === undefined
        ? ""
        : from.year === to.year
          ? `${MONTH_NAMES[from.month]} to ${MONTH_NAMES[to.month]} ${to.year}`
          : `${MONTH_NAMES[from.month]} ${from.year} to ${MONTH_NAMES[to.month]} ${to.year}`;
    found.push(months === "" ? organisationOf(b.role) : `${organisationOf(b.role)} (write "${months}")`);
  }
  return [...new Set(found)];
}

const RECITAL_TOKENS = /[a-z0-9][a-z0-9'.+#-]*[a-z0-9+#]|[a-z0-9]/g;

function bigramsOf(tokens: string[]): string[] {
  return tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`);
}

/**
 * Paragraphs made of the resume's own bullets, strung together.
 *
 * Not "a sentence that repeats a bullet": Danny's own October letters do that
 * in 48 of 53 (both quote the same USER.md sentences), and it is how a letter
 * cites evidence. The recital is a paragraph that is mostly bullets in a row.
 * Measured on 16 October 2026: a paragraph where two or more resume bullets of
 * eight words or more reappear (80% of their word pairs) and make up 60% of its
 * words was in 12 of 70 letters sent since 1 October and in none of his 53.
 */
export function recitedParagraphs(paragraphs: string[], resume: string): Array<{ paragraph: number; share: number }> {
  const bullets = resume
    .split(/\r?\n/)
    .filter((l) => /^\s*[-•*]\s+/.test(l) && !/^\s*[-•*]\s+stack:/i.test(l))
    .map((l) => l.replace(/^\s*[-•*]\s+/, "").toLowerCase().match(RECITAL_TOKENS) ?? [])
    .filter((t) => t.length >= 8);
  const out: Array<{ paragraph: number; share: number }> = [];
  paragraphs.forEach((p, i) => {
    const tokens = p.toLowerCase().match(RECITAL_TOKENS) ?? [];
    if (tokens.length === 0) return;
    const pairs = new Set(bigramsOf(tokens));
    let covered = 0;
    let count = 0;
    for (const b of bullets) {
      const bb = bigramsOf(b);
      if (bb.filter((g) => pairs.has(g)).length / bb.length >= 0.8) {
        covered += b.length;
        count += 1;
      }
    }
    const share = Math.min(1, covered / tokens.length);
    if (count >= 2 && share >= 0.6) out.push({ paragraph: i + 1, share });
  });
  return out;
}

/**
 * Availability, work rights, a notice period or a salary the record does not
 * hold. The letter may now state the first two (letter-facts.ts), so the door
 * checks them against what was recorded: "available to start immediately" on
 * a profile whose availability is a placeholder is a claim nobody made.
 */
export function unrecordedStandingFacts(text: string, sot: string): string[] {
  const facts = letterFacts(sot, null);
  const found: string[] = [];
  const immediate = /\b(?:start|available|begin)\b[^.]{0,30}\bimmediately\b|\bimmediate(?:ly)? available\b|\bimmediate start\b/i.exec(text);
  if (immediate !== null && !startsImmediately(facts)) found.push(`"${immediate[0]}" (no recorded availability says so)`);
  const rights = facts.workRights?.toLowerCase() ?? "";
  for (const m of text.matchAll(/\b(?:Australian|New Zealand) citizen(?:ship)?\b|\bpermanent residen(?:t|cy)\b/gi)) {
    const kind = /citizen/i.test(m[0]) ? "citizen" : "permanent resident";
    if (!rights.includes(kind)) found.push(`"${m[0]}" (the recorded work rights do not say so)`);
  }
  const notice = /\bnotice period\b|\b(?:one|two|three|four|\d+)[- ]weeks?'? notice\b/i.exec(text);
  if (notice !== null) found.push(`"${notice[0]}" (a notice period is a form field, never a letter's)`);
  const salary = /\bsalary (?:expectations?|range|band|requirements?)\b|\bexpected salary\b/i.exec(text);
  if (salary !== null) found.push(`"${salary[0]}" (salary is a form field, never a letter's)`);
  return [...new Set(found)];
}

/** Checks both kinds of document share. `where` names the text for the report. */
function commonProblems(text: string, ctx: DocumentContext, quoted: string, durations = true): string[] {
  const problems: string[] = [];
  const now = ctx.now ?? new Date();
  if (ctx.graduated !== null && ctx.graduated.getTime() < now.getTime()) {
    const m = STILL_STUDYING.exec(text);
    if (m !== null) {
      problems.push(
        `says the degree is still under way ("${m[0]}"), but the record says it was completed ` +
          `${ctx.graduated.toISOString().slice(0, 7)}. Write it in the past tense: "graduated", "completed".`,
      );
    }
  }
  const leak = CITATION_LEAK.exec(text);
  if (leak !== null) {
    problems.push(`contains the pipeline's citation id "${leak[0]}". Citations go in source_of_truth_blocks, never in the text.`);
  }
  const record = RECORD_TALK.exec(text);
  if (record !== null) {
    problems.push(`talks about "${record[0]}", which is the pipeline's word, not the person's. State the gap plainly.`);
  }
  const american = americanSpellings(text, ctx.sot, quoted);
  if (american.length > 0) {
    problems.push(`uses American spelling on an Australian application: ${american.slice(0, 6).join(", ")}`);
  }
  const praise = PUFFERY.exec(text);
  if (praise !== null && !new RegExp(`\\b${praise[0]}\\b`, "i").test(ctx.sot)) {
    problems.push(`praises the work ("${praise[0]}") in words the record does not use. Say what was done.`);
  }
  // What a directory service was set up for. Danny's record says "set up Azure
  // AD for a project" and holds the purpose as an open question, because SSO,
  // app registration and conditional access are different claims; 86 documents
  // on 4 October 2026 said "for identity and security" anyway. A purpose the
  // record itself states passes.
  const purpose = DIRECTORY_PURPOSE.exec(text);
  if (purpose !== null && !ctx.sot.toLowerCase().includes(purpose[0].toLowerCase())) {
    problems.push(`says what Azure AD was for ("${purpose[0]}"), which the record does not; say only that it was set up`);
  }
  const tail = FILLER_TAIL.exec(text);
  if (tail !== null) {
    problems.push(`ends a true sentence with a claim about itself ("${tail[0].trim()}"). Stop at the fact.`);
  }
  const stated = durations ? unrecordedDurations(text, claimEvidence(ctx), quoted) : [];
  if (stated.length > 0) {
    problems.push(`states an amount of experience the record never does: ${stated.join(", ")}`);
  }
  const languages = inflatedLanguages(text, ctx.sot);
  if (languages.length > 0) {
    problems.push(`writes a language above its recorded level: ${languages.join("; ")}`);
  }
  const note = INTERNAL_NOTE.exec(text);
  if (note !== null) {
    problems.push(`repeats the profile's own targeting note ("${note[0]}"), which is for him, not an employer`);
  }
  return problems;
}

/**
 * A bullet ending on a benefit nobody can check. From the Bank of China resume
 * sent on 1 October 2026: ", supporting collaborative work", ", ensuring
 * accuracy in business operations", ", improving operational efficiency".
 */
const GENERIC_TAIL =
  /,\s+(?:supporting|ensuring|improving|enhancing|contributing to|driving|fostering|promoting|boosting)\s+(?:[a-z-]+\s+){0,3}(?:operations|efficiency|work|initiatives|outcomes|satisfaction|experience|success|excellence|collaboration|growth|accuracy|productivity|performance|delivery)\.?$/i;

/** Least share of a bullet's content words its own job's record must use. */
export const MIN_BULLET_GROUNDING = 0.4;

/**
 * The most printed lines (at about 100 characters each) that fit two pages.
 *
 * It was 46, one page, from 1 October 2026 ("a graduate's two-page resume is
 * read as not knowing what to leave out"). Danny reversed that on 12 October:
 * resumes are one or two pages, after the standard he had accepted in his own
 * October applications. Those sixteen measure 46 to 81 wrapped lines and every
 * one renders to exactly two pages, so two pages is about 88.
 */
export const MAX_WRAPPED_LINES = 88;

/**
 * The person in the third person. Two summaries sent in October 2026 slipped
 * into "he" ("platforms he builds and maintains"); a resume's subject is
 * implied, and "he" reads as somebody else describing him. One verified block
 * says "with his team", so the deterministic builder skips such a sentence
 * rather than quoting it.
 */
export const THIRD_PERSON = /\b(?:he|his|him|himself)\b/i;

/**
 * A university's internal course-group code: "COMP3900 25T3 group w18a" went
 * onto 555 resumes quoted from a verified block. It means nothing to an
 * employer. The course code alone ("COMP3900") is what guardrail 8 asks for.
 */
export const COURSE_GROUP = /\b\d{2}T[0-3]\b|\bgroup\s+[a-z]{1,3}\d{1,2}[a-z]\b/i;

/** A PROJECTS heading, as the layout writes one. */
const PROJECTS_HEADING = /^(?:PERSONAL |SELECTED |KEY |RELEVANT |ACADEMIC )?PROJECTS?$/;

/** What a writer puts under a heading it had nothing for. */
const NOTHING = /^(?:-\s*)?(?:n\/?a|none|nil|not applicable|nothing to (?:list|report)|-+)\.?$/i;

/**
 * A PROJECTS heading with nothing, or "N/A", under it. Two resumes went out with
 * "PROJECTS / N/A" (16 October 2026 diagnosis): a heading that announces an
 * absence. Leave the heading off instead.
 */
export function emptyProjects(lines: string[]): boolean {
  const at = lines.findIndex((l) => PROJECTS_HEADING.test(l.trim()));
  if (at === -1) return false;
  const body: string[] = [];
  for (let i = at + 1; i < lines.length && !/^[A-Z][A-Z &/]{3,}$/.test(lines[i]?.trim() ?? ""); i++) {
    const line = (lines[i] ?? "").trim();
    if (line !== "") body.push(line);
  }
  return body.every((line) => NOTHING.test(line));
}

/**
 * Blocks on USER.md's `Leave off resumes and letters:` line that a document
 * names, found by a phrase unique to the block (the placement check's own
 * signatures) anywhere in the text. Danny, 16 October 2026: a job-application
 * automation tool on a resume invites the reader to think the application
 * itself was automated. A block whose Role line has no unique phrase cannot be
 * found this way; the doors' citation checks still catch it.
 */
export function leftOffBlocksIn(text: string, ctx: Pick<DocumentContext, "sot" | "blocks">): string[] {
  const leaveOff = readLeaveOff(ctx.sot);
  if (leaveOff.size === 0) return [];
  const signatures = buildSignatures(ctx.blocks);
  const found: string[] = [];
  for (const id of leaveOff) {
    for (const phrase of signatures.get(id) ?? []) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      if (new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`, "i").test(text)) {
        found.push(id);
        break;
      }
    }
  }
  return found;
}

/** The refusal for a document naming a left-off block, or null. Shared by both doors and the autopilot. */
export function leftOffProblem(text: string, ctx: Pick<DocumentContext, "sot" | "blocks">): string | null {
  const ids = leftOffBlocksIn(text, ctx);
  return ids.length === 0
    ? null
    : `draws on ${ids.join(", ")}, which USER.md's "Leave off resumes and letters" line keeps off every resume and letter`;
}

/** How a resume is judged beyond the checks every resume gets. */
export interface ResumeCheckOptions {
  /**
   * The resume was written from research notes for this role (its evaluation
   * carries a `research_digest`), so its summary is the writer's own and not a
   * recorded one, and is held to the evidence the resume uses (summaryProblems
   * over summaryEvidence): `cited` is the evaluation's `source_of_truth_blocks`,
   * which records the blocks the resume drew on. Off for a score-time resume and
   * for validate, whose summaries are the recorded ones and whose documents on
   * disk were written before the check existed. It takes the blocks and not a
   * flag so a caller cannot ask for the check and forget what it checks against.
   */
  fresh?: { cited: readonly string[] };
}

/** Problems with a resume body. Empty means it may be sent. */
export function resumeDocumentProblems(
  resume: string,
  ctx: DocumentContext,
  quoted = "",
  options: ResumeCheckOptions = {},
): string[] {
  const problems = commonProblems(resume, ctx, quoted);
  if (options.fresh !== undefined) problems.push(...summaryProblems(resume, summaryEvidence(ctx, options.fresh.cited)));
  const lines = resume.split(/\r?\n/);

  // The most recent paid role belongs on every resume. Leaving it off does not
  // make the document more relevant; it makes the last four months look empty,
  // and for this profile it hides the only paid software role.
  const recent = mostRecentPaidRole(ctx.blocks);
  if (recent !== null) {
    const experience = sectionLines(lines, /^(?:professional |work |relevant )?experience\b|^employment\b/i);
    if (experience === null) {
      problems.push(
        `has no EXPERIENCE section, so no paid work at all appears on it; ` +
          `it must include at least the most recent paid role, ${recent.organisation}`,
      );
    } else if (!experience.join("\n").toLowerCase().includes(recent.organisation.toLowerCase())) {
      problems.push(
        `leaves out the most recent paid role, ${recent.organisation}, which makes the months since look empty`,
      );
    }
  }

  // Every job under EXPERIENCE has to be a paid role the record holds
  // (guardrail8.ts, 16 October 2026).
  for (const finding of checkExperienceEntries(resume, ctx.blocks)) {
    problems.push(finding.message);
  }

  const unrecorded = unrecordedSkills(resume, ctx.sot);
  if (unrecorded.length > 0) {
    problems.push(`lists skills that appear nowhere in USER.md: ${unrecorded.join(", ")}`);
  }
  // Most recent first. A packing resume sent to Noisette Bakery on 30 September
  // 2026 listed Wattle Living (to May 2026), Riverbend (to March 2023), then Harbourline Tax
  // (to August 2026): a reader either thinks it careless or that something is
  // being put at the bottom on purpose.
  const ends = experienceEntries(lines)
    .map((e) => ({ heading: e.heading, end: periodEnd(/\(([^()]*\d{4}[^()]*)\)\s*$/.exec(e.heading)?.[1] ?? "") }))
    .filter((e): e is { heading: string; end: number } => e.end !== undefined);
  for (let i = 1; i < ends.length; i++) {
    const before = ends[i - 1];
    const after = ends[i];
    if (before !== undefined && after !== undefined && after.end > before.end) {
      problems.push(
        `lists EXPERIENCE out of order: "${after.heading.slice(0, 60)}" ended after the entry above it. ` +
          "Most recent first.",
      );
      break;
    }
  }

  // Two pages at most. On 1 October 2026 every rendered resume of up to 44
  // wrapped lines fitted one page and every one of 49 or more ran over; the
  // limit was one page until Danny asked for one or two on 12 October.
  const wrapped = lines.filter((l) => l.trim() !== "").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 100)), 0);
  if (wrapped > MAX_WRAPPED_LINES) {
    problems.push(
      `runs past two pages (about ${wrapped} printed lines; keep it under ${MAX_WRAPPED_LINES}): ` +
        "three to six bullets for the latest paid role, one or two for each older one, five to eight projects " +
        "with one or two bullets each, SKILLS in two or three lines, and most bullets under about 150 characters",
    );
  }

  // A bullet most of whose words its own job's record never uses. Measured over
  // 41,812 EXPERIENCE bullets on 1 October 2026: 85% were fully grounded, honest
  // paraphrases sat around half, and below 40% were things like "Built an
  // algorithmic trading system" and "Acted as a primary contact for IT
  // incidents" credited to Harbourline Tax, and "Reviewed and updated customer and
  // business records" sent to an accounts-receivable employer.
  const ungrounded = experienceGrounding(resume, ctx.blocks).filter(
    (g) => g.share < MIN_BULLET_GROUNDING && g.missing.length >= 3,
  );
  if (ungrounded.length > 0) {
    problems.push(
      `has bullets their own job or project record does not support: ` +
        ungrounded
          .slice(0, 3)
          .map((g) => `"${g.bullet.replace(/^\s*[-•*]\s+/, "").slice(0, 80)}" at ${g.organisation} (unsupported: ${g.missing.slice(0, 5).join(", ")})`)
          .join("; ") +
        ". Say what that job's record says was done, in its words or the ad's word for the same thing.",
    );
  }

  const tails = lines.filter((l) => /^\s*[-•*]\s+/.test(l) && GENERIC_TAIL.test(l.trim()));
  if (tails.length > 0) {
    problems.push(
      `ends bullets on a generic benefit nobody can check: ` +
        tails
          .slice(0, 2)
          .map((l) => `"${GENERIC_TAIL.exec(l.trim())?.[0].trim() ?? ""}"`)
          .join("; ") +
        ". Stop at what was done, or at a recorded result.",
    );
  }

  const stretched = stretchedClaims(resume, ctx.blocks);
  if (stretched.length > 0) {
    problems.push(`relabels a job as work it never did: ${stretched.join("; ")}`);
  }

  // From the 16 October 2026 diagnosis of twenty sent applications. Lines 1-3
  // are the name, headline and contact line, which no writer composes.
  const prose = lines.slice(3).join("\n");
  const pronoun = THIRD_PERSON.exec(prose);
  if (pronoun !== null) {
    problems.push(`writes about the person in the third person ("${pronoun[0]}"); a resume's subject is implied, so drop the pronoun`);
  }
  const group = COURSE_GROUP.exec(prose);
  if (group !== null) {
    problems.push(`carries a university course-group code ("${group[0]}"), which means nothing to an employer; name the course by its code alone`);
  }
  if (emptyProjects(lines)) {
    problems.push('has a PROJECTS heading with nothing (or "N/A") under it; leave the heading off');
  }
  const leftOff = leftOffProblem(resume, ctx);
  if (leftOff !== null) problems.push(leftOff);
  return problems;
}

/** Problems with a cover letter's paragraphs. Empty means it may be sent. */
/**
 * Sentences about the marking rather than the work. From letters sent on 1 and
 * 2 October 2026: "The work was assessed as part of my university coursework and
 * ran over a defined period", "This work was formally assessed as part of my
 * coursework and contributed to my final grade".
 */
const ASSESSMENT_FILLER =
  /\b(?:was|were) (?:formally )?(?:assessed|graded|marked|evaluated)\b[^.]{0,40}\b(?:as part of|for|in) (?:my |the )?(?:university |uni )?(?:coursework|course|degree|studies)\b|\bran over a defined period\b/i;

/**
 * Lexicon terms that name a product, language or library: a checkable claim
 * about what a job used. Soft skills and practices ("attention to detail",
 * "documentation", "testing") are left out; calibrated on 1,021 letters on
 * 2 October 2026, they flagged a third of all letters on wording a reader takes
 * as description, while a named tool is a fact the record either holds or not.
 */
const NAMED_TOOLS = new Set([
  "Python", "JavaScript", "TypeScript", "Java", "C#", "C++", "C", "Go", "Rust", "Ruby", "PHP", "Swift", "Kotlin",
  "Scala", "R", "MATLAB", "Shell scripting", "SQL", "React", "Next.js", "Vue", "Angular", "Svelte", "Tailwind CSS",
  "Node.js", "Express", "Django", "Flask", "FastAPI", "Spring", ".NET", "Rails", "GraphQL", "gRPC", "PostgreSQL",
  "MySQL", "SQL Server", "Oracle", "MongoDB", "Redis", "Elasticsearch", "Snowflake", "BigQuery", "Databricks",
  "Supabase", "Firebase", "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Terraform", "Linux", "Pandas/NumPy",
  "Scikit-learn", "TensorFlow", "PyTorch", "Git", "Excel",
]);

let aliasIndex: AliasIndexEntry[] | null = null;

/** Canonical lexicon terms named in a piece of text. */
/** Aliases that are ordinary English as often as a tool: "processing shipping containers". */
const AMBIGUOUS_ALIASES = new Set(["containers", "go", "c", "r", "express", "spring", "node"]);

function lexiconTerms(text: string, strict = false): Set<string> {
  aliasIndex ??= buildAliasIndex();
  const haystacks = matchHaystacks(text);
  const terms = new Set<string>();
  for (const entry of aliasIndex) {
    if (strict && AMBIGUOUS_ALIASES.has(entry.alias)) continue;
    if (haystacks.some((h) => h.includes(` ${entry.alias} `))) terms.add(entry.term);
  }
  return terms;
}

/**
 * Skills a letter credits to one employer that the employer's own record never
 * names. The Plenti letter of 2 October 2026 said that at Harbourline Tax he wrote "SQL
 * queries for reporting and data validation" and worked "directly with JSON
 * data": SQL is in his skills, from coursework, and nowhere in the Harbourline Tax block.
 * Only paragraphs naming exactly one employer are judged, so a sentence moving
 * between two jobs is never pinned on the wrong one.
 */
export function letterUnsupportedTerms(paragraphs: string[], blocks: IndexedBlock[]): string[] {
  const orgs = paidOrganisations(blocks);
  const found: string[] = [];
  for (const paragraph of paragraphs) {
    // Sentence by sentence: a paragraph that moves from a project to a job
    // ("PostgreSQL is advanced on my record. Minishift is ... at Harbourline Tax")
    // pinned the project's tools on the job when judged whole.
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      // Case-sensitive: an employer's name is a proper noun, and "Hearth" the
      // retailer is not "in-house".
      const named = orgs.filter((o) => new RegExp(`(?<![\\w-])${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(sentence));
      if (named.length !== 1 || OTHER_EVIDENCE.test(sentence)) continue;
      const org = named[0] as string;
      const own = blocks.filter((b) => organisationOf(b.role) === org);
      const record = own
        .map((b) => `${b.role}\n${withoutNotes(b.text ?? "")}\n${(b.stack ?? []).join(" ")}\n${(b.tags ?? []).join(" ")}`)
        .join("\n");
      const recorded = lexiconTerms(record);
      for (const term of lexiconTerms(sentence, true)) {
        if (NAMED_TOOLS.has(term) && !recorded.has(term)) found.push(`${term} at ${org}`);
      }
    }
  }
  return [...new Set(found)];
}

/** A sentence that also names a project, course or degree is about more than the job. */
/** A Metrics sentence that records the work as a team's. */
const TEAM_WORK = /\b(?:[\w-]+[- ]person|group|project) team\b|\bwith (?:a|his|her|their) team\b|\bteam of (?:two|three|four|five|six|seven|eight|\d+)\b/i;
/** A sentence that names the team, so "I built" in it is not a solo claim. */
const NAMES_TEAM = /\b(?:team|group|we|our|classmates|teammates|others)\b|\b[\w-]+[- ]person\b/i;
const SYSTEM_PHRASE = /\b(?!(?:a|an|the|one|each|about|our|this|that)\b)([a-z][a-z-]+) (system|platform|application)\b/gi;

/**
 * "I built" for something the record says a team built.
 *
 * The capstone block records "a full-stack scheduling system ... with a
 * five-person COMP3900 project team", and its notes say "I built" is a claim
 * the history does not support. Seventy letters said it anyway on 4 October
 * 2026, among them LexisNexis's: "As part of my university capstone project, I
 * built a full-stack scheduling system". The things a team built are read from
 * project blocks whose Metrics record a team; a phrase a solo block also uses
 * names no one block and is left alone.
 */
export function teamWorkSoloClaims(text: string, blocks: IndexedBlock[]): string[] {
  const metricsOf = (b: IndexedBlock): string[] => (Array.isArray(b.metrics) ? b.metrics : []);
  const phrasesOf = (b: IndexedBlock): Set<string> =>
    new Set([...`${b.role ?? ""} ${metricsOf(b).join(" ")}`.matchAll(SYSTEM_PHRASE)].map((m) => `${m[1]} ${m[2]}`.toLowerCase()));
  const team = new Set<string>();
  const solo = new Set<string>();
  for (const b of blocks) {
    const into = b.section === "projects" && metricsOf(b).some((m) => TEAM_WORK.test(m)) ? team : solo;
    for (const p of phrasesOf(b)) into.add(p);
  }
  const phrases = [...team].filter((p) => !solo.has(p));
  if (phrases.length === 0) return [];
  const alternation = phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|");
  const verb = "(?:built|developed|created|designed|delivered|engineered|architected)";
  const solo1 = new RegExp(`\\bI\\s+${verb}\\b(?:(?!\\bI\\b)[^.!?]){0,80}?\\b(?:${alternation})\\b`, "i");
  const solo2 = new RegExp(`\\b(?:${alternation})\\b[^.!?]{0,20}?\\bI\\s+${verb}\\b`, "i");
  const found: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    if (NAMES_TEAM.test(sentence)) continue;
    const m = solo1.exec(sentence) ?? solo2.exec(sentence);
    if (m !== null) found.push(m[0]);
  }
  return found;
}

const OTHER_EVIDENCE =/\b(?:project|course|coursework|degree|university|unsw|capstone|minishift|personal|[A-Z]{4}\d{4})\b/i;

const UNRECORDED_AVAILABILITY =
  /\bavailable (?:for the (?:full|entire|whole) (?:duration|period|season|contract)|on (?:weekends|public holidays)|for (?:all|any) shifts|to work (?:weekends|nights|any shift))\b/i;

/** Organisations of the paid roles on record. */
function paidOrganisations(blocks: IndexedBlock[]): string[] {
  const out = new Set<string>();
  for (const b of blocks) {
    if (b.section !== "experience") continue;
    const org = organisationOf(b.role);
    if (org.length >= 3) out.add(org);
  }
  return [...out];
}

export function letterDocumentProblems(
  written: string[],
  ctx: DocumentContext,
  quoted = "",
  checks: LetterChecks = {},
): string[] {
  // Every check reads the letter with its typography folded (round 4, R3-5):
  // a no-break space or a non-breaking hyphen hid "two years" from the claim
  // reader, and an employer reads the words, not the code points.
  const paragraphs = written.map(foldTypography);
  const greeting = checks.framing?.greeting === undefined ? undefined : foldTypography(checks.framing.greeting);
  const signOff = checks.framing?.signOff === undefined ? undefined : foldTypography(checks.framing.signOff);
  const text = paragraphs.join("\n\n");
  // A letter's durations are its own rule (`letterClaims`), read against the
  // blocks it cites; a resume's stay in commonProblems.
  const problems = commonProblems(text, ctx, quoted, false);

  const gap = GAP_STATEMENT.exec(text);
  if (gap !== null) {
    problems.push(`tells the employer what he lacks ("${gap[0]}"). Argue only from what he has; the gap stays in gap_analysis.`);
  }
  const learning = wantsToLearn(text, [...motivationLines(ctx.sot).values()], checks.missing ?? []);
  if (learning.length > 0) {
    problems.push(
      `tells the employer what he lacks ("${learning[0]}"). Wanting to learn or gain something reads as not having it; ` +
        "a reason for wanting the role may only restate the motivation line he recorded.",
    );
  }

  // The checks added on 16 October 2026 (W7 of the rejection diagnosis): each
  // was in letters sent that month and in none of Danny's own. Measured over
  // the Pi's 2,291 letters that day: day-range dates in 712, a pasted heading
  // in 310, a recited resume in 237, "glad" twice in 17, a sign-off in a
  // paragraph in 1; against Danny's 53, none.
  const name = senderName(ctx.sot);
  paragraphs.forEach((p, i) => {
    const signOff = SIGN_OFF.exec(p) ?? (name === null ? null : new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).exec(p));
    if (signOff !== null) {
      problems.push(`has a sign-off inside paragraph ${String(i + 1)} ("${signOff[0].trim()}"); the sign-off goes after the last paragraph, once`);
    }
  });
  if (checks.atSend !== true) {
    const glad = (text.match(/\bglad\b/gi) ?? []).length;
    if (glad >= 2) problems.push(`says "glad" ${String(glad)} times; once at most, or it reads as a form`);
    const headings = pastedHeadings(text, ctx.blocks);
    if (headings.length > 0) {
      problems.push(`pastes a resume heading into a sentence ("${headings[0]}"); name the job or project as a sentence would`);
    }
    const dated = paidRoleDayDates(text, ctx.blocks);
    if (dated.length > 0) {
      problems.push(`dates a paid role to the day, which reads as a count of weeks: ${dated.join(", ")}`);
    }
    if (checks.resume !== undefined) {
      const recited = recitedParagraphs(paragraphs, checks.resume);
      if (recited.length > 0) {
        problems.push(
          `recites the resume: paragraph ${String(recited[0]?.paragraph)} is mostly its bullets in a row ` +
            `(${String(Math.round((recited[0]?.share ?? 0) * 100))}%). Tell one piece of evidence with its detail.`,
        );
      }
    }
  }
  const standing = unrecordedStandingFacts(text, ctx.sot);
  if (standing.length > 0) problems.push(`states what the profile does not record: ${standing.join("; ")}`);

  // False rather than a matter of standard, so they stand at send too (final
  // review B, findings 5 and 6, 22 October 2026), and they are read in the
  // greeting and the sign-off as well as the paragraphs (round 2, R2-9).
  // Round 3: against every block's Role, dated and verified lines
  // (`letterClaimRecord`), whatever the letter cites.
  //
  // Round 4: a block the letter cites backs a duration no longer than its
  // dates, the education lines back a length of study, and the greeting is
  // read for no level word: "Dear Head of Data" addresses the reader.
  const framed = [greeting ?? "", text, signOff ?? ""].filter((t) => t.trim() !== "").join("\n\n");
  const record = letterClaimRecord(ctx.blocks, { cited: checks.cited, education: readEducation(ctx.sot), now: ctx.now });
  const named = { title: checks.title, employer: checks.employer };
  const body = letterClaims([text, signOff ?? ""].filter((t) => t.trim() !== "").join("\n\n"), record, named);
  const opening = letterClaims(greeting ?? "", record, named, { levels: false });
  const claims: LetterClaims = {
    durations: [...new Set([...opening.durations, ...body.durations])],
    teams: [...new Set([...opening.teams, ...body.teams])],
    levels: body.levels,
  };
  if (claims.durations.length > 0) {
    problems.push(`states an amount of experience the record never does: ${claims.durations.slice(0, 3).join(", ")}`);
  }
  if (claims.teams.length > 0) {
    problems.push(`claims to have led a team or people the record never says he led: ${claims.teams.slice(0, 3).map((l) => `"${l}"`).join(", ")}`);
  }
  if (claims.levels.length > 0) {
    problems.push(
      `claims a level the record never holds as a title (guardrail 6): ${claims.levels.slice(0, 3).map((l) => `"${l}"`).join(", ")}. ` +
        "Name the role as its Role line does",
    );
  }
  const slots = placeholderSlots(framed, checks.slots ?? []);
  if (slots.length > 0) {
    problems.push(
      `carries a placeholder an employer would read as written: ${slots.slice(0, 3).join(", ")}. A letter has no slots: ` +
        "write the words, or leave the sentence out",
    );
  }

  const denied = deniedStrengths(text, ctx.sot);
  if (denied.length > 0) {
    problems.push(`says he lacks something the record says he has: ${denied.join(", ")}`);
  }
  const repeated = repeatedGaps(text);
  if (repeated.length > 0) {
    problems.push(`states the same gap twice (${repeated.join("")}). Say it once.`);
  }

  const grading = SELF_GRADING.exec(text);
  if (grading !== null) {
    problems.push(`grades its own evidence ("${grading[0]}"). The evidence is enough; let the reader judge it.`);
  }

  const solo = teamWorkSoloClaims(text, ctx.blocks);
  if (solo.length > 0) {
    problems.push(`claims team work as his alone ("${solo[0]}"). Say it was built with the team the record names.`);
  }

  const trait = TRAIT_REQUIRED.exec(text);
  if (trait !== null) {
    problems.push(
      `claims qualities through what the work "required" ("${trait[0]}"). State what he did and stop; the record holds no traits.`,
    );
  }

  const unsupportedTools = letterUnsupportedTerms(paragraphs, ctx.blocks);
  if (unsupportedTools.length > 0) {
    problems.push(
      `credits a job with tools its record never names: ${unsupportedTools.slice(0, 4).join(", ")}. ` +
        "Name only what that job's record lists.",
    );
  }

  // Availability is a form field, and USER.md records only that he can start
  // immediately. "I am available for the full duration of the seasonal
  // contract" (Calendar Club, 2 October 2026) is a commitment nobody recorded.
  const availability = UNRECORDED_AVAILABILITY.exec(text);
  if (availability !== null) {
    problems.push(`promises availability the record does not hold ("${availability[0]}"); leave it to the form`);
  }

  const assessment = ASSESSMENT_FILLER.exec(text);
  if (assessment !== null) {
    problems.push(
      `describes how the work was assessed rather than the work ("${assessment[0]}"). Say what was built and its numbers.`,
    );
  }

  // Paid employment called a project: "The strongest project I have completed
  // was at Harbourline Tax" (Bank of China, 2 October 2026) relabels a job.
  for (const org of paidOrganisations(ctx.blocks)) {
    const escaped = org.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // No comma between: "In addition to project experience, I have worked at
    // Harbourline Tax" names the job as a job.
    const m = new RegExp(`\\bproject\\b[^.,]{0,60}\\b(?:at|with|for)\\s+${escaped}\\b`, "i").exec(text);
    if (m !== null) {
      problems.push(`calls paid work at ${org} a project ("${m[0]}"); name it as the job it was`);
      break;
    }
  }

  // A letter that describes paid work must include the most recent paid role.
  // "In paid work, I was a Sales Consultant at Hearth" is true, and for somebody
  // whose last job was a software role it reads as the only job they have had.
  //
  // Only framing counts. "At Hearth I advised 50+ customers daily" is evidence
  // for a retail role and says nothing about what else he has done; it was the
  // first version of this check refusing that which cost 27 of 42 letters on
  // 1 October 2026. "My paid work", "in paid employment", "my most recent role"
  // present one job as the whole of it, and that is the claim being checked.
  const recent = mostRecentPaidRole(ctx.blocks);
  if (recent !== null) {
    const lower = text.toLowerCase();
    const framesPaid =
      /\b(?:my |in |in my )?paid (?:work|role|roles|employment|experience|position|job)\b|\bmy (?:most recent|latest|last|current|previous) (?:paid )?(?:role|job|position|employment)\b|\bmost recently(?:,)? (?:I|as)\b/i.test(text);
    if (framesPaid && !lower.includes(recent.organisation.toLowerCase())) {
      problems.push(
        `describes paid work without the most recent paid role, ${recent.organisation}, ` +
          "so an earlier job reads as the only one",
      );
    }
  }
  return problems;
}

/** Build the context from USER.md's text and its indexed blocks. */
export function documentContext(sot: string, blocks: IndexedBlock[], now?: Date): DocumentContext {
  return { sot, blocks, graduated: graduationFrom(sot), now };
}
