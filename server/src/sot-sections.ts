// The lines an employer reads word for word, edited from the dashboard.
//
// ## The gap this closes
//
// `readiness.ts` has a blocker called `placeholder-on-verbatim-path`, and its
// wording is exact: these lines "are copied into a resume with no filtering, so
// the bracketed token would be printed on a document sent to an employer".
// There are four such paths — the `## Education` lines, the `Resume summary`,
// the `Resume contact line`, and each block's `Role:` line.
//
// Nothing in the dashboard could edit any of them. The Settings page edits
// `## Operator Profile` bullets; `sot-append.ts` appends achievement blocks and
// only appends. So a person who registered through the sign-up page, uploaded
// their resume and had a model transcribe it reached a board with roles on it
// and eleven rendered PDFs, each printing, under EDUCATION:
//
//     [INSTITUTION] — [CITY], [STATE]
//     [QUALIFICATION_LINE]
//     [DATE_RANGE]. [RESULT_IF_ANY]
//
// with `validate` reporting zero errors, because guardrail 5 checks numbers and
// a bracket is not a number. Readiness called it a blocker and the render went
// ahead anyway. Without a shell on the machine there was no way out of it.
//
// `setup-guide.ts` says the dashboard deliberately never writes these, because
// "everything outside the Operator Profile bullets is somebody's own account of
// their own career, and a wizard that filled it in would be composing claims
// about a person's history". That reasoning is about **composing**. It is not an
// argument that a person may only type their own education in a text editor on
// somebody else's server. This composes nothing: it shows the exact bytes that
// are in the file, takes the exact bytes a person types, and writes those.
//
// The same distinction CLAUDE.md already draws about the settings page — "the
// rule against a second Source of Truth says the dashboard must not *hold* these
// facts; it does not say they can never be edited" — and about
// `employers-edit.ts`: "only the operator confirms one" is about who decides.
//
// ## The guard, and how it differs from the Operator Profile editor's
//
// `assertOnlySectionChanged` in `operator-profile.ts` compares the head and the
// tail around a section and leaves the region between them unchecked; the real
// safety there is that the write is a single array-element assignment.
//
// This is stronger, because the spans here are multi-line and the arithmetic is
// therefore worth checking. `replaceSpan` asserts that every byte before the
// replaced span and every byte after it is identical, so the only difference
// between the file before and the file after is the span the caller named. That
// is the whole-file property `sot-append.ts` gets from its prefix check, applied
// to a replacement rather than an append.
//
// It cannot check whether what was typed is TRUE. Nothing can, and pretending
// otherwise would be worse than saying so — `sot-append.ts` says the same about
// itself.

import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { profileRoot } from "./profiles.js";
import { readOperatorEntries, type OperatorEntryLines } from "./operator-profile.js";

/**
 * The four fields this edits, named as the dashboard already names them.
 *
 * `skills` is the odd one out, deliberately: `## Core Skills / Tags` is NOT read
 * by anything in the pipeline — a resume's SKILLS section is built from each
 * block's own `Tags:` line — so editing it changes the person's record and
 * changes no document. It is offered because the file is theirs and a section
 * they cannot correct is worse than one that does nothing; the page says which
 * it is, rather than letting somebody discover it from a resume that did not
 * change.
 */
export type SotSection = "education" | "skills" | "resumeSummary" | "resumeContactLine";

export class SectionEditRefused extends Error {}

/** The most a single field may be. Generous; a resume section is short. */
const MAX_SECTION_BYTES = 8 * 1024;

/**
 * Where the Education section lives.
 *
 * Mirrors `readEducation` in pipeline/src/scoring/profile-index.ts, which is
 * strict about the whole line: `## Education (draft)` reads as no education
 * section at all there, so it must read as none here too. Two parsers that
 * disagree about the same file is the failure `blockIds` in sot-append.ts was
 * written up for.
 */
const EDUCATION_HEADING = /^##\s+Education\s*$/i;
const ANY_H2 = /^##\s+/;

