// An unreadable users.json is not an empty one.
//
// `loadUsers` returned `emptyUsers()` on ANY read failure, not only on a file
// that does not exist. A permissions fault, or a bind mount that did not
// attach, therefore read as "no accounts" -- which serves the first-run page
// and offers to create an admin on a server that already has accounts. The
// same file's parse failure already refused to start, for exactly this reason;
// the read failure did not.
//
// And `saveUsers` wrote in place. A torn write leaves invalid JSON, which by
// design stops the server from starting: every account locked out by one
// interrupted save. It writes atomically now.

import { mkdtemp, mkdir, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-users-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const { loadUsers, saveUsers } = await import("../src/auth.js");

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
  const none = await loadUsers();
  check("no file means no users", none.users.length === 0);
}
{
  await saveUsers({ version: 1, users: [] });
  const text = await readFile(USERS, "utf8");
  check("a save writes valid JSON", JSON.parse(text).version === 1);
  const names = await readdir(join(ROOT, "config"));
  check("and leaves no temp file behind", !names.some((n) => n.includes(".tmp")), names.join(", "));
}
{
  // The read failure that is not ENOENT: a directory where the file should be.
  const { rm } = await import("node:fs/promises");
  await rm(USERS, { force: true });
  await mkdir(USERS);
  let threw = false;
  try {
    await loadUsers();
  } catch {
    threw = true;
  }
  check("a file that exists but cannot be read refuses rather than reading as empty", threw);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
