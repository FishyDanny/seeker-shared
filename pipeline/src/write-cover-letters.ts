// Batch writer for generated cover letters.
//
//   npx tsx src/write-cover-letters.ts --profile <slug> <batch.json>
//
// The sibling of write-evaluations.ts, and the same contract: it makes NO
// judgement. It does not write prose, choose evidence, or repair a bad record. It
// checks the shape, carries `job_title` and `company` across from the evaluation
// so they cannot drift from what the dashboard shows, and refuses the batch
// otherwise.
//
// A letter is only written for a role at or above the cover-letter threshold. The
// reasoning is the resume gate's: prose for a role nobody will apply for is spent
// for nothing.
//
// The checks live in `land/cover-letters.ts` now; that module's header records
// why, and records the one thing that changed in the move — `written_by` is
// taken from the batch when the caller names an instrument, because the skill is
// no longer the only writer and a letter that says `skill` about prose a small
// model assembled is the silent mixing this repository forbids.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { BatchRefused } from "./land/evaluations.js";
import { landCoverLetters } from "./land/cover-letters.js";

function fail(message: string): never {
  console.error(`write-cover-letters: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const [batchPath] = stripProfileArgs();
  if (batchPath === undefined) {
    fail("usage: write-cover-letters.ts --profile <slug> <batch.json>");
  }
  // Resolved against the directory npm was invoked from, not the pipeline's:
  // the root package.json proxies this script and npm runs it with
  // cwd=pipeline/, so a relative batch path given at the root failed ENOENT.
  const resolvedBatch = resolve(process.env.INIT_CWD ?? process.cwd(), batchPath);

  const parsed: unknown = JSON.parse(await readFile(resolvedBatch, "utf8"));
  if (!Array.isArray(parsed)) fail("batch file must be a JSON array of cover letter records");

  let result;
  try {
    result = await landCoverLetters(profile, parsed);
  } catch (err: unknown) {
    if (err instanceof BatchRefused) fail(err.message);
    throw err;
  }

  for (const line of result.lines) console.log(line);
  console.log(`write-cover-letters [${profile.slug}]: ${result.written} letter(s) written`);
}

main().catch((err: unknown) => {
  console.error("write-cover-letters failed:", err);
  process.exit(1);
});
