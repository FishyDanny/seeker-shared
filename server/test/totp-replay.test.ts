// A two-step code is good once.
//
// `verifyCode` answered yes for the whole 90-second window and nothing
// remembered which step had already been used, so a code read over somebody's
// shoulder was good for a second sign-in inside that window. The step a code
// was accepted at is now returned, and a step at or below the last accepted
// one is a replay. Both directions: the first use is accepted, the replay is
// refused, and the NEXT step is accepted again.

const { verifyCodeStep, codeFor, isReplay } = await import("../src/totp.js");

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

const SECRET = "JBSWY3DPEHPK3PXP";
const at = 1_800_000_000_000;
const step = Math.floor(at / 1000 / 30);
const code = codeFor(SECRET, step);

{
  const first = verifyCodeStep(SECRET, code, at);
  check("a current code verifies and reports its step", first === step, `got ${first}`);
  check("a wrong code reports no step", verifyCodeStep(SECRET, "000000", at) === null);
}
{
  check("the same step used again is a replay", isReplay(step, step));
  check("an earlier step is a replay too", isReplay(step, step - 1));
  check("the next step is not", !isReplay(step, step + 1));
  check("with nothing used yet, nothing is a replay", !isReplay(undefined, step));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
