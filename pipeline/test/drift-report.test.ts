// The two-host drift report: read-only, with its denominators printed.
//
// profiles/danny on the Pi was five weeks behind the workstation and nothing
// noticed, because deploy-pi.mjs excludes profiles/ and config/, profiles/ is
// gitignored, and sync-pi.mjs reconciles sync/ alone. This builds two scratch
// hosts, drifts one, and asserts every kind of difference is named, that an
// unreadable ledger is never read as empty, that zero files on a side is said
// rather than passed, and that the tool writes nothing anywhere.

import { mkdtemp, mkdir, readdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const HOST_A = await mkdtemp(join(tmpdir(), "seeker-drift-a-"));
const HOST_B = await mkdtemp(join(tmpdir(), "seeker-drift-b-"));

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

async function host(
  root: string,
  over: { userMd?: string; variant?: boolean; minScore?: number; ledger?: string | null; extraProfile?: boolean; policyExtra?: Record<string, unknown> },
): Promise<void> {
  await mkdir(join(root, "profiles", "danny", "resume-variants"), { recursive: true });
  await mkdir(join(root, "config"), { recursive: true });
  await mkdir(join(root, "sync", "danny"), { recursive: true });
  await writeFile(join(root, "profiles", "danny", "USER.md"), over.userMd ?? "# USER.md\n\n### block:work-harbourline-tax\n- Role: Developer\n");
  await writeFile(join(root, "profiles", "danny", "search.json"), "{}");
  if (over.variant !== false) await writeFile(join(root, "profiles", "danny", "resume-variants", "general.txt"), "variant");
  if (over.extraProfile) {
    await mkdir(join(root, "profiles", "friend"), { recursive: true });
    await writeFile(join(root, "profiles", "friend", "USER.md"), "# USER.md\n");
  }
  await writeFile(
    join(root, "config", "auto-apply-policy.json"),
    JSON.stringify({ version: 1, profiles: { danny: { enabled: true, dailyCap: 5, minScore: over.minScore ?? 70, ...over.policyExtra, _note: ["ignored"] } } }),
  );
  if (over.ledger !== null) {
    await writeFile(
      join(root, "sync", "danny", "submission-ledger.json"),
      over.ledger ?? JSON.stringify({ version: 1, entries: [{ id: "hachiko|software engineer|seek|2026-08-12", submitted_at: "2026-08-12T03:00:00Z" }, { id: "kablamo|software engineer|seek|2026-09-20", submitted_at: "2026-09-20T01:00:00Z" }] }),
    );
  }
}

const shell = process.platform === "win32";
function cli(root: string, hostName: string, args: string[]): { status: number | null; out: string } {
  const run = spawnSync("npx", ["tsx", "src/drift-report.ts", ...args], {
    env: { ...process.env, SEEKER_ROOT: root, SEEKER_HOST: hostName },
    encoding: "utf8",
    shell,
  });
  return { status: run.status, out: run.stdout + run.stderr };
}

async function tree(root: string): Promise<string> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else out.push(`${p}:${(await readFile(p, "utf8")).length}`);
    }
  }
  await walk(root);
  return out.sort().join("\n");
}

console.log("\ndrift report\n");

// Host B is the Pi: an older USER.md, no 20 August variant, a lower score
// floor, a second profile nobody deployed, and one ledger entry A lacks. It
// also carries the three fields that aim the autopilot at early-career roles
// and hold ads that set their own test, which the Pi had and this report did
// not compare until 4 October 2026.
await host(HOST_A, {});
await host(HOST_B, {
  userMd: "# USER.md\n\n### block:work-harbourline-tax\n- Role: Developer\n- Stack: Railway, AWS\n",
  variant: false,
  minScore: 65,
  policyExtra: { minScoreOtherLevels: 80, preferEarlyCareer: true, holdAdsWithInstructions: true, skipOtherDisciplines: true, employerCooldownDays: 7 },
  extraProfile: true,
  ledger: JSON.stringify({ version: 1, entries: [{ id: "hachiko|software engineer|seek|2026-08-12", submitted_at: "2026-08-12T03:00:00Z" }, { id: "star x|software engineer|seek|2026-08-12", submitted_at: "2026-08-12T04:00:00Z" }] }),
});

const manifestB = join(HOST_B, "pi.json");
{
  const before = await tree(HOST_B);
  const run = cli(HOST_B, "pi", ["--manifest", "--out", manifestB]);
  check("a manifest is written where asked", run.status === 0 && /written to/.test(run.out), run.out.slice(-300));
  const m = JSON.parse(await readFile(manifestB, "utf8")) as { host: string; profiles: Record<string, { files: Record<string, string>; policy: Record<string, unknown> | null; ledger: unknown }> };
  check("it names the host", m.host === "pi");
  check("it hashes every file under each profile", Object.keys(m.profiles.danny.files).sort().join(",") === "USER.md,search.json" && Object.keys(m.profiles.friend.files).join(",") === "USER.md", JSON.stringify(Object.keys(m.profiles.danny.files)));
  check("hashes are sha256", /^[0-9a-f]{64}$/.test(m.profiles.danny.files["USER.md"]));
  check("the policy's deciding fields are carried and _note is not", m.profiles.danny.policy?.minScore === 65 && !("_note" in (m.profiles.danny.policy ?? {})), JSON.stringify(m.profiles.danny.policy));
  check(
    "including the early-career bar, the preference, the instructions hold, the discipline skip and the employer cooldown",
    m.profiles.danny.policy?.minScoreOtherLevels === 80 &&
      m.profiles.danny.policy?.preferEarlyCareer === true &&
      m.profiles.danny.policy?.holdAdsWithInstructions === true &&
      m.profiles.danny.policy?.skipOtherDisciplines === true &&
      m.profiles.danny.policy?.employerCooldownDays === 7,
    JSON.stringify(m.profiles.danny.policy),
  );
  check("a profile with no policy entry says null", m.profiles.friend.policy === null);
  check("ledger ids are listed", JSON.stringify(m.profiles.danny.ledger) === JSON.stringify({ count: 2, ids: ["hachiko|software engineer|seek|2026-08-12", "star x|software engineer|seek|2026-08-12"] }), JSON.stringify(m.profiles.danny.ledger));
  check("a profile with no ledger says null", m.profiles.friend.ledger === null);
  const afterLines = (await tree(HOST_B)).split("\n").filter((l) => !l.startsWith(`${manifestB}:`));
  check("building a manifest wrote nothing else on the host", afterLines.join("\n") === before, afterLines.join("\n"));
}

