// The two copies of the auto-apply consent wording have to stay one wording.
//
// `pipeline/src/apply/consent.ts` is canonical: it is what the autopilot reads
// when it decides whether it may send anything, and it has to work with no
// server present. `server/src/apply-consent.ts` is the copy this server serves
// to the dashboard and stamps onto the record when somebody agrees. Neither can
// import the other in a build -- `rootDir` keeps them apart -- so the wording
// exists twice.
//
// Drift here is silent and it is dishonest in a specific way. The record says
// `wording_sha`, which is a claim that the person agreed to *that* text. If the
// server's copy moves and the pipeline's does not, the digest stamped against
// somebody's consent names text that nothing in the applying path has ever seen,
// and the audit trail asserts an agreement to a paragraph they were never shown.
// Nothing else in the system would notice: applications keep going out, the
// dashboard keeps rendering, and the only artefact is a hex string that matches
// nothing.
//
// This test imports both, which the build cannot do and a test can.

import {
  APPLY_CONSENT_TEXT as PIPELINE_TEXT,
  APPLY_CONSENT_VERSION as PIPELINE_VERSION,
  MOTIVATION_ANSWERS_SINCE as PIPELINE_SINCE,
  applyConsentDigest as pipelineDigest,
  coerceApplyConsent as pipelineCoerce,
  consentCovers as pipelineCovers,
  mayAutoApply as pipelineMay,
} from "../../pipeline/src/apply/consent.js";
import {
  APPLY_CONSENT_TEXT as SERVER_TEXT,
  APPLY_CONSENT_VERSION as SERVER_VERSION,
  MOTIVATION_ANSWERS_SINCE as SERVER_SINCE,
  applyConsentDigest as serverDigest,
  coerceApplyConsent as serverCoerce,
  consentCovers as serverCovers,
  mayAutoApply as serverMay,
} from "../src/apply-consent.js";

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

console.log("apply consent, mirrored");

// --- the wording itself -----------------------------------------------------

check("the wording is byte for byte the same", PIPELINE_TEXT === SERVER_TEXT, (() => {
  if (PIPELINE_TEXT === SERVER_TEXT) return "";
  // Name where, because a paragraph-long diff in a test log is unreadable.
  const a = PIPELINE_TEXT.split("\n");
  const b = SERVER_TEXT.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) {
      return `first difference at line ${i + 1}: pipeline ${JSON.stringify(a[i]?.slice(0, 70))} vs server ${JSON.stringify(b[i]?.slice(0, 70))}`;
    }
  }
  return "same lines, different line endings or trailing bytes";
})());

check("and so is the version", PIPELINE_VERSION === SERVER_VERSION, `${PIPELINE_VERSION} vs ${SERVER_VERSION}`);

check(
  "so the digest a record is stamped with is the digest the autopilot would compute",
  pipelineDigest() === serverDigest(),
  `${pipelineDigest().slice(0, 12)} vs ${serverDigest().slice(0, 12)}`,
);

// The presence assertion for the three above. Two empty strings are byte for
// byte the same, and a test that only compared them would pass hardest at the
// moment both copies had been deleted -- which is the vacuous pass docs/checks.md
// says every absence check in this repository has fallen for at least five times.
check("the wording is a real paragraph, not two empty strings", PIPELINE_TEXT.length > 800, `${PIPELINE_TEXT.length} chars`);
check("and it names the thing it is consent for", /application/i.test(PIPELINE_TEXT) && /withdraw/i.test(PIPELINE_TEXT));
check(
  "including the SEEK terms, which is the part somebody would be worst served by not seeing",
  /SEEK's terms prohibit automated applications/.test(PIPELINE_TEXT),
);

// --- and the two readers agree ----------------------------------------------

const cases: Array<[string, unknown, boolean]> = [
  ["nothing at all", undefined, false],
  ["null", null, false],
  ["an empty object", {}, false],
  ["a record with no granted_at", { wording_sha: "abc" }, false],
  ["a record with no digest", { granted_at: "2026-08-26T00:00:00Z" }, false],
  ["a blank granted_at", { granted_at: "   ", wording_sha: "abc" }, false],
  ["an array", [{ granted_at: "2026-08-26T00:00:00Z", wording_sha: "abc" }], false],
  ["a whole record", { granted_at: "2026-08-26T00:00:00Z", version: "1", wording_sha: "abc" }, true],
  [
    "a withdrawn record",
    { granted_at: "2026-08-26T00:00:00Z", version: "1", wording_sha: "abc", withdrawn_at: "2026-08-27T00:00:00Z" },
    false,
  ],
  [
    "a record withdrawn before it was granted, which is still withdrawn",
    { granted_at: "2026-08-27T00:00:00Z", version: "1", wording_sha: "abc", withdrawn_at: "2026-08-26T00:00:00Z" },
    false,
  ],
];

for (const [label, input, expected] of cases) {
  const p = pipelineMay(pipelineCoerce(input));
  const s = serverMay(serverCoerce(input));
  check(`${label}: both say ${expected ? "yes" : "no"}`, p === expected && s === expected, `pipeline ${p}, server ${s}`);
}

// --- which agreements cover a why-this-role answer --------------------------
//
// The wording of 2026-10-18.1 is the first to say the autopilot may answer
// "why do you want this role" on a SEEK Quick Apply form. Both copies have to
// agree on that version and on which records cover it, or the dashboard and
// the autopilot would disagree about whether somebody was told.

check("the version motivation answers start from is the same", PIPELINE_SINCE === SERVER_SINCE, `${PIPELINE_SINCE} vs ${SERVER_SINCE}`);
check("and it is the current wording, so agreeing now covers it", PIPELINE_SINCE === PIPELINE_VERSION);
check(
  "the wording names the one exception and keeps the rest held back",
  /SEEK Quick Apply form only, a "why do you want this role" question/.test(PIPELINE_TEXT) &&
    /every other held-back question stays held back/.test(PIPELINE_TEXT),
);

const covering: Array<[string, unknown, boolean]> = [
  ["the current wording", { granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.1", wording_sha: "abc" }, true],
  ["a later wording", { granted_at: "2026-12-01T00:00:00Z", version: "2026-11-30.2", wording_sha: "abc" }, true],
  ["the 26 August wording", { granted_at: "2026-09-22T00:00:00Z", version: "2026-08-26.1", wording_sha: "abc" }, false],
  ["no version, read as unknown", { granted_at: "2026-10-19T00:00:00Z", wording_sha: "abc" }, false],
  ["a version that is not a date", { granted_at: "2026-10-19T00:00:00Z", version: "9", wording_sha: "abc" }, false],
  [
    "the current wording, withdrawn",
    { granted_at: "2026-10-19T00:00:00Z", version: "2026-10-18.1", wording_sha: "abc", withdrawn_at: "2026-10-20T00:00:00Z" },
    false,
  ],
  ["nothing at all", undefined, false],
];
for (const [label, input, expected] of covering) {
  const p = pipelineCovers(pipelineCoerce(input), PIPELINE_SINCE);
  const s = serverCovers(serverCoerce(input), SERVER_SINCE);
  check(`${label}: both say it ${expected ? "covers" : "does not cover"} a why-this-role answer`, p === expected && s === expected, `pipeline ${p}, server ${s}`);
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
