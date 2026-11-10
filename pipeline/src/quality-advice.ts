// Advice on a resume or a cover letter: what makes a true document weaker than
// it needs to be. Reported, never enforced.
//
// ## Why this is advice and not a refusal
//
// Everything that makes a document FALSE is refused at the door: numbers
// (guardrail 5), placement (guardrail 8), seniority (guardrail 6), an ended role
// written as current, tags printed as skills, a resume too thin to send
// (`land/resume-quality.ts`), and the AI-tells list for letters. Those are
// refusals because each is a false or broken line in front of an employer.
//
// What is here is different in kind. "Responsible for" is true and weak. A
// letter that never names the employer is true and generic. A bullet that runs
// to four lines is true and unread. None of it is a claim anybody could be
// caught out on, so none of it may stop a role from landing or stop a night's
// applications -- `validate.ts`'s exit code gates the autopilot, and a style
// rule with an error's severity would repeat the 25 September incident where
// 21 old headlines stopped every application for a profile.
//
// So the checks warn at landing, are summarised by `validate`, and are listed in
// full by `npm run quality`. A writer (the skill, or a provider model through
// `ai/instructions.ts`) is told the same rules up front, which is where they do
// the most good.
//
// ## Nothing here repairs anything
//
// CLAUDE.md is explicit that nothing rewrites prose after the guardrails have
// judged it. These functions return findings and do not touch the text.
//
// ## Deliberately not in `ai-tells.ts`
//
// That list is a refusal list for letters on every route. Adding resume
// cliches to it would widen what refuses a letter, which is the opposite of
// what this file is for.

/** One piece of advice about a document. */
export interface QualityAdvice {
  /** Stable key, so findings can be counted across many documents. */
  check: string;
  /** 1-based line in a resume, or 1-based paragraph in a letter. */
  at?: number;
  detail: string;
}

/** A letter as far as advice needs it. */
export interface LetterForAdvice {
  greeting: string;
  paragraphs: string[];
  /** The employer as the evaluation records it. Empty means unknown. */
  company?: string;
}

/**
 * Words that read as filler to a person screening resumes: self-description
 * nobody can check. Matched case-insensitively on word boundaries.
 */
export const CLICHES: string[] = [
  "results-driven",
  "results driven",
  "results-oriented",
  "team player",
  "hard-working",
  "hardworking",
  "detail-oriented",
  "detail oriented",
  "self-starter",
  "go-getter",
  "synergy",
  "think outside the box",
  "passionate",
  "highly motivated",
  "motivated individual",
  "fast learner",
  "quick learner",
  "strong work ethic",
  "excellent communication skills",
  "proven ability",
  "go-to person",
  "wear many hats",
  "value-add",
  "best-in-class",
  "leverage",
  "leveraged",
  "leveraging",
  "seamless",
  "seamlessly",
  "cutting-edge",
  "world-class",
  "meticulous",
];

/**
 * Openers that describe a duty rather than something done.
 *
 * "Helped", "Assisted" and "Participated in" are deliberately absent. On the
 * first run over real resumes they were the three commonest findings, and every
 * one was quoted from USER.md, where they state honestly that the person had a
 * supporting part: "Helped run the Concord Farmers Markets". Advice to replace
 * them is advice to write "Ran", which is guardrail 6 in a style guide's
 * clothing.
 */
const WEAK_OPENER =
  /^(responsible for|worked on|working on|involved in|duties (included|include)|tasked with|in charge of|exposure to|gained exposure|was part of)\b/i;

