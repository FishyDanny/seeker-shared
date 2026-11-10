// Replies to applications the person sent by hand reach the mailbox scan.
//
// On 15 October 2026 Northbeam Solutions wrote inviting the operator to a phone screen
// for a role applied to through UNSW Connect. Step 9 never read it: the scan
// matched replies only against the submission ledger, which holds what the
// autopilot and "I sent it" sent, and a role applied to anywhere else was
// invisible to it however the person recorded it. These are the rules for which
// of the person's own status records count as an application.

import { handSentEntries, sentAt, sentStatusIds } from "../src/hand-sent.js";
import type { StatusOverrideRecord } from "../src/hand-sent.js";
import type { LedgerEntry } from "../src/email-scan.js";
import { companyKey } from "../src/apply/ledger.js";
import { describeExecError, withRetries } from "../src/retry.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const OVERRIDES: Record<string, StatusOverrideRecord> = {
  // Applied by hand through UNSW Connect, recorded with the date of the employer's confirmation.
  "northbeam-1": { status: "Applied", updated_at: "2026-10-15T01:00:00.000Z", history: [{ status: "Applied", at: "2026-10-12T23:57:00.000Z" }] },
  // Applied, then rejected: still an application, dated from when it was sent.
  "acme-1": {
    status: "Rejected",
    updated_at: "2026-10-09T00:00:00.000Z",
    history: [
      { status: "Applied", at: "2026-10-01T00:00:00.000Z" },
      { status: "Rejected", at: "2026-10-09T00:00:00.000Z" },
    ],
  },
  // Written before history existed: the status alone, which a rejection implies was sent.
  "older-1": { status: "Rejected", updated_at: "2026-09-01T00:00:00.000Z" },
  // Withdrawn straight from New Match ("Not pursuing"): nothing was sent.
  "never-1": { status: "Withdrawn", updated_at: "2026-10-10T00:00:00.000Z", history: [{ status: "Withdrawn", at: "2026-10-10T00:00:00.000Z" }] },
  // Archived without applying.
  "shelved-1": { status: "Archived", updated_at: "2026-10-10T00:00:00.000Z" },
  // Applied, then withdrawn: an application went out.
  "pulled-1": {
    status: "Withdrawn",
    updated_at: "2026-10-11T00:00:00.000Z",
    history: [
      { status: "Applied", at: "2026-10-05T00:00:00.000Z" },
      { status: "Withdrawn", at: "2026-10-11T00:00:00.000Z" },
    ],
  },
  // Already in the ledger under its own id.
  "ledgered-1": { status: "Applied", updated_at: "2026-10-02T00:00:00.000Z" },
  // Applied, but its evaluation is no longer on this host.
  "gone-1": { status: "Applied", updated_at: "2026-10-03T00:00:00.000Z" },
  // The same role as a ledger entry under a different id (a repost).
  "repost-1": { status: "Applied", updated_at: "2026-10-04T00:00:00.000Z" },
  // A key that is not a job id: never joined into a path.
  "../../other/jobs/x": { status: "Applied", updated_at: "2026-10-04T00:00:00.000Z" },
  // Malformed records.
  "junk-1": { status: 7 },
  "junk-2": { status: "Applied", updated_at: "not a date" },
};

const ROLES = new Map([
  ["northbeam-1", { company: "Northbeam Solutions", job_title: "Software Integration Engineer" }],
  ["acme-1", { company: "Acme Pty Ltd", job_title: "Graduate Engineer" }],
  ["older-1", { company: "Older Co", job_title: "Analyst" }],
  ["pulled-1", { company: "Pulled Ltd", job_title: "Developer" }],
  ["ledgered-1", { company: "Ledgered", job_title: "Engineer" }],
  ["repost-1", { company: "Kablamo Pty Ltd", job_title: "Software Engineer" }],
  ["junk-2", { company: "Junk", job_title: "Role" }],
]);

const LEDGER: LedgerEntry[] = [
  { company: "Ledgered", company_key: companyKey("Ledgered"), title: "Engineer", job_id: "ledgered-1", submitted_at: "2026-10-02T00:00:00.000Z" },
  { company: "KABLAMO", company_key: companyKey("KABLAMO"), title: "Software Engineer", job_id: "kablamo-old", submitted_at: "2026-09-20T00:00:00.000Z" },
];

