// `holdAdsWithInstructions` is a setting a person can see and change.
//
// The pipeline has read it since 1 October 2026 (an employer rejected an
// application for "not following the application instructions"), but nothing on the
// settings page, `GET`/`PUT /api/settings/policy` or the MCP limits tool could
// show or set it. A stop nobody can see is a stop nobody can reason about, and
// the only way to turn it on was a hand edit of a file holding a consent record.
//
// Read and written through the same functions the routes call, against a
// scratch SEEKER_ROOT, so nothing here touches the real policy file.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-hold-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
const POLICY = join(ROOT, "config", "auto-apply-policy.json");
await writeFile(
  POLICY,
  JSON.stringify({
    version: 1,
    _readme: ["kept"],
    profiles: { probe: { minScore: 65, maxYearsGateBeyondRecord: 2, _note: "kept" } },
  }),
);

const { readPolicySettings, writePolicySettings, SettingsRefused } = await import("../src/settings.js");
const { HTTP_TOOLS } = await import("../src/mcp-http.js");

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

interface PolicyFileShape {
  _readme?: unknown;
  profiles: Record<string, Record<string, unknown>>;
}
async function fileEntry(): Promise<{ file: PolicyFileShape; entry: Record<string, unknown> }> {
  const file = JSON.parse(await readFile(POLICY, "utf8")) as PolicyFileShape;
  return { file, entry: file.profiles.probe };
}

console.log("\nHolding ads that set their own test is a visible, editable setting\n");

// The denominator: the file is being read at all, or every "false" below is
// just the default for a profile nothing could find.
const before = await readPolicySettings("probe");
check("the scratch policy is the one being read", before.minScore === 65 && before.maxYearsGateBeyondRecord === 2, JSON.stringify(before));
check("absent reads as off, as the pipeline's loader reads it", before.holdAdsWithInstructions === false);

const on = await writePolicySettings("probe", { holdAdsWithInstructions: true });
check("turning it on is reported back", on.holdAdsWithInstructions === true, JSON.stringify(on));
{
  const { file, entry } = await fileEntry();
  check("and written to the profile's entry as true", entry.holdAdsWithInstructions === true, JSON.stringify(entry));
  check("leaving every other field in the entry as it was", entry.minScore === 65 && entry.maxYearsGateBeyondRecord === 2 && entry._note === "kept", JSON.stringify(entry));
  check("and the rest of the file too", JSON.stringify(file._readme) === JSON.stringify(["kept"]));
}
check("a fresh read agrees", (await readPolicySettings("probe")).holdAdsWithInstructions === true);

const off = await writePolicySettings("probe", { holdAdsWithInstructions: false });
check("turning it off is reported back", off.holdAdsWithInstructions === false);
check("and written as false", (await fileEntry()).entry.holdAdsWithInstructions === false);

// A patch that does not name it leaves it alone.
await writePolicySettings("probe", { holdAdsWithInstructions: true });
const unrelated = await writePolicySettings("probe", { dailyCap: 6 });
check("a change to another limit does not touch it", unrelated.holdAdsWithInstructions === true && unrelated.dailyCap === 6, JSON.stringify(unrelated));

// Not coerced. "no" read as false would lift a hold someone meant to keep; "yes"
// read as false would lift one they meant to set. Either way, refused.
{
  const raw = await readFile(POLICY, "utf8");
  let refusal: unknown = null;
  try {
    await writePolicySettings("probe", { holdAdsWithInstructions: "yes" as unknown as boolean });
  } catch (err) {
    refusal = err;
  }
  check("a value that is not true or false is refused", refusal instanceof SettingsRefused, String(refusal));
  check("and the refusal names the field", refusal instanceof Error && refusal.message.includes("holdAdsWithInstructions"), String(refusal));
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
}

// The other ways a person changes limits: both MCP bridges forward it.
{
  const tool = HTTP_TOOLS.find((t) => t.name === "seeker_set_apply_limits");
  const call = tool?.call({ profile: "probe", holdAdsWithInstructions: true });
  check("the HTTP MCP tool can set it", JSON.stringify(call?.body ?? null).includes('"holdAdsWithInstructions":true'), JSON.stringify(call));
  const bridge = readFileSync(new URL("../../mcp/seeker-mcp.mjs", import.meta.url), "utf8");
  const block = bridge.slice(bridge.indexOf('name: "seeker_set_apply_limits"'), bridge.indexOf('name: "seeker_validate"'));
  check("and so can the stdio bridge", block.length > 0 && (block.match(/holdAdsWithInstructions/g) ?? []).length >= 2, `${String(block.length)} chars`);
  check("while neither can set enabled", !JSON.stringify(tool?.inputSchema ?? {}).includes('"enabled"') && !/^\s*enabled:/m.test(block));
}

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
