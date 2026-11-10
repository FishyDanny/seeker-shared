// The endpoints that decide who is signed in, and the ones an administrator uses
// to add somebody.
//
// Split out of index.ts rather than added to it because index.ts is already 1500
// lines of job routes, and these are the routes that decide whether any of those
// answer at all. Keeping them together makes the whole access story readable in
// one file.
//
// ## What is deliberately absent
//
// There is no endpoint that returns a password, a password hash, or a personal
// access token after it has been created. That is the same posture `settings.ts`
// takes with the API key and `apply-accounts.json` takes with an ATS login, and
// it is recorded here because "let the user see their own token again" is a
// reasonable-sounding request that would undo it. A token that cannot be read
// back can only be replaced, which is the correct and slightly annoying answer.
//
// There is no password reset by email. This install has no mail path it controls
// and a handful of accounts; an administrator sets a temporary password, the
// account is flagged `must_change_password`, and the dashboard refuses to do
// anything else until it changes.
//
// ## Signing in is rate limited, signing up does not exist
//
// Accounts are created by an administrator or by the one-time bootstrap. There
// is no self-registration, because the install is for a named handful of people
// and an open registration form on a LAN is an invitation.

import type { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import {
  BOOTSTRAP_CODE,
  bootstrapCodeMatches,
  bootstrapRequired,
  clearImpersonationCookie,
  clearSessionCookie,
  revokeSession,
  sessionValue,
  findUser,
  findUserByLogin,
  loginSubject,
  normaliseLogin,
  findUserById,
  hashPassword,
  loadUsers,
  mintToken,
  passwordProblem,
  requireAdmin,
  saveUsers,
  serviceTokenConfigured,
  setImpersonationCookie,
  setSessionCookie,
  USERNAME_PATTERN,
  verifyPassword,
  type AuthedRequest,
  type StoredUser,
  type UsersFile,
  coerceNotify,
} from "./auth.js";
import { listProfiles, profileDirs } from "./profiles.js";
import {
  CONSENT_TEXT,
  CONSENT_VERSION,
  consentDigest,
  loadInvites,
  lookupInvite,
  saveInvites,
} from "./invites.js";
import { clientAddress, clearFailures, recentFailures, recordFailure, verdict } from "./throttle.js";
import { checkResetCode, consumeResetCode, mintResetCode } from "./reset-codes.js";
import { mintVerifyToken, verifyMail, verifyStillLive, verifyTokenMatches } from "./verify-email.js";
import { mailConfigured, sendMail } from "./mail.js";
import { selfServeCapabilities } from "./self-serve.js";
import { readRecent, viewingSessions } from "./audit.js";
import { isSafeProfileText, scaffoldProfile } from "./pipeline-run.js";
import { isReplay, recoveryDigest, verifyCodeStep } from "./totp.js";

/** What the dashboard is told about an account. Never a hash, never a token. */
export interface PublicUser {
  id: string;
  username: string;
  display_name: string;
  profiles: string[];
  admin: boolean;
  must_change_password: boolean;
  created_at: string;
  token_count: number;
  /**
   * Whether this account has been shown the welcome.
   *
   * Absent on a response from a server that predates the field, and
   * absent is read as "not yet" -- the failure that produces is one
   * extra greeting, and the other direction is somebody new getting no
   * orientation at all.
   */
  welcomed?: boolean;
}

function publicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    profiles: [...user.profiles],
    admin: user.admin,
    must_change_password: user.must_change_password,
    created_at: user.created_at,
    token_count: user.tokens.length,
    welcomed: user.welcomed_at !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Login throttling
// ---------------------------------------------------------------------------

// The counters live in throttle.ts, which persists them across restarts, backs
// off from the fourth failure, and counts the address separately from the
// username. They used to be a Map in this file, cleared by every restart — on a
// host that redeploys nightly, that is a counter an attacker resets by waiting.
//
// It is still not a security boundary and does not pretend to be one. The real
// protection is twelve characters of somebody's choosing behind scrypt.

/** Wait, without holding anything but this request. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function body(req: Request): Record<string, unknown> {
  const raw = req.body as unknown;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/**
 * Who am I, and does this install need setting up?
 *
 * Open to unauthenticated callers by design — it is the endpoint the dashboard
 * asks before it knows whether to render a login form, a first-run form or the
 * app. It reveals whether the install has any accounts and nothing else about
 * them; that is not a secret, and pretending it is would mean the login page
 * could not tell somebody the install is unconfigured.
 */
export async function getSession(req: AuthedRequest, res: Response): Promise<void> {
  const needsBootstrap = await bootstrapRequired();
  if (needsBootstrap) {
    res.json({
      authenticated: false,
      bootstrap_required: true,
      user: null,
      service_token_configured: serviceTokenConfigured(),
      ...selfServeCapabilities(),
    });
    return;
  }

  // requireAuth lets this path through unauthenticated, so resolve by hand.
  const { authenticate } = await import("./auth.js");
  const principal = await authenticate(req);
  if (!principal || principal.kind !== "user") {
    res.json({
      authenticated: false,
      bootstrap_required: false,
      user: null,
      // What the sign-in screen may offer. Sent only on the signed-out
      // branches, because nothing on a dashboard shows a Register or a
      // Forgot-password link -- and a capability flag that travels further than
      // the thing that reads it is a flag somebody later reads for a different
      // purpose.
      ...selfServeCapabilities(),
    });
    return;
  }

  res.json({
    authenticated: true,
    bootstrap_required: false,
    // The account being VIEWED, which is what the app should render. When an
    // administrator is impersonating, that is deliberately not them: every panel
    // below should show what the other person sees, or the feature answers a
    // different question from the one it was built for.
    user: publicUser(principal.user),
    // Who is actually at the keyboard, or null in the ordinary case. This is
    // what raises the banner, and it is why `user` being somebody else is never
    // silent.
    impersonator: principal.impersonator ? publicUser(principal.impersonator) : null,
    service_token_configured: serviceTokenConfigured(),
  });
}

/**
 * What is already on disk, for the first-run form to offer.
 *
 * Gated on the one-time code, and that is the whole reason it is a POST and a
 * separate endpoint rather than a field on the open session response. Profile
 * slugs are people's names. Listing them to anybody who can reach the login page
 * would say who uses this install; listing them to somebody who has read the
 * server log says nothing they could not learn by running `ls`.
 */
/**
 * What an invite grants, and the words its holder is being asked to agree to.
 *
 * Open to anybody, because somebody redeeming an invite has no session yet —
 * the same reason the password-reset redemption is open. What protects it is
 * that the token is 24 random bytes and every failure answers identically.
 *
 * **The three ways an invite can be unusable are collapsed here on purpose.**
 * Internally they are distinct — unknown, expired, already redeemed — and that
 * distinction is for the log and for a person holding a real link who needs to
 * be told which. Returned to an unauthenticated caller it would be an oracle:
 * "already redeemed" confirms a token that existed, which is the difference
 * between guessing and knowing.
 */
export async function getInvite(req: Request, res: Response): Promise<void> {
  const token = typeof req.params.token === "string" ? req.params.token : "";
  let file;
  try {
    file = await loadInvites();
  } catch (err) {
    res.status(503).json({
      error: "invites_unreadable",
      detail: err instanceof Error ? err.message : "config/invites.json could not be read",
    });
    return;
  }
  const { invite, problem } = lookupInvite(file, token, new Date());
  if (invite === null || problem !== null) {
    console.log(`[auth] invite lookup refused (${problem ?? "unknown"})`);
    res.status(404).json({
      error: "invite_not_usable",
      detail: "That invitation link is not usable. Ask for a new one.",
    });
    return;
  }
  res.json({
    profiles: invite.profiles,
    expires_at: invite.expires_at,
    consent: {
      version: CONSENT_VERSION,
      text: CONSENT_TEXT,
      sha: consentDigest(),
    },
  });
}

/**
 * Redeem an invite into an account.
 *
 * Everything about the account is chosen here by the person redeeming: the
 * username, the password, the display name, where notifications go. The
 * administrator who generated the link learns none of it, which is the same rule
 * `npm run user -- add` follows at a prompt and the reason `must_change_password`
 * is false on this path.
 *
 * Consent is optional and its absence is recorded as absence rather than as a
 * refusal to proceed. Somebody may want the dashboard and not want their mail
 * read, and forcing the two together would make the consent meaningless.
 */
export async function postInviteRedeem(req: Request, res: Response): Promise<void> {
  const b = body(req);
  const token = typeof b.token === "string" ? b.token : "";

  let invitesFile;
  try {
    invitesFile = await loadInvites();
  } catch (err) {
    res.status(503).json({
      error: "invites_unreadable",
      detail: err instanceof Error ? err.message : "config/invites.json could not be read",
    });
    return;
  }

  const { invite, problem } = lookupInvite(invitesFile, token, new Date());
  if (invite === null || problem !== null) {
    res.status(404).json({
      error: "invite_not_usable",
      detail: "That invitation link is not usable. Ask for a new one.",
    });
    return;
  }

  const username = typeof b.username === "string" ? b.username.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9_.-]{1,31}$/.test(username)) {
    res.status(400).json({
      error: "bad_username",
      detail: "Use 2 to 32 characters: letters, numbers, and . _ - after the first.",
    });
    return;
  }

  const password = typeof b.password === "string" ? b.password : "";
  const weak = passwordProblem(password);
  if (weak !== null) {
    res.status(400).json({ error: "weak_password", detail: weak });
    return;
  }

  const email = typeof b.notify_email === "string" ? b.notify_email.trim() : "";
  if (email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "bad_address", detail: "That does not look like an email address." });
    return;
  }

  // Consent is recorded against the wording the caller was actually shown. A
  // digest that does not match what this server holds means they agreed to some
  // other text -- a stale tab, a cached page, a different version -- and
  // recording it would be recording agreement to something nobody can produce.
  const wantsConsent = b.consent === true;
  const shown = typeof b.consent_sha === "string" ? b.consent_sha : "";
  if (wantsConsent && shown !== consentDigest()) {
    res.status(409).json({
      error: "consent_text_moved",
      detail:
        "The wording changed while this page was open, so nothing was recorded. " +
        "Reload and read it again before agreeing.",
    });
    return;
  }

  const file = await loadUsers();
  if (file.users.some((u) => u.username.toLowerCase() === username)) {
    res.status(409).json({ error: "username_taken", detail: "That username is already in use." });
    return;
  }

  const now = new Date().toISOString();
  const user: StoredUser = {
    id: `usr_${randomBytes(8).toString("hex")}`,
    username,
    display_name: typeof b.display_name === "string" && b.display_name.trim() !== ""
      ? b.display_name.trim()
      : username,
    profiles: [...invite.profiles],
    // An invite never grants administration. Whoever runs the install grants
    // that deliberately, from a terminal, to somebody they mean to grant it to.
    admin: false,
    password: await hashPassword(password),
    // They typed it. There is nothing to force a change of.
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  };
  if (email !== "") user.notify = { signals: true, email };
  if (wantsConsent) {
    user.consent = {
      mailbox_read: {
        granted_at: now,
        version: CONSENT_VERSION,
        wording_sha: consentDigest(),
      },
    };
  }

  file.users.push(user);
  await saveUsers(file);

  invite.redeemed_at = now;
  invite.redeemed_by = user.id;
  await saveInvites(invitesFile);

  console.log(
    `[auth] invite ${invite.id} redeemed by ${username} ` +
      `(profiles: ${user.profiles.join(", ") || "none"}, ` +
      `mailbox consent: ${wantsConsent ? "granted" : "not given"})`,
  );

  // Signed in, rather than sent to a login form thirty seconds after choosing a
  // password. There is no security in the extra step: the account was created
  // one line ago by somebody holding a single-use invitation and typing the
  // password themselves, so asking them to prove it immediately proves nothing
  // and reads to a non-technical person as the signup not having worked.
  setSessionCookie(req, res, user);

  res.status(201).json({
    username: user.username,
    profiles: user.profiles,
    mailbox_consent: wantsConsent,
  });
}

