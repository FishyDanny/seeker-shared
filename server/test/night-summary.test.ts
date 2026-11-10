// "Sent nothing because ..." with the reason named, never inferred from silence.
//
// The four ways a run sends nothing (CLAUDE.md) all end in the same place: a
// finished run, a ledger that did not move, and nothing on screen that says
// which. This module reads what the night actually wrote -- the run report,
// its step lines, the autopilot's own report, the saved session verdict -- and
// names the binding reason in one sentence. Each case below is a different
// night with a different sentence, and a night that sent has no sentence.

import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-night-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "apply-runs"), { recursive: true });
await writeFile(
  join(ROOT, "config", "auto-apply-policy.json"),
  JSON.stringify({ version: 1, profiles: { tester: { enabled: true, dailyCap: 5, minScore: 70 } } }),
);

const { profileDirs } = await import("../src/profiles.js");
const { summariseNight, renderNight } = await import("../src/night-summary.js");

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

function report(over: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    runs: {
      "pi/tester": {
        slug: "tester",
        host: "pi",
        started_at: "2026-09-24T10:00:00Z",
        finished_at: "2026-09-24T11:00:00Z",
        status: 0,
        counts: { scraped: 12, queued: 40, scored: 7, sent: null },
        steps: [],
        ...over,
      },
    },
  });
}

// --- no run at all --------------------------------------------------------
{
  const s = await summariseNight(dirs);
  check("with no run report there is no run", s.run === null);
  check("and the reason says nothing ran", /no run/i.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
}

// --- an aborted run ----------------------------------------------------------
{
  await writeFile(join(ROOT, "sync", "run-status.json"), report({ status: 2, aborted: "no SEEK session on this machine" }));
  const s = await summariseNight(dirs);
  check("an aborted run's reason is the abort", s.nothing_sent_because === "no SEEK session on this machine", s.nothing_sent_because ?? "null");
}

// --- a run whose autopilot found nothing eligible -----------------------------
{
  await writeFile(
    join(ROOT, "sync", "run-status.json"),
    report({
      steps: [
        { name: "scrape:jora", run_started_at: "2026-09-24T10:00:00Z", finished_at: "2026-09-24T10:05:00Z", status: 1, state: "fail", snapshot: { raw: 0, jobs: 0, letters: 0, resumes: 0, queued: null }, produced: { raw: 0, jobs: 0, letters: 0, resumes: 0 }, reason: "Host system is missing dependencies" },
        { name: "email-scan", run_started_at: "2026-09-24T10:00:00Z", finished_at: "2026-09-24T10:06:00Z", status: 0, state: "skipped", snapshot: { raw: 0, jobs: 0, letters: 0, resumes: 0, queued: null }, produced: { raw: 0, jobs: 0, letters: 0, resumes: 0 }, reason: "[email-scan] skipped: no mailbox is configured" },
      ],
      failed_step: "scrape:jora",
    }),
  );
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      finished_at: "2026-09-24T10:55:00Z",
      inert: false,
      dry_run: false,
      already_today: 0,
      cap: 5,
      submitted: 0,
      would_send: 0,
      considered: 0,
      dropped_before_considering: { below_score: 37, reserved: 0, wrong_scorer: 857, closed: 41, unreadable: 0 },
      outcomes: [],
      notes: [],
    }),
  );
  const s = await summariseNight(dirs);
  check("the failed step is listed with its reason", s.failed_steps.length === 1 && /missing dependencies/.test(s.failed_steps[0].reason ?? ""));
  check("the skipped step is listed too", s.skipped_steps.length === 1 && /no mailbox/.test(s.skipped_steps[0].reason ?? ""));
  check("sent is 0 from the autopilot's report", s.sent === 0);
  check(
    "the reason names the score floor and how many fell under it",
    /37/.test(s.nothing_sent_because ?? "") && /70/.test(s.nothing_sent_because ?? ""),
    s.nothing_sent_because ?? "null",
  );
}

// --- a run that waited on letters --------------------------------------------
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      finished_at: "2026-09-24T10:55:00Z",
      inert: false,
      dry_run: false,
      already_today: 0,
      cap: 5,
      submitted: 0,
      would_send: 0,
      considered: 3,
      dropped_before_considering: { below_score: 10, reserved: 0, wrong_scorer: 0, closed: 0, unreadable: 0 },
      outcomes: [
        { id: "a", outcome: "skipped_no_letter" },
        { id: "b", outcome: "skipped_no_letter" },
        { id: "c", outcome: "skipped_no_letter" },
      ],
      notes: [],
    }),
  );
  const s = await summariseNight(dirs);
  check("skipped_no_letter is counted", s.skipped_no_letter === 3, `${s.skipped_no_letter}`);
  check("and the reason says they are waiting for letters", /letter/i.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
}

