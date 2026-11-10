// Repository-level locations. Per-profile paths (raw ads, jobs, resumes, queue,
// Source of Truth) are resolved by profile.ts instead, so nothing here assumes a
// single job search.

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The checkout itself. Never redirected.
 *
 * `schema/` ships with the repository, so it is found here even when the data
 * has been pointed somewhere else.
 */
export const REPO_ROOT = resolve(here, "..", "..");

/**
 * Where `profiles/` and `sync/` are read from.
 *
 * Normally the repository root, derived from this file's own location rather
 * than from cwd, so a script behaves the same run from anywhere.
 *
 * `SEEKER_ROOT` moves it, and the server honours the same variable with the same
 * meaning. That agreement is the whole point: the server spawns these scripts,
 * and a server reading one tree while the script it spawned writes another is a
 * dashboard showing an evaluation that is not the one on disk. There would be no
 * error — both halves would work perfectly, on different data.
 *
 * **It must point at a directory that already exists**, for the reason the
 * server gives at its own copy of this check: creating one silently turns a
 * typo into a run that scrapes nothing, finds nothing, and reports a quiet
 * night.
 */
export const ROOT = resolveRoot();

function resolveRoot(): string {
  const override = (process.env.SEEKER_ROOT ?? "").trim();
  if (override === "") return REPO_ROOT;
  const resolved = resolve(override);
  if (!existsSync(resolved)) {
    throw new Error(
      `SEEKER_ROOT is set to ${resolved}, which does not exist. Refusing to run: creating it ` +
        `would mean a pipeline that reads an empty profiles directory and writes into a tree ` +
        `nobody is looking at, which is indistinguishable from a night with no roles on it.`,
    );
  }
  return resolved;
}

export const SYNC_DIR = join(ROOT, "sync");
export const PROFILES_DIR = join(ROOT, "profiles");
// REPO_ROOT, not ROOT: the schema ships with the code, exactly as the server
// resolves dashboard/dist and mcp/seeker-mcp.mjs against its own checkout.
export const SCHEMA_FILE = join(REPO_ROOT, "schema", "job.schema.json");
