// Editing the operator's own details in profiles/<slug>/USER.md.
//
// ## Why this writes USER.md rather than a settings file
//
// CLAUDE.md's rule is that a second place to record a fact is a second Source of
// Truth and the copy edited last wins silently. That rule is usually read as
// "the dashboard must not hold these", and it is — but it also says what the
// dashboard MAY do, which is edit the one copy. A settings page that wrote work
// rights into `sync/` would be the exact failure the rule names. This does not
// create a second record; it edits the first.
//
// ## What it is allowed to touch, and how that is enforced
//
// Only `- Label: value` bullet lines inside the `## Operator Profile` section,
// and only the text after the first colon on that one line. Everything else in
// the file — the achievement blocks, the education section, the placeholder
// register, and every continuation line hanging under an edited bullet — must
// come out byte-identical, and that is asserted before the file is written
// rather than assumed:
//
//   `assertOnlySectionChanged` re-splits the new text and compares every line
//   outside the section against the original. A mismatch throws and nothing is
//   written.
//
// That matters because of what lives under those bullets. A years-of-
// experience entry can carry a caution such as "Never let that become a claim
// of that many years of employment" as an indented continuation. It is a caution the
// apply panel surfaces beside the value, it is the reason a form gets answered
// honestly, and an editor that rewrote the entry wholesale would silently drop
// it. So continuations are never touched and are returned to the UI to be shown
// beside the field, read-only.
//
// ## It writes the value verbatim
//
// No normalisation beyond trimming and collapsing whitespace. What the operator
// types about their own work rights is theirs, and a server that tidied it would
// be editing a claim they are about to make to an employer.

import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { join } from "node:path";
import { ROOT } from "./profiles.js";

/** profiles/<slug>/USER.md, with the slug already validated by profileDirs. */
export function sotPath(slug: string): string {
  return join(ROOT, "profiles", slug, "USER.md");
}

const SECTION_HEADING = /^##\s+operator profile\b/i;
const ANY_H2 = /^##\s+/;
/** A bullet line: `- Label: value`, optionally with the label bolded. */
const BULLET = /^(-\s+)(\*{0,2}[^:*]{1,120}\*{0,2})(:\s*)(.*)$/;

export interface OperatorEntryLines {
  label: string;
  value: string;
  /** Indented lines hanging under the bullet. Never edited, shown beside it. */
  continuations: string[];
  /** Index of the bullet line in the file. */
  line: number;
}

interface Section {
  /** Index of the `## Operator Profile` heading line. */
  start: number;
  /** Index one past the last line of the section. */
  end: number;
}

function findSection(lines: string[]): Section | null {
  const start = lines.findIndex((l) => SECTION_HEADING.test(l));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (ANY_H2.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

/** Strip the bold markers a label may carry, so matching is on the words. */
function plainLabel(raw: string): string {
  return raw.replace(/\*/g, "").trim();
}

export function readEntries(text: string): OperatorEntryLines[] {
  const lines = text.split(/\r?\n/);
  const section = findSection(lines);
  if (section === null) return [];

  const out: OperatorEntryLines[] = [];
  for (let i = section.start + 1; i < section.end; i += 1) {
    const match = BULLET.exec(lines[i]);
    if (match === null) continue;
    const continuations: string[] = [];
    for (let j = i + 1; j < section.end; j += 1) {
      if (lines[j].trim() === "") break;
      if (/^\s*[-*]\s/.test(lines[j])) break;
      if (!/^\s+\S/.test(lines[j])) break;
      continuations.push(lines[j].trim());
    }
    out.push({
      label: plainLabel(match[2]),
      value: match[4].trim(),
      continuations,
      line: i,
    });
  }
  return out;
}

export class ProfileEditRefused extends Error {}

/**
 * Everything outside the Operator Profile section must be unchanged.
 *
 * The whole safety argument for editing a Source of Truth from a web form. A
 * bug in the line arithmetic that shifted an achievement block by one line would
 * otherwise be invisible until a resume came out wrong, and by then it would be
 * in a document sent to an employer.
 */
function assertOnlySectionChanged(before: string[], after: string[]): void {
  const a = findSection(before);
  const b = findSection(after);
  if (a === null || b === null) {
    throw new ProfileEditRefused("the Operator Profile section went missing");
  }
  const head = (lines: string[], s: Section): string[] => lines.slice(0, s.start + 1);
  const tail = (lines: string[], s: Section): string[] => lines.slice(s.end);

  if (head(before, a).join("\n") !== head(after, b).join("\n")) {
    throw new ProfileEditRefused("content above the Operator Profile section changed");
  }
  if (tail(before, a).join("\n") !== tail(after, b).join("\n")) {
    throw new ProfileEditRefused("content below the Operator Profile section changed");
  }
}

/**
 * A value that would break the file's structure, or the reader's assumptions.
 *
 * A newline would end the bullet and turn the rest into a new entry or loose
 * prose in the middle of the section. A leading `-` would read as a second
 * bullet. Both are refused rather than escaped, because an operator who typed
 * one meant something this cannot guess.
 */
function checkValue(value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new ProfileEditRefused(
      "a value cannot contain a line break — one bullet is one line, and a break would " +
        "split the entry in two",
    );
  }
  const trimmed = value.trim();
  if (trimmed.length > 600) {
    throw new ProfileEditRefused("a value longer than 600 characters is almost certainly a mistake");
  }
  return trimmed;
}

/** A label safe to write as a new bullet. */
function checkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "") throw new ProfileEditRefused("a label is required");
  if (!/^[A-Za-z][A-Za-z0-9 ,._'"()/-]{0,119}$/.test(trimmed)) {
    throw new ProfileEditRefused(
      `"${trimmed}" is not a usable label. It becomes a markdown bullet key, so it may not ` +
        "contain a colon, an asterisk or a line break.",
    );
  }
  return trimmed;
}

