// The server refuses a policy authorisation for a role held for the person.
//
// The autopilot on the Pi reads the hold itself, again just before a form and
// after it. A laptop's autopilot holds only the bundle it pulled at the start
// of a run, which a pack made since does not reach, and both post here before
// sending anything. So the authorise endpoint is where the hold is enforced for
// every machine: refused for a role with a pack, a pack being made, a pack that
// will not read, or another listing of a role with a pack or being made. A
// person's own authorisation is untouched. A closed ad ends no hold (final
// review C3).

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-authorise-held-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "apply-plans"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await writeFile(
  join(ROOT, "config", "auto-apply-policy.json"),
  JSON.stringify({
    version: 1,
    profiles: {
      tester: { enabled: true, consent: { granted_at: "2026-10-19T00:00:00.000Z", version: "2026-10-18.1", wording_sha: "abc" }, boards: ["seek"] },
      listless: { enabled: true, consent: { granted_at: "2026-10-19T00:00:00.000Z", version: "2026-10-18.1", wording_sha: "abc" }, boards: ["seek"] },
    },
  }),
  "utf8",
);

const { profileDirs } = await import("../src/profiles.js");
const { authorise, hashPlan, AuthorisationRefused } = await import("../src/apply.js");
const { acquireModelRunLock, modelRunHolder } = await import("../src/model-run-lock.js");
type ApplyPlan = import("../src/apply-types.js").ApplyPlan;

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

async function evaluation(id: string, company: string, title = "Graduate Data Analyst"): Promise<void> {
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify({ id, company, job_title: title, fitness_score: 80, scored_by: "api-key:gpt-4.1", status: "New Match" }));
}
// Two days ago at midday UTC, so the pack is always inside the 14-day cooldown
// (it was a fixed 20 October, which aged out on 3 November) and its UTC date is
// the date the refusal names.
const PACK_MADE_AT = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 2 * 86_400_000 + 12 * 3_600_000).toISOString();
const PACK_DAY = PACK_MADE_AT.slice(0, 10);

async function pack(id: string, company: string): Promise<void> {
  await mkdir(join(SYNC, "applications", id), { recursive: true });
  await writeFile(
    join(SYNC, "applications", id, "pack.json"),
    JSON.stringify({ id, company, role: "Graduate Data Analyst", made_at: PACK_MADE_AT, made_by: "api-key:gpt-5.5", research_digest: null, apply_url: "", files: [] }),
  );
}

function plan(id: string): ApplyPlan {
  return {
    job_id: id,
    slug: "tester",
    form_url: "https://www.seek.com.au/job/98000001",
    source: "seek-dom",
    fields: [{ question: "Resumé", field_id: "resume", input_type: "attachment", required: true, answer_key: null }],
    unresolved: [],
    generated_at: "2026-10-21T00:00:00.000Z",
  };
}

async function attempt(id: string, by: "policy" | "operator", on = dirs): Promise<string> {
  const p = plan(id);
  try {
    await authorise(on as NonNullable<typeof dirs>, id, p, {
      resolutions: [],
      plan_hash: hashPlan(p.fields, p.form_url),
      authorised_by: by,
      ...(by === "policy" ? { policy_hash: "policy-hash" } : {}),
    });
    return "";
  } catch (err: unknown) {
    return err instanceof AuthorisationRefused ? err.message : `threw ${String(err)}`;
  }
}

