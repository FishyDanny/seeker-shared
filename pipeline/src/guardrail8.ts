// Guardrail 8, made mechanical: coursework and volunteering are never employment.
//
// ## Why this could not be checked before
//
// CLAUDE.md states the rule and then concedes it: "The validator cannot see
// headings, so this one is on you." That concession cost real documents. Of 62
// skill-written resumes checked on 7 August 2026, 40 rendered `Personal Project -
// RecipeBrowser` and `UNSW Capstone - ...` under the EXPERIENCE heading.
// `validate.ts` reported zero errors on every one of them, correctly by its own
// lights: each individual claim in those bullets was true and each number was in
// USER.md. The fabrication was the placement, and placement was the one thing
// nothing looked at.
//
// It is the guardrail most likely to be broken by somebody writing their own
// profile for the first time, because it is the only one where every input is
// honest and the output is still a false claim.
//
// ## The check reads the rendered body, not a declaration about it
//
// The tempting design is to have the writer declare which blocks went under which
// heading, and check the declaration. That is worth stating and rejecting:
//
//   - A declaration is a second record of where a block went, authored next to
//     the body rather than derived from it. CLAUDE.md's own rule about second
//     sources applies — the copy edited last wins silently, and here that means a
//     resume that renders coursework under EXPERIENCE while declaring it under
//     PROJECTS passes a check that reads only the declaration.
//   - It is optional by construction. Every resume already on disk lacks it, and
//     a writer who omits it gets no check at all. A gate that can be skipped by
//     leaving a field out is the vacuous pass.
//
// So this reads the resume body: the headings that are actually in it, the entry
// lines that are actually under them, and which block each entry line is
// describing. Nothing is asked of the writer, it works unchanged on every resume
// generated before it existed, and it cannot be satisfied by a claim.
//
// ## Attribution is deliberately conservative
//
// An entry line is matched to a block only when a phrase unique to that block
// appears in it. Uniqueness is computed across the whole profile, so "Software
// Engineer" — which several blocks share — is never a signature, while
// "COMP3900", "RecipeBrowser" and "Harbourline Tax" are. An entry line matching two
// blocks, or none, is left unattributed and reported as unchecked rather than
// guessed at.
//
// That asymmetry is the point. This raises errors, and an error stops the
// nightly run, so a false positive costs a night's applications. A false negative
// costs one unchecked line on one resume, which is the state everything was in
// before this file existed. When the two are not equally bad, the check should
// not pretend they are.

import { isGenericNameWord } from "./name-words.js";
import type { IndexedBlock, ResumeSection } from "./scoring/profile-index.js";

/** What a resume heading claims about the entries under it. */
export type SectionKind = "experience" | "projects" | "leadership" | "education" | "other";

/**
 * Classify a resume section heading.
 *
 * Projects and leadership are tested before experience on purpose: a heading
 * reading "PROJECT EXPERIENCE" is a projects section, and matching the word
 * "EXPERIENCE" first would classify it as employment — turning the one heading
 * somebody wrote to be careful into the error this file exists to raise.
 */
export function sectionKind(heading: string): SectionKind {
  const h = heading.toUpperCase();
  if (/\b(PROJECTS?|PORTFOLIO)\b/.test(h)) return "projects";
  if (/\b(LEADERSHIP|VOLUNTEER(ING)?|EXTRACURRICULAR|COMMUNITY|SOCIET(Y|IES)|ACTIVITIES)\b/.test(h)) {
    return "leadership";
  }
  if (/\b(EDUCATION|QUALIFICATIONS?|ACADEMIC)\b/.test(h)) return "education";
  if (/\b(EXPERIENCE|EMPLOYMENT|WORK HISTORY|CAREER|POSITIONS?)\b/.test(h)) return "experience";
  return "other";
}

