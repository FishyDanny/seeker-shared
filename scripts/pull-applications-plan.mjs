// What pulling an application pack into the vault does, apart from doing it.
//
// Kept apart from pull-applications.mjs, which talks to the server and writes to
// disk, so the rules can be tested without either. Everything here is pure: it
// takes names, hashes and days and answers with names.
//
// The pack the Pi makes is a pipeline artefact and may be made again. The folder
// it is pulled into is his: he edits the notes, he renames things, he puts his
// own files beside them. So the rules are written from that side:
//
//   - a file that is not in the folder is written as itself;
//   - a file the folder already holds with the same bytes is left alone;
//   - a file the folder holds with other bytes is his, and is NEVER overwritten:
//     the pack's copy is written beside it as "<name> (Seeker <day>).<ext>",
//     numbered if that is taken too;
//   - the one exception is a file this pull wrote and he has not touched since:
//     the record holds the sha256 of every file the pull wrote, and a file whose
//     bytes on disk still equal that hash is the pull's own and is REPLACED by
//     the remade pack's version. A file the record does not know (hand-placed,
//     or written before the record kept hashes) is his;
//   - a pack goes in Applications/<Company>/, the first one pulled for a company;
//     when that folder already holds another job id's pack (per the record) the
//     pack goes in Applications/<Company>/<Role>/, so two advertisements never
//     share a JD.txt;
//   - a file name the server sends that could leave the vault, or that Windows
//     would read as something else (a device name, a trailing dot, a drive
//     prefix, an invisible character), is refused by name and never tidied into a
//     different one. A company or role is made a folder name: what Windows
//     refuses, invisible characters and stray dots are taken out, and only a name
//     that is nothing once that is done (or a device name, or one holding an
//     escape) is refused;
//   - a pack whose paths would pass the Windows limit is skipped by name before
//     anything is downloaded.
//
// `companyKey` is a copy of the one in pipeline/src/apply/ledger.ts, because this
// file runs under plain node and ledger.ts is TypeScript. A third copy of a rule
// that decides which folder an application goes into is exactly the kind of copy
// that drifts, so pipeline/test/pull-applications.test.ts holds this one to the
// original, name for name and suffix for suffix.

import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

// --- the employer key (mirrors ledger.ts) -------------------------------------------------

/** Legal and trading suffixes that are not part of an employer's identity. Mirrors `COMPANY_NOISE`. */
export const COMPANY_NOISE = [
  "pty ltd",
  "pty limited",
  "pty",
  "proprietary limited",
  "limited",
  "ltd",
  "incorporated",
  "inc",
  "llc",
  "plc",
  "group of companies",
  "australia and new zealand",
  "australia new zealand",
  "anz",
  "aust",
  "australia",
  "au",
];

/** Collapse to the comparable core of a name. Mirrors `squash`. */
function squash(value) {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The employer key. Mirrors `companyKey`: suffixes come off repeatedly, and
 * stripping stops before it would empty the name.
 *
 * @param {string} company
 * @returns {string}
 */
export function companyKey(company) {
  let key = squash(company);
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of COMPANY_NOISE) {
      if (key.endsWith(` ${suffix}`)) {
        const shortened = key.slice(0, -(suffix.length + 1)).trim();
        if (shortened !== "") {
          key = shortened;
          changed = true;
        }
      }
    }
  }
  return key;
}

// --- names -----------------------------------------------------------------------------

/** Names Windows reserves for devices, with or without an extension. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9²³¹]|lpt[0-9²³¹])$/i;

/** The pack's own record and the mark of a run in progress are never documents. */
const PACK_RECORDS = new Set(["pack.json", "pending.json"]);

const MAX_FOLDER_LENGTH = 120;
const MAX_FILE_LENGTH = 200;

/** @param {string} name */
function isDeviceName(name) {
  const stem = (name.split(".")[0] ?? "").replace(/ +$/, "");
  return DEVICE_NAME.test(stem);
}

