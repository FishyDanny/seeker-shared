// Invitations, and the consent an account records when it redeems one.
//
// Two things are asserted here that are easy to get backwards, and both are the
// same rule this repository applies everywhere else:
//
//   - an invite that cannot be used says so identically however it failed, so an
//     unauthenticated caller cannot learn that a token existed and was used
//   - **no consent record means no.** Not "they redeemed an invite so
//     presumably", not "there is an address configured so they must have meant
//     it". Absent is a refusal, exactly as an absent `notify` block is off.

import {
  CONSENT_TEXT,
  CONSENT_VERSION,
  consentDigest,
  coerceConsent,
  hashInvite,
  lookupInvite,
  mayReadMailbox,
  mintInvite,
  newInvite,
  type InvitesFile,
} from "../src/invites.js";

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

const NOW = new Date("2026-08-20T00:00:00.000Z");

console.log("\nInvitations and the consent they carry\n");

// --- the token ----------------------------------------------------------------
{
  const a = mintInvite();
  const b = mintInvite();
  check("a minted invite carries a plain token", a.plain.startsWith("seeker_inv_"));
  check("two are different", a.plain !== b.plain);
  check("the stored value is a hash of it", a.hash === hashInvite(a.plain));
  check(
    "and the hash is not the token, so the file cannot be replayed",
    a.hash !== a.plain && !a.hash.includes(a.plain),
  );
}

// --- lookup -------------------------------------------------------------------
{
  const { plain, record } = newInvite({ createdBy: "cli", profiles: ["friend"], now: NOW });
  const file: InvitesFile = { version: 1, invites: [record] };

  const good = lookupInvite(file, plain, NOW);
  check("a fresh invite is usable", good.problem === null && good.invite !== null);
  check("and grants what it was made for", good.invite?.profiles[0] === "friend");

  check(
    "an unknown token is unknown",
    lookupInvite(file, "seeker_inv_nope", NOW).problem === "unknown",
  );
  check(
    "a token of the wrong shape does not even reach the hash comparison",
    lookupInvite(file, "hello", NOW).problem === "unknown",
  );

  // Eight days on, with a seven-day default.
  const later = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000);
  check("an expired invite is expired, not unknown", lookupInvite(file, plain, later).problem === "expired");

  const used: InvitesFile = {
    version: 1,
    invites: [{ ...record, redeemed_at: NOW.toISOString(), redeemed_by: "usr_x" }],
  };
  check("a redeemed invite is redeemed", lookupInvite(used, plain, NOW).problem === "redeemed");
  check(
    "and stays redeemed even before it expires, so it is genuinely single use",
    lookupInvite(used, plain, NOW).problem !== null,
  );
}

// --- expiry is a real bound ---------------------------------------------------
{
  const { plain, record } = newInvite({ createdBy: "cli", profiles: [], days: 1, now: NOW });
  const file: InvitesFile = { version: 1, invites: [record] };
  const justBefore = new Date(NOW.getTime() + 23 * 60 * 60 * 1000);
  const justAfter = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
  check("still usable inside the window", lookupInvite(file, plain, justBefore).problem === null);
  check("and not outside it", lookupInvite(file, plain, justAfter).problem === "expired");
}

// --- the consent --------------------------------------------------------------
//
// The half that matters. Every one of these is a way somebody's mail could be
// read without them having agreed to it.
{
  check("no consent record means no", mayReadMailbox(undefined) === false);
  check(
    "a granted consent means yes",
    mayReadMailbox({
      granted_at: NOW.toISOString(),
      version: CONSENT_VERSION,
      wording_sha: consentDigest(),
    }) === true,
  );
  check(
    "a withdrawn consent means no, whatever the dates say",
    mayReadMailbox({
      granted_at: NOW.toISOString(),
      version: CONSENT_VERSION,
      wording_sha: consentDigest(),
      withdrawn_at: new Date(NOW.getTime() - 1000).toISOString(),
    }) === false,
    "the safe reading of an ambiguous record is the one that reads less mail",
  );
  check("a malformed record coerces to nothing", coerceConsent({ granted_at: 5 }) === undefined);
  check("and nothing means no", mayReadMailbox(coerceConsent("yes please")) === false);
  check(
    "a record with no wording digest is not a consent",
    coerceConsent({ granted_at: NOW.toISOString() }) === undefined,
    "without it, what they agreed to is unanswerable",
  );
}

// --- the wording is versioned and pinned --------------------------------------
{
  check("the digest is stable across calls", consentDigest() === consentDigest());
  check("and changes when the text does", consentDigest("other") !== consentDigest());
  check(
    "the version is set, so a stored digest can be matched to a wording later",
    /^\d{4}-\d{2}-\d{2}\.\d+$/.test(CONSENT_VERSION),
    CONSENT_VERSION,
  );

  // The wording is a promise made to somebody about their own mail. These are
  // the four things it must actually say, asserted so a future edit that
  // smooths them away fails here rather than in front of a friend.
  for (const [what, pattern] of [
    ["that a person can view their dashboard", /read-only/i],
    ["where the data physically is", /Raspberry Pi/i],
    ["that nothing is changed on their behalf", /never changes anything/i],
    ["how to get rid of it", /DELETING IT/],
    ["that it can be withdrawn", /WITHDRAW/i],
  ] as Array<[string, RegExp]>) {
    check(`the wording says ${what}`, pattern.test(CONSENT_TEXT), CONSENT_TEXT.slice(0, 40));
  }
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
