// The cover letter a SEEK application actually carries.
//
// Extracted from autopilot.ts on 8 August 2026, because the supervised
// `--drive` path never had it. That path passed no letter at all, so the driver
// took its "no letter for this role" branch and explicitly told SEEK not to
// include one — on roles that had a generated letter sitting beside them, and in
// at least one case on an ad whose own text asked for a covering letter.
//
// It is the same failure shape the driver was built to prevent: a decision made
// by omission, indistinguishable on screen from a decision somebody took. One
// implementation, used by both paths, is the fix — a second copy here would
// eventually disagree with the first about what reaches an employer.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generatedHistoryOf, replacedParagraphs } from "../cover-letter.js";

/** Only the parts of a letter record that become typed text. */
interface LetterRecord {
  greeting?: string;
  paragraphs?: string[];
  sign_off?: string;
  /** The letter's generation stamp; on an edit, the stamp of its Save (`updated_at`) is what is read. */
  generated_at?: string;
  updated_at?: string;
}

/**
 * The cover letter for this role as plain text, with the operator's edits applied.
 * His paragraphs apply only where they are his (`replacedParagraphs`); a
 * greeting or sign-off he typed always does.
 *
 * SEEK's Quick Apply takes a letter as typed text rather than an attachment, so
 * the rendered PDF is not what goes: the words are. The operator's edits live in
 * the dashboard-owned `cover-letter-edits.json` and win over the generated
 * record, which is the same precedence the renderer uses — regenerating the
 * evidence trail never rewrites what they typed, and what they typed is what
 * should reach the employer.
 *
 * Returns undefined when the role earned no letter, which is the normal state
 * below `coverLetterThreshold` and is not a failure.
 */
export async function loadCoverLetter(
  syncRoot: string,
  jobId: string,
): Promise<string | undefined> {
  let record: LetterRecord;
  try {
    record = JSON.parse(
      await readFile(join(syncRoot, "cover-letters", `${jobId}.json`), "utf8"),
    ) as LetterRecord;
  } catch {
    return undefined;
  }

  let edit: LetterRecord = {};
  try {
    const edits = JSON.parse(
      await readFile(join(syncRoot, "cover-letter-edits.json"), "utf8"),
    ) as Record<string, LetterRecord>;
    edit = edits[jobId] ?? {};
  } catch {
    // No edits file is the normal state. The generated letter stands.
  }

  const greeting = edit.greeting ?? record.greeting ?? "";
  // His paragraphs win, and only his (final review B, round 4, R3-6): the
  // dashboard's Save holds the generated paragraphs as they were when he fixed
  // the greeting, and once the letter is written again those are an earlier
  // letter's, which the send-time checks never read. The same reading as
  // freshness and the renderer (`replacedParagraphs`).
  // And not a Save made before the letter was last written (its `updated_at`
  // against the letter's `generated_at`): that was made over an older letter.
  const his = replacedParagraphs(edit, record.paragraphs ?? [], generatedHistoryOf(record), record.generated_at);
  const paragraphs = (his ? edit.paragraphs : undefined) ?? record.paragraphs ?? [];
  const signOff = edit.sign_off ?? record.sign_off ?? "";
  const body = [greeting, ...paragraphs, signOff]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n\n");
  return body === "" ? undefined : body;
}