/**
 * Why a name cannot be a single path segment here, or null when it can. The one
 * rule for folders and files; a folder is tidied first (`folderFor`), a file is
 * taken as the server sent it or refused.
 *
 * @param {unknown} name
 * @param {number} maxLength
 * @returns {string | null}
 */
function segmentProblem(name, maxLength) {
  if (typeof name !== "string") return "it is not text";
  if (name.trim() === "") return "it is empty";
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return "it holds a control or invisible character";
  if (/[\\/]/.test(name)) return "it holds a path separator";
  if (/[<>:"|?*]/.test(name)) return "it holds a character Windows does not allow in a name";
  if (name.startsWith(".")) return "it starts with a dot";
  if (name.includes("..")) return "it holds '..'";
  if (/[. ]$/.test(name)) return "it ends in a dot or a space";
  if (name !== name.trim()) return "it starts or ends with a space";
  if (isDeviceName(name)) return "it is a name Windows reserves for a device";
  if (name.length > maxLength) return `it is longer than ${maxLength} characters`;
  return null;
}

/**
 * Why a file name from the server cannot be written into a folder, or null.
 *
 * @param {unknown} name
 * @returns {string | null}
 */
export function fileNameProblem(name) {
  const problem = segmentProblem(name, MAX_FILE_LENGTH);
  if (problem !== null) return problem;
  if (PACK_RECORDS.has(String(name).toLowerCase())) return "it is the pack's own record, not a document";
  return null;
}

/**
 * A company or role as a folder name: what Windows refuses taken out, and so are
 * the characters that print as nothing (zero-width, bidirectional and other
 * format characters, line separators, C1 controls), which an ad can carry and
 * which would make two names that look alike different folders. A run of dots
 * becomes one dot and dots and spaces are trimmed from both ends, so ".NET
 * Solutions" is "NET Solutions" and nothing is a hidden folder or "..".
 *
 * The C0 controls (an escape, a newline, NUL) are left in, so they are refused
 * rather than quietly lost: a name with one in it is not a name.
 *
 * @param {unknown} company
 * @returns {string}
 */
function tidyFolder(company) {
  return String(company ?? "")
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/[\p{Cf}\p{Zl}\p{Zp}\u0080-\u009f]/gu, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s]+|[.\s]+$/g, "");
}

/**
 * The folder a company's pack goes into: an existing one whose name has the same
 * employer key (or is the company as written, in any case), else the company as
 * written with `<>:"/\|?*` removed. Throws when the company cannot be a folder
 * name at all (empty, `..`, a device name, a control character).
 *
 * @param {string[]} existing  The folder names already in the vault.
 * @param {string} company
 * @returns {string}
 */
export function folderFor(existing, company) {
  // A hidden folder (.obsidian, .trash) is the vault's own, whatever a company is called.
  const names = [...existing].filter((n) => typeof n === "string" && !n.startsWith(".")).sort((a, b) => a.localeCompare(b));
  const asWritten = tidyFolder(company);
  if (asWritten !== "") {
    const exact = names.find((n) => n.toLowerCase() === asWritten.toLowerCase());
    if (exact !== undefined) return exact;
  }
  const key = companyKey(String(company ?? ""));
  if (key !== "") {
    const same = names.find((n) => companyKey(n) === key);
    if (same !== undefined) return same;
  }
  const problem = segmentProblem(asWritten, MAX_FOLDER_LENGTH);
  if (problem !== null) throw new Error(`the company name ${printable(company)} cannot be a folder here: ${problem}`);
  return asWritten;
}

/**
 * The folders a recorded `folder` names, from the company folder down: one name,
 * or a company folder and a role folder. Null when it is anything else.
 *
 * Laxer than a name the server sends: the company folder may be one of his own
 * that `folderFor` found on his disk, and a record that refused it would stop
 * every later run. What it still refuses is a name that is not one folder
 * (empty, `.`, `..`, a separator, a drive colon, a control character).
 *
 * @param {unknown} folder
 * @returns {string[] | null}
 */
