// Who an account is, now that the address is the credential.
//
// Three separate rules meet here and each one fails silently on its own:
//
//   - **Which addresses authenticate.** Only the primary. An account also
//     carries addresses it *reads* -- a notify address, tracked mailboxes -- and
//     two people watching one shared inbox is an ordinary thing to want. If a
//     read address could authenticate, that shared inbox would be a way into
//     both accounts, and nothing anywhere would report it.
//   - **What the lockout counts against.** The account, not the string typed at
//     it. An account reachable by two names with two failure budgets is an
//     account with twice the guesses before it locks, and the only symptom is a
//     lockout that takes longer to bite than the constant says.
//   - **What a new account is called on disk.** The handle is a directory name
//     holding somebody's USER.md and their append-only submission ledger, so
//     handing a stranger a name that is already in use is the cross-profile leak
//     the ownership rules exist to prevent.

import {
  emailOwner,
  findUserByLogin,
  loginSubject,
  normaliseLogin,
  type StoredUser,
  type UsersFile,
} from "../src/auth.js";
import { handleFromEmail } from "../src/self-serve.js";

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

function user(over: Partial<StoredUser> & { id: string; username: string }): StoredUser {
  return {
    display_name: over.username,
    profiles: [over.username],
    admin: false,
    password: "x",
    must_change_password: false,
    tokens: [],
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  } as StoredUser;
}

const dan = user({
  id: "usr_dan",
  username: "danny",
  email: "Sam.Example@example.com",
  notify: { signals: true, email: "notify-dan@example.com" },
  mail_addresses: [{ address: "shared@example.com", track: true, added_at: "2026-01-01T00:00:00Z" }],
});
// The account with no address at all. It is the reason username sign-in stays.
const legacy = user({ id: "usr_walk", username: "walkfriend" });
const other = user({ id: "usr_alx", username: "alex", email: "alex@example.com" });

const file: UsersFile = { version: 1, users: [dan, legacy, other] };

console.log("who an account is");

// --- resolution ---------------------------------------------------------------

check("by their address", findUserByLogin(file, "sam.example@example.com")?.id === "usr_dan");
check(
  "case and whitespace do not matter",
  findUserByLogin(file, "  SAM.EXAMPLE@EXAMPLE.COM ")?.id === "usr_dan",
);
check("by their handle, still", findUserByLogin(file, "danny")?.id === "usr_dan");
check(
  "an account with no address at all can still sign in by name",
  findUserByLogin(file, "walkfriend")?.id === "usr_walk",
);
check("an unknown string resolves to nobody", findUserByLogin(file, "nobody@example.com") === null);
check("and so does an empty one", findUserByLogin(file, "   ") === null);

// The rule this file exists for.
check(
  "a notify address does NOT authenticate",
  findUserByLogin(file, "notify-dan@example.com") === null,
);
check(
  "and neither does a tracked mailbox they merely read",
  findUserByLogin(file, "shared@example.com") === null,
);

// Ambiguity resolves to nobody rather than to whoever is earlier in the file.
{
  const twin = user({ id: "usr_twin", username: "twin", email: "Sam.Example@example.com" });
  const clashed: UsersFile = { version: 1, users: [dan, twin] };
  check(
    "two accounts on one address sign in to neither",
    findUserByLogin(clashed, "sam.example@example.com") === null,
  );
}

// --- uniqueness ---------------------------------------------------------------

check("an address in use is reported", emailOwner(file, "alex@example.com")?.id === "usr_alx");
check("case-insensitively", emailOwner(file, "ALEX@example.com")?.id === "usr_alx");
check("a free address is not", emailOwner(file, "new@example.com") === null);
check(
  "and an account does not collide with itself",
  emailOwner(file, "alex@example.com", "usr_alx") === null,
);

// --- the lockout bucket --------------------------------------------------------

check(
  "the same account reached two ways counts against ONE budget",
  loginSubject(findUserByLogin(file, "sam.example@example.com"), "sam.example@example.com") ===
    loginSubject(findUserByLogin(file, "danny"), "danny"),
);
check(
  "two different accounts do not share one",
  loginSubject(dan, "danny") !== loginSubject(other, "alex"),
);
check(
  "an unknown login is keyed on what was typed",
  loginSubject(null, "Nobody@example.com") === "typed:nobody@example.com",
);
check(
  "and can never collide with a real account's key",
  !loginSubject(null, "x").startsWith("acct:") && loginSubject(dan, "x").startsWith("acct:"),
);

// --- the handle ----------------------------------------------------------------

const free = (): boolean => false;
check("comes from the local part, not the whole address", handleFromEmail("Sam@gmail.com", free) === "sam");
check(
  "so it does not carry somebody's mail provider into a folder name",
  handleFromEmail("sam@gmail.com", free) === "sam",
);
check("dots and plus tags are flattened", handleFromEmail("sam.p+jobs@x.com", free) === "sam-p-jobs");

// The collision case, which is ordinary rather than exotic.
{
  const takenNames = new Set(["sam", "sam-2"]);
  check(
    "a taken handle counts up until one is free",
    handleFromEmail("sam@other.com", (c) => takenNames.has(c)) === "sam-3",
  );
}
check(
  "an address with no usable characters is refused rather than guessed at",
  handleFromEmail("!!!@example.com", free) === null,
);
check(
  "and giving up is null rather than an unbounded loop",
  handleFromEmail("sam@x.com", () => true) === null,
);

// --- normalisation is the one used everywhere ----------------------------------

check("normalise trims and lowercases", normaliseLogin("  A@B.com ") === "a@b.com");

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
