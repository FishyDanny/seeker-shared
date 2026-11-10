#!/usr/bin/env node
// Pull each finished application pack from the Pi's Seeker server into the
// Obsidian vault, at Applications/<Company>/.
//
//   SEEKER_TOKEN=seeker_pat_... npm run pull-applications
//
// The Pi cannot write to the vault, so the workstation reads the packs over HTTP
// with his personal access token. No ssh: it needs a Tailscale browser approval
// now and otherwise exits 0 having done nothing.
//
// Environment:
//   SEEKER_TOKEN         required. An access token: sign in to the dashboard, open
//                        the AI page, and press "Make a token" under "Use your own
//                        Claude". It is only ever sent as a bearer header.
//   SEEKER_URL           default http://seeker-host:8082
//   SEEKER_PROFILE       default danny
//   VAULT_APPLICATIONS   the Applications folder of your notes vault. Set it: the
//                        default is a placeholder that names no real folder.
//
// What it does, and what it never does:
//
//   - Reads GET /api/applications ({ packs, unreadable }) and pulls every pack
//     whose made_at is not the one recorded in Applications/.seeker-pulled.json.
//     A pack the Pi remakes has a new made_at and is pulled again; nothing is held
//     back. A pack the server could not read is named, never read as nothing.
//   - Writes only under VAULT_APPLICATIONS. A file that is not there is written. A
//     file the folder holds with other content is his and is NEVER overwritten: the
//     pack's copy lands beside it as "<name> (Seeker <day>).<ext>" (his edited notes).
//     The one exception is a file this pull wrote and he has not touched: the record
//     keeps the sha256 of every file written, and while a file's bytes still equal
//     that hash the remade pack's version replaces it. A file the record does not
//     know is his.
//   - Puts a pack in Applications/<Company>/, and in Applications/<Company>/<Role>/
//     when that company folder already holds another job id's pack, so two
//     advertisements never share a JD.txt. A pack never moves once pulled.
//   - Deletes nothing from the vault.
//   - Writes what the server sent byte for byte. The advertisement and the answers
//     file hold an employer's words; they are not decoded, tidied or interpreted,
//     and a name that carries a terminal escape is printed without it.
//   - Renders the letter PDF here when pdflatex is on the PATH, through the
//     pipeline's own renderer (pipeline/src/render-cover-letter.ts), because the
//     Pi has no TeX. Without it, says so and leaves the PDF out; the pack is
//     pulled again once pdflatex is there.
//   - Never prints or stores the token. A 401 on any request says how to make one
//     and ends the run. Plain http to a host that is not this machine or the
//     tailnet is warned of (never refused), because the token crosses in clear.
//
// The rules about names and files are in pull-applications-plan.mjs, and
// pipeline/test/pull-applications.test.ts holds both.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, lstat, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  coerceManifest,
  dayOf,
  emptyRecord,
  fileNameProblem,
  insideDirectory,
  letterPdfAction,
  letterPdfNameFor,
  parseRecord,
  pathTooLong,
  pending,
  placeFor,
  plainHttpWarning,
  planFiles,
  printable,
  pulledMap,
  sha256Hex,
} from "./pull-applications-plan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..");

const DEFAULT_URL = "http://seeker-host:8082";
const DEFAULT_PROFILE = "danny";
const DEFAULT_VAULT = "<your-vault>/Applications";

/** The record of what was pulled, in the vault's Applications folder. */
const RECORD_FILE = ".seeker-pulled.json";

/** A list of packs is small; anything past this is not one. */
const LIST_LIMIT = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;
const RENDER_TIMEOUT_MS = 180_000;

/**
 * @typedef {{ url: string, token: string, profile: string, vault: string }} PullConfig
 * @typedef {{ ok: boolean, pdf?: Buffer, detail: string }} LetterRendering
 * @typedef {{
 *   log?: (line: string) => void,
 *   now?: () => Date,
 *   fetch?: typeof fetch,
 *   pdflatexAvailable?: () => Promise<boolean>,
 *   renderLetter?: (letterJson: Buffer) => Promise<LetterRendering>,
 * }} PullIo
 * @typedef {import("./pull-applications-plan.mjs").ListedPack} ListedPack
 * @typedef {import("./pull-applications-plan.mjs").LetterPdfState} LetterPdfState
 * @typedef {import("./pull-applications-plan.mjs").PulledRecord} PulledRecord
 */