/** A heading is a short line with no lowercase letters. Mirrors pdf.ts. */
function isHeading(line: string): boolean {
  if (line.length < 3 || line.length > 40) return false;
  if (/[a-z]/.test(line)) return false;
  return /[A-Z]/.test(line);
}

/** One non-bullet line sitting under a heading — a role, a project, a course. */
export interface ResumeEntry {
  heading: string;
  kind: SectionKind;
  text: string;
  /** 1-indexed line in the resume body, so a finding can point at it. */
  line: number;
}

/**
 * The entry lines of a resume body, grouped under the heading they sit beneath.
 *
 * Bullets are excluded: a bullet is an achievement inside an entry, and the entry
 * heading above it is what states what kind of thing this was. The first three
 * lines (name, target title, contact) precede any heading and are skipped, since
 * they belong to no section.
 */
export function parseResumeEntries(text: string): ResumeEntry[] {
  const out: ResumeEntry[] = [];
  let heading = "";
  let kind: SectionKind = "other";

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "") return;
    if (isHeading(line)) {
      heading = line;
      kind = sectionKind(line);
      return;
    }
    if (heading === "") return;
    if (/^[-*]\s+/.test(line)) return;
    out.push({ heading, kind, text: line, line: index + 1 });
  });

  return out;
}

/**
 * Phrases that could identify one block if no other block shares them.
 *
 * Runs of capitalised or all-caps words, plus course codes, read off the block's
 * Role or Course line. Generic connectives are dropped so "Harbourline Tax (Harbourline Group)"
 * yields "Harbourline Tax" and "Harbourline Group" rather than one phrase spanning the bracket.
 */
const PHRASE = /\b(?:[A-Z][A-Za-z0-9]*)(?:\s+(?:of|for|and|the|at)?\s*[A-Z][A-Za-z0-9]*)*\b/g;
const COURSE_CODE = /\b[A-Z]{2,4}\s?\d{4}\b/g;
// The same pattern without /g, for `test`. A global regex carries lastIndex
// between calls, so testing several lines with one would report every second
// match as a miss — a silent, alternating false negative.
const COURSE_CODE_TEST = /\b[A-Z]{2,4}\s?\d{4}\b/;

/**
 * Words too common in a job title to identify anything on their own.
 *
 * Uniqueness filtering already removes most of these, since several blocks
 * share them. This list covers the profile that happens to have exactly one
 * engineering job — where "Software Engineer" would be unique, and would then
 * match the target-title line of every resume written for an engineering ad.
 */
const GENERIC = new Set([
  "software", "engineer", "engineering", "developer", "development", "analyst",
  "manager", "management", "specialist", "coordinator", "assistant", "associate",
  "consultant", "intern", "internship", "graduate", "senior", "junior", "lead",
  "full", "stack", "frontend", "backend", "data", "science", "scientist",
  "marketing", "design", "designer", "content", "digital", "technology",
  "project", "personal", "university", "student", "team", "group", "company",
  "pty", "ltd", "limited", "australia", "sydney", "melbourne", "nsw", "vic",
  "present", "current", "remote", "hybrid", "onsite",
  // A month is in every dated line. One Role line spelling out "October"
  // (Super Compare's) made it that block's signature, and every entry dated
  // October was attributed to it (16 October 2026).
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "sept", "october", "november", "december",
]);

function phrasesOf(role: string): Set<string> {
  const found = new Set<string>();

  for (const code of role.match(COURSE_CODE) ?? []) {
    found.add(code.replace(/\s+/g, "").toLowerCase());
  }

  for (const raw of role.match(PHRASE) ?? []) {
    const phrase = raw.trim().replace(/\s+/g, " ");
    if (phrase.length < 4) continue;
    const words = phrase.toLowerCase().split(" ");
    // A phrase made only of generic title words identifies nothing.
    if (words.every((w) => GENERIC.has(w))) continue;
    found.add(phrase.toLowerCase());
  }

  return found;
}

