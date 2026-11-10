/**
 * Danny's interview and assessment debriefs, read for the next-steps document.
 *
 * Added 9 November 2026. `sync/<slug>/debriefs.json` is his own record, written
 * only by the dashboard (`server/src/debriefs.ts`). This reads it for one
 * caller, `prep-docs.ts`, which quotes his earlier notes about an employer in
 * the next document for that employer, verbatim and labelled as his.
 *
 * It writes nothing and imports nothing that could, and no other module may
 * read it: `pipeline/test/debriefs-readers.test.ts` refuses any file but this,
 * prep-docs.ts and the server's own module naming it. What he wrote after an
 * interview is not a verified block. It must never reach a scorer, a writer, a
 * reviewer, a form answer, a `land/` door or a model.
 *
 * Absent is a record with no debriefs, and a document is then byte for byte
 * what it was before. A file that is there and cannot be read is `unreadable`,
 * said in the run and in the document, never read as absent.
 *
 * MIRRORED: DEBRIEFS_FILE, DEBRIEF_KINDS and DEBRIEF_TEXT_FIELDS are the same in
 * server/src/debriefs.ts; server/test/debriefs-drift.test.ts holds them.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const DEBRIEFS_FILE = "debriefs.json";

export const DEBRIEF_KINDS = ["interview", "assessment"] as const;
export type DebriefKind = (typeof DEBRIEF_KINDS)[number];

export const DEBRIEF_TEXT_FIELDS = ["format", "asked", "went_well", "change", "result", "notes"] as const;
export type DebriefTextField = (typeof DEBRIEF_TEXT_FIELDS)[number];

/** How each field is headed when quoted. Fixed text. */
export const DEBRIEF_FIELD_LABELS: Record<DebriefTextField, string> = {
  format: "Format",
  asked: "What was asked",
  went_well: "What went well",
  change: "What to change",
  result: "Result",
  notes: "Notes",
};

export interface DebriefEntry {
  kind: DebriefKind;
  date: string;
  fields: Partial<Record<DebriefTextField, string>>;
}

export interface RoleDebriefs {
  jobId: string;
  /** As the server copied it from the evaluation when he saved; may be absent. */
  company: string | null;
  jobTitle: string | null;
  entries: DebriefEntry[];
}

export interface Debriefs {
  state: "absent" | "read" | "unreadable";
  roles: RoleDebriefs[];
  problem?: string;
}

/**
 * The file, read as it is. An entry that is not one the server would have
 * written (no kind, no date) is left out rather than guessed at; a field that
 * is not text is left out. Nothing is altered: each text is kept byte for byte.
 */
export function parseDebriefs(text: string): Debriefs {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { state: "unreadable", roles: [], problem: String(err).slice(0, 160) };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { state: "unreadable", roles: [], problem: "it is not an object keyed by role" };
  }
  const roles: RoleDebriefs[] = [];
  for (const [jobId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (value === null || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const entries: DebriefEntry[] = [];
    for (const raw of Array.isArray(v.entries) ? (v.entries as unknown[]) : []) {
      if (raw === null || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.kind !== "string" || !(DEBRIEF_KINDS as readonly string[]).includes(r.kind)) continue;
      if (typeof r.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;
      const fields: Partial<Record<DebriefTextField, string>> = {};
      for (const field of DEBRIEF_TEXT_FIELDS) {
        const f = r[field];
        if (typeof f === "string" && f.trim() !== "") fields[field] = f;
      }
      entries.push({ kind: r.kind as DebriefKind, date: r.date, fields });
    }
    if (entries.length === 0) continue;
    roles.push({
      jobId,
      company: typeof v.company === "string" && v.company !== "" ? v.company : null,
      jobTitle: typeof v.job_title === "string" && v.job_title !== "" ? v.job_title : null,
      entries,
    });
  }
  return { state: "read", roles };
}

/** The profile's debriefs, from its sync directory. Reading writes nothing. */
export async function loadDebriefs(syncRoot: string): Promise<Debriefs> {
  let text: string;
  try {
    text = await readFile(join(syncRoot, DEBRIEFS_FILE), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent", roles: [] };
    return { state: "unreadable", roles: [], problem: String(err).slice(0, 160) };
  }
  return parseDebriefs(text);
}
