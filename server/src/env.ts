// Reads the repository's .env, so the server sees the same variables the
// pipeline and Docker Compose do.
//
// ## Why this exists
//
// Compose reads `.env` from its project directory and passes the values into
// both services. A bare `cd server && npm start` did not, so the startup banner
// reported `SEEKER_SERVICE_TOKEN is NOT set` on a machine where it plainly was.
//
// That banner is load-bearing. It exists because a missing service token
// produces a run that reads every application form, refuses every authorisation
// and looks exactly like a night with no eligible roles. A banner that says NOT
// set when it is set trains whoever reads it to ignore it, which disarms the one
// signal that catches the real case.
//
// ## The real environment always wins
//
// A variable already set in the process is left alone, so a value exported in a
// shell, a systemd unit or a container is never silently overridden by a file
// somebody forgot was on disk. That is the same rule CLAUDE.md already records
// for `OPENAI_API_KEY` on the Pi, and it is why `describeSource` below can say
// which one is actually in force rather than implying the file is.
//
// Deliberately a copy of `pipeline/src/env.ts` rather than a shared package.
// Thirty lines duplicated across two independently-installable workspaces beats
// a third workspace to hold them, and the pipeline's copy has no reason to know
// this one exists.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root, from this file's location rather than from cwd. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Which keys `.env` supplied, so the banner can say where a value came from. */
const fromFile = new Set<string>();

let loaded = false;

/**
 * Merge `.env` into `process.env` for keys that are not already set.
 *
 * Idempotent, and silent when the file is absent: a machine that sets its
 * variables some other way is a normal machine, not a misconfigured one.
 */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;

  let text: string;
  try {
    text = readFileSync(join(ROOT, ".env"), "utf8");
  } catch {
    return;
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    // Only the first `=` splits, so a value containing one survives intact.
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
      fromFile.add(key);
    }
  }
}

/**
 * Where a variable's value came from, for the startup banner.
 *
 * "Set" alone is not enough on a host with three ways to set something. When the
 * autopilot is refused and somebody is working out why, the useful sentence is
 * which of the three won.
 */
export function describeSource(key: string): string {
  loadEnv();
  const value = process.env[key];
  if (value === undefined || value.trim() === "") return "not set";
  return fromFile.has(key) ? "set, from .env" : "set, from the environment";
}

// Loaded on import, and this is the part that has to be right.
//
// `auth.ts` reads SEEKER_SESSION_SECRET at module scope, and several modules
// capture their configuration the same way. ES module imports are hoisted and
// evaluated before any statement in the importing module's body, so calling
// `loadEnv()` from the top of `index.ts` would run *after* auth.ts had already
// decided what it saw. Every module that reads a variable at module scope
// therefore imports this one, and this line is what makes that import mean
// something.
loadEnv();
