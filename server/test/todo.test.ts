// The To do page on the server: which replies make an item, and how one clears.
//
// The assertions are the ways this list could mislead somebody: an interview
// invitation hidden because a status was set, a dismissed reply coming back
// because a file would not parse, a mailbox nobody has read shown as nothing
// to do, an id the mailbox never held written into the person's own file, and
// a route that reaches a profile without passing through `resolveDirs`.

import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-todo-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { buildTodo, markHandled, TodoRequestError } = await import("../src/todo.js");
const { setStatus } = await import("../src/store.js");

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

async function rejects(fn: () => Promise<unknown>, kind?: new (...args: never[]) => Error): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return kind === undefined || err instanceof kind;
  }
}

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();
const ahead = (hours: number): string => new Date(Date.now() + hours * HOUR).toISOString();

async function job(id: string, title: string, company: string): Promise<void> {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: title,
      company,
      url: `https://example.test/${id}`,
      date_found: "2026-10-01T00:00:00.000Z",
      fitness_score: 60,
      gap_analysis: "None.",
      talking_points: [],
      source_of_truth_blocks: [],
      status: "New Match",
      resume_path: `${id}.pdf`,
    }),
  );
}

interface Sig {
  id: string;
  kind: string;
  job_id: string | null;
  received_at: string;
  proposed_status?: string | null;
  company?: string;
  role?: string;
  subject?: string;
}

async function signals(list: Sig[], scannedAt = ago(1)): Promise<void> {
  await writeFile(
    join(SYNC, "email-signals.json"),
    JSON.stringify({
      slug: "tester",
      scanned_at: scannedAt,
      signals: list.map((s) => ({
        message_id: s.id,
        from: "Recruiter",
        subject: s.subject ?? `About ${s.job_id ?? "a role"}`,
        quote: `Quote for ${s.id}`,
        match: s.job_id === null ? "none" : "seek-tracking-link",
        proposed_status: null,
        company: s.company ?? "",
        role: s.role ?? "",
        classified_by: "test",
        scanned_at: scannedAt,
        ...s,
      })),
    }),
  );
}

async function diary(entries: Record<string, { updated_at: string; stages: unknown[] }>): Promise<void> {
  await writeFile(join(SYNC, "stages.json"), JSON.stringify(entries));
}

// Before the mailbox has ever been read.
let view = await buildTodo(dirs);
check("a profile whose mailbox was never read says so", view.mailbox.state === "never" && view.mailbox.scanned_at === null);
check("and lists no replies", view.replies.length === 0);

await job("exgroup-0001", "Casual Pick Packer", "The Example Group");
await job("boutique-0002", "Luxury Sales Associate", "Example Boutique");
await job("acme-0003", "Engineer", "Acme");
await job("rej-0004", "Analyst", "Rejecto");
await job("old-0005", "Graduate Engineer", "Oldco");

await signals([
  // The Example Group: an invitation, then "now full" the same day.
  { id: "s-exgroup-1", kind: "interview", job_id: "exgroup-0001", received_at: ago(30), proposed_status: "Interviewing" },
  { id: "s-exgroup-2", kind: "other", job_id: "exgroup-0001", received_at: ago(28) },
  // Example Boutique's form, twice.
  { id: "s-efran-1", kind: "assessment", job_id: "boutique-0002", received_at: ago(100) },
  { id: "s-efran-2", kind: "assessment", job_id: "boutique-0002", received_at: ago(80), proposed_status: "Assessment" },
  // Acme only acknowledged: not a task.
  { id: "s-acme-1", kind: "acknowledgement", job_id: "acme-0003", received_at: ago(10) },
  // Rejecto rejected: not a task on its own.
  { id: "s-rej-1", kind: "rejection", job_id: "rej-0004", received_at: ago(5), proposed_status: "Rejected" },
  // Two months old and never dealt with.
  { id: "s-old-1", kind: "interview", job_id: "old-0005", received_at: ago(24 * 60) },
  // Unmatched: an interview invitation with no role on file.
  { id: "s-rnt-1", kind: "interview", job_id: null, received_at: ago(2), company: "Contoso Group", role: "Junior Developer" },
  // Unmatched rejection: not a task.
  { id: "s-nobody-1", kind: "rejection", job_id: null, received_at: ago(3) },
  // Matched to a sent application that has no evaluation on the board: the
  // ledger key shape the Pi's mailbox actually produces.
  { id: "s-earth-1", kind: "interview", job_id: "imported:seek:90000001", received_at: ago(24 * 50), company: "Example AI", role: "Graduate AI Engineer" },
]);