export async function postBootstrapProfiles(req: Request, res: Response): Promise<void> {
  if (!(await bootstrapRequired())) {
    res.status(409).json({ error: "already_configured" });
    return;
  }
  if (bootstrapThrottled(req, res)) return;
  if (!bootstrapCodeMatches(body(req).code)) {
    recordFailure(BOOTSTRAP_SUBJECT, clientAddress(req));
    res.status(403).json({
      error: "bad_bootstrap_code",
      detail:
        "That is not the first-run code. It is printed in the server log at startup " +
        "(docker compose logs seeker), and it changes every restart.",
    });
    return;
  }
  // Every profile is unowned: this endpoint only answers while no account
  // exists. Saying so explicitly rather than filtering against an empty list,
  // because the filter would read as though it were doing something.
  res.json({ profiles: await listProfiles() });
}

// The first-run code is eight hex characters, which is small enough to guess
// at line speed while nothing throttles it. It only exists until the first
// account is made, but that is exactly the window somebody on the LAN has.
// Counted through the same throttle as sign-in, under its own subject.
const BOOTSTRAP_SUBJECT = "bootstrap:code";
function bootstrapThrottled(req: Request, res: Response): boolean {
  const throttle = verdict(BOOTSTRAP_SUBJECT, clientAddress(req));
  if (!throttle.blocked) return false;
  res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
  res.status(429).json({
    error: "too_many_attempts",
    detail: "Too many wrong first-run codes. Wait a while and read the code from the server log again.",
  });
  return true;
}

