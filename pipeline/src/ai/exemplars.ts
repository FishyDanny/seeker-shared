/**
 * A person's own past documents, shown to the writer as the standard to meet.
 *
 * Added 12 October 2026. Danny asked that resumes and letters take their
 * standard from the applications he had accepted himself in October, and the
 * shared instructions (`instructions.ts`) can describe that standard but must
 * never quote it: they serve every profile, and a sentence about one person in
 * them would be asserted on another's letters. So the examples live with the
 * profile, in `profiles/<slug>/exemplars/*.txt`, authored input like
 * `resume-variants/`, and nothing in the pipeline writes them.
 *
 * Each file is a header, a `---` line, then the document:
 *
 *     family: software        (a RoleFamilyId, or "general")
 *     kind: letter            (letter | resume)
 *     level: early-career     (optional: graduate-programme | early-career | other)
 *     source: what it was     (for the log; never shown as a fact)
 *     ---
 *     I am applying for ...
 *
 * **They are not evidence.** The writer is told to match their shape and never
 * to take a fact from them; every claim still has to rest on a block, and the
 * doors check it. Employer details in an example are replaced with a
 * [bracketed slot] before the file is installed, because an employer fact
 * copied into another employer's letter is the one failure no door here can
 * see. An absent directory is the ordinary case and means no examples.
 *
 * 18 October 2026: a header may carry a `level`, the kind of role the document
 * was written for (a graduate programme, another early-career job, everything
 * else), and the pick prefers the family and the level together. Files with no
 * level are picked exactly as before. `stage-exemplars.ts` stages files from
 * Danny's sent applications into a directory of its own; this module only reads
 * them, and installing them into `profiles/` stays the person's act.
 */

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { RoleContext } from "../role-families.js";

/** The kind of role a document was written for. */
export type ExemplarLevel = "graduate-programme" | "early-career" | "other";

const LEVELS: readonly ExemplarLevel[] = ["graduate-programme", "early-career", "other"];

/** What an ad's role context says about its level: a programme, another early-career job, or neither. */
export function exemplarLevelOf(role: Pick<RoleContext, "programme" | "earlyCareer">): ExemplarLevel {
  return role.programme ? "graduate-programme" : role.earlyCareer ? "early-career" : "other";
}

export interface Exemplar {
  family: string;
  kind: "letter" | "resume";
  source: string;
  text: string;
  file: string;
  /** Absent on every file installed before 18 October 2026. */
  level?: ExemplarLevel;
}

/** Parse one exemplar file, or null when it has no valid header. */
export function parseExemplar(raw: string, file: string): Exemplar | null {
  const normalised = raw.replace(/\r\n/g, "\n");
  const split = normalised.indexOf("\n---\n");
  if (split === -1) return null;
  const header = new Map<string, string>();
  for (const line of normalised.slice(0, split).split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) header.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const kind = header.get("kind");
  const text = normalised.slice(split + 5).trim();
  if ((kind !== "letter" && kind !== "resume") || text === "") return null;
  const level = header.get("level");
  // A level that is present and unknown is refused, like an unknown kind: ignoring
  // a typo would leave a file that silently never matches the level it was made for.
  if (level !== undefined && !(LEVELS as readonly string[]).includes(level)) return null;
  const base: Exemplar = { family: header.get("family") ?? "general", kind, source: header.get("source") ?? "", text, file };
  return level === undefined ? base : { ...base, level: level as ExemplarLevel };
}

/** Every exemplar in a profile directory. Files that do not parse are named, not fatal. */
export async function loadExemplars(profileDir: string): Promise<{ exemplars: Exemplar[]; skipped: string[] }> {
  const dir = join(profileDir, "exemplars");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".txt")).sort();
  } catch {
    return { exemplars: [], skipped: [] };
  }
  const exemplars: Exemplar[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    const parsed = parseExemplar(await readFile(join(dir, name), "utf8"), name);
    if (parsed === null) skipped.push(name);
    else exemplars.push(parsed);
  }
  return { exemplars, skipped };
}

/**
 * The examples for one request: the same family and level first, then the same
 * family, then the same level, then any. With no level asked for, or none on the
 * files, it is the family-first pick it was before levels existed. The order
 * within a tier is the order of `all`.
 */
export function pickExemplars(
  all: Exemplar[],
  kind: "letter" | "resume",
  family: string | null,
  level?: ExemplarLevel | null,
): Exemplar[] {
  const pool = all.filter((e) => e.kind === kind);
  const limit = kind === "letter" ? 2 : 1;
  const tier = (e: Exemplar): number => (e.family === family ? 2 : 0) + (level !== undefined && level !== null && e.level === level ? 1 : 0);
  return [3, 2, 1, 0].flatMap((t) => pool.filter((e) => tier(e) === t)).slice(0, limit);
}

/** The examples as a section of the writer's request. Empty when there are none. */
export function exemplarSection(picked: Exemplar[], kind: "letter" | "resume"): string[] {
  if (picked.length === 0) return [];
  return [
    `EXAMPLES OF THE STANDARD. ${kind === "letter" ? "Letters" : "A resume"} this person sent to other employers and accepted as the ` +
      "standard to meet. Match the structure, tone, sentence length and level of detail. They are not evidence: " +
      "every fact you write comes from the blocks above, and where an example and the blocks differ, the blocks " +
      "win. A part in [brackets] stands for what this employer and this advertisement supply; never copy an " +
      "employer detail from an example.",
    ...picked.map((e, i) => `--- example ${String(i + 1)} (${e.family})\n${e.text}`),
    "--- end of examples",
    "",
  ];
}
