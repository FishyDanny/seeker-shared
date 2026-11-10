/**
 * A SEEK link-out stays a link-out after its ad leaves the queue.
 *
 * Added 16 October 2026. applyability.json was rebuilt from each night's queue
 * alone, so a hand-off had a verdict for one day; after that the hand-over list
 * read it as "on SEEK, not yet checked" and left it to an autopilot that drops
 * hand-offs. Only `quick_apply: false` is carried: a carried Quick Apply would
 * widen what counts as sendable to ads nobody has re-read.
 */

import { carriedLinkOuts, LINK_OUT_CARRY_DAYS } from "../src/applyability.js";
import type { ApplyabilityVerdict } from "../src/types.js";

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const now = new Date("2026-10-16T09:00:00Z");
const v = (id: string, quick: boolean | null, daysAgo = 1): ApplyabilityVerdict => ({
  id,
  url: `https://www.seek.com.au/job/${id}`,
  quick_apply: quick,
  reason: "",
  checked_at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
});

const previous = [
  v("linkout", false),
  v("linkout", false, 3),
  v("quick", true),
  v("unknown", null),
  v("rechecked", false),
  v("gone", false),
  v("old", false, LINK_OUT_CARRY_DAYS + 1),
];
const onDisk = new Set(["linkout", "quick", "unknown", "rechecked", "old"]);
const kept = carriedLinkOuts(previous, new Set(["rechecked"]), onDisk, now);
const ids = kept.map((k) => k.id);

check("a link-out not re-checked tonight is kept, once", ids.filter((i) => i === "linkout").length === 1);
check("a Quick Apply verdict is not carried", !ids.includes("quick"));
check("an unknown verdict is not carried", !ids.includes("unknown"));
check("tonight's own check wins over the carried one", !ids.includes("rechecked"));
check("an ad no longer on disk is dropped", !ids.includes("gone"));
check(`a link-out older than ${LINK_OUT_CARRY_DAYS} days is dropped`, !ids.includes("old"));
check("the first verdict listed for an id is the one kept", kept[0]?.checked_at === previous[0]?.checked_at);
check("an empty previous file carries nothing", carriedLinkOuts([], new Set(), onDisk, now).length === 0);