// --- a run that waited on documents written from research --------------------
//
// 21 October 2026: the autopilot sends only documents written from the role's
// current research. On the day it switched, every candidate's documents were
// old-style, and "4 considered and none sent: 4 skipped needs documents" told
// nobody that the next prepare step resolves it.
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      considered: 5,
      submitted: 0,
      dropped_before_considering: { below_score: 0, reserved: 0, wrong_scorer: 0, closed: 0, unreadable: 0 },
      outcomes: [
        { job_id: "a", outcome: "skipped_needs_documents" },
        { job_id: "b", outcome: "skipped_needs_documents" },
        { job_id: "c", outcome: "skipped_needs_documents" },
        { job_id: "d", outcome: "skipped_same_employer" },
        { job_id: "e", outcome: "skipped_held_for_person" },
      ],
    }),
  );
  const s = await summariseNight(dirs);
  const why = s.nothing_sent_because ?? "null";
  check("a role held for him to send is named as that, not as a code", /1 left to you, because an application was made for you to send yourself/.test(why), why);
  check("the reason says roles wait for documents written from research", /3 roles[^;]*waiting for documents written from current research/.test(why), why);
  check("and that the prepare step writes them", /prepare/.test(why), why);
  check("a role held for its employer is named as that, not as a code", /1 held back because the employer had an application inside the cooldown/.test(why), why);
  check("the digest line carries it too", renderNight(s).some((l) => /waiting for documents written from current research/.test(l)), renderNight(s).join("\n"));
}

// --- no role eligible, for reasons only a policy field explains ----------------
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      considered: 0,
      submitted: 0,
      dropped_before_considering: { below_score: 3, other_level: 2, other_field: 4, pay_basis: 1, not_open: 2, no_form: 5, reserved: 0, wrong_scorer: 0, closed: 0, unreadable: 0 },
      outcomes: [],
    }),
  );
  const s = await summariseNight(dirs);
  const why = s.nothing_sent_because ?? "null";
  check("roles outside the chosen fields are named", /4 are outside the fields the policy sends/.test(why), why);
  check("hourly and casual roles are named", /1 pay by the hour or are casual/.test(why), why);
  check("student-only roles are named", /2 are for current students only/.test(why), why);
  check("roles with no SEEK form are named", /5 had no SEEK form when last read/.test(why), why);
  check("the score floor is the floor the autopilot applies", /3 scored under 70/.test(why), why);
}

// --- a night that sent ----------------------------------------------------------
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      finished_at: "2026-09-24T10:55:00Z",
      inert: false,
      dry_run: false,
      already_today: 0,
      cap: 5,
      submitted: 2,
      would_send: 0,
      considered: 4,
      dropped_before_considering: { below_score: 10, reserved: 0, wrong_scorer: 0, closed: 0, unreadable: 0 },
      outcomes: [{ id: "a", outcome: "submitted" }, { id: "b", outcome: "submitted" }],
      notes: [],
    }),
  );
  const s = await summariseNight(dirs);
  check("a night that sent has sent > 0", s.sent === 2);
  check("and no reason", s.nothing_sent_because === null, s.nothing_sent_because ?? "");
}

