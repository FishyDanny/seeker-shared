// Bring this host's submission ledger and the server's into agreement.
//
//   npm run ledger-reconcile -- --profile danny           # say what differs, change nothing
//   npm run ledger-reconcile -- --profile danny --apply   # merge both ways
//
// Needs SEEKER_API (the server, e.g. http://seeker-host:8082) and SEEKER_TOKEN (a
// personal access token for an account that owns the profile), in the
// environment or the repository's .env.
//
// ## Why this exists
//
// Found on 25 September 2026: each host's ledger held sends the other did not.
// The Pi had seven the workstation lacked; the workstation had two -- Hachiko
// and Star X, both sent from here on 12 August -- that the Pi's duplicate guard
// could not see. `sync-pi.mjs` holds the ledger back in both directions, which is
// right for a file that must never be overwritten and wrong for one that must
// still be merged. Nothing merged it, so the drift was permanent and silent.
//
// ## It only ever adds
//
// The ledger is append-only and irreplaceable: losing an entry means applying
// to that employer again where they can see it. So this never deletes and never
// edits an entry on either side, and it never copies a whole file over another.
// Local-only entries go up through `POST /api/submission-ledger`, which merges by
// id under the server's ledger lock. Server-only entries come down through
// `appendToLedger`, which merges by id under this host's lock. An entry both
// sides hold is left exactly as it is.
//
// ## Same role, different id
//
// An id carries the submission date, so one application recorded on two hosts
// with different dates reads as two entries. Both are kept -- dropping either
// would be a deletion, and the duplicate check keys on employer and role, not id,
// so a second entry costs nothing. They are printed so a person can see them.

import { dirname } from "node:path";
import { loadEnv } from "./env.js";
import { loadProfile, resolveSlug } from "./profile.js";
import { appendToLedger, readLedger, type LedgerEntry } from "./apply/ledger.js";

export interface LedgerDifference {
  /** Held here and not on the server. Pushed up by --apply. */
  localOnly: LedgerEntry[];
  /** Held on the server and not here. Pulled down by --apply. */
  remoteOnly: LedgerEntry[];
  /** Employer and role present on both sides under different ids. Informational. */
  sameRoleDifferentId: { local: LedgerEntry; remote: LedgerEntry }[];
}

/**
 * Employer and role, with no board. This is what `checkDuplicate` matches on
 * inside the cooldown window, so a pair reported here is a pair the duplicate
 * guard would already treat as one application. Keying on the board as well
 * would hide the case where one host sent through SEEK and the other through
 * the employer's own form.
 */
function roleKey(entry: LedgerEntry): string {
  return `${entry.company_key}|${entry.title_key}`;
}

/** What each side holds that the other does not. Pure, so it can be tested. */
export function compareLedgers(local: LedgerEntry[], remote: LedgerEntry[]): LedgerDifference {
  const localIds = new Set(local.map((e) => e.id));
  const remoteIds = new Set(remote.map((e) => e.id));
  const localOnly = local.filter((e) => !remoteIds.has(e.id));
  const remoteOnly = remote.filter((e) => !localIds.has(e.id));

  const remoteOnlyByRole = new Map(remoteOnly.map((e) => [roleKey(e), e]));
  const sameRoleDifferentId: { local: LedgerEntry; remote: LedgerEntry }[] = [];
  for (const entry of localOnly) {
    const twin = remoteOnlyByRole.get(roleKey(entry));
    if (twin) sameRoleDifferentId.push({ local: entry, remote: twin });
  }
  return { localOnly, remoteOnly, sameRoleDifferentId };
}

function describe(entry: LedgerEntry): string {
  return `${entry.submitted_at.slice(0, 10)}  ${entry.company} — ${entry.title} (${entry.board}, ${entry.authorised_by ?? "?"})`;
}

async function main(): Promise<void> {
  // Before the sync module is imported: it reads SEEKER_API and SEEKER_TOKEN
  // once, at load, and a value that arrives from .env after that is never seen.
  loadEnv();
  const { pullEntries, pushEntry } = await import("./apply/ledger-sync.js");

  const apply = process.argv.includes("--apply");
  const api = (process.env.SEEKER_API ?? "").trim();
  const token = (process.env.SEEKER_TOKEN ?? "").trim();
  if (api === "" || token === "") {
    console.error(
      "[ledger-reconcile] needs SEEKER_API and SEEKER_TOKEN. The token is a personal access " +
        "token from the dashboard, for an account that owns this profile.",
    );
    process.exit(2);
  }

  const profile = await loadProfile(resolveSlug());
  const syncRoot = dirname(profile.queueFile);

  // Both reads throw rather than returning empty. An unreadable ledger and an
  // empty one look the same to a comparison, and only one of them is true.
  const local = (await readLedger(syncRoot)).entries;
  const remote = await pullEntries(profile.slug);
  const diff = compareLedgers(local, remote);

  console.log(`[ledger-reconcile] ${profile.slug}: ${local.length} here, ${remote.length} on ${api}`);
  console.log(`  here and not on the server (${diff.localOnly.length}):`);
  for (const e of diff.localOnly) console.log(`    ${describe(e)}`);
  console.log(`  on the server and not here (${diff.remoteOnly.length}):`);
  for (const e of diff.remoteOnly) console.log(`    ${describe(e)}`);
  if (diff.sameRoleDifferentId.length > 0) {
    console.log(`  the same role under two ids, both kept (${diff.sameRoleDifferentId.length}):`);
    for (const pair of diff.sameRoleDifferentId) {
      console.log(`    here ${pair.local.id}  /  server ${pair.remote.id}`);
    }
  }

  if (diff.localOnly.length === 0 && diff.remoteOnly.length === 0) {
    console.log("[ledger-reconcile] already in agreement.");
    return;
  }
  if (!apply) {
    console.log("[ledger-reconcile] dry run. Re-run with --apply to merge both ways.");
    return;
  }

  let failed = 0;
  for (const entry of diff.localOnly) {
    if (!(await pushEntry(profile.slug, entry))) {
      failed += 1;
      console.error(`  NOT recorded on the server: ${describe(entry)}`);
    }
  }
  if (diff.remoteOnly.length > 0) await appendToLedger(syncRoot, diff.remoteOnly);

  // Measured, not assumed: read both again and compare.
  const after = compareLedgers((await readLedger(syncRoot)).entries, await pullEntries(profile.slug));
  const agreed = after.localOnly.length === 0 && after.remoteOnly.length === 0;
  console.log(
    `[ledger-reconcile] pushed ${diff.localOnly.length - failed} up, pulled ${diff.remoteOnly.length} down; ` +
      (agreed ? "both copies now hold the same entries." : `still differs: ${after.localOnly.length} here only, ${after.remoteOnly.length} server only.`),
  );
  if (failed > 0 || !agreed) process.exit(1);
}

if (process.argv[1]?.endsWith("ledger-reconcile.ts") === true || process.argv[1]?.endsWith("ledger-reconcile.js") === true) {
  main().catch((err: unknown) => {
    console.error(`[ledger-reconcile] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
