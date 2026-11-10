// "I sent it" writes the submission ledger, and that is what stops a second
// application.
//
// The autopilot's duplicate guard reads the ledger by employer and role and
// reads no status. A role sent by hand from the employer's own board, with only
// a status change to show for it, could therefore be sent again through a SEEK
// Quick Apply copy. This checks the whole chain the way the autopilot would see
// it: the entry the server writes is one `checkDuplicate` refuses.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-sent-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });

function evaluation(id: string, over: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    job_title: "Backend Engineer",
    company: "Acme Pty Ltd",
    url: `https://jobs.ashbyhq.com/acme/00000000-0000-0000-0000-000000000000`,
    date_found: "2026-09-30",
    fitness_score: 80,
    gap_analysis: "",
    talking_points: [],
    resume_path: `${id}.pdf`,
    status: "New Match",
    source_of_truth_blocks: [],
    scored_by: "api-key:gpt-4.1",
    scraped_at: "2026-09-30T00:00:00.000Z",
    ...over,
  };
}
await writeFile(join(SYNC, "jobs", "ashby.json"), JSON.stringify(evaluation("ashby", {})));
await writeFile(join(SYNC, "jobs", "broken.json"), JSON.stringify(evaluation("broken", { company: "Other Co", job_title: "Data Analyst" })));

const { profileDirs } = await import("../src/profiles.js");
const { markSentByHand, NotOnHandoverList, listHandovers, handSentEntry } = await import("../src/handovers.js");
const { LedgerUnavailable } = await import("../src/ledger-routes.js");
const { checkDuplicate, entryId } = await import("../../pipeline/src/apply/ledger.js");
type PipelineLedger = Parameters<typeof checkDuplicate>[0];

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
const now = new Date("2026-10-01T10:00:00.000Z");

const job = await markSentByHand(dirs, "ashby", now);
check("the role is marked Applied", job.status === "Applied");

const ledger = JSON.parse(await readFile(join(SYNC, "submission-ledger.json"), "utf8")) as PipelineLedger;
const entry = ledger.entries[0];
check("one ledger entry is written", ledger.entries.length === 1);
check("it says a person sent it", entry?.authorised_by === "operator");
check("it records the board from the form's address", entry?.board === "ashby", entry?.board);

const { id: _id, ...rest } = entry as PipelineLedger["entries"][number];
check("its id is the ledger's own entryId", entry?.id === entryId(rest), `${entry?.id} vs ${entryId(rest)}`);

const seekCopy = checkDuplicate(
  ledger,
  { company: "Acme", title: "Backend Engineer - Sydney", board: "seek", board_job_id: "99999999" },
  60,
  now,
);
check("the autopilot's own check refuses a SEEK copy of the same role", seekCopy.duplicate === true, JSON.stringify(seekCopy));

check("the role has left the list", !(await listHandovers(dirs)).items.some((i) => i.id === "ashby"));

let refusedTwice = false;
try {
  await markSentByHand(dirs, "ashby", now);
} catch (err) {
  refusedTwice = err instanceof NotOnHandoverList;
}
check("a role no longer on the list cannot be marked again", refusedTwice);

const same = handSentEntry({ id: "x", company: "Acme Pty Ltd", job_title: "Backend Engineer", url: "" }, "https://jobs.ashbyhq.com/acme/1", now);
check("pressing it twice on one day would add the same id, so one entry", same.id === entry?.id);

// A ledger that cannot be read: nothing is written and the status stays.
await writeFile(join(SYNC, "submission-ledger.json"), "{ not json");
let unavailable = false;
try {
  await markSentByHand(dirs, "broken", now);
} catch (err) {
  unavailable = err instanceof LedgerUnavailable;
}
check("an unreadable ledger refuses the write", unavailable);
const after = (await listHandovers(dirs).catch(() => null))?.items ?? null;
const overrides = JSON.parse(await readFile(join(SYNC, "status-overrides.json"), "utf8").catch(() => "{}")) as Record<string, { status?: string }>;
check("and the status is not changed", overrides.broken?.status === undefined, JSON.stringify(overrides.broken));
check("the corrupt ledger was not replaced", (await readFile(join(SYNC, "submission-ledger.json"), "utf8")) === "{ not json");
void after;

// Another writer holds the ledger lock for the whole wait. This threw
// LockHeldError, which the route did not recognise and answered 500
// "failed_to_record". It is lockBusy's 503 now, and nothing changes.
await writeFile(join(SYNC, "submission-ledger.json"), JSON.stringify({ version: 1, entries: [] }));
await writeFile(
  join(SYNC, ".ledger.lock"),
  JSON.stringify({ holder: "autopilot pid 7", host: "pi", pid: 7, startedAt: now.toISOString() }),
);
const { LockHeldError } = await import("../src/file-lock.js");
const { lockBusy } = await import("../src/busy.js");
let held: unknown = null;
try {
  await markSentByHand(dirs, "broken", now);
} catch (err) {
  held = err;
}
check("a held ledger lock refuses the write with LockHeldError", held instanceof LockHeldError, String(held));
check("which the route answers 503 ledger_busy, not 500", lockBusy(held)?.status === 503 && lockBusy(held)?.body.error === "ledger_busy");
const unchanged = JSON.parse(await readFile(join(SYNC, "status-overrides.json"), "utf8").catch(() => "{}")) as Record<string, { status?: string }>;
check("and the status is not changed", unchanged.broken?.status === undefined, JSON.stringify(unchanged.broken));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
