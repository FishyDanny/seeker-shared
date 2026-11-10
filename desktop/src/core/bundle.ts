// Writing the server's scored jobs onto this machine, so the autopilot can see
// them.
//
// The autopilot reads every candidate from local disk: `jobs/<id>.json` for the
// score, `raw/<id>.json` for the URL, `resumes/<file>.pdf` to upload,
// `cover-letters/<id>.json` for the letter, and `research-notes/<id>.json` for
// whether the documents were written from the role's current research (21
// October 2026). Evaluations are written on the
// server, and until this existed nothing ever put them on a laptop. The app's
// Apply therefore read an empty directory and reported nothing eligible, which
// reads exactly like a night when nothing cleared the bar.
//
// Kept free of Electron so it can be run and tested outside the app: the caller
// supplies the two fetches and where the data lives.
//
// Which documents may be sent is the server's judgement, not this machine's.
// Since 21 October 2026 a server that prepares documents just in time hands
// over only the roles whose documents it judged written from current research
// (`fresh_only`), with the notes they were written from. Nothing here judges
// freshness again: this machine holds no key and no resume text, and its
// verdict would be an accident of its environment.
//
// The directories it fills are replaced whole each time. They are this
// machine's working copy of the server's record, never a record of their own,
// and a role the server has since dropped must not stay eligible here. Pulled
// ads go into `raw/` because that is where the autopilot looks. The server
// leaves an id it already holds alone (`write-raw.ts`), so a later search that
// pushes `raw/` back does not re-stamp them as newly found.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface BundleRole {
  id?: unknown;
  evaluation?: unknown;
  raw?: unknown;
  copies?: unknown;
  letter?: unknown;
  letter_edit?: unknown;
  /** The research notes the documents were written from, or null. */
  research_notes?: unknown;
  resume_file?: unknown;
}

export interface ApplyBundle {
  min_score?: unknown;
  /** True when the server prepares just in time and hands over only roles whose documents it judged fresh. */
  fresh_only?: unknown;
  /** Roles the server left out because their documents are not fresh yet. */
  not_fresh?: unknown;
  /** Roles the server left out because an application was made, or is being made, for the person to send himself. */
  held_for_you?: unknown;
  /** Roles left out because the person moved them past New Match. */
  not_new_match?: unknown;
  /** Roles left out because their employer has had an application inside the cooldown. */
  same_employer?: unknown;
  /** Roles whose application pack will not read on the server; each is held. */
  unreadable_packs?: unknown;
  roles?: BundleRole[];
  files?: { queue?: unknown; applyability?: unknown; liveness?: unknown; answers?: unknown };
}

export interface BundleIo {
  /** The bundle as the server sent it, or a status when it did not. */
  fetchBundle(): Promise<{ status: number; body: string }>;
  /** One resume PDF by its published name, or null. */
  fetchResume(name: string): Promise<Buffer | null>;
}

