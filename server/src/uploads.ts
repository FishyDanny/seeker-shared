// Documents somebody uploads about themselves, and what may be done with them.
//
// Almost always an existing resume. Somebody who already has one has already
// written down their own career once, and asking them to type it all again into
// a form is the single largest reason setting this up feels like work.
//
// ## The rule this file exists to hold
//
// An upload is **evidence to transcribe from, never a source to generate from.**
// Guardrail 1 says a claim must trace to a block in USER.md, and that is
// untouched: nothing here becomes a resume bullet, a letter sentence or a form
// answer. What an upload can do is sit in front of the person and their model
// while USER.md gets written, so the facts move across once, deliberately, with
// them watching.
//
// A fact that is only in an upload is a fact that has not been recorded yet, and
// every generator will keep behaving as though it does not exist -- because as
// far as the guardrails are concerned, it does not.
//
// ## Text, and being honest about not having it
//
// A resume is usually a PDF. `pdftotext` from poppler-utils does the extraction,
// and where it is absent or produces nothing the file is still stored and the
// text is reported as **unavailable with a reason** rather than as empty.
//
// That distinction is the whole of it. An empty string reads downstream as "this
// document says nothing", which is a claim about the document; "could not be
// read" is a claim about the reader, and only the second one is true. The same
// shape as `unchecked` on a liveness verdict, and for the same reason.

import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { profileRoot } from "./profiles.js";

const execFileAsync = promisify(execFile);

/** Where they live. Beside the profile, because they are about that person. */
function uploadDir(slug: string): string {
  return join(profileRoot(slug), "uploads");
}

/**
 * What may be uploaded.
 *
 * A short allowlist rather than a blocklist, and checked on the extension the
 * file will be written with rather than on whatever the browser claimed. Nothing
 * here is executed or rendered — the file is read as bytes and, at most, handed
 * to `pdftotext` — but a directory inside `profiles/` that accepts arbitrary
 * names is a directory somebody will eventually serve.
 */
const ALLOWED = new Map<string, string>([
  [".pdf", "application/pdf"],
  [".txt", "text/plain"],
  [".md", "text/markdown"],
]);

/** 8 MB. A resume is under 500 KB; this is loose enough not to argue with. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/**
 * Files one profile may hold. A resume, a transcript and a few letters is
 * five; twenty is room to be untidy. Counted from the directory each time,
 * because a counter kept in memory drifts from what is on disk.
 */
export const MAX_UPLOADS_PER_PROFILE = 20;

/** How long pdftotext may take. A resume is under a second; a hostile PDF is not. */
const PDF_TEXT_TIMEOUT_MS = 20_000;

/**
 * Whether the bytes are what the extension says.
 *
 * The extension decides the name; this decides whether the content is allowed
 * to carry it. A .pdf that does not start with %PDF- is not a PDF, whatever it
 * was called. A .txt or .md must decode as UTF-8 and hold no control
 * characters other than tab, newline and return -- a zip or an executable
 * renamed to .txt fails both.
 */
export function bytesMatchType(ext: string, bytes: Buffer): boolean {
  if (ext === ".pdf") return bytes.subarray(0, 5).toString("latin1") === "%PDF-";
  if (ext === ".txt" || ext === ".md") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return false;
    }
    return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
  }
  return false;
}

export interface UploadRecord {
  /** The stored filename, which is also its id. */
  name: string;
  bytes: number;
  uploaded_at: string;
  /** The document as text, or null when it could not be read. */
  text: string | null;
  /** Why there is no text. Null when there is. */
  unreadable: string | null;
}

/**
 * A stored name from whatever the browser sent.
 *
 * Rebuilt rather than sanitised: the extension decides the name, and the stem is
 * reduced to characters that cannot mean anything to a path. A filename from a
 * browser is attacker-controlled in the general case, and this directory sits
 * inside `profiles/`, next to the one file the whole system's honesty rests on.
 */
