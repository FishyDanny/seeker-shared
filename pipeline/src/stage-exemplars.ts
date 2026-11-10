// Stage the letters and resumes a person actually sent as examples for the
// writer, made safe, and check them before they are installed.
//
//   npx tsx src/stage-exemplars.ts --profile danny \
//       --from "<vault>/4. CAREER/Applications" --folders RecordPoint,UpGuard,... \
//       --out <dir> [--leave-off block:jobautoapp] [--slot "<phrase>" ...]
//
//   npx tsx src/stage-exemplars.ts --profile danny --check <dir> [--leave-off ...] [--slot "<phrase>" ...]
//
// ## Why this exists
//
// `ai/exemplars.ts` shows the writer a person's own past documents as the
// standard to match. They are not evidence, and the one failure no door can see
// is an employer fact left in one: it is copied into the next employer's letter
// and every sentence of it reads as true. The examples written on 12 October
// were hand-made with [bracketed slots]. On 18 October Danny's applications of
// 13 to 15 October became the better standard (the "why this employer" paragraph,
// no list of gaps, five to eight projects) and this tool makes files from them.
//
// ## What it does to a sent document
//
//   - the employer's name becomes [Employer], the advertised title
//     [the advertised title], and a sentence that carries something the
//     employer said about itself becomes
//     [a recent fact about the employer, from its research notes];
//   - "something the employer said" is found by tokens: the company's own words,
//     capitalised names and figures in the research notes and in the ad that the
//     record does not contain. A sentence that opens on the employer, or on
//     "Your", is a statement about the employer whatever it contains;
//   - a block on the profile's leave-off line is removed: the sentence in a
//     letter, the entry and its bullets in a resume. Removed, not slotted;
//   - nothing is rewritten. A sentence is kept as the person wrote it, slotted,
//     or removed. A sentence the doors would refuse is a finding for `--check`,
//     never something this tool repairs.
//
// ## What no token can find, and --slot
//
// An employer fact that carries no name and no figure ("a product that turns
// external risk signals into something a team can act on") survives, and cannot
// be found mechanically: a four-word-overlap rule against the notes caught these
// and also the person's own sentences. So the person names them. Each `--slot
// "<phrase>"` (repeatable, at least four characters) turns any sentence carrying
// the phrase, in any case, into the same fact slot a foreign token makes (a
// resume sentence is removed), is recorded in tokens.json, and is checked again
// by `--check`, so a phrase that reappears fails. A phrase found in no document
// is reported and exits 1: a typo slots nothing and must not read as done. It
// slots the whole sentence, including any evidence of the person's own in it.
// Nothing applies a phrase unless it is given.
//
// ## What it will not stage
//
// A letter with a paragraph that is only slots (a slot standing as a whole line
// is what an old exemplar taught the writer to copy), and any file the residue
// checks refuse: the employer's name or contact details, a token from the notes,
// a left-off block, an unfilled placeholder.
//
// ## `--check`, and the record it checks against
//
// `--check` re-reads a directory with the pipeline's own reader and runs those
// residue checks plus the record ones: every figure is in USER.md, resumes pass
// `resumeQualityProblems` and `resumeDocumentProblems`, letters pass
// `letterDocumentProblems`. It reads USER.md as it stands on the host it runs on.
// The workstation's copy was seven weeks behind the Pi's on 20 October 2026
// (no leave-off line, no language levels), so the authoritative run is on the
// Pi.
//
// The leave-off set it looks for is the union of the host's USER.md, `--leave-off`
// and the ids staging recorded in tokens.json, and it is printed every run. An
// empty union FAILS the run: a check with nothing to look for passes everything,
// which is the one thing it exists to prevent. (It used to warn and exit 0, and
// a JobAutoApp letter passed on a host whose USER.md had no leave-off line.)
//
// It writes only into `--out`, never into `profiles/`: installing is the
// person's act (CLAUDE.md: profiles/ is theirs).

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { extractNumbers } from "./sot.js";
import { loadProfileIndex, type ProfileIndex } from "./scoring/profile-index.js";
import { buildSignatures } from "./guardrail8.js";
import { removeLeftOffEntries } from "./refresh-resume-sections.js";
import { classifyRole } from "./role-families.js";
import { distinctiveTokens } from "./research-company.js";
import { exemplarLevelOf, parseExemplar, type ExemplarLevel } from "./ai/exemplars.js";
import { resumeQualityProblems } from "./land/resume-quality.js";
import { documentContext, letterDocumentProblems, resumeDocumentProblems } from "./land/document-quality.js";
import { figureKeys, letterNumberProblems, letterRecord } from "./land/letter-numbers.js";

/** The three things a sanitised document may leave in brackets. */
export const EMPLOYER_SLOT = "[Employer]";
export const TITLE_SLOT = "[the advertised title]";
export const FACT_SLOT = "[a recent fact about the employer, from its research notes]";
const KNOWN_SLOTS = [FACT_SLOT, TITLE_SLOT, EMPLOYER_SLOT];

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Sentences of a paragraph or a bullet. Every sentence of a sent document opens on a capital. */
function sentencesOf(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z[])/)
    .filter((s) => s.trim() !== "");
}

const matchers = new Map<string, RegExp>();

const FIGURE_START = /^(?:A\$|US\$|\$)?\d/;

/**
 * A token as a pattern: a figure on number boundaries, anything else on word
 * boundaries. A `token` that starts with a capital is a name and matches only as
 * written (the notes' "Graduate" is not the resume's "graduate"); a `phrase` is
 * a name of the employer or of a left-off block and matches in any case ("Hub24"
 * for "HUB24").
 */
