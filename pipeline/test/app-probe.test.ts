// A run whose app is down says so before it reads a form.
//
// On 30 October 2026 a deploy was cut off during `docker compose up -d seeker`,
// which left the app container created and never started. For the next two and
// a third days all 16 autopilot runs read forms, reached their first
// authorisation and stopped with "could not reach the authorisation endpoint at
// http://seeker:8082 (fetch failed)". The message dropped the cause, which was
// that the name `seeker` did not resolve: no running container held it.
//
// Also held here: the cycle reports that failure to systemd. It exited 0 every
// time, so the Pi's watcher, which pushes on failed units, never named it, while
// it pushed seeker-mail-label dozens of times. And a deploy that is cut off can
// no longer strand the container, because the restart runs on the Pi, detached.

import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AutopilotOptions } from "../src/apply/autopilot.js";
import type { Profile } from "../src/profile.js";

// Before the module is loaded: the policy is read from under SEEKER_ROOT.
const root = await mkdtemp(join(tmpdir(), "seeker-app-probe-"));
process.env.SEEKER_ROOT = root;
await mkdir(join(root, "config"), { recursive: true });
await writeFile(
  join(root, "config", "auto-apply-policy.json"),
  JSON.stringify({
    profiles: {
      t: {
        enabled: true,
        consent: { granted_at: "2026-10-01T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" },
        boards: ["seek"],
        dailyCap: 8,
        perBoardDailyCap: { seek: 8 },
        minScore: 60,
      },
    },
  }),
  "utf8",
);
const { appProblem, runAutopilot } = await import("../src/apply/autopilot.js");

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

function listen(status: number): Promise<Server> {
  const server = createServer((req, res) => {
    res.statusCode = req.url === "/api/health" ? status : 404;
    res.end("{}");
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}
const base = (server: Server): string => `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

console.log("\nThe probe\n");
{
  const up = await listen(200);
  check("an app that answers is no problem", (await appProblem(base(up))) === null);
  up.close();

  const unwell = await listen(503);
  const answered = await appProblem(base(unwell));
  check("an app that answers badly is a problem, and the status is named", answered?.includes("503") === true, String(answered));
  unwell.close();

  const gone = await listen(200);
  const address = base(gone);
  await new Promise((done) => gone.close(done));
  const down = (await appProblem(address)) ?? "";
  check("an app that does not answer is a problem", down !== "");
  check("the address is named", down.includes(address), down);
  check("the cause under `fetch failed` is named, which the old message lost", down.includes("ECONNREFUSED"), down);
  check("it says what else is down with it", down.includes("dashboard") && down.includes("evening report"), down);
}

console.log("\nThe run\n");
{
  const loaded: string[] = [];
  const context = {
    newPage: async (): Promise<never> => {
      loaded.push("page");
      throw new Error("no page should be opened");
    },
  };
  const syncRoot = join(root, "sync", "t");
  await mkdir(syncRoot, { recursive: true });
  const options: AutopilotOptions = {
    slug: "t",
    profile: { slug: "t" } as unknown as Profile,
    syncRoot,
    seekContext: context as unknown as AutopilotOptions["seekContext"],
    bankJson: "{}",
    dryRun: false,
    requireFreshDocuments: false,
    appCheck: async () => "the app is down.",
  };
  const report = await runAutopilot(options);
  check("the run stops, saying why", report.fatal?.includes("the app is down.") === true, String(report.fatal));
  check("and it is no benign stop, so it exits non-zero", report.fatal_is_benign !== true);
  check("no page is opened", loaded.length === 0);
  check("nothing is considered", report.considered === 0 && report.outcomes.length === 0);
}
await rm(root, { recursive: true, force: true });

const here = join(fileURLToPath(import.meta.url), "..", "..", "..");
const read = (path: string): string => readFileSync(join(here, path), "utf8");

console.log("\nWhere the probe sits\n");
{
  const source = read("pipeline/src/apply/autopilot.ts");
  const start = source.indexOf("export async function runAutopilot(");
  const body = source.slice(start);
  const probe = body.indexOf("options.appCheck");
  check("the run asks", probe !== -1);
  check("after the day's cap, so a full day stays a benign stop", probe > body.indexOf("is already used"));
  check("before candidates are gathered, so no form is read", probe < body.indexOf("await gatherCandidates("));
  check("a dry run authorises nothing and does not ask", /!dryRun && options\.appCheck/.test(body));
  check("apply.ts passes it, or nothing asks", /appCheck: \(\) => appProblem\(\)/.test(read("pipeline/src/apply.ts")));
}

console.log("\nThe cycle tells systemd\n");
{
  const cycle = read("scripts/pi-apply-cycle.sh");
  const lines = cycle.split(/\r?\n/);
  const catchAll = lines.findIndex((l) => l.trim() === "*)");
  const after = lines.slice(catchAll).join("\n");
  check("an autopilot that failed is remembered", catchAll !== -1 && /CYCLE_FAILED=1/.test(after.split(";;")[0] ?? ""));
  check("and the script ends non-zero for it", /if \[ "\$CYCLE_FAILED" -ne 0 \]; then[\s\S]*exit 1/.test(cycle));
  check("the mark starts clear, under set -u", /^CYCLE_FAILED=0$/m.test(cycle));
  const off = lines.slice(lines.findIndex((l) => l.trim() === "6)"), catchAll).join("\n");
  check("a profile with applying off is its own case, with a reason as the others have", off.includes("the policy sends nothing") && /report 6 "/.test(off));
  check("and not a failure, or one unused account would keep the unit failed and hide a real one", !off.includes("CYCLE_FAILED=1"));
  check("the autopilot says so with its own exit code", /process\.exitCode = report\.inert \? 6 : 1/.test(read("pipeline/src/apply.ts")));
  check(
    "another run holding the lock is not a failure",
    (lines.slice(lines.findIndex((l) => l.trim() === "4)"), catchAll).join("\n").match(/CYCLE_FAILED=1/g) ?? []).length === 0,
  );
}

console.log("\nA deploy cut off cannot strand the container\n");
{
  const deploy = read("scripts/deploy-pi.mjs");
  const block = deploy.slice(deploy.indexOf("if (restart) {"));
  const restart = block.slice(0, block.indexOf("// Is the container people are actually using"));
  check("the restart runs detached on the Pi, so a dying ssh cannot kill it", /setsid[\s\S]{0,120}docker compose up -d seeker/.test(restart) && /nohup/.test(restart));
  check("its output goes to a file on the Pi, not back down the ssh", /seeker-up\.log/.test(restart));
  check("the deploy waits for the container's state", /\{\{\.State\.Status\}\}/.test(restart));
  check("and for compose to finish, because the old container reads as running too", /compose exit \$\?/.test(restart) && /composeExit !== "" && state === "running"/.test(restart));
  check("compose failing stops the deploy, though the old container is still running", /composeExit !== "0" \|\| state !== "running"/.test(restart));
  check("and a container that never ran stops the deploy by name", /Created/.test(restart) && /process\.exit\(1\)/.test(restart));
  check("no longer running compose in the ssh session's foreground", !/`cd \$\{PI_SRC\} && SEEKER_VERSION=\$\{SEEKER_VERSION\} docker compose up -d seeker`/.test(restart));
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
