/**
 * The daytime runs say when they stand aside for the morning run.
 *
 * pi-apply-cycle.sh and pi-skill-apply.sh exit 0 while the morning run's
 * container is under seven hours old, and until 22 October 2026 that left no
 * record anywhere but a rotating journal. The Kubernetes design
 * (a private design note) needs the count
 * of cycles the morning blocks as its "before" number, so each stand-aside --
 * and each time a cycle goes ahead past the bound -- appends one line to a
 * file nothing else reads. A measurement must never stop an application run,
 * so a log that cannot be written is ignored.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

interface StandAside {
  at: string;
  script: string;
  morning_minutes: number;
  went_ahead: boolean;
}

const scratch = mkdtempSync(join(tmpdir(), "stand-aside-"));
// Git Bash reads forward slashes in a Windows path; Linux paths are unchanged.
const forBash = (p: string): string => p.replace(/\\/g, "/");

for (const name of ["pi-apply-cycle", "pi-skill-apply"]) {
  const text = readFileSync(join(root, "scripts", `${name}.sh`), "utf8");

  check(`${name}.sh has no CRLF`, !text.includes("\r"));
  check(
    `${name}.sh records the stand-aside before it exits`,
    /record_stand_aside "\$MORNING_AGE" false\s*\n\s*exit 0/.test(text),
  );
  check(`${name}.sh records a cycle that goes ahead past the bound`, text.includes('record_stand_aside "$MORNING_AGE" true'));
  check(`${name}.sh logs to /home/pi/seeker-data/stand-asides.jsonl by default`, text.includes("/home/pi/seeker-data/stand-asides.jsonl"));

  const fn = /record_stand_aside\(\) \{[\s\S]*?\n\}/.exec(text)?.[0];
  check(`${name}.sh defines record_stand_aside`, fn !== undefined);
  if (fn === undefined) continue;

  const log = join(scratch, `${name}.jsonl`);
  const run = spawnSync("bash", ["-c", `${fn}\nrecord_stand_aside 245 false`], {
    env: { ...process.env, SEEKER_STAND_ASIDE_LOG: forBash(log) },
    encoding: "utf8",
  });
  check(`${name}: recording exits 0`, run.status === 0);
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l !== "") : [];
  check(`${name}: one line is written`, lines.length === 1);
  const entry = JSON.parse(lines[0] ?? "{}") as StandAside;
  check(`${name}: the line names its script`, entry.script === name);
  check(`${name}: the line carries the morning's age`, entry.morning_minutes === 245);
  check(`${name}: the line says it stood aside`, entry.went_ahead === false);
  check(`${name}: the line is stamped in UTC to the second`, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(entry.at));

  const unwritable = spawnSync("bash", ["-c", `${fn}\nrecord_stand_aside 245 false`], {
    env: { ...process.env, SEEKER_STAND_ASIDE_LOG: forBash(scratch) },
    encoding: "utf8",
  });
  check(`${name}: a log that cannot be written does not stop the run`, unwritable.status === 0);
}
