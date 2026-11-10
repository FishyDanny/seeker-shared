// The Source of Truth, read as data rather than as prose.
//
// `sot.ts` already splits USER.md into blocks so the validator can check
// citations. This goes one level further and reads the fields inside a block —
// Role, Stack, Tags, Metrics — because the deterministic scorer has to do
// mechanically what the model did by reading: decide which blocks a given ad is
// about, and quote them without rewriting them.
//
// Block splitting is deliberately delegated to `sot.ts` rather than reimplemented.
// Two parsers that disagree about where a block ends would mean the validator
// checking one thing and the scorer citing another, which is precisely the class
// of bug the audit trail exists to make impossible.

import { readFile } from "node:fs/promises";
import { loadBlocks } from "../sot.js";
import type { LexiconEntry } from "./lexicon.js";
import { buildAliasIndex, matchHaystacks, META_TAGS } from "./lexicon.js";
import { contentWords } from "./requirements.js";

/**
 * Where a block may appear in a resume.
 *
 * Guardrail 8: placement is itself a claim. Coursework under EXPERIENCE reads as
 * employment even when every fact inside the block is true, so this is never
 * inferred from the wording of a Role line — it is declared or it is absent, and
 * an absent one means the block is not placed at all.
 */
export type ResumeSection = "experience" | "projects" | "leadership";

export interface IndexedBlock {
  id: string;
  available: boolean;
  placeholders: string[];
  /** The `Role:` line, verbatim. */
  role: string;
  /** A trailing date range read off the Role line, e.g. "Sep 2025 – Dec 2025". */
  period: string;
  /** Achievement sentences, verbatim from `Metrics`. Never rewritten. */
  metrics: string[];
  tags: string[];
  stack: string[];
  /** Canonical lexicon terms this block supports, from its tags and stack. */
  terms: Set<string>;
  /** Declared section, or null when the block declares none. */
  section: ResumeSection | null;
  /** How the section was established, for the report. */
  sectionSource: "id-prefix" | "declared" | "undeclared";
  text: string;
}

export interface ProfileIndex {
  name: string;
  /** Line 3 of a resume body. Verbatim where USER.md states one. */
  contactLine: string;
  contactLineSource: "verbatim" | "composed" | "missing";
  blocks: IndexedBlock[];
  /** Canonical terms the profile can evidence, to the blocks that back them. */
  vocabulary: Map<string, string[]>;
  /** Profile-specific terms to extend the general lexicon with. */
  extraLexicon: LexiconEntry[];
  /**
   * The EDUCATION section's lines, verbatim. Empty when USER.md has none. This
   * is the academic record, shown to a scorer as evidence; it is not what a
   * resume prints. See `resumeEducation`.
   */
  education: string[];
  /** What a resume's EDUCATION block carries: see readResumeEducation. */
  resumeEducation: string[];
  /**
   * Content words of the profile's stated `Target roles:` line.
   *
   * Read from USER.md rather than hardcoded, because it is the operator's own
   * statement of what they are looking for, and it turned out to be one of the
   * strongest signals available: whether an ad's title is the kind of role the
   * profile is aimed at predicts the model's score better than any single skill.
   */
  targetRoleWords: Set<string>;
  /** The `Seniority:` line, verbatim, for the report. */
  seniority: string;
  /**
   * A professional summary the operator authored, verbatim. Empty when USER.md
   * states none — the resume builder omits the section rather than composing one.
   * Read by its exact label, so a `Resume summary, for ... roles:` line written
   * above it is never mistaken for it.
   */
  resumeSummary: string;
  /** `Resume summary, for non-technical roles:` verbatim, or empty. */
  resumeSummaryNonTechnical: string;
  /**
   * Every `Resume summary, for <kind> roles:` line, verbatim, keyed by <kind>
   * lower-cased ("software", "data", "client", "non-technical"). Danny wrote one
   * per field on 16 October 2026; resumeSummaryFor chooses among them.
   */
  resumeSummaries: Map<string, string>;
  /**
   * Every `Motivation, for <kind> roles:` line, verbatim, keyed the same way.
   * Read here for the letter writer; nothing on the resume path uses it.
   */
  motivations: Map<string, string>;
  /** `Resume headline, general:` verbatim, or empty. See resumeHeadline in resume.ts. */
  resumeHeadline: string;
  /**
   * Block ids on the `Leave off resumes and letters:` line. Such a block stays in
   * the record (a form may still ask about it) but is never handed to a writer,
   * selected by a scorer, or allowed through a door on a document.
   */
  leaveOff: Set<string>;
  /** `## Resume Education` verbatim, or empty when USER.md has none. */
  ownResumeEducation: string[];
  /** What a per-role EDUCATION block is chosen from. See resumeEducationFor. */
  educationParts: EducationParts;
}

