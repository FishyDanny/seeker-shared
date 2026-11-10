/**
 * The morning applier runs only for profiles on `claudeCliProfiles`.
 *
 * pi-skill-apply.sh runs `claude -p` on Danny's subscription for every
 * profile it is given, and until 23 October 2026 that was every owned
 * profile. Anthropic's terms forbid routing a Max plan's requests on behalf of
 * other users (docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
 * item 5), so a profile must now be owned AND on the list in
 * config/seeker.json. Absent or empty is nobody, said in one line with the
 * reason. A slug named on the command line narrows that set; it never widens
 * it, as it used to by skipping the owned check.
 *
 * The two shell functions are run for real, under `sh`, against scratch
 * files: a list read loosely is the subscription reaching somebody it was
 * never meant for.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const script = readFileSync(join(root, "scripts", "pi-skill-apply.sh"), "utf8");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const at = (needle: string): number => script.indexOf(needle);
const fn = (name: string): string | undefined => new RegExp(`${name}\\(\\) \\{[\\s\\S]*?\\n\\}`).exec(script)?.[0];
// Git Bash reads forward slashes in a Windows path; Linux paths are unchanged.
const forSh = (p: string): string => p.replace(/\\/g, "/");

console.log("");
console.log("The script, as text");
check("it has no CRLF", !script.includes("\r"));
check("it is still sh", script.startsWith("#!/bin/sh\n"));
check("it reads the list from config/seeker.json", script.includes('claude_cli_profiles "$REPO/config/seeker.json"'));
check("the owned profiles are still asked for, whatever slug was named", /OWNED=\$\(docker compose run --rm -T pipeline npm run --silent profiles:owned/.test(script) && !/SLUGS="\$ONLY"/.test(script));
check("zero owned profiles is still a failure", /no owned profiles to run[\s\S]*?exit 1/.test(script));
check(
  "an empty list runs nothing, in one line naming the reason, and is not a failure",
  /claudeCliProfiles[^\n]*Danny's alone[^\n]*"\n\s*exit 0/.test(script),
  /LISTED[\s\S]{0,400}/.exec(script)?.[0] ?? "",
);
check("the run is for owned AND listed", script.includes('SLUGS=$(both_owned_and_listed "$OWNED" "$LISTED" "$ONLY")'));
// Fix round 1, M1: a file that cannot be read is a fault, said as one, not the
// setting for nobody. And the list is read before any container is started.
check(
  "a config/seeker.json that cannot be read fails, saying so",
  /LISTED=\$\(claude_cli_profiles "\$REPO\/config\/seeker\.json"\) \|\| \{[\s\S]{0,400}config\/seeker\.json could not be read[\s\S]{0,200}exit 1/.test(script),
  /LISTED=[\s\S]{0,500}/.exec(script)?.[0] ?? "",
);
check("the list is read before the owned profiles, so an empty one starts no container", at("LISTED=$(claude_cli_profiles") > 0 && at("LISTED=$(claude_cli_profiles") < at("OWNED=$(docker compose"));
check("chosen before any profile is scored", at("both_owned_and_listed \"$OWNED\"") > 0 && at("both_owned_and_listed \"$OWNED\"") < at("for SLUG in $SLUGS"));

console.log("");
console.log("Reading claudeCliProfiles, as the pipeline does");
const listFn = fn("claude_cli_profiles");
check("the script defines claude_cli_profiles", listFn !== undefined);
const scratch = mkdtempSync(join(tmpdir(), "skill-apply-profiles-"));
/** What the function printed, one name a line, and whether it could read the file at all. */
function read(config: string | null): { names: string[]; readable: boolean } {
  const path = join(scratch, `seeker-${String(passed + failed)}.json`);
  if (config !== null) writeFileSync(path, config, "utf8");
  const run = spawnSync("sh", ["-c", `${listFn ?? ""}\nclaude_cli_profiles "${forSh(path)}"`], { encoding: "utf8" });
  return { names: run.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== ""), readable: run.status === 0 };
}
function listed(config: string | null): string[] {
  return read(config).names;
}
if (listFn !== undefined) {
  check("the Pi's list: danny", listed(JSON.stringify({ claudeCliProfiles: ["danny"] })).join() === "danny");
  check("names are trimmed, and blanks and non-strings dropped", listed(JSON.stringify({ claudeCliProfiles: [" danny ", "", 3, null, "second"] })).join() === "danny,second");
  check("absent is nobody", listed(JSON.stringify({ claudeCli: { score: "sonnet" } })).length === 0);
  check("empty is nobody", listed(JSON.stringify({ claudeCliProfiles: [] })).length === 0);
  check("a name that is not a list is nobody", listed(JSON.stringify({ claudeCliProfiles: "danny" })).length === 0);
  check("a readable file with no list or an empty one reads cleanly", read(JSON.stringify({ claudeCliProfiles: [] })).readable && read(JSON.stringify({})).readable);
  const broken = read('{ "claudeCliProfiles": ["danny"], }');
  check("a file that will not parse is a fault, not nobody", !broken.readable && broken.names.length === 0, JSON.stringify(broken));
  const notObject = read(JSON.stringify(["danny"]));
  check("so is a file that is not an object", !notObject.readable && notObject.names.length === 0, JSON.stringify(notObject));
  const missing = read(null);
  check("and a missing file", !missing.readable && missing.names.length === 0, JSON.stringify(missing));
}

console.log("");
console.log("Owned AND listed, narrowed by a named slug");
const bothFn = fn("both_owned_and_listed");
check("the script defines both_owned_and_listed", bothFn !== undefined);
function both(owned: string[], list: string[], only = ""): string[] {
  // Handed over in the environment, as the script's own variables are: an
  // argument holding a newline is split in two on Windows.
  const run = spawnSync("sh", ["-c", `${bothFn ?? ""}\nboth_owned_and_listed "$OWNED" "$LISTED" "$ONLY"`], {
    encoding: "utf8",
    env: { ...process.env, OWNED: owned.join("\n"), LISTED: list.join("\n"), ONLY: only },
  });
  return run.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== "");
}
if (bothFn !== undefined) {
  check("an owned profile on the list runs", both(["danny", "second", "friend"], ["danny"]).join() === "danny");
  check("an owned profile not on the list does not", !both(["danny", "second"], ["danny"]).includes("second"));
  check("a listed profile nobody owns does not", both(["second"], ["danny"]).length === 0);
  check("an empty list runs nobody", both(["danny", "second"], []).length === 0);
  check("a named slug narrows", both(["danny", "dad"], ["danny", "dad"], "dad").join() === "dad");
  check("and never widens: named, but not listed", both(["danny", "second"], ["danny"], "second").length === 0);
  check("named, listed, but not owned", both(["second"], ["danny"], "danny").length === 0);
  check("a name that only contains a listed one is not it", both(["dann", "danny-2"], ["danny"]).length === 0);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
