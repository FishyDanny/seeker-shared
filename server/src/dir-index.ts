// A directory of JSON records, parsed once and kept, re-read only where a file
// changed.
//
// ## What was measured before this was written (14 October 2026, on the Pi)
//
// 13,274 evaluations and 19,415 raw ads, off the Pi's SD card:
//
//   readdir                         ~20ms   each directory
//   stat every file, 64 at a time   ~120ms  jobs, ~230ms raw
//   read and parse every file       ~820ms  jobs, ~1,220ms raw
//
// The board was taking ten seconds because every request did the last line,
// for both directories, and then more on top. The old cache helped only the
// evaluations, and it held them as one 37 MB JSON string, so every hit parsed
// the whole string again.
//
// So this keeps the parsed records and, on a check, stats every file and reads
// only the ones whose size or modification time moved. A rescore in place is
// caught at the next check, which the old fingerprint (file count and the
// directory's own mtime) could not see at all, and which its two-minute TTL
// only bounded.
//
// ## The rule from storage.ts still holds
//
// A directory that cannot be listed is a StorageUnavailableError, never an
// empty index. A file that will not parse is counted as skipped, never dropped
// silently. Both are what `parseEvaluations` did before; this only stops it
// doing them 13,000 times a minute.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { StorageUnavailableError } from "./storage.js";

/** How many files are statted or read at once. Measured best on the Pi at 64. */
const CHUNK = 64;

interface Held<T> {
  mtimeMs: number;
  size: number;
  /** Null when the file was present and would not parse. */
  value: T | null;
}

export interface DirSnapshot<T> {
  /** Every record that parsed, keyed by file name without `.json`. */
  byId: ReadonlyMap<string, T>;
  /**
   * Every id with a file, parsed or not. "Has this ad been scored" is a
   * question about the file existing, and a malformed evaluation is still one.
   */
  present: ReadonlySet<string>;
  /** Changes whenever any file was added, removed or rewritten. */
  version: number;
  /** Files present but unreadable, so the caller can say so. */
  skipped: number;
}

export interface DirIndexOptions<T> {
  /** What is being read, for the storage error. */
  subject: string;
  /** Turn one file's text into a record, or null when it is not one. */
  parse: (text: string, file: string) => T | null;
  /**
   * Whether a missing directory is an empty one. True for pipeline output a new
   * profile has not produced yet (`raw/` before the first scrape); false where
   * the caller has just created the directory and its absence means something
   * is wrong.
   */
  missingIsEmpty: boolean;
  /**
   * How long a check stands before the next request makes another. A board
   * load asks for the same directory from several endpoints at once, and they
   * should share one check rather than make five.
   */
  freshMs?: number;
}

export class DirIndex<T> {
  private readonly held = new Map<string, Held<T>>();
  private version = 0;
  private checkedAt = 0;
  private last: DirSnapshot<T> | null = null;
  private inflight: Promise<DirSnapshot<T>> | null = null;

  constructor(
    private readonly dir: string,
    private readonly options: DirIndexOptions<T>,
  ) {}

  /**
   * The records as of the latest check.
   *
   * A file added or removed is seen at once: the directory's own mtime moves,
   * and that is one stat. A file rewritten in place under the same name leaves
   * the directory alone, so that is caught by the full check, which runs at
   * most every `freshMs`. The old cache had the same split with two minutes
   * on the second half.
   */
  async snapshot(): Promise<DirSnapshot<T>> {
    const freshMs = this.options.freshMs ?? 5000;
    if (this.last !== null && Date.now() - this.checkedAt < freshMs && (await this.dirMtime()) === this.dirMtimeAtCheck) {
      return this.last;
    }
    if (this.inflight !== null) return this.inflight;
    this.inflight = this.refresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private dirMtimeAtCheck = -1;

  private async dirMtime(): Promise<number> {
    try {
      return (await stat(this.dir)).mtimeMs;
    } catch {
      return -1;
    }
  }

  /** Make the next `snapshot` check the disk, after a write this process made. */
  invalidate(): void {
    this.checkedAt = 0;
  }

  private async refresh(): Promise<DirSnapshot<T>> {
    // Taken before the listing, so a file added while this runs moves the
    // mtime past it and the next request looks again.
    const dirMtime = await this.dirMtime();
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => n.endsWith(".json"));
    } catch (err) {
      if (this.options.missingIsEmpty && (err as NodeJS.ErrnoException)?.code === "ENOENT") {
        names = [];
      } else {
        throw new StorageUnavailableError("filesystem", this.options.subject, err);
      }
    }

    let changed = this.last === null;
    const present = new Set(names);
    for (const name of [...this.held.keys()]) {
      if (!present.has(name)) {
        this.held.delete(name);
        changed = true;
      }
    }

    for (let i = 0; i < names.length; i += CHUNK) {
      const batch = names.slice(i, i + CHUNK);
      const results = await Promise.all(batch.map((name) => this.check(name)));
      if (results.includes(true)) changed = true;
    }

    if (changed || this.last === null) {
      this.version += 1;
      const byId = new Map<string, T>();
      const ids = new Set<string>();
      let skipped = 0;
      for (const [name, entry] of this.held) {
        const id = name.slice(0, -5);
        ids.add(id);
        if (entry.value === null) skipped += 1;
        else byId.set(id, entry.value);
      }
      this.last = { byId, present: ids, version: this.version, skipped };
    }
    this.checkedAt = Date.now();
    this.dirMtimeAtCheck = dirMtime;
    return this.last as DirSnapshot<T>;
  }

  /** Re-read one file if it moved. True when the held set changed. */
  private async check(name: string): Promise<boolean> {
    const full = join(this.dir, name);
    let info: { mtimeMs: number; size: number };
    try {
      info = await stat(full);
    } catch {
      // Gone between the listing and the stat: a rename or a cleanup.
      return this.held.delete(name);
    }
    const prior = this.held.get(name);
    if (prior !== undefined && prior.mtimeMs === info.mtimeMs && prior.size === info.size) return false;
    let value: T | null = null;
    try {
      value = this.options.parse(await readFile(full, "utf8"), name);
      if (value === null) console.warn(`[index] skipping invalid file: ${name}`);
    } catch (err) {
      // Usually a file caught mid-write. Its mtime will move when the write
      // finishes, and the next check reads it again.
      console.warn(`[index] failed to parse ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.held.set(name, { mtimeMs: info.mtimeMs, size: info.size, value });
    return true;
  }
}