const SECTION_BY_PREFIX: Record<string, ResumeSection> = {
  work: "experience",
  study: "projects",
  extracurricular: "leadership",
};

const DECLARED_SECTIONS = new Set<string>(["experience", "projects", "leadership"]);

/** Read `- Key: value`, including its wrapped continuation lines. */
function field(text: string, key: string): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) =>
    new RegExp(`^\\s*[-*]\\s*\\*{0,2}${key}\\b[^:]*:`, "i").test(l),
  );
  if (start === -1) return "";

  const first = lines[start].replace(/^\s*[-*]\s*\*{0,2}[^:]*:\s*/, "");
  const parts = [first];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    // A continuation is an indented line that does not begin a new field.
    if (/^\s*[-*]\s/.test(line) || line.trim() === "" || /^#{1,6}\s/.test(line)) break;
    if (!/^\s+/.test(line)) break;
    parts.push(line.trim());
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * A `- Key: value` field whose label is exactly `key`, with continuations.
 *
 * `field` matches a label that merely starts with the key, so `field(md,
 * "Resume summary")` returned whichever of `Resume summary:` and `Resume
 * summary, for software roles:` came first in the file.
 */
function exactField(markdown: string, key: string): string {
  return allFields(markdown).find((f) => f.key.toLowerCase() === key.toLowerCase())?.value ?? "";
}

/** Every `- <label>, for <kind> roles: value`, keyed by <kind> lower-cased. The first wins. */
function perRoleFields(markdown: string, label: string): Map<string, string> {
  const pattern = new RegExp(`^${label},\\s*for\\s+(.+?)\\s+roles$`, "i");
  const out = new Map<string, string>();
  for (const { key, value } of allFields(markdown)) {
    const kind = pattern.exec(key)?.[1]?.trim().toLowerCase();
    if (kind !== undefined && value !== "" && !out.has(kind)) out.set(kind, value);
  }
  return out;
}

/**
 * The titles the person has held: the title part of each paid role's Role line
 * ("Software Engineer" from "Software Engineer — Acme (Acme Group), Homebush
 * NSW"), each once, in the order the blocks are written. Only available
 * experience blocks: a project or a society is not a title anybody employed
 * them under, and a block still holding a placeholder is not ready.
 *
 * Read by `resumeHeadline`, so line 2 of a resume is a title the record holds
 * (guardrail 6) and never the ad's.
 */
export function heldTitles(index: Pick<ProfileIndex, "blocks">): string[] {
  const titles: string[] = [];
  for (const block of index.blocks) {
    if (block.section !== "experience" || !block.available) continue;
    // The trailing date goes first: "Developer (Jan 2022 - Dec 2022)" holds a
    // dash of its own. Any other parenthesis is part of the title and stays: a
    // "Software Engineer (Intern)" is not a "Software Engineer", and line 2
    // printing the shorter one would promote the role (guardrail 6).
    const title = (block.role.replace(TRAILING_DATES, "").split(/\s[—–-]\s/)[0] ?? "").replace(/\s+/g, " ").trim();
    if (title !== "" && !titles.includes(title)) titles.push(title);
  }
  return titles;
}

/** A trailing parenthesis that is a date range: it holds a year, or says present or current. */
const TRAILING_DATES = /\s*\((?=[^()]*(?:\b(?:19|20)\d{2}\b|\b(?:present|current)\b))[^()]*\)\s*$/i;

/**
 * Every summary the person has recorded, verbatim: the general `Resume summary:`
 * and each `Resume summary, for <kind> roles:`. A summary written for one role
 * may rest on these, as on the blocks it draws on.
 */
export function recordedSummaries(markdown: string): string[] {
  return [exactField(markdown, "Resume summary"), ...perRoleFields(markdown, "Resume summary").values()].filter((s) => s !== "");
}

/**
 * The block ids on `- Leave off resumes and letters:`.
 *
 * Danny, 16 October 2026: "`block:jobautoapp`. Decided by Danny on 16 October
 * 2026: ..." -- the ids are followed by prose, so ids are read as `block:` tokens.
 * A line naming bare ids instead ("jobautoapp, tft-ai") is read up to its first
 * sentence break. An id that matches no block is reported by readiness.ts.
 */
export function readLeaveOff(markdown: string): Set<string> {
  const value = exactField(markdown, "Leave off resumes and letters");
  const ids = new Set([...value.matchAll(/\bblock:[a-z0-9][a-z0-9_-]*/gi)].map((m) => m[0].toLowerCase()));
  if (ids.size > 0 || value === "") return ids;
  for (const raw of (value.split(/\.\s/)[0] ?? "").split(/[,;]/)) {
    const id = raw.trim().replace(/^`|`\.?$/g, "").replace(/\.$/, "");
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(id)) ids.add(`block:${id.toLowerCase()}`);
  }
  return ids;
}

