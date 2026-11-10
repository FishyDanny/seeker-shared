// The second backend, and nothing reads from it yet.
//
// `docs/storage.md` records the decision (PostgreSQL, 20 August 2026) and the
// sequence, and the sequence is the part that matters:
//
//   4. Dual-read and compare for a week, serving the filesystem answer and
//      logging every disagreement. Only then dual-write. Writing to both first
//      corrupts the new store while the old one still looks fine, and the
//      comparison that would have caught it never runs.
//
// This file is step 4's other half. It holds a projection of the regenerable
// artefacts and can answer questions about them, and **nothing in the serving
// path consults it**. `dual-read.ts` compares its answers against the
// filesystem's and counts where they differ; the filesystem's answer is what a
// request gets, every time, for as long as this lasts.
//
// ## What may live here, and what may not
//
// Only the derived, queryable, regenerable set. `docs/storage.md` lists it and
// the list is not negotiable from this side: evaluations, raw ads, the queue,
// liveness, applyability. Everything here can be rebuilt by a re-scrape and a
// re-score, which is the property that makes a migration bug cost time rather
// than evidence.
//
// **`USER.md`, the submission ledger, the operator-owned files and the rendered
// PDFs must never be projected into this**, for the reasons that file gives one
// by one. There is deliberately no table for any of them and none may be added
// here without changing that document first.
//
// ## Availability is a third answer
//
// The rule `storage.ts` exists for applies with more force here, because this
// store is a container that can simply not be running: **an empty result and an
// unavailable store are different answers and must never be returned as the
// same value.** Every function below returns `null` for unavailable and an
// empty array for genuinely empty, and `dual-read.ts` counts those separately
// rather than scoring an unreachable database as agreement or as disagreement.
// A week of "0 disagreements" produced by a database nobody started is exactly
// the vacuous pass this repository keeps shipping.

import { Pool, type PoolClient } from "pg";

/** One evaluation, in the shape the comparison cares about. */
export interface StoredEvaluation {
  id: string;
  slug: string;
  fitness_score: number;
  status: string;
  company: string;
  job_title: string;
  scored_by: string | null;
  evaluated_at: string | null;
  /** Block ids cited, sorted, so two orderings are not a disagreement. */
  blocks: string[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS evaluations (
  slug          text    NOT NULL,
  id            text    NOT NULL,
  fitness_score integer NOT NULL,
  status        text    NOT NULL,
  company       text    NOT NULL,
  job_title     text    NOT NULL,
  scored_by     text,
  evaluated_at  text,
  blocks        text[]  NOT NULL DEFAULT '{}',
  imported_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, id)
);
CREATE INDEX IF NOT EXISTS evaluations_slug_score ON evaluations (slug, fitness_score DESC);
`;

let pool: Pool | null = null;

/**
 * The connection string, or nothing.
 *
 * Absent means this whole file is inert, which is the state every host is in
 * until somebody deliberately starts the container. Same shape as `REDIS_URL`
 * and `SEEKER_DIGEST_COMMAND`: unset is off, and off says so rather than
 * failing in a way that reads as empty.
 */
export function storeUrl(): string | null {
  const raw = (process.env.SEEKER_STORE_URL ?? "").trim();
  return raw === "" ? null : raw;
}

function getPool(): Pool | null {
  const url = storeUrl();
  if (url === null) return null;
  if (pool === null) {
    pool = new Pool({
      connectionString: url,
      // Short, because nothing waits on this: a slow store must degrade to
      // "not compared" quickly rather than hold up the run that is comparing.
      connectionTimeoutMillis: 4000,
      max: 4,
    });
    // A pool error with no listener takes the process down, and this process is
    // the server. An unreachable store may not kill the thing serving the
    // filesystem's answers.
    pool.on("error", (err) => {
      console.error(`[store] pool error: ${err.message}`);
    });
  }
  return pool;
}

async function withClient<T>(work: (c: PoolClient) => Promise<T>): Promise<T | null> {
  const p = getPool();
  if (p === null) return null;
  let client: PoolClient;
  try {
    client = await p.connect();
  } catch (err) {
    console.error(`[store] unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  try {
    return await work(client);
  } catch (err) {
    console.error(`[store] query failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    client.release();
  }
}

/** Create the tables if they are not there. Returns false when unavailable. */
export async function ensureSchema(): Promise<boolean> {
  const done = await withClient(async (c) => {
    await c.query(SCHEMA);
    return true;
  });
  return done === true;
}

/**
 * Replace this profile's projection wholesale.
 *
 * Wholesale rather than incremental, because a projection that drifts is worse
 * than one that is rebuilt: an incremental importer that misses a deletion
 * leaves a role in the store that the filesystem no longer has, and the
 * comparison then reports a disagreement that is an artefact of the importer
 * rather than of the migration. Rebuilding is cheap while this is read-only.
 *
 * Returns the number written, or null when the store is unavailable.
 */
export async function replaceEvaluations(
  slug: string,
  rows: StoredEvaluation[],
): Promise<number | null> {
  return withClient(async (c) => {
    await c.query("BEGIN");
    try {
      await c.query("DELETE FROM evaluations WHERE slug = $1", [slug]);
      for (const r of rows) {
        await c.query(
          `INSERT INTO evaluations
             (slug, id, fitness_score, status, company, job_title, scored_by, evaluated_at, blocks)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            slug,
            r.id,
            r.fitness_score,
            r.status,
            r.company,
            r.job_title,
            r.scored_by,
            r.evaluated_at,
            r.blocks,
          ],
        );
      }
      await c.query("COMMIT");
      return rows.length;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    }
  });
}

/**
 * Every evaluation this store holds for a profile, keyed by id.
 *
 * Returns null when the store is unavailable and an empty map when it is
 * reachable and holds nothing. The caller must not merge those.
 */
export async function readEvaluations(
  slug: string,
): Promise<Map<string, StoredEvaluation> | null> {
  return withClient(async (c) => {
    const res = await c.query(
      `SELECT id, slug, fitness_score, status, company, job_title, scored_by, evaluated_at, blocks
         FROM evaluations WHERE slug = $1`,
      [slug],
    );
    const out = new Map<string, StoredEvaluation>();
    for (const row of res.rows as StoredEvaluation[]) {
      out.set(row.id, { ...row, blocks: [...(row.blocks ?? [])].sort() });
    }
    return out;
  });
}

/** Close the pool. For a command that should exit rather than hang. */
export async function closeStore(): Promise<void> {
  if (pool !== null) {
    await pool.end().catch(() => undefined);
    pool = null;
  }
}
