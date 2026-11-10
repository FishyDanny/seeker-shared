// Drive the MCP server over stdio the way Claude Code would, and check it speaks
// the protocol and reaches Seeker.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";

const SERVER = process.argv[2];
const URL = process.env.SEEKER_URL;
const TOKEN = process.env.SEEKER_TOKEN;

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env, SEEKER_URL: URL, SEEKER_TOKEN: TOKEN },
  stdio: ["pipe", "pipe", "pipe"],
});

child.stderr.on("data", (b) => process.stderr.write(`  [mcp stderr] ${b}`));

const pending = new Map();
let nextId = 1;

createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    console.log(`  FAIL  non-JSON on stdout: ${line.slice(0, 120)}`);
    failed += 1;
    return;
  }
  const resolve = pending.get(msg.id);
  if (resolve) {
    pending.delete(msg.id);
    resolve(msg);
  }
});

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    setTimeout(() => reject(new Error(`${method} timed out`)), 15000);
  });
}

/**
 * Every tool this suite actually calls.
 *
 * Checked against tools/list, so a tool added later fails this rather than
 * shipping untested. That is not hypothetical here: five tools shipped
 * uncovered and one of them did not work at all.
 */
const EXERCISED = new Set([
  "seeker_profiles",
  "seeker_source_of_truth",
  "seeker_setup_status",
  "seeker_queue",
  "seeker_jobs",
  "seeker_job",
  "seeker_write_evaluations",
  "seeker_write_cover_letters",
  "seeker_steps",
  "seeker_run_step",
  "seeker_run_sequence",
  "seeker_search_settings",
  "seeker_uploads",
  "seeker_append_blocks",
  "seeker_validate",
  // Added to the file without being added here, and found by the check below
  // on every run from early October 2026 until 21 October.
  "seeker_last_night",
  "seeker_special_requests",
  "seeker_record_special_request",
  "seeker_apply_limits",
  "seeker_set_apply_limits",
]);

/** The text of a tool result, parsed when it is JSON, or null. */
function parsed(result) {
  try {
    return JSON.parse(result?.result?.content?.[0]?.text ?? "");
  } catch {
    return null;
  }
}