/**
 * Which recorded summary a resume for this role carries.
 *
 * The one written for the role's family when USER.md has it (`Resume summary,
 * for data roles:`); otherwise the general one on a technical role, as
 * technicalSummaryFits decides; otherwise the non-technical one, which may be
 * empty, and an empty summary means the section is left off. A family this file
 * has never heard of (a new one in role-families.ts) is looked up by its id like
 * any other and falls through the same way.
 */
export function resumeSummaryFor(
  index: Pick<ProfileIndex, "resumeSummary" | "resumeSummaries">,
  role: { family: string | null; technical: boolean },
): string {
  const own = role.family === null ? undefined : index.resumeSummaries.get(role.family.toLowerCase());
  if (own !== undefined) return own;
  if (role.technical) return index.resumeSummary;
  return index.resumeSummaries.get("non-technical") ?? "";
}

/** Every `- Key: value` entry in a block, with continuations folded in. */
function allFields(text: string): Array<{ key: string; value: string }> {
  const lines = text.split(/\r?\n/);
  const out: Array<{ key: string; value: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^\s*[-*]\s*\*{0,2}([^:*]+?)\*{0,2}\s*:\s*(.*)$/.exec(lines[i]);
    if (head === null) continue;
    const parts = [head[2]];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (/^\s*[-*]\s/.test(lines[j]) || lines[j].trim() === "" || /^#{1,6}\s/.test(lines[j])) break;
      if (!/^\s+/.test(lines[j])) break;
      parts.push(lines[j].trim());
      i = j;
    }
    out.push({ key: head[1].trim(), value: parts.join(" ").replace(/\s+/g, " ").trim() });
  }
  return out;
}

/**
 * Sentences that are instructions to the writer rather than things that happened.
 *
 * USER.md is written for a reader who can tell the difference. One profile's blocks
 * carry `Metrics: none recorded. Do not imply revenue, traffic or conversion
 * impact.` and `**No budget figure ... may be written**` inside otherwise citable
 * fields — guidance aimed at whoever writes the resume. A first version of this
 * builder rendered those straight into a resume as achievement bullets, which is
 * how this filter came to exist.
 *
 * It errs towards dropping. A dropped sentence costs one bullet; a kept one puts
 * the phrase "Do not imply revenue" on a document going to an employer.
 */
const PROHIBITION =
  /\b(do not|don't|never|must not|may not|none recorded|none, and none|not an achievement|is a gap|and none may be|may be written|citable on that basis|treat the claim|do not turn|it appears in|stated this|source:|per her|no .{0,50}\b(figure|count|metric|number|outcome|result)s?\b .{0,20}(is|are|has|have|were|was)\b)/i;

/**
 * Fields a resume bullet may be drawn from.
 *
 * The Source of Truth marks its own citable content: `Metrics (VERIFIED)`,
 * `Responsibilities (VERIFIED)`, `Delivered work (VERIFIED)`, and
 * `Responsibilities (OPERATOR-SUPPLIED, <date>)`. Anything unmarked —
 * `Provenance`, `Context`, `Note`, `Limits`, and a bare `Metrics` — is apparatus
 * for the writer, not content about the candidate, and never reaches a resume.
 *
 * Keying on the file's own marker rather than on a list of field names is what
 * makes this work across two profiles that otherwise share no conventions.
 */
const CITABLE_FIELD = /\((VERIFIED[^)]*|OPERATOR-SUPPLIED[^)]*)\)/i;

