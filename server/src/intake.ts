// More ways to hand Seeker a document about yourself: Word files, Google Drive
// and Google Docs links, and text typed straight into a box.
//
// ## Everything becomes text before it is stored, and why
//
// `uploads.ts` stores PDF, plain text and markdown, and every reader of an
// upload -- the triage panel, `draft-blocks.ts`, the MCP tool -- knows those
// three. Teaching each of them Word would put three parsers of one format in the
// repository, and they would disagree about somebody's resume in front of them.
// So a Word file is turned into text HERE, once, and stored as `.txt` beside a
// name that says where it came from. A Drive link is fetched and stored as the
// PDF or text it turned out to be.
//
// The rule `uploads.ts` holds is untouched: an upload is evidence to transcribe
// from, never a source to generate from. Nothing here writes to USER.md.
//
// ## Fetching a link is fetching somebody else's URL, so it is narrow
//
// A server that fetches a URL a request named is a server that can be pointed at
// its own network. So a link is accepted only when its host is one of Google's
// document hosts, every redirect is followed by hand and checked against the
// same list before it is followed, the body is capped while it streams, and the
// whole fetch has a timeout. A link that leads anywhere else is refused by name.
//
// ## Not shared is a specific answer
//
// A Google link that is not shared "Anyone with the link" answers with a sign-in
// page, which is HTML. That is reported as exactly that -- what to change in
// Google's sharing dialog -- rather than as "unreadable", because only one of
// those tells somebody what to do next.

import { inflateRawSync } from "node:zlib";

// ---------------------------------------------------------------------------
// Word (.docx)
// ---------------------------------------------------------------------------

/** A .docx is a zip; the text lives in one member of it. */
const DOCUMENT_MEMBER = "word/document.xml";

/**
 * The most a single member may inflate to. A resume's document.xml is well under
 * a megabyte; this is room for a long one and a hard stop for a zip bomb.
 */
const MAX_INFLATED_BYTES = 20 * 1024 * 1024;

export type DocxProblem = "not_a_zip" | "not_word" | "too_big" | "unsupported_compression" | "corrupt";

/**
 * Read one named member out of a zip held in memory.
 *
 * Just enough of the format to find a file: the end-of-central-directory
 * record, the central directory, the local header, and deflate or stored data.
 * No ZIP64, no encryption -- a Word file uses neither, and a file that does is
 * refused rather than half-read.
 */
export function zipMember(bytes: Buffer, wanted: string): { ok: true; data: Buffer } | { ok: false; problem: DocxProblem } {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return { ok: false, problem: "not_a_zip" };

  // The end-of-central-directory record sits in the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { ok: false, problem: "corrupt" };

  const entries = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n += 1) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) {
      return { ok: false, problem: "corrupt" };
    }
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const uncompressedSize = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (name !== wanted) continue;

    if (uncompressedSize > MAX_INFLATED_BYTES) return { ok: false, problem: "too_big" };
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      return { ok: false, problem: "corrupt" };
    }
    const localName = bytes.readUInt16LE(localOffset + 26);
    const localExtra = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const end = start + compressedSize;
    if (end > bytes.length) return { ok: false, problem: "corrupt" };
    const raw = bytes.subarray(start, end);

    if (method === 0) return { ok: true, data: Buffer.from(raw) };
    if (method !== 8) return { ok: false, problem: "unsupported_compression" };
    try {
      // `maxOutputLength` is the zip-bomb stop. The declared size above can lie;
      // this cannot.
      return { ok: true, data: inflateRawSync(raw, { maxOutputLength: MAX_INFLATED_BYTES }) };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return { ok: false, problem: code === "ERR_BUFFER_TOO_LARGE" ? "too_big" : "corrupt" };
    }
  }
  return { ok: false, problem: "not_word" };
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * The visible text of a Word document's body.
 *
 * Paragraph and line breaks become newlines and tabs stay tabs, so a resume's
 * layout survives well enough for a person and a model to read the dates beside
 * the roles. Everything else in the markup is dropped. Control characters are
 * removed, because the stored file has to pass the same byte check a typed
 * `.txt` does.
 */