const run = async () => {
  console.log("\nSeeker MCP smoke test\n");

  const init = await call("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
  check("initialize responds", init.result?.serverInfo?.name === "seeker", JSON.stringify(init).slice(0, 200));
  check("declares tool capability", init.result?.capabilities?.tools !== undefined);
  check("carries instructions", typeof init.result?.instructions === "string");

  const list = await call("tools/list", {});
  const names = (list.result?.tools ?? []).map((t) => t.name);
  check("tools/list returns tools", names.length >= 8, JSON.stringify(names));
  // Every tool the file declares is driven below. A suite that covers half of
  // them reports a green MCP server while half of it has never been called.
  check(
    "every declared tool is exercised by this suite",
    names.every((n) => EXERCISED.has(n)),
    `not exercised: ${names.filter((n) => !EXERCISED.has(n)).join(", ")}`,
  );
  check("every tool has a schema", (list.result?.tools ?? []).every((t) => t.inputSchema?.type === "object"));
  check(
    "the write tools are present",
    names.includes("seeker_write_evaluations") && names.includes("seeker_write_cover_letters"),
  );

  const profiles = await call("tools/call", { name: "seeker_profiles", arguments: {} });
  const profilesText = profiles.result?.content?.[0]?.text ?? "";
  check("seeker_profiles reaches the server", !profiles.result?.isError, profilesText.slice(0, 200));
  check("it returns only the owned profile", profilesText.includes("smoke_one") && !profilesText.includes("smoke_two"), profilesText.slice(0, 200));

  const sot = await call("tools/call", { name: "seeker_source_of_truth", arguments: {} });
  const sotText = sot.result?.content?.[0]?.text ?? "";
  check("seeker_source_of_truth returns USER.md", sotText.includes("Source of Truth"), sotText.slice(0, 150));

  const other = await call("tools/call", {
    name: "seeker_source_of_truth",
    arguments: { profile: "smoke_two" },
  });
  check(
    "it cannot read another account's profile",
    other.result?.isError === true,
    (other.result?.content?.[0]?.text ?? "").slice(0, 150),
  );

  const queue = await call("tools/call", { name: "seeker_queue", arguments: { limit: 5 } });
  check("seeker_queue answers", !queue.result?.isError, (queue.result?.content?.[0]?.text ?? "").slice(0, 200));

  const setup = await call("tools/call", { name: "seeker_setup_status", arguments: {} });
  const setupText = setup.result?.content?.[0]?.text ?? "";
  check("seeker_setup_status answers", !setup.result?.isError, setupText.slice(0, 200));
  check("the guide has steps", setupText.includes('"steps"'), setupText.slice(0, 200));

  // A batch the writer must refuse. The point is that the refusal reaches the
  // model as a tool error with the reason, rather than as a protocol failure.
  const bad = await call("tools/call", {
    name: "seeker_write_evaluations",
    arguments: { evaluations: [{ job: { id: "nope" } }] },
  });
  check("a malformed batch is refused", bad.result?.isError === true);
  const badText = bad.result?.content?.[0]?.text ?? "";
  check("the refusal explains itself", badText.length > 20, badText.slice(0, 200));
  check(
    "the refusal says nothing was written",
    /nothing was written/i.test(badText),
    badText.slice(0, 300),
  );

  // The four that the coverage set above claims. Named in that set means called
  // here -- a set listing tools nothing drives is a claim of coverage, which is
  // the same vacuous shape this whole file is written against.
  const jobs = await call("tools/call", { name: "seeker_jobs", arguments: {} });
  check("seeker_jobs answers", !jobs.result?.isError, (jobs.result?.content?.[0]?.text ?? "").slice(0, 200));

  // An id that does not exist, deliberately. What matters is that a miss comes
  // back as a tool error with a reason rather than as a protocol failure or an
  // empty object that reads as "this role has no evaluation".
  const missing = await call("tools/call", {
    name: "seeker_job",
    arguments: { id: "no-such-job-at-all" },
  });
  check(
    "seeker_job reports a miss rather than answering emptily",
    missing.result?.isError === true || (missing.result?.content?.[0]?.text ?? "").length > 2,
    JSON.stringify(missing).slice(0, 200),
  );

  const badLetters = await call("tools/call", {
    name: "seeker_write_cover_letters",
    arguments: { letters: [{ job_id: "nope" }] },
  });
  check("a malformed letter batch is refused", badLetters.result?.isError === true, JSON.stringify(badLetters).slice(0, 200));

  const validated = await call("tools/call", { name: "seeker_validate", arguments: {} });
  check("seeker_validate answers", validated.result !== undefined, JSON.stringify(validated).slice(0, 200));

  // --- the tools added on 21-22 August 2026 -------------------------------
  //
  // None of these was covered when they shipped, and one of them
  // (seeker_append_blocks) was completely broken: its id parser read a syntax
  // no USER.md uses, so it refused every correctly-written block. The unit test
  // catches that now, but nothing crossed the stdio boundary, and a tool can be
  // right in isolation and unreachable through the protocol.

  const steps = await call("tools/call", { name: "seeker_steps", arguments: {} });
  const stepsText = steps.result?.content?.[0]?.text ?? "";
  check("seeker_steps answers", !steps.result?.isError, stepsText.slice(0, 200));
  check("and names at least the pre-filter", /prefilter/.test(stepsText), stepsText.slice(0, 300));

  // A guardrail, asserted as a test rather than left to a comment. CLAUDE.md:
  // nothing that applies to a job may be in the runnable table. Step 8 is gated
  // by a recorded authorisation and a plan hash, and a step that spawned it from
  // here would have neither.
  check(
    "nothing that applies to a job is runnable from the web",
    !/"(apply|autopilot|submit)[^"]*"/.test(stepsText),
    stepsText.slice(0, 400),
  );

  const badSequence = await call("tools/call", {
    name: "seeker_run_sequence",
    arguments: { sequence: "delete_everything" },
  });
  check("an unknown sequence is refused", badSequence.result?.isError === true, JSON.stringify(badSequence).slice(0, 200));

  // The tool exists so a model does not have to know the order. Its own
  // description used to give the wrong one -- dedupe before prefilter -- so
  // what is asserted is that it names the sequences the server actually offers.
  const seqList = (list.result?.tools ?? []).find((t) => t.name === "seeker_run_sequence");
  check(
    "the sequence tool names the sequences that exist",
    /find_jobs/.test(JSON.stringify(seqList)) && /score_found/.test(JSON.stringify(seqList)),
    JSON.stringify(seqList).slice(0, 200),
  );
  check(
    "and says prefilter comes before dedupe, which it did not until today",
    /Prefilter comes BEFORE dedupe/.test(JSON.stringify(list.result?.tools ?? [])),
    "a model following the old description ran them backwards",
  );
  const badStep = await call("tools/call", {
    name: "seeker_run_step",
    arguments: { step: "delete_everything" },
  });
  check("an unknown step is refused", badStep.result?.isError === true, JSON.stringify(badStep).slice(0, 200));

  const uploads = await call("tools/call", { name: "seeker_uploads", arguments: {} });
  check("seeker_uploads answers", !uploads.result?.isError, (uploads.result?.content?.[0]?.text ?? "").slice(0, 200));

  const search = await call("tools/call", { name: "seeker_search_settings", arguments: {} });
  const searchText = search.result?.content?.[0]?.text ?? "";
  check("seeker_search_settings answers", !search.result?.isError, searchText.slice(0, 200));

  // --- append, and read it back -------------------------------------------
  //
  // The round trip is the whole point. "The append was accepted" is satisfied by
  // a handler that accepts and writes nothing, and "the file has blocks in it"
  // is satisfied by the blocks that were already there. So a block with an id
  // nothing else uses is written and then looked for by that id.
  const uniqueId = `block:work-mcp-smoke-${String(Date.now())}`;
  const appended = await call("tools/call", {
    name: "seeker_append_blocks",
    arguments: {
      markdown: `### ${uniqueId}\n\n- Role: Smoke Test Operator\n- Section: experience`,
    },
  });
  const appendText = appended.result?.content?.[0]?.text ?? "";
  check("seeker_append_blocks accepts a well-formed block", !appended.result?.isError, appendText.slice(0, 300));

  const afterAppend = await call("tools/call", { name: "seeker_source_of_truth", arguments: {} });
  const afterText = afterAppend.result?.content?.[0]?.text ?? "";
  check(
    "and the block is actually in the file afterwards",
    afterText.includes(uniqueId),
    `looked for ${uniqueId}`,
  );

  // The same block twice must be refused, and that refusal only means anything
  // because the line above proved the first one landed.
  const again = await call("tools/call", {
    name: "seeker_append_blocks",
    arguments: { markdown: `### ${uniqueId}\n\n- Role: Smoke Test Operator` },
  });
  check("appending the same id twice is refused", again.result?.isError === true, (again.result?.content?.[0]?.text ?? "").slice(0, 200));

  const noHeading = await call("tools/call", {
    name: "seeker_append_blocks",
    arguments: { markdown: "Some prose with no block heading at all." },
  });
  check("markdown with no block heading is refused", noHeading.result?.isError === true, (noHeading.result?.content?.[0]?.text ?? "").slice(0, 200));

  // --- the five tools added after the coverage set was last updated --------
  //
  // seeker_last_night, the special requests and the apply limits. Each is
  // driven to an answer that could only come from the right endpoint, and each
  // refusal is paired with a success, so a handler that refuses everything
  // cannot pass.

  const night = await call("tools/call", { name: "seeker_last_night", arguments: {} });
  const nightBody = parsed(night);
  check("seeker_last_night answers", !night.result?.isError, JSON.stringify(night).slice(0, 200));
  check(
    "it is this account's profile, with no run recorded yet",
    nightBody?.slug === "smoke_one" && nightBody?.run === null,
    JSON.stringify(nightBody).slice(0, 200),
  );
  // Null, never 0: a profile with no autopilot report did not send nothing,
  // nobody measured. CLAUDE.md's rule for every count in a report.
  check("a count nobody measured is null, not 0", nightBody?.sent === null, String(nightBody?.sent));
  const otherNight = await call("tools/call", { name: "seeker_last_night", arguments: { profile: "smoke_two" } });
  check("it cannot read another account's night", otherNight.result?.isError === true, JSON.stringify(otherNight).slice(0, 200));

  const limits = await call("tools/call", { name: "seeker_apply_limits", arguments: {} });
  const limitsBody = parsed(limits);
  check("seeker_apply_limits answers", !limits.result?.isError, JSON.stringify(limits).slice(0, 200));
  check(
    "and carries the effective cap, the number to quote",
    typeof limitsBody?.effectiveDailyCap === "number",
    JSON.stringify(limitsBody).slice(0, 300),
  );
  check("applying is off: nobody has consented on this profile", limitsBody?.applying === false, String(limitsBody?.applying));

  // seeker_set_apply_limits does not work over a token, and this pins that
  // rather than pretending otherwise. `tokenRefused` (server/src/auth.ts)
  // refuses every settings write from a personal access token, and both MCP
  // transports authenticate with one, so the tool has answered 403 since that
  // rule landed; it was found on 10 October 2026 and is recorded in CLAUDE.md
  // and docs/mcp.md. Whether to exempt PUT /api/settings/policy for tokens or
  // retire the tool is a decision about what a token may reach, and is Danny's.
  // When it is made, replace this block: an exemption needs the write, the
  // read-back and the bounds refusal asserted here; a retirement removes the
  // tool and its entry in EXERCISED.
  const capBefore = limitsBody?.effectiveDailyCap;
  const set = await call("tools/call", {
    name: "seeker_set_apply_limits",
    arguments: { dailyCap: capBefore === 3 ? 4 : 3 },
  });
  const setText = set.result?.content?.[0]?.text ?? "";
  check(
    "seeker_set_apply_limits reaches the server, which refuses a token holder's settings write (known gap)",
    set.result?.isError === true && /access token/i.test(setText),
    setText.slice(0, 200),
  );
  const afterRefusal = parsed(await call("tools/call", { name: "seeker_apply_limits", arguments: {} }));
  check(
    "and the refusal wrote nothing",
    typeof capBefore === "number" && afterRefusal?.effectiveDailyCap === capBefore && afterRefusal?.applying === false,
    JSON.stringify(afterRefusal).slice(0, 200),
  );

  // Special requests. A request is typed on the dashboard, so it is made here
  // the way the dashboard makes one: over HTTP, with this account's token.
  const madeRes = await fetch(`${URL}/api/special-requests`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ text: "MCP smoke: careers pages the boards do not cover" }),
  });
  const made = await madeRes.json().catch(() => null);
  const requestId = made?.request?.id;
  check("a special request can be made for the tool to find", madeRes.status === 201 && typeof requestId === "string", JSON.stringify(made).slice(0, 200));

  const listed = parsed(await call("tools/call", { name: "seeker_special_requests", arguments: {} }));
  const listedRequest = (listed?.requests ?? []).find((r) => r.id === requestId);
  check("seeker_special_requests lists it as pending", listedRequest?.status === "pending" && listed?.pending >= 1, JSON.stringify(listed).slice(0, 300));

  // A result naming a role this host never scored is refused, by name.
  const unscored = await call("tools/call", {
    name: "seeker_record_special_request",
    arguments: { id: requestId, summary: "Read two careers pages.", job_ids: ["mcp-smoke-never-scored"] },
  });
  const unscoredText = unscored.result?.content?.[0]?.text ?? "";
  check("a result naming an unscored role is refused", unscored.result?.isError === true, unscoredText.slice(0, 200));
  check("and the refusal names the role", unscoredText.includes("mcp-smoke-never-scored"), unscoredText.slice(0, 300));

  // The success half needs a role this host has scored. Landing one through
  // seeker_write_evaluations would need a real ad and a real score, so the
  // evaluation is written into the scratch tree directly, as the storage suite
  // writes its own fixtures. Only under SEEKER_ROOT, which run-smoke.sh sets.
  const scratch = process.env.SEEKER_ROOT ?? "";
  check("SEEKER_ROOT points at the scratch tree", scratch !== "", "run this suite through scripts/run-smoke.sh");
  if (scratch !== "") {
    const jobsDir = join(scratch, "sync", "smoke_one", "jobs");
    mkdirSync(jobsDir, { recursive: true });
    writeFileSync(
      join(jobsDir, "mcp-smoke-scored.json"),
      JSON.stringify({
        id: "mcp-smoke-scored",
        job_title: "Graduate Test Engineer",
        company: "Smoke Example Pty Ltd",
        fitness_score: 72,
        scored_by: "skill",
        status: "New Match",
      }),
      "utf8",
    );
    const recorded = await call("tools/call", {
      name: "seeker_record_special_request",
      arguments: {
        id: requestId,
        summary: "Read two careers pages; one role in scope.",
        job_ids: ["mcp-smoke-scored"],
        notes: { "mcp-smoke-scored": "Closes at the end of the month." },
      },
    });
    check("a result naming a scored role is recorded", !recorded.result?.isError, JSON.stringify(recorded).slice(0, 300));
    const done = parsed(await call("tools/call", { name: "seeker_special_requests", arguments: {} }));
    const doneRequest = (done?.requests ?? []).find((r) => r.id === requestId);
    check(
      "and the request reads as done, carrying that role and its note",
      doneRequest?.status === "done" &&
        (doneRequest?.result?.roles ?? []).some((r) => r.id === "mcp-smoke-scored" && r.missing !== true) &&
        JSON.stringify(doneRequest?.result ?? {}).includes("Closes at the end of the month."),
      JSON.stringify(doneRequest).slice(0, 400),
    );
  }

  const unknown = await call("tools/call", { name: "seeker_does_not_exist", arguments: {} });
  check("an unknown tool is a protocol error", unknown.error?.code === -32602);

  const ping = await call("ping", {});
  check("ping answers", ping.result !== undefined);

  // --- the Node floor the documentation promises --------------------------
  // `docs/mcp.md` tells a stranger that Node 18 is enough, and names global
  // `fetch` as the one thing that sets the floor. That is a claim about this
  // file, so it is checked against this file: a later edit reaching for
  // `structuredClone` or `AbortSignal.timeout` would raise the real floor to 17
  // or 20 while the documentation kept saying 18, and the symptom for the person
  // affected is a server that never appears.
  // --- the documentation's claim about this file, checked against it -------
  //
  // docs/mcp.md is what a stranger reads before installing this, and it is
  // served from the container at /docs. Its tool table listed eight of fourteen
  // for a week. The Node-floor check below already treats that document as a
  // claim to verify rather than prose; the tool table is the same kind of claim
  // and is more likely to drift, because adding a tool is a code change that
  // does not touch the document.
  // Derived from SERVER (<root>/mcp/seeker-mcp.mjs) rather than from
  // import.meta.url, because `URL` is shadowed at the top of this file by the
  // server address. That shadowing is why the first version of this check
  // crashed the whole suite after "ping answers".
  const docPath = join(dirname(SERVER), "..", "docs", "mcp.md");
  let doc = "";
  try {
    doc = readFileSync(docPath, "utf8");
  } catch {
    doc = "";
  }
  check("docs/mcp.md is readable", doc.length > 0, docPath);
  const undocumented = names.filter((n) => !doc.includes(n));
  check(
    "every tool appears in docs/mcp.md",
    doc.length > 0 && undocumented.length === 0,
    `missing from the document: ${undocumented.join(", ")}`,
  );

  const source = readFileSync(SERVER, "utf8");
  const tooNew = [
    ["structuredClone", "Node 17"],
    ["AbortSignal.timeout", "Node 17.3"],
    ["Object.groupBy", "Node 21"],
    ["Array.fromAsync", "Node 22"],
    [".toSorted(", "Node 20"],
    [".findLast(", "Node 18 — fine, but check the docs still say 18"],
  ].filter(([api]) => source.includes(api));
  check(
    "the MCP server uses nothing newer than the documented Node floor",
    tooNew.length === 0,
    tooNew.map(([api, since]) => `${api} needs ${since}`).join("; "),
  );
  check(
    "and it does use global fetch, which is what makes that floor 18 rather than lower",
    /\bfetch\(/.test(source),
    "if this ever fails the floor has moved down and the docs overstate it",
  );

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  child.kill();
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("mcp smoke crashed:", err);
  child.kill();
  process.exit(1);
});
