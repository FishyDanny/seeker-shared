// Who is asking, and which profiles they are allowed to see.
//
// This server had no login until 19 August 2026. Every mutating endpoint on it
// was open, which was a defensible position while the only reader was the person
// who owned every profile on the box and the only network it sat on was his own.
// It stops being defensible the moment a second person's USER.md is on the same
// disk: that file is somebody's employment history, and `?profile=` was the only
// thing standing between one person's dashboard and another person's record.
//
// ## The shape
//
// Three principals, and they are not interchangeable:
//
//   - **user**    a person with a session cookie, or a personal access token.
//                 Sees exactly the profiles listed against them and no others.
//   - **service**  a machine holding SEEKER_SERVICE_TOKEN. All profiles. This
//                 exists for one caller — `pipeline/src/apply/autopilot.ts`
//                 POSTing an authorisation back to the app container — and it is
//                 logged on every request precisely because it is the principal
//                 that bypasses ownership.
//   - **none**    unauthenticated. Reaches /api/health, the auth endpoints, and
//                 nothing else.
//
// ## Absent users.json means refuse, not allow
//
// A missing user file puts the server in bootstrap mode, where it serves the
// first-run page and refuses every data endpoint with 503. It does NOT fall back
// to open access. CLAUDE.md already records why, in a different context: an
// absent field defaulting to the permissive value is how a safety control turns
// itself off quietly, and "no users configured" looks exactly like "no users
// configured" whether the cause is a fresh install or a lost bind mount.
//
// The first account is created either by `npm run user -- add`, which is the
// recommended path because it needs shell access to the host, or through the
// bootstrap page using a one-time code printed to the server log at startup. The
// code is the whole security property of the web path: a bootstrap endpoint that
// took no secret would mean whoever reached the LAN first owned the install.
//
// ## Passwords
//
// scrypt from node:crypto. No dependency, and the parameters are stored beside
// each hash so raising them later does not invalidate existing passwords — an
// old hash verifies against its own recorded cost and is upgraded on next login.
//
// ## Sessions are signed, not stored
//
// The cookie is `<userId>.<expiry>.<hmac>` and the server keeps no session
// table. Restarting therefore does not sign everybody out, and there is no
// session file to grow forever or to leak. The cost is that an individual
// session cannot be revoked without rotating the secret and signing everyone
// out; for an install with a handful of accounts that is the right trade, and
// `passwordChangedAt` is folded into the signature so changing a password does
// invalidate that user's existing sessions.

