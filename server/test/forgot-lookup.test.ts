// Typing your own email address into "forgot my password" has to find you.
//
// It did not, for every account that predates the `email` field. The lookup read
// `email` alone; the send fell back to `notify.email`. So an account holding
// only the second could be sent a reset and could never be found to be sent one.
//
// This is the shape docs/checks.md names, in the one place it costs the most:
// `/auth/forgot` returns the same 200 and the same body whether it sent anything
// or not -- deliberately, so it cannot be used to discover whether an account
// exists. That means a lookup returning nothing is invisible from outside. There
// is no error, no bounce, and nothing to retry. The only symptom is a mailbox
// that stays empty, which is exactly what a slow mail server looks like, so the
// natural response is to wait longer.

import { addressesOf } from "../src/self-serve.js";
import type { StoredUser } from "../src/auth.js";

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

/** Only the fields the lookup reads; the rest of a StoredUser is irrelevant here. */
function user(fields: Partial<StoredUser>): StoredUser {
  return { id: "u1", username: "someone", password_sha: "x", profiles: [], ...fields } as StoredUser;
}

console.log("");
console.log("An account is found by any address that reaches it");
console.log("");

// The bug. This account is exactly what every pre-registration account looks
// like: an address recorded as a notification preference, and no `email`.
const legacy = user({ notify: { signals: true, email: "operator@example.com" } });
check(
  "an account whose only address is its notification one is found by it",
  addressesOf(legacy).includes("operator@example.com"),
  JSON.stringify(addressesOf(legacy)),
);

// The presence assertion. A function returning every string it was ever shown
// would satisfy the line above and match every account against every address --
// which would mail a reset for one person's account to another person.
const other = user({ email: "someone.else@example.com" });
check(
  "and is not found by somebody else's",
  !addressesOf(other).includes("operator@example.com"),
  JSON.stringify(addressesOf(other)),
);

// An account with neither is not matched by the empty string. `typed` is guarded
// separately, but a helper that returned [""] would make every account match a
// blank box, and the first one in the file would receive the reset.
check(
  "an account with no address at all matches nothing",
  addressesOf(user({})).length === 0,
  JSON.stringify(addressesOf(user({}))),
);

// Registration writes `email`, so that path has to keep working, and it has to
// survive the capitals a mail client puts in.
const signed = user({ email: "New.Person@Example.COM" });
check(
  "a registered account is found by the address it signed up with",
  addressesOf(signed).includes("new.person@example.com"),
  JSON.stringify(addressesOf(signed)),
);

// Both, when they differ. The send takes the first, so the order matters: the
// account address wins over the digest preference, which is what the comment in
// self-serve.ts says and what turning digests off must not change.
const both = user({
  email: "account@example.com",
  notify: { signals: false, email: "digest@example.com" },
});
check(
  "an account with both is found by either",
  addressesOf(both).includes("account@example.com") &&
    addressesOf(both).includes("digest@example.com"),
  JSON.stringify(addressesOf(both)),
);
check(
  "and the reset goes to the account address, not the digest one",
  addressesOf(both)[0] === "account@example.com",
  JSON.stringify(addressesOf(both)),
);

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
