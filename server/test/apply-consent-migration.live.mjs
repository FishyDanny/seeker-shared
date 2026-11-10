// What happens to a profile that had applying switched on before consent existed.
//
// This is the case nothing else covers, because it cannot be reached through the
// API any more: `writePolicySettings` never writes `enabled: true` with no
// agreement behind it, so the only way into this state is a file that predates
// the rule -- which is exactly what every install has. On the Pi it is `danny`.
//
// Three separate things have to be true about it, and each one failed silently in
// an earlier version of some other check in this repository:
//
//   1. It sends nothing. The loader in the pipeline computes `enabled` as the
//      conjunction, so the file saying `true` does not make it so.
//   2. Every surface AGREES it sends nothing. The settings page, the Today panel
//      and the desktop app each had their own copy of "is applying on", and one
//      of them read the raw flag. A panel that contradicts the run it describes
//      is worse than no panel, because it is believed.
//   3. Touching any setting settles the file, so it stops asserting something
//      that is not happening.
//
// The caller supplies a THROWAWAY profile. This test deliberately puts it into a
// state the server will not produce, by editing the policy file on the host, and
// then checks the system tells the truth about it.
//
//   node apply-consent-migration.live.mjs <base-url> <user> <pass> <profile> <ssh-host> <remote-dir>

const [, , BASE, USER, PASS, PROFILE, SSH, DIR] = process.argv;
if (!BASE || !USER || !PASS || !PROFILE || !SSH || !DIR) {
  console.error(
    "usage: apply-consent-migration.live.mjs <base-url> <user> <pass> <profile> <ssh-host> <remote-dir>",
  );
  process.exit(2);
}

import { execFileSync } from "node:child_process";

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

let cookie = "";
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie === "" ? {} : { cookie }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/**
 * Put the throwaway profile into the pre-consent state, on the host.
 *
 * Written as a python one-liner over ssh rather than as a whole-file overwrite:
 * this file holds every other profile's standing instruction, including a real
 * person's, and a test that rewrote it wholesale would be one bad quote away
 * from clearing somebody's policy.
 */
function setLegacyState() {
  const script = [
    "import json",
    // Relative, because the command below cds there first and a tilde inside a
    // python string literal is a directory called "~" rather than a home
    // directory. It fails loudly, which is the only reason it is worth a comment.
    'p = "config/auto-apply-policy.json"',
    "d = json.load(open(p))",
    `e = d.setdefault("profiles", {}).setdefault("${PROFILE}", {})`,
    'e["enabled"] = True',
    'e.pop("consent", None)',
    'e["dailyCap"] = 9',
    'json.dump(d, open(p, "w"), indent=2)',
    'print("legacy state set")',
    // Joined with semicolons, not newlines. `JSON.stringify` escapes a newline
    // as a backslash and an "n", the shell passes those two characters straight
    // through, and python reads a line continuation followed by an "n" -- which
    // is a syntax error rather than a wrong result, so at least it fails loudly.
  ].join("; ");
  // `sudo` because the file is written by the container, which runs as root
  // through the bind mount, so the host account can read it and not write it.
  return execFileSync("ssh", [SSH, `cd ${DIR} && sudo python3 -c ${JSON.stringify(script)}`], {
    encoding: "utf8",
  }).trim();
}

console.log(`the pre-consent migration case, live against ${BASE}`);

const signin = await call("POST", "/api/auth/login", { username: USER, password: PASS });
check("signed in", signin.status === 200, String(signin.status));
if (signin.status !== 200) process.exit(1);

console.log(`  ...${setLegacyState()}`);

// --- 1. the settings page tells the truth ------------------------------------

const s = await call("GET", `/api/settings?profile=${PROFILE}`);
check("the file still says enabled", s.json?.policy?.enabled === true);
check("but applying is reported off", s.json?.policy?.applying === false);
check("with no agreement on file", s.json?.policy?.consent === null);
check(
  "and the unrelated setting we planted is intact, so the file really is the legacy one",
  s.json?.policy?.dailyCap === 9,
  String(s.json?.policy?.dailyCap),
);

// --- 2. the Today panel agrees -----------------------------------------------

const a = await call("GET", `/api/autopilot?profile=${PROFILE}`);
check("the autopilot view answers", a.status === 200, String(a.status));
check(
  "it does NOT report the policy as enabled -- this is the surface that read the raw flag",
  a.json?.policy_enabled === false,
  String(a.json?.policy_enabled),
);
check(
  "and it says the missing agreement is why",
  a.json?.policy_consent_missing === true,
  // A field the dashboard reads and the server does not send is `undefined`,
  // which is falsy, which renders the old wrong copy with nothing saying so.
  `got ${JSON.stringify(a.json?.policy_consent_missing)} -- undefined means the server is not sending the field`,
);

// --- 3. it cannot be turned on, and the phrase is not the reason -------------

const refused = await call("PUT", `/api/settings/policy?profile=${PROFILE}`, {
  enabled: true,
  confirm: "send applications without asking me",
});
check("turning it on is refused", refused.status === 400, String(refused.status));
check("because nobody agreed", /agreed/i.test(refused.json?.detail ?? ""), refused.json?.detail ?? "");

// --- 4. the auto-heal, on a patch that never mentions `enabled` ---------------
//
// The riskiest edit in the change: a normalisation that runs on every write. It
// has to settle the stale flag without touching anything else in the request.

const unrelated = await call("PUT", `/api/settings/policy?profile=${PROFILE}`, { dailyCap: 4 });
check("an unrelated setting saves", unrelated.status === 200, JSON.stringify(unrelated.json).slice(0, 160));
check("the unrelated setting took effect", unrelated.json?.dailyCap === 4, String(unrelated.json?.dailyCap));
check(
  "and the stale flag was settled rather than left asserting something untrue",
  unrelated.json?.enabled === false,
  String(unrelated.json?.enabled),
);
check("applying is still off", unrelated.json?.applying === false);
check(
  "and it did not invent an agreement to make the file consistent",
  unrelated.json?.consent === null,
  JSON.stringify(unrelated.json?.consent),
);

// The presence assertion for the auto-heal: a normalisation that just set
// `enabled = false` unconditionally would pass everything above. Consent, then
// enable, then save something unrelated -- and it must stay on.
await call("PUT", `/api/settings/policy?profile=${PROFILE}`, { consent: "grant" });
const on = await call("PUT", `/api/settings/policy?profile=${PROFILE}`, {
  enabled: true,
  confirm: "send applications without asking me",
});
check("with an agreement it turns on", on.json?.applying === true, JSON.stringify(on.json).slice(0, 160));
const keep = await call("PUT", `/api/settings/policy?profile=${PROFILE}`, { dailyCap: 6 });
check(
  "and saving an unrelated setting does NOT switch it off again",
  keep.json?.applying === true && keep.json?.dailyCap === 6,
  `applying=${keep.json?.applying} dailyCap=${keep.json?.dailyCap}`,
);

const a2 = await call("GET", `/api/autopilot?profile=${PROFILE}`);
check("and the Today panel now reports it on", a2.json?.policy_enabled === true);
check("with nothing blamed on consent", a2.json?.policy_consent_missing === false);

// --- leave it off -------------------------------------------------------------
await call("PUT", `/api/settings/policy?profile=${PROFILE}`, { consent: "withdraw" });
const final = await call("GET", `/api/settings?profile=${PROFILE}`);
check("cleaned up: applying is off", final.json?.policy?.applying === false);

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
