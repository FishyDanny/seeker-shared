// The two MCP tool tables have to stay the same list.
//
// There are two transports: `mcp/seeker-mcp.mjs` over stdio, for people who
// already have it configured and for a host with no reachable URL, and
// `server/src/mcp-http.ts` over HTTP, so connecting Claude is a URL and a token.
// Neither can import the other — the stdio bridge is a standalone file that
// exits at import and owns stdin — so the list exists twice.
//
// That is the arrangement `blockIds` already has with `parseBlocks`, and
// CLAUDE.md records why it is only safe with something checking: the copy that
// drifts does not fail, it quietly offers less. A tool added to one side and not
// the other means the same person, connecting the same account, has a different
// Seeker depending on which transport they happened to set up — and the one who
// gets the smaller list has no way to know that is what happened.
//
// The names are compared, not the descriptions. Wording should be free to
// improve on one side without a test failing; what must not differ is what can
// be done.

import { readFileSync } from "node:fs";
import { HTTP_TOOLS } from "../src/mcp-http.js";
import { FAMILY_IDS } from "../src/role-family.js";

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

console.log("\nBoth ways of connecting Claude offer the same tools\n");

// Read out of the source rather than imported, because importing it starts a
// stdio server and exits the process when its environment is unset.
const bridge = readFileSync(new URL("../../mcp/seeker-mcp.mjs", import.meta.url), "utf8");
const stdioNames = [...bridge.matchAll(/^\s*name:\s*"(seeker_[a-z_]+)"/gm)].map((m) => m[1]);
const httpNames = HTTP_TOOLS.map((t) => t.name);

// The denominator. A regex that matched nothing would make every comparison
// below hold by having nothing to compare — the failure shape docs/checks.md
// names, and the one that would make this file useless while reading green.
check(
  "the stdio bridge's tools can be read at all",
  stdioNames.length >= 10,
  `found ${String(stdioNames.length)}: ${stdioNames.join(", ")}`,
);
check("and the HTTP one has tools too", httpNames.length >= 10, String(httpNames.length));

const onlyStdio = stdioNames.filter((n) => !httpNames.includes(n));
const onlyHttp = httpNames.filter((n) => !stdioNames.includes(n));

check(
  "everything the file bridge can do, the URL can",
  onlyStdio.length === 0,
  `missing over HTTP: ${onlyStdio.join(", ")}`,
);
check(
  "and the other way round",
  onlyHttp.length === 0,
  `missing over stdio: ${onlyHttp.join(", ")}`,
);

// Every tool has to say what it is for. A model choosing between fifteen of them
// reads the descriptions, and an empty one is a tool nothing will ever pick.
check(
  "every tool describes itself",
  HTTP_TOOLS.every((t) => t.description.trim().length > 20),
  JSON.stringify(HTTP_TOOLS.filter((t) => t.description.trim().length <= 20).map((t) => t.name)),
);

// And none of them reaches anything that applies to a job. CLAUDE.md: nothing
// that applies may be runnable from the web, and this is another door onto the
// same table.
const reaches = HTTP_TOOLS.map((t) => t.call({ profile: "x", step: "y", sequence: "z", id: "1" }).path);
check(
  "and nothing here reaches an endpoint that applies to a job",
  !reaches.some((p) => /\/apply|autopilot|authorise/i.test(p)),
  JSON.stringify(reaches.filter((p) => /\/apply|autopilot|authorise/i.test(p))),
);

// The limits tool is the one place a field can be added to the policy editor and
// forgotten by a transport, and the loss is silent: the HTTP path builds its body
// from its own list, so a field it does not name is dropped on the way to the
// editor without an error. These compare the lists three ways: the editor's
// patch, the URL tool and the file bridge.
console.log("\nThe limits tool offers what the policy editor takes, over both transports\n");

const settingsSource = readFileSync(new URL("../src/settings.ts", import.meta.url), "utf8");
const patchBlock = settingsSource.match(/export interface PolicyPatch \{([\s\S]*?)\n\}/)?.[1] ?? "";
// Top-level property names only: a two-space indent, so a name inside a comment
// or a nested type is not read.
const patchFields = [...patchBlock.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]);