view = await buildTodo(dirs);
check("a read mailbox says when it was read", view.mailbox.state === "read" && view.mailbox.scanned_at !== null);
const keys = view.replies.map((r) => r.key);
check(
  "assessments, interviews, offers and other replies make items; acknowledgements and rejections alone do not",
  keys.length === 5 && !keys.includes("job:acme-0003") && !keys.includes("job:rej-0004") && !keys.some((k) => k.includes("s-nobody-1")),
  keys.join(","),
);
check("newest first, and an old reply is kept rather than aged out", keys[0] === "signal:s-rnt-1" && keys[keys.length - 1] === "job:old-0005", keys.join(","));

const clem = view.replies.find((r) => r.key === "job:exgroup-0001");
check("a role's replies are one item", clem !== undefined && clem.signals.length === 2);
check("every message in the window is shown, newest first", clem?.signals[0]?.id === "s-exgroup-2" && clem.signals[1]?.id === "s-exgroup-1");
check("the item is named from the evaluation", clem?.company === "The Example Group" && clem.job_title === "Casual Pick Packer");
check("the quote travels word for word", clem?.signals[1]?.quote === "Quote for s-exgroup-1");
check(
  "a proposal is still offered under a newer message that proposes none",
  clem?.proposed_status === "Interviewing",
  String(clem?.proposed_status),
);
const efran = view.replies.find((r) => r.key === "job:boutique-0002");
check("the newest message's proposal is offered", efran?.proposed_status === "Assessment" && efran.status === "New Match");

const rnt = view.replies.find((r) => r.key === "signal:s-rnt-1");
check("an unmatched reply is its own item, named from the message", rnt?.job_id === null && rnt.company === "Contoso Group" && rnt.job_title === "Junior Developer");
check("and is not on the board", rnt?.on_board === false);
check("a role with an evaluation is on the board", clem?.on_board === true);
const earth = view.replies.find((r) => r.key === "job:imported:seek:90000001");
check(
  "a sent application with no evaluation is listed, named from the message and marked off the board",
  earth?.on_board === false && earth.company === "Example AI" && earth.job_title === "Graduate AI Engineer" && earth.status === null,
);

// The diary clears a role, and a later message reopens it.
await diary({
  "exgroup-0001": { updated_at: ago(1), stages: [{ id: "st1", kind: "interview", on: "2026-10-14", expected: true }] },
});
view = await buildTodo(dirs);
check("a diary change after the newest message clears the role", !view.replies.some((r) => r.key === "job:exgroup-0001"));
await diary({
  "exgroup-0001": { updated_at: ago(29), stages: [{ id: "st1", kind: "interview", on: "2026-10-14", expected: true }] },
});
view = await buildTodo(dirs);
const clemAfter = view.replies.find((r) => r.key === "job:exgroup-0001");
check("a diary change between two messages leaves only the later one", clemAfter?.signals.length === 1 && clemAfter.signals[0]?.id === "s-exgroup-2");

// A non-terminal status does not clear; a terminal one does, from when it was set.
await setStatus(dirs, "boutique-0002", "Assessment");
view = await buildTodo(dirs);
check("setting a status that is not an outcome does not clear the role", view.replies.some((r) => r.key === "job:boutique-0002"));
check("and the proposal it matched is no longer offered", view.replies.find((r) => r.key === "job:boutique-0002")?.proposed_status === null);
await setStatus(dirs, "boutique-0002", "Withdrawn");
view = await buildTodo(dirs);
check("an outcome status set after the newest message clears the role", !view.replies.some((r) => r.key === "job:boutique-0002"));

