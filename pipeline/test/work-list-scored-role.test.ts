// A role already scored under one listing is not scored again under another.
//
// dedupe.ts makes a queued listing the group's primary even when an older copy
// is already scored (30 August 2026: otherwise every copy left the queue with
// its primary and applyability checked nothing). The work list then scored that
// primary as if the role were new. On 3 October 2026 the Pi's audit reported
// 1,281 "duplicate copies that were scored anyway", 359 of them evaluated since
// 28 September -- and 205 of those were a second model score for a role whose
// first model-scored listing was not marked closed and inside the 21-day window, paid
// for twice and drawn as two rows.
//
// The rule, each case with its presence half:
//   - a queued primary is left out when another listing of the role holds a
//     real score that is not closed and still inside the ad-age window;
//   - a closed scored listing does not count: its live repost is scored, first;
//   - for a model scorer an estimate does not count, unless the operator has
//     acted on it -- then the role is theirs;
//   - a scored listing past the window does not count, measured the way the
//     autopilot measures it (a quick-apply confirmation, else the scrape date);
//   - for the deterministic scorer any evaluation counts;
//   - rescore leaves the rule off.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-work-list-role-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });
await mkdir(join(ROOT, "config"), { recursive: true });

const { buildWorkList } = await import("../src/work-list.js");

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

const NOW = new Date("2026-10-03T00:00:00Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const MODEL = { revisitEstimates: { maxAgeDays: 21, now: NOW } };

interface Fixture {
  pass: string[];
  duplicates: Array<{ primary: string; copies: string[] }>;
  jobs: Record<string, Record<string, unknown>>;
  raw: Record<string, string>;
  liveness?: Array<{ id: string; live: boolean }>;
  applyability?: Array<{ id: string; quick_apply: boolean; checked_at: string }>;
  overrides?: Record<string, unknown>;
}

async function setUp(f: Fixture): Promise<void> {
  await rm(SYNC, { recursive: true, force: true });
  await mkdir(join(SYNC, "jobs"), { recursive: true });
  await mkdir(join(SYNC, "raw"), { recursive: true });
  await writeFile(join(SYNC, "queue.json"), JSON.stringify({ pass: f.pass, reject: [], duplicates: f.duplicates }));
  for (const [id, body] of Object.entries(f.jobs)) await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify(body));
  for (const [id, at] of Object.entries(f.raw)) await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, scraped_at: at }));
  await writeFile(join(SYNC, "liveness.json"), JSON.stringify({ verdicts: f.liveness ?? [] }));
  if (f.applyability) await writeFile(join(SYNC, "applyability.json"), JSON.stringify({ verdicts: f.applyability }));
  if (f.overrides) await writeFile(join(SYNC, "status-overrides.json"), JSON.stringify(f.overrides));
}

// The shape on the Pi: the older listing was scored, a newer listing of the
// same role passed tonight's pre-filter and dedupe made it the primary.
const base = (scoredBy: string, scrapedDaysAgo: number): Fixture => ({
  pass: ["fresh-b", "other-c"],
  duplicates: [{ primary: "fresh-b", copies: ["scored-a"] }],
  jobs: { "scored-a": { scored_by: scoredBy, fitness_score: 72 } },
  raw: { "scored-a": daysAgo(scrapedDaysAgo), "fresh-b": daysAgo(0), "other-c": daysAgo(0) },
});

{
  await setUp(base("api-key", 3));
  const said: string[] = [];
  const list = await buildWorkList(SYNC, { ...MODEL, note: (m) => said.push(m) });
  check("a queued primary whose role is already model-scored elsewhere is not scored again", !list.includes("fresh-b"), list.join(","));
  check("an unrelated queued ad is still scored", list.includes("other-c"), list.join(","));
  check("the skip is counted and said", said.some((m) => /1 queued ad\(s\) left out because the same role is already scored under another listing/.test(m)), said.join(" | "));

  const plain = await buildWorkList(SYNC, { note: () => undefined });
  check("the deterministic scorer leaves it out too", !plain.includes("fresh-b") && plain.includes("other-c"), plain.join(","));

  const redo = await buildWorkList(SYNC, { ...MODEL, rescore: true, note: () => undefined });
  check("rescore leaves the rule off", redo.includes("fresh-b"), redo.join(","));
}

