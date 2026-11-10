/**
 * The Pi samples its memory through each morning run.
 *
 * Stage 3 of the Kubernetes design
 * (a private design note) installs k3s
 * only if the morning run's measured peak, plus the cluster's idle overhead,
 * still leaves a gigabyte available. Nobody had measured the peak, so a user
 * timer starts scripts/pi-memory-sample.sh at 08:20 and it writes one CSV row
 * every thirty seconds for eight hours. Temporary: it goes at stage 7.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const scratch = mkdtempSync(join(tmpdir(), "memory-sample-"));
const forShell = (p: string): string => p.replace(/\\/g, "/");
const meminfo = join(scratch, "meminfo");
const out = join(scratch, "samples.csv");
writeFileSync(
  meminfo,
  "MemTotal:        8131000 kB\nMemFree:          476000 kB\nMemAvailable:    4600000 kB\nSwapTotal:       4194300 kB\nSwapFree:        2900000 kB\n",
);

const sample = (): number | null =>
  spawnSync("sh", [join(root, "scripts", "pi-memory-sample.sh"), "1", "1"], {
    env: { ...process.env, SEEKER_MEMINFO: forShell(meminfo), SEEKER_MEMORY_SAMPLES: forShell(out) },
    encoding: "utf8",
  }).status;

check("a sampling run exits 0", sample() === 0);
const first = readFileSync(out, "utf8").split("\n").filter((l) => l !== "");
check("the first line is the header", first[0] === "at,mem_available_kib,swap_used_kib");
check(
  "a row carries MemAvailable and SwapTotal minus SwapFree",
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ,4600000,1294300$/.test(first[1] ?? ""),
);

check("a second run exits 0", sample() === 0);
const second = readFileSync(out, "utf8").split("\n").filter((l) => l !== "");
check("the header is not repeated", second.filter((l) => l.startsWith("at,")).length === 1 && second.length > first.length);

const script = read("scripts/pi-memory-sample.sh");
const service = read("deploy/seeker-memory-sample.service");
const timer = read("deploy/seeker-memory-sample.timer");
const installer = read("deploy/install-timers.sh");
check("the script has no CRLF", !script.includes("\r"));
check("the service names no docker.service", !/docker\.service/.test(service));
check("the service is a user unit", service.includes("WantedBy=default.target"));
check("the service samples for eight hours every thirty seconds", service.includes("pi-memory-sample.sh 28800 30"));
check("the timer starts at 08:20", timer.includes("OnCalendar=*-*-* 08:20"));
check("the installer installs it", /^UNITS="[^"]*\bseeker-memory-sample\b/m.test(installer));
