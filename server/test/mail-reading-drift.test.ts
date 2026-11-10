// The account page and the mailbox reader must agree about who is being read.
//
// `pipeline/src/mail-account.ts` decides which mailbox a profile's mail comes
// from. `server/src/account.ts` tells somebody whether anything is reading their
// address at all. The server cannot import from the pipeline's source root, so
// the rule exists twice -- the arrangement `blockIds` has with `parseBlocks`.
//
// Drift here is silent and points both ways, and both directions are wrong in a
// way the person cannot detect:
//
//   - Page says yes, pipeline says no: somebody is told their replies are being
//     watched when nothing is watching them. The symptom is an empty signals
//     list, which is identical to a fortnight when nobody wrote back.
//   - Page says no, pipeline says yes: somebody is told to install an app they
//     do not need, and left believing a working feature is broken.
//
// Only the yes/no is compared, because only the yes/no is mirrored. The server
// deliberately never learns which account it is: that is another person's
// mailbox name and has no business on this page.

import { mailAccountFor } from "../../pipeline/src/mail-account.js";
import { mailboxConfiguredFor } from "../src/account.js";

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
console.log("The account page and the mailbox reader agree");
console.log("");

const KEYS = [
  "HIMALAYA_ACCOUNT",
  "HIMALAYA_ACCOUNT_PROFILES",
  "HIMALAYA_ACCOUNT_SOMEONE",
  "HIMALAYA_ACCOUNT_TWO_WORDS",
];

const CASES: Array<{ name: string; slug: string; env: Record<string, string> }> = [
  { name: "nothing configured", slug: "someone", env: {} },
  { name: "its own account named", slug: "someone", env: { HIMALAYA_ACCOUNT_SOMEONE: "theirs" } },
  { name: "a shared account covering nobody", slug: "someone", env: { HIMALAYA_ACCOUNT: "work" } },
  {
    name: "a shared account listing somebody else",
    slug: "someone",
    env: { HIMALAYA_ACCOUNT: "work", HIMALAYA_ACCOUNT_PROFILES: "danny" },
  },
  {
    name: "a shared account listing them",
    slug: "someone",
    env: { HIMALAYA_ACCOUNT: "work", HIMALAYA_ACCOUNT_PROFILES: "danny, someone" },
  },
  // The slug-to-variable mapping is the half most likely to drift, because it
  // is a string transform written out twice rather than a lookup.
  {
    name: "a hyphenated slug maps to the same variable on both sides",
    slug: "two-words",
    env: { HIMALAYA_ACCOUNT_TWO_WORDS: "theirs" },
  },
];

let anyYes = false;
let anyNo = false;

for (const c of CASES) {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(c.env)) process.env[k] = v;

  const pipelineSays = mailAccountFor(c.slug).account !== null;
  const pageSays = mailboxConfiguredFor(c.slug);
  if (pipelineSays) anyYes = true;
  else anyNo = true;

  check(
    `${c.name}: both say ${pipelineSays ? "read" : "not read"}`,
    pipelineSays === pageSays,
    `pipeline ${String(pipelineSays)}, page ${String(pageSays)}`,
  );
}

// The denominator, twice over. Two functions that both always answered "no"
// would agree on every case above, and so would two that always said "yes".
// That is the failure shape docs/checks.md names, and without these two lines
// this file would read green against a resolver that had stopped working.
check("at least one case resolves to a mailbox", anyYes, "every case said 'not read'");
check("and at least one does not", anyNo, "every case said 'read'");

for (const k of KEYS) delete process.env[k];

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
console.log("");
process.exitCode = failed === 0 ? 0 : 1;
