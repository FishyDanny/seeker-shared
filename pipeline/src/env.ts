// Reads the repository's .env, for the one step that needs a credential.
//
// A dependency-free loader rather than dotenv, because it is thirty lines and
// the pipeline currently has exactly one runtime dependency (playwright). Adding
// a package to read a file of `KEY=value` lines is a poor trade.
//
// The real environment always wins. A variable already set in the process is
// left alone, so a value exported in a shell, a systemd unit or a container is
// never silently overridden by a file somebody forgot was on disk — which is the
// failure mode that makes .env loaders confusing to debug.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root, from this file's location rather than from cwd. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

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
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/**
 * A required variable, or a failure that says where to put it.
 *
 * Throwing beats returning undefined here: the callers are CLI steps, and a
 * missing key should stop the step with an actionable message rather than
 * produce an empty result that reads like "no mail matched".
 */
export function requireEnv(key: string): string {
  loadEnv();
  const value = process.env[key];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${key} is not set. Put it in the repository's .env (gitignored) or export it.`);
  }
  return value;
}
