// The hand-send queue (W13): which hand-overs it keeps, in what order, and the
// skip file behind "Not sending".
//
// Every exclusion is paired with a role that passes, so a queue that dropped
// everything could not pass: the vacuous pass docs/checks.md names. The routes
// sit in index.ts, which starts a server on import, so their wiring is read as
// text here and the ownership 404 is asserted live in reads.smoke.mjs.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-hand-send-queue-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
for (const d of ["jobs", "raw", "resumes", "research-notes", "cover-letters"]) await mkdir(join(SYNC, d), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const queue = await import("../src/hand-send-queue.js");
const { DOCUMENT_STANDARD } = await import("../src/fresh-documents.js");
const { queuedRoles, QUEUE_MAX } = await import("../../pipeline/src/hand-send-queue.js");
const { MAX_NAMED } = await import("../../pipeline/src/recheck-closed.js");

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
async function throws(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
    return null;
  } catch (err: unknown) {
    return err;
  }
}

const NOW = new Date("2026-11-09T09:00:00.000Z");
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

interface RoleSpec {
  id: string;
  title: string;
  company?: string;
  url?: string;
  scraped?: string;
  score?: number;
  restricted?: boolean;
  deadline?: string;
}

async function role(spec: RoleSpec): Promise<void> {
  const company = spec.company ?? `${spec.id} Pty Ltd`;
  const url = spec.url ?? `https://boards.greenhouse.io/${spec.id}/jobs/1`;
  const scraped = spec.scraped ?? daysAgo(1);
  await writeFile(
    join(SYNC, "jobs", `${spec.id}.json`),
    JSON.stringify({
      id: spec.id,
      job_title: spec.title,
      company,
      url,
      date_found: scraped.slice(0, 10),
      fitness_score: spec.score ?? 80,
      gap_analysis: "",
      talking_points: [],
      resume_path: `${spec.id}.pdf`,
      status: "New Match",
      source_of_truth_blocks: ["block:work-a"],
      scored_by: "api-key:gpt-4.1",
      scraped_at: scraped,
      ...(spec.restricted === true ? { restricted: { rule: "student-only:currently-enrolled", evidence: "Be currently enrolled." } } : {}),
    }),
  );
  await writeFile(
    join(SYNC, "raw", `${spec.id}.json`),
    JSON.stringify({
      id: spec.id,
      url,
      job_title: spec.title,
      company,
      body: "An ad.",
      scraped_at: scraped,
      ...(spec.deadline !== undefined ? { closes_at: spec.deadline } : {}),
    }),
  );
}

// What passes: in field, early career, found this week, open.
await role({ id: "soft", title: "Graduate Software Engineer", scraped: daysAgo(1) });
await role({ id: "data", title: "Graduate Data Analyst", scraped: daysAgo(2) });
await role({ id: "act", title: "Graduate Actuarial Analyst", scraped: daysAgo(3) });
await role({ id: "fin", title: "Graduate Financial Analyst", scraped: daysAgo(4) });
await role({ id: "fresh", title: "Junior Software Developer", scraped: daysAgo(0.5) });
// A sixth that passes, the oldest: over the limit of five.
await role({ id: "sixth", title: "Graduate Data Scientist", scraped: daysAgo(6) });

// What each filter stops.
await role({ id: "client", title: "Graduate Customer Service Officer", scraped: daysAgo(1) });
await role({ id: "mid", title: "Data Analyst", scraped: daysAgo(1) });
await role({ id: "old", title: "Graduate Software Engineer II", scraped: daysAgo(9) });
await role({ id: "reserved", title: "Graduate Software Tester", restricted: true });
await role({ id: "closed", title: "Graduate Data Engineer" });
await role({ id: "passed", title: "Graduate Quant Analyst", deadline: "2026-11-01" });
await role({ id: "qa", title: "Graduate Software Engineer (Quick Apply)", url: "https://www.seek.com.au/job/95000001" });
await writeFile(join(SYNC, "applyability.json"), JSON.stringify({ verdicts: [{ id: "qa", quick_apply: true }] }));
await writeFile(
  join(SYNC, "scored-liveness.json"),
  JSON.stringify({ updated_at: NOW.toISOString(), verdicts: { closed: { live: false, reason: "page says closed", checked_at: NOW.toISOString(), url: "", http_status: 200 } } }),
);

