// The roles held for the person: an application pack made for him to send
// himself, or one being made right now. The autopilot never sends one.
//
// A pack is the person's own decision to send that role by hand, and he may be
// reading it, editing the letter or halfway through the employer's form when
// the next cycle runs. A copy sent by the autopilot then is a second
// application from the same candidate, and the employer sees both. So a role
// is held from the moment make-application marks it (application-pack.ts's
// `pending.json`, counted while its run holds the model-run lock) for as long
// as its `pack.json` is on disk. Nothing ends it from here: the autopilot
// considers only a role still at New Match (final review C4, 22 October 2026),
// so a status he records stops the role itself, and "I sent it" writes the
// ledger row every duplicate check reports first. A closed ad ends no hold
// (final review C3): the autopilot's own sweep records a slow render as a
// closure, and the next sweep can find the form.
//
// The hold is per role, whatever the employer is called and whatever the
// policy's employer cooldown is: a pack for a "Private Advertiser" role, or one
// made with `employerCooldownDays` at 0, holds its own role exactly as any
// other does, and holds every other listing of the same role (a repost, a
// second evaluation) by the ledger's employer-and-role key (`holdOn`). A mark
// names its role and holds the same way (final review C7/D4). The
// same list also counts against the employer, for 14 days from when the pack
// was made, through `checkEmployerCooldown`.
//
// The autopilot reads it again for every role it reaches, and again
// immediately before the role's form is read and before anything is
// authorised; the server refuses a policy authorisation for a held role too.
//
// A `pack.json` or a `pending.json` that will not read does not stop anything
// (21 October 2026, replacing the first rule that it stopped the run). It
// holds its own directory's role, which the directory name already names as a
// job id, with the employer and role that role's evaluation names, undated,
// so inside every cooldown window. Every reader says so out loud. One bad file
// costs one role and one employer, not every send, every list and every "I
// sent it". Only a missing `applications/` directory is "nothing held"; a
// directory that cannot be listed still throws.
//
// MIRRORED: server/src/held.ts reads the same files for the hand-over list,
// the desktop worker's bundle and the authorise endpoint.
// server/test/held-drift.test.ts runs both over the same directories and
// listings; change both, or neither.

import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { APPLICATIONS_DIR, packsInProgress, readPack, type PackManifest } from "../application-pack.js";
import { isSafeNotesId } from "../research/role-notes.js";
import { holdOn, roleKey, type HeldApplication, type MovedRole } from "./ledger.js";

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The hold a record that will not read leaves: its directory's role, undated,
 * with the employer and role that role's evaluation names when it reads, else
 * none.
 */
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

/**
 * Every role held for the person: each `applications/<id>/pack.json` (state
 * `pack`, or `unreadable` when it will not read), and each mark of a run
 * making one now (state `pending`, or `unreadable-pending` when it will not
 * read). A role being made again has both, and both are listed: the pack says
 * it was made, the mark that it is being made again.
 *
 * Sorted by id, then pack before mark, so two readers of the same directory
 * produce the same list.
 */
export async function heldForPerson(syncRoot: string): Promise<HeldApplication[]> {
  const dir = join(syncRoot, APPLICATIONS_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if (isMissing(err)) return [];
    throw new Error(`the applications made for you could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  const held: HeldApplication[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeNotesId(entry.name)) continue;
    let pack: PackManifest | null;
    try {
      pack = await readPack(syncRoot, entry.name);
    } catch {
      held.push(await unreadable(syncRoot, entry.name, "unreadable"));
      continue;
    }
    if (pack !== null) held.push({ id: pack.id, company: pack.company, made_at: pack.made_at, state: "pack", role: pack.role });
  }
  for (const mark of await packsInProgress(syncRoot)) {
    held.push(
      mark.state === "unreadable-pending"
        ? await unreadable(syncRoot, mark.id, "unreadable-pending")
        : { id: mark.id, company: mark.company, made_at: mark.made_at, state: "pending", ...(mark.role === undefined ? {} : { role: mark.role }) },
    );
  }
  const rank = (h: HeldApplication): number => (h.state === "pending" || h.state === "unreadable-pending" ? 1 : 0);
  return held.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : rank(a) - rank(b)));
}

/**
 * What the person has recorded for each role, from `status-overrides.json`
 * (the dashboard's own record, in the shape its store writes it: `{ [id]: {
 * status } }`, read here and never written), New Match left out: the scoring
 * step writes New Match and nothing else, so every other status in that file
 * is the person's act.
 *
 * The autopilot considers only a role still at New Match (final review C4,
 * 22 October 2026), so this is what stops it sending a role he archived,
 * applied to by hand or was rejected from. An absent file is nothing
 * recorded. One that exists and will not read, or is not a record of roles,
 * throws: read as nothing recorded, it would hand every role he moved back to
 * the autopilot, and it was read that way until this.
 */
export async function recordedStatuses(syncRoot: string): Promise<Map<string, string>> {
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

/**
 * The roles the person moved, keyed by the ledger's employer-and-role key
 * (`roleKey`), so a repost of one under an id dedupe grouped with nothing is
 * still recognised as the role he moved (final review C-N wave D, 22 October
 * 2026; the hand-over list's `same_role_moved`). Each role's names are its
 * evaluation's, each falling back to its raw ad's, as the autopilot's
 * candidate takes them. A role whose files will not read, or whose employer or
 * title normalises to nothing, is matched by its id alone, as before. The
 * first id recorded for a key is the one named.
 *
 * `memo` keeps a role's key between calls: the names of an id do not change
 * while a run waits, though what he recorded for it may.
 */
export async function movedRoleKeys(
  syncRoot: string,
  statuses: ReadonlyMap<string, string>,
  memo: Map<string, string | null> = new Map(),
): Promise<Map<string, MovedRole>> {
  const moved = new Map<string, MovedRole>();
  for (const [id, status] of statuses) {
    if (!isSafeNotesId(id)) continue;
    let key = memo.get(id);
    if (key === undefined) {
      key = await roleKeyOf(syncRoot, id);
      memo.set(id, key);
    }
    if (key !== null && !moved.has(key)) moved.set(key, { id, status });
  }
  return moved;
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

async function roleKeyOf(syncRoot: string, id: string): Promise<string | null> {
  const evaluation = await namesIn(join(syncRoot, "jobs", `${id}.json`));
  const ad = evaluation.company !== "" && evaluation.title !== "" ? evaluation : await namesIn(join(syncRoot, "raw", `${id}.json`));
  return roleKey(evaluation.company || ad.company, evaluation.title || ad.title);
}

/**
 * Whether this role is held for the person, judged by its id alone, from the
 * files on disk now. Throws only as `heldForPerson` does.
 */
export async function isHeld(syncRoot: string, id: string): Promise<boolean> {
  const held = await heldForPerson(syncRoot);
  return holdOn({ id, company: "", title: "" }, held) !== null;
}