/**
 * The skills heading, matched loosely because no parser depends on it.
 *
 * The asymmetry with `EDUCATION_HEADING` is not an oversight. That one is strict
 * because `readEducation` is strict, and a heading this editor accepted and the
 * pipeline did not would mean somebody edits a section that never reaches a
 * resume. Nothing reads this one, so there is nothing to stay in step with.
 */
const SKILLS_HEADING = /^##\s+(?:core\s+)?skills(?:\s*\/\s*tags)?\b/i;

/** Mirrors `readContactLine`: a label line, then a backticked span below it. */
const CONTACT_LABEL = /resume contact line/i;

/**
 * Mirrors `exactField(markdown, "Resume summary")` in the pipeline's
 * profile-index.ts: a bullet whose label is exactly that, plus wrapped lines.
 * It matched any label starting "Resume summary" until 16 October 2026, when
 * `Resume summary, for data roles:` lines arrived; written above the general
 * one, the editor would have replaced a family's summary instead.
 */
const SUMMARY_BULLET = /^\s*[-*]\s*\*{0,2}Resume summary\*{0,2}\s*:/i;

interface Span {
  /** First line index of the replaceable region. */
  from: number;
  /** One past the last line of it. */
  to: number;
}

function sotPath(slug: string): string {
  return join(profileRoot(slug), "USER.md");
}

/**
 * Replace one span of lines and prove nothing else moved.
 *
 * The assertion is over the joined text rather than over the arrays, so a line
 * that changed only in its line ending is caught too.
 */
function replaceSpan(lines: string[], span: Span, replacement: string[]): string[] {
  const head = lines.slice(0, span.from);
  const tail = lines.slice(span.to);
  const after = [...head, ...replacement, ...tail];

  const headAfter = after.slice(0, span.from);
  const tailAfter = after.slice(span.from + replacement.length);
  if (head.join("\n") !== headAfter.join("\n")) {
    throw new SectionEditRefused("content above the edited section changed");
  }
  if (tail.join("\n") !== tailAfter.join("\n")) {
    throw new SectionEditRefused("content below the edited section changed");
  }
  return after;
}

