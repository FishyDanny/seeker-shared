// What a worker on somebody's own computer needs in order to apply for them.
//
// ## The gap this closes
//
// The desktop app has had an Apply button since it gained `apply.ts`, and the
// autopilot it runs reads every candidate from local disk: `jobs/<id>.json` for
// the score, `raw/<id>.json` for the URL, `resumes/<id>.pdf` to upload,
// `cover-letters/<id>.json` for the letter. Nothing in the app ever put those
// files there. Evaluations are written on the server, where the record is. So
// the app's autopilot read an empty directory, found nothing eligible, and
// reported a run with nothing to send -- which reads exactly like a night when
// nothing cleared the bar.
//
// This hands the app a copy of what it needs for the roles that could clear
// the bar, and nothing else.
//
// ## It is a read, and it is narrow
//
// - **Only roles at or above the profile's own `minScore`.** The autopilot
//   would drop the rest anyway, and a laptop does not need a copy of every ad
//   somebody was ever scored against.
// - **Documents that exist, as they are.** The operator's letter edits are
//   included because the autopilot merges them at send time, exactly as it does
//   on the server, and a letter somebody corrected must not go out uncorrected
//   because it was sent from a different machine.
// - **Nothing comes back.** The app writes these into its own data directory
//   as a working copy. The server's files remain the record and nothing syncs
//   the other way -- docs/desktop.md records why two-way sync is refused.
//
// Resume PDFs are not inlined; the app fetches each one through the existing
// `/api/resumes/:name`, which already resolves and checks the name.
//
// Each role's research notes travel too (21 October 2026). And when this server
// prepares documents just in time, it judges freshness here and hands over only
// the roles whose documents are fresh (`fresh_only`): the autopilot on a host
// that prepares sends only those, and a laptop judging it for itself would do
// it from an accident of its own environment -- refusing every role if a key
// happened to be in its shell, sending every old-style letter if not.
//
// A role held for the person is never handed over (21 October 2026): one with
// an application pack made for him to send himself, one being made now, or
// another listing of a role with a pack (held.ts). The laptop's autopilot
// reads its own disk, where no pack and no mark ever lands. The bundle is read
// once at the start of a run, so the authorise endpoint refuses a held role
// too, for a pack made while the laptop was working. A pack that will not
// read holds its role here too, and is named in `unreadable_packs`.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import { freshDocuments } from "./fresh-documents.js";
import { employerCooldownOnServer } from "./employer-cooldown.js";
import { readOutreachRecord } from "./outreach-record.js";
import { holdOnServer, movedByRoleOnServer, movedListingOnServer, movedRolesOnServer, readHoldFiles } from "./held.js";
import { ledgerEntriesFor } from "./ledger-routes.js";
import type { ProfileDirs } from "./profiles.js";

export interface BundleRole {
  id: string;
  score: number;
  evaluation: unknown;
  raw: unknown;
  /** Raw ads for the listings dedupe grouped with this one, keyed by id. */
  copies: Record<string, unknown>;
  letter: unknown | null;
  letter_edit: unknown | null;
  /**
   * The research notes the role's documents were written from
   * (`research-notes/<id>.json`), or null when there are none or they will not
   * parse. They travel with the documents written from them; the laptop does
   * not judge freshness from them (`fresh_only`).
   */
  research_notes: unknown | null;
  /** The resume file the evaluation points at, when it has been rendered. */
  resume_file: string | null;
}

export interface WorkerBundle {
  profile: string;
  min_score: number;
  /**
   * True when this server prepares documents just in time, and so sends only
   * documents written from each role's current research: then `roles` holds
   * only roles whose documents the server judged fresh (fresh-documents.ts),
   * and a laptop sends exactly those, never an old-style letter, without
   * judging freshness from its own environment.
   */
  fresh_only: boolean;
  roles: BundleRole[];
  /** Roles at or above `min_score` left out because their documents are not fresh. Zero unless `fresh_only`. */
  not_fresh: number;
  /** Roles at or above `min_score` left out because an application was made, or is being made, for the person to send himself. */
  held_for_you: number;
  /**
   * Roles at or above `min_score` left out because the person moved them, or
   * another listing of them, past New Match (final review C4): a laptop reads
   * no status of its own, so a role he archived is never handed to it.
   */
  not_new_match: number;
  /**
   * Roles at or above `min_score` left out because their employer has had an
   * application inside the policy's cooldown: one sent (the ledger), or one
   * made, or being made, for the person to send himself. The authorise
   * endpoint refuses such a role to a policy, so a laptop that read its form
   * would only be refused at the end (final review C-N1, 22 October 2026).
   */
  same_employer: number;
  /** Roles whose application pack, or mark of one being made, will not read. Each is held, and left out, as its role. */
  unreadable_packs: string[];
  /** Files the autopilot reads whole, passed through as text. Null when absent. */
  files: {
    queue: string | null;
    applyability: string | null;
    liveness: string | null;
    /**
     * The answers the operator typed for questions USER.md withholds. Read by
     * the plan builder; without it every form asking for a salary band pauses
     * on a laptop and not on the server, for the same profile.
     */
    answers: string | null;
  };
  generated_at: string;
}