import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHmac, createHash } from "node:crypto";
import { readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";

import type { Request, Response, NextFunction } from "express";
// Imported for its side effect: it merges the repository .env into
// process.env, and the constants below read process.env at module scope.
// ES imports are evaluated before this module body runs, which is exactly
// what makes this work and why it cannot be a call in index.ts.
import "./env.js";
import { ROOT } from "./profiles.js";
import { coerceConsent, type MailboxConsent } from "./invites.js";
import { record as recordAudit } from "./audit.js";

/**
 * Cost parameters, as node:crypto names them.
 *
 * Declared rather than taken from `promisify(scrypt)`, whose inferred signature
 * drops the options overload and silently type-errors the only call shape this
 * file uses.
 */
interface ScryptCost {
  N: number;
  r: number;
  p: number;
}

function scrypt(
  password: string,
  salt: string,
  keylen: number,
  cost: ScryptCost,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, cost, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

const CONFIG_DIR = join(ROOT, "config");
const USERS_FILE = join(CONFIG_DIR, "users.json");
const SECRET_FILE = join(CONFIG_DIR, "session-secret");

/** How long a session cookie stays valid. Re-issued on every authenticated request. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE = "seeker_session";

// ---------------------------------------------------------------------------
// Stored shapes
// ---------------------------------------------------------------------------

/**
 * A stored password.
 *
 * The cost parameters travel with the hash rather than living in a constant, so
 * that raising them is a change to new passwords only and never a change that
 * silently locks existing accounts out.
 */
export interface StoredPassword {
  algo: "scrypt";
  salt: string;
  hash: string;
  n: number;
  r: number;
  p: number;
  keylen: number;
}

/**
 * A personal access token, as stored.
 *
 * Only the SHA-256 of the token is kept. The token itself is shown once, at
 * creation, and is unrecoverable afterwards — the same posture `settings.ts`
 * takes with the API key and `apply-accounts.json` takes with an ATS login. A
 * "reveal token" endpoint must not be added.
 */
export interface StoredToken {
  id: string;
  name: string;
  hash: string;
  created_at: string;
  last_used_at?: string;
}

/**
 * Whether this account wants to be told about new email signals, and where.
 *
 * Optional, and **absent means off**. `docs/multi-user.md` records why an absent
 * field must never default to the permissive value; here the permissive value
 * would send mail to somebody who never asked for it, so the rule is not merely
 * consistent, it is the whole design of the feature.
 *
 * `last_notified` is the newest signal already sent. It is written only after a
 * send succeeds — a high-water mark advanced on a failed send is how somebody
 * silently stops being told about interview invitations.
 */
export interface NotifyPrefs {
  signals: boolean;
  email: string | null;
  last_notified?: string;
  /** The Sydney date (YYYY-MM-DD) the evening email last went out, so a rerun never sends a second. */
  last_evening?: string;
}

/** One address on an account, and whether its mail should be read. */
export interface TrackedAddress {
  address: string;
  track: boolean;
  added_at: string;
}

export interface StoredUser {
  id: string;
  username: string;
  display_name: string;
  /**
   * The profile slugs this user may read and write. Empty is legal and means an
   * account that can sign in and see nothing — which is what a newly created
   * user looks like before their profile is scaffolded.
   */
  profiles: string[];
  /** May create and remove other users, and may see every profile listed. */
  admin: boolean;
  password: StoredPassword;
  /**
   * Set when an admin created or reset the account. The dashboard forces a
   * change before anything else loads, because an admin who sets a password
   * knows it, and a shared password is not a password.
   */
  must_change_password: boolean;
  /**
   * Folded into the session signature. Changing a password therefore signs out
   * every existing session for that user, which is the behaviour somebody
   * changing a password after a scare is expecting.
   */
  password_changed_at: string;
  tokens: StoredToken[];
  created_at: string;
  /**
   * When this account was shown the welcome, or absent for never.
   *
   * A greeting, not a step. The rest of Setup is computed and deliberately
   * cannot be ticked off, because a step still producing thin documents must
   * not be dismissible -- this one makes no claim about whether anything is
   * done, so it is allowed to be dismissed and stay dismissed.
   */
  welcomed_at?: string;
  /**
   * The address this account belongs to, and the one reset mail goes to.
   *
   * Separate from `notify.email`, which is a digest preference somebody opts
   * into. Overloading that block would mean turning digests off could silently
   * remove the only way back into an account.
   */
  email?: string;
  /**
   * Whether this address has been confirmed, and the live confirmation.
   *
   * **Absent means the account predates verification and is not held to it.**
   * Every account created before this existed — and every one an administrator
   * makes by hand — has no such record, and must keep working: a check that
   * locked out the whole install the day it shipped is not a security
   * improvement.
   *
   * `pending` is what refuses a sign-in. It is set only by self-registration,
   * which is the one route where nobody has vouched for the person.
   */
  email_verify?: {
    pending: boolean;
    /** SHA-256 of the live token. The token itself is only ever in the mail. */
    token_sha?: string;
    sent_at?: string;
    verified_at?: string;
  };
  /**
   * Other addresses employers might write to, and whether to read each.
   *
   * A person applies from more than one address over a job search -- a
   * university one that still forwards, an older one on a resume sent last
   * year -- and a reply to any of them is a reply about their application.
   *
   * **This holds no credential and must never hold one.** Reading a mailbox
   * needs one, and it lives in the Himalaya config on whichever machine does
   * the reading: the operator's host for their own profile, and a person's own
   * computer for theirs. `gmail.ts` rules out collecting other people's app
   * passwords, and that reasoning is about storing them *here*, on a machine
   * somebody else owns. It is untouched by a password the person pastes into
   * an app running on their own laptop, which is exactly what the operator
   * already does for himself.
   *
   * `track` is a request, not a fact. Whether anything is actually reading an
   * address is a property of a host, answered by `mailAccountFor`, and the
   * account page reports the two separately -- a tick that silently meant
   * nothing would be worse than no tick.
   */
  /**
   * A second factor on sign-in.
   *
   * **Absent means off**, and off is what every account that predates this has.
   * A check that locked out the whole install the day it shipped is not a
   * security improvement -- the same reasoning `email_verify` records.
   *
   * The secret is the credential. It is stored because verifying a code
   * requires it, which makes it the one secret here that cannot be a one-way
   * hash, and that is worth saying rather than leaving somebody to notice.
   * `recovery_sha` holds digests of single-use codes, which can be hashed and
   * therefore are.
   */
  two_factor?: {
    enabled: boolean;
    secret?: string;
    confirmed_at?: string;
    recovery_sha?: string[];
    /**
     * The 30-second step of the last code accepted. A code at or below it is
     * a replay: read over a shoulder, it was good for a second sign-in inside
     * the 90-second window until this was recorded.
     */
    last_used_step?: number;
  };
  mail_addresses?: TrackedAddress[];
  /** Whether to read the primary address. Absent means no, like every flag here. */
  track_primary?: boolean;
  /** See NotifyPrefs. Absent on every account that has not opted in. */
  notify?: NotifyPrefs;
  /**
   * What this account has agreed to about its mail being read.
   *
   * **Absent means no.** The shape lives in `invites.ts` beside the wording it
   * is a digest of, and `mayReadMailbox` is the only thing that should ever
   * decide from it. Nothing infers consent from an address being configured,
   * from an invite having been redeemed, or from a mailbox being reachable.
   */
  consent?: { mailbox_read?: MailboxConsent };
}

export interface UsersFile {
  version: 1;
  users: StoredUser[];
}

// ---------------------------------------------------------------------------
// Principals
// ---------------------------------------------------------------------------

export interface UserPrincipal {
  kind: "user";
  user: StoredUser;
  /** How they proved it. A token-authenticated request is never given a new cookie. */
  via: "session" | "token";
  /**
   * Set when an administrator is viewing this account rather than owning it.
   *
   * `user` is the account being viewed, which is what makes every ownership
   * check below work unchanged — `resolveDirs` stays the single chokepoint and
   * did not have to learn about this at all. `impersonator` is who is actually
   * at the keyboard, and it is the field that makes the request read-only and
   * puts a line in the log.
   */
  impersonator?: StoredUser;
}

export interface ServicePrincipal {
  kind: "service";
}

export type Principal = UserPrincipal | ServicePrincipal;

/** Express's Request, with whatever `authenticate` resolved attached. */
export interface AuthedRequest extends Request {
  principal?: Principal;
}

// ---------------------------------------------------------------------------
// Password hashing
// ---------------------------------------------------------------------------

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export async function hashPassword(plain: string): Promise<StoredPassword> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(plain, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return {
    algo: "scrypt",
    salt,
    hash: derived.toString("hex"),
    n: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    keylen: SCRYPT_KEYLEN,
  };
}

export async function verifyPassword(stored: StoredPassword, plain: string): Promise<boolean> {
  if (stored.algo !== "scrypt") return false;
  let derived: Buffer;
  try {
    derived = await scrypt(plain, stored.salt, stored.keylen, {
      N: stored.n,
      r: stored.r,
      p: stored.p,
    });
  } catch {
    return false;
  }
  const expected = Buffer.from(stored.hash, "hex");
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(expected, derived);
}

/**
 * What a password has to clear.
 *
 * Length only, deliberately. Composition rules ("one number, one symbol") push
 * people towards `Password1!` and this install has a handful of accounts behind
 * a LAN, so a long passphrase is both the stronger and the likelier outcome.
 */
export function passwordProblem(plain: string): string | null {
  if (typeof plain !== "string") return "A password is required.";
  if (plain.length < 12) return "Use at least 12 characters. A short phrase you can remember beats a short scramble.";
  if (plain.length > 512) return "That is longer than 512 characters.";
  if (plain.trim() === "") return "A password of only spaces is not a password.";
  return null;
}

// ---------------------------------------------------------------------------
// The users file
// ---------------------------------------------------------------------------

function emptyUsers(): UsersFile {
  return { version: 1, users: [] };
}

function coerceUser(raw: unknown): StoredUser | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pw = r.password;
  if (typeof pw !== "object" || pw === null) return null;
  const p = pw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.username !== "string") return null;
  if (typeof p.salt !== "string" || typeof p.hash !== "string") return null;

  const profiles = Array.isArray(r.profiles)
    ? r.profiles.filter((s): s is string => typeof s === "string")
    : [];
  const tokens = Array.isArray(r.tokens)
    ? r.tokens
        .map((t): StoredToken | null => {
          if (typeof t !== "object" || t === null) return null;
          const tr = t as Record<string, unknown>;
          if (typeof tr.id !== "string" || typeof tr.hash !== "string") return null;
          return {
            id: tr.id,
            name: typeof tr.name === "string" ? tr.name : "token",
            hash: tr.hash,
            created_at: typeof tr.created_at === "string" ? tr.created_at : new Date(0).toISOString(),
            last_used_at: typeof tr.last_used_at === "string" ? tr.last_used_at : undefined,
          };
        })
        .filter((t): t is StoredToken => t !== null)
    : [];

  return {
    id: r.id,
    username: r.username,
    display_name: typeof r.display_name === "string" ? r.display_name : r.username,
    profiles,
    admin: r.admin === true,
    password: {
      algo: "scrypt",
      salt: p.salt,
      hash: p.hash,
      n: typeof p.n === "number" ? p.n : SCRYPT_N,
      r: typeof p.r === "number" ? p.r : SCRYPT_R,
      p: typeof p.p === "number" ? p.p : SCRYPT_P,
      keylen: typeof p.keylen === "number" ? p.keylen : SCRYPT_KEYLEN,
    },
    // Carried, and it is the reason the comment below exists.
    //
    // This was missing, so the welcome was written by `POST /auth/welcomed`,
    // saved, and then dropped by the very next read -- every refresh greeted
    // somebody who had already dismissed it, forever, while the endpoint kept
    // answering `{"welcomed":true}`.
    welcomed_at: typeof r.welcomed_at === "string" ? r.welcomed_at : undefined,
    email: typeof r.email === "string" ? r.email : undefined,
    email_verify: coerceVerify(r.email_verify),
    notify: coerceNotify(r.notify),
    // Same reason as `welcomed_at` above: a field this function does not name
    // is dropped by the next save, and the symptom is a setting that appears
    // to save and is gone on refresh.
    mail_addresses: coerceAddresses(r.mail_addresses),
    track_primary: r.track_primary === true ? true : undefined,
    two_factor: coerceTwoFactor(r.two_factor),
    // Built field by field like everything else here, because `coerceUser` is
    // what a record survives a save through: a key it does not know about is
    // dropped on the next write, and a consent record that quietly disappeared
    // would read as somebody who never agreed.
    consent: coerceConsentBlock(r.consent),
    must_change_password: r.must_change_password === true,
    password_changed_at:
      typeof r.password_changed_at === "string" ? r.password_changed_at : new Date(0).toISOString(),
    tokens,
    created_at: typeof r.created_at === "string" ? r.created_at : new Date(0).toISOString(),
  };
}

