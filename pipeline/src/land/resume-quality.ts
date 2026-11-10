// Mechanical checks on a resume body, enforced at the landing door for every
// instrument.
//
// Written on 29 September 2026 after reading the 17 resumes sent in the previous
// two days. Sixteen came from gpt-4o-mini and every one of them had at least one
// of these faults; the one written by the skill had none. A stronger model makes
// them rarer, but the reason to check mechanically is that the next small model,
// or the local router, will make them again, and each is a false or broken line
// on a document an employer reads.
//
// Each check is phrased as a presence rather than an absence, so an empty or
// unreadable resume cannot satisfy it by having nothing to look at.

import type { IndexedBlock } from "../scoring/profile-index.js";

/** The organisation in a Role line: "Software Engineer — Harbourline Tax (Harbourline Group), ..." gives "Harbourline Tax". */
function organisationOf(role: string): string {
  const after = role.split(/\s[—–-]\s/)[1] ?? "";
  return after.split(/[(,]/)[0].trim();
}

/** A period that has ended: it names a year and does not say it is ongoing. */
function hasEnded(period: string): boolean {
  return /\b(19|20)\d{2}\b/.test(period) && !/\b(present|current|ongoing|now)\b/i.test(period);
}

/** Tags are hyphenated lower-case keys meant for matching, not for a reader. */
const TAG_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)+$/;

/** Lines a resume counts as achievements. */
const BULLET = /^\s*[-•*]\s+\S/;

/** The fewest achievement lines a tailored resume may carry. */
export const MIN_BULLETS = 5;

export function resumeQualityProblems(resume: string, blocks: IndexedBlock[]): string[] {
  const problems: string[] = [];
  const lines = resume.split(/\r?\n/);

  // A role that has ended may not be written as current. gpt-4o-mini wrote
  // "Harbourline Tax ... (present)" on eleven resumes because it was never shown the
  // dates; this refuses the line whatever the model was shown.
  const ended = blocks
    .filter((b) => hasEnded(b.period))
    .map((b) => organisationOf(b.role))
    .filter((org) => org.length >= 3);
  lines.forEach((line, i) => {
    if (!/\bpresent\b/i.test(line)) return;
    const org = ended.find((o) => line.toLowerCase().includes(o.toLowerCase()));
    if (org !== undefined) {
      problems.push(`line ${i + 1} writes "${org}" as current, but that role has ended: ${line.trim()}`);
    }
  });

  // Skills written as the record's matching tags ("customer-facing",
  // "multilingual-service") are internal keys, not skills a reader recognises.
  const tagSet = new Set(blocks.flatMap((b) => b.tags.map((t) => t.toLowerCase())));
  const skillsAt = lines.findIndex((l) => /^\s*skills\b/i.test(l));
  if (skillsAt !== -1) {
    const section: string[] = [];
    for (let i = skillsAt + 1; i < lines.length && !/^[A-Z][A-Z &]{3,}$/.test(lines[i].trim()); i++) {
      section.push(lines[i]);
    }
    const items = section
      .join(",")
      .split(/[,:\n]/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t !== "");
    const tags = items.filter((t) => TAG_SHAPE.test(t) && tagSet.has(t));
    if (tags.length >= 2) {
      problems.push(`the skills section lists internal tags rather than skills: ${tags.slice(0, 5).join(", ")}`);
    }
  }

  // Too thin to be worth sending. One tailored resume went out with a single
  // achievement line, and most of the rest with three.
  const bullets = lines.filter((l) => BULLET.test(l)).length;
  if (bullets < MIN_BULLETS) {
    problems.push(`only ${bullets} achievement line(s); a tailored resume needs at least ${MIN_BULLETS}`);
  }

  return problems;
}
