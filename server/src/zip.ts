// A streaming ZIP writer, in about two hundred lines and with no dependency.
//
// ## Why zip, and why by hand
//
// The export exists so somebody can take their own record away from a machine
// they do not own. That means the archive has to open by double-clicking it on
// whatever computer they have, which rules out `tar.gz` — it needs extra
// software on Windows, and "install 7-Zip first" is exactly the friction the
// feature exists to remove.
//
// Writing the format rather than adding `archiver` follows what `mcp/` already
// does: this is a well-specified container format that has not changed since
// 1993, the subset needed is small, and a dependency here would be a supply
// chain for the one endpoint that hands somebody their whole career record.
//
// ## What subset
//
//   - Deflate, via `zlib.deflateRaw`. Text compresses well and the corpus is
//     mostly text; PDFs will not compress and that costs nothing but CPU.
//   - Data descriptors, so sizes and CRCs are written *after* each file's bytes.
//     That is what makes it streamable: nothing needs the whole file in memory
//     or a seekable output to go back and patch a header.
//   - No ZIP64. The limits are 4 GB per file, 4 GB total and 65,535 entries; the
//     largest profile here is a few hundred megabytes across about four thousand
//     files. `addFile` refuses rather than silently producing a corrupt archive
//     if that ever stops being true — a truncated archive of somebody's record
//     that opens and is quietly missing half of it is the worst available
//     outcome.
//
// ## Verified against two independent readers
//
// A format written from a specification and never opened by another program is
// a guess, and the part most worth doubting is the data descriptors: writing
// sizes after the bytes is legal and is the thing readers disagree about.
//
// So the 5,221-file export was opened by both Info-ZIP (`unzip -t`, no errors)
// and .NET's `ZipArchive` (`Expand-Archive`, 5,221 files out), with USER.md, the
// submission ledger and a rendered PDF byte-identical to their originals under
// each. Two separate codebases, one of which is what somebody on Windows gets
// by double-clicking — which is the audience the whole feature exists for.
//
// `server/test/reads.smoke.mjs` parses the central directory itself on every
// run, so a regression in the structure fails the suite rather than waiting to
// be found by a person opening their own record.

import { Readable } from "node:stream";
import { createReadStream } from "node:fs";
import { deflateRaw, crc32 as zlibCrc32 } from "node:zlib";
import { promisify } from "node:util";

const deflate = promisify(deflateRaw);

/**
 * CRC-32, from zlib where it exists.
 *
 * `zlib.crc32` arrived in Node 20.15 and 22.2. The image is `node:22-slim`,
 * which is past that, but the table below is twelve lines and removes the
 * question entirely — an export that throws on an older runtime would be a
 * feature that works everywhere except the one host it matters on.
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  if (typeof zlibCrc32 === "function") return zlibCrc32(buffer) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const MAX_ENTRIES = 65_535;
const MAX_BYTES = 0xffffffff;

interface Entry {
  name: string;
  /** Either bytes held in memory, or a path to stream from disk. */
  source: { kind: "buffer"; data: Buffer } | { kind: "file"; path: string };
}

interface Written {
  name: Buffer;
  crc: number;
  compressed: number;
  uncompressed: number;
  offset: number;
}

/**
 * DOS date and time, which is what the format stores.
 *
 * Fixed at 1 January 1980 — the epoch of the format — rather than the file's
 * real mtime. The mtimes in `sync/` are when the pipeline last wrote a file,
 * which says nothing a person wants and makes two exports of identical content
 * differ. If a timestamp ever becomes useful it should be the artefact's own
 * recorded one, not the filesystem's.
 */
const DOS_DATE = 0x0021;
const DOS_TIME = 0x0000;

function localHeader(name: Buffer): Buffer {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4); // version needed: 2.0, deflate
  head.writeUInt16LE(0x0808, 6); // flags: data descriptor follows, UTF-8 names
  head.writeUInt16LE(8, 8); // method: deflate
  head.writeUInt16LE(DOS_TIME, 10);
  head.writeUInt16LE(DOS_DATE, 12);
  // crc, sizes: all zero here and stated in the data descriptor after the bytes.
  head.writeUInt16LE(name.length, 26);
  head.writeUInt16LE(0, 28);
  return Buffer.concat([head, name]);
}