export function safeUploadName(original: string): string | null {
  const ext = extname(original).toLowerCase();
  if (!ALLOWED.has(ext)) return null;
  const stem = original
    .slice(0, original.length - ext.length)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${stem === "" ? "document" : stem}${ext}`;
}

/**
 * The text of one stored file.
 *
 * Never throws. Every failure comes back as a reason, because the caller's job
 * is to say what happened rather than to fail — and "this host has no PDF
 * reader" and "this PDF is a scanned image" need different next moves from the
 * person, and neither is "the document is empty".
 */
async function extractText(path: string): Promise<{ text: string | null; unreadable: string | null }> {
  const ext = extname(path).toLowerCase();

  if (ext === ".txt" || ext === ".md") {
    try {
      return { text: await readFile(path, "utf8"), unreadable: null };
    } catch (err) {
      return { text: null, unreadable: `could not be read (${String(err)})` };
    }
  }

  if (ext === ".pdf") {
    try {
      // `-layout` keeps columns apart. A resume with a sidebar comes out as
      // interleaved nonsense without it, which is worse than useless: it looks
      // like text and says the wrong things.
      const { stdout } = await execFileAsync("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], {
        maxBuffer: 12 * 1024 * 1024,
        timeout: PDF_TEXT_TIMEOUT_MS,
      });
      const text = stdout.trim();
      if (text === "") {
        return {
          text: null,
          unreadable:
            "no text in the PDF. It is most likely a scan or an image export — " +
            "paste the text instead, or export it again from the program that made it.",
        };
      }
      return { text, unreadable: null };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return {
        text: null,
        unreadable:
          code === "ENOENT"
            ? "this host has no PDF reader installed (pdftotext), so the file is stored but " +
              "cannot be read. Upload a .txt or .md instead, or paste the text."
            : `could not be read (${String(err)})`,
      };
    }
  }

  return { text: null, unreadable: `unsupported file type: ${ext}` };
}

// Extraction is cached per path on (size, mtime). It used to re-run pdftotext
// on every file on every GET, which is a process per document per page load.
const textCache = new Map<string, { key: string; text: string | null; unreadable: string | null }>();

function info_mtime_size(size: number, mtime: string): string {
  return `${size}:${mtime}`;
}

async function extractTextCached(
  path: string,
  key: string,
): Promise<{ text: string | null; unreadable: string | null }> {
  const hit = textCache.get(path);
  if (hit !== undefined && hit.key === key) return { text: hit.text, unreadable: hit.unreadable };
  const fresh = await extractText(path);
  textCache.set(path, { key, ...fresh });
  return fresh;
}

export async function listUploads(slug: string): Promise<UploadRecord[]> {
  const dir = uploadDir(slug);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    // No directory means nothing uploaded, which is an ordinary state and not
    // an error worth reporting as one.
    return [];
  }

  const out: UploadRecord[] = [];
  for (const name of names.sort()) {
    if (!ALLOWED.has(extname(name).toLowerCase())) continue;
    const path = join(dir, name);
    let size = 0;
    let when = new Date(0).toISOString();
    try {
      const info = await stat(path);
      size = info.size;
      when = info.mtime.toISOString();
    } catch {
      continue;
    }
    const { text, unreadable } = await extractTextCached(path, info_mtime_size(size, when));
    out.push({ name, bytes: size, uploaded_at: when, text, unreadable });
  }
  return out;
}

export type UploadProblem = "bad_type" | "too_big" | "quota" | "write_failed";

export async function saveUpload(
  slug: string,
  originalName: string,
  bytes: Buffer,
): Promise<{ ok: true; record: UploadRecord } | { ok: false; problem: UploadProblem }> {
  const name = safeUploadName(originalName);
  if (name === null) return { ok: false, problem: "bad_type" };
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return { ok: false, problem: "too_big" };
  if (!bytesMatchType(extname(name).toLowerCase(), bytes)) return { ok: false, problem: "bad_type" };

  const dir = uploadDir(slug);
  // The quota counts what is on disk right now, not including the file this
  // upload would replace.
  let existing: string[] = [];
  try {
    existing = (await readdir(dir)).filter((n) => ALLOWED.has(extname(n).toLowerCase()) && n !== name);
  } catch {
    existing = [];
  }
  if (existing.length >= MAX_UPLOADS_PER_PROFILE) return { ok: false, problem: "quota" };

  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), bytes);
  } catch {
    return { ok: false, problem: "write_failed" };
  }

  const path = join(dir, name);
  const { text, unreadable } = await extractText(path);
  return {
    ok: true,
    record: {
      name,
      bytes: bytes.byteLength,
      uploaded_at: new Date().toISOString(),
      text,
      unreadable,
    },
  };
}

export async function deleteUpload(slug: string, name: string): Promise<boolean> {
  // Re-derived rather than trusted. The name arrives from a request, and this
  // is the one function here that removes something.
  const safe = safeUploadName(name);
  if (safe === null || safe !== name) return false;
  try {
    await unlink(join(uploadDir(slug), safe));
    return true;
  } catch {
    return false;
  }
}