// "soft" has documents written from its current research, so it reads fresh.
{
  const notes = {
    id: "soft",
    company: "soft Pty Ltd",
    job_title: "Graduate Software Engineer",
    standard: DOCUMENT_STANDARD,
    researchable: true,
    summary: "s",
    angle: "a",
    angle_fact_ids: [],
    facts: [],
    lead_with: [],
    gaps: [],
    interview_prep: [],
    written_at: NOW.toISOString(),
    written_by: "test",
  };
  const canonical = {
    company: notes.company,
    job_title: notes.job_title,
    standard: notes.standard,
    researchable: notes.researchable,
    summary: notes.summary,
    angle: notes.angle,
    angle_fact_ids: [],
    facts: [],
    lead_with: [],
    gaps: [],
    interview_prep: [],
  };
  const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
  await writeFile(join(SYNC, "research-notes", "soft.json"), JSON.stringify(notes));
  const job = JSON.parse(await readFile(join(SYNC, "jobs", "soft.json"), "utf8")) as Record<string, unknown>;
  await writeFile(join(SYNC, "jobs", "soft.json"), JSON.stringify({ ...job, research_digest: digest, documents_standard: DOCUMENT_STANDARD }));
  await writeFile(join(SYNC, "resumes", "soft.txt"), "A resume.\n");
  await writeFile(join(SYNC, "cover-letters", "soft.json"), JSON.stringify({ research_digest: digest, standard: DOCUMENT_STANDARD, paragraphs: ["One."] }));
}

const dirs = profileDirs("tester");
if (dirs === null) throw new Error("fixture slug did not resolve");