// --- blocked on questions only a person can answer -----------------------------
//
// 25 September 2026, the 19:10 cycle: four roles considered, four
// skipped_honesty, nothing sent. "4 skipped honesty" was true and named
// nothing anybody could act on, and it printed in the same shape as a night
// with no supply.
{
  await writeFile(
    join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"),
    JSON.stringify({
      slug: "tester",
      started_at: "2026-09-24T10:50:00Z",
      finished_at: "2026-09-24T10:55:00Z",
      inert: false,
      dry_run: false,
      already_today: 0,
      cap: 5,
      submitted: 0,
      would_send: 0,
      considered: 5,
      dropped_before_considering: { below_score: 10, reserved: 0, wrong_scorer: 0, closed: 0, unreadable: 0 },
      outcomes: [
        { job_id: "a", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "What are your pronouns?", detail: "only you can answer this one" }] },
        { job_id: "b", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "What are your pronouns?", detail: "only you can answer this one" }, { code: "unresolved_field", question: "Do you hold a current NV1 clearance?", detail: "no rule covers this question" }] },
        { job_id: "c", outcome: "skipped_honesty", refusals: [{ code: "empty_plan", detail: "the plan has no fields at all" }] },
        { job_id: "d", outcome: "skipped_duplicate", reason: "already applied" },
        { job_id: "e", outcome: "skipped_honesty", refusals: [{ code: "unresolved_field", question: "What are your pronouns?", detail: "only you can answer this one" }] },
      ],
      notes: [],
    }),
  );
  const s = await summariseNight(dirs);
  check("the reason says the roles are blocked on form questions", /blocked on form questions/.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
  check("and names the question", /pronouns/.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
  check("and the other outcomes ride along", /1 skipped duplicate/.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
  check("questions are grouped by wording, most roles first", s.blocked_on_questions.length === 2 && s.blocked_on_questions[0].question === "What are your pronouns?" && s.blocked_on_questions[0].roles === 3, JSON.stringify(s.blocked_on_questions));
  check("each carries a role to link to and the refusal's own words", s.blocked_on_questions[0].job_id === "a" && /only you/.test(s.blocked_on_questions[0].detail));
  check("a refusal with no question is not a blocked question", !s.blocked_on_questions.some((q) => q.question === ""));
}

// --- an apply step that crashed before writing its report -------------------------
{
  await writeFile(
    join(ROOT, "sync", "run-status.json"),
    report({
      status: 1,
      steps: [
        { name: "autopilot", run_started_at: "2026-09-24T10:00:00Z", finished_at: "2026-09-24T10:56:00Z", status: 1, state: "fail", snapshot: { raw: 0, jobs: 0, letters: 0, resumes: 0, queued: null }, produced: { raw: 0, jobs: 0, letters: 0, resumes: 0 }, reason: "TypeError: Cannot read properties of undefined" },
      ],
      failed_step: "autopilot",
    }),
  );
  // No autopilot report inside the run's window: the newest is from before it.
  await writeFile(join(SYNC, "apply-runs", "autopilot-2026-09-24-10-50.json"), JSON.stringify({ slug: "tester", started_at: "2026-09-23T10:50:00Z", submitted: 3, considered: 3, outcomes: [] }));
  const s = await summariseNight(dirs);
  check("sent is null, not the earlier run's number", s.sent === null, `${s.sent}`);
  check("the reason names the crash and its exit code", /apply step failed \(exit 1\)/.test(s.nothing_sent_because ?? "") && /TypeError/.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
}

// --- the apply cycle records itself beside the nightly ------------------------------
//
// The cycle at 19:10 found the session dead. It used to write nothing, and the
// morning's sentence stayed on the board. Now it files under its own key with
// a label, and the summary reads it as the latest while keeping the morning's
// counts as the full run.
{
  await writeFile(
    join(ROOT, "sync", "run-status.json"),
    JSON.stringify({
      version: 1,
      runs: {
        "pi/tester": {
          slug: "tester",
          host: "pi",
          started_at: "2026-09-24T10:00:00Z",
          finished_at: "2026-09-24T11:00:00Z",
          status: 0,
          counts: { scraped: 12, queued: 40, scored: 7, sent: 2 },
          steps: [],
        },
        "pi/tester/apply-cycle": {
          slug: "tester",
          host: "pi",
          label: "apply cycle",
          started_at: "2026-09-24T19:05:00Z",
          finished_at: "2026-09-24T19:12:00Z",
          status: 2,
          counts: { scraped: null, queued: null, scored: null, sent: null },
          aborted: "no live SEEK session: the emailed-code sign-in did not produce one, so the autopilot was skipped this cycle",
        },
      },
    }),
  );
  const s = await summariseNight(dirs);
  check("the latest run is the cycle, labelled", s.run?.label === "apply cycle" && s.run.finished_at === "2026-09-24T19:12:00Z", JSON.stringify(s.run));
  check("its reason is the cycle's own abort, not the morning's result", /no live SEEK session/.test(s.nothing_sent_because ?? ""), s.nothing_sent_because ?? "null");
  check("the morning's counts survive as the full run", s.full_run?.counts.scraped === 12 && s.full_run.label === undefined, JSON.stringify(s.full_run));
  check("the digest says which kind of run it was and keeps the full run's line", (() => { const t = renderNight(s).join("\n"); return /apply cycle finished/.test(t) && /Last full run/.test(t) && /12 ads found/.test(t); })(), renderNight(s).join("\n"));

  // A cycle whose autopilot exited 1 before writing anything.
  const cycleCrashed = JSON.parse(await readFile(join(ROOT, "sync", "run-status.json"), "utf8")) as { runs: Record<string, Record<string, unknown>> };
  delete cycleCrashed.runs["pi/tester/apply-cycle"].aborted;
  cycleCrashed.runs["pi/tester/apply-cycle"].status = 1;
  await writeFile(join(ROOT, "sync", "run-status.json"), JSON.stringify(cycleCrashed));
  const c = await summariseNight(dirs);
  check("a cycle that exited non-zero with no apply report says so", /apply cycle exited 1 without writing an apply report/.test(c.nothing_sent_because ?? ""), c.nothing_sent_because ?? "null");

  // And when a full run is the latest, full_run is null rather than a copy.
  const morningOnly = JSON.parse(await readFile(join(ROOT, "sync", "run-status.json"), "utf8")) as { runs: Record<string, unknown> };
  delete morningOnly.runs["pi/tester/apply-cycle"];
  await writeFile(join(ROOT, "sync", "run-status.json"), JSON.stringify(morningOnly));
  const m = await summariseNight(dirs);
  check("with only the nightly, full_run is null", m.full_run === null && m.run?.label === undefined);
}

// --- the saved session verdict ----------------------------------------------------
{
  await writeFile(join(SYNC, "session-state.json"), JSON.stringify({ checked_at: "2026-09-24T09:00:00Z", live: false, present: true, expires_at: "2026-09-23T15:43:54Z" }));
  const s = await summariseNight(dirs);
  check("the session verdict is read from the saved state", s.session.live === false && s.session.checked_at === "2026-09-24T09:00:00Z");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