export async function postBootstrap(req: Request, res: Response): Promise<void> {
  if (!(await bootstrapRequired())) {
    // Not "forbidden" — gone. Once an account exists this endpoint is not a
    // thing that could succeed with better credentials, and saying so plainly
    // is better than implying the code was merely wrong.
    res.status(409).json({
      error: "already_configured",
      detail: "This installation already has accounts. Sign in, or add users from Settings.",
    });
    return;
  }

  const b = body(req);
  if (bootstrapThrottled(req, res)) return;
  if (!bootstrapCodeMatches(b.code)) {
    recordFailure(BOOTSTRAP_SUBJECT, clientAddress(req));
    res.status(403).json({
      error: "bad_bootstrap_code",
      detail:
        "That is not the first-run code. It is printed in the server log at startup " +
        "(docker compose logs seeker), and it changes every restart.",
    });
    return;
  }

  const username = str(b.username).toLowerCase();
  const displayName = str(b.display_name) || username;
  const password = typeof b.password === "string" ? b.password : "";

  if (!USERNAME_PATTERN.test(username)) {
    res.status(400).json({
      error: "bad_username",
      detail: "Usernames are 2-32 characters: lowercase letters, digits, dot, dash, underscore.",
    });
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    res.status(400).json({ error: "weak_password", detail: problem });
    return;
  }

  // Which profiles this account will own.
  //
  // Still empty by default, and the reasoning that made it empty is unchanged:
  // silently handing every profile on disk to whoever runs bootstrap would mean
  // an install already holding two people's records grants both to the first
  // person to reach the page. What is added is that they can *ask* for specific
  // ones, per slug, having been told on the form what that grants.
  //
  // The previous behaviour was not wrong so much as incomplete: the first
  // account landed on an empty board with 1340 scored roles sitting on the disk
  // beside it, and the fix was a CLI command nobody new would know to run.
  const adopt: string[] = Array.isArray(b.adopt)
    ? b.adopt.filter((s): s is string => typeof s === "string")
    : [];
  const onDisk = new Set((await listProfiles()).map((p) => p.slug));
  for (const slug of adopt) {
    if (!onDisk.has(slug)) {
      res.status(400).json({
        error: "no_such_profile",
        detail: `There is no profile directory called "${slug}".`,
      });
      return;
    }
  }

  // Or scaffold a fresh one, which is what somebody with an empty install wants.
  const scaffold = b.create_profile;
  let scaffoldOutput: string | null = null;
  if (typeof scaffold === "object" && scaffold !== null && !Array.isArray(scaffold)) {
    const s = scaffold as Record<string, unknown>;
    const slug = str(s.slug).toLowerCase();
    const name = str(s.name) || displayName;
    const discipline = str(s.discipline);
    if (!profileDirs(slug)) {
      res.status(400).json({ error: "bad_slug", detail: `"${slug}" is not a usable profile slug.` });
      return;
    }
    if (!isSafeProfileText(name) || !isSafeProfileText(discipline)) {
      res.status(400).json({
        error: "bad_profile_text",
        detail:
          "The name and discipline may use letters, digits, spaces and , . ' ( ) / - only, " +
          "up to 80 characters.",
      });
      return;
    }
    if (onDisk.has(slug)) {
      res.status(409).json({
        error: "profile_exists",
        detail:
          `profiles/${slug} already exists. profile-new refuses to touch a directory that is ` +
          `already there, because a profile is somebody's own record. Adopt it instead.`,
      });
      return;
    }
    const run = await scaffoldProfile(slug, name, discipline);
    if (!run.ok) {
      res.status(500).json({ error: "scaffold_failed", detail: run.output.slice(0, 600) });
      return;
    }
    scaffoldOutput = run.output.slice(0, 2000);
    if (!adopt.includes(slug)) adopt.push(slug);
  }

  const file = await loadUsers();
  const now = new Date().toISOString();
  const user: StoredUser = {
    id: newId("usr"),
    username,
    display_name: displayName,
    profiles: adopt,
    admin: true,
    password: await hashPassword(password),
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  };
  file.users.push(user);
  await saveUsers(file);

  console.log(
    `[auth] first account created: ${username} (admin)` +
      (adopt.length > 0 ? `, owning ${adopt.join(", ")}` : ", owning no profile"),
  );
  setSessionCookie(req, res, user);
  res.status(201).json({ user: publicUser(user), scaffold: scaffoldOutput });
}

