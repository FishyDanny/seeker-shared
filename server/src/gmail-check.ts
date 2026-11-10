// Prove the Gmail chain works, once, deliberately.
//
//   npm --prefix server run gmail-check -- --username alex
//
// The whole of `pipeline/src/extract/` is built on one rule: probe the source
// first and write the adapter against the payload that came back, because an
// adapter written against an imagined schema returns nothing, and nothing is
// indistinguishable from an employer who is not hiring.
//
// `gmail.ts` breaks that rule and says so in its own header: the OAuth endpoints
// and the message-list shape are written from Google's published API and have
// never been run against a real project, because that needs an OAuth client this
// repository does not have. This command is how that debt gets paid — by a
// person running it after the first connection, rather than by a nightly run
// three weeks later reporting a mailbox with nothing in it.
//
// It reads ids and counts them. It does not fetch bodies, classify anything, or
// write a single file.

import { loadUsers } from "./auth.js";
import { readMessageIds, status } from "./gmail.js";

/**
 * The same shape of query the mailbox scan cares about: mail about applications.
 *
 * Deliberately broad for a check. Narrowing it is a job for whatever consumes
 * this, and a check that found nothing because its query was tight would be the
 * exact failure this command exists to rule out.
 */
const QUERY = "newer_than:30d (application OR applied OR interview OR role OR position)";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--username");
  const username = at >= 0 ? argv[at + 1] : undefined;
  if (username === undefined) {
    console.error("usage: npm --prefix server run gmail-check -- --username <name>");
    process.exitCode = 2;
    return;
  }

  const file = await loadUsers();
  const user = file.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (user === undefined) {
    console.error(`gmail-check: no account called "${username}".`);
    process.exitCode = 1;
    return;
  }

  const view = await status(user.id);
  console.log(
    `gmail-check [${user.username}]: oauth client ${view.configured ? "configured" : "NOT configured"}, ` +
      `connection ${view.connected ? `to ${view.address || "(address unknown)"}` : "absent"}`,
  );

  const result = await readMessageIds(user, QUERY, 25);

  if (result.refusal !== null) {
    // Every refusal is named. None of them is "0 messages", which is the whole
    // point: this command exists so the difference between "nothing matched"
    // and "nothing was read" is visible the first time rather than the tenth.
    console.error(`gmail-check [${user.username}]: NOT READ — ${result.refusal}`);
    console.error(`  ${result.detail ?? ""}`);
    process.exitCode = 1;
    return;
  }

  const ids = result.ids ?? [];
  console.log(
    `gmail-check [${user.username}]: read the mailbox and matched ${ids.length} message(s) ` +
      `in the last 30 days`,
  );
  if (ids.length === 0) {
    // Reachable, empty, and worth saying out loud rather than leaving as a zero
    // somebody reads as a failure.
    console.log(
      "  The mailbox answered and nothing matched. That is a real answer, not a failure: " +
        "either there has been no application mail in 30 days, or the query needs widening.",
    );
  }
}

if (/[\\/]gmail-check\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("gmail-check:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
