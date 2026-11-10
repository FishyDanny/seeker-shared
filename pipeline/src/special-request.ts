// The door a special request's result comes in through.
//
//   npm run special-request -- --profile <slug> --pending
//       prints the requests still waiting, as JSON, for a Claude session to do
//   npm run special-request -- --profile <slug> --request <id> <result.json>
//       checks a result and records it, or names every problem and writes nothing
//
// `POST /api/special-requests/:id/result` spawns the second form, so a result
// arriving over MCP meets the same checks as one recorded at a terminal. See
// special-requests.ts for what is checked and why, and docs/special-requests.md
// for how a request is done end to end.

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { pendingRequests, recordResult } from "./special-requests.js";

function fail(message: string): never {
  console.error(`special-request: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);
  const args = stripProfileArgs();

  if (args.includes("--pending")) {
    console.log(JSON.stringify({ pending: await pendingRequests(syncRoot) }, null, 2));
    return;
  }

  const at = args.indexOf("--request");
  const requestId = at === -1 ? undefined : args[at + 1];
  const file = args.find((a, i) => !a.startsWith("--") && i !== at + 1);
  if (requestId === undefined || file === undefined) {
    fail("usage: special-request --profile <slug> (--pending | --request <id> <result.json>)");
  }

  // Resolved against where npm was invoked, as write-evaluations does.
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
  let input: unknown;
  try {
    input = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    fail(`could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const { problems, result } = await recordResult(syncRoot, requestId, input);
  if (result === null) {
    fail(`nothing was recorded:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  console.log(
    `special-request [${profile.slug}]: recorded ${result.request_id} with ${result.job_ids.length} role(s), ` +
      `${result.not_read.length} source(s) not read`,
  );
}

main().catch((err: unknown) => {
  console.error("special-request failed:", err);
  process.exit(1);
});
