// Somebody's own account: their name, their addresses, and what reads them.
//
// ## Why this is separate from the Profile page
//
// `#/profile` is the *career* record -- the Source of Truth, what they are
// looking for, the documents they have uploaded. This is the login: the name on
// it, the password, the addresses employers write to. They were one page, and
// the join was confusing in a specific way rather than merely untidy, because
// the two have opposite rules. Everything on the career page is a claim about
// somebody's history and is governed by guardrails 1-8. Nothing here is a claim
// about anything; it is the account.
//
// ## No credential is stored here, and none may be added
//
// Reading a mailbox needs one. It lives in the Himalaya configuration on
// whichever machine does the reading -- the operator's host for their own
// profile, a person's own computer for theirs -- and never in `users.json`.
//
// `gmail.ts` states the rule this must not break: collecting other people's app
// passwords is "the one option ruled out", because it would store somebody
// else's mailbox credential on a Raspberry Pi and grant access to their whole
// inbox. That reasoning is about storing them *here*, on a machine somebody else
// owns and administers. It is untouched by a password a person pastes into an
// app running on their own laptop, which is exactly what the operator already
// does for himself with a `chmod 600` file.
//
// **The check that discriminates: no code path may carry an app password to
// this server.** If one ever does, this comment is wrong and the rule above has
// been broken rather than reasoned around.
//
// ## `track` is a request, and being read is a fact
//
// They are reported as two different things, deliberately. `track` is what the
// person asked for. Whether anything is actually reading an address is a
// property of a host and is answered by `mailAccountFor`, which since 26 August
// 2026 refuses rather than falling back to the operator's mailbox.
//
// A tick that silently meant nothing would be worse than no tick at all: it
// would read as "my replies are being watched" to somebody whose replies are
// not being watched, and the symptom -- an empty signals list -- is identical to
// a fortnight when nobody wrote back.

import type { Response } from "express";
import type { AuthedRequest, StoredUser, TrackedAddress } from "./auth.js";
import { findUserById, loadUsers, saveUsers } from "./auth.js";
import { verifyPassword } from "./auth.js";
import { newSecret, otpauthUri, recoveryDigest, verifyCode } from "./totp.js";
import { randomBytes } from "node:crypto";

/** One address as the account page sees it. */
export interface AccountAddress {
  address: string;
  /** The account address: where confirmations and password resets go. */
  primary: boolean;
  track: boolean;
  /**
   * Whether this address has been confirmed.
   *
   * Only meaningful for the primary, and `null` on an account that predates
   * confirmation -- which is not the same as unconfirmed and must not render as
   * a warning on an account that was never asked.
   */
  confirmed: boolean | null;
}

/** Whether anything on this host reads this profile's mail, and how to tell. */
export interface MailReading {
  /** A mailbox is configured for this profile on the machine serving this page. */
  here: boolean;
  /** Said in words, naming the next move rather than a variable. */
  detail: string;
}

export interface AccountView {
  username: string;
  display_name: string;
  admin: boolean;
  addresses: AccountAddress[];
  reading: MailReading;
  two_factor: { enabled: boolean };
  /** True while an administrator is viewing as this account: everything is read-only. */
  viewing_as: boolean;
}

const MAX_ADDRESSES = 8;
/** Loose on purpose. A stricter pattern rejects addresses that work. */
const LOOKS_LIKE_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function addressesOf(user: StoredUser): AccountAddress[] {
  const out: AccountAddress[] = [];
  const primary = (user.email ?? "").trim();
  if (primary !== "") {
    out.push({
      address: primary,
      primary: true,
      track: user.track_primary === true,
      // Absent means the account predates confirmation and is not held to it.
      confirmed: user.email_verify === undefined ? null : user.email_verify.pending !== true,
    });
  }
  for (const extra of user.mail_addresses ?? []) {
    out.push({ address: extra.address, primary: false, track: extra.track, confirmed: null });
  }
  return out;
}

/**
 * Whether this host names a mailbox for a profile.
 *
 * Mirrors `mailAccountFor` in pipeline/src/mail-account.ts, which is what
 * actually reads the mail. Two readers of the same variables, because the
 * server cannot import from the pipeline's source root -- the arrangement
 * `blockIds` has with `parseBlocks`, and `mail-reading.drift.test.ts` runs both
 * over the same environments.
 *
 * Only the yes/no is mirrored, never the account name. Which mailbox it is is
 * not this page's business and putting it on screen would show one person the
 * name of another's.
 */
export function mailboxConfiguredFor(slug: string): boolean {
  const own = process.env[`HIMALAYA_ACCOUNT_${slug.toUpperCase().replace(/-/g, "_")}`];
  if (own !== undefined && own.trim() !== "") return true;
  const shared = (process.env.HIMALAYA_ACCOUNT ?? "").trim();
  if (shared === "") return false;
  return (process.env.HIMALAYA_ACCOUNT_PROFILES ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== "")
    .includes(slug.toLowerCase());
}

