// The roles held for the person, read on the server: an application pack made
// for him to send himself (`applications/<id>/pack.json`), or one being made
// right now (`applications/<id>/pending.json`, counted only while the run that
// wrote it holds the profile's model-run lock).
//
// The autopilot never sends such a role (pipeline/src/apply/held.ts). The
// server reads the same files for three things the autopilot cannot do from
// where it runs:
//
//  - the hand-over list offers a role with a pack whatever its board, SEEK
//    Quick Apply included, so "I sent it" can record his send in the ledger
//    (handovers.ts);
//  - the desktop worker's bundle leaves every held role out: a laptop's
//    autopilot reads its own disk, where no pack and no mark ever lands
//    (worker-bundle.ts);
//  - the authorise endpoint refuses a policy authorisation for a held role
//    (apply.ts), the one door every autopilot passes through, so a laptop run
//    that pulled its bundle before the pack was made cannot send it either.
//
// A pack, or a mark naming its role, holds its own listing and every other
// listing of the same role, by the ledger's employer-and-role key (`holdOn`).
// Nothing the person records ends it, and a closed ad ends nothing (final
// review C3 and C4, 22 October 2026): a role any of whose listings he moved
// past New Match is stopped by its status on its own (`movedListingOnServer`),
// at the authorise endpoint and in the worker's bundle as in the autopilot.
// A `pack.json` or `pending.json` that will not read holds its own
// directory's role, undated, and is named, never a reason to stop: one bad
// file must not take down the list and every "I sent it" with it.
//
// MIRRORED: a copy of `heldForPerson`, `recordedStatuses`, `holdOn`,
// `movedListing`, `movedRoleKeys`, `movedByRole` (pipeline/src/apply/held.ts and apply/ledger.ts) and the readers
// they use in pipeline/src/application-pack.ts (`readPack`, `coercePack`,
// `packsInProgress`), in the arrangement fresh-documents.ts has: the two
// workspaces install separately. server/test/held-drift.test.ts runs both over
// the same directories and listings and fails if they ever disagree. Change
// both, or neither.

import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { companyKey, titleKey } from "./ledger-keys.js";
import { modelRunHolder } from "./model-run-lock.js";
import { isSafeJobId } from "./pipeline-run.js";

/** Mirrors `HeldApplication` in pipeline/src/apply/ledger.ts, for the states the files on disk can give. */
export interface HeldApplication {
  id: string;
  company: string;
  /** ISO timestamp: when the pack was made, or when the run making one began. Empty for an unreadable pack. */
  made_at: string;
  /**
   * `pack`: made for him. `pending`: being made now. `unreadable`: a pack that
   * will not read. `unreadable-pending`: a mark that will not read.
   */
  state: "pack" | "pending" | "unreadable" | "unreadable-pending";
  /**
   * The role, as the pack or the mark names it (or an unreadable record's
   * evaluation). A mark written before 22 October 2026 names none.
   */
  role?: string;
}

/** A listing the hold is asked about. Mirrors `HeldListing`. */
export interface HeldListing {
  id: string;
  company: string;
  title: string;
}

/** Mirrors `APPLICATIONS_DIR`, `PACK_FILE` and `PENDING_FILE` in pipeline/src/application-pack.ts. */
const APPLICATIONS_DIR = "applications";
const PACK_FILE = "pack.json";
const PENDING_FILE = "pending.json";

/** Mirrors `PackFileKind` in pipeline/src/application-pack.ts. */
export type PackFileKind = "jd" | "notes" | "resume-txt" | "resume-pdf" | "letter-json" | "letter-pdf" | "answers";

/** Mirrors `PACK_FILE_KINDS` in pipeline/src/application-pack.ts (drift-tested). */
export const PACK_FILE_KINDS: readonly PackFileKind[] = ["jd", "notes", "resume-txt", "resume-pdf", "letter-json", "letter-pdf", "answers"];

/** Mirrors `PackFile`: one file a pack lists. */
export interface PackFile {
  /** The file's name inside the pack directory: no separator, no `..`. */
  name: string;
  kind: PackFileKind;
  bytes: number;
}

/** Mirrors `PackManifest`: the whole record `pack.json` holds. */
export interface PackManifest {
  id: string;
  company: string;
  role: string;
  made_at: string;
  made_by: string;
  research_digest: string | null;
  apply_url: string;
  files: PackFile[];
}

