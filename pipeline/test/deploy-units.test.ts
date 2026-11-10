/**
 * The systemd units, checked as text.
 *
 * On 24 September 2026 the timers were reinstalled as user units, and the
 * installer listed all four as scheduled. None had ever run: each service
 * said `Requires=docker.service`, a user manager cannot see system units,
 * and `systemctl --user start` answered "Unit docker.service not found" --
 * which only a person starting one by hand ever saw. The nightly kept
 * running only because the old root-scope copies were still installed.
 *
 * A unit installed at user scope may not name a system unit. Docker being
 * down is a failure the script itself reports; the dependency bought nothing
 * and cost every run.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const deploy = join(fileURLToPath(import.meta.url), "..", "..", "..", "deploy");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const services = readdirSync(deploy).filter((n) => n.endsWith(".service"));
check("there are service units to check", services.length >= 4);
for (const name of services) {
  const text = readFileSync(join(deploy, name), "utf8");
  const userScoped = text.includes("WantedBy=default.target");
  check(`${name} is a user unit`, userScoped);
  check(`${name} names no system unit (docker.service) that a user manager cannot see`, !/docker\.service/.test(text));
}

// Every timer launches the autopilot with a run budget under its unit's
// TimeoutStartSec. Without one, on 4 October 2026 the 16:00 apply cycle ran
// until systemd killed it at 18:07 -- which can land mid-submission -- and the
// lock it left behind made the 19:00 cycle refuse and send nothing.
const scripts = join(deploy, "..", "scripts");
const launchers = readdirSync(scripts).filter((n) => /^pi-.*\.sh$/.test(n));
let launches = 0;
for (const name of launchers) {
  const lines = readFileSync(join(scripts, name), "utf8").split(/\r?\n/);
  for (const line of lines) {
    if (line.trimStart().startsWith("#") || !/npm run[^#]*--autopilot/.test(line)) continue;
    launches++;
    check(`${name} launches the autopilot with AUTOPILOT_MAX_MINUTES set`, /AUTOPILOT_MAX_MINUTES=/.test(line));
  }
}
check("the timer scripts launch the autopilot somewhere", launches >= 3);
