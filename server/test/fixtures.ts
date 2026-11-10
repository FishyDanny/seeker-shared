// Fixtures for the smoke tests: two profiles owned by two different accounts.
//
//   SEEKER_ROOT=/tmp/seeker-test npx tsx test/fixtures.ts up
//   SEEKER_ROOT=/tmp/seeker-test npx tsx test/fixtures.ts down
//
// Two of each is the minimum arrangement that can demonstrate isolation at all.
// With one profile there is nothing to fail to see, and a test that cannot fail
// is a test that reports the boundary is holding whether or not it is.
//
// ## Two independent guards, and both are wanted
//
// **`SEEKER_ROOT` points the whole server at a scratch tree**, so a run touches
// no real profile, no real sync directory and no real account file. That is the
// mechanism; use it, and `scripts/run-smoke.sh` does.
//
// **`up` still refuses when `config/users.json` exists under whatever root it
// was given.** That file holds every account on the host, and a fixture that
// overwrote it would delete people's logins to prove that logins work. The
// refusal is not made redundant by the scratch root — it is what catches the run
// where somebody forgot to set one, which is the only way this can go wrong now.

import { mkdir, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { hashPassword, loadUsers, saveUsers } from "../src/auth.js";
import { ROOT } from "../src/profiles.js";

const PROFILES = ["smoke_one", "smoke_two"];

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function up(): Promise<void> {
  const usersPath = join(ROOT, "config", "users.json");
  if (await exists(usersPath)) {
    throw new Error(
      `${usersPath} already exists. Refusing to overwrite real accounts for a test. ` +
        "Set SEEKER_ROOT to a scratch directory (scripts/run-smoke.sh does), or move it aside.",
    );
  }

  // Create the tree this root needs. Harmless under a scratch root and a no-op
  // under a real one, where they already exist.
  await mkdir(join(ROOT, "config"), { recursive: true });
  await mkdir(join(ROOT, "profiles"), { recursive: true });
  await mkdir(join(ROOT, "sync"), { recursive: true });

  for (const slug of PROFILES) {
    const dir = join(ROOT, "profiles", slug);
    await mkdir(join(dir, "resume-variants"), { recursive: true });
    await writeFile(
      join(dir, "search.json"),
      JSON.stringify(
        {
          name: `Smoke ${slug}`,
          label: slug,
          prefilter: { discipline: "testing", titleAllowlist: "\\b(test)\\b" },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      join(dir, "USER.md"),
      [
        `# USER.md — Source of Truth (Smoke ${slug}, testing)`,
        "",
        "## Operator Profile",
        "",
        `- Name: Smoke ${slug}`,
        "",
      ].join("\n"),
      "utf8",
    );
    await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
    await mkdir(join(ROOT, "sync", slug, "raw"), { recursive: true });
  }

  const file = await loadUsers();
  const now = new Date().toISOString();
  file.users.push({
    id: "usr_smoke_a",
    username: "smoke_a",
    display_name: "Smoke A",
    profiles: ["smoke_one"],
    admin: false,
    password: await hashPassword("smoke-test-password-a"),
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  });
  file.users.push({
    id: "usr_smoke_b",
    username: "smoke_b",
    display_name: "Smoke B",
    profiles: ["smoke_two"],
    admin: false,
    password: await hashPassword("smoke-test-password-b"),
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  });
  // A third account, in the state every newly created one starts in: a password
  // an administrator chose, and a flag saying nothing else works until it is
  // replaced. It owns smoke_one too, so that once it clears the flag there is
  // something for it to successfully read.
  file.users.push({
    id: "usr_smoke_c",
    username: "smoke_c",
    display_name: "Smoke C",
    profiles: ["smoke_one"],
    admin: false,
    password: await hashPassword("temporary-password-set-by-admin"),
    must_change_password: true,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  });
  // An administrator who owns NO profile. Deliberately: it makes every
  // impersonation assertion mean something. If this account owned smoke_one,
  // "the admin can see smoke_one while viewing as smoke_a" would pass whether
  // impersonation worked or not — the vacuous pass that the empty-plan and
  // empty-archive traps in this repository were both instances of.
  file.users.push({
    id: "usr_smoke_admin",
    username: "smoke_admin",
    display_name: "Smoke Admin",
    profiles: [],
    admin: true,
    password: await hashPassword("smoke-test-password-admin"),
    must_change_password: false,
    password_changed_at: now,
    tokens: [],
    created_at: now,
  });
  await saveUsers(file);
  console.log("fixtures up: 2 profiles, 4 accounts");
}

async function down(): Promise<void> {
  for (const slug of PROFILES) {
    await rm(join(ROOT, "profiles", slug), { recursive: true, force: true });
    await rm(join(ROOT, "sync", slug), { recursive: true, force: true });
  }
  // Both are test artefacts. Removing them leaves the checkout in the state a
  // fresh deploy is in — bootstrap mode — rather than with a test account on it.
  await rm(join(ROOT, "config", "users.json"), { force: true });
  await rm(join(ROOT, "config", "session-secret"), { force: true });
  console.log("fixtures down");
}

const mode = process.argv[2];
if (mode === "up") await up();
else if (mode === "down") await down();
else {
  console.error("usage: fixtures.ts up|down");
  process.exit(1);
}