/** First person, which a resume's implied subject makes redundant. */
const FIRST_PERSON = /(^|[^\w'])(I|I'm|I've|I'd|[Mm]y|me|[Mm]yself)(?=$|[^\w'])/;

/** A section heading, as `pdf.ts` reads one. */
const HEADING = /^[A-Z][A-Z &/]{2,38}$/;

const LONG_BULLET_CHARS = 250;
const SHORT_BULLET_CHARS = 25;
// Two pages since 12 October 2026 (land/document-quality.ts MAX_WRAPPED_LINES).
const MAX_CONTENT_LINES = 85;
const MAX_SAME_OPENING = 3;

function clicheIn(text: string): string | null {
  const lower = text.toLowerCase();
  for (const phrase of CLICHES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^a-z])${escaped}($|[^a-z])`, "i").test(lower)) return phrase;
  }
  return null;
}

function bulletText(line: string): string | null {
  const m = /^\s*-\s+(.*\S)\s*$/.exec(line);
  return m === null ? null : m[1];
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Advice on one resume body.
 *
 * The first three non-empty lines are the name, headline and contact line and
 * are not the writer's prose, so they are skipped for style checks.
 */
export function resumeAdvice(resume: string): QualityAdvice[] {
  const advice: QualityAdvice[] = [];
  const lines = resume.split(/\r?\n/);

  let seen = 0;
  let headerEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    seen += 1;
    if (seen === 3) {
      headerEnd = i;
      break;
    }
  }

  const sections = new Map<string, number>();
  let section = "";
  const openings = new Map<string, number>();
  const bullets = new Map<string, number>();
  let summaryChars = 0;

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (i <= headerEnd || line === "") return;
    if (HEADING.test(line)) {
      section = line;
      sections.set(line, i + 1);
      return;
    }

    if (/^(•|\*|·)\s*/.test(line)) {
      advice.push({
        check: "bullet-character",
        at: i + 1,
        detail: 'bullets must start with "- "; this one renders as plain body text',
      });
    }

    // Education lines are copied verbatim from USER.md, so they are the
    // person's own words and are not advised on.
    if (section === "EDUCATION") return;

    // A problem set listed as a project (16 October 2026 diagnosis): an
    // exercise somebody else set reads as filler beside things that were built
    // or analysed end to end. True, so advice rather than a refusal.
    if (section === "PROJECTS" && bulletText(raw) === null && /\bproblem sets?\b/i.test(line)) {
      advice.push({
        check: "problem-set",
        at: i + 1,
        detail: `a problem set is listed as a project; a project that was built or analysed end to end is stronger evidence where one answers the ad: ${line}`,
      });
    }

    if (section === "PROFESSIONAL SUMMARY") summaryChars += line.length;

    if (FIRST_PERSON.test(line)) {
      advice.push({
        check: "first-person",
        at: i + 1,
        detail: `a resume's subject is implied; drop "I" and "my": ${line}`,
      });
    }
    const cliche = clicheIn(line);
    if (cliche !== null) {
      advice.push({
        check: "cliche",
        at: i + 1,
        detail: `"${cliche}" is self-description nobody can check; state what was done instead`,
      });
    }

    const bullet = bulletText(raw);
    if (bullet === null) return;

    if (WEAK_OPENER.test(bullet)) {
      advice.push({
        check: "weak-opener",
        at: i + 1,
        detail: `starts with a duty rather than an action; lead with the verb for what was done: ${bullet}`,
      });
    }
    if (bullet.length > LONG_BULLET_CHARS) {
      advice.push({
        check: "long-bullet",
        at: i + 1,
        detail: `${String(bullet.length)} characters; past about two printed lines a bullet stops being read`,
      });
    }
    if (bullet.length < SHORT_BULLET_CHARS && !/^(stack|tools|tech)\b/i.test(bullet)) {
      advice.push({
        check: "thin-bullet",
        at: i + 1,
        detail: `too short to say what was done and with what: ${bullet}`,
      });
    }
    const key = normalise(bullet);
    if (bullets.has(key)) {
      advice.push({
        check: "duplicate-bullet",
        at: i + 1,
        detail: `repeats line ${String(bullets.get(key))}; one piece of evidence presented twice`,
      });
    } else {
      bullets.set(key, i + 1);
    }
    const opening = bullet.split(/\s+/)[0].toLowerCase();
    if (!/^(stack|tools|tech)\b/.test(opening)) openings.set(opening, (openings.get(opening) ?? 0) + 1);
  });

  for (const [word, count] of openings) {
    if (count > MAX_SAME_OPENING) {
      advice.push({
        check: "repeated-opening",
        detail: `${String(count)} bullets start with "${word}"; vary the verb so each line reads as its own result`,
      });
    }
  }

  const contentLines = lines.filter((l) => l.trim() !== "").length;
  if (contentLines > MAX_CONTENT_LINES) {
    advice.push({
      check: "length",
      detail: `${String(contentLines)} lines, which runs past two pages; cut the entries that answer the ad least`,
    });
  }
  if (summaryChars > 600) {
    advice.push({
      check: "long-summary",
      detail: `the summary is ${String(summaryChars)} characters; two or three lines is what gets read`,
    });
  }

  if (!sections.has("EXPERIENCE") && !sections.has("PROJECTS")) {
    advice.push({ check: "missing-section", detail: "no EXPERIENCE or PROJECTS section" });
  }
  if (!sections.has("SKILLS")) advice.push({ check: "missing-section", detail: "no SKILLS section" });
  if (!sections.has("EDUCATION")) advice.push({ check: "missing-section", detail: "no EDUCATION section" });

  advice.push(...entriesWithoutEvidence(lines));
  return advice;
}

/**
 * An EXPERIENCE or PROJECTS entry whose heading has no bullet under it. Only
 * the heading prints, and a reader sees a job title with nothing to say for it.
 */
function entriesWithoutEvidence(lines: string[]): QualityAdvice[] {
  const advice: QualityAdvice[] = [];
  let section = "";
  let heading: { text: string; at: number } | null = null;
  let hasBody = false;

  const close = (): void => {
    if (heading !== null && !hasBody && (section === "EXPERIENCE" || section === "PROJECTS")) {
      advice.push({ check: "empty-entry", at: heading.at, detail: `no lines under "${heading.text}"` });
    }
    heading = null;
    hasBody = false;
  };

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (HEADING.test(line)) {
      close();
      section = line;
      return;
    }
    if (line === "") {
      close();
      return;
    }
    if (heading === null) heading = { text: line, at: i + 1 };
    else hasBody = true;
  });
  close();
  return advice;
}