const HOW_TO_MAKE_A_TOKEN =
  'Make an access token: sign in to the dashboard, open the AI page, and under "Use your own Claude" press "Make a token". ' +
  "It is shown once and starts with seeker_pat_. Set SEEKER_TOKEN to it and run this again.";

/**
 * Take the token, and anything shaped like one, out of a line before it is
 * printed. The token is only ever in a request header, but an error message from
 * somewhere else is not mine to vouch for.
 *
 * @param {string} text
 * @param {string} token
 * @returns {string}
 */
export function redact(text, token) {
  let out = text;
  if (token.length >= 8) out = out.split(token).join("[token]");
  return out.replace(/seeker_pat_[A-Za-z0-9_-]+/g, "[token]");
}

/** @param {unknown} err @returns {string} */
function reasonOf(err) {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "it did not answer in time";
    const cause = /** @type {{ code?: unknown, message?: unknown } | undefined} */ (err.cause);
    if (cause !== undefined && cause !== null) {
      if (typeof cause.code === "string") return cause.code;
      if (typeof cause.message === "string") return cause.message;
    }
    return err.message;
  }
  return String(err);
}

/** @param {string} path @returns {Promise<boolean>} */
async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return false;
    throw err;
  }
}

// --- talking to the server -------------------------------------------------------------

/**
 * Read a response body, refusing one larger than `limit`.
 *
 * @param {Response} res
 * @param {number} limit
 * @returns {Promise<Buffer>}
 */
