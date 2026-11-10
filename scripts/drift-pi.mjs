// Do the workstation and the Pi agree on the profiles, the apply limits and the
// submission ledger? Read-only. Reports, never pushes.
//
//   node scripts/drift-pi.mjs                 # compare; exit 0 no drift, 1 drift, 3 could not compare
//
// Runs `drift-report --manifest` on the Pi over ssh, inside the pipeline
// container so it reads the same bind mounts the nightly does, saves that
// manifest under sync/logs/, and compares this host against it with
// pipeline/src/drift-report.ts. Hashes are computed by Node on both sides, so
// nothing here depends on what either host's md5sum prints.
//
// Environment: SEEKER_PI_HOST (default pi@seeker-host.local, the same variable
// sync-pi.mjs reads) and SEEKER_PI_REPO (default /home/pi/seeker).
//
// No shell is spawned on this side, for the reason sync-pi.mjs gives: bash on
// the workstation is the WSL launcher.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { spawn } from "node:child_process";

const ROOT = join(import.meta.dirname, "..");
const PI_HOST = process.env.SEEKER_PI_HOST ?? "pi@seeker-host.local";
const PI_REPO = process.env.SEEKER_PI_REPO ?? "/home/pi/seeker";

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" && cmd === "npm" });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ code: -1, out, err: `${err}${e.message}` }));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const logDir = join(ROOT, "sync", "logs");
mkdirSync(logDir, { recursive: true });
const theirs = join(logDir, `drift-pi-${stamp}.json`);

console.log(`drift-pi: asking ${PI_HOST} for its manifest`);
const remote = await run("ssh", [
  "-o",
  "BatchMode=yes",
  PI_HOST,
  `cd ${PI_REPO} && docker compose run --rm -T pipeline npm run --silent drift-report -- --manifest`,
]);
if (remote.code !== 0 || remote.out.trim() === "") {
  // Not "no drift". A Pi that is asleep, a docker that is down and an ssh key
  // that expired all end here, and every one of them is "could not compare".
  console.error(`drift-pi: could not get a manifest from ${PI_HOST} (exit ${remote.code}). ${remote.err.trim().slice(0, 300)}`);
  console.error("drift-pi: nothing was compared. That is not the same as the hosts agreeing.");
  process.exit(3);
}
writeFileSync(theirs, remote.out, "utf8");
console.log(`drift-pi: manifest saved to ${theirs}`);

// On Windows npm runs through a shell, which joins the arguments unquoted, so an
// absolute path under "Seeker (Job Search Automation)" splits at the spaces. The
// path relative to pipeline/ has none.
const pipelineDir = join(ROOT, "pipeline");
const compare = await run("npm", ["run", "--silent", "drift-report", "--", "--compare", relative(pipelineDir, theirs)], pipelineDir);
process.stdout.write(compare.out);
process.stderr.write(compare.err);
process.exit(compare.code === null || compare.code < 0 ? 3 : compare.code);
