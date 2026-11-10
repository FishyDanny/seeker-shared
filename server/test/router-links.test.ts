// The links Seeker puts in an email have to resolve to the right screen.
//
// Two of them are the only way back into an account: the confirmation sent at
// signup, and the password reset. If either fails to parse, somebody who cannot
// sign in lands on a sign-in page — which is indistinguishable, from their side,
// from the link having expired. There is no error to read and nothing to do.
//
// The secret travels in the query for both, unlike an invitation, which puts it
// in the path. So they are the two routes where the hash has to be split before
// the section is read, and the ordinary routes have to keep working around them.

import { parseHash } from "../../dashboard/src/router.js";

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

console.log("\nThe links in an email land on the right screen\n");

// Exactly as `self-serve.ts` builds them. Written as the whole URL tail rather
// than assembled here, so a change to either builder shows up as a failure
// rather than as two files quietly agreeing on something new.
const verify = parseHash("#/verify?token=abc123&u=alex");
check("a confirmation link opens the confirmation screen", verify.name === "verify", verify.name);
check(
  "carrying the token and the account it is for",
  verify.token === "abc123" && verify.username === "alex",
  JSON.stringify(verify),
);

const reset = parseHash("#/reset?code=XYZ-789&u=alex");
check("a reset link opens the reset screen", reset.name === "reset", reset.name);
check(
  "carrying the code and the account",
  reset.token === "XYZ-789" && reset.username === "alex",
  JSON.stringify(reset),
);

// A mail client that mangles the query still has to reach the form, because both
// screens let somebody type the code by hand. Landing on the board instead would
// leave them with a working code and nowhere to put it.
const bare = parseHash("#/reset");
check("a link stripped of its query still reaches the form", bare.name === "reset", bare.name);
check("with nothing filled in, rather than a wrong value", bare.token === undefined, String(bare.token));

// The presence assertion: the ordinary routes still parse. A parser that
// answered "reset" to everything would satisfy every line above and break the
// entire dashboard.
const settings = parseHash("#/settings?profile=danny");
check(
  "while an ordinary route is untouched",
  settings.name === "settings" && settings.profile === "danny",
  JSON.stringify(settings),
);
const board = parseHash("#/");
check("and the board is still the default", board.name === "board", board.name);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