function collectAchievements(text: string): string[] {
  const out: string[] = [];
  for (const { key, value } of allFields(text)) {
    if (!CITABLE_FIELD.test(key)) continue;
    for (const sentence of splitAchievements(value)) {
      // Strip the bold emphasis USER.md uses for warnings before testing, so a
      // prohibition wrapped in ** is still recognised as one.
      const plain = sentence.replace(/\*\*/g, "");
      if (PROHIBITION.test(plain)) continue;
      out.push(plain);
    }
  }
  return out;
}

function splitList(value: string): string[] {
  return value
    .split(/[,;]/)
    .map((v) => v.trim().replace(/\.$/, ""))
    .filter((v) => v !== "");
}

/**
 * Split a Metrics field into the sentences that become resume bullets.
 *
 * Semicolons first, because the Source of Truth uses them to separate distinct
 * achievements inside one block. Full stops second, and only when followed by a
 * capital, so "6-9%" and "harbourline.example" are not cut in half.
 */
export function splitAchievements(value: string): string[] {
  return value
    .split(/;\s+|(?<=[a-z0-9)])\.\s+(?=[A-Z])/)
    .map((s) => s.trim().replace(/^[-–—]\s*/, "").replace(/[.\s]+$/, ""))
    .filter((s) => s.length > 15)
    .map((s) => `${s}.`);
}

/** A trailing "(Sep 2025 – Dec 2025)" or "(current)" on a Role line. */
function readPeriod(role: string): string {
  const match = /\(([^()]*(?:\d{4}|present|current)[^()]*)\)\s*$/i.exec(role);
  return match === null ? "" : datePortion(match[1].trim());
}

/**
 * The dates out of a Period line, without whatever the author wrote after them.
 *
 * `Period:` and `Started:` are copied verbatim into a resume's entry heading and
 * handed to the model that writes letters, and neither is linted — `readiness`
 * checks `Role:` and `Course:` and stops there. danny's Wattle block reads:
 *
 *     - Period: November 2025 – 31 May 2026. **This role has ended.** It
 *       overlapped the start of the Harbourline Tax role but does not overlap today.
 *
 * so every deterministic resume built from it carried a 225-character date field
 * ending in literal markdown asterisks. 635 resume bodies on disk have it. None
 * had been sent when this was found, and only because the roles that earned a
 * send happened to be written by hand — the nightly would have sent them.
 *
 * This keeps the leading date range and drops the rest. It cannot lengthen or
 * alter a date, only stop earlier, so it cannot turn a true range into a false
 * one. Prose after a date is an authoring convention problem — USER.md says
 * instructions belong in a `>` blockquote — but a field copied straight onto a
 * document sent to an employer should not depend on every profile getting that
 * right, and there are twelve profiles on the live host.
 */
function datePortion(period: string): string {
  // Stop at markdown emphasis, or at a sentence break that starts a new
  // sentence. Both are the author talking rather than stating a date.
  const cut = period.search(/\*\*|(?<=[.!])\s+(?=[A-Z])/);
  const head = (cut === -1 ? period : period.slice(0, cut)).trim();
  // A trailing full stop is punctuation from the prose that followed, not part
  // of the range. "Jan 2020 - Present." reads better without it.
  const trimmed = head.replace(/[.,;:\s]+$/, "").trim();
  return trimmed === "" ? period.trim() : trimmed;
}

function resolveSection(id: string, text: string): {
  section: ResumeSection | null;
  source: IndexedBlock["sectionSource"];
} {
  const prefix = /^block:(work|study|extracurricular)-/.exec(id);
  if (prefix !== null) {
    return { section: SECTION_BY_PREFIX[prefix[1]], source: "id-prefix" };
  }
  const declared = field(text, "Section").toLowerCase().trim();
  if (DECLARED_SECTIONS.has(declared)) {
    return { section: declared as ResumeSection, source: "declared" };
  }
  return { section: null, source: "undeclared" };
}

/**
 * Canonical lexicon terms a free-text field evidences.
 *
 * Runs the profile's own vocabulary through the same alias index the ad is read
 * with, so "postgres" in a Stack line and "PostgreSQL" in an ad resolve to one
 * term. Without that, matching would be string equality between two people's
 * spelling habits.
 */
function canonicalise(values: string[], index: ReturnType<typeof buildAliasIndex>): Set<string> {
  const terms = new Set<string>();
  const haystacks = matchHaystacks(values.join(" "));
  for (const entry of index) {
    if (haystacks.some((h) => h.includes(` ${entry.alias} `))) terms.add(entry.term);
  }
  return terms;
}

