// Slowing down sign-in guessing, without ever locking anybody out.
//
// The previous version was a `Map` in the process, keyed on username-and-address,
// ten attempts per fifteen minutes, and honest in its comments about being a
// speed bump rather than a boundary. Three things were worth fixing and one
// thing was worth deliberately not doing.
//
// ## What changed and why
//
// **It survives a restart.** A counter cleared by every restart is a counter an
// attacker resets by waiting for a deploy, and this install redeploys nightly.
// Kept in `config/` beside the other per-host state, gitignored for the same
// reason `users.json` is: it is a record of who has been trying to get in.
//
// **It backs off instead of only refusing.** A flat cap costs an attacker
// nothing until the last attempt and then costs them a fifteen-minute wait; an
// increasing delay costs them every attempt from the fourth onwards. It costs a
// person who mistyped their password almost nothing — one second on the fourth
// try — which is the asymmetry worth having.
//
// **It counts the address separately.** The old key was the pair, so one address
// working through a list of usernames stayed under the limit indefinitely. Both
// counters are checked and the address one is deliberately larger, because a
// household behind one address is a normal thing and several people getting
// their password wrong on the same evening should not stop the next person.
//
// ## The lockout, and why it was refused before
//
// This said: **no lockout.** "On an install with no self-service password
// reset, locking an account after N failures hands anybody on the LAN a denial
// of service against a named person, and the only remedy is the administrator
// at a shell."
//
// That was right, and its premise no longer holds. A person can now reset their
// own password from the sign-in screen and a link arrives in their mail, so a
// locked account is a few minutes rather than a wait for somebody with a
// terminal. The denial of service is still real and is now bounded by the same
// thing that bounds the delay: it expires on its own.
//
// From the fifth failure the account is refused outright, for a window that
// doubles — one minute, two, four, eight — to an hour. Five is chosen to sit
// above ordinary mistyping: somebody who has genuinely forgotten which of their
// passwords it is gets four goes at full speed, and the ones after that are
// where guessing lives.
//
// **The refusal says how long, and says how to get back in.** A lockout that
// only says no is indistinguishable from a broken login, and the person is left
// hammering it, which extends the lockout they cannot see.
//
// This is still not a security boundary and does not pretend to be one. It is a
// speed bump on a login that sits on a LAN, and the real protection is that
// passwords are twelve characters of somebody's choosing behind scrypt.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { ROOT } from "./profiles.js";

const FILE = join(ROOT, "config", "sign-in-attempts.json");

/** How long a run of failures is remembered. */
const WINDOW_MS = 15 * 60 * 1000;

/** Failures against one username before it is refused outright. */
const USER_LIMIT = 10;

/**
 * Failures from one address before it is refused, across all usernames.
 *
 * Higher than the per-username limit on purpose. Several people share an address
 * — a household, a phone hotspot, a university network — and one person's bad
 * evening must not lock out the next. It is low enough that working through a
 * list of usernames from one place runs out quickly.
 */
const ADDRESS_LIMIT = 30;

/** Failures allowed at full speed before the delay starts. */
const FREE_ATTEMPTS = 3;

/** Failures against one username before it is locked out for a while. */
export const LOCKOUT_AFTER = 5;

/** The first lockout, doubling per failure after that. */
const LOCKOUT_BASE_MS = 60 * 1000;

/**
 * The longest a lockout can last.
 *
 * An hour rather than a day: the cost of being wrong here falls on a person who
 * has forgotten their password, and an attacker is already spending an hour per
 * four guesses long before this caps.
 */
const LOCKOUT_MAX_MS = 60 * 60 * 1000;

/** The delay never exceeds this, so a stuck client cannot hold a request open. */
const MAX_DELAY_MS = 20_000;

interface AttemptRecord {
  count: number;
  firstAt: number;
  lastAt: number;
}

interface AttemptFile {
  version: 1;
  entries: Record<string, AttemptRecord>;
}

let state: AttemptFile = { version: 1, entries: {} };
let dirty = false;
let saveTimer: NodeJS.Timeout | null = null;

