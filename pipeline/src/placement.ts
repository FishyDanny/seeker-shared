// Guardrail 8 over everything already on disk, and the one repair that is safe.
//
//   npm run placement -- --profile danny            report
//   npm run placement -- --profile danny --fix      move misplaced entries
//   npm run placement -- --profile danny --json
//
// `validate.ts` raises the same findings as part of a run. This exists because
// the fix is bulk work: a profile that has been generating resumes for weeks
// before somebody declared its sections has the same misplacement repeated
// across hundreds of files, and correcting those one at a time is not a thing
// anybody does.
//
// ## Why --fix is allowed to touch generated prose, when nothing else is
//
// The repo's standing rule is that nothing rewrites generated prose — stated for
// `ai-tells.ts` as "Report and refuse; never repair", because a pass that
// rewrote a sentence to clear a check would be composing prose about a real
// person after every guardrail had already passed.
//
// This does not do that. It moves an entry, with its bullets, from under one
// heading to under another. No word changes, no sentence is written, no fact is
// altered, and the resulting document says strictly less about the candidate
// than the one it replaced — it stops claiming that coursework was a job. It is
// the same class of operation `scoring/resume.ts` calls "a mechanical
// rearrangement", and it is the exact remedy guardrail 8 names.
//
// It still refuses in one case rather than guessing: an entry whose block cannot
// be attributed with confidence is left where it is and reported, because moving
// a line on a maybe would be the fabrication running in the other direction.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, type Profile } from "./profile.js";
import { loadProfileIndex } from "./scoring/profile-index.js";
import { buildSignatures, checkPlacement, sectionKind, type PlacementFinding } from "./guardrail8.js";
import type { IndexedBlock, ResumeSection } from "./scoring/profile-index.js";

/** The heading a section of each kind is written as, when one has to be created. */
const HEADING_FOR: Record<ResumeSection, string> = {
  experience: "EXPERIENCE",
  projects: "PROJECTS",
  leadership: "LEADERSHIP",
};

/** Order sections appear in, matching scoring/resume.ts so both agree. */
const SECTION_ORDER: ResumeSection[] = ["experience", "projects", "leadership"];

interface Entry {
  /** The role, project or course line. */
  head: string;
  /** Its bullets and any wrapped body lines. */
  body: string[];
  /**
   * Whether a blank line preceded this entry in the source.
   *
   * Recorded so re-emitting a document does not reformat the parts of it that
   * were not touched. Role entries are separated by blank lines and the lines of
   * a PROFESSIONAL SUMMARY are not, but both parse as entries here — so a
   * renderer that spaced them uniformly would turn a three-line summary into
   * three paragraphs on every resume it repaired. The PDF is identical either
   * way, which is exactly why it would have gone unnoticed.
   */
  spacedBefore: boolean;
}

interface Section {
  heading: string;
  entries: Entry[];
}

interface Document {
  /** Name, target title, contact — everything before the first heading. */
  header: string[];
  sections: Section[];
}

function isHeading(line: string): boolean {
  const t = line.trim();
  if (t.length < 3 || t.length > 40) return false;
  if (/[a-z]/.test(t)) return false;
  return /[A-Z]/.test(t);
}

/**
 * Parse a resume body into headings and the entries beneath them.
 *
 * An entry starts at the first non-bullet, non-blank line under a heading and
 * runs until the next such line, so its bullets travel with it. A prose section
 * like PROFESSIONAL SUMMARY parses as several one-line entries, which is
 * harmless: nothing moves an entry out of a section this file does not classify
 * as employment.
 */
