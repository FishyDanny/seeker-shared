// Add the `restricted` field to evaluations written before the detector existed.
//
// ## Why a backfill is safe here, and why that is not the general rule
//
// Nothing in this repository stamps a field onto an existing artefact. `stale.ts`
// records that rule in the strongest terms: nothing may add `sot_block_hashes` to
// an evaluation that lacks one, because doing so would assert the artefact is
// current against a USER.md nobody checked it against. That is a claim, and it
// would be a false one.
//
// This field is a different kind of thing entirely, and the difference is what
// makes the backfill permissible:
//
//   - It is **derived from the raw ad, not from USER.md**. The ad body on disk is
//     the same bytes the detector would have read on the night the evaluation was
//     written, so the answer computed now is the answer it would have given then.
//     No judgement has moved underneath it.
//   - It is **deterministic**. `detectRestriction` is pure over the body. Re-running
//     it is not a re-roll for a number somebody prefers, which is the objection to
//     re-scoring with the other implementation.
//   - It **asserts nothing about the candidate**. It reports a sentence in
//     somebody else's advertisement.
//   - It can only ever **stop** an application: a flagged role is skipped by the
//     autopilot and refused a cover letter. Same shape as every field in the
//     auto-apply policy.
//
// So the test is not "is it derived?" but "does adding it assert something nobody
// checked?" For a digest, yes. For this, no.
//
// ## The student-only rule bends this, and says how (13 October 2026)
//
// `detectRestriction` now also flags roles confined to current students, and only
// for somebody whose USER.md `- Graduation:` line records a month that has
// passed. That rule reads one fact from USER.md, so the first premise above no
// longer holds for it: change the graduation line and the answer changes. Three
// things keep it honest anyway:
//
//   - The evidence is still a sentence in the ad, quoted, and it still asserts
//     nothing about the candidate beyond the one recorded fact it was compared to.
//   - It still only stops: a flagged role is skipped and refused a letter.
//   - **This script recomputes student-only stamps in both directions.** It adds
//     one where the ad and the record now call for it, and removes one where they
//     no longer do, so a corrected graduation line cannot leave roles hidden for
//     good. Identity stamps are only ever added, as before.
//
// It holds the model-run lock while it writes, because `score:ai` writes the same
// files and two writers of one evaluation leave whichever finished last.
//
// ## What it will not touch
//
//   - Any other key. It reads the file, sets exactly one property, writes it back.
//   - `scored_by`, the score, the citations, the digests — untouched, and the
//     mtime is the only other thing that changes.
//   - An evaluation whose raw ad is missing. That is counted and reported, never
//     silently treated as unrestricted. An ad we cannot read and an ad with no
//     restriction must not produce the same answer — the rule in `docs/checks.md`.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { detectRestriction, graduationStatus, isStudentOnly } from "./restricted.js";
import { withModelRunLock } from "./model-run.js";
import type { JobOpportunity, RawAd } from "./types.js";

interface BackfillReport {
  /** Evaluations on disk. The denominator, printed every run. */
  examined: number;
  /** Already carried the field. Left exactly as they were. */
  alreadyMarked: number;
  /** Student-only stamps removed because the ad or the record no longer calls for one. */
  cleared: { id: string; title: string; company: string; rule: string }[];
  /** The USER.md line the student-only rule compared against, or "" when there is none. */
  graduationLine: string;
  /** Newly flagged by this run. */
  flagged: { id: string; title: string; company: string; rule: string; evidence: string }[];
  /** Read, found clean, and marked as checked by writing nothing. */
  clean: number;
  /**
   * No raw ad on disk, so the body could not be read.
   *
   * Reported rather than counted as clean. An evaluation whose ad we cannot read
   * is not an evaluation we know to be unrestricted.
   */
  unreadable: string[];
}

async function loadRaw(profile: Profile, id: string): Promise<RawAd | null> {
  try {
    return JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
  } catch {
    return null;
  }
}

