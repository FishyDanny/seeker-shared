// "Make my application": one role, end to end, under the model-run lock.
//
//   npx tsx src/make-application.ts --profile <slug> <job id>
//
// The button on a role's page (server/src/pipeline-run.ts spawns this). It
// runs, for the one role named, what Danny's own hand process does, and leaves
// the folder he checks and sends himself:
//
//   score    only when the role has no score from a model, or an estimate. A
//            model score is never asked for again: re-rolling a judgement
//            until it flatters is the move CLAUDE.md forbids. A score at or
//            above the threshold lands with a tailored resume (the door
//            refuses one without), so this step is writing: filed under
//            `write`, inside the day's ceiling, which is asked first. Prepare
//            then writes the resume again from the research; the first one is
//            the price of a score the door will accept.
//   research, resume, letter
//            `score:ai --prepare --for-person` for this id: the employer
//            researched, the notes landed, the resume and the letter written
//            from them through the doors, inside the day's ceiling. No reviewer
//            (he is the reviewer) and no why-this-role answer (the button never
//            drafts one; the answers file shows his own line beside the
//            question instead).
//   answers  a Greenhouse or Lever form read through `buildPlan`, which needs
//            no browser; a SEEK form read in the last fortnight is used as it
//            is; otherwise the answers file is his recorded answer sheet.
//   render   the resume PDF through render-resume.ts, and the letter PDF
//            through pdflatex. The letter PDF is optional: the Pi has no TeX,
//            and the workstation renders it when it pulls the pack.
//   pack     `assemblePack`, which writes pack.json last.
//
// Each part prints `step: <name>` as it starts, which the role page shows while
// the run is going, and the last line is `{"pack": "applications/<id>/pack.json",
// "files": N}`. It works for any role on the board, including the hand-over
// roles nothing can send.
//
// ## What it refuses, and how it says so
//
// Exit 3, with `make-application: <reason>`, when the role cannot have one:
// reserved; scored by a model under the tailoring threshold (or under the
// letter threshold, since a pack needs a letter); an evaluation citing no
// evidence; already in the submission ledger, by its id or by the employer and
// role under another id; authorised by the autopilot's policy within the last
// hour, so its send may be going now; a profile no account owns;
// scoring left to the operator's Claude Code session, while that session is on
// duty, for a role that needs a score; or a host where nothing can research
// and write for the profile: no provider key, and no Claude CLI configured for
// it (`preparingRoute`, 23 October 2026).
//
// Scoring left to the session follows `judgementRoute`, as every other step
// that spends the key does (ruling D2, 22 October 2026). A session that sat
// within `judgementFallbackMinutes` scores the role at its next sitting, and the
// role waits for it. A session quiet for longer hands the score to the key,
// inside the day's ceiling, so a role he pasted at night is not left waiting
// for a sitting that is not coming. Until then this refused whenever scoring
// was left to the session, whether or not the session was there. For a role a
// model already scored, each of these is decided before anything is asked of
// a model or held. A role that has to be scored first can only be judged on
// its threshold and its evidence after that score, so for it those two come
// after the score step.
//
// Exit 3 too, at the last moment, when the role moved while the run worked
// (final review C2, 22 October 2026): immediately before the pack is assembled
// the ledger is read again, by id and by employer and role, and so are the
// autopilot's authorisations, and a role the autopilot sent, or authorised,
// since the run began is not packed. The autopilot may have passed its last
// check for the role and begun sending it a moment before the button was
// pressed; its ledger row then lands mid-run, and a pack made after it would
// reach his vault as an application to send. The documents stay; the pack is
// not made.
//
// Exit 1 when it tried and did not finish: the day's ceiling has no room for
// the score step, the documents did not come back written from current
// research (a door refused them, the ceiling stopped the writing), the resume
// PDF could not be rendered, or the pack could not be assembled. Nothing old-style is ever packed: freshness is checked
// after preparing and again before packing, because the prepare step reports a
// refused role only in its own lines, and a pack of documents written before
// research would be the old-style application this whole design replaces.
//
// Exit 4 when another run that uses the AI holds the profile's lock, and 2 for
// an argument that is not one job id.
//
// ## It holds the role from the start
//
// `pack.json` holds a role from the autopilot until he says he sent it, and it
// is written in the last second of a run that takes minutes. So the role is
// marked as soon as anything is about to be spent on it
// (`applications/<id>/pending.json`, application-pack.ts), the autopilot's held
// list reads the mark, and the mark is removed when the run ends, whichever way
// it ends. A run killed outright leaves a mark that holds nothing once its lock
// is gone. The mark names the employer and the role, so it holds the role's
// other listings as a pack does.
//
// ## What it never does
//
// It writes no prose and no document of its own: everything it packs came
// through a `land/` door. It writes nothing under profiles/ and none of the
// dashboard's own files. It sends nothing: a pack is for a person to send.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ceilingRefusal,
  judgementLeftToSession,
  runAiScoring,
  underCeiling,
  wantsLetter,
  type PrepareOutcome,
  type ResearchTransport,
} from "./ai-score.js";
import { describeFailure } from "./ai/client.js";
import { setUsageContext } from "./ai/usage.js";
import { APPLICATIONS_DIR, PACK_FILE, PLAN_USABLE_DAYS, assemblePack, clearPending, markPending } from "./application-pack.js";
import { knownGreenhouseSlug, locateForm } from "./apply/fields.js";
import { companyKey, NAMELESS_EMPLOYER, readLedger, titleKey, type LedgerEntry } from "./apply/ledger.js";
import { modelRunHolder } from "./apply/model-run-lock.js";
import { buildPlan, hashPlan } from "./apply/plan.js";
import { writeFileAtomic } from "./atomic-write.js";
import { CONFIG } from "./config.js";
import { loadEnv } from "./env.js";
import { LOCK_HELD_EXIT, withModelRunLock } from "./model-run.js";
import { claudeCliRoute, preparingRoute } from "./model-route.js";
import { judgementRoute } from "./judgement-route.js";
import { isOwned } from "./ownership.js";
import { REPO_ROOT, ROOT } from "./paths.js";
import { resolveSlug, stripProfileArgs, type Profile } from "./profile.js";
import { renderLetterPdf, type LetterCompiler } from "./render-cover-letter.js";
import { freshDocuments, preparesJustInTime } from "./research/fresh.js";
import { isSafeNotesId } from "./research/role-notes.js";
import { isEstimate } from "./scoring/instrument.js";
import type { JobOpportunity, RawAd } from "./types.js";

