/**
 * His debriefs are read by the next-steps step and by the server's own module,
 * and by nothing else. Added 9 November 2026.
 *
 * `sync/<slug>/debriefs.json` is what Danny typed after an interview or an
 * assessment. It is not a verified block: a sentence of it in a resume, a
 * letter, a form answer or a prompt would be a claim that never passed a door.
 * So, like the story bank, its readers are held by a test rather than by
 * convention:
 *
 *   - only pipeline/src/debriefs.ts, pipeline/src/prep-docs.ts and
 *     server/src/debriefs.ts name the file (sync-pi.mjs and backup.sh name it
 *     to hold it back and to keep it, which reads nothing);
 *   - only prep-docs.ts imports the pipeline reader, and only index.ts (the
 *     routes) imports the server's module;
 *   - no scorer, writer, reviewer, form-answer, research or `land/` module, and
 *     nothing under mcp/, mentions a debrief at all;
 *   - the pipeline reader imports nothing that writes.
 */

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

async function sources(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(path)));
    else if (/\.(ts|tsx|mjs|js|sh|ps1)$/.test(entry.name)) out.push(path);
  }
  return out;
}

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const rel = (file: string): string => file.slice(repo.length + 1).replace(/\\/g, "/");
const files: { path: string; text: string }[] = [];
for (const root of ["pipeline/src", "server/src", "dashboard/src", "mcp", "scripts", "desktop/src"]) {
  for (const file of await sources(join(repo, root)).catch(() => [] as string[])) {
    files.push({ path: rel(file), text: await readFile(file, "utf8") });
  }
}
check("the scan found the source tree", files.length > 100 && files.some((f) => f.path === "pipeline/src/prep-docs.ts"), String(files.length));

const naming = files.filter((f) => /debriefs\.json|DEBRIEFS_FILE/.test(f.text)).map((f) => f.path).sort();
check(
  "only the two readers, the next-steps step and the sync and backup lists name the file",
  naming.join(",") ===
    ["pipeline/src/debriefs.ts", "pipeline/src/prep-docs.ts", "scripts/backup.sh", "scripts/sync-pi.mjs", "server/src/debriefs.ts"].join(","),
  naming.join(","),
);

const importsPipelineReader = files
  .filter((f) => f.path.startsWith("pipeline/src/") && /from "\.{1,2}\/(?:[^"]*\/)?debriefs\.js"/.test(f.text))
  .map((f) => f.path);
check("only prep-docs.ts imports the pipeline reader", importsPipelineReader.join(",") === "pipeline/src/prep-docs.ts", importsPipelineReader.join(","));

const importsServerModule = files
  .filter((f) => f.path.startsWith("server/src/") && /from "\.\/debriefs\.js"/.test(f.text))
  .map((f) => f.path);
check("only the routes import the server's module", importsServerModule.join(",") === "server/src/index.ts", importsServerModule.join(","));

const forbidden = files.filter(
  (f) =>
    /^(?:pipeline\/src\/(?:land|ai|scoring|apply|research)\/|mcp\/)/.test(f.path) ||
    /^pipeline\/src\/(?:ai-score|score|write-evaluations|write-cover-letters|cover-letter|application-pack|make-application|motivation-draft)\.ts$/.test(f.path),
);
const touching = forbidden.filter((f) => /debrief/i.test(f.text)).map((f) => f.path);
check("no scorer, writer, reviewer, form or research module, and nothing in mcp/, mentions a debrief", forbidden.length > 20 && touching.length === 0, touching.join(","));

const own = files.find((f) => f.path === "pipeline/src/debriefs.ts")?.text ?? "";
const code = own.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
check("the pipeline reader imports nothing that writes", own !== "" && !/writeFile|appendFile|writeFileAtomic|mkdir|rename|unlink|rm\(|spawn|fetch\(/.test(code));

if (failures > 0) {
  console.log(`\n${String(failures)} failed`);
  process.exit(1);
}
console.log("\ndebriefs readers: all checks passed");
