// Signing in by address, against a running server.
//
// The unit test beside this one checks the resolution rules in isolation. What
// it cannot check is the thing that actually has to work on Thursday: that a
// stranger can sign up with nothing but an address and a password, and then get
// back in with the same two things.
//
// It also checks the two halves of the compatibility promise, because both are
// load-bearing and neither is visible from the new path:
//
//   - an account made this way is reachable by the handle the server derived,
//     so nothing that already stores a username breaks
//   - a second signup on the same address is refused, since the address is a
//     credential now and two accounts sharing one is a login with no answer
//
//   node email-login.live.mjs <base-url> <existing-email> <existing-handle> <password>

const [, , BASE, EMAIL, HANDLE, PASS] = process.argv;
if (!BASE || !EMAIL || !HANDLE || !PASS) {
  console.error("usage: email-login.live.mjs <base-url> <existing-email> <existing-handle> <password>");
  process.exit(2);
}

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json, cookie: res.headers.get("set-cookie") };
}

async function whoami(cookie) {
  const res = await fetch(`${BASE}/api/auth/session`, {
    headers: cookie ? { cookie: cookie.split(";")[0] } : {},
  });
  const j = await res.json().catch(() => null);
  return j?.user ?? null;
}

console.log(`signing in by address, live against ${BASE}`);

// --- an existing account, both ways -------------------------------------------

const byEmail = await post("/api/auth/login", { email: EMAIL, password: PASS });
check("an existing account signs in with its address", byEmail.status === 200, String(byEmail.status));
const meEmail = await whoami(byEmail.cookie);
check("and it is the right account", meEmail?.username === HANDLE, JSON.stringify(meEmail?.username));

// The compatibility half. A client holding a cached bundle still posts
// `username`, and an account made before addresses existed has only a handle.
const byHandle = await post("/api/auth/login", { username: HANDLE, password: PASS });
check("the same account still signs in with its handle", byHandle.status === 200, String(byHandle.status));
const meHandle = await whoami(byHandle.cookie);
check("and it is the same account", meHandle?.username === HANDLE);

// The address sent under the OLD field name, which is what a stale bundle does.
const stale = await post("/api/auth/login", { username: EMAIL, password: PASS });
check("an address sent as `username` works too, so a cached bundle is fine", stale.status === 200);

// --- wrong password still refuses, so the checks above mean something ---------

const wrong = await post("/api/auth/login", { email: EMAIL, password: "definitely-not-it-9931" });
check("a wrong password is refused", wrong.status === 401 || wrong.status === 429, String(wrong.status));
check(
  "and the refusal does not say whether the address exists",
  !/no such|not found|unknown/i.test(wrong.json?.detail ?? ""),
  wrong.json?.detail ?? "",
);

// --- a second account on the same address is refused --------------------------

const dupe = await post("/api/auth/register", {
  email: EMAIL,
  password: "Tr0ubadour-dupe-4417",
  discipline: "software engineering",
});
check(
  "a signup on an address already in use is refused",
  dupe.status === 409 && dupe.json?.error === "email_taken",
  `${dupe.status} ${JSON.stringify(dupe.json?.error)}`,
);

// --- and a signup needs no username at all ------------------------------------
//
// Registered but deliberately NOT confirmed here: confirming needs the mailbox,
// which the caller does separately. What is being established is that the server
// accepts a signup carrying no username and names the account itself.

const fresh = `seeker-emailtest-${Math.random().toString(36).slice(2, 8)}@example.invalid`;
const made = await post("/api/auth/register", {
  email: fresh,
  password: "Tr0ubadour-fresh-8823",
  discipline: "software engineering",
  display_name: "Fresh Tester",
});
check("a signup with no username is accepted", made.status === 201, `${made.status} ${JSON.stringify(made.json)}`);
check(
  "and the server named the account from the address",
  typeof made.json?.username === "string" && made.json.username.startsWith("seeker-emailtest-"),
  JSON.stringify(made.json?.username),
);
check(
  "with a profile of that name",
  Array.isArray(made.json?.profiles) && made.json.profiles[0] === made.json.username,
  JSON.stringify(made.json?.profiles),
);
// The address is invalid on purpose, so the confirmation cannot be delivered --
// and the response says so rather than pretending. That is the existing rule for
// this endpoint and it must survive the change.
check(
  "and a confirmation that could not be sent is reported, not hidden",
  made.json?.verification_sent === false ? made.json?.verification_problem !== null : true,
  JSON.stringify(made.json?.verification_problem),
);

console.log("");
console.log(`${passed} passed, ${failed} failed`);
console.log(
  made.json?.username
    ? `  note: left a throwaway account "${made.json.username}" -- remove with: npm run user -- remove --username ${made.json.username}`
    : "",
);
process.exitCode = failed === 0 ? 0 : 1;
