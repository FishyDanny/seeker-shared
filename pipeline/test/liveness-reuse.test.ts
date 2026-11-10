// The apply cycle's liveness step keeps what it learned three hours ago.
//
// On 16 October 2026 it visited the same 792 ads at 16:05 and at 19:04, 28
// minutes each, and the second visit found one more closed ad. A closure is
// kept for good; a live verdict actually read is kept for a day; anything that
// was never evidence is checked again.

import { carriedClosures, splitByLastCheck, SWEEP_CLOSURE_DAYS } from "../src/liveness.js";
import type { LivenessVerdict, RawAd } from "../src/types.js";

let failures = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

const now = new Date("2026-10-16T09:00:00.000Z");
function ad(id: string): RawAd {
  return { id, job_title: id, company: "C", url: `https://www.seek.com.au/job/${id}`, body: "", body_hash: "", scraped_at: "2026-10-15T00:00:00.000Z" };
}
function verdict(id: string, over: Partial<LivenessVerdict>): LivenessVerdict {
  return { id, url: `https://www.seek.com.au/job/${id}`, live: true, http_status: 200, reason: "ad page still serving the listing", checked_at: "2026-10-16T06:00:00.000Z", ...over };
}
const previous = new Map<string, LivenessVerdict>([
  ["1", verdict("1", {})],
  ["2", verdict("2", { checked_at: "2026-10-15T08:00:00.000Z" })],
  ["3", verdict("3", { live: false, reason: 'page says "This job is no longer"', checked_at: "2026-10-01T00:00:00.000Z" })],
  ["4", verdict("4", { unchecked: true })],
  ["5", verdict("5", { http_status: 0 })],
  ["6", verdict("6", { live: false, source: "autopilot", reason: "no apply control on the ad" })],
  ["7", verdict("7", { url: "https://www.seek.com.au/job/other" })],
]);
const ads = ["1", "2", "3", "4", "5", "6", "7", "8"].map(ad);
const { reused, toCheck } = splitByLastCheck(ads, previous, now, 20);
const kept = reused.map((v) => v.id).join(",");
const checked = toCheck.map((a) => a.id).join(",");
check("a live verdict read three hours ago is kept", kept.includes("1"));
check("a live verdict a day old is checked again", checked.includes("2"));
check("a closure is kept however old", kept.includes("3"));
check("a page that could not be read is checked again", checked.includes("4") && checked.includes("5"));
check("a verdict the autopilot recorded is this step's to check", checked.includes("6"));
check("an ad whose URL changed is checked again", checked.includes("7"));
check("an ad with no verdict is checked", checked.includes("8"));
check("nothing is both kept and checked", kept.split(",").length + checked.split(",").length === ads.length);
check("0 hours checks every ad, as before", splitByLastCheck(ads, previous, now, 0).toCheck.length === ads.length);

// A closure the autopilot's sweep recorded, for a role this step never checks.
const closure = verdict("9", { live: false, source: "autopilot", reason: "no apply control on the ad" });
function carried(entries: LivenessVerdict[], written: LivenessVerdict[] = []): string[] {
  return carriedClosures(new Map(entries.map((v) => [v.id, v])), written, now).map((v) => v.id);
}
check("the sweep's closure survives this step's rewrite", carried([closure]).join() === "9");
check("this step's own verdict for the role wins", carried([closure], [verdict("9", {})]).length === 0);
check("a hand-off is not a closure, so it is not carried", carried([{ ...closure, reason: `applications go through the employer's own site ("Apply")` }]).length === 0);
check("nor is a non-SEEK page, which never has SEEK's control", carried([{ ...closure, url: "https://au.jora.com/job/x" }]).length === 0);
check("nor anything this step wrote: it rechecks or keeps its own", carried([verdict("9", { live: false })]).length === 0);
check("nor a live verdict the autopilot recorded", carried([{ ...closure, live: true }]).length === 0);
const justInside = new Date(now.getTime() - (SWEEP_CLOSURE_DAYS - 1) * 86_400_000).toISOString();
const justOutside = new Date(now.getTime() - (SWEEP_CLOSURE_DAYS + 1) * 86_400_000).toISOString();
check("a closure the sweep saw inside the window is carried", carried([{ ...closure, checked_at: justInside }]).length === 1);
check("one it has not seen for longer falls out", carried([{ ...closure, checked_at: justOutside }]).length === 0);
check("an undated one falls out", carried([{ ...closure, checked_at: "" }]).length === 0);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