function parseDocument(text: string): Document {
  const lines = text.split(/\r?\n/);
  const doc: Document = { header: [], sections: [] };
  let section: Section | null = null;
  let entry: Entry | null = null;
  let blankRun = false;

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const trimmed = line.trim();

    if (isHeading(trimmed)) {
      section = { heading: trimmed, entries: [] };
      doc.sections.push(section);
      entry = null;
      blankRun = false;
      continue;
    }

    if (section === null) {
      if (trimmed !== "") doc.header.push(trimmed);
      continue;
    }

    if (trimmed === "") {
      blankRun = true;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed) && entry !== null) {
      entry.body.push(trimmed);
      blankRun = false;
      continue;
    }

    entry = { head: trimmed, body: [], spacedBefore: blankRun };
    section.entries.push(entry);
    blankRun = false;
  }

  return doc;
}

/** Re-emit a document in the format pdf.ts parses. */
function renderDocument(doc: Document): string {
  const out: string[] = [...doc.header];
  for (const section of doc.sections) {
    if (section.entries.length === 0) continue;
    out.push("", section.heading);
    section.entries.forEach((entry, i) => {
      if (i > 0 && entry.spacedBefore) out.push("");
      out.push(entry.head, ...entry.body);
    });
  }
  return `${out.join("\n").trim()}\n`;
}

/**
 * Find or create the section a misplaced entry belongs under.
 *
 * A created section is inserted in `SECTION_ORDER` position rather than appended,
 * so a resume that gains a PROJECTS heading gets it after EXPERIENCE and before
 * SKILLS — where a reader expects it, and where `scoring/resume.ts` would have
 * put it.
 */
function sectionFor(doc: Document, target: ResumeSection): Section {
  const existing = doc.sections.find((s) => sectionKind(s.heading) === target);
  if (existing !== undefined) return existing;

  const created: Section = { heading: HEADING_FOR[target], entries: [] };
  const rank = SECTION_ORDER.indexOf(target);

  // After the last section whose kind ranks before this one; failing that,
  // before the first section that is neither experience, projects nor
  // leadership (SKILLS, EDUCATION); failing that, at the end.
  let insertAt = -1;
  doc.sections.forEach((s, i) => {
    const kind = sectionKind(s.heading);
    const other = SECTION_ORDER.indexOf(kind as ResumeSection);
    if (other !== -1 && other < rank) insertAt = i + 1;
  });
  if (insertAt === -1) {
    const firstTail = doc.sections.findIndex(
      (s) => !SECTION_ORDER.includes(sectionKind(s.heading) as ResumeSection),
    );
    insertAt = firstTail === -1 ? doc.sections.length : firstTail;
  }

  doc.sections.splice(insertAt, 0, created);
  return created;
}

export interface FileFindings {
  file: string;
  findings: PlacementFinding[];
}

/**
 * Move every entry an error finding names into the section its block declares.
 *
 * Returns null when nothing moved, so the caller can leave the file untouched
 * rather than rewriting it with identical content and a fresh mtime — which
 * would strand the file's own staleness verdict for no reason.
 */
export function repair(
  text: string,
  findings: readonly PlacementFinding[],
  blocks: readonly IndexedBlock[],
): { text: string; moved: string[] } | null {
  const errors = findings.filter((f) => f.severity === "error" && f.block_id !== undefined);
  if (errors.length === 0) return null;

  const byId = new Map(blocks.map((b) => [b.id, b]));
  const doc = parseDocument(text);
  const moved: string[] = [];

  for (const finding of errors) {
    const block = byId.get(finding.block_id as string);
    if (block === undefined || block.section === null) continue;

    // Located by the entry's own text rather than by line number: the document
    // is rebuilt as entries are moved, so an index taken from the original file
    // stops meaning anything after the first move.
    let source: Section | undefined;
    let index = -1;
    for (const section of doc.sections) {
      const at = section.entries.findIndex((e) => e.head === finding.text);
      if (at !== -1 && sectionKind(section.heading) === "experience") {
        source = section;
        index = at;
        break;
      }
    }
    if (source === undefined || index === -1) continue;

    const [entry] = source.entries.splice(index, 1);
    // A moved entry is a role-style entry wherever it lands, so it takes the
    // blank line that separates one from the next.
    sectionFor(doc, block.section).entries.push({ ...entry, spacedBefore: true });
    moved.push(`${finding.block_id} -> ${HEADING_FOR[block.section]}`);
  }

  if (moved.length === 0) return null;
  return { text: renderDocument(doc), moved };
}

