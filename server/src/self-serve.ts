// The two things somebody with no account, or no way into theirs, can do alone.
//
// Both are reachable without a session, from the open internet, by anybody who
// knows the hostname. That is the point of them and it is also the whole risk,
// so the reasoning for each refusal is written down rather than left in the
// shape of the code.
//
// ## Registration is off unless the host says otherwise
//
// `SEEKER_OPEN_REGISTRATION` must be set to `1`, `true`, `on` or `yes`. Absent
// means closed.
//
// This is the rule CLAUDE.md states for `modelAccess`, applied in the direction
// it usually points: an absent field defaulting to the permissive value is how a
// control switches itself off quietly. An install that clones this repository
// and binds 8082 to `0.0.0.0` on a shared network should not discover that
// anybody who found the port has an account.
//
// It is an environment variable rather than a field in `config/seeker.json`
// deliberately, and the reason is mechanical: `deploy-pi.mjs` excludes
// `config/`, so a flag living there is set on the workstation and absent on the
// host that actually serves the site -- which would present as the Register link
// simply not appearing, with nothing anywhere saying why.
//
// ## Registration creates a profile, because an account without one can do nothing
//
// A self-registered account owns no profile. `scaffoldProfile` is otherwise
// administrator-only, so without this the new account lands on "Nothing here
// yet" and stays there until somebody with a terminal notices. That is not a
// signup, it is a waiting list with no queue.
//
// The cost is a child process spawned by an unauthenticated request, which is
// why the rate limit below bounds spawns rather than accounts.
//
// ## Neither endpoint may reveal whether an account exists
//
// A forgotten-password form that answers differently for a real username is a
// username oracle, and on this install a username maps to one person's entire
// employment history. So every outcome -- no such account, no address on file,
// transport broken, mail sent -- produces the same status, the same body, and
// roughly the same time. The send is not awaited for exactly that reason.
//
// The consequence is that a real failure is invisible to the person in front of
// it, so every branch is logged with its reason. The log is the only place the
// difference exists, and that is deliberate.

