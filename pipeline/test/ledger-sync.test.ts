// The shared submission ledger, pulled before a host applies and pushed as it
// sends.
//
// Both the autopilot and the supervised --drive go through
// bringSharedLedgerHere now. Until 26 September 2026 only the autopilot did:
// a drive from the workstation checked its own file, appended to its own file
// and told the server nothing, and by 25 September the two hosts' ledgers each
// held applications the other did not know about. The union is the only safe
// merge -- an entry that exists anywhere means an application went out -- so
// every case below asserts that nothing local is ever lost, and that a pull
// that fails leaves the local file exactly as it was.

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SYNC = await mkdtemp(join(tmpdir(), "seeker-ledger-sync-"));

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

// The module reads its switches at import time, so they are set first.
process.env.SEEKER_LEDGER_SYNC = "1";
process.env.SEEKER_API = "http://server.test";
process.env.SEEKER_TOKEN = "token";
const sync = await import("../src/apply/ledger-sync.js");
const { makeEntry, readLedger } = await import("../src/apply/ledger.js");

const local = makeEntry({
  company: "Hachiko Technologies",
  title: "Software Engineer",
  board: "seek",
  job_id: "hachiko-1",
  authorised_by: "operator",
  submitted_at: "2026-08-12T03:00:00Z",
});
const remoteOnly = makeEntry({
  company: "Kablamo Pty Ltd",
  title: "Software Engineer",
  board: "seek",
  job_id: "kablamo-1",
  authorised_by: "policy",
  submitted_at: "2026-09-20T01:00:00Z",
});
await writeFile(join(SYNC, "submission-ledger.json"), JSON.stringify({ version: 1, entries: [local] }, null, 2));

/** What the fake server answers, and what it was asked. */
let answer: { status: number; body: unknown } | "network-error" = { status: 200, body: { entries: [remoteOnly, local] } };
const requests: Array<{ url: string; method: string; body: string | null }> = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  requests.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null });
  if (answer === "network-error") throw new Error("ECONNREFUSED");
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

console.log("\nshared ledger\n");

check("all three switches set means configured", sync.ledgerSyncConfigured() && sync.ledgerSyncBlocker() === null);

// --- the pull is a union -----------------------------------------------------------
{
  const { pulled } = await sync.bringSharedLedgerHere("tester", SYNC);
  const after = await readLedger(SYNC);
  check("the server was asked for this profile's record", requests[0]?.url === "http://server.test/api/submission-ledger?profile=tester" && requests[0].method === "GET", JSON.stringify(requests[0]));
  check("every remote entry was pulled", pulled === 2);
  check("the local-only entry is still there", after.entries.some((e) => e.id === local.id));
  check("the remote-only entry is now here", after.entries.some((e) => e.id === remoteOnly.id));
  check("an entry both sides held is here once", after.entries.filter((e) => e.id === local.id).length === 1);
  check("and the file is ordered by submission time", after.entries.map((e) => e.id).join("|") === [local.id, remoteOnly.id].join("|"));
}

// --- a pull that fails changes nothing and stops the caller ------------------------
{
  const before = await readFile(join(SYNC, "submission-ledger.json"), "utf8");
  answer = { status: 503, body: { error: "ledger_unavailable" } };
  let thrown: unknown = null;
  try {
    await sync.bringSharedLedgerHere("tester", SYNC);
  } catch (err) {
    thrown = err;
  }
  check("a 503 from the server throws", thrown instanceof Error && /HTTP 503/.test(thrown.message), String(thrown));
  check("and the local file is byte-for-byte what it was", (await readFile(join(SYNC, "submission-ledger.json"), "utf8")) === before);

  answer = { status: 200, body: { count: 0 } };
  thrown = null;
  try {
    await sync.bringSharedLedgerHere("tester", SYNC);
  } catch (err) {
    thrown = err;
  }
  check("a body with no entries array throws rather than reading as empty", thrown instanceof Error && /shape/.test(thrown.message), String(thrown));
  check("and again the local file is untouched", (await readFile(join(SYNC, "submission-ledger.json"), "utf8")) === before);

  answer = "network-error";
  thrown = null;
  try {
    await sync.bringSharedLedgerHere("tester", SYNC);
  } catch (err) {
    thrown = err;
  }
  check("an unreachable server throws", thrown instanceof Error);
}

// --- the push is one POST per entry and never stops the caller ---------------------
{
  answer = { status: 200, body: { submitted: 1, added: 1, total: 3 } };
  requests.length = 0;
  const ok = await sync.pushEntry("tester", local);
  check("a push that lands returns true", ok);
  check("as a POST carrying the one entry", requests[0]?.method === "POST" && JSON.parse(requests[0].body ?? "{}").entries?.[0]?.id === local.id, JSON.stringify(requests[0]));
  answer = "network-error";
  check("a push that cannot reach the server returns false rather than throwing", (await sync.pushEntry("tester", local)) === false);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
