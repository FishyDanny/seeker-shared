// The desktop worker is never handed a role the person moved past New Match.
//
// Final review C4 (22 October 2026, reversing ruling 396): the autopilot
// considers only a role still at New Match, and reads the person's status to
// know. A laptop's autopilot reads its own disk, where `status-overrides.json`
// never lands, so every role there reads as New Match. The bundle is what the
// laptop sees, so the server leaves such a role out, and a role whose other
// listing in its duplicate group he moved, and counts them. A status file that
// will not read stops the bundle rather than reading as nothing recorded.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-bundle-status-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { buildWorkerBundle } = await import("../src/worker-bundle.js");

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

async function role(id: string, n: number): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url: `https://www.seek.com.au/job/${String(94_000_000 + n)}`, job_title: "Data Analyst", company: `Company ${id}` }));
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify({ id, company: `Company ${id}`, job_title: "Data Analyst", fitness_score: 82, scored_by: "skill" }));
}

/** A role whose evaluation and raw ad name `company` and `title`, whatever its id. */
async function named(id: string, n: number, company: string, title: string): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url: `https://www.seek.com.au/job/${String(94_000_000 + n)}`, job_title: title, company }));
  await writeFile(join(SYNC, "jobs", `${id}.json`), JSON.stringify({ id, company, job_title: title, fitness_score: 82, scored_by: "skill" }));
}

await role("archived", 1);
await role("grouped", 2);
await role("free", 3);
// A repost of an archived role under a new id, in no duplicate group with it
// (queue.json groups are per run), and a role whose evaluation names neither
// employer nor role, so only its raw ad does.
await named("repost-old", 4, "Reposted Co", "Data Analyst");
await named("repost-new", 5, "Reposted Co", "Data Analyst");
await named("other-role", 6, "Reposted Co", "Payroll Officer");
await writeFile(join(SYNC, "jobs", "unnamed-repost.json"), JSON.stringify({ id: "unnamed-repost", fitness_score: 82, scored_by: "skill" }));
await writeFile(
  join(SYNC, "raw", "unnamed-repost.json"),
  JSON.stringify({ id: "unnamed-repost", url: "https://www.seek.com.au/job/94000007", job_title: "Data Analyst", company: "Reposted Co" }),
);
await writeFile(join(SYNC, "queue.json"), JSON.stringify({ pass: [], reject: [], duplicates: [{ primary: "grouped", copies: ["grouped-jora"] }] }));
await writeFile(
  join(SYNC, "status-overrides.json"),
  JSON.stringify({
    archived: { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" },
    "grouped-jora": { status: "Applied", updated_at: "2026-10-21T00:00:00.000Z" },
    free: { status: "New Match", updated_at: "2026-10-21T00:00:00.000Z" },
    "repost-old": { status: "Archived", updated_at: "2026-10-21T00:00:00.000Z" },
  }),
);

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

try {
  const bundle = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
  const ids = bundle.roles.map((r) => r.id);
  check("a role he archived is not handed over", !ids.includes("archived"), ids.join(","));
  check("nor a role whose other listing he moved", !ids.includes("grouped"), ids.join(","));
  check("a role still at New Match is", ids.includes("free"), ids.join(","));
  check("a repost of an archived role, outside its duplicate group, is not", !ids.includes("repost-new"), ids.join(","));
  check("nor one whose evaluation names nothing and whose raw ad names the archived role", !ids.includes("unnamed-repost"), ids.join(","));
  check("another role at that employer is", ids.includes("other-role"), ids.join(","));
  check("and the five left out are counted", bundle.not_new_match === 5, String(bundle.not_new_match));

  await writeFile(join(SYNC, "status-overrides.json"), "{ not json");
  let refused = "";
  try {
    await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
  } catch (err: unknown) {
    refused = err instanceof Error ? err.message : String(err);
  }
  check("a status file that will not read stops the bundle", /status-overrides\.json/.test(refused), refused);
} finally {
  await rm(ROOT, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