export async function postLogin(req: Request, res: Response): Promise<void> {
  const b = body(req);
  // `email` is what the form sends now; `username` is still read because every
  // client that predates this change sends it, and because an account made
  // before there were addresses signs in by name. One field, two names on the
  // wire, and `findUserByLogin` decides which kind of thing it is.
  const typed = normaliseLogin(str(b.email) || str(b.username));
  const password = typeof b.password === "string" ? b.password : "";
  const ip = clientAddress(req);

  // Resolved BEFORE the throttle is consulted, which is a change of order and
  // is the point: the failure budget belongs to the account, not to the string
  // somebody typed. See `loginSubject`. This costs one read of a local JSON
  // file that the next line was about to do anyway.
  const file = await loadUsers();
  const user = findUserByLogin(file, typed);
  const subject = loginSubject(user, typed);

  const throttle = verdict(subject, ip);
  if (throttle.blocked) {
    res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
    const minutes = Math.ceil(throttle.retryAfterSeconds / 60);
    // A lockout that only says no is indistinguishable from a broken login, and
    // somebody who cannot see why keeps trying -- which extends the lockout they
    // cannot see. So it says how long, and names the way out that does not
    // involve waiting, which exists now that a reset arrives by mail.
    res.status(429).json({
      error: "too_many_attempts",
      locked_out: throttle.lockedOut,
      detail: throttle.lockedOut
        ? `Too many wrong passwords, so this account is paused for about ${String(minutes)} ` +
          `minute(s). Waiting works, and so does "Forgot your password" — a reset link ends ` +
          `the pause straight away.`
        : `Too many sign-in attempts from here. Try again in about ${String(minutes)} minute(s).`,
    });
    return;
  }

  // A wrong address and a wrong password give the same answer and take roughly
  // the same time — the hash runs against a throwaway record when the user does
  // not exist, so "no such account" is not readable from the response time.
  const stored =
    user?.password ?? (await hashPassword(`absent-${randomBytes(8).toString("hex")}`));
  const ok = await verifyPassword(stored, password);

  if (!user || !ok) {
    recordFailure(subject, ip);
    // The delay sits here, after the password check rather than before it, so it
    // cannot be used to tell a real username from an absent one. That is the
    // same constant-time argument the throwaway hash above makes.
    if (throttle.delayMs > 0) await pause(throttle.delayMs);
    res.status(401).json({ error: "bad_credentials", detail: "Those details do not match an account." });
    return;
  }

  // The second factor, BEFORE the failure counter is cleared.
  //
  // The order here is the whole security of it. `clearFailures` on a correct
  // password would reset the lockout, so somebody who already knew the password
  // could try a code, be cleared, try another, be cleared -- a million guesses
  // at six digits with no lockout ever reached. Every wrong code records a
  // failure like a wrong password does, and both are counted together.
  //
  // Absent means off. Every account that predates this has no record and keeps
  // working, the same rule `email_verify` follows and for the same reason.
  if (user.two_factor?.enabled === true && user.two_factor.secret !== undefined) {
    const code = typeof b.code === "string" ? b.code : "";
    if (code === "") {
      // Asked for as its own answer rather than as an error. The password was
      // right, so this is a step, not a failure -- and it is not recorded as
      // one, or opening the sign-in page twice would count against them.
      res.status(401).json({
        error: "code_required",
        detail: "Enter the six-digit code from your authenticator app.",
      });
      return;
    }
    // A recovery code counts, and is spent.
    //
    // Somebody whose phone is lost or wiped has no other way back in, and
    // "ask whoever runs the install" is not an answer on a system where that
    // person may be asleep in another timezone. Single use, because a
    // recovery code that survives being used is a password with a shorter
    // name -- so it is removed from the stored list before the session is
    // issued, and the removal is saved whatever happens next.
    const digest = recoveryDigest(code);
    const stored = user.two_factor.recovery_sha ?? [];
    const spent = stored.includes(digest);

    const step = spent ? null : verifyCodeStep(user.two_factor.secret, code);
    if (!spent && step === null) {
      recordFailure(subject, ip);
      console.log(`[auth] ${user.username} gave a wrong two-step code from ${ip}`);
      res.status(401).json({
        error: "bad_code",
        detail:
          "That code is not right. Codes change every 30 seconds — try the current one, " +
          "or use one of your recovery codes.",
      });
      return;
    }

    // A right code that was already used this window is a replay, not a
    // sign-in. Refused with the same answer as a wrong code, and logged as
    // what it is.
    if (step !== null && isReplay(user.two_factor.last_used_step, step)) {
      recordFailure(subject, ip);
      console.log(`[auth] ${user.username} replayed a two-step code from ${ip}`);
      res.status(401).json({
        error: "bad_code",
        detail: "That code has already been used. Wait for the next one from your authenticator app.",
      });
      return;
    }
    if (step !== null) {
      user.two_factor.last_used_step = step;
      await saveUsers(file);
    }

    if (spent) {
      user.two_factor.recovery_sha = stored.filter((s) => s !== digest);
      await saveUsers(file);
      // Logged, because using one is a real event: it means their phone is
      // gone, and how many are left decides whether they can do it again.
      console.log(
        `[auth] ${user.username} signed in with a recovery code; ` +
          `${String(user.two_factor.recovery_sha.length)} left`,
      );
    }
  }

  clearFailures(subject);

  // The password was right, and the address has still not been confirmed.
  //
  // Refused AFTER the password check, never before: answering "confirm your
  // address" to a wrong password would say that the username exists, which is
  // exactly what the throwaway hash above is there to prevent. By this line the
  // person has already proved they own the account.
  //
  // Only `pending` refuses. An account with no verification record predates
  // this or was made by an administrator, and both keep working.
  if (user.email_verify?.pending === true) {
    console.log(`[auth] ${user.username} signed in correctly but has not confirmed their address`);
    res.status(403).json({
      error: "email_unconfirmed",
      detail:
        "Your password is right. Open the link in the confirmation email to finish setting up " +
        "your account — it was sent when you signed up.",
      // So the screen can offer to send another without asking again for
      // something they have already typed correctly.
      username: user.username,
    });
    return;
  }

  setSessionCookie(req, res, user);
  res.json({ user: publicUser(user) });
}

/**
 * Confirm an address from the link in the mail.
 *
 * No session: the whole point is that somebody who cannot sign in yet can
 * complete this. The token is the credential, it is single-use, and it is
 * compared against a digest in constant time.
 */
export async function postVerifyEmail(req: Request, res: Response): Promise<void> {
  const b = body(req);
  const username = str(b.username).toLowerCase();
  const token = str(b.token);

  const file = await loadUsers();
  const user = findUser(file, username);

  // One answer for a wrong token, an expired one, and an account that does not
  // exist. This endpoint needs no session, so a distinguishable refusal makes it
  // an account-existence oracle -- the same rule the reset redemption follows.
  const bad = (): void => {
    res.status(403).json({
      error: "bad_verification",
      detail:
        "That confirmation link is not valid any more. Sign in and ask for another — they " +
        "last a day.",
    });
  };

  if (!user || user.email_verify === undefined) return bad();
  if (!verifyTokenMatches(user.email_verify.token_sha, token)) return bad();
  if (!verifyStillLive(user.email_verify.sent_at)) return bad();

  user.email_verify = { pending: false, verified_at: new Date().toISOString() };
  await saveUsers(file);
  console.log(`[auth] ${user.username} confirmed their address`);

  // Signed in on the spot. They have just proved they can read the address and
  // they chose the password minutes ago; a login form here reads as the
  // confirmation not having worked.
  setSessionCookie(req, res, user);
  res.json({ user: publicUser(user) });
}

/**
 * Send the confirmation again.
 *
 * Without this, a confirmation that does not arrive is permanent: the account
 * exists, it holds the username, and it can never be signed in to. Every
 * ordinary reason for a mail to go missing — a delay, a spam folder, a deleted
 * message, a provider refusing the recipient — becomes an account somebody has
 * to ask an administrator to delete before they can try again under a name they
 * already chose.
 *
 * **The password is required**, which is what makes this safe to leave open. It
 * proves the asker owns the account, so this cannot be used to discover whether
 * a username exists, and it cannot be pointed at somebody else's address to
 * make mail arrive there. A wrong password answers exactly as a wrong password
 * does at sign-in.
 */