/**
 * Promote a profile's own tags into lexicon entries.
 *
 * `Tags:` is described in USER.md itself as being "used for keyword + metric
 * alignment", which makes it the operator's curated statement of what a block
 * evidences. The general lexicon cannot anticipate all of it — "creative-direction"
 * and "visual-merchandising" are real, specific skills that no fixed list would
 * carry — so every tag becomes a term the scorer can recognise in an ad.
 *
 * This only ever adds terms the profile can also match, so it cannot manufacture
 * coverage of something the candidate lacks. What it prevents is the opposite
 * error: an ad asking for exactly the thing a block is tagged with, scored as a
 * gap because the lexicon had not heard of it.
 */
function tagLexicon(tags: Iterable<string>): LexiconEntry[] {
  const base = new Set(buildAliasIndex().map((e) => e.alias));
  const entries: LexiconEntry[] = [];
  const added = new Set<string>();

  for (const tag of tags) {
    const spaced = tag.toLowerCase().replace(/-/g, " ").trim();
    if (META_TAGS.has(tag.toLowerCase())) continue;
    if (spaced.length < 4 || base.has(spaced) || added.has(spaced)) continue;
    added.add(spaced);
    // The hyphenated form as well: ads write "e-commerce" and "short-form video"
    // with the punctuation the tag uses.
    const aliases = [spaced];
    if (tag.includes("-")) aliases.push(tag.toLowerCase());
    entries.push({ term: tag.replace(/-/g, " "), aliases });
  }
  return entries;
}

/**
 * The explicit resume contact line, where USER.md states one.
 *
 * One profile spells it out in a fenced span and says "copy verbatim";
 * another lists the fields and leaves the composition to the writer. Both are
 * handled, and which one happened is reported, because a composed line is this
 * pipeline making a formatting choice on the operator's behalf and they should
 * know that rather than discover it in a PDF.
 */
