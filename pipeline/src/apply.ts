// Pipeline step 7 — build the fill plan for a role's application form.
//
// This step never submits anything and has no code path that could. It reads a
// published form, matches it against the answer bank, and writes what it worked
// out to `sync/<slug>/apply-plans/<id>.json` for the operator to review in the
// dashboard. Submission is a separate thing behind an explicit authorisation,
// and `docs/auto-apply.md` sets out why the two are not the same button.
//
//   npm run apply -- --profile danny --answers          # print the bank as JSON
//   npm run apply -- --profile danny <job-id>           # build and write a plan
//   npm run apply -- --profile danny <job-id> --dry-run # print it, write nothing
//   npm run apply -- --profile danny --all --limit 10   # the first 10 above the threshold
//   npm run apply -- --profile danny --all --employer-only   # the same, leaving SEEK roles out
//   npm run apply -- --profile danny --benchmark        # measure the fill rate
//
// SEEK Quick Apply needs a signed-in browser, because SEEK publishes no form:
//
//   npm run apply -- --profile danny --seek-login       # one-time, you sign in
//   npm run apply -- --profile danny --seek-login --login-timeout 15   # a longer window
//   npm run apply -- --profile danny --seek-login --auto-code          # no person at all
//   npm run apply -- --profile danny --seek-probe 93567682   # read a form, never submits
//   npm run apply -- --profile danny <id> --drive            # fill it, stop at review
//   npm run apply -- --profile danny <id> --drive --submit   # fill it and send it
//
// Unattended, against the standing policy in config/auto-apply-policy.json:
//
//   npm run apply -- --profile danny --autopilot --dry-run   # what it WOULD send
//   npm run apply -- --profile danny --autopilot             # send it
//   npm run apply -- --profile danny --drive <id> --submit --despite-ledger   # a deliberate re-application
//   npm run apply -- --profile danny --heartbeat             # is the session alive?
//   npm run apply -- --profile danny --import-ledger <path>  # seed the duplicate record
//
// `--answers` exists so the dashboard has exactly one implementation of "what
// does USER.md say". The server shells out to it rather than parsing USER.md a
// second time, the same way it runs the contact verifier rather than reimplement
// MX lookups: two parsers would eventually disagree about someone's work rights
// in front of them, and there would be no way to tell which was right.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isEstimate } from "./scoring/instrument.js";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { loadProfile, resolveSlug } from "./profile.js";
import type { Profile } from "./profile.js";
import { CONFIG } from "./config.js";
import { deriveAnswerBank } from "./apply/answers.js";
import { buildPlan, hashPlan, mergeOperatorAnswers, readOperatorAnswers } from "./apply/plan.js";
import { knownGreenhouseSlug, locateForm, locateSeekJob } from "./apply/fields.js";
import { sendableIds } from "./work-list.js";
import { driveSeekApplication, writeRunRecord } from "./apply/seek-driver.js";
import { runBenchmark } from "./apply/benchmark.js";
import type { BrowserContext } from "playwright";
import {
  captureSession,
  captureSessionWithEmailedCode,
  ensureIgnored,
  openSignedInContext,
  sessionLiveness,
  sessionStatus,
  verifySignedIn,
} from "./apply/seek-session.js";
import { readOperatorEmail } from "./apply/seek-otp.js";
import { pruneGeneratedDocuments } from "./apply/prune-documents.js";
import { readSeekForm } from "./apply/seek-form.js";
import { appProblem, runAutopilot, type AutopilotReport } from "./apply/autopilot.js";
import { loadEnv } from "./env.js";
import { preparingRoute } from "./model-route.js";
import { sendsOnlyFreshDocuments } from "./research/fresh.js";
import { importSubmissionsMarkdown } from "./apply/import-ledger.js";
import { readPause } from "./apply/pause.js";
import { writeSessionVerdict } from "./apply/session-state.js";
import { NO_FORM_SKIP_DAYS, forgetNoForm, recentlyNoForm, rememberNoForm } from "./apply/no-form-memory.js";
import { isOwned, isOwnedPerServer } from "./ownership.js";
import { acquireLock, LockHeldError, type HeldLock } from "./apply/file-lock.js";
import { ROOT } from "./paths.js";
import { loadCoverLetter } from "./apply/letter-text.js";
import { appendToLedger, checkDuplicate, makeEntry, readLedger } from "./apply/ledger.js";
import { bringSharedLedgerHere, ledgerSyncConfigured, pushEntry } from "./apply/ledger-sync.js";
import { loadPolicy } from "./apply/policy.js";
import type { JobOpportunity, RawAd } from "./types.js";
import type { ApplyAuthorisation, ApplyPlan } from "./apply/types.js";

/** Pause between SEEK roles in a batch. Overridable for a one-off sweep. */
const SEEK_BATCH_DELAY_MS = Number(process.env.SEEK_BATCH_DELAY_MS ?? "3000");