/** The parts of a pack record the hold reads. */
export interface PackOnFile {
  id: string;
  company: string;
  role: string;
  made_at: string;
  apply_url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/**
 * Mirrors `isSafePackName`. A pack never lists its own record or the mark of a
 * run in progress: `pending.json` is not a document, and a reader that let it
 * through would hand it out through the file route.
 */
export function isSafePackName(name: unknown): name is string {
  return typeof name === "string" && name !== "" && name !== PACK_FILE && name !== PENDING_FILE && !/[\\/]/.test(name) && !name.includes("..");
}

/** Mirrors `coercePack`: a pack record from JSON, or null when it is not one. */
export function coercePackManifest(raw: unknown): PackManifest | null {
  if (!isRecord(raw)) return null;
  const { id, company, role, made_at, made_by, research_digest, apply_url, files } = raw;
  if (typeof id !== "string" || id === "" || typeof company !== "string" || typeof role !== "string") return null;
  if (typeof made_at !== "string" || Number.isNaN(Date.parse(made_at)) || typeof made_by !== "string") return null;
  if (research_digest !== null && typeof research_digest !== "string") return null;
  if (typeof apply_url !== "string" || !Array.isArray(files)) return null;
  const listed: PackFile[] = [];
  for (const entry of files) {
    if (!isRecord(entry) || !isSafePackName(entry.name)) return null;
    const { kind, bytes } = entry;
    if (typeof kind !== "string" || !(PACK_FILE_KINDS as readonly string[]).includes(kind)) return null;
    if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
    listed.push({ name: entry.name, kind: kind as PackFileKind, bytes });
  }
  return { id, company, role, made_at, made_by, research_digest: research_digest ?? null, apply_url, files: listed };
}

/**
 * Mirrors `readPack`: the whole pack record on file for a role, or null when
 * there is none. A record that exists and will not read as this role's pack
 * throws, never null: a pack that cannot be read must not read as no pack.
 */
export async function readPackRecord(syncRoot: string, id: string): Promise<PackManifest | null> {
  if (!isSafeJobId(id)) return null;
  let text: string;
  try {
    text = await readFile(join(syncRoot, APPLICATIONS_DIR, id, PACK_FILE), "utf8");
  } catch (err: unknown) {
    if (isMissing(err)) return null;
    throw new Error(`the pack record for ${id} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  let pack: PackManifest | null = null;
  try {
    pack = coercePackManifest(JSON.parse(text) as unknown);
  } catch {
    pack = null;
  }
  if (pack === null || pack.id !== id) throw new Error(`the pack record for ${id} could not be read: it is not a pack record for that role`);
  return pack;
}

/** The parts of a pack record the hold reads: the same record, narrowed. */
export async function readHoldPack(syncRoot: string, id: string): Promise<PackOnFile | null> {
  const pack = await readPackRecord(syncRoot, id);
  return pack === null ? null : { id: pack.id, company: pack.company, role: pack.role, made_at: pack.made_at, apply_url: pack.apply_url };
}

/** Mirrors `unreadable`: the hold a pack or a mark that will not read leaves. */
async function unreadable(syncRoot: string, id: string, state: "unreadable" | "unreadable-pending"): Promise<HeldApplication> {
  let company = "";
  let role = "";
  try {
    const job: unknown = JSON.parse(await readFile(join(syncRoot, "jobs", `${id}.json`), "utf8"));
    if (isRecord(job)) {
      company = typeof job.company === "string" ? job.company : "";
      role = typeof job.job_title === "string" ? job.job_title : "";
    }
  } catch {
    // No evaluation to read: the role is still held by its id.
  }
  return { id, company, made_at: "", state, role };
}

interface PendingMark {
  id: string;
  company: string;
  made_at: string;
  run_since: string;
  role?: string;
}

/** Mirrors `coercePending` in pipeline/src/application-pack.ts. */
function coercePending(raw: unknown): PendingMark | null {
  if (!isRecord(raw)) return null;
  const { id, company, made_at, run_since, role } = raw;
  if (typeof id !== "string" || !isSafeJobId(id) || typeof company !== "string" || typeof made_at !== "string" || typeof run_since !== "string") return null;
  if (Number.isNaN(Date.parse(made_at)) || run_since === "") return null;
  if (role !== undefined && typeof role !== "string") return null;
  return { id, company, made_at, run_since, ...(role === undefined ? {} : { role }) };
}

/**
 * Every role held for the person, as pipeline/src/apply/held.ts lists them:
 * each pack (state `pack`, or `unreadable` when it will not read), then each
 * mark whose run still holds the profile's model-run lock with the same
 * `since` (state `pending`, or `unreadable-pending`, whatever the lock says,
 * when it will not read), sorted by id with the pack first. Throws only for a
 * directory that cannot be listed.
 */
export async function heldForPersonOnServer(syncRoot: string): Promise<HeldApplication[]> {
  const dir = join(syncRoot, APPLICATIONS_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if (isMissing(err)) return [];
    throw new Error(`the applications made for you could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  const held: HeldApplication[] = [];
  const marks: PendingMark[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeJobId(entry.name)) continue;
    let pack: PackOnFile | null;
    try {
      pack = await readHoldPack(syncRoot, entry.name);
    } catch {
      pack = null;
      held.push(await unreadable(syncRoot, entry.name, "unreadable"));
    }
    if (pack !== null) held.push({ id: pack.id, company: pack.company, made_at: pack.made_at, state: "pack", role: pack.role });
    let text: string;
    try {
      text = await readFile(join(dir, entry.name, PENDING_FILE), "utf8");
    } catch (err: unknown) {
      if (isMissing(err)) continue;
      held.push(await unreadable(syncRoot, entry.name, "unreadable-pending"));
      continue;
    }
    let mark: PendingMark | null;
    try {
      mark = coercePending(JSON.parse(text) as unknown);
    } catch {
      mark = null;
    }
    if (mark === null || mark.id !== entry.name) {
      held.push(await unreadable(syncRoot, entry.name, "unreadable-pending"));
      continue;
    }
    marks.push(mark);
  }
  if (marks.length > 0) {
    const holder = await modelRunHolder(syncRoot);
    for (const m of marks) {
      if (holder !== null && holder.since === m.run_since) {
        held.push({ id: m.id, company: m.company, made_at: m.made_at, state: "pending", ...(m.role === undefined ? {} : { role: m.role }) });
      }
    }
  }
  const rank = (h: HeldApplication): number => (isMark(h) ? 1 : 0);
  return held.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : rank(a) - rank(b)));
}