/**
 * What is reading this person's mail on this machine.
 *
 * The profile slug is the account's first profile. An account with none has
 * nothing to scan, and says that rather than reporting a mailbox.
 */
function readingFor(user: StoredUser): MailReading {
  const slug = user.profiles[0];
  if (slug === undefined) {
    return { here: false, detail: "You have no job search set up yet, so there is nothing to read." };
  }
  if (mailboxConfiguredFor(slug)) {
    return { here: true, detail: "This machine is reading your application mail overnight." };
  }
  // Named as the route that actually exists for somebody who registered here.
  // The operator's own host reads the operator's mailbox; everybody else's mail
  // is read by the Seeker app on their own computer, which is where their
  // password stays.
  return {
    here: false,
    detail:
      "Nothing is reading these yet. Install the Seeker app on your own computer and connect " +
      "your mail there — your password stays on your machine and never reaches this site.",
  };
}

function viewOf(user: StoredUser, viewingAs: boolean): AccountView {
  return {
    username: user.username,
    display_name: user.display_name,
    admin: user.admin,
    addresses: addressesOf(user),
    reading: readingFor(user),
    two_factor: { enabled: user.two_factor?.enabled === true },
    viewing_as: viewingAs,
  };
}

/** The signed-in account, or null with the response already sent. */
async function requireSelf(
  req: AuthedRequest,
  res: Response,
): Promise<{ user: StoredUser; file: Awaited<ReturnType<typeof loadUsers>> } | null> {
  const principal = req.principal;
  if (!principal || principal.kind !== "user") {
    res.status(401).json({ error: "not_signed_in", detail: "Sign in to use this." });
    return null;
  }
  // Read from disk rather than trusting the request's copy, which was resolved
  // when the request arrived and may be a save behind.
  const file = await loadUsers();
  const user = findUserById(file, principal.user.id);
  if (user === null) {
    res.status(404).json({ error: "no_such_user" });
    return null;
  }
  return { user, file };
}

export async function getAccount(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;
  const principal = req.principal;
  const viewing = principal?.kind === "user" && principal.impersonator !== undefined;
  res.json(viewOf(found.user, viewing));
}

/**
 * Change the name shown on screen.
 *
 * The username is not editable and deliberately: it is what the reset mail, the
 * logs and every ownership check key on, and renaming it would strand a person
 * mid-recovery. A display name is presentation and changes nothing.
 */
export async function patchAccount(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;

  const raw: unknown = (req.body as Record<string, unknown> | undefined)?.display_name;
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name === "") {
    // Refused rather than cleared. A blank name renders as an empty row where
    // somebody's name should be, which reads as a broken page.
    res.status(400).json({ error: "empty_name", detail: "Your name cannot be blank." });
    return;
  }
  if (name.length > 80) {
    res.status(400).json({ error: "long_name", detail: "That is too long for a name." });
    return;
  }

  found.user.display_name = name;
  await saveUsers(found.file);
  res.json(viewOf(found.user, false));
}

/**
 * Replace the address list.
 *
 * Sent whole rather than patched one at a time, because the page shows the whole
 * list and a partial update would need the client to say which row it meant --
 * and rows have no ids, being just addresses.
 *
 * The primary is not settable here. Changing where a password reset goes is an
 * account recovery question and needs a confirmation round trip of its own;
 * doing it silently from this form would let anybody with a borrowed session
 * point recovery at their own mailbox.
 */
export async function putAddresses(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;

  const b = (req.body ?? {}) as Record<string, unknown>;
  const rawList: unknown = b.secondary;
  if (!Array.isArray(rawList)) {
    res.status(400).json({ error: "bad_body", detail: "Expected a list of addresses." });
    return;
  }
  if (rawList.length > MAX_ADDRESSES) {
    res.status(400).json({
      error: "too_many",
      detail: `That is more than ${String(MAX_ADDRESSES)} addresses. Keep the ones employers actually write to.`,
    });
    return;
  }

  const primary = (found.user.email ?? "").trim().toLowerCase();
  const seen = new Set<string>(primary === "" ? [] : [primary]);
  const next: TrackedAddress[] = [];
  const existing = new Map(
    (found.user.mail_addresses ?? []).map((a) => [a.address.trim().toLowerCase(), a]),
  );

  for (const entry of rawList) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const address = typeof e.address === "string" ? e.address.trim() : "";
    if (address === "") continue;
    if (!LOOKS_LIKE_EMAIL.test(address)) {
      res.status(400).json({
        error: "bad_address",
        detail: `That does not look like an email address: ${address}`,
      });
      return;
    }
    const key = address.toLowerCase();
    // Silently collapsed rather than refused. Two rows for one address is a
    // typo, not an attack, and the person can see the result.
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({
      address,
      track: e.track === true,
      // Kept from the existing row so re-saving the form does not restamp
      // every address with today's date.
      added_at: existing.get(key)?.added_at ?? new Date().toISOString(),
    });
  }

  found.user.mail_addresses = next.length === 0 ? undefined : next;
  found.user.track_primary = b.primary_track === true ? true : undefined;
  await saveUsers(found.file);

  console.log(
    `[account] ${found.user.username} tracks ${String(
      (found.user.track_primary === true ? 1 : 0) + next.filter((a) => a.track).length,
    )} of ${String(next.length + (primary === "" ? 0 : 1))} address(es)`,
  );
  res.json(viewOf(found.user, false));
}

