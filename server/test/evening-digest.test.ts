// The evening email: what needs the person today, what is in the diary
// tomorrow, and what employers wrote since the last one.
//
// Nothing in it is written by a model, so the assertions are about what it
// must not get wrong: a reply that asks for something left out, a quote
// paraphrased, a day with nothing to do sent as no email at all (a missing
// email must mean something broke), a second email on the same day, and any
// link but the dashboard's.

import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-evening-"));
process.env.SEEKER_ROOT = ROOT;
for (const slug of ["tester", "quiet", "unread"]) {
  await mkdir(join(ROOT, "profiles", slug), { recursive: true });
  await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
}
await mkdir(join(ROOT, "config"), { recursive: true });
const SYNC = join(ROOT, "sync", "tester");
// A mailbox that was read and held nothing for "quiet"; "unread" has never been read.
await writeFile(join(ROOT, "sync", "quiet", "email-signals.json"), JSON.stringify({ scanned_at: new Date().toISOString(), signals: [] }));

const { planEveningDigests, sydneyDateKey } = await import("../src/evening-digest.js");
const { setStatus } = await import("../src/store.js");
const { profileDirs } = await import("../src/profiles.js");
import type { StoredUser } from "../src/auth.js";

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

const HOUR = 3_600_000;
const now = new Date();
const ago = (hours: number): string => new Date(now.getTime() - hours * HOUR).toISOString();
function localDate(days: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function job(id: string, title: string, company: string): Promise<void> {
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify({
      id,
      job_title: title,
      company,
      url: `https://example.test/${id}`,
      date_found: ago(24 * 40),
      fitness_score: 70,
      gap_analysis: "None.",
      talking_points: [],
      source_of_truth_blocks: [],
      status: "New Match",
      resume_path: `${id}.pdf`,
    }),
  );
}

await job("exgroup-1", "Casual Pick Packer", "The Example Group");
await job("northwind-1", "Software Integration Engineer", "Northwind Controls");
await job("acme-1", "Graduate Analyst", "Acme Insurance");
await job("late-1", "Data Analyst", "Latecomer");
await job("follow-1", "Junior Developer", "Followup Co");

const EXGROUP_QUOTE = "we would like to invite you to a group interview on Thursday.";
// Himalaya's own date format, with a space rather than a T, as many stored replies carry it.
const SPACED = new Date(now.getTime() - 11 * HOUR).toISOString().slice(0, 16).replace("T", " ") + "+00:00";
const SPACED_QUOTE = "we will not be taking your application further.";
const NORTHWIND_QUOTE = "Thank you for applying to Northwind Controls.";
await writeFile(
  join(SYNC, "email-signals.json"),
  JSON.stringify({
    scanned_at: ago(1),
    signals: [
      { id: "s-exgroup", message_id: "1", received_at: ago(20), from: "Pat Example", subject: "Interview Invitation", kind: "interview", quote: EXGROUP_QUOTE, match: "seek-tracking-link", job_id: "exgroup-1", company: "The Example Group", role: "Casual Pick Packer", proposed_status: "Interviewing" },
      { id: "s-northwind", message_id: "2", received_at: ago(10), from: "Northwind Controls", subject: "Resume Submission", kind: "acknowledgement", quote: NORTHWIND_QUOTE, match: "sender-domain", job_id: "northwind-1", company: "Northwind Controls", role: "Software Integration Engineer", proposed_status: null },
      { id: "s-spaced", message_id: "4", received_at: SPACED, from: "Spaced", subject: "Outcome", kind: "rejection", quote: SPACED_QUOTE, match: "sender-domain", job_id: "late-1", company: "Latecomer", role: "Data Analyst", proposed_status: "Rejected" },
      { id: "s-old", message_id: "3", received_at: ago(24 * 9), from: "Old", subject: "Old news", kind: "rejection", quote: "Unfortunately not this time.", match: "sender-domain", job_id: "acme-1", company: "Acme Insurance", role: "Graduate Analyst", proposed_status: "Rejected" },
    ],
  }),
);

// The diary: a screening call tomorrow, an interview two days past and not
// marked as happened, and one next week that belongs in neither section.
await writeFile(
  join(SYNC, "stages.json"),
  JSON.stringify({
    "northwind-1": { updated_at: ago(30), stages: [{ id: "a", kind: "screening-call", on: localDate(1), expected: true, prepare: "talking points" }] },
    "acme-1": { updated_at: ago(30), stages: [{ id: "b", kind: "interview", on: localDate(-2), expected: true }] },
    "late-1": { updated_at: ago(30), stages: [{ id: "c", kind: "interview", on: localDate(7), expected: true }] },
  }),
);

