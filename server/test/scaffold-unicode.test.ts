// A name is data, not an argument.
//
// Signing up as "Nguyễn Văn An" answered 500 on 24 September 2026: the form
// accepted the name, then `scaffoldProfile` refused anything outside
// `[A-Za-z0-9 ,.'()/-]` because the values reached a child process through a
// shell on Windows. José, any CJK name, "R&D" and "C++" all failed at the
// front door. The values now travel to profile-new.ts in the environment,
// which no shell interpolates, so the rule can be about what belongs in a
// record rather than what a shell would do.
//
// What is still refused: control characters and newlines (they would break the
// line they land on), and square brackets, because `[LIKE_THIS]` is how USER.md
// says "not settled" and a name that reads as a placeholder is refused as one.

import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-scaffold-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const { isSafeProfileText, isSafeEmail, scaffoldProfile } = await import("../src/pipeline-run.js");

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

check("a plain name is accepted", isSafeProfileText("Alex Tran"));
check("a Vietnamese name is accepted", isSafeProfileText("Nguyễn Văn An"));
check("a name with an accent is accepted", isSafeProfileText("José Álvarez"));
check("a CJK name is accepted", isSafeProfileText("李丹"));
check("a discipline with an ampersand is accepted", isSafeProfileText("R&D"));
check("a discipline with plus signs is accepted", isSafeProfileText("C++ / embedded"));
check("a bracketed value is refused as a placeholder", !isSafeProfileText("[NAME]"));
check("a newline is refused", !isSafeProfileText("Alex\nTran"));
check("a control character is refused", !isSafeProfileText("Alex\u0007Tran"));
check("an empty name is refused", !isSafeProfileText("   "));
check("a very long value is refused", !isSafeProfileText("a".repeat(121)));

check("an ordinary address is accepted", isSafeEmail("alex@example.com"));
check("an apostrophe in the local part is accepted", isSafeEmail("o'neil@example.com"));
check("an ampersand in the local part is accepted", isSafeEmail("a&b@example.com"));
check("an address with a space is refused", !isSafeEmail("a b@example.com"));
check("an address with no @ is refused", !isSafeEmail("example.com"));
check("an address with a bracket is refused", !isSafeEmail("[EMAIL]"));

{
  const run = await scaffoldProfile("nguyen", "Nguyễn Văn An", "R&D / C++", "o'neil@example.com");
  check("the scaffold succeeds for a non-ASCII name", run.ok, run.output.slice(-300));
  const sot = run.ok ? await readFile(join(ROOT, "profiles", "nguyen", "USER.md"), "utf8") : "";
  check("and the name is written into USER.md as typed", sot.includes("Nguyễn Văn An"));
  check("and the discipline is written as typed", sot.includes("R&D / C++"));
  check("and the address is written as typed", sot.includes("o'neil@example.com"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
