// Which blocks a tailored resume drew on, recorded after it is written.
//
// Until 14 October 2026 the resume writer was handed only the blocks the score
// cited, two or three on most roles, so a resume could not hold every paid role
// and several projects however the instructions asked for two pages: on the Pi
// that day, recent resumes ran 30 to 60 lines. The writer is now handed the
// whole placed record, the cited blocks first, and this records which of the
// rest it actually used.
//
// ## Why it records what was used, not what was handed
//
// `source_of_truth_blocks` is guardrail 3's audit trail and the list
// `sot_block_hashes` is stamped from, so the two directions fail differently:
//
// - **Under-recording is the forbidden one.** A block a resume used but did
//   not record is a block `stale.ts` cannot see change, which is the five-day
//   title drift CLAUDE.md describes.
// - Recording every handed block would be safe for staleness and would empty
//   the block mirror's "how many documents rest on this block" of meaning,
//   because every block would rest under every resume.
//
// So: the score's citations, plus every block an entry heading can be traced
// to by a phrase unique to it (the placement check's own signatures), plus any
// paid role whose employer is named on the page. An entry that matches no block
// or several is counted and reported, never guessed at.

import { attributeEntries, buildSignatures } from "./guardrail8.js";
import { organisationOf } from "./land/document-quality.js";
import type { IndexedBlock } from "./scoring/profile-index.js";

export interface ResumeCitations {
  /** The evaluation's new `source_of_truth_blocks`: the cited ones first. */
  ids: string[];
  /** Blocks the resume used that the score had not cited. */
  added: string[];
  /** Entry headings that could not be traced to exactly one block. */
  unattributed: number;
}

export function resumeCitations(
  resume: string,
  cited: readonly string[],
  handed: readonly string[],
  blocks: readonly IndexedBlock[],
): ResumeCitations {
  const handedSet = new Set(handed);
  const found = new Set<string>();

  const { ids, unattributed } = attributeEntries(resume, buildSignatures(blocks));
  for (const id of ids) if (handedSet.has(id)) found.add(id);

  // A paid role is found by its employer too, the way the document checks find
  // the most recent one. Only paid roles: a project's "organisation" is often a
  // course or "personal project", which would match half the page.
  for (const block of blocks) {
    if (block.section !== "experience" || !handedSet.has(block.id)) continue;
    const organisation = organisationOf(block.role);
    if (organisation.length < 3) continue;
    // On word boundaries, so a short name ("IAG") does not match inside another word.
    const escaped = organisation.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    if (new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`, "i").test(resume)) found.add(block.id);
  }

  const before = new Set(cited);
  const added = handed.filter((id) => found.has(id) && !before.has(id));
  return { ids: [...cited, ...added], added, unattributed };
}
