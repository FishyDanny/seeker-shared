// "Is this ad closed?" exists twice, and the two must agree.
//
// The hand-over list (server) and the work list and repost step (pipeline) read
// the same liveness.json. If the server counted a hand-off as closed and the
// pipeline did not, the list would leave out a role the pipeline went on
// tailoring for -- the failure the two copies were written to fix.
//
//   npx tsx --test server/test/closed-verdict-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { isClosedVerdict as serverClosed } from "../src/handovers.js";
import { isClosedVerdict as pipelineClosed } from "../../pipeline/src/liveness-verdict.js";

const CASES = [
  { live: true },
  { live: false, reason: "board returned 410", url: "https://au.jora.com/job/x" },
  { live: false, source: "autopilot", reason: `applications go through the employer's own site ("Apply")`, url: "https://www.seek.com.au/job/1" },
  { live: false, source: "autopilot", reason: "no apply control on the ad", url: "https://au.jora.com/job/x" },
  { live: false, source: "autopilot", reason: "no apply control on the ad", url: "https://www.seek.com.au/job/1" },
  { live: false, source: "autopilot", reason: "no apply control on the ad", url: "not a url" },
  {},
];

test("the server and the pipeline agree on every case", () => {
  for (const c of CASES) assert.equal(serverClosed(c), pipelineClosed(c), JSON.stringify(c));
});
