// Print the slugs an account owns, one per line, for the shell scripts.
//
//   npm run --silent profiles:owned
//
// scripts/pi-nightly-all.sh filters the directories it found through this, so
// a profile whose account was removed stops being run. Exit 1 with a message
// when the accounts file cannot be read, because the caller must not treat a
// broken install as a night with nobody on it.

import { join } from "node:path";
import { ROOT } from "./paths.js";
import { ownedSlugs } from "./ownership.js";

const usersFile = join(ROOT, "config", "users.json");
try {
  const owned = await ownedSlugs(usersFile);
  for (const slug of [...owned].sort()) console.log(slug);
} catch (err) {
  console.error(`[owned-profiles] cannot read ${usersFile}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
