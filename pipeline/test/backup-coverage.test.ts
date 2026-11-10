/**
 * The backup keeps every file the sync script calls irreplaceable.
 *
 * scripts/backup.sh said its operator list was "the same list as
 * OPERATOR_FILES in sync-pi.mjs" and that it "must stay in step". On 22
 * October 2026 it lacked five of them -- stages.json, special-requests.json,
 * replies-handled.json, network.json and autopilot-pause.json -- so a restore
 * would have lost a person's interview timeline, their requests, their
 * dismissed replies, their imported network and a pause they had set. It also
 * lacked mail-labels.json, the record that stops a message being labelled
 * twice, and ai-usage.jsonl, the spend record. This test is what holds the two
 * lists in step now.
 *
 * `backup.sh --members` prints the same set as absolute physical paths, for
 * an external restic job: on the Pi `sync` is a symlink, and restic stores a
 * path as it is given.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

function setEntries(source: string, name: string): string[] {
  const start = source.indexOf(`const ${name} = new Set([`);
  if (start === -1) throw new Error(`FAIL: sync-pi.mjs has no ${name}`);
  const body = source
    .slice(start, source.indexOf("]);", start))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function shellArray(source: string, name: string): string[] {
  const match = new RegExp(`^${name}=\\(([\\s\\S]*?)^\\)`, "m").exec(source);
  if (match === null) throw new Error(`FAIL: backup.sh has no ${name}=( ... )`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const syncPi = read("scripts/sync-pi.mjs");
const backup = read("scripts/backup.sh");
const kept = new Set([...shellArray(backup, "OPERATOR_FILES"), ...shellArray(backup, "HOST_LOCAL_KEPT")]);

for (const name of setEntries(syncPi, "OPERATOR_FILES")) {
  check(`backup.sh keeps every file sync-pi treats as operator-owned: ${name}`, kept.has(name));
}
// The record of approaches (9 November 2026, W18): who was written to and who
// said stop. Named here rather than left to the loop, so removing it from both
// lists at once still fails.
check("sync-pi.mjs treats outreach.json as operator-owned", setEntries(syncPi, "OPERATOR_FILES").includes("outreach.json"));
check("backup.sh keeps outreach.json", shellArray(backup, "OPERATOR_FILES").includes("outreach.json"));
check(
  "backup.sh keeps mail-labels.json and ai-usage.jsonl",
  shellArray(backup, "HOST_LOCAL_KEPT").includes("mail-labels.json") &&
    shellArray(backup, "HOST_LOCAL_KEPT").includes("ai-usage.jsonl"),
);

function tree(files: string[]): string {
  const base = mkdtempSync(join(tmpdir(), "backup-members-"));
  mkdirSync(join(base, "scripts"));
  copyFileSync(join(root, "scripts", "backup.sh"), join(base, "scripts", "backup.sh"));
  for (const file of files) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), "{}\n");
  }
  return base;
}

const members = (base: string): { status: number | null; lines: string[] } => {
  const run = spawnSync("bash", [join(base, "scripts", "backup.sh").replace(/\\/g, "/"), "--members"], { encoding: "utf8" });
  return { status: run.status, lines: run.stdout.split("\n").filter((l) => l !== "") };
};

const full = members(
  tree([
    "config/users.json",
    "profiles/a/USER.md",
    "sync/a/submission-ledger.json",
    "sync/a/stages.json",
    "sync/a/mail-labels.json",
    "sync/a/email-signals.json",
  ]),
);
check("--members exits 0", full.status === 0);
check("--members prints absolute paths", full.lines.length > 0 && full.lines.every((l) => l.startsWith("/")));
for (const suffix of ["config/users.json", "/profiles", "sync/a/submission-ledger.json", "sync/a/stages.json", "sync/a/mail-labels.json"]) {
  check(`--members names ${suffix}`, full.lines.some((l) => l.endsWith(suffix)));
}
check("--members leaves out what can be regenerated", !full.lines.some((l) => l.endsWith("email-signals.json")));

check("--members over nothing exits 1", members(tree([])).status === 1);