interface Options {
  answers: boolean;
  benchmark: boolean;
  seekLogin: boolean;
  seekProbe: boolean;
  drive: boolean;
  submit: boolean;
  /** Run the standing policy: pick roles, authorise, send, record. */
  autopilot: boolean;
  /** Check the saved session is still signed in, and say so loudly if not. */
  heartbeat: boolean;
  /**
   * How long `--seek-login` waits for a person to finish signing in, in minutes.
   *
   * Five was the fixed value and it is enough at a local browser, where the
   * window is already on screen. It is not enough over the Pi's VNC path: the
   * clock starts when the container starts, and opening the tunnel, attaching a
   * viewer, then finding a password and a two-factor code runs it close. An
   * attempt that runs out saves nothing and costs the whole setup again.
   */
  loginTimeoutMinutes: number;
  /**
   * Sign in without a person, reading SEEK's emailed code from the mailbox.
   *
   * Opt-in per invocation and never the default: it removes the one step in this
   * pipeline that used to require somebody present. `apply/seek-otp.ts` records
   * what that changes and why it was accepted.
   */
  autoCode: boolean;
  /**
   * Delete the resumes this pipeline uploaded to SEEK, freeing the ten-document
   * cap. Only ever removes files that exist in `sync/<slug>/resumes/`.
   */
  pruneDocuments: boolean;
  /** A specific SEEK job id, used to reach the document list when pruning. */
  jobId: string;
  /** Path to the hand-kept submissions markdown to seed the ledger from. */
  importLedger: string;
  /** Cap on how many roles a batch touches. 0 means no cap. */
  limit: number;
  /**
   * Drive a role the submission ledger says has already been applied for.
   *
   * A supervised send used to skip the duplicate check entirely -- the
   * autopilot had one and `--drive` did not -- so an operator authorising a
   * role the Pi had already sent to sent it again. The check now refuses by
   * default and names the earlier entry. This flag is for the genuine
   * re-application after a long gap; it changes nothing in the ledger.
   */
  despiteLedger: boolean;
  all: boolean;
  /**
   * With `--all`, leave SEEK roles out.
   *
   * For the nightly sweep that builds employer-board plans so the hand-over list
   * has something in it. SEEK roles are planned by the autopilot, which holds the
   * signed-in session they need; a sweep that also reached for them would open a
   * browser, or note a missing session, every night for nothing.
   */
  employerOnly: boolean;
  dryRun: boolean;
  json: boolean;
  ids: string[];
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    answers: false,
    benchmark: false,
    seekLogin: false,
    seekProbe: false,
    drive: false,
    submit: false,
    autopilot: false,
    heartbeat: false,
    loginTimeoutMinutes: 5,
    autoCode: false,
    pruneDocuments: false,
    jobId: "",
    importLedger: "",
    limit: 0,
    despiteLedger: false,
    all: false,
    employerOnly: false,
    dryRun: false,
    json: false,
    ids: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--profile=")) continue;
    if (arg === "--answers") options.answers = true;
    else if (arg === "--benchmark") options.benchmark = true;
    else if (arg === "--seek-login") options.seekLogin = true;
    else if (arg === "--auto-code") options.autoCode = true;
    else if (arg === "--prune-documents") options.pruneDocuments = true;
    else if (arg === "--job" && i + 1 < argv.length) {
      options.jobId = argv[i + 1];
      i += 1;
    }
    else if (arg === "--seek-probe") options.seekProbe = true;
    else if (arg === "--drive") options.drive = true;
    else if (arg === "--despite-ledger") options.despiteLedger = true;
    else if (arg === "--submit") options.submit = true;
    else if (arg === "--autopilot") options.autopilot = true;
    else if (arg === "--heartbeat") options.heartbeat = true;
    else if (arg === "--login-timeout" && i + 1 < argv.length) {
      // Rejected rather than clamped when it is not a positive number: a
      // mistyped window that silently becomes the default is the kind of thing
      // nobody notices until an attempt times out again.
      const minutes = Number(argv[i + 1]);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        console.error(`[apply] --login-timeout needs a positive number of minutes, got "${argv[i + 1]}"`);
        process.exit(2);
      }
      options.loginTimeoutMinutes = minutes;
      i += 1;
    }
    else if (arg === "--import-ledger" && i + 1 < argv.length) {
      options.importLedger = argv[i + 1];
      i += 1;
    }
    else if (arg === "--limit" && i + 1 < argv.length) {
      options.limit = Number(argv[i + 1]);
      i += 1;
    }
    else if (arg === "--all") options.all = true;
    else if (arg === "--employer-only") options.employerOnly = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--json") options.json = true;
    else if (!arg.startsWith("-")) options.ids.push(arg);
  }
  return options;
}

/** The ad's own URL, which is where a form is looked for. */
async function adUrl(rawDir: string, id: string): Promise<string | null> {
  try {
    const raw = JSON.parse(await readFile(join(rawDir, `${id}.json`), "utf8")) as RawAd;
    return typeof raw.url === "string" && raw.url !== "" ? raw.url : null;
  } catch {
    return null;
  }
}

/**
 * The roles `--all` plans: scored, and at or above the tailoring threshold.
 *
 * Two decisions here, and the second was a mistake first time round.
 *
 * **The threshold.** The same argument it already won for resumes: a plan for a
 * role nobody will apply to is work nobody wanted. It matters more here, because
 * a plan can cost a live request to somebody's board. Unfiltered, a large queue
 * would walk the whole thing serially behind the intake tier's 2.5-second
 * courtesy delay, inside a nightly step marked ContinueOnError — so a rate-limit
 * or a hang would be logged as OK.
 *
 * **The source is the evaluations directory, not `queue.pass`.** The queue holds
 * what the pre-filter passed on its last run, which is not the same set as what
 * has been scored: on the danny profile the two currently share *no* ids at all,
 * 1432 against 103, because the queue has been regenerated several times since
 * those evaluations were written. Reading the queue planned nothing and reported
 * it as a threshold result, which is the kind of wrong that looks like working.
 *
 * Pass an id explicitly to plan anything, threshold or not.
 */