// --- the comparison names every kind of drift and changes nothing --------------
{
  const beforeA = await tree(HOST_A);
  const beforeB = await tree(HOST_B);
  const run = cli(HOST_A, "workstation", ["--compare", manifestB]);
  check("drift exits 1", run.status === 1, `exit ${run.status}\n${run.out.slice(-600)}`);
  check("the denominators are printed for each profile", /examined danny: 3 file\(s\) on workstation, 2 on pi/.test(run.out), run.out);
  check("a changed USER.md is named", /danny: USER\.md differs/.test(run.out), run.out);
  check("a variant only on one side is named with the side", /danny: resume-variants\/general\.txt only on workstation/.test(run.out), run.out);
  check("a policy limit that differs is named with both values", /danny: policy minScore is 70 on workstation and 65 on pi/.test(run.out), run.out);
  for (const [key, value] of [["minScoreOtherLevels", "80"], ["preferEarlyCareer", "true"], ["holdAdsWithInstructions", "true"], ["skipOtherDisciplines", "true"], ["employerCooldownDays", "7"]]) {
    check(`a ${key} set on one host only is named`, new RegExp(`danny: policy ${key} is undefined on workstation and ${value} on pi`).test(run.out), run.out);
  }
  check("a profile only on one side is named", /friend: profile exists only on pi/.test(run.out), run.out);
  check("a ledger entry only here is named", /ledger entry only on workstation: kablamo\|software engineer\|seek\|2026-09-20/.test(run.out), run.out);
  check("a ledger entry only there is named", /ledger entry only on pi: star x\|software engineer\|seek\|2026-08-12/.test(run.out), run.out);
  check("and the ledger disagreement is said to be a duplicate risk, merged never copied", /duplicate check is blind[\s\S]*union, never by copy/.test(run.out), run.out);
  check("the report says it changed nothing and where the deliberate act lives", /changes nothing[\s\S]*deploy-pi\.mjs --push-profiles/.test(run.out), run.out);
  check("and it did change nothing on either host", (await tree(HOST_A)) === beforeA && (await tree(HOST_B)) === beforeB);
}

// --- agreement, an unreadable ledger, zero files, and a manifest that is not there --
{
  const mineA = join(HOST_A, "mine.json");
  cli(HOST_A, "workstation", ["--manifest", "--out", mineA]);
  const same = cli(HOST_A, "workstation", ["--compare", mineA]);
  check("a host compared with its own manifest reports no drift and exits 0", same.status === 0 && /no drift/.test(same.out), `exit ${same.status}\n${same.out.slice(-300)}`);
  check("still with the denominator printed", /examined danny: 3 file\(s\)/.test(same.out), same.out);

  await writeFile(join(HOST_B, "sync", "danny", "submission-ledger.json"), "{ not json");
  cli(HOST_B, "pi", ["--manifest", "--out", manifestB]);
  const unreadable = cli(HOST_A, "workstation", ["--compare", manifestB]);
  check("an unreadable ledger is reported as unreadable, never as empty", /ledger on pi is UNREADABLE/.test(unreadable.out) && !/ledger entry only on workstation/.test(unreadable.out), unreadable.out);

  const EMPTY = await mkdtemp(join(tmpdir(), "seeker-drift-empty-"));
  await mkdir(join(EMPTY, "profiles", "danny"), { recursive: true });
  await mkdir(join(EMPTY, "config"), { recursive: true });
  await mkdir(join(EMPTY, "sync"), { recursive: true });
  const emptyManifest = join(EMPTY, "m.json");
  const em = cli(EMPTY, "empty", ["--manifest", "--out", emptyManifest]);
  check("a manifest over a profile with no files is written, and zero is said", em.status === 0, em.out);
  const zero = cli(HOST_A, "workstation", ["--compare", emptyManifest]);
  check("zero files on one side is called out as a missing mount, not agreement", /0 on empty -- ZERO on one side/.test(zero.out), zero.out);

  const missing = cli(HOST_A, "workstation", ["--compare", join(HOST_B, "does-not-exist.json")]);
  check("a manifest that is not there is 'could not compare', exit 3, never 'no drift'", missing.status === 3 && /could not compare/.test(missing.out) && !/no drift/.test(missing.out), `exit ${missing.status}\n${missing.out.slice(-200)}`);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