/**
 * Load once at startup.
 *
 * Synchronous and best-effort: an unreadable file means starting from zero,
 * which is the same position as a fresh install. Unlike `users.json`, an empty
 * one here is not dangerous — it makes the throttle more permissive for fifteen
 * minutes, not the login open.
 */
function load(): void {
  try {
    const raw: unknown = JSON.parse(readFileSync(FILE, "utf8"));
    if (typeof raw !== "object" || raw === null) return;
    const entries = (raw as AttemptFile).entries;
    if (typeof entries !== "object" || entries === null) return;
    const now = Date.now();
    for (const [key, value] of Object.entries(entries)) {
      if (
        typeof value?.count === "number" &&
        typeof value?.firstAt === "number" &&
        now - value.firstAt < WINDOW_MS
      ) {
        state.entries[key] = {
          count: value.count,
          firstAt: value.firstAt,
          lastAt: typeof value.lastAt === "number" ? value.lastAt : value.firstAt,
        };
      }
    }
  } catch {
    // No file, or an unreadable one. Start empty.
  }
}
load();

/**
 * Write, debounced.
 *
 * A failed sign-in is not worth a synchronous disk write, and a burst of them —
 * which is exactly the case this exists for — should not become a burst of
 * writes to an SD card.
 */
function scheduleSave(): void {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!dirty) return;
    dirty = false;
    try {
      prune();
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, JSON.stringify(state, null, 2), "utf8");
    } catch {
      // Best effort. Losing this costs a more permissive throttle, never a
      // failed sign-in.
    }
  }, 2000);
  // Do not hold the process open for a counter file.
  saveTimer.unref?.();
}

function prune(): void {
  const now = Date.now();
  for (const [key, value] of Object.entries(state.entries)) {
    if (now - value.firstAt > WINDOW_MS) delete state.entries[key];
  }
}

function read(key: string): AttemptRecord | null {
  const entry = state.entries[key];
  if (!entry) return null;
  if (Date.now() - entry.firstAt > WINDOW_MS) {
    delete state.entries[key];
    return null;
  }
  return entry;
}

function bump(key: string): void {
  const now = Date.now();
  const entry = read(key);
  if (!entry) {
    state.entries[key] = { count: 1, firstAt: now, lastAt: now };
  } else {
    entry.count += 1;
    entry.lastAt = now;
  }
  scheduleSave();
}

function userKey(username: string): string {
  return `user:${username}`;
}

function addressKey(ip: string): string {
  return `addr:${ip}`;
}

export interface ThrottleVerdict {
  /** Refuse this attempt outright. */
  blocked: boolean;
  /**
   * Refused because this username is locked out, rather than because a shared
   * address has run out of budget. Told apart so the screen can say which, and
   * offer the reset that ends one of them and not the other.
   */
  lockedOut: boolean;
  /** Seconds until the relevant window expires, for a Retry-After header. */
  retryAfterSeconds: number;
  /** How long to wait before answering, when not blocked. */
  delayMs: number;
}

/**
 * What to do with this attempt, before checking the password.
 *
 * The delay is returned rather than applied so the caller decides where it sits
 * in the request. It belongs before the answer, not before the password check,
 * so that a slow response cannot be used to tell a real username from a fake one
 * — the constant-time argument the login already makes with a throwaway hash.
 */