function matcherFor(token: string, mode: "token" | "phrase"): RegExp {
  const key = `${mode}:${token}`;
  const cached = matchers.get(key);
  if (cached !== undefined) return cached;
  const body = escapeRegExp(token).replace(/\s+/g, "\\s+");
  const flags = mode === "token" && /^[A-Z]/.test(token) && !FIGURE_START.test(token) ? "" : "i";
  const re = FIGURE_START.test(token) ? new RegExp(`(?<![\\d.,])${body}(?!\\d)`, flags) : new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, flags);
  matchers.set(key, re);
  return re;
}

function carries(text: string, token: string): boolean {
  return matcherFor(token, "token").test(text);
}

function carriesPhrase(text: string, phrase: string): boolean {
  return matcherFor(phrase, "phrase").test(text);
}

function carriesAny(text: string, tokens: Iterable<string>, mode: "token" | "phrase" = "token"): boolean {
  for (const token of tokens) if (matcherFor(token, mode).test(text)) return true;
  return false;
}

/** The text with every [bracketed slot] blanked, so a slot's own words are never read as the document's. */
function withoutSlots(text: string): string {
  return text.replace(/\[[^\]]*\]/g, " ");
}

// ---------------------------------------------------------------------------
// What is foreign to the record
// ---------------------------------------------------------------------------

/** Lower-cased words of a text, hyphenated compounds both whole and in parts. */
function wordSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z0-9]+(?:-[a-z0-9]+)*/g)) {
    out.add(m[0]);
    if (m[0].includes("-")) for (const part of m[0].split("-")) out.add(part);
  }
  return out;
}

/** The word, or its singular or plural, is in the set. */
function inSet(set: ReadonlySet<string>, word: string): boolean {
  const w = word.toLowerCase();
  if (set.has(w) || set.has(`${w}s`) || set.has(`${w}es`)) return true;
  if (w.endsWith("es") && set.has(w.slice(0, -2))) return true;
  if (w.endsWith("s") && set.has(w.slice(0, -1))) return true;
  if (w.includes("-")) return w.split("-").every((part) => inSet(set, part));
  return false;
}

const NOT_NAMES = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

const WORD = /[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g;
const BOLD = /\*\*([^*]+)\*\*/g;
const FIGURE = /(?:A\$|US\$|\$)?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|trillion|thousand)\b|bn\b|%|[kKmM]\b)?/g;

/** One line of markdown as prose: code, link targets and list markers gone. */
function proseOf(line: string): string {
  return line
    .replace(/`[^`]*`/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*(?:[-*>]\s+|#+\s+|\d+[.)]\s+)/, "")
    .replace(/\*\*/g, "");
}

/** The company's own words: its brand always, any other distinctive word only if the record lacks it. */
function companyWords(company: string, known: ReadonlySet<string>, ordinary: ReadonlySet<string>): string[] {
  const words = company.split(/[^A-Za-z0-9]+/).filter((w) => w !== "");
  const distinctive = new Set(distinctiveTokens(company));
  const out: string[] = [];
  const brand = words.find((w) => w.length >= 2 && !["the", "a", "an"].includes(w.toLowerCase()));
  if (brand !== undefined) out.push(brand);
  for (const w of words) {
    if (w === brand || !distinctive.has(w.toLowerCase())) continue;
    if (!inSet(known, w) && !inSet(ordinary, w)) out.push(w);
  }
  return out;
}

/**
 * The words and figures that belong to one employer: its distinctive name words,
 * the capitalised names and the figures in the research notes (and the ad, when
 * given) that USER.md does not contain.
 *
 * A capital that only starts a sentence is grammar and is skipped; a title-case
 * word that appears in lower case elsewhere in the same text is an ordinary word;
 * a bold word on its own is a name whatever its case ("myhub"). Anything the
 * record uses is the person's own vocabulary, so a sentence carrying it stays.
 */
export function foreignTokens(researchNotesMd: string, company: string, sot: string, adText = ""): Set<string> {
  const known = wordSet(sot);
  const lowerSot = sot.toLowerCase();
  const found = new Set<string>();
  const add = (token: string): void => {
    if (![...found].some((f) => f.toLowerCase() === token.toLowerCase())) found.add(token);
  };

  // Words that are ordinary in a text: lower case somewhere outside a bold span.
  const ordinaryIn = (text: string): Set<string> => {
    const words = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
      for (const m of proseOf(line.replace(BOLD, " ")).matchAll(WORD)) if (/^[a-z]/.test(m[0])) words.add(m[0].toLowerCase());
    }
    return words;
  };
  const ordinaryNotes = ordinaryIn(researchNotesMd);
  const ordinaryAd = ordinaryIn(adText);
  for (const w of companyWords(company, known, new Set([...ordinaryNotes, ...ordinaryAd]))) add(w);

  for (const [text, ordinary] of [[researchNotesMd, ordinaryNotes], [adText, ordinaryAd]] as const) {
    const lines = text.split(/\r?\n/);
    const isOrdinary = (w: string): boolean => inSet(ordinary, w);
    for (const line of lines) {
      for (const m of line.matchAll(BOLD)) {
        const inner = m[1] ?? "";
        const words = inner.match(WORD) ?? [];
        const only = words[0];
        if (words.length === 1 && only !== undefined && only.length >= 3 && !NOT_NAMES.has(only.toLowerCase()) && !inSet(known, only) && !isOrdinary(only)) {
          add(only);
        }
      }
      const prose = proseOf(line);
      for (const m of prose.matchAll(WORD)) {
        const word = m[0];
        if (!/^[A-Z]/.test(word) || word.length < 2 || NOT_NAMES.has(word.toLowerCase())) continue;
        const before = prose.slice(0, m.index).replace(/[\s"'“”‘’([]+$/, "");
        if (before === "" || /[.!?]$/.test(before)) continue;
        if (inSet(known, word) || isOrdinary(word)) continue;
        add(word);
      }
      for (const m of prose.matchAll(FIGURE)) {
        const token = m[0].replace(/[,.]+$/, "").trim();
        const bare = token.replace(/[^0-9]/g, "");
        const marked = /[$%]|million|billion|trillion|thousand|bn$|[kKmM]$/.test(token) || token.includes(",") || bare.length >= 4;
        if (!marked || bare === "") continue;
        if (lowerSot.includes(token.toLowerCase()) || lowerSot.includes(token.toLowerCase().replace(/\s/g, ""))) continue;
        add(token);
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// The employer's name, the advertised title
// ---------------------------------------------------------------------------

/** The ways a letter writes the employer's name: the whole name, without a place, without "by ...", the brand. */
export function employerForms(company: string): string[] {
  const full = company.replace(/\s+/g, " ").trim();
  const noPlace = (full.split(",")[0] ?? full).trim();
  const noParent = (noPlace.split(/\s+by\s+/i)[0] ?? noPlace).trim();
  const brand = noParent.split(" ").find((w) => w.length >= 2 && !["the", "a", "an"].includes(w.toLowerCase())) ?? "";
  return [...new Set([full, noPlace, noParent, brand].filter((f) => f !== ""))].sort((a, b) => b.length - a.length);
}

function replaceEmployer(text: string, forms: readonly string[]): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const form of forms) {
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(form).replace(/\s+/g, "\\s+")}(?![A-Za-z0-9])`, "gi");
    out = out.replace(re, () => {
      count += 1;
      return EMPLOYER_SLOT;
    });
  }
  // "Summit Mortgages & Leasing" can match twice at once, as a whole and by its brand.
  out = out.replace(/\[Employer\](?:\s*(?:&|and|by)?\s*\[Employer\])+/g, EMPLOYER_SLOT);
  return { text: out, count };
}

