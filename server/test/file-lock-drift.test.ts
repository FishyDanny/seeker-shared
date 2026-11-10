// The lock and the atomic write exist twice, because the server does not
// import pipeline code. Both processes write the same submission ledger, so a
// fix to one copy that does not reach the other is a race that came back on
// one side. This asserts the copies are byte-identical.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");

for (const [pipeline, server] of [
  ["pipeline/src/apply/file-lock.ts", "server/src/file-lock.ts"],
  ["pipeline/src/atomic-write.ts", "server/src/atomic-write.ts"],
  // The model-run lock: the scripts claim it, the server looks before it
  // spawns one. A file name or stale bound that differed between the two would
  // be a server answering "free" about a lock the scripts are holding.
  ["pipeline/src/apply/model-run-lock.ts", "server/src/model-run-lock.ts"],
]) {
  test(`${server} is byte-identical to ${pipeline}`, () => {
    const a = readFileSync(join(REPO, pipeline), "utf8").replace(/\r\n/g, "\n");
    const b = readFileSync(join(REPO, server), "utf8").replace(/\r\n/g, "\n");
    assert.ok(a.length > 500, "the pipeline copy is not empty");
    assert.equal(b, a);
  });
}
