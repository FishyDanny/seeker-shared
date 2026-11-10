// Six digits from an app on somebody's phone.
//
// RFC 6238 over RFC 4226: HMAC-SHA1 of a 30-second counter, truncated to six
// digits. Written out rather than taken as a dependency because it is forty
// lines of arithmetic against a specification with published test vectors, and
// `totp.test.ts` runs those vectors -- an implementation that passes them is
// interoperable with every authenticator app by construction.
//
// SHA-1 is correct here and is not a lapse. It is what the specification says
// and what every authenticator app implements; the security of a TOTP does not
// rest on the hash being collision-resistant, and an installation using SHA-256
// would simply not work with the app the person already has.
//
// ## The secret cannot be hashed, and that is worth stating
//
// Verifying a code means recomputing it, which means holding the secret. It is
// the one credential in `users.json` that is not a one-way digest. What can be
// hashed is hashed: the recovery codes are stored as digests, because those are
// only ever compared.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Seconds per code. Every authenticator app assumes 30. */
const STEP = 30;
const DIGITS = 6;

/**
 * How many steps either side of now are accepted.
 *
 * One, which is the usual choice and buys about ninety seconds of tolerance for
 * a phone clock that has drifted and for somebody typing slowly. Zero rejects
 * people whose clock is a few seconds out, which reads to them as "my code is
 * wrong" with nothing to do about it.
 */
const WINDOW = 1;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A new secret, base32, in the length authenticator apps expect. */
export function newSecret(): string {
  const bytes = randomBytes(20);
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    out += ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  }
  return out;
}

/** Base32 back to bytes. Ignores spaces and padding, which people paste. */
function decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const ch of clean) {
    const at = ALPHABET.indexOf(ch);
    if (at === -1) continue;
    bits += at.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/** The code for one counter value. Exported for the specification's vectors. */
export function codeFor(secret: string, counter: number): string {
  const buf = Buffer.alloc(8);
  // Written as two 32-bit halves because a counter beyond 2^53 is not
  // representable, and bitwise operators would truncate to 32 bits silently.
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);

  const mac = createHmac("sha1", decode(secret)).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * Whether a typed code is right for this secret, now.
 *
 * Compared in constant time, and every candidate is computed before any is
 * compared, so the number of steps tried leaks nothing about which matched.
 * `at` exists so tests can fix the clock; nothing else passes it.
 */
export function verifyCode(secret: string, typed: string, at: number = Date.now()): boolean {
  return verifyCodeStep(secret, typed, at) !== null;
}

/**
 * The same check, answering WHICH step the code was good for, or null.
 *
 * The step is what makes a replay detectable: the caller records the last
 * accepted step against the account, and `isReplay` refuses a code at or below
 * it. Every candidate is still computed before any is compared.
 */
export function verifyCodeStep(secret: string, typed: string, at: number = Date.now()): number | null {
  const clean = typed.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return null;

  const counter = Math.floor(at / 1000 / STEP);
  const wanted = Buffer.from(clean, "utf8");
  let matched: number | null = null;
  for (let drift = -WINDOW; drift <= WINDOW; drift += 1) {
    const candidate = Buffer.from(codeFor(secret, counter + drift), "utf8");
    if (candidate.length === wanted.length && timingSafeEqual(candidate, wanted)) matched = counter + drift;
  }
  return matched;
}

/** A code at or below the last accepted step has already been used. */
export function isReplay(lastUsedStep: number | undefined, step: number): boolean {
  return lastUsedStep !== undefined && step <= lastUsedStep;
}

/**
 * The digest a recovery code is stored as.
 *
 * Here rather than beside the enrolment endpoint, because the sign-in path
 * has to compute the same value and two implementations of "normalise then
 * hash" would eventually disagree about a space. A code that verifies when it
 * is created and not when it is used is worse than one that never worked.
 *
 * Recovery codes CAN be hashed, unlike the TOTP secret, because they are only
 * ever compared. What can be one-way here is.
 */
export function recoveryDigest(code: string): string {
  return createHash("sha256")
    .update(code.replace(/[\s-]/g, "").toUpperCase())
    .digest("hex");
}

/**
 * The URI an authenticator app scans.
 *
 * The issuer appears twice by convention -- as a label prefix and as a
 * parameter -- because apps disagree about which they read, and one that reads
 * neither shows the account as a bare username among everybody else's.
 */
export function otpauthUri(username: string, secret: string, issuer = "Seeker"): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(DIGITS),
    period: String(STEP),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