/** The advertised title, but never the person's own job title: "worked as a Software Engineer" is theirs. */
function replaceTitle(text: string, title: string): { text: string; count: number } {
  if (title.trim() === "") return { text, count: 0 };
  const re = new RegExp(`(?<![A-Za-z0-9])(?<!\\b(?:as|was|am|a|an)\\s)${escapeRegExp(title.trim()).replace(/\s+/g, "\\s+")}(?![A-Za-z0-9])`, "gi");
  let count = 0;
  const out = text.replace(re, () => {
    count += 1;
    return TITLE_SLOT;
  });
  return { text: out, count };
}

/**
 * "I am applying for the <whatever the ad called it> role <where, which team, through what>."
 * keeps its shape and nothing else: the title is a slot and the rest is the ad's.
 */
function openingSentence(sentence: string): string | null {
  const m = /^I am applying for\s+(?:the\s+|an?\s+)?.+?\s+(role|position|program|programme|opportunity)\b/i.exec(sentence);
  return m === null ? null : `I am applying for the ${TITLE_SLOT} ${(m[1] ?? "role").toLowerCase()}.`;
}

// ---------------------------------------------------------------------------
// Letters
// ---------------------------------------------------------------------------

/** Whether a paragraph is nothing but slots (and the punctuation between them). */
function onlySlots(paragraph: string): boolean {
  if (!KNOWN_SLOTS.some((slot) => paragraph.includes(slot))) return false;
  let rest = paragraph;
  for (const slot of KNOWN_SLOTS) rest = rest.split(slot).join("");
  return rest.replace(/['’]s\b/g, "").replace(/[\s.,;:!?'’"()\-–—&]+/g, "") === "";
}

/** The positions of the paragraphs that are only slots. */
export function wholeParagraphSlots(paragraphs: readonly string[]): number[] {
  return paragraphs.flatMap((p, i) => (onlySlots(p) ? [i] : []));
}

export interface SanitisedLetter {
  paragraphs: string[];
  /** Names, titles, facts and openings replaced. */
  replaced: number;
  wholeParagraphSlots: number[];
}

/**
 * A sent letter made safe to show a writer. `drop` holds phrases of left-off
 * blocks: a sentence naming one is removed outright, never slotted, because it
 * is not an employer fact and a slot there would teach the writer to expect one.
 * `slot` holds phrases the person chose (`--slot`): a sentence carrying one
 * becomes the fact slot, in any case, exactly as a sentence carrying a foreign
 * token does. Employer facts that carry no token cannot be found mechanically,
 * so the person names them.
 */
export function sanitiseLetter(
  paragraphs: readonly string[],
  target: { company: string; title: string },
  foreign: ReadonlySet<string>,
  drop: ReadonlySet<string> = new Set<string>(),
  slot: ReadonlySet<string> = new Set<string>(),
): SanitisedLetter {
  const forms = employerForms(target.company);
  let replaced = 0;
  const out: string[] = [];
  paragraphs.forEach((paragraph, p) => {
    const kept: string[] = [];
    sentencesOf(paragraph).forEach((original, s) => {
      if (carriesAny(original, drop, "phrase")) {
        replaced += 1;
        return;
      }
      if (p === 0 && s === 0) {
        const opening = openingSentence(original);
        if (opening !== null) {
          replaced += 1;
          kept.push(opening);
          return;
        }
      }
      const named = replaceEmployer(original, forms);
      const titled = replaceTitle(named.text, target.title);
      replaced += named.count + titled.count;
      const aboutTheEmployer =
        /^(?:\[Employer\]|Your\b)/.test(titled.text.trimStart()) ||
        carriesAny(withoutSlots(titled.text), foreign) ||
        carriesAny(withoutSlots(titled.text), slot, "phrase");
      if (aboutTheEmployer) {
        replaced += 1;
        if (kept[kept.length - 1] !== FACT_SLOT) kept.push(FACT_SLOT);
        return;
      }
      kept.push(titled.text);
    });
    const text = kept.join(" ").trim();
    if (text !== "") out.push(text);
  });
  return { paragraphs: out, replaced, wholeParagraphSlots: wholeParagraphSlots(out) };
}

// ---------------------------------------------------------------------------
// Resumes
// ---------------------------------------------------------------------------

/** The phrases that name the left-off blocks: the placement check's signatures. */
export function leftOffPhrases(index: Pick<ProfileIndex, "blocks" | "leaveOff">, extra: ReadonlySet<string> = new Set<string>()): string[] {
  const signatures = buildSignatures(index.blocks);
  return [...new Set([...index.leaveOff, ...extra])].flatMap((id) => [...(signatures.get(id) ?? [])]);
}

const SECTION_HEADING = /^[A-Z][A-Z &/]{2,}$/;

/**
 * A sent resume made safe: the entries for left-off blocks removed (the record's
 * ids and any the caller adds), then any sentence in a bullet or the summary that
 * names a left-off block, carries a foreign token or carries a phrase the person
 * chose to slot out. Name, headline, contact line, entry headings, EDUCATION and
 * SKILLS are never touched.
 */
export function sanitiseResume(
  text: string,
  index: Pick<ProfileIndex, "blocks" | "leaveOff">,
  foreign: ReadonlySet<string>,
  extraLeaveOff: ReadonlySet<string> = new Set<string>(),
  slot: ReadonlySet<string> = new Set<string>(),
): string {
  const effective = { blocks: index.blocks, leaveOff: new Set([...index.leaveOff, ...extraLeaveOff]) };
  const lines = removeLeftOffEntries(text.replace(/\r\n/g, "\n").split("\n"), effective).lines;
  const phrases = leftOffPhrases(index, extraLeaveOff);
  let section = "";
  const out: string[] = [];
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (SECTION_HEADING.test(trimmed)) section = trimmed;
    const bullet = /^\s*[-*•]\s+/.test(line);
    if (i < 3 || trimmed === "" || SECTION_HEADING.test(trimmed) || !(bullet || section === "PROFESSIONAL SUMMARY")) {
      out.push(line);
      return;
    }
    const prefix = /^(\s*(?:[-*•]\s+)?)/.exec(line)?.[1] ?? "";
    const sentences = sentencesOf(line.slice(prefix.length));
    const kept = sentences.filter((s) => !carriesAny(s, foreign) && !carriesAny(s, phrases, "phrase") && !carriesAny(s, slot, "phrase"));
    if (kept.length === sentences.length) out.push(line);
    else if (kept.length > 0) out.push(`${prefix}${kept.join(" ")}`);
  });
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

export interface CheckContext {
  /** USER.md as it stands on the host running the check. */
  sot: string;
  index: ProfileIndex;
  /** The leave-off ids in force: the record's, plus any the caller was told. */
  leaveOff: ReadonlySet<string>;
  /** Every way an employer's name may be written, for every employer staged. */
  employers: readonly string[];
  /** The tokens recorded for this one file. */
  tokens: readonly string[];
  /** Phrases the person chose to slot out (`--slot`), for every file. Absent means none. */
  slots?: readonly string[];
}

export interface Findings {
  /** Something that must not be in an exemplar whatever the record says. */
  residue: string[];
  /** Something the record, or a door, refuses. */
  record: string[];
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\(0\d\)|\b0\d)[\s-]?\d{4}[\s-]?\d{4}\b|\b04\d{2}[\s-]?\d{3}[\s-]?\d{3}\b|\b1[38]00[\s-]?\d{3}[\s-]?\d{3}\b|\+\d{1,3}[\s-]?\d[\d\s-]{7,}\d/g;
const WEB =
  /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|ai|co|au|nz|uk)(?:\.[a-z]{2})?(?:\/[^\s,;)]*)?/gi;
