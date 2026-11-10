// Which generated artefacts assert facts the Source of Truth no longer states.
//
//   npm run stale -- --profile danny
//   npm run stale -- --profile danny --json
//
// See `sot-digest.ts` for why this compares recorded digests rather than
// timestamps. The short version: a timestamp answers "when did this host first
// notice", which is not a property of the artefact, and it strands everything at
// once on a whitespace edit.
//
// ## Three verdicts, and the third is the one that matters
//
//   stale     a block this artefact cited has changed since it was written
//   unknown   it predates digest recording, so nothing can be established
//   current   every cited block is byte-identical to what it was written against
//
// `unknown` is reported as its own category and never folded into either of the
// others. An artefact from before this check existed is not evidence of anything,
// and counting it as current is the failure mode this whole file is aimed at —
// a check that reports green over a corpus it cannot actually see.
//
// ## The two staleness questions are different
//
// A resume body is stale when USER.md changed under it. A rendered PDF is stale
// when the body changed under IT — a different question with a different answer,
// and the one that bites after any regeneration, because the PDF is what gets
// uploaded and nothing re-renders automatically. Both are reported, separately.

import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, type Profile } from "./profile.js";
import { loadBlocks } from "./sot.js";
import { coerceBlockHashes, compareDigests, digestBlocks, type BlockHashes } from "./sot-digest.js";
import type { JobOpportunity } from "./types.js";

export type StaleVerdict = "stale" | "unknown" | "current";

export interface StaleFinding {
  kind: "evaluation" | "resume" | "cover-letter" | "variant" | "pdf";
  /** Job id, or the variant's filename. */
  id: string;
  verdict: StaleVerdict;
  /** Blocks that changed since this was written. */
  changed: string[];
  /** Blocks it cited that USER.md no longer contains at all. */
  removed: string[];
  detail: string;
}

export interface StaleReport {
  profile: string;
  generated_at: string;
  findings: StaleFinding[];
  counts: Record<string, { stale: number; unknown: number; current: number }>;
  /**
   * How many resume bodies had a PDF to compare against, and how many did not.
   *
   * The `pdf` kind is the one finding here that is only ever pushed when it is
   * wrong, so a run with no PDF row read identically whether every render was
   * current or no render was examined at all. That is the vacuous pass in its
   * exact documented form -- an absence satisfied by nothing at all -- sitting
   * inside the tool written to catch a different instance of it.
   *
   * The number matters because the PDF is the artefact an employer opens.
   * Regenerating a resume body does not re-render anything, so a stale PDF is
   * the most direct route from an edited USER.md to a wrong document in
   * somebody's inbox.
   */
  renders: { bodies: number; compared: number; missing: number };
}