/** The role cannot have an application made for it. */
export const CANNOT_EXIT = 3;
/** The arguments do not name one job. */
export const USAGE_EXIT = 2;

const USAGE = "usage: make-application --profile <slug> <job id>";

export interface MakeApplicationOptions {
  /**
   * How research reads the pages it cites. The real, pinned transport when
   * absent, which is always the case from the command line: a test serves the
   * pages itself and touches no network.
   */
  researchTransport?: ResearchTransport;
  /** How the letter's TeX becomes a PDF. pdflatex (or `PDFLATEX`) when absent. */
  compileLetter?: LetterCompiler;
}

/**
 * The command line, as the server spawns it: `--profile <slug> <job id>`, under
 * the profile's model-run lock. Returns the exit code; prints every reason.
 */
export async function runMakeApplication(argv: string[], options: MakeApplicationOptions = {}): Promise<number> {
  const rest = stripProfileArgs(argv);
  const id = rest[0];
  if (rest.length !== 1 || id === undefined || id.startsWith("-")) {
    console.error(`make-application: ${USAGE}`);
    return USAGE_EXIT;
  }
  // The id is joined into paths and handed to a child process.
  if (!isSafeNotesId(id)) {
    console.error(`make-application: "${id}" is not a job id`);
    return USAGE_EXIT;
  }

  const result: { code: number | null } = { code: null };
  const before = process.exitCode;
  process.exitCode = undefined;
  try {
    await withModelRunLock(
      "make-application",
      async (profile) => {
        result.code = await makeApplication(profile, id, options);
      },
      resolveSlug(argv),
    );
    // The body never ran: withModelRunLock refused, naming the holder.
    if (result.code === null) return Number(process.exitCode ?? LOCK_HELD_EXIT) || LOCK_HELD_EXIT;
    return result.code;
  } catch (err: unknown) {
    console.error(`make-application: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    process.exitCode = before;
  }
}

/** Print the reason on the line the server reads, and hand back the code. */
function refuse(code: number, reason: string): number {
  console.error(`make-application: ${reason}`);
  return code;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Why a reserved role has none, or null. Read off any evaluation: the stamp is the ad's own sentence, never a model's. */
function reserved(job: JobOpportunity): string | null {
  return job.restricted ? `the role is reserved (${job.restricted.rule}), so Seeker writes no application for it` : null;
}

/** Why a role a model scored cannot have an application made, or null. */
function cannotHaveOne(job: JobOpportunity): string | null {
  const tailor = CONFIG.tailorThreshold;
  const letter = CONFIG.coverLetterThreshold;
  const score = job.fitness_score;
  if (typeof score !== "number" || score < tailor) {
    return `it scored ${String(score)}, under the tailoring threshold of ${String(tailor)}: Seeker writes a tailored resume only for roles scoring ${String(tailor)} or more`;
  }
  if (!Array.isArray(job.source_of_truth_blocks) || job.source_of_truth_blocks.length === 0) {
    return "its evaluation cites no evidence from your record, so there is nothing to write a resume or a letter from";
  }
  if (score < letter) {
    return `it scored ${String(score)}, under the cover letter threshold of ${String(letter)}, and an application pack needs a letter`;
  }
  return null;
}

/**
 * How long a policy authorisation is taken to have a send behind it that may
 * still be going. The autopilot authorises immediately before it drives SEEK's
 * form, a walk of minutes, and writes the ledger when it submits; an hour
 * covers that walk many times over. A send that stopped short leaves its
 * authorisation behind, and the button works again an hour on.
 */
const IN_FLIGHT_MINUTES = 60;

/** The role as the ledger keys it: its id, and the employer and role it names. */
interface RoleNames {
  id: string;
  company: string;
  title: string;
}

/**
 * The ledger's employer-and-role key for a role, or null when it cannot be
 * compared: an empty employer or role, or an advertiser that will not say who
 * it is, whose roles of one title are not one role (the server's
 * `ledgerBlocker` draws the same line).
 */
function comparableKey(company: string, title: string): string | null {
  const c = companyKey(company);
  const t = titleKey(title);
  return c === "" || t === "" || NAMELESS_EMPLOYER.test(c) ? null : `${c}|${t}`;
}

/**
 * The ledger's record of this role, by its id or by the employer and role
 * under another id (a repost, another listing), or null. The ledger is read as
 * the autopilot reads it: absent is nothing sent, and one that will not read
 * throws.
 */
async function sentAlready(syncRoot: string, role: RoleNames): Promise<LedgerEntry | null> {
  const key = comparableKey(role.company, role.title);
  const ledger = await readLedger(syncRoot);
  return ledger.entries.find((e) => e.job_id === role.id || (key !== null && `${e.company_key}|${e.title_key}` === key)) ?? null;
}

/** The employer and role a job names: its evaluation's, each falling back to its raw ad's, as the autopilot reads them. */
async function namesOf(profile: Profile, id: string): Promise<RoleNames> {
  const job = isSafeNotesId(id) ? await readJson<{ company?: unknown; job_title?: unknown }>(join(profile.jobsDir, `${id}.json`)) : null;
  const ad = isSafeNotesId(id) ? await readJson<{ company?: unknown; job_title?: unknown }>(join(profile.rawDir, `${id}.json`)) : null;
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  return { id, company: text(job?.company) || text(ad?.company), title: text(job?.job_title) || text(ad?.job_title) };
}

/**
 * A policy authorisation for this role recorded at or after `since`: for its
 * id, or for another listing of it by employer and role. Null when there is
 * none. `apply-authorisations.json` is the dashboard's record, read here and
 * never written; absent is none, and one that will not read throws, since an
 * unreadable record of what the autopilot authorised cannot show it has not
 * authorised this role.
 */
async function policyAuthorisedSince(profile: Profile, syncRoot: string, role: RoleNames, since: number): Promise<{ id: string; at: string } | null> {
  let text: string;
  try {
    text = await readFile(join(syncRoot, "apply-authorisations.json"), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`apply-authorisations.json could not be read (${err instanceof Error ? err.message : String(err)}), so whether the autopilot is sending ${role.id} cannot be known`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`apply-authorisations.json could not be read (it is not JSON), so whether the autopilot is sending ${role.id} cannot be known`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`apply-authorisations.json could not be read (it is not a record of authorisations), so whether the autopilot is sending ${role.id} cannot be known`);
  }
  const key = comparableKey(role.company, role.title);
  for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { authorised_by: by, authorised_at: at } = entry as { authorised_by?: unknown; authorised_at?: unknown };
    if (by !== "policy" || typeof at !== "string") continue;
    const when = Date.parse(at);
    // A time that does not parse cannot be shown to be old.
    if (!Number.isNaN(when) && when < since) continue;
    if (id === role.id) return { id, at };
    if (key === null) continue;
    const other = await namesOf(profile, id);
    if (comparableKey(other.company, other.title) === key) return { id, at };
  }
  return null;
}

/** The clock time of an ISO timestamp, as a person reads it in a reason. */
function clockOf(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
}

/**
 * The exit code a step that reports failure through `process.exitCode` (as
 * `runAiScoring` does) left, without letting it escape into this run's own.
 */
async function exitCodeOf(work: () => Promise<void>): Promise<number> {
  const before = process.exitCode;
  process.exitCode = undefined;
  try {
    await work();
    return Number(process.exitCode ?? 0) || 0;
  } finally {
    process.exitCode = before;
  }
}

/** One pipeline script, run as every caller runs them: its own process, the same data root. */
function runScript(script: string, args: string[]): Promise<{ ok: boolean; lines: string[] }> {
  return new Promise((resolve) => {
    // node with the tsx loader, never a shell: every argument is its own argv
    // entry, and the id was checked above.
    const child = spawn(process.execPath, ["--import", "tsx", join("src", script), ...args], {
      cwd: join(REPO_ROOT, "pipeline"),
      env: { ...process.env, SEEKER_ROOT: ROOT },
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.on("error", (err: Error) => {
      resolve({ ok: false, lines: [`could not start ${script}: ${err.message}`] });
    });
    child.on("close", (code: number | null) => {
      resolve({ ok: code === 0, lines: out.split(/\r?\n/).filter((l) => l.trim() !== "") });
    });
  });
}

/**
 * The form the answers file is written from. A Greenhouse or Lever form is read
 * now, from the board's own published form, and written as the apply step
 * writes a plan (`plan_hash` included); nothing else is read here, because a
 * SEEK form needs a signed-in browser. Returns what it found, in words.
 */
async function readForm(profile: Profile, id: string, ad: RawAd, company: string, now: Date): Promise<string> {
  const slugHint = company === "" ? undefined : await knownGreenhouseSlug(profile.employersFile, company);
  // The ad's own page first, then where its Apply button goes: a SEEK ad that
  // hands off to a Greenhouse board is that board's form.
  const url = [ad.url, ad.apply_url].find((u): u is string => typeof u === "string" && u !== "" && locateForm(u, slugHint) !== null);
  if (url !== undefined) {
    const built = await buildPlan({
      slug: profile.slug,
      jobId: id,
      url,
      sotPath: profile.sotPath,
      answersFile: profile.applyAnswersFile,
      greenhouseSlug: slugHint,
      advertisedSalary: ad.salary_range,
      adLocation: ad.location,
    });
    if (built.plan !== null) {
      const plan = built.plan;
      await writeFileAtomic(
        join(profile.applyPlansDir, `${id}.json`),
        JSON.stringify({ ...plan, plan_hash: hashPlan(plan.fields, plan.form_url) }, null, 2),
      );
      const asked = plan.fields.filter((f) => f.input_type !== "attachment" && f.input_type !== "hidden").length;
      return `read the employer's published form: ${String(asked)} question(s), ${String(plan.unresolved.length)} left for you`;
    }
    return `the employer's form could not be read (${built.note ?? "no reason given"}); the answers file uses what is on disk`;
  }
  const onDisk = await readJson<{ generated_at?: unknown }>(join(profile.applyPlansDir, `${id}.json`));
  const readAt = typeof onDisk?.generated_at === "string" ? Date.parse(onDisk.generated_at) : Number.NaN;
  if (!Number.isNaN(readAt) && now.getTime() - readAt <= PLAN_USABLE_DAYS * 86_400_000) {
    return `the form read on ${new Date(readAt).toISOString().slice(0, 10)} is used as it is`;
  }
  return "no current reading of this role's form; the answers file is your recorded answer sheet";
}

