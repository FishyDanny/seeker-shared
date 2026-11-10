// A role with an application pack is his to send, whatever its board (Review
// Focus 5).
//
// A SEEK Quick Apply role is normally the autopilot's and left off the
// hand-over list. Once make-application has made a pack for it, the autopilot
// never sends it (pipeline/src/apply/held.ts), so if the list also left it off,
// "I sent it" could never record his send and the ledger would never learn of
// it. So the list offers it, "Made for you on <date>: send it yourself", and
// markSentByHand accepts it, ledger first. The desktop worker's bundle leaves
// every held role out, because a laptop's autopilot never sees a pack.

import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-handover-pack-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { listHandovers, markSentByHand, packDay } = await import("../src/handovers.js");
const { LedgerUnavailable } = await import("../src/ledger-routes.js");
const { buildWorkerBundle } = await import("../src/worker-bundle.js");
const { writeApplyBundle } = await import("../../desktop/src/core/bundle.js");
const { acquireModelRunLock, modelRunHolder } = await import("../src/model-run-lock.js");
const { checkDuplicate } = await import("../../pipeline/src/apply/ledger.js");
type PipelineLedger = Parameters<typeof checkDuplicate>[0];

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

const SEEK = (n: number): string => `https://www.seek.com.au/job/${String(n)}`;