/**
 * Map each block to the phrases that identify it and nothing else.
 *
 * A phrase claimed by two blocks is dropped from both. That is what stops a
 * shared employer, a shared course prefix or a shared job title from producing a
 * confident attribution to the wrong block — and it is computed from the profile
 * in hand rather than from a fixed list, so it stays right as blocks are added.
 */
export function buildSignatures(blocks: readonly IndexedBlock[]): Map<string, Set<string>> {
  const claimants = new Map<string, string[]>();
  const byBlock = new Map<string, Set<string>>();

  for (const block of blocks) {
    const phrases = phrasesOf(block.role);
    byBlock.set(block.id, phrases);
    for (const phrase of phrases) {
      claimants.set(phrase, [...(claimants.get(phrase) ?? []), block.id]);
    }
  }

  const signatures = new Map<string, Set<string>>();
  for (const [id, phrases] of byBlock) {
    const unique = new Set<string>();
    for (const phrase of phrases) {
      if ((claimants.get(phrase) ?? []).length !== 1) continue;
      // Unique as a phrase is not unique as words. Danny's society block reads
      // "... (unpaid) — UNSW (2023 – 2024)", so its phrase "UNSW" was claimed by
      // no other block while sitting inside "UNSW Capstone Project" and "UNSW
      // Machine Learning Project". Every entry line naming UNSW then matched two
      // blocks and went unchecked: on 16 October 2026, 20 unsent resumes put the
      // capstone under EXPERIENCE and placement passed them. A phrase that
      // another block's own Role line contains identifies neither.
      if (blocks.some((other) => other.id !== id && contains(other.role, phrase))) continue;
      unique.add(phrase);
    }
    signatures.set(id, unique);
  }
  return signatures;
}

/** Whether `phrase` occurs in `line` on word boundaries. */
function contains(line: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`, "i").test(line);
}

/**
 * The name a Role line gives its thing: after the first dash, up to a bracket or
 * a comma. "Personal Project — Minishift, workforce management SaaS (...)"
 * names "Minishift"; "Sales Consultant — Hearth (Example Retail Group)" names
 * "Hearth". Empty when the line has no dash.
 */
function nameOnRoleLine(role: string): string {
  const after = role.split(/\s[—–-]\s/)[1] ?? "";
  return (after.split(/[(,]/)[0] ?? "").trim();
}

/** A word with a capital inside it, as a coined name has: "RetireMate", "RecipeBrowser". */
const COINED = /[a-z][A-Z][a-z]/;

/**
 * The names on the record's Role and Course lines (his employers, projects,
 * courses, societies), read as placement reads them but not narrowed to the
 * unique ones: here a shared name still names him. The one quoted sentence a
 * why-this-role answer may carry names none of them (land/form-answers.ts).
 *
 * Only the distinctive ones (final review B, finding 1, 22 October 2026). Every
 * capitalised word on a Role line used to count, so "SaaS" (Minishift's "workforce
 * management SaaS") and "Australian" (Super Compare's "Australian superannuation
 * comparison platform") were his names, and "RecordPoint, an Australian company,
 * has 40 staff" read as a sentence about him: its 40 was checked against USER.md,
 * which holds it, and an invented headcount about the employer passed. So:
 *
 * - a course code is a name;
 * - a phrase of two or more words is a name unless every word is one that
 *   identifies nobody (name-words.ts, the list the employer research's
 *   `distinctiveTokens` reads);
 * - a single word is a name only where it IS the name on its Role line
 *   ("Minishift", "Hearth", "UNSW") or is a coined word inside that name
 *   ("RetireMate"). A word from a description ("SaaS", "Australian"), from a
 *   title ("Packer", "Volunteer") or from a longer name ("Weather" of "Weather
 *   and the Macroeconomy", "Forge" of "Job-Forge") names nothing on its own;
 * - the whole name on each Role line is a name too ("job-forge", "weather and
 *   the macroeconomy").
 *
 * A single word is kept as written and matched with its case (`namesAnyOf`):
 * "Hearth" the retailer is not "in-house", and "UNSW" is not a word in a sentence.
 * Every other name is lower case and matched in any case, as before.
 */
export function recordNames(blocks: readonly IndexedBlock[]): string[] {
  const names = new Set<string>();
  for (const block of blocks) {
    const name = nameOnRoleLine(block.role);
    const nameWords = name.split(/\s+/);
    for (const phrase of phrasesOf(block.role)) {
      const words = phrase.split(" ");
      if (/^[a-z]{2,4}\d{4}$/.test(phrase)) {
        names.add(phrase);
      } else if (words.every((w) => isGenericNameWord(w))) {
        continue;
      } else if (words.length > 1) {
        names.add(phrase);
      } else {
        const written = nameWords.find((w) => w.toLowerCase() === phrase);
        if (written !== undefined && (written === name || COINED.test(written))) names.add(written);
      }
    }
    if (name !== "" && !name.split(/[\s-]+/).every((w) => isGenericNameWord(w))) {
      names.add(/[\s-]/.test(name) ? name.toLowerCase() : name);
    }
  }
  return [...names];
}

/**
 * Whether `line` names any of `phrases`, on word boundaries, as placement
 * matches them. A phrase with a capital in it is matched exactly as written
 * (recordNames keeps a single-word name so); any other in any case.
 */
export function namesAnyOf(line: string, phrases: Iterable<string>): boolean {
  for (const phrase of phrases) {
    if (/[A-Z]/.test(phrase) ? containsExactly(line, phrase) : contains(line, phrase)) return true;
  }
  return false;
}

/** Whether `phrase` occurs in `line` on word boundaries, with its own case. */
function containsExactly(line: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`).test(line);
}

