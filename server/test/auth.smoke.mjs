// End-to-end smoke test of the auth wall.
//
// Starts nothing: assumes the server is already listening on BASE. Exercises the
// cases that matter and prints a pass/fail line for each, exiting non-zero on the
// first failure so a red run is unmissable.

import { freshCode, saveAdminTwoFactor } from "./smoke-two-factor.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:4399";

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

/**
 * One retry, and only for a socket that closed underneath us.
 *
 * Node keeps connections alive between requests and the server closes an idle
 * one after five seconds. When a request is written into a connection the
 * server is closing at that same instant, the client sees `UND_ERR_SOCKET`,
 * "other side closed" -- with no request having reached the server and nothing
 * wrong with either side. It failed twice in CI at the same assertion and
 * passed on the third run, which is the signature.
 *
 * Deliberately narrow. It retries that one error code once, and any other
 * failure -- a refused connection, a server that died, a timeout -- propagates
 * exactly as before. A blanket retry here would turn a server crashing on one
 * request into a suite that passes on the second, which is the failure this
 * suite exists to catch.
 */
async function fetchOnceRetrying(url, init) {
  try {
    return await fetch(url, init);
  } catch (err) {
    const code = err?.cause?.code ?? err?.code;
    if (code !== "UND_ERR_SOCKET" && code !== "ECONNRESET") throw err;
    return await fetch(url, init);
  }
}