async function role(id: string, company: string, url: string): Promise<void> {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: "Graduate Data Analyst",
      company,
      url,
      date_found: "2026-10-19",
      fitness_score: 80,
      gap_analysis: "",
      talking_points: [],
      resume_path: `${id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: [],
      scored_by: "api-key:gpt-4.1",
      scraped_at: "2026-10-19T00:00:00.000Z",
    }),
  );
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url, job_title: "Graduate Data Analyst", company }));
}

/** 09:00 on 21 October in Sydney, which is still the 20th in UTC. */
const MADE_AT = "2026-10-20T22:00:00.000Z";
async function pack(id: string, company: string, madeAt = MADE_AT): Promise<void> {
  const dir = join(SYNC, "applications", id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "pack.json"),
    JSON.stringify({ id, company, role: "Graduate Data Analyst", made_at: madeAt, made_by: "api-key:gpt-5.5", research_digest: null, apply_url: "", files: [] }),
  );
}

await role("rp", "RecordPoint", SEEK(95000001));
// A second listing of the same role: a repost, or a second evaluation.
await role("rp-repost", "RecordPoint Pty Ltd", SEEK(95000005));
await role("unknown", "Unknown Co", SEEK(95000002));
await role("ashby", "Ashby Co", "https://jobs.ashbyhq.com/ashbyco/00000000-0000-0000-0000-000000000000");
await role("ashby-plain", "Plain Co", "https://jobs.ashbyhq.com/plainco/00000000-0000-0000-0000-000000000001");
await role("no-pack", "No Pack Co", SEEK(95000003));
await role("making", "Making Co", SEEK(95000004));
await writeFile(
  join(SYNC, "applyability.json"),
  JSON.stringify({
    verdicts: [
      { id: "rp", quick_apply: true },
      { id: "rp-repost", quick_apply: true },
      { id: "no-pack", quick_apply: true },
      { id: "making", quick_apply: true },
      // "unknown" has no verdict: nobody has looked.
    ],
  }),
);
await pack("rp", "RecordPoint");
await pack("unknown", "Unknown Co");
await pack("ashby", "Ashby Co");

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

// A pack being made: its mark counts while its run holds the model-run lock.
const lock = await acquireModelRunLock(SYNC, "make-application (test)");
await mkdir(join(SYNC, "applications", "making"), { recursive: true });
await writeFile(
  join(SYNC, "applications", "making", "pending.json"),
  JSON.stringify({ id: "making", company: "Making Co", made_at: new Date().toISOString(), run_since: (await modelRunHolder(SYNC))?.since ?? "" }),
);

try {
  console.log("the hand-over list");
  const view = await listHandovers(dirs);
  const item = (id: string) => view.items.find((i) => i.id === id);
  check("a Quick Apply role with a pack is on the list", view.items.some((i) => i.id === "rp" && i.made_for_you), JSON.stringify(view.items.map((i) => i.id)));
  check(
    "it says it was made for him, on the Sydney day, and is his to send",
    item("rp")?.where === "Made for you on 21 October 2026: send it yourself",
    item("rp")?.where,
  );
  check(
    "so is another listing of the same role, which the autopilot holds too, naming the pack's listing",
    item("rp-repost")?.made_for_you === true && item("rp-repost")?.where === "Made for you on 21 October 2026, as rp: send it yourself",
    JSON.stringify(item("rp-repost")),
  );
  check("so is a SEEK role nobody has checked, once it has a pack", item("unknown")?.made_for_you === true);
  check(
    "an employer's own form with a pack says the same",
    item("ashby")?.made_for_you === true && item("ashby")?.where === "Made for you on 21 October 2026: send it yourself",
    JSON.stringify(item("ashby")),
  );
  check("and one with no pack is listed as before", item("ashby-plain")?.made_for_you === false && item("ashby-plain")?.where === "jobs.ashbyhq.com", JSON.stringify(item("ashby-plain")));
  check("without a pack, a Quick Apply role is still the autopilot's", !view.items.some((i) => i.id === "no-pack"));
  check("nor is a role whose pack is still being made: there is nothing to send yet", !view.items.some((i) => i.id === "making"));
  check(
    "which is counted as that, not as the autopilot's",
    view.left_out.seek_quick_apply === 1 && view.left_out.being_made_for_you === 1,
    JSON.stringify(view.left_out),
  );
  check("and no pack is unreadable", view.unreadable_packs.length === 0, JSON.stringify(view.unreadable_packs));
  check("the day is Sydney's, not UTC's", packDay("2026-10-20T12:59:00.000Z") === "20 October 2026" && packDay("2026-10-20T13:00:00.000Z") === "21 October 2026");

  console.log("\nthe desktop worker's bundle");
  const bundle = await buildWorkerBundle(dirs, 60, { freshOnly: false, employerCooldownDays: 0 });
  const handed = bundle.roles.map((r) => r.id).sort();
  check(
    "no role held for him is handed to a laptop: made, being made, or another listing of one",
    !["rp", "rp-repost", "unknown", "ashby", "making"].some((id) => handed.includes(id)),
    handed.join(),
  );
  check("the rest are", handed.join() === "ashby-plain,no-pack", handed.join());
  check("and the bundle says how many were held", bundle.held_for_you === 5, String(bundle.held_for_you));
  const laptop = join(ROOT, "laptop", "sync", "tester");
  await mkdir(laptop, { recursive: true });
  const pulled = await writeApplyBundle(laptop, {
    fetchBundle: async () => ({ status: 200, body: JSON.stringify(bundle) }),
    fetchResume: async () => null,
  });
  const onLaptop = (await readdir(join(laptop, "jobs"))).sort();
  check("the laptop holds only the roles it was handed", onLaptop.join() === "ashby-plain.json,no-pack.json", onLaptop.join());
  check("and the app can say how many are his to send himself", pulled.heldForYou === 5, JSON.stringify(pulled));

  // The same role, its pack taken away: the autopilot's again, and so is its other listing.
  await rm(join(SYNC, "applications", "rp"), { recursive: true });
  const viewWithoutPack = await listHandovers(dirs);
  check(
    "without a pack it is still the autopilot's",
    !viewWithoutPack.items.some((i) => i.id === "rp" || i.id === "rp-repost") && viewWithoutPack.left_out.seek_quick_apply === 3,
    JSON.stringify(viewWithoutPack.left_out),
  );
  await pack("rp", "RecordPoint");

  console.log("\nI sent it");
  // The ledger first: one that will not read refuses, and the status stays.
  await writeFile(join(SYNC, "submission-ledger.json"), "{ not json");
  let unavailable = false;
  try {
    await markSentByHand(dirs, "unknown");
  } catch (err) {
    unavailable = err instanceof LedgerUnavailable;
  }
  const overrides = JSON.parse(await readFile(join(SYNC, "status-overrides.json"), "utf8").catch(() => "{}")) as Record<string, { status?: string }>;
  check("an unreadable ledger refuses it and leaves the status alone", unavailable && overrides.unknown?.status === undefined, JSON.stringify(overrides));
  await rm(join(SYNC, "submission-ledger.json"));

  const sent = await markSentByHand(dirs, "rp", new Date("2026-10-21T01:00:00.000Z"));
  const ledger = JSON.parse(await readFile(join(SYNC, "submission-ledger.json"), "utf8")) as PipelineLedger;
  const ledgerHas = (id: string): boolean => ledger.entries.some((e) => e.job_id === id && e.authorised_by === "operator");
  check("I sent it accepts it and writes the ledger first", sent.status === "Applied" && ledgerHas("rp"), JSON.stringify(ledger));
  check(
    "and that entry stops every later copy of the role in the autopilot's own check",
    checkDuplicate(ledger, { company: "RecordPoint Pty Ltd", title: "Graduate Data Analyst", board: "seek", board_job_id: "96000009" }, 180, new Date("2026-10-22T00:00:00.000Z")).duplicate,
  );
  const afterSent = await listHandovers(dirs);
  check("the role leaves the list, and so does its other listing", !afterSent.items.some((i) => i.id === "rp" || i.id === "rp-repost"), JSON.stringify(afterSent.items.map((i) => i.id)));
  // Applied keeps the hold: a laptop is still not handed either listing.
  const afterSentBundle = await buildWorkerBundle(dirs, 60, { freshOnly: false, employerCooldownDays: 0 });
  check(
    "and an Applied role, with its other listing, is still held from a laptop",
    !afterSentBundle.roles.some((r) => r.id === "rp" || r.id === "rp-repost"),
    afterSentBundle.roles.map((r) => r.id).join(),
  );

  console.log("\na mark that will not read");
  await role("torn", "Torn Co", SEEK(95000007));
  await writeFile(
    join(SYNC, "applyability.json"),
    JSON.stringify({ verdicts: [{ id: "rp-repost", quick_apply: true }, { id: "no-pack", quick_apply: true }, { id: "making", quick_apply: true }, { id: "torn", quick_apply: true }] }),
  );
  await mkdir(join(SYNC, "applications", "torn"), { recursive: true });
  await writeFile(join(SYNC, "applications", "torn", "pending.json"), "{ not json");
  const tornView = await listHandovers(dirs);
  check("the list still serves", tornView.items.some((i) => i.id === "ashby"), JSON.stringify(tornView.items.map((i) => i.id)));
  check(
    "its role is counted as being made, not offered, and the mark is named",
    !tornView.items.some((i) => i.id === "torn") && tornView.left_out.being_made_for_you === 2 && tornView.unreadable_packs.join() === "torn",
    JSON.stringify({ left_out: tornView.left_out, unreadable: tornView.unreadable_packs }),
  );
  const tornSent = await markSentByHand(dirs, "ashby-plain", new Date("2026-10-21T01:30:00.000Z"));
  check("I sent it still works for every other role", tornSent.status === "Applied");
  const tornBundle = await buildWorkerBundle(dirs, 60, { freshOnly: false, employerCooldownDays: 0 });
  check(
    "the bundle carries on, holds its role and names it",
    !tornBundle.roles.some((r) => r.id === "torn") && tornBundle.unreadable_packs.join() === "torn" && tornBundle.roles.some((r) => r.id === "no-pack"),
    JSON.stringify({ roles: tornBundle.roles.map((r) => r.id), unreadable: tornBundle.unreadable_packs }),
  );
  await rm(join(SYNC, "applications", "torn"), { recursive: true });

  console.log("\na pack that will not read");
  await role("bad", "Broken Co", SEEK(95000006));
  await writeFile(
    join(SYNC, "applyability.json"),
    JSON.stringify({ verdicts: [{ id: "rp-repost", quick_apply: true }, { id: "no-pack", quick_apply: true }, { id: "making", quick_apply: true }, { id: "bad", quick_apply: true }] }),
  );
  await mkdir(join(SYNC, "applications", "bad"), { recursive: true });
  await writeFile(join(SYNC, "applications", "bad", "pack.json"), "{ not json");
  const broken = await listHandovers(dirs);
  check("the list still serves", broken.items.some((i) => i.id === "unknown") && broken.items.some((i) => i.id === "ashby"), JSON.stringify(broken.items.map((i) => i.id)));
  check("and names the pack it could not read", broken.unreadable_packs.join() === "bad", JSON.stringify(broken.unreadable_packs));
  const badItem = broken.items.find((i) => i.id === "bad");
  check(
    "its role is listed as his to send, saying the record could not be read",
    badItem?.made_for_you === true && badItem.where === "Made for you, but its record could not be read: send it yourself",
    JSON.stringify(badItem),
  );
  const stillSent = await markSentByHand(dirs, "unknown", new Date("2026-10-21T02:00:00.000Z"));
  check("I sent it still works for every other role", stillSent.status === "Applied");
  const brokenBundle = await buildWorkerBundle(dirs, 60, { freshOnly: false, employerCooldownDays: 0 });
  check(
    "the bundle carries on, holds the role and names the pack",
    !brokenBundle.roles.some((r) => r.id === "bad") && brokenBundle.unreadable_packs.join() === "bad" && brokenBundle.roles.some((r) => r.id === "no-pack"),
    JSON.stringify({ roles: brokenBundle.roles.map((r) => r.id), unreadable: brokenBundle.unreadable_packs }),
  );
} finally {
  await lock.release();
  await rm(ROOT, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
