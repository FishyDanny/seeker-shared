// What each block records, and what it does not.
//
//   npm run block-mirror -- --profile danny
//   npm run block-mirror -- --profile danny --json
//
// ## The failure this exists for
//
// Every other check in this repository runs over output. `validate.ts` checks
// that every number in a resume appears in USER.md. `placement.ts` checks that a
// block renders under a permitted heading. `stale.ts` checks that an artefact
// still matches what it cited. `readiness.ts` checks that the file has the
// structure the generators need.
//
// Not one of them can see what USER.md **never recorded**. A document written
// from an incomplete block is not false — every sentence in it is true — it is
// thinner than the person. Validate is green, placement is green, stale says
// current, and the resume undersells three months of paid work.
//
// It has happened. Until 18 August 2026 the Harbourline Tax block recorded the role and
// the narrative but not the stack, not deploying to Railway and AWS, not
// Cloudflare, not Azure AD, not integrating AgencyAnalytics, HubSpot, Meta,
// TikTok and YouTube, and not taking a site from idea to finished. It is the
// most-cited block in that profile. Every artefact citing it had been
// understating the work for months, and it surfaced only because Danny happened
// to narrate it out loud while preparing for an interview.
//
// ## Why this cannot close the gap, and does not pretend to
//
// Nothing can know what somebody did and did not tell it. That is the honest
// position. What a tool can do is make the omission easier for the person to
// notice, and there is exactly one safe way to do that.
//
// ## It compares a block against the person's own other blocks
//
// It does **not** hold a template of what a good block contains. A fixed list of
// facets — stack, tools, deployment, scale, duration, outcome — is a claim about
// what somebody's career ought to look like, and it is wrong immediately: the
// two profiles in this repository do not even share a vocabulary. One writes
// `Stack:` and `Metrics (VERIFIED):`; the other writes `Delivered work
// (VERIFIED):`, `Responsibilities (VERIFIED):`, `Provenance:` and `Limits:`.
//
// So the comparison is against their own habits. If sixteen of your twenty-two
// blocks record a `Stack:` and this one does not, that is worth seeing. It might
// be correct — plenty of work has no stack — but you are the only one who can
// say, and nobody had ever put the question in front of you.
//
// ## Nothing here composes a claim
//
// There is no suggestion, no inferred fact, no "did you also do X?" to click
// yes on. That would invert guardrail 1: the file is the source, and a
// suggestion is a claim looking for a yes. This reports absences and counts.
// Every sentence about somebody's career is still written by them.

import { readFile, stat } from "node:fs/promises";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { parseBlocks } from "./sot.js";

/** Labels this block records, and labels its siblings record that it does not. */
export interface BlockMirror {
  id: string;
  /** The `Role:` or `Course:` line, so a person recognises which block this is. */
  headline: string | null;
  /** Labels present on this block, in the order the file writes them. */
  records: string[];
  /**
   * Labels most of their other blocks carry and this one does not.
   *
   * "Most" is the point: a label two blocks out of twenty use is a one-off, and
   * reporting it as missing from the other eighteen would be noise that trains
   * somebody to ignore the whole panel.
   */
  missing: { label: string; used_by: number; of: number }[];
  /** Whether the block states any number at all. Not a requirement — a prompt. */
  has_numbers: boolean;
  /** Whether it names a date or a span. */
  has_dates: boolean;
  /** Characters of prose, as a crude measure of how much was written down. */
  size: number;
  /** Unfilled `[PLACEHOLDER]` tokens, which make the block uncitable. */
  placeholders: string[];
}

export interface MirrorReport {
  slug: string;
  /** When USER.md was last written. A block cited weekly in a file untouched for months is worth re-reading. */
  sot_modified: string | null;
  blocks: BlockMirror[];
  /** Labels used across the profile, with how many blocks use each. The vocabulary is theirs. */
  vocabulary: { label: string; used_by: number }[];
}

/**
 * A label is expected of a block when this fraction of blocks carry it.
 *
 * Two thirds rather than a half. At a half, a habit followed in eleven of
 * twenty-two blocks reports as missing from the other eleven, which is a panel
 * of noise. At two thirds it only speaks when something is close to a
 * convention.
 */
const COMMON = 2 / 3;

