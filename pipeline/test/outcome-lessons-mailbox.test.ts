// No mailbox, no lessons.
//
// On 2 October 2026 the workstation, which reads no mailbox, wrote an
// outcome-lessons.json telling the scorer to avoid graduate and junior roles:
// with no reply known, every application older than 21 days counted as
// unanswered, so every group came out "avoid". The replies read on the Pi say
// the opposite, and evaluations scored with that file were pushed there.
//
// Two halves, each tested with its presence case first, because every check
// below is an absence and docs/checks.md says an absence is satisfied by
// nothing at all:
//
//   - the reader (`loadOutcomeLessons`) ignores a file on disk for a profile
//     with no mailbox, and still returns it for one with a mailbox;
//   - the step (`npm run outcome-lessons`) writes nothing for such a profile,
//     says "skipped:" so the nightly records SKIPPED rather than OK, and still
//     writes lessons for a profile whose mailbox is named and scanned.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { lessonsUnavailable, loadOutcomeLessons, type OutcomeLessonsFile } from "../src/outcome-lessons.js";
import type { MailAccountResult } from "../src/mail-account.js";
import { recordStep } from "../src/run-steps.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra === "" ? "" : ` -- ${extra}`}`);
  }
}

const NAMED: MailAccountResult = { account: "work", via: "config-file" };
const NOBODY: MailAccountResult = {
  account: null,
  reason: 'no mailbox is configured for "x". Name it in config/mailboxes.json.',
};

/** The file the workstation actually wrote, cut down to the lesson that was wrong. */
const STALE: OutcomeLessonsFile = {
  slug: "x",
  generated_at: "2026-10-02T07:21:03.979Z",
  digest: "591710baca1a",
  applications: 59,
  decided: 55,
  progressed: 0,
  rejections_with_feedback: 0,
  screening: [],
  lessons: [
    {
      id: "level-early-career",
      direction: "avoid",
      gate: false,
      statement: "Graduate, junior, intern, trainee and entry-level roles: 0 of 13 got past a first screen (0 rejected, 13 no reply after 21 days).",
      evidence: { decided: 13, progressed: 0, rejected: 0, no_reply_21d: 13, pending: 2, examples: [] },
    },
  ],
};

console.log("\nNo mailbox, no lessons\n");

// --- the rule itself ----------------------------------------------------------
check("a profile with a mailbox may have lessons", lessonsUnavailable(NAMED) === null);
const why = lessonsUnavailable(NOBODY);
check("a profile with none may not", why !== null);
check("and the reason carries the mailbox resolver's own instruction", why !== null && why.includes("config/mailboxes.json"), String(why));

// --- the reader ---------------------------------------------------------------
{
  const syncRoot = await mkdtemp(join(tmpdir(), "seeker-lessons-read-"));
  await writeFile(join(syncRoot, "outcome-lessons.json"), JSON.stringify(STALE));

  // The denominator: the same file is read when a mailbox is named.
  const read = await loadOutcomeLessons(syncRoot, "x", NAMED);
  check("with a mailbox, the file on disk is read", read.file?.digest === "591710baca1a" && read.refused === null, JSON.stringify(read).slice(0, 200));

  const ignored = await loadOutcomeLessons(syncRoot, "x", NOBODY);
  check("with no mailbox, the same file is ignored", ignored.file === null, JSON.stringify(ignored).slice(0, 200));
  check("and the refusal is returned for the scorer to print", ignored.refused !== null && ignored.refused.includes("no reply is known"), String(ignored.refused));

  const empty = await mkdtemp(join(tmpdir(), "seeker-lessons-none-"));
  const none = await loadOutcomeLessons(empty, "x", NAMED);
  check("with a mailbox and no file, there are simply no lessons", none.file === null && none.refused === null, JSON.stringify(none));
}

// --- the step, as the nightly runs it ------------------------------------------
//
// A scratch SEEKER_ROOT, and every HIMALAYA_* variable removed from the child,
// so the only thing that can name a mailbox is the config/mailboxes.json written
// here. The slug is one no real .env names.
const SLUG = "lessonsprobe";

