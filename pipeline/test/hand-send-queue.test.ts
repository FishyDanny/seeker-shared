// The hand-send queue step (W13): it fails by name when it cannot get the
// queue, and otherwise rechecks the queued roles and prepares only the live
// ones without fresh documents.
//
// The children are injected, so nothing here opens a browser or calls a model;
// the server is a local stand-in on a loopback port.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callerHeaders, FAILED_EXIT, queuedRoles, runHandSendQueue, type RunScript } from "../src/hand-send-queue.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const SYNC = await mkdtemp(join(tmpdir(), "seeker-hand-send-step-"));

/** A stand-in app answering every request with one status and body; records what it was asked. */
async function app(status: number, body: unknown): Promise<{ base: string; asked: IncomingMessage[]; close: () => Promise<void> }> {
  const asked: IncomingMessage[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    asked.push(req);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${String(port)}`, asked, close: () => new Promise((done) => server.close(() => done())) };
}

function recorder(codes: Record<string, number | null> = {}): { run: RunScript; calls: Array<{ script: string; args: string[] }> } {
  const calls: Array<{ script: string; args: string[] }> = [];
  return {
    calls,
    run: async (script, args) => {
      calls.push({ script, args });
      return { code: codes[script] ?? 0 };
    },
  };
}

const item = (id: string, fresh: boolean): Record<string, unknown> => ({ id, title: "Graduate Data Analyst", company: `${id} Co`, documents_fresh: fresh });

try {
  console.log("a server it cannot reach");
  {
    const lines: string[] = [];
    const children = recorder();
    // Port 1 on loopback: nothing listens there.
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: "http://127.0.0.1:1", headers: {}, run: children.run, log: (l) => lines.push(l), timeoutMs: 5_000 });
    check("fails the step, not exit 0", code === FAILED_EXIT, String(code));
    check("by name, saying it could not reach the app", lines.some((l) => l.includes("FAILED: could not reach the app at http://127.0.0.1:1")), lines.join("\n"));
    check("and that this is not an empty queue", lines.some((l) => l.includes("this is not an empty queue")));
    check("and runs nothing", children.calls.length === 0);
  }

  console.log("\na refused token");
  for (const status of [401, 403]) {
    const server = await app(status, { error: "not_signed_in" });
    const lines: string[] = [];
    const children = recorder();
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: { "x-seeker-service-token": "wrong" }, run: children.run, log: (l) => lines.push(l) });
    await server.close();
    check(`${String(status)} fails the step, naming the token`, code === FAILED_EXIT && lines.some((l) => l.includes("would not accept this caller") && l.includes("SEEKER_SERVICE_TOKEN")), lines.join("\n"));
    check(`and a ${String(status)} runs nothing`, children.calls.length === 0);
  }

  console.log("\nanswers that are not a queue");
  for (const [label, status, body] of [
    ["a 500", 500, { error: "hand_send_skips_unreadable", detail: "sync/danny/hand-send-skips.json will not parse" }],
    ["a 404", 404, { error: "no_such_profile" }],
    ["not JSON", 200, "<html>"],
    ["no list", 200, { items: "none" }],
    ["an unsafe id", 200, { items: [item("../x", false)] }],
  ] as const) {
    const server = await app(status, body);
    const lines: string[] = [];
    const children = recorder();
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: children.run, log: (l) => lines.push(l) });
    await server.close();
    check(`${label} fails the step and runs nothing`, code === FAILED_EXIT && children.calls.length === 0, `${String(code)} ${lines.join(" | ")}`);
  }
  {
    const server = await app(500, { error: "hand_send_skips_unreadable", detail: "sync/danny/hand-send-skips.json will not parse" });
    const lines: string[] = [];
    await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: recorder().run, log: (l) => lines.push(l) });
    await server.close();
    check("a skip file the server cannot read is named in the failure", lines.some((l) => l.includes("hand-send-skips.json")), lines.join("\n"));
  }

  console.log("\nan empty queue");
  {
    const server = await app(200, { items: [], considered: 12, left_out: { not_in_field: 7, not_early_career: 3, older_than_window: 2, closing_passed: 0, skipped: 0, over_limit: 0 } });
    const lines: string[] = [];
    const children = recorder();
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: { "x-seeker-service-token": "t" }, run: children.run, log: (l) => lines.push(l) });
    const asked = server.asked[0];
    await server.close();
    check("is exit 0 and runs nothing", code === 0 && children.calls.length === 0, String(code));
    check("and says why, from the server's counts", lines.some((l) => l.includes("7 outside the four fields") && l.includes("of 12 hand-over(s)")), lines.join("\n"));
    check("it asked for this profile's queue", asked?.url === "/api/handovers/queue?profile=danny", asked?.url);
    check("with the service token", asked?.headers["x-seeker-service-token"] === "t");
  }

  console.log("\na queue of three");
  {
    await writeFile(
      join(SYNC, "scored-liveness.json"),
      JSON.stringify({
        updated_at: "",
        verdicts: {
          gone: { live: false, reason: "page says closed", checked_at: "", url: "", http_status: 200 },
          // A page that could not be read is open, as the recheck treats it.
          unread: { live: true, unchecked: true, reason: "", checked_at: "", url: "", http_status: 0 },
        },
      }),
    );
    const server = await app(200, { items: [item("ready", true), item("gone", false), item("unread", false)] });
    const lines: string[] = [];
    const children = recorder();
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: children.run, log: (l) => lines.push(l) });
    await server.close();
    check("succeeds", code === 0, lines.join("\n"));
    check(
      "rechecks all three by id, first",
      JSON.stringify(children.calls[0]) === JSON.stringify({ script: "recheck-closed.ts", args: ["--profile", "danny", "--ids", "ready,gone,unread"] }),
      JSON.stringify(children.calls[0]),
    );
    check(
      "then prepares only the live role without fresh documents, for a person, with no reviewer",
      JSON.stringify(children.calls[1]) === JSON.stringify({ script: "ai-score.ts", args: ["--profile", "danny", "--prepare", "--for-person", "unread"] }),
      JSON.stringify(children.calls[1]),
    );
    check("nothing else is run: no pack, no make-application", children.calls.length === 2);
    check("the closed role is named", lines.some((l) => l.includes("gone has closed")));
  }

  console.log("\nwhen a child does not finish");
  {
    const server = await app(200, { items: [item("a1", false)] });
    const lines: string[] = [];
    const children = recorder({ "recheck-closed.ts": 1 });
    const code = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: children.run, log: (l) => lines.push(l) });
    check("a recheck that fails stops before anything is spent", code === FAILED_EXIT && children.calls.length === 1, JSON.stringify(children.calls));
    const held = recorder({ "ai-score.ts": 4 });
    const heldCode = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: held.run, log: (l) => lines.push(l) });
    check("a held model-run lock is the next cycle's work, not a failure", heldCode === 0 && lines.some((l) => l.includes("wait for the next cycle")));
    const broken = recorder({ "ai-score.ts": 1 });
    const brokenCode = await runHandSendQueue({ slug: "danny", syncRoot: SYNC, base: server.base, headers: {}, run: broken.run, log: (l) => lines.push(l) });
    check("a prepare that fails fails the step", brokenCode === FAILED_EXIT);
    await server.close();
  }

  console.log("\nwho it says it is");
  check("the service token wins", JSON.stringify(callerHeaders({ SEEKER_SERVICE_TOKEN: "s", SEEKER_TOKEN: "u" })) === JSON.stringify({ "x-seeker-service-token": "s" }));
  check("a personal token on a laptop", JSON.stringify(callerHeaders({ SEEKER_TOKEN: "u" })) === JSON.stringify({ authorization: "Bearer u" }));
  check("more than five roles is not an answer this was written for", typeof queuedRoles({ items: ["a", "b", "c", "d", "e", "f"].map((id) => item(id, true)) }) === "string");
} finally {
  await rm(SYNC, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");