const LABEL = /^-\s+(?:\*\*)?([A-Z][A-Za-z0-9 /()'-]{1,40}?)(?:\*\*)?:/;

/** Labelled bullets in one block's markdown, deduplicated, in file order. */
function labelsOf(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    const match = LABEL.exec(line.trim());
    if (!match) continue;
    const label = match[1].trim();
    if (!found.includes(label)) found.push(label);
  }
  return found;
}

function headlineOf(text: string): string | null {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    const match = /^-\s+(Role|Course|Project|Title):\s*(.+)$/.exec(trimmed);
    if (match) return match[2].trim();
  }
  return null;
}

export async function buildMirror(profile: Profile): Promise<MirrorReport> {
  const markdown = await readFile(profile.sotPath, "utf8");
  const blocks = parseBlocks(markdown);

  let modified: string | null = null;
  try {
    modified = (await stat(profile.sotPath)).mtime.toISOString();
  } catch {
    modified = null;
  }

  const usage = new Map<string, number>();
  const perBlock = blocks.map((block) => ({ block, labels: labelsOf(block.text) }));
  for (const { labels } of perBlock) {
    for (const label of labels) usage.set(label, (usage.get(label) ?? 0) + 1);
  }

  const total = perBlock.length;
  const common = [...usage.entries()].filter(([, count]) => count >= total * COMMON);

  return {
    slug: profile.slug,
    sot_modified: modified,
    vocabulary: [...usage.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([label, used]) => ({ label, used_by: used })),
    blocks: perBlock.map(({ block, labels }) => ({
      id: block.id,
      headline: headlineOf(block.text),
      records: labels,
      missing: common
        .filter(([label]) => !labels.includes(label))
        .map(([label, used]) => ({ label, used_by: used, of: total })),
      has_numbers: /\d/.test(block.text.replace(/^###.*$/gm, "")),
      // A year, a month name, or a span. Deliberately loose: this asks whether
      // the block says WHEN at all, not whether it says it in a good format.
      has_dates:
        /\b(19|20)\d{2}\b/.test(block.text) ||
        /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/.test(
          block.text,
        ),
      size: block.text.length,
      placeholders: block.placeholders,
    })),
  };
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const asJson = args.includes("--json");
  const profile = await loadProfile();
  const report = await buildMirror(profile);

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`block-mirror [${report.slug}] — ${report.blocks.length} blocks`);
  if (report.blocks.length === 0) {
    console.log("");
    console.log(
      "NO BLOCKS FOUND. That is a profile nothing can write from, not a profile with nothing " +
        "missing. Check the file has `### block:` headings.",
    );
    return;
  }

  console.log("");
  console.log("Your vocabulary — what your blocks record, and how often:");
  for (const entry of report.vocabulary) {
    console.log(`  ${String(entry.used_by).padStart(3)} of ${report.blocks.length}  ${entry.label}`);
  }

  const worthReading = report.blocks.filter(
    (b) => b.missing.length > 0 || !b.has_numbers || !b.has_dates || b.placeholders.length > 0,
  );
  console.log("");
  console.log(
    `${worthReading.length} of ${report.blocks.length} blocks are worth re-reading. Every one of ` +
      `them may be complete — only you can say. Nothing here is a requirement.`,
  );

  for (const block of worthReading) {
    console.log("");
    console.log(`  ${block.id}${block.headline ? ` — ${block.headline}` : ""}`);
    for (const gap of block.missing) {
      console.log(
        `      no ${gap.label}:  ${gap.used_by} of ${gap.of} of your blocks record one`,
      );
    }
    if (!block.has_numbers) console.log("      states no number — no scale, no count, no duration");
    if (!block.has_dates) console.log("      names no date or span");
    if (block.placeholders.length > 0) {
      console.log(`      unfilled: ${block.placeholders.join(", ")} — this block cannot be cited`);
    }
  }

  console.log("");
  console.log(
    "This compares each block against your own other blocks. It holds no template of what a " +
      "block ought to contain and it never suggests a fact — the file is the source, and a " +
      "suggestion would be a claim looking for a yes.",
  );
}

if (/[\\/]block-mirror\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("block-mirror failed:", err);
    process.exit(1);
  });
}
