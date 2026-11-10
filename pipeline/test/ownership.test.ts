// A profile is run at night, and applied for, only while an account owns it.
//
// Removing an account deliberately leaves profiles/<slug>/ on disk, and the
// nightly used to run every directory with a USER.md in it. So a removed
// person's record went on being scraped, scored and -- if their policy was on
// -- applied for, in their name, with nobody able to see or stop it. The person
// who agreed is no longer an account, which makes that a consent problem.
//
// `config/users.json` is the only record of who owns what. Absent means the
// server refuses everything (CLAUDE.md), so it means nobody can have consented
// and nothing is owned. The test asserts the absent case explicitly, because
// "no file" and "file lists nobody" both have to come out as nothing runs.

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-ownership-"));
await mkdir(join(ROOT, "config"), { recursive: true });

const { ownedSlugs, isOwned } = await import("../src/ownership.js");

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

const USERS = join(ROOT, "config", "users.json");

{
  const owned = await ownedSlugs(USERS);
  check("no users.json means nothing is owned", owned.size === 0);
  check("isOwned is false for everything without a users.json", !(await isOwned(USERS, "danny")));
}

await writeFile(
  USERS,
  JSON.stringify({
    version: 1,
    users: [
      { id: "usr_a", username: "danny", profiles: ["danny", "second"] },
      { id: "usr_b", username: "friend", profiles: ["friend"] },
      { id: "usr_c", username: "nobody", profiles: [] },
    ],
  }),
);

{
  const owned = await ownedSlugs(USERS);
  check("every profile listed against an account is owned", ["danny", "second", "friend"].every((s) => owned.has(s)));
  check("a directory nobody lists is not owned", !owned.has("removed-person"));
  check("isOwned answers for a listed slug", await isOwned(USERS, "second"));
  check("isOwned refuses an unlisted slug", !(await isOwned(USERS, "removed-person")));
}

await writeFile(USERS, "{ this is not json");
{
  let threw = false;
  try {
    await ownedSlugs(USERS);
  } catch {
    threw = true;
  }
  check("an unreadable users.json throws rather than reading as empty", threw);
}

// --------------------------------------------------------------------------
// The autopilot refuses a profile nobody owns, before it opens anything
// --------------------------------------------------------------------------
//
// Run as the CLI is run at night, against a scratch root holding a scaffolded
// profile whose slug no account lists. The refusal has to come before the
// pause switch, the answer bank and the browser, and it has to say why in
// words a person reading the night's log can act on.
{
  const { spawnSync } = await import("node:child_process");
  const shell = process.platform === "win32";
  const scaffold = spawnSync(
    "npx",
    ["tsx", "src/profile-new.ts", "--slug", "ghost", "--name", "Ghost Person", "--discipline", "testing"],
    { env: { ...process.env, SEEKER_ROOT: ROOT }, encoding: "utf8", shell },
  );
  check("fixture: a profile was scaffolded", scaffold.status === 0, scaffold.stderr.slice(-300));
  await writeFile(
    USERS,
    JSON.stringify({ version: 1, users: [{ id: "usr_a", username: "someone", profiles: ["other"] }] }),
  );
  const run = spawnSync("npx", ["tsx", "src/apply.ts", "--profile", "ghost", "--autopilot"], {
    env: { ...process.env, SEEKER_ROOT: ROOT },
    encoding: "utf8",
    shell,
  });
  const output = run.stderr + run.stdout;
  check("the autopilot exits 3 for a profile no account owns", run.status === 3, `status ${run.status}: ${output.slice(-400)}`);
  check("and says that no account owns it", /no account owns/i.test(output));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