{
  // Cross-board: the role was scored under its Jora listing and the SEEK
  // listing is the queued primary. Same role, same rule.
  await setUp({
    pass: ["seek-b"],
    duplicates: [{ primary: "seek-b", copies: ["jora-a"] }],
    jobs: { "jora-a": { scored_by: "skill", fitness_score: 81 } },
    raw: { "jora-a": daysAgo(2), "seek-b": daysAgo(1) },
  });
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("a SEEK listing of a role scored under Jora is not scored again", !list.includes("seek-b"), list.join(","));
}

{
  // The scored listing is closed: the queued one is a repost, scored first.
  const f = base("api-key", 3);
  f.liveness = [{ id: "scored-a", live: false }];
  await setUp(f);
  const said: string[] = [];
  const list = await buildWorkList(SYNC, { ...MODEL, note: (m) => said.push(m) });
  check("a live repost of a closed scored listing is scored", list.includes("fresh-b"), list.join(","));
  check("and goes first", list[0] === "fresh-b", list.join(","));
  check("and is named as a repost", said.some((m) => /repost/.test(m) && m.includes("fresh-b")), said.join(" | "));
}

{
  // An estimate is not a score to a model: the role still needs one.
  await setUp(base("deterministic-lexical", 3));
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("for a model scorer an estimate elsewhere does not stop the role being scored", list.includes("fresh-b"), list.join(","));
  const plain = await buildWorkList(SYNC, { note: () => undefined });
  check("for the deterministic scorer it does", !plain.includes("fresh-b"), plain.join(","));
}

{
  // ...unless the operator has acted on that estimate. The role is theirs.
  const f = base("deterministic-lexical", 3);
  f.overrides = { "scored-a": { status: "Applied", updated_at: NOW.toISOString() } };
  await setUp(f);
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("an estimate the operator advanced still holds the role", !list.includes("fresh-b"), list.join(","));
}

{
  // Past the window: nothing will send the old listing, so the fresh one is
  // scored. Measured on the Pi: 35 of the 359 were this case.
  await setUp(base("api-key", 30));
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("a model score older than the ad-age window does not hold the role", list.includes("fresh-b"), list.join(","));
}

{
  // The autopilot dates an ad from its last quick-apply confirmation when there
  // is one, and so does this.
  const f = base("api-key", 30);
  f.applyability = [{ id: "scored-a", quick_apply: true, checked_at: daysAgo(2) }];
  await setUp(f);
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("an old listing confirmed open recently still holds the role", !list.includes("fresh-b"), list.join(","));
}

{
  // A group with nothing scored is unchanged: the primary is scored, the copy
  // is not.
  await setUp({
    pass: ["prim-x", "copy-y"],
    duplicates: [{ primary: "prim-x", copies: ["copy-y"] }],
    jobs: {},
    raw: { "prim-x": daysAgo(0), "copy-y": daysAgo(1) },
  });
  const list = await buildWorkList(SYNC, { ...MODEL, note: () => undefined });
  check("an unscored role is still scored once, under its primary", list.includes("prim-x") && !list.includes("copy-y"), list.join(","));
}

await rm(ROOT, { recursive: true, force: true });

// The workstation's scoring prompt named queue.json, whose `pass` lists copies
// and closed ads by design, and so overrode the skill's own "call work-list".
{
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const repo = join(fileURLToPath(import.meta.url), "..", "..", "..");
  const nightly = readFileSync(join(repo, "scripts", "run-nightly.ps1"), "utf8");
  const prompt = nightly.split(/\r?\n/).find((l) => l.includes("$prompt = \"Run the seek-intelligence skill")) ?? "";
  check("the nightly's scoring prompt takes its ids from work-list", prompt.includes("work-list -- --profile $ProfileName"), prompt);
  check("and does not tell the skill to walk queue.json", !/evaluate every id in sync\/\$ProfileName\/queue\.json/.test(prompt), prompt);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