export async function postResendVerification(req: Request, res: Response): Promise<void> {
  const b = body(req);
  const typed = normaliseLogin(str(b.email) || str(b.username));
  const password = typeof b.password === "string" ? b.password : "";
  const ip = clientAddress(req);

  const file = await loadUsers();
  const user = findUserByLogin(file, typed);
  const subject = loginSubject(user, typed);

  // This takes a password, so it is a sign-in attempt in everything but name
  // and shares the sign-in budget. It recorded failures against that budget
  // but never read the verdict, which made it a second door for guessing a
  // password that the lockout on the first door did not cover.
  const throttle = verdict(subject, ip);
  if (throttle.blocked) {
    res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
    res.status(429).json({
      error: "too_many_attempts",
      locked_out: throttle.lockedOut,
      detail: "Too many wrong passwords. Wait a while before trying again.",
    });
    return;
  }

  // The same constant-time shape the sign-in uses: a throwaway hash so an
  // absent username costs what a present one does.
  const stored =
    user?.password ?? (await hashPassword(`absent-${randomBytes(8).toString("hex")}`));
  const ok = await verifyPassword(stored, password);
  if (!user || !ok) {
    recordFailure(subject, ip);
    if (throttle.delayMs > 0) await pause(throttle.delayMs);
    res.status(401).json({ error: "bad_credentials", detail: "Those details do not match an account." });
    return;
  }

  // Already confirmed. Said plainly rather than sending another: a second link
  // for an account that needs none is a message somebody has to work out.
  if (user.email_verify?.pending !== true) {
    res.json({ ok: true, already_confirmed: true, detail: "That address is already confirmed. Sign in as usual." });
    return;
  }

  const to = user.email ?? user.notify?.email ?? "";
  if (to === "") {
    res.status(409).json({
      error: "no_address",
      detail: "There is no email address on this account, so nothing can be sent. Ask whoever runs this installation.",
    });
    return;
  }

  // A new token, replacing the old one. Re-sending the same secret would mean a
  // link from a mailbox somebody else can read stays live for as long as the
  // account is unconfirmed.
  const { token, sha } = mintVerifyToken();
  user.email_verify = { pending: true, token_sha: sha, sent_at: new Date().toISOString() };
  await saveUsers(file);

  const base = (process.env.SEEKER_PUBLIC_URL ?? "http://localhost:8082").replace(/\/+$/, "");
  const link = `${base}/#/verify?token=${encodeURIComponent(token)}&u=${encodeURIComponent(user.username)}`;
  const message = verifyMail(user.display_name, link, token);
  const problem = await sendMail({ to, subject: message.subject, body: message.body });

  // Told, for the same reason the signup is: they have just proved they own
  // this account, so its address is not news to them, and a silent failure
  // leaves them waiting for something that is never coming.
  if (problem !== null) {
    console.error(`[auth] could not resend a confirmation to ${user.username}: ${problem}`);
    res.status(502).json({ error: "send_failed", detail: problem });
    return;
  }
  console.log(`[auth] confirmation resent to ${user.username}`);
  res.json({ ok: true, already_confirmed: false });
}

export function postLogout(req: Request, res: Response): void {
  // The cookie is refused from here on, not merely forgotten by this browser.
  // See the note on revoked sessions in auth.ts.
  revokeSession(sessionValue(req));
  clearSessionCookie(res);
  res.json({ ok: true });
}

// ---------------------------------------------------------------------------
// Viewing as somebody else
// ---------------------------------------------------------------------------

/**
 * Start viewing the dashboard as another account.
 *
 * `requireAdmin` refuses a caller who is already impersonating, so this cannot
 * nest and there is never a chain to unwind — you are yourself, or you are
 * looking at exactly one other account.
 *
 * The refusals are deliberately specific. An administrator asking to view an
 * account that does not exist has mistyped a username, and telling them so is
 * not a disclosure: they can already list every account on the install.
 */
export async function postImpersonate(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const b = body(req);
  const username = str(b.username).toLowerCase();
  const file = await loadUsers();
  const target = findUser(file, username);

  if (!target) {
    res.status(404).json({ error: "no_such_user", detail: `No account called "${username}".` });
    return;
  }
  if (target.id === admin.id) {
    res.status(400).json({
      error: "cannot_view_self",
      detail: "That is your own account. You are already looking at it.",
    });
    return;
  }

  // Printed as well as returned. The dashboard banner tells whoever is at the
  // keyboard; this line is what remains afterwards, and it is the record the
  // person being viewed would want to exist.
  console.log(`[auth] ${admin.username} started viewing as ${target.username}`);

  setImpersonationCookie(req, res, admin, target);
  res.json({ viewing: publicUser(target), until_minutes: 60 });
}

/**
 * Stop, and go back to being yourself.
 *
 * Deliberately idempotent and deliberately not admin-gated: clearing a cookie
 * that is already absent is a no-op, and a caller whose admin flag was revoked
 * mid-session must still be able to get out of the view they are stuck in.
 */
export function deleteImpersonate(req: AuthedRequest, res: Response): void {
  const principal = req.principal;
  if (principal?.kind === "user" && principal.impersonator) {
    console.log(
      `[auth] ${principal.impersonator.username} stopped viewing as ${principal.user.username}`,
    );
  }
  clearImpersonationCookie(res);
  res.json({ ok: true });
}

/**
 * Read the caller's own notification preferences.
 *
 * Their own, always. There is no `?username=` and none may be added: whether
 * somebody wants mail, and at which address, is theirs, and an administrator who
 * needed to see it would be reading a personal detail that has nothing to do
 * with administering profiles. Impersonation reads it as the impersonated
 * account does, which is the point of impersonation and is read-only by method.
 */
/**
 * Record that this account has seen the welcome.
 *
 * Write-only and idempotent. There is deliberately no way to un-see it from the
 * app: a greeting that can be re-armed is a greeting somebody will re-arm by
 * accident, and the three things it says are all on Setup permanently anyway.
 */