async function mtime(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

async function listJson(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
}

/**
 * Turn a digest comparison into a verdict, falling back to file times.
 *
 * The fallback is narrow and sound: if the artefact was written after the last
 * edit to USER.md, then no block can have changed under it, whatever it cited
 * and whether or not digests were recorded. It is worth having because without
 * it every artefact predating this feature reads as `unknown` — which is honest
 * and completely useless, since the report would say nothing about 1825 files on
 * the day it shipped.
 *
 * It can only ever be conservative. A checkout or a sync that rewrites USER.md's
 * mtime without changing a byte pushes artefacts from `current` back to
 * `unknown`; nothing pushes anything the other way. `unknown` reported as
 * `current` is the failure that matters, and this cannot produce it.
 *
 * Digests still win where they exist, because they answer the question directly
 * rather than by proxy, and because they survive an mtime nobody preserved.
 */
function verdictOf(
  comparison: { changed: string[]; removed: string[] },
  recorded: boolean,
  writtenAt: number | null,
  sotMtime: number | null,
): StaleVerdict {
  if (comparison.changed.length > 0 || comparison.removed.length > 0) return "stale";
  if (recorded) return "current";
  if (writtenAt !== null && sotMtime !== null && writtenAt >= sotMtime) return "current";
  return "unknown";
}

interface LetterRecord {
  id?: unknown;
  source_of_truth_blocks?: unknown;
  sot_block_hashes?: unknown;
}

export async function buildStaleReport(profile: Profile): Promise<StaleReport> {
  const blocks = await loadBlocks(profile.sotPath);
  const current = digestBlocks(blocks);
  const sotMtime = await mtime(profile.sotPath);
  const findings: StaleFinding[] = [];
  // Denominators for the PDF check. See StaleReport.renders.
  let renderBodies = 0;
  let rendersCompared = 0;
  let rendersMissing = 0;

  // ---------------------------------------------------------- evaluations
  for (const file of await listJson(profile.jobsDir)) {
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    const cited = Array.isArray(job.source_of_truth_blocks) ? job.source_of_truth_blocks : [];
    const recorded: BlockHashes | undefined = coerceBlockHashes(
      (job as unknown as { sot_block_hashes?: unknown }).sot_block_hashes,
    );
    const comparison = compareDigests(cited, recorded, current);
    const writtenAt = await mtime(join(profile.jobsDir, file));
    const verdict = verdictOf(comparison, recorded !== undefined, writtenAt, sotMtime);

    const detail =
      verdict === "stale"
        ? `cites ${comparison.changed.length + comparison.removed.length} block(s) that have ` +
          `changed since it was scored`
        : verdict === "unknown"
          ? "written before block digests were recorded, and before the last edit to USER.md"
          : recorded !== undefined
            ? "every cited block is unchanged"
            : "written after the last edit to USER.md, so no block can have changed under it";

    findings.push({
      kind: "evaluation",
      id: job.id ?? file.slice(0, -5),
      verdict,
      changed: comparison.changed,
      removed: comparison.removed,
      detail,
    });

    // The resume body is written in the same call as the evaluation and from the
    // same blocks, so the evaluation's digests describe it too. Reported as its
    // own line because it is the document that goes to an employer.
    const bodyPath = join(profile.resumesDir, `${job.id}.txt`);
    const bodyMtime = await mtime(bodyPath);
    if (bodyMtime !== null) {
      // Judged on the body's own mtime, not the evaluation's. The two are
      // written together but do not stay together: a body can be repaired or
      // re-generated on its own, and inheriting the evaluation's verdict would
      // report a file edited this morning as predating an edit from last week.
      const bodyVerdict = verdictOf(comparison, recorded !== undefined, bodyMtime, sotMtime);
      findings.push({
        kind: "resume",
        id: job.id,
        verdict: bodyVerdict,
        changed: comparison.changed,
        removed: comparison.removed,
        detail:
          bodyVerdict === "stale"
            ? `asserts facts from ${[...comparison.changed, ...comparison.removed].join(", ")} ` +
              `as they were written, not as USER.md now states them`
            : bodyVerdict === "unknown"
              ? "written before block digests were recorded, and before the last edit to USER.md"
              : "no cited block has changed since it was written",
      });

      // A PDF older than the body it was rendered from is a different failure and
      // a much more common one: regenerating a body does not re-render anything.
      renderBodies += 1;
      const pdfMtime = await mtime(join(profile.resumesDir, job.resume_path ?? `${job.id}.pdf`));
      if (pdfMtime === null) {
        // Not a finding: a body with no PDF is a render that has not happened,
        // which `validate.ts` already reports. It is counted so the PDF numbers
        // below carry their denominator.
        rendersMissing += 1;
      } else {
        rendersCompared += 1;
        const rendered = pdfMtime >= bodyMtime;
        findings.push({
          kind: "pdf",
          id: job.id,
          verdict: rendered ? "current" : "stale",
          changed: [],
          removed: [],
          detail: rendered
            ? "rendered at or after the resume body it was made from"
            : "the rendered PDF is older than its resume body — re-run render-resume",
        });
      }
    }
  }

  // -------------------------------------------------------- cover letters
  for (const file of await listJson(profile.coverLettersDir)) {
    let record: LetterRecord;
    try {
      record = JSON.parse(await readFile(join(profile.coverLettersDir, file), "utf8")) as LetterRecord;
    } catch {
      continue;
    }
    const id = typeof record.id === "string" ? record.id : file.slice(0, -5);
    const cited = Array.isArray(record.source_of_truth_blocks)
      ? record.source_of_truth_blocks.filter((b): b is string => typeof b === "string")
      : [];
    const recorded = coerceBlockHashes(record.sot_block_hashes);
    const comparison = compareDigests(cited, recorded, current);
    const writtenAt = await mtime(join(profile.coverLettersDir, file));
    const verdict = verdictOf(comparison, recorded !== undefined, writtenAt, sotMtime);

    findings.push({
      kind: "cover-letter",
      id,
      verdict,
      changed: comparison.changed,
      removed: comparison.removed,
      detail:
        verdict === "stale"
          ? `argues from ${[...comparison.changed, ...comparison.removed].join(", ")}, which has changed`
          : verdict === "unknown"
            ? "written before block digests were recorded, and before the last edit to USER.md"
            : "no cited block has changed since it was written",
    });
  }

  // -------------------------------------------------------------- variants
  //
  // A variant cites nothing. It is authored prose reused across every role it is
  // attached to, so there is no citation list to compare and mtime is all there
  // is. That is a weaker check and it is labelled as one — but it is the check
  // that would have caught three of danny's variants asserting a superseded job
  // title for five days, so a weak answer here is worth a great deal more than
  // no answer.
  let variants: string[] = [];
  try {
    variants = (await readdir(profile.variantsDir)).filter((f) => f.endsWith(".txt"));
  } catch {
    // A profile with no variants is normal.
  }
  for (const variant of variants) {
    const at = await mtime(join(profile.variantsDir, variant));
    const older = sotMtime !== null && at !== null && at < sotMtime;
    findings.push({
      kind: "variant",
      id: variant,
      verdict: older ? "unknown" : "current",
      changed: [],
      removed: [],
      detail: older
        ? "USER.md has been edited since this variant was written. A variant cites no blocks, " +
          "so nothing can say whether the edit touched what it claims — read it."
        : "written at or after the last USER.md edit",
    });
  }

  const counts: StaleReport["counts"] = {};
  for (const finding of findings) {
    const bucket = (counts[finding.kind] ??= { stale: 0, unknown: 0, current: 0 });
    bucket[finding.verdict] += 1;
  }

  return {
    profile: profile.slug,
    generated_at: new Date().toISOString(),
    findings,
    counts,
    renders: { bodies: renderBodies, compared: rendersCompared, missing: rendersMissing },
  };
}

/** One line per kind, for the validator and for the summary at the end of a run. */
export function summariseStale(report: StaleReport): string[] {
  const out: string[] = [];
  for (const [kind, bucket] of Object.entries(report.counts)) {
    if (bucket.stale === 0 && bucket.unknown === 0) continue;
    out.push(
      `${kind}: ${bucket.stale} stale, ${bucket.unknown} unknown, ${bucket.current} current`,
    );
  }
  return out;
}

/** How many artefacts changed under, most-cited block first. Guides the fix. */
function changedBlockTally(report: StaleReport): Array<[string, number]> {
  const tally = new Map<string, number>();
  for (const finding of report.findings) {
    for (const id of [...finding.changed, ...finding.removed]) {
      tally.set(id, (tally.get(id) ?? 0) + 1);
    }
  }
  return [...tally].sort((a, b) => b[1] - a[1]);
}

const SAMPLE_LIMIT = 12;

async function main(): Promise<void> {
  const profile = await loadProfile();
  const report = await buildStaleReport(profile);

  // One line, for the same reason readiness.ts prints one: the server reads the
  // last line beginning with "{".
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report));
    return;
  }

  const stale = report.findings.filter((f) => f.verdict === "stale");
  const unknown = report.findings.filter((f) => f.verdict === "unknown");

  if (stale.length === 0 && unknown.length === 0) {
    // Say how many artefacts that was.
    //
    // "Nothing stale" over 1200 artefacts and "nothing stale" over none are the
    // same sentence and opposite facts. The second happens on a fresh profile,
    // on a profile whose jobs directory cannot be read, and on a run pointed at
    // the wrong slug — and in every one of those cases this line reads as an
    // all-clear for a check that examined nothing.
    //
    // This is the absence-shaped assertion this repository keeps shipping: an
    // empty apply plan satisfying a completeness check, an empty tar archive
    // satisfying "users.json is not in the listing", a profile with no declared
    // sections satisfying guardrail 8. Every one of them was a true statement
    // about nothing.
    const examined = Object.values(report.counts).reduce(
      (n, c) => n + c.stale + c.unknown + c.current,
      0,
    );
    if (examined === 0) {
      console.log(
        `stale [${profile.slug}]: NO ARTEFACTS EXAMINED. That is not the same as nothing ` +
          `being stale — there is nothing here to be stale. Check the profile slug, and ` +
          `check sync/${profile.slug}/jobs is readable.`,
      );
      return;
    }
    console.log(
      `stale [${profile.slug}]: nothing stale, nothing unaccounted for (${examined} artefact(s) checked)`,
    );
    console.log(`  ${renderLine(report)}`);
    return;
  }

  const tally = changedBlockTally(report);
  if (tally.length > 0) {
    console.log("Blocks that changed, and how many artefacts still assert the old text:");
    for (const [id, count] of tally) console.log(`  ${count.toString().padStart(5)}  ${id}`);
    console.log("");
  }

  if (stale.length > 0) {
    console.log(`STALE (${stale.length}) — regenerate these:`);
    for (const finding of stale.slice(0, SAMPLE_LIMIT)) {
      console.log(`  ${finding.kind.padEnd(13)} ${finding.id}`);
      console.log(`                ${finding.detail}`);
    }
    if (stale.length > SAMPLE_LIMIT) {
      console.log(`  ... and ${stale.length - SAMPLE_LIMIT} more (--json for the full list)`);
    }
    console.log("");
  }

  if (unknown.length > 0) {
    // Deliberately not a to-do list. Most of these will be fine; the point is
    // that nobody can say which, and a summary that implied otherwise would be
    // the same false assurance as reporting them current.
    console.log(
      `UNKNOWN (${unknown.length}) — predate digest recording, or cite nothing. Not known to be ` +
        `wrong, and not known to be right.`,
    );
    const byKind = new Map<string, number>();
    for (const finding of unknown) byKind.set(finding.kind, (byKind.get(finding.kind) ?? 0) + 1);
    for (const [kind, count] of byKind) console.log(`  ${count.toString().padStart(5)}  ${kind}`);
    const variantsUnknown = unknown.filter((f) => f.kind === "variant");
    for (const finding of variantsUnknown) {
      console.log(`         resume-variants/${finding.id} — ${finding.detail}`);
    }
    console.log("");
  }

  console.log(`stale [${profile.slug}]: ${summariseStale(report).join("; ")}`);
  console.log(`  ${renderLine(report)}`);
}

/**
 * What the PDF check actually looked at.
 *
 * Printed on every run, including the all-clear, because "no PDF is stale" and
 * "no PDF was examined" are the same silence otherwise, and the second is the
 * one worth knowing: the PDF is the file that gets uploaded, and re-running the
 * scoring step rewrites a body without re-rendering anything.
 */
function renderLine(report: StaleReport): string {
  const { bodies, compared, missing } = report.renders;
  if (bodies === 0) return "renders: no resume bodies on disk, so no PDF was compared";
  const stale = report.counts.pdf?.stale ?? 0;
  const missingNote = missing > 0 ? `, ${missing} body(ies) never rendered` : "";
  return (
    `renders: ${compared} of ${bodies} resume body(ies) compared against their PDF, ` +
    `${stale} PDF(s) older than the body${missingNote}`
  );
}

// This file is both a command and a library — `validate.ts` imports
// `buildStaleReport` to print its one-line summary. Without the guard, importing
// it would run a second full report as a side effect of the import.
//
// Matched on both extensions because the pipeline runs under tsx in development
// and from compiled output in the image, and a guard that is right in only one
// of those is a check that silently stops running where it matters most.
if (/[\\/]stale\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("stale failed:", err);
    process.exit(1);
  });
}
