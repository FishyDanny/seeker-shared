// The desktop worker gets the other listings of each role it may apply for,
// whichever listing holds the evaluation.
//
// The autopilot sends a role scored under a Jora listing through a SEEK
// listing of the same role, and it finds that listing in queue.json's
// duplicate groups. Since 4 October 2026 the work list does not score a fresh
// primary whose role already holds a score under another listing, so the
// evaluation can sit on a copy with the SEEK listing as the primary. The
// bundle shipped copies only for primaries, so on a laptop that role had no
// SEEK ad to read and was dropped as unreadable.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-bundle-copies-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { buildWorkerBundle } = await import("../src/worker-bundle.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

async function ad(id: string, url: string): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url, job_title: "Backend Developer", company: "Humello" }));
}
async function scored(id: string): Promise<void> {
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify({ id, fitness_score: 82, scored_by: "skill" }));
}

await ad("jora-a", "https://au.jora.com/job/a");
await ad("seek-b", "https://www.seek.com.au/job/90000002");
await scored("jora-a");
await ad("jora-p", "https://au.jora.com/job/p");
await ad("seek-c", "https://www.seek.com.au/job/90000003");
await scored("jora-p");
await writeFile(
  join(SYNC, "queue.json"),
  JSON.stringify({
    pass: [],
    reject: [],
    duplicates: [
      { primary: "seek-b", copies: ["jora-a"] },
      { primary: "jora-p", copies: ["seek-c"] },
    ],
  }),
);

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const bundle = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
const role = (id: string): Record<string, unknown> | undefined =>
  bundle.roles.find((r) => r.id === id)?.copies as Record<string, unknown> | undefined;

check("a role scored under a copy is shipped with its primary's ad", Object.keys(role("jora-a") ?? {}).includes("seek-b"), JSON.stringify(role("jora-a")));
check("a role scored under its primary still gets its copies", Object.keys(role("jora-p") ?? {}).includes("seek-c"), JSON.stringify(role("jora-p")));
check("and never itself", !Object.keys(role("jora-a") ?? {}).includes("jora-a") && !Object.keys(role("jora-p") ?? {}).includes("jora-p"));

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
