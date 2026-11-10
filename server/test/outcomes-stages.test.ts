// The outcomes view counts interviews and offers from his own stages too.
//
// Added 9 November 2026. No status record had ever reached Interviewing or
// Offered, so the offer rate could not be measured. A stage he gives a result
// now counts, beside statuses and the mailbox, and each count says which source
// found it. What is held here is that a role is counted once however many
// sources say so, that a booked interview with no outcome yet is not counted,
// that a stage on a role nothing else knows is an application of its own, and
// that a stage file that will not read is said rather than read as none.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-outcomes-stages-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
for (const slug of ["tester", "broken"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
}
const SYNC = join(ROOT, "sync", "tester");
const write = (name: string, value: unknown): Promise<void> => writeFile(join(SYNC, name), JSON.stringify(value));

await write("submission-ledger.json", {
  entries: [
    { job_id: "both-1", company: "Both Co", title: "Analyst", submitted_at: "2026-10-01T00:00:00.000Z" },
    { job_id: "stage-1", company: "Stage Co", title: "Developer", submitted_at: "2026-10-01T00:00:00.000Z" },
    { job_id: "booked-1", company: "Booked Co", title: "Clerk", submitted_at: "2026-10-01T00:00:00.000Z" },
    { job_id: "offer-1", company: "Offer Co", title: "Graduate", submitted_at: "2026-10-01T00:00:00.000Z" },
    { job_id: "mail-1", company: "Mail Co", title: "Tester", submitted_at: "2026-10-01T00:00:00.000Z" },
  ],
});
// Both Co said Interviewing as a status and in the mailbox, and has a stage too.
await write("status-overrides.json", { "both-1": { status: "Interviewing", history: [{ status: "Applied", at: "2026-10-01T00:00:00.000Z" }] } });
await write("email-signals.json", {
  signals: [
    { id: "a", job_id: "both-1", kind: "interview", received_at: "2026-10-05T00:00:00.000Z", company: "Both Co", role: "Analyst" },
    { id: "b", job_id: "mail-1", kind: "offer", received_at: "2026-10-06T00:00:00.000Z", company: "Mail Co", role: "Tester" },
  ],
});
// An evaluation for a role in no ledger row, so its stage is tied by employer and title.
await writeFile(join(SYNC, "jobs", "repost-9.json"), JSON.stringify({ id: "repost-9", company: "Stage Co", job_title: "Developer" }));
await write("stages.json", {
  "both-1": { stages: [{ id: "x", kind: "interview", on: "2026-10-08", expected: false, result: "progressed" }], updated_at: "" },
  "stage-1": { stages: [{ id: "y", kind: "screening-call", on: "2026-10-09", expected: false, result: "unsuccessful" }], updated_at: "" },
  // The same role under a repost id: one application, not two.
  "repost-9": { stages: [{ id: "y2", kind: "interview", on: "2026-10-20", expected: false, result: "pending" }], updated_at: "" },
  // Booked, not yet happened: not an interview.
  "booked-1": { stages: [{ id: "z", kind: "interview", on: "2026-12-01", expected: true, result: "pending" }], updated_at: "" },
  "offer-1": { stages: [{ id: "o", kind: "final-interview", on: "2026-10-10", expected: false, result: "offer" }], updated_at: "" },
  // A role nothing else knows: an application of its own.
  "only-stage-7": { stages: [{ id: "w", kind: "one-way-video", on: "2026-10-11", expected: false, result: "pending" }], updated_at: "" },
  // A stage with no result is the diary, not an outcome.
  "mail-1": { stages: [{ id: "v", kind: "interview", on: "2026-10-12", expected: false }], updated_at: "" },
});
await writeFile(join(ROOT, "sync", "broken", "stages.json"), "{ not json");

const { profileDirs } = await import("../src/profiles.js");
const { getOutcomes, stageIsInterview, stageIsOffer } = await import("../src/outcomes.js");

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

check("a pending interview that happened is an interview", stageIsInterview({ id: "a", kind: "interview", on: "2026-01-01", expected: false, result: "pending" }));
check("a pending interview still in the diary is not", !stageIsInterview({ id: "a", kind: "interview", on: "2026-01-01", expected: true, result: "pending" }));
check("a stage with no result is not", !stageIsInterview({ id: "a", kind: "interview", on: "2026-01-01", expected: false }));
check("a reference check is not an interview", !stageIsInterview({ id: "a", kind: "reference-check", on: "2026-01-01", expected: false, result: "progressed" }));
check("an offer result is an offer and an interview", stageIsOffer({ id: "a", kind: "interview", on: "2026-01-01", expected: false, result: "offer" }) && stageIsInterview({ id: "a", kind: "interview", on: "2026-01-01", expected: false, result: "offer" }));

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const view = await getOutcomes(dirs);

check("the stage file was read and its results counted", view.stages.state === "read" && view.stages.with_result === 6, JSON.stringify(view.stages));
check("a role only a stage knows is an application of its own", view.linkage.from_stages === 1 && view.applications === 6, `${view.applications} ${JSON.stringify(view.linkage)}`);
check(
  "interviews are distinct roles: Both, Stage (and its repost), Offer, the stage-only one and the mailbox offer",
  view.interviews.roles === 5,
  JSON.stringify(view.interviews),
);
check("each source says how many it found, overlapping", view.interviews.by_source.status === 1 && view.interviews.by_source.mailbox === 2 && view.interviews.by_source.stages === 4, JSON.stringify(view.interviews.by_source));
check("a booked interview with no outcome yet is not counted", view.interviews.roles === 5);
check("offers come from the stage result and the mailbox, once each", view.offers.roles === 2 && view.offers.by_source.stages === 1 && view.offers.by_source.mailbox === 1 && view.offers.by_source.status === 0, JSON.stringify(view.offers));
const boardInterviews = view.by_board.reduce((n, c) => n + c.interviews, 0);
check("the breakdowns count each role once too", boardInterviews === 5, String(boardInterviews));
check("a caveat names the application known only from a stage", view.caveats.some((c) => /^1 application is known only from a stage/.test(c)), JSON.stringify(view.caveats));

const broken = profileDirs("broken");
if (!broken) throw new Error("fixture slug did not resolve");
const brokenView = await getOutcomes(broken);
check("a stage file that will not read is unreadable, not empty", brokenView.stages.state === "unreadable");
check("and a caveat says so", brokenView.caveats.some((c) => /stages\.json\) could not be read/.test(c)), JSON.stringify(brokenView.caveats));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