/**
 * Which blocks a resume's entries can be traced to, by the same unique phrases
 * the placement check uses.
 *
 * Added 14 October 2026, when the resume writer began to be handed the whole
 * record rather than only the blocks the score cited: the evaluation has to
 * record the blocks the resume actually drew on (guardrail 3, and what
 * `stale.ts` hashes), and these are the entries that say so. An entry matching
 * no block, or more than one, is counted rather than guessed at.
 */
export function attributeEntries(
  resumeText: string,
  signatures: Map<string, Set<string>>,
): { ids: Set<string>; unattributed: number } {
  const ids = new Set<string>();
  let unattributed = 0;
  for (const entry of parseResumeEntries(resumeText)) {
    if (entry.kind !== "experience" && entry.kind !== "projects" && entry.kind !== "leadership") continue;
    const matches: string[] = [];
    for (const [id, phrases] of signatures) {
      for (const phrase of phrases) {
        if (contains(entry.text, phrase)) {
          matches.push(id);
          break;
        }
      }
    }
    if (matches.length === 1) ids.add(matches[0] as string);
    else unattributed += 1;
  }
  return { ids, unattributed };
}

export interface PlacementFinding {
  severity: "error" | "warning";
  /** The block the entry line was attributed to, where one was. */
  block_id?: string;
  heading: string;
  line: number;
  text: string;
  message: string;
}

export interface PlacementReport {
  findings: PlacementFinding[];
  /** Entry lines under a section whose kind matters, matched to exactly one block. */
  attributed: number;
  /** Entry lines that matched no block, or more than one. Reported as a count. */
  unattributed: number;
}

/** Human wording for a section, used in messages. */
const SECTION_WORD: Record<ResumeSection, string> = {
  experience: "paid employment",
  projects: "coursework or a personal project",
  leadership: "unpaid or student-society work",
};

