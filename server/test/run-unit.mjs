// Run every unit test file in this directory, found by glob rather than listed
// by name.
//
// Eight test files -- among them the three drift guards that keep mirrored
// code identical -- were written and never added to the list in
// scripts/run-smoke.sh, so they ran nowhere. A list is something somebody has
// to remember; a glob is not. The count of files found is compared with the
// count git knows about, so a glob that quietly matches nothing (docs/checks.md
// names that shape) fails instead of passing with nothing to run.
//
//   node test/run-unit.mjs            # from server/ or pipeline/
//
// Files whose name ends in .smoke.mjs, .live.mjs or has no ".test." in it are
// flow scripts that need a server or a browser, and are run by run-smoke.sh
// on their own terms.

import { readdirSync, readFileSync } from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..");

const found = readdirSync(HERE)
  .filter((n) => /\.test\.(ts|mjs)$/.test(n))
  .sort();

let committed = 0;
try {
  committed = execSync("git ls-files -- test", { cwd: PKG, encoding: "utf8" })
    .split(/\r?\n/)
    .filter((n) => /\.test\.(ts|mjs)$/.test(n)).length;
} catch {
  committed = 0;
}
if (found.length === 0 || found.length < committed) {
  console.error(`run-unit: found ${found.length} test files, git knows ${committed}. Refusing to report success.`);
  process.exit(1);
}
console.log(`run-unit: ${found.length} test files (git knows ${committed})`);

let failed = 0;
const shell = process.platform === "win32";
for (const name of found) {
  const path = join("test", name);
  const usesNodeTest = /from "node:test"/.test(readFileSync(join(HERE, name), "utf8"));
  // tsx for every file, .mjs included: a .mjs test that imports a .ts module
  // (draft-blocks.test.mjs does) cannot run under plain node.
  const args = usesNodeTest ? ["npx", ["tsx", "--test", path]] : ["npx", ["tsx", path]];
  const run = spawnSync(args[0], args[1], { cwd: PKG, encoding: "utf8", shell, env: process.env });
  const out = run.stdout + run.stderr;
  const summary = out.match(/\d+ passed, \d+ failed/)?.[0] ?? out.match(/# pass \d+[\s\S]*?# fail \d+/)?.[0]?.replace(/\s+/g, " ") ?? "";
  const ok = run.status === 0 && !/[1-9]\d* failed|# fail [1-9]/.test(out);
  if (!ok) {
    failed += 1;
    console.log(`  FAIL  ${name}  ${summary}`);
    console.log(out.split(/\r?\n/).filter((l) => /FAIL|not ok|Error/.test(l)).slice(0, 8).map((l) => `        ${l}`).join("\n"));
  } else {
    console.log(`  ok    ${name}  ${summary}`);
  }
}
console.log(`\nrun-unit: ${found.length - failed} of ${found.length} test files passed`);
process.exit(failed === 0 ? 0 : 1);