export function wordXmlToText(xml: string): string {
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function docxToText(bytes: Buffer): { ok: true; text: string } | { ok: false; problem: DocxProblem | "empty" } {
  const member = zipMember(bytes, DOCUMENT_MEMBER);
  if (!member.ok) return member;
  const text = wordXmlToText(member.data.toString("utf8"));
  return text === "" ? { ok: false, problem: "empty" } : { ok: true, text };
}

/** What to tell somebody whose Word file could not be read. */
export function describeDocxProblem(problem: DocxProblem | "empty"): string {
  switch (problem) {
    case "not_a_zip":
      return "That is not a Word .docx file. An older .doc file needs saving again as .docx or PDF first.";
    case "not_word":
      return "That file is a zip, but not a Word document.";
    case "too_big":
      return "That Word document is too large to read.";
    case "unsupported_compression":
      return "That Word document is saved in a way this cannot read. Save it again as .docx or PDF.";
    case "empty":
      return "That Word document has no text in it. If it is a scan, paste the text instead.";
    default:
      return "That Word document could not be read. Save it again as .docx or PDF.";
  }
}

// ---------------------------------------------------------------------------
// Google Drive and Google Docs links
// ---------------------------------------------------------------------------

export type DriveKind = "document" | "spreadsheet" | "presentation" | "file";

export interface DriveLink {
  kind: DriveKind;
  id: string;
}

export type DriveLinkProblem = "not_a_link" | "not_google" | "folder" | "no_id";

const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** Hosts a fetch may start at or be redirected to. Exact, never a suffix match on user input. */
const FETCH_HOSTS = new Set([
  "docs.google.com",
  "drive.google.com",
  "drive.usercontent.google.com",
]);

function hostAllowed(host: string): boolean {
  // googleusercontent serves Drive downloads from numbered hosts
  // (doc-0c-6k-docs.googleusercontent.com); those are Google's and are the only
  // suffix accepted, and only on a redirect Google itself issued.
  return FETCH_HOSTS.has(host) || /^[a-z0-9-]+\.googleusercontent\.com$/.test(host);
}

/** Which document a pasted Google link points at, or why it cannot be used. */
export function parseDriveLink(input: string): { ok: true; link: DriveLink } | { ok: false; problem: DriveLinkProblem } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, problem: "not_a_link" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, problem: "not_a_link" };
  const host = url.hostname.toLowerCase();
  if (host !== "docs.google.com" && host !== "drive.google.com") return { ok: false, problem: "not_google" };

  const path = url.pathname;
  if (/\/folders\//.test(path) || /\/drive\/(u\/\d+\/)?(my-drive|folders)/.test(path)) {
    return { ok: false, problem: "folder" };
  }

  const kinds: Array<[RegExp, DriveKind]> = [
    [/\/document\/(?:u\/\d+\/)?d\/([^/]+)/, "document"],
    [/\/spreadsheets\/(?:u\/\d+\/)?d\/([^/]+)/, "spreadsheet"],
    [/\/presentation\/(?:u\/\d+\/)?d\/([^/]+)/, "presentation"],
    [/\/file\/(?:u\/\d+\/)?d\/([^/]+)/, "file"],
  ];
  for (const [pattern, kind] of kinds) {
    const match = pattern.exec(path);
    if (match?.[1] !== undefined && DRIVE_ID.test(match[1])) return { ok: true, link: { kind, id: match[1] } };
  }
  // drive.google.com/open?id=... and /uc?id=...
  const id = url.searchParams.get("id");
  if (id !== null && DRIVE_ID.test(id)) return { ok: true, link: { kind: "file", id } };
  return { ok: false, problem: "no_id" };
}

export function describeDriveLinkProblem(problem: DriveLinkProblem): string {
  switch (problem) {
    case "not_a_link":
      return "That is not a link. Paste the whole address from your browser.";
    case "not_google":
      return "Only Google Drive and Google Docs links can be read. For anything else, download it and upload the file.";
    case "folder":
      return "That is a folder. Share and paste a link to each document inside it instead.";
    default:
      return "That Google link does not name a document. Open the document and copy the address from there.";
  }
}

/** Where to fetch the readable form of a document. */
export function exportUrl(link: DriveLink): string {
  const id = encodeURIComponent(link.id);
  switch (link.kind) {
    case "document":
      return `https://docs.google.com/document/d/${id}/export?format=txt`;
    case "spreadsheet":
      return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv`;
    case "presentation":
      return `https://docs.google.com/presentation/d/${id}/export/txt`;
    default:
      return `https://drive.google.com/uc?export=download&id=${id}`;
  }
}

export type FetchProblem = "not_shared" | "too_big" | "redirected_elsewhere" | "failed" | "empty";

export interface FetchedDocument {
  bytes: Buffer;
  contentType: string;
  /** The filename Google offered, when it offered one. */
  filename: string | null;
}

/** The type the fetch may use; injected so tests do not reach the network. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

function filenameFrom(disposition: string | null): string | null {
  if (disposition === null) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star?.[1] !== undefined) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      // Fall through to the plain form.
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain?.[1] ?? null;
}

/**
 * Fetch a Google document, following redirects by hand.
 *
 * Every hop is checked before it is followed. A redirect to accounts.google.com
 * is Google asking for a sign-in, which means the document is not shared for
 * viewing, and that is the answer returned.
 */
