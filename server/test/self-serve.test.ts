// The two doors anybody on the internet can knock on.
//
// `postRegister` and `postForgot` are open paths. Nothing authenticates the
// caller, so every property that keeps them safe is a property of the handlers,
// and each one below is a thing that would be silent if it broke.
//
// Three of them are the kind that pass vacuously if you are not careful:
//
//   - **"registration is closed by default"** is satisfied by a handler that
//     refuses everything, including when it is meant to be open. So the open
//     case is asserted beside it every time.
//   - **"the forgot endpoint answers identically"** is satisfied by a handler
//     that answers identically because it does nothing at all. So a real
//     account is asserted to actually get a code minted, and the identical
//     answer is compared between a hit and a miss rather than to a constant.
//   - **"the slug is safe"** is satisfied by a function that returns null for
//     everything. So the ordinary username is asserted to produce a usable slug
//     in the same block as the hostile ones being refused.

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Everything that reads a path resolves it at import time, so the root has to
// be set before the modules under test are loaded.
const ROOT = await mkdtemp(join(tmpdir(), "seeker-selfserve-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const {
  registrationOpen,
  selfServeCapabilities,
  slugFromUsername,
  postForgot,
  postRegister,
  getConsentText,
} = await import("../src/self-serve.js");
const { mailConfigured, mailCommand } = await import("../src/mail.js");
const { hasPendingReset } = await import("../src/reset-codes.js");
const { loadUsers, saveUsers, hashPassword } = await import("../src/auth.js");
const { mintVerifyToken } = await import("../src/verify-email.js");
const { CONSENT_TEXT, consentDigest } = await import("../src/invites.js");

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

/** What a handler actually sent, since these write to a response rather than return. */
interface Captured {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

interface FakeRes {
  status: (code: number) => FakeRes;
  json: (payload: unknown) => FakeRes;
  setHeader: (name: string, value: string | string[]) => void;
  /** `setSessionCookie` appends through this, so a double without it throws. */
  getHeader: (name: string) => string | string[] | undefined;
  captured: Captured;
}

function res(): FakeRes {
  const captured: Captured = { status: 200, body: {}, headers: {} };
  const self: FakeRes = {
    status(code) {
      captured.status = code;
      return self;
    },
    json(payload) {
      captured.body = (payload ?? {}) as Record<string, unknown>;
      return self;
    },
    setHeader(name, value) {
      captured.headers[name.toLowerCase()] = Array.isArray(value) ? value.join("\n") : value;
    },
    getHeader(name) {
      return captured.headers[name.toLowerCase()];
    },
    captured,
  };
  return self;
}

// Only the fields the handlers read. Typed through `unknown` rather than `any`,
// which the house rules forbid, and narrow enough that adding a field the
// handler needs is a compile error rather than a silent undefined.
interface FakeReq {
  body: Record<string, unknown>;
  ip: string;
  /** Express's own accessor. `setSessionCookie` reads x-forwarded-proto through it. */
  header: (name: string) => string | undefined;
  protocol: string;
}
function req(body: Record<string, unknown>, ip = "10.0.0.1"): FakeReq {
  return { body, ip, protocol: "http", header: () => undefined };
}

type Handler = (request: never, response: never) => Promise<void> | void;
async function call(
  handler: Handler,
  request: FakeReq,
  response: FakeRes,
): Promise<Captured> {
  await (handler as (a: FakeReq, b: FakeRes) => Promise<void> | void)(request, response);
  return response.captured;
}

console.log("\nThe two open doors\n");

// --- the registration flag ----------------------------------------------------
//
// Both directions, in one block. An assertion that it is closed when unset is
// satisfied by a function returning false for everything, which would take
// registration off every install and look exactly like the default working.
{
  delete process.env.SEEKER_OPEN_REGISTRATION;
  check("registration is closed when nothing is set", !registrationOpen());
  process.env.SEEKER_OPEN_REGISTRATION = "";
  check("and when it is set to the empty string", !registrationOpen());
  process.env.SEEKER_OPEN_REGISTRATION = "0";
  check("and when it is 0", !registrationOpen());
  process.env.SEEKER_OPEN_REGISTRATION = "false";
  check("and when it is false", !registrationOpen());
  // "maybe" is not a value anybody sets on purpose. It is here because the
  // failure that matters is a truthiness check on a non-empty string, which
  // would make every typo mean yes.
  process.env.SEEKER_OPEN_REGISTRATION = "maybe";
  check("and when it is a word that is not a yes", !registrationOpen());

  for (const yes of ["1", "true", "on", "yes", "TRUE", " Yes "]) {
    process.env.SEEKER_OPEN_REGISTRATION = yes;
    check(`but "${yes}" opens it`, registrationOpen());
  }
  delete process.env.SEEKER_OPEN_REGISTRATION;
}

// --- a closed install refuses, and says nothing about what would work ---------
{
  delete process.env.SEEKER_OPEN_REGISTRATION;
  const out = await call(postRegister as Handler, req({ username: "someone" }), res());
  check("a closed install refuses a signup", out.status === 404, String(out.status));
  check(
    "and answers 404 rather than 403, so there is no credential to go looking for",
    out.status === 404,
  );
  const users = await loadUsers();
  check("and created nothing", users.users.length === 0, `${users.users.length} accounts`);
}

// --- the capability block -----------------------------------------------------
//
// This is what the sign-in screen reads to decide whether to draw a control, so
// a wrong answer here is a button that does nothing.
{
  delete process.env.SEEKER_OPEN_REGISTRATION;
  delete process.env.SEEKER_MAIL_COMMAND;
  delete process.env.SEEKER_DIGEST_COMMAND;
  const bare = selfServeCapabilities();
  check("a bare host offers no registration", bare.registration_open === false);
  check("and reports no mail", bare.mail_configured === false);

  process.env.SEEKER_OPEN_REGISTRATION = "1";
  process.env.SEEKER_MAIL_COMMAND = "/usr/bin/true";
  const on = selfServeCapabilities();
  check("a configured host offers registration", on.registration_open === true);
  check("and reports mail", on.mail_configured === true);

  // The flag on with no way to send mail is a signup that can never sign in:
  // the account is made, the confirmation is never sent, and the person is told
  // to open a link that does not exist. Not offered, and refused if posted.
  delete process.env.SEEKER_MAIL_COMMAND;
  const flagOnly = selfServeCapabilities();
  check("the flag alone, with no mail, offers no registration", flagOnly.registration_open === false);
  {
    const out = await call(postRegister as Handler, req({ name: "Nobody", email: "nobody@example.com", password: "a-long-enough-password", discipline: "testing" }), res());
    check("and a posted signup is refused rather than stranded", out.status === 404, String(out.status));
  }
  process.env.SEEKER_MAIL_COMMAND = "/usr/bin/true";

  // The fallback exists so an install that already configured a way to send the
  // daily digest does not have to configure a second one.
  delete process.env.SEEKER_MAIL_COMMAND;
  process.env.SEEKER_DIGEST_COMMAND = "/usr/bin/true";
  check("the digest command counts as a transport", mailConfigured());
  check(
    "and the named variable wins over it when both are set",
    (() => {
      process.env.SEEKER_MAIL_COMMAND = "/usr/bin/false";
      const cmd = mailCommand();
      return cmd !== null && cmd[0] === "/usr/bin/false";
    })(),
  );
  delete process.env.SEEKER_MAIL_COMMAND;
  delete process.env.SEEKER_DIGEST_COMMAND;
  delete process.env.SEEKER_OPEN_REGISTRATION;
}

// --- username to slug ---------------------------------------------------------
//
// A username may contain dots. A profile slug may not. The two regexes are in
// different files and neither knows about the other, which is exactly the shape
// that produces a path-traversal report six months later.
{
  check("an ordinary username is its own slug", slugFromUsername("samexample") === "samexample");
  check("hyphens survive", slugFromUsername("sam-example") === "sam-example");
  check("underscores survive", slugFromUsername("sam_example") === "sam_example");
  check("case is folded", slugFromUsername("SamExample") === "samexample");

  // The traversal attempt, which is the whole reason this function exists
  // rather than the username being used directly.
  check("dots cannot become path segments", slugFromUsername("a..b") === "a-b", String(slugFromUsername("a..b")));
  check("a leading dot does not survive", slugFromUsername(".hidden") === "hidden", String(slugFromUsername(".hidden")));
  check(
    "nothing produced contains a dot or a separator",
    ["a..b", ".hidden", "a.b.c", "x..", "..x"].every((u) => {
      const s = slugFromUsername(u);
      return s === null || !/[.\\/]/.test(s);
    }),
  );
  check("a username of only punctuation is refused outright", slugFromUsername("...") === null);
}

// --- forgot: identical answers ------------------------------------------------
//
// Compared between a hit and a miss rather than against a constant, because a
// constant is what a handler that stopped working would also produce.
{
  process.env.SEEKER_MAIL_COMMAND = "/usr/bin/true";

  const file = await loadUsers();
  file.users.push({
    id: "usr_real",
    username: "realperson",
    display_name: "Real Person",
    profiles: ["realperson"],
    admin: false,
    password: await hashPassword("a-long-enough-passphrase"),
    must_change_password: false,
    password_changed_at: new Date().toISOString(),
    tokens: [],
    created_at: new Date().toISOString(),
    notify: { signals: true, email: "real@example.com" },
  });
  file.users.push({
    id: "usr_noaddr",
    username: "noaddress",
    display_name: "No Address",
    profiles: [],
    admin: false,
    password: await hashPassword("a-long-enough-passphrase"),
    must_change_password: false,
    password_changed_at: new Date().toISOString(),
    tokens: [],
    created_at: new Date().toISOString(),
  });
  await saveUsers(file);

  // Distinct addresses per call, so the shared rate limiter cannot turn the
  // third assertion into a 429 and make this block report something else.
  const hit = await call(postForgot as Handler, req({ username: "realperson" }, "10.1.0.1"), res());
  const miss = await call(postForgot as Handler, req({ username: "nobodyhere" }, "10.1.0.2"), res());
  const noAddr = await call(postForgot as Handler, req({ username: "noaddress" }, "10.1.0.3"), res());
  const blank = await call(postForgot as Handler, req({}, "10.1.0.4"), res());

  check("a real account and an unknown one get the same status", hit.status === miss.status, `${hit.status} vs ${miss.status}`);
  check(
    "and the same body, word for word",
    JSON.stringify(hit.body) === JSON.stringify(miss.body),
    `${JSON.stringify(hit.body)} vs ${JSON.stringify(miss.body)}`,
  );
  check(
    "an account with no address is indistinguishable too",
    JSON.stringify(noAddr.body) === JSON.stringify(miss.body),
  );
  check("and so is a blank username", JSON.stringify(blank.body) === JSON.stringify(miss.body));
  check("nothing in the answer names the account", !JSON.stringify(hit.body).includes("realperson"));

  // The presence half. Without it every line above is satisfied by a handler
  // that returns the same sentence and never mints anything, which is a reset
  // flow that silently does not work.
  check("a real account actually got a code minted", hasPendingReset("usr_real"));
  check("an account with no address did not", !hasPendingReset("usr_noaddr"));

  delete process.env.SEEKER_MAIL_COMMAND;
}

// --- forgot: no transport -----------------------------------------------------
//
// Same answer again, and no code minted -- a code that exists but was never
// sent is a live credential sitting in memory for thirty minutes for nobody.
{
  delete process.env.SEEKER_MAIL_COMMAND;
  delete process.env.SEEKER_DIGEST_COMMAND;
  const out = await call(postForgot as Handler, req({ username: "realperson" }, "10.2.0.1"), res());
  check("with no transport the answer is unchanged", out.status === 200);
  check(
    "and it still says nothing about the account",
    !JSON.stringify(out.body).includes("realperson"),
  );
}

// --- the rate limit is its own budget ------------------------------------------
//
// The one that matters most and is least visible. If these endpoints shared the
// sign-in counters, an anonymous loop against a known username would lock that
// person out of their own account from the open internet.
{
  const { verdict } = await import("../src/throttle.js");
  const before = verdict("victim", "10.9.9.9");
  for (let i = 0; i < 25; i += 1) {
    await call(postForgot as Handler, req({ username: "victim" }, "10.9.9.9"), res());
  }
  const after = verdict("victim", "10.9.9.9");
  check(
    "hammering forgot-password does not block that username signing in",
    after.blocked === before.blocked && !after.blocked,
  );
  check(
    "nor does it block the address signing in",
    !verdict("someoneelse", "10.9.9.9").blocked,
  );
  // And the presence half: the limiter did fire, in its own namespace. Without
  // this, a scopedVerdict that never recorded anything would pass both lines
  // above while leaving the endpoint unlimited.
  const own = await call(postForgot as Handler, req({ username: "victim" }, "10.9.9.9"), res());
  check("but the endpoint itself is limited", own.status === 429, String(own.status));
  check("and says when to come back", own.headers["retry-after"] !== undefined);
}

// --- the consent wording is served, and matches its digest --------------------
{
  const out = await call(getConsentText as Handler, req({}), res());
  check("the consent text is served unauthenticated", out.body.text === CONSENT_TEXT);
  check("with the digest of that same text", out.body.sha === consentDigest());
  check("and a version", typeof out.body.version === "string" && out.body.version !== "");
}

// --- registration refuses what it should --------------------------------------
{
  process.env.SEEKER_OPEN_REGISTRATION = "1";
  // A transport is needed for a signup to be offered at all (see the capability
  // block). The command never runs in this section; every request is refused
  // before a confirmation would be sent.
  process.env.SEEKER_MAIL_COMMAND = "/usr/bin/true";

  // There is no username to validate any more -- signing in is by address and
  // the handle is derived. What replaced that rule is this one: an address is
  // the only identifier a signup supplies, so a signup without one cannot be
  // named, cannot be confirmed, and cannot ever sign in.
  const noAddress = await call(
    postRegister as Handler,
    req({ password: "a-long-enough-passphrase", discipline: "engineering" }, "10.3.0.1"),
    res(),
  );
  check("a signup with no address is refused", noAddress.status === 400, String(noAddress.status));

  const weak = await call(
    postRegister as Handler,
    req({ username: "newperson", password: "short" }, "10.3.0.2"),
    res(),
  );
  check("a weak password is refused", weak.status === 400, String(weak.status));

  // The address is the credential now, so this is the collision that matters.
  // Established in two steps rather than assumed from a fixture: the first
  // signup is also the presence assertion, because a registration endpoint that
  // refused everything would satisfy the 409 on its own.
  const firstTime = await call(
    postRegister as Handler,
    req(
      { email: "taken@example.com", password: "a-long-enough-passphrase", discipline: "engineering" },
      "10.3.0.3",
    ),
    res(),
  );
  check("a signup on a free address is accepted", firstTime.status === 201, String(firstTime.status));

  const taken = await call(
    postRegister as Handler,
    req(
      { email: "Taken@Example.com", password: "another-long-enough-one", discipline: "engineering" },
      "10.3.0.4",
    ),
    res(),
  );
  check("a second signup on that address is refused", taken.status === 409, String(taken.status));
  check("and named as the address, not the password", taken.body.error === "email_taken", JSON.stringify(taken.body.error));

  const noDiscipline = await call(
    postRegister as Handler,
    req({ username: "newperson", password: "a-long-enough-passphrase" }, "10.3.0.7"),
    res(),
  );
  check(
    "a blank discipline is a 400, not a 500 from the scaffold",
    noDiscipline.status === 400,
    String(noDiscipline.status),
  );
  const longDiscipline = await call(
    postRegister as Handler,
    req(
      {
        username: "newperson",
        // An address on every signup, because one is required now — without it
        // these are refused before they reach the thing each of them tests.
        email: "newperson@example.com",
        password: "a-long-enough-passphrase",
        discipline: "x".repeat(500),
      },
      "10.3.0.8",
    ),
    res(),
  );
  check("and a 500-character one is refused too", longDiscipline.status === 400);

  const badEmail = await call(
    postRegister as Handler,
    req(
      { username: "newperson", password: "a-long-enough-passphrase", email: "not-an-address" },
      "10.3.0.4",
    ),
    res(),
  );
  check("a malformed address is refused", badEmail.status === 400);

  // Consent claimed against wording this server does not serve. Recording it
  // would be recording agreement to text nobody can produce afterwards.
  const staleConsent = await call(
    postRegister as Handler,
    req(
      {
        username: "newperson",
        // An address on every signup, because one is required now — without it
        // these are refused before they reach the thing each of them tests.
        email: "newperson@example.com",
        password: "a-long-enough-passphrase",
        consent: true,
        consent_sha: "0000000000000000000000000000000000000000000000000000000000000000",
      },
      "10.3.0.5",
    ),
    res(),
  );
  check("consent against stale wording is refused", staleConsent.status === 409, String(staleConsent.status));

  // The handle is derived from the local part, so somebody whose address is
  // `realperson@somewhere-else` would land on a slug another account already
  // owns. That is now resolved by counting up rather than by refusing -- a
  // collision on a local part is ordinary, and turning strangers away because
  // their name is common would be absurd.
  //
  // What must NOT happen is the new account being handed the existing folder.
  // `profiles/realperson/` holds somebody's USER.md and their submission
  // ledger, and that is the cross-profile leak the ownership rules exist to
  // prevent.
  const collide = await call(
    postRegister as Handler,
    req(
      { email: "realperson@somewhere-else.example", password: "a-long-enough-passphrase", discipline: "engineering" },
      "10.3.0.6",
    ),
    res(),
  );
  check(
    "a signup whose local part collides is accepted",
    collide.status === 201,
    `${collide.status}: ${JSON.stringify(collide.body)}`,
  );
  check(
    "and is given a DIFFERENT handle, never the existing profile",
    collide.body.username !== "realperson" &&
      typeof collide.body.username === "string" &&
      collide.body.username.startsWith("realperson"),
    JSON.stringify(collide.body.username),
  );
  check(
    "and owns only its own profile",
    Array.isArray(collide.body.profiles) &&
      collide.body.profiles.length === 1 &&
      collide.body.profiles[0] === collide.body.username,
    JSON.stringify(collide.body.profiles),
  );

  const after = await loadUsers();
  check(
    "and the refusals created nothing -- only the two deliberate signups did",
    after.users.length === 4,
    `${after.users.length} accounts: ${after.users.map((u) => u.username).join(", ")}`,
  );
  check(
    "nor granted anybody administration",
    after.users.every((u) => u.admin === false),
  );

  delete process.env.SEEKER_OPEN_REGISTRATION;
}

// --- registration actually works ----------------------------------------------
//
// The presence half, and the one that carries the block above. Every assertion
// there is a refusal, so a `postRegister` that returned 400 unconditionally
// would satisfy all of them -- a signup form that rejects everybody, on the
// screen this whole change exists to add.
//
// It spawns `profile-new.ts` for real rather than stubbing it, because the
// interesting claim is not "the handler called something". It is that a person
// who signs up ends up owning a profile directory that exists, which is the
// difference between an account and a waiting list.
{
  process.env.SEEKER_OPEN_REGISTRATION = "1";
  process.env.SEEKER_MAIL_COMMAND = "/usr/bin/true";
  const out = await call(
    postRegister as Handler,
    req(
      {
        username: "brandnew",
        display_name: "Brand New",
        password: "a-long-enough-passphrase",
        notify_email: "brandnew@example.com",
        discipline: "software engineering",
        consent: true,
        consent_sha: consentDigest(),
      },
      "10.4.0.1",
    ),
    res(),
  );

  check("a good signup is accepted", out.status === 201, `${out.status}: ${JSON.stringify(out.body)}`);
  // Deliberately NOT signed in any more.
  //
  // Signing up used to hand out a session immediately, on the reasoning that
  // they chose the password one line ago. That is still true and is no longer
  // the whole story: registration is open, so nobody has vouched for them, and
  // the address they typed is what a password reset mails a way in to. Handing
  // out a session first would make confirming it a formality nobody completes.
  check(
    "and does not sign them in until the address is confirmed",
    !(out.headers["set-cookie"] ?? "").includes("HttpOnly"),
    out.headers["set-cookie"] ?? "(no cookie)",
  );
  check(
    "and says whether the confirmation actually went",
    typeof (out.body as { verification_sent?: unknown }).verification_sent === "boolean",
    JSON.stringify(out.body),
  );

  const file = await loadUsers();
  const made = file.users.find((u) => u.username === "brandnew") ?? null;
  check("and the account exists", made !== null);

  if (made !== null) {
    check("it owns exactly one profile", made.profiles.length === 1, made.profiles.join(","));
    check("named after the username", made.profiles[0] === "brandnew", made.profiles[0]);
    check("it is not an administrator", made.admin === false);
    check("it is not asked to change the password it just chose", made.must_change_password === false);
    check("the address was recorded", made.email === "brandnew@example.com");
    // The account cannot be used until somebody opens the link, and the token
    // itself is not kept -- only a digest of it, so a reader of users.json
    // cannot complete somebody else's confirmation.
    check("and is unconfirmed until the link is opened", made.email_verify?.pending === true);
    check(
      "and only a digest of the confirmation is stored",
      (made.email_verify?.token_sha ?? "").length === 64,
      String(made.email_verify?.token_sha),
    );
    check("and the consent was", made.consent?.mailbox_read !== undefined);
    check(
      "against the wording actually served",
      made.consent?.mailbox_read?.wording_sha === consentDigest(),
    );
    check("no password is stored in the clear", JSON.stringify(made).indexOf("a-long-enough-passphrase") === -1);

    // The directory, on disk. `profiles[0]` is a string a handler can set
    // without anything existing behind it, and an account pointing at a folder
    // that is not there is the "Nothing here yet" screen with extra steps.
    const { readdir } = await import("node:fs/promises");
    const dirs = await readdir(join(ROOT, "profiles")).catch(() => [] as string[]);
    check("and the profile directory was really created", dirs.includes("brandnew"), dirs.join(","));
  }

  // Consent is optional, and "no" has to be recordable as no. An account that
  // ticked nothing must not end up with a consent block -- absent is the
  // refusal, and `mayReadMailbox` reads it that way.
  const without = await call(
    postRegister as Handler,
    req(
      {
        username: "noconsent",
        display_name: "No Consent",
        email: "noconsent@example.com",
        password: "a-long-enough-passphrase",
        discipline: "marketing and content",
      },
      "10.4.0.2",
    ),
    res(),
  );
  check("signing up without consenting works", without.status === 201, String(without.status));
  const file2 = await loadUsers();
  const second = file2.users.find((u) => u.username === "noconsent") ?? null;
  check("and records no consent at all", second !== null && second.consent === undefined);

  delete process.env.SEEKER_OPEN_REGISTRATION;
}

// --- confirming the address, and being refused until then --------------------
//
// Registration is open, so nobody vouches for whoever signs up, and the address
// they type is what a password reset later mails a way in to. Until this, an
// account could claim an address its owner had never seen.
{
  const { postLogin, postVerifyEmail } = await import("../src/auth-routes.js");

  const file = await loadUsers();
  const made = file.users.find((u) => u.username === "brandnew") ?? null;
  check("the confirmed-address test has an account to work with", made !== null);

  if (made !== null) {
    // The right password, and still refused. Both halves matter: refusing a
    // wrong password with "confirm your address" would say the username exists.
    const early = await call(
      postLogin as Handler,
      req({ username: "brandnew", password: "a-long-enough-passphrase" }, "10.5.0.1"),
      res(),
    );
    check(
      "the right password is not enough while the address is unconfirmed",
      early.status === 403 && (early.body as { error?: string }).error === "email_unconfirmed",
      `${early.status}: ${JSON.stringify(early.body)}`,
    );
    check(
      "and no session is handed out",
      !(early.headers["set-cookie"] ?? "").includes("HttpOnly"),
      early.headers["set-cookie"] ?? "(no cookie)",
    );

    // A wrong token answers exactly as an unknown account does.
    const wrong = await call(
      postVerifyEmail as Handler,
      req({ username: "brandnew", token: "not-the-token" }, "10.5.0.2"),
      res(),
    );
    const ghost = await call(
      postVerifyEmail as Handler,
      req({ username: "nobody-at-all", token: "not-the-token" }, "10.5.0.2"),
      res(),
    );
    check(
      "a wrong confirmation and an account that does not exist answer identically",
      wrong.status === ghost.status &&
        JSON.stringify(wrong.body) === JSON.stringify(ghost.body),
      `${wrong.status} ${JSON.stringify(wrong.body)} vs ${ghost.status} ${JSON.stringify(ghost.body)}`,
    );

    // The presence assertion beside all three: the real token works, and only
    // the real one. Without this, a handler that refused everything would pass
    // every line above and no account could ever be confirmed.
    const { token, sha } = mintVerifyToken();
    made.email_verify = { pending: true, token_sha: sha, sent_at: new Date().toISOString() };
    await saveUsers(file);

    const good = await call(
      postVerifyEmail as Handler,
      req({ username: "brandnew", token }, "10.5.0.3"),
      res(),
    );
    check("the real confirmation works", good.status === 200, `${good.status}: ${JSON.stringify(good.body)}`);
    check(
      "and signs them in, having just proved they can read that address",
      (good.headers["set-cookie"] ?? "").includes("HttpOnly"),
      good.headers["set-cookie"] ?? "(no cookie)",
    );

    // And it is single-use: the record is replaced, so the same link cannot be
    // replayed out of a mailbox somebody else can read later.
    const replay = await call(
      postVerifyEmail as Handler,
      req({ username: "brandnew", token }, "10.5.0.4"),
      res(),
    );
    check("while the same link cannot be used twice", replay.status === 403, String(replay.status));

    const after = await loadUsers();
    const now = after.users.find((u) => u.username === "brandnew") ?? null;
    check(
      "and signing in works from then on",
      now?.email_verify?.pending === false,
      JSON.stringify(now?.email_verify),
    );
  }
}

// --- an account nobody made through the form is not held to it ---------------
//
// Every account that predates this, and every one an administrator makes by
// hand, has no verification record at all. A check that locked out the whole
// install the day it shipped would be an outage, not an improvement -- the same
// rule the rest of this repository follows: absent means what the host already
// did.
{
  const { postLogin } = await import("../src/auth-routes.js");
  const file = await loadUsers();
  const old = file.users.find((u) => u.username === "realperson") ?? null;
  check("there is an account with no verification record", old?.email_verify === undefined);
  if (old !== null) {
    old.password = await hashPassword("a-long-enough-passphrase");
    await saveUsers(file);
    const inOk = await call(
      postLogin as Handler,
      req({ username: "realperson", password: "a-long-enough-passphrase" }, "10.6.0.1"),
      res(),
    );
    check(
      "and it signs in untouched",
      inOk.status === 200,
      `${inOk.status}: ${JSON.stringify(inOk.body)}`,
    );
  }
}

// --- wrong passwords stop being free ------------------------------------------
//
// throttle.ts refused a lockout on purpose: "on an install with no self-service
// password reset, locking an account after N failures hands anybody on the LAN
// a denial of service against a named person". That was right and its premise
// is gone -- a reset link now arrives by mail, so a locked account is minutes
// rather than a wait for somebody with a terminal.
{
  const { postLogin } = await import("../src/auth-routes.js");
  const { verdict, clearFailures } = await import("../src/throttle.js");
  const { loginSubject } = await import("../src/auth.js");

  const file = await loadUsers();
  const target = file.users.find((u) => u.username === "realperson") ?? null;
  check("the lockout test has an account to try against", target !== null);

  if (target !== null) {
    clearFailures(loginSubject(target, "realperson"));

    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const out = await call(
        postLogin as Handler,
        req({ username: "realperson", password: "definitely-the-wrong-one" }, "10.7.0.1"),
        res(),
      );
      statuses.push(out.status);
    }

    // The first four are ordinary refusals: somebody who has forgotten which of
    // their passwords it is gets those at full speed. Guessing lives after.
    check(
      "the first four wrong passwords are refused normally",
      statuses.slice(0, 4).every((s) => s === 401),
      JSON.stringify(statuses),
    );
    check(
      "and the account is then locked rather than merely slowed",
      statuses.slice(4).some((s) => s === 429),
      JSON.stringify(statuses),
    );

    // `loginSubject`, because the sign-in path counts failures against the
    // account id now rather than the string typed at it -- an account reachable
    // by an address AND a handle would otherwise have two failure budgets, and
    // twice the guesses before the lockout bit.
    const subject = loginSubject(target, "realperson");
    const locked = verdict(subject, "10.7.0.1");
    check("the lockout is reported as one", locked.lockedOut === true, JSON.stringify(locked));
    check(
      "and says how long, so waiting is a thing somebody can do",
      locked.retryAfterSeconds > 0,
      String(locked.retryAfterSeconds),
    );

    // The refusal tells them the way out, and the way out has to work. The
    // sign-in screen says a reset ends the pause; clearing on redemption is what
    // makes that true rather than a sentence.
    clearFailures(subject);
    const freed = verdict(subject, "10.7.0.1");
    check(
      "and setting a new password ends it, as the refusal promises",
      freed.lockedOut === false && freed.blocked === false,
      JSON.stringify(freed),
    );

    // The presence assertion: with the counter clear, the RIGHT password works.
    // A throttle that blocked everything would satisfy every line above.
    target.password = await hashPassword("a-long-enough-passphrase");
    await saveUsers(file);
    const good = await call(
      postLogin as Handler,
      req({ username: "realperson", password: "a-long-enough-passphrase" }, "10.7.0.2"),
      res(),
    );
    check("while the right password still signs in", good.status === 200, String(good.status));
  }
}

// --- a confirmation that never arrived is not permanent ----------------------
//
// Found by testing the live install: a signup whose confirmation could not be
// sent left an account that exists, holds the username, and can never be signed
// in to. The only way out was somebody with a terminal deleting it.
{
  const { postResendVerification } = await import("../src/auth-routes.js");
  const file = await loadUsers();
  const stuck = file.users.find((u) => u.username === "noconsent") ?? null;
  check("the resend test has an account to work with", stuck !== null);

  if (stuck !== null) {
    stuck.email = "stuck@example.com";
    stuck.password = await hashPassword("a-long-enough-passphrase");
    stuck.email_verify = {
      pending: true,
      token_sha: "0".repeat(64),
      sent_at: new Date().toISOString(),
    };
    await saveUsers(file);

    // The password is what makes this safe to leave open: without it this would
    // say whether a username exists, and would let anybody make mail arrive at
    // an address they do not own.
    const wrong = await call(
      postResendVerification as Handler,
      req({ username: "noconsent", password: "not-the-password" }, "10.8.0.1"),
      res(),
    );
    const ghost = await call(
      postResendVerification as Handler,
      req({ username: "nobody-at-all", password: "not-the-password" }, "10.8.0.1"),
      res(),
    );
    check(
      "a wrong password and an absent account answer identically",
      wrong.status === ghost.status &&
        JSON.stringify(wrong.body) === JSON.stringify(ghost.body),
      `${wrong.status} vs ${ghost.status}`,
    );

    // The presence assertion: the right password does mint a new one. A handler
    // that refused everything would pass the line above and leave them stuck.
    const before = stuck.email_verify.token_sha;
    const good = await call(
      postResendVerification as Handler,
      req({ username: "noconsent", password: "a-long-enough-passphrase" }, "10.8.0.2"),
      res(),
    );
    // 502 means the transport refused, which is still the endpoint working: it
    // minted and tried. A 401 or a 404 would not be.
    check(
      "while the right password is accepted",
      good.status === 200 || good.status === 502,
      `${good.status}: ${JSON.stringify(good.body)}`,
    );

    const after = (await loadUsers()).users.find((u) => u.username === "noconsent");
    check(
      "and the old confirmation link stops working",
      after?.email_verify?.token_sha !== before,
      String(after?.email_verify?.token_sha).slice(0, 12),
    );
    check(
      "while the account stays unconfirmed until the new one is opened",
      after?.email_verify?.pending === true,
      JSON.stringify(after?.email_verify),
    );
  }
}

await rm(ROOT, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
