/**
 * A domain declaration answers the question it quotes.
 *
 * USER.md records each Domain exposure with the employer's own question in
 * quotation marks ("when an Elegant Media form asked \"Do you have experience
 * automating functional and non-functional tests?\""). Matching that question
 * verbatim is exact and needs no inflection guessing; the stem matching that
 * was tried instead answered Yes to questions that merely shared word prefixes
 * with a declaration, and was removed on review the same day.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveAnswerBank } from "../src/apply/answers.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const dir = await mkdtemp(join(tmpdir(), "seeker-domain-terms-"));
const userFile = join(dir, "USER.md");
await writeFile(
  userFile,
  [
    "# USER.md",
    "",
    "## Operator Profile",
    "",
    "- Name: Test Person",
    "- Domain exposure — test automation: **Yes.** Also covers automated testing and",
    "  unit testing. Supplied by the person on 8 August 2026, when an Elegant Media form",
    "  asked \"Do you have experience automating functional and non-functional tests?\"",
    "  and nothing here answered it.",
    "- Domain exposure — financial crime: **No.** Also covers AML and fraud.",
    "",
  ].join("\n"),
  "utf8",
);

const bank = await deriveAnswerBank("t", userFile);
const automation = bank.domains.find((d) => d.name === "test automation");
check("the declaration is derived", automation !== undefined);
check(
  "its terms carry the quoted question, lowercased",
  automation?.terms.includes("do you have experience automating functional and non-functional tests?") === true,
  JSON.stringify(automation?.terms),
);
check("and still carry the name and the also-covers synonyms", ["test automation", "automated testing", "unit testing"].every((t) => automation?.terms.includes(t) === true), JSON.stringify(automation?.terms));
const crime = bank.domains.find((d) => d.name === "financial crime");
check("a declaration quoting no question gets no extra term", crime?.terms.length === 3, JSON.stringify(crime?.terms));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
