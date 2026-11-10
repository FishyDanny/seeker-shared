/**
 * Who answers a judgement step when the operator's Claude Code session may be
 * away. Danny, 22 October 2026: if no sitting for thirty minutes, the key
 * answers, so applying continues while he sleeps.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideRoute, readHeartbeat, SESSION_FILE } from "../src/judgement-route.js";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const NOW = new Date("2026-10-22T03:00:00Z");
function sat(minutesAgo: number, event: "start" | "end" = "end") {
  return { at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), event, by: "claude-code:claude-opus-5-5" };
}

console.log("a host that never handed judgement to a session");
check("api-key answers as always", decideRoute("api-key", 30, null, NOW).route, "provider");
check("and a heartbeat changes nothing", decideRoute("api-key", 30, sat(1), NOW).route, "provider");

console.log("judgementBy claude-code with no fallback set");
check("the session is the only route", decideRoute("claude-code", null, null, NOW).route, "session");
check("however long it has been quiet", decideRoute("claude-code", null, sat(5000), NOW).route, "session");

console.log("judgementBy claude-code, thirty-minute fallback");
check("a sitting 12 minutes ago keeps the session on duty", decideRoute("claude-code", 30, sat(12), NOW).route, "session");
check("exactly at the threshold is still the session", decideRoute("claude-code", 30, sat(30), NOW).route, "session");
check("31 minutes falls back to the key", decideRoute("claude-code", 30, sat(31), NOW).route, "fallback");
check("a sitting that started long ago and never ended falls back", decideRoute("claude-code", 30, sat(200, "start"), NOW).route, "fallback");
check("no sitting ever recorded falls back", decideRoute("claude-code", 30, null, NOW).route, "fallback");
check("an unreadable file falls back, and says so", decideRoute("claude-code", 30, { unreadable: "bad json" }, NOW).reason.includes("could not be read"), true);
check(
  "the reason names how long ago",
  decideRoute("claude-code", 30, sat(14 * 60), NOW).reason,
  "the last Claude Code sitting ended 14.0 hour(s) ago, past the 30-minute fallback",
);

console.log("reading the heartbeat file");
{
  const dir = await mkdtemp(join(tmpdir(), "judgement-route-"));
  try {
    check("a missing file is no sitting, not an error", await readHeartbeat(dir), null);
    await writeFile(join(dir, SESSION_FILE), "{not json");
    const broken = await readHeartbeat(dir);
    check("a corrupt file is named unreadable", broken !== null && "unreadable" in broken, true);
    await writeFile(join(dir, SESSION_FILE), JSON.stringify(sat(5, "start")));
    const read = await readHeartbeat(dir);
    check("a written heartbeat reads back", read !== null && !("unreadable" in read) ? read.event : null, "start");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
