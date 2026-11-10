// Special requests on the server: create, list, withdraw, and the guards.
//
// The request file is somebody's own record, so the things asserted are the
// ones that would lose or leak it: an id shaped like a path is refused before
// it touches the filesystem, a request with results cannot be withdrawn out
// from under them, a corrupt file is an error rather than an empty list that
// the next write would replace, status is worked out from the files rather
// than stored, and every route resolves its profile through `resolveDirs`,
// which is where ownership is enforced and nowhere else.

import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-requests-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "resumes"), { recursive: true });
await mkdir(join(SYNC, "cover-letters"), { recursive: true });
await mkdir(join(SYNC, "special-requests"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const {
  createRequest,
  listRequests,
  withdrawRequest,
  requestIdFor,
  REQUEST_ID_PATTERN,
  RequestAlreadyDone,
  RequestNotFound,
  BadRequestText,
} = await import("../src/special-requests.js");
const pipeline = await import("../../pipeline/src/special-requests.js");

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

async function throwsAs(fn: () => Promise<unknown>, kind: new (...args: never[]) => Error): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return err instanceof kind;
  }
}

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

check("the server's request-id pattern is the pipeline's", REQUEST_ID_PATTERN.source === pipeline.REQUEST_ID_PATTERN.source);

const day = new Date("2026-10-05T01:00:00.000Z");
check("an id is the date and the first words", requestIdFor("AI companies in Sydney, please!", day, new Set()) === "r-20261005-ai-companies-in-sydney-please");
check("a clash counts up", requestIdFor("Fintech", day, new Set(["r-20261005-fintech"])) === "r-20261005-fintech-2");
check("text with no letters still gets an id", requestIdFor("???", day, new Set()) === "r-20261005-request");

check("an empty request is refused", await throwsAs(() => createRequest(dirs, "   ", day), BadRequestText));
check("an overlong request is refused", await throwsAs(() => createRequest(dirs, "x".repeat(1001), day), BadRequestText));

const first = await createRequest(dirs, "AI companies' own career pages", day);
const second = await createRequest(dirs, "Fintech startups in Sydney", new Date("2026-10-05T02:00:00.000Z"));
const onDisk = JSON.parse(await readFile(join(SYNC, "special-requests.json"), "utf8")) as { requests: { id: string }[] };
check("both requests are written", onDisk.requests.length === 2);
check("the file holds only what was typed and when", Object.keys(onDisk.requests[0] ?? {}).sort().join(",") === "created_at,id,text,withdrawn_at");

let listed = await listRequests(dirs);
check("newest first", listed.requests[0]?.id === second.id);
check("both are pending", listed.pending === 2 && listed.requests.every((r) => r.status === "pending"));

// A result recorded through the pipeline's door, against a scored role and one
// whose evaluation is later removed.
await writeFile(
  join(SYNC, "jobs", "acme-engineer-0001.json"),
  JSON.stringify({
    id: "acme-engineer-0001",
    job_title: "Engineer",
    company: "Acme",
    url: "https://acme.example/jobs/1",
    date_found: "2026-10-04T00:00:00.000Z",
    scraped_at: "2026-10-04T00:00:00.000Z",
    fitness_score: 68,
    gap_analysis: "None.",
    talking_points: [],
    source_of_truth_blocks: [],
    scored_by: "skill",
    status: "New Match",
    resume_path: "Sam-Example-Engineer-Acme.pdf",
  }),
);
await writeFile(join(SYNC, "resumes", "Sam-Example-Engineer-Acme.pdf"), "%PDF-1.4");
await writeFile(join(SYNC, "cover-letters", "acme-engineer-0001.pdf"), "%PDF-1.4");
await writeFile(
  join(SYNC, "jobs", "acme-analyst-0002.json"),
  JSON.stringify({ id: "acme-analyst-0002", job_title: "Analyst", company: "Acme", url: "https://acme.example/jobs/2", fitness_score: 30, status: "New Match", resume_path: "missing.pdf" }),
);
// Through the store, as the dashboard's status dropdown does: the store holds
// the overrides in memory as the only writer, so a hand-written file would not
// be seen.
const { setStatus } = await import("../src/store.js");
await setStatus(dirs, "acme-engineer-0001", "Applied");
const recorded = await pipeline.recordResult(SYNC, first.id, {
  summary: "Read the boards.",
  job_ids: ["acme-engineer-0001", "acme-analyst-0002"],
  notes: { "acme-analyst-0002": "Internship for current students" },
  not_read: [{ source: "Google", url: "https://www.google.com/about/careers/", reason: "lists unrelated jobs" }],
  queued: 4,
});
check("the pipeline door records the result", recorded.result !== null, JSON.stringify(recorded.problems));
await rm(join(SYNC, "jobs", "acme-analyst-0002.json"));

listed = await listRequests(dirs);
const done = listed.requests.find((r) => r.id === first.id);
check("a request with a result is done", done?.status === "done");
check("only the other one is pending", listed.pending === 1);
const engineer = done?.result?.roles.find((r) => r.id === "acme-engineer-0001");
check("a role is joined from its evaluation", engineer?.company === "Acme" && engineer.fitness_score === 68);
check("the operator's status wins over the evaluation's", engineer?.status === "Applied", engineer?.status);
check("a resume is offered only when its PDF exists", engineer?.resume_path === "Sam-Example-Engineer-Acme.pdf");
check("a letter is flagged when its PDF exists", engineer?.letter === true);
const gone = done?.result?.roles.find((r) => r.id === "acme-analyst-0002");
check("a role whose evaluation has gone is kept and marked missing", gone?.missing === true && gone.note === "Internship for current students");
check("unreadable sources and the queued count come through", done?.result?.not_read.length === 1 && done.result.queued === 4);

check("a request with results cannot be withdrawn", await throwsAs(() => withdrawRequest(dirs, first.id), RequestAlreadyDone));
const withdrawn = await withdrawRequest(dirs, second.id, new Date("2026-10-05T04:00:00.000Z"));
check("a pending request can be withdrawn", withdrawn.withdrawn_at === "2026-10-05T04:00:00.000Z");
listed = await listRequests(dirs);
check("a withdrawn request says so and is not pending", listed.requests.find((r) => r.id === second.id)?.status === "withdrawn" && listed.pending === 0);

check("an unknown request id is not found", await throwsAs(() => withdrawRequest(dirs, "r-20261005-nobody"), RequestNotFound));
check("a path-shaped id is refused before it reaches the filesystem", await throwsAs(() => withdrawRequest(dirs, "../../victim/special-requests"), RequestNotFound));

await writeFile(join(SYNC, "special-requests.json"), "{ not json");
let corruptThrew = false;
try {
  await createRequest(dirs, "Anything", day);
} catch (err) {
  corruptThrew = !(err instanceof BadRequestText);
}
check("a corrupt request file is an error, not an empty list to write over", corruptThrew);
check("and it was left as it was", (await readFile(join(SYNC, "special-requests.json"), "utf8")) === "{ not json");

// Ownership is enforced in resolveDirs and nowhere else, so every route here
// must resolve its profile through it before touching a file.
const here = dirname(fileURLToPath(import.meta.url));
const index = await readFile(join(here, "..", "src", "index.ts"), "utf8");
const routes = [...index.matchAll(/app\.(get|post|delete)\("\/api\/special-requests[^"]*"[\s\S]*?\n\}\);/g)];
check("all four special-requests routes are present", routes.length === 4, String(routes.length));
check("every one resolves its profile through resolveDirs", routes.every((m) => m[0].includes("await resolveDirs(req, res)")));

await rm(ROOT, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
