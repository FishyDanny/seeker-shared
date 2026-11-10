// Profile resolution for the backend. Mirrors pipeline/src/profile.ts, but the
// server only needs the on-disk locations and a display label — it never runs a
// scrape or a pre-filter, so it does not parse the full search config.

import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StorageUnavailableError } from "./storage.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// server/src -> project root is two levels up.
/**
 * The checkout itself. Never redirected.
 *
 * Distinct from `ROOT` below, which is where the *data* lives and which
 * `SEEKER_ROOT` can move. Code and assets shipped with the repository —
 * `mcp/seeker-mcp.mjs`, `dashboard/dist` — are found here, because pointing the
 * data at a scratch directory must not make the dashboard bundle unfindable.
 */
export const REPO_ROOT = resolve(__dirname, "..", "..");

/**
 * Where `profiles/`, `sync/` and `config/` are read from.
 *
 * Normally the repository root, derived from this file's own location rather
 * than from cwd, so the server behaves the same started from anywhere.
 *
 * `SEEKER_ROOT` points it somewhere else, and exists for exactly one caller: the
 * test fixtures. The suites previously required moving `config/users.json` aside
 * by hand — the fixture refuses to run when it exists, correctly, because a
 * fixture that overwrote it would delete people's logins to prove that logins
 * work. The consequence was that the tests could not run on any host that was
 * actually being used, which is every host that matters, and running them meant
 * a five-step manual dance where a crash in the middle lost the account file.
 *
 * **It must point at a directory that already exists.** Creating one silently
 * would mean a typo in a deployment producing a server that starts cleanly,
 * finds no accounts, and serves the first-run page to whoever arrives — the
 * bootstrap-hijack the one-time code exists to prevent. Refusing to start is the
 * correct response to not knowing where the data is.
 */
export const ROOT = resolveRoot();

function resolveRoot(): string {
  const override = (process.env.SEEKER_ROOT ?? "").trim();
  if (override === "") return REPO_ROOT;
  const resolved = resolve(override);
  if (!existsSync(resolved)) {
    throw new Error(
      `SEEKER_ROOT is set to ${resolved}, which does not exist. Refusing to start: creating it ` +
        `would mean serving an install with no accounts and no profiles, which looks identical ` +
        `to a fresh one and hands first-run account creation to whoever arrives.`,
    );
  }
  return resolved;
}
const PROFILES_DIR = join(ROOT, "profiles");
const SYNC_DIR = join(ROOT, "sync");

export interface ProfileDirs {
  slug: string;
  /**
   * sync/<slug> itself.
   *
   * Added for the autopilot view, which reads several files that have no
   * business each earning their own field here — a pause switch, a submission
   * ledger, a directory of run reports. Named paths are right for the files the
   * server writes; a root is right for a reader that reads whatever is there.
   */
  syncRoot: string;
  rawDir: string;
  jobsDir: string;
  resumesDir: string;
  queueFile: string;
  statusFile: string;
  correspondenceFile: string;
  actionsFile: string;
  metaFile: string;
  /** sync/<slug>/cover-letters — generated letters and their rendered PDFs. */
  coverLettersDir: string;
  /** sync/<slug>/cover-letter-edits.json — this server is its only writer. */
  coverLetterEditsFile: string;
  /**
   * profiles/<slug>/resume-variants. Note this sits under profiles/, not sync/:
   * variants are authored input alongside USER.md, not pipeline output.
   */
  variantsDir: string;
  /** sync/<slug>/contacts — one discovery report per role. Pipeline output. */
  contactsDir: string;
  /**
   * sync/<slug>/contact-state.json — this server is its only writer.
   *
   * Kept apart from the reports for the same reason cover-letter edits are kept
   * apart from the generated letter: a report is regenerated whenever discovery
   * runs, and a confirmed address or a hand-typed one must survive that.
   */
  contactStateFile: string;
  /** sync/<slug>/apply-answers.json — this server is its only writer. */
  applyAnswersFile: string;
  /** sync/<slug>/apply-plans — pipeline output, one fill plan per role. */
  applyPlansDir: string;
  /**
   * sync/<slug>/apply-authorisations.json — this server is its only writer.
   *
   * Kept apart from the plans for the reason contact-state.json is kept apart
   * from the contact reports: a plan is regenerated whenever the form or the
   * answers change, and the operator's decision to apply must survive that
   * without silently transferring to content they never read.
   */
  applyAuthorisationsFile: string;
  /**
   * sync/<slug>/apply-accounts.json — this server is its only writer.
   *
   * Which ATS the operator has a login on, and under what username. No password
   * and no field for one; see docs/auto-apply.md.
   */
  applyAccountsFile: string;
}