// Closing dates the person typed in: one today, one tomorrow.
await writeFile(
  join(SYNC, "job-meta.json"),
  JSON.stringify({ "acme-1": { deadline: localDate(0) }, "late-1": { deadline: localDate(1) } }),
);

// Mail the labeller read as an interview and could not check (one
// employer, 19 October 2026: a typo the model corrected in its quote).
await writeFile(
  join(SYNC, "mail-labels.json"),
  JSON.stringify({
    version: 1, slug: "tester", last_run_at: ago(1), last_error: null,
    entries: {
      sales: {
        uid: "10001", message_id: null, received_at: ago(20), from: "recruitment@examplesales.com.au",
        subject: "Job Application! - Example Sales Co", kind: null, decided_by: null, label: null, starred: false,
        quote: null, decided_at: ago(19), attempts: 3, state: "gave-up", claimed_kind: "interview",
        note: "the quote given for \"interview\" is not in the message: \"One of our consultants will call\"",
      },
    },
  }),
);

// Applications held at the form: a question no rule covers, a declaration only
// he can make, and a family the policy sends with no reason recorded.
const HELD_Q = "Which of our five values speaks to you most?";
await mkdir(join(SYNC, "apply-runs"), { recursive: true });
await writeFile(
  join(SYNC, "apply-runs", `autopilot-${new Date(now.getTime() - 2 * HOUR).toISOString().slice(0, 10)}-01-00.json`),
  JSON.stringify({
    started_at: ago(2),
    outcomes: [
      { job_id: "held-1", company: "Valueco", title: "Graduate Data Analyst", outcome: "skipped_honesty", refused_at: ago(2), refusals: [{ code: "unresolved_field", question: HELD_Q, detail: "no rule", answer_key: null, blocked_by: "no_matching_answer" }] },
      { job_id: "held-2", company: "Declareco", title: "Graduate Data Analyst", outcome: "skipped_honesty", refused_at: ago(2), refusals: [{ code: "unresolved_field", question: "Do you have any criminal convictions?", detail: "only you", answer_key: null, blocked_by: "operator_only" }] },
    ],
  }),
);
await writeFile(join(ROOT, "config", "auto-apply-policy.json"), JSON.stringify({ version: 1, profiles: { tester: { enabled: false, onlyFamilies: ["data"] } } }));

// An application sent long ago with no reply: an overdue follow-up.
const dirs = profileDirs("tester");
if (dirs === null) throw new Error("fixture profile did not resolve");
await setStatus(dirs, "follow-1", "Applied", ago(24 * 30));

function user(username: string, profiles: string[], notify: Record<string, unknown> | undefined): StoredUser {
  return { id: `u-${username}`, username, display_name: username === "danny" ? "Danny" : username, profiles, notify } as unknown as StoredUser;
}

const DASH = "https://seeker.example.test/";
const today = sydneyDateKey(now);
const users = [
  user("danny", ["tester"], { signals: true, email: "danny@example.test", last_notified: ago(24 * 3) }),
  user("off", ["tester"], { signals: false, email: "off@example.test" }),
  user("noaddress", ["tester"], { signals: true, email: null }),
  user("quietone", ["quiet"], { signals: true, email: "quiet@example.test" }),
  user("done", ["tester"], { signals: true, email: "done@example.test", last_evening: today }),
  user("unreadone", ["unread"], { signals: true, email: "unread@example.test" }),
  user("firstone", ["tester"], { signals: true, email: "first@example.test" }),
];

const plan = await planEveningDigests(users, DASH, now);
const byUser = new Map(plan.digests.map((d) => [d.username, d]));
const skipped = new Map(plan.skipped.map((s) => [s.username, s.reason]));

check("an account that did not opt in gets nothing", skipped.get("off") === "not_opted_in");
check("an account with no address gets nothing", skipped.get("noaddress") === "no_address");
check("an account already sent today's email is not sent a second", skipped.get("done") === "already_sent_today");

const danny = byUser.get("danny");
check("an opted-in account gets one evening email", danny !== undefined && danny.kind === "evening" && danny.to === "danny@example.test");
const body = danny?.body ?? "";
const todayPart = body.split(/\nTomorrow/)[0] ?? "";
const tomorrowPart = body.split(/\nTomorrow/)[1]?.split(/\nNew replies/)[0] ?? "";
const newPart = body.split(/\nNew replies/)[1] ?? "";

