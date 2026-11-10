// Danny's own notes after an interview or an assessment.
//
// Added 9 November 2026 (W5 and W15 of docs/seeker-combined-spec.md). After
// each interview he writes what was asked, what went well and what to change;
// after an assessment, its format and result. `sync/<slug>/debriefs.json`
// holds them, per role, and the next-steps document for the next round with
// that employer quotes them back to him (`pipeline/src/prep-docs.ts`).
//
// The rules are the story bank's and the stage timeline's together:
//
//   - **Operator-owned.** Written only by this module, through
//     `PUT /api/jobs/:id/debriefs`, which resolves the profile through
//     `resolveDirs` like every other route. No pipeline step writes it,
//     `sync-pi.mjs` holds it back in both directions, and `backup.sh` keeps it.
//   - **Read by one step and no other.** Only `prep-docs.ts` reads it, to quote
//     his words verbatim and labelled as his. No scorer, writer, reviewer, form
//     answer, `land/` door or model is handed it:
//     `pipeline/test/debriefs-readers.test.ts` fails if any other module names
//     the file. What he wrote about an interview is not a verified block, and
//     a sentence of it in a document sent to an employer would be a claim that
//     never passed a door.
//   - **Unreadable is an error, never empty.** A file that is there and will
//     not parse is refused on read and on write; a write over it would replace
//     every other role's debriefs with the one being saved. Only ENOENT is an
//     empty record.
//   - **Nothing infers a debrief.** There is no entry made from a signal, a
//     stage or a status.
//
// MIRRORED: DEBRIEFS_FILE, DEBRIEF_KINDS and DEBRIEF_TEXT_FIELDS are the same in
// pipeline/src/debriefs.ts; server/test/debriefs-drift.test.ts holds them.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import type { ProfileDirs } from "./profiles.js";

export const DEBRIEFS_FILE = "debriefs.json";

export const DEBRIEF_KINDS = ["interview", "assessment"] as const;
export type DebriefKind = (typeof DEBRIEF_KINDS)[number];

/** The free-text fields, in the order a document quotes them. Every one is optional. */
export const DEBRIEF_TEXT_FIELDS = ["format", "asked", "went_well", "change", "result", "notes"] as const;
export type DebriefTextField = (typeof DEBRIEF_TEXT_FIELDS)[number];

/** The longest a single field may be. Long enough for a page of notes. */
const MAX_FIELD = 4000;
/** The most entries one role may hold. Far more rounds than any process has. */
const MAX_ENTRIES = 50;

export interface DebriefEntry {
  id: string;
  kind: DebriefKind;
  /** YYYY-MM-DD: the day of the interview or assessment. */
  date: string;
  format?: string;
  asked?: string;
  went_well?: string;
  change?: string;
  result?: string;
  notes?: string;
}

export interface RoleDebriefs {
  entries: DebriefEntry[];
  /**
   * The employer and title as the role's evaluation recorded them when he last
   * saved, so the next-steps step can find earlier rounds with the same
   * employer when the evaluation has since gone. Copied from the evaluation,
   * never typed.
   */
  company?: string;
  job_title?: string;
  updated_at: string;
}

type DebriefsFile = Record<string, RoleDebriefs>;

export class DebriefsUnreadable extends Error {
  constructor(problem: string) {
    super(`debriefs.json is there and could not be read: ${problem}`);
    this.name = "DebriefsUnreadable";
  }
}

function path(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, DEBRIEFS_FILE);
}

/** The whole file. ENOENT is empty; anything else that fails throws `DebriefsUnreadable`. */
export async function readDebriefsFile(dirs: ProfileDirs): Promise<DebriefsFile> {
  let text: string;
  try {
    text = await readFile(path(dirs), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new DebriefsUnreadable(String(err).slice(0, 160));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new DebriefsUnreadable(String(err).slice(0, 160));
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DebriefsUnreadable("it is not an object keyed by role");
  }
  return parsed as DebriefsFile;
}

export async function readRoleDebriefs(dirs: ProfileDirs, jobId: string): Promise<RoleDebriefs> {
  const all = await readDebriefsFile(dirs);
  return all[jobId] ?? { entries: [], updated_at: "" };
}

/**
 * Replace one role's debriefs, whole, as `writeTimeline` replaces a timeline:
 * the client already holds the list, and a merge on a file two tabs can write
 * is where a lost edit comes from. The rest of the file is untouched.
 */
export async function writeRoleDebriefs(
  dirs: ProfileDirs,
  jobId: string,
  entries: DebriefEntry[],
  role: { company?: string; job_title?: string } = {},
): Promise<RoleDebriefs> {
  const all = await readDebriefsFile(dirs);
  const record: RoleDebriefs = {
    entries: [...entries].sort((a, b) => a.date.localeCompare(b.date)),
    ...(role.company ? { company: role.company } : {}),
    ...(role.job_title ? { job_title: role.job_title } : {}),
    updated_at: new Date().toISOString(),
  };
  if (entries.length === 0) delete all[jobId];
  else all[jobId] = record;
  await writeFileAtomic(path(dirs), `${JSON.stringify(all, null, 2)}\n`);
  return record;
}

/**
 * The entries a request body carries, or null when any is malformed. Built
 * field by field, so a key the client sent that this does not know never
 * reaches a file he owns; refused whole rather than half-written.
 */
export function coerceDebriefs(value: unknown): DebriefEntry[] | null {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return null;
  const kinds: ReadonlySet<string> = new Set(DEBRIEF_KINDS);
  const out: DebriefEntry[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.kind !== "string" || !kinds.has(r.kind)) return null;
    if (typeof r.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return null;
    const entry: DebriefEntry = {
      id: typeof r.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(r.id) ? r.id : `d${String(out.length)}_${r.date}`,
      kind: r.kind as DebriefKind,
      date: r.date,
    };
    for (const field of DEBRIEF_TEXT_FIELDS) {
      const v = r[field];
      if (v === undefined || v === null) continue;
      if (typeof v !== "string") return null;
      const text = v.trim();
      if (text !== "") entry[field] = text.slice(0, MAX_FIELD);
    }
    out.push(entry);
  }
  return out;
}