/**
 * Check one resume body against guardrail 8.
 *
 * Errors are raised for exactly one thing: evidence declared as coursework,
 * unpaid or student-society work rendered under a heading that reads as
 * employment. That is the direction CLAUDE.md names as fabrication — "Rendering
 * either under EXPERIENCE is fabrication even when every fact inside the block is
 * true" — and it is the one that makes a false claim to an employer.
 *
 * The opposite direction is a warning. A job rendered under PROJECTS understates
 * the candidate's own history, which is a defect worth reporting and is not a
 * false statement about them.
 */
export function checkPlacement(
  resumeText: string,
  blocks: readonly IndexedBlock[],
  signatures: Map<string, Set<string>>,
): PlacementReport {
  const findings: PlacementFinding[] = [];
  const byId = new Map(blocks.map((b) => [b.id, b]));
  let attributed = 0;
  let unattributed = 0;

  for (const entry of parseResumeEntries(resumeText)) {
    // Only the three sections whose kind carries a claim about the nature of the
    // evidence. EDUCATION lists qualifications and SKILLS lists terms; neither
    // asserts that something was a job.
    if (entry.kind !== "experience" && entry.kind !== "projects" && entry.kind !== "leadership") {
      continue;
    }

    const matches: string[] = [];
    for (const [id, phrases] of signatures) {
      for (const phrase of phrases) {
        if (contains(entry.text, phrase)) {
          matches.push(id);
          break;
        }
      }
    }

    if (matches.length !== 1) {
      unattributed += 1;
      continue;
    }

    const block = byId.get(matches[0]);
    if (block === undefined || block.section === null) {
      // A block declaring no section cannot be placed correctly or incorrectly.
      // Reported once per profile by the readiness check, not once per line here.
      unattributed += 1;
      continue;
    }

    attributed += 1;
    if (block.section === entry.kind) continue;

    if (entry.kind === "experience") {
      findings.push({
        severity: "error",
        block_id: block.id,
        heading: entry.heading,
        line: entry.line,
        text: entry.text,
        message:
          `"${entry.text}" sits under ${entry.heading} but ${block.id} is ` +
          `${SECTION_WORD[block.section]}. Guardrail 8: the placement is itself a claim, so ` +
          `this reads as employment even though every fact in the block is true. Move it ` +
          `under ${block.section === "projects" ? "PROJECTS" : "LEADERSHIP"}.`,
      });
      continue;
    }

    findings.push({
      severity: "warning",
      block_id: block.id,
      heading: entry.heading,
      line: entry.line,
      text: entry.text,
      message:
        `"${entry.text}" sits under ${entry.heading} but ${block.id} is ` +
        `${SECTION_WORD[block.section]} — this understates it. Not a guardrail breach, ` +
        `but probably not what was intended.`,
    });
  }

  return { findings, attributed, unattributed };
}

/**
 * Guardrail 8's second half: the entry has to say what kind of thing it was.
 *
 * "A `block:study-*` may appear only under a PROJECTS or EDUCATION heading and
 * must name its course; a `block:extracurricular-*` only under a LEADERSHIP or
 * PROJECTS heading and must name the organisation as unpaid."
 *
 * Warnings rather than errors. Placement in the wrong section is a false claim;
 * a correctly placed entry that does not name its course is an incomplete one,
 * and the fix is a word in the operator's own Role line rather than a regenerated
 * document. `scoring/resume.ts` already reports the unpaid half at build time —
 * this is the same finding for a resume the model wrote.
 */
