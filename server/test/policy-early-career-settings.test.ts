// The early-career fields are set through the settings API with the same
// refusals the page relies on.
//
// #/settings showed no control for minScoreOtherLevels, preferEarlyCareer or
// maxYearsGateBeyondRecord, so the only way to change them was a hand edit of a
// file that holds a consent record. The panel now edits them through
// PUT /api/settings/policy, and that route must refuse what it cannot honour
// rather than coerce it: preferEarlyCareer read `=== true`, so "yes" or 1
// saved as false while the caller believed it had turned the preference on.
//
// Against a scratch SEEKER_ROOT; the real policy file is never read or written.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-early-career-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
const POLICY = join(ROOT, "config", "auto-apply-policy.json");
// The real record's shape (apply-consent.ts); a malformed one reads as none.
const CONSENT = { granted_at: "2026-09-20T00:00:00.000Z", version: "1", wording_sha: "abc" };
await writeFile(
  POLICY,
  JSON.stringify({ version: 1, profiles: { probe: { minScore: 65, maxYearsGateBeyondRecord: 3, consent: CONSENT, enabled: false } } }),
);

const { readPolicySettings, writePolicySettings, SettingsRefused } = await import("../src/settings.js");
type Patch = Parameters<typeof writePolicySettings>[1];

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra === "" ? "" : ` -- ${extra}`}`);
  }
}
async function entry(): Promise<Record<string, unknown>> {
  return (JSON.parse(await readFile(POLICY, "utf8")) as { profiles: Record<string, Record<string, unknown>> }).profiles.probe;
}
async function refused(patch: unknown): Promise<string | null> {
  try {
    await writePolicySettings("probe", patch as Patch);
    return null;
  } catch (err) {
    return err instanceof SettingsRefused ? err.message : `not a refusal: ${String(err)}`;
  }
}

{
  const before = await readPolicySettings("probe");
  check("the three fields are read", before.minScoreOtherLevels === null && before.preferEarlyCareer === false && before.maxYearsGateBeyondRecord === 3, JSON.stringify(before));
}

// preferEarlyCareer: a boolean or a refusal.
{
  const why = await refused({ preferEarlyCareer: "yes" });
  check("preferEarlyCareer \"yes\" is refused, not saved as false", why !== null && /preferEarlyCareer/.test(why), String(why));
  check("and nothing was written", (await entry()).preferEarlyCareer === undefined);
  check("1 is refused too", (await refused({ preferEarlyCareer: 1 })) !== null);
  const on = await writePolicySettings("probe", { preferEarlyCareer: true });
  check("true turns it on", on.preferEarlyCareer === true && (await entry()).preferEarlyCareer === true);
  const off = await writePolicySettings("probe", { preferEarlyCareer: false });
  check("false turns it off", off.preferEarlyCareer === false);
}

// minScoreOtherLevels: above the floor, or null to remove.
{
  const set = await writePolicySettings("probe", { minScoreOtherLevels: 80 });
  check("a bar above the floor is set", set.minScoreOtherLevels === 80 && (await entry()).minScoreOtherLevels === 80);
  check("a bar at or under the floor is refused, saying why", /above the score floor of 65/.test((await refused({ minScoreOtherLevels: 60 })) ?? ""));
  check("a bar over 100 is refused", (await refused({ minScoreOtherLevels: 101 })) !== null);
  check("a bar sent as a string is refused", (await refused({ minScoreOtherLevels: "90" })) !== null);
  check("the refusals left the bar as it was", (await entry()).minScoreOtherLevels === 80);
  const cleared = await writePolicySettings("probe", { minScoreOtherLevels: null });
  check("null removes it", cleared.minScoreOtherLevels === null && !("minScoreOtherLevels" in (await entry())));
}

// maxYearsGateBeyondRecord: 0-50 years.
{
  const set = await writePolicySettings("probe", { maxYearsGateBeyondRecord: 1 });
  check("the years gate is set", set.maxYearsGateBeyondRecord === 1 && (await entry()).maxYearsGateBeyondRecord === 1);
  check("a negative gate is refused", (await refused({ maxYearsGateBeyondRecord: -1 })) !== null);
  check("over 50 is refused", (await refused({ maxYearsGateBeyondRecord: 51 })) !== null);
}

// None of it touches applying or the agreement.
{
  const e = await entry();
  check("consent is untouched", JSON.stringify(e.consent) === JSON.stringify(CONSENT), JSON.stringify(e.consent));
  check("enabled is untouched", e.enabled === false);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