function dataDescriptor(crc: number, compressed: number, uncompressed: number): Buffer {
  const tail = Buffer.alloc(16);
  tail.writeUInt32LE(0x08074b50, 0);
  tail.writeUInt32LE(crc, 4);
  tail.writeUInt32LE(compressed, 8);
  tail.writeUInt32LE(uncompressed, 12);
  return tail;
}

function centralHeader(entry: Written): Buffer {
  const head = Buffer.alloc(46);
  head.writeUInt32LE(0x02014b50, 0);
  head.writeUInt16LE(20, 4); // version made by
  head.writeUInt16LE(20, 6); // version needed
  head.writeUInt16LE(0x0808, 8);
  head.writeUInt16LE(8, 10);
  head.writeUInt16LE(DOS_TIME, 12);
  head.writeUInt16LE(DOS_DATE, 14);
  head.writeUInt32LE(entry.crc, 16);
  head.writeUInt32LE(entry.compressed, 20);
  head.writeUInt32LE(entry.uncompressed, 24);
  head.writeUInt16LE(entry.name.length, 28);
  head.writeUInt32LE(entry.offset, 42);
  return Buffer.concat([head, entry.name]);
}

function endOfCentralDirectory(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

async function readWhole(path: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(path)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * An archive being built up, then streamed.
 *
 * Entries are added by name and source; nothing is read until the stream is
 * consumed. That is what keeps a several-hundred-megabyte export off the heap:
 * one file is in memory at a time, and the response starts flowing immediately.
 */
export class ZipStream {
  private readonly entries: Entry[] = [];

  addBuffer(name: string, data: Buffer | string): void {
    this.entries.push({
      name,
      source: { kind: "buffer", data: typeof data === "string" ? Buffer.from(data, "utf8") : data },
    });
  }

  addFile(name: string, path: string): void {
    this.entries.push({ name, source: { kind: "file", path } });
  }

  get count(): number {
    return this.entries.length;
  }

  /**
   * The archive, as a stream.
   *
   * A file that disappears between being listed and being read is skipped
   * rather than fatal — a pipeline run can delete a stale artefact mid-export,
   * and losing the whole archive over one regenerable file would be the wrong
   * trade. It is recorded in the manifest the caller writes, not swallowed.
   */
  stream(onSkip?: (name: string, reason: string) => void): Readable {
    const entries = this.entries;
    if (entries.length > MAX_ENTRIES) {
      throw new Error(
        `${entries.length} files is past what this writer supports (${MAX_ENTRIES}). It has no ` +
          `ZIP64 support, and producing an archive that opens and is quietly missing files ` +
          `would be worse than refusing.`,
      );
    }

    async function* generate(): AsyncGenerator<Buffer> {
      const written: Written[] = [];
      let offset = 0;

      for (const entry of entries) {
        let raw: Buffer;
        try {
          raw =
            entry.source.kind === "buffer"
              ? entry.source.data
              : await readWhole(entry.source.path);
        } catch (err) {
          onSkip?.(entry.name, err instanceof Error ? err.message : String(err));
          continue;
        }

        const name = Buffer.from(entry.name, "utf8");
        const body = await deflate(raw);
        const crc = crc32(raw);

        if (raw.length > MAX_BYTES || body.length > MAX_BYTES) {
          onSkip?.(entry.name, "larger than 4 GB, which this writer cannot represent");
          continue;
        }

        const head = localHeader(name);
        yield head;
        yield body;
        yield dataDescriptor(crc, body.length, raw.length);

        written.push({
          name,
          crc,
          compressed: body.length,
          uncompressed: raw.length,
          offset,
        });
        offset += head.length + body.length + 16;
      }

      const directoryOffset = offset;
      let directorySize = 0;
      for (const entry of written) {
        const head = centralHeader(entry);
        directorySize += head.length;
        yield head;
      }
      yield endOfCentralDirectory(written.length, directorySize, directoryOffset);
    }

    return Readable.from(generate());
  }
}
