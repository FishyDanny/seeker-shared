// The desktop worker is never handed a role the authorise endpoint would refuse
// for its employer.
//
// Final review C-N1 (22 October 2026): the authorise door asks the employer
// rule (the ledger and the held list against the policy's cooldown) and takes
// each role's employer and role from its evaluation, falling back to its raw
// ad. The bundle took the evaluation's names alone and asked no employer rule,
// so a laptop read forms the door would refuse at the end of each one. The
// bundle now asks both as the door does, and counts what it leaves out. A
// ledger that will not read stops the bundle, as it refuses the door.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-bundle-employer-"));
process.env.SEEKER_ROOT = ROOT;
const SYNC = join(ROOT, "sync", "tester");
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(SYNC, "jobs"), { recursive: true });
await mkdir(join(SYNC, "raw"), { recursive: true });

const { profileDirs } = await import("../src/profiles.js");
const { buildWorkerBundle } = await import("../src/worker-bundle.js");
const { writeApplyBundle } = await import("../../desktop/src/core/bundle.js");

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

async function role(id: string, n: number, company: string, title = "Data Analyst", evaluationNamesIt = true): Promise<void> {
  await writeFile(join(SYNC, "raw", `${id}.json`), JSON.stringify({ id, url: `https://www.seek.com.au/job/${String(94_100_000 + n)}`, job_title: title, company }));
  await writeFile(
    join(SYNC, "jobs", `${id}.json`),
    JSON.stringify(evaluationNamesIt ? { id, company, job_title: title, fitness_score: 82, scored_by: "skill" } : { id, fitness_score: 82, scored_by: "skill" }),
  );
}

const DAY = 86_400_000;
const recently = new Date(Date.now() - 3 * DAY).toISOString();

await role("sent-here", 1, "Ledger Co", "Payroll Officer");
await role("sent-other", 2, "Ledger Co", "Data Analyst");
await role("packed-other", 3, "Packed Co", "Data Analyst");
await role("unnamed", 4, "Ledger Co", "Support Analyst", false);
await role("nameless", 5, "Private Advertiser", "Data Analyst");
await role("free", 6, "Free Co", "Data Analyst");
await mkdir(join(SYNC, "applications", "packed-old"), { recursive: true });
await writeFile(
  join(SYNC, "applications", "packed-old", "pack.json"),
  JSON.stringify({ id: "packed-old", company: "Packed Co", role: "Payroll Officer", made_at: recently, made_by: "api-key:gpt-5.5", research_digest: null, apply_url: "", files: [] }),
);
await writeFile(
  join(SYNC, "submission-ledger.json"),
  JSON.stringify({
    version: 1,
    entries: [
      { id: "e1", company_key: "ledger co", title_key: "payroll officer", company: "Ledger Co", title: "Payroll Officer", board: "seek", job_id: "ledger-sent", submitted_at: recently, authorised_by: "policy" },
    ],
  }),
);

const dirs = profileDirs("tester");
if (!dirs) throw new Error("fixture slug did not resolve");

try {
  const on = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 14 });
  const ids = on.roles.map((r) => r.id).sort();
  check("a role at an employer the ledger records inside the cooldown is not handed over", !ids.includes("sent-here") && !ids.includes("sent-other"), ids.join(","));
  check("nor one at an employer with a pack made inside it", !ids.includes("packed-other"), ids.join(","));
  check("nor one whose evaluation names no employer and whose raw ad names a recent one", !ids.includes("unnamed"), ids.join(","));
  check("an advertiser that will not say who it is is never one employer", ids.includes("nameless"), ids.join(","));
  check("a role at an untouched employer is handed over", ids.includes("free"), ids.join(","));
  check("and the four left out are counted as the employer rule's", on.same_employer === 4, String(on.same_employer));

  // The desktop app counts what the server left to the person or to the rules, so
  // a pull of nothing is not read as nothing scoring high enough.
  const laptop = join(ROOT, "laptop", "sync", "tester");
  await mkdir(laptop, { recursive: true });
  const pulled = await writeApplyBundle(laptop, {
    fetchBundle: async () => ({ status: 200, body: JSON.stringify(on) }),
    fetchResume: async () => null,
  });
  check("the app counts the roles left out by the employer rule and by his status", pulled.ruledOut === on.same_employer + on.not_new_match && pulled.ruledOut === 4, JSON.stringify(pulled));

  const off = await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 0 });
  check("with the rule off, as the policy can set it, they are handed over", off.same_employer === 0 && off.roles.length === 6, `${String(off.same_employer)} / ${String(off.roles.length)}`);

  await writeFile(join(SYNC, "submission-ledger.json"), "{ not json");
  let refused = "";
  try {
    await buildWorkerBundle(dirs, 70, { freshOnly: false, employerCooldownDays: 14 });
  } catch (err: unknown) {
    refused = err instanceof Error ? err.message : String(err);
  }
  check("a ledger that will not read stops the bundle, never read as nothing sent", /ledger/i.test(refused), refused);
} finally {
  await rm(ROOT, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