check("a reply that asks for something is under today", todayPart.includes("The Example Group") && todayPart.includes("Casual Pick Packer"));
check("with the employer's sentence word for word", todayPart.includes(`"${EXGROUP_QUOTE}"`));
check(
  "an interview the labeller could not check is named under today, as an email to open",
  /Emails to open in Gmail/.test(todayPart) && todayPart.includes("Job Application! - Example Sales Co") && todayPart.includes("read as an interview"),
  todayPart,
);
check("without the model's unchecked quote", !body.includes("One of our consultants will call"));
check("a diary date that passed without being marked is under today", todayPart.includes("Acme Insurance") && /2 days ago/.test(todayPart), todayPart);
check("a closing date today is under today", /Closing today[\s\S]*Acme Insurance/.test(todayPart), todayPart);
check("overdue follow-ups are one count, not a list", /1 role is past its follow-up date/.test(todayPart) && !todayPart.includes("Followup Co"), todayPart);
check("tomorrow's diary date is under tomorrow", tomorrowPart.includes("Northwind Controls") && /screening call/i.test(tomorrowPart), tomorrowPart);
check("and what to have ready", tomorrowPart.includes("talking points"));
check("a closing date tomorrow is under tomorrow", tomorrowPart.includes("Latecomer"), tomorrowPart);
check("a date next week is in neither", !body.includes("in 7 days") && !todayPart.includes("Latecomer"));
check("a reply since the last email is listed with its quote", newPart.includes("Northwind Controls") && newPart.includes(`"${NORTHWIND_QUOTE}"`), newPart);
check("a reply already under today is not repeated", !newPart.includes(EXGROUP_QUOTE));
check("a reply older than the last email is not listed", !body.includes("Unfortunately not this time."));
const signalsOnDisk = JSON.parse(await readFile(join(SYNC, "email-signals.json"), "utf8")) as { signals: { id: string; received_at: string }[] };
check(
  "the high-water mark moves to the newest reply",
  danny?.newest === signalsOnDisk.signals.find((s) => s.id === "s-northwind")?.received_at,
  danny?.newest,
);
check(
  "the questions holding applications back are under today, after the closing dates",
  /Closing today[\s\S]*Waiting for your answer/.test(todayPart) && todayPart.includes("No reason recorded for wanting data roles"),
  todayPart,
);
check("the rest are counts, not quotes", /1 question Seeker has no rule for yet/.test(todayPart) && /1 question only you can answer, on the form itself/.test(todayPart) && !todayPart.includes(HELD_Q), todayPart);
check("and a quiet profile's email has no such section", !(byUser.get("quietone")?.body ?? "").includes("Waiting for your answer"));
const links = body.match(/https?:\/\/\S+/g) ?? [];
check("the only link is the dashboard", links.length > 0 && links.every((l) => l === DASH), links.join(" "));
check("nothing in it changes a status", /Nothing here has changed any status/.test(body));
check("the subject counts what needs doing", /\bSeeker\b/.test(danny?.subject ?? "") && /today/.test(danny?.subject ?? ""), danny?.subject);

const quiet = byUser.get("quietone");
check("a day with nothing to do still sends an email", quiet !== undefined);
check("and says so", /Nothing needs you today/.test(quiet?.body ?? "") && /Nothing in the diary or closing tomorrow/.test(quiet?.body ?? ""), quiet?.body);
check("a quiet account's mark stays where it was", quiet?.newest === "");
const first = byUser.get("firstone");
check(
  "a first email reaches back one day, not through the whole mailbox",
  (first?.body ?? "").includes(NORTHWIND_QUOTE) && (first?.body ?? "").includes(SPACED_QUOTE) && !(first?.body ?? "").includes("Unfortunately not this time.") && /New replies in the last day/.test(first?.body ?? ""),
  first?.body,
);
check("a day with nothing tomorrow says so in the subject", /nothing tomorrow/.test(quiet?.subject ?? ""), quiet?.subject);
const unread = byUser.get("unreadone");
check("a mailbox never read says replies cannot be listed, not that nothing needs you", /never been read/.test(unread?.body ?? "") && !/^  Nothing needs you today\./m.test(unread?.body ?? ""), unread?.body);

// The settings page and the sender must agree about whether mail can leave.
const here = dirname(fileURLToPath(import.meta.url));
const routes = await readFile(join(here, "..", "src", "auth-routes.ts"), "utf8");
check(
  "the settings page asks the same transport question the sender does",
  !/transport_configured:\s*\(process\.env\.SEEKER_DIGEST_COMMAND/.test(routes) && /transport_configured:\s*mailConfigured\(\)/.test(routes),
);

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