// ---------------------------------------------------------------------------
// Two-step sign-in
// ---------------------------------------------------------------------------
//
// Three steps, and the middle one is what makes it safe to turn on: a secret is
// minted, the person proves their app is showing the right code, and only then
// is it enabled. Enabling on the first request would lock out anybody who
// mistyped the secret, scanned the wrong thing, or closed the page — and the
// lockout would be complete, because the thing they would need in order to fix
// it is the thing that is broken.

/** Recovery codes, in the format they are shown. */
function newRecoveryCodes(): string[] {
  return Array.from({ length: 8 }, () => {
    const raw = randomBytes(5).toString("hex").toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
  });
}



/**
 * Mint a secret and show it. Changes nothing about signing in.
 *
 * Overwrites any half-finished attempt, deliberately: somebody who scanned a
 * code yesterday and never confirmed has an app entry that does not work, and
 * the only useful thing to hand them is a new one.
 */
export async function beginTwoFactor(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;

  if (found.user.two_factor?.enabled === true) {
    res.status(409).json({
      error: "already_on",
      detail: "Two-step sign-in is already on. Turn it off first if you want to set it up again.",
    });
    return;
  }

  const secret = newSecret();
  // Stored unenabled. Nothing about signing in changes until the code below is
  // confirmed, so an abandoned setup leaves the account exactly as it was.
  found.user.two_factor = { enabled: false, secret };
  await saveUsers(found.file);

  res.json({
    secret,
    uri: otpauthUri(found.user.username, secret),
  });
}

/**
 * Prove the app is showing the right code, and turn it on.
 *
 * The recovery codes are returned once, here, and never again — the same
 * posture the access tokens and the reset codes take. They are stored as
 * digests because they are only ever compared, unlike the secret, which has to
 * be recomputed from and therefore cannot be hashed.
 */
export async function enableTwoFactor(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;

  const secret = found.user.two_factor?.secret;
  if (secret === undefined) {
    res.status(409).json({ error: "not_started", detail: "Start setting it up first." });
    return;
  }

  const code = typeof (req.body as Record<string, unknown> | undefined)?.code === "string"
    ? String((req.body as Record<string, unknown>).code)
    : "";
  if (!verifyCode(secret, code)) {
    res.status(400).json({
      error: "bad_code",
      detail: "That code is not right. Codes change every 30 seconds — try the current one.",
    });
    return;
  }

  const recovery = newRecoveryCodes();
  found.user.two_factor = {
    enabled: true,
    secret,
    confirmed_at: new Date().toISOString(),
    recovery_sha: recovery.map(recoveryDigest),
  };
  await saveUsers(found.file);
  console.log(`[account] ${found.user.username} turned on two-step sign-in`);

  res.json({ recovery, account: viewOf(found.user, false) });
}

/**
 * Turn it off, with the password.
 *
 * The password is required because this weakens the account, and a borrowed
 * session should not be able to do it — the same reason the password is asked
 * for when changing itself. A recovery code is accepted in its place, because
 * somebody who has lost their phone still has to be able to get back in and
 * that is exactly what the recovery codes are for.
 */
export async function disableTwoFactor(req: AuthedRequest, res: Response): Promise<void> {
  const found = await requireSelf(req, res);
  if (found === null) return;

  const b = (req.body ?? {}) as Record<string, unknown>;
  const password = typeof b.password === "string" ? b.password : "";
  const recovery = typeof b.recovery_code === "string" ? b.recovery_code : "";

  const byPassword = password !== "" && (await verifyPassword(found.user.password, password));
  const stored = found.user.two_factor?.recovery_sha ?? [];
  const wanted = recovery === "" ? "" : recoveryDigest(recovery);
  const byRecovery = wanted !== "" && stored.includes(wanted);

  if (!byPassword && !byRecovery) {
    res.status(401).json({
      error: "bad_credentials",
      detail: "That password is not right. You can also use one of your recovery codes.",
    });
    return;
  }

  found.user.two_factor = undefined;
  await saveUsers(found.file);
  console.log(
    `[account] ${found.user.username} turned off two-step sign-in (${byRecovery ? "recovery code" : "password"})`,
  );
  res.json(viewOf(found.user, false));
}