// The switch. Never offered over MCP: enabling needs a person reading what it
// means and typing a phrase on the website (CLAUDE.md).
const SWITCH = ["enabled", "confirm", "consent"];
// Editor fields neither transport offers today. Listed so that a new field in
// PolicyPatch has to be placed in one list or the other: this test fails until
// it is, rather than the field being silently absent from the tool.
const NOT_OFFERED = ["boards", "maxYearsGateBeyondRecord"];
const expected = patchFields.filter((f) => !SWITCH.includes(f) && !NOT_OFFERED.includes(f)).sort();

interface LimitsSchema {
  properties?: Record<string, { items?: { enum?: string[] } }>;
}
const setLimits = HTTP_TOOLS.find((t) => t.name === "seeker_set_apply_limits");
const schemaProps = (setLimits?.inputSchema as LimitsSchema | undefined)?.properties ?? {};
const httpSchemaFields = Object.keys(schemaProps).filter((k) => k !== "profile").sort();
const probe: Record<string, unknown> = { profile: "x" };
for (const key of httpSchemaFields) probe[key] = key === "onlyFamilies" ? ["software"] : 1;
const httpForwarded = Object.keys((setLimits?.call(probe).body as Record<string, unknown> | undefined) ?? {}).sort();

const bridgeBlock = bridge.slice(bridge.indexOf('name: "seeker_set_apply_limits"'), bridge.indexOf('name: "seeker_validate"'));
const stdioForwarded = [...(bridgeBlock.match(/const fields = \[([\s\S]*?)\];/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]).sort();
const stdioSchemaFields = [...bridgeBlock.matchAll(/^ {8}(\w+): \{/gm)].map((m) => m[1]).sort();

// The denominators. A regex that matched nothing makes every comparison below
// hold by having nothing to compare.
check("the editor's patch fields can be read", patchFields.length >= 10, patchFields.join(", "));
check(
  "and the URL tool's",
  httpSchemaFields.length >= 10 && httpForwarded.length >= 10,
  `${String(httpSchemaFields.length)} described, ${String(httpForwarded.length)} forwarded`,
);
check(
  "and the file bridge's",
  stdioForwarded.length >= 10 && stdioSchemaFields.length >= 10,
  `${String(stdioSchemaFields.length)} described, ${String(stdioForwarded.length)} forwarded`,
);

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
check(
  "the URL tool forwards exactly what it describes",
  same(httpSchemaFields, httpForwarded),
  `described ${httpSchemaFields.join()} / forwarded ${httpForwarded.join()}`,
);
check(
  "the file bridge forwards exactly what it describes",
  same(stdioSchemaFields, stdioForwarded),
  `described ${stdioSchemaFields.join()} / forwarded ${stdioForwarded.join()}`,
);
check("the two transports offer the same fields", same(httpForwarded, stdioForwarded), `url ${httpForwarded.join()} / file ${stdioForwarded.join()}`);
check(
  "and they are the editor's fields less the switch and the two it leaves out",
  same(httpForwarded, expected),
  `tool ${httpForwarded.join()} / editor ${expected.join()}`,
);
check(
  "neither offers the switch",
  !SWITCH.some(
    (f) => httpForwarded.includes(f) || stdioForwarded.includes(f) || httpSchemaFields.includes(f) || stdioSchemaFields.includes(f),
  ),
);

// The family choice is an enum, so a client cannot send a name the editor would
// refuse. Held to the one list the editor itself checks against.
const ids = [...FAMILY_IDS].sort();
const httpEnum = [...(schemaProps.onlyFamilies?.items?.enum ?? [])].sort();
const stdioEnum = [...(bridgeBlock.match(/onlyFamilies:\s*\{[\s\S]*?enum:\s*\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]).sort();
check("the URL tool lists the families the editor accepts", same(httpEnum, ids), httpEnum.join());
check("and so does the file bridge", same(stdioEnum, ids), stdioEnum.join());

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
