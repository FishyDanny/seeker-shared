// Read the hand-kept submissions markdown into the machine-readable ledger.
//
// A one-off, and written to be run more than once anyway: the ledger merges by a
// stable id, so importing twice adds nothing the second time.
//
// ## Why this parses a markdown file rather than starting from empty
//
// There are about forty applications already sent, recorded only in
// `study/4. CAREER/Applications/seeker-submissions.md`. Starting the ledger
// empty would mean the first unattended run treats every one of those employers
// as untouched, and the first thing autonomy would do is apply to forty places
// for the second time. The history is the most valuable thing the ledger can
// have on day one.
//
// ## It parses what the file actually contains, and prints what it got
//
// The format was written for a person, so it is read defensively and everything
// it produces is printed for review rather than merged silently. Two details
// that only came from reading the real file:
//
//   - A `## NOT submitted` section exists, holding roles that were deliberately
//     left unsent. Importing those as submitted would be worse than importing
//     nothing: it would permanently suppress applications that were never made.
//     Any section heading containing "NOT submitted" is skipped wholesale.
//   - The board line appears as both `SEEK job/93737943` and `SEEK /job/93708855`.
//     Both are matched; a pattern written for one silently drops half the file.

import { readFile } from "node:fs/promises";
import { appendToLedger, makeEntry, type LedgerEntry } from "./ledger.js";

export interface ImportResult {
  entries: LedgerEntry[];
  /** Headings that looked like an application but yielded nothing usable. */
  unparsed: string[];
  /** Sections deliberately skipped, with the heading that caused it. */
  skippedSections: string[];
}

/** `### Company - Role`, split on the first hyphen-with-spaces. */
function splitHeading(heading: string): { company: string; title: string } | null {
  const separator = heading.indexOf(" - ");
  if (separator === -1) return null;
  const company = heading.slice(0, separator).trim();
  const title = heading.slice(separator + 3).trim();
  if (company === "" || title === "") return null;
  return { company, title };
}

export function parseSubmissions(markdown: string, sourceLabel: string): ImportResult {
  const lines = markdown.split(/\r?\n/);
  const entries: LedgerEntry[] = [];
  const unparsed: string[] = [];
  const skippedSections: string[] = [];

  let sectionDate = "";
  let sectionSkipped = false;
  let heading: { company: string; title: string } | null = null;
  let headingText = "";
  let claimed = false;

  // The board line and the resume line are separate bullets under one heading,
  // and the resume line comes second. An earlier version emitted the entry the
  // moment it saw the board line and stopped reading the rest of the block, so
  // no imported entry ever carried a resume filename — which is not cosmetic:
  // `deletableDocuments` is built from exactly that field, so every document
  // from an imported batch was permanently undeletable, and an account that
  // filled to SEEK's ten-document cap could not be cleared by the driver at all.
  // So the block is now collected and emitted at flush.
  let pendingBoard = "";
  let pendingBoardJobId = "";
  let pendingResume = "";

  const flush = (): void => {
    if (heading !== null && claimed && !sectionSkipped) {
      entries.push(
        makeEntry({
          company: heading.company,
          title: heading.title,
          board: pendingBoard,
          // The ad id at the time is not recoverable from this file and is not
          // the key anyway. A synthetic one records where the row came from
          // without pretending to be a Seeker id.
          job_id: `imported:${pendingBoard}:${pendingBoardJobId}`,
          board_job_id: pendingBoardJobId,
          resume: pendingResume === "" ? undefined : pendingResume,
          authorised_by: "operator",
          submitted_at: `${sectionDate || "2026-01-01"}T00:00:00.000Z`,
          imported_from: sourceLabel,
        }),
      );
    }
    if (heading !== null && !claimed && !sectionSkipped) unparsed.push(headingText);
    heading = null;
    headingText = "";
    claimed = false;
    pendingBoard = "";
    pendingBoardJobId = "";
    pendingResume = "";
  };

  for (const line of lines) {
    if (line.startsWith("## ")) {
      flush();
      const title = line.slice(3).trim();
      sectionSkipped = /not submitted/i.test(title);
      if (sectionSkipped) skippedSections.push(title);
      const date = title.match(/(\d{4}-\d{2}-\d{2})/);
      sectionDate = date ? date[1] : sectionDate;
      continue;
    }

    if (line.startsWith("### ")) {
      flush();
      headingText = line.slice(4).trim();
      heading = splitHeading(headingText);
      continue;
    }

    if (heading === null || sectionSkipped) continue;

    // `- Resume attached: \`Sam-Example-Net-Developer-Allied-Credit.pdf (already
    // uploaded)\``. The parenthetical is the driver's account of how the document
    // got there, not part of the filename, and SEEK's document list shows the
    // filename alone — so a value carrying the suffix would match nothing.
    if (pendingResume === "") {
      const resume = line.match(/^\s*[-*]\s*Resume attached:\s*`?([^`(\n]+?\.(?:pdf|docx?))\b/i);
      if (resume) {
        pendingResume = resume[1].trim();
        continue;
      }
    }

    if (claimed) continue;

    // `- SEEK job/93737943, ...` and `- SEEK /job/93708855, ...` are the two
    // shapes in the file. The board word is required so a line merely mentioning
    // a number cannot be read as an application.
    const match = line.match(/^\s*[-*]\s*(SEEK|Workforce(?: Australia)?|Greenhouse|Jora)\b[^,\n]*?\/?job\/(\d+)/i);
    if (!match) continue;

    pendingBoard = match[1].toLowerCase().startsWith("workforce")
      ? "workforce"
      : match[1].toLowerCase();
    pendingBoardJobId = match[2];
    claimed = true;
  }
  flush();

  return { entries, unparsed, skippedSections };
}

/** Parse the file and merge it in. Returns what was parsed, for the caller to print. */
export async function importSubmissionsMarkdown(
  syncRoot: string,
  path: string,
  apply: boolean,
): Promise<ImportResult> {
  const markdown = await readFile(path, "utf8");
  const result = parseSubmissions(markdown, path);
  if (apply && result.entries.length > 0) {
    await appendToLedger(syncRoot, result.entries);
  }
  return result;
}
