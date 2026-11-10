// Confirming that whoever typed an address can read it.
//
// ## What this is for, and what it deliberately is not
//
// Registration is open on this install, so anybody who reaches it can make an
// account. Without this, they can make one claiming an address that is not
// theirs — and that address is what the password reset mails a way in to. The
// check is narrow and worth stating plainly: it proves the person who signed up
// can read that mailbox, at that moment. It proves nothing about who they are.
//
// **It is not a spam control and not a rate limit.** `self-serve.ts` already
// carries both, in their own namespace, for the reason recorded there.
//
// ## Absent means not held to it
//
// An account with no verification record is an account that predates this, or
// one an administrator made by hand. Both must keep working untouched. A check
// that locked out every existing account the day it shipped would be an outage,
// not a security improvement — the same rule `modelAccess` and the consent block
// already follow, pointing the usual way: absent means what the host already did.
//
// So only `pending: true` refuses anything, and only self-registration sets it.
//
// ## The token is in a link, which reverses what reset-codes.ts chose
//
// That module avoided "a token in a URL" on purpose, and its reasoning was
// sound: a link can be prefetched by a mail scanner, survives in a browser's
// history, and is easier to shoulder-surf than a code typed once.
//
// The mail now carries both — the link for somebody on a phone who should not
// have to transcribe anything, and the code underneath for when the link is
// mangled by a client that rewrites URLs. They are the same secret shown two
// ways, so nothing new is exposed by adding the link: what makes it acceptable
// is that the token is single-use and short-lived, which is what makes a
// prefetch cost a resend rather than an account.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** How long a confirmation link works for. */
export const VERIFY_TTL_MINUTES = 60 * 24;

/**
 * A fresh token and the digest to store beside the account.
 *
 * Only the digest is written. A stored token is a password to the account in
 * everything but name — anybody who could read `users.json` could complete
 * somebody else's verification — and there is no reason to keep it once the
 * mail is away.
 */
export function mintVerifyToken(): { token: string; sha: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, sha: sha256(token) };
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Whether a token matches, in constant time.
 *
 * Compared as fixed-length digests rather than as strings, so the comparison
 * cannot be timed to recover a prefix. Both sides are always hashed, so an
 * absent record costs the same as a wrong token.
 */
export function verifyTokenMatches(storedSha: string | undefined, supplied: string): boolean {
  const a = Buffer.from(sha256(supplied), "hex");
  const b = Buffer.from(storedSha ?? "", "hex");
  if (a.length !== b.length || b.length === 0) return false;
  return timingSafeEqual(a, b);
}

/** Whether a confirmation is still within its window. */
export function verifyStillLive(sentAt: string | undefined): boolean {
  if (sentAt === undefined) return false;
  const at = Date.parse(sentAt);
  if (Number.isNaN(at)) return false;
  return Date.now() - at < VERIFY_TTL_MINUTES * 60 * 1000;
}

/**
 * An address that could plausibly receive mail.
 *
 * Deliberately loose. The real check is whether the confirmation arrives, and a
 * stricter pattern here only ever rejects somebody's genuine address — the
 * failure mode is silent and the person has no way to argue with it.
 */
export function emailProblem(value: string): string | null {
  const address = value.trim();
  if (address === "") return "An email address is needed, so you can confirm it is yours.";
  if (address.length > 254) return "That address is too long.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    return "That does not look like an email address.";
  }
  return null;
}

/** The confirmation message. */
export function verifyMail(
  displayName: string,
  link: string,
  token: string,
): { subject: string; body: string } {
  return {
    subject: "Confirm your Seeker account",
    body: [
      `Hello ${displayName},`,
      "",
      "Confirm this address to finish setting up your Seeker account:",
      "",
      link,
      "",
      `The link works for ${String(VERIFY_TTL_MINUTES / 24 / 60)} day. If it has been mangled by`,
      "your mail app, open Seeker and paste this code instead:",
      "",
      `    ${token}`,
      "",
      "If you did not sign up, you can ignore this — the account cannot be used",
      "until somebody confirms this address.",
    ].join("\n"),
  };
}
