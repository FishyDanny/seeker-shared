// Which roles' ads are known closed, from scored-liveness.json and liveness.json.
// See src/closures.ts.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-closures-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await writeFile(join(ROOT, "profiles", "tester", "USER.md"), "# Tester\n");
const SYNC = join(ROOT, "sync", "tester");
await mkdir(SYNC, { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { readClosures } = await import("../src/closures.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

let closed = await readClosures(dirs);
check("no files means nothing known closed", closed.size === 0);

await writeFile(
  join(SYNC, "liveness.json"),
  JSON.stringify({
    verdicts: [
      { id: "queue-dead", live: false, reason: "board returned 410", url: "https://au.jora.com/job/x", checked_at: "2026-10-01T00:00:00Z" },
      { id: "handoff", live: false, source: "autopilot", reason: "applications go through the employer's own site", url: "https://www.seek.com.au/job/1", checked_at: "2026-10-01T00:00:00Z" },
      { id: "reopened", live: false, reason: "board returned 410", url: "https://au.jora.com/job/y", checked_at: "2026-10-01T00:00:00Z" },
      { id: "fine", live: true, reason: "ad page still serving the listing", url: "https://www.seek.com.au/job/2", checked_at: "2026-10-01T00:00:00Z" },
    ],
  }),
);
await writeFile(
  join(SYNC, "scored-liveness.json"),
  JSON.stringify({
    updated_at: "2026-10-14T00:00:00Z",
    verdicts: {
      "old-dead": { live: false, reason: 'page says "no longer advertised"', checked_at: "2026-10-12T00:00:00Z", url: "u", http_status: 200 },
      "old-open": { live: true, reason: "ad page still serving the listing", checked_at: "2026-10-12T00:00:00Z", url: "u", http_status: 200 },
      reopened: { live: true, reason: "ad page still serving the listing", checked_at: "2026-10-12T00:00:00Z", url: "u", http_status: 200 },
      "queue-dead": { live: true, unchecked: true, reason: "page rendered no readable text", checked_at: "2026-10-12T00:00:00Z", url: "u", http_status: 200 },
    },
  }),
);
closed = await readClosures(dirs);
check("a closure from the scheduled check is read", closed.get("old-dead")?.reason.includes("no longer advertised") === true);
check("a closure from liveness is read", closed.has("queue-dead"));
check("an autopilot hand-off is not a closure", !closed.has("handoff"));
check("an open role is not closed", !closed.has("old-open") && !closed.has("fine"));
check("a later real look that found it open undoes an earlier closure", !closed.has("reopened"));
check("a later look that could not read the page does not", closed.has("queue-dead"));

await writeFile(join(SYNC, "scored-liveness.json"), "{ broken");
closed = await readClosures(dirs);
check("an unreadable file fails open: nothing extra is filed away", !closed.has("old-dead") && closed.has("queue-dead"));

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
