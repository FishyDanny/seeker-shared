// The consent gate on the standing policy.
//
// This is the run-time half. The server refuses to *write* `enabled: true`
// without a consent record, but a file can arrive at the pipeline by other
// routes -- edited by hand on the host, restored from a backup taken before
// consent existed, pushed by `deploy-pi.mjs --push-profiles`, or written by an
// older build of the server. The rule that matters is therefore the one here:
// **the thing that sends applications decides for itself whether it may.**
//
// What is being checked is that the two questions stay separate and are only
// ever combined one way:
//
//   does the file ask for automatic applying?   -> `enabled` in the JSON
//   did somebody agree to it?                   -> `consent` in the JSON
//   may anything be sent?                       -> both, and nothing else
//
// And that the refusal is not silent, which is the failure mode docs/checks.md
// says this repository has shipped five times. `consentBlocked` is what lets the
// autopilot say "nobody agreed" instead of "disabled", and those two send
// somebody to two completely different places.

import { coerceProfile } from "../src/apply/policy.js";
import {
  APPLY_CONSENT_TEXT,
  APPLY_CONSENT_VERSION,
  MOTIVATION_ANSWERS_SINCE,
  applyConsentDigest,
  consentCovers,
} from "../src/apply/consent.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

console.log("the consent gate on the standing policy");

const AGREED = {
  granted_at: "2026-08-26T01:00:00.000Z",
  version: APPLY_CONSENT_VERSION,
  wording_sha: applyConsentDigest(),
};
const WITHDRAWN = { ...AGREED, withdrawn_at: "2026-08-27T01:00:00.000Z" };

// The one case that must send. It is first deliberately: every other assertion
// below is that something is false, and a mistake that made everything false
// would satisfy all of them. This is the presence assertion they rest on.
{
  const p = coerceProfile({ enabled: true, consent: AGREED, boards: ["seek"] });
  check("agreed and enabled: it applies", p.enabled === true);
  check("and nothing is reported as blocked", p.consentBlocked === false);
  check("and the record survives coercion", p.consent?.granted_at === AGREED.granted_at);
}

// --- the gate ---------------------------------------------------------------

{
  const p = coerceProfile({ enabled: true, boards: ["seek"] });
  check("enabled with no consent at all: it does not apply", p.enabled === false);
  check("and it says consent is why", p.consentBlocked === true);
  check("and reports no record", p.consent === null);
}

{
  const p = coerceProfile({ enabled: true, consent: WITHDRAWN, boards: ["seek"] });
  check("enabled with a withdrawn consent: it does not apply", p.enabled === false);
  check("and it says consent is why", p.consentBlocked === true);
  check(
    "and keeps the withdrawal date, which is what the run log quotes",
    p.consent?.withdrawn_at === WITHDRAWN.withdrawn_at,
  );
}

// The distinction the whole `consentBlocked` field exists for. Both of these are
// off; only one of them is off for a reason somebody has to act on.
{
  const p = coerceProfile({ enabled: false, consent: AGREED, boards: ["seek"] });
  check("agreed but switched off: it does not apply", p.enabled === false);
  check(
    "and consent is NOT blamed for it -- they turned it off themselves",
    p.consentBlocked === false,
  );
}

{
  const p = coerceProfile({ enabled: false, boards: ["seek"] });
  check("off with no consent: it does not apply", p.enabled === false);
  check(
    "and consent is not blamed either, because nothing asked to apply",
    p.consentBlocked === false,
  );
}

// --- malformed records are not agreements -----------------------------------

const junk: Array<[string, unknown]> = [
  ["true", true],
  ["a string", "yes"],
  ["an empty object", {}],
  ["an array", []],
  ["a date with no digest", { granted_at: "2026-08-26T00:00:00Z" }],
  ["a digest with no date", { wording_sha: applyConsentDigest() }],
  ["a blank date", { granted_at: "", wording_sha: applyConsentDigest() }],
];
for (const [label, consent] of junk) {
  const p = coerceProfile({ enabled: true, consent, boards: ["seek"] });
  check(`consent as ${label} is not an agreement`, p.enabled === false && p.consentBlocked === true);
}

// --- a consent to older wording still counts --------------------------------
//
// Deliberate, and the same choice `mayReadMailbox` makes. Enforcing the digest
// at run time would mean editing a comma in the wording silently stops every
// install overnight, and a system that quietly stopped sending is exactly what a
// quiet fortnight in somebody's field looks like. The dashboard reports the
// difference instead, where a person can act on it.
{
  const old = { granted_at: "2026-01-01T00:00:00Z", version: "2020-01-01.1", wording_sha: "deadbeef" };
  const p = coerceProfile({ enabled: true, consent: old, boards: ["seek"] });
  check("an agreement to older wording still permits applying", p.enabled === true);
  check("and it is not reported as blocked", p.consentBlocked === false);
}

// --- a why-this-role answer needs the wording that mentions it ---------------
//
// Danny, 18 October 2026: the autopilot may answer "why do you want this role"
// on SEEK Quick Apply forms. The wording that says so is 2026-10-18.1. An
// agreement to older wording still permits applying (above), and only that one
// answer waits until somebody agrees to the wording that mentions it.
{
  check("the wording is version 2026-10-18.1", APPLY_CONSENT_VERSION === "2026-10-18.1", APPLY_CONSENT_VERSION);
  check("motivation answers start with that version", MOTIVATION_ANSWERS_SINCE === APPLY_CONSENT_VERSION);
  check(
    "and the wording says what the exception is, and that it is the only one",
    /on a SEEK Quick Apply form only, a "why do you want this role" question is answered from the reason you recorded/.test(APPLY_CONSENT_TEXT) &&
      /every other held-back question stays held back/.test(APPLY_CONSENT_TEXT),
  );
  check("the current agreement covers it", consentCovers(AGREED, MOTIVATION_ANSWERS_SINCE));
  const older = { granted_at: "2026-09-22T00:00:00Z", version: "2026-08-26.1", wording_sha: "abc" };
  check("an agreement to the 26 August wording does not", !consentCovers(older, MOTIVATION_ANSWERS_SINCE));
  check("yet it still permits applying", coerceProfile({ enabled: true, consent: older, boards: ["seek"] }).enabled === true);
  check("a withdrawn current agreement does not cover it", !consentCovers(WITHDRAWN, MOTIVATION_ANSWERS_SINCE));
  check("nor a record with no version, read as unknown", !consentCovers({ ...AGREED, version: "unknown" }, MOTIVATION_ANSWERS_SINCE));
}

// --- nothing else about the policy moved ------------------------------------

{
  const p = coerceProfile({
    enabled: true,
    consent: AGREED,
    boards: ["seek"],
    dailyCap: 3,
    minScore: 82,
  });
  check("the rest of the policy is untouched by any of this", p.dailyCap === 3 && p.minScore === 82);
  check("and the board list too", p.boards.length === 1 && p.boards[0] === "seek");
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
