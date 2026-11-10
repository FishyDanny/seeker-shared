// List the quality advice on a profile's resumes, cover letters and variants.
//
//   npm run quality -- --profile danny                 summary, then variants in full
//   npm run quality -- --profile danny --all           every finding on every document
//   npm run quality -- --profile danny --id <job id>   one role's resume and letter
//
// Advice only: this never exits non-zero over a finding and never edits a file.
// `quality-advice.ts` says why these are not refusals; `validate` prints the
// same summary line and nothing more, so the detail lives here.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { coerceRecord } from "./cover-letter.js";
import { isEstimate } from "./scoring/instrument.js";
import type { JobOpportunity } from "./types.js";
import { describeAdvice, letterAdvice, resumeAdvice, summariseAdvice, type QualityAdvice } from "./quality-advice.js";

interface Options {
  all: boolean;
  id: string | null;
}

function parseOptions(argv: string[]): Options {
  const at = argv.indexOf("--id");
  return { all: argv.includes("--all"), id: at === -1 ? null : (argv[at + 1] ?? null) };
}

async function scoredBy(profile: Profile, id: string): Promise<{ estimate: boolean }> {
  try {
    const job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
    return { estimate: isEstimate(job.scored_by) };
  } catch {
    return { estimate: false };
  }
}

async function listTxt(dir: string, ext: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(ext)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Resume, letter and variant advice for a whole profile, keyed by a printable label. */
async function profileAdvice(
  profile: Profile,
  only: string | null = null,
): Promise<{ resumes: Map<string, QualityAdvice[]>; letters: Map<string, QualityAdvice[]>; variants: Map<string, QualityAdvice[]> }> {
  const resumes = new Map<string, QualityAdvice[]>();
  for (const file of await listTxt(profile.resumesDir, ".txt")) {
    if (only !== null && file !== `${only}.txt`) continue;
    // An estimate's resume is never sent, so it is skipped unless asked for by
    // id. An evaluation that cannot be read is not assumed to be an estimate.
    if (only === null && (await scoredBy(profile, file.slice(0, -4))).estimate) continue;
    resumes.set(`resumes/${file}`, resumeAdvice(await readFile(join(profile.resumesDir, file), "utf8")));
  }

  const letters = new Map<string, QualityAdvice[]>();
  for (const file of await listTxt(profile.coverLettersDir, ".json")) {
    if (only !== null && file !== `${only}.json`) continue;
    const record = coerceRecord(JSON.parse(await readFile(join(profile.coverLettersDir, file), "utf8")) as unknown);
    if (record === null) continue;
    letters.set(
      `cover-letters/${file}`,
      letterAdvice({ greeting: record.greeting, paragraphs: record.paragraphs, company: record.company }),
    );
  }

  const variants = new Map<string, QualityAdvice[]>();
  if (only === null) {
    for (const file of await listTxt(profile.variantsDir, ".txt")) {
      variants.set(`resume-variants/${file}`, resumeAdvice(await readFile(join(profile.variantsDir, file), "utf8")));
    }
  }
  return { resumes, letters, variants };
}

function printSummary(kind: string, advice: Map<string, QualityAdvice[]>): void {
  const s = summariseAdvice(advice);
  if (s.documents === 0) return;
  const counts = s.counts.map(([check, n]) => `${check} ${String(n)}`).join(", ");
  console.log(`${kind}: ${String(s.affected)} of ${String(s.documents)} carry advice${counts === "" ? "" : ` (${counts})`}`);
}

function printAll(advice: Map<string, QualityAdvice[]>): void {
  for (const [label, findings] of advice) {
    if (findings.length === 0) continue;
    console.log(label);
    for (const f of findings) console.log(`  ${describeAdvice(f)}`);
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const options = parseOptions(stripProfileArgs());
  const { resumes, letters, variants } = await profileAdvice(profile, options.id);

  printSummary("resumes", resumes);
  printSummary("cover letters", letters);
  printSummary("variants", variants);
  console.log("");

  // Variants are always listed in full: each one ships to every role it is
  // attached to, so a weak line in one is worth reading about individually.
  printAll(variants);
  if (options.all || options.id !== null) {
    printAll(resumes);
    printAll(letters);
  } else {
    console.log(`(add --all for every resume and letter, or --id <job id> for one role)`);
  }
}

main().catch((err: unknown) => {
  console.error("quality failed:", err);
  process.exit(1);
});
