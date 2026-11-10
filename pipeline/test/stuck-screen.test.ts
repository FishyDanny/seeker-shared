// Naming the screen the apply walk could not advance past.
//
// "No control labelled Continue or Next" was the reported cause of most refused
// reads in this repository, and it is true of every screen the walk fails on.
// One sentence covering four situations with four different next moves is the
// same defect `docs/checks.md` describes elsewhere: a report that cannot
// distinguish its own cases reads as a single known problem, and three of these
// are not that problem.
//
// The inputs here are shaped from real SEEK reads recorded in #32 — the Pivot
// Wealth refusal, and the document-selection step that produced it.

import { describeStuckScreen } from "../src/apply/seek-form.js";
import type { SeekFormStep } from "../src/apply/seek-form.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

function step(
  controls: Array<{ tag: string; label: string; automation: string | null }>,
  fields: SeekFormStep["fields"] = [],
): SeekFormStep {
  return { index: 0, url: "https://www.seek.com.au/job/1/apply", heading: "", fields, controls };
}

const button = (label: string): { tag: string; label: string; automation: string | null } => ({
  tag: "button",
  label,
  automation: null,
});

console.log("\nNaming a screen the apply walk got stuck on\n");

// --- the document-selection screen ------------------------------------------
{
  const named = describeStuckScreen(
    step([button("upload a resume"), button("cancel")]),
    ["Sam-Example-Backend.pdf", "Sam-Example-Data.pdf"],
    true,
  );
  check(
    "a screen offering saved documents is named as the document-selection screen",
    named.includes("document-selection screen"),
    named,
  );
  check(
    "and says how many documents it offered",
    named.includes("2 saved document(s)"),
    named,
  );
  check(
    "and reports that SEEK's own continue-button test id WAS present",
    named.includes("WAS on the screen"),
    named,
  );
  check("and lists the buttons it did see", named.includes("upload a resume"), named);
}

// --- the same screen with no test id ----------------------------------------
{
  const named = describeStuckScreen(step([button("cancel")]), ["one.pdf"], false);
  check(
    "without the test id it says so, because the fix is then not in the label list",
    named.includes("was not on the screen either"),
    named,
  );
}

// --- an external hand-off ----------------------------------------------------
{
  const named = describeStuckScreen(
    step([button("apply on company site"), button("save job")]),
    [],
    false,
  );
  check(
    "a hand-off to the employer's own system is named as one",
    named.includes("external-apply hand-off"),
    named,
  );
  check(
    "and is NOT reported as the document screen, which it structurally is not",
    !named.includes("document-selection"),
    named,
  );
}

// --- nothing rendered --------------------------------------------------------
{
  const named = describeStuckScreen(step([]), [], false);
  check(
    "a screen with no controls and no fields is named as an unrendered wizard",
    named.includes("no controls and no fields"),
    named,
  );
}

// --- the genuine unknown -----------------------------------------------------
//
// The case the original message was written for, and the only one it was ever
// right about. It has to survive: a classifier that names everything has stopped
// distinguishing anything, which is the failure being fixed, inverted.
{
  const named = describeStuckScreen(step([button("save"), button("back")]), [], false);
  check(
    "a screen that matches nothing keeps the original wording",
    named.startsWith("no control labelled Continue or Next"),
    named,
  );
  check("and still lists what it saw", named.includes("save, back"), named);
}

// --- no step at all ----------------------------------------------------------
//
// `steps[steps.length - 1]` is undefined when the walk stopped on its first
// screen before pushing one. Reached by a real code path, so it is asserted
// rather than assumed unreachable.
{
  const named = describeStuckScreen(undefined, [], false);
  check("an absent step does not throw", typeof named === "string" && named.length > 0, named);
  check(
    "and is reported as nothing rendered rather than as a mystery",
    named.includes("no controls and no fields"),
    named,
  );
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
