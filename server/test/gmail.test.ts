// Reading somebody's mail, and the two things that must stand between the code
// and their inbox.
//
//   1. **Consent, checked where the read happens.** Not by the caller — there
//      will be more than one caller and a caller that forgets is a caller that
//      reads somebody's mail without permission. A stored refresh token is
//      evidence that Google was asked, not that this system was permitted.
//
//   2. **No function returns a token.** `status()` reports presence and the
//      address, the same contract `apply-accounts.json` has for logins and the
//      settings page has for the API key.
//
// The Gmail request shapes themselves are unprobed — see the header of
// `gmail.ts` — so nothing here asserts what Google returns. What it asserts is
// everything that happens before Google is reached, which is the half that
// decides whether it should be reached at all.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

const root = await mkdtemp(join(tmpdir(), "seeker-gmail-"));
await mkdir(join(root, "config"), { recursive: true });
await mkdir(join(root, "profiles"), { recursive: true });
process.env.SEEKER_ROOT = root;

const { authorizeUrl, gmailConfig, readMessageIds, saveConnection, status, SCOPE } = await import(
  "../src/gmail.js"
);
const { CONSENT_VERSION, consentDigest } = await import("../src/invites.js");
type StoredUser = Parameters<typeof readMessageIds>[0];

const base: StoredUser = {
  id: "usr_test",
  username: "alex",
  display_name: "Alex",
  profiles: ["alex"],
  admin: false,
  password: { algo: "scrypt", salt: "s", hash: "h", n: 1, r: 1, p: 1, keylen: 1 },
  must_change_password: false,
  password_changed_at: "2026-01-01T00:00:00.000Z",
  tokens: [],
  created_at: "2026-01-01T00:00:00.000Z",
} as StoredUser;

const granted = {
  mailbox_read: {
    granted_at: "2026-08-20T00:00:00.000Z",
    version: CONSENT_VERSION,
    wording_sha: consentDigest(),
  },
};

console.log("\nWhat stands between the code and somebody's inbox\n");

// --- configuration is all-or-nothing ------------------------------------------
{
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
  check("with nothing set, there is no OAuth client", gmailConfig() === null);

  process.env.GOOGLE_OAUTH_CLIENT_ID = "id";
  check("a client id alone is not a client", gmailConfig() === null);
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret";
  check("nor id and secret without a redirect", gmailConfig() === null);
  process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://seeker.example.com/api/gmail/callback";
  check("all three together is", gmailConfig() !== null);
}

// --- the scope ----------------------------------------------------------------
{
  const url = authorizeUrl(gmailConfig()!, "state-123");
  check("the authorize url carries the state", url.includes("state-123"), url);
  check("and asks for offline access, or no refresh token is issued", url.includes("access_type=offline"));
  check(
    "and forces the consent screen, or a reconnect returns nothing to store",
    url.includes("prompt=consent"),
  );
  check("the scope is gmail readonly", SCOPE.endsWith("gmail.readonly"), SCOPE);
  // The absence that matters. A send or modify scope here would be a different
  // product, granted by somebody who read the word "read".
  check(
    "and there is no send, modify or delete scope anywhere in the request",
    !/gmail\.send|gmail\.modify|gmail\.compose|mail\.google\.com/.test(url),
    url,
  );
}

// --- consent, which is the whole point ----------------------------------------
{
  // Connected, configured, and no consent. Everything Google needs is in place
  // and the mailbox is still not read.
  await saveConnection({
    user_id: "usr_test",
    address: "alex@example.com",
    refresh_token: "a-refresh-token",
    connected_at: "2026-08-20T00:00:00.000Z",
  });

  const noConsent = await readMessageIds({ ...base }, "anything");
  check(
    "a connected account with no consent record is not read",
    noConsent.refusal === "no_consent",
    JSON.stringify(noConsent),
  );
  check(
    "and returns null ids rather than an empty list",
    noConsent.ids === null,
    "empty means read-and-nothing-matched, which is a different answer",
  );

  const withdrawn = await readMessageIds(
    {
      ...base,
      consent: {
        mailbox_read: { ...granted.mailbox_read, withdrawn_at: "2026-08-21T00:00:00.000Z" },
      },
    },
    "anything",
  );
  check(
    "a withdrawn consent is not read either",
    withdrawn.refusal === "no_consent",
    JSON.stringify(withdrawn),
  );

  // With consent it gets past the permission check and stops at the next gate
  // instead. Deliberately an account with no connection, so the proof costs no
  // network call: a test that reached Google's token endpoint would make every
  // CI run an unauthenticated request to somebody else's service, and would fail
  // whenever that service was slow.
  const consented = await readMessageIds(
    { ...base, id: "usr_unconnected", consent: granted },
    "anything",
  );
  check(
    "with consent it proceeds past the permission check",
    consented.refusal === "not_connected",
    JSON.stringify(consented),
  );
}

// --- what may be reported -----------------------------------------------------
{
  const view = await status("usr_test");
  check("status says a connection exists", view.connected === true);
  check("and names the address", view.address === "alex@example.com", String(view.address));
  check(
    "and does not contain the refresh token anywhere in it",
    !JSON.stringify(view).includes("a-refresh-token"),
    JSON.stringify(view),
  );
  const absent = await status("usr_nobody");
  check("an account with no connection reports none", absent.connected === false);
  check("and no address", absent.address === null);
}

// --- an unreadable token file is not an empty one -----------------------------
{
  await writeFile(join(root, "config", "gmail-tokens.json"), "{ not json", "utf8");
  const view = await status("usr_test");
  check(
    "a malformed token file reports no connection rather than throwing",
    view.connected === false,
    JSON.stringify(view),
  );
  const read = await readMessageIds({ ...base, consent: granted }, "anything");
  check(
    "and a read over it fails rather than reporting an empty mailbox",
    read.refusal === "failed" && read.ids === null,
    JSON.stringify(read),
  );
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
// `exitCode` rather than `exit()`. A pending handle from a fetch that was
// started and abandoned trips a libuv assertion on Windows when the process is
// torn down on top of it, and an assertion printed after a clean run reads as a
// crash.
process.exitCode = failed === 0 ? 0 : 1;
