// A profile only gets a mailbox when something names one.
//
// This is written against a bug that was live on the install. `mailAccountFor`
// ended `?? "work"`, the Pi had no HIMALAYA_* variable set, and its Himalaya
// config held exactly one job-search account -- the operator's. The nightly run
// iterates every profile, so every account created through the registration
// page resolved to the operator's inbox and had signals written from it.
//
// The assertions below are mostly absences, which is the shape docs/checks.md
// warns about: an absence is satisfied by nothing at all. So each one is paired
// with a presence assertion over the same function, and the first check is the
// denominator -- a resolver that returned null for everything would make every
// "does not fall back" line pass while breaking the feature outright.

import { mailAccountFor } from "../src/mail-account.js";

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

/** Run one case with exactly the environment it names, and nothing left over. */
function withEnv(env: Record<string, string | undefined>, slug: string) {
  const keys = ["HIMALAYA_ACCOUNT", "HIMALAYA_ACCOUNT_PROFILES", "HIMALAYA_ACCOUNT_DANNY", "HIMALAYA_ACCOUNT_WALKFRIEND"];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) process.env[k] = v;
  }
  try {
    return mailAccountFor(slug);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

console.log("");
console.log("A profile is scanned only when something names its mailbox");
console.log("");

// The denominator. If this fails, every absence below is vacuous.
const named = withEnv({ HIMALAYA_ACCOUNT_DANNY: "work" }, "danny");
check(
  "a profile with its own variable gets that account",
  named.account === "work" && named.via === "per-profile",
  JSON.stringify(named),
);

// The bug, stated as the case that produced it: the exact live environment.
const leak = withEnv({ HIMALAYA_ACCOUNT: undefined }, "walkfriend");
check(
  "a profile nothing names gets no mailbox at all",
  leak.account === null,
  JSON.stringify(leak),
);
check(
  "and says what to set, rather than failing silently",
  leak.account === null && leak.reason.includes("HIMALAYA_ACCOUNT_WALKFRIEND"),
  leak.account === null ? leak.reason : "resolved to an account",
);

// The half that made it dangerous rather than merely wrong: a shared account
// configured on the host must not spread to whoever else is on that host.
const shared = withEnv({ HIMALAYA_ACCOUNT: "work" }, "walkfriend");
check(
  "a shared account covers nobody until the profiles are listed",
  shared.account === null,
  JSON.stringify(shared),
);
check(
  "and the reason names the list, because that is the different fix",
  shared.account === null && shared.reason.includes("HIMALAYA_ACCOUNT_PROFILES"),
  shared.account === null ? shared.reason : "resolved to an account",
);

// The presence assertion for the shared path. Without this, a resolver that
// ignored HIMALAYA_ACCOUNT_PROFILES entirely would pass everything above.
const listed = withEnv(
  { HIMALAYA_ACCOUNT: "work", HIMALAYA_ACCOUNT_PROFILES: "danny, second" },
  "danny",
);
check(
  "a profile named in the list does get the shared account",
  listed.account === "work" && listed.via === "shared-list",
  JSON.stringify(listed),
);

// And the list is a list, not a substring match. "danny" must not admit
// "danny-two", which would be a different person's profile directory.
const notListed = withEnv(
  { HIMALAYA_ACCOUNT: "work", HIMALAYA_ACCOUNT_PROFILES: "danny, second" },
  "walkfriend",
);
check(
  "and a profile not in the list still gets nothing",
  notListed.account === null,
  JSON.stringify(notListed),
);

// Most specific wins, so naming one profile's own mailbox overrides membership
// of the shared list rather than being ignored by it.
const both = withEnv(
  {
    HIMALAYA_ACCOUNT: "work",
    HIMALAYA_ACCOUNT_PROFILES: "danny",
    HIMALAYA_ACCOUNT_DANNY: "personal",
  },
  "danny",
);
check(
  "a profile's own variable beats the shared list",
  both.account === "personal",
  JSON.stringify(both),
);

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
// --- config/mailboxes.json names an account without a code change ------------
//
// The environment names were a code change per friend; the file is what the
// Admin page edits. Read through the exported reader against a temp file, and
// paired: a slug the file names resolves, one it does not names nothing.
{
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { mailboxFileFor } = await import("../src/mail-account.js");
  const dir = await mkdtemp(join(tmpdir(), "seeker-mailboxes-"));
  const file = join(dir, "mailboxes.json");
  await writeFile(file, JSON.stringify({ danny: "work", friend: " personal " }));
  check("a slug named in mailboxes.json resolves to its account", mailboxFileFor("danny", file) === "work");
  check("and the value is trimmed", mailboxFileFor("friend", file) === "personal");
  check("a slug the file does not name resolves to nothing", mailboxFileFor("nobody", file) === null);
  check("a missing file resolves to nothing rather than throwing", mailboxFileFor("danny", join(dir, "absent.json")) === null);
}

console.log("");
process.exitCode = failed === 0 ? 0 : 1;
