// The session verdict survives a write and a read, and a dead verdict stays dead.
//
// Small, and asserted because the failure it guards is the silent kind: a
// reader that defaulted `live` to true on a missing field would show "Signed
// in" for a session nothing had checked, which is exactly the disagreement
// this file exists to end.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-session-state-"));
const { writeSessionVerdict, readSessionVerdict } = await import("../src/apply/session-state.js");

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

check("with nothing written there is no verdict", (await readSessionVerdict(ROOT)) === null);

await writeSessionVerdict(ROOT, { checked_at: "2026-09-24T09:00:00Z", live: false, present: true, expires_at: "2026-09-23T15:43:54Z", checked_by: "heartbeat" });
const dead = await readSessionVerdict(ROOT);
check("a dead verdict reads back dead", dead?.live === false);
check("with its expiry", dead?.expires_at === "2026-09-23T15:43:54Z");
check("and who checked", dead?.checked_by === "heartbeat");

await writeSessionVerdict(ROOT, { checked_at: "2026-09-24T10:00:00Z", live: true, present: true, expires_at: null, checked_by: "autopilot" });
const live = await readSessionVerdict(ROOT);
check("a later live verdict replaces it", live?.live === true && live?.checked_at === "2026-09-24T10:00:00Z");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
