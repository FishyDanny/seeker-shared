// "Which roles are held for the person?" exists twice, and the two must agree.
//
// The pipeline's `heldForPerson` and `holdOn` (pipeline/src/apply/held.ts and
// apply/ledger.ts) decide which roles the autopilot never sends. The server's
// copies (server/src/held.ts) decide which roles the hand-over list offers
// whatever their board, which the desktop worker's bundle leaves out, and which
// a policy may not authorise. If the server read a role as not held that the
// pipeline holds, a laptop would be handed, and allowed to send, the role he is
// about to send himself; the other way, the list would offer "I sent it" for a
// role the autopilot may still send.
//
// Two tables. The first lays out one `applications/` directory per case and
// compares the two lists: the same entries, or both refuse. The second lays
// out one directory with packs, marks, the statuses the person recorded and an
// ad marked closed, and compares what each side says holds each listing.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-held-drift-"));
process.env.SEEKER_ROOT = ROOT;

const server = await import("../src/held.js");
const pipeline = await import("../../pipeline/src/apply/held.js");
const { companyKey, holdOn, movedByRole, movedListing, titleKey } = await import("../../pipeline/src/apply/ledger.js");
const { PACK_FILE_KINDS } = await import("../../pipeline/src/application-pack.js");
const { acquireModelRunLock, modelRunHolder } = await import("../../pipeline/src/apply/model-run-lock.js");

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

// A kind added to the pipeline and not to the server would make the server
// read every new pack as unreadable.
check("the two copies know the same kinds of pack file", JSON.stringify(server.PACK_FILE_KINDS) === JSON.stringify(PACK_FILE_KINDS), `${String(server.PACK_FILE_KINDS)} / ${String(PACK_FILE_KINDS)}`);

interface Pack {
  id: string;
  company: string;
  role: string;
  made_at: string;
  made_by: string;
  research_digest?: string | null;
  apply_url: string;
  files: Array<{ name: string; kind: string; bytes: number }>;
}

function packFor(id: string, over: Partial<Pack> = {}): Pack {
  return {
    id,
    company: `Company ${id}`,
    role: "Graduate Data Analyst",
    made_at: "2026-10-20T22:00:00.000Z",
    made_by: "api-key:gpt-5.5",
    research_digest: "abc123",
    apply_url: "https://www.seek.com.au/job/95000001",
    files: [{ name: "JD.txt", kind: "jd", bytes: 120 }],
    ...over,
  };
}

async function put(sync: string, id: string, file: string, body: string): Promise<void> {
  await mkdir(join(sync, "applications", id), { recursive: true });
  await writeFile(join(sync, "applications", id, file), body);
}
const putPack = (sync: string, id: string, pack: object): Promise<void> => put(sync, id, "pack.json", JSON.stringify(pack));
const putMark = (sync: string, id: string, runSince: string, over: object = {}): Promise<void> =>
  put(sync, id, "pending.json", JSON.stringify({ id, company: `Company ${id}`, made_at: "2026-10-21T01:00:00.000Z", run_since: runSince, ...over }));
async function putJob(sync: string, id: string, job: object): Promise<void> {
  await mkdir(join(sync, "jobs"), { recursive: true });
  await writeFile(join(sync, "jobs", `${id}.json`), JSON.stringify(job));
}

interface Case {
  name: string;
  /** Lays the case out in an empty sync directory; `since` is the live lock's, when `lock` is set. */
  build: (sync: string, since: string) => Promise<void>;
  lock?: boolean;
}

