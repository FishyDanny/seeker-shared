// "Cannot Quick Apply" is not "closed".
//
// Until 1 October 2026 the autopilot recorded every ad it could not Quick Apply
// as `live: false` -- an ad whose Apply goes to the employer's own site, and any
// Jora page, which never carries SEEK's control. The hand-over list then read
// SEEK link-outs as closed and left out the roles it exists for, and the repost
// step read one ad on two boards as a closed ad and its repost. The live dry run
// found three such pairs and no real repost.

import { controlVerdict } from "../src/apply/autopilot.js";
import { isClosedVerdict } from "../src/liveness-verdict.js";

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

const SEEK = "https://www.seek.com.au/job/94834090";
const JORA = "https://au.jora.com/job/Backend-Developer-2262f017";

console.log("\nWhat the autopilot does with an apply control\n");
{
  const quick = controlVerdict(SEEK, "Quick apply");
  check("Quick Apply is kept", !quick.drop && !quick.closed);
  const handoff = controlVerdict(SEEK, "Apply");
  check("a hand-off is dropped from the run", handoff.drop);
  check("but is not recorded as closed", !handoff.closed);
  const none = controlVerdict(SEEK, null);
  check("a SEEK ad with no apply control is closed", none.drop && none.closed);
  const jora = controlVerdict(JORA, null);
  check("a Jora page with no SEEK control is dropped and not closed", jora.drop && !jora.closed);
}

console.log("\nWhat a reader counts as closed\n");
{
  check("the liveness step's own closure is closed", isClosedVerdict({ live: false, reason: "board returned 410", url: JORA }));
  check("a live verdict is not", !isClosedVerdict({ live: true }));
  check(
    "an old autopilot hand-off entry is not closed",
    !isClosedVerdict({ live: false, source: "autopilot", reason: `applications go through the employer's own site ("Apply")`, url: SEEK }),
  );
  check(
    "an old autopilot entry for a Jora page is not closed",
    !isClosedVerdict({ live: false, source: "autopilot", reason: "no apply control on the ad", url: JORA }),
  );
  check(
    "an autopilot entry for a SEEK ad with no control is closed",
    isClosedVerdict({ live: false, source: "autopilot", reason: "no apply control on the ad", url: SEEK }),
  );
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
