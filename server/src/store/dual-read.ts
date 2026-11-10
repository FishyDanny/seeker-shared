// Step 4 of the storage migration: read both, serve the filesystem, count the
// disagreements.
//
//   npm run dual-read -- --profile danny            # import, compare, report
//   npm run dual-read -- --profile danny --compare  # compare only, import nothing
//
// `docs/storage.md` puts this before dual-write and gives the reason: writing to
// both first corrupts the new store while the old one still looks fine, and the
// comparison that would have caught it never runs. So for a week this reads from
// both and **the filesystem's answer is the only one anything acts on**.
//
// ## The three outcomes, and why "0 disagreements" is not one of them
//
// A week of clean runs is the acceptance criterion on #37, which makes it worth
// being exact about what a clean run is. There are three answers, not two:
//
//   agreed        both stores answered and said the same thing
//   disagreed     both stores answered and did not
//   not compared  one of them could not answer
//
// The third is the one that matters. A database that was never started, a
// container that stopped on Tuesday, a connection string with a typo — every one
// of them produces zero disagreements, and zero disagreements is what success
// looks like. `docs/checks.md` catalogues four shipped bugs of exactly this
// shape, and this file is the fifth place it would have happened.
//
// So a run that compared nothing says so in capitals, exits non-zero, and does
// not print a reassuring number. The denominator is printed every run.
//
// ## What is compared
//
// Evaluations only, for now: the collection the board reads, the one with the
// most rows, and the one #26's relational questions are about. Raw ads, the
// queue, liveness and applyability come next and are the same shape. Nothing
// that `docs/storage.md` lists as never moving is here, and nothing that it
// lists may be added without changing that document first.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { listDirectory } from "../storage.js";
import { profileDirs } from "../profiles.js";
import {
  closeStore,
  ensureSchema,
  readEvaluations,
  replaceEvaluations,
  storeUrl,
  type StoredEvaluation,
} from "./pg.js";

/** One field that differed, named so the report is actionable rather than a count. */
export interface Disagreement {
  id: string;
  field: string;
  filesystem: string;
  store: string;
}

export interface CompareResult {
  /** How many evaluations the filesystem holds. The denominator. */
  filesystem: number;
  /** How many the store holds, or null when it could not answer. */
  store: number | null;
  compared: number;
  agreed: number;
  disagreements: Disagreement[];
  /** Set when nothing could be compared, with the reason. */
  notCompared: string | null;
}