export function checkEntryLabels(
  resumeText: string,
  blocks: readonly IndexedBlock[],
  signatures: Map<string, Set<string>>,
): PlacementFinding[] {
  const findings: PlacementFinding[] = [];
  const byId = new Map(blocks.map((b) => [b.id, b]));

  for (const entry of parseResumeEntries(resumeText)) {
    if (entry.kind !== "projects" && entry.kind !== "leadership") continue;

    const matches: string[] = [];
    for (const [id, phrases] of signatures) {
      for (const phrase of phrases) {
        if (contains(entry.text, phrase)) {
          matches.push(id);
          break;
        }
      }
    }
    if (matches.length !== 1) continue;

    const block = byId.get(matches[0]);
    if (block === undefined) continue;

    if (block.id.startsWith("block:study-") && !COURSE_CODE_TEST.test(entry.text)) {
      findings.push({
        severity: "warning",
        block_id: block.id,
        heading: entry.heading,
        line: entry.line,
        text: entry.text,
        message:
          `"${entry.text}" renders ${block.id}, which is coursework, but names no course. ` +
          `Guardrail 8 wants the course named wherever the block appears.`,
      });
    }

    if (block.id.startsWith("block:extracurricular-") && !/unpaid|volunteer/i.test(entry.text)) {
      findings.push({
        severity: "warning",
        block_id: block.id,
        heading: entry.heading,
        line: entry.line,
        text: entry.text,
        message:
          `"${entry.text}" renders ${block.id}, which is unpaid, but does not say so. ` +
          `Guardrail 8 wants unpaid work marked as unpaid.`,
      });
    }
  }

  return findings;
}

/**
 * An entry heading: a line closed by a bracketed period, "(Sep 2025 - Dec 2025)"
 * or "(present)". Wrapped bullet text and stack lines carry no such bracket.
 */
const ENTRY_PERIOD = /\((?:[^()]*\b(?:19|20)\d{2}\b[^()]*|\s*(?:present|current)\s*)\)\s*$/i;

/**
 * Every job under an employment heading has to be one the record holds.
 *
 * Placement checks the other direction: a block it can trace, sitting under the
 * wrong heading. Nothing checked an EXPERIENCE entry it could trace to no paid
 * role at all, and on 16 October 2026 unsent resumes on the Pi carried three
 * kinds: the capstone written so no unique phrase survived ("Project Member -
 * UNSW Capstone Project"), an unfilled template line ("Role - Company, Location
 * (present)"), and an employer he never worked for ("Data Analyst - Westpac
 * Group, Sydney NSW (present)"). Each is a claim of employment the record does
 * not make.
 *
 * Errors, for the doors and the autopilot's send-time check, which judge one
 * document. A profile with no block declared as experience is left alone: its
 * resume generation already refuses, and an error on every line of it would say
 * nothing new.
 */
export function checkExperienceEntries(resumeText: string, blocks: readonly IndexedBlock[]): PlacementFinding[] {
  const paid = blocks.filter((b) => b.section === "experience");
  if (paid.length === 0) return [];
  // The words of the paid roles, not the placement signatures: several jobs at
  // one employer (two blocks for one employer) share the employer's name, so it is
  // unique to none of them and no signature, yet it is exactly what an entry
  // names. What must not count is a phrase a project, course or society Role
  // line also carries, or "UNSW" would vouch for the capstone.
  const unpaid = blocks.filter((b) => b.section !== "experience");
  const paidPhrases = new Set<string>();
  for (const b of paid) {
    for (const phrase of phrasesOf(b.role)) {
      if (!unpaid.some((o) => contains(o.role, phrase))) paidPhrases.add(phrase);
    }
  }
  const findings: PlacementFinding[] = [];

  for (const entry of parseResumeEntries(resumeText)) {
    if (entry.kind !== "experience" || !ENTRY_PERIOD.test(entry.text)) continue;
    let namesPaidRole = false;
    for (const phrase of paidPhrases) {
      if (contains(entry.text, phrase)) {
        namesPaidRole = true;
        break;
      }
    }
    if (namesPaidRole) continue;
    findings.push({
      severity: "error",
      heading: entry.heading,
      line: entry.line,
      text: entry.text,
      message:
        `"${entry.text}" sits under ${entry.heading} but names no paid role USER.md records. ` +
        `Only a job from an experience block may appear there; coursework and projects go ` +
        `under PROJECTS, and an employer the record does not hold is a false claim.`,
    });
  }
  return findings;
}