// Marking a role's messages not a task, and a newer one bringing it back.
check("an empty list is refused", await rejects(() => markHandled(dirs, [], "not-a-task"), TodoRequestError));
check("an unknown way of handling is refused", await rejects(() => markHandled(dirs, ["s-old-1"], "ignored"), TodoRequestError));
check("an id the mailbox never held is refused", await rejects(() => markHandled(dirs, ["s-old-1", "made-up"], "not-a-task"), TodoRequestError));
let refusedFile = true;
try {
  await readFile(join(SYNC, "replies-handled.json"), "utf8");
  refusedFile = false;
} catch {
  refusedFile = true;
}
check("and a refusal writes nothing", refusedFile);

view = await markHandled(dirs, ["s-old-1"], "not-a-task");
check("not a task clears the role", !view.replies.some((r) => r.key === "job:old-0005"));
const handledFile = JSON.parse(await readFile(join(SYNC, "replies-handled.json"), "utf8")) as { handled: Record<string, { how: string; at: string }> };
check("the file records only how and when", handledFile.handled["s-old-1"]?.how === "not-a-task" && Object.keys(handledFile.handled["s-old-1"] ?? {}).sort().join(",") === "at,how");

view = await markHandled(dirs, ["s-rnt-1"], "dealt-with");
check("dealt with clears an unmatched reply", !view.replies.some((r) => r.key === "signal:s-rnt-1"));
check("and keeps what was marked before", (JSON.parse(await readFile(join(SYNC, "replies-handled.json"), "utf8")) as { handled: Record<string, unknown> }).handled["s-old-1"] !== undefined);

// A newer message on each of the three cleared roles reopens it.
await signals([
  { id: "s-exgroup-1", kind: "interview", job_id: "exgroup-0001", received_at: ago(30) },
  { id: "s-exgroup-2", kind: "other", job_id: "exgroup-0001", received_at: ago(28) },
  { id: "s-efran-1", kind: "assessment", job_id: "boutique-0002", received_at: ago(100) },
  { id: "s-efran-2", kind: "assessment", job_id: "boutique-0002", received_at: ago(80) },
  { id: "s-efran-3", kind: "interview", job_id: "boutique-0002", received_at: ahead(1), proposed_status: "Interviewing" },
  { id: "s-old-1", kind: "interview", job_id: "old-0005", received_at: ago(24 * 60) },
  { id: "s-old-2", kind: "interview", job_id: "old-0005", received_at: ahead(1) },
  { id: "s-rnt-1", kind: "interview", job_id: null, received_at: ago(2), company: "Contoso Group" },
]);
await diary({});
view = await buildTodo(dirs);
const efranAgain = view.replies.find((r) => r.key === "job:boutique-0002");
check("a message after an outcome status reopens the role, showing only the new one", efranAgain?.signals.length === 1 && efranAgain.signals[0]?.id === "s-efran-3");
const oldAgain = view.replies.find((r) => r.key === "job:old-0005");
check("a message after not-a-task reopens the role, showing only the new one", oldAgain?.signals.length === 1 && oldAgain.signals[0]?.id === "s-old-2");
check("a handled unmatched reply stays handled", !view.replies.some((r) => r.key === "signal:s-rnt-1"));

// What needs you: replies and near diary dates. Reminders are listed beneath
// them and not counted: on the Pi on 7 October 2026 sixty overdue follow-ups
// made the badge read 68 over eight interview and assessment replies.
// Applied sixty days ago with no reply: an overdue follow-up.
await setStatus(dirs, "acme-0003", "Applied", ago(24 * 60));
const today = new Date();
const iso = (days: number): string => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
await diary({
  "acme-0003": {
    updated_at: ago(0),
    stages: [
      { id: "d1", kind: "interview", on: iso(-2), expected: true },
      { id: "d2", kind: "technical-assessment", on: iso(1), expected: true },
      { id: "d3", kind: "interview", on: iso(7), expected: true },
      { id: "d4", kind: "applied", on: iso(-20), expected: false },
    ],
  },
});
view = await buildTodo(dirs);
check("the diary lists every expected date", view.diary.length === 3, String(view.diary.length));
check("an overdue follow-up is listed", view.reminders.counts.overdue > 0, JSON.stringify(view.reminders.counts));
check(
  "needs you counts replies and diary dates up to tomorrow, and not the reminders listed below them",
  view.needs_you === view.replies.length + 2,
  `${view.needs_you} vs ${view.replies.length} + 2`,
);
check("and breaks the number down", view.counts.replies === view.replies.length && view.counts.diary === 2);