const STREET =
  /\b\d{1,4}[A-Za-z]?\s+(?:[A-Z][a-z]+\s+){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Place|Pl|Lane|Ln|Highway|Hwy|Boulevard|Blvd|Parade|Pde|Court|Ct|Crescent|Cres)\b|\b(?:Level|Suite|Unit)\s+\d+\b|\bPO Box \d+\b/g;

function contactDetails(body: string, sotLower: string): string[] {
  const found: string[] = [];
  for (const re of [EMAIL, PHONE, WEB, STREET]) {
    for (const m of body.matchAll(re)) {
      const detail = m[0].replace(/[.,;:]+$/, "");
      if (!sotLower.includes(detail.toLowerCase())) found.push(detail);
    }
  }
  return [...new Set(found)];
}

/**
 * Whether `out` is the profiles directory or anywhere inside it: under the
 * profiles root this install reads, or under any directory named "profiles".
 *
 * Final review B, finding 8 (22 October 2026): the guard was a pattern wanting
 * a separator after "profiles", so "--out <root>/profiles" passed it and the
 * tool wrote tokens.json and its .txt files into the profiles root. Measured as
 * a path relative to the root, and as path segments, so neither spelling
 * matters.
 */
export function insideProfiles(out: string, profilesRoot: string): boolean {
  const target = resolve(out);
  const rel = relative(resolve(profilesRoot), target);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return true;
  return target.split(/[\\/]/).some((segment) => segment.toLowerCase() === "profiles");
}

