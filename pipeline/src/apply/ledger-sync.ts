// Keeping one submission ledger when the applying happens on somebody's laptop.
//
// ## Why this has to exist before an app may apply to anything
//
// `sync/<slug>/submission-ledger.json` is the only record that an application
// was actually sent, and it is what stops a second one going to the same
// employer. CLAUDE.md is exact about the cost of getting it wrong: overwriting
// one host's copy with another's "does not lose a file, it re-applies to an
// employer" — where they can see it.
//
// While the applying happened on one host that was a filing question. The moment
// it can happen on a laptop as well, a ledger that lives only on the laptop is a
// duplicate guard that cannot see the other half of what has been sent. The
// laptop would check its own copy, find nothing, and apply again to somebody the
// Pi wrote to last week.
//
// So the server's copy is the shared one, and a remote worker:
//
//   1. **pulls before it applies**, so its duplicate check sees everything every
//      host has sent, and
//   2. **pushes each entry the moment it is written**, not batched at the end —
//      the same reason `autopilot.ts` writes them one at a time: if the process
//      dies on the next candidate, the record of this one must already exist
//      somewhere that survives.
//
// ## Why merging is safe and overwriting never is
//
// The ledger is append-only and `entryId` is stable, so the union of two copies
// deduplicates itself. An entry that exists anywhere means an application went
// out, and no reconciliation rule can make that untrue. That is why the server
// endpoint merges and has no delete.
//
// ## When this does nothing at all
//
// On the host that also runs the server — the Pi — the local ledger IS the
// server's copy, and syncing it with itself is pointless. So this is off unless
// `SEEKER_LEDGER_SYNC` says otherwise, which is the same shape as every other
// switch here: absent means what every host already did.

import { appendToLedger, type LedgerEntry } from "./ledger.js";

const API_BASE = process.env.SEEKER_API ?? "";
const TOKEN = process.env.SEEKER_TOKEN ?? "";
const ENABLED = new Set(["1", "true", "on", "yes"]);

/**
 * Whether this host shares a ledger with a server elsewhere.
 *
 * All three have to be true. A half-configured worker that pushed nowhere and
 * said nothing would be a laptop applying with a private duplicate guard, which
 * is the exact situation this file exists to prevent — so the caller checks this
 * and refuses to apply when it is false, rather than proceeding quietly.
 */
export function ledgerSyncConfigured(): boolean {
  return (
    ENABLED.has((process.env.SEEKER_LEDGER_SYNC ?? "").trim().toLowerCase()) &&
    API_BASE !== "" &&
    TOKEN !== ""
  );
}

/** Why sync is not configured, in a sentence somebody can act on. */
export function ledgerSyncBlocker(): string | null {
  if (!ENABLED.has((process.env.SEEKER_LEDGER_SYNC ?? "").trim().toLowerCase())) {
    return "SEEKER_LEDGER_SYNC is not switched on, so this host has no shared record of what has already been sent.";
  }
  if (API_BASE === "") return "SEEKER_API is not set, so there is no server to share the record with.";
  if (TOKEN === "") return "SEEKER_TOKEN is not set, so the server would refuse this host.";
  return null;
}

function url(path: string, slug: string): string {
  return `${API_BASE}${path}?profile=${encodeURIComponent(slug)}`;
}

function headers(): Record<string, string> {
  return { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
}

/**
 * Everything the server has recorded for this profile.
 *
 * Throws rather than returning empty on failure, and the caller stops. An empty
 * ledger and an unreachable one look identical to a duplicate check, and one of
 * them means every employer is about to look new.
 */
export async function pullEntries(slug: string): Promise<LedgerEntry[]> {
  const res = await fetch(url("/api/submission-ledger", slug), {
    headers: { authorization: `Bearer ${TOKEN}`, accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`the server would not hand over the submission record (HTTP ${String(res.status)})`);
  }
  const body = (await res.json()) as { entries?: unknown };
  if (!Array.isArray(body.entries)) {
    throw new Error("the server's submission record came back in a shape this does not understand");
  }
  return body.entries as LedgerEntry[];
}

/**
 * Record one sent application on the server.
 *
 * Returns whether it landed. The caller does NOT stop on false — the application
 * has already gone out, and refusing to continue would not unsend it. What it
 * does instead is say so loudly, because a local entry that never reached the
 * server is the one case where another host could later apply again.
 */
export async function pushEntry(slug: string, entry: LedgerEntry): Promise<boolean> {
  try {
    const res = await fetch(url("/api/submission-ledger", slug), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ entries: [entry] }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Bring the shared record here, before anything decides to apply.
 *
 * Pulls every entry the server holds for this profile and merges it into the
 * local file by id, so the duplicate check that follows sees what every host
 * has sent. Nothing local is removed: `appendToLedger` is a union. Throws when
 * the pull fails, and the caller must stop -- an unreachable shared record and
 * an empty one look identical to the check, and only one is safe to act on.
 *
 * One function for the autopilot and the supervised `--drive`, because until
 * 26 September 2026 only the autopilot did this. A drive from the workstation
 * checked its own file, wrote its own file, and told the server nothing -- which
 * is how two Software Engineer applications sent by hand on 12 August existed
 * on one host's ledger and not the other's.
 */
export async function bringSharedLedgerHere(slug: string, syncRoot: string): Promise<{ pulled: number }> {
  const remote = await pullEntries(slug);
  await appendToLedger(syncRoot, remote);
  return { pulled: remote.length };
}
