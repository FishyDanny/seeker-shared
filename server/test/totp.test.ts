// The codes have to be the ones the person's phone is showing.
//
// This is the one piece of this system whose correctness is decided somewhere
// else: an authenticator app computes a number, and if ours differs by one digit
// the person cannot sign in and has nothing to read that would say why. So the
// first assertions are RFC 6238's own published test vectors. An implementation
// that reproduces them is interoperable with every authenticator app by
// construction, and one that does not is wrong no matter how sensible it looks.
//
// The vectors use the ASCII secret "12345678901234567890", which is
// GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ in base32.

import { codeFor, otpauthUri, verifyCode } from "../src/totp.js";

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
console.log("The codes match what an authenticator app would show");
console.log("");

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

// RFC 6238 Appendix B, the SHA-1 rows. Time in seconds, then the expected
// eight-digit code -- of which the last six are what a six-digit app shows.
const VECTORS: Array<{ seconds: number; eight: string }> = [
  { seconds: 59, eight: "94287082" },
  { seconds: 1111111109, eight: "07081804" },
  { seconds: 1111111111, eight: "14050471" },
  { seconds: 1234567890, eight: "89005924" },
  { seconds: 2000000000, eight: "69279037" },
  { seconds: 20000000000, eight: "65353130" },
];

for (const v of VECTORS) {
  const counter = Math.floor(v.seconds / 30);
  const got = codeFor(SECRET, counter);
  const want = v.eight.slice(-6);
  check(`RFC 6238 vector at ${String(v.seconds)}s`, got === want, `got ${got}, want ${want}`);
}

// The last vector is past 2^32 seconds worth of steps only in the eight-byte
// sense, but it is the row that catches a counter written with bitwise
// operators, which silently truncate to 32 bits. Named because that is a real
// mistake with no symptom until a date far enough out that nobody tests it.
check(
  "the counter is not truncated to 32 bits",
  codeFor(SECRET, Math.floor(20000000000 / 30)) === "353130",
  codeFor(SECRET, Math.floor(20000000000 / 30)),
);

console.log("");

// Now the wrapper the sign-in path actually calls.
const NOW = 1111111109 * 1000;
check(
  "the right code is accepted",
  verifyCode(SECRET, codeFor(SECRET, Math.floor(NOW / 1000 / 30)), NOW),
);
// The presence assertion's partner: a verifier that accepted everything would
// pass the line above and every other positive case in this file.
check("a wrong code is refused", !verifyCode(SECRET, "000000", NOW));
check("and so is an empty one", !verifyCode(SECRET, "", NOW));
check("and so is a non-numeric one", !verifyCode(SECRET, "abcdef", NOW));
check("and so is a five-digit one", !verifyCode(SECRET, "12345", NOW));

// Drift, in both directions. A phone thirty seconds out is ordinary; rejecting
// it reads to the person as "my code is wrong" with nothing to do about it.
const step = Math.floor(NOW / 1000 / 30);
check("a code from the previous step still works", verifyCode(SECRET, codeFor(SECRET, step - 1), NOW));
check("and one from the next step does too", verifyCode(SECRET, codeFor(SECRET, step + 1), NOW));
// But not indefinitely, or the window would be the whole point undone.
check("a code from five minutes ago does not", !verifyCode(SECRET, codeFor(SECRET, step - 10), NOW));

// Spaces, because apps display the code as two groups of three and people copy
// what they see.
check(
  "a code typed with a space in it is accepted",
  verifyCode(SECRET, `${codeFor(SECRET, step).slice(0, 3)} ${codeFor(SECRET, step).slice(3)}`, NOW),
);

console.log("");

const uri = otpauthUri("alex", SECRET);
check("the scan URI names the account and the secret", uri.includes("alex") && uri.includes(SECRET), uri);
check("and says which algorithm, so an app does not have to assume", uri.includes("algorithm=SHA1"), uri);

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