import type { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import {
  findUser,
  hashPassword,
  loadUsers,
  passwordProblem,
  saveUsers,
  setSessionCookie,
  type StoredUser,
  emailOwner,
} from "./auth.js";
import { CONSENT_TEXT, CONSENT_VERSION, consentDigest } from "./invites.js";
import { mailConfigured, sendMail } from "./mail.js";
import { existsSync } from "node:fs";
import { profileDirs, profileRoot } from "./profiles.js";
import { scaffoldProfile } from "./pipeline-run.js";
import { mintResetCode } from "./reset-codes.js";
import { emailProblem, mintVerifyToken, verifyMail } from "./verify-email.js";
import { clientAddress, recordFailure, verdict } from "./throttle.js";

function body(req: Request): Record<string, unknown> {
  const raw: unknown = req.body;
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const TRUTHY = new Set(["1", "true", "on", "yes"]);

export function registrationOpen(): boolean {
  return TRUTHY.has((process.env.SEEKER_OPEN_REGISTRATION ?? "").trim().toLowerCase());
}

/**
 * Whether a signup can actually be completed here: the flag is on AND this
 * host can send mail. A new account must confirm its address before it can
 * sign in, and on a host with no transport that confirmation is never sent --
 * the person is told "open the link in the email", and there is no email. That
 * was reproduced on 24 September 2026. A Register link that leads there is the
 * control that does nothing, so the flag alone is not enough to draw it.
 */
export function registrationAvailable(): boolean {
  return registrationOpen() && mailConfigured();
}

/**
 * What the sign-in screen is allowed to offer.
 *
 * Sent unauthenticated, and neither field is a secret: they say what this
 * install can do, not who is on it. The screen needs them because a Register
 * link on an install with registration closed, or a Forgot-password link on one
 * with no way to send mail, is a control that does nothing -- the same defect as
 * the "Open Setup" button that re-rendered its own screen, and it reads to
 * somebody who has never seen this as the product being broken.
 */
export function selfServeCapabilities(): { registration_open: boolean; mail_configured: boolean } {
  return { registration_open: registrationAvailable(), mail_configured: mailConfigured() };
}

/**
 * A separate budget from the sign-in throttle, sharing its machinery.
 *
 * `verdict` and `recordFailure` key on the strings handed to them, and the
 * sign-in path passes the bare username. Passing the bare username here too
 * would mean an anonymous request loop against a known username exhausts that
 * account's SIGN-IN budget and locks a real person out -- an account-targeted
 * denial of service reachable from the open internet with no credential at all.
 *
 * Prefixing both keys puts these endpoints in their own namespace. The address
 * key is prefixed as well, so a burst of registrations cannot lock the same
 * address out of signing in either.
 */
function scopedVerdict(scope: string, subject: string, ip: string): ReturnType<typeof verdict> {
  return verdict(`${scope}:${subject}`, `${scope}:${ip}`);
}

function scopedFailure(scope: string, subject: string, ip: string): void {
  recordFailure(`${scope}:${subject}`, `${scope}:${ip}`);
}

/**
 * A profile slug from a username.
 *
 * Derived by stripping rather than by assuming they are the same shape, because
 * they are not: a username may contain dots and a slug may not. `profileDirs` is
 * then asked whether the result is usable, rather than the slug regex being
 * reimplemented here -- one answer to "is this slug safe", in the function that
 * already owns it.
 */
/**
 * A free internal handle for somebody who only gave an address.
 *
 * Signing in is by email; this is the name the account is known by on disk. It
 * still exists because it is the profile directory -- `profiles/<slug>/` holds
 * a USER.md and `sync/<slug>/` holds an append-only submission ledger, and
 * renaming those is the one irreversible operation here whose failure mode is
 * applying to an employer twice. So the handle stays; it is simply no longer
 * something anybody types.
 *
 * The **local part** is used, not the whole address. `slugFromUsername` strips
 * everything outside [a-z0-9_-], so an address would become `dan-gmail-com`:
 * a directory name carrying somebody's mail provider for no reason, and one
 * that reads as nonsense in every log line and every `--profile` argument.
 *
 * Collisions are ordinary -- two people at different domains share a local part
 * often -- so this counts up until it finds one that is free. Free means all
 * three of:
 *
 *   - no account has that username
 *   - no account owns that profile slug
 *   - **no directory of that name is already on disk**
 *
 * The third is not redundant with the second. `profileDirs` returning non-null
 * says the slug is a legal name, never that it is unclaimed, and a directory
 * whose account was removed still holds that person's career record -- CLAUDE.md
 * is explicit that removing an account never deletes a profile. Handing that
 * folder to a stranger because no account currently points at it is the exact
 * cross-profile leak the ownership rules exist to prevent.
 */
export function handleFromEmail(
  email: string,
  taken: (candidate: string) => boolean,
): string | null {
  const local = email.split("@")[0] ?? "";
  const base = slugFromUsername(local);
  if (base === null) return null;

  for (let n = 1; n <= 200; n += 1) {
    const candidate = n === 1 ? base : `${base}-${String(n)}`;
    if (slugFromUsername(candidate) === null) continue;
    if (!taken(candidate)) return candidate;
  }
  return null;
}

export function slugFromUsername(username: string): string | null {
  const stripped = username
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-");
  const trimmed = stripped.replace(/^-+/, "").replace(/-+$/, "");
  if (trimmed === "") return null;
  return profileDirs(trimmed) === null ? null : trimmed;
}

/**
 * The mailbox-reading consent wording, for a signup that has no invitation.
 *
 * Open, and it holds nothing: it is the same paragraph the invite lookup already
 * serves to anybody holding a link, and the whole point of consent wording is
 * that it can be read before agreeing to it.
 *
 * The digest travels with the text so the register endpoint can refuse a form
 * that was filled in against a version this server has since moved past. That
 * refusal matters more here than on an invite, because a public signup page can
 * sit open in a tab for a week.
 */
export function getConsentText(_req: Request, res: Response): void {
  res.json({ version: CONSENT_VERSION, sha: consentDigest(), text: CONSENT_TEXT });
}

// --- registration -------------------------------------------------------------

export async function postRegister(req: Request, res: Response): Promise<void> {
  if (!registrationAvailable()) {
    // Not 403. This endpoint is not a thing that would succeed with better
    // credentials on this install, and saying "forbidden" invites somebody to go
    // looking for the credential that would work.
    res.status(404).json({
      error: "registration_closed",
      detail:
        "This installation does not take public signups. Ask whoever runs it for an invitation link.",
    });
    return;
  }

  const ip = clientAddress(req);
  // Keyed on the address alone. There is no account yet, so there is no second
  // subject to spread the budget over -- and the thing being rationed is the
  // child process each signup spawns, which belongs to whoever asked for it.
  const throttle = scopedVerdict("register", ip, ip);
  if (throttle.blocked) {
    res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
    res.status(429).json({
      error: "too_many_attempts",
      detail:
        "Too many signups from this connection. Try again in about " +
        `${Math.ceil(throttle.retryAfterSeconds / 60)} minute(s).`,
    });
    return;
  }

  const b = body(req);

  const password = typeof b.password === "string" ? b.password : "";
  const weak = passwordProblem(password);
  if (weak !== null) {
    res.status(400).json({ error: "weak_password", detail: weak });
    return;
  }

  // Required now, where it used to be optional.
  //
  // Registration is open, so nobody has vouched for the person signing up, and
  // the address is what a password reset mails a way in to. An account with no
  // address is one nobody can ever recover; an unconfirmed one is a claim on
  // somebody else's mailbox.
  const email = str(b.email) || str(b.notify_email);
  const badEmail = emailProblem(email);
  if (badEmail !== null) {
    res.status(400).json({ error: "bad_address", detail: badEmail });
    return;
  }

  // Same rule the invite redemption applies, and it is not a formality: consent
  // is recorded against the wording that was actually on screen. A digest that
  // does not match means they agreed to some other text, and recording that
  // would be recording agreement to something nobody can produce afterwards.
  const wantsConsent = b.consent === true;
  const shown = str(b.consent_sha);
  if (wantsConsent && shown !== consentDigest()) {
    res.status(409).json({
      error: "consent_text_moved",
      detail:
        "The wording changed while this page was open, so nothing was recorded. Reload and read it again.",
    });
    return;
  }

  // Falls back to the local part of the address rather than to the handle.
  //
  // The handle is derived further down and may carry a collision suffix -- so
  // the second `dan@` to sign up would have been greeted as "dan-2" on a page
  // whose whole job is to feel like their own. The local part is what they would
  // have typed as a username anyway, and it is theirs to change from Account
  // settings the moment they are in.
  const displayName =
    str(b.display_name) !== "" ? str(b.display_name) : (email.split("@")[0] ?? email);

  // Required, and refused here rather than being discovered by `scaffoldProfile`.
  //
  // `isSafeProfileText` rejects an empty string, so a signup that omitted this
  // reached the scaffold, failed there, and came back as a 500 reading "your
  // account could not be set up" -- a server error for what is really a blank
  // field, on the one screen where somebody has no idea what to do about it.
  //
  // It is not a claim about their experience, which is why asking for it is
  // allowed at all: it seeds which jobs get searched for, and it is theirs to
  // change from Profile the moment they are in.
  const discipline = str(b.discipline);
  if (discipline === "") {
    res.status(400).json({
      error: "no_discipline",
      detail: "Say what kind of work you are looking for. A few words is enough.",
    });
    return;
  }
  if (discipline.length > 120) {
    res.status(400).json({
      error: "bad_discipline",
      detail: "Keep that to a few words -- it is a search term, not a summary.",
    });
    return;
  }

  const file = await loadUsers();

  // The address is the credential now, so two accounts cannot share one.
  //
  // This does disclose that an address is registered, and it has to: the
  // alternative is accepting a signup that can never sign in. It is the same
  // disclosure every signup form on the internet makes, and a far smaller one
  // than `/auth/forgot`, which deliberately answers identically either way --
  // there, somebody is typing an address they may not own.
  if (emailOwner(file, email) !== null) {
    scopedFailure("register", ip, ip);
    res.status(409).json({
      error: "email_taken",
      detail: "There is already an account for that address. Try signing in, or reset the password.",
    });
    return;
  }

  // Derived, never typed. See `handleFromEmail`.
  const username = handleFromEmail(email, (candidate) =>
    file.users.some(
      (u) => u.username.toLowerCase() === candidate || u.profiles.includes(candidate),
    ) || existsSync(profileRoot(candidate)),
  );
  if (username === null) {
    res.status(400).json({
      error: "bad_address",
      detail:
        "An account could not be named from that address. Use one that starts with a letter or a number.",
    });
    return;
  }
  const slug = username;

  if (file.users.some((u) => u.username.toLowerCase() === username)) {
    // A taken username is the one thing here that does leak existence, and it
    // has to: the alternative is accepting a signup that cannot work. It is the
    // same disclosure every signup form makes, and a much smaller one than the
    // reset endpoint's -- it says a username is in use rather than confirming a
    // guess about a specific person.
    scopedFailure("register", ip, ip);
    res.status(409).json({ error: "username_taken", detail: "That username is already in use." });
    return;
  }
  // The directory too. A slug whose folder exists but which no account owns is
  // somebody else's record sitting on the disk, and handing it to a stranger
  // because the username happened to be free would be the exact cross-profile
  // leak the ownership rules exist to prevent.
  if (file.users.some((u) => u.profiles.includes(slug))) {
    scopedFailure("register", ip, ip);
    res.status(409).json({ error: "username_taken", detail: "That username is already in use." });
    return;
  }

  // The address they just typed goes into their Source of Truth, not only onto
  // their account. Those are two different records: the account's is where a
  // digest is sent, and USER.md's is what an application form is answered with.
  const run = await scaffoldProfile(slug, displayName, discipline, email);
  if (!run.ok) {
    console.error(`[register] scaffold failed for ${username}: ${run.output.slice(0, 400)}`);
    res.status(500).json({
      error: "scaffold_failed",
      detail:
        "Your account could not be set up. Nothing was created -- try again, or ask whoever runs this.",
    });
    return;
  }

  const now = new Date().toISOString();
  const user: StoredUser = {
    id: `usr_${randomBytes(8).toString("hex")}`,
    username,
    display_name: displayName,
    profiles: [slug],
    // Never. Whoever runs the install grants administration deliberately, to
    // somebody they mean to grant it to. A public form cannot be that act.
    admin: false,
    password: await hashPassword(password),
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  };
  user.email = email;
  user.notify = { signals: true, email };
  // Pending until they open the link. This is the only route that sets it: an
  // invitation, or an administrator making an account, is somebody vouching for
  // the person, and a public form is not.
  const { token, sha } = mintVerifyToken();
  user.email_verify = { pending: true, token_sha: sha, sent_at: now };
  if (wantsConsent) {
    user.consent = {
      mailbox_read: { granted_at: now, version: CONSENT_VERSION, wording_sha: consentDigest() },
    };
  }

  file.users.push(user);
  await saveUsers(file);

  // A signup that succeeded counts against the address's budget exactly as a
  // refused one does. Until 29 August 2026 only refusals were recorded, so the
  // "rate limit bounds spawns" claim was untrue: eight accounts and eight
  // profile-new spawns from one address in a row, every one answered 201.
  scopedFailure("register", ip, ip);

  console.log(
    `[register] ${username} signed up from ${ip} ` +
      `(profile: ${slug}, mailbox consent: ${wantsConsent ? "granted" : "not given"})`,
  );

  // Awaited, and the outcome is told to them.
  //
  // Everywhere else here answers identically whatever happened, because those
  // endpoints take a username and a different answer would say whether it
  // exists. This one is about an address the person typed one line ago: it
  // reveals nothing they did not just supply, and hiding a delivery failure
  // would leave them refreshing a mailbox that will never receive anything.
  const base = (process.env.SEEKER_PUBLIC_URL ?? "http://localhost:8082").replace(/\/+$/, "");
  const link = `${base}/#/verify?token=${encodeURIComponent(token)}&u=${encodeURIComponent(username)}`;
  const message = verifyMail(displayName, link, token);
  const problem = await sendMail({ to: email, subject: message.subject, body: message.body });
  if (problem !== null) {
    console.error(`[register] could not send a confirmation to ${username}: ${problem}`);
  } else {
    console.log(`[register] confirmation sent to ${username}`);
  }

  // Deliberately NOT signed in. They have not shown they can read that address
  // yet, and signing them in would make confirming it a formality nobody
  // completes.
  res.status(201).json({
    username: user.username,
    profiles: user.profiles,
    mailbox_consent: wantsConsent,
    verification_sent: problem === null,
    // Named rather than reduced to false. "It could not be sent" and "it was
    // sent" need different things done next, and the provider says which.
    verification_problem: problem,
  });
}

// --- forgot password ----------------------------------------------------------

const RESET_SUBJECT = "Your Seeker password reset code";

function resetBody(displayName: string, code: string, minutes: number, url: string): string {
  return [
    `Hello ${displayName},`,
    "",
    "Somebody asked to reset the password on your Seeker account.",
    "",
    "Open this to choose a new one:",
    "",
    `    ${url}`,
    "",
    `It works once and expires in ${minutes} minutes. If your mail app has broken`,
    "the link, open Seeker, choose Forgot your password, and paste this code:",
    "",
    `    ${code}`,
    "",
    "If this was not you, nothing has changed and you can ignore this message.",
    "Your password still works and no code is needed to keep using it.",
  ].join("\n");
}

/**
 * Every address that reaches this account, lowercased.
 *
 * The lookup and the send must agree about what an account address is, and
 * for a while they did not: the lookup read `email` alone while the send fell
 * back to `notify.email`. An account holding only the second could receive a
 * reset and could never be found to be sent one -- and `/auth/forgot` answers
 * the same 200 either way by design, so the only symptom was a mailbox that
 * stayed empty. One function now answers both questions.
 */
export function addressesOf(u: StoredUser): string[] {
  return [u.email, u.notify?.email]
    .map((a) => (a ?? "").trim().toLowerCase())
    .filter((a) => a !== "");
}

/** The address a reset for this account goes to, or "" if there is none. */
function resetTo(u: StoredUser): string {
  return addressesOf(u)[0] ?? "";
}
export async function postForgot(req: Request, res: Response): Promise<void> {
  const ip = clientAddress(req);
  const username = str(body(req).username).toLowerCase();

  // The same answer for every outcome below, built once so no branch can
  // accidentally differ from another by a word.
  const sameAnswer = {
    ok: true,
    detail:
      "If that account exists and has an email address on it, a reset code is on its way. " +
      "Codes expire in 30 minutes.",
  };

  const throttle = scopedVerdict("forgot", username, ip);
  if (throttle.blocked) {
    res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
    res.status(429).json({
      error: "too_many_attempts",
      detail:
        "Too many reset requests. Try again in about " +
        `${Math.ceil(throttle.retryAfterSeconds / 60)} minute(s).`,
    });
    return;
  }
  // Recorded on every request rather than only on a miss. A hit and a miss must
  // cost the same, and a counter that only advances for unknown usernames is
  // itself an oracle -- one visible in how soon the 429 arrives.
  scopedFailure("forgot", username, ip);

  if (!mailConfigured()) {
    // The screen does not offer this when mail is unconfigured, so reaching here
    // means a hand-made request or a stale tab. Answered identically anyway: the
    // capability is already public, and branching would add a second way to
    // learn something about the install from a response body.
    console.warn(
      `[forgot] ${username || "(blank)"} asked for a reset, but this host has no mail transport`,
    );
    res.json(sameAnswer);
    return;
  }

  const file = await loadUsers();
  // By address as well as by username.
  //
  // This took a username only, which asks somebody who has forgotten their
  // password to remember a second thing they chose once. The address is what
  // they typed at signup and what the mail is going to anyway.
  //
  // Matched case-insensitively and on the account address rather than the
  // digest preference, because turning digests off must not remove the only way
  // back into an account.
  const typed = username.trim().toLowerCase();
  const byName = typed === "" ? null : findUser(file, typed);
  const byAddress =
    typed === "" || byName !== null
      ? null
      : (file.users.find((u) => addressesOf(u).includes(typed)) ?? null);
  const user = byName ?? byAddress;

  if (user === null) {
    console.log(`[forgot] no account called ${username || "(blank)"} (asked from ${ip})`);
    res.json(sameAnswer);
    return;
  }
  const to = resetTo(user);
  if (to === "") {
    // Disclosed on the form rather than discovered here, because from the
    // outside this is indistinguishable from success and would otherwise leave
    // somebody refreshing a mailbox that will never receive anything.
    console.warn(`[forgot] ${user.username} has no email address on file; nothing was sent`);
    res.json(sameAnswer);
    return;
  }

  const { code, expiresInMinutes } = mintResetCode(user.id);
  // A link straight to the form, with the code under it.
  //
  // `reset-codes.ts` avoided a token in a URL on purpose, and its reasons were
  // sound -- a link can be prefetched by a scanner and lingers in history. Both
  // are now in the mail: the link so somebody on a phone types nothing, the code
  // for when a mail client mangles the URL. They are the same secret shown two
  // ways, so the link adds no new material, and it is single-use and expires in
  // half an hour, which makes a prefetch cost a resend rather than an account.
  const base = (process.env.SEEKER_PUBLIC_URL ?? "http://localhost:8082").replace(/\/+$/, "");
  const url =
    `${base}/#/reset?code=${encodeURIComponent(code)}` +
    `&u=${encodeURIComponent(user.username)}`;

  // Not awaited. Minting a code, spawning a process and waiting for a mail
  // transport takes far longer than looking up a username that does not exist,
  // and a response time that differs by seconds is a username oracle with extra
  // steps -- the same argument the sign-in path makes with its throwaway hash.
  void sendMail({
    to,
    subject: RESET_SUBJECT,
    body: resetBody(user.display_name, code, expiresInMinutes, url),
  })
    .then((problem) => {
      if (problem === null) {
        console.log(`[forgot] reset code sent to ${user.username}`);
      } else {
        // A delivery failure is invisible to the person who asked, by design.
        // The log is the only place it exists, which is why it is an error
        // rather than a note.
        console.error(`[forgot] could not send a reset code to ${user.username}: ${problem}`);
      }
    })
    .catch((err: unknown) => {
      console.error(
        `[forgot] sending threw for ${user.username}: ${err instanceof Error ? err.message : err}`,
      );
    });

  res.json(sameAnswer);
}
