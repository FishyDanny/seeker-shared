// Record that the operator's Claude Code session is sitting, so a host with
// `judgementBy: claude-code` knows not to spend the key (judgement-route.ts).
//
//   npx --no-install tsx src/claude-session.ts --profile danny --start --by claude-code:claude-opus-5-5
//   npx --no-install tsx src/claude-session.ts --profile danny --end --by claude-code:claude-opus-5-5
//   npx --no-install tsx src/claude-session.ts --profile danny --show
//
// Written at the start and the end of every sitting. It records that a session
// sat and when, nothing about what it did, and nothing else writes the file.

import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { judgementRoute, readHeartbeat, SESSION_FILE, type SessionHeartbeat } from "./judgement-route.js";

const INSTRUMENT = /^claude-code:[\w.:/-]{1,80}$/;

function valueAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = stripProfileArgs();
  const profile = await loadProfile();
  const syncRoot = dirname(profile.jobsDir);

  if (args.includes("--show")) {
    const heartbeat = await readHeartbeat(syncRoot);
    const route = await judgementRoute(syncRoot);
    console.log(`claude-session [${profile.slug}]: ${JSON.stringify(heartbeat)}`);
    console.log(`claude-session [${profile.slug}]: judgement route now is ${route.route}: ${route.reason}`);
    return;
  }

  const event = args.includes("--start") ? "start" : args.includes("--end") ? "end" : null;
  const by = valueAfter(args, "--by") ?? "claude-code";
  if (event === null) {
    console.error("usage: claude-session --profile <slug> (--start | --end | --show) [--by claude-code:<model>]");
    process.exit(2);
  }
  if (by !== "claude-code" && !INSTRUMENT.test(by)) {
    console.error(`claude-session: --by must name the session as claude-code:<model>, got "${by}"`);
    process.exit(2);
  }
  const heartbeat: SessionHeartbeat = { at: new Date().toISOString(), event, by };
  await writeFileAtomic(join(syncRoot, SESSION_FILE), `${JSON.stringify(heartbeat, null, 2)}\n`);
  console.log(`claude-session [${profile.slug}]: sitting ${event} recorded at ${heartbeat.at} by ${by}`);
}

main().catch((err: unknown) => {
  console.error("claude-session failed:", err);
  process.exit(1);
});