/** A mark of a run making a pack, readable or not: sorted after a pack for the same role, as the pipeline lists them. */
function isMark(h: HeldApplication): boolean {
  return h.state === "pending" || h.state === "unreadable-pending";
}

/**
 * Mirrors `recordedStatuses`: what the person recorded for each role, New
 * Match left out, from `status-overrides.json`. Absent is nothing recorded. A
 * file that exists and will not read, or is not a record of roles, throws
 * (final review C4): read as nothing recorded, it would let a policy authorise
 * every role he moved, and hand them all to a laptop.
 */
export async function statusesOnServer(syncRoot: string): Promise<Map<string, string>> {
  const statuses = new Map<string, string>();
  const why = "so what you recorded for each role cannot be known";
  let text: string;
  try {
    text = await readFile(join(syncRoot, "status-overrides.json"), "utf8");
  } catch (err: unknown) {
    if (isMissing(err)) return statuses;
    throw new Error(`status-overrides.json could not be read (${err instanceof Error ? err.message : String(err)}), ${why}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`status-overrides.json could not be read (it is not JSON), ${why}`);
  }
  if (!isRecord(parsed)) throw new Error(`status-overrides.json could not be read (it is not a record of roles), ${why}`);
  for (const [id, entry] of Object.entries(parsed)) {
    const status = isRecord(entry) ? entry.status : undefined;
    if (typeof status === "string" && status !== "New Match") statuses.set(id, status);
  }
  return statuses;
}

/** Mirrors `movedListing` in pipeline/src/apply/ledger.ts: the first of a role's listings he moved past New Match, or null. */
export function movedListingOnServer(ids: readonly string[], statuses: ReadonlyMap<string, string>): { id: string; status: string } | null {
  for (const id of ids) {
    const status = statuses.get(id);
    if (status !== undefined) return { id, status };
  }
  return null;
}

/** Mirrors `MovedRole` in pipeline/src/apply/ledger.ts. */
export interface MovedRole {
  id: string;
  status: string;
}

/**
 * Mirrors `movedRoleKeys` in pipeline/src/apply/held.ts: the roles the person
 * moved, keyed by the ledger's employer-and-role key, so a repost of one under
 * an id dedupe grouped with nothing is still the role he moved (final review
 * C-N wave D, 22 October 2026). Names are the evaluation's, each falling back
 * to the raw ad's; the first id recorded for a key is the one named.
 */
export async function movedRolesOnServer(syncRoot: string, statuses: ReadonlyMap<string, string>): Promise<Map<string, MovedRole>> {
  const moved = new Map<string, MovedRole>();
  for (const [id, status] of statuses) {
    if (!isSafeJobId(id)) continue;
    const evaluation = await namesIn(join(syncRoot, "jobs", `${id}.json`));
    const ad = evaluation.company !== "" && evaluation.title !== "" ? evaluation : await namesIn(join(syncRoot, "raw", `${id}.json`));
    const key = roleKey(evaluation.company || ad.company, evaluation.title || ad.title);
    if (key !== null && !moved.has(key)) moved.set(key, { id, status });
  }
  return moved;
}

/** Mirrors `movedByRole` in pipeline/src/apply/ledger.ts: the role he moved under some other id, or null. */
export function movedByRoleOnServer(listing: { company: string; title: string }, moved: ReadonlyMap<string, MovedRole>): MovedRole | null {
  const key = roleKey(listing.company, listing.title);
  return key === null ? null : (moved.get(key) ?? null);
}

async function namesIn(path: string): Promise<{ company: string; title: string }> {
  try {
    const record: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(record)) return { company: "", title: "" };
    return {
      company: typeof record.company === "string" ? record.company : "",
      title: typeof record.job_title === "string" ? record.job_title : "",
    };
  } catch {
    return { company: "", title: "" };
  }
}

/**
 * Mirrors `loadDuplicateCopies` in pipeline/src/apply/autopilot.ts: the other
 * listings of each role from queue.json's duplicate groups, keyed by every
 * member, the member itself left out. An absent or unreadable queue knows no
 * groups, as the autopilot reads it.
 */
export async function otherListingsOnServer(queueFile: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  let parsed: { duplicates?: Array<{ primary?: unknown; copies?: unknown }> };
  try {
    parsed = JSON.parse(await readFile(queueFile, "utf8")) as typeof parsed;
  } catch {
    return out;
  }
  for (const group of Array.isArray(parsed?.duplicates) ? parsed.duplicates : []) {
    if (typeof group.primary !== "string" || !Array.isArray(group.copies)) continue;
    const members = [group.primary, ...group.copies.filter((c): c is string => typeof c === "string")];
    for (const member of members) out.set(member, members.filter((m) => m !== member));
  }
  return out;
}

function roleKey(company: string, title: string): string | null {
  const c = companyKey(company);
  const t = titleKey(title);
  return c === "" || t === "" ? null : `${c}|${t}`;
}

/**
 * Mirrors `holdOn` in pipeline/src/apply/ledger.ts: what holds this listing, or
 * null. A pack or a mark naming its role holds every listing of the role;
 * nothing he records and no closed ad ends it.
 */
export function holdOnServer(listing: HeldListing, held: readonly HeldApplication[]): HeldApplication | null {
  const key = roleKey(listing.company, listing.title);
  const holds = held.filter((h) => h.id === listing.id || (key !== null && roleKey(h.company, h.role ?? "") === key));
  return holds.find((h) => h.state === "pending") ?? holds.find((h) => h.id === listing.id) ?? holds[0] ?? null;
}

/** Everything the hold reads for one profile, read once. */
export interface HoldFiles {
  held: HeldApplication[];
  statuses: Map<string, string>;
}

export async function readHoldFiles(syncRoot: string): Promise<HoldFiles> {
  return { held: await heldForPersonOnServer(syncRoot), statuses: await statusesOnServer(syncRoot) };
}

/** What holds a listing, in words for a refusal or a log. True whatever the person has since recorded. */
export function holdSentence(listing: HeldListing, hold: HeldApplication): string {
  const elsewhere = hold.id === listing.id ? "" : ` (listed as ${hold.id})`;
  if (hold.state === "pending") return `an application for ${listing.id} is being made for the person now`;
  if (hold.state === "unreadable-pending") return `a record of an application being made for ${listing.id} could not be read`;
  if (hold.state === "unreadable") return `an application pack for this role${elsewhere} is on file and could not be read`;
  return `an application for this role${elsewhere} was made for the person on ${hold.made_at.slice(0, 10)}`;
}