// Absences that must not read as nothing to do.
await writeFile(join(SYNC, "email-signals.json"), "{ not json");
view = await buildTodo(dirs);
check("an unreadable mailbox record says so rather than listing nothing", view.mailbox.state === "unreadable" && view.replies.length === 0);
check("and a reply cannot be marked against it", await rejects(() => markHandled(dirs, ["s-old-2"], "not-a-task"), TodoRequestError));
await signals([{ id: "s-x", kind: "interview", job_id: "acme-0003", received_at: ago(1) }]);
await writeFile(join(SYNC, "replies-handled.json"), "{ broken");
check("a broken handled file is an error, not an empty map that brings every dismissal back", await rejects(() => buildTodo(dirs)));
check("and nothing is written over it", await rejects(() => markHandled(dirs, ["s-x"], "not-a-task")));
check("which leaves it as it was", (await readFile(join(SYNC, "replies-handled.json"), "utf8")) === "{ broken");

// The mail labeller's last run, which says whether labels are still landing.
await rm(join(SYNC, "replies-handled.json"), { force: true });
await signals([]);
view = await buildTodo(dirs);
check("with no labeller record the labeller has never run here", view.labeller.state === "never" && view.labeller.last_run_at === null);
await writeFile(
  join(SYNC, "mail-labels.json"),
  JSON.stringify({ version: 1, slug: "tester", last_run_at: "2026-10-17T01:00:00.000Z", last_error: null, entries: {} }),
);
view = await buildTodo(dirs);
check(
  "a labeller record says when it last ran",
  view.labeller.state === "ran" && view.labeller.last_run_at === "2026-10-17T01:00:00.000Z" && view.labeller.last_error === null,
);
await writeFile(
  join(SYNC, "mail-labels.json"),
  JSON.stringify({ version: 1, slug: "tester", last_run_at: "2026-10-17T01:00:00.000Z", last_error: "the mailbox could not be read: refused", entries: {} }),
);
view = await buildTodo(dirs);
check("and the error its last run ended on", view.labeller.last_error === "the mailbox could not be read: refused");
check("a record with nothing unverified lists nothing", view.labeller.unverified.length === 0);
const needsBefore = view.needs_you;
const repliesBefore = view.replies.length;

// Mail the labeller read as an interview and could not check: one
// employer's shortlist was given up in silence on 19 October 2026.
const NOW_LABELS = new Date("2026-10-20T00:00:00Z");
const entry = (over: Record<string, unknown>): Record<string, unknown> => ({
  uid: "1", message_id: null, received_at: "2026-10-18T22:22:06Z", from: "recruitment@examplesales.com.au",
  subject: "Job Application! - Example Sales Co", kind: null, decided_by: null, label: null, starred: false, quote: null,
  decided_at: "2026-10-18T23:04:01Z", attempts: 3, state: "gave-up", note: "the quote given for \"interview\" is not in the message",
  ...over,
});
await writeFile(
  join(SYNC, "mail-labels.json"),
  JSON.stringify({
    version: 1, slug: "tester", last_run_at: "2026-10-19T22:19:03Z", last_error: null,
    entries: {
      gaveUp: entry({ claimed_kind: "interview" }),
      pending: entry({ uid: "2", subject: "Online Assessment Invitation", state: "pending", attempts: 1, claimed_kind: "assessment", received_at: "2026-10-19T03:00:00Z" }),
      newsletter: entry({ uid: "3", subject: "Labor Day Sale", claimed_kind: "newsletter" }),
      noClaim: entry({ uid: "4", subject: "Scheduled maintenance" }),
      done: entry({ uid: "5", subject: "Interview with Northwind", state: "done", label: "3: Interviews", claimed_kind: "interview" }),
      old: entry({ uid: "6", subject: "Old invitation", claimed_kind: "interview", received_at: "2026-09-20T00:00:00Z" }),
    },
  }),
);
view = await buildTodo(dirs, NOW_LABELS);
check(
  "an interview or assessment the labeller could not check is listed, newest first",
  view.labeller.unverified.map((u) => `${u.read_as}:${u.subject}`).join("|") ===
    "assessment:Online Assessment Invitation|interview:Job Application! - Example Sales Co",
  JSON.stringify(view.labeller.unverified),
);
check("but not a routine kind, nor one with no claim, nor one since labelled, nor one over a fortnight old", view.labeller.unverified.length === 2);
check(
  "and it is not counted as a reply to act on",
  view.needs_you === needsBefore && view.replies.length === repliesBefore,
  `${view.needs_you} vs ${needsBefore}`,
);
check("the model's unchecked quote is not handed to the page", !JSON.stringify(view.labeller.unverified).includes("quote"));

