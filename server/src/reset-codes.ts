// Single-use codes that let somebody set their own password.
//
// ## The problem this replaces
//
// Before this, a forgotten password meant: the administrator sets a temporary
// one, sends it over whatever chat app is to hand, and the account is flagged to
// force a change on next sign-in. That works, and it has one weakness that is
// not about cryptography at all — **the temporary password stays in the chat
// history**, on both phones, indefinitely, and it is a password the
// administrator also knows.
//
// A code fixes exactly that and nothing else. The administrator generates one,
// sends it the same way over the same chat app, and the person types it and
// chooses a password the administrator never learns. What is left in the chat
// log is a string that stopped working the moment it was used.
//
// ## Two routes to a code, and this module is indifferent to which
//
// **An administrator mints one** from Setup and sends it however they like.
// That is what this was built for and it still works on every install.
//
// **Or the person asks for one themselves**, and `self-serve.ts` mails it. That
// was added on 20 August 2026 and reverses what this header used to say, so the
// old reasoning is recorded here rather than deleted -- it was right about the
// costs and wrong about whether they were worth paying.
//
// It said email would mean "a credential, a deliverability problem, and a token
// in a URL". Two of the three were avoided rather than accepted: there is no
// credential, because `mail.ts` names a command and holds no password, exactly
// as `digest-send.ts` and `apply-accounts.json` do; and there is no token in a
// URL, because what gets mailed is the same twelve-character code somebody
// types into the same form. Deliverability is real and unsolved, which is why
// the sign-in screen offers the ask-an-administrator route whenever the host has
// no transport, and why nothing here changed to accommodate the new caller.
//
// What DID change is who can trigger a mint. That is why `self-serve.ts` carries
// its own rate-limit namespace and answers identically for a username that does
// not exist: this module hands out live credentials-in-waiting, and it now does
// so at the request of anybody on the internet who knows a username.
//
// ## Why in memory rather than on disk
//
// A code lives for thirty minutes and dies on restart. Persisting it would mean
// a file of live credentials-in-waiting surviving reboots for no benefit: if the
// server restarted, the person can ask for another one, and the request costs a
// message.
//
// This is the opposite trade from the sign-in throttle, which was moved TO disk
// in the same work — and the difference is the direction each fails in. A lost
// throttle counter makes the system more permissive, so it must survive. A lost
// reset code makes it less permissive, so it need not.

import { randomBytes, timingSafeEqual } from "node:crypto";

/** Thirty minutes. Long enough to send a message and read it, short enough that a stale code in a chat log is inert. */
const TTL_MS = 30 * 60 * 1000;

interface PendingReset {
  userId: string;
  code: string;
  expiresAt: number;
}

const pending = new Map<string, PendingReset>();

function prune(): void {
  const now = Date.now();
  for (const [id, entry] of pending) {
    if (entry.expiresAt < now) pending.delete(id);
  }
}

/**
 * Mint a code for this account, replacing any outstanding one.
 *
 * Replacing rather than adding: two live codes for one account means one of them
 * is a credential nobody is tracking, and the person only ever has the newest
 * message anyway.
 *
 * Grouped in fours because it is read aloud and typed by hand at least as often
 * as it is pasted.
 */
export function mintResetCode(userId: string): { code: string; expiresInMinutes: number } {
  prune();
  const raw = randomBytes(6).toString("hex").toUpperCase();
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
  pending.set(userId, { userId, code, expiresAt: Date.now() + TTL_MS });
  return { code, expiresInMinutes: Math.round(TTL_MS / 60000) };
}

/**
 * Check a code and consume it.
 *
 * Single-use: consumed whether or not the password that came with it was
 * acceptable would be wrong — somebody who typed a code correctly and a password
 * too short should not have to ask for another code. So the caller validates the
 * password first and only then consumes.
 *
 * Constant-time comparison, and the same answer for an unknown user as for a
 * wrong code: this endpoint is reachable without a session, and a distinguishable
 * refusal would turn it into an account-existence oracle.
 */
export function checkResetCode(username: string, userId: string | null, code: string): boolean {
  prune();
  if (userId === null) {
    // No such account. Still burn the time a real comparison costs, so the
    // answer does not say whether the username exists.
    const decoy = randomBytes(6).toString("hex").toUpperCase();
    constantTimeEqual(code, decoy);
    return false;
  }
  const entry = pending.get(userId);
  if (!entry) return false;
  if (entry.expiresAt < Date.now()) {
    pending.delete(userId);
    return false;
  }
  return constantTimeEqual(code.trim().toUpperCase(), entry.code);
}

export function consumeResetCode(userId: string): void {
  pending.delete(userId);
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Whether an account has a live code, for the admin screen. Never the code itself. */
export function hasPendingReset(userId: string): boolean {
  prune();
  return pending.has(userId);
}