const CASES: Case[] = [
  { name: "no applications directory", build: async () => undefined },
  { name: "an empty applications directory", build: (sync) => mkdir(join(sync, "applications"), { recursive: true }).then(() => undefined) },
  { name: "one pack", build: (sync) => putPack(sync, "rp", packFor("rp")) },
  {
    name: "a pack listing one file of every kind the pipeline writes",
    build: (sync) => putPack(sync, "rp", packFor("rp", { files: PACK_FILE_KINDS.map((kind, i) => ({ name: `f${String(i)}.txt`, kind, bytes: i })) })),
  },
  {
    name: "several packs, in any order on disk",
    build: async (sync) => {
      await putPack(sync, "zeta", packFor("zeta"));
      await putPack(sync, "alpha", packFor("alpha", { research_digest: null, apply_url: "", files: [] }));
      await putPack(sync, "mid-1", packFor("mid-1"));
    },
  },
  { name: "a pack whose research digest is missing", build: (sync) => putPack(sync, "rp", { ...packFor("rp"), research_digest: undefined }) },
  { name: "a pack listing pending.json as one of its files", build: (sync) => putPack(sync, "rp", packFor("rp", { files: [{ name: "pending.json", kind: "jd", bytes: 1 }] })) },
  { name: "a pack listing a file outside its directory", build: (sync) => putPack(sync, "rp", packFor("rp", { files: [{ name: "../x.txt", kind: "jd", bytes: 1 }] })) },
  { name: "a pack with a file of an unknown kind", build: (sync) => putPack(sync, "rp", packFor("rp", { files: [{ name: "x.txt", kind: "video", bytes: 1 }] })) },
  { name: "a pack with a negative size", build: (sync) => putPack(sync, "rp", packFor("rp", { files: [{ name: "x.txt", kind: "jd", bytes: -1 }] })) },
  { name: "a pack whose made_at is not a date", build: (sync) => putPack(sync, "rp", packFor("rp", { made_at: "yesterday" })) },
  {
    name: "a pack filed under another role's id, its evaluation readable",
    build: async (sync) => {
      await putPack(sync, "rp", packFor("other"));
      await putJob(sync, "rp", { company: "RecordPoint", job_title: "Graduate Data Analyst" });
    },
  },
  { name: "a pack that is not JSON, with no evaluation", build: (sync) => put(sync, "rp", "pack.json", "{ not json") },
  {
    name: "a pack that is not JSON, its evaluation naming the employer and role",
    build: async (sync) => {
      await put(sync, "rp", "pack.json", "{ not json");
      await putJob(sync, "rp", { company: "Broken Co", job_title: "Graduate Data Analyst" });
    },
  },
  {
    name: "a pack that is not JSON, its evaluation unreadable",
    build: async (sync) => {
      await put(sync, "rp", "pack.json", "{ not json");
      await mkdir(join(sync, "jobs"), { recursive: true });
      await writeFile(join(sync, "jobs", "rp.json"), "{ not json");
    },
  },
  { name: "a pack record that is a directory", build: (sync) => mkdir(join(sync, "applications", "rp", "pack.json"), { recursive: true }).then(() => undefined) },
  { name: "a directory that is not a job id, holding a broken pack", build: (sync) => put(sync, "Not A Job", "pack.json", "{ not json") },
  { name: "a file beside the role directories", build: (sync) => mkdir(join(sync, "applications"), { recursive: true }).then(() => writeFile(join(sync, "applications", "stray.json"), "{}")) },
  { name: "a file where the applications directory should be", build: (sync) => writeFile(join(sync, "applications"), "not a directory") },
  { name: "a mark from a run that is gone", build: (sync) => putMark(sync, "mk", "2026-10-20T00:00:00.000Z") },
  { name: "a mark whose run holds the lock", lock: true, build: (sync, since) => putMark(sync, "mk", since) },
  { name: "a mark naming its role, whose run holds the lock", lock: true, build: (sync, since) => putMark(sync, "mk", since, { role: "Graduate Data Analyst" }) },
  { name: "a mark whose role is not text", lock: true, build: (sync, since) => putMark(sync, "mk", since, { role: 42 }) },
  { name: "a mark from another run while one holds the lock", lock: true, build: (sync) => putMark(sync, "mk", "2026-10-20T00:00:00.000Z") },
  {
    name: "a role made and being made again",
    lock: true,
    build: async (sync, since) => {
      await putPack(sync, "rp", packFor("rp"));
      await putMark(sync, "rp", since);
    },
  },
  {
    name: "a broken pack being made again",
    lock: true,
    build: async (sync, since) => {
      await put(sync, "rp", "pack.json", "{ not json");
      await putMark(sync, "rp", since);
    },
  },
  { name: "a mark that is not JSON, with no evaluation", build: (sync) => put(sync, "mk", "pending.json", "{ not json") },
  {
    name: "a mark that is not JSON, its evaluation naming the employer and role, no run holding the lock",
    build: async (sync) => {
      await put(sync, "mk", "pending.json", "{ not json");
      await putJob(sync, "mk", { company: "Torn Co", job_title: "Graduate Data Analyst" });
    },
  },
  {
    name: "a pack and a mark for one role, neither readable",
    build: async (sync) => {
      await put(sync, "mk", "pack.json", "{ not json");
      await put(sync, "mk", "pending.json", "{ not json");
    },
  },
  { name: "a mark record that is a directory", build: (sync) => mkdir(join(sync, "applications", "mk", "pending.json"), { recursive: true }).then(() => undefined) },
  { name: "a mark filed under another role's id", lock: true, build: (sync, since) => putMark(sync, "mk", since, { id: "other" }) },
  { name: "a mark with no run", lock: true, build: (sync) => putMark(sync, "mk", "", {}) },
  { name: "a mark whose made_at is not a date", lock: true, build: (sync, since) => putMark(sync, "mk", since, { made_at: "soon" }) },
];

