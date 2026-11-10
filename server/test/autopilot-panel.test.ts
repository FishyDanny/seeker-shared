// The autopilot panel quoted the wrong cap.
//
// The autopilot takes `min(dailyCap, perBoardDailyCap.seek)`. The panel showed
// raw `dailyCap`, so a profile with dailyCap 15 and a SEEK cap of 5 read "15 a
// day" on the one screen somebody opens to find out why only five went out.
// It also defaulted `boards` to [] where the settings loader defaults to
// ["seek"], so the same profile read "on: nothing" beside a night that sent.
// CLAUDE.md: quote effectiveDailyCap, never dailyCap.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-panel-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester"), { recursive: true });
await writeFile(
  join(ROOT, "config", "auto-apply-policy.json"),
  JSON.stringify({
    version: 1,
    profiles: {
      tester: { enabled: false, dailyCap: 15, perBoardDailyCap: { seek: 5 }, minScore: 70 },
    },
  }),
);

const { profileDirs } = await import("../src/profiles.js");
const { getAutopilotView } = await import("../src/autopilot.js");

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

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const view = await getAutopilotView(dirs);

check("the panel has a policy block", view.policy !== null);
check("the cap shown is the effective one, not dailyCap", view.policy?.daily_cap === 5, `got ${view.policy?.daily_cap}`);
check("min_score is carried through", view.policy?.min_score === 70);
check("boards default to seek, as the autopilot's own loader does", JSON.stringify(view.policy?.boards) === '["seek"]', JSON.stringify(view.policy?.boards));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