/** The most roles one bundle carries. The daily cap is single figures. */
export const MAX_BUNDLE_ROLES = 60;

async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;
/** A bare PDF filename: no separators, no parent references, no control characters. */
function safeResumeFile(name: string): boolean {
  return (
    name.length <= 220 &&
    /\.pdf$/i.test(name) &&
    !/[\\/]/.test(name) &&
    !name.includes("..") &&
    !/[\u0000-\u001f]/.test(name)
  );
}

/**
 * The other listings of each role, keyed by every member of a duplicate group
 * (primary first, the member itself left out) -- the same map the autopilot's
 * `loadDuplicateCopies` builds, since the evaluation may sit on a copy whose
 * SEEK listing is the primary (4 October 2026).
 */
function duplicateCopies(queueText: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (queueText === null) return out;
  try {
    const queue = JSON.parse(queueText) as { duplicates?: Array<{ primary?: unknown; copies?: unknown }> };
    for (const group of queue.duplicates ?? []) {
      if (typeof group.primary !== "string" || !Array.isArray(group.copies)) continue;
      const members = [group.primary, ...group.copies.filter((c): c is string => typeof c === "string")].filter((m) =>
        SAFE_ID.test(m),
      );
      for (const member of members) {
        out.set(
          member,
          members.filter((m) => m !== member),
        );
      }
    }
  } catch {
    // An unreadable queue means no duplicates are known, which only narrows what
    // can be applied through. It never widens it.
  }
  return out;
}

/** What the bundle is built under; each is the route's answer, passed in so a test decides it. */
export interface BundleOptions {
  /**
   * The server's own answer to whether it prepares just in time
   * (`serverPreparesJustInTime`), passed in by the route so a test decides it
   * rather than whichever environment runs the test.
   */
  freshOnly: boolean;
  /** The policy's `employerCooldownDays`; 0 is off. The employer rule is asked here as the authorise endpoint asks it. */
  employerCooldownDays: number;
}

/** The employer and role one record names, each "" when it names none. */
function namesOf(record: unknown): { company: string; title: string } {
  const r = typeof record === "object" && record !== null ? (record as Record<string, unknown>) : {};
  return { company: typeof r.company === "string" ? r.company : "", title: typeof r.job_title === "string" ? r.job_title : "" };
}