async function readBody(res, limit) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error(`it is larger than the ${limit} bytes expected`);
  if (res.body === null) return Buffer.alloc(0);
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > limit) throw new Error(`it is larger than the ${limit} bytes expected`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** A failure to get an answer at all, as opposed to an answer saying no. */
class Unreachable extends Error {}

/**
 * @param {PullConfig} config
 * @param {typeof fetch} fetchImpl
 * @param {string} path
 * @param {number} limit
 * @returns {Promise<{ status: number, body: Buffer }>}
 */
async function get(config, fetchImpl, path, limit) {
  const base = config.url.replace(/\/+$/, "");
  let res;
  try {
    res = await fetchImpl(`${base}${path}`, {
      headers: { authorization: `Bearer ${config.token}`, accept: "application/json, */*;q=0.5" },
      // A redirect is a server answering for another; the token goes to the address it was given.
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Unreachable(`could not reach ${new URL(base).origin}: ${reasonOf(err)}`);
  }
  try {
    return { status: res.status, body: await readBody(res, res.ok ? limit : 65536) };
  } catch (err) {
    if (res.ok) throw new Error(`the answer to ${path.split("?")[0]} could not be read: ${reasonOf(err)}`);
    return { status: res.status, body: Buffer.alloc(0) };
  }
}

// --- the vault ------------------------------------------------------------------------------

/**
 * Every regular file in a folder, with the sha256 of its bytes. A folder that is
 * not there yet holds nothing.
 *
 * @param {string} folderPath
 * @returns {Promise<Map<string, string>>}
 */
async function hashFolder(folderPath) {
  /** @type {Map<string, string>} */
  const held = new Map();
  let entries;
  try {
    entries = await readdir(folderPath, { withFileTypes: true });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return held;
    throw err;
  }
  for (const entry of entries) {
    if (entry.isFile()) held.set(entry.name, sha256Hex(await readFile(join(folderPath, entry.name))));
  }
  return held;
}

/**
 * Write a file that is not there. The name is created exclusively ("wx"), so a
 * name that exists, or that appears between the plan and this call (Obsidian
 * sync, him, another run), is refused by the filesystem and never written over.
 * A file this call created and could not finish is removed: it is the only thing
 * here that is removed, and it is the pull's own.
 *
 * @param {string} vault
 * @param {string} folderPath
 * @param {string} name
 * @param {Buffer} data
 * @returns {Promise<void>}
 */
export async function writeNew(vault, folderPath, name, data) {
  const final = join(folderPath, name);
  if (!insideDirectory(vault, final)) throw new Error(`${printable(name)} would be written outside the vault`);
  let handle;
  try {
    handle = await open(final, "wx");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "EEXIST") throw new Error(`${printable(name)} already exists and is not overwritten`);
    throw err;
  }
  try {
    await handle.writeFile(data);
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await unlink(final).catch(() => undefined);
    throw err;
  }
}

/**
 * Write over a file this pull wrote earlier. Only while its bytes are still the
 * ones the record holds: the check is made again just before the rename, so a
 * file he saves while the pull is running is his and is left as he saved it.
 * (A save in the instant between that check and the rename is not seen; the
 * parked lock between runs does not close that either.) The part file does not
 * outlive a failure.
 *
 * @param {string} vault
 * @param {string} folderPath
 * @param {string} name
 * @param {Buffer} data
 * @param {string} expectedSha  The sha256 the pull recorded for the file.
 * @returns {Promise<void>}
 */
export async function writeOver(vault, folderPath, name, data, expectedSha) {
  const final = join(folderPath, name);
  if (!insideDirectory(vault, final)) throw new Error(`${printable(name)} would be written outside the vault`);
  const part = join(folderPath, `.${name}.seeker-part`);
  try {
    await writeFile(part, data);
    let current = null;
    try {
      current = sha256Hex(await readFile(final));
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "ENOENT") throw err;
    }
    if (current !== null && current !== expectedSha) {
      throw new Error(`${printable(name)} changed while the pull was running and is not overwritten`);
    }
    await rename(part, final);
  } catch (err) {
    await unlink(part).catch(() => undefined);
    throw err;
  }
}

/**
 * Replace the record of pulls. Through a part file, so the record is the old one
 * or the new one and never half of either, and the part file does not outlive a
 * failure.
 *
 * @param {string} vault
 * @param {PulledRecord} record
 * @returns {Promise<void>}
 */
export async function writeRecord(vault, record) {
  const final = join(vault, RECORD_FILE);
  const part = join(vault, `${RECORD_FILE}.${process.pid}.part`);
  try {
    await writeFile(part, `${JSON.stringify(record, null, 2)}\n`);
    await rename(part, final);
  } catch (err) {
    await unlink(part).catch(() => undefined);
    throw err;
  }
}

// --- the pull -----------------------------------------------------------------------------------

/**
 * Pull the packs. Returns the exit code: 0 when everything that could be pulled
 * was, 1 when anything failed or was refused, 2 when it was not set up to run.
 *
 * @param {PullConfig} config
 * @param {PullIo} [io]
 * @returns {Promise<number>}
 */
export async function pull(config, io = {}) {
  const out = io.log ?? ((line) => console.log(line));
  /** @param {string} line */
  const say = (line) => out(redact(line, config.token));
  const now = io.now ?? (() => new Date());
  const fetchImpl = io.fetch ?? fetch;
  const pdflatexAvailable = io.pdflatexAvailable ?? (() => pdflatexOnPath());
  const renderLetter = io.renderLetter ?? ((bytes) => renderWithPipeline(bytes));

  // --- set up -------------------------------------------------------------------------
  if (config.token.trim() === "") {
    say(`SEEKER_TOKEN is not set. ${HOW_TO_MAKE_A_TOKEN}`);
    return 2;
  }
  try {
    const parsed = new URL(config.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("not http(s)");
  } catch {
    say(`SEEKER_URL (${printable(config.url)}) is not a web address, such as ${DEFAULT_URL}.`);
    return 2;
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(config.profile)) {
    say(`SEEKER_PROFILE (${printable(config.profile)}) is not a profile name.`);
    return 2;
  }
  const vault = resolve(config.vault);
  try {
    if (!(await stat(vault)).isDirectory()) throw new Error("not a folder");
  } catch {
    say(`VAULT_APPLICATIONS (${printable(vault)}) is not a folder that exists. Nothing is created for it; check the path.`);
    return 2;
  }

  // --- what was pulled before. Unreadable is not empty. ------------------------------------
  /** @type {PulledRecord} */
  let record;
  try {
    record = parseRecord(await readFile(join(vault, RECORD_FILE), "utf8"));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
      record = emptyRecord();
    } else {
      say(`${RECORD_FILE} in the vault cannot be read (${printable(err instanceof Error ? err.message : err)}). It is left as it is, and nothing is pulled: reading it as empty would pull every pack again.`);
      return 1;
    }
  }

  // --- the list ------------------------------------------------------------------------------
  say(`pull-applications: profile ${config.profile} from ${new URL(config.url).origin}`);
  const plainHttp = plainHttpWarning(config.url);
  if (plainHttp !== null) say(`pull-applications: warning: ${plainHttp}`);
  const listPath = `/api/applications?profile=${encodeURIComponent(config.profile)}`;
  let listed;
  try {
    listed = await get(config, fetchImpl, listPath, LIST_LIMIT);
  } catch (err) {
    say(`pull-applications: ${printable(err instanceof Error ? err.message : err, 300)}`);
    return 1;
  }
  if (listed.status === 401) {
    say(`pull-applications: the server refused the access token (401). ${HOW_TO_MAKE_A_TOKEN}`);
    return 1;
  }
  if (listed.status !== 200) {
    const why = listed.status === 404 ? ` There is no profile "${printable(config.profile)}" this token can read.` : "";
    say(`pull-applications: the server answered ${listed.status} to the list of packs.${why} Nothing was pulled.`);
    return 1;
  }
  /** @type {unknown} */
  let answer;
  try {
    answer = JSON.parse(listed.body.toString("utf8"));
  } catch {
    answer = null;
  }
  const shaped =
    typeof answer === "object" && answer !== null && !Array.isArray(answer) && Array.isArray(/** @type {Record<string, unknown>} */ (answer).packs) && Array.isArray(/** @type {Record<string, unknown>} */ (answer).unreadable);
  if (!shaped) {
    say("pull-applications: the server's list of packs is not what this script expects (an object with a list of packs and a list of unreadable ones), so nothing was pulled. Is SEEKER_URL the dashboard?");
    return 1;
  }
  const { packs: rawPacks, unreadable } = /** @type {{ packs: unknown[], unreadable: unknown[] }} */ (answer);

  let failed = 0;
  for (const id of unreadable) {
    failed += 1;
    say(`  ${printable(id, 80)}: could not be read on the server, so it was not pulled`);
  }
  /** @type {ListedPack[]} */
  const manifests = [];
  for (const raw of rawPacks) {
    const manifest = coerceManifest(raw);
    if (manifest === null) {
      failed += 1;
      const named = typeof raw === "object" && raw !== null && typeof (/** @type {Record<string, unknown>} */ (raw).id) === "string" ? printable(/** @type {Record<string, unknown>} */ (raw).id, 80) : "an entry";
      say(`  ${named}: refused, the server's description of it is not a pack`);
    } else {
      manifests.push(manifest);
    }
  }

  const pdflatex = await pdflatexAvailable();
  const todo = pending(manifests, pulledMap(record, { pdflatex }));
  say(`pull-applications: ${manifests.length} pack(s) on the server, ${todo.length} to pull`);
  if (manifests.length === 0 && unreadable.length === 0) say("pull-applications: no application packs on the server yet");
  else if (todo.length === 0 && manifests.length > 0) say("pull-applications: nothing new to pull, every pack is already pulled");

  // --- each pack ---------------------------------------------------------------------------------
  const day = dayOf(now());
  const existingDirs = (await readdir(vault, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name);
  const totals = { wrote: 0, replaced: 0, beside: 0, same: 0 };

  // Earliest made first: when two advertisements at one employer are pulled in the
  // same run, the first one made keeps the company's folder.
  const order = manifests.filter((m) => todo.includes(m.id)).sort((a, b) => Date.parse(a.made_at) - Date.parse(b.made_at) || (a.id < b.id ? -1 : 1));
  for (const manifest of order) {
    const ok = await pullOne(manifest);
    if (ok === "stop") {
      // The token was refused: every pack after this would be refused the same way.
      failed += 1;
      break;
    }
    if (!ok) failed += 1;
  }

  /**
   * @param {ListedPack} manifest
   * @returns {Promise<boolean | "stop">}  Whether the pack was pulled; "stop" when the run cannot go on.
   */
  async function pullOne(manifest) {
    const label = `${printable(manifest.company, 60)} - ${printable(manifest.role, 60)}`;
    say(`${manifest.id}: ${label}`);

    // Names first, all of them: a pack with one name that cannot be written is refused whole.
    for (const file of manifest.files) {
      const problem = fileNameProblem(file.name);
      if (problem !== null) {
        say(`  refused: the file name ${printable(file.name, 60)} cannot be written (${problem}); nothing of this pack was written`);
        return false;
      }
    }
    // Where it goes: the company's folder, or a role folder inside it when that
    // folder already holds another advertisement's pack.
    let segments;
    try {
      segments = placeFor({ existing: existingDirs, packs: record.packs, id: manifest.id, company: manifest.company, role: manifest.role });
    } catch (err) {
      say(`  refused: ${printable(err instanceof Error ? err.message : err, 200)}; nothing of this pack was written`);
      return false;
    }
    const folder = segments.join("/");
    const folderPath = join(vault, ...segments);
    if (!insideDirectory(vault, folderPath)) {
      say(`  refused: the folder for ${printable(manifest.company, 60)} would be outside the vault; nothing of this pack was written`);
      return false;
    }
    const tooLong = pathTooLong(folderPath, manifest.files.map((f) => f.name));
    if (tooLong !== null) {
      say(`  skipped: ${printable(tooLong, 400)}; nothing of this pack was asked for or written`);
      return false;
    }
    // What this pull wrote for the pack before, by name and hash: the only files it may write over.
    const earlier = Object.hasOwn(record.packs, manifest.id) ? record.packs[manifest.id] : undefined;
    const known = new Map(Object.entries(earlier === undefined ? {} : earlier.files));

    // Everything downloaded and checked before anything is written.
    /** @type {Array<{ name: string, kind: string, data: Buffer, sha256: string }>} */
    const downloaded = [];
    for (const file of manifest.files) {
      let got;
      try {
        got = await get(config, fetchImpl, `/api/jobs/${encodeURIComponent(manifest.id)}/application/files/${encodeURIComponent(file.name)}?profile=${encodeURIComponent(config.profile)}`, file.bytes);
      } catch (err) {
        say(`  failed: ${printable(file.name, 60)}: ${printable(err instanceof Error ? err.message : err, 200)}; nothing of this pack was written`);
        return false;
      }
      if (got.status === 401) {
        say(`  failed: the server refused the access token (401). ${HOW_TO_MAKE_A_TOKEN} Nothing more was asked for.`);
        return "stop";
      }
      if (got.status !== 200) {
        say(`  failed: ${printable(file.name, 60)}: the server answered ${got.status}; nothing of this pack was written`);
        return false;
      }
      if (got.body.length !== file.bytes) {
        say(`  failed: ${printable(file.name, 60)} arrived as ${got.body.length} bytes and the server listed ${file.bytes} (a size mismatch, perhaps truncated); nothing of this pack was written`);
        return false;
      }
      downloaded.push({ name: file.name, kind: file.kind, data: got.body, sha256: sha256Hex(got.body) });
    }

    // What the folder holds now, and what to do about each file.
    let onDisk;
    try {
      onDisk = await hashFolder(folderPath);
    } catch (err) {
      say(`  failed: the folder ${printable(folder)} cannot be read (${printable(err instanceof Error ? err.message : err, 200)}); nothing of this pack was written`);
      return false;
    }
    let plan;
    try {
      plan = planFiles(downloaded, onDisk, day, known);
    } catch (err) {
      say(`  failed: ${printable(err instanceof Error ? err.message : err, 200)}`);
      return false;
    }

    // The letter's PDF, rendered here when the pack has none and pdflatex is.
    const letter = downloaded.find((f) => f.kind === "letter-json");
    const hasLetterPdf = downloaded.some((f) => f.kind === "letter-pdf");
    /** @type {LetterPdfState} */
    let letterPdf = letter === undefined ? "none" : hasLetterPdf ? "included" : "kept";
    let renderFailed = false;
    /** @type {{ name: string, data: Buffer } | null} */
    let rendered = null;
    const lowerOnDisk = new Set([...onDisk.keys()].map((n) => n.toLowerCase()));
    if (letter !== undefined && !hasLetterPdf) {
      const letterItem = plan.find((p) => p.name === letter.name);
      const pdfName = letterPdfNameFor(letterItem === undefined ? letter.name : letterItem.as);
      const action = letterPdfAction({ letterAction: letterItem === undefined ? "new" : letterItem.action, pdfOnDisk: lowerOnDisk.has(pdfName.toLowerCase()) });
      if (action === "render") {
        if (!pdflatex) {
          letterPdf = "no-pdflatex";
        } else {
          const done = await renderLetter(letter.data);
          if (done.ok && done.pdf !== undefined) {
            rendered = { name: pdfName, data: done.pdf };
            letterPdf = "rendered";
            if (done.detail !== "") say(`  note: ${printable(done.detail, 300)}`);
          } else {
            letterPdf = "render-failed";
            renderFailed = true;
            say(`  failed: the letter's PDF could not be rendered here: ${printable(done.detail, 300)}`);
          }
        }
      }
    }

    // Writing. A name that is not there is written; a name that is there is only
    // ever written over when it is this pull's own file, byte for byte as written.
    /** @type {Array<[string, string]>} */
    const written = [];
    try {
      for (const item of plan) {
        const file = downloaded.find((f) => f.name === item.name);
        if (file === undefined) continue;
        if (item.action === "same") {
          totals.same += 1;
          say(`  same     ${printable(item.as, 100)}`);
          continue;
        }
        await mkdir(folderPath, { recursive: true });
        if (item.action === "replace") {
          await writeOver(vault, folderPath, item.as, file.data, onDisk.get(item.as) ?? "");
          totals.replaced += 1;
          say(`  replaced ${printable(item.as, 100)} (the pull wrote it and it is as it was written)`);
        } else {
          await writeNew(vault, folderPath, item.as, file.data);
          if (item.action === "new") {
            totals.wrote += 1;
            say(`  wrote    ${printable(item.as, 100)}`);
          } else {
            totals.beside += 1;
            say(`  kept     ${printable(item.name, 100)} is in the folder with other content, so the pack's copy is ${printable(item.as, 100)}`);
          }
        }
        onDisk.set(item.as, file.sha256);
        written.push([item.as, file.sha256]);
      }
      if (rendered !== null) {
        const renderedSha = sha256Hex(rendered.data);
        const placed = planFiles([{ name: rendered.name, sha256: renderedSha }], onDisk, day, known)[0];
        if (placed !== undefined && placed.action !== "same") {
          await mkdir(folderPath, { recursive: true });
          if (placed.action === "replace") {
            await writeOver(vault, folderPath, placed.as, rendered.data, onDisk.get(placed.as) ?? "");
            totals.replaced += 1;
            say(`  rendered ${printable(placed.as, 100)} (pdflatex, here), over the one the pull rendered before`);
          } else {
            await writeNew(vault, folderPath, placed.as, rendered.data);
            totals.wrote += 1;
            say(`  rendered ${printable(placed.as, 100)} (pdflatex, here)`);
          }
          onDisk.set(placed.as, renderedSha);
          written.push([placed.as, renderedSha]);
        }
      }
    } catch (err) {
      say(`  failed: ${printable(err instanceof Error ? err.message : err, 300)}`);
      return false;
    }

    if (letterPdf === "no-pdflatex") {
      say("  the letter's PDF was left out: pdflatex is not on this computer's PATH (or PDFLATEX), and the Pi has none. It is rendered here once it is.");
    }

    if (!existingDirs.some((d) => d.toLowerCase() === segments[0].toLowerCase())) existingDirs.push(segments[0]);
    // Every file the pull has written for this pack, with what it wrote. fromEntries, not
    // assignment: a file called "__proto__" is a name here.
    const files = Object.fromEntries([...known, ...written]);
    record.packs[manifest.id] = { made_at: manifest.made_at, folder, pulled_on: day, letter_pdf: letterPdf, files };
    try {
      await writeRecord(vault, record);
    } catch (err) {
      say(`  failed: ${RECORD_FILE} could not be written (${printable(err instanceof Error ? err.message : err, 200)}); the pack will be looked at again next time`);
      return false;
    }
    return !renderFailed;
  }

  // --- the end ---------------------------------------------------------------------------------------
  const waiting = Object.entries(record.packs).filter(([, entry]) => entry.letter_pdf === "no-pdflatex");
  if (!pdflatex && waiting.length > 0 && todo.length === 0) {
    say(`pull-applications: ${waiting.length} pack(s) are waiting for pdflatex to have a letter PDF rendered here`);
  }
  say(
    `pull-applications: ${totals.wrote} written, ${totals.replaced} replaced (its own, untouched), ${totals.beside} kept beside files that differ, ${totals.same} already there, ${failed} problem(s). Nothing was deleted.`,
  );
  return failed > 0 ? 1 : 0;
}

// --- pdflatex ------------------------------------------------------------------------------------------

/**
 * Whether pdflatex can be started: `PDFLATEX` if set, else `pdflatex` on the
 * PATH. The same name the renderer starts, found the way it will be found.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<boolean>}
 */
export async function pdflatexOnPath(env = process.env) {
  const command = (env.PDFLATEX ?? "").trim() || "pdflatex";
  /** @param {string} path */
  const isFile = async (path) => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };
  // A bare name is run by CreateProcess with ".exe" added on Windows, and never as a .cmd.
  const suffixes = process.platform === "win32" && !/\.[a-z0-9]+$/i.test(command) ? [".exe"] : [""];
  if (/[\\/]/.test(command)) {
    for (const suffix of suffixes) if (await isFile(`${command}${suffix}`)) return true;
    return false;
  }
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter((d) => d !== "");
  for (const dir of dirs) {
    for (const suffix of suffixes) if (await isFile(join(dir, `${command}${suffix}`))) return true;
  }
  return false;
}

/**
 * End a child and everything it started. `child.kill()` ends only the child; the
 * renderer starts tsx, which starts pdflatex, which can sit on a package prompt
 * with the pipe open. Windows has taskkill for a tree; elsewhere the child leads a
 * process group (see `runCommand`) and the group is signalled.
 *
 * @param {import("node:child_process").ChildProcess} child
 * @returns {void}
 */
function killTree(child) {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
    killer.on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/**
 * Run a command to the end, or to its time, and say what it printed. At its time
 * the whole tree is killed. Resolves, never rejects: a command that cannot start
 * is `code: -1` with the reason as its text.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number }} options
 * @returns {Promise<{ code: number | null, text: string, timedOut: boolean }>}
 */
export function runCommand(command, args, { cwd, env, timeoutMs }) {
  return new Promise((resolveRun) => {
    let text = "";
    let timedOut = false;
    let settled = false;
    /** @param {number | null} code */
    const settle = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ code, text, timedOut });
    };
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Something that got out of the tree can keep the pipes open; do not wait for it.
      setTimeout(() => settle(null), 5000).unref();
    }, timeoutMs);
    child.stdout.on("data", (chunk) => (text += chunk.toString()));
    child.stderr.on("data", (chunk) => (text += chunk.toString()));
    child.on("error", (err) => {
      text = `could not start ${command}: ${err.message}`;
      settle(-1);
    });
    child.on("close", (code) => settle(code));
  });
}