export interface ProfileSummary {
  slug: string;
  /**
   * What to call this profile in the UI — a person's name, not an identifier.
   *
   * Separate from the slug because the slug is a path component and a query
   * parameter: it stays lowercase and filesystem-safe whatever the display name
   * does. Defaults to the slug, so a profile that never sets one still renders.
   */
  name: string;
  label: string;
}

/**
 * `profiles/<slug>` itself.
 *
 * `ProfileDirs` names the paths the server reads and writes individually; this
 * is for the one caller that wants the directory rather than a file in it - the
 * export, which copies whatever authored input is there rather than a list this
 * file would have to keep in step.
 *
 * Validated the same way, because it is the same untrusted slug.
 */
export function profileRoot(slug: string): string {
  if (!SLUG_PATTERN.test(slug)) throw new Error(`invalid profile slug: ${slug}`);
  return join(PROFILES_DIR, slug);
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * Map a slug to its directories.
 *
 * The slug reaches this from a query parameter, so it is validated against a
 * strict pattern before touching the filesystem — an unchecked value here would
 * be a path traversal straight out of the sync directory.
 */
export function profileDirs(slug: string): ProfileDirs | null {
  if (!SLUG_PATTERN.test(slug)) return null;

  const syncRoot = join(SYNC_DIR, slug);
  const rel = resolve(syncRoot);
  if (!rel.startsWith(resolve(SYNC_DIR))) return null;

  return {
    slug,
    syncRoot,
    rawDir: join(syncRoot, "raw"),
    jobsDir: join(syncRoot, "jobs"),
    resumesDir: join(syncRoot, "resumes"),
    queueFile: join(syncRoot, "queue.json"),
    statusFile: join(syncRoot, "status-overrides.json"),
    correspondenceFile: join(syncRoot, "correspondence.json"),
    actionsFile: join(syncRoot, "actions.json"),
    metaFile: join(syncRoot, "job-meta.json"),
    coverLettersDir: join(syncRoot, "cover-letters"),
    coverLetterEditsFile: join(syncRoot, "cover-letter-edits.json"),
    variantsDir: join(PROFILES_DIR, slug, "resume-variants"),
    contactsDir: join(syncRoot, "contacts"),
    contactStateFile: join(syncRoot, "contact-state.json"),
    applyAnswersFile: join(syncRoot, "apply-answers.json"),
    applyPlansDir: join(syncRoot, "apply-plans"),
    applyAuthorisationsFile: join(syncRoot, "apply-authorisations.json"),
    applyAccountsFile: join(syncRoot, "apply-accounts.json"),
  };
}

export async function listProfiles(): Promise<ProfileSummary[]> {
  let names: string[];
  try {
    const entries = await readdir(PROFILES_DIR, { withFileTypes: true });
    names = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (err) {
    // An install with no profiles yet is a real state, and it is what a fresh
    // checkout looks like: the directory is absent and the answer is none.
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    // Anything else is the directory being there and unreadable — a bind mount
    // that did not attach is the case that actually happens. Returning [] made
    // that indistinguishable from "this account owns no profiles", which is the
    // empty state every new person legitimately sees, so nobody would look
    // further. This is the same reasoning as storage.ts and is written here
    // rather than imported to keep this module free of dependencies on the
    // things that depend on it.
    throw new StorageUnavailableError("filesystem", "the profiles directory", err);
  }

  const out: ProfileSummary[] = [];
  for (const slug of names) {
    let name = slug;
    let label = slug;
    try {
      const raw = JSON.parse(
        await readFile(join(PROFILES_DIR, slug, "search.json"), "utf8"),
      ) as { name?: unknown; label?: unknown };
      if (typeof raw.name === "string" && raw.name.trim() !== "") name = raw.name.trim();
      if (typeof raw.label === "string" && raw.label.trim() !== "") label = raw.label;
    } catch {
      // A profile without a readable search.json still lists under its slug.
    }
    out.push({ slug, name, label });
  }
  return out;
}

/** The profile used when a request does not name one. */
export async function defaultProfile(): Promise<string> {
  const profiles = await listProfiles();
  if (profiles.some((p) => p.slug === "danny")) return "danny";
  return profiles[0]?.slug ?? "danny";
}
