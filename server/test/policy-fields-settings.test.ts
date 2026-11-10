// The role families, the other-discipline skip and the employer cooldown are
// settings a person can see and change.
//
// The pipeline has read all three (apply/policy.ts), but until this change the
// settings page, `GET`/`PUT /api/settings/policy` and the MCP limits tool could
// show or set none of them. A stop nobody can see is a stop nobody can reason
// about, and the only way to turn one on was a hand edit of a file that holds
// a consent record.
//
// Read and written through the same functions the routes call, against a
// scratch SEEKER_ROOT, so nothing here touches the real policy file.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PolicyPatch } from "../src/settings.js";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-fields-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
const POLICY = join(ROOT, "config", "auto-apply-policy.json");
await writeFile(
  POLICY,
  JSON.stringify({
    version: 1,
    _readme: ["kept"],
    profiles: {
      t: { minScore: 65, onlyTracks: ["software"], _note: "kept" },
      hand: { onlyFamilies: ["insurance", "finance"], skipOtherDisciplines: true, employerCooldownDays: 5000 },
    },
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

/** Runs a write that must be refused; returns the refusal, or null when it was not. */
async function refusal(patch: PolicyPatch): Promise<Error | null> {
  try {
    await writePolicySettings("t", patch);
  } catch (err) {
    return err instanceof SettingsRefused ? err : null;
  }
  return null;
}

async function entry(slug = "t"): Promise<Record<string, unknown>> {
  const file = JSON.parse(await readFile(POLICY, "utf8")) as { profiles: Record<string, Record<string, unknown>> };
  return file.profiles[slug];
}

console.log("\nThe families, the discipline skip and the employer cooldown are visible and editable\n");

// The denominator: the scratch file is being read at all, or every default
// below is the default for a profile nothing could find.
const before = await readPolicySettings("t");
check("the scratch policy is the one being read", before.minScore === 65, JSON.stringify(before));
check("employer cooldown defaults to 14, as the pipeline's loader does", before.employerCooldownDays === 14);
check("no families chosen reads as an empty list", Array.isArray(before.onlyFamilies) && before.onlyFamilies.length === 0);
check("the discipline skip is off unless set", before.skipOtherDisciplines === false);
check("and so is the sales skip", before.skipSalesTitles === false);

// A hand edit shows as the loader reads it.
const hand = await readPolicySettings("hand");
check("a hand-written family list is shown in its order", hand.onlyFamilies.join() === "insurance,finance", JSON.stringify(hand.onlyFamilies));
check("a hand-written skip is shown", hand.skipOtherDisciplines === true);
check(
  "a cooldown outside the loader's bounds is shown as the default the loader falls back to",
  hand.employerCooldownDays === 14,
  String(hand.employerCooldownDays),
);

// Families: order is the reading order.
const families = await writePolicySettings("t", { onlyFamilies: ["insurance", "finance", "data", "software"] });
check("families are written in order", families.onlyFamilies.join() === "insurance,finance,data,software", families.onlyFamilies.join());
check("and stored in that order", (await entry()).onlyFamilies instanceof Array && ((await entry()).onlyFamilies as string[]).join() === "insurance,finance,data,software");
check("a fresh read agrees", (await readPolicySettings("t")).onlyFamilies.join() === "insurance,finance,data,software");
check("and the rest of the entry is as it was", (await entry()).minScore === 65 && (await entry())._note === "kept" && JSON.stringify((await entry()).onlyTracks) === '["software"]');

const reordered = await writePolicySettings("t", { onlyFamilies: ["data", "client", "data", "insurance", "client"] });
check("a repeated family is dropped and the first place kept", reordered.onlyFamilies.join() === "data,client,insurance", reordered.onlyFamilies.join());

{
  const raw = await readFile(POLICY, "utf8");
  const unknown = await refusal({ onlyFamilies: ["software", "sales"] });
  check("an unknown family is refused", unknown !== null);
  check("and the refusal names it", unknown !== null && /sales/.test(unknown.message), unknown?.message ?? "");
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
  check("a family list that is not a list is refused", (await refusal({ onlyFamilies: "software" as unknown as string[] })) !== null);
  check("and so is a list with something else in it", (await refusal({ onlyFamilies: [3] as unknown as string[] })) !== null);
  check("and a name with different case or spacing, which the loader would not match", (await refusal({ onlyFamilies: ["Software"] })) !== null && (await refusal({ onlyFamilies: [" software"] })) !== null);
}

const cleared = await writePolicySettings("t", { onlyFamilies: [] });
check("an empty list clears the choice (every family is sent)", cleared.onlyFamilies.length === 0 && ((await entry()).onlyFamilies as string[]).length === 0);

// The discipline skip.
const skipOn = await writePolicySettings("t", { skipOtherDisciplines: true });
check("turning the discipline skip on is reported back", skipOn.skipOtherDisciplines === true);
check("and written as true", (await entry()).skipOtherDisciplines === true);
const skipOff = await writePolicySettings("t", { skipOtherDisciplines: false });
check("turning it off is written as false", skipOff.skipOtherDisciplines === false && (await entry()).skipOtherDisciplines === false);
{
  const raw = await readFile(POLICY, "utf8");
  const bad = await refusal({ skipOtherDisciplines: "yes" as unknown as boolean });
  check("a value that is not true or false is refused", bad !== null && /true or false/.test(bad.message), bad?.message ?? "");
  check("naming the field", bad !== null && bad.message.includes("skipOtherDisciplines"));
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
}

// The sales skip, the same shape.
const salesOn = await writePolicySettings("t", { skipSalesTitles: true });
check("turning the sales skip on is reported back", salesOn.skipSalesTitles === true);
check("and written as true", (await entry()).skipSalesTitles === true);
const salesOff = await writePolicySettings("t", { skipSalesTitles: false });
check("turning it off is written as false", salesOff.skipSalesTitles === false && (await entry()).skipSalesTitles === false);
{
  const raw = await readFile(POLICY, "utf8");
  const bad = await refusal({ skipSalesTitles: "yes" as unknown as boolean });
  check("a sales skip that is not true or false is refused, by name", bad !== null && /true or false/.test(bad.message) && bad.message.includes("skipSalesTitles"), bad?.message ?? "");
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
}

// The employer cooldown.
const cooldown = await writePolicySettings("t", { employerCooldownDays: 21 });
check("a cooldown is written and reported", cooldown.employerCooldownDays === 21 && (await entry()).employerCooldownDays === 21);
check("0 is accepted, it turns the cooldown off", (await writePolicySettings("t", { employerCooldownDays: 0 })).employerCooldownDays === 0);
check("3650 is accepted", (await writePolicySettings("t", { employerCooldownDays: 3650 })).employerCooldownDays === 3650);
{
  const raw = await readFile(POLICY, "utf8");
  const high = await refusal({ employerCooldownDays: 5000 });
  check("5000 is refused with the bounds", high !== null && /between 0 and 3650/.test(high.message), high?.message ?? "");
  check("a negative number is refused", (await refusal({ employerCooldownDays: -1 })) !== null);
  check("and so is a number that is not one", (await refusal({ employerCooldownDays: Number.NaN })) !== null);
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
}

// The limit on days since an ad was first seen: off when absent, stops only.
check("first-seen age is off unless set, as the pipeline's loader reads it", before.maxDaysSinceFirstSeen === 0);
{
  const set = await writePolicySettings("t", { maxDaysSinceFirstSeen: 14 });
  check("a limit is written and reported", set.maxDaysSinceFirstSeen === 14 && (await entry()).maxDaysSinceFirstSeen === 14);
  check("0 is accepted, it turns the limit off", (await writePolicySettings("t", { maxDaysSinceFirstSeen: 0 })).maxDaysSinceFirstSeen === 0);
  check("3650 is accepted", (await writePolicySettings("t", { maxDaysSinceFirstSeen: 3650 })).maxDaysSinceFirstSeen === 3650);
  const raw = await readFile(POLICY, "utf8");
  const high = await refusal({ maxDaysSinceFirstSeen: 5000 });
  check("5000 is refused with the bounds", high !== null && /between 0 and 3650/.test(high.message), high?.message ?? "");
  check("a negative number is refused", (await refusal({ maxDaysSinceFirstSeen: -1 })) !== null);
  check("and so is a number that is not one", (await refusal({ maxDaysSinceFirstSeen: Number.NaN })) !== null);
  check("and nothing was written", (await readFile(POLICY, "utf8")) === raw);
  await writePolicySettings("t", { maxDaysSinceFirstSeen: 0 });
}

// Naming one setting leaves the others alone, and none of them is the switch.
await writePolicySettings("t", { onlyFamilies: ["finance", "insurance"], skipOtherDisciplines: true, employerCooldownDays: 30 });
const unrelated = await writePolicySettings("t", { dailyCap: 6 });
check(
  "a change to another limit does not touch them",
  unrelated.onlyFamilies.join() === "finance,insurance" && unrelated.skipOtherDisciplines === true && unrelated.employerCooldownDays === 30 && unrelated.dailyCap === 6,
  JSON.stringify(unrelated),
);
check("enabled is untouched by these", (await readPolicySettings("t")).enabled === false && (await entry()).enabled !== true);
check("and so is the consent record", (await readPolicySettings("t")).consent === null && (await entry()).consent === undefined);

// The other ways a person changes limits: both MCP bridges forward all three,
// and neither offers the switch.
{
  const tool = HTTP_TOOLS.find((t) => t.name === "seeker_set_apply_limits");
  const call = tool?.call({
    profile: "t",
    onlyFamilies: ["insurance", "finance"],
    skipOtherDisciplines: true,
    employerCooldownDays: 7,
  });
  const body = JSON.stringify(call?.body ?? null);
  check("the HTTP MCP tool forwards the families, in order", body.includes('"onlyFamilies":["insurance","finance"]'), body);
  check("and the discipline skip", body.includes('"skipOtherDisciplines":true'), body);
  check("and the employer cooldown", body.includes('"employerCooldownDays":7'), body);
  check("without turning a cap into anything else", !body.includes("perBoardDailyCap"), body);
  const props = Object.keys((tool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {});
  check("and describes all three in its schema", ["onlyFamilies", "skipOtherDisciplines", "employerCooldownDays"].every((f) => props.includes(f)), props.join());

  const bridge = readFileSync(new URL("../../mcp/seeker-mcp.mjs", import.meta.url), "utf8");
  const block = bridge.slice(bridge.indexOf('name: "seeker_set_apply_limits"'), bridge.indexOf('name: "seeker_validate"'));
  check("and the sales skip in its schema", props.includes("skipSalesTitles"), props.join());
  for (const field of ["onlyFamilies", "skipOtherDisciplines", "skipSalesTitles", "employerCooldownDays"]) {
    check(`the stdio bridge offers ${field} and forwards it`, (block.match(new RegExp(field, "g")) ?? []).length >= 2, `${String(block.length)} chars`);
  }
  check(
    "neither can set enabled or the consent record",
    !JSON.stringify(tool?.inputSchema ?? {}).match(/"(enabled|consent|confirm)"/) && !/^\s*(enabled|consent|confirm):/m.test(block),
  );
}

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