export function verdict(username: string, ip: string): ThrottleVerdict {
  const user = read(userKey(username));
  const addr = read(addressKey(ip));

  const worst = Math.max(user?.count ?? 0, addr?.count ?? 0);

  // The lockout window is measured from the LAST failure, not the first.
  // Measuring from the first would let somebody keep guessing at the end of a
  // window that started while they were still allowed to.
  const failures = user?.count ?? 0;
  const lockMs =
    failures < LOCKOUT_AFTER
      ? 0
      : Math.min(LOCKOUT_MAX_MS, LOCKOUT_BASE_MS * 2 ** (failures - LOCKOUT_AFTER));
  const lockedUntil = lockMs === 0 ? 0 : (user?.lastAt ?? 0) + lockMs;
  const lockedOut = lockedUntil > Date.now();

  const blocked =
    lockedOut || (user?.count ?? 0) >= USER_LIMIT || (addr?.count ?? 0) >= ADDRESS_LIMIT;

  const oldest = Math.min(user?.firstAt ?? Infinity, addr?.firstAt ?? Infinity);
  const windowSeconds = Number.isFinite(oldest)
    ? Math.max(1, Math.ceil((oldest + WINDOW_MS - Date.now()) / 1000))
    : 0;
  // Whichever ends later, so the number on screen is one somebody can wait out
  // rather than one that expires into another refusal.
  const retryAfterSeconds = lockedOut
    ? Math.max(windowSeconds, Math.ceil((lockedUntil - Date.now()) / 1000))
    : windowSeconds;

  // Doubling from the fourth failure: 1s, 2s, 4s, 8s, 16s, then capped.
  const over = Math.max(0, worst - FREE_ATTEMPTS);
  const delayMs = over === 0 ? 0 : Math.min(MAX_DELAY_MS, 2 ** (over - 1) * 1000);

  return { blocked, lockedOut, retryAfterSeconds, delayMs };
}

/**
 * The address a request is limited by.
 *
 * Behind the Cloudflare tunnel every request reaches this process from the
 * tunnel container, so `req.ip` was one string for the whole internet: thirty
 * failed sign-ins from anyone locked everyone out, and five signups anywhere
 * froze registration for everyone. cloudflared carries the visitor's address in
 * `CF-Connecting-IP`.
 *
 * The header is believed only when the socket peer is a loopback or private
 * address -- the tunnel container, or a LAN device. From a public peer it is a
 * claim anybody can type. A LAN device could forge it to dodge its own budget,
 * and that is accepted: a device on the LAN is already inside the position
 * this install takes, and the failure being closed here is one stranger
 * exhausting another's budget from the open internet.
 *
 * `X-Forwarded-For` is deliberately not read. Express's `trust proxy` reads it,
 * and with one trusted hop a direct client's own header becomes their address,
 * which is the bypass in the other direction.
 */
export function clientAddress(req: { ip?: string; header(name: string): string | undefined }): string {
  const peer = req.ip ?? "?";
  const forwarded = (req.header("cf-connecting-ip") ?? "").trim();
  if (forwarded !== "" && isPrivatePeer(peer) && looksLikeAddress(forwarded)) return forwarded;
  return peer;
}

const PRIVATE_PEER =
  /^(?:::1|::ffff:)?(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)|^::1$|^fe80:|^f[cd][0-9a-f]{2}:/i;

function isPrivatePeer(peer: string): boolean {
  return PRIVATE_PEER.test(peer);
}

function looksLikeAddress(value: string): boolean {
  return /^[0-9a-f.:]{3,45}$/i.test(value) && (value.includes(".") || value.includes(":"));
}

export function recordFailure(username: string, ip: string): void {
  bump(userKey(username));
  bump(addressKey(ip));
}

/**
 * Clear the username's counter after a successful sign-in.
 *
 * The address counter is deliberately left alone. Somebody who works through a
 * list of usernames and eventually gets one right should not have their address
 * budget reset by the success — that would make the address counter useless
 * against exactly the case it was added for. It expires on its own.
 */
export function clearFailures(username: string): void {
  delete state.entries[userKey(username)];
  scheduleSave();
}

export interface FailureSummary {
  key: string;
  count: number;
  firstAt: string;
  lastAt: string;
}

/**
 * Current failure counters, newest first.
 *
 * Surfaced on the Accounts page: nobody can react to attempts nobody can see,
 * and a run of failures against a real username is the one thing here worth a
 * person's attention.
 */
export function recentFailures(): FailureSummary[] {
  prune();
  return Object.entries(state.entries)
    .map(([key, value]) => ({
      key,
      count: value.count,
      firstAt: new Date(value.firstAt).toISOString(),
      lastAt: new Date(value.lastAt).toISOString(),
    }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}