export async function backfillRestricted(
  profile: Profile,
  apply: boolean,
): Promise<BackfillReport> {
  const report: BackfillReport = {
    examined: 0,
    alreadyMarked: 0,
    cleared: [],
    graduationLine: "",
    flagged: [],
    clean: 0,
    unreadable: [],
  };

  const person = graduationStatus(await readFile(profile.sotPath, "utf8").catch(() => ""));
  report.graduationLine = person.line;

  const files = (await readdir(profile.jobsDir).catch(() => [])).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    report.examined += 1;
    const path = join(profile.jobsDir, file);
    const job = JSON.parse(await readFile(path, "utf8")) as JobOpportunity;
    // An identity stamp is only ever added. A student-only one is recomputed.
    if (job.restricted && !isStudentOnly(job.restricted)) {
      report.alreadyMarked += 1;
      continue;
    }

    const raw = await loadRaw(profile, job.id);
    if (!raw) {
      report.unreadable.push(job.id);
      continue;
    }

    const finding = detectRestriction(raw.body ?? "", person);
    if (job.restricted && isStudentOnly(job.restricted)) {
      if (finding && isStudentOnly(finding)) {
        report.alreadyMarked += 1;
        continue;
      }
      report.cleared.push({ id: job.id, title: job.job_title, company: job.company, rule: job.restricted.rule });
      if (apply) {
        delete job.restricted;
        if (finding) job.restricted = { rule: finding.rule, evidence: finding.evidence };
        await writeFile(path, `${JSON.stringify(job, null, 2)}
`, "utf8");
      }
      continue;
    }
    if (!finding) {
      report.clean += 1;
      continue;
    }

    report.flagged.push({
      id: job.id,
      title: job.job_title,
      company: job.company,
      rule: finding.rule,
      evidence: finding.evidence,
    });

    if (apply) {
      // Set exactly one key on the parsed object and write it back. Not a
      // rebuild from a template: a template would drop any field this version of
      // the code does not know about, which is the failure `coerceRestriction`
      // was written field-by-field to avoid on the read side.
      job.restricted = { rule: finding.rule, evidence: finding.evidence };
      await writeFile(path, `${JSON.stringify(job, null, 2)}\n`, "utf8");
    }
  }

  return report;
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const apply = args.includes("--apply");
  const profile = await loadProfile();

  const report = await backfillRestricted(profile, apply);
  console.log(
    report.graduationLine === ""
      ? "  no `- Graduation:` line in USER.md, so the student-only rule checked nothing"
      : `  student-only rule compared against: ${report.graduationLine}`,
  );

  console.log(`backfill-restricted [${profile.slug}] ${apply ? "" : "(dry run) "}—`);
  console.log(`  ${report.examined} evaluations examined`);
  console.log(`  ${report.alreadyMarked} already carried the field`);
  console.log(`  ${report.clean} read and found unrestricted`);
  console.log(`  ${report.flagged.length} restricted${apply ? " — written" : " — would be written"}`);
  console.log(`  ${report.cleared.length} student-only stamp(s) no longer called for${apply ? " — removed" : " — would be removed"}`);
  for (const c of report.cleared) console.log(`    cleared ${c.id} (${c.rule}) ${c.company} — ${c.title}`);

  if (report.examined === 0) {
    console.log("");
    console.log(
      "NOTHING EXAMINED. No evaluations on disk for this profile. That is a fresh " +
        "profile, a mistyped slug, or a sync that did not arrive — it is not a pass.",
    );
  }

  if (report.unreadable.length > 0) {
    console.log("");
    console.log(
      `  ${report.unreadable.length} could not be checked — no raw ad on disk. These are ` +
        `NOT known to be unrestricted:`,
    );
    for (const id of report.unreadable.slice(0, 20)) console.log(`      ${id}`);
    if (report.unreadable.length > 20) {
      console.log(`      ... and ${report.unreadable.length - 20} more`);
    }
  }

  for (const hit of report.flagged) {
    console.log("");
    console.log(`  ${hit.id}  ${hit.title} — ${hit.company}`);
    console.log(`      rule: ${hit.rule}`);
    console.log(`      "${hit.evidence}"`);
  }

  if (!apply && report.flagged.length > 0) {
    console.log("");
    console.log("Nothing written. Re-run with --apply once the quotes above look right.");
  }
}

// Both extensions and both separators: the pipeline runs under tsx in
// development and from compiled output in the image, on Windows and on the Pi.
// A guard that is right in only one of those silently stops running where it
// matters most.
if (/[\\/]backfill-restricted\.(ts|js)$/.test(process.argv[1] ?? "")) {
  withModelRunLock("backfill-restricted", main).catch((err: unknown) => {
    console.error("backfill-restricted failed:", err);
    process.exit(1);
  });
}
