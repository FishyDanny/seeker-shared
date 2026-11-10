// The audit's duplicate finding counts roles evaluated more than once.
//
// It used to count "duplicate copies that were scored anyway": a copy with an
// evaluation. Since 4 October 2026 the work list leaves a fresh primary
// unscored when another listing of its role already holds a score, so a scored
// copy beside an unscored primary is the role scored ONCE -- the intended
// state -- and counting it would be a PROBLEM on every healthy night. What
// costs money and draws two rows is a group with more than one evaluated
// listing, and that is what is counted now, one id per extra evaluation.

import { auditProfile, emptyInventory } from "../src/audit.js";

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

const LABEL = /evaluated under more than one listing/;

{
  const inv = emptyInventory();
  inv.jobs = new Set(["jora-a", "other"]);
  inv.raw = new Set(["jora-a", "seek-b", "other"]);
  inv.duplicateGroups = [["seek-b", "jora-a"]];
  const found = auditProfile(inv).find((f) => LABEL.test(f.label));
  check("a scored copy beside an unscored primary is a role scored once, not a problem", found === undefined, JSON.stringify(found));
}

{
  const inv = emptyInventory();
  inv.jobs = new Set(["seek-b", "jora-a", "x1", "x2", "x3"]);
  inv.duplicateGroups = [["seek-b", "jora-a"], ["x1", "x2", "x3"], ["y1", "y2"]];
  const found = auditProfile(inv).find((f) => LABEL.test(f.label));
  check("a role with two evaluated listings is a problem", found?.severity === "problem", JSON.stringify(found));
  check("counted once per extra evaluation", found?.ids.length === 3, JSON.stringify(found?.ids));
  check("naming the extra listings, not the one kept", JSON.stringify(found?.ids) === JSON.stringify(["jora-a", "x2", "x3"]), JSON.stringify(found?.ids));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
