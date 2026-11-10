// The audit expects a cover letter only where one is written.
//
// Letters are written at or above coverLetterThreshold. The audit's "no cover
// letter" note was scoped to the tailoring shortlist instead, so with
// tailorThreshold at 25 and the letter threshold at 60 it reported 1,540
// "shortlisted evaluations with no cover letter" on 2 October 2026 -- almost
// all of them roles between 25 and 59 that by design get no letter.

import { auditProfile, emptyInventory } from "../src/audit.js";
import { CONFIG } from "../src/config.js";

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

const inv = emptyInventory();
inv.jobs = new Set(["low-tailored", "letter-due", "letter-written"]);
// Both thresholds' shortlists, as inventory() builds them.
inv.shortlisted = new Set(["low-tailored", "letter-due", "letter-written"]);
inv.letterShortlisted = new Set(["letter-due", "letter-written"]);
inv.letters = new Set(["letter-written"]);
inv.letterPdfs = new Set(["letter-written"]);

const note = auditProfile(inv).find((f) => /with no cover letter/.test(f.label));
check("a role that cleared the letter threshold and has no letter is noted", note?.ids.includes("letter-due") === true, JSON.stringify(note));
check("a role tailored but under the letter threshold is not", note?.ids.includes("low-tailored") !== true, JSON.stringify(note?.ids));
check("the label names the letter threshold", note?.label.includes(`>= ${String(CONFIG.coverLetterThreshold)}`) === true, note?.label);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
