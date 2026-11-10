// Roles whose application form could not be read, remembered for a while.
//
// The planning sweep spent its whole budget on the same roles every night:
// "0 plans written; 40 roles publish no readable form", and the next night
// the same 40, because nothing remembered. A role with no readable form is
// still a role -- the employer's board may publish one later, the ad may be
// replaced -- so it is remembered with a date and skipped for a fortnight,
// not forever, and only while the ad on disk is the same one.
//
// A pipeline artefact under apply-plans/, regenerable, never operator-owned.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";

export const NO_FORM_SKIP_DAYS = 14;

interface Memory {
  version: 1;
  /** id -> ISO date the form was last found unreadable. */
  unreadable: Record<string, string>;
}

function memoryPath(applyPlansDir: string): string {
  return join(applyPlansDir, "_no-form.json");
}

async function load(applyPlansDir: string): Promise<Memory> {
  try {
    const raw = JSON.parse(await readFile(memoryPath(applyPlansDir), "utf8")) as Partial<Memory>;
    return { version: 1, unreadable: typeof raw.unreadable === "object" && raw.unreadable !== null ? raw.unreadable : {} };
  } catch {
    return { version: 1, unreadable: {} };
  }
}

export async function rememberNoForm(applyPlansDir: string, ids: string[], now = new Date()): Promise<void> {
  if (ids.length === 0) return;
  const memory = await load(applyPlansDir);
  for (const id of ids) memory.unreadable[id] = now.toISOString();
  await writeFileAtomic(memoryPath(applyPlansDir), `${JSON.stringify(memory, null, 2)}\n`);
}

/** Ids found unreadable within the last NO_FORM_SKIP_DAYS. */
export async function recentlyNoForm(applyPlansDir: string, now = new Date()): Promise<Set<string>> {
  const memory = await load(applyPlansDir);
  const cutoff = now.getTime() - NO_FORM_SKIP_DAYS * 24 * 60 * 60 * 1000;
  const out = new Set<string>();
  for (const [id, when] of Object.entries(memory.unreadable)) {
    const t = Date.parse(when);
    if (Number.isFinite(t) && t >= cutoff) out.add(id);
  }
  return out;
}

/** Forget an id, for when its form was read after all. */
export async function forgetNoForm(applyPlansDir: string, id: string): Promise<void> {
  const memory = await load(applyPlansDir);
  if (!(id in memory.unreadable)) return;
  delete memory.unreadable[id];
  await writeFileAtomic(memoryPath(applyPlansDir), `${JSON.stringify(memory, null, 2)}\n`);
}