async function call(path, options = {}) {
  const res = await fetchOnceRetrying(`${BASE}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
  });
  let body = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 200);
    }
  }
  return {
    status: res.status,
    body,
    cookie: res.headers.get("set-cookie"),
    // `get` joins multiple Set-Cookie headers with a comma, which is unparseable
    // once a response carries two of them — and Expires values contain commas of
    // their own. getSetCookie keeps them separate.
    rawCookies: res.headers.getSetCookie ? res.headers.getSetCookie() : [],
  };
}

function cookieValue(setCookie) {
  if (!setCookie) return null;
  return setCookie.split(";")[0];
}

const run = async () => {
  console.log(`\nSeeker auth smoke test against ${BASE}\n`);

  // --- unauthenticated ----------------------------------------------------
  const health = await call("/api/health");
  check("health answers without a session", health.status === 200, `got ${health.status}`);

  const jobsAnon = await call("/api/jobs");
  check(
    "jobs refuses without a session",
    jobsAnon.status === 401 || jobsAnon.status === 503,
    `got ${jobsAnon.status}`,
  );

  const profilesAnon = await call("/api/profiles");
  check(
    "profiles refuses without a session",
    profilesAnon.status === 401 || profilesAnon.status === 503,
    `got ${profilesAnon.status}`,
  );

  const session = await call("/api/auth/session");
  check("session endpoint answers unauthenticated", session.status === 200, `got ${session.status}`);

  // --- sign in as the first test user -------------------------------------
  const login = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_a", password: "smoke-test-password-a" }),
  });
  check("correct credentials sign in", login.status === 200, `got ${login.status} ${JSON.stringify(login.body)}`);
  const cookieA = cookieValue(login.cookie);
  check("a session cookie is issued", typeof cookieA === "string" && cookieA.includes("seeker_session"));
  check(
    "the cookie is HttpOnly",
    typeof login.cookie === "string" && login.cookie.includes("HttpOnly"),
  );

  const badLogin = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_a", password: "wrong-password-entirely" }),
  });
  check("wrong password is refused", badLogin.status === 401, `got ${badLogin.status}`);

  const noSuchUser = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "does_not_exist", password: "wrong-password-entirely" }),
  });
  check(
    "an unknown username gives the same refusal as a wrong password",
    noSuchUser.status === 401 && noSuchUser.body?.error === badLogin.body?.error,
    `got ${noSuchUser.status} ${noSuchUser.body?.error}`,
  );

  // --- what the signed-in user can see ------------------------------------
  const authed = { Cookie: cookieA };

  const profiles = await call("/api/profiles", { headers: authed });
  check("profiles answers with a session", profiles.status === 200, `got ${profiles.status}`);
  const slugs = (profiles.body?.profiles ?? []).map((p) => p.slug);
  check(
    "only the granted profile is listed",
    slugs.length === 1 && slugs[0] === "smoke_one",
    `got ${JSON.stringify(slugs)}`,
  );

  const own = await call("/api/jobs?profile=smoke_one", { headers: authed });
  check("the owned profile is readable", own.status === 200, `got ${own.status}`);

  // The whole point of the exercise.
  const other = await call("/api/jobs?profile=smoke_two", { headers: authed });
  check(
    "another user's profile is NOT readable",
    other.status === 404,
    `got ${other.status} ${JSON.stringify(other.body)}`,
  );

  const otherHealth = await call("/api/profile/health?profile=smoke_two", { headers: authed });
  check(
    "another user's readiness report is NOT readable",
    otherHealth.status === 404,
    `got ${otherHealth.status}`,
  );

  const otherOperator = await call("/api/settings/operator?profile=smoke_two", { headers: authed });
  check(
    "another user's Operator Profile is NOT readable",
    otherOperator.status === 404,
    `got ${otherOperator.status}`,
  );

  const otherVariants = await call("/api/variants?profile=smoke_two", { headers: authed });
  check(
    "another user's resume variants are NOT listable",
    otherVariants.status === 404,
    `got ${otherVariants.status}`,
  );

  // The one To do route that writes USER.md: another account's profile is 404
  // before anything about the request is read.
  const otherAnswer = await call("/api/todo/answers?profile=smoke_two", {
    method: "POST",
    headers: authed,
    body: JSON.stringify({ question_key: "do you hold australian security clearance", value: "No" }),
  });
  check(
    "another user's waiting questions cannot be answered",
    otherAnswer.status === 404,
    `got ${otherAnswer.status} ${JSON.stringify(otherAnswer.body)}`,
  );

  // Other people's names, from another account's own export.
  const otherReferrals = await call("/api/referral-targets?profile=smoke_two", { headers: authed });
  check(
    "another user's referral targets are NOT readable",
    otherReferrals.status === 404,
    `got ${otherReferrals.status}`,
  );
  const ownReferrals = await call("/api/referral-targets?profile=smoke_one", { headers: authed });
  check(
    "the owned profile's referral targets are readable",
    ownReferrals.status === 200 && ownReferrals.body?.state === "not_uploaded",
    `got ${ownReferrals.status} ${JSON.stringify(ownReferrals.body)}`,
  );

  const traversal = await call("/api/jobs?profile=../../etc", { headers: authed });
  check(
    "a traversal slug is refused",
    traversal.status === 400 || traversal.status === 404,
    `got ${traversal.status}`,
  );

  // No ?profile= must land on the caller's own profile, never on whatever sorts
  // first on disk. This is the regression the old defaultProfile() would be.
  const implicit = await call("/api/jobs", { headers: authed });
  check("an implicit profile resolves to the caller's own", implicit.status === 200, `got ${implicit.status}`);

  // --- personal access tokens ---------------------------------------------
  const mint = await call("/api/auth/tokens", {
    method: "POST",
    headers: authed,
    body: JSON.stringify({ name: "smoke" }),
  });
  check("a token can be minted", mint.status === 201, `got ${mint.status}`);
  const token = mint.body?.token;
  check("the token is returned once", typeof token === "string" && token.startsWith("seeker_pat_"));

  const listed = await call("/api/auth/tokens", { headers: authed });
  const listedToken = listed.body?.tokens?.[0];
  check(
    "listing tokens never returns the secret",
    listedToken && !("token" in listedToken) && !("hash" in listedToken),
    JSON.stringify(listedToken),
  );

  const viaToken = await call("/api/jobs?profile=smoke_one", {
    headers: { Authorization: `Bearer ${token}` },
  });
  check("the token authenticates", viaToken.status === 200, `got ${viaToken.status}`);

  const tokenOther = await call("/api/jobs?profile=smoke_two", {
    headers: { Authorization: `Bearer ${token}` },
  });
  check("the token is bound to the same profiles", tokenOther.status === 404, `got ${tokenOther.status}`);

  const tokenPassword = await call("/api/auth/password", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ current_password: "smoke-test-password-a", new_password: "another-long-password" }),
  });
  check(
    "a token cannot change the password",
    tokenPassword.status === 403,
    `got ${tokenPassword.status}`,
  );

  // --- admin ---------------------------------------------------------------
  const adminList = await call("/api/admin/users", { headers: authed });
  check("a non-admin cannot list users", adminList.status === 403, `got ${adminList.status}`);

  // --- a password an administrator set --------------------------------------
  //
  // The first thing every new account hits, and the one path where the server
  // deliberately skips the current-password check. Untested it is a guess.
  const forced = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_c", password: "temporary-password-set-by-admin" }),
  });
  check("an account with a temporary password can sign in", forced.status === 200, `got ${forced.status}`);
  const cookieC = cookieValue(forced.cookie);
  check(
    "the session reports it must change",
    forced.body?.user?.must_change_password === true,
    JSON.stringify(forced.body?.user),
  );

  const blocked = await call("/api/jobs?profile=smoke_one", { headers: { Cookie: cookieC } });
  check(
    "everything else is refused until it changes",
    blocked.status === 403 && blocked.body?.error === "password_change_required",
    `got ${blocked.status} ${JSON.stringify(blocked.body)}`,
  );

  const stillSession = await call("/api/auth/session", { headers: { Cookie: cookieC } });
  check("the session endpoint still answers, so the app can render the form", stillSession.status === 200);

  const changed = await call("/api/auth/password", {
    method: "POST",
    headers: { Cookie: cookieC },
    // No current password: the whole point of the flag is that somebody else
    // chose it, so proving it proves nothing.
    body: JSON.stringify({ current_password: "", new_password: "a-password-only-i-know" }),
  });
  check("it can be changed without the current one", changed.status === 200, `got ${changed.status} ${JSON.stringify(changed.body)}`);
  check("the flag clears", changed.body?.user?.must_change_password === false, JSON.stringify(changed.body?.user));

  const cookieC2 = cookieValue(changed.cookie);
  check("a fresh cookie is issued, so the change does not sign you out", typeof cookieC2 === "string");

  const nowWorks = await call("/api/profiles", { headers: { Cookie: cookieC2 } });
  check("the account works afterwards", nowWorks.status === 200, `got ${nowWorks.status}`);

  const oldCookieDead = await call("/api/profiles", { headers: { Cookie: cookieC } });
  check(
    "the pre-change session is dead",
    oldCookieDead.status === 401,
    `got ${oldCookieDead.status}`,
  );

  const weak = await call("/api/auth/password", {
    method: "POST",
    headers: { Cookie: cookieC2 },
    body: JSON.stringify({ current_password: "a-password-only-i-know", new_password: "short" }),
  });
  check("a too-short password is refused", weak.status === 400, `got ${weak.status}`);

  // --- bootstrap is closed once accounts exist -----------------------------
  const bootstrap = await call("/api/auth/bootstrap", {
    method: "POST",
    body: JSON.stringify({ code: "AAAAAAAA", username: "attacker", password: "a-very-long-password" }),
  });
  check("bootstrap is closed once accounts exist", bootstrap.status === 409, `got ${bootstrap.status}`);

  // --- viewing as somebody else -------------------------------------------
  //
  // smoke_admin owns no profile of its own, so every "can see smoke_one" check
  // below fails if impersonation is not actually applied. That is the point of
  // giving it none.

  const impAnon = await call("/api/auth/impersonate", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_a" }),
  });
  check("impersonation refuses without a session", impAnon.status === 401, `got ${impAnon.status}`);

  const impByUser = await call("/api/auth/impersonate", {
    method: "POST",
    headers: authed,
    body: JSON.stringify({ username: "smoke_two" }),
  });
  check("impersonation refuses a non-admin", impByUser.status === 403, `got ${impByUser.status}`);

  const adminLogin = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_admin", password: "smoke-test-password-admin" }),
  });
  check("the admin signs in", adminLogin.status === 200, `got ${adminLogin.status}`);
  const passwordOnly = { Cookie: cookieValue(adminLogin.cookie) };

  // --- two-step sign-in, which every administrator route now requires --------
  //
  // The fixture administrator starts without it, as every account does. An
  // admin route must refuse until it is on; it is then enrolled through the
  // same two endpoints the Account page calls, and the admin signs in again
  // with a code. Nothing writes the second factor into users.json directly, so
  // the gate is exercised rather than stepped round.
  const beforeEnrolling = await call("/api/auth/impersonate", {
    method: "POST",
    headers: passwordOnly,
    body: JSON.stringify({ username: "smoke_a" }),
  });
  check(
    "an administrator without two-step sign-in is refused admin routes",
    beforeEnrolling.status === 403 && beforeEnrolling.body?.error === "two_factor_required",
    `got ${beforeEnrolling.status} ${JSON.stringify(beforeEnrolling.body)}`,
  );

  const begun = await call("/api/account/2fa/begin", { method: "POST", headers: passwordOnly });
  const secret = begun.body?.secret;
  check(
    "setting it up hands over a secret and an authenticator link",
    begun.status === 200 && typeof secret === "string" && String(begun.body?.uri ?? "").startsWith("otpauth://"),
    `got ${begun.status} ${JSON.stringify(begun.body).slice(0, 120)}`,
  );
  const enrolCode = await freshCode(secret ?? "", undefined);
  const enabled = await call("/api/account/2fa/enable", {
    method: "POST",
    headers: passwordOnly,
    body: JSON.stringify({ code: enrolCode.code }),
  });
  check(
    "a code from that secret turns it on, and recovery codes come back once",
    enabled.status === 200 && Array.isArray(enabled.body?.recovery) && enabled.body.recovery.length > 0,
    `got ${enabled.status} ${JSON.stringify(enabled.body).slice(0, 160)}`,
  );

  const noCode = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_admin", password: "smoke-test-password-admin" }),
  });
  check(
    "with it on, the password alone is not a sign-in",
    noCode.status === 401 && noCode.body?.error === "code_required" && !String(noCode.cookie ?? "").includes("seeker_session"),
    `got ${noCode.status} ${JSON.stringify(noCode.body)}`,
  );

  const signInCode = await freshCode(secret ?? "", undefined);
  const adminWithCode = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_admin", password: "smoke-test-password-admin", code: signInCode.code }),
  });
  check("the password and a current code sign in", adminWithCode.status === 200, `got ${adminWithCode.status} ${JSON.stringify(adminWithCode.body)}`);
  // The suites after this one sign in as the administrator too, and need the
  // secret and the step just spent: a code from that step again is a replay.
  saveAdminTwoFactor({ secret, lastUsedStep: signInCode.step });

  const replayed = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_admin", password: "smoke-test-password-admin", code: signInCode.code }),
  });
  check("the same code a second time is refused as a replay", replayed.status === 401, `got ${replayed.status}`);

  const cookieAdmin = cookieValue(adminWithCode.cookie);
  const asAdmin = { Cookie: cookieAdmin };

  // The premise the rest of this section rests on: without impersonating, this
  // admin sees nothing. An admin flag is not a grant.
  const adminOwnProfiles = await call("/api/profiles", { headers: asAdmin });
  check(
    "an admin owning no profile sees none",
    adminOwnProfiles.status === 200 && (adminOwnProfiles.body?.profiles ?? []).length === 0,
    JSON.stringify(adminOwnProfiles.body),
  );

  const impSelf = await call("/api/auth/impersonate", {
    method: "POST",
    headers: asAdmin,
    body: JSON.stringify({ username: "smoke_admin" }),
  });
  check("an admin cannot view as themselves", impSelf.status === 400, `got ${impSelf.status}`);

  const impMissing = await call("/api/auth/impersonate", {
    method: "POST",
    headers: asAdmin,
    body: JSON.stringify({ username: "nobody_at_all" }),
  });
  check("viewing as an unknown account 404s", impMissing.status === 404, `got ${impMissing.status}`);

  const impStart = await call("/api/auth/impersonate", {
    method: "POST",
    headers: asAdmin,
    body: JSON.stringify({ username: "smoke_a" }),
  });
  check("the admin can start viewing as smoke_a", impStart.status === 200, `got ${impStart.status} ${JSON.stringify(impStart.body)}`);
  const impCookie = (impStart.rawCookies ?? [])
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("seeker_viewing_as="));
  check("an impersonation cookie is issued", typeof impCookie === "string", JSON.stringify(impStart.rawCookies));

  const viewing = { Cookie: `${cookieAdmin}; ${impCookie}` };

  const impSession = await call("/api/auth/session", { headers: viewing });
  check(
    "the session reports the viewed account as the user",
    impSession.body?.user?.username === "smoke_a",
    JSON.stringify(impSession.body?.user),
  );
  check(
    "the session names the impersonator",
    impSession.body?.impersonator?.username === "smoke_admin",
    JSON.stringify(impSession.body?.impersonator),
  );

  const impProfiles = await call("/api/profiles", { headers: viewing });
  const impSlugs = (impProfiles.body?.profiles ?? []).map((p) => p.slug);
  check(
    "the admin now sees the viewed account's profile",
    impSlugs.includes("smoke_one"),
    JSON.stringify(impSlugs),
  );
  check(
    "and still not the profile neither of them owns",
    !impSlugs.includes("smoke_two"),
    JSON.stringify(impSlugs),
  );

  const impWrite = await call("/api/apply/answers?profile=smoke_one", {
    method: "PUT",
    headers: viewing,
    body: JSON.stringify({ answers: {} }),
  });
  check(
    "writing while viewing is refused",
    impWrite.status === 403 && impWrite.body?.error === "impersonation_read_only",
    `got ${impWrite.status} ${JSON.stringify(impWrite.body)}`,
  );

  const impPassword = await call("/api/auth/password", {
    method: "POST",
    headers: viewing,
    body: JSON.stringify({ current_password: "x", new_password: "a-very-long-password" }),
  });
  check(
    "changing their password while viewing is refused",
    impPassword.status === 403 && impPassword.body?.error === "impersonation_read_only",
    `got ${impPassword.status} ${JSON.stringify(impPassword.body)}`,
  );

  const impTokens = await call("/api/auth/tokens", { headers: viewing });
  check(
    "reading their access tokens while viewing is refused",
    impTokens.status === 403,
    `got ${impTokens.status}`,
  );

  const impAdmin = await call("/api/admin/users", { headers: viewing });
  check(
    "administering accounts while viewing is refused",
    impAdmin.status === 403,
    `got ${impAdmin.status}`,
  );

  // The impersonation cookie is not a bearer credential. On its own, and
  // presented alongside a DIFFERENT account's session, it must do nothing.
  const impAlone = await call("/api/profiles", { headers: { Cookie: impCookie } });
  check(
    "the impersonation cookie alone is not a session",
    impAlone.status === 401,
    `got ${impAlone.status}`,
  );

  const loginB = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_b", password: "smoke-test-password-b" }),
  });
  const cookieB = cookieValue(loginB.cookie);
  const stolen = await call("/api/auth/session", {
    headers: { Cookie: `${cookieB}; ${impCookie}` },
  });
  check(
    "another account's session cannot use the admin's impersonation cookie",
    stolen.body?.user?.username === "smoke_b" && stolen.body?.impersonator === null,
    JSON.stringify(stolen.body),
  );

  const impStop = await call("/api/auth/impersonate", { method: "DELETE", headers: viewing });
  check("stopping is allowed while viewing", impStop.status === 200, `got ${impStop.status}`);

  const backToAdmin = await call("/api/auth/session", { headers: asAdmin });
  check(
    "the admin is themselves again",
    backToAdmin.body?.user?.username === "smoke_admin" && backToAdmin.body?.impersonator === null,
    JSON.stringify(backToAdmin.body),
  );

  // --- password reset codes ------------------------------------------------

  const codeAsUser = await call("/api/admin/users/usr_smoke_b/reset-code", {
    method: "POST",
    headers: authed,
  });
  check("a non-admin cannot mint a reset code", codeAsUser.status === 403, `got ${codeAsUser.status}`);

  const minted = await call("/api/admin/users/usr_smoke_b/reset-code", {
    method: "POST",
    headers: asAdmin,
  });
  check("an admin can mint one", minted.status === 201, `got ${minted.status} ${JSON.stringify(minted.body)}`);
  const resetCode = minted.body?.code;
  check(
    "it is returned once, in a readable shape",
    typeof resetCode === "string" && /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(resetCode),
    JSON.stringify(minted.body),
  );

  const wrongCode = await call("/api/auth/reset", {
    method: "POST",
    body: JSON.stringify({
      username: "smoke_b",
      code: "AAAA-BBBB-CCCC",
      new_password: "a-brand-new-long-password",
    }),
  });
  check("a wrong code is refused", wrongCode.status === 403, `got ${wrongCode.status}`);

  // The oracle test. An unknown username must be refused the same way a wrong
  // code is, or this open endpoint reports which accounts exist.
  const unknownUser = await call("/api/auth/reset", {
    method: "POST",
    body: JSON.stringify({
      username: "definitely_not_a_user",
      code: resetCode,
      new_password: "a-brand-new-long-password",
    }),
  });
  check(
    "an unknown username is refused identically to a wrong code",
    unknownUser.status === wrongCode.status && unknownUser.body?.error === wrongCode.body?.error,
    `got ${unknownUser.status} ${unknownUser.body?.error}`,
  );

  // A short password must not burn the code: they typed the code correctly.
  const shortPassword = await call("/api/auth/reset", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_b", code: resetCode, new_password: "short" }),
  });
  check("a too-short password is refused", shortPassword.status === 400, `got ${shortPassword.status}`);

  const redeemed = await call("/api/auth/reset", {
    method: "POST",
    body: JSON.stringify({
      username: "smoke_b",
      code: resetCode,
      new_password: "a-brand-new-long-password",
    }),
  });
  check(
    "the code still works after the short password was refused",
    redeemed.status === 200,
    `got ${redeemed.status} ${JSON.stringify(redeemed.body)}`,
  );
  check(
    "and the account is not left needing another change",
    redeemed.body?.user?.must_change_password === false,
    JSON.stringify(redeemed.body?.user),
  );

  const reused = await call("/api/auth/reset", {
    method: "POST",
    body: JSON.stringify({
      username: "smoke_b",
      code: resetCode,
      new_password: "yet-another-long-password",
    }),
  });
  check("the code is single-use", reused.status === 403, `got ${reused.status}`);

  const withNew = await call("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke_b", password: "a-brand-new-long-password" }),
  });
  check("the new password works", withNew.status === 200, `got ${withNew.status}`);

  // --- the audit trail -----------------------------------------------------

  const auditAsUser = await call("/api/admin/audit", { headers: authed });
  check("the audit trail refuses a non-admin", auditAsUser.status === 403, `got ${auditAsUser.status}`);

  const audit = await call("/api/admin/audit", { headers: asAdmin });
  check("the audit trail answers an admin", audit.status === 200, `got ${audit.status}`);
  const impEntries = (audit.body?.entries ?? []).filter((e) => e.kind === "impersonation");
  check(
    "the impersonation just performed was recorded",
    impEntries.some((e) => e.actor === "smoke_admin" && e.subject === "smoke_a"),
    JSON.stringify(impEntries.slice(0, 3)),
  );

  const viewed = await call("/api/auth/viewed", { headers: authed });
  check("an account can read its own viewing history", viewed.status === 200, `got ${viewed.status}`);
  check(
    "and it names the admin who viewed it",
    (viewed.body?.sessions ?? []).some((s) => s.actor === "smoke_admin"),
    JSON.stringify(viewed.body?.sessions),
  );
  check(
    "requests are collapsed into sessions, not listed one by one",
    (viewed.body?.sessions ?? []).length <= 2,
    `got ${(viewed.body?.sessions ?? []).length} sessions`,
  );

  const viewedByOther = await call("/api/auth/viewed", { headers: asAdmin });
  check(
    "an admin's own history does not include accounts they viewed",
    (viewedByOther.body?.sessions ?? []).length === 0,
    JSON.stringify(viewedByOther.body?.sessions),
  );

  // --- sign-in throttling --------------------------------------------------

  let lastAttempt = null;
  for (let i = 0; i < 11; i += 1) {
    lastAttempt = await call("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "smoke_b", password: "definitely-not-it" }),
    });
    if (lastAttempt.status === 429) break;
  }
  check(
    "repeated bad passwords are eventually refused outright",
    lastAttempt?.status === 429,
    `got ${lastAttempt?.status}`,
  );

  // --- signing out ---------------------------------------------------------
  const logout = await call("/api/auth/logout", { method: "POST", headers: authed });
  check("logout answers", logout.status === 200, `got ${logout.status}`);

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("smoke test crashed:", err);
  process.exit(1);
});
