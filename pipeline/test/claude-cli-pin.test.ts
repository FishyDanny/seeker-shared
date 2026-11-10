// The Claude CLI the images install, and the version the docs name.
//
// The route passes flags by name, so the images pin one version
// (Dockerfile, Dockerfile.pipeline). On 23 October 2026 the pin moved from
// 2.1.289 to 2.1.296 (docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
// item 1): `haiku` resolves to Haiku 5.5 only from 2.1.293, and the effort
// design puts scoring on Haiku. A pin below that would score on an older Haiku
// while the record named the alias, and two images on different versions would
// answer the same step with different models.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

/** The ARG every image installs the CLI from. */
function pinned(dockerfile: string): string | null {
  return /^ARG CLAUDE_CODE_VERSION=(\S+)\s*$/m.exec(read(dockerfile))?.[1] ?? null;
}

/** A version as numbers, for comparing. */
function parts(version: string): number[] {
  return version.split(".").map((p) => Number.parseInt(p, 10));
}

function atLeast(version: string, floor: string): boolean {
  const a = parts(version);
  const b = parts(floor);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

console.log("");
console.log("The CLI the images pin");
const app = pinned("Dockerfile");
const pipeline = pinned("Dockerfile.pipeline");
check("the app image pins a version", app !== null, String(app));
check("and so does the pipeline image", pipeline !== null, String(pipeline));
check("the same one", app === pipeline, `${String(app)} | ${String(pipeline)}`);
check("2.1.296, the version the effort design names", app === "2.1.296" && pipeline === "2.1.296", `${String(app)} | ${String(pipeline)}`);
check("at least 2.1.293, the first where haiku is Haiku 5.5", app !== null && atLeast(app, "2.1.293"), String(app));
check("each image installs from the pin", ["Dockerfile", "Dockerfile.pipeline"].every((f) => read(f).includes('npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"')));

const doc = read("docs/claude-cli-route.md");
check("the route's doc names the pinned version where it says what the images install", doc.includes(`@anthropic-ai/claude-code@${String(app)}`), "docs/claude-cli-route.md");
check("and no longer says the images install 2.1.289", !doc.includes("@anthropic-ai/claude-code@2.1.289"));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
