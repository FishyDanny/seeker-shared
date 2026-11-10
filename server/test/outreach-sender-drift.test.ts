// Who signs a note to the recruiter is read from the Operator Profile on the
// server (`senderFromProfileText` in server/src/outreach-drafts.ts) and who
// signs a follow-up is read in the pipeline (`senderFromProfile` in
// pipeline/src/followups.ts). The two must read the same Name, Phone and Email
// from the same file, or the two drafts on one page are signed differently.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

process.env.SEEKER_ROOT = process.env.SEEKER_ROOT ?? join(import.meta.dirname, "fixture-profiles", "..");

const { senderFromProfileText, OPT_OUT_LINE: serverLine } = await import("../src/outreach-drafts.js");
const { senderFromProfile, OPT_OUT_LINE: pipelineLine } = await import("../../pipeline/src/followups.js");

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

const sample = await readFile(join(import.meta.dirname, "fixture-profiles", "sample", "USER.md"), "utf8");
const fixtures: [string, string][] = [
  ["the sample profile", sample],
  [
    "plain lines",
    "## Operator Profile\n\n- Name: Sam Example\n- Phone: 0400 111 222\n- Email: danny@example.test\n",
  ],
  [
    "provenance notes and bold",
    "## Operator Profile\n\n- Name: **Sam Example** (preferred). Supplied 7 August 2026.\n- Phone: +61 400 111 222 (mobile)\n- Email: work: danny.work@example.test, not the personal one\n",
  ],
  [
    "continuation lines and CRLF",
    "## Operator Profile\r\n\r\n- Name: Sam Example\r\n- Phone:\r\n  0400 111 222\r\n- Email: danny@example.test\r\n\r\n## Skills\r\n\r\n- Name: Not this one\r\n",
  ],
  ["no Operator Profile", "# Someone\n\n## Skills\n\n- Name: nobody\n"],
  ["a section with nothing in it", "## Operator Profile\n\n> nothing yet\n"],
];
for (const [name, text] of fixtures) {
  const a = senderFromProfileText(text);
  const b = senderFromProfile(text);
  check(`both read the same sender from ${name}`, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}
check("the note and the follow-up carry the same opt-out line", serverLine === pipelineLine && serverLine === "If you'd rather I didn't write again, just say so.");
check("the plain case reads all three", JSON.stringify(senderFromProfileText(fixtures[1]?.[1] ?? "")) === JSON.stringify({ name: "Sam Example", phone: "0400 111 222", email: "danny@example.test" }));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