/** Paragraphs of a staged letter: blank-line separated. */
function paragraphsOf(body: string): string[] {
  return body.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
}

/** What must not be in an exemplar whatever the record says. */
export function residueFindings(kind: "letter" | "resume", body: string, ctx: CheckContext): string[] {
  const residue: string[] = [];

  for (const employer of ctx.employers) {
    if (carriesPhrase(body, employer)) residue.push(`names an employer ("${employer}")`);
  }
  for (const token of ctx.tokens) {
    if (carries(body, token)) residue.push(`still carries "${token}", which belongs to the employer's notes or ad`);
  }
  const phrases = leftOffPhrases(ctx.index, ctx.leaveOff);
  for (const phrase of phrases) {
    if (carriesPhrase(body, phrase)) residue.push(`names a left-off block ("${phrase}")`);
  }
  for (const phrase of ctx.slots ?? []) {
    if (carriesPhrase(body, phrase)) residue.push(`still carries a phrase you slotted out ("${phrase}")`);
  }
  for (const bracket of body.matchAll(/\[[^\]]*\]/g)) {
    if (!KNOWN_SLOTS.includes(bracket[0])) residue.push(`has an unfilled placeholder ${bracket[0]}`);
  }
  if (kind === "letter") {
    for (const i of wholeParagraphSlots(paragraphsOf(body))) residue.push(`paragraph ${String(i + 1)} is only a slot, a whole line for the writer to copy`);
  } else {
    body.split("\n").forEach((line, i) => {
      if (onlySlots(line.trim())) residue.push(`line ${String(i + 1)} is a placeholder line: it is only a slot`);
    });
  }
  for (const detail of contactDetails(body, ctx.sot.toLowerCase())) residue.push(`has a contact detail the record does not hold ("${detail}")`);
  return residue;
}

/** What the record, or a door a landed document passes, refuses: every figure, then the prose checks. */
export function recordFindings(kind: "letter" | "resume", body: string, ctx: CheckContext): string[] {
  const record: string[] = [];
  if (kind === "letter") {
    // A letter's figures as the letter door reads them (land/letter-numbers.ts,
    // final review B, round 3): an exemplar the writer imitates must hold no
    // figure the door would refuse. Its employer and title are slots, so no
    // sentence names an employer here.
    record.push(...letterNumberProblems(paragraphsOf(body), { record: letterRecord(ctx.sot, ctx.index.blocks), title: figureKeys(""), employer: "" }));
  } else {
    const recorded = extractNumbers(ctx.sot);
    for (const value of extractNumbers(body)) {
      if (!recorded.has(value)) record.push(`"${value}" is not in USER.md`);
    }
  }
  const docs = documentContext(ctx.sot, ctx.index.blocks);
  if (kind === "letter") {
    // Its own three slots are what a staged exemplar is made of; any other
    // bracket is a residue finding above.
    record.push(...letterDocumentProblems(paragraphsOf(body), docs, "", { missing: [], slots: KNOWN_SLOTS }));
  } else {
    record.push(...resumeQualityProblems(body, ctx.index.blocks));
    record.push(...resumeDocumentProblems(body, docs, body.split("\n")[1] ?? ""));
  }
  return record;
}

/** Residue and record findings for one staged body. */
export function exemplarFindings(kind: "letter" | "resume", body: string, ctx: CheckContext): Findings {
  return { residue: residueFindings(kind, body, ctx), record: recordFindings(kind, body, ctx) };
}

/** Every finding as a line, residue first. */
export function exemplarProblems(kind: "letter" | "resume", body: string, ctx: CheckContext): string[] {
  const f = exemplarFindings(kind, body, ctx);
  return [...f.residue, ...f.record];
}

// ---------------------------------------------------------------------------
// Staging
// ---------------------------------------------------------------------------

interface SentLetter {
  company: string;
  job_title: string;
  date: string;
  paragraphs: string[];
}

function readSentLetter(raw: string): SentLetter | null {
  const data: unknown = JSON.parse(raw);
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const { company, job_title: title, date, paragraphs } = record;
  if (typeof company !== "string" || typeof title !== "string" || typeof date !== "string") return null;
  if (!Array.isArray(paragraphs) || paragraphs.length === 0 || !paragraphs.every((p) => typeof p === "string" && p.trim() !== "")) return null;
  return { company, job_title: title, date, paragraphs: paragraphs as string[] };
}

/** The family and level a staged document is labelled with, by the rules the pipeline picks with. */
export function exemplarKeys(title: string, company: string, ad: string): { family: string; level: ExemplarLevel } {
  const role = classifyRole(title, company, ad);
  return { family: role.programme || role.family === null ? "general" : role.family.id, level: exemplarLevelOf(role) };
}

export interface StagedEntry {
  file: string;
  kind: "letter" | "resume";
  family: string;
  level: ExemplarLevel;
}

