// The consent gate, driven against a running server as a person's browser drives it.
//
// The unit tests either side of this one check the two halves in isolation:
// `pipeline/test/apply-consent.test.ts` checks that the loader refuses, and
// `server/test/apply-consent-drift.test.ts` checks the two copies of the wording
// are one wording. Neither checks the thing somebody actually does, which is
// press buttons on a settings page against a real profile on a real disk.
//
// What is being established here is a sequence, not a set of independent facts.
// The order is the point: refused before consent, refused again without the
// phrase, permitted with both, and off again the moment the agreement is
// withdrawn -- with `enabled` following the withdrawal in the same write rather
// than being left true for something else to trip over later.
//
//   node server/test/apply-consent.live.mjs <base-url> <username> <password> <profile>

const [, , BASE, USER, PASS, PROFILE] = process.argv;
if (!BASE || !USER || !PASS || !PROFILE) {
  console.error("usage: apply-consent.live.mjs <base-url> <username> <password> <profile>");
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

let cookie = "";

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie === "" ? {} : { cookie }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const put = (patch) => call("PUT", `/api/settings/policy?profile=${PROFILE}`, patch);
const get = () => call("GET", `/api/settings?profile=${PROFILE}`);

const PHRASE = "send applications without asking me";

console.log(`the consent gate, live against ${BASE} as ${USER}`);

const signin = await call("POST", "/api/auth/login", { username: USER, password: PASS });
check("signed in", signin.status === 200, String(signin.status));
if (signin.status !== 200) process.exit(1);

// --- start from a known place ------------------------------------------------
//
// Turning it off is always allowed and never needs consent -- every control here
// can only stop an application, and requiring an agreement in order to stop is
// the one shape that would make this gate less safe rather than more.
await put({ enabled: false });
const first = await get();
check("the wording is served with the settings", typeof first.json?.apply_consent?.text === "string");
check(
  "and it is the real paragraph, not an empty string standing in for one",
  (first.json?.apply_consent?.text ?? "").length > 800,
  `${(first.json?.apply_consent?.text ?? "").length} chars`,
);
check("it carries a version", typeof first.json?.apply_consent?.version === "string");

// --- 1. the phrase alone is not enough ---------------------------------------

const noConsent = await put({ enabled: true, confirm: PHRASE });
check("with the exact phrase but no agreement, it refuses", noConsent.status === 400, String(noConsent.status));
// "agree", not "agreed": the message differs depending on whether consent was
// never given or was withdrawn, and both are the same refusal for the purposes
// of this assertion. What matters is that it does NOT name the phrase, which is
// the thing the caller already got right.
check(
  "and the refusal names the agreement rather than the phrase",
  /agree/i.test(noConsent.json?.detail ?? "") && !(noConsent.json?.detail ?? "").includes(PHRASE),
  noConsent.json?.detail ?? "",
);

const stillOff = await get();
check("nothing was written", stillOff.json?.policy?.enabled === false);
check("and applying is off", stillOff.json?.policy?.applying === false);
// Not `consent === null`. Withdrawing keeps the record rather than deleting it,
// deliberately, so the second run of this test starts from a withdrawn record
// instead of an absent one. Both are "nobody has agreed"; asserting the
// stricter one made this test pass exactly once per fresh profile.
check(
  "and no usable agreement",
  stillOff.json?.policy?.consent === null ||
    stillOff.json?.policy?.consent?.withdrawn_at !== undefined,
  JSON.stringify(stillOff.json?.policy?.consent),
);

// --- 2. agreeing does not turn it on -----------------------------------------

const granted = await put({ consent: "grant" });
check("agreeing is accepted", granted.status === 200, JSON.stringify(granted.json).slice(0, 200));
check("the agreement is recorded", typeof granted.json?.consent?.granted_at === "string");
check("against the current wording", granted.json?.consent?.current === true);
check(
  "and agreeing on its own does NOT start applying",
  granted.json?.enabled === false && granted.json?.applying === false,
);

// --- 3. the phrase is still required -----------------------------------------

const noPhrase = await put({ enabled: true });
check("agreed but with no phrase typed, it still refuses", noPhrase.status === 400, String(noPhrase.status));
check(
  "and now the refusal names the phrase",
  (noPhrase.json?.detail ?? "").includes(PHRASE),
  noPhrase.json?.detail ?? "",
);

const wrongPhrase = await put({ enabled: true, confirm: "send applications" });
check("a near-miss phrase is refused too", wrongPhrase.status === 400);

// --- 4. both, and it runs -----------------------------------------------------

const on = await put({ enabled: true, confirm: PHRASE });
check("agreed AND confirmed: accepted", on.status === 200, JSON.stringify(on.json).slice(0, 200));
check("and applying is on", on.json?.applying === true);
check("with the file agreeing", on.json?.enabled === true);

// --- 5. the contradiction is refused, not silently resolved -------------------

const both = await put({ enabled: true, consent: "withdraw" });
check("withdrawing and enabling in one request is refused", both.status === 400, String(both.status));
const unchanged = await get();
check("and it changed nothing", unchanged.json?.policy?.applying === true);

// --- 6. withdrawal turns it off in the same act -------------------------------

const withdrawn = await put({ consent: "withdraw" });
check("withdrawing is accepted", withdrawn.status === 200, JSON.stringify(withdrawn.json).slice(0, 200));
check("the withdrawal is dated", typeof withdrawn.json?.consent?.withdrawn_at === "string");
check(
  "and applying went off in the same write -- not left on for something else to catch",
  withdrawn.json?.enabled === false && withdrawn.json?.applying === false,
);

// --- 7. and it cannot be turned back on without agreeing again ----------------

const afterWithdraw = await put({ enabled: true, confirm: PHRASE });
check("after withdrawing, the phrase alone is refused again", afterWithdraw.status === 400, String(afterWithdraw.status));
check(
  "and the refusal says it was withdrawn rather than never given",
  /withdrew|withdrawn/i.test(afterWithdraw.json?.detail ?? ""),
  afterWithdraw.json?.detail ?? "",
);

// --- 8. agreeing again works, and mints a fresh record ------------------------

const again = await put({ consent: "grant" });
check("agreeing again is accepted", again.status === 200);
check("and the withdrawal is gone from the live record", again.json?.consent?.withdrawn_at === undefined);
check(
  "with a new date rather than the old one resurrected",
  (again.json?.consent?.granted_at ?? "") > (withdrawn.json?.consent?.granted_at ?? "~"),
  `${again.json?.consent?.granted_at} vs ${withdrawn.json?.consent?.granted_at}`,
);

// --- leave it as we found it --------------------------------------------------
await put({ consent: "withdraw" });
const final = await get();
check("cleaned up: applying is off", final.json?.policy?.applying === false);

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