export async function postWelcomed(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (principal === undefined || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const file = await loadUsers();
  const user = findUserById(file, principal.user.id);
  if (user === null) {
    res.status(404).json({ error: "no_such_account" });
    return;
  }
  if (user.welcomed_at === undefined) {
    user.welcomed_at = new Date().toISOString();
    await saveUsers(file);
  }
  res.json({ welcomed: true });
}

export async function getNotifications(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const prefs = coerceNotify(principal.user.notify) ?? { signals: false, email: null };
  res.json({
    signals: prefs.signals,
    email: prefs.email,
    last_notified: prefs.last_notified ?? null,
    // Whether this host can actually send. Reported rather than implied, for the
    // same reason the settings page says which API key is in force: an opt-in
    // that silently does nothing is worse than one that says it is waiting.
    transport_configured: mailConfigured(),
  });
}

/**
 * Set them. Two fields, both the caller's own.
 *
 * `last_notified` is deliberately not settable. It is a record of what was
 * delivered, written only by the sender and only after a send succeeded;
 * accepting it here would let a client mark mail as sent that never went, which
 * is the one way this feature can silently stop working.
 */
export async function putNotifications(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }

  const b = body(req);
  const wantsSignals = b.signals === true;
  const rawEmail = typeof b.email === "string" ? b.email.trim() : "";

  // An address that is not an address is refused rather than stored. A digest
  // that fails to send every night is indistinguishable from a quiet mailbox,
  // which is exactly the failure this feature exists to remove.
  if (rawEmail !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    res.status(400).json({ error: "bad_address", detail: "That does not look like an email address." });
    return;
  }
  if (wantsSignals && rawEmail === "") {
    res.status(400).json({
      error: "address_required",
      detail: "Turning notifications on needs an address to send them to.",
    });
    return;
  }

  const file = await loadUsers();
  const stored = file.users.find((u) => u.id === principal.user.id);
  if (stored === undefined) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }

  const existing = coerceNotify(stored.notify) ?? { signals: false, email: null };
  stored.notify = {
    signals: wantsSignals,
    email: rawEmail === "" ? null : rawEmail,
    // Carried, never reset. Turning notifications off and on again must not
    // resend a fortnight of rejections.
    ...(existing.last_notified === undefined ? {} : { last_notified: existing.last_notified }),
  };
  await saveUsers(file);

  res.json({
    signals: stored.notify.signals,
    email: stored.notify.email,
    last_notified: stored.notify.last_notified ?? null,
    transport_configured: mailConfigured(),
  });
}

export async function postPassword(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  if (principal.via === "token") {
    // A personal access token is for the MCP server. Letting it change the
    // password would make a token that leaks equivalent to full account
    // takeover, rather than to read and write access that can be revoked.
    res.status(403).json({
      error: "session_required",
      detail: "Changing a password needs a signed-in browser session, not an access token.",
    });
    return;
  }

  const b = body(req);
  const next = typeof b.new_password === "string" ? b.new_password : "";
  const current = typeof b.current_password === "string" ? b.current_password : "";

  const problem = passwordProblem(next);
  if (problem) {
    res.status(400).json({ error: "weak_password", detail: problem });
    return;
  }

  const file = await loadUsers();
  const user = findUserById(file, principal.user.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }

  // An account flagged must_change_password skips the current-password check,
  // because the whole point of the flag is that the current password is one an
  // administrator chose and the account holder may have been sent it out of
  // band. Every other change proves the old one.
  if (!user.must_change_password && !(await verifyPassword(user.password, current))) {
    res.status(403).json({
      error: "bad_credentials",
      detail: "That is not your current password.",
    });
    return;
  }

  user.password = await hashPassword(next);
  user.must_change_password = false;
  user.password_changed_at = new Date().toISOString();
  await saveUsers(file);

  // Every other session for this user is now invalid, because the change
  // timestamp is inside the signature. Re-issue this one so the person who just
  // changed it is not signed out by their own action.
  setSessionCookie(req, res, user);
  res.json({ user: publicUser(user) });
}

// ---------------------------------------------------------------------------
// Personal access tokens
// ---------------------------------------------------------------------------

export async function listTokens(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  res.json({
    tokens: principal.user.tokens.map((t) => ({
      id: t.id,
      name: t.name,
      created_at: t.created_at,
      last_used_at: t.last_used_at ?? null,
    })),
  });
}

export async function createToken(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  if (principal.via === "token") {
    res.status(403).json({
      error: "session_required",
      detail: "Creating an access token needs a signed-in browser session.",
    });
    return;
  }

  const name = str(body(req).name) || "Claude";
  if (name.length > 60) {
    res.status(400).json({ error: "bad_name", detail: "Keep the label under 60 characters." });
    return;
  }

  const file = await loadUsers();
  const user = findUserById(file, principal.user.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }
  if (user.tokens.length >= 10) {
    res.status(400).json({
      error: "too_many_tokens",
      detail: "Ten is the limit. Remove one you no longer use.",
    });
    return;
  }

  const minted = mintToken();
  user.tokens.push({
    id: minted.id,
    name,
    hash: minted.hash,
    created_at: new Date().toISOString(),
  });
  await saveUsers(file);

  // The only time the token is ever returned. There is no endpoint that reads it
  // back and none may be added — see the file header.
  res.status(201).json({
    id: minted.id,
    name,
    token: minted.plain,
    note: "Copy this now. It is not shown again and cannot be recovered — only replaced.",
  });
}

export async function deleteToken(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  const id = req.params.id;
  const file = await loadUsers();
  const user = findUserById(file, principal.user.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }
  const before = user.tokens.length;
  user.tokens = user.tokens.filter((t) => t.id !== id);
  if (user.tokens.length === before) {
    res.status(404).json({ error: "no_such_token" });
    return;
  }
  await saveUsers(file);
  res.json({ ok: true });
}

// ---------------------------------------------------------------------------
// The audit trail
// ---------------------------------------------------------------------------

/**
 * Every request made by a principal reading a profile its account does not own.
 *
 * Administrator only, because it names who looked at whom across the whole
 * install. The account holder's own view of it is `getViewedMe` below and is
 * deliberately not gated.
 */
export async function getAudit(req: AuthedRequest, res: Response): Promise<void> {
  if (!requireAdmin(req, res)) return;
  res.json({ entries: await readRecent(300) });
}

/**
 * When this account was viewed by an administrator, and by whom.
 *
 * Open to the account holder, which is the whole point. `docs/multi-user.md`
 * recorded that the person being viewed is not notified, and that the banner and
 * the log are aimed at the person doing it rather than the person it happens to.
 * This is the other half: they can see it themselves, without asking the person
 * who looked.
 *
 * Refused while impersonating, like everything else — an administrator viewing
 * an account should not be reading that account's record of being viewed.
 */
export async function getViewedMe(req: AuthedRequest, res: Response): Promise<void> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in" });
    return;
  }
  res.json({ sessions: await viewingSessions(principal.user.username) });
}