/**
 * One role, end to end. The caller holds the profile's model-run lock; the
 * role's mark is taken here and removed on every way out.
 */
async function makeApplication(profile: Profile, id: string, options: MakeApplicationOptions): Promise<number> {
  const syncRoot = dirname(profile.jobsDir);
  try {
    // When this run began: an authorisation the autopilot records from here
    // on is one this run must not pack over.
    const startedAt = Date.now();
    // What is on disk, and what it already says. Nothing here spends anything.
    const ad = await readJson<RawAd>(join(profile.rawDir, `${id}.json`));
    if (ad === null || typeof ad.body !== "string" || ad.body.trim() === "") {
      return refuse(CANNOT_EXIT, `${id} has no advertisement on disk to make an application from`);
    }
    const job = await readJson<JobOpportunity>(join(profile.jobsDir, `${id}.json`));
    const company = (job?.company || ad.company || "").trim();
    const role = (job?.job_title || ad.job_title || "").trim();
    const names: RoleNames = { id, company, title: role };
    const sent = await sentAlready(syncRoot, names);
    if (sent !== null) {
      return refuse(
        CANNOT_EXIT,
        sent.job_id === id
          ? `the submission ledger already records an application for ${id}, so none is made again`
          : `the submission ledger already records an application for this role at ${sent.company}, listed as ${sent.job_id}, so none is made again`,
      );
    }
    // A send the autopilot authorised in the last hour may be going now.
    const authorised = await policyAuthorisedSince(profile, syncRoot, names, startedAt - IN_FLIGHT_MINUTES * 60_000);
    if (authorised !== null) {
      return refuse(
        CANNOT_EXIT,
        `the autopilot authorised ${authorised.id === id ? "this role" : `this role, listed as ${authorised.id},`} at ${clockOf(authorised.at)} and may be ` +
          `sending it now; if it did not go, make the application again an hour after that`,
      );
    }
    if (job !== null) {
      const why = reserved(job) ?? (isEstimate(job.scored_by) ? null : cannotHaveOne(job));
      if (why !== null) return refuse(CANNOT_EXIT, why);
    }
    if (!(await isOwned(join(ROOT, "config", "users.json"), profile.slug))) {
      return refuse(CANNOT_EXIT, `no account owns the profile "${profile.slug}"; applications are made only for somebody who can see them`);
    }
    const needsScore = job === null || isEstimate(job.scored_by);
    if (needsScore && judgementLeftToSession({})) {
      const judgement = await judgementRoute(syncRoot);
      if (judgement.route === "session") {
        return refuse(
          CANNOT_EXIT,
          `${id} has no score from a model yet, and scoring is left to your Claude Code session, which is on duty ` +
            `(${judgement.reason}). It waits for the session's next sitting; make the application again once it is scored.`,
        );
      }
      const scorer = claudeCliRoute(profile.slug, "score") === null ? "the key scores it" : "Claude scores it through the CLI";
      console.log(`make-application: ${id} has no score from a model yet, and ${scorer}: ${judgement.reason}`);
    }
    // The one definition of whether this host can research and write for the
    // profile (model-route.ts): a provider key, or Danny's subscription through
    // the CLI where it researches and writes for him. `runAiScoring` resolves
    // the routes it calls; only whether there are any is asked here.
    if (!preparesJustInTime(preparingRoute(profile.slug))) {
      return refuse(
        CANNOT_EXIT,
        "researching the employer and writing the documents need a provider key and its web search, or Claude through " +
          "the CLI for this profile, and this host has neither",
      );
    }
    // Scoring an estimate writes a tailored resume as well (the door requires
    // one at or above the threshold), so the whole step is writing: inside the
    // day's ceiling, asked before anything is held or called (ruling 384). On
    // Danny's subscription it costs no dollars and the ceiling is not asked.
    if (needsScore) {
      setUsageContext({ profile: profile.slug, step: "write" });
      const refused = await ceilingRefusal("resume", claudeCliRoute(profile.slug, "score"));
      if (refused !== null) return refuse(1, `stopped before scoring ${id}: ${describeFailure(refused)}`);
    }

    // Held from here: the autopilot's held list reads this mark.
    const lock = await modelRunHolder(syncRoot);
    if (lock === null || !lock.holder.startsWith("make-application")) {
      throw new Error("this run does not hold the profile's model-run lock, so it cannot hold the role while it works");
    }
    // The employer and the role, so the mark holds every other listing of the
    // role by the ledger's employer-and-role key, as a finished pack does
    // (final review C7/D4, 22 October 2026).
    await markPending(syncRoot, { id, company, role, made_at: new Date().toISOString(), run_since: lock.since });
    try {
      return await makeHeld(profile, id, ad, job, company, options, startedAt);
    } finally {
      await clearPending(syncRoot, id);
    }
  } catch (err: unknown) {
    return refuse(1, err instanceof Error ? err.message : String(err));
  }
}