async function aboveThreshold(jobsDir: string): Promise<string[]> {
  let files: string[];
  try {
    files = (await readdir(jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    console.log(`[apply] no evaluations at ${jobsDir}; score some roles first`);
    return [];
  }

  const kept: Array<{ id: string; score: number }> = [];
  for (const file of files) {
    try {
      const evaluation = JSON.parse(await readFile(join(jobsDir, file), "utf8")) as JobOpportunity;
      if (typeof evaluation.fitness_score !== "number") continue;
      // An estimate does not earn a plan: see scoring/instrument.ts.
      if (isEstimate(evaluation.scored_by)) continue;
      if (evaluation.fitness_score >= CONFIG.tailorThreshold) {
        kept.push({ id: file.slice(0, -5), score: evaluation.fitness_score });
      }
    } catch {
      // An unreadable evaluation is a problem for validate.ts to report, not a
      // reason to stop planning the rest.
    }
  }
  // Best first, so a `--limit` takes the roles most likely to be applied to
  // rather than whichever ones `readdir` happened to return first. Without this
  // the cap was a random sample dressed as a shortlist — and on SEEK each plan
  // costs an authenticated walk through somebody's form, so which ones get built
  // is not a cosmetic question.
  kept.sort((a, b) => b.score - a.score);
  console.log(
    `[apply] ${kept.length} of ${files.length} scored roles are at or above ` +
      `${CONFIG.tailorThreshold} and will be planned, highest score first`,
  );
  return kept.map((entry) => entry.id);
}

/**
 * Fill an authorised SEEK application, and submit it only when asked.
 *
 * Every refusal below is deliberate and none of them is recoverable by trying
 * harder: no plan means nothing was reviewed, no authorisation means nobody
 * approved it, and a moved hash means what was approved is not what is on
 * screen now. Each stops the run and says which.
 */
async function drive(
  slug: string,
  profile: Profile,
  syncRoot: string,
  options: Options,
): Promise<void> {
  if (options.ids.length === 0) {
    console.error("[apply] --drive needs a job id");
    process.exitCode = 1;
    return;
  }

  const authorisations = await readAuthorisations(join(syncRoot, "apply-authorisations.json"));

  // The shared record first, exactly as the autopilot does. On the server's
  // own host this is off and the local file IS the shared one. On a workstation
  // with SEEKER_LEDGER_SYNC on, a pull that fails stops the drive: applying
  // against a record that cannot see what the Pi sent is the duplicate this
  // file exists to prevent. Off, it is said once, so a drive from a laptop that
  // never configured it does not read as a drive that checked.
  if (ledgerSyncConfigured()) {
    try {
      const { pulled } = await bringSharedLedgerHere(slug, syncRoot);
      console.log(`[apply] shared record: ${pulled} application(s) already on file`);
    } catch (err: unknown) {
      console.error(
        `[apply] could not read the shared record of what has already been sent ` +
          `(${err instanceof Error ? err.message : String(err)}). Nothing was driven: applying ` +
          "without it risks writing to an employer twice.",
      );
      process.exitCode = 2;
      return;
    }
  } else {
    console.log(
      "[apply] ledger sync is off on this host, so the duplicate check reads the local record. " +
        "On the server's own host that is the shared one; on any other machine it is only what " +
        "this machine has sent, and SEEKER_LEDGER_SYNC, SEEKER_API and SEEKER_TOKEN make it whole.",
    );
  }

  // Read once for the whole run. It supplies the set of documents that may be
  // deleted at SEEK's ten-document cap, and it is the duplicate check's record.
  // Same rule as the autopilot: an unreadable record stops the run rather than
  // being read as an empty one.
  let ledger;
  try {
    ledger = await readLedger(syncRoot);
  } catch (err: unknown) {
    console.error(`[apply] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return;
  }
  const { policy } = await loadPolicy(slug);
  const opened = await openSignedInContext(syncRoot);
  if (!opened) {
    // Named as the thing a person does, not as the command that does it. This
    // reaches a dashboard panel as well as a terminal.
    console.error(
      "[apply] not signed in to SEEK on this machine, so a SEEK role cannot be applied for. " +
        "Sign in to SEEK from the Settings page.",
    );
    process.exitCode = 1;
    return;
  }

  try {
    if (!(await verifySignedIn(opened.context))) {
      console.error(
        "[apply] the saved SEEK session is no longer signed in. Sign in to SEEK again from " +
          "the Settings page.",
      );
      process.exitCode = 1;
      return;
    }

    for (const id of options.ids) {
      const planPath = join(profile.applyPlansDir, `${id}.json`);
      let plan: ApplyPlan;
      try {
        plan = JSON.parse(await readFile(planPath, "utf8")) as ApplyPlan;
      } catch {
        console.error(`[apply] ${id}: no plan at ${planPath}. Build one first.`);
        process.exitCode = 1;
        continue;
      }

      const seekJobId = locateSeekJob(plan.form_url);
      if (!seekJobId) {
        console.error(`[apply] ${id}: not a SEEK role. Only SEEK Quick Apply can be driven.`);
        process.exitCode = 1;
        continue;
      }

      const authorisation = authorisations[id];
      const currentHash = hashPlan(plan.fields, plan.form_url);

      // Per role, never the shared flag.
      //
      // A deferred authorisation used to assign `options.submit = false`, which
      // is the loop-invariant object every later iteration reads. So one role
      // whose authorisation defers a question silently downgraded EVERY
      // subsequent role in the batch to a dry run, while the message printed
      // named only that one role. The operator authorised five applications,
      // watched one report a handover, and got one dry run and four more they
      // were never told about.
      let submitThis = options.submit;
      if (options.submit) {
        if (!authorisation) {
          console.error(
            `[apply] ${id}: REFUSED. Nothing has authorised this application. ` +
              `Authorise it in the dashboard, or run without --submit for a dry run.`,
          );
          process.exitCode = 1;
          continue;
        }
        if (authorisation.plan_hash !== currentHash) {
          console.error(
            `[apply] ${id}: REFUSED. The plan has changed since it was authorised on ` +
              `${authorisation.authorised_at.slice(0, 10)} — the approval covers different ` +
              `content. Review and authorise the current plan.`,
          );
          process.exitCode = 1;
          continue;
        }
        if (authorisation.requires_handover) {
          console.error(
            `[apply] ${id}: REFUSED. The authorisation defers at least one question to you, ` +
              `so this one is finished by hand. Running as a dry run instead.`,
          );
          submitThis = false;
        }
      }

      // The evaluation records which file the renderer wrote. Rebuilding the
      // name here would be a second implementation of resume-filename.ts, and
      // the two would eventually disagree about which document an employer gets.
      let resumeFile = `${id}.pdf`;
      // Company and title are read here too, because a submission has to be
      // recorded in the ledger under the employer and role rather than the ad id.
      let company = "";
      let title = "";
      try {
        const evaluation = JSON.parse(
          await readFile(join(profile.jobsDir, `${id}.json`), "utf8"),
        ) as { resume_path?: string; company?: string; job_title?: string };
        if (evaluation.resume_path && evaluation.resume_path.trim() !== "") {
          resumeFile = evaluation.resume_path.trim();
        }
        company = evaluation.company ?? "";
        title = evaluation.job_title ?? "";
      } catch {
        // No evaluation: fall back to the id, which is what older runs wrote.
      }
      // The duplicate check the autopilot has always had, and this path never
      // did. A supervised send is still a send to an employer who can see both.
      //
      // And a send that cannot be checked is not sent. Until 26 September 2026
      // an evaluation with no company or title skipped the check and went out,
      // which is an absence satisfied by nothing (docs/checks.md). The ledger
      // is keyed on employer and role, so without both there is nothing to
      // look up and nothing to record afterwards either.
      if (submitThis && (company === "" || title === "")) {
        console.error(
          `[apply] ${id}: REFUSED. The evaluation names no company or no title, so this ` +
            `cannot check the ledger for a duplicate and could not record the send. Running as a dry run instead.`,
        );
        submitThis = false;
      }
      if (submitThis && company !== "" && title !== "") {
        const verdict = checkDuplicate(
          ledger,
          { company, title, board: "seek", board_job_id: seekJobId },
          policy.duplicateCooldownDays,
          new Date(),
        );
        if (verdict.duplicate && !options.despiteLedger) {
          console.error(
            `[apply] ${id}: REFUSED. ${verdict.reason ?? "already in the submission ledger"}. ` +
              "Pass --despite-ledger to send it anyway; the ledger is not changed either way.",
          );
          process.exitCode = 1;
          continue;
        }
        if (verdict.duplicate) {
          console.warn(`[apply] ${id}: driving despite the ledger: ${verdict.reason ?? "already applied"}`);
        }
      }

      const resumePdf = join(profile.resumesDir, resumeFile);
      // The letter is loaded here for the same reason autopilot loads it: the
      // driver sets the cover-letter method explicitly either way, so a letter
      // this path forgot to pass is not "no letter yet", it is an application
      // that told the employer not to include one. Same helper as autopilot, so
      // the two paths cannot drift about what reaches an employer.
      const coverLetter = await loadCoverLetter(syncRoot, id);
      const result = await driveSeekApplication({
        context: opened.context,
        plan,
        resolutions: authorisation?.resolutions ?? [],
        seekJobId,
        syncRoot,
        resumePdf: existsSync(resumePdf) ? resumePdf : undefined,
        submit: submitThis,
        coverLetter,
        // Only documents this pipeline generated AND already sent may be deleted
        // to make room under SEEK's ten-document cap. This role's own file is
        // excluded, because a re-run after a partial failure could have put it
        // in the ledger already.
        deletableDocuments: ledger.entries
          .map((e) => e.resume ?? "")
          .filter((name) => name !== "" && name !== resumeFile),
      });

      const recorded = await writeRunRecord(syncRoot, result);

      // A supervised send is a send. Until 8 August 2026 only autopilot appended
      // to the ledger, so an application driven by hand left no trace in the one
      // record that answers "have we already written to this employer" — which is
      // why the 7 August batch had to be back-imported from a markdown file. The
      // ledger is keyed on employer and role and is the duplicate guard for every
      // later run, so it is written here, immediately, before the next role.
      if (result.submitted && company !== "" && title !== "") {
        const entry = makeEntry({
          company,
          title,
          board: "seek",
          job_id: id,
          board_job_id: seekJobId,
          resume: resumeFile,
          authorised_by: authorisation?.authorised_by === "policy" ? "policy" : "operator",
          submitted_at: new Date().toISOString(),
        });
        ledger = await appendToLedger(syncRoot, [entry]);
        console.log(`         recorded in the submission ledger as ${company} — ${title}`);
        // And on the server, the moment it is written, as the autopilot does.
        // The application has gone out, so a failed push stops nothing; it is
        // said loudly because a local entry the server never sees is the one
        // case where another host could later apply again.
        if (ledgerSyncConfigured() && !(await pushEntry(slug, entry))) {
          console.error(
            `         ! sent, but NOT recorded on the shared server. Push it before another host ` +
              `applies: the entry is in ${join(syncRoot, "submission-ledger.json")} as ${entry.id}.`,
          );
        }
      } else if (result.submitted) {
        console.log(
          "         ! NOT recorded in the submission ledger: the evaluation carries no " +
            "company or title, so there is no employer+role key to record it under. " +
            "A later run cannot tell this employer has already been applied to.",
        );
      }

      const verified = result.filled.filter((f) => f.verified).length;
      console.log(
        `[apply] ${id}: ${result.submitted ? "SUBMITTED" : "not submitted"} — ${result.stopped_at}`,
      );
      console.log(`         ${verified}/${result.filled.length} field(s) set and verified`);
      if (result.document) console.log(`         document: ${result.document}`);
      for (const error of result.errors) console.log(`         ! ${error}`);
      if (result.screenshot) console.log(`         review screenshot: ${result.screenshot}`);
      console.log(`         run recorded at ${recorded}`);
      if (!result.submitted && submitThis) process.exitCode = 1;
    }
  } finally {
    await opened.close();
  }
}

/**
 * Delete the resumes this pipeline has uploaded to SEEK.
 *
 * The document list only renders inside the apply wizard, so this needs some live
 * Quick Apply ad to reach it. `--job` names one; otherwise the highest-scoring
 * skill-scored SEEK ads are tried in turn until one serves the list, because an
 * ad that has closed since it was scraped serves nothing and there is no way to
 * know which from disk.
 *
 * Exit codes: 0 when the prune ran, 1 when no ad could be opened or a deletion
 * failed. A failure here costs a throttled batch, never a wrong deletion — the
 * rule about what may be deleted lives in `prune-documents.ts` and is not
 * relaxed by anything on this path.
 */
async function runPrune(
  slug: string,
  profile: Profile,
  syncRoot: string,
  options: Options,
): Promise<number> {
  const opened = await openSignedInContext(syncRoot);
  if (opened === null) {
    console.error(
      "[prune] not signed in to SEEK on this machine, so the documents stored there cannot " +
        "be tidied. Sign in to SEEK from the Settings page.",
    );
    return 1;
  }

  try {
    if (!(await verifySignedIn(opened.context))) {
      console.error("[prune] the saved SEEK session is no longer signed in. Nothing was deleted.");
      return 1;
    }

    const candidates: string[] = [];
    if (options.jobId !== "") {
      candidates.push(options.jobId);
    } else {
      // A live Quick Apply ad, newest first: only one of those renders the
      // document list. Until 12 October 2026 this took the three highest
      // skill-scored ads, and the skill had not scored anything for weeks, so
      // every candidate had closed, no list was ever reached, nothing was ever
      // deleted, and the autopilot refused every tailored resume at SEEK's
      // ten-document cap while the run read "reached review but did not submit".
      const { readdir } = await import("node:fs/promises");
      const sendable = await sendableIds(syncRoot);
      const files = await readdir(profile.jobsDir).catch((): string[] => []);
      const live: Array<{ id: string; found: string }> = [];
      for (const file of files) {
        if (!file.endsWith(".json") || !sendable.has(file.slice(0, -5))) continue;
        let evaluation: JobOpportunity;
        try {
          evaluation = JSON.parse(
            await readFile(join(profile.jobsDir, file), "utf8"),
          ) as JobOpportunity;
        } catch {
          continue;
        }
        const seekId = locateSeekJob(evaluation.url ?? "");
        if (seekId === null) continue;
        live.push({ id: seekId, found: evaluation.scraped_at ?? evaluation.date_found ?? "" });
      }
      live.sort((a, b) => b.found.localeCompare(a.found));
      // Five attempts. Enough to get past ads that closed since the last
      // liveness check, and few enough that a genuinely broken session fails
      // quickly rather than walking the whole board.
      candidates.push(...live.slice(0, 5).map((s) => s.id));
    }

    if (candidates.length === 0) {
      console.error("[prune] no SEEK job available to open the document list with.");
      return 1;
    }

    for (const seekJobId of candidates) {
      const result = await pruneGeneratedDocuments({
        context: opened.context,
        resumesDir: profile.resumesDir,
        seekJobId,
        dryRun: options.dryRun,
      });

      if (result.saved.length === 0) {
        console.log(`[prune] job ${seekJobId} served no document list; trying another`);
        continue;
      }

      console.log(`[prune] SEEK holds ${result.saved.length} document choice(s) (via job ${seekJobId})`);
      for (const { label, why } of result.kept) console.log(`[prune]   keep   ${label} — ${why}`);
      for (const label of result.ours) {
        console.log(`[prune]   ${options.dryRun ? "would delete" : "delete"} ${label}`);
      }
      if (!options.dryRun) {
        console.log(`[prune] deleted ${result.deleted.length} of ${result.ours.length}`);
      }
      for (const error of result.errors) console.error(`[prune] ${error}`);
      return result.errors.length === 0 ? 0 : 1;
    }

    console.error("[prune] none of the ads tried served a document list. Nothing was deleted.");
    return 1;
  } finally {
    await opened.close();
  }
}

/**
 * Is the saved SEEK session still signed in?
 *
 * The single most important thing to know about an unattended installation, and
 * the reason it is a separate command rather than a line in the run log: when
 * SEEK expires the cookie, every autopilot run afterwards does nothing, and
 * "nothing to apply to today" and "signed out four days ago" produce the same
 * quiet morning. Re-creating the session needs a person at a browser, so the
 * only useful behaviour is to say so early and loudly.
 *
 * Exits non-zero when the session is gone, so a timer or a monitor can act on it
 * without parsing any output.
 */
async function heartbeat(slug: string, syncRoot: string): Promise<void> {
  const status = await sessionStatus(syncRoot);
  if (!status.exists) {
    console.error(`[heartbeat] NO SESSION for ${slug} at ${status.path}`);
    console.error("[heartbeat] sign in to SEEK from the Settings page.");
    process.exitCode = 2;
    return;
  }

  const opened = await openSignedInContext(syncRoot);
  if (!opened) {
    console.error(`[heartbeat] could not open a browser context for ${slug}`);
    process.exitCode = 1;
    return;
  }
  try {
    const liveness = await sessionLiveness(opened.context);
    const age = status.ageHours?.toFixed(1) ?? "?";
    // The saved-at age is not the useful number and never was — the token has
    // its own lifetime, far shorter than the cookies around it, so a five-day-old
    // file can be fine and a one-day-old one dead. Report the expiry itself.
    const expiry = liveness.expiresAt?.toISOString() ?? "unknown";
    // Recorded, so the dashboard reads a verdict rather than a file age.
    await writeSessionVerdict(syncRoot, {
      checked_at: new Date().toISOString(),
      live: liveness.live,
      present: liveness.present,
      expires_at: liveness.expiresAt?.toISOString() ?? null,
      checked_by: "heartbeat",
    });
    if (liveness.live) {
      console.log(
        `[heartbeat] ${slug}: SEEK session is live (saved ${age}h ago, token expires ${expiry})`,
      );
      return;
    }
    if (liveness.present) {
      console.error(
        `[heartbeat] ${slug}: SEEK TOKEN EXPIRED at ${expiry} (file saved ${age}h ago).`,
      );
      console.error(
        `[heartbeat] the cookies still render a signed-in page, so the apply form loads EMPTY`,
      );
      console.error(`[heartbeat] rather than redirecting to a login screen. Zero fields read is`);
      console.error(`[heartbeat] this, not the ad.`);
    } else {
      console.error(`[heartbeat] ${slug}: NO SEEK TOKEN in the saved session (saved ${age}h ago).`);
    }
    console.error(`[heartbeat] nothing will be applied for until you run, on the machine that drives:`);
    console.error("[heartbeat]   sign in to SEEK from the Settings page.");
    process.exitCode = 2;
  } finally {
    await opened.close();
  }
}

/**
 * Run the standing policy.
 *
 * Everything that decides whether an application goes out lives in autopilot.ts;
 * this is the part that opens a browser, hands it over, and writes down what
 * came back. The session check is up front and fatal: a run that could not sign
 * in has not decided anything, and reporting it as "0 applications" would be
 * indistinguishable from a quiet day.
 */
async function autopilot(
  slug: string,
  profile: Profile,
  syncRoot: string,
  options: Options,
): Promise<void> {
  // The stop switch is read before anything else, including the session.
  //
  // Ordering matters twice over. A paused installation should not launch a
  // browser at all — there is nothing for it to do. And a paused installation
  // with an expired session reported "no SEEK session", which is true but is not
  // the reason nothing happened; somebody would go and re-authenticate and still
  // get nothing. The state the operator set outranks the state of the machinery.
  const pauseState = await readPause(syncRoot);
  if (pauseState.paused) {
    console.log(
      `[autopilot] PAUSED${pauseState.since ? ` since ${pauseState.since.slice(0, 16).replace("T", " ")}` : ""}` +
        `${pauseState.reason ? ` — ${pauseState.reason}` : "."}`,
    );
    console.log("[autopilot] nothing was considered. Resume from the dashboard's Today tab.");
    return;
  }

  const derived = await deriveAnswerBank(slug, profile.sotPath);
  const bank = mergeOperatorAnswers(derived, await readOperatorAnswers(profile.applyAnswersFile));

  const opened = await openSignedInContext(syncRoot);
  if (!opened) {
    console.error(
      "[autopilot] not signed in to SEEK on this machine. Nothing was sent. Sign in to SEEK " +
        "from the Settings page.",
    );
    process.exitCode = 2;
    return;
  }

  // Whether this run sends only fresh documents, decided once, here, and handed
  // to the autopilot (sendsOnlyFreshDocuments). On a host that prepares, read
  // with the key as it stands on disk: a key in `.env` and not in the
  // environment is still a host that prepares (score:ai loads it the same way),
  // and reading the environment alone would send its old-style documents. The
  // real environment still wins (env.ts). On a worker (a laptop, the shared
  // ledger configured) the server already judged freshness when it built the
  // bundle, and the laptop's own environment decides nothing. A profile Danny's
  // Claude subscription researches and writes for prepares too, key or no key
  // (`preparingRoute`, 23 October 2026).
  loadEnv();
  const requireFreshDocuments = sendsOnlyFreshDocuments({ worker: ledgerSyncConfigured(), route: preparingRoute(slug) });

  let report: AutopilotReport;
  try {
    const liveness = await sessionLiveness(opened.context);
    await writeSessionVerdict(syncRoot, {
      checked_at: new Date().toISOString(),
      live: liveness.live,
      present: liveness.present,
      expires_at: liveness.expiresAt?.toISOString() ?? null,
      checked_by: "autopilot",
    });
    if (!liveness.live) {
      console.error("[autopilot] the saved SEEK session is no longer signed in. Nothing was sent.");
      console.error("[autopilot] sign in to SEEK again from the Settings page.");
      process.exitCode = 2;
      return;
    }

    report = await runAutopilot({
      slug,
      profile,
      syncRoot,
      seekContext: opened.context,
      // A form read that hangs abandons its context. Rather than ending the
      // night there, the autopilot quarantines that employer and asks for a
      // fresh context -- from the same saved session, so it is signed in for the
      // same reason the first one was.
      renewContext: () => openSignedInContext(syncRoot),
      bankJson: JSON.stringify(bank),
      dryRun: options.dryRun,
      limit: options.limit > 0 ? options.limit : undefined,
      requireFreshDocuments,
      appCheck: () => appProblem(),
    });
  } finally {
    await opened.close();
  }

  // Stamped to the minute, not the day. Two runs on one day is normal — a
  // catch-up firing after the Pi was off, or a manual run after a fix — and a
  // date-only name would let the second quietly erase the first's record of what
  // it decided and why.
  const stamp = report.started_at.slice(0, 16).replace(/[:T]/g, "-");
  const reportPath = join(syncRoot, "apply-runs", `autopilot-${stamp}.json`);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");

  console.log(
    report.dry_run
      ? `[autopilot] DRY RUN — ${report.would_send} would have been sent, nothing was. ` +
        `${report.considered} role(s) considered, cap ${report.cap}, ` +
        `${report.already_today} already sent today, policy ${report.policy_hash}`
      : `[autopilot] ${report.submitted} sent, ${report.considered} role(s) considered, ` +
        `cap ${report.cap}, ${report.already_today} already sent today, ` +
        `policy ${report.policy_hash}`,
  );

  // Where every role went, grouped, most common first.
  //
  // "0 sent, 243 considered" is the output a broken run and a run with nothing
  // worth sending both produce, and the autopilot has printed it for weeks. The
  // breakdown is the difference: a night of `skipped_duplicate` is the system
  // working, and a night of `driver_stopped` is not, and the number is identical.
  //
  // Nothing here changes what the run does. It says what it did.
  // What never became a candidate, before the outcome rows start.
  //
  // `considered` is the count AFTER four filters that produce no outcome row, so
  // this line is the difference between "nothing on the board cleared the bar"
  // and "two thousand roles cleared it and every one was measured by an
  // instrument the policy does not trust". Both printed `0 sent, 0 considered`.
  const before = report.dropped_before_considering;
  if (before !== undefined) {
    const parts: string[] = [];
    if (before.below_score > 0) parts.push(`${before.below_score} below the score floor`);
    // The policy's own choices, counted since 18 October 2026 and printed only
    // as the run went until 21 October: a night where every role was outside
    // the chosen fields read here as a board with nothing on it.
    if (before.other_level > 0) parts.push(`${before.other_level} not graduate or junior and under the bar for other levels, or another discipline`);
    if ((before.other_field ?? 0) > 0) parts.push(`${before.other_field} outside the fields the policy sends`);
    if ((before.pay_basis ?? 0) > 0) parts.push(`${before.pay_basis} paid by the hour or casual, outside those fields`);
    if (before.wrong_scorer > 0) parts.push(`${before.wrong_scorer} scored by another instrument`);
    if (before.reserved > 0) parts.push(`${before.reserved} reserved for a group`);
    if ((before.not_open ?? 0) > 0) parts.push(`${before.not_open} for current students only`);
    if (before.closed > 0) parts.push(`${before.closed} no longer advertised`);
    if (before.unreadable > 0) parts.push(`${before.unreadable} unreadable or not on SEEK`);
    if (parts.length > 0) {
      console.log(`[autopilot] never considered: ${parts.join(", ")}`);
    }
  }

  const byOutcome = new Map<string, number>();
  for (const row of report.outcomes ?? []) {
    byOutcome.set(row.outcome, (byOutcome.get(row.outcome) ?? 0) + 1);
  }
  if (byOutcome.size > 0) {
    const ordered = [...byOutcome.entries()].sort((a, b) => b[1] - a[1]);
    console.log(
      `[autopilot] where they went: ${ordered.map(([k, n]) => `${n} ${k}`).join(", ")}`,
    );
    // Said in words: two resolve without anybody doing anything (the next
    // prepare step, the employer's cooldown), and the third is his to send.
    const needsDocuments = byOutcome.get("skipped_needs_documents") ?? 0;
    if (needsDocuments > 0) {
      console.log(`[autopilot] ${needsDocuments} role(s) wait for documents written from their research; the next prepare step writes them`);
    }
    const sameEmployer = byOutcome.get("skipped_same_employer") ?? 0;
    if (sameEmployer > 0) {
      console.log(`[autopilot] ${sameEmployer} role(s) held back: their employer had an application inside the cooldown`);
    }
    const leftToYou = byOutcome.get("skipped_held_for_person") ?? 0;
    if (leftToYou > 0) {
      console.log(`[autopilot] ${leftToYou} role(s) left to you: an application was made, or is being made, for you to send yourself`);
    }
    // The reason verbatim for the ones that read a form and then refused, since
    // those are the expensive ones — each cost a full walk through somebody's
    // apply wizard and produced nothing.
    for (const row of report.outcomes ?? []) {
      if (row.outcome !== "driver_stopped" && row.outcome !== "error") continue;
      console.log(`[autopilot]   ${row.company} — ${row.title}: ${row.reason}`);
    }
  }

  if (report.fatal) console.error(`[autopilot] ${report.fatal}`);
  console.log(`[autopilot] report written to ${reportPath}`);

  // Non-zero only when something went wrong. A day with nothing worth applying
  // to, or a run that spent its form-read budget, is a normal outcome and must
  // not print FAIL in a scheduled log — the same reason `--all` exits zero on an
  // empty queue. A log that cries wolf nightly is a log nobody reads.
  //
  // 6 is a profile whose policy is off, which is how an account stays until
  // somebody agrees to applying. Still non-zero for whoever reads that as nothing
  // sent, and apart from 1 so the apply cycle does not report it as a failed
  // run: one unused account would keep the unit failed for good, and the Pi's
  // watcher pushes only on a change, so a real failure would then say nothing.
  if (report.fatal && report.fatal_is_benign !== true) process.exitCode = report.inert ? 6 : 1;
}

/** Read the dashboard-owned authorisations. Never written from here. */
async function readAuthorisations(
  file: string,
): Promise<Record<string, ApplyAuthorisation>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, ApplyAuthorisation>;
  } catch {
    return {};
  }
}

async function main(): Promise<void> {
  const slug = resolveSlug();
  const profile = await loadProfile(slug);
  const options = parseArgs(process.argv.slice(2));

  // The sync root for this profile, which is where the SEEK session lives.
  const syncRoot = dirname(profile.queueFile);

  if (options.seekLogin) {
    await ensureIgnored(syncRoot);
    const windowMs = options.loginTimeoutMinutes * 60_000;

    if (options.autoCode) {
      // The address comes from USER.md, never from a flag. A mistyped address on
      // the command line would send a code to somebody else and read as SEEK
      // being slow.
      let email: string;
      try {
        email = await readOperatorEmail(profile.sotPath);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error(`[apply] cannot read the operator's email: ${detail}`);
        process.exitCode = 1;
        return;
      }
      const ok = await captureSessionWithEmailedCode(syncRoot, email, slug, windowMs);
      process.exitCode = ok ? 0 : 1;
      return;
    }

    const ok = await captureSession(syncRoot, windowMs);
    process.exitCode = ok ? 0 : 1;
    return;
  }

  if (options.pruneDocuments) {
    process.exitCode = await runPrune(slug, profile, syncRoot, options);
    return;
  }

  if (options.seekProbe) {
    const status = await sessionStatus(syncRoot);
    if (!status.exists) {
      console.error(`[apply] no SEEK session at ${status.path}`);
      console.error("[apply] sign in to SEEK from the Settings page.");
      process.exitCode = 1;
      return;
    }
    console.log(`[apply] using the session at ${status.path} (${status.ageHours?.toFixed(1)}h old)`);

    const opened = await openSignedInContext(syncRoot);
    if (!opened) {
      console.error("[apply] could not open a browser context");
      process.exitCode = 1;
      return;
    }
    try {
      if (!(await verifySignedIn(opened.context))) {
        console.error(
          "[apply] the saved session is no longer signed in. Sign in to SEEK again from the " +
            "Settings page.",
        );
        process.exitCode = 1;
        return;
      }
      for (const id of options.ids) {
        // The probe takes a SEEK numeric job id, not a Seeker ad id: it is a
        // tool for reading one employer's form, and the ad id would have to be
        // resolved back to the number anyway.
        const read = await readSeekForm(opened.context, id);
        const out = join(syncRoot, `seek-probe-${id}.json`);
        await mkdir(syncRoot, { recursive: true });
        await writeFile(out, JSON.stringify(read, null, 2), "utf8");
        console.log(
          `[apply] probe ${id}: ${read.steps.length} step(s), ${read.fields.length} field(s), ` +
            `stopped because ${read.stoppedBecause}`,
        );
        console.log(`[apply] written to ${out}`);
      }
    } finally {
      await opened.close();
    }
    return;
  }

  if (options.importLedger !== "") {
    // Printed in full and merged only with --apply-style intent, which here is
    // the absence of --dry-run. An import that silently rewrote the duplicate
    // record would be the one mistake this file cannot recover from: a wrong
    // entry suppresses an application forever and looks exactly like caution.
    const result = await importSubmissionsMarkdown(syncRoot, options.importLedger, !options.dryRun);
    for (const entry of result.entries) {
      console.log(
        `[ledger] ${entry.submitted_at.slice(0, 10)}  ${entry.board.padEnd(10)} ` +
          `${entry.company} — ${entry.title}`,
      );
    }
    for (const heading of result.skippedSections) {
      console.log(`[ledger] skipped section "${heading}" — these were deliberately never sent`);
    }
    for (const heading of result.unparsed) {
      console.log(`[ledger] could not read an application out of: ${heading}`);
    }
    console.log(
      `[ledger] ${result.entries.length} entries ` +
        `${options.dryRun ? "parsed (dry run, nothing written)" : `merged into ${syncRoot}`}`,
    );
    return;
  }

  if (options.heartbeat) {
    await heartbeat(slug, syncRoot);
    return;
  }

  if (options.autopilot) {
    // Before the pause switch, the answer bank and the browser: consent is
    // recorded against an account, and a profile no account lists has nobody
    // who agreed and nobody who can see or stop what would be sent. Removing an
    // account leaves its directory on disk deliberately (CLAUDE.md), so this is
    // the ordinary state of a removed person's record, not a broken install.
    //
    // On a worker -- the desktop app, sharing a ledger with a server -- the
    // accounts live on the server, so the server is asked. Anywhere else the
    // local file is the answer, as it always was.
    let owned: boolean;
    try {
      owned = ledgerSyncConfigured()
        ? await isOwnedPerServer(process.env.SEEKER_API ?? "", process.env.SEEKER_TOKEN ?? "", slug)
        : await isOwned(join(ROOT, "config", "users.json"), slug);
    } catch (err) {
      console.error(`[autopilot] could not check who owns "${slug}": ${String(err)}. Nothing was sent.`);
      process.exitCode = 3;
      return;
    }
    if (!owned) {
      console.error(
        `[autopilot] no account owns the profile "${slug}". Nothing was sent. ` +
          "An account must list this profile in config/users.json before applications go out in its name.",
      );
      process.exitCode = 3;
      return;
    }
    // One autopilot per profile at a time. Two timers ran it with nothing
    // between them, and after a Persistent= catch-up both could run at once:
    // the ledger check reads then appends, so both could see "not applied" and
    // both send. A second run is refused at once, never queued -- queued would
    // be a second batch. A lock older than three hours belonged to a run that
    // died, and taking it over is reported rather than done quietly.
    let lock: HeldLock;
    try {
      lock = await acquireLock(join(syncRoot, ".autopilot.lock"), {
        staleAfterMs: 3 * 60 * 60 * 1000,
        holder: `autopilot ${slug} pid ${process.pid}`,
        onStale: (message) => console.error(`[autopilot] ${message}`),
      });
    } catch (err) {
      if (err instanceof LockHeldError) {
        console.error(
          `[autopilot] another autopilot run holds the lock for "${slug}" (${err.holder}, since ${err.since}). ` +
            "Nothing was sent by this one. If that run is dead, the lock is taken over three hours after it started.",
        );
        process.exitCode = 4;
        return;
      }
      throw err;
    }
    try {
      await autopilot(slug, profile, syncRoot, options);
    } finally {
      await lock.release();
    }
    return;
  }

  if (options.drive) {
    await drive(slug, profile, syncRoot, options);
    return;
  }

  if (options.benchmark) {
    await runBenchmark({
      slug,
      sotPath: profile.sotPath,
      answersFile: profile.applyAnswersFile,
    });
    return;
  }

  if (options.answers) {
    const derived = await deriveAnswerBank(slug, profile.sotPath);
    const bank = mergeOperatorAnswers(derived, await readOperatorAnswers(profile.applyAnswersFile));
    process.stdout.write(`${JSON.stringify(bank)}\n`);
    return;
  }

  let ids = options.ids;
  if (options.all) {
    ids = await aboveThreshold(profile.jobsDir);
    // A role whose form could not be read is skipped for a fortnight. The
    // sweep used to spend its whole budget on the same forty every night.
    const unreadable = await recentlyNoForm(profile.applyPlansDir);
    const before = ids.length;
    ids = ids.filter((id) => !unreadable.has(id));
    if (before !== ids.length) {
      console.log(`[apply] ${before - ids.length} role(s) skipped: no readable form when last read, within ${NO_FORM_SKIP_DAYS} days`);
    }
    if (options.employerOnly) {
      // Decided from the raw ad's own URL, the same test buildPlan uses, so a
      // SEEK ad that links out to Greenhouse is still a SEEK role here: it is
      // reached through SEEK and the autopilot's applyability check owns it.
      //
      // And only a URL a form reader recognises. The first dry run on the live
      // install found 708 non-SEEK roles above the threshold, of which 557 were
      // Jora, 116 Workday and 42 Workable -- none with a form this can read --
      // and under `--limit` the sweep would have spent weeks of nights noting
      // "no readable form" before reaching a Greenhouse role. A `gh_jid` link
      // on the employer's own domain is kept, because buildPlan can resolve it
      // from employers.json.
      const kept: string[] = [];
      let unreadable = 0;
      for (const id of ids) {
        const url = await adUrl(profile.rawDir, id);
        if (url === null || locateSeekJob(url) !== null) continue;
        if (locateForm(url) !== null || /[?&]gh_jid=\d+/.test(url)) kept.push(id);
        else unreadable += 1;
      }
      console.log(
        `[apply] --employer-only: ${kept.length} of ${ids.length} have a form this can read; ` +
          `${unreadable} other employer role(s) are handed over without a plan`,
      );
      ids = kept;
    }
    if (options.limit > 0 && ids.length > options.limit) {
      // Said out loud rather than applied quietly. A batch that silently stopped
      // at fifty would look exactly like a queue that only had fifty in it, and
      // the operator would think the sweep was complete.
      console.log(
        `[apply] --limit ${options.limit}: planning the first ${options.limit} of ${ids.length}; ` +
          `${ids.length - options.limit} not touched this run`,
      );
      ids = ids.slice(0, options.limit);
    }
    // A night where nothing clears the threshold is a normal outcome, not a
    // failure. Exiting non-zero here would print FAIL in the nightly log for a
    // run that did exactly what it should.
    if (ids.length === 0) return;
  }
  if (ids.length === 0) {
    console.error("[apply] nothing to do: pass a job id, --all, or --answers");
    process.exitCode = 1;
    return;
  }

  // Open one signed-in SEEK context for the whole batch, and only when the batch
  // actually contains a SEEK role. Most runs contain none, and launching a
  // browser to discover that would make the common case the slow one.
  const urls = new Map<string, string>();
  for (const id of ids) {
    const url = await adUrl(profile.rawDir, id);
    if (url !== null) urls.set(id, url);
  }
  const needsSeek = [...urls.values()].some((u) => locateSeekJob(u) !== null);

  let seek: { context: BrowserContext; close: () => Promise<void> } | null = null;
  if (needsSeek) {
    seek = await openSignedInContext(syncRoot);
    if (seek && !(await verifySignedIn(seek.context))) {
      await seek.close();
      seek = null;
      console.error("[apply] the saved SEEK session is no longer signed in; SEEK roles will be skipped.");
      console.error("[apply] sign in to SEEK again from the Settings page.");
    } else if (!seek) {
      console.error("[apply] no SEEK session saved; SEEK roles will be skipped.");
      console.error("[apply] sign in to SEEK once from the Settings page.");
    }
  }

  const written: ApplyPlan[] = [];
  let noForm = 0;
  const noFormIds: string[] = [];

  try {
  for (const id of ids) {
    const url = await adUrl(profile.rawDir, id);
    if (url === null) {
      console.error(`[apply] ${id}: no raw ad on disk, skipped`);
      continue;
    }

    // The company name comes from the evaluation where there is one, and from
    // the raw ad otherwise, so a role can be planned before it has been scored.
    let company = "";
    try {
      const evaluation = JSON.parse(
        await readFile(join(profile.jobsDir, `${id}.json`), "utf8"),
      ) as JobOpportunity;
      company = typeof evaluation.company === "string" ? evaluation.company : "";
    } catch {
      try {
        const raw = JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
        company = typeof raw.company === "string" ? raw.company : "";
      } catch {
        company = "";
      }
    }
    // The pay the ad states, for the salary question. No raw ad means none.
    let advertisedSalary: string | undefined;
    let adLocation: string | undefined;
    try {
      const raw = JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
      advertisedSalary = typeof raw.salary_range === "string" ? raw.salary_range : undefined;
      adLocation = typeof raw.location === "string" ? raw.location : undefined;
    } catch {
      advertisedSalary = undefined;
      adLocation = undefined;
    }

    // A SEEK plan walks several screens of somebody's site. Spaced out for the
    // same reason `extract/http.ts` spaces its requests — a batch of a hundred
    // roles run flat out is indistinguishable from an attack.
    if (written.length > 0 && locateSeekJob(url) !== null) {
      await new Promise((done) => setTimeout(done, SEEK_BATCH_DELAY_MS));
    }

    const result = await buildPlan({
      slug,
      jobId: id,
      url,
      sotPath: profile.sotPath,
      answersFile: profile.applyAnswersFile,
      seekContext: seek?.context,
      greenhouseSlug:
        company === "" ? undefined : await knownGreenhouseSlug(profile.employersFile, company),
      advertisedSalary,
      adLocation,
    });

    if (!result.plan) {
      noForm += 1;
      noFormIds.push(id);
      if (!options.all) console.log(`[apply] ${id}: ${result.note}`);
      continue;
    }
    await forgetNoForm(profile.applyPlansDir, id);

    const plan = result.plan;
    const filled = plan.fields.filter((f) => f.value !== undefined).length;
    const answerable = plan.fields.filter(
      (f) => f.input_type !== "attachment" && f.input_type !== "hidden",
    ).length;
    console.log(
      `[apply] ${id}: ${filled}/${answerable} fields resolved, ${plan.unresolved.length} left` +
        (result.demographic_questions !== null && result.demographic_questions > 0
          ? `, ${result.demographic_questions} self-identification questions left to you`
          : ""),
    );

    if (options.json || options.dryRun) {
      for (const field of plan.fields) {
        if (field.input_type === "attachment" || field.input_type === "hidden") continue;
        const state = field.value !== undefined ? `= ${field.value}` : `- ${field.blocked_by}`;
        console.log(`         ${field.question.slice(0, 68).padEnd(70)} ${state}`);
      }
    }

    if (!options.dryRun) {
      await mkdir(profile.applyPlansDir, { recursive: true });
      await writeFile(
        join(profile.applyPlansDir, `${id}.json`),
        JSON.stringify({ ...plan, plan_hash: hashPlan(plan.fields, plan.form_url) }, null, 2),
        "utf8",
      );
    }
    written.push(plan);
  }

  } finally {
    if (seek) await seek.close();
  }

  if (!options.dryRun) await rememberNoForm(profile.applyPlansDir, noFormIds);
  console.log(
    `[apply] ${written.length} plan${written.length === 1 ? "" : "s"} ` +
      `${options.dryRun ? "built (dry run, nothing written)" : `written to ${profile.applyPlansDir}`}` +
      `; ${noForm} role${noForm === 1 ? "" : "s"} publish no readable form`,
  );
}

main().catch((err: unknown) => {
  console.error(`[apply] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