try {
  console.log("what the queue keeps");
  const view = await queue.buildHandSendQueue(dirs, NOW);
  const ids = view.items.map((i) => i.id);
  check("five at most, freshest first", JSON.stringify(ids) === JSON.stringify(["fresh", "soft", "data", "act", "fin"]), JSON.stringify(ids));
  check("the sixth waits, and is counted", !ids.includes("sixth") && view.left_out.over_limit === 1, JSON.stringify(view.left_out));
  check("a client-family role is not in his first four fields", !ids.includes("client") && view.left_out.not_in_field >= 1, JSON.stringify(view.left_out));
  check("a role that is not early career is left out", !ids.includes("mid") && view.left_out.not_early_career >= 1);
  check("a role first seen more than seven days ago is left out", !ids.includes("old") && view.left_out.older_than_window === 1);
  check("a role whose closing date has passed is left out", !ids.includes("passed") && view.left_out.closing_passed === 1);
  check(
    "a reserved role never reaches the queue: the hand-over list already counts it",
    !ids.includes("reserved") && view.handovers_left_out.not_open_to_you === 1,
    JSON.stringify(view.handovers_left_out),
  );
  check(
    "a role the recheck found closed never reaches the queue",
    !ids.includes("closed") && view.handovers_left_out.closed === 1,
    JSON.stringify(view.handovers_left_out),
  );
  check(
    "a SEEK Quick Apply role is the autopilot's and never queued",
    !ids.includes("qa") && view.handovers_left_out.seek_quick_apply === 1,
    JSON.stringify(view.handovers_left_out),
  );
  const soft = view.items.find((i) => i.id === "soft");
  const data = view.items.find((i) => i.id === "data");
  check("documents written from current research read as ready", soft?.documents_fresh === true && soft.documents_why === null, JSON.stringify(soft));
  check("documents not yet written say why", data?.documents_fresh === false && data.documents_why === "no research notes", JSON.stringify(data));
  check("no pack yet", data?.pack_ready === false);
  check("each says why it is queued", data?.why.startsWith("Data, early career; first seen ") === true, data?.why);
  check("the first-seen time is the raw ad's", data?.first_seen === daysAgo(2), data?.first_seen);
  check(
    "the queue's limit is the step's and the recheck's: change all three, or none",
    queue.QUEUE_LIMIT === QUEUE_MAX && QUEUE_MAX === MAX_NAMED,
    `${String(queue.QUEUE_LIMIT)} ${String(QUEUE_MAX)} ${String(MAX_NAMED)}`,
  );
  const read = queuedRoles(JSON.parse(JSON.stringify(view)));
  check(
    "the pipeline step reads the server's answer as the same five roles",
    Array.isArray(read) && JSON.stringify(read.map((r) => [r.id, r.documents_fresh])) === JSON.stringify(view.items.map((i) => [i.id, i.documents_fresh])),
    JSON.stringify(read),
  );

  console.log("\n\"Not sending\"");
  // A second listing of "data": the same employer and role under another id.
  await role({ id: "data-copy", title: "Graduate Data Analyst", company: "data Pty Ltd", scraped: daysAgo(2.5) });
  const before = await queue.buildHandSendQueue(dirs, NOW);
  check("the copy is a separate hand-over before any skip", before.considered > view.considered);
  const after = await queue.skipQueuedRole(dirs, "data", NOW);
  const afterIds = after.items.map((i) => i.id);
  check("the skipped role leaves the queue", !afterIds.includes("data"), JSON.stringify(afterIds));
  check("and so does the same role under another id", !afterIds.includes("data-copy"), JSON.stringify(afterIds));
  check("both are counted as skipped", after.left_out.skipped === 2, JSON.stringify(after.left_out));
  check("the next role moves up into the five", afterIds.includes("sixth"), JSON.stringify(afterIds));
  const file = JSON.parse(await readFile(join(SYNC, "hand-send-skips.json"), "utf8")) as { skipped: Array<Record<string, unknown>> };
  check(
    "the skip file records the id and the employer-and-role key",
    file.skipped.length === 1 && file.skipped[0]?.id === "data" && file.skipped[0]?.company_key === "data" && file.skipped[0]?.title_key !== "" && file.skipped[0]?.skipped_at === NOW.toISOString(),
    JSON.stringify(file),
  );
  await queue.skipQueuedRole(dirs, "data-copy", NOW).catch(() => null);
  const again = JSON.parse(await readFile(join(SYNC, "hand-send-skips.json"), "utf8")) as { skipped: unknown[] };
  check("a role already skipped cannot be skipped twice into the file", again.skipped.length === 1, JSON.stringify(again));
  const notQueued = await throws(() => queue.skipQueuedRole(dirs, "client", NOW));
  check("a role the queue would not offer cannot be marked", notQueued instanceof queue.NotInHandSendQueue, String(notQueued));
  const unsafe = await throws(() => queue.skipQueuedRole(dirs, "../other/x", NOW));
  check("nor can an id that is not a job id", unsafe instanceof queue.NotInHandSendQueue, String(unsafe));

  console.log("\nan employer that will not say who it is");
  await role({ id: "pa1", title: "Graduate Data Engineer", company: "Private Advertiser", scraped: daysAgo(0.2) });
  await role({ id: "pa2", title: "Graduate Data Engineer", company: "Private Advertiser", scraped: daysAgo(0.3) });
  await queue.skipQueuedRole(dirs, "pa1", NOW);
  const nameless = await queue.buildHandSendQueue(dirs, NOW);
  check(
    "skipping one nameless advertiser's role leaves another of the same title",
    !nameless.items.some((i) => i.id === "pa1") && nameless.items.some((i) => i.id === "pa2"),
    JSON.stringify(nameless.items.map((i) => i.id)),
  );
  check("isSkipped matches by id even with no comparable key", queue.isSkipped({ id: "pa1", company: "Private Advertiser", title: "x" }, [{ id: "pa1", company_key: "", title_key: "", skipped_at: "" }]));

  console.log("\na skip file that will not read");
  await writeFile(join(SYNC, "hand-send-skips.json"), "{ broken");
  const unreadable = await throws(() => queue.buildHandSendQueue(dirs, NOW));
  check(
    "the queue refuses, naming the file, rather than reading as no skips",
    unreadable instanceof queue.HandSendSkipsUnreadable && String((unreadable as Error).message).includes("hand-send-skips.json"),
    String(unreadable),
  );
  const unwritable = await throws(() => queue.skipQueuedRole(dirs, "act", NOW));
  check("and so does a skip", unwritable instanceof queue.HandSendSkipsUnreadable, String(unwritable));
  check("which leaves the file as it was", (await readFile(join(SYNC, "hand-send-skips.json"), "utf8")) === "{ broken");
  await writeFile(join(SYNC, "hand-send-skips.json"), JSON.stringify({ skipped: [{ id: 3 }] }));
  check("an entry that is not a skip is refused too", (await throws(() => queue.readSkips(dirs))) instanceof queue.HandSendSkipsUnreadable);
  const line = await queue.handSendDigestLine(dirs, NOW);
  check("the evening line says the queue could not be read, never nothing", line?.includes("could not be read") === true, String(line));
  await rm(join(SYNC, "hand-send-skips.json"));
  check("an absent file is no skips", (await queue.readSkips(dirs)).length === 0);

  console.log("\nthe evening email's line");
  const ready = await queue.handSendDigestLine(dirs, NOW);
  check("it counts the roles with documents ready", ready === "  The hand-send queue on the To do page: 1 of 5 roles has its documents ready.", ready);

  console.log("\nthe routes, read as text");
  const here = dirname(fileURLToPath(import.meta.url));
  const index = readFileSync(join(here, "..", "src", "index.ts"), "utf8");
  const body = (route: string): string => {
    const start = index.indexOf(route);
    return start === -1 ? "" : index.slice(start, index.indexOf("\n});", start));
  };
  const get = body('app.get("/api/handovers/queue"');
  const post = body('app.post("/api/handovers/queue/:id/skip"');
  check("the queue is read through resolveDirs, so another account's profile is 404", get.includes("await resolveDirs(req, res)"), get.slice(0, 80));
  check("and so is the skip", post.includes("await resolveDirs(req, res)"));
  check("the skip's id is a route :id, which the job-id guard checks before the handler", post !== "" && index.includes('app.param("id"'));
  check("an unreadable skip file is an error naming it, never an empty queue", get.includes("hand_send_skips_unreadable"));
  check(
    "the queue route is registered before /api/handovers, so neither shadows the other",
    index.indexOf('app.get("/api/handovers/queue"') < index.indexOf('app.get("/api/handovers",'),
  );
} finally {
  await rm(ROOT, { recursive: true, force: true });
}

console.log(`\n${String(passed)} passed, ${String(failed)} failed`);
if (failed > 0) process.exit(1);