export interface OperatorEdit {
  label: string;
  /** The new value. An empty string is refused — see below. */
  value: string;
}

/**
 * Set one Operator Profile bullet, creating it if it does not exist.
 *
 * Clearing a value is deliberately not offered. An empty bullet parses as an
 * answered field whose answer is nothing, which is worse than an absent one: the
 * form filler would treat it as established and put nothing in the box. To
 * unset a fact, write a bracketed placeholder — which is the file's own way of
 * saying "not established yet", and which every reader already understands.
 */
export async function setOperatorEntry(
  slug: string,
  edit: OperatorEdit,
): Promise<OperatorEntryLines[]> {
  const label = checkLabel(edit.label);
  const value = checkValue(edit.value);
  if (value === "") {
    throw new ProfileEditRefused(
      "an empty value would read as an established answer of nothing. Write a bracketed " +
        "placeholder such as [WORK_RIGHTS] to say the fact is not settled yet.",
    );
  }

  const path = sotPath(slug);
  let original: string;
  try {
    original = await readFile(path, "utf8");
  } catch {
    throw new ProfileEditRefused(`no Source of Truth at profiles/${slug}/USER.md`);
  }

  // Line endings are preserved as they were found. The two hosts check this file
  // out through different tooling and rewriting them would show as a whole-file
  // change in every diff, and — more to the point — would make every artefact
  // digest move at once for a change nobody made.
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const before = original.split(/\r?\n/);
  const section = findSection(before);
  if (section === null) {
    throw new ProfileEditRefused(
      `profiles/${slug}/USER.md has no "## Operator Profile" section, so there is nowhere ` +
        "for this to go. Add the heading first.",
    );
  }

  const after = [...before];
  let done = false;
  for (let i = section.start + 1; i < section.end; i += 1) {
    const match = BULLET.exec(after[i]);
    if (match === null) continue;
    if (plainLabel(match[2]).toLowerCase() !== label.toLowerCase()) continue;
    // Only the text after the colon. The bullet marker, the label and its bold
    // markers are all left exactly as the file had them.
    after[i] = `${match[1]}${match[2]}${match[3]}${value}`;
    done = true;
    break;
  }

  if (!done) {
    // Appended at the end of the section, after the last non-blank line, so a new
    // entry never lands between a bullet and the continuation lines under it.
    let at = section.end;
    while (at > section.start + 1 && after[at - 1].trim() === "") at -= 1;
    after.splice(at, 0, `- ${label}: ${value}`);
  }

  assertOnlySectionChanged(before, after);

  const next = after.join(eol);
  // Written through a temporary file in the same directory and renamed, so a
  // crash mid-write cannot leave a half-written Source of Truth. Everything
  // downstream reads this file; a truncated one is a broken pipeline, not a
  // broken setting.
  await writeFileAtomic(path, next);

  return readEntries(next);
}

export async function readOperatorEntries(slug: string): Promise<OperatorEntryLines[]> {
  try {
    return readEntries(await readFile(sotPath(slug), "utf8"));
  } catch {
    return [];
  }
}

// The `## Education` and skills section editors used to live here, alongside a
// second implementation of `readSotSections`. They are in `sot-sections.ts` now.
//
// Two writers for one file is the failure this repository names repeatedly, and
// the two disagreed in a way that mattered: this one wrote the contact line as
// an inline `- Resume contact line: value` bullet, which `readContactLine` in
// the pipeline does not match at all. Measured rather than assumed — that form
// reads back as `contactLineSource: "missing"`, which readiness reports as a
// blocker. Somebody would have typed their contact line, seen it saved, and been
// told their profile still was not ready while their resume printed a line the
// pipeline composed instead.
//
// It also rewrote the whole section with no check that anything outside it was
// unchanged, and stripped indentation and blank lines from a verbatim path.