async function scratchRoot(opts: { mailbox: boolean; signals: boolean }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "seeker-lessons-cli-"));
  await mkdir(join(root, "profiles", SLUG), { recursive: true });
  await writeFile(
    join(root, "profiles", SLUG, "search.json"),
    JSON.stringify({ name: "Probe", label: SLUG, prefilter: { discipline: "testing", titleAllowlist: "developer" } }),
  );
  await writeFile(join(root, "profiles", SLUG, "USER.md"), "# USER.md\n");
  await mkdir(join(root, "sync", SLUG, "raw"), { recursive: true });
  await mkdir(join(root, "config"), { recursive: true });
  if (opts.mailbox) await writeFile(join(root, "config", "mailboxes.json"), JSON.stringify({ [SLUG]: "work" }));
  // Ten junior applications sent in August, none answered: enough for a group,
  // and exactly the shape that produced "avoid" on the workstation.
  const entries = Array.from({ length: 10 }, (_, i) => ({
    id: `employer ${i}|junior developer|seek|2026-08-0${(i % 9) + 1}`,
    company: `Employer ${i}`,
    title: "Junior Developer",
    company_key: `employer ${i}`,
    title_key: "junior developer",
    board: "seek",
    job_id: `employer-${i}-junior-developer`,
    submitted_at: `2026-08-0${(i % 9) + 1}T00:00:00.000Z`,
    authorised_by: "policy",
  }));
  await writeFile(join(root, "sync", SLUG, "submission-ledger.json"), JSON.stringify({ version: 1, entries }));
  if (opts.signals) {
    await writeFile(
      join(root, "sync", SLUG, "email-signals.json"),
      JSON.stringify({ slug: SLUG, scanned_at: "2026-10-03T00:00:00Z", since: "2026-08-01", examined: 10, classified: 0, signals: [], applications_seen: [] }),
    );
  }
  await writeFile(join(root, "sync", SLUG, "outcome-lessons.json"), JSON.stringify({ ...STALE, slug: SLUG }));
  return root;
}

function childEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, SEEKER_ROOT: root };
  for (const key of Object.keys(env)) if (key.startsWith("HIMALAYA_")) delete env[key];
  return env;
}

const shell = process.platform === "win32";
function runStep(root: string, extra: string[] = []): { status: number | null; out: string } {
  const run = spawnSync("npx", ["tsx", "src/outcome-lessons.ts", "--profile", SLUG, ...extra], {
    env: childEnv(root),
    encoding: "utf8",
    shell,
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

async function recordedState(root: string, out: string, status: number | null): Promise<string> {
  const log = join(root, "step.log");
  await writeFile(log, out);
  const record = await recordStep(join(root, "sync", SLUG), { name: "outcome-lessons", status: status ?? 1, started_at: "2026-10-04T00:00:00.000Z", log });
  return record.state;
}

{
  // The denominator for the step: a named, scanned mailbox still gets lessons.
  const root = await scratchRoot({ mailbox: true, signals: true });
  const run = runStep(root);
  const written = JSON.parse(await readFile(join(root, "sync", SLUG, "outcome-lessons.json"), "utf8")) as OutcomeLessonsFile;
  check("with a named, scanned mailbox the step writes a fresh file", run.status === 0 && written.digest !== "591710baca1a" && /wrote outcome-lessons\.json/.test(run.out), run.out.slice(-400));
  check("and the nightly records that as OK", (await recordedState(root, run.out, run.status)) === "ok");
}

{
  const root = await scratchRoot({ mailbox: false, signals: true });
  const before = await readFile(join(root, "sync", SLUG, "outcome-lessons.json"), "utf8");
  const run = runStep(root);
  const after = await readFile(join(root, "sync", SLUG, "outcome-lessons.json"), "utf8");
  check("with no mailbox the step exits 0", run.status === 0, run.out.slice(-400));
  check("and writes nothing", after === before && !/wrote outcome-lessons\.json/.test(run.out), run.out.slice(-400));
  check("and says it skipped, naming the missing mailbox", /\[outcome-lessons\] skipped: no mailbox is read/.test(run.out), run.out.slice(-400));
  check("and the nightly records it as SKIPPED, not OK", (await recordedState(root, run.out, run.status)) === "skipped");

  const prompt = runStep(root, ["--prompt"]);
  check("the skill's --prompt gets no lessons, and a line saying why", /^\(no lessons: no mailbox is read/m.test(prompt.out) && !/AVOID/.test(prompt.out), prompt.out.slice(-400));
}

{
  // A mailbox named but never scanned is the same absence.
  const root = await scratchRoot({ mailbox: true, signals: false });
  const before = await readFile(join(root, "sync", SLUG, "outcome-lessons.json"), "utf8");
  const run = runStep(root);
  const after = await readFile(join(root, "sync", SLUG, "outcome-lessons.json"), "utf8");
  check("with a mailbox that was never scanned the step writes nothing", run.status === 0 && after === before, run.out.slice(-400));
  check("and says it skipped", /\[outcome-lessons\] skipped: no email-signals\.json yet/.test(run.out), run.out.slice(-400));
}

console.log("");
console.log(`  ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
