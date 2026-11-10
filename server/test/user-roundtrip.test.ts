// Every field of a stored account survives being saved and read back.
//
// `coerceUser` rebuilds a record field by field, which is deliberate — a key
// nobody declared should not survive into the file. The cost is that a key
// somebody DID declare, and forgot to list there, is silently dropped on the
// next read. Its own comment says so: "a key it does not know about is dropped
// on the next write".
//
// That is not hypothetical. `welcomed_at` was missing for the whole life of the
// welcome screen. `POST /api/auth/welcomed` set it, saved it, and answered
// `{"welcomed":true}` — and the next read dropped it, so the greeting appeared
// on every single refresh while the endpoint reported success every time. It is
// the exact shape this repository keeps finding: a write that reports done, a
// read that disagrees, and nothing between them noticing.
//
// So this asserts the PROPERTY rather than that one field. A round trip over a
// record with every optional key populated fails the moment somebody adds a
// field to `StoredUser` and not to `coerceUser`.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-users-"));
process.env.SEEKER_ROOT = ROOT;

// The type separately: a dynamic import cannot destructure one.
import type { StoredUser } from "../src/auth.js";

const { loadUsers, saveUsers } = await import("../src/auth.js");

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

console.log("\nEvery field of an account survives a save and a read\n");

/**
 * One account with every optional field set to something recognisable.
 *
 * Populated rather than sampled: a field left at its default would survive a
 * broken coercion by accident, since the rebuilt record would default to the
 * same value and compare equal.
 */
const full: StoredUser = {
  id: "usr_roundtrip",
  username: "roundtrip",
  display_name: "Round Trip",
  profiles: ["roundtrip"],
  admin: true,
  password: {
    algo: "scrypt",
    salt: "abcdef",
    hash: "123456",
    n: 16384,
    r: 8,
    p: 1,
    keylen: 64,
  },
  must_change_password: true,
  password_changed_at: "2026-08-01T00:00:00.000Z",
  tokens: [
    {
      id: "tok_1",
      name: "a laptop",
      hash: "deadbeef",
      created_at: "2026-08-02T00:00:00.000Z",
    },
  ],
  created_at: "2026-07-01T00:00:00.000Z",
  welcomed_at: "2026-08-03T00:00:00.000Z",
  email: "roundtrip@example.com",
  email_verify: {
    pending: true,
    token_sha: "0".repeat(64),
    sent_at: "2026-08-07T00:00:00.000Z",
    verified_at: "2026-08-08T00:00:00.000Z",
  },
  notify: { signals: true, email: "someone@example.com", last_notified: "2026-08-04T00:00:00.000Z" },
  // Added 26 August 2026, and put here for the reason the whole file exists:
  // each of these is a setting somebody changes on a page that then reports
  // success. A field this fixture does not name is a field nothing would notice
  // being dropped, and the symptom is a tick that unticks itself on refresh --
  // or, for the last one, an account that stops asking for a code and never
  // says so.
  mail_addresses: [
    { address: "old@university.edu", track: true, added_at: "2026-08-09T00:00:00.000Z" },
    { address: "spare@example.com", track: false, added_at: "2026-08-10T00:00:00.000Z" },
  ],
  track_primary: true,
  two_factor: {
    enabled: true,
    secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
    confirmed_at: "2026-08-11T00:00:00.000Z",
    recovery_sha: ["a".repeat(64), "b".repeat(64)],
  },
  // The real shape, taken from `coerceConsent` rather than imagined. The first
  // version of this invented `agreed_at` and `wording_digest`, which that
  // function correctly rejects as malformed — so the round trip "lost" the
  // consent and the failure was mine, not the code's. A fixture that does not
  // match the contract tests the fixture.
  consent: {
    mailbox_read: {
      granted_at: "2026-08-05T00:00:00.000Z",
      version: "2026-08-01",
      wording_sha: "abc123",
      withdrawn_at: "2026-08-06T00:00:00.000Z",
    },
  },
};

await saveUsers({ version: 1, users: [full] });
const read = await loadUsers();
const back = read.users[0];

check("the account is still there after a save and a read", back !== undefined, JSON.stringify(read));

if (back !== undefined) {
  // The field that was actually lost, named on its own so a failure says which
  // behaviour broke rather than only that something did.
  check(
    "the welcome is remembered, so it is not shown again on every refresh",
    back.welcomed_at === full.welcomed_at,
    `wrote ${String(full.welcomed_at)}, read back ${String(back.welcomed_at)}`,
  );

  // And the property, which is what stops the next field going the same way.
  const missing = (Object.keys(full) as Array<keyof StoredUser>).filter(
    (key) => JSON.stringify(back[key]) !== JSON.stringify(full[key]),
  );
  check(
    "and no field of the account is dropped in the round trip",
    missing.length === 0,
    `lost or changed: ${missing.join(", ")}`,
  );

  // The presence assertion beside it. A coercion that returned its input
  // untouched would pass every line above and would let an unknown key from a
  // hand-edited file survive into the record — which is what building it field
  // by field exists to prevent.
  await saveUsers({
    version: 1,
    users: [{ ...full, sneaked_in: "should not survive" } as unknown as StoredUser],
  });
  const again = await loadUsers();
  check(
    "while a key nothing declared does not survive one",
    !Object.prototype.hasOwnProperty.call(again.users[0] ?? {}, "sneaked_in"),
    JSON.stringify(Object.keys(again.users[0] ?? {})),
  );
}

await rm(ROOT, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