export interface Refusal {
  folder: string;
  kind: "letter" | "resume" | "folder";
  reason: string;
}

export interface FolderReport {
  folder: string;
  foreign: string[];
}

export interface StageReport {
  staged: StagedEntry[];
  refused: Refusal[];
  folders: FolderReport[];
  leaveOff: string[];
  leaveOffPhrases: string[];
  /** The phrases the person chose to slot out. */
  slots: string[];
  /** Chosen phrases that no document carried: a typo slots nothing and must not read as done. */
  unmatchedSlots: string[];
}

interface TokensFile {
  version: 1;
  leaveOff: string[];
  employers: string[];
  /** Phrases the person chose to slot out; every file is checked against them. */
  slots: string[];
  files: Record<string, { tokens: string[] }>;
}

export interface StageOptions {
  from: string;
  folders: string[];
  out: string;
  sot: string;
  index: ProfileIndex;
  extraLeaveOff: ReadonlySet<string>;
  /** Phrases to slot out of every document (`--slot`), already through `readSlots`. */
  slots?: readonly string[];
}

async function textOf(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function header(kind: "letter" | "resume", family: string, level: ExemplarLevel, source: string): string {
  return `family: ${family}\nkind: ${kind}\nlevel: ${level}\nsource: ${source}\n---\n`;
}

/** Stage each folder's sent letter and resume into `out`. */
export async function stageFolders(options: StageOptions): Promise<StageReport> {
  const { from, folders, out, sot, index, extraLeaveOff } = options;
  const slots = options.slots ?? [];
  const slotSet = new Set(slots);
  const matchedSlots = new Set<string>();
  const leaveOff = new Set([...index.leaveOff, ...extraLeaveOff]);
  const phrases = leftOffPhrases(index, extraLeaveOff);
  const report: StageReport = {
    staged: [],
    refused: [],
    folders: [],
    leaveOff: [...leaveOff],
    leaveOffPhrases: phrases,
    slots: [...slots],
    unmatchedSlots: [],
  };
  const tokensFile: TokensFile = { version: 1, leaveOff: [...leaveOff], employers: [], slots: [...slots], files: {} };
  const perFamily = new Map<string, number>();
  await mkdir(out, { recursive: true });

  for (const folder of folders) {
    const dir = join(from, folder);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      report.refused.push({ folder, kind: "folder", reason: "the folder cannot be read" });
      continue;
    }
    const letterName = names.find((n) => /^Sam-Example-Cover-Letter-.*\.json$/i.test(n)) ?? names.find((n) => /Cover-Letter.*\.json$/i.test(n));
    const resumeName = names.find((n) => /\.txt$/i.test(n) && /^Sam-Example-(?!Cover-Letter)/i.test(n));
    if (letterName === undefined) {
      report.refused.push({ folder, kind: "folder", reason: "no sent letter (a Cover-Letter .json) in the folder" });
      continue;
    }
    let sent: SentLetter | null = null;
    try {
      sent = readSentLetter(await readFile(join(dir, letterName), "utf8"));
    } catch {
      sent = null;
    }
    if (sent === null) {
      report.refused.push({ folder, kind: "folder", reason: `${letterName} is not a sent letter (company, job_title, date and paragraphs)` });
      continue;
    }
    const notes = (await textOf(join(dir, "Research notes.md"))) ?? "";
    const ad = (await textOf(join(dir, "JD.txt"))) ?? "";
    const foreign = foreignTokens(notes, sent.company, sot, ad);
    report.folders.push({ folder, foreign: [...foreign] });

    const forms = employerForms(sent.company);
    tokensFile.employers.push(...forms);
    const { family, level } = exemplarKeys(sent.job_title, sent.company, ad === "" ? sent.job_title : ad);
    const n = (perFamily.get(family) ?? 0) + 1;
    perFamily.set(family, n);
    const title = replaceEmployer(sent.job_title, forms).text.replace(new RegExp(escapeRegExp(EMPLOYER_SLOT), "g"), " ").replace(/\s+/g, " ").replace(/^[\s-]+|[\s-]+$/g, "");
    const source = `${title === "" ? "role" : title} application, sent ${sent.date}`;
    const ctxFor = (tokens: string[]): CheckContext => ({ sot, index, leaveOff, employers: forms, tokens, slots });

    const put = async (kind: "letter" | "resume", body: string): Promise<void> => {
      const file = `${kind}-${family}-${String(n)}.txt`;
      const tokens = [...foreign];
      const found = residueFindings(kind, body, ctxFor(tokens));
      if (found.length > 0) {
        report.refused.push({ folder, kind, reason: found.join("; ") });
        return;
      }
      await writeFile(join(out, file), `${header(kind, family, level, source)}${body.trim()}\n`, "utf8");
      tokensFile.files[file] = { tokens };
      report.staged.push({ file, kind, family, level });
    };

    const resumeText = resumeName === undefined ? null : await readFile(join(dir, resumeName), "utf8");
    for (const slot of slots) {
      if (carriesPhrase(`${sent.paragraphs.join("\n")}\n${resumeText ?? ""}`, slot)) matchedSlots.add(slot);
    }

    const letter = sanitiseLetter(sent.paragraphs, { company: sent.company, title: sent.job_title }, foreign, new Set(phrases), slotSet);
    await put("letter", letter.paragraphs.join("\n\n"));

    if (resumeText === null) {
      report.refused.push({ folder, kind: "resume", reason: "no sent resume (.txt) in the folder" });
    } else {
      await put("resume", sanitiseResume(resumeText, index, foreign, extraLeaveOff, slotSet));
    }
  }
  report.unmatchedSlots = slots.filter((slot) => !matchedSlots.has(slot));
  tokensFile.employers = [...new Set(tokensFile.employers)];
  await writeFile(join(out, "tokens.json"), `${JSON.stringify(tokensFile, null, 2)}\n`, "utf8");
  return report;
}

