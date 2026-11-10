// A role with no readable form is skipped for a fortnight, not forever.
//
// The planning sweep spent its budget on the same 40 unreadable roles every
// night. Each case pairs the skip with its expiry: remembered today is
// skipped; remembered fifteen days ago is not; a role read after all is
// forgotten.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = await mkdtemp(join(tmpdir(), "seeker-no-form-"));
const { rememberNoForm, recentlyNoForm, forgetNoForm, NO_FORM_SKIP_DAYS } = await import("../src/apply/no-form-memory.js");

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

const today = new Date("2026-09-24T10:00:00Z");
const old = new Date(today.getTime() - (NO_FORM_SKIP_DAYS + 1) * 24 * 60 * 60 * 1000);

check("nothing remembered means nothing skipped", (await recentlyNoForm(DIR, today)).size === 0);
await rememberNoForm(DIR, ["fresh-a", "fresh-b"], today);
await rememberNoForm(DIR, ["stale-c"], old);
const skip = await recentlyNoForm(DIR, today);
check("a role remembered today is skipped", skip.has("fresh-a") && skip.has("fresh-b"));
check("a role remembered before the window is not", !skip.has("stale-c"));
await forgetNoForm(DIR, "fresh-a");
check("a forgotten role is no longer skipped", !(await recentlyNoForm(DIR, today)).has("fresh-a"));
check("and the others still are", (await recentlyNoForm(DIR, today)).has("fresh-b"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