/** Legal suffixes and generic words that do not identify an employer. */
const COMPANY_NOISE =
  /\b(pty|ltd|limited|inc|incorporated|llc|plc|group|holdings|australia|australian|aus|services|solutions|the|and|co|company|corporation|corp|international|global|nsw|sydney)\b/gi;

/** The words of an employer's name that identify it. */
export function distinctiveCompanyWords(company: string): string[] {
  return company
    .replace(COMPANY_NOISE, " ")
    .split(/[^A-Za-z0-9&]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3);
}

const LETTER_MIN_WORDS = 150;
const LETTER_MAX_WORDS = 450;
const PARAGRAPH_MAX_WORDS = 140;

function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => w !== "").length;
}

/** Advice on one cover letter. */
export function letterAdvice(letter: LetterForAdvice): QualityAdvice[] {
  const advice: QualityAdvice[] = [];
  const body = letter.paragraphs.join("\n\n");

  if (/to whom it may concern|dear\s+sirs?\b|sir\s*(\/|or)\s*madam/i.test(letter.greeting)) {
    advice.push({
      check: "generic-greeting",
      detail: `"${letter.greeting.trim()}" reads as a form letter; "Dear Hiring Manager," is the neutral default`,
    });
  }

  const first = (letter.paragraphs[0] ?? "").trim();
  if (/^my name is\b/i.test(first)) {
    advice.push({
      check: "weak-opening",
      at: 1,
      detail: "opens with a name the letterhead already gives; open with the role and the strongest piece of evidence",
    });
  }

  const company = (letter.company ?? "").trim();
  if (company !== "") {
    const words = distinctiveCompanyWords(company);
    const lower = body.toLowerCase();
    if (words.length > 0 && !words.some((w) => lower.includes(w.toLowerCase()))) {
      advice.push({
        check: "never-names-employer",
        detail: `the letter never names ${company}; a letter that could be sent anywhere reads as though it was`,
      });
    }
  }

  const words = wordCount(body);
  if (words < LETTER_MIN_WORDS) {
    advice.push({ check: "letter-length", detail: `${String(words)} words; under ${String(LETTER_MIN_WORDS)} reads as a note rather than a case` });
  } else if (words > LETTER_MAX_WORDS) {
    advice.push({ check: "letter-length", detail: `${String(words)} words; past ${String(LETTER_MAX_WORDS)} the evidence gets skimmed` });
  }

  letter.paragraphs.forEach((p, i) => {
    const count = wordCount(p);
    if (count > PARAGRAPH_MAX_WORDS) {
      advice.push({ check: "long-paragraph", at: i + 1, detail: `${String(count)} words in one paragraph; split it or cut it` });
    }
    const cliche = clicheIn(p);
    if (cliche !== null) {
      advice.push({ check: "cliche", at: i + 1, detail: `"${cliche}" is self-description nobody can check` });
    }
    if (/\bunfortunately\b|\bapologi[sz]e\b|\bI (only|just) have\b|\black of experience\b|\bI know I (do not|don't|lack)\b/i.test(p)) {
      advice.push({
        check: "self-undermining",
        at: i + 1,
        detail: "states a gap apologetically; say what is missing plainly and what the nearest evidence is",
      });
    }
  });

  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const startsWithI = sentences.filter((s) => /^I\b/.test(s)).length;
  if (sentences.length >= 6 && startsWithI / sentences.length >= 0.6) {
    advice.push({
      check: "monotone-opening",
      detail: `${String(startsWithI)} of ${String(sentences.length)} sentences start with "I"; lead some with the work or the employer`,
    });
  }

  return advice;
}

/** One line per finding, for a landing report or `npm run quality`. */
export function describeAdvice(advice: QualityAdvice): string {
  return `${advice.check}${advice.at === undefined ? "" : ` @${String(advice.at)}`}: ${advice.detail}`;
}

/**
 * Count findings by check across many documents, most common first.
 *
 * `validate` prints this rather than every finding: a run that prints a
 * thousand warnings has stopped being read, which is the reason staleness is
 * summarised there too.
 */
export function summariseAdvice(perDocument: Map<string, QualityAdvice[]>): { documents: number; affected: number; counts: [string, number][] } {
  const counts = new Map<string, number>();
  let affected = 0;
  for (const advice of perDocument.values()) {
    if (advice.length > 0) affected += 1;
    for (const a of advice) counts.set(a.check, (counts.get(a.check) ?? 0) + 1);
  }
  return {
    documents: perDocument.size,
    affected,
    counts: [...counts.entries()].sort((a, b) => b[1] - a[1]),
  };
}
