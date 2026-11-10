// Two-step sign-in for the smoke suites, done the way a person does it.
//
// Administrator routes refuse an account without two-step sign-in
// (`requireAdmin`, auth.ts), and from the day that shipped every admin
// assertion in auth.smoke.mjs and reads.smoke.mjs failed on
// `two_factor_required`. The suites now enrol the fixture administrator through
// the real endpoints (`/api/account/2fa/begin` and `/enable`) and sign in with a
// code computed here, so the gate is exercised rather than bypassed: nothing
// writes `two_factor` into users.json directly.
//
// Plain .mjs, because the smoke suites run under `node` without a TypeScript
// loader, so `src/totp.ts` cannot be imported. This is RFC 6238 again, in
// twenty lines; `totp.test.ts` checks the server's copy against the RFC's test
// vectors, and the sign-in itself checks this one, because a wrong code here is
// a refused sign-in.
//
// The secret is passed from the suite that enrols to the suites that sign in
// after it through a file under SEEKER_ROOT, the scratch tree run-smoke.sh
// creates and deletes. It is a test account's test secret and never a real one.

import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;

function decode(secret) {
  let bits = "";
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    bits += ALPHABET.indexOf(ch).toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** The six-digit code for a 30-second step. */
export function codeFor(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const value = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(value % 1_000_000).padStart(6, "0");
}

export function currentStep(at = Date.now()) {
  return Math.floor(at / 1000 / STEP_SECONDS);
}

/**
 * A code the server has not seen yet.
 *
 * The server refuses a code from a step at or below the last one it accepted
 * (a replay), so two sign-ins inside one 30-second step need the second to
 * wait for the next step. Waits at most one step.
 */
export async function freshCode(secret, lastUsedStep) {
  let step = currentStep();
  if (lastUsedStep !== undefined && step <= lastUsedStep) {
    const nextAt = (lastUsedStep + 1) * STEP_SECONDS * 1000;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextAt - Date.now()) + 250));
    step = currentStep();
  }
  return { code: codeFor(secret, step), step };
}

function stateFile() {
  const root = (process.env.SEEKER_ROOT ?? "").trim();
  if (root === "") return null;
  return join(root, "smoke-state", "admin-two-factor.json");
}

/** Record the enrolled secret, and the last step used, for the suites that follow. */
export function saveAdminTwoFactor(state) {
  const file = stateFile();
  if (file === null) return false;
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(state), "utf8");
  return true;
}

/** The secret the auth suite enrolled, or null when it has not run under this root. */
export function loadAdminTwoFactor() {
  const file = stateFile();
  if (file === null) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed?.secret === "string" ? parsed : null;
  } catch {
    return null;
  }
}