type Read = { ok: true; list: string } | { ok: false; error: string };
async function read(fn: (syncRoot: string) => Promise<unknown>, sync: string): Promise<Read> {
  try {
    return { ok: true, list: JSON.stringify(await fn(sync)) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

console.log("the list of what is held");
const seen: Read[] = [];
let n = 0;
for (const c of CASES) {
  n += 1;
  const sync = join(ROOT, "sync", `case-${String(n)}`);
  await mkdir(sync, { recursive: true });
  const lock = c.lock === true ? await acquireModelRunLock(sync, "make-application (drift test)") : null;
  const since = lock === null ? "" : ((await modelRunHolder(sync))?.since ?? "");
  await c.build(sync, since);
  const fromPipeline = await read(pipeline.heldForPerson, sync);
  const fromServer = await read(server.heldForPersonOnServer, sync);
  if (lock !== null) await lock.release();
  seen.push(fromPipeline);
  const same =
    fromPipeline.ok && fromServer.ok
      ? fromPipeline.list === fromServer.list
      : !fromPipeline.ok && !fromServer.ok && /could not be read/.test(fromPipeline.error) && /could not be read/.test(fromServer.error);
  check(`${c.name}: both read it the same way`, same, `pipeline ${JSON.stringify(fromPipeline)} server ${JSON.stringify(fromServer)}`);
}

// The cases are only evidence if they reach every kind of answer.
check(
  "and the cases include packs read, packs and marks held unread, and a list that refuses",
  seen.filter((o) => o.ok && o.list.includes('"state":"pack"')).length >= 4 &&
    seen.filter((o) => o.ok && o.list.includes('"state":"unreadable"')).length >= 8 &&
    seen.filter((o) => o.ok && o.list.includes('"state":"unreadable-pending"')).length >= 6 &&
    seen.filter((o) => o.ok && o.list.includes('"state":"pending"')).length >= 2 &&
    seen.filter((o) => o.ok && /"state":"pending","role":"Graduate Data Analyst"/.test(o.list)).length >= 1 &&
    seen.filter((o) => !o.ok).length === 1,
  JSON.stringify(seen),
);

console.log("\nwhat holds each listing");
{
  const sync = join(ROOT, "sync", "judgement");
  await mkdir(sync, { recursive: true });
  const lock = await acquireModelRunLock(sync, "make-application (drift test)");
  const since = (await modelRunHolder(sync))?.since ?? "";
  await putPack(sync, "rp", packFor("rp", { company: "RecordPoint" }));
  await putPack(sync, "pa", packFor("pa", { company: "Private Advertiser" }));
  await putPack(sync, "mv", packFor("mv", { company: "Moved Co" }));
  await putPack(sync, "cl", packFor("cl", { company: "Closed Co" }));
  await putPack(sync, "untitled", packFor("untitled", { company: "Untitled Co", role: "" }));
  await putPack(sync, "ap", packFor("ap", { company: "Applied Co" }));
  await putPack(sync, "rj", packFor("rj", { company: "Rejected Co" }));
  await put(sync, "um", "pending.json", "{ not json");
  await putJob(sync, "um", { company: "Torn Co", job_title: "Graduate Data Analyst" });
  await put(sync, "bad", "pack.json", "{ not json");
  await putJob(sync, "bad", { company: "Broken Co", job_title: "Graduate Data Analyst" });
  await putMark(sync, "mk", since, { company: "Making Co", role: "Graduate Data Analyst" });
  await putMark(sync, "ghost", "2026-10-20T00:00:00.000Z", { company: "Ghost Co" });
  await writeFile(
    join(sync, "status-overrides.json"),
    JSON.stringify({
      mv: { status: "Archived" },
      "lst-moved": { status: "Applied" },
      "lst-new": { status: "New Match" },
      "lst-withdrawn": { status: "Withdrawn" },
      ap: { status: "Applied" },
      rj: { status: "Rejected" },
    }),
  );
  await writeFile(
    join(sync, "liveness.json"),
    JSON.stringify({
      verdicts: [
        { id: "cl", live: false, reason: "no apply control on the ad", url: "https://www.seek.com.au/job/95000009" },
        // A hand-off the autopilot recorded is open, by the shared rule.
        { id: "rp-copy", live: false, source: "autopilot", reason: "applications go through the employer's own site (\"Apply\")", url: "https://www.seek.com.au/job/95000008" },
      ],
    }),
  );
  const GDA = "Graduate Data Analyst";
  const listings = [
    { id: "rp", company: "RecordPoint", title: GDA },
    { id: "rp-copy", company: "RecordPoint Pty Ltd", title: `${GDA} - Sydney` },
    { id: "rp-other", company: "RecordPoint", title: "Payroll Officer" },
    { id: "pa", company: "Private Advertiser", title: GDA },
    { id: "pa-copy", company: "Private Advertiser", title: GDA },
    { id: "bad", company: "Broken Co", title: GDA },
    { id: "bad-copy", company: "Broken Co", title: GDA },
    { id: "mk", company: "Making Co", title: GDA },
    { id: "mk-copy", company: "Making Co", title: GDA },
    { id: "ghost", company: "Ghost Co", title: GDA },
    { id: "mv", company: "Moved Co", title: GDA },
    { id: "mv-copy", company: "Moved Co", title: GDA },
    { id: "lst-moved", company: "RecordPoint", title: GDA },
    { id: "lst-new", company: "RecordPoint", title: GDA },
    { id: "cl", company: "Closed Co", title: GDA },
    { id: "cl-copy", company: "Closed Co", title: GDA },
    { id: "untitled", company: "Untitled Co", title: GDA },
    { id: "untitled-copy", company: "Untitled Co", title: GDA },
    { id: "lst-withdrawn", company: "RecordPoint", title: GDA },
    { id: "ap", company: "Applied Co", title: GDA },
    { id: "ap-copy", company: "Applied Co", title: GDA },
    { id: "rj", company: "Rejected Co", title: GDA },
    { id: "rj-copy", company: "Rejected Co", title: GDA },
    { id: "um", company: "Torn Co", title: GDA },
    { id: "um-copy", company: "Torn Co", title: GDA },
    { id: "nothing", company: "Free Co", title: GDA },
    { id: "blank", company: "", title: "" },
  ];
  const fromPipeline = {
    held: await pipeline.heldForPerson(sync),
    statuses: await pipeline.recordedStatuses(sync),
  };
  const fromServer = await server.readHoldFiles(sync);
  await lock.release();
  check("both read the same statuses", JSON.stringify([...fromPipeline.statuses].sort()) === JSON.stringify([...fromServer.statuses].sort()));
  const held: string[] = [];
  for (const listing of listings) {
    const p = holdOn(listing, fromPipeline.held);
    const s = server.holdOnServer(listing, fromServer.held);
    check(`${listing.id}: both name the same hold`, JSON.stringify(p) === JSON.stringify(s), `pipeline ${JSON.stringify(p)} server ${JSON.stringify(s)}`);
    if (p !== null) held.push(`${listing.id}<${p.id}:${p.state ?? "pack"}`);
  }
  // What the table must show for it to be evidence: holds by id and by key,
  // a mark (readable or not) by key when it names its role, and nothing he
  // records or the ad does ending a hold (final review C3 and C4): his status
  // stops a role on its own, below.
  check(
    "and the table reaches every rule",
    held.join(" ") ===
      [
        "rp<rp:pack",
        "rp-copy<rp:pack",
        "pa<pa:pack",
        "pa-copy<pa:pack",
        "bad<bad:unreadable",
        "bad-copy<bad:unreadable",
        "mk<mk:pending",
        "mk-copy<mk:pending",
        "mv<mv:pack",
        "mv-copy<mv:pack",
        "lst-moved<rp:pack",
        "lst-new<rp:pack",
        "cl<cl:pack",
        "cl-copy<cl:pack",
        "untitled<untitled:pack",
        "lst-withdrawn<rp:pack",
        "ap<ap:pack",
        "ap-copy<ap:pack",
        "rj<rj:pack",
        "rj-copy<rj:pack",
        "um<um:unreadable-pending",
        "um-copy<um:unreadable-pending",
      ].join(" "),
    held.join(" "),
  );

  // His status, which stops a role whatever holds it: its own listing first,
  // then the others dedupe grouped with it.
  const groups: Array<{ name: string; ids: string[] }> = [
    { name: "a listing he archived", ids: ["mv"] },
    { name: "a listing he marked Applied", ids: ["lst-moved"] },
    { name: "a listing he left at New Match", ids: ["lst-new"] },
    { name: "a listing with nothing recorded", ids: ["nothing"] },
    { name: "a role whose other listing he withdrew", ids: ["nothing", "lst-withdrawn"] },
    { name: "a role whose own and other listing he moved", ids: ["ap", "rj"] },
    { name: "no listing at all", ids: [] },
  ];
  const moved: string[] = [];
  for (const group of groups) {
    const p = movedListing(group.ids, fromPipeline.statuses);
    const s = server.movedListingOnServer(group.ids, fromServer.statuses);
    check(`${group.name}: both read his status the same way`, JSON.stringify(p) === JSON.stringify(s), `pipeline ${JSON.stringify(p)} server ${JSON.stringify(s)}`);
    if (p !== null) moved.push(`${p.id}:${p.status}`);
  }
  check("and they reach every answer", moved.join(" ") === "mv:Archived lst-moved:Applied lst-withdrawn:Withdrawn ap:Applied", moved.join(" "));
}

console.log("\nthe other listings of each role, from the queue's duplicate groups");
{
  // The status check reads a role's other listings: the autopilot through
  // `loadDuplicateCopies`, the authorise endpoint through
  // `otherListingsOnServer`. A role the two grouped differently would be
  // stopped by its status on one side and not the other.
  const { loadDuplicateCopies } = await import("../../pipeline/src/apply/autopilot.js");
  const queues: Array<{ name: string; body: string | null }> = [
    {
      name: "two groups, one scored on its primary and one on a copy",
      body: JSON.stringify({ pass: [], duplicates: [{ primary: "jora-a", copies: ["seek-b"] }, { primary: "seek-c", copies: ["jora-d", "workforce-e"] }] }),
    },
    { name: "a group with a member that is not a string", body: JSON.stringify({ duplicates: [{ primary: "p", copies: ["c1", 7, null, "c2"] }] }) },
    { name: "a group with no copies list", body: JSON.stringify({ duplicates: [{ primary: "p" }, { primary: "q", copies: ["r"] }] }) },
    { name: "a queue dedupe has not annotated", body: JSON.stringify({ pass: ["a", "b"] }) },
    { name: "no queue at all", body: null },
    { name: "a queue that is not JSON", body: "{ not json" },
  ];
  const seenGroups: string[] = [];
  let i = 0;
  for (const q of queues) {
    i += 1;
    const file = join(ROOT, "sync", `queue-${String(i)}.json`);
    if (q.body !== null) await writeFile(file, q.body);
    const p = await loadDuplicateCopies(file);
    const s = await server.otherListingsOnServer(file);
    const show = (m: Map<string, string[]>): string => JSON.stringify([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
    check(`${q.name}: both read the same groups`, show(p) === show(s), `pipeline ${show(p)} server ${show(s)}`);
    seenGroups.push(show(p));
  }
  check(
    "and the cases reach groups read, keyed by every member, and none",
    seenGroups[0] === JSON.stringify([["jora-a", ["seek-b"]], ["jora-d", ["seek-c", "workforce-e"]], ["seek-b", ["jora-a"]], ["seek-c", ["jora-d", "workforce-e"]], ["workforce-e", ["seek-c", "jora-d"]]]) &&
      seenGroups.slice(3).every((g) => g === "[]"),
    seenGroups.join(" | "),
  );
}

console.log("\nthe roles he moved, by employer and role (final review C-N wave D)");
{
  // A repost of a role he moved, under an id dedupe grouped with nothing, is
  // stopped by the autopilot's `movedRoleKeys` and, on the server, by
  // `movedRolesOnServer` at the authorise door and in the worker's bundle.
  const sync = join(ROOT, "sync", "moved-roles");
  await mkdir(join(sync, "jobs"), { recursive: true });
  await mkdir(join(sync, "raw"), { recursive: true });
  const job = (id: string, body: object): Promise<void> => writeFile(join(sync, "jobs", `${id}.json`), JSON.stringify(body));
  const raw = (id: string, body: object): Promise<void> => writeFile(join(sync, "raw", `${id}.json`), JSON.stringify(body));
  await job("a-old", { company: "Acme Pty Ltd", job_title: "Data Analyst - Sydney" });
  await job("b-old", { company: "Beta Co", job_title: "Payroll Officer" });
  await job("b-old-2", { company: "Beta Co", job_title: "Payroll Officer" });
  await job("unnamed", {});
  await raw("unnamed", { company: "Gamma", job_title: "Support Analyst" });
  await job("half", { company: "Delta" });
  await raw("half", { company: "Delta", job_title: "Engineer" });
  await job("nameless-title", { company: "Epsilon", job_title: "" });
  await writeFile(join(sync, "jobs", "torn.json"), "{ not json");
  const statuses = new Map<string, string>([
    ["a-old", "Archived"],
    ["b-old", "Rejected"],
    ["b-old-2", "Applied"],
    ["unnamed", "Withdrawn"],
    ["half", "Archived"],
    ["nameless-title", "Archived"],
    ["torn", "Applied"],
    ["ghost", "Archived"],
    ["../escape", "Archived"],
  ]);
  const p = await pipeline.movedRoleKeys(sync, statuses);
  const sv = await server.movedRolesOnServer(sync, statuses);
  const show = (m: Map<string, { id: string; status: string }>): string => JSON.stringify([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
  check("both key the moved roles the same way", show(p) === show(sv), `pipeline ${show(p)} server ${show(sv)}`);
  check(
    "and the table reaches the evaluation's names, the raw ad's fallback, a repeated key and the roles that key to nothing",
    p.size === 4 &&
      p.get(`${companyKey("Acme")}|${titleKey("Data Analyst")}`)?.id === "a-old" &&
      p.get(`${companyKey("Beta Co")}|${titleKey("Payroll Officer")}`)?.id === "b-old" &&
      p.get(`${companyKey("Gamma")}|${titleKey("Support Analyst")}`)?.id === "unnamed" &&
      p.get(`${companyKey("Delta")}|${titleKey("Engineer")}`)?.id === "half",
    show(p),
  );
  const listings = [
    { company: "Acme", title: "Data Analyst" },
    { company: "ACME", title: "Data Analyst (Graduate)" },
    { company: "Beta Co", title: "Payroll Officer" },
    { company: "Beta Co", title: "Software Engineer" },
    { company: "Gamma", title: "Support Analyst" },
    { company: "Delta", title: "Engineer" },
    { company: "", title: "" },
    { company: "Acme", title: "" },
  ];
  for (const listing of listings) {
    const a = movedByRole(listing, p);
    const b = server.movedByRoleOnServer(listing, sv);
    check(`${listing.company || "(none)"} / ${listing.title || "(none)"}: both answer the same`, JSON.stringify(a) === JSON.stringify(b), `pipeline ${JSON.stringify(a)} server ${JSON.stringify(b)}`);
  }
}

console.log("\na status file that will not read");
{
  for (const [name, body] of [
    ["not JSON", "{ not json"],
    ["a list", "[]"],
    ["a string", "\"Archived\""],
  ] as const) {
    const sync = join(ROOT, "sync", `status-${name.replace(/\W+/g, "-")}`);
    await mkdir(sync, { recursive: true });
    await writeFile(join(sync, "status-overrides.json"), body);
    const p = await read(pipeline.recordedStatuses, sync);
    const s = await read(server.statusesOnServer, sync);
    check(
      `${name}: both refuse, never reading it as nothing recorded`,
      !p.ok && !s.ok && /status-overrides\.json/.test(p.error) && /status-overrides\.json/.test(s.error),
      `pipeline ${JSON.stringify(p)} server ${JSON.stringify(s)}`,
    );
  }
  const absent = join(ROOT, "sync", "status-absent");
  await mkdir(absent, { recursive: true });
  const p = await read(pipeline.recordedStatuses, absent);
  const s = await read(server.statusesOnServer, absent);
  check("an absent one is nothing recorded on both sides", p.ok && s.ok && p.list === "{}" && s.list === "{}", `pipeline ${JSON.stringify(p)} server ${JSON.stringify(s)}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