interface Target {
  label: string;
  path: string;
}

async function collectTargets(profile: Profile): Promise<Target[]> {
  const targets: Target[] = [];
  try {
    for (const file of (await readdir(profile.resumesDir)).filter((f) => f.endsWith(".txt"))) {
      targets.push({ label: `resumes/${file}`, path: join(profile.resumesDir, file) });
    }
  } catch {
    // No resumes yet is normal.
  }
  try {
    for (const file of (await readdir(profile.variantsDir)).filter((f) => f.endsWith(".txt"))) {
      targets.push({ label: `resume-variants/${file}`, path: join(profile.variantsDir, file) });
    }
  } catch {
    // No variants yet is normal.
  }
  return targets;
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const fix = process.argv.includes("--fix");
  const asJson = process.argv.includes("--json");

  const index = await loadProfileIndex(profile.sotPath);
  const signatures = buildSignatures(index.blocks);

  const undeclared = index.blocks.filter((b) => b.available && b.section === null);
  const targets = await collectTargets(profile);

  const results: FileFindings[] = [];
  let attributed = 0;
  let unattributed = 0;
  let repaired = 0;

  for (const target of targets) {
    const text = await readFile(target.path, "utf8");
    const report = checkPlacement(text, index.blocks, signatures);
    attributed += report.attributed;
    unattributed += report.unattributed;
    if (report.findings.length === 0) continue;

    results.push({ file: target.label, findings: report.findings });

    if (fix) {
      const fixed = repair(text, report.findings, index.blocks);
      if (fixed !== null) {
        await writeFile(target.path, fixed.text, "utf8");
        repaired += 1;
      }
    }
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          profile: profile.slug,
          checked: targets.length,
          attributed,
          unattributed,
          undeclared_blocks: undeclared.map((b) => b.id),
          files: results,
        },
        null,
        2,
      ),
    );
    return;
  }

  const errors = results.flatMap((r) => r.findings.filter((f) => f.severity === "error"));
  const warnings = results.flatMap((r) => r.findings.filter((f) => f.severity === "warning"));

  for (const result of results) {
    for (const finding of result.findings) {
      console.log(`${finding.severity === "error" ? "ERROR" : "warn "} ${result.file}:${finding.line}`);
      console.log(`      ${finding.message}`);
    }
  }

  // Stated every run, not only when something is wrong. A count of findings with
  // no denominator reads as a clean bill of health, and the honest report is that
  // some entry lines could not be placed at all.
  console.log("");
  console.log(
    `placement [${profile.slug}]: ${targets.length} document(s), ${attributed} entry line(s) ` +
      `attributed to a block, ${unattributed} unattributed (not checked)`,
  );
  if (undeclared.length > 0) {
    // The partial-coverage trap, and the reason it belongs here: an undeclared
    // block cannot be placed wrongly OR rightly, so every entry rendering it is
    // silently exempt from the guardrail this command exists to enforce.
    console.log(
      `  ${undeclared.length} available block(s) declare no section, so nothing renders them ` +
        `can be checked: ${undeclared.map((b) => b.id).join(", ")}`,
    );
  }
  console.log(`  ${errors.length} error(s), ${warnings.length} warning(s)`);

  if (fix) {
    console.log(
      `  --fix rewrote ${repaired} document(s). Re-render them: ` +
        `npm run render -- --profile ${profile.slug}`,
    );
  } else if (errors.length > 0) {
    console.log(`  Run again with --fix to move the misplaced entries.`);
  }

  if (!fix && errors.length > 0) process.exit(1);
}

if (/[\\/]placement\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("placement failed:", err);
    process.exit(1);
  });
}