function readContactLine(markdown: string): { line: string; source: ProfileIndex["contactLineSource"] } {
  const explicit = /resume contact line[^\n]*\n+\s*`([^`]+)`/i.exec(markdown);
  if (explicit !== null) return { line: explicit[1].trim(), source: "verbatim" };

  const parts = [
    field(markdown, "Location").replace(/,\s*Australia$/i, ""),
    field(markdown, "Phone"),
    field(markdown, "Email"),
    field(markdown, "LinkedIn"),
    field(markdown, "GitHub"),
  ]
    .map((p) => p.split(/\s+—\s+|\.\s/)[0].trim())
    .filter((p) => p !== "");

  if (parts.length === 0) return { line: "", source: "missing" };
  return { line: parts.join(" | "), source: "composed" };
}

/** The EDUCATION heading's content, verbatim. */
export function readEducation(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Education\s*$/i.test(l));
  if (start === -1) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    const line = lines[i].replace(/^###\s+/, "").trim();
    if (line !== "" && !line.startsWith(">")) out.push(line);
  }
  return out;
}

/** A section's paragraphs, wrapped lines joined, `###` headings as their own paragraph, blockquotes dropped. */
function sectionParagraphs(markdown: string, heading: RegExp): string[] | null {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => heading.test(l));
  if (start === -1) return null;
  const out: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) out.push(current.join(" ").replace(/\s+/g, " ").trim());
    current = [];
  };
  for (let i = start + 1; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    if (/^##\s+/.test(raw)) break;
    const line = raw.trim();
    if (line === "" || line.startsWith(">")) {
      flush();
      continue;
    }
    if (/^###\s+/.test(line)) {
      flush();
      out.push(line.replace(/^###\s+/, ""));
      continue;
    }
    current.push(line);
  }
  flush();
  return out;
}

/**
 * The EDUCATION block a resume carries, as distinct from the academic record.
 *
 * Until 1 October 2026 every resume copied `## Education` whole: thirteen
 * graded subjects down to "67 C", three lines of course codes, and a Credit
 * average, onto a second page nobody reads, with the wrap leaving "67 C." alone
 * on a line that the renderer printed as a section heading. A hiring manager
 * reads the institution, the degree and the dates, and at most a few results
 * worth reading.
 *
 * So a resume takes `## Resume Education` verbatim when USER.md has one, and
 * otherwise a SELECTION from `## Education`, never a rewording: the institution
 * and degree paragraphs, minus any sentence giving an average mark; "Selected
 * results" cut to the first four High Distinctions and Distinctions, each
 * entry verbatim; and coursework-list paragraphs left out. The full section is
 * still the academic record the scorer is shown as evidence.
 */
/** One graded result, verbatim, with what can be read off it. */
export interface EducationResult {
  entry: string;
  code: string;
  mark: number;
}

/** What a per-role EDUCATION block is assembled from. Every string is verbatim from USER.md. */
export interface EducationParts {
  /** The institution and degree paragraphs, without any average-mark sentence. */
  head: string[];
  /** The average-mark sentence ("Overall WAM 68.2 (Credit average)."), or empty. */
  average: string;
  results: EducationResult[];
  /**
   * Courses from the `... coursework:` paragraphs, each verbatim with its codes
   * ("Data Structures and Algorithms (COMP2521)"). These carry no mark, and
   * USER.md says they are citable as completed and never with a grade.
   */
  coursework: string[];
}

/** One course and its codes out of a coursework list: "Microeconomics 1 and Macroeconomics 1 (ECON1101, ECON1102)". */
const COURSE_ENTRY = /[^,;(]+?\s*\([A-Z]{4}\d{4}(?:\s*,\s*[A-Z]{4}\d{4})*\)/g;

export function readEducationParts(markdown: string): EducationParts {
  const paragraphs = sectionParagraphs(markdown, /^##\s+Education\s*$/i) ?? [];
  const head: string[] = [];
  let average = "";
  const results: EducationResult[] = [];
  const coursework: string[] = [];
  for (const paragraph of paragraphs) {
    const courses = /^[A-Za-z ,&-]*coursework\s*:\s*(.+)$/i.exec(paragraph);
    if (courses !== null) {
      for (const m of (courses[1] ?? "").matchAll(COURSE_ENTRY)) coursework.push(m[0].trim().replace(/^and\s+/i, ""));
      continue;
    }
    const listed = /^Selected results\s*:\s*(.+)$/i.exec(paragraph);
    if (listed !== null) {
      for (const entry of (listed[1] ?? "").replace(/\.\s*$/, "").split(/\s*;\s*/)) {
        const mark = /(\d{2,3})\s*(?:HD|D|C|P|CR|DN)\s*$/i.exec(entry);
        const code = /\(([A-Z]{4}\d{4})\)/.exec(entry);
        if (mark !== null) results.push({ entry, code: code?.[1] ?? "", mark: Number(mark[1]) });
      }
      continue;
    }
    const sentences = paragraph.split(/(?<=\.)\s+/);
    const kept = sentences.filter((s) => !/\b(?:WAM|GPA|average)\b/i.test(s));
    const avg = sentences.find((s) => /\b(?:WAM|GPA)\b/i.test(s));
    if (avg !== undefined && average === "") average = avg;
    if (kept.length > 0) head.push(kept.join(" "));
  }
  return { head, average, results, coursework };
}

/**
 * Stems in a course name that say little about what it covered, or that most
 * ads use in another sense: run over real ads on 16 October 2026, "Learning and
 * Development Coordinator" chose Machine Learning (68 C) over two HDs, and a
 * "computer science degree" line named every COMP course.
 */
const COURSE_FILLER = new Set([
  "intro", "found", "funda", "princ", "topic", "advan", "studi", "learn", "devel", "desig", "progr",
  "syste", "manag", "appli", "commu", "analy", "compu", "scien", "engin", "proje",
]);

/** A text's words of four letters or more, codes in brackets left out. */
function words(text: string): string[] {
  return [...contentWords(text.replace(/\([^)]*\)/g, " "))].filter((w) => w.length >= 4 && /^[a-z]/.test(w));
}

/** An ad's words, bucketed by their first four letters so a course word is compared with few. */
type AdWords = Map<string, string[]>;

function adWords(text: string): AdWords {
  const out: AdWords = new Map();
  for (const w of new Set(words(text))) out.set(w.slice(0, 4), [...(out.get(w.slice(0, 4)) ?? []), w]);
  return out;
}

/**
 * Two words are one when they share a prefix of at least four letters covering
 * three quarters of the shorter: "algorithm" and "algorithms", "financial" and
 * "finance", but not "actually" and "actuarial", which a five-letter stem
 * matched on a hospitality ad (16 October 2026).
 */
function sameWord(a: string, b: string): boolean {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n >= 4 && n >= 0.75 * Math.min(a.length, b.length);
}

/** How many of a course name's words the ad uses. */
function overlap(course: string, ad: AdWords): number {
  return words(course).filter(
    (w) => !COURSE_FILLER.has(w.slice(0, 5)) && (ad.get(w.slice(0, 4)) ?? []).some((a) => sameWord(w, a)),
  ).length;
}

/** Course codes that bear on each family's reader, for ranking results. */
const RELEVANT_CODES: Record<string, RegExp> = {
  software: /^(COMP|SENG)/,
  data: /^(COMP9417|ACTL3143|ACTL3142|ECON|COMM2501)/,
  finance: /^(ACTL|ECON|COMM1140|MATH)/,
  insurance: /^(ACTL|ECON)/,
};

/**
 * The EDUCATION block for one role (Danny, 1 October 2026: "show WAM and pick
 * and choose the courses based on the role. Don't include any grade less than
 * 65").
 *
 * Selection only. The results come from `Selected results` verbatim, none under
 * 65, at most four, ranked by relevance to the role's family, then by how many
 * of the course's words the ad uses, then by mark. A family with no code list
 * (no family, operations, or one added later) ranks by the ad's words alone.
 * The average is shown on graduate-programme and other early-career roles, the
 * readers who ask for it, without the "(Credit average)" gloss. A USER.md with
 * its own `## Resume Education` is used as written instead.
 *
 * Since 16 October 2026 a `Further coursework:` line follows: up to four
 * courses from the `... coursework:` paragraphs, each verbatim with its code and
 * never a mark, that share a word with the ad. Every resume in a sample of
 * twenty lacked Data Structures, Computer Networks and Financial Management
 * though ads asked for them; `## Education` recorded them all along, and this
 * dropped the paragraphs. A course the ad shares no word with stays off.
 */
export function resumeEducationFor(
  markdown: string,
  role: { family: string | null; earlyCareer: boolean },
  adText = "",
): string[] {
  return educationForRole(
    sectionParagraphs(markdown, /^##\s+Resume Education\s*$/i) ?? [],
    readEducationParts(markdown),
    role,
    adText,
  );
}

/** resumeEducationFor, from parts already read (the index holds them). */
export function educationForRole(
  own: string[],
  parts: EducationParts,
  role: { family: string | null; earlyCareer: boolean },
  adText = "",
): string[] {
  if (own.length > 0) return own;
  const ad = adWords(adText);
  const pattern = role.family === null ? undefined : RELEVANT_CODES[role.family];
  // Ten points a shared word: two of the ad's words lift a C over an HD, one
  // does not. Printed best mark first, as a reader expects results.
  const chosen = parts.results
    .filter((r) => r.mark >= 65)
    .map((r) => ({ r, score: (pattern?.test(r.code) ? 1000 : 0) + overlap(r.entry, ad) * 10 + r.mark }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .sort((a, b) => b.r.mark - a.r.mark)
    .map((x) => x.r.entry);
  const out = [...parts.head];
  if (role.earlyCareer && parts.average !== "" && out.length > 0) {
    const last = out.length - 1;
    out[last] = `${out[last]} ${parts.average.replace(/\s*\([^)]*\)/, "")}`.replace(/\s+/g, " ").trim();
  }
  if (chosen.length > 0) out.push(`Selected results: ${chosen.join("; ")}.`);
  const shown = new Set(chosen.flatMap((e) => e.match(/[A-Z]{4}\d{4}/g) ?? []));
  const further = parts.coursework
    .filter((c) => !(c.match(/[A-Z]{4}\d{4}/g) ?? []).some((code) => shown.has(code)))
    .map((c, order) => ({
      c,
      order,
      hits: overlap(c, ad),
      // A tie goes to the course the family's reader weighs.
      family: (c.match(/[A-Z]{4}\d{4}/g) ?? []).some((code) => pattern?.test(code) === true) ? 1 : 0,
    }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.family - a.family || a.order - b.order)
    .slice(0, 4)
    .map((x) => x.c);
  if (further.length > 0) out.push(`Further coursework: ${further.join("; ")}.`);
  return out;
}

function readResumeEducation(markdown: string): string[] {
  const own = sectionParagraphs(markdown, /^##\s+Resume Education\s*$/i);
  if (own !== null && own.length > 0) return own;
  const paragraphs = sectionParagraphs(markdown, /^##\s+Education\s*$/i) ?? [];
  const out: string[] = [];
  for (const paragraph of paragraphs) {
    if (/^[A-Za-z ,&-]*coursework\s*:/i.test(paragraph)) continue;
    const results = /^(Selected results\s*:\s*)(.+)$/i.exec(paragraph);
    if (results !== null) {
      const entries = (results[2] ?? "").replace(/\.\s*$/, "").split(/\s*;\s*/);
      const strong = entries.filter((e) => /\b(?:HD|D)\s*$/.test(e)).slice(0, 4);
      if (strong.length > 0) out.push(`${results[1]}${strong.join("; ")}.`);
      continue;
    }
    const sentences = paragraph.split(/(?<=\.)\s+/).filter((s) => !/\b(?:WAM|GPA|average)\b/i.test(s));
    if (sentences.length > 0) out.push(sentences.join(" "));
  }
  return out;
}

export async function loadProfileIndex(sotPath: string): Promise<ProfileIndex> {
  const markdown = await readFile(sotPath, "utf8");
  const raw = await loadBlocks(sotPath);

  // Parse the fields first, then build the alias index once with the profile's
  // own tags folded in, then canonicalise. The order matters: an index built
  // before the tags are known cannot recognise them, which silently drops the
  // operator's most deliberate statement of what each block evidences.
  const parsed = raw.map((block) => ({
    block,
    // A coursework block names a `Course:` where a job names a `Role:`, and
    // guardrail 8 requires the course to be named wherever the block is
    // rendered — so falling back to it is both the parse fix and the guardrail.
    role: field(block.text, "Role") || field(block.text, "Course"),
    tags: splitList(field(block.text, "Tags")),
    stack: splitList(field(block.text, "Stack")),
    achievements: collectAchievements(block.text),
  }));

  const allTags = new Set<string>();
  for (const entry of parsed) for (const tag of entry.tags) allTags.add(tag);
  const extraLexicon = tagLexicon(allTags);
  const index = buildAliasIndex(extraLexicon);

  const blocks: IndexedBlock[] = parsed.map(({ block, role, tags, stack, achievements }) => {
    const { section, source } = resolveSection(block.id, block.text);
    return {
      id: block.id,
      available: block.available,
      placeholders: block.placeholders,
      role,
      period: datePortion(
        readPeriod(role) || field(block.text, "Period") || field(block.text, "Started"),
      ),
      metrics: achievements,
      tags,
      stack,
      // Tags, stack and the role line only. The metrics text is deliberately
      // excluded: it is narrative, and reading terms out of it made a block that
      // mentions "client-facing" evidence for "Customer service", which is a
      // stretch the curated fields do not make.
      terms: canonicalise([...tags, ...stack, role], index),
      section,
      sectionSource: source,
      text: block.text,
    };
  });

  // The vocabulary maps a term to the blocks that can evidence it. Unavailable
  // blocks are excluded: guardrail 1 forbids citing them, so a requirement they
  // are the only support for is a gap, not a match. A block on the leave-off
  // list is excluded too, so the deterministic scorer never selects it.
  const leaveOff = readLeaveOff(markdown);
  const vocabulary = new Map<string, string[]>();
  for (const block of blocks) {
    if (!block.available || leaveOff.has(block.id)) continue;
    for (const term of block.terms) {
      vocabulary.set(term, [...(vocabulary.get(term) ?? []), block.id]);
    }
  }

  const contact = readContactLine(markdown);
  const resumeSummaries = perRoleFields(markdown, "Resume summary");

  return {
    name: field(markdown, "Name"),
    contactLine: contact.line,
    contactLineSource: contact.source,
    blocks,
    vocabulary,
    extraLexicon,
    education: readEducation(markdown),
    resumeEducation: readResumeEducation(markdown),
    targetRoleWords: contentWords(field(markdown, "Target roles")),
    seniority: field(markdown, "Seniority"),
    resumeSummary: exactField(markdown, "Resume summary"),
    resumeSummaryNonTechnical: resumeSummaries.get("non-technical") ?? "",
    resumeSummaries,
    motivations: perRoleFields(markdown, "Motivation"),
    resumeHeadline: exactField(markdown, "Resume headline, general"),
    leaveOff,
    ownResumeEducation: sectionParagraphs(markdown, /^##\s+Resume Education\s*$/i) ?? [],
    educationParts: readEducationParts(markdown),
  };
}

/**
 * The blocks a document may be written from: available, and not on the
 * leave-off list. Placement (a declared section) is the caller's to add.
 */
export function writableBlocks(index: Pick<ProfileIndex, "blocks" | "leaveOff">): IndexedBlock[] {
  return index.blocks.filter((b) => b.available && !index.leaveOff.has(b.id));
}
