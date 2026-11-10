// A lockfile that names its holder.
//
// The autopilot ran from two timers with nothing between them, and after a
// systemd Persistent= catch-up both could run for one profile at once. The
// ledger's duplicate check reads and then appends, so two runs could both see
// "not applied" and both send. This is the lock between them.
//
// O_EXCL (`wx`) is the atomic claim: the open succeeds for exactly one process.
// The file body says who holds it and since when, so the second run's refusal
// can name the first rather than say "busy". A lock older than `staleAfterMs`
// is taken over -- a crashed run must not stop every later one -- and the
// takeover is reported through `onStale`, never silent, because a lock that
// went stale means a run that died and somebody should know.
//
// MIRRORED: pipeline/src/apply/file-lock.ts and server/src/file-lock.ts are byte-identical.
// server/test/file-lock-drift.test.ts asserts it; edit both or neither.

import { open, readFile, rename, stat, unlink, utimes } from "node:fs/promises";
import { hostname } from "node:os";

export interface LockOptions {
  /** How old a lock may be before it is presumed abandoned. */
  staleAfterMs: number;
  /** Written into the file so a refusal can name who holds it. */
  holder: string;
  /** Called with a sentence when a stale lock is taken over. */
  onStale?: (message: string) => void;
  /**
   * How long to keep trying while somebody else holds it, in milliseconds.
   * Zero (the default) refuses at once, which is what the autopilot wants: a
   * second run must not queue up behind the first and send a second batch.
   * A ledger append waits, because two appends in a row is the normal case.
   */
  waitMs?: number;
}

export interface HeldLock {
  release(): Promise<void>;
}

/** Who holds a lock, as its file says. */
export interface LockHolder {
  holder: string;
  since: string;
}

export class LockHeldError extends Error {
  constructor(
    readonly path: string,
    readonly holder: string,
    readonly since: string,
  ) {
    super(`${path} is held by ${holder} since ${since}`);
    this.name = "LockHeldError";
  }
}

interface LockBody {
  holder: string;
  host: string;
  pid: number;
  startedAt: string;
}

function isCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === code;
}

async function readBody(path: string): Promise<LockBody | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<LockBody>;
    return {
      holder: typeof parsed.holder === "string" ? parsed.holder : "unknown",
      host: typeof parsed.host === "string" ? parsed.host : "unknown",
      pid: typeof parsed.pid === "number" ? parsed.pid : 0,
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "unknown",
    };
  } catch {
    return null;
  }
}

/**
 * Who holds `path`, without taking it. Null when nobody does, or when the lock
 * is older than `staleAfterMs` -- the next `acquireLock` would take that one
 * over, so it holds nothing.
 *
 * For a process that must not take the lock itself but has to answer for it:
 * the server, which spawns the run that will take it, refuses a button while
 * another process holds it. Looking is not claiming, so the answer can be stale
 * by the time anything acts on it; the claim is still the only guarantee.
 */
export async function peekLock(path: string, staleAfterMs: number): Promise<LockHolder | null> {
  let ageMs: number;
  try {
    ageMs = Date.now() - (await stat(path)).mtimeMs;
  } catch (err) {
    if (isCode(err, "ENOENT")) return null;
    throw err;
  }
  if (ageMs >= staleAfterMs) return null;
  const body = await readBody(path);
  return { holder: body?.holder ?? "unknown", since: body?.startedAt ?? "unknown" };
}

/**
 * Claim `path`, or throw LockHeldError naming who has it.
 *
 * The takeover of a stale lock is itself done by claiming a fresh file under
 * a temporary name and renaming it over the old one, so two processes that
 * both find the same stale lock cannot both believe they took it: rename is
 * atomic and only one of them wrote the body that ends up there. The winner
 * re-reads and checks the body is its own.
 */
export async function acquireLock(path: string, options: LockOptions): Promise<HeldLock> {
  const deadline = Date.now() + (options.waitMs ?? 0);
  for (;;) {
    try {
      return await claim(path, options);
    } catch (err) {
      if (!(err instanceof LockHeldError) || Date.now() >= deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function claim(path: string, options: LockOptions): Promise<HeldLock> {
  const body: LockBody = {
    holder: options.holder,
    host: hostname(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  const text = JSON.stringify(body, null, 2);

  try {
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(text, "utf8");
    } finally {
      await handle.close();
    }
    return held(path, body, options);
  } catch (err) {
    if (!isCode(err, "EEXIST")) throw err;
  }

  const existing = await readBody(path);
  let ageMs = 0;
  try {
    ageMs = Date.now() - (await stat(path)).mtimeMs;
  } catch (err) {
    // Gone between the failed open and the stat: the holder released. Try once
    // more from the top.
    if (isCode(err, "ENOENT")) return claim(path, options);
    throw err;
  }

  if (ageMs < options.staleAfterMs) {
    throw new LockHeldError(path, existing?.holder ?? "unknown", existing?.startedAt ?? "unknown");
  }

  // Stale. Move the dead lock AWAY first: only one process's rename of the
  // same file succeeds, the other gets ENOENT, so two runs that both found it
  // stale cannot both believe they took it (rename-over-then-verify could be
  // won by both, in turn). Then claim with wx as normal.
  const stale = `${path}.stale.${process.pid}.${Math.random().toString(16).slice(2)}`;
  try {
    await rename(path, stale);
  } catch (err) {
    if (isCode(err, "ENOENT")) return claim(path, options);
    throw err;
  }
  await unlink(stale).catch(() => undefined);
  const handle = await open(path, "wx").catch((err: unknown) => {
    if (isCode(err, "EEXIST")) return null;
    throw err;
  });
  if (handle === null) {
    const now = await readBody(path);
    throw new LockHeldError(path, now?.holder ?? "unknown", now?.startedAt ?? "unknown");
  }
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
  options.onStale?.(
    `took over a stale lock at ${path}: held by ${existing?.holder ?? "unknown"} on ` +
      `${existing?.host ?? "unknown"} since ${existing?.startedAt ?? "unknown"}, ` +
      `${Math.round(ageMs / 60_000)} minutes old. That run did not release it.`,
  );
  return held(path, body, options);
}

/**
 * The handle for a lock we hold. Its mtime is refreshed at a quarter of the
 * stale bound for as long as it is held, so a long legitimate run -- fifteen
 * applications at up to 25 minutes apart is over three hours -- is never
 * mistaken for a dead one and taken over underneath.
 */
function held(path: string, body: LockBody, options: LockOptions): HeldLock {
  const every = Math.max(1000, Math.floor(options.staleAfterMs / 4));
  const timer = setInterval(() => {
    const now = new Date();
    utimes(path, now, now).catch(() => undefined);
  }, every);
  timer.unref?.();
  return {
    release: async () => {
      clearInterval(timer);
      await release(path, body);
    },
  };
}

/** Remove the lock, but only if it is still ours. */
async function release(path: string, ours: LockBody): Promise<void> {
  const now = await readBody(path);
  if (now === null) return;
  if (now.pid !== ours.pid || now.startedAt !== ours.startedAt) return;
  try {
    await unlink(path);
  } catch (err) {
    if (!isCode(err, "ENOENT")) throw err;
  }
}