// ---------------------------------------------------------------------------
// Administering accounts
// ---------------------------------------------------------------------------

export async function listUsers(req: AuthedRequest, res: Response): Promise<void> {
  if (!requireAdmin(req, res)) return;
  const file = await loadUsers();
  const profiles = (await listProfiles()).map((p) => p.slug);
  res.json({
    // `publicUser` plus the address they supplied.
    //
    // Added here rather than to `publicUser` itself, which is also returned in
    // the session payload, for the impersonator, and for the account being
    // impersonated. Widening the disclosure to three more places to save a map
    // is the wrong trade for somebody's email address.
    //
    // No dates and no activity beside it, deliberately. This is an address book
    // for helping somebody or writing to them, not a record of who has been
    // using the thing -- and nothing anywhere records a last-seen time, so
    // there is none to show even if the screen wanted one.
    users: file.users.map((u) => {
      // `created_at` is dropped rather than merely not rendered.
      //
      // The table never painted it, so it looked absent -- and the payload
      // carried every account's signup date to the administrator's browser
      // anyway. "The screen does not show it" and "the screen cannot show it"
      // are different claims, and the privacy notice makes the second one.
      //
      // The answer to what this page shows was "no activity", and a timestamp
      // sitting one devtools tab away is not that.
      const { created_at: _signedUpAt, ...rest } = publicUser(u);
      return { ...rest, notify_email: u.notify?.email ?? null };
    }),
    // Which profiles exist on disk, so the admin screen can offer them rather
    // than making somebody type a slug. Listing them is not granting them.
    profiles,
    // Current sign-in failure counters. Nobody can react to attempts nobody can
    // see, and a run of failures against a real username is the one thing in
    // here worth a person's attention.
    sign_in_failures: recentFailures(),
  });
}

/**
 * Create an account, and optionally scaffold the profile that goes with it.
 *
 * The two are separate acts and both are recorded: `profile-new.ts` writes the
 * USER.md template, and the slug is then added to this user's `profiles` list.
 * Scaffolding without granting would leave a profile nobody can open; granting
 * without scaffolding is legal and is how an existing profile is handed over.
 */
export async function createUser(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const b = body(req);
  const username = str(b.username).toLowerCase();
  const displayName = str(b.display_name) || username;
  const password = typeof b.password === "string" ? b.password : "";

  if (!USERNAME_PATTERN.test(username)) {
    res.status(400).json({
      error: "bad_username",
      detail: "Usernames are 2-32 characters: lowercase letters, digits, dot, dash, underscore.",
    });
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    res.status(400).json({ error: "weak_password", detail: problem });
    return;
  }

  const file = await loadUsers();
  if (findUser(file, username)) {
    res.status(409).json({ error: "username_taken", detail: `${username} already exists.` });
    return;
  }

  const grants: string[] = Array.isArray(b.profiles)
    ? b.profiles.filter((s): s is string => typeof s === "string")
    : [];

  // Optionally scaffold a fresh profile for them.
  const scaffold = b.create_profile;
  let scaffoldOutput: string | null = null;
  if (typeof scaffold === "object" && scaffold !== null && !Array.isArray(scaffold)) {
    const s = scaffold as Record<string, unknown>;
    const slug = str(s.slug).toLowerCase();
    const name = str(s.name) || displayName;
    const discipline = str(s.discipline);

    if (!profileDirs(slug)) {
      res.status(400).json({ error: "bad_slug", detail: `"${slug}" is not a usable profile slug.` });
      return;
    }
    if (!isSafeProfileText(name) || !isSafeProfileText(discipline)) {
      res.status(400).json({
        error: "bad_profile_text",
        detail:
          "The name and discipline may use letters, digits, spaces and , . ' ( ) / - only, " +
          "up to 80 characters.",
      });
      return;
    }
    const existing = (await listProfiles()).some((p) => p.slug === slug);
    if (existing) {
      res.status(409).json({
        error: "profile_exists",
        detail:
          `profiles/${slug} already exists. profile-new refuses to touch a directory that is ` +
          `already there, because a profile is somebody's own record. Grant the existing slug ` +
          `instead, or pick another.`,
      });
      return;
    }

    const run = await scaffoldProfile(slug, name, discipline);
    if (!run.ok) {
      res.status(500).json({ error: "scaffold_failed", detail: run.output.slice(0, 600) });
      return;
    }
    scaffoldOutput = run.output.slice(0, 2000);
    if (!grants.includes(slug)) grants.push(slug);
  }

  const now = new Date().toISOString();
  const user: StoredUser = {
    id: newId("usr"),
    username,
    display_name: displayName,
    profiles: grants,
    admin: b.admin === true,
    password: await hashPassword(password),
    // An administrator chose this password, so two people know it. It is a way
    // in, not the account's password, and nothing else works until it changes.
    must_change_password: true,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  };
  file.users.push(user);
  await saveUsers(file);

  console.log(`[auth] ${admin.username} created account ${username} (profiles: ${grants.join(", ") || "none"})`);
  res.status(201).json({ user: publicUser(user), scaffold: scaffoldOutput });
}

export async function patchUser(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const file = await loadUsers();
  const user = findUserById(file, req.params.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }

  const b = body(req);

  if (Array.isArray(b.profiles)) {
    const slugs = b.profiles.filter((s): s is string => typeof s === "string");
    for (const slug of slugs) {
      if (!profileDirs(slug)) {
        res.status(400).json({ error: "bad_slug", detail: `"${slug}" is not a usable profile slug.` });
        return;
      }
    }
    user.profiles = [...new Set(slugs)];
  }

  if (typeof b.display_name === "string" && b.display_name.trim() !== "") {
    user.display_name = b.display_name.trim();
  }

  if (typeof b.admin === "boolean") {
    // Removing the last administrator would leave an install nobody can add an
    // account to, recoverable only by editing users.json on the host. Refusing
    // is cheaper than that, and it is the same shape as the delete guard below.
    if (!b.admin && user.admin && file.users.filter((u) => u.admin).length === 1) {
      res.status(400).json({
        error: "last_admin",
        detail: "That is the only administrator. Promote somebody else first.",
      });
      return;
    }
    user.admin = b.admin;
  }

  await saveUsers(file);
  res.json({ user: publicUser(user) });
}

/**
 * Mint a single-use code so somebody can set their OWN password.
 *
 * The administrator sends it over whatever chat app they were going to use
 * anyway. The difference from setting a temporary password is not cryptographic:
 * it is that what stays in the chat log afterwards is a string that stopped
 * working the moment it was used, and that the administrator never learns the
 * password.
 *
 * Returned once, to the administrator, and never stored anywhere it can be read
 * back — the same posture as an access token and the API key.
 */
