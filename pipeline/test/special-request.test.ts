/**
 * The door a special request's result comes in through.
 *
 * A result only says which scored roles a search found and what it could not
 * read, so what it must never do is link to a role this host never scored,
 * carry a link that is not a web address, or land against a request nobody
 * made. Each of those is checked here, along with the redo path (a second
 * result overwrites the first) and the rule that an unreadable requests file
 * is an error rather than an empty list.
 */

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isSafeRequestId,
  pendingRequests,
  readRequests,
  recordResult,
  statusOf,
} from "../src/special-requests.js";

function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) throw new Error(`FAIL: ${name}${extra ? ` -- ${extra}` : ""}`);
  console.log(`ok - ${name}`);
}

const root = mkdtempSync(join(tmpdir(), "seeker-special-"));
mkdirSync(join(root, "jobs"), { recursive: true });
writeFileSync(join(root, "jobs", "acme-engineer-0001.json"), JSON.stringify({ id: "acme-engineer-0001" }));
writeFileSync(join(root, "jobs", "acme-analyst-0002.json"), JSON.stringify({ id: "acme-analyst-0002" }));

const REQ = "r-20261004-ai-companies";
writeFileSync(
  join(root, "special-requests.json"),
  JSON.stringify({
    requests: [
      { id: REQ, text: "AI companies in Sydney", created_at: "2026-10-04T08:00:00.000Z", withdrawn_at: null },
      { id: "r-20261005-fintech", text: "Fintech", created_at: "2026-10-05T08:00:00.000Z", withdrawn_at: null },
      { id: "r-20261005-gone", text: "Withdrawn one", created_at: "2026-10-05T09:00:00.000Z", withdrawn_at: "2026-10-05T10:00:00.000Z" },
    ],
  }),
);

const good = {
  summary: "Read the AI companies' boards.",
  job_ids: ["acme-engineer-0001", "acme-analyst-0002"],
  notes: { "acme-analyst-0002": "Internship for current students" },
  not_read: [{ source: "Google", url: "https://www.google.com/about/careers/", reason: "page lists unrelated jobs" }],
  queued: 3,
};

check("a request id passes the pattern", isSafeRequestId(REQ));
check("a path-shaped id does not", !isSafeRequestId("r-20261004-../../x") && !isSafeRequestId("../r-20261004-x"));
check("an over-long id does not", !isSafeRequestId(`r-20261004-${"a".repeat(80)}`));

const pendingBefore = await pendingRequests(root);
check("two requests are pending and the withdrawn one is not", pendingBefore.map((r) => r.id).join(",") === `${REQ},r-20261005-fintech`);

const unknown = await recordResult(root, "r-20261004-nobody-asked", good);
check("a result for a request nobody made is refused", unknown.result === null && unknown.problems.some((p) => p.includes("no request")));

const withdrawn = await recordResult(root, "r-20261005-gone", good);
check("a result for a withdrawn request is refused", withdrawn.result === null && withdrawn.problems.some((p) => p.includes("withdrawn")));

const ghost = await recordResult(root, REQ, { ...good, job_ids: ["acme-engineer-0001", "never-scored-9999"] });
check(
  "a job id with no evaluation on this host is refused by name",
  ghost.result === null && ghost.problems.some((p) => p.includes("never-scored-9999")),
  JSON.stringify(ghost.problems),
);

const badUrl = await recordResult(root, REQ, { ...good, not_read: [{ source: "x", url: "javascript:alert(1)", reason: "y" }] });
check("a not-read link that is not http or https is refused", badUrl.result === null && badUrl.problems.some((p) => p.includes("not an http")));

const strayNote = await recordResult(root, REQ, { ...good, notes: { "acme-other-0003": "x" } });
check("a note for a role not in the result is refused", strayNote.result === null && strayNote.problems.some((p) => p.includes("not in job_ids")));

const empty = await recordResult(root, REQ, { ...good, summary: "  " });
check("an empty summary is refused", empty.result === null && empty.problems.some((p) => p.includes("summary is empty")));

const several = await recordResult(root, REQ, { summary: "", job_ids: ["never-1"], not_read: [{ source: "", url: "ftp://x", reason: "" }] });
check("every problem is named, not just the first", several.problems.length >= 4, JSON.stringify(several.problems));

let wroteOnRefusal = true;
try {
  readFileSync(join(root, "special-requests", `${REQ}.json`), "utf8");
} catch {
  wroteOnRefusal = false;
}
check("nothing was written by any refusal", !wroteOnRefusal);

const now = new Date("2026-10-05T05:00:00.000Z");
const ok = await recordResult(root, REQ, good, now);
check("a good result is recorded", ok.result !== null && ok.problems.length === 0, JSON.stringify(ok.problems));
const onDisk = JSON.parse(readFileSync(join(root, "special-requests", `${REQ}.json`), "utf8")) as Record<string, unknown>;
check("it carries the request id and the time it was recorded", onDisk.request_id === REQ && onDisk.completed_at === now.toISOString());
check("completed_by defaults to the skill", onDisk.completed_by === "skill");
check("the queued count is kept", onDisk.queued === 3);

const pendingAfter = await pendingRequests(root);
check("a recorded request is no longer pending", !pendingAfter.some((r) => r.id === REQ));

const redo = await recordResult(root, REQ, { ...good, job_ids: ["acme-engineer-0001"], notes: {} }, now);
const redone = JSON.parse(readFileSync(join(root, "special-requests", `${REQ}.json`), "utf8")) as { job_ids: string[] };
check("a second result overwrites the first", redo.result !== null && redone.job_ids.length === 1);

check("status is worked out from the files", statusOf({ id: REQ, text: "", created_at: "", withdrawn_at: null }, true) === "done");
check("a withdrawn request with no result is withdrawn", statusOf({ id: REQ, text: "", created_at: "", withdrawn_at: "x" }, false) === "withdrawn");

const corrupt = mkdtempSync(join(tmpdir(), "seeker-special-bad-"));
writeFileSync(join(corrupt, "special-requests.json"), "{ not json");
let threw = false;
try {
  await readRequests(corrupt);
} catch {
  threw = true;
}
check("an unreadable requests file throws instead of reading as empty", threw);

const missing = mkdtempSync(join(tmpdir(), "seeker-special-none-"));
check("a missing requests file is an empty list", (await readRequests(missing)).requests.length === 0);