export interface BundleResult {
  /** Roles written, or null when the server could not be read. */
  ready: number | null;
  missingResume: number;
  minScore: string;
  /**
   * Roles the server left out because their documents were not yet written
   * from research. They are prepared on the server and arrive in a later pull;
   * this machine never judges that itself.
   */
  notFresh: number;
  /**
   * Roles the server left out because an application pack was made, or is
   * being made, for the person to send himself: the server's autopilot never
   * sends one, and this machine's must not either.
   */
  heldForYou: number;
  /**
   * Roles the server left out because the person moved them past New Match, or
   * their employer has had an application lately (the cooldown, which an
   * application sent, or made or being made for him, counts toward): the
   * autopilot leaves both alone, and a pull of nothing must not read as
   * nothing scoring high enough.
   */
  ruledOut: number;
  /** Roles whose application pack the server could not read; each is held, and said. */
  unreadablePacks: string[];
  /** Why it could not be read, when it could not. */
  problem: string | null;
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

/** A bare PDF filename, re-checked here because it becomes a path on this disk. */
export function safeResumeFile(name: string): boolean {
  return /\.pdf$/i.test(name) && !/[\\/]/.test(name) && !name.includes("..") && name.length <= 220;
}

export async function writeApplyBundle(syncRoot: string, io: BundleIo): Promise<BundleResult> {
  const res = await io.fetchBundle();
  if (res.status !== 200) {
    return { ready: null, missingResume: 0, minScore: "", notFresh: 0, heldForYou: 0, ruledOut: 0, unreadablePacks: [], problem: `Could not read your scored jobs from the website (error ${String(res.status)}).` };
  }
  let bundle: ApplyBundle;
  try {
    bundle = JSON.parse(res.body) as ApplyBundle;
  } catch {
    return { ready: null, missingResume: 0, minScore: "", notFresh: 0, heldForYou: 0, ruledOut: 0, unreadablePacks: [], problem: "The website answered something unexpected about your scored jobs." };
  }

  const dirs = {
    jobs: join(syncRoot, "jobs"),
    raw: join(syncRoot, "raw"),
    letters: join(syncRoot, "cover-letters"),
    resumes: join(syncRoot, "resumes"),
    // The notes each role's documents were written from. Replaced whole like
    // the documents, so notes the server has since replaced do not stay here
    // and make an old document read as written from them.
    notes: join(syncRoot, "research-notes"),
  };
  for (const dir of [dirs.jobs, dirs.letters, dirs.resumes, dirs.notes]) {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
  }
  await mkdir(dirs.raw, { recursive: true });

  const edits: Record<string, unknown> = {};
  let ready = 0;
  let missingResume = 0;
  for (const role of bundle.roles ?? []) {
    if (typeof role.id !== "string" || !SAFE_ID.test(role.id)) continue;
    const id = role.id;
    await writeFile(join(dirs.jobs, `${id}.json`), JSON.stringify(role.evaluation, null, 2), "utf8");
    await writeFile(join(dirs.raw, `${id}.json`), JSON.stringify(role.raw, null, 2), "utf8");
    if (typeof role.copies === "object" && role.copies !== null) {
      for (const [copyId, ad] of Object.entries(role.copies as Record<string, unknown>)) {
        if (SAFE_ID.test(copyId)) {
          await writeFile(join(dirs.raw, `${copyId}.json`), JSON.stringify(ad, null, 2), "utf8");
        }
      }
    }
    if (role.letter !== null && role.letter !== undefined) {
      await writeFile(join(dirs.letters, `${id}.json`), JSON.stringify(role.letter, null, 2), "utf8");
    }
    if (role.letter_edit !== null && role.letter_edit !== undefined) edits[id] = role.letter_edit;
    if (role.research_notes !== null && role.research_notes !== undefined) {
      await writeFile(join(dirs.notes, `${id}.json`), JSON.stringify(role.research_notes, null, 2), "utf8");
    }

    const pdf =
      typeof role.resume_file === "string" && safeResumeFile(role.resume_file)
        ? await io.fetchResume(role.resume_file)
        : null;
    if (pdf !== null && typeof role.resume_file === "string") {
      await writeFile(join(dirs.resumes, role.resume_file), pdf);
    } else {
      missingResume += 1;
    }
    ready += 1;
  }

  await writeFile(join(syncRoot, "cover-letter-edits.json"), JSON.stringify(edits, null, 2), "utf8");
  const whole: Array<[string, unknown]> = [
    ["queue.json", bundle.files?.queue],
    ["applyability.json", bundle.files?.applyability],
    ["liveness.json", bundle.files?.liveness],
    ["apply-answers.json", bundle.files?.answers],
  ];
  for (const [name, text] of whole) {
    if (typeof text === "string") await writeFile(join(syncRoot, name), text, "utf8");
    else await rm(join(syncRoot, name), { force: true });
  }

  return {
    ready,
    missingResume,
    minScore: typeof bundle.min_score === "number" ? String(bundle.min_score) : "your minimum",
    notFresh: typeof bundle.not_fresh === "number" ? bundle.not_fresh : 0,
    heldForYou: typeof bundle.held_for_you === "number" ? bundle.held_for_you : 0,
    ruledOut:
      (typeof bundle.not_new_match === "number" ? bundle.not_new_match : 0) + (typeof bundle.same_employer === "number" ? bundle.same_employer : 0),
    unreadablePacks: Array.isArray(bundle.unreadable_packs) ? bundle.unreadable_packs.filter((id): id is string => typeof id === "string") : [],
    problem: null,
  };
}
