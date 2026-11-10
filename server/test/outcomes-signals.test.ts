// The outcomes view reads interviews from the mailbox as well as from statuses.
//
// Until 2 November 2026 `interviewed` came from the person's own statuses only,
// and status-overrides.json holds 0 of 108 records ever at Interviewing or
// Offered, so the interview column was 0 however many invitations had arrived.
// The view now reads reply signals and SEEK's confirmations the way
// pipeline/src/channel-report.ts does, and counts the replies the mailbox
// labeller filed that match no application on file.
//
// It reports. Nothing here writes a status, and the view's rule against
// feeding back stands.

import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-outcomes-signals-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
// A second profile with no mailbox record at all.
await mkdir(join(ROOT, "profiles", "bare"), { recursive: true });
await mkdir(join(ROOT, "sync", "bare", "jobs"), { recursive: true });

function write(name: string, value: unknown): Promise<void> {
  return writeFile(join(SYNC, name), JSON.stringify(value));
}

function signalId(uid: string, subject: string): string {
  return createHash("sha1").update(`${uid}|${subject}`).digest("hex").slice(0, 12);
}

interface TestSignal {
  id: string;
  message_id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  quote: string;
  job_id: string | null;
  match: string;
  company: string | null;
  role?: string;
  proposed_status: string | null;
  classified_by: string;
  scanned_at: string;
}

function signal(uid: string, subject: string, over: Partial<TestSignal>): TestSignal {
  return {
    id: signalId(uid, subject),
    message_id: uid,
    received_at: "2026-10-10T10:00:00.000Z",
    from: "x@example.com",
    subject,
    kind: "acknowledgement",
    quote: "q",
    job_id: null,
    match: "unmatched",
    company: null,
    proposed_status: null,
    classified_by: "test",
    scanned_at: "2026-10-12T00:00:00.000Z",
    ...over,
  };
}

function ledgerRow(job_id: string, company: string, title: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { job_id, company, title, submitted_at: "2026-10-01T00:00:00.000Z", ...over };
}

await write("submission-ledger.json", {
  entries: [
    ledgerRow("rec-1", "Acme Pty Ltd", "Data Analyst"),
    ledgerRow("rec-2", "Beta", "Developer", { board_job_id: "111" }),
    ledgerRow("imported:seek:222", "Gamma", "Tester"),
  ],
});

// Interview by job id; rejection by employer and title (no job id); assessment
// by key; an offer for a role only SEEK's confirmation knows; an interview that
// ties to nothing; and an acknowledgement, which says nothing about an outcome.
const signals = [
  signal("1", "Interview with Acme", { kind: "interview", job_id: "rec-1", match: "sender-domain", company: "Acme", proposed_status: "Interviewing", received_at: "2026-10-04T00:00:00.000Z" }),
  signal("2", "Beta update", { kind: "rejection", company: "Beta", role: "Developer", match: "employer-name", proposed_status: "Rejected" }),
  signal("3", "Gamma test", { kind: "assessment", company: "Gamma", role: "Tester", match: "employer-name", proposed_status: "Assessment" }),
  signal("4", "Delta offer", { kind: "offer", company: "Delta", role: "Engineer", match: "employer-name", proposed_status: "Offered" }),
  signal("5", "Nowhere interview", { kind: "interview", company: "Nowhere", role: "Clerk", proposed_status: "Interviewing" }),
  signal("6", "Thanks for applying", { kind: "acknowledgement", job_id: "rec-1", match: "sender-domain", company: "Acme" }),
];

await write("email-signals.json", {
  slug: "tester",
  scanned_at: "2026-10-12T00:00:00.000Z",
  since: "2026-07-31",
  examined: 6,
  classified: 6,
  signals,
  applications_seen: [
    // Already in the ledger by SEEK's number, by the imported id, and by employer and title.
    { message_id: "a", received_at: "2026-10-01T00:00:00.000Z", role: "Developer", company: "Beta", seek_id: "111" },
    { message_id: "b", received_at: "2026-10-01T00:00:00.000Z", role: "Tester", company: "Gamma", seek_id: "222" },
    { message_id: "c", received_at: "2026-10-01T00:00:00.000Z", role: "Data Analyst", company: "Acme", seek_id: null },
    // Known to SEEK's mailbox notice only.
    { message_id: "d", received_at: "2026-10-02T00:00:00.000Z", role: "Engineer", company: "Delta", seek_id: "333" },
  ],
});