export interface FileResult extends Findings {
  file: string;
}

export interface CheckReport {
  files: FileResult[];
  /** Problems with the directory itself: nothing to check, or nothing to check it with. */
  problems: string[];
  /** Files with a finding, plus the directory's own problems. */
  failed: number;
  /** The leave-off ids in force: the record's, the caller's and the ones staging recorded. */
  leaveOff: string[];
  /** The ids staging recorded in tokens.json. */
  stagedLeaveOff: string[];
  /** The slotted phrases checked: the ones staging recorded and any given at check time. */
  slots: string[];
}

export interface CheckOptions {
  sot: string;
  index: ProfileIndex;
  extraLeaveOff: ReadonlySet<string>;
  /** Phrases given at check time, beside the ones staging recorded. */
  extraSlots?: readonly string[];
}

function readTokensFile(raw: string): TokensFile | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const { employers, files, leaveOff, slots } = data as Partial<TokensFile>;
    if (!Array.isArray(employers) || typeof files !== "object" || files === null) return null;
    // A tokens.json written before slots existed has none; that is no slots, not a broken file.
    return { version: 1, employers, files, leaveOff: Array.isArray(leaveOff) ? leaveOff : [], slots: Array.isArray(slots) ? slots : [] };
  } catch {
    return null;
  }
}

/**
 * Check a staged directory. Nothing to check, nothing recorded to check it with,
 * or nothing to look for is a failure, not a pass.
 *
 * The leave-off set is the union of three: the host's USER.md, the ids the
 * caller was told, and the ids staging recorded in tokens.json. The third means
 * a host whose copy of USER.md lacks the line (the workstation's did on 20
 * October 2026) still refuses a left-off block, and a Pi restored from an older
 * USER.md cannot reopen it. An empty union fails: a clean letter proves nothing
 * when nothing was looked for, which is the vacuous pass docs/checks.md names.
 */
export async function checkStagedDir(dir: string, options: CheckOptions): Promise<CheckReport> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".txt")).sort();
  const rawTokens = await textOf(join(dir, "tokens.json"));
  const tokens = rawTokens === null ? null : readTokensFile(rawTokens);
  const stagedLeaveOff = tokens?.leaveOff ?? [];
  const leaveOff = new Set([...options.index.leaveOff, ...options.extraLeaveOff, ...stagedLeaveOff]);
  const slots = [...new Set([...(tokens?.slots ?? []), ...(options.extraSlots ?? [])])];
  const report: CheckReport = { files: [], problems: [], failed: 0, leaveOff: [...leaveOff], stagedLeaveOff: [...stagedLeaveOff], slots };

  if (names.length === 0) report.problems.push("no exemplar files (.txt) to check");
  if (rawTokens === null) {
    report.problems.push("tokens.json is missing: without the tokens staging recorded, the check cannot see an employer detail");
  } else if (tokens === null) {
    report.problems.push("tokens.json cannot be read: it is not the file staging writes");
  }
  if (leaveOff.size === 0) {
    report.problems.push(
      "the leave-off set is empty (nothing in USER.md, nothing told with --leave-off, nothing recorded in tokens.json): " +
        "the check cannot refuse a left-off block, so it does not pass",
    );
  } else if (leftOffPhrases(options.index, leaveOff).length === 0) {
    report.problems.push(
      `the leave-off ids (${[...leaveOff].join(", ")}) name no block with a phrase to look for, so the check could not refuse one`,
    );
  }

  for (const name of names) {
    const parsed = parseExemplar(await readFile(join(dir, name), "utf8"), name);
    if (parsed === null) {
      report.files.push({ file: name, residue: ["does not parse: it needs a header with kind (letter or resume) and a known level"], record: [] });
      continue;
    }
    const recorded = tokens?.files[name];
    const result: FileResult = { file: name, residue: [], record: [] };
    if (tokens !== null && recorded === undefined) result.residue.push("has no entry in tokens.json");
    const found = exemplarFindings(parsed.kind, parsed.text, {
      sot: options.sot,
      index: options.index,
      leaveOff,
      employers: tokens?.employers ?? [],
      tokens: recorded?.tokens ?? [],
      slots,
    });
    result.residue.push(...found.residue);
    result.record.push(...found.record);
    report.files.push(result);
  }
  report.failed = report.files.filter((f) => f.residue.length > 0 || f.record.length > 0).length + report.problems.length;
  return report;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function valueOf(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

/** Every value of a repeatable flag: `--slot a --slot b`. */
function valuesOf(args: string[], flag: string): string[] {
  const out: string[] = [];
  args.forEach((arg, i) => {
    if (arg === flag) out.push(args[i + 1] ?? "");
  });
  return out;
}

/** The shortest phrase `--slot` accepts: shorter ones slot every sentence that happens to carry the letters. */
const MIN_SLOT_LENGTH = 4;

/**
 * The phrases a person chose to slot out, trimmed and de-duplicated without
 * regard to case. A phrase too short to mean anything is refused rather than
 * dropped: a dropped phrase is a sentence the person believes is gone.
 */
export function readSlots(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of raw) {
    const phrase = entry.replace(/\s+/g, " ").trim();
    if (phrase.length < MIN_SLOT_LENGTH) {
      throw new Error(`--slot "${entry}" is too short (under ${String(MIN_SLOT_LENGTH)} characters): it would slot every sentence that carries those letters`);
    }
    if (!out.some((p) => p.toLowerCase() === phrase.toLowerCase())) out.push(phrase);
  }
  return out;
}

