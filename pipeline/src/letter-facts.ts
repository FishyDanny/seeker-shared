// What a cover letter may say about a person beyond their achievement blocks:
// when they can start, their right to work, and -- only where they wrote one
// down -- why they want this kind of role.
//
// Added 16 October 2026 (W7 in a private report).
// None of 17 sent letters said why he wanted the job and none mentioned
// availability; all seven of Danny's own October letters did both. USER.md has
// said since 5 August "write immediate availability instead, and lead with it
// where an ad values a fast start", and COVER_LETTER forbade it, because the
// writer was never shown the Operator Profile. Now it is shown these three
// facts and nothing else from it.
//
// Every value is read from the Operator Profile and never composed. A line that
// is missing or still a [PLACEHOLDER] is null, and the letter then says nothing
// on that point: a motivation nobody recorded is a claim about a person's
// wishes, which is guardrail 1 pointed at what he wants rather than what he did.
//
// The motivation lines are Danny's to write, one per field:
//
//   - Motivation, for software roles: <his sentence>
//
// `<family>` is a role-family id from role-families.ts (software, data,
// finance, insurance, operations) or a word of that family's label, so
// "actuarial" reaches insurance and "analytics" reaches data. A label naming no
// family is read by nothing. A shortcut until scoring/profile-index.ts carries
// the same map (the resumes work adds one): then read it from there.

import { parseOperatorProfile } from "./apply/answers.js";
import { FAMILIES, type RoleFamilyId } from "./role-families.js";

export interface LetterFacts {
  /** "Available to start immediately." or null. */
  availability: string | null;
  /** "Australian citizen (no sponsorship required)." or null. */
  workRights: string | null;
  /** The recorded motivation for this role's family, or null. */
  motivation: string | null;
}

const PLACEHOLDER = /\[[A-Z0-9_ ]{3,}\]/;
// Provenance follows the answer in these files ("Supplied by Sam Example on 5
// August 2026, replacing..."): the salary band's note was once typed into a
// form as part of the answer, so it is cut here rather than trusted away.
// Only at a sentence start and capitalised, as these files write it: "systems
// supplied by vendors" inside a motivation line is his sentence, not a note.
const PROVENANCE = /(?:^|(?<=[.!?])\s+)(?:Supplied|Decided|Added|Recorded|Confirmed|Written|Inferred)\s+(?:by|on|at)\b[\s\S]*$/;

function clean(text: string): string {
  return text.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
}

/** The answer an entry states: its first bold span, else its text before the provenance. */
function stated(text: string, firstBold: boolean): string | null {
  const bold = firstBold ? /\*\*(.+?)\*\*/.exec(text)?.[1] : undefined;
  const value = clean(bold ?? text.replace(PROVENANCE, ""));
  return value === "" || PLACEHOLDER.test(value) ? null : value;
}

/** The family a motivation label names: its id, or a word of its label. */
export function familyNamed(key: string): RoleFamilyId | null {
  const k = key.trim().toLowerCase().replace(/[^a-z ]/g, "").trim();
  if (k === "") return null;
  const found = FAMILIES.find((f) => f.id === k || new RegExp(`(?:^|[^a-z])${k}(?:$|[^a-z])`).test(f.label.toLowerCase()));
  return found === undefined ? null : found.id;
}

/** Every recorded `Motivation, for <family> roles:` line, by family. */
export function motivationLines(sot: string): Map<RoleFamilyId, string> {
  const out = new Map<RoleFamilyId, string>();
  for (const entry of parseOperatorProfile(sot)) {
    const m = /^motivation,?\s+for\s+(.+?)\s+roles?$/i.exec(entry.label.trim());
    if (m === null) continue;
    const family = familyNamed(m[1] ?? "");
    const value = stated(entry.text, false);
    if (family !== null && value !== null && !out.has(family)) out.set(family, value);
  }
  return out;
}

/** The answer an Operator Profile line states, by its exact label, or null. */
function recorded(entries: ReturnType<typeof parseOperatorProfile>, label: string): string | null {
  const found = entries.find((e) => e.label.toLowerCase() === label.toLowerCase());
  return found === undefined ? null : stated(found.text, true);
}

export function letterFacts(sot: string, family: RoleFamilyId | null): LetterFacts {
  const entries = parseOperatorProfile(sot);
  return {
    availability: recorded(entries, "Availability"),
    workRights: recorded(entries, "Work rights"),
    motivation: family === null ? null : (motivationLines(sot).get(family) ?? null),
  };
}

/**
 * What a scorer is told about the person's circumstances: the same Operator
 * Profile lines a letter writer reads, and graduation.
 *
 * Added 28 October 2026. The writers were handed work rights and availability
 * on 16 October and the scorer never was, so an ad's eligibility conditions
 * were judged against the blocks, which record neither. On the Claude route
 * DXC's 2027 graduate programme scored 26 for "the record does not state
 * citizenship or residency" and Mercer's actuarial graduate role 43 for "no
 * evidence of work rights", on a profile recording an Australian citizen who
 * graduated in December 2025. Read exactly as the letter facts are read, and
 * never composed: a missing line is null, and the scorer is told so.
 */
export interface StandingFacts {
  /** "Australian citizen (no sponsorship required)." or null. */
  workRights: string | null;
  /** "December 2025." or null. */
  graduation: string | null;
  /** "Available to start immediately." or null. */
  availability: string | null;
}

