// A cache for the expensive reads, with two backends and one rule.
//
// ## What was measured before this was written
//
// The board was assumed to be slow because it reads 1340 evaluation files.
// Measured on the workstation, warm:
//
//   GET /api/jobs               334ms   (1340 files, 4.6 MB of JSON)
//   GET /api/raw                583ms   (2188 files)
//   GET /api/analytics          236ms
//   GET /api/autopilot            3ms
//   GET /api/auto-applications    9ms
//   GET /api/reminders          229ms
//
// About 800ms of server work, not ten seconds. The ten seconds seen on a cold
// load is the operating system reading several thousand files off disk for the
// first time, plus the client rendering 1340 table rows. **On this machine a
// cache is worth several hundred milliseconds, not the thing it looked like.**
//
// It is worth more on the Pi, which is where it matters: the same few thousand
// files come off an SD card rather than an SSD, and the Pi is the host everybody
// else will be reading from. That has not been measured, because the Pi was
// unreachable when this was written. It should be, before anything more is built
// on this.
//
// ## Two backends, and the honest position on which is doing the work
//
// The default is in-process memory, and for a single server process it collects
// nearly all of the benefit. Redis is available because it was asked for and
// because it earns its place the moment any of three things is true: a second
// process reads the same data, the cache should survive a restart, or something
// genuinely shared needs to live somewhere — persisting the sign-in throttle,
// which is currently a `Map` cleared by every restart.
//
// Be clear about the limit of the persistence argument here specifically: a
// nightly run writes new evaluations, which changes the fingerprint, which
// invalidates the entry anyway. Redis does not save the first load after a
// scrape. It saves the first load after a *restart with no scrape*.
//
// ## The rule
//
// **A cache failure is a cache miss, never an error and never an empty result.**
//
// This is the same distinction `storage.ts` exists to protect. If Redis is down,
// unreachable, or returns nonsense, the caller reads through to the filesystem
// and the request succeeds. What must never happen is a cache miss being served
// as "there is nothing there", because zero roles reads as a quiet week — the
// failure shape six open issues on this repository already share.

import "./env.js";
import { createClient, type RedisClientType } from "redis";

export interface Cache {
  /** The cached value, or null for a miss. Never throws. */
  get(key: string): Promise<string | null>;
  /** Store a value. Never throws; a failed write is simply a future miss. */
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** What this is, for the startup banner. */
  describe(): string;
}

/**
 * In-process, and the default.
 *
 * Bounded by entry count rather than by bytes. The entries are per profile and
 * per fingerprint, so the natural size is small — a handful of profiles times
 * however many times the pipeline has written since the process started — and
 * the bound exists to stop a pathological write loop growing it without limit
 * rather than to manage memory carefully.
 */
class MemoryCache implements Cache {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();
  private readonly limit = 64;

  async get(key: string): Promise<string | null> {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (hit.expiresAt < Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return hit.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    // Oldest-first eviction. Map preserves insertion order, so the first key is
    // the least recently written.
    if (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  describe(): string {
    return "in-process memory";
  }
}

/**
 * Redis, when `REDIS_URL` is set.
 *
 * Connects lazily and fails soft in every direction. A Redis that is down must
 * cost a few milliseconds and a log line, never a request.
 */
class RedisCache implements Cache {
  private client: RedisClientType | null = null;
  private connecting: Promise<void> | null = null;
  private broken = false;
  /**
   * Where reads and writes go when Redis is not answering.
   *
   * Measured, because the first version of this did not have it and the numbers
   * are the argument: with `REDIS_URL` pointing at nothing, every request fell
   * through to the filesystem and the board went back to 360ms — configuring
   * Redis and then losing it left the process *slower* than never configuring it
   * at all, which is a trap rather than a degradation.
   *
   * Falling back to memory means an unreachable Redis costs exactly what having
   * no Redis costs, which is the correct floor.
   */
  private readonly fallback = new MemoryCache();

  constructor(private readonly url: string) {}

  private async connect(): Promise<RedisClientType | null> {
    if (this.broken) return null;
    if (this.client?.isReady) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        const client: RedisClientType = createClient({
          url: this.url,
          socket: {
            // Give up rather than retrying forever. A cache that spends the
            // request budget reconnecting is worse than no cache.
            connectTimeout: 1500,
            reconnectStrategy: (retries) => (retries > 3 ? false : Math.min(retries * 200, 600)),
          },
        });
        // node-redis emits `error` on the client; an unhandled one takes the
        // process down, which would mean a cache outage killing the server.
        client.on("error", (err) => {
          if (!this.broken) {
            console.warn(`[cache] redis error, falling back to reading through: ${String(err)}`);
          }
        });
        await client.connect();
        this.client = client;
      })().catch((err) => {
        console.warn(`[cache] redis unavailable at ${this.url}, reading through: ${String(err)}`);
        this.broken = true;
      });
    }
    await this.connecting;
    this.connecting = null;
    return this.client?.isReady ? this.client : null;
  }

  async get(key: string): Promise<string | null> {
    try {
      const client = await this.connect();
      if (!client) return this.fallback.get(key);
      const value = await client.get(key);
      return typeof value === "string" ? value : null;
    } catch {
      return this.fallback.get(key);
    }
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      const client = await this.connect();
      if (!client) {
        await this.fallback.set(key, value, ttlSeconds);
        return;
      }
      await client.set(key, value, { EX: ttlSeconds });
    } catch {
      // A failed write is a future miss on Redis, so keep it in memory instead.
      await this.fallback.set(key, value, ttlSeconds);
    }
  }

  describe(): string {
    return this.broken
      ? `redis at ${this.url} (unreachable, using memory instead)`
      : `redis at ${this.url}`;
  }
}

let instance: Cache | null = null;

/**
 * The cache this process uses.
 *
 * Absent `REDIS_URL` means memory, which is a working configuration rather than
 * a degraded one — the same shape as the pipeline running without a model. There
 * is no arrangement in which the absence of Redis stops anything.
 */
export function cache(): Cache {
  if (instance) return instance;
  const url = (process.env.REDIS_URL ?? "").trim();
  instance = url === "" ? new MemoryCache() : new RedisCache(url);
  return instance;
}

/**
 * Read through the cache, or compute and store.
 *
 * Not what the board uses since 14 October 2026: a cache of strings parses its
 * value again on every hit, which for the evaluations was a 37 MB parse per
 * request on the Pi. `dir-index.ts` holds the parsed records instead.
 *
 * `key` must include a fingerprint of the underlying data. A key that does not
 * change when the data changes is a cache that serves yesterday's board, and
 * that failure is invisible: the numbers look plausible, they are just old.
 */
export async function cached<T>(
  key: string,
  ttlSeconds: number,
  compute: () => Promise<T>,
): Promise<T> {
  const hit = await cache().get(key);
  if (hit !== null) {
    try {
      return JSON.parse(hit) as T;
    } catch {
      // A corrupt entry is a miss, not a failure. Fall through and recompute.
    }
  }
  const value = await compute();
  await cache().set(key, JSON.stringify(value), ttlSeconds);
  return value;
}