/**
 * Constant-time equality for a bearer secret. Different lengths are refused
 * without throwing (timingSafeEqual throws on a length mismatch), and an empty
 * expected value never matches, so an unset secret cannot be "matched" by an
 * empty header.
 */
export function secretMatches(supplied: string, expected: string): boolean {
  if (expected === "" || supplied.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

export async function loadUsers(): Promise<UsersFile> {
  let text: string;
  try {
    text = await readFile(USERS_FILE, "utf8");
  } catch (err) {
    // Only "not there" is empty. A permissions fault or a bind mount that did
    // not attach used to read as no accounts too, which serves the first-run
    // page on a server that has accounts. Same rule as the corrupt-JSON case
    // below and as readLedger: unreadable is not the same as absent.
    if ((err as { code?: string }).code === "ENOENT") return emptyUsers();
    throw new Error(
      `config/users.json exists but could not be read (${err instanceof Error ? err.message : String(err)}). ` +
        "Refusing to treat it as empty: that would re-open first-run account creation.",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    // A corrupt user file must not read as "no users", because "no users" opens
    // the bootstrap page and the bootstrap page creates an admin. Refusing to
    // start is the correct response to not knowing who is allowed in.
    throw new Error(
      `config/users.json is not valid JSON (${String(err)}). Refusing to start: an unreadable ` +
        `user list is not the same as an empty one, and treating it as empty would re-open ` +
        `first-run account creation on a server that already has accounts.`,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return emptyUsers();
  const record = raw as Record<string, unknown>;
  const users = Array.isArray(record.users)
    ? record.users.map(coerceUser).filter((u): u is StoredUser => u !== null)
    : [];
  return { version: 1, users };
}

export async function saveUsers(file: UsersFile): Promise<void> {
  await mkdir(dirname(USERS_FILE), { recursive: true });
  // Atomic: a save interrupted mid-write used to leave invalid JSON, and
  // invalid JSON refuses to start the server on purpose -- every account
  // locked out by one torn write.
  await writeFileAtomic(USERS_FILE, `${JSON.stringify(file, null, 2)}\n`);
  // Best effort: on Windows this is close to a no-op, and on the Pi it is the
  // difference between a password file every container user can read and one
  // only the owner can.
  try {
    await chmod(USERS_FILE, 0o600);
  } catch {
    // Not fatal. The file is inside a directory the deploy already controls.
  }
}

/**
 * Read preferences off a stored record, defaulting to off at every step.
 *
 * Returns undefined rather than a false-filled object for an account that has
 * never set one, so `users.json` gains no key until somebody chooses something.
 */
/** The consent block, or nothing. Absent and malformed both mean no. */
export function coerceConsentBlock(value: unknown): { mailbox_read?: MailboxConsent } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const mailbox = coerceConsent((value as Record<string, unknown>).mailbox_read);
  return mailbox === undefined ? undefined : { mailbox_read: mailbox };
}

/**
 * The verification block, or nothing.
 *
 * Absent stays absent, which is what grandfathers every existing account. A
 * malformed one also becomes absent rather than pending: a record nobody can
 * read must not lock somebody out of their own account.
 */
export function coerceVerify(value: unknown): StoredUser["email_verify"] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = value as Record<string, unknown>;
  const out: NonNullable<StoredUser["email_verify"]> = { pending: r.pending === true };
  if (typeof r.token_sha === "string") out.token_sha = r.token_sha;
  if (typeof r.sent_at === "string") out.sent_at = r.sent_at;
  if (typeof r.verified_at === "string") out.verified_at = r.verified_at;
  return out;
}

/**
 * Addresses, dropping anything malformed rather than the whole list.
 *
 * `track` defaults to false on a row that does not say. Absent means no, as it
 * does everywhere here, and this is the flag that decides whether somebody's
 * mail gets read -- the one place a permissive default would be worst.
 */
/** Absent, malformed, or not enabled all mean off. */
function coerceTwoFactor(raw: unknown): StoredUser["two_factor"] {
  if (typeof raw !== "object" || raw === null) return undefined;
  const t = raw as Record<string, unknown>;
  const secret = typeof t.secret === "string" ? t.secret : undefined;
  // Enabled without a secret cannot verify anything, so it is not enabled.
  // Silently correcting that beats refusing to load the file, which would lock
  // everybody out over one bad record.
  const enabled = t.enabled === true && secret !== undefined;
  const recovery = Array.isArray(t.recovery_sha)
    ? t.recovery_sha.filter((c): c is string => typeof c === "string")
    : undefined;
  if (!enabled && secret === undefined) return undefined;
  return {
    enabled,
    secret,
    confirmed_at: typeof t.confirmed_at === "string" ? t.confirmed_at : undefined,
    recovery_sha: recovery,
    last_used_step: typeof t.last_used_step === "number" ? t.last_used_step : undefined,
  };
}

function coerceAddresses(raw: unknown): TrackedAddress[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TrackedAddress[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const address = typeof e.address === "string" ? e.address.trim() : "";
    if (address === "") continue;
    out.push({
      address,
      track: e.track === true,
      added_at: typeof e.added_at === "string" ? e.added_at : new Date(0).toISOString(),
    });
  }
  return out.length === 0 ? undefined : out;
}

export function coerceNotify(value: unknown): NotifyPrefs | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = value as Record<string, unknown>;
  const email = typeof r.email === "string" ? r.email.trim() : "";
  const prefs: NotifyPrefs = {
    signals: r.signals === true,
    email: email === "" ? null : email,
  };
  if (typeof r.last_notified === "string") prefs.last_notified = r.last_notified;
  if (typeof r.last_evening === "string") prefs.last_evening = r.last_evening;
  return prefs;
}

/**
 * Normalise an address or a username for comparison.
 *
 * One function so that the thing stored, the thing looked up and the thing
 * checked for a collision can never disagree about case or stray whitespace.
 * A duplicate that differs only in capitalisation is a duplicate.
 */
export function normaliseLogin(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * The account somebody is trying to sign in to.
 *
 * **Email first, username second, and both are accepted deliberately.**
 * Signing in is by email now, and the field says so. But `walkfriend` on this
 * install has no address at all, and every account made before this change
 * knows itself by a username -- so a login field that only took an address
 * would lock those people out to no purpose. Accepting either costs nothing
 * and means there is no data migration to get wrong.
 *
 * **Only the primary `email` matches.** Not `notify.email`, and not the
 * tracked `mail_addresses`: those are addresses an account *reads*, and two
 * people watching one shared inbox is an ordinary thing to want. If either
 * could authenticate, that shared inbox would be a way into both accounts.
 * `addressesOf` in self-serve.ts is the wider set, and it is wider because
 * a password reset going to an address they read is safe in a way that a
 * credential is not.
 *
 * Returns null when more than one account matches. Uniqueness is enforced on
 * the way in, so this should be unreachable -- but the file is editable by
 * hand, and picking the first of two accounts that share an address would
 * sign somebody into whichever one happened to be earlier in the file.
 */
export function findUserByLogin(file: UsersFile, typed: string): StoredUser | null {
  const wanted = normaliseLogin(typed);
  if (wanted === "") return null;

  const byEmail = file.users.filter((u) => normaliseLogin(u.email ?? "") === wanted);
  if (byEmail.length === 1) return byEmail[0] ?? null;
  if (byEmail.length > 1) {
    console.error(
      `[auth] ${String(byEmail.length)} accounts share the address a sign-in was attempted ` +
        `with. Refusing all of them. Fix config/users.json.`,
    );
    return null;
  }

  return findUser(file, wanted);
}

/**
 * The account already using this address, if any.
 *
 * `exceptId` is the account doing the asking, so somebody saving their own
 * settings without changing their address is not told it is taken.
 */
export function emailOwner(
  file: UsersFile,
  email: string,
  exceptId?: string,
): StoredUser | null {
  const wanted = normaliseLogin(email);
  if (wanted === "") return null;
  return (
    file.users.find(
      (u) => u.id !== exceptId && normaliseLogin(u.email ?? "") === wanted,
    ) ?? null
  );
}

/**
 * What the sign-in throttle counts against.
 *
 * The account's id once it is known, and NOT the string that was typed. Now
 * that an account can be reached by an address or by a username, keying on the
 * typed string would give one account two separate failure budgets -- so
 * somebody guessing passwords could alternate between the two forms and get
 * twice the attempts before the lockout bit. The id is the same whichever door
 * they came to.
 *
 * An unknown login keys on the typed string, prefixed so it can never collide
 * with a real account id. CLAUDE.md records the related hole: the self-serve
 * paths have their own namespace precisely so an anonymous loop cannot exhaust
 * a known account's sign-in budget, and the prefix here is the same idea.
 */
export function loginSubject(user: StoredUser | null, typed: string): string {
  return user === null ? `typed:${normaliseLogin(typed)}` : `acct:${user.id}`;
}

export function findUser(file: UsersFile, username: string): StoredUser | null {
  const wanted = username.trim().toLowerCase();
  return file.users.find((u) => u.username.toLowerCase() === wanted) ?? null;
}

export function findUserById(file: UsersFile, id: string): StoredUser | null {
  return file.users.find((u) => u.id === id) ?? null;
}

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_.-]{1,31}$/;

// ---------------------------------------------------------------------------
// The signing secret
// ---------------------------------------------------------------------------

/**
 * Read the session secret, generating one on first run.
 *
 * Synchronous and cached at module load, because every request needs it and an
 * async read on the hot path buys nothing. SEEKER_SESSION_SECRET wins where it
 * is set, which is how a multi-container deploy would share one; otherwise the
 * file is generated once and lives beside users.json in the mounted config
 * directory, so it survives a rebuild and does not sign everybody out nightly.
 */
function loadSecret(): Buffer {
  const fromEnv = process.env.SEEKER_SESSION_SECRET ?? "";
  if (fromEnv.trim() !== "") return Buffer.from(fromEnv, "utf8");

  if (existsSync(SECRET_FILE)) {
    const text = readFileSync(SECRET_FILE, "utf8").trim();
    if (text !== "") return Buffer.from(text, "hex");
  }

  const generated = randomBytes(32);
  try {
    writeFileSync(SECRET_FILE, `${generated.toString("hex")}\n`, { mode: 0o600 });
  } catch (err) {
    console.warn(
      `[auth] could not persist a session secret to ${SECRET_FILE} (${String(err)}). ` +
        `Using an in-memory secret, which means every restart signs everybody out.`,
    );
  }
  return generated;
}

const SECRET = loadSecret();

// ---------------------------------------------------------------------------
// Session cookies
// ---------------------------------------------------------------------------

function sign(payload: string): string {
  return createHmac("sha256", SECRET).update(payload).digest("hex");
}

/**
 * Mint a session value for a user.
 *
 * `password_changed_at` is inside the signed payload, so a password change
 * invalidates every session that user already had — without a session store to
 * enumerate.
 */
export function mintSession(user: StoredUser): string {
  const expires = Date.now() + SESSION_TTL_MS;
  const payload = `${user.id}.${expires}.${user.password_changed_at}`;
  return `${payload}.${sign(payload)}`;
}

interface SessionClaim {
  userId: string;
  passwordChangedAt: string;
}

// ---------------------------------------------------------------------------
// Revoked sessions
// ---------------------------------------------------------------------------
//
// Sessions are signed claims rather than rows in a store, which is what makes
// "sign out" need something extra: until 29 August 2026 logout only cleared
// the browser's cookie, and a copy of it kept answering for the rest of its
// thirty days. So logout now records the digest of the exact cookie value it
// was handed, until that cookie would have expired anyway, and `verifySession`
// refuses anything on the list. Digests, never values -- the file is a list of
// things that no longer work, and must not become a list of things that did.
//
// Kept in a file beside the account file so a restart does not un-sign-out
// everybody, and pruned on every write so it cannot grow past the number of
// sign-outs in one session lifetime.

const REVOKED_FILE = join(CONFIG_DIR, "revoked-sessions.json");
let revokedSessions: Map<string, number> | null = null;

function sessionDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function loadRevoked(): Map<string, number> {
  if (revokedSessions) return revokedSessions;
  revokedSessions = new Map();
  try {
    const raw: unknown = JSON.parse(readFileSync(REVOKED_FILE, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [digest, expires] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof expires === "number" && expires > Date.now()) revokedSessions.set(digest, expires);
      }
    }
  } catch {
    // No file yet, or an unreadable one. An unreadable list means a revoked
    // cookie could answer again, which is worth saying out loud rather than
    // starting from empty silently.
    if (existsSync(REVOKED_FILE)) {
      console.error(`[auth] could not read ${REVOKED_FILE}; sessions signed out before this restart may answer again.`);
    }
  }
  return revokedSessions;
}

function persistRevoked(): void {
  const list = loadRevoked();
  const now = Date.now();
  for (const [digest, expires] of list) if (expires <= now) list.delete(digest);
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(REVOKED_FILE, JSON.stringify(Object.fromEntries(list)) + "\n", { mode: 0o600 });
  } catch (err: unknown) {
    console.error(`[auth] could not persist ${REVOKED_FILE} (${String(err)}); the sign-out holds until restart.`);
  }
}