export function standingFacts(sot: string): StandingFacts {
  const entries = parseOperatorProfile(sot);
  return {
    workRights: recorded(entries, "Work rights"),
    graduation: recorded(entries, "Graduation"),
    availability: recorded(entries, "Availability"),
  };
}

/** The request section handing these facts to a scorer. SCORING says how they are used. */
export function describeStandingFacts(facts: StandingFacts): string {
  const line = (name: string, value: string | null, condition: string): string =>
    value === null
      ? `- ${name}: NOT RECORDED. An ad's condition on ${condition} is one the record does not meet.`
      : `- ${name}: ${value}`;
  return [
    "WHAT THE PERSON HAS RECORDED ABOUT THEIR CIRCUMSTANCES, from their own profile. These answer an ad's " +
      "eligibility conditions and nothing else: they are evidence of no skill, and no talking point cites them.",
    line("work rights", facts.workRights, "citizenship, residency or work rights"),
    line("graduation", facts.graduation, "when a degree was completed"),
    line("availability", facts.availability, "a start date"),
  ].join("\n");
}

/** The person's name as the Operator Profile gives it, for the sign-off check. */
export function senderName(sot: string): string | null {
  const found = parseOperatorProfile(sot).find((e) => e.label.toLowerCase() === "name");
  return found === undefined ? null : stated(found.text, false)?.replace(/[.]$/, "") ?? null;
}

/** Whether the recorded availability is an immediate start. */
export function startsImmediately(facts: LetterFacts): boolean {
  return facts.availability !== null && /\bimmediate(?:ly)?\b/i.test(facts.availability);
}

/**
 * The letter's closing sentences, chosen by ad id.
 *
 * Twelve of seventeen sent letters ended on the same two sentences, because
 * COVER_LETTER dictated them. Several closes, chosen by the ad id as
 * `ai/templates.ts` chooses a template: stable, so regenerating a letter does
 * not reshuffle it, and spread, so two letters written the same night differ.
 * Shared by every profile, so nothing here says anything about anybody except
 * an immediate start, and only where the record holds one. None takes the
 * "I am available to discuss how my experience can contribute to your team"
 * shape: the reviewer called that generic 21 times by 16 October.
 */
const CLOSES = [
  "Thank you for considering my application. I would be glad to talk about the role.",
  "Thank you for reading my application. I would welcome a conversation about the role.",
  "Thank you for your time, and I would be happy to talk about any of this in more detail.",
  "I would welcome the chance to talk about the role. Thank you for considering my application.",
];
const CLOSES_IMMEDIATE = [
  "I am available to start immediately. Thank you for considering my application; I would be glad to talk about the role.",
  "Thank you for reading my application. I can start immediately and would welcome a conversation about the role.",
  "I am available to start immediately, and I would be happy to talk about the role. Thank you for your time.",
  "Thank you for considering my application. I can start immediately and would welcome the chance to talk.",
];

/** Half the closes carry an immediate start, where the record holds one; the rest leave it to the opening. */
export function chooseClose(adId: string, facts: LetterFacts): string {
  const list = startsImmediately(facts) ? [...CLOSES, ...CLOSES_IMMEDIATE] : CLOSES;
  let hash = 0;
  for (let i = 0; i < adId.length; i += 1) hash = (hash * 31 + adId.charCodeAt(i)) >>> 0;
  return list[hash % list.length] ?? (list[0] as string);
}

/** Every close a letter may be given, for the tests. */
export const ALL_CLOSES: readonly string[] = [...CLOSES, ...CLOSES_IMMEDIATE];

/** The request section handing these facts to a letter writer or a reviewer. */
export function describeLetterFacts(facts: LetterFacts, close: string | null = null): string {
  const closeSaysIt = close !== null && /\bstart immediately\b/i.test(close);
  const lines = [
    "WHAT THE PERSON HAS STATED ABOUT THEMSELVES, from their own profile. The letter may state these in the " +
      "first person, once each, and nothing else about their circumstances. Never a notice period, never a salary.",
    facts.availability === null
      ? "- availability: NOT RECORDED. Say nothing about when they can start."
      : close === null
        ? `- availability: ${facts.availability} Stated at most once, in the opening paragraph or the close.`
        : closeSaysIt
          ? `- availability: ${facts.availability} The close below already says it; do not say it anywhere else.`
          : `- availability: ${facts.availability} Say it once, in the opening paragraph.`,
    facts.workRights === null
      ? "- work rights: NOT RECORDED. Say nothing about citizenship or visas."
      : `- work rights: ${facts.workRights} State it once and plainly, in the opening paragraph, without the bracketed note.`,
    facts.motivation === null
      ? "- why they want this kind of role: NOT RECORDED. The letter gives no reason for wanting the role and states no wish, " +
        "interest or plan of theirs. Nothing true can be said, so nothing is."
      : `- why they want this kind of role, in their own words: "${facts.motivation}" Restate it once, in one first-person ` +
        "sentence in the last paragraph, after the sentence on what the employer has done and before the closing " +
        "sentences. Keep its meaning and its scope; add no reason it does not give, and never turn it into wanting " +
        "to learn a skill the ad asks for.",
  ];
  if (close !== null) {
    lines.push(
      `- the close: end the last paragraph with exactly these sentences, word for word: "${close}" ` +
        "Not the close in the examples: every example ends the same way, and an employer who receives two letters notices.",
    );
  }
  return lines.join("\n");
}
