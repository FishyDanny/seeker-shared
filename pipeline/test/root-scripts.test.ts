// The root `npm run typecheck` checks all three packages, from their own
// directories.
//
// It ran `npm --prefix pipeline exec -- tsc -p tsconfig.json --noEmit` and
// `npm --prefix dashboard exec -- tsc -b`. `npm exec` runs in the CURRENT
// directory, not the prefix, so both looked for a tsconfig.json at the
// repository root, where there is none: TS5058 and TS5083, exit 1, and the
// pipeline and dashboard were never checked from the root. Each leg now runs
// the package's own script, which npm runs inside that package.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(fileURLToPath(import.meta.url), "..", "..", "..");
const scripts = (rel: string): Record<string, string> =>
  (JSON.parse(readFileSync(join(repo, rel), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = scripts("package.json").typecheck ?? "";
check("no leg runs tsc through npm exec from the root", !/exec\s+--\s+tsc/.test(root), root);
for (const pkg of ["server", "pipeline", "dashboard"]) {
  const leg = new RegExp(`npm --prefix ${pkg} run --silent (\\w+)`).exec(root);
  check(`the ${pkg} leg runs one of ${pkg}'s own scripts`, leg !== null, root);
  const named = leg?.[1] ?? "";
  check(`and ${pkg}/package.json defines "${named}" as tsc`, /\btsc\b/.test(scripts(`${pkg}/package.json`)[named] ?? ""), named);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
