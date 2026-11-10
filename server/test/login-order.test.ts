// A wrong second-step code has to count against you like a wrong password does.
//
// `postLogin` layers four things in a specific order: the throttle, the password
// check, the second factor, and the unconfirmed-address refusal. The order is
// not presentation. `clearFailures` runs on a correct password, so a second
// factor checked *after* it would reset the lockout on every attempt --
// somebody who already knew the password could try a code, be cleared, try
// another, be cleared, and walk through a million six-digit codes having never
// once reached a lockout. The feature meant to add a factor would have removed
// one.
//
// It cannot drive the handler: `CONFIG_DIR` is fixed at the repository's own
// `config/`, so a test cannot supply a users file to sign in against. So this
// does two things instead, and the limits of both are worth stating rather than
// leaving somebody to assume more coverage than exists.
//
//   - It reads `postLogin` as text and asserts the second-factor block sits
//     above `clearFailures`. Crude, and it is exactly the check that catches
//     the bug, because moving those two blocks past each other while tidying is
//     how it would come back.
//   - It drives the real throttle and the real code verifier, so the pieces the
//     ordering depends on are known to work rather than assumed.
//
// What it does not do is prove the assembled path refuses a real sign-in. That
// needs a live server with a writable users file, and the live check after
// deploying is currently what covers it.

import { clearFailures, recordFailure, verdict, LOCKOUT_AFTER } from "../src/throttle.js";
import { codeFor, verifyCode } from "../src/totp.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra === "" ? "" : ` -- ${extra}`}`);
  }
}

console.log("");
console.log("A wrong code counts against you, and a right one does not");
console.log("");

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const IP = "203.0.113.9";

// --- the source is what the handler does, read as text ----------------------
//
// The one assertion that can be made about ordering without a live server:
// whether the second-factor block sits above `clearFailures` in the file. Crude,
// and it is the check that would have caught the bug -- moving those lines is
// exactly how somebody would reintroduce it while tidying.
const { readFileSync } = await import("node:fs");
const source = readFileSync(new URL("../src/auth-routes.ts", import.meta.url), "utf8");
const loginAt = source.indexOf("export async function postLogin");
const region = source.slice(loginAt, loginAt + 9000);
const twoFactorAt = region.indexOf("two_factor?.enabled === true");
// Matched on the call, not on what is passed to it. The argument became
// `subject` when sign-in started keying its failure counter on the account id
// rather than on the string somebody typed -- a change with nothing to do with
// ordering, which nonetheless made this guard silently stop finding the line it
// guards. A source-scanning test that cannot find its subject reports the
// ordering as broken, which is the loud failure; the dangerous version of the
// same bug is one that reports it as fine.
const clearAt = region.search(/clearFailures\(/);

check(
  "the sign-in path has both a second-factor check and a clearFailures",
  twoFactorAt !== -1 && clearAt !== -1,
  `two_factor at ${String(twoFactorAt)}, clearFailures at ${String(clearAt)}`,
);
check(
  "and the code is checked BEFORE the failure counter is cleared",
  twoFactorAt !== -1 && clearAt !== -1 && twoFactorAt < clearAt,
  "a correct password would otherwise reset the lockout on every code guess",
);
check(
  "a wrong code records a failure",
  /verifyCode(?:Step)?\([\s\S]{0,300}?recordFailure/.test(region),
  "no recordFailure follows the failed verifyCode branch",
);
// The other half: being *asked* for a code must not count against them, or
// opening the sign-in page twice would spend two of five attempts.
// Scoped to the branch itself rather than to a window of characters after it.
// A character window reaches into the *next* branch, which does record a
// failure -- so the loose version of this check failed against correct code,
// which is its own small lesson about assertions that only look precise.
const askedAt = region.indexOf("code_required");
const askedEnd = region.indexOf("return;", askedAt);
const askedBranch = askedAt === -1 ? "" : region.slice(askedAt, askedEnd);
check(
  "but being asked for one does not",
  askedBranch !== "" && !askedBranch.includes("recordFailure"),
  askedBranch,
);

console.log("");

// --- the counter itself -----------------------------------------------------
clearFailures("someone");
check("a fresh account is not blocked", !verdict("someone", IP).blocked);

for (let i = 0; i < LOCKOUT_AFTER; i += 1) recordFailure("someone", IP);
const locked = verdict("someone", IP);
check(
  `${String(LOCKOUT_AFTER)} failures lock the account`,
  locked.blocked && locked.retryAfterSeconds > 0,
  JSON.stringify(locked),
);

// The presence assertion. A throttle that blocked everything forever would pass
// the line above and be useless; this proves a clear actually clears.
clearFailures("someone");
check("and clearing releases it", !verdict("someone", IP).blocked);

console.log("");

// --- and the code check is real ---------------------------------------------
// Paired so neither is vacuous: a verifier that accepted everything and one that
// accepted nothing would each pass exactly one of these.
const now = Date.now();
check(
  "the current code verifies",
  verifyCode(SECRET, codeFor(SECRET, Math.floor(now / 1000 / 30)), now),
);
check("and a wrong one does not", !verifyCode(SECRET, "000000", now));

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