/** The body of a `## ` section: everything after the heading, up to the next one. */
function findSection(lines: string[], heading: RegExp): Span | null {
  const start = lines.findIndex((l) => heading.test(l));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (ANY_H2.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  return { from: start + 1, to: end };
}

/**
 * The contact line's span: the label line and whatever holds its value.
 *
 * Two forms exist in real files and both are recognised. One form writes the
 * label on one line and the value in backticks below it; the example profile
 * writes `- Resume contact line: <value>` inline. Only the first is what
 * `readContactLine` actually matches — measured, not assumed: the inline form
 * reads back as `contactLineSource: "missing"`, which readiness reports as a
 * blocker. So that is the form this writes, and the other is recognised only so
 * that editing a profile written that way replaces it instead of leaving two.
 */
function findContact(lines: string[]): Span | null {
  const label = lines.findIndex((l) => CONTACT_LABEL.test(l));
  if (label === -1) return null;
  let end = label + 1;
  while (end < lines.length && (lines[end] ?? "").trim() === "") end += 1;
  if (end < lines.length && /^\s*`[^`]+`\s*$/.test(lines[end] ?? "")) end += 1;
  else end = label + 1;
  return { from: label, to: end };
}

/** The summary bullet and its wrapped continuation lines. */
function findSummary(lines: string[]): Span | null {
  const start = lines.findIndex((l) => SUMMARY_BULLET.test(l));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    if (line.trim() === "" || /^\s*[-*]\s/.test(line) || /^#/.test(line) || !/^\s+\S/.test(line)) {
      break;
    }
    end += 1;
  }
  return { from: start, to: end };
}

/** Where a new bullet goes when the profile has none: the Operator Profile section. */
function findOperatorProfileEnd(lines: string[]): number | null {
  const span = findSection(lines, /^##\s+operator profile\b/i);
  if (span === null) return null;
  let end = span.to;
  while (end > span.from && (lines[end - 1] ?? "").trim() === "") end -= 1;
  return end;
}

/**
 * Guidance under a heading, which belongs to the file and not to the editor.
 *
 * `profile-new.ts` scaffolds a `>` blockquote under several headings explaining
 * what goes there, and every reader of USER.md skips those lines. They have to
 * survive an edit: putting them in the box invites somebody to delete their own
 * instructions, and dropping them silently takes the only explanation of a
 * section away from the person least likely to already know it.
 *
 * So they are held back from the value and re-emitted above it on write.
 */
function splitGuidance(body: string[]): { guidance: string[]; content: string[] } {
  const guidance: string[] = [];
  let i = 0;
  while (i < body.length) {
    const line = body[i] ?? "";
    if (line.trim() === "") {
      // A blank line is part of the guidance only if more guidance follows it.
      // Otherwise it is the separator before the content.
      const next = body.slice(i + 1).find((l) => l.trim() !== "");
      if (next !== undefined && next.trim().startsWith(">")) {
        guidance.push(line);
        i += 1;
        continue;
      }
      break;
    }
    if (!line.trim().startsWith(">")) break;
    guidance.push(line);
    i += 1;
  }
  return { guidance, content: body.slice(i) };
}

function trimBlank(lines: string[]): string[] {
  let from = 0;
  let to = lines.length;
  while (from < to && (lines[from] ?? "").trim() === "") from += 1;
  while (to > from && (lines[to - 1] ?? "").trim() === "") to -= 1;
  return lines.slice(from, to);
}

/**
 * The four fields, plus the Operator Profile bullets.
 *
 * One request for everything the settings page renders about USER.md, which is
 * what it already asks for.
 */
export interface SotSections {
  operatorEntries: OperatorEntryLines[];
  education: string;
  skills: string;
  resumeSummary: string;
  resumeContactLine: string;
}

export async function readSotSections(slug: string): Promise<SotSections> {
  const operatorEntries = await readOperatorEntries(slug);
  let text: string;
  try {
    text = await readFile(sotPath(slug), "utf8");
  } catch {
    return { operatorEntries, education: "", skills: "", resumeSummary: "", resumeContactLine: "" };
  }
  const lines = text.split(/\r?\n/);

  const sectionBody = (span: Span | null): string =>
    span === null ? "" : trimBlank(splitGuidance(lines.slice(span.from, span.to)).content).join("\n");

  const contact = findContact(lines);
  let contactLine = "";
  if (contact !== null) {
    const slice = lines.slice(contact.from, contact.to).join("\n");
    const backticked = /`([^`]+)`/.exec(slice);
    contactLine =
      backticked !== null
        ? backticked[1].trim()
        : (lines[contact.from] ?? "").split(/:\s*/).slice(1).join(": ").trim();
  }

  const summary = findSummary(lines);
  const summaryText =
    summary === null
      ? ""
      : lines
          .slice(summary.from, summary.to)
          .join(" ")
          .replace(SUMMARY_BULLET, "")
          .replace(/\s+/g, " ")
          .trim();

  return {
    operatorEntries,
    education: sectionBody(findSection(lines, EDUCATION_HEADING)),
    skills: sectionBody(findSection(lines, SKILLS_HEADING)),
    resumeSummary: summaryText,
    resumeContactLine: contactLine,
  };
}

function checkValue(which: SotSection, value: string): void {
  if (Buffer.byteLength(value, "utf8") > MAX_SECTION_BYTES) {
    throw new SectionEditRefused(`that is longer than ${String(MAX_SECTION_BYTES)} bytes`);
  }
  if ((which === "resumeSummary" || which === "resumeContactLine") && /[\r\n]/.test(value)) {
    throw new SectionEditRefused("this one is a single line — remove the line breaks");
  }
  // A `##` inside the value would create a heading and end the section it sits
  // in, which is the one edit that could silently move everything below it.
  if (/^\s*##\s/m.test(value)) {
    throw new SectionEditRefused("a line starting with ## would split the file — remove it");
  }
  if (which === "resumeContactLine" && value.includes("`")) {
    throw new SectionEditRefused(
      "the contact line is written between backticks, so it cannot contain one",
    );
  }
}

/**
 * Write one section, or refuse.
 *
 * An empty value is allowed here and is refused by the Operator Profile editor,
 * and the asymmetry is deliberate. There, a blank bullet reads as an established
 * answer of nothing. Here, clearing the summary means "I do not want a
 * PROFESSIONAL SUMMARY on my resume", which `readiness.ts` reports as a note and
 * which the resume builder already handles by omitting the section. That is a
 * real answer, and it is not a claim.
 */
export async function setSotSection(
  slug: string,
  which: SotSection,
  raw: string,
): Promise<SotSections> {
  const value = raw.replace(/\r\n/g, "\n").replace(/\s+$/, "");
  checkValue(which, value);

  const path = sotPath(slug);
  let before: string;
  try {
    before = await readFile(path, "utf8");
  } catch {
    throw new SectionEditRefused("this profile has no USER.md yet");
  }

  // Preserved rather than normalised, exactly as `setOperatorEntry` preserves
  // it. A file that arrives with CRLF and leaves with LF is a diff on every line
  // of somebody's career record.
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const lines = before.split(/\r?\n/);

  let next: string[];
  if (which === "education" || which === "skills") {
    const heading = which === "education" ? EDUCATION_HEADING : SKILLS_HEADING;
    const span = findSection(lines, heading);
    if (span === null) {
      throw new SectionEditRefused(
        which === "education"
          ? "this USER.md has no `## Education` heading. Add one and try again — this editor " +
            "changes what is under a heading, it does not restructure the file."
          : "this USER.md has no skills heading to edit.",
      );
    }
    const { guidance } = splitGuidance(lines.slice(span.from, span.to));
    const content = trimBlank(value.split("\n"));
    const body = [...guidance];
    if (guidance.length === 0 || (guidance[guidance.length - 1] ?? "").trim() !== "") body.push("");
    if (content.length > 0) body.push(...content, "");
    next = replaceSpan(lines, span, body);
  } else if (which === "resumeContactLine") {
    const span = findContact(lines);
    // Written in the backticked form because that is the ONLY form
    // `readContactLine` matches. The inline `- Resume contact line: value` shape
    // reads back as `missing`, which readiness reports as a blocker — so an
    // editor that wrote it would let somebody type their contact line, see it
    // saved, and still be told their profile was not ready, while the resume
    // printed a line the pipeline composed for them instead.
    const replacement =
      value.trim() === ""
        ? []
        : [
            "- **Resume contact line** — copy verbatim as line 3 of any resume body or variant:",
            "",
            "  `" + value.trim() + "`",
          ];
    if (span === null) {
      const at = findOperatorProfileEnd(lines);
      if (at === null) {
        throw new SectionEditRefused("this USER.md has no `## Operator Profile` section to add it to");
      }
      next = replaceSpan(lines, { from: at, to: at }, replacement);
    } else {
      next = replaceSpan(lines, span, replacement);
    }
  } else {
    const span = findSummary(lines);
    const replacement = value.trim() === "" ? [] : [`- Resume summary: ${value.trim()}`];
    if (span === null) {
      const at = findOperatorProfileEnd(lines);
      if (at === null) {
        throw new SectionEditRefused("this USER.md has no `## Operator Profile` section to add it to");
      }
      next = replaceSpan(lines, { from: at, to: at }, replacement);
    } else {
      next = replaceSpan(lines, span, replacement);
    }
  }

  const text = next.join(eol);
  // Written through a temporary file and renamed, as `setOperatorEntry` does: a
  // half-written USER.md is a person's whole career record truncated. The pid is
  // in the name so two concurrent writes cannot land on one another.
  const tmp = `${path}.tmp-${String(process.pid)}`;
  await writeFile(tmp, text, "utf8");
  await rename(tmp, path);

  return readSotSections(slug);
}
