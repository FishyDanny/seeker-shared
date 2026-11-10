// What a timed-out form read decides for the rest of an autopilot run.
//
// This path has never executed. It was written for #32 against a failure nobody
// can reproduce on demand, and the rehearsal that would exercise it needs a
// signed-in SEEK session — the one on this machine expired on 13 August 2026,
// checked rather than assumed. A branch that decides whether tonight's remaining
// applications happen should not also be the branch nothing has ever run.
//
// What these assertions cannot prove is the half that needs a browser: that a
// replacement context actually reads the next form. That is box 4 of #32 and it
// stays open. Saying so here rather than letting a green test imply otherwise.

import { decideAfterTimeout } from "../src/apply/autopilot.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const base = {
  company: "Dematic Pty Ltd",
  canRenew: true,
  renewals: 0,
  maxRenewals: 2,
  submitted: 0,
  slug: "danny",
};

console.log("\nWhat a timed-out form read decides\n");

// --- the case #32 exists for --------------------------------------------------
{
  const d = decideAfterTimeout(base);
  check("with a renewer available, the run continues", d.action === "renew", JSON.stringify(d));
  check(
    "and the employer is quarantined for the rest of it",
    d.quarantine === "dematic pty ltd",
    JSON.stringify(d),
  );
  check("nothing is reported as fatal", d.reason === undefined, JSON.stringify(d));
}

// --- the old behaviour, preserved exactly when no renewer is supplied ---------
//
// The safety argument was never "a timeout is survivable", it was "the context
// cannot be trusted afterwards". A caller that cannot replace the context must
// still stop, or this change would have made every existing caller less safe.
{
  const d = decideAfterTimeout({ ...base, canRenew: false, submitted: 3 });
  check("with no renewer, the run stops", d.action === "stop", JSON.stringify(d));
  check(
    "and says the context cannot be trusted and none is available",
    d.reason?.includes("no replacement is available") === true,
    d.reason,
  );
  check("and names the employer", d.reason?.includes("Dematic Pty Ltd") === true, d.reason);
  check(
    "and says how many had already been sent, which is the number that matters at 3am",
    d.reason?.includes("3 sent before this") === true,
    d.reason,
  );
  check(
    "the employer is STILL quarantined, even though the run is ending",
    d.quarantine === "dematic pty ltd",
    "the report is read afterwards and should say who it was",
  );
}

// --- a browser that keeps dying is a broken host, not a slow employer ---------
{
  const atCap = decideAfterTimeout({ ...base, renewals: 2, maxRenewals: 2 });
  check("at the renewal cap, the run stops", atCap.action === "stop", JSON.stringify(atCap));
  check(
    "and says the context was already replaced, rather than blaming the employer",
    atCap.reason?.includes("already replaced 2 time(s)") === true,
    atCap.reason,
  );
  const belowCap = decideAfterTimeout({ ...base, renewals: 1, maxRenewals: 2 });
  check(
    "one below the cap still renews, so the cap is a cap and not an off-by-one",
    belowCap.action === "renew",
    JSON.stringify(belowCap),
  );
}

// --- the nameless employer ----------------------------------------------------
//
// The failure this guards: adding "" to the quarantine set makes ONE timeout on
// an unnamed ad skip every other unnamed ad for the rest of the run, reported as
// `skipped_quarantined`, which reads exactly like the feature working.
{
  for (const company of ["", "   ", "\t"]) {
    const d = decideAfterTimeout({ ...base, company });
    check(
      `an employer named ${JSON.stringify(company)} is not quarantined`,
      d.quarantine === null,
      JSON.stringify(d),
    );
    check(
      "but the run still continues, because the timeout was real",
      d.action === "renew",
      JSON.stringify(d),
    );
  }
}

// --- keying ------------------------------------------------------------------
{
  const a = decideAfterTimeout({ ...base, company: "SafetyCulture" });
  const b = decideAfterTimeout({ ...base, company: "  safetyculture  " });
  check(
    "case and surrounding space do not make two employers out of one",
    a.quarantine === b.quarantine,
    `${a.quarantine} vs ${b.quarantine}`,
  );
  const c = decideAfterTimeout({ ...base, company: "SafetyCulture Pty Ltd" });
  check(
    "but a different name is a different key, which is the known weakness",
    c.quarantine !== a.quarantine,
    "one employer under several name strings is re-read under each; costs a form read, not an application",
  );
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
