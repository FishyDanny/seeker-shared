// A policy may authorise a written "why do you want this role" answer only on
// SEEK Quick Apply, and only under the consent wording that says so.
//
// The autopilot never builds such a plan otherwise (pipeline/src/apply/plan.ts
// applies the answer to a seek-dom read only, and the send loop hands one over
// only under `consentCovers`). The authorise endpoint refuses it as well, for
// the reason its other policy refusals give: a hand-rolled client, or a
// pipeline built from an older checkout, must not be able to post its way
// around the rule. A person's own authorisation is untouched.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-motivation-authorise-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync", "tester", "apply-plans"), { recursive: true });

const CURRENT = { granted_at: "2026-10-19T00:00:00.000Z", version: "2026-10-18.1", wording_sha: "abc" };
const OLDER = { granted_at: "2026-09-22T00:00:00.000Z", version: "2026-08-26.1", wording_sha: "abc" };

async function consentOnFile(consent: typeof CURRENT): Promise<void> {
  await writeFile(
    join(ROOT, "config", "auto-apply-policy.json"),
    JSON.stringify({ version: 1, profiles: { tester: { enabled: true, consent, boards: ["seek"] } } }),
    "utf8",
  );
}

const { profileDirs } = await import("../src/profiles.js");
const { authorise, hashPlan, AuthorisationRefused } = await import("../src/apply.js");
type ApplyPlan = import("../src/apply-types.js").ApplyPlan;
type PlannedField = import("../src/apply-types.js").PlannedField;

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

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

const RESUME: PlannedField = { question: "Resumé", field_id: "resume", input_type: "attachment", required: true, answer_key: null };
const WRITTEN: PlannedField = {
  question: "Why do you want to work for Xero?",
  field_id: "q1",
  input_type: "textarea",
  required: true,
  answer_key: null,
  value: "I want a junior engineering role on a product that organisations depend on every day.",
  written_by: "api-key:gpt-5.5",
};
const COPIED: PlannedField = {
  question: "Are you an Australian citizen?",
  field_id: "q2",
  input_type: "select",
  required: true,
  answer_key: "work_rights",
  options: ["Yes", "No"],
  value: "Yes",
};

function plan(source: ApplyPlan["source"], fields: PlannedField[]): ApplyPlan {
  return {
    job_id: "role",
    slug: "tester",
    form_url: "https://www.seek.com.au/job/98000001",
    source,
    fields,
    unresolved: [],
    generated_at: "2026-10-21T00:00:00.000Z",
  };
}

async function attempt(p: ApplyPlan, by: "policy" | "operator"): Promise<string> {
  try {
    await authorise(dirs as NonNullable<typeof dirs>, "role", p, {
      resolutions: [],
      plan_hash: hashPlan(p.fields, p.form_url),
      authorised_by: by,
      ...(by === "policy" ? { policy_hash: "policy-hash" } : {}),
    });
    return "";
  } catch (err: unknown) {
    return err instanceof AuthorisationRefused ? err.message : `threw ${String(err)}`;
  }
}

console.log("a written answer, authorised by a policy");

await consentOnFile(CURRENT);
{
  const ok = await attempt(plan("seek-dom", [RESUME, WRITTEN, COPIED]), "policy");
  check("on SEEK Quick Apply under the current consent: authorised", ok === "", ok);

  for (const source of ["ats-api", "ats-page", "none"] as const) {
    const refused = await attempt(plan(source, [RESUME, WRITTEN, COPIED]), "policy");
    check(`read from ${source}: refused, naming SEEK Quick Apply`, /SEEK Quick Apply only/.test(refused), refused);
  }
}

await consentOnFile(OLDER);
{
  const refused = await attempt(plan("seek-dom", [RESUME, WRITTEN, COPIED]), "policy");
  check("under the 26 August consent: refused, naming the wording it needs", /2026-10-18\.1/.test(refused) && /2026-08-26\.1/.test(refused), refused);

  const plain = await attempt(plan("seek-dom", [RESUME, COPIED]), "policy");
  check("and a plan with no written answer is still authorised under it", plain === "", plain);

  const person = await attempt(plan("ats-api", [RESUME, WRITTEN, COPIED]), "operator");
  check("a person's own authorisation is untouched by either rule", person === "", person);
}

await consentOnFile({ ...CURRENT, withdrawn_at: "2026-10-20T00:00:00.000Z" } as typeof CURRENT);
{
  const refused = await attempt(plan("seek-dom", [RESUME, WRITTEN]), "policy");
  check("a withdrawn consent authorises nothing at all", /withdrawn/.test(refused), refused);
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