/** The steps that spend, with the role held. */
async function makeHeld(
  profile: Profile,
  id: string,
  ad: RawAd,
  found: JobOpportunity | null,
  company: string,
  options: MakeApplicationOptions,
  startedAt: number,
): Promise<number> {
  const syncRoot = dirname(profile.jobsDir);
  let job = found;
  if (job === null || isEstimate(job.scored_by)) {
    console.log("step: score");
    // Under `write`, with the ceiling asked before every attempt, retries
    // included: the score call and the resume it lands with both count.
    const scored = await exitCodeOf(() => underCeiling("resume", () => runAiScoring(profile, { ids: [id], dryRun: false, rescore: false })));
    job = await readJson<JobOpportunity>(join(profile.jobsDir, `${id}.json`));
    if (job === null || isEstimate(job.scored_by)) {
      return refuse(1, `no score from a model was landed for ${id}${scored === 0 ? "" : ` (scoring exited ${String(scored)})`}; the lines above say why`);
    }
    const why = reserved(job) ?? cannotHaveOne(job);
    if (why !== null) return refuse(CANNOT_EXIT, why);
  }
  const scoredJob = job;

  // Research, the resume and the letter, for a person to send.
  const ended: { kind?: PrepareOutcome; outcome?: string } = {};
  const prepared = await exitCodeOf(() =>
    runAiScoring(profile, {
      prepare: true,
      forPerson: true,
      ids: [id],
      dryRun: false,
      rescore: false,
      researchTransport: options.researchTransport,
      progress: {
        step: (_role, step) => console.log(`step: ${step}`),
        ended: (_role, kind, outcome) => {
          ended.kind = kind;
          ended.outcome = outcome;
        },
      },
    }),
  );
  if (prepared !== 0) {
    return refuse(prepared === CANNOT_EXIT ? CANNOT_EXIT : 1, `preparing the documents stopped${ended.outcome === undefined ? ` (exit ${String(prepared)})` : `: ${ended.outcome}`}`);
  }
  // The prepare step reports a refused role only in its own lines, so what
  // is on disk decides: documents not written from current research are not
  // packed, whatever the reason.
  const needsLetter = wantsLetter(scoredJob, CONFIG.coverLetterThreshold);
  const fresh = await freshDocuments(syncRoot, id, needsLetter);
  if (!fresh.fresh) {
    return refuse(1, `the documents for ${id} were not written from current research, so nothing is packed: ${ended.outcome ?? fresh.why}`);
  }

  console.log("step: answers");
  const now = new Date();
  console.log(`  ${await readForm(profile, id, ad, company, now)}`);

  console.log("step: render");
  const resume = await runScript("render-resume.ts", ["--profile", profile.slug, id]);
  for (const line of resume.lines) console.log(`  ${line}`);
  if (!resume.ok) {
    return refuse(1, `the resume PDF could not be rendered (${resume.lines[resume.lines.length - 1] ?? "no output"}), and a pack needs one`);
  }
  const letter = await renderLetterPdf(profile, id, options.compileLetter === undefined ? {} : { compile: options.compileLetter });
  if (!letter.ok) {
    console.log(`  the letter PDF was not made (${letter.detail}); the pack goes without it, and the workstation renders it when it pulls the pack`);
  }

  // Again, at the last moment, as the ruling puts it: nothing old-style is packed.
  const still = await freshDocuments(syncRoot, id, needsLetter);
  if (!still.fresh) return refuse(1, `the documents for ${id} changed while it was being made and are no longer current: ${still.why}`);

  // And what the autopilot did while this run worked (final review C2): a
  // role it sent, or authorised and may be sending, is not packed. Read here,
  // immediately before the pack, where it is the last thing between a send
  // and a second copy of it in his vault. Either file unreadable stops it.
  const names = await namesOf(profile, id);
  const sent = await sentAlready(syncRoot, { ...names, company: names.company || company });
  if (sent !== null) {
    return refuse(
      CANNOT_EXIT,
      `the submission ledger recorded an application for ${sent.job_id === id ? id : `this role, listed as ${sent.job_id},`} while this one was ` +
        "being made, so nothing is packed: it has been sent",
    );
  }
  const authorised = await policyAuthorisedSince(profile, syncRoot, { ...names, company: names.company || company }, startedAt - IN_FLIGHT_MINUTES * 60_000);
  if (authorised !== null) {
    return refuse(
      CANNOT_EXIT,
      `the autopilot authorised ${authorised.id === id ? "this role" : `this role, listed as ${authorised.id},`} at ${clockOf(authorised.at)} while ` +
        "this one was being made, and may be sending it, so nothing is packed",
    );
  }

  console.log("step: pack");
  const manifest = await assemblePack(profile, id, new Date());
  await clearPending(syncRoot, id);
  console.log(`{"pack": ${JSON.stringify(`${APPLICATIONS_DIR}/${id}/${PACK_FILE}`)}, "files": ${String(manifest.files.length)}}`);
  return 0;
}

// Only when run as a CLI, so a test can import `runMakeApplication`.
if (process.argv[1]?.endsWith("make-application.ts") === true || process.argv[1]?.endsWith("make-application.js") === true) {
  // The key as it stands on disk, as ai-score.ts reads it: a key saved on the
  // settings page after the server started is in `.env` and not in the
  // environment the server hands down. The real environment still wins.
  loadEnv();
  runMakeApplication(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error("make-application failed:", err);
      process.exitCode = 1;
    });
}