check("an Applied record is dated from when it was applied", sentAt(OVERRIDES["northbeam-1"] ?? {}) === "2026-10-12T23:57:00.000Z");
check("a rejection after applying is dated from the application", sentAt(OVERRIDES["acme-1"] ?? {}) === "2026-10-01T00:00:00.000Z");
check("a rejection with no history implies an application", sentAt(OVERRIDES["older-1"] ?? {}) === "2026-09-01T00:00:00.000Z");
check("withdrawn without applying is not an application", sentAt(OVERRIDES["never-1"] ?? {}) === null);
check("archived without applying is not an application", sentAt(OVERRIDES["shelved-1"] ?? {}) === null);
check("withdrawn after applying is", sentAt(OVERRIDES["pulled-1"] ?? {}) === "2026-10-05T00:00:00.000Z");
check("a malformed status is not", sentAt(OVERRIDES["junk-1"] ?? {}) === null);
check("an unreadable date is not", sentAt(OVERRIDES["junk-2"] ?? {}) === null);

const ids = sentStatusIds(OVERRIDES);
check("only safe job ids are offered for reading", !ids.includes("../../other/jobs/x") && ids.includes("northbeam-1"), ids.join(","));

const entries = handSentEntries(OVERRIDES, ROLES, LEDGER);
const byId = new Map(entries.map((e) => [e.job_id, e]));
const northbeam = byId.get("northbeam-1");
check(
  "a hand-sent role becomes an entry the scan can match",
  northbeam !== undefined &&
    northbeam.company === "Northbeam Solutions" &&
    northbeam.company_key === companyKey("Northbeam Solutions") &&
    northbeam.title === "Software Integration Engineer" &&
    northbeam.submitted_at === "2026-10-12T23:57:00.000Z",
  JSON.stringify(northbeam),
);
check("rejected and withdrawn-after-applying roles are included", byId.has("acme-1") && byId.has("older-1") && byId.has("pulled-1"));
check("roles never applied to are left out", !byId.has("never-1") && !byId.has("shelved-1"));
check("a role already in the ledger is not added twice", !byId.has("ledgered-1"));
check("the same employer and role under another id is not added twice", !byId.has("repost-1"));
check("a role with no evaluation on this host is left out", !byId.has("gone-1"));
check("malformed records are left out", !byId.has("junk-1") && !byId.has("junk-2"));
check("nothing else is added", entries.length === 4, entries.map((e) => e.job_id).join(","));

// The mailbox listing is retried before a scan gives up.
let calls = 0;
const waits: number[] = [];
const noSleep = async (ms: number): Promise<void> => {
  waits.push(ms);
};
const flaky = await withRetries(
  async () => {
    calls += 1;
    if (calls < 3) throw new Error("Command failed: himalaya envelope search");
    return "listed";
  },
  { delaysMs: [30_000, 90_000], sleep: noSleep },
);
check("a listing that fails twice and then works is read", flaky === "listed" && calls === 3);
check("it waits the stated delays between attempts", waits.join(",") === "30000,90000", waits.join(","));

calls = 0;
let gaveUp: unknown = null;
try {
  await withRetries(
    async () => {
      calls += 1;
      throw new Error(`attempt ${calls}`);
    },
    { delaysMs: [1, 1], sleep: noSleep },
  );
} catch (err) {
  gaveUp = err;
}
check("it gives up after the last attempt with the last error", calls === 3 && gaveUp instanceof Error && gaveUp.message === "attempt 3");

const execError = Object.assign(new Error("Command failed: /usr/local/bin/himalaya -a work envelope search -s 6000 after 2026-08-05\nError: cannot connect"), {
  stderr: "Error: cannot connect to imap.gmail.com:993\n\nCaused by:\n    connection reset by peer\n",
});
const described = describeExecError(execError);
check("a failed command reports what it said, not only what was run", described.includes("connection reset by peer"), described);
check("and still says which command failed", described.includes("himalaya"), described);
check("a plain error is described by its message", describeExecError(new Error("boom")) === "boom");

console.log(failures === 0 ? "\nall passed" : `\n${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
