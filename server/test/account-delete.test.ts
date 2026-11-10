// A person may delete their own account and everything held about them.
//
// Removing an account by an administrator deliberately leaves the profile on
// disk, because losing a login is not the same as losing a career record.
// Deleting is the person's own act and means the opposite: the account, the
// profile directory (record and uploads), the sync directory (every document
// written from it) and the mailbox mapping go. A profile another account
// also owns is left, because it is theirs too. A line saying that a deletion
// happened -- not what -- is appended, so the operator can honour the same
// request against backups.

import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-delete-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
for (const slug of ["mine", "shared", "theirs"]) {
  await mkdir(join(ROOT, "profiles", slug, "uploads"), { recursive: true });
  await writeFile(join(ROOT, "profiles", slug, "USER.md"), "# USER.md\n");
  await mkdir(join(ROOT, "sync", slug, "jobs"), { recursive: true });
  await writeFile(join(ROOT, "sync", slug, "jobs", "a.json"), "{}");
}
await writeFile(join(ROOT, "config", "mailboxes.json"), JSON.stringify({ mine: "work", theirs: "other" }));

const { loadUsers, saveUsers, hashPassword } = await import("../src/auth.js");
const { deleteAccountAndData } = await import("../src/account-delete.js");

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
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const now = new Date().toISOString();
const file = await loadUsers();
const base = { admin: false, password: await hashPassword("x-long-password-x"), must_change_password: false, password_changed_at: now, tokens: [], created_at: now };
file.users.push({ id: "usr_me", username: "me", display_name: "Me", profiles: ["mine", "shared"], ...base });
file.users.push({ id: "usr_other", username: "other", display_name: "Other", profiles: ["shared", "theirs"], ...base });
await saveUsers(file);

const result = await deleteAccountAndData("usr_me");
check("the deletion reports what it removed", result.removed_profiles.includes("mine") && !result.removed_profiles.includes("shared"), JSON.stringify(result));

const after = await loadUsers();
check("the account is gone", !after.users.some((u) => u.id === "usr_me"));
check("the other account stays", after.users.some((u) => u.id === "usr_other"));
check("the profile only they owned is gone, uploads included", !(await exists(join(ROOT, "profiles", "mine"))));
check("and its sync directory", !(await exists(join(ROOT, "sync", "mine"))));
check("a profile another account also owns is kept", (await exists(join(ROOT, "profiles", "shared"))) && (await exists(join(ROOT, "sync", "shared"))));
check("the other account's own profile is untouched", await exists(join(ROOT, "profiles", "theirs")));
const mailboxes = JSON.parse(await readFile(join(ROOT, "config", "mailboxes.json"), "utf8")) as Record<string, string>;
check("their mailbox mapping is gone", !("mine" in mailboxes) && mailboxes.theirs === "other");
const log = await readFile(join(ROOT, "config", "deletions.log"), "utf8");
check("a line records that a deletion happened", /usr_me/.test(log) && /mine/.test(log));
check("without the display name or address", !/Me\b/.test(log.replace(/usr_me/g, "")));

check("deleting an unknown account is refused", (await deleteAccountAndData("usr_nobody").catch(() => null)) === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
