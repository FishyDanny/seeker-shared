// The door every set of research notes comes through.
//
// `land/evaluations.ts` and `land/cover-letters.ts` are the doors for the
// documents; this is the one for what they are written from. Notes come from a
// model, they are read by a writer, and the figures and facts in them end up in
// front of the applicant, so they are checked here before they are kept and not
// where they are used.
//
// Offline and total, like the others: it reads USER.md for the names of the
// blocks a document may be written from, the applicant's name and every figure
// the file holds, and the role's stored advertisement for the figures a gap may
// repeat, runs `researchNotesProblems`, and either refuses by name with
// `BatchRefused` (nothing written) or stamps the digest and writes
// `sync/<slug>/research-notes/<id>.json` atomically. Nothing repairs notes that
// were refused: asking again is a fresh answer through every check, and editing
// prose that has already been judged is not.
//
// It cannot read the pages behind the facts again. They were read when the
// facts were found (`researchEmployer`), and a set of notes that did not come
// from there carries nothing this door can tell from one that did. That is what
// the digest and `written_by` are for: they say which notes these are.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { companyKey } from "../apply/ledger.js";
import type { Profile } from "../profile.js";
import { loadProfileIndex, writableBlocks } from "../scoring/profile-index.js";
import { extractNumbers } from "../sot.js";
import { isSafeNotesId, notesDigest, researchNotesProblems, type NotesDraft } from "../research/role-notes.js";
import { coerceEmployerFact, loadVerifiedFacts } from "../research/employer-facts.js";
import type { EmployerFact, RoleResearchNotes } from "../research/types.js";
import { BatchRefused } from "./evaluations.js";

export const RESEARCH_NOTES_DIR = "research-notes";

/** The profile's sync directory, where `jobsDir` sits. `Profile` has no field for it. */
export function syncRootOf(profile: Profile): string {
  return dirname(profile.jobsDir);
}

/**
 * Check a set of notes and keep them.
 *
 * Throws `BatchRefused`, naming every problem, when they fail a check, and
 * writes nothing. Returns the notes as kept, digest stamped.
 */
export async function landResearchNotes(profile: Profile, notes: NotesDraft): Promise<RoleResearchNotes> {
  // The id is joined into a path below, so it is judged before anything else is
  // read or built from it.
  if (!isSafeNotesId(notes.id)) throw new BatchRefused(`research notes: id "${String(notes.id)}" is not a job id`);

  const sot = await readFile(profile.sotPath, "utf8");
  const index = await loadProfileIndex(profile.sotPath);
  const evaluation = await readRecord(join(profile.jobsDir, `${notes.id}.json`));
  const ad = await readRecord(join(profile.rawDir, `${notes.id}.json`));
  const problems = researchNotesProblems(notes, {
    writableBlockIds: new Set(writableBlocks(index).map((b) => b.id)),
    personName: index.name,
    sotNumbers: extractNumbers(sot),
    // The figures a gap may repeat come from the role's own advertisement on
    // disk, never from the notes: a draft cannot widen its own sources.
    adNumbers: extractNumbers(typeof ad?.body === "string" ? ad.body : ""),
  });
  // Whose notes these are is the role's to say, never the draft's: the facts
  // are verified against the store of the employer the role names.
  const role = roleCompany(evaluation, ad);
  if (role === null) {
    problems.push(`role ${notes.id} cannot be read (no evaluation and no advertisement naming its employer), so nothing says whose notes these are`);
  } else {
    if (typeof notes.company !== "string" || companyKey(notes.company) !== companyKey(role)) {
      problems.push(`the notes are for "${String(notes.company)}", and role ${notes.id} is advertised by "${role}"`);
    }
    problems.push(...(await unverifiedFacts(notes, role, syncRootOf(profile))));
  }
  if (problems.length > 0) {
    throw new BatchRefused(`${notes.id}: research notes refused. Write them again and re-land:\n${problems.map((p) => `    - ${p}`).join("\n")}`);
  }

  const kept: RoleResearchNotes = { ...notes, digest: notesDigest(notes) };
  await writeFileAtomic(join(syncRootOf(profile), RESEARCH_NOTES_DIR, `${notes.id}.json`), `${JSON.stringify(kept, null, 2)}\n`);
  return kept;
}

/**
 * The facts in a set of notes that the verified store does not hold as they
 * are: by id, with the same claim, quote, page and source. Empty for notes with
 * no facts, which have nothing to verify.
 *
 * Final review B, finding 9 (22 October 2026): this door kept whatever facts it
 * was handed. Its one caller copied them from what `researchEmployer` verified
 * (research/role-notes.ts), which made it safe in practice, but a fact's quote
 * is what a letter's statements about the employer rest on and what its close
 * is anchored in, and a later caller (an MCP route, a skill) could land a
 * quote no page ever held. The store is read whatever its age: carried notes
 * keep the facts they were written from. A store refreshed since, under new
 * ids, no longer vouches for old notes, which are then researched again.
 *
 * The store is the one for `company`, the employer the role itself names
 * (`roleCompany`), never the notes' own `company` field: a caller naming
 * another employer whose store holds facts would otherwise land them under
 * this role (security review of 217eaa5, 22 October 2026).
 */
