// The auto-apply consent wording, mirrored from the pipeline.
//
// ## Why this is a copy
//
// The canonical file is `pipeline/src/apply/consent.ts`, and it lives there
// because that is where the act happens — the autopilot has to be able to refuse
// without asking a server anything. This server cannot import it: `rootDir`
// keeps the two builds apart, which is the same wall `hashPlan` and the USER.md
// block parser already sit on either side of.
//
// So the arrangement is the one this repository already uses for that: a copy,
// and a test that fails the moment the two stop matching.
// `server/test/apply-consent-drift.test.ts` compares the wording and the version
// byte for byte.
//
// **If you edit the wording, edit it there first.** A mirror that leads is a
// mirror that has already drifted; the digest recorded against somebody's
// agreement would then name text the thing doing the applying has never seen.
//
// CLAUDE.md records what happens when a mirrored function is written from
// imagination instead of from its original: `blockIds` matched a syntax neither
// real USER.md uses, found nothing in either argument, and every correctly
// written block was refused while the duplicate check passed by comparing
// against an empty set. That is the shape to avoid here.

import { createHash } from "node:crypto";

/** Mirror of APPLY_CONSENT_VERSION. */
export const APPLY_CONSENT_VERSION = "2026-10-18.1";

/** Mirror of MOTIVATION_ANSWERS_SINCE. */
export const MOTIVATION_ANSWERS_SINCE = "2026-10-18.1";

/** Mirror of APPLY_CONSENT_TEXT. */
export const APPLY_CONSENT_TEXT = `Seeker is about to be allowed to send job applications for you, without asking first each time. This is the one thing it does that cannot be undone, so here is exactly what it means.

WHAT IT WILL DO
When a role scores above the floor you set, Seeker reads the employer's real application form, fills it from your USER.md and your recorded answers, and submits it under your name. A person on the other end receives it and cannot tell it apart from one you sent yourself. There is no draft step and no review — that is what "without asking me" means.

WHAT IT SENDS
A resume, and above your cover-letter threshold a letter, both generated from the record you wrote. Every claim in them is drawn from a verified block in your USER.md. Nothing is invented, no number is rounded up, and no title is inflated. If the ad asks for something your record does not support, that is written down as a gap rather than papered over.

WHAT WILL STOP IT
It sends nothing if any question on the form has no answer — not a blank, not a guess. It sends nothing to a board you have not listed, nothing past your daily cap, nothing to an employer already in your submission ledger, and nothing at all while you have it paused. Every setting on this page can only ever stop an application. There is no setting that causes one to be sent that would not have been.

WHAT IT WILL NOT DO
It will not answer a legal declaration, a criminal-history question, a restraint, a consent, a self-identification question, a referee, or a motivation essay. Those are held back for you whatever else it knows, with one exception: on a SEEK Quick Apply form only, a "why do you want this role" question is answered from the reason you recorded for that kind of role and what the employer has published about itself. Where you have recorded no reason for that kind of role, that question waits for you too, and every other held-back question stays held back. It will not create an account for you and it never stores a password.

ABOUT SEEK SPECIFICALLY
SEEK's terms prohibit automated applications. Seeker applies there by driving a browser holding a session you signed in to yourself — it forges nothing and impersonates nobody — but the account is yours and any consequence of that falls on you. Employers' own application boards do not have this problem. You choose which boards are on.

WHERE IT RUNS
On whichever machine you have running it — the Raspberry Pi this site is served from, or your own computer through the desktop app. It runs when that machine runs. If nothing is running, nothing is sent.

YOU CAN WITHDRAW THIS
Turn it off on this page at any time. Withdrawing switches automatic applying off in the same act — it cannot be withdrawn and left on. Applications already sent cannot be recalled; Seeker cannot unsend anything.`;

/** Mirror of applyConsentDigest. */
export function applyConsentDigest(text: string = APPLY_CONSENT_TEXT): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Mirror of ApplyConsent. */
export interface ApplyConsent {
  granted_at: string;
  version: string;
  wording_sha: string;
  withdrawn_at?: string;
}

/** Mirror of coerceApplyConsent. Absent and malformed both mean no. */
export function coerceApplyConsent(raw: unknown): ApplyConsent | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.granted_at !== "string" || r.granted_at.trim() === "") return null;
  if (typeof r.wording_sha !== "string" || r.wording_sha.trim() === "") return null;
  const out: ApplyConsent = {
    granted_at: r.granted_at,
    version: typeof r.version === "string" ? r.version : "unknown",
    wording_sha: r.wording_sha,
  };
  if (typeof r.withdrawn_at === "string" && r.withdrawn_at.trim() !== "") {
    out.withdrawn_at = r.withdrawn_at;
  }
  return out;
}

/** Mirror of mayAutoApply. No record means no; withdrawal wins over the grant. */
export function mayAutoApply(consent: ApplyConsent | null | undefined): boolean {
  if (consent === null || consent === undefined) return false;
  if (consent.withdrawn_at !== undefined) return false;
  return true;
}

/** Mirror of versionParts. */
function versionParts(version: string): [number, number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(version.trim());
  if (m === null) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

/**
 * Mirror of consentCovers: granted, not withdrawn, and to the wording of
 * `since` or a later one, compared as numbers. A version that is not a date
 * ("unknown" included) covers nothing.
 */
export function consentCovers(consent: Pick<ApplyConsent, "version" | "withdrawn_at"> | null | undefined, since: string): boolean {
  // Absent and withdrawn are no, as in mayAutoApply. Only the version and the
  // withdrawal are read, so the settings view of a record answers as the record does.
  if (consent === null || consent === undefined || consent.withdrawn_at !== undefined) return false;
  const have = versionParts(consent.version);
  const need = versionParts(since);
  if (have === null || need === null) return false;
  for (let i = 0; i < have.length; i += 1) {
    if (have[i] !== need[i]) return (have[i] ?? 0) > (need[i] ?? 0);
  }
  return true;
}