export function folderPath(folder) {
  if (typeof folder !== "string") return null;
  const parts = folder.split("/");
  if (parts.length < 1 || parts.length > 2) return null;
  for (const part of parts) {
    if (part.trim() === "" || part === "." || part === "..") return null;
    if (/[\u0000-\u001f\u007f\\:*?"<>|]/.test(part) || part.startsWith(".")) return null;
  }
  return parts;
}

/** The longest a role's folder name is let to be; a title can run to a paragraph. */
const MAX_ROLE_FOLDER = 80;

/**
 * The folder for a role inside a company's folder, when the company's folder
 * already holds another advertisement's pack: the role as written with what
 * Windows refuses removed (the company's rules, and a title cut to 80
 * characters), and if another pack in that company folder already has that
 * name, with the end of this pack's job id on it. Throws when the role cannot be
 * a folder name at all.
 *
 * A job id is unique to its pack, so the last candidate cannot be taken: two
 * advertisements never share a folder, and so never a `JD.txt`.
 *
 * @param {string} role
 * @param {string} id
 * @param {Iterable<string>} taken  The role folders other packs already have, in this company folder.
 * @returns {string}
 */
export function roleFolderFor(role, id, taken) {
  let base = tidyFolder(role);
  if (base.length > MAX_ROLE_FOLDER) base = base.slice(0, MAX_ROLE_FOLDER).replace(/[. ]+$/, "");
  const problem = segmentProblem(base, MAX_FOLDER_LENGTH);
  if (problem !== null) throw new Error(`the role name ${printable(role)} cannot be a folder here: ${problem}`);
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const candidates = [base, `${base} (${id.slice(-8)})`, `${base.slice(0, Math.max(0, 200 - id.length - 3)).replace(/[. ]+$/, "")} (${id})`.trim()];
  for (const candidate of candidates) {
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error(`there is no free folder name for ${id} beside the packs already in its company folder`);
}

/**
 * Whether two folder names are one employer's folder: the same name in any case,
 * or the same employer key. A folder he renamed after a pull ("RecordPoint Pty
 * Ltd" to "RecordPoint") is still the folder that holds the pack recorded under
 * the old name.
 *
 * @param {string} recorded
 * @param {string} current
 * @returns {boolean}
 */
function sameCompanyFolder(recorded, current) {
  if (recorded.toLowerCase() === current.toLowerCase()) return true;
  const key = companyKey(recorded);
  return key !== "" && key === companyKey(current);
}

/**
 * Where a pack goes under Applications: `[company]`, or `[company, role]`.
 *
 *   - A pack that was pulled before stays where it was: the company folder, or
 *     the role folder it was given. A remake never moves a pack, and the first
 *     role at an employer keeps the company folder however many follow.
 *   - A pack that is new goes in the company folder, unless that folder is
 *     taken, when it goes in a folder of its own for the role inside it. It is
 *     taken when it already holds another job id's pack (per the record), and
 *     when it is there and the record has no pack in it: that one is his own,
 *     made by hand for an application, perhaps for another role at the same
 *     employer, and two roles never share a folder or a `JD.txt` (final review
 *     D, M5, 22 October 2026; until then his folder took the first pack beside
 *     his files).
 *
 * `existing` is the folders in Applications, `packs` the record's entries.
 * Throws when the company or role cannot be a folder name.
 *
 * @param {{ existing: string[], packs: Record<string, { folder: string }>, id: string, company: string, role: string }} input
 * @returns {string[]}
 */
export function placeFor({ existing, packs, id, company, role }) {
  const earlier = Object.hasOwn(packs, id) ? folderPath(packs[id].folder) : null;
  let top;
  const recordedTop = earlier === null ? undefined : earlier[0];
  const stillThere = recordedTop === undefined ? undefined : existing.find((n) => n.toLowerCase() === recordedTop.toLowerCase());
  if (stillThere !== undefined) top = stillThere;
  else top = folderFor(existing, company);

  if (earlier !== null) return earlier.length === 2 ? [top, earlier[1]] : [top];

  /** @type {string[]} */
  const roleFolders = [];
  let held = false;
  for (const [other, entry] of Object.entries(packs)) {
    if (other === id) continue;
    const there = folderPath(entry.folder);
    if (there === null || !sameCompanyFolder(there[0], top)) continue;
    held = true;
    if (there[1] !== undefined) roleFolders.push(there[1]);
  }
  const hisOwn = existing.some((n) => n.toLowerCase() === top.toLowerCase());
  return held || hisOwn ? [top, roleFolderFor(role, id, roleFolders)] : [top];
}

/**
 * Whether `path` is a file or folder strictly inside `root`.
 *
 * @param {string} root
 * @param {string} path
 * @returns {boolean}
 */
export function insideDirectory(root, path) {
  const rel = relative(resolve(root), resolve(path));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return true;
}

/** What Windows allows of a path without long-path support, less the terminating NUL. */
const WINDOWS_PATH_LIMIT = 259;

/** The longest tag a beside copy takes: " (Seeker 2026-10-18 999)". */
const BESIDE_ROOM = 24;

/**
 * Why a pack cannot be written under `folderPath` because a path would pass the
 * Windows limit, or null. The longest name is checked with room for the tag a
 * beside copy takes, so a pack that fits today cannot fail on a later pull. A
 * pack that cannot be written is skipped whole and by name; the alternative is
 * the first write that is too long failing after the shorter files are written,
 * and failing again on every later run.
 *
 * @param {string} folderPath
 * @param {string[]} names
 * @returns {string | null}
 */
export function pathTooLong(folderPath, names) {
  const longest = names.reduce((a, n) => (n.length > a.length ? n : a), "");
  const worst = folderPath.length + 1 + longest.length + BESIDE_ROOM;
  if (worst <= WINDOWS_PATH_LIMIT) return null;
  return `its longest path would be ${worst} characters, past the ${WINDOWS_PATH_LIMIT} Windows allows (the folder ${printable(folderPath, 90)} and a file name of ${longest.length}). Shorten the company or role name on the server, or keep the vault nearer the drive root`;
}

/**
 * A warning for SEEKER_URL when the access token would cross the network in
 * clear: plain http to a host that is not this machine, not on the tailnet
 * (100.64.0.0/10) and not a bare host name such as the default `seeker-host`, which
 * is only reached over the tailnet or the home network by name. Never a refusal:
 * it is how the dashboard is served today.
 *
 * @param {string} url
 * @returns {string | null}
 */
export function plainHttpWarning(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return null;
  if (!host.includes(".") && !host.startsWith("[")) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4 !== null) {
    const first = Number(v4[1]);
    const second = Number(v4[2]);
    if (first === 127 || (first === 100 && second >= 64 && second <= 127)) return null;
  }
  return `SEEKER_URL is plain http to ${printable(host, 80)}, so the access token crosses the network unencrypted. Use https, or reach the Pi over Tailscale.`;
}

/**
 * Text from the server made safe to print: a terminal escape, a newline or any
 * other control character becomes "?", and a long name is cut. An employer
 * chooses what its company is called, and a terminal obeys what it is sent.
 *
 * @param {unknown} text
 * @param {number} [max]
 * @returns {string}
 */
export function printable(text, max = 120) {
  const clean = String(text ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

// --- what to write ----------------------------------------------------------------------

/**
 * @typedef {{ name: string, sha256: string }} HashedFile
 * @typedef {{ name: string, as: string, action: "new" | "replace" | "beside" | "same" }} FilePlan
 */

/** @param {string} text @returns {string} */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Decide, for each file of a pack, what happens to it. `onDisk` maps the names
 * the folder holds to the sha256 of their bytes. Names are compared without
 * regard to case, because the vault is on Windows: "jd.txt" and "JD.txt" are one
 * file there, and writing one over the other is overwriting.
 *
 *   new      not in the folder: written as `as` (the name itself)
 *   replace  in the folder with other bytes, but they are the bytes this pull
 *            wrote (`known`) and nobody has touched: written over it, as `as`
 *   beside   in the folder with other bytes that are his: written as `as`, a new name
 *   same     in the folder already with these bytes, as `as`: nothing to write
 *
 * `known` maps the names this pull wrote for this pack to the sha256 it wrote.
 * A file is the pull's own, and replaceable, only while its bytes still equal
 * that hash; a name `known` does not hold (hand-placed, or written before
 * hashes were kept) is his however it got there.
 *
 * @param {HashedFile[]} files
 * @param {Map<string, string>} onDisk
 * @param {string} day  `YYYY-MM-DD`, the day the pull runs.
 * @param {Map<string, string>} [known]
 * @returns {FilePlan[]}
 */
export function planFiles(files, onDisk, day, known = new Map()) {
  /** @type {Map<string, { name: string, sha256: string, planned: boolean }>} */
  const holders = new Map();
  for (const [name, sha256] of onDisk) holders.set(name.toLowerCase(), { name, sha256, planned: false });
  const wrote = new Map([...known].map(([name, sha256]) => [name.toLowerCase(), sha256]));
  /** @param {{ name: string, sha256: string, planned: boolean }} holder */
  const untouched = (holder) => !holder.planned && wrote.get(holder.name.toLowerCase()) === holder.sha256;

  /** @type {FilePlan[]} */
  const plan = [];
  for (const file of files) {
    const there = holders.get(file.name.toLowerCase());
    if (there === undefined) {
      holders.set(file.name.toLowerCase(), { name: file.name, sha256: file.sha256, planned: true });
      plan.push({ name: file.name, as: file.name, action: "new" });
      continue;
    }
    if (there.sha256 === file.sha256) {
      plan.push({ name: file.name, as: there.name, action: "same" });
      continue;
    }
    if (untouched(there)) {
      there.sha256 = file.sha256;
      there.planned = true;
      plan.push({ name: file.name, as: there.name, action: "replace" });
      continue;
    }
    const dot = file.name.lastIndexOf(".");
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : "";

    // These bytes may already sit beside his file from an earlier pull, under
    // another day's tag. A remade pack that changed nothing about this file
    // must not put another copy next to the first.
    const aliasName = new RegExp(`^${escapeRegExp(base)} \\(Seeker \\d{4}-\\d{2}-\\d{2}(?: \\d+)?\\)${escapeRegExp(ext)}$`, "i");
    const earlier = [...holders.values()].find((h) => h.sha256 === file.sha256 && aliasName.test(h.name));
    if (earlier !== undefined) {
      plan.push({ name: file.name, as: earlier.name, action: "same" });
      continue;
    }

    let placed = false;
    for (let n = 1; n <= 999 && !placed; n += 1) {
      const candidate = `${base} (Seeker ${n === 1 ? day : `${day} ${n}`})${ext}`;
      const held = holders.get(candidate.toLowerCase());
      if (held === undefined) {
        holders.set(candidate.toLowerCase(), { name: candidate, sha256: file.sha256, planned: true });
        plan.push({ name: file.name, as: candidate, action: "beside" });
        placed = true;
      } else if (held.sha256 === file.sha256) {
        plan.push({ name: file.name, as: held.name, action: "same" });
        placed = true;
      } else if (untouched(held)) {
        // An earlier pull's beside copy, still as it was written: this one's replacement.
        held.sha256 = file.sha256;
        held.planned = true;
        plan.push({ name: file.name, as: held.name, action: "replace" });
        placed = true;
      }
    }
    if (!placed) throw new Error(`there are too many copies of ${printable(file.name)} beside it to name another`);
  }
  return plan;
}

/**
 * The files to write, and the name each is written as. A file already there
 * with the same bytes is not in the answer. A file of the pull's own that
 * nobody has touched is (`known`), written as itself, over the old one.
 *
 * @param {HashedFile[]} files
 * @param {Map<string, string>} onDisk
 * @param {string} day
 * @param {Map<string, string>} [known]  The sha256 of each file this pull wrote for the pack.
 * @returns {Array<{ name: string, as: string }>}
 */
export function writesFor(files, onDisk, day, known = new Map()) {
  return planFiles(files, onDisk, day, known)
    .filter((p) => p.action !== "same")
    .map(({ name, as }) => ({ name, as }));
}

/**
 * The packs to pull: any whose `made_at` is not the one recorded. A pack the Pi
 * remakes has a new `made_at`, and a remade pack must reach the vault.
 *
 * @param {Array<{ id: string, made_at: string }>} manifests
 * @param {Record<string, string>} pulled  id to the `made_at` pulled.
 * @returns {string[]}
 */
export function pending(manifests, pulled) {
  return manifests.filter((m) => !Object.hasOwn(pulled, m.id) || pulled[m.id] !== m.made_at).map((m) => m.id);
}

// --- the letter's PDF --------------------------------------------------------------------

/**
 * The PDF that goes with a letter file: the same name, `.pdf`.
 *
 * @param {string} letterName
 * @returns {string}
 */
export function letterPdfNameFor(letterName) {
  return /\.json$/i.test(letterName) ? letterName.replace(/\.json$/i, ".pdf") : `${letterName}.pdf`;
}

/**
 * Whether to render the letter's PDF here. Not when the letter is already in the
 * vault and so is a PDF of that name: pdflatex output carries a creation date, so
 * a second render never has the first one's bytes, and rendering again would put
 * a new copy beside the old one on every pull. A letter that is written (new,
 * replaced, or beside his) is rendered afresh, because the old PDF is of the old
 * letter.
 *
 * @param {{ letterAction: "new" | "replace" | "beside" | "same", pdfOnDisk: boolean }} input
 * @returns {"render" | "skip"}
 */
export function letterPdfAction({ letterAction, pdfOnDisk }) {
  return letterAction === "same" && pdfOnDisk ? "skip" : "render";
}

// --- what the server sends ---------------------------------------------------------------

/** The same pattern the server holds a job id to. */
const JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

/** No pack file is larger than this; a listing claiming more is not believed. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * @typedef {{ name: string, kind: string, bytes: number }} ListedFile
 * @typedef {{ id: string, company: string, role: string, made_at: string, files: ListedFile[] }} ListedPack
 */

/**
 * One pack from the server's list, or null when it is not one. File names are
 * not judged here: a name that cannot be written is refused with its pack by
 * name, which needs the pack's id.
 *
 * @param {unknown} raw
 * @returns {ListedPack | null}
 */
export function coerceManifest(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { id, company, role, made_at: madeAt, files } = /** @type {Record<string, unknown>} */ (raw);
  if (typeof id !== "string" || !JOB_ID.test(id)) return null;
  if (typeof company !== "string" || typeof role !== "string") return null;
  if (typeof madeAt !== "string" || Number.isNaN(Date.parse(madeAt))) return null;
  if (!Array.isArray(files)) return null;
  /** @type {ListedFile[]} */
  const listed = [];
  for (const entry of files) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const { name, kind, bytes } = /** @type {Record<string, unknown>} */ (entry);
    if (typeof name !== "string" || typeof kind !== "string") return null;
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0 || bytes > MAX_FILE_BYTES) return null;
    listed.push({ name, kind, bytes });
  }
  return { id, company, role, made_at: madeAt, files: listed };
}

// --- the record of what was pulled --------------------------------------------------------

/**
 * How a pack's letter PDF stood when it was pulled.
 *
 *   included       the pack carried it
 *   rendered       rendered here
 *   kept           already in the folder beside the letter
 *   none           the pack has no letter
 *   no-pdflatex    left out: pdflatex was not on the PATH (pulled again once it is)
 *   render-failed  pdflatex failed (pulled again, so the failure is not forgotten)
 *
 * `folder` is where the pack went, under Applications, with `/` between a
 * company folder and a role folder. `files` is the sha256 of every file the
 * pull wrote for the pack, by the name it wrote it as: what lets a later pull
 * tell its own untouched file from one he has edited.
 *
 * @typedef {"included" | "rendered" | "kept" | "none" | "no-pdflatex" | "render-failed"} LetterPdfState
 * @typedef {{ made_at: string, folder: string, pulled_on: string, letter_pdf: LetterPdfState, files: Record<string, string> }} PulledEntry
 * @typedef {{ version: 2, packs: Record<string, PulledEntry> }} PulledRecord
 */

const LETTER_PDF_STATES = ["included", "rendered", "kept", "none", "no-pdflatex", "render-failed"];

/** The format a record is written in. Version 1 had no `files`. */
export const RECORD_VERSION = 2;

/** @returns {PulledRecord} */
export function emptyRecord() {
  return { version: 2, packs: {} };
}

/**
 * The record of earlier pulls from its text. Throws when it is not one: an
 * unreadable record is not an empty one, and reading it as empty would pull
 * every pack again as if none had ever been.
 *
 * A version 1 record (written before the pull kept hashes) is read as version 2
 * with no files known, and nothing it holds is lost; the next write makes it
 * version 2. Every file in such a pack is unknown, which is to say his.
 *
 * @param {string} text
 * @returns {PulledRecord}
 */
export function parseRecord(text) {
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("it is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("it is not a record");
  const { version, packs } = /** @type {Record<string, unknown>} */ (raw);
  if (version !== 1 && version !== 2) throw new Error("it is a version this script does not know");
  if (typeof packs !== "object" || packs === null || Array.isArray(packs)) throw new Error("it has no list of packs");
  /** @type {Record<string, PulledEntry>} */
  const out = {};
  for (const [id, entry] of Object.entries(packs)) {
    const named = printable(id, 60);
    if (!JOB_ID.test(id)) throw new Error(`${named} is not a job id`);
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new Error(`the entry for ${named} is not a record`);
    const { made_at: madeAt, folder, pulled_on: pulledOn, letter_pdf: letterPdf, files } = /** @type {Record<string, unknown>} */ (entry);
    if (typeof madeAt !== "string" || typeof folder !== "string" || typeof pulledOn !== "string") throw new Error(`the entry for ${named} is incomplete`);
    if (typeof letterPdf !== "string" || !LETTER_PDF_STATES.includes(letterPdf)) throw new Error(`the entry for ${named} has an unknown letter PDF state`);
    const place = folderPath(folder);
    if (place === null) throw new Error(`the entry for ${named} has a folder that is not a folder here`);
    /** @type {Array<[string, string]>} */
    const kept = [];
    if (files === undefined && version === 1) {
      // Written before hashes were kept: nothing is known, so every file is his.
    } else if (typeof files !== "object" || files === null || Array.isArray(files)) {
      throw new Error(`the entry for ${named} has no list of files`);
    } else {
      for (const [name, sha] of Object.entries(files)) {
        if (fileNameProblem(name) !== null) throw new Error(`the entry for ${named} lists a file name that is not one here`);
        if (typeof sha !== "string" || !/^[0-9a-f]{64}$/i.test(sha)) throw new Error(`the entry for ${named} has a hash for ${printable(name, 60)} that is not a sha256`);
        kept.push([name, sha.toLowerCase()]);
      }
    }
    // fromEntries, not assignment: a file called "__proto__" is a name here, not a prototype.
    out[id] = { made_at: madeAt, folder: place.join("/"), pulled_on: pulledOn, letter_pdf: /** @type {LetterPdfState} */ (letterPdf), files: Object.fromEntries(kept) };
  }
  return { version: 2, packs: out };
}

/**
 * The `made_at` pulled for each id, as `pending` wants it. A pack whose letter
 * PDF was left out for want of pdflatex is left out of it while pdflatex is
 * here, and one whose render failed always is, so each is pulled again.
 *
 * @param {PulledRecord} record
 * @param {{ pdflatex: boolean }} state
 * @returns {Record<string, string>}
 */
export function pulledMap(record, { pdflatex }) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [id, entry] of Object.entries(record.packs)) {
    if (entry.letter_pdf === "render-failed") continue;
    if (entry.letter_pdf === "no-pdflatex" && pdflatex) continue;
    out[id] = entry.made_at;
  }
  return out;
}

// --- small helpers --------------------------------------------------------------------------

/**
 * The sha256 of some bytes, in hex.
 *
 * @param {Buffer | string} data
 * @returns {string}
 */
export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * A date as `YYYY-MM-DD` in the machine's own time zone, which is the day he
 * would call it.
 *
 * @param {Date} date
 * @returns {string}
 */
export function dayOf(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
