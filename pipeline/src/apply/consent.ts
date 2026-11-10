// What somebody agreed to before Seeker sends an application in their name.
//
// ## Why this is separate from the typed phrase
//
// Turning the policy on already requires typing "send applications without
// asking me" into a box. That proves the act was deliberate. It does not prove
// they were told what it does — a phrase can be typed by somebody who read the
// four words and nothing else, and "deliberate" and "informed" are not the same
// property. So there are two gates and they check different things:
//
//   consent -> they were shown this text and agreed to it, and the record says
//              which wording and when
//   phrase  -> the act was deliberate rather than a mis-click
//
// Consent comes first. Agreeing to wording you have not been shown is not
// consent, so the dashboard shows the text, records the agreement, and only then
// offers the box.
//
// ## Where the record lives, and why here
//
// In `config/auto-apply-policy.json`, on the profile, beside `enabled`. Not on
// the account in `config/users.json`, and the difference matters:
//
//   - The policy file is what the autopilot already reads. A consent record in
//     any other file would mean the thing that sends applications either checks
//     a second file or, far more likely, does not check at all and trusts that
//     whatever wrote `enabled: true` had checked. CLAUDE.md has that failure
//     five times over: the check has to live where the act happens.
//   - One record. A copy on the account and a copy here is two sources of truth
//     for one fact, and the one edited last wins silently.
//   - The policy is per profile. A person running two searches consents for each
//     of them, which is the honest granularity: it is that profile's Source of
//     Truth that gets sent to that profile's employers.
//
// ## What this file deliberately does NOT do
//
// It does not compare the digest at run time. `mayAutoApply` checks presence and
// withdrawal, exactly as `mayReadMailbox` does, and for the reason that function
// gives: an ambiguous record resolves the safe way, and nothing else is inferred.
// Enforcing a digest match would mean editing a comma in the wording below
// silently stops every install's applications overnight, and a system that
// stopped sending looks precisely like a quiet fortnight in somebody's field.
//
// The version and the digest are still recorded, and the dashboard says when the
// wording has moved since somebody agreed, so the difference is visible where a
// person can act on it rather than enforced where it can only surprise them.

import { createHash } from "node:crypto";

/**
 * Bump this whenever CONSENT_TEXT changes in a way that changes what somebody is
 * agreeing to. Fixing a typo is not that; adding a board, a behaviour, or a risk
 * is.
 */
export const APPLY_CONSENT_VERSION = "2026-10-18.1";

/**
 * The first wording that told somebody a "why do you want this role" question
 * on a SEEK Quick Apply form may be answered for them (Danny, 18 October
 * 2026). An agreement to anything older was given without being told that, so
 * it does not cover those answers, however much else it still permits.
 */
export const MOTIVATION_ANSWERS_SINCE = "2026-10-18.1";

/**
 * The wording. Shown in full before the agreement is recorded.
 *
 * Written to be read by somebody deciding, not to be defensible afterwards. The
 * SEEK paragraph in particular is here because it is a real risk to their
 * account and leaving it out would make everything above it worth less.
 */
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

/** sha256 of the wording, so a record says which text was agreed to. */
export function applyConsentDigest(text: string = APPLY_CONSENT_TEXT): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * One person's agreement, as stored on the profile's policy entry.
 *
 * The same shape as the mailbox consent in `server/src/invites.ts`, deliberately
 * — there is no reason for two consent records in one system to be read two
 * different ways, and the next one should be this shape too.
 */
export interface ApplyConsent {
  /** ISO timestamp. */
  granted_at: string;
  /** APPLY_CONSENT_VERSION as it stood. */
  version: string;
  /** Digest of the wording as it stood. */
  wording_sha: string;
  /** Set when withdrawn. The record is kept rather than deleted. */
  withdrawn_at?: string;
}

/**
 * Read a stored consent record, or nothing.
 *
 * Absent and malformed both mean no. A half-written record is not evidence that
 * somebody agreed to anything.
 */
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

/**
 * Whether this profile may have applications sent for it.
 *
 * The one function anything sending an application has to call, and the rule is
 * the same shape as every other absence rule here: **no record means no.** Not
 * "the policy says enabled so presumably", not "they registered so they must
 * have meant it", and not "an earlier version did not require this".
 *
 * Withdrawal wins over the grant regardless of dates, for the reason
 * `mayReadMailbox` gives: the safe reading of an ambiguous consent record is the
 * one that does less.
 */
export function mayAutoApply(consent: ApplyConsent | null | undefined): boolean {
  if (consent === null || consent === undefined) return false;
  if (consent.withdrawn_at !== undefined) return false;
  return true;
}

/** A wording version, `YYYY-MM-DD.N`, as numbers to compare; null when it is not one. */
function versionParts(version: string): [number, number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/.exec(version.trim());
  if (m === null) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

/**
 * Whether an agreement covers what a wording first said at `since`: granted,
 * not withdrawn, and to that wording or a later one.
 *
 * `mayAutoApply` deliberately ignores the version, so that editing a comma in
 * the wording never stops anybody's applications. This is the other case: a
 * new behaviour the old wording never mentioned, which an old agreement cannot
 * have agreed to. It only ever withholds that behaviour, never applying.
 *
 * Compared as numbers, never as strings: a record with no version is read as
 * "unknown" (`coerceApplyConsent`), which sorts after every digit, and
 * "2026-10-18.10" sorts before "2026-10-18.2". A version that is not a date
 * covers nothing.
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