function blockIds(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s !== "")
      .map((s) => (s.startsWith("block:") ? s : `block:${s}`)),
  );
}

function describeLeaveOff(index: ProfileIndex, extra: ReadonlySet<string>, staged: readonly string[] = []): string {
  const union = new Set([...extra, ...staged]);
  const phrases = leftOffPhrases(index, union);
  const told = [...extra].filter((id) => !index.leaveOff.has(id));
  return (
    `leave-off: ${String(index.leaveOff.size)} block(s) in the record` +
    `${index.leaveOff.size > 0 ? ` (${[...index.leaveOff].join(", ")})` : ""}` +
    `, ${String(told.length)} more told by --leave-off${told.length > 0 ? ` (${told.join(", ")})` : ""}` +
    `${staged.length > 0 ? `, ${String(staged.length)} recorded when staged (${staged.join(", ")})` : ""}` +
    `; ${String(phrases.length)} phrase(s) name them`
  );
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const profile = await loadProfile();
  const sot = await readFile(profile.sotPath, "utf8");
  const index = await loadProfileIndex(profile.sotPath);
  const extraLeaveOff = blockIds(valueOf(args, "--leave-off"));
  const where = `[${profile.slug}]`;
  let slots: string[];
  try {
    slots = readSlots(valuesOf(args, "--slot"));
  } catch (err: unknown) {
    console.error(`stage-exemplars: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }

  const checkDir = valueOf(args, "--check");
  if (checkDir !== undefined) {
    const report = await checkStagedDir(resolve(checkDir), { sot, index, extraLeaveOff, extraSlots: slots });
    console.log(
      `check-exemplars ${where}: ${String(report.files.length)} file(s) in ${resolve(checkDir)}; ` +
        `${describeLeaveOff(index, extraLeaveOff, report.stagedLeaveOff)}; ${String(report.slots.length)} slotted phrase(s) checked`,
    );
    for (const p of report.problems) console.log(`  FAIL  ${p}`);
    for (const f of report.files) {
      const bad = f.residue.length + f.record.length;
      console.log(`  ${bad === 0 ? "PASS" : "FAIL"}  ${f.file}`);
      for (const p of f.residue) console.log(`          staging  ${p}`);
      for (const p of f.record) console.log(`          record   ${p}`);
    }
    const passed = report.files.filter((f) => f.residue.length === 0 && f.record.length === 0).length;
    console.log(`check-exemplars ${where}: ${String(passed)} passed, ${String(report.failed)} failed`);
    if (report.failed > 0) process.exit(1);
    return;
  }

  const from = valueOf(args, "--from");
  const folders = (valueOf(args, "--folders") ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
  const out = valueOf(args, "--out");
  if (from === undefined || out === undefined || folders.length === 0) {
    console.error('usage: npx tsx src/stage-exemplars.ts --profile <slug> --from "<Applications dir>" --folders A,B,"C D" --out <dir> [--leave-off block:id] [--slot "<phrase>" ...]');
    console.error('       npx tsx src/stage-exemplars.ts --profile <slug> --check <dir> [--leave-off block:id] [--slot "<phrase>" ...]');
    process.exit(2);
  }
  if (insideProfiles(out, dirname(dirname(profile.sotPath)))) {
    console.error("stage-exemplars: --out is inside profiles/, which is the person's. Stage elsewhere; installing is theirs to do.");
    process.exit(2);
  }
  console.log(`stage-exemplars ${where}: ${describeLeaveOff(index, extraLeaveOff)}`);
  if (leftOffPhrases(index, extraLeaveOff).length === 0) {
    console.log("  warning: no leave-off phrase to remove. A left-off block cannot be found, so none will be removed, and --check will fail for want of anything to look for.");
  }
  const report = await stageFolders({ from: resolve(from), folders, out: resolve(out), sot, index, extraLeaveOff, slots });
  for (const f of report.folders) {
    console.log(`  ${f.folder}: ${String(f.foreign.length)} foreign token(s): ${f.foreign.join(", ")}`);
  }
  for (const s of report.staged) console.log(`  staged   ${s.file}  (${s.family}, ${s.level})`);
  for (const r of report.refused) console.log(`  REFUSED  ${r.folder} ${r.kind}: ${r.reason}`);
  for (const slot of report.slots) {
    console.log(`  slot     "${slot}": ${report.unmatchedSlots.includes(slot) ? "FOUND IN NO DOCUMENT, so it slotted nothing" : "slotted where found"}`);
  }
  console.log(
    `stage-exemplars ${where}: ${String(report.staged.length)} file(s) staged in ${resolve(out)}, ${String(report.refused.length)} refused. ` +
      "Nothing was installed: copy them into profiles/<slug>/exemplars/ yourself once --check passes where the live USER.md is.",
  );
  if (report.staged.length === 0 || report.unmatchedSlots.length > 0) process.exit(1);
}

// Only when run as a CLI, so the functions above can be imported by tests.
if (/[\\/]stage-exemplars\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("stage-exemplars failed:", err);
    process.exit(1);
  });
}
