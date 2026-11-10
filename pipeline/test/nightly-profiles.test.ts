/**
 * Which profiles the workstation nightly runs.
 *
 * scripts/run-nightly.ps1 ran every directory under profiles/, so
 * profiles/testfriend -- whose account was removed on 25 September 2026 and
 * which the Pi had stopped running -- was scraped and scored here every night
 * and failed every night. The selection now lives in
 * scripts/nightly-profiles.ps1 and applies the Pi's rules: a USER.md, an
 * owning account, and -Profiles only narrowing. This runs the real function in
 * PowerShell against a temporary tree whose path has spaces and brackets, the
 * shape every project folder takes after the move.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const helper = join(root, "scripts", "nightly-profiles.ps1");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : ` -- ${detail}`}`);
}

interface Selection {
  Found: number;
  Run: string[];
  Unowned: string[];
  NotRequested: string[];
  Missing: string[];
}

/** PowerShell 5.1 where it exists (the nightly's own), else pwsh. */
function shell(): string {
  for (const candidate of process.platform === "win32" ? ["powershell", "pwsh"] : ["pwsh"]) {
    const probe = spawnSync(candidate, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  throw new Error("no PowerShell on this machine; the nightly's profile selection cannot be checked");
}

const ps = shell();
const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const list = (xs: string[]): string => `@(${xs.map(quote).join(",")})`;

function select(dir: string, owned: string[], requested: string[]): Selection {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `. ${quote(helper)}`,
    `$r = Select-NightlyProfiles -ProfilesDir ${quote(dir)} -Owned ${list(owned)} -Requested ${list(requested)}`,
    // Arrays forced, so one element is not unrolled into a bare string.
    "[pscustomobject]@{ Found = $r.Found; Run = @($r.Run); Unowned = @($r.Unowned); NotRequested = @($r.NotRequested); Missing = @($r.Missing) } | ConvertTo-Json -Compress",
  ].join("; ");
  const out = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { encoding: "utf8" });
  if (out.status !== 0) throw new Error(`PowerShell failed: ${out.stderr || out.stdout}`);
  return JSON.parse(out.stdout.trim()) as Selection;
}

const base = mkdtempSync(join(tmpdir(), "seeker-nightly-"));
const profiles = join(base, "Seeker (Job Search Automation)", "profiles");
try {
  for (const slug of ["danny", "friend", "testfriend"]) {
    mkdirSync(join(profiles, slug), { recursive: true });
    writeFileSync(join(profiles, slug, "USER.md"), "# record\n");
  }
  // Half-made: a directory with no Source of Truth is not a profile.
  mkdirSync(join(profiles, "halfmade"), { recursive: true });

  {
    const r = select(profiles, ["danny"], []);
    check("only the owned profile runs", JSON.stringify(r.Run) === JSON.stringify(["danny"]), JSON.stringify(r));
    check("testfriend, whose account is gone, is named as not run", r.Unowned.includes("testfriend"), JSON.stringify(r));
    check("so is any other unowned profile", r.Unowned.includes("friend"), JSON.stringify(r));
    check("a directory with no USER.md is not counted as a profile", r.Found === 3 && !r.Unowned.includes("halfmade"), JSON.stringify(r));
  }
  {
    const r = select(profiles, ["danny", "friend"], ["testfriend", "danny"]);
    check("-Profiles never widens past ownership", JSON.stringify(r.Run) === JSON.stringify(["danny"]), JSON.stringify(r));
    check("an owned profile left out by -Profiles is named", r.NotRequested.includes("friend"), JSON.stringify(r));
    check("a requested profile no account owns is named as unowned", r.Unowned.includes("testfriend"), JSON.stringify(r));
  }
  {
    const r = select(profiles, ["danny"], ["dany"]);
    check("a requested name that is not a profile is named, not ignored", r.Missing.includes("dany") && r.Run.length === 0, JSON.stringify(r));
  }
  {
    const r = select(profiles, [], []);
    check("nobody owning anything runs nothing", r.Run.length === 0 && r.Unowned.length === 3, JSON.stringify(r));
  }
  {
    const r = select(join(base, "no such dir"), ["danny"], []);
    check("a missing profiles directory finds nothing rather than throwing", r.Found === 0 && r.Run.length === 0, JSON.stringify(r));
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}

// The nightly itself, read as text: it must use the helper and the owners list,
// and treat a failure of either as a stopped night rather than an empty one.
const nightly = readFileSync(join(root, "scripts", "run-nightly.ps1"), "utf8");
check("run-nightly.ps1 dot-sources the selection helper", /\.\s+\(Join-Path \$PSScriptRoot "nightly-profiles\.ps1"\)/.test(nightly));
check("it asks the pipeline who owns which profile", nightly.includes("profiles:owned"));
check("it no longer lists every directory under profiles/ itself", !/Get-ChildItem -Path \(Join-Path \$Root "profiles"\) -Directory/.test(nightly));
check("an unreadable owners list stops the run", /could not read who owns which profile[\s\S]{0,400}exit 1/.test(nightly));
check("zero profiles to run is a failure, not a quiet night", /no profiles to run[\s\S]{0,400}exit 1/.test(nightly));

// The daily mailbox task looped over every directory the same way.
const scan = readFileSync(join(root, "scripts", "email-scan-daily.ps1"), "utf8");
check("email-scan-daily.ps1 uses the same selection", /\.\s+\(Join-Path \$PSScriptRoot "nightly-profiles\.ps1"\)/.test(scan) && scan.includes("profiles:owned"));
check("and no longer lists every directory itself", !/Get-ChildItem -Path \(Join-Path \$Root "profiles"\) -Directory/.test(scan));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