/** Refuse this exact session value from now on. A no-op for anything that is not a live session. */
export function revokeSession(value: string | null): void {
  if (!value) return;
  const parts = value.split(".");
  if (parts.length < 4) return;
  const expires = Number(parts[1]);
  if (!Number.isFinite(expires) || expires < Date.now()) return;
  loadRevoked().set(sessionDigest(value), expires);
  persistRevoked();
}

/** The session cookie on this request, for `revokeSession`. */
export function sessionValue(req: Request): string | null {
  return readCookie(req, SESSION_COOKIE);
}

function verifySession(value: string): SessionClaim | null {
  const parts = value.split(".");
  if (parts.length < 4) return null;
  if (loadRevoked().has(sessionDigest(value))) return null;
  const mac = parts[parts.length - 1];
  const payload = parts.slice(0, -1).join(".");
  const expected = sign(payload);
  if (mac.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;

  const [userId, expiresRaw, ...rest] = payload.split(".");
  const expires = Number(expiresRaw);
  if (!Number.isFinite(expires) || expires < Date.now()) return null;
  return { userId, passwordChangedAt: rest.join(".") };
}

/**
 * Parse a Cookie header.
 *
 * Hand-rolled rather than pulling in cookie-parser: this server has two
 * dependencies and the whole need is splitting on ';' and '='. A parser that
 * does less is a parser with less to get wrong.
 */
function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

/**
 * Whether the request arrived over TLS, so the cookie can carry `Secure`.
 *
 * Conditional on purpose. This install is reached over plain HTTP on a LAN and
 * over Tailscale; an unconditional Secure flag would mean the cookie is set,
 * never sent back, and the login page loops with no error on it.
 */
function isSecureRequest(req: Request): boolean {
  return req.protocol === "https" || req.header("x-forwarded-proto") === "https";
}

/**
 * Add a Set-Cookie header without discarding the ones already there.
 *
 * `res.setHeader` replaces. That was harmless while a session cookie was the
 * only cookie this server ever set, and stopped being harmless the moment
 * impersonation added a second one: signing in while impersonating, or any
 * handler that touched both, would silently drop whichever was written first.
 */
function appendCookie(res: Response, value: string): void {
  const existing = res.getHeader("Set-Cookie");
  if (existing === undefined) {
    res.setHeader("Set-Cookie", value);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  res.setHeader("Set-Cookie", [...list, value]);
}

export function setSessionCookie(req: Request, res: Response, user: StoredUser): void {
  const value = mintSession(user);
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isSecureRequest(req)) attrs.push("Secure");
  appendCookie(res, attrs.join("; "));
}

export function clearSessionCookie(res: Response): void {
  appendCookie(res, `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  // Signing out ends any impersonation too. Leaving the second cookie behind
  // would mean the next person to sign in on this browser inherits a view of
  // somebody else's profile, which is the exact failure the whole feature has
  // to avoid.
  clearImpersonationCookie(res);
}

// ---------------------------------------------------------------------------
// Impersonation
// ---------------------------------------------------------------------------
//
// An administrator may look at the dashboard as another account sees it, so
// that "it says nothing here yet" can be diagnosed rather than guessed at over
// a message.
//
// ## This reverses a rule, and the reversal is deliberate
//
// `ownsProfile` below still says admin does not mean "may read everyone", and
// that is still true of the flag on its own: an administrator who does nothing
// special sees only their own profiles. What is added here is a separate,
// explicit act that grants a read of somebody else's — announced in the UI,
// logged on every request, and time-limited. `docs/multi-user.md` records why
// the trade was made and what it costs the person being viewed.
//
// ## Four properties do the work
//
//   1. **A second cookie, not a re-minted session.** The admin's own session is
//      untouched, so stopping is deleting one cookie and nothing can leave them
//      stranded as somebody else. It also cannot outlive their session: the
//      admin id is baked in and must match whoever the session cookie resolves
//      to, so a stolen impersonation cookie is inert on its own.
//   2. **Read-only.** Enforced in `requireAuth` by method, not by asking each
//      handler to check. Their status overrides, their notes and their
//      authorisations are their own record; a write made while wearing somebody
//      else's identity would be indistinguishable from one they made.
//   3. **One hour.** A session lasts thirty days because signing in every day is
//      the thing that makes people turn a login off. Neither argument applies to
//      looking at somebody else's account, and an impersonation left running is
//      one nobody remembers is running.
//   4. **Re-checked every request.** Admin revoked, account deleted, password
//      changed — any of them ends it at the next request rather than at expiry.

export const IMPERSONATION_COOKIE = "seeker_viewing_as";

/** Deliberately far shorter than SESSION_TTL_MS. See property 3 above. */
const IMPERSONATION_TTL_MS = 60 * 60 * 1000;

/**
 * The "imp" prefix is domain separation, not decoration.
 *
 * Both cookies are signed with the same secret. Without a marker that only this
 * payload carries, an impersonation value would be a validly-signed string
 * whose first field is a user id — which is exactly what `verifySession` reads.
 * Presenting one as the other would then authenticate somebody as the admin.
 */
function mintImpersonation(admin: StoredUser, target: StoredUser): string {
  const expires = Date.now() + IMPERSONATION_TTL_MS;
  const payload = `imp.${admin.id}.${target.id}.${expires}`;
  return `${payload}.${sign(payload)}`;
}

interface ImpersonationClaim {
  adminId: string;
  targetId: string;
}

function verifyImpersonation(value: string): ImpersonationClaim | null {
  const parts = value.split(".");
  if (parts.length !== 5) return null;
  const mac = parts[parts.length - 1];
  const payload = parts.slice(0, -1).join(".");
  const expected = sign(payload);
  if (mac.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;

  const [marker, adminId, targetId, expiresRaw] = parts;
  if (marker !== "imp") return null;
  const expires = Number(expiresRaw);
  if (!Number.isFinite(expires) || expires < Date.now()) return null;
  return { adminId, targetId };
}

export function setImpersonationCookie(
  req: Request,
  res: Response,
  admin: StoredUser,
  target: StoredUser,
): void {
  const attrs = [
    `${IMPERSONATION_COOKIE}=${encodeURIComponent(mintImpersonation(admin, target))}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(IMPERSONATION_TTL_MS / 1000)}`,
  ];
  if (isSecureRequest(req)) attrs.push("Secure");
  appendCookie(res, attrs.join("; "));
}

export function clearImpersonationCookie(res: Response): void {
  appendCookie(res, `${IMPERSONATION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// ---------------------------------------------------------------------------
// Personal access tokens
// ---------------------------------------------------------------------------

const TOKEN_PREFIX = "seeker_pat_";

export function mintToken(): { plain: string; hash: string; id: string } {
  const secret = randomBytes(24).toString("base64url");
  const plain = `${TOKEN_PREFIX}${secret}`;
  return {
    plain,
    hash: createHash("sha256").update(plain).digest("hex"),
    id: `tok_${randomBytes(6).toString("hex")}`,
  };
}

function tokenHash(plain: string): string {
  return createHash("sha256").update(plain).digest("hex");
}

/** Bearer token, or the x-seeker-token header the settings gate already used. */
function readBearer(req: Request): string | null {
  const auth = req.header("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const legacy = req.header("x-seeker-token") ?? "";
  if (legacy.startsWith(TOKEN_PREFIX)) return legacy.trim();
  return null;
}

// ---------------------------------------------------------------------------
// The service principal
// ---------------------------------------------------------------------------

const SERVICE_TOKEN = process.env.SEEKER_SERVICE_TOKEN ?? "";

export function serviceTokenConfigured(): boolean {
  return SERVICE_TOKEN.trim() !== "";
}

function isService(req: Request): boolean {
  if (SERVICE_TOKEN.trim() === "") return false;
  const supplied = req.header("x-seeker-service-token") ?? "";
  if (supplied === "") return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(SERVICE_TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * The one-time code that lets the very first account be created over HTTP.
 *
 * Printed to the server log at startup and nowhere else, which is the entire
 * security argument: whoever can read the log is on the host, and whoever is on
 * the host could have run the CLI anyway. A bootstrap endpoint that took no
 * secret would hand the install to whichever machine on the LAN reached it
 * first.
 *
 * Regenerated on every restart, so a code seen once is not a permanent key.
 */
export const BOOTSTRAP_CODE = randomBytes(4).toString("hex").toUpperCase();

export function bootstrapCodeMatches(supplied: unknown): boolean {
  if (typeof supplied !== "string") return false;
  const a = Buffer.from(supplied.trim().toUpperCase());
  const b = Buffer.from(BOOTSTRAP_CODE);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function bootstrapRequired(): Promise<boolean> {
  const file = await loadUsers();
  return file.users.length === 0;
}

// ---------------------------------------------------------------------------
// Resolving a principal
// ---------------------------------------------------------------------------

export async function authenticate(req: Request): Promise<Principal | null> {
  if (isService(req)) return { kind: "service" };

  const bearer = readBearer(req);
  if (bearer) {
    const file = await loadUsers();
    const wanted = tokenHash(bearer);
    for (const user of file.users) {
      for (const token of user.tokens) {
        if (token.hash.length !== wanted.length) continue;
        if (!timingSafeEqual(Buffer.from(token.hash), Buffer.from(wanted))) continue;
        // Recording last use is best effort, and deliberately coarse.
        //
        // Writing on every request would rewrite the whole of users.json on every
        // MCP tool call — and MCP makes many in quick succession. That file holds
        // every account on the host, the write is a read-modify-write with no
        // lock, and an administrator creating an account concurrently would have
        // their write silently lost. An hour's granularity is all the settings
        // page needs from this field, and it turns a per-request race into one
        // that needs two writers inside the same hour to collide at all.
        //
        // A failed write must not fail the request either: the token is valid
        // whether or not the timestamp lands.
        const now = Date.now();
        const last = token.last_used_at ? Date.parse(token.last_used_at) : 0;
        if (!Number.isFinite(last) || now - last > 60 * 60 * 1000) {
          token.last_used_at = new Date(now).toISOString();
          void saveUsers(file).catch(() => undefined);
        }
        return { kind: "user", user, via: "token" };
      }
    }
    return null;
  }

  const cookie = readCookie(req, SESSION_COOKIE);
  if (!cookie) return null;
  const claim = verifySession(cookie);
  if (!claim) return null;

  const file = await loadUsers();
  const user = findUserById(file, claim.userId);
  if (!user) return null;
  // The password has changed since this session was issued. Signing the change
  // timestamp into the cookie is what makes "change my password" mean "sign my
  // other devices out" on a server with no session table.
  if (user.password_changed_at !== claim.passwordChangedAt) return null;

  const viewing = resolveImpersonation(req, file, user);
  if (viewing) return { kind: "user", user: viewing, via: "session", impersonator: user };
  return { kind: "user", user, via: "session" };
}

/**
 * Resolve the impersonation cookie against the session that presented it.
 *
 * Every condition here is re-checked on every request rather than trusted from
 * when it was minted, so revoking admin, deleting the account or the admin
 * signing out all end an impersonation immediately.
 *
 * Returns the account being viewed, or null to carry on as the signer.
 */
function resolveImpersonation(
  req: Request,
  file: UsersFile,
  signedInAs: StoredUser,
): StoredUser | null {
  const cookie = readCookie(req, IMPERSONATION_COOKIE);
  if (!cookie) return null;
  const claim = verifyImpersonation(cookie);
  if (!claim) return null;

  // The cookie names the administrator it was issued to, and that must be who
  // is signed in on this request. Without this, the cookie would be a bearer
  // credential for somebody else's profile on its own.
  if (claim.adminId !== signedInAs.id) return null;
  if (!signedInAs.admin) return null;

  const target = findUserById(file, claim.targetId);
  if (!target) return null;
  if (target.id === signedInAs.id) return null;
  return target;
}

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

/**
 * Whether this principal may touch this profile.
 *
 * An admin is NOT automatically granted every profile. Admin means "may manage
 * accounts", not "may read everyone's employment history" — those are different
 * powers and conflating them would mean the person who runs the install quietly
 * reads their friends' Source of Truth by opening a dropdown. An admin who needs
 * a profile adds it to their own account explicitly, which is a visible act
 * recorded in users.json rather than an implicit consequence of a flag.
 */
export function ownsProfile(principal: Principal, slug: string): boolean {
  if (principal.kind === "service") return true;
  return principal.user.profiles.includes(slug);
}

export function visibleProfiles(principal: Principal, all: string[]): string[] {
  if (principal.kind === "service") return all;
  return all.filter((slug) => principal.user.profiles.includes(slug));
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

/**
 * Paths that answer without a principal.
 *
 * `/api/health` is on this list because the container healthcheck calls it, and
 * a healthcheck that 401s makes `restart: unless-stopped` cycle the container
 * forever. The auth endpoints are on it for the obvious reason.
 */
const OPEN_PATHS = new Set([
  "/api/health",
  // Which desktop installers exist, and the installers themselves. Open because
  // somebody who has just been invited has no account yet, and the page they
  // read before installing something that runs on their own computer must be
  // readable before they decide.
  //
  // It publishes filenames and sizes and nothing about anybody. The installers
  // are the same build for everyone -- there is no per-account artefact here to
  // leak, which is what makes this safe to open and is worth stating, because
  // it is the property that would have to change for it to stop being safe.
  "/api/downloads",
  "/api/auth/session",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/bootstrap",
  // Same gate as bootstrap itself — the one-time code, checked inside the
  // handler. It has to be open here for the same reason bootstrap is: there is
  // no account to authenticate as yet.
  "/api/auth/bootstrap/profiles",
  // Redeeming a password reset code. Open for the obvious reason: somebody who
  // cannot sign in cannot authenticate to ask. The code is the credential, and
  // it is single-use, expires in thirty minutes, and is compared in constant
  // time against the same refusal for an unknown username.
  "/api/auth/reset",
  // Confirming an address from the link in the signup mail. Open for the same
  // reason and on the same terms: the token is the credential, it is single-use,
  // it expires in a day, and a wrong one, an expired one and an account that
  // does not exist all answer identically.
  "/api/auth/verify-email",
  "/api/auth/resend-verification",
  // MCP over HTTP. Open here and authenticated inside the handler, because the
  // token arrives as `x-api-key` rather than as a session or a bearer -- and
  // because `initialize` and `tools/list` carry no credential at all in any
  // client: they ask what the server is, not for anybody's data. Every tool
  // call is forwarded back through this same API as a bearer token, so it meets
  // the ownership check like any other request.
  "/api/mcp",
  // Redeeming an invitation, for the same reason as the two above: somebody
  // redeeming one has no account yet. The invite token is the credential, it is
  // single-use, it expires, and every way it can fail answers identically.
  "/api/auth/invite/redeem",
  // Asking for a reset code by email. Open because somebody who cannot sign in
  // cannot authenticate to ask -- the same reason `/api/auth/reset` is open.
  //
  // It holds no credential at all, which makes it the most exposed thing here,
  // so the handler carries the weight instead: every outcome answers
  // identically so it cannot be used to test whether a username exists, the
  // send is not awaited so the response time cannot either, and it has its own
  // rate-limit namespace so hammering it cannot lock a real person out of
  // signing in.
  "/api/auth/forgot",
  // Public signup. Open for the obvious reason, and REFUSED INSIDE THE HANDLER
  // unless SEEKER_OPEN_REGISTRATION says otherwise -- being listed here makes it
  // reachable, not permitted. Absent means closed, deliberately: see the header
  // of self-serve.ts.
  "/api/auth/register",
  // The consent wording. It holds nothing -- it is the paragraph somebody has
  // to be able to read BEFORE agreeing to it, which is the whole point of
  // consent wording, and the invite lookup already serves the same text.
  "/api/auth/consent",
]);

/**
 * Looking at an invitation, which is `/api/auth/invite/<token>`.
 *
 * A prefix rather than an exact path, because the token is in the URL. Written
 * as its own regex rather than a `startsWith`, and anchored, because a prefix
 * test on an auth path is exactly the kind of thing that quietly opens more than
 * it means to: this matches one more segment and no slashes inside it, so
 * `/api/auth/invite/x/../../admin` is not a match.
 */
const INVITE_LOOKUP = /^\/api\/auth\/invite\/[^/]+$/;

/**
 * Fetching one installer, which is `/api/downloads/<filename>`.
 *
 * Anchored, one more segment, no slashes inside it, for exactly the reason
 * `INVITE_LOOKUP` above is written that way rather than as a `startsWith`. The
 * handler then matches the name against the published listing rather than
 * joining it onto a directory, so this pattern is the outer of two gates and
 * neither relies on the other.
 */
const DOWNLOAD_FILE = /^\/api\/downloads\/[^/]+$/;

export function isOpenPath(path: string): boolean {
  if (OPEN_PATHS.has(path)) return true;
  return INVITE_LOOKUP.test(path) || DOWNLOAD_FILE.test(path);
}

/**
 * Why this request is refused while impersonating, or null to allow it.
 *
 * Two rules, and the second is not covered by the first.
 *
 * **Read-only by method.** Enforced here rather than in each handler, so a route
 * added next month is refused by default instead of by somebody remembering.
 * The person being viewed owns their statuses, their notes, their ticked actions
 * and their authorisations; a write made from inside their account would land in
 * that record indistinguishable from one they made, and there is no field that
 * could say otherwise after the fact.
 *
 * **Never their credentials, whatever the method.** Impersonation is a window,
 * not a handover. If it could reach the password or token endpoints it would be
 * account takeover with a friendlier name: the admin could mint a personal
 * access token in somebody's name and keep reading long after the hour is up.
 * `GET /api/auth/tokens` is refused too — it returns no secret, but the list of
 * an account's tokens is not something a viewer needs and is the first half of
 * quietly revoking one.
 */
function impersonationRefusal(req: Request): string | null {
  // Ending it must always work, or a stale cookie would be unclearable from the
  // dashboard by the very rule meant to make it safe.
  if (req.path === "/api/auth/impersonate" && req.method === "DELETE") return null;

  // Two-step sign-in is a credential too, and is named here rather than left
  // to the read-only rule below. That rule refuses it today because these are
  // all POSTs; naming it means a GET added later -- to show whether it is on,
  // say -- is refused for the right reason rather than by accident.
  if (
    req.path === "/api/auth/password" ||
    req.path.startsWith("/api/auth/tokens") ||
    req.path.startsWith("/api/account/2fa")
  ) {
    return (
      "Not while viewing as somebody else. Passwords and access tokens belong to the account " +
      "holder; stop viewing first and use your own."
    );
  }
  if (req.path === "/api/auth/viewed") {
    // Their record of having been viewed is theirs. An administrator reading it
    // from inside their account would be checking whether their own visits had
    // been noticed, which is the opposite of what it is for.
    return (
      "Not while viewing as somebody else. That is their own record of who has viewed them."
    );
  }
  if (req.path.startsWith("/api/admin/")) {
    return (
      "Not while viewing as somebody else. Stop viewing first, then manage accounts as yourself."
    );
  }
  if (req.path.startsWith("/api/export")) {
    // A GET, so the read-only rule below lets it through - and it is the one
    // read that is not "look at what they see". It is a bulk extraction of a
    // person's entire record: their Source of Truth, every document, and the
    // ledger of everything they have applied to, in one file that leaves this
    // machine.
    //
    // Stated here rather than checked inside the handler, so it sits beside the
    // other exceptions and is refused by the same function every future bulk
    // endpoint will pass through.
    return (
      "Not while viewing as somebody else. An export is their whole record leaving this " +
      "machine in one file, which is theirs to take rather than yours to fetch. Viewing as " +
      "them is for working out why something is not working."
    );
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return (
      "Viewing as somebody else is read-only. Their statuses, notes and authorisations are " +
      "their own record, and a change made from inside their account would be indistinguishable " +
      "from one they made."
    );
  }
  return null;
}

export async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.path.startsWith("/api/")) return next();
  if (isOpenPath(req.path)) return next();

  if (await bootstrapRequired()) {
    res.status(503).json({
      error: "setup_required",
      detail:
        "This installation has no accounts yet. Open the dashboard to create the first one, " +
        "or run `npm run user -- add` on the host.",
    });
    return;
  }

  const principal = await authenticate(req);
  if (!principal) {
    res.status(401).json({ error: "not_signed_in", detail: "Sign in to use this." });
    return;
  }

  // A personal access token reads and writes the profiles its account owns,
  // and that is all. docs/mcp.md promises it "cannot change a password, mint
  // another token, or administer accounts"; the first two were refused in
  // their handlers, and the third was not refused anywhere -- an admin's token
  // could list users, mint reset codes for them and start an impersonation.
  // A token lives in a config file on somebody's laptop and is never revoked
  // by a password reset, so it is exactly the credential that must not carry
  // the install. Held here, by path, so a route added later is covered.
  if (principal.kind === "user" && principal.via === "token" && tokenRefused(req)) {
    res.status(403).json({
      error: "token_not_allowed",
      detail:
        "An access token reaches your own profiles only. Sign in on the dashboard to " +
        "manage accounts, view as somebody else, change this installation's settings, " +
        "change your password or mint another token.",
    });
    return;
  }

  if (principal.kind === "service") {
    // Logged on every request, without exception. This is the one principal that
    // bypasses profile ownership, so the record is the only place that fact is
    // visible after the event.
    //
    // Both a stdout line and an audit entry: the first is what somebody sees
    // while watching a run, the second is what survives to be searched. Losing
    // the append must not cost the request, so it is best effort — which is why
    // the console line is kept rather than replaced.
    console.log(`[auth] service token: ${req.method} ${req.originalUrl}`);
    recordAudit({
      kind: "service",
      actor: null,
      subject: typeof req.query.profile === "string" ? req.query.profile : null,
      method: req.method,
      path: req.originalUrl,
    });
  }

  if (principal.kind === "user" && principal.impersonator) {
    // Same rule as the service token, for the same reason: this is the other
    // principal that reads a profile its account does not own, so the log is
    // where that is visible afterwards. Both names are on the line because
    // neither alone says what happened.
    console.log(
      `[auth] ${principal.impersonator.username} viewing as ${principal.user.username}: ` +
        `${req.method} ${req.originalUrl}`,
    );
    recordAudit({
      kind: "impersonation",
      actor: principal.impersonator.username,
      subject: principal.user.username,
      method: req.method,
      path: req.originalUrl,
    });

    const refusal = impersonationRefusal(req);
    if (refusal) {
      res.status(403).json({ error: "impersonation_read_only", detail: refusal });
      return;
    }

    // The password gate below is skipped deliberately. It exists to stop an
    // account being USED before its admin-set password is replaced, so that its
    // history is attributable to one person. Looking at what that account can
    // see is not using it, writes are refused above, and an account waiting on
    // its first sign-in is one of the states worth being able to look at.
    req.principal = principal;
    return next();
  }

  // A user who must change their password can do exactly two things: change it,
  // and sign out. Everything else waits. An admin-set password is known to the
  // admin, and letting the account be used before it changes means the account's
  // whole history is attributable to two people.
  if (
    principal.kind === "user" &&
    principal.user.must_change_password &&
    req.path !== "/api/auth/password" &&
    req.path !== "/api/auth/session"
  ) {
    res.status(403).json({
      error: "password_change_required",
      detail: "Set your own password before using the dashboard.",
    });
    return;
  }

  req.principal = principal;
  next();
}

/**
 * What a personal access token may not reach, whatever account it belongs to.
 *
 * Account administration and impersonation are refused outright; the
 * install-wide settings (the shared key, judgement mode, the standing policy)
 * are refused for anything but reading. The password and token endpoints are
 * listed here too, so the rule is in one place even though their handlers
 * refuse as well.
 */
export function tokenRefused(req: Request): boolean {
  const path = req.path;
  if (path.startsWith("/api/admin/") || path === "/api/admin") return true;
  if (path === "/api/auth/impersonate") return true;
  if (path === "/api/auth/password" || path === "/api/auth/tokens" || path.startsWith("/api/auth/tokens/")) return true;
  if (path.startsWith("/api/account/2fa")) return true;
  // Deleting the account and everything held about the person: never by a
  // per-machine token, which the desktop app holds by design.
  if (path === "/api/account" && req.method === "DELETE") return true;
  if (path.startsWith("/api/settings") && req.method !== "GET") return true;
  return false;
}

/** For endpoints only an account administrator may call. */
export function requireAdmin(req: AuthedRequest, res: Response): StoredUser | null {
  const principal = req.principal;
  // Belt and braces with the denylist in `impersonationRefusal`. If the account
  // being viewed happens to be an administrator too, `principal.user.admin` is
  // true and this would otherwise hand an admin power to a request made under
  // somebody else's name.
  if (principal?.kind === "user" && principal.impersonator) {
    res.status(403).json({
      error: "impersonation_read_only",
      detail: "Stop viewing as somebody else before managing accounts.",
    });
    return null;
  }
  if (!principal || principal.kind !== "user" || !principal.user.admin) {
    res.status(403).json({
      error: "admin_required",
      detail: "Only an account administrator can manage users.",
    });
    return null;
  }
  // An administrator reads other people's records (View as) and makes and
  // removes accounts. That is the account worth a second factor, so the admin
  // routes are refused until one is enrolled. Sign-in itself is not refused:
  // the person has to be able to reach their account page to enrol.
  if (principal.user.two_factor?.enabled !== true) {
    res.status(403).json({
      error: "two_factor_required",
      detail:
        "Administrator actions need two-step sign-in on this account. Turn it on under Account, then try again.",
    });
    return null;
  }
  return principal.user;
}
