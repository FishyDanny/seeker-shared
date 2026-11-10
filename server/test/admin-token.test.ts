// The install admin token was compared with `===`, the one string compare in
// the auth code that was not constant-time. It is a bearer secret, so it is
// compared like the others now, and the helper is asserted in both directions:
// equal accepted, unequal refused, and different lengths refused without
// throwing (timingSafeEqual throws on a length mismatch if called directly).

const { secretMatches } = await import("../src/auth.js");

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

check("an equal token matches", secretMatches("abc123", "abc123"));
check("a different token of the same length does not", !secretMatches("abc124", "abc123"));
check("a different length does not, and does not throw", !secretMatches("abc", "abc123"));
check("an empty supplied value never matches a set token", !secretMatches("", "abc123"));
check("an empty expected value never matches anything", !secretMatches("", ""));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