export async function createResetCode(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const file = await loadUsers();
  const user = findUserById(file, req.params.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }

  const { code, expiresInMinutes } = mintResetCode(user.id);
  console.log(`[auth] ${admin.username} minted a reset code for ${user.username}`);
  res.status(201).json({
    username: user.username,
    code,
    expires_in_minutes: expiresInMinutes,
  });
}

/**
 * Redeem a reset code and set a password.
 *
 * Open, because somebody who cannot sign in cannot authenticate to ask. The code
 * is the whole credential, which is why it is single-use, short-lived, compared
 * in constant time, and refused identically for an unknown username.
 *
 * The code is consumed only after the password has been accepted. Somebody who
 * typed the code correctly and chose a password that was too short should not
 * have to go and ask for another code.
 *
 * `must_change_password` is NOT set: they chose this password themselves, and
 * nobody else knows it. That flag exists for the case where an administrator
 * picked one.
 */
export async function redeemResetCode(req: Request, res: Response): Promise<void> {
  const b = body(req);
  const username = str(b.username).toLowerCase();
  const code = str(b.code);
  const password = typeof b.new_password === "string" ? b.new_password : "";

  const file = await loadUsers();
  // Either form. The link mailed out carries the handle, so this is prefilled
  // and works untouched -- but somebody who reached this screen from
  // "Use a reset code" is typing what they think their account is called, and
  // that is now their address.
  const user = findUserByLogin(file, username);

  // Password shape first, so a valid code is not burned by a short password.
  const problem = passwordProblem(password);
  if (problem) {
    res.status(400).json({ error: "weak_password", detail: problem });
    return;
  }

  const resetSubject = `reset:${username}`;
  const resetThrottle = verdict(resetSubject, clientAddress(req));
  if (resetThrottle.blocked) {
    res.setHeader("Retry-After", String(resetThrottle.retryAfterSeconds));
    res.status(429).json({
      error: "too_many_attempts",
      detail: "Too many wrong reset codes. Ask for a new one in a little while.",
    });
    return;
  }
  if (!checkResetCode(username, user?.id ?? null, code)) {
    // Deliberately the same answer whether the account exists, the code is
    // wrong, or the code has expired. This endpoint needs no session, so a
    // distinguishable refusal would make it an account-existence oracle.
    // Counted, so the 48-bit code cannot be guessed at line speed either.
    recordFailure(resetSubject, clientAddress(req));
    res.status(403).json({
      error: "bad_reset_code",
      detail: "That reset code is not valid. Ask for a new one — they last thirty minutes.",
    });
    return;
  }
  if (!user) {
    res.status(403).json({ error: "bad_reset_code" });
    return;
  }

  user.password = await hashPassword(password);
  user.must_change_password = false;
  user.password_changed_at = new Date().toISOString();
  // Access tokens survive, exactly as they do for an administrator reset. A
  // password reset is somebody getting back in, not a compromise response, and
  // silently breaking their Claude setup would be a surprise.
  await saveUsers(file);
  consumeResetCode(user.id);

  // Ends the lockout, because the sign-in screen says it does.
  //
  // Somebody who proved they can read the account's mail and chose a new
  // password is not the person the failure counter was accumulated against, and
  // making them serve out a pause anyway would be a refusal with no subject. The
  // address counter is deliberately left alone, exactly as a successful sign-in
  // leaves it: one account recovering must not refill a shared budget.
  // `loginSubject`, not the username -- the sign-in path counts failures
  // against the account id now, so clearing by name would clear a bucket
  // nothing writes to and leave the real lockout in place. The screen says a
  // reset ends the pause, so it has to.
  clearFailures(loginSubject(user, user.username));

  console.log(`[auth] ${user.username} set a new password with a reset code`);
  setSessionCookie(req, res, user);
  res.json({ user: publicUser(user) });
}

export async function resetUserPassword(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const password = typeof body(req).password === "string" ? (body(req).password as string) : "";
  const problem = passwordProblem(password);
  if (problem) {
    res.status(400).json({ error: "weak_password", detail: problem });
    return;
  }

  const file = await loadUsers();
  const user = findUserById(file, req.params.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }

  user.password = await hashPassword(password);
  user.must_change_password = true;
  user.password_changed_at = new Date().toISOString();
  // Their access tokens keep working. A password reset is an administrator
  // helping somebody back in, not a compromise response; revoking the MCP token
  // as a side effect would silently break their Claude setup with nothing on
  // screen to explain it. Removing a token is its own act.
  await saveUsers(file);

  console.log(`[auth] ${admin.username} reset the password for ${user.username}`);
  res.json({ user: publicUser(user) });
}

export async function deleteUser(req: AuthedRequest, res: Response): Promise<void> {
  const admin = requireAdmin(req, res);
  if (!admin) return;

  const file = await loadUsers();
  const user = findUserById(file, req.params.id);
  if (!user) {
    res.status(404).json({ error: "no_such_user" });
    return;
  }
  if (user.id === admin.id) {
    res.status(400).json({
      error: "cannot_delete_self",
      detail: "Removing your own account from the screen you are using would lock you out.",
    });
    return;
  }
  if (user.admin && file.users.filter((u) => u.admin).length === 1) {
    res.status(400).json({
      error: "last_admin",
      detail: "That is the only administrator.",
    });
    return;
  }

  file.users = file.users.filter((u) => u.id !== user.id);
  await saveUsers(file);

  // Their profile directory and sync output are untouched, deliberately. This
  // removes an account, and deleting somebody's employment history as a side
  // effect of removing their login would be irreversible and unasked for. The
  // directories are removed on the host, by a person, or granted to somebody
  // else.
  console.log(
    `[auth] ${admin.username} removed account ${user.username}. ` +
      `profiles/${user.profiles.join(", ") || "(none)"} left on disk.`,
  );
  res.json({ ok: true, profiles_left_on_disk: user.profiles });
}

/** Printed at startup while the install has no accounts. */
export async function logBootstrapNotice(): Promise<void> {
  if (!(await bootstrapRequired())) return;
  console.log("");
  console.log("  ┌──────────────────────────────────────────────────────────┐");
  console.log("  │  No accounts yet. Open the dashboard to create the first. │");
  console.log(`  │  First-run code: ${BOOTSTRAP_CODE}                                  │`);
  console.log("  │  It changes every restart.                                │");
  console.log("  └──────────────────────────────────────────────────────────┘");
  console.log("");
}

export type { UsersFile };
