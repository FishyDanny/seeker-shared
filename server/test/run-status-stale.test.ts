// A retired host's old report does not warn while another host is searching.
//
// Added 15 October 2026. run-status.json kept "Workstation/danny" (the workstation,
// 23 September) and "be11fe3183f7/danny" (the Pi container before it was named
// "pi") for good, so the dashboard said "No search has finished in over 30
// hours" on a profile the Pi searched that morning.

import { withStaleness, type RunReport } from "../src/run-status.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const now = Date.parse("2026-10-15T00:00:00Z");
const report = (host: string, finished: string, label?: string): RunReport =>
  ({ host, slug: "danny", finished_at: finished, status: 0, ...(label === undefined ? {} : { label }) }) as RunReport;

const retired = report("Workstation", "2026-09-23T11:00:51Z");
const oldContainer = report("be11fe3183f7", "2026-09-23T22:39:45Z");
const pi = report("pi", "2026-10-14T02:39:27Z");
const cycle = report("pi", "2026-10-14T09:59:42Z", "apply cycle");

const marked = withStaleness([retired, oldContainer, pi, cycle], now);
check("retired hosts do not warn while the Pi searched inside the window", marked.every((r) => !r.stale), JSON.stringify(marked.map((r) => [r.host, r.stale])));

const piOld = report("pi", "2026-10-12T02:39:27Z");
const quiet = withStaleness([retired, piOld, cycle], now);
check("with no fresh nightly anywhere, every stale report warns", quiet.filter((r) => r.stale).length === 2, JSON.stringify(quiet.map((r) => [r.host, r.label ?? "", r.stale])));
check("an apply cycle alone is not a search", quiet.find((r) => r.host === "pi" && r.label === undefined)?.stale === true);
check("a fresh report never warns", withStaleness([pi], now)[0]?.stale === false);

if (failures > 0) {
  console.error(`run-status-stale: ${String(failures)} failed`);
  process.exit(1);
}
console.log("run-status-stale: all passed");