await writeFile(join(SYNC, "mail-labels.json"), "{x");
view = await buildTodo(dirs);
check("a labeller record that will not parse says so", view.labeller.state === "unreadable");

// The questions holding applications back travel with the view, and an
// install whose autopilot never ran says so rather than listing nothing.
{
  const quiet = await buildTodo(dirs);
  check("the view carries the questions waiting for an answer", quiet.awaiting.state === "never" && quiet.awaiting.answer.length === 0, JSON.stringify(quiet.awaiting));
  await mkdir(join(SYNC, "apply-runs"), { recursive: true });
  await writeFile(
    join(SYNC, "apply-runs", `autopilot-${new Date().toISOString().slice(0, 10)}-01-00.json`),
    JSON.stringify({
      started_at: ago(2),
      outcomes: [{ job_id: "q-1", company: "Quizco", title: "Data Analyst", outcome: "skipped_honesty", refused_at: ago(2), refusals: [{ code: "unresolved_field", question: "What is your shoe size?", detail: "no rule", answer_key: null, blocked_by: "no_matching_answer" }] }],
    }),
  );
  const held = await buildTodo(dirs);
  check("a held question is listed", held.awaiting.state === "read" && held.awaiting.no_rule.some((i) => i.question === "What is your shoe size?"), JSON.stringify(held.awaiting));
  check("and not counted in needs_you, as the hand-over list is not", held.needs_you === quiet.needs_you);
}

// Ownership is enforced in resolveDirs and nowhere else.
const here = dirname(fileURLToPath(import.meta.url));
const index = await readFile(join(here, "..", "src", "index.ts"), "utf8");
const routes = [...index.matchAll(/app\.(get|post)\("\/api\/todo[^"]*"[\s\S]*?\n\}\);/g)];
check("the three To do routes are present", routes.length === 3, String(routes.length));
check("each resolves its profile through resolveDirs", routes.every((m) => m[0].includes("await resolveDirs(req, res)")));

await rm(ROOT, { recursive: true, force: true });
// The follow-ups step's counts travel with the view, and absence is not zero.
{
  const absent = await buildTodo(dirs);
  check("with no followups.json the view says the step has not run", absent.followups === null);
  await writeFile(
    join(SYNC, "followups.json"),
    JSON.stringify({ slug: "tester", generated_at: ago(2), counts: { act: 2, chase_due: 1, chase_waiting: 3, no_channel: 7, rejected: 4 } }),
  );
  const present = await buildTodo(dirs);
  check(
    "the counts and the file's name are reported",
    present.followups?.act === 2 && present.followups.chase_due === 1 && present.followups.chase_waiting === 3 && present.followups.no_channel === 7 && present.followups.file === "followups.md",
    JSON.stringify(present.followups),
  );
  await writeFile(join(SYNC, "followups.json"), "{not json");
  const broken = await buildTodo(dirs);
  check("a file that will not parse reads as not run, never as nothing to send", broken.followups === null);
  await rm(join(SYNC, "followups.json"), { force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
