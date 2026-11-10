// Batch writer for pipeline step 3 output.
//
// The scoring step is model work, but the file I/O around it is not: one
// evaluation is two files, so a hundred-ad pass is two hundred writes. This takes
// a single batch file of already-decided evaluations and lands them in the right
// places under sync/<slug>/.
//
// It makes NO judgement. It does not compute a score, invent a field, or repair a
// bad one — it checks the shape, carries the ad's own fields across from
// sync/<slug>/raw/<id>.json so they cannot drift, and refuses the batch otherwise.
// Anything it cannot verify is the scorer's problem to fix, not this script's.
//
//   npx tsx src/write-evaluations.ts --profile danny batch.json
//
// ## Where the checks went
//
// All of them are in `land/evaluations.ts` now, and this file is the command
// line around them. That module's header records why: a provider-backed scorer
// running inside the pipeline needs the same door, and a door reached by
// spawning this process cannot tell its caller the difference between a batch
// refused on its merits and a child that crashed.
//
// This remains the route the seek-intelligence skill uses, and the route
// `POST /api/evaluations` uses over MCP. Nothing about what it enforces changed
// when it was moved.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { CONFIG } from "./config.js";
import { BatchRefused, landEvaluations } from "./land/evaluations.js";

function fail(message: string): never {
  console.error(`write-evaluations: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const [batchPath] = stripProfileArgs();
  if (batchPath === undefined) fail("usage: write-evaluations.ts --profile <slug> <batch.json>");
  // Resolved against the directory npm was invoked from, not the pipeline's.
  // The root package.json proxies these scripts so the model's allowlisted
  // `npm run write-evaluations` works from the repository root, and npm runs them with
  // cwd=pipeline/; a relative batch path given at the root then failed ENOENT.
  const resolvedBatch = resolve(process.env.INIT_CWD ?? process.cwd(), batchPath);

  const parsed: unknown = JSON.parse(await readFile(resolvedBatch, "utf8"));
  if (!Array.isArray(parsed)) fail("batch file must be a JSON array of { job, resume }");

  let result;
  try {
    result = await landEvaluations(profile, parsed);
  } catch (err: unknown) {
    // A refusal is not a crash, and the exit code is the same only because a
    // shell has one channel. The message is the part that differs and it is
    // printed verbatim, as `POST /api/evaluations` returns it verbatim.
    if (err instanceof BatchRefused) fail(err.message);
    throw err;
  }

  for (const line of result.lines) console.log(line);
  console.log(
    `write-evaluations [${profile.slug}]: ${result.written} evaluation(s) written, ` +
      `${result.tailored} tailored resume(s) (threshold ${CONFIG.tailorThreshold})`,
  );
}

main().catch((err: unknown) => {
  console.error("write-evaluations failed:", err);
  process.exit(1);
});