export async function fetchGoogleDocument(
  link: DriveLink,
  maxBytes: number,
  fetcher: Fetcher = fetch,
): Promise<{ ok: true; doc: FetchedDocument } | { ok: false; problem: FetchProblem; detail: string }> {
  let url = exportUrl(link);
  for (let hop = 0; hop < 6; hop += 1) {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "accounts.google.com") {
      return { ok: false, problem: "not_shared", detail: "Google asked for a sign-in" };
    }
    if (!hostAllowed(host)) {
      return { ok: false, problem: "redirected_elsewhere", detail: `redirected to ${host}` };
    }

    let response: Response;
    try {
      response = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      return { ok: false, problem: "failed", detail: String(err).slice(0, 160) };
    }

    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (next === null) return { ok: false, problem: "failed", detail: `HTTP ${response.status} with nowhere to go` };
      url = new URL(next, url).toString();
      continue;
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return { ok: false, problem: "not_shared", detail: `HTTP ${response.status}` };
    }
    if (!response.ok) return { ok: false, problem: "failed", detail: `HTTP ${response.status}` };

    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxBytes) return { ok: false, problem: "too_big", detail: `${declared} bytes` };

    // Streamed with a running count, because content-length is optional and a
    // server that omits it could otherwise hand over anything.
    const chunks: Buffer[] = [];
    let total = 0;
    if (response.body !== null) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, problem: "too_big", detail: `over ${maxBytes} bytes` };
        }
        chunks.push(Buffer.from(value));
      }
    }
    const bytes = Buffer.concat(chunks);
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

    // A sign-in page or a "request access" page. The document is private.
    if (contentType.includes("text/html")) {
      return { ok: false, problem: "not_shared", detail: "Google answered with a web page" };
    }
    if (bytes.length === 0) return { ok: false, problem: "empty", detail: "no content" };
    return {
      ok: true,
      doc: { bytes, contentType, filename: filenameFrom(response.headers.get("content-disposition")) },
    };
  }
  return { ok: false, problem: "failed", detail: "too many redirects" };
}

export function describeFetchProblem(problem: FetchProblem): string {
  switch (problem) {
    case "not_shared":
      return (
        "That document is not shared for viewing. In Google Drive, press Share, set General " +
        "access to \"Anyone with the link\" as a Viewer, and paste the link again."
      );
    case "too_big":
      return "That document is too large. Download it and upload a PDF of it instead.";
    case "redirected_elsewhere":
      return "That link led somewhere other than Google Drive, so it was not followed.";
    case "empty":
      return "That document came back empty.";
    default:
      return "Google Drive could not be reached just now. Try again in a minute.";
  }
}

/**
 * What a fetched document should be stored as: a name and bytes the upload
 * store accepts. Word files come back from Drive as .docx and are converted
 * here, like an uploaded one.
 */
export function storableFromFetched(
  link: DriveLink,
  doc: FetchedDocument,
): { ok: true; name: string; bytes: Buffer } | { ok: false; detail: string } {
  const stem = (doc.filename ?? `google-${link.kind}-${link.id.slice(0, 8)}`).replace(/\.[a-z0-9]{1,5}$/i, "");

  if (doc.bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    return { ok: true, name: `${stem}.pdf`, bytes: doc.bytes };
  }
  if (doc.bytes.readUInt32LE(0) === 0x04034b50) {
    const converted = docxToText(doc.bytes);
    if (!converted.ok) return { ok: false, detail: describeDocxProblem(converted.problem) };
    return { ok: true, name: `${stem}-from-word.txt`, bytes: Buffer.from(converted.text, "utf8") };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(doc.bytes);
  } catch {
    return {
      ok: false,
      detail: "That file is not a PDF, a Word document or text. Download it and upload a PDF instead.",
    };
  }
  // Google's text export starts with a byte-order mark; the upload store's
  // byte check would pass it, but nobody wants it at the top of a document.
  const clean = text
    .replace(/^﻿/, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (clean === "") return { ok: false, detail: "That document has no text in it." };
  return { ok: true, name: `${stem}.txt`, bytes: Buffer.from(clean, "utf8") };
}

// ---------------------------------------------------------------------------
// A note typed into a box
// ---------------------------------------------------------------------------

/** 64 KB of typing is a great deal; it keeps a note a note. */
export const MAX_NOTE_CHARS = 64 * 1024;

/**
 * A typed note as an upload: a name from its title, and clean text.
 *
 * Returned as bytes for `saveUpload`, which runs its usual checks on them. A
 * note is filed like any other document because it is one -- something the
 * person wrote about themselves, to be transcribed into their record with them
 * watching.
 */
export function noteAsUpload(title: string, text: string): { ok: true; name: string; bytes: Buffer } | { ok: false; detail: string } {
  const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (clean === "") return { ok: false, detail: "The note is empty." };
  if (clean.length > MAX_NOTE_CHARS) return { ok: false, detail: "The note is too long. Split it into two." };
  const stem = title.trim() === "" ? "note" : `note-${title.trim()}`;
  return { ok: true, name: `${stem}.txt`, bytes: Buffer.from(clean, "utf8") };
}
