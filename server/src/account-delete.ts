// Delete an account and everything held about the person, at their own request.
//
// This reverses "removing an account never deletes a profile" for exactly one
// case: the person asking for their own record to go. An administrator's
// removal still leaves the directories, because losing a login is not the
// same as losing a career record. This is the other act, and it is theirs.
//
// What goes: the account entry; each profile only this account owns, both
// halves -- profiles/<slug>/ (the record, uploads) and sync/<slug>/ (every
// document written from it, the ledger, their own notes); the mailbox
// mapping. A profile another account also owns stays, because it is theirs
// too. A line saying that a deletion happened is appended to
// config/deletions.log with the account id and the slugs, never the name or
// address, so the operator can honour the same request against backups.
//
// Nothing here is called from a route without a typed confirmation, and the
// route refuses an impersonated session by the usual method rule.

import { appendFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { loadUsers, saveUsers } from "./auth.js";
import { ROOT } from "./profiles.js";
import { writeFileAtomic } from "./atomic-write.js";

export interface DeletionResult {
  removed_profiles: string[];
  kept_shared_profiles: string[];
}

export async function deleteAccountAndData(userId: string): Promise<DeletionResult> {
  const file = await loadUsers();
  const user = file.users.find((u) => u.id === userId);
  if (user === undefined) throw new Error("no such account");

  const others = file.users.filter((u) => u.id !== userId);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const slug of user.profiles) {
    if (others.some((u) => u.profiles.includes(slug))) {
      kept.push(slug);
      continue;
    }
    removed.push(slug);
  }

  // The account first, so a crash mid-way leaves directories with no owner
  // (which the nightly now skips) rather than an account pointing at nothing.
  file.users = others;
  await saveUsers(file);

  for (const slug of removed) {
    await rm(join(ROOT, "profiles", slug), { recursive: true, force: true });
    await rm(join(ROOT, "sync", slug), { recursive: true, force: true });
  }

  const mailboxesPath = join(ROOT, "config", "mailboxes.json");
  try {
    const mailboxes = JSON.parse(await readFile(mailboxesPath, "utf8")) as Record<string, unknown>;
    let changed = false;
    for (const slug of removed) {
      if (slug in mailboxes) {
        delete mailboxes[slug];
        changed = true;
      }
    }
    if (changed) await writeFileAtomic(mailboxesPath, `${JSON.stringify(mailboxes, null, 2)}\n`);
  } catch {
    // No mapping file is the ordinary case.
  }

  await appendFile(
    join(ROOT, "config", "deletions.log"),
    `${new Date().toISOString()} account ${userId} deleted at their request; profiles removed: ${removed.join(", ") || "none"}; shared profiles kept: ${kept.join(", ") || "none"}\n`,
    "utf8",
  );
  return { removed_profiles: removed, kept_shared_profiles: kept };
}
