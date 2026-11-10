// What a generated artefact was written against, so a later edit to the Source
// of Truth can be detected rather than remembered.
//
// ## The failure this exists to catch
//
// `validate.ts` checks that every number in a resume appears in USER.md. It
// cannot check the numbers that are no longer there. Change a job title from
// "Systems Developer" to "Software Engineer", or an end date from "present" to
// "August 2026", and every resume, cover letter and PDF generated before that
// keeps asserting the old one — silently, and with a green validate, because
// every individual claim in them was true when it was written.
//
// That is not hypothetical. Three of danny's resume variants asserted a
// superseded title and an open-ended end date for five days in August 2026, and
// nothing in the pipeline noticed; the only reason it was caught is that somebody
// happened to read one.
//
// ## Why a hash on the artefact, and not a timestamp
//
// The obvious design is to record when USER.md last changed and compare it to
// each artefact's `generated_at`. It does not work, for three reasons that only
// show up once it is built:
//
//   - **The change time has to be observed**, and nothing observes USER.md
//     continuously. A file recording "when this host first noticed the block
//     differ" reports a resume generated five minutes ago as stale, if the
//     observation happens to run after it.
//   - **mtime is the wrong granularity.** One whitespace edit to USER.md would
//     strand all 1130 evaluations at once, and a report that flags everything is
//     a report nobody opens.
//   - **Two hosts would disagree.** Each would observe the same edit at its own
//     time, so the same artefact would be stale on one machine and current on the
//     other, for no reason a reader could explain.
//
// A digest of each cited block, recorded on the artefact at generation time,
// has none of those properties. Staleness becomes a pure comparison against
// USER.md as it stands right now: no history, no clock, no seeding, and the same
// answer on both hosts. An artefact written five months ago is judged exactly as
// accurately as one written five minutes ago.
//
// ## Whitespace is not a change
//
// The digest is taken over the block's text with every run of whitespace
// collapsed. Reflowing a paragraph, re-indenting a list or converting line
// endings therefore does not strand anything, while changing a word, a figure or
// a date does. This matters more than it sounds: the two hosts check out the same
// file through different tooling, and a CRLF difference reported as a Source of
// Truth change would make the whole check noise.

import { createHash } from "node:crypto";
import type { AchievementBlock } from "./types.js";

/** Recorded on an artefact: block id to the digest of the block it cited. */
export type BlockHashes = Record<string, string>;

/**
 * Digest of one block's text.
 *
 * Truncated to 12 hex characters. This is a change detector, not a security
 * boundary — nobody is constructing a USER.md block to collide with a previous
 * one — and a full SHA-256 per block would dominate the artefact it is recorded
 * on.
 */
export function digestBlock(text: string): string {
  const normalised = text.replace(/\s+/g, " ").trim();
  return createHash("sha256").update(normalised, "utf8").digest("hex").slice(0, 12);
}

/** Digest every block in a Source of Truth, keyed by id. */
export function digestBlocks(blocks: AchievementBlock[]): BlockHashes {
  const out: BlockHashes = {};
  for (const block of blocks) out[block.id] = digestBlock(block.text);
  return out;
}

/**
 * The digests to record on an artefact citing `blockIds`.
 *
 * A cited id with no block behind it is omitted rather than recorded as empty.
 * `validate.ts` already errors on that case as a broken audit trail, and writing
 * a placeholder digest here would make a later comparison report it as "changed"
 * once somebody added the block — which is true but is not what the reader needs
 * to be told.
 */
export function hashesForCitations(blockIds: readonly string[], all: BlockHashes): BlockHashes {
  const out: BlockHashes = {};
  for (const id of blockIds) {
    const hash = all[id];
    if (hash !== undefined) out[id] = hash;
  }
  return out;
}

/** What changed under one artefact since it was generated. */
export interface DigestComparison {
  /** Blocks whose text differs from what the artefact was written against. */
  changed: string[];
  /** Blocks the artefact cited that no longer exist in USER.md at all. */
  removed: string[];
  /**
   * Cited blocks with no recorded digest.
   *
   * Distinct from `changed` on purpose. It means the artefact predates hash
   * recording, or a citation was added to it afterwards — either way nothing is
   * known about it, and reporting "unknown" as "current" is how a check becomes
   * decorative.
   */
  unrecorded: string[];
}

export function compareDigests(
  citedIds: readonly string[],
  recorded: BlockHashes | undefined,
  current: BlockHashes,
): DigestComparison {
  const changed: string[] = [];
  const removed: string[] = [];
  const unrecorded: string[] = [];

  for (const id of citedIds) {
    const now = current[id];
    if (now === undefined) {
      removed.push(id);
      continue;
    }
    const then = recorded?.[id];
    if (then === undefined) {
      unrecorded.push(id);
      continue;
    }
    if (then !== now) changed.push(id);
  }

  return { changed, removed, unrecorded };
}

/**
 * Read a `sot_block_hashes` field off a parsed artefact.
 *
 * Tolerant by design: the field is optional, every artefact written before it
 * existed lacks it, and a malformed one must read as "not recorded" rather than
 * crashing a validation run over an audit field.
 */
export function coerceBlockHashes(raw: unknown): BlockHashes | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: BlockHashes = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value !== "") out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