interface RawEvaluation {
  id?: unknown;
  fitness_score?: unknown;
  status?: unknown;
  company?: unknown;
  job_title?: unknown;
  scored_by?: unknown;
  evaluated_at?: unknown;
  source_of_truth_blocks?: unknown;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Project one evaluation file into the comparable shape.
 *
 * Deliberately a subset. Comparing every field would report a disagreement each
 * time the schema gains one, which trains the reader to ignore the report. These
 * are the fields the board renders and the ones a wrong answer would be visible
 * in.
 */
export function projectEvaluation(slug: string, raw: RawEvaluation): StoredEvaluation | null {
  if (typeof raw.id !== "string" || raw.id === "") return null;
  const blocks = Array.isArray(raw.source_of_truth_blocks)
    ? raw.source_of_truth_blocks.filter((b): b is string => typeof b === "string").sort()
    : [];
  return {
    id: raw.id,
    slug,
    fitness_score: typeof raw.fitness_score === "number" ? raw.fitness_score : 0,
    status: str(raw.status),
    company: str(raw.company),
    job_title: str(raw.job_title),
    scored_by: typeof raw.scored_by === "string" ? raw.scored_by : null,
    evaluated_at: typeof raw.evaluated_at === "string" ? raw.evaluated_at : null,
    blocks,
  };
}

/** Read the filesystem's evaluations. Throws rather than returning empty on failure. */
export async function readFilesystem(slug: string): Promise<StoredEvaluation[]> {
  const dirs = profileDirs(slug);
  if (dirs === null) throw new Error(`no such profile: ${slug}`);
  // `listDirectory` throws StorageUnavailableError rather than returning empty,
  // which is the seam's whole point and is exactly what this needs: a comparison
  // run over an unreadable directory would report every row as missing from the
  // filesystem, which is the opposite of the truth. Let it propagate.
  const entries = await listDirectory(dirs.jobsDir, `evaluations for ${slug}`, readdir);
  const out: StoredEvaluation[] = [];
  for (const name of entries.filter((n) => n.endsWith(".json"))) {
    try {
      const parsed = JSON.parse(await readFile(join(dirs.jobsDir, name), "utf8")) as RawEvaluation;
      const projected = projectEvaluation(slug, parsed);
      if (projected !== null) out.push(projected);
    } catch {
      // A single malformed file is not a store failure. It is skipped and the
      // count below is short, which is visible in the denominator.
    }
  }
  return out;
}

/** Compare one evaluation, field by field. Empty means they agree. */
export function diff(fs: StoredEvaluation, store: StoredEvaluation): Disagreement[] {
  const out: Disagreement[] = [];
  const check = (field: string, a: string, b: string): void => {
    if (a !== b) out.push({ id: fs.id, field, filesystem: a, store: b });
  };
  check("fitness_score", String(fs.fitness_score), String(store.fitness_score));
  check("status", fs.status, store.status);
  check("company", fs.company, store.company);
  check("job_title", fs.job_title, store.job_title);
  check("scored_by", fs.scored_by ?? "", store.scored_by ?? "");
  check("evaluated_at", fs.evaluated_at ?? "", store.evaluated_at ?? "");
  check("blocks", fs.blocks.join(","), store.blocks.join(","));
  return out;
}

/**
 * Compare the two stores for one profile.
 *
 * Reads the filesystem first and never writes to it. The store is read second,
 * and its unavailability is an outcome rather than a failure of the comparison.
 */
export async function compare(slug: string): Promise<CompareResult> {
  const fsRows = await readFilesystem(slug);
  const base: CompareResult = {
    filesystem: fsRows.length,
    store: null,
    compared: 0,
    agreed: 0,
    disagreements: [],
    notCompared: null,
  };

  if (storeUrl() === null) {
    return { ...base, notCompared: "SEEKER_STORE_URL is not set, so there is no second store to compare against" };
  }
  const stored = await readEvaluations(slug);
  if (stored === null) {
    return { ...base, notCompared: "the store could not be read" };
  }

  const disagreements: Disagreement[] = [];
  let agreed = 0;
  for (const row of fsRows) {
    const other = stored.get(row.id);
    if (other === undefined) {
      disagreements.push({
        id: row.id,
        field: "presence",
        filesystem: "present",
        store: "absent",
      });
      continue;
    }
    const d = diff(row, other);
    if (d.length === 0) agreed += 1;
    else disagreements.push(...d);
  }
  // The other direction, which an importer bug produces and a naive comparison
  // never looks for: a row the store has and the filesystem does not.
  const fsIds = new Set(fsRows.map((r) => r.id));
  for (const id of stored.keys()) {
    if (!fsIds.has(id)) {
      disagreements.push({ id, field: "presence", filesystem: "absent", store: "present" });
    }
  }

  return {
    filesystem: fsRows.length,
    store: stored.size,
    compared: fsRows.length,
    agreed,
    disagreements,
    notCompared: fsRows.length === 0 ? "the filesystem holds no evaluations, so nothing was compared" : null,
  };
}

/** Rebuild the store's projection from the filesystem. Never the other way. */
export async function importProfile(slug: string): Promise<number | null> {
  const rows = await readFilesystem(slug);
  if (!(await ensureSchema())) return null;
  return replaceEvaluations(slug, rows);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--profile");
  const slug = at >= 0 ? argv[at + 1] : undefined;
  if (slug === undefined) {
    console.error("usage: npm run dual-read -- --profile <slug> [--compare]");
    process.exitCode = 2;
    return;
  }

  try {
    // Not configured and configured-but-broken are different states, and only
    // the second is a problem. This runs nightly on hosts that have not started
    // the store, and a step that fails every night is a step people stop
    // reading — the same argument the digest makes about an absent transport.
    if (storeUrl() === null) {
      console.log(
        `dual-read [${slug}]: SEEKER_STORE_URL is not set on this host, so there is no ` +
          "second store yet. Nothing was imported and nothing was compared, which is the " +
          "expected state before the migration starts.",
      );
      return;
    }

    if (!argv.includes("--compare")) {
      const written = await importProfile(slug);
      if (written === null) {
        console.error(
          `dual-read [${slug}]: the store is CONFIGURED BUT UNREACHABLE, so nothing was ` +
            "imported and nothing was compared. This is NOT a clean run, and a week of " +
            "these would report zero disagreements while comparing nothing.",
        );
        process.exitCode = 1;
        return;
      }
      console.log(`dual-read [${slug}]: projected ${written} evaluation(s) into the store`);
    }

    const result = await compare(slug);
    console.log(
      `dual-read [${slug}]: filesystem ${result.filesystem}, store ` +
        `${result.store === null ? "unavailable" : result.store}, ` +
        `compared ${result.compared}, agreed ${result.agreed}, ` +
        `disagreements ${result.disagreements.length}`,
    );

    if (result.notCompared !== null) {
      // Loudly, and non-zero. A week of runs that compared nothing is a week of
      // "0 disagreements" and looks exactly like a week of success.
      console.error(`dual-read [${slug}]: NOTHING WAS COMPARED — ${result.notCompared}`);
      process.exitCode = 1;
      return;
    }

    for (const d of result.disagreements.slice(0, 20)) {
      console.log(`  ${d.id} ${d.field}: filesystem=${d.filesystem} store=${d.store}`);
    }
    if (result.disagreements.length > 20) {
      console.log(`  ... and ${result.disagreements.length - 20} more`);
    }
    if (result.disagreements.length > 0) process.exitCode = 1;
  } catch (err) {
    console.error(`dual-read [${slug}]: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    await closeStore();
  }
}

if (/[\\/]dual-read\.(ts|js)$/.test(process.argv[1] ?? "")) {
  void main();
}