function entry(uid: string, subject: string, kind: string, state = "done"): Record<string, unknown> {
  return { uid, message_id: null, received_at: "2026-10-10T10:00:00.000Z", from: "x", subject, kind, decided_by: "gpt-4o-mini", label: null, starred: false, quote: "q", decided_at: "2026-10-11T00:00:00.000Z", attempts: 1, state };
}

await write("mail-labels.json", {
  version: 1,
  slug: "tester",
  entries: {
    // Has a signal that ties to an application.
    a: entry("1", "Interview with Acme", "interview"),
    // Has a signal that ties to nothing.
    b: entry("5", "Nowhere interview", "interview"),
    // No signal at all: one asking, one rejection.
    c: entry("90", "A call about a role", "assessment"),
    d: entry("91", "Not this time", "rejection"),
    // Not replies, or not decided: left out.
    e: entry("92", "Weekly digest", "newsletter"),
    f: entry("93", "Maybe an interview", "interview", "pending"),
  },
});

const { profileDirs } = await import("../src/profiles.js");
const { getOutcomes } = await import("../src/outcomes.js");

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

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");
const view = await getOutcomes(dirs);

const total = view.by_board.reduce((n, c) => n + c.applications, 0);
const interviews = view.by_board.reduce((n, c) => n + c.interviews, 0);
const replies = view.by_board.reduce((n, c) => n + c.replies, 0);

check("a SEEK confirmation nothing else knows is an application; the three the ledger has are not", view.applications === 4 && total === 4, `applications ${view.applications}, boards ${total}`);
check("the added confirmations are counted in linkage", view.linkage.seek_confirmations === 1, JSON.stringify(view.linkage));
check("an interview signal and an offer signal count as interviews", interviews === 2, `interviews ${interviews}`);
check("an assessment and a rejection are replies and not interviews", replies === 4, `replies ${replies}`);
check("an acknowledgement is neither", view.signals.outcome_bearing === 5 && view.signals.total === 6, JSON.stringify(view.signals));

const labelled = view.labelled_replies;
check("the labeller's record was read", labelled.state === "read", labelled.state);
check("four labelled replies are counted, and not the newsletter or the undecided one", labelled.total === 4, JSON.stringify(labelled));
check("one is tied to an application", labelled.matched === 1, JSON.stringify(labelled));
check("two have no signal at all", labelled.no_signal === 2, JSON.stringify(labelled));
check("one has a signal that ties to no application", labelled.no_application === 1, JSON.stringify(labelled));
check(
  "the unmatched are broken out by kind",
  labelled.unmatched.interview === 1 && labelled.unmatched.assessment === 1 && labelled.unmatched.rejection === 1 && labelled.unmatched.offer === 0,
  JSON.stringify(labelled.unmatched),
);
check("a caveat says how many applications are known only from SEEK's confirmations", view.caveats.some((c) => /^1 application is known only from SEEK/.test(c)), JSON.stringify(view.caveats));
check(
  "a caveat names how many labelled replies match nothing",
  view.caveats.some((c) => /3 of 4 replies the mailbox labeller filed/.test(c)),
  JSON.stringify(view.caveats),
);

// An absent labeller record is said, never read as "all matched".
const bareDirs = profileDirs("bare");
if (!bareDirs) throw new Error("fixture slug did not resolve");
const bare = await getOutcomes(bareDirs);
check("no mail-labels.json is reported as never read", bare.labelled_replies.state === "never" && bare.labelled_replies.total === 0, JSON.stringify(bare.labelled_replies));
check("and no caveat claims a match rate over nothing", bare.caveats.every((c) => !/labeller/.test(c)), JSON.stringify(bare.caveats));

console.log(`
${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