await evaluation("rp", "RecordPoint");
await evaluation("rp-repost", "RecordPoint Pty Ltd");
await evaluation("rp-other", "RecordPoint", "Payroll Officer");
await evaluation("free", "Free Co");
await evaluation("making", "Making Co");
await evaluation("bad", "Broken Co");
await evaluation("moved", "Moved Co");
await evaluation("closed", "Closed Co");
await evaluation("applied", "Private Advertiser");
await evaluation("torn", "Torn Co");
await pack("rp", "RecordPoint");
await pack("moved", "Moved Co");
await pack("closed", "Closed Co");
await pack("applied", "Private Advertiser");
await mkdir(join(SYNC, "applications", "bad"), { recursive: true });
await writeFile(join(SYNC, "applications", "bad", "pack.json"), "{ not json");
await writeFile(
  join(SYNC, "status-overrides.json"),
  JSON.stringify({ moved: { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" }, applied: { status: "Applied", updated_at: "2026-10-21T00:00:00.000Z" } }),
);
await writeFile(
  join(SYNC, "liveness.json"),
  JSON.stringify({ verdicts: [{ id: "closed", live: false, reason: "no apply control on the ad", url: "https://www.seek.com.au/job/98000009" }] }),
);
const lock = await acquireModelRunLock(SYNC, "make-application (test)");
await mkdir(join(SYNC, "applications", "making"), { recursive: true });
await writeFile(
  join(SYNC, "applications", "making", "pending.json"),
  JSON.stringify({ id: "making", company: "Making Co", role: "Graduate Data Analyst", made_at: new Date().toISOString(), run_since: (await modelRunHolder(SYNC))?.since ?? "" }),
);

try {
  console.log("a policy may not authorise a role held for the person");
  const own = await attempt("rp", "policy");
  check("a role with a pack: refused, naming the hold", /held for the person to send himself/.test(own) && /I sent it/.test(own), own);
  const copy = await attempt("rp-repost", "policy");
  check("another listing of that role: refused, naming the pack's listing", /listed as rp/.test(copy), copy);
  const making = await attempt("making", "policy");
  check("a role whose pack is being made: refused", /being made/.test(making), making);
  const bad = await attempt("bad", "policy");
  check("a role whose pack will not read: refused, saying so", /could not be read/.test(bad), bad);

  console.log("\nand everything else is as it was");
  check("a role with nothing held: authorised", (await attempt("free", "policy")) === "");
  check("a person's own authorisation of a held role: untouched", (await attempt("rp", "operator")) === "");

  console.log("\nthe employer rule, with what is held counted, is asked here too (final review C1)");
  // A laptop's autopilot reads its own disk, where no pack or mark lands, and
  // the Pi's run asks it before a pause of up to 25 minutes: this door is
  // where a pack or a mark made since reaches every send.
  const sibling = await attempt("rp-other", "policy");
  check(
    "another role at an employer with a pack inside the cooldown: refused, naming the pack",
    new RegExp(`an application to RecordPoint was made for you on ${PACK_DAY}`).test(sibling) && /one application to an employer every 14 days/.test(sibling),
    sibling,
  );
  check("and a person's authorisation of it is untouched", (await attempt("rp-other", "operator")) === "");
  await evaluation("making-other", "Making Co", "Payroll Officer");
  const makingOther = await attempt("making-other", "policy");
  check("another role at an employer one is being made for: refused", /is being made for you now/.test(makingOther), makingOther);
  await evaluation("ledger-other", "Ledger Co", "Payroll Officer");
  await writeFile(
    join(SYNC, "submission-ledger.json"),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "e1",
          company_key: "ledger co",
          title_key: "graduate data analyst",
          company: "Ledger Co",
          title: "Graduate Data Analyst",
          board: "seek",
          job_id: "ledger-sent",
          submitted_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          authorised_by: "policy",
        },
      ],
    }),
  );
  const ledgerOther = await attempt("ledger-other", "policy");
  check("another role at an employer the ledger records inside the cooldown: refused", /already applied to Ledger Co/.test(ledgerOther), ledgerOther);
  await evaluation("pa-other", "Private Advertiser", "Payroll Officer");
  check("an advertiser that will not say who it is is never one employer: authorised", (await attempt("pa-other", "policy")) === "");

  console.log("\na role he moved past New Match is his decision (final review C4)");
  const archived = await attempt("moved", "policy");
  check("a role he archived: refused, naming what he recorded", /Archived/.test(archived) && /New Match/.test(archived), archived);
  check("and a person's authorisation of it is untouched", (await attempt("moved", "operator")) === "");
  await evaluation("grouped", "Grouped Co");
  await writeFile(join(SYNC, "queue.json"), JSON.stringify({ pass: [], reject: [], duplicates: [{ primary: "grouped", copies: ["grouped-jora"] }] }));
  await writeFile(
    join(SYNC, "status-overrides.json"),
    JSON.stringify({
      moved: { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" },
      applied: { status: "Applied", updated_at: "2026-10-21T00:00:00.000Z" },
      "grouped-jora": { status: "Rejected", updated_at: "2026-10-21T00:00:00.000Z" },
    }),
  );
  const grouped = await attempt("grouped", "policy");
  check("a role whose other listing he moved: refused", /grouped-jora/.test(grouped) && /Rejected/.test(grouped), grouped);

  // Final review (wave D, C-N): queue.json groups are per run, so a repost found
  // later is in no group with the role he archived. The hand-over list drops it
  // by employer and role; so does this door.
  await evaluation("old-ad", "Reposted Co");
  await evaluation("new-ad", "Reposted Co");
  await evaluation("other-role", "Reposted Co", "Payroll Officer");
  await writeFile(
    join(SYNC, "status-overrides.json"),
    JSON.stringify({ "old-ad": { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" } }),
  );
  const repost = await attempt("new-ad", "policy");
  check("a repost of a role he archived, in no duplicate group with it: refused, naming the listing", /old-ad/.test(repost) && /Archived/.test(repost), repost);
  check("and a person's authorisation of it is untouched", (await attempt("new-ad", "operator")) === "");
  check("another role at the same employer is not the role he moved", !/old-ad/.test(await attempt("other-role", "policy")));
  await writeFile(
    join(SYNC, "status-overrides.json"),
    JSON.stringify({
      moved: { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" },
      applied: { status: "Applied", updated_at: "2026-10-21T00:00:00.000Z" },
      "grouped-jora": { status: "Rejected", updated_at: "2026-10-21T00:00:00.000Z" },
    }),
  );

  console.log("\nthe hold ends by his act, never by the ad closing");
  // Final review C3: a "closed" verdict can be a slow render on the sweep.
  const closed = await attempt("closed", "policy");
  check("a role whose ad is marked closed: still held, refused", /held for the person to send himself/.test(closed), closed);
  const applied = await attempt("applied", "policy");
  check("a role he marked Applied from the dropdown, at a nameless employer: refused", /Applied/.test(applied) && /New Match/.test(applied), applied);

  console.log("\na mark names its role, and holds every listing of it (final review D4)");
  await evaluation("making-copy", "Making Co");
  const makingCopy = await attempt("making-copy", "policy");
  check("another listing of a role being made: refused", /held for the person to send himself/.test(makingCopy), makingCopy);

  console.log("\na mark that will not read holds its own role, and nothing else");
  await mkdir(join(SYNC, "applications", "torn"), { recursive: true });
  await writeFile(join(SYNC, "applications", "torn", "pending.json"), "{ not json");
  const torn = await attempt("torn", "policy");
  check("its role: refused, saying the record could not be read", /being made for torn could not be read/.test(torn), torn);
  check("every other role: authorised as before", (await attempt("free", "policy")) === "");
  check("and a person's authorisation of its role is untouched", (await attempt("torn", "operator")) === "");

  console.log("\na role whose evaluation names no employer is matched by its raw ad (final review C9)");
  await mkdir(join(SYNC, "raw"), { recursive: true });
  await writeFile(join(SYNC, "jobs", "rp-unnamed.json"), JSON.stringify({ id: "rp-unnamed", fitness_score: 80, scored_by: "api-key:gpt-4.1", status: "New Match" }));
  await writeFile(join(SYNC, "raw", "rp-unnamed.json"), JSON.stringify({ id: "rp-unnamed", company: "RecordPoint", job_title: "Graduate Data Analyst", url: "https://www.seek.com.au/job/98000077" }));
  const unnamed = await attempt("rp-unnamed", "policy");
  check("held by the pack for the same role, as the run holds it", /listed as rp/.test(unnamed), unnamed);

  console.log("\na ledger that cannot be read refuses, and says why");
  await writeFile(join(SYNC, "submission-ledger.json"), "{ not json");
  const tornLedger = await attempt("free", "policy");
  check("a policy is refused, never reading it as nothing sent", /ledger/.test(tornLedger) && /could not|not valid|not in the expected/.test(tornLedger), tornLedger);
  check("and a person's authorisation is untouched", (await attempt("free", "operator")) === "");
  await writeFile(join(SYNC, "submission-ledger.json"), JSON.stringify({ version: 1, entries: [] }));

  console.log("\na status file that cannot be read refuses, and says why");
  await writeFile(join(SYNC, "status-overrides.json"), "{ not json");
  const tornStatus = await attempt("free", "policy");
  check("a policy is refused, never reading it as nothing recorded", /status-overrides\.json/.test(tornStatus), tornStatus);
  check("and a person's authorisation is untouched", (await attempt("free", "operator")) === "");
  await writeFile(join(SYNC, "status-overrides.json"), "{}");

  console.log("\na list of applications that cannot be read refuses, and says why");
  const LISTLESS = join(ROOT, "sync", "listless");
  await mkdir(join(ROOT, "profiles", "listless"), { recursive: true });
  await mkdir(join(LISTLESS, "apply-plans"), { recursive: true });
  // A file where the directory should be: nothing in it can be named.
  await writeFile(join(LISTLESS, "applications"), "not a directory");
  const listlessDirs = profileDirs("listless");
  const unlisted = await attempt("free", "policy", listlessDirs);
  check("a policy is refused, never reading as nothing held", /could not be read/.test(unlisted) && /cannot be shown not to be one/.test(unlisted), unlisted);
  check("and a person's authorisation is untouched", (await attempt("free", "operator", listlessDirs)) === "");
} finally {
  await lock.release();
  await rm(ROOT, { recursive: true, force: true });
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
