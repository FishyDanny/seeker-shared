// The review queue reads what the autopilot would send next, so a person's
// reading goes where it counts.
//
// With `requireReview` on, the Pi's runs of 7-8 October 2026 reached 160 to 216
// roles that had cleared every other check and sent 0 to 2, because eleven had
// been reviewed. The queue is read from the run's own report rather than
// rebuilt, so the order is the autopilot's and the gates are not duplicated.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latestRunReport, reviewQueue, unreviewedFromReport, type DocumentReviews } from "../src/apply/document-review.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-review-queue-"));
const runs = join(root, "apply-runs");
await mkdir(runs, { recursive: true });

const older = {
  started_at: "2026-10-07T05:21:00.000Z",
  outcomes: [{ job_id: "old-only", company: "Old Co", title: "Graduate Engineer", score: 70, outcome: "skipped_unreviewed", reason: "" }],
};
const newer = {
  started_at: "2026-10-08T02:19:00.000Z",
  outcomes: [
    { job_id: "dup", company: "Dup Co", title: "Software Engineer", score: 90, outcome: "skipped_duplicate", reason: "" },
    { job_id: "grad-a", company: "Alpha", title: "Graduate Developer", score: 72, outcome: "skipped_unreviewed", reason: "" },
    { job_id: "sent", company: "Sent Co", title: "Junior Analyst", score: 80, outcome: "submitted", reason: "" },
    { job_id: "grad-b", company: "Beta", title: "Trainee Analyst", score: 61, outcome: "skipped_unreviewed", reason: "" },
    { job_id: "approved-since", company: "Gamma", title: "Junior Engineer", score: 66, outcome: "skipped_unreviewed", reason: "" },
    { job_id: "mid-c", company: "Delta", title: "Software Engineer", score: 88, outcome: "skipped_unreviewed", reason: "" },
    { job_id: "", company: "Nameless", title: "", score: 50, outcome: "skipped_unreviewed", reason: "" },
  ],
};
await writeFile(join(runs, "autopilot-2026-10-07-05-21.json"), JSON.stringify(older));
await writeFile(join(runs, "autopilot-2026-10-08-02-19.json"), JSON.stringify(newer));
await writeFile(join(runs, "some-role-plan.json"), JSON.stringify({ not: "a run" }));

try {
  console.log("the newest run is the one read");
  const latest = await latestRunReport(root);
  check("the newest autopilot report by name is chosen", latest?.file === "autopilot-2026-10-08-02-19.json", String(latest?.file));
  check("plan files beside the reports are not runs", latest?.report.started_at === "2026-10-08T02:19:00.000Z");

  console.log("the queue is the run's unreviewed rows, in the run's order");
  const rows = unreviewedFromReport(newer);
  check("only skipped_unreviewed rows are queued", rows.every((r) => ["grad-a", "grad-b", "approved-since", "mid-c"].includes(r.job_id)), rows.map((r) => r.job_id).join(","));
  check("the autopilot's order is kept, not re-sorted by score", rows.map((r) => r.job_id).join(",") === "grad-a,grad-b,approved-since,mid-c", rows.map((r) => r.job_id).join(","));
  check("a row with no job id is not queued", !rows.some((r) => r.job_id === ""));

  console.log("an approval since the run leaves the queue at once");
  const reviews: DocumentReviews = { "approved-since": { digest: "abc", reviewed_at: "2026-10-08T03:00:00.000Z", note: "read" } };
  const digests = new Map<string, string | null>([["approved-since", "abc"], ["grad-a", "x"], ["grad-b", null], ["mid-c", "y"]]);
  const q = await reviewQueue(root, reviews, 2, async (id) => digests.get(id) ?? null);
  check("the run is named", q.run_started_at === "2026-10-08T02:19:00.000Z" && q.run_file === "autopilot-2026-10-08-02-19.json");
  check("the approved role is gone and the count says what is still waiting", q.waiting === 3, String(q.waiting));
  check("the limit cuts the list, not the count", q.next.length === 2 && q.next[0]?.job_id === "grad-a" && q.next[1]?.job_id === "grad-b", q.next.map((r) => r.job_id).join(","));

  console.log("a stale approval does not clear a role");
  const stale: DocumentReviews = { "grad-a": { digest: "was-x", reviewed_at: "2026-10-01T00:00:00.000Z", note: "read" } };
  const q2 = await reviewQueue(root, stale, 10, async (id) => digests.get(id) ?? null);
  check("documents rewritten since their review are still waiting", q2.next.some((r) => r.job_id === "grad-a"));

  console.log("no run recorded");
  const empty = await mkdtemp(join(tmpdir(), "seeker-review-queue-empty-"));
  const none = await reviewQueue(empty, {}, 10, async () => null);
  check("no run means no queue, said as such rather than as an empty day", none.run_file === null && none.waiting === 0 && none.next.length === 0);
  await rm(empty, { recursive: true, force: true });
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