/**
 * Render a pack's letter with the pipeline's own renderer
 * (`render-cover-letter.ts --letter-file ... --out ...`), in a temporary folder
 * that is removed afterwards. The child is given the environment without the
 * token. A temporary folder that cannot be removed (pdflatex still holding a
 * file in it) is said in the result and does not end the run: it is a leftover
 * in the system's temp folder, not a failure to render.
 *
 * @param {Buffer} letterJson
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ timeoutMs?: number, remove?: (path: string) => Promise<void> }} [options]
 * @returns {Promise<LetterRendering>}
 */
export async function renderWithPipeline(letterJson, env = process.env, options = {}) {
  const pipeline = join(REPO_ROOT, "pipeline");
  const script = join("src", "render-cover-letter.ts");
  if (!(await exists(join(pipeline, script)))) {
    return { ok: false, detail: "the pipeline's renderer is not beside this script (pipeline/src/render-cover-letter.ts)" };
  }
  const remove = options.remove ?? ((path) => rm(path, { recursive: true, force: true }));
  const work = await mkdtemp(join(tmpdir(), "seeker-pull-"));
  /** @type {LetterRendering} */
  let result;
  try {
    const input = join(work, "letter.json");
    const output = join(work, "letter.pdf");
    await writeFile(input, letterJson);
    const childEnv = { ...env };
    delete childEnv.SEEKER_TOKEN;
    const ran = await runCommand(process.execPath, ["--import", "tsx", script, "--letter-file", input, "--out", output], {
      cwd: pipeline,
      env: childEnv,
      timeoutMs: options.timeoutMs ?? RENDER_TIMEOUT_MS,
    });
    if (ran.timedOut) {
      result = { ok: false, detail: `the renderer did not finish in ${Math.round((options.timeoutMs ?? RENDER_TIMEOUT_MS) / 1000)} seconds and was stopped` };
    } else if (ran.code !== 0) {
      const lines = ran.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
      result = { ok: false, detail: lines.slice(-4).join(" | ") || `the renderer exited ${ran.code}` };
    } else {
      result = { ok: true, pdf: await readFile(output), detail: "" };
    }
  } catch (err) {
    result = { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
  let leftover = "";
  try {
    await remove(work);
  } catch (err) {
    leftover = ` (the temporary folder ${work} could not be removed: ${err instanceof Error ? err.message : String(err)})`;
  }
  return { ...result, detail: `${result.detail}${leftover}` };
}

// --- command line ------------------------------------------------------------------------------------------

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<number>}
 */
export async function main(env = process.env) {
  const config = {
    url: (env.SEEKER_URL ?? "").trim() || DEFAULT_URL,
    token: (env.SEEKER_TOKEN ?? "").trim(),
    profile: (env.SEEKER_PROFILE ?? "").trim() || DEFAULT_PROFILE,
    vault: (env.VAULT_APPLICATIONS ?? "").trim() || DEFAULT_VAULT,
  };
  return pull(config, { pdflatexAvailable: () => pdflatexOnPath(env), renderLetter: (bytes) => renderWithPipeline(bytes, env) });
}

/**
 * Whether this file is the one node was started on. Both sides are resolved to
 * their real paths: the entry in argv is the path as typed (a junction, a
 * symlink, another case), while import.meta.url is the real file. When neither
 * can be resolved the names are compared, so that a command that cannot tell
 * runs and says something, rather than doing nothing and exiting 0.
 *
 * @returns {boolean}
 */
function ranAsCommand() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const here = fileURLToPath(import.meta.url);
  try {
    return realpathSync.native(entry) === realpathSync.native(here);
  } catch {
    return basename(entry).toLowerCase() === basename(here).toLowerCase();
  }
}

// Only when run as a command: the test imports `pull`, and a pull that ran on
// import would write to whatever VAULT_APPLICATIONS is in that environment.
if (ranAsCommand()) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(redact(`pull-applications failed: ${err instanceof Error ? err.message : String(err)}`, process.env.SEEKER_TOKEN ?? ""));
      process.exit(1);
    },
  );
}