export async function buildWorkerBundle(dirs: ProfileDirs, minScore: number, options: BundleOptions): Promise<WorkerBundle> {
  const queue = await readText(dirs.queueFile);
  const copies = duplicateCopies(queue);
  // Read before anything else. A pack or a mark that will not read holds its
  // role, and is named; only a directory that cannot be listed, or a status
  // file that will not read, stops the bundle.
  const hold = await readHoldFiles(dirs.syncRoot);
  const movedRoles = await movedRolesOnServer(dirs.syncRoot, hold.statuses);
  // The ledger, strictly: the authorise endpoint refuses a policy when it will
  // not read, because an unreadable ledger is never an empty one.
  const ledger = await ledgerEntriesFor(dirs);
  // The speculative letters he sent count against their employers too; a
  // record that will not read refuses the bundle, as the ledger does.
  const approaches = (await readOutreachRecord(dirs)).approaches;
  const now = new Date();

  let names: string[] = [];
  try {
    names = (await readdir(dirs.jobsDir)).filter((n) => n.endsWith(".json"));
  } catch {
    names = [];
  }

  const scored: Array<{ id: string; score: number; evaluation: Record<string, unknown> }> = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!SAFE_ID.test(id)) continue;
    const evaluation = await readJson(join(dirs.jobsDir, name));
    if (typeof evaluation !== "object" || evaluation === null) continue;
    const score = (evaluation as Record<string, unknown>).fitness_score;
    if (typeof score !== "number" || score < minScore) continue;
    scored.push({ id, score, evaluation: evaluation as Record<string, unknown> });
  }
  scored.sort((a, b) => b.score - a.score);

  const edits = (await readJson(dirs.coverLetterEditsFile)) as Record<string, unknown> | null;

  const roles: BundleRole[] = [];
  let notFresh = 0;
  let heldForYou = 0;
  let notNewMatch = 0;
  let sameEmployer = 0;
  for (const { id, score, evaluation } of scored) {
    if (roles.length >= MAX_BUNDLE_ROLES) break;
    // The employer and role the authorise endpoint matches on: the
    // evaluation's, each falling back to the raw ad's, as the autopilot's
    // candidate takes them (final review C9 and C-N1). The raw ad is read
    // here only when the evaluation names neither.
    const own = namesOf(evaluation);
    const fallback = own.company !== "" && own.title !== "" ? own : namesOf(await readJson(join(dirs.rawDir, `${id}.json`)));
    const company = own.company || fallback.company;
    const title = own.title || fallback.title;
    // His status first, as the autopilot asks it: a role any of whose
    // listings he moved past New Match, or whose employer and role he moved
    // under another id, is his decision (final review C4). The laptop reads no
    // status of its own, so it is never handed over.
    if (movedListingOnServer([id, ...(copies.get(id) ?? [])], hold.statuses) !== null || movedByRoleOnServer({ company, title }, movedRoles) !== null) {
      notNewMatch += 1;
      continue;
    }
    if (holdOnServer({ id, company, title }, hold.held) !== null) {
      heldForYou += 1;
      continue;
    }
    // The employer rule, as the authorise endpoint asks it: the ledger and the
    // held list against the policy's cooldown. A nameless employer is never
    // compared.
    if (employerCooldownOnServer(ledger, company, options.employerCooldownDays, now, hold.held, approaches).duplicate) {
      sameEmployer += 1;
      continue;
    }
    // On a server that prepares, a role whose documents were written before
    // research, or from notes that have since changed, is not handed over: the
    // server's own autopilot would not send it (Global Constraint 28), and a
    // laptop must not either. It waits for the server's next prepare step.
    if (options.freshOnly && !(await freshDocuments(dirs.syncRoot, id, score >= CONFIG.coverLetterThreshold)).fresh) {
      notFresh += 1;
      continue;
    }
    const raw = await readJson(join(dirs.rawDir, `${id}.json`));
    if (raw === null) continue;
    const copyAds: Record<string, unknown> = {};
    for (const copyId of copies.get(id) ?? []) {
      const copy = await readJson(join(dirs.rawDir, `${copyId}.json`));
      if (copy !== null) copyAds[copyId] = copy;
    }
    const resumePath = typeof evaluation.resume_path === "string" ? evaluation.resume_path.trim() : "";
    const resumeFile = resumePath !== "" ? resumePath : `${id}.pdf`;
    roles.push({
      id,
      score,
      evaluation,
      raw,
      copies: copyAds,
      letter: await readJson(join(dirs.coverLettersDir, `${id}.json`)),
      letter_edit: edits?.[id] ?? null,
      research_notes: await readJson(join(dirs.syncRoot, "research-notes", `${id}.json`)),
      resume_file: safeResumeFile(resumeFile) ? resumeFile : null,
    });
  }

  return {
    profile: dirs.slug,
    min_score: minScore,
    fresh_only: options.freshOnly,
    roles,
    not_fresh: notFresh,
    held_for_you: heldForYou,
    not_new_match: notNewMatch,
    same_employer: sameEmployer,
    unreadable_packs: [...new Set(hold.held.filter((h) => h.state === "unreadable" || h.state === "unreadable-pending").map((h) => h.id))],
    files: {
      queue,
      applyability: await readText(join(dirs.syncRoot, "applyability.json")),
      liveness: await readText(join(dirs.syncRoot, "liveness.json")),
      answers: await readText(dirs.applyAnswersFile),
    },
    generated_at: new Date().toISOString(),
  };
}