async function unverifiedFacts(notes: NotesDraft, company: string, syncRoot: string): Promise<string[]> {
  // Not a list is `researchNotesProblems`' to report.
  if (!Array.isArray(notes.facts) || notes.facts.length === 0) return [];
  const store = await loadVerifiedFacts(syncRoot, company);
  if (store === null) {
    return [`its ${String(notes.facts.length)} fact(s) cannot be verified: no verified employer facts are on file for "${company}"`];
  }
  if (!store.researchable) {
    return [`the verified employer facts on file say "${company}" was not researched, so none of its facts (${notes.facts.map((f) => f.id).join(", ")}) can be one`];
  }
  const problems: string[] = [];
  for (const fact of notes.facts) {
    const kept = store.facts.find((f) => f.id === fact.id);
    if (kept === undefined) {
      problems.push(`fact ${fact.id} is not one of the verified employer facts on file for "${company}"`);
    } else if (kept.claim !== fact.claim || kept.quote !== fact.quote || kept.url !== fact.url || kept.source !== fact.source) {
      problems.push(`fact ${fact.id} does not carry the claim, quote, page and source the verified employer facts hold for it`);
    }
  }
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A role's evaluation or advertisement as a record, or null when it cannot be
 * read or is not one. The path is built from an id that has passed
 * `isSafeNotesId`.
 */
async function readRecord(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The employer the role names: its evaluation's company, else its raw
 * advertisement's, as the notes writer reads it (`job.company || ad.company`,
 * research/role-notes.ts). Null when neither can be read or names one: then the
 * notes are refused, and the draft's own field is never used in its place.
 */
function roleCompany(evaluation: Record<string, unknown> | null, ad: Record<string, unknown> | null): string | null {
  for (const record of [evaluation, ad]) {
    if (record !== null && typeof record.company === "string" && record.company.trim() !== "") return record.company;
  }
  return null;
}

function factsOf(value: unknown): EmployerFact[] | null {
  if (!Array.isArray(value)) return null;
  const out: EmployerFact[] = [];
  for (const entry of value) {
    const fact = coerceEmployerFact(entry);
    if (fact === null) return null;
    out.push(fact);
  }
  return out;
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null;
}

/**
 * The notes on file for a role, or null when there are none.
 *
 * Absent (or an id that is not a job id) is null. A file that is not a set of
 * notes is null too, which reads as "no notes" and so as not fresh: nothing is
 * sent from it and the role is prepared again. The digest returned is recomputed
 * from what is on disk and not the one stored, so notes edited by hand after
 * landing no longer match the documents written from them, which is the point
 * of having one. Any other failure to read the file is thrown.
 */
export async function loadResearchNotes(syncRoot: string, id: string): Promise<RoleResearchNotes | null> {
  if (!isSafeNotesId(id)) return null;
  let text: string;
  try {
    text = await readFile(join(syncRoot, RESEARCH_NOTES_DIR, `${id}.json`), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const facts = factsOf(parsed.facts);
  const angleFactIds = strings(parsed.angle_fact_ids);
  const leadWith = strings(parsed.lead_with);
  const gaps = strings(parsed.gaps);
  const prep = strings(parsed.interview_prep);
  const text5 = (key: string): string | null => (typeof parsed[key] === "string" ? (parsed[key] as string) : null);
  const company = text5("company");
  const jobTitle = text5("job_title");
  const standard = text5("standard");
  const writtenAt = text5("written_at");
  const writtenBy = text5("written_by");
  const summary = text5("summary");
  const angle = text5("angle");
  if (
    facts === null || angleFactIds === null || leadWith === null || gaps === null || prep === null ||
    company === null || jobTitle === null || standard === null || writtenAt === null || writtenBy === null ||
    summary === null || angle === null || typeof parsed.researchable !== "boolean" || parsed.id !== id
  ) {
    return null;
  }
  const draft: NotesDraft = {
    id,
    company,
    job_title: jobTitle,
    standard,
    written_at: writtenAt,
    written_by: writtenBy,
    researchable: parsed.researchable,
    summary,
    angle,
    angle_fact_ids: angleFactIds,
    facts,
    lead_with: leadWith,
    gaps,
    interview_prep: prep,
  };
  return { ...draft, digest: notesDigest(draft) };
}
