// The apply panel's state: the answer bank, the fill plan, the operator's
// authorisation, and which ATS accounts exist.
//
// ## Three files, three owners, and the split is deliberate
//
// - `sync/<slug>/apply-plans/<id>.json` is a PIPELINE artefact. Regenerated
//   whenever the form or an answer changes, exactly like a contacts report.
// - `sync/<slug>/apply-answers.json`, `apply-authorisations.json` and
//   `apply-accounts.json` are DASHBOARD-owned. This server is their only writer.
//
// That is the same split `contacts/` and `contact-state.json` already draw, and
// it is drawn for the same reason: the operator's decision to apply to something
// must survive a plan being rebuilt. Merging them would mean a re-run either
// destroyed the decision or, worse, silently carried it onto content they had
// never read.
//
// ## Why an authorisation can go stale
//
// It records the hash of the plan that was on screen. A plan whose questions or
// values have moved since produces a different hash, the authorisation is
// reported stale, and the operator reviews again. Nothing here re-approves on
// their behalf, and there is no code path that clears the stale flag other than
// authorising the current plan.
//
// ## There is no password anywhere in this file
//
// `ApplyAccount` records a host, a username and a date. Seeker does not store
// credentials and has no field for one: a driver that creates an account shows
// the password once and the operator files it in their own password manager.
// See docs/auto-apply.md for why a vault was considered and rejected.

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { sotPath } from "./operator-profile.js";
import { buildApplyPlan, readApplyAnswers } from "./pipeline-run.js";
import { readPolicySettings } from "./settings.js";
import { writeFileAtomic } from "./atomic-write.js";
import { employerCooldownOnServer } from "./employer-cooldown.js";
import { readOutreachRecord, type OutreachApproach } from "./outreach-record.js";
import { ledgerEntriesFor } from "./ledger-routes.js";
import { consentCovers, MOTIVATION_ANSWERS_SINCE } from "./apply-consent.js";
import {
  heldForPersonOnServer,
  holdOnServer,
  holdSentence,
  movedByRoleOnServer,
  movedListingOnServer,
  movedRolesOnServer,
  otherListingsOnServer,
  statusesOnServer,
  type HeldApplication,
  type HeldListing,
} from "./held.js";
import { isSafeJobId } from "./pipeline-run.js";
import type {
  ApplyAccount,
  ApplyAccountsFile,
  ApplyAnswerBank,
  ApplyAnswersFile,
  ApplyAuthorisation,
  ApplyAuthorisationsFile,
  ApplyPlan,
  ApplyView,
  FieldDisposition,
  FieldResolution,
  PlannedField,
} from "./apply-types.js";
import { isOperatorAnswerKey } from "./apply-types.js";

const answersCache = new Map<string, ApplyAnswersFile>();
const authorisationsCache = new Map<string, ApplyAuthorisationsFile>();
const accountsCache = new Map<string, ApplyAccountsFile>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    // An absent file is the normal state before the operator has used the panel.
    return null;
  }
}

/**
 * Atomically: make-application reads apply-authorisations.json strictly, and
 * stops rather than reading a half-written file as no authorisation.
 */
async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, JSON.stringify(value, null, 2));
}

// ------------------------------------------------------------------- answers

async function loadAnswers(dirs: ProfileDirs): Promise<ApplyAnswersFile> {
  const cached = answersCache.get(dirs.slug);
  if (cached) return cached;

  const parsed: ApplyAnswersFile = {};
  const raw = await readJson(dirs.applyAnswersFile);
  if (isRecord(raw)) {
    for (const [key, entry] of Object.entries(raw)) {
      // Enforced on read as well as on write. A hand-edited file that puts a
      // value under `work_rights` must not take effect just because it got past
      // the endpoint by not going through it.
      if (!isOperatorAnswerKey(key)) continue;
      if (!isRecord(entry)) continue;
      const value = str(entry.value);
      if (value === "") continue;
      parsed[key] = { value, updated_at: str(entry.updated_at) || undefined };
    }
  }
  answersCache.set(dirs.slug, parsed);
  return parsed;
}

/**
 * Read the bank: USER.md's answers, with the operator's typed ones merged.
 *
 * The merge happens in the pipeline, which already reads this same answers file.
 * Doing it there rather than here means the plan the operator reviews and the
 * bank the panel shows are produced by one piece of code — if they were merged
 * separately, a bug in either would show as a plan disagreeing with the panel
 * that authorised it.
 */
export async function readBank(dirs: ProfileDirs): Promise<ApplyAnswerBank> {
  // Kept until USER.md or the answers file moves: the bank is derived from
  // those two and nothing else, and deriving it spawns a pipeline script, which
  // was 1.4 seconds of every role page on the Pi (14 October 2026). An edit on
  // the settings page or an answer typed into the panel changes a file's mtime,
  // so it is seen on the next read.
  const key = `${await fileKey(sotPath(dirs.slug))}|${await fileKey(dirs.applyAnswersFile)}`;
  const held = bankCache.get(dirs.slug);
  if (held !== undefined && held.key === key) return held.bank;
  const bank = await deriveBank(dirs);
  bankCache.set(dirs.slug, { key, bank });
  return bank;
}

const bankCache = new Map<string, { key: string; bank: ApplyAnswerBank }>();

/** Size and mtime, or "absent". Enough to tell a file was rewritten. */
async function fileKey(file: string): Promise<string> {
  try {
    const info = await stat(file);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "absent";
  }
}

async function deriveBank(dirs: ProfileDirs): Promise<ApplyAnswerBank> {
  const result = await readApplyAnswers(dirs.slug);
  if (!result.ok) {
    throw new Error(`could not read the answer bank: ${result.output.slice(0, 400)}`);
  }
  // The script prints one JSON line, but npm and tsx may print around it.
  const line = result.output
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith("{"));
  if (!line) throw new Error(`the answer bank produced no JSON: ${result.output.slice(0, 400)}`);
  return JSON.parse(line) as ApplyAnswerBank;
}

export interface AnswerPatch {
  key: string;
  /** An empty string clears the answer. */
  value: string;
}

/**
 * Set or clear one operator answer.
 *
 * Rejects any key USER.md is responsible for. This is the gate that keeps the
 * dashboard from becoming a second Source of Truth: work rights, availability
 * and years of experience are facts the operator writes into USER.md where they
 * are dated and reviewable, not values they retype into a box that no validator
 * ever sees.
 */
export async function setAnswer(dirs: ProfileDirs, patch: AnswerPatch): Promise<ApplyAnswersFile> {
  if (!isOperatorAnswerKey(patch.key)) {
    throw new Error(`${patch.key} is answered by USER.md and cannot be set here`);
  }
  const file = await loadAnswers(dirs);
  const value = patch.value.trim();
  if (value === "") delete file[patch.key];
  else file[patch.key] = { value, updated_at: new Date().toISOString() };

  answersCache.set(dirs.slug, file);
  await writeJson(dirs.applyAnswersFile, file);
  return file;
}

// ---------------------------------------------------------------------- plan

/** Fields a plan is expected to fill. Attachments and hidden fields are neither. */
function isAnswerable(field: PlannedField): boolean {
  return field.input_type !== "attachment" && field.input_type !== "hidden";
}

/**
 * Recompute the plan hash here rather than trusting the one on disk.
 *
 * Must stay identical to `hashPlan` in pipeline/src/apply/plan.ts. Trusting the
 * stored value would mean a plan file edited by hand could carry the hash of an
 * authorisation the operator gave to different content, which is the one thing
 * the hash exists to prevent.
 */
export function hashPlan(fields: PlannedField[], formUrl: string): string {
  const canonical = JSON.stringify({
    form_url: formUrl,
    fields: fields.map((f) => ({
      q: f.question,
      id: f.field_id ?? "",
      t: f.input_type,
      r: f.required,
      v: f.value ?? "",
      b: f.blocked_by ?? "",
      // The choices on offer, not only the one chosen.
      //
      // Without this, a form whose option list changed underneath a stored
      // answer hashed the same and the authorisation stayed valid. The value is
      // a label, and a label that is no longer on the list is a field the driver
      // cannot set -- so the operator's decision would have been carried across
      // to a question whose available answers had changed since they read it.
      // That is precisely what "a plan that changed cannot inherit a decision
      // made about different content" is about.
      //
      // Sorted, because the order options come back in is not part of what
      // somebody agreed to, and an employer's form reshuffling a dropdown should
      // not invalidate an authorisation.
      o: (f.options ?? []).slice().sort().join("|"),
    })),
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * The plan alone, without the answer bank.
 *
 * Exported so the authorise route can read it directly. Building the whole view
 * there meant deriving the bank, which spawns the pipeline — work an
 * authorisation does not need, and a dependency that turns a missing pipeline
 * directory into a 500 on the one endpoint an unattended run has to reach.
 */
export async function readPlan(dirs: ProfileDirs, jobId: string): Promise<ApplyPlan | null> {
  return loadPlan(dirs, jobId);
}

async function loadPlan(dirs: ProfileDirs, jobId: string): Promise<ApplyPlan | null> {
  const raw = await readJson(join(dirs.applyPlansDir, `${jobId}.json`));
  if (!isRecord(raw) || !Array.isArray(raw.fields)) return null;
  return raw as unknown as ApplyPlan;
}

/** Rebuild the plan by running the pipeline step. Returns null when no form exists. */
/**
 * What the plan step said, in words a person can act on.
 *
 * Its own output is written for a terminal, and passing it through put this in
 * front of somebody who had pressed a button on a web page:
 *
 *   [apply] no SEEK session saved; SEEK roles will be skipped. [apply] run once:
 *   npm run apply -- --profile walkfriend --seek-login [apply] ...  0 plans
 *   written to /app/sync/walkfriend/apply-plans
 *
 * A command they cannot run, a flag, a slug and a path inside a container. The
 * substance underneath it is one fact and it is worth saying: SEEK publishes no
 * application form, so a role there cannot be filled in from here.
 */
export function spokenNote(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .filter((l) => l.includes("[apply]"))
    .map((l) => l.replace(/\[apply\]\s*/g, "").trim())
    .filter((l) => l !== "");

  // The line about THIS role, not the preamble.
  //
  // The step prints "no SEEK session saved" at startup whatever it is asked to
  // plan, so keying on it told somebody looking at a Workforce Australia role
  // that SEEK publishes no form -- a true sentence about the wrong board, which
  // is worse than the jargon it replaced. The per-role lines are the ones ending
  // in a reason; the last is the summary count.
  const perRole = lines.filter((l) => /:/.test(l) && !/^\d+ plans? written/.test(l));
  const reason = perRole[perRole.length - 1] ?? "";

  // "This is a SEEK role", not merely a mention of SEEK. The generic
  // no-form reason names SEEK Quick Apply in passing while explaining what CAN
  // be read, so a looser test claimed every unreadable role was a SEEK one --
  // which is how a Workforce Australia ad came to be described as a SEEK ad.
  if (/this is a SEEK role/i.test(reason)) {
    return (
      "SEEK does not publish an application form, so this role cannot be prepared here. " +
      "Open it on SEEK and apply there."
    );
  }

  if (/no readable application form/i.test(reason)) {
    // Deliberately does NOT name a board that would work. An earlier version
    // offered "Workforce Australia and employers’ own careers pages", which is
    // not true: of everything read here only a Greenhouse board publishes its
    // form as data. Naming a board that cannot do it sends somebody to switch on
    // a setting that changes nothing.
    return (
      "This employer does not publish an application form that can be read, so it cannot be " +
      "prepared here. Open the ad and apply on their own site. Most employers are like this; " +
      "a few publish their form, and those are the ones this page can fill in."
    );
  }

  // Anything that names a command, a flag, a path or an internal directory is
  // dropped rather than reworded: it is an instruction to somebody at a
  // terminal, and this reader is not at one.
  const readable = lines.filter(
    (l) =>
      !/npm |npx |--[a-z-]+|\/app\/|sync\/|\.json\b/.test(l) &&
      /[A-Za-z]{3}/.test(l),
  );
  return readable.join(" ") || "This role publishes no application form that can be filled in here.";
}

export async function refreshPlan(
  dirs: ProfileDirs,
  jobId: string,
): Promise<{ plan: ApplyPlan | null; note?: string }> {
  const result = await buildApplyPlan(dirs.slug, jobId);
  if (!result.ok) {
    return { plan: null, note: `The plan step failed: ${result.output.slice(-400)}` };
  }
  const plan = await loadPlan(dirs, jobId);
  if (plan) return { plan };
  // The step succeeded and wrote nothing, which is what "this board publishes no
  // form" looks like.
  return { plan: null, note: spokenNote(result.output) };
}

// ------------------------------------------------------------- authorisations

async function loadAuthorisations(dirs: ProfileDirs): Promise<ApplyAuthorisationsFile> {
  const cached = authorisationsCache.get(dirs.slug);
  if (cached) return cached;

  const parsed: ApplyAuthorisationsFile = {};
  const raw = await readJson(dirs.applyAuthorisationsFile);
  if (isRecord(raw)) {
    for (const [jobId, entry] of Object.entries(raw)) {
      if (!isRecord(entry)) continue;
      const planHash = str(entry.plan_hash);
      const authorisedAt = str(entry.authorised_at);
      if (planHash === "" || authorisedAt === "") continue;
      parsed[jobId] = {
        job_id: jobId,
        authorised_at: authorisedAt,
        plan_hash: planHash,
        form_url: str(entry.form_url),
        requires_handover: entry.requires_handover === true,
        resolutions: coerceResolutions(entry.resolutions),
        note: str(entry.note) || undefined,
        // A record written before autopilot existed has no field here, and it
        // was a person. Defaulting the other way would relabel every historical
        // authorisation as automated.
        authorised_by: str(entry.authorised_by) === "policy" ? "policy" : "operator",
        policy_hash: str(entry.policy_hash) || undefined,
      };
    }
  }
  authorisationsCache.set(dirs.slug, parsed);
  return parsed;
}

const DISPOSITIONS: readonly FieldDisposition[] = ["supplied", "deferred", "skip"];

function coerceResolutions(value: unknown): FieldResolution[] {
  if (!Array.isArray(value)) return [];
  const out: FieldResolution[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const fieldId = str(entry.field_id);
    const disposition = str(entry.disposition) as FieldDisposition;
    if (fieldId === "" || !DISPOSITIONS.includes(disposition)) continue;
    const resolution: FieldResolution = { field_id: fieldId, disposition };
    if (disposition === "supplied") {
      const supplied = str(entry.value);
      // A `supplied` with nothing in it is not an answer. Dropped rather than
      // kept as an empty string, so the completeness check below catches it.
      if (supplied === "") continue;
      resolution.value = supplied;
    }
    out.push(resolution);
  }
  return out;
}

export interface AuthorisationRequest {
  resolutions: FieldResolution[];
  note?: string;
  /**
   * The hash of the plan the caller was looking at. Required, and compared:
   * until 29 August 2026 the server stamped its own hash of whatever was on
   * disk and never looked at the caller's, so a plan regenerated between the
   * screen and the click was authorised as the new content, unseen.
   */
  plan_hash?: string;
  /**
   * Who is authorising. Defaults to `operator`, which is what the dashboard is.
   *
   * The autopilot sends `policy` with the hash of the standing instruction that
   * allowed it. Nothing about the checks below softens for a policy — it is held
   * to a stricter rule than a person, because `policy.ts` will not even offer an
   * authorisation for a plan that left a question unanswered, where a person may
   * supply or defer one.
   */
  authorised_by?: "operator" | "policy";
  policy_hash?: string;
}

/** The employer and role one file names, each "" when it names none. */
async function namesIn(path: string): Promise<{ company: string; title: string }> {
  try {
    const record = JSON.parse(await readFile(path, "utf8")) as { company?: unknown; job_title?: unknown };
    return {
      company: typeof record.company === "string" ? record.company : "",
      title: typeof record.job_title === "string" ? record.job_title : "",
    };
  } catch {
    return { company: "", title: "" };
  }
}

/**
 * The employer and role a job names, for the hold's employer-and-role match
 * and the employer rule: the evaluation's, each falling back to the raw ad's,
 * as the autopilot's candidate takes them (`evaluation.company || ad.company`;
 * final review C9). A job id that is not one, or files that will not read,
 * leave only the id to match on.
 */
async function listingOf(dirs: ProfileDirs, jobId: string): Promise<HeldListing> {
  const listing: HeldListing = { id: jobId, company: "", title: "" };
  if (!isSafeJobId(jobId)) return listing;
  const evaluation = await namesIn(join(dirs.jobsDir, `${jobId}.json`));
  const ad = evaluation.company !== "" && evaluation.title !== "" ? evaluation : await namesIn(join(dirs.rawDir, `${jobId}.json`));
  listing.company = evaluation.company || ad.company;
  listing.title = evaluation.title || ad.title;
  return listing;
}

export class AuthorisationRefused extends Error {
  constructor(
    message: string,
    /** Field ids the operator has not accounted for, when that is the reason. */
    readonly missing: string[] = [],
  ) {
    super(message);
    this.name = "AuthorisationRefused";
  }
}

/**
 * Record the operator authorising this application.
 *
 * Refuses unless every unresolved field is accounted for. `ApplyPlan.unresolved`
 * documented that an application "cannot proceed while this is non-empty"; this
 * is where that stops being a comment. An authorisation that did not have to say
 * anything about the eleven questions with no answer would be indistinguishable
 * from one over a form that filled completely, and the record is the only thing
 * that will remain afterwards to say which it was.
 *
 * A field with no `field_id` cannot be accounted for by id, so a plan carrying
 * one is refused outright rather than partially checked.
 */
export async function authorise(
  dirs: ProfileDirs,
  jobId: string,
  plan: ApplyPlan,
  request: AuthorisationRequest,
): Promise<ApplyAuthorisation> {
  // A plan with no fields describes nothing -- it is what reading a closed or
  // unreadable ad produces -- and every check below is satisfied by it
  // vacuously. Refused before anything else, because an authorisation over it
  // is an authorisation to send an unknown form.
  if (plan.fields.length === 0) {
    throw new AuthorisationRefused(
      "This plan has no fields at all, which is what a closed or unreadable advertisement " +
        "produces. Nothing can be authorised against it. Rebuild the plan and look again.",
    );
  }

  const currentHash = hashPlan(plan.fields, plan.form_url);
  const shown = (request.plan_hash ?? "").trim();
  if (shown === "") {
    throw new AuthorisationRefused(
      "The request did not say which plan it was authorising (no plan_hash). Reload the plan and try again.",
    );
  }
  if (shown !== currentHash) {
    throw new AuthorisationRefused(
      "The plan has changed since it was shown to you, so this authorisation would cover " +
        "content you have not seen. Reload the plan, review it, and authorise again.",
    );
  }

  const unresolved = plan.fields.filter((f) => isAnswerable(f) && f.value === undefined);

  const anonymous = unresolved.filter((f) => !f.field_id || f.field_id.trim() === "");
  if (anonymous.length > 0) {
    throw new AuthorisationRefused(
      `${anonymous.length} unresolved field${anonymous.length === 1 ? " has" : "s have"} no ` +
        "identifier, so there is no way to record a decision about them. Rebuild the plan.",
    );
  }

  const accounted = new Map<string, FieldResolution>();
  for (const resolution of request.resolutions) accounted.set(resolution.field_id, resolution);

  const missing = unresolved
    .map((f) => f.field_id ?? "")
    .filter((id) => !accounted.has(id));
  if (missing.length > 0) {
    throw new AuthorisationRefused(
      `${missing.length} question${missing.length === 1 ? "" : "s"} on this form ` +
        `${missing.length === 1 ? "has" : "have"} no answer and no decision. ` +
        "Supply an answer, defer it to fill in yourself, or mark it skipped.",
      missing,
    );
  }

  // A required field cannot be skipped: the form will reject the submission, and
  // discovering that in the browser after an authorisation was given is exactly
  // the wasted trip this panel exists to avoid.
  const requiredSkips = unresolved
    .filter((f) => f.required && accounted.get(f.field_id ?? "")?.disposition === "skip")
    .map((f) => f.field_id ?? "");
  if (requiredSkips.length > 0) {
    throw new AuthorisationRefused(
      `${requiredSkips.length} required question${requiredSkips.length === 1 ? "" : "s"} ` +
        "cannot be skipped. Answer or defer.",
      requiredSkips,
    );
  }

  // Only decisions about fields actually unresolved are kept. A stale resolution
  // for a field that now fills from the bank would otherwise sit in the record
  // implying the operator typed something that never got used.
  const relevant = new Set(unresolved.map((f) => f.field_id ?? ""));
  const resolutions = request.resolutions.filter((r) => relevant.has(r.field_id));

  // A policy may not defer. Deferring means a person finishes the form in a
  // browser, and the whole premise of an unattended run is that nobody is there
  // to. Refused here as well as in policy.ts so a hand-rolled client cannot post
  // one either.
  const authorisedBy = request.authorised_by ?? "operator";
  if (authorisedBy === "policy" && resolutions.some((r) => r.disposition !== "skip")) {
    throw new AuthorisationRefused(
      "a policy authorisation may not supply or defer an answer. Supplying one would be this " +
        "system composing a claim; deferring one hands over to nobody. Only an optional field " +
        "left empty is allowed.",
    );
  }

  // And a policy may not authorise at all unless somebody agreed to automatic
  // applying for this profile.
  //
  // `pipeline/src/apply/policy.ts` already refuses to offer one -- its loader
  // computes `enabled` as the conjunction of the file and the consent record,
  // so an unconsented profile never reaches this endpoint. This is the same
  // second refusal the defer rule above has, for the same reason the comment
  // there gives: a hand-rolled client, or a pipeline built from an older
  // checkout, must not be able to post its way around it.
  //
  // An operator authorisation is untouched. A person clicking Authorise on a
  // plan they are looking at is the act consent exists to stand in for, and
  // requiring it of them would be requiring consent to be asked in order to
  // not be asked.
  if (authorisedBy === "policy") {
    const standing = await readPolicySettings(dirs.slug);
    if (!standing.applying) {
      throw new AuthorisationRefused(
        standing.consent === null
          ? `nobody has agreed to automatic applying for "${dirs.slug}". A policy cannot ` +
            "authorise an application until somebody has read what that means and agreed to it."
          : standing.consent.withdrawn_at !== undefined
            ? `the agreement to automatic applying for "${dirs.slug}" was withdrawn on ` +
              `${standing.consent.withdrawn_at.slice(0, 10)}. No policy may authorise anything.`
            : `the standing policy for "${dirs.slug}" is not enabled, so it cannot authorise ` +
              "an application.",
      );
    }

    // A written "why do you want this role" answer is the one value in a plan
    // something wrote rather than copied, and Danny allowed it on SEEK Quick
    // Apply only (18 October 2026), under the wording that says so. The
    // autopilot never builds such a plan otherwise; refused here as well, so a
    // hand-rolled client or an older pipeline cannot post one past it.
    const written = plan.fields.find((f) => typeof f.written_by === "string");
    if (written !== undefined) {
      if (plan.source !== "seek-dom") {
        throw new AuthorisationRefused(
          `this plan carries a written answer to "${written.question}", and its form was read from ` +
            `${plan.source}, not SEEK Quick Apply. A policy may authorise a written answer on SEEK Quick Apply only.`,
        );
      }
      if (!consentCovers(standing.consent, MOTIVATION_ANSWERS_SINCE)) {
        throw new AuthorisationRefused(
          `this plan carries a written answer to "${written.question}", and the agreement to automatic applying ` +
            `for "${dirs.slug}" (version ${standing.consent?.version ?? "none"}) is not to ${MOTIVATION_ANSWERS_SINCE} ` +
            "or later, the wording that says such a question may be answered. Agree again on the Settings page.",
        );
      }
    }

    // Nor a role he moved past New Match, or whose other listing in its
    // duplicate group he moved (final review C4, 22 October 2026): a status
    // is his decision, and the autopilot considers only a role still at New
    // Match. Asked here as well, because a laptop reads no status of its own,
    // and a status he set while a run was reading the form reaches this door
    // before anything is sent. A status file that will not read refuses.
    let statuses: Map<string, string>;
    try {
      statuses = await statusesOnServer(dirs.syncRoot);
    } catch (err: unknown) {
      throw new AuthorisationRefused(`${err instanceof Error ? err.message : String(err)}. A policy may not authorise anything until it reads.`);
    }
    // The role's names, for the status match by employer and role (the
    // hand-over list's `same_role_moved`, final review C-N wave D), for the
    // hold below and for the employer rule.
    const listing = await listingOf(dirs, jobId);
    const moved =
      movedListingOnServer([jobId, ...((await otherListingsOnServer(dirs.queueFile)).get(jobId) ?? [])], statuses) ??
      movedByRoleOnServer(listing, await movedRolesOnServer(dirs.syncRoot, statuses));
    if (moved !== null) {
      throw new AuthorisationRefused(
        `the person marked ${moved.id === jobId ? "this role" : `another listing of this role (${moved.id})`} ${moved.status}, and a ` +
          "policy authorises only a role still at New Match: what he recorded is his decision.",
      );
    }

    // Nor a role held for the person to send himself (held.ts): one with an
    // application pack made for him, one being made now, or another listing
    // of a role with a pack or being made. The autopilot on the Pi checks this
    // itself just before it reads a form and again after; a laptop's autopilot
    // holds only the bundle it pulled at the start of a run, which a pack made
    // since does not reach. This is the one door both pass through, and the
    // same second refusal the consent rule above has, for a hand-rolled client
    // or an older checkout too. An operator authorisation is untouched: a
    // person authorising a plan in front of them is deciding to send it.
    let held: HeldApplication[];
    try {
      held = await heldForPersonOnServer(dirs.syncRoot);
    } catch (err: unknown) {
      throw new AuthorisationRefused(
        `${err instanceof Error ? err.message : String(err)}, so this role cannot be shown not to be one made for the ` +
          "person to send himself. A policy may not authorise it until that reads.",
      );
    }
    const holding = holdOnServer(listing, held);
    if (holding !== null) {
      throw new AuthorisationRefused(
        `this role is held for the person to send himself: ${holdSentence(listing, holding)}. A policy may not ` +
          'authorise it; he sends it and records it with "I sent it" on the hand-over list.',
      );
    }

    // Nor a role at an employer that has had an application inside the
    // policy's cooldown, sent or made for the person to send himself (final
    // review C1, 22 October 2026). The run asks this before a pause of up to
    // twenty-five minutes, and again after it; a laptop's autopilot reads its
    // own disk, where no pack or mark lands. Here a pack or a mark made since
    // reaches every send, from either machine. A ledger that will not read
    // refuses: an unreadable ledger is never an empty one.
    let entries: unknown[];
    try {
      entries = await ledgerEntriesFor(dirs);
    } catch (err: unknown) {
      throw new AuthorisationRefused(
        `${err instanceof Error ? err.message : String(err)}, so applications already sent to this employer cannot be ` +
          "counted. A policy may not authorise anything until it reads.",
      );
    }
    // A speculative letter he sent the employer counts as an approach to it
    // (9 November 2026). A record that will not read refuses, as the ledger
    // does: read as empty, it would let a policy apply where he just wrote.
    let approaches: OutreachApproach[];
    try {
      approaches = (await readOutreachRecord(dirs)).approaches;
    } catch (err: unknown) {
      throw new AuthorisationRefused(
        `${err instanceof Error ? err.message : String(err)}, so the speculative letters sent to this employer cannot be ` +
          "counted. A policy may not authorise anything until it reads.",
      );
    }
    const cooldown = employerCooldownOnServer(entries, listing.company, standing.employerCooldownDays, new Date(), held, approaches);
    if (cooldown.duplicate) {
      throw new AuthorisationRefused(
        `${cooldown.reason ?? "this employer has had an application inside the cooldown"}. A policy may not authorise ` +
          "another application to the employer yet.",
      );
    }
  }

  const authorisation: ApplyAuthorisation = {
    job_id: jobId,
    authorised_at: new Date().toISOString(),
    resolutions,
    requires_handover: resolutions.some((r) => r.disposition === "deferred"),
    plan_hash: hashPlan(plan.fields, plan.form_url),
    form_url: plan.form_url,
    note: request.note?.trim() || undefined,
    authorised_by: authorisedBy,
    policy_hash: authorisedBy === "policy" ? request.policy_hash : undefined,
  };

  const file = await loadAuthorisations(dirs);
  file[jobId] = authorisation;
  authorisationsCache.set(dirs.slug, file);
  await writeJson(dirs.applyAuthorisationsFile, file);
  return authorisation;
}

/** Withdraw an authorisation. The operator changing their mind is a normal act. */
export async function revokeAuthorisation(dirs: ProfileDirs, jobId: string): Promise<void> {
  const file = await loadAuthorisations(dirs);
  if (!(jobId in file)) return;
  delete file[jobId];
  authorisationsCache.set(dirs.slug, file);
  await writeJson(dirs.applyAuthorisationsFile, file);
}

// ------------------------------------------------------------------ accounts

async function loadAccounts(dirs: ProfileDirs): Promise<ApplyAccountsFile> {
  const cached = accountsCache.get(dirs.slug);
  if (cached) return cached;

  const parsed: ApplyAccountsFile = {};
  const raw = await readJson(dirs.applyAccountsFile);
  if (isRecord(raw)) {
    for (const [jobId, entries] of Object.entries(raw)) {
      if (!Array.isArray(entries)) continue;
      const accounts: ApplyAccount[] = [];
      for (const entry of entries) {
        if (!isRecord(entry)) continue;
        const host = str(entry.host);
        const username = str(entry.username);
        if (host === "" || username === "") continue;
        accounts.push({
          job_id: jobId,
          host,
          username,
          created_at: str(entry.created_at) || new Date().toISOString(),
          password_location: str(entry.password_location) || undefined,
          note: str(entry.note) || undefined,
        });
      }
      if (accounts.length > 0) parsed[jobId] = accounts;
    }
  }
  accountsCache.set(dirs.slug, parsed);
  return parsed;
}

export interface NewAccount {
  host: string;
  username: string;
  password_location?: string;
  note?: string;
}

/**
 * Record that an account now exists on some ATS.
 *
 * Note what this does not take: a password. The panel that calls it shows the
 * generated password once and never sends it here, so there is no field to leak,
 * nothing to encrypt, and no key to lose. What is recorded is the part that
 * answers "do I already have a login for this ATS?" six weeks later — which is
 * the whole question a job-search tool has any business holding.
 */
export async function addAccount(
  dirs: ProfileDirs,
  jobId: string,
  input: NewAccount,
): Promise<ApplyAccount[]> {
  const file = await loadAccounts(dirs);
  const account: ApplyAccount = {
    job_id: jobId,
    host: input.host.trim().toLowerCase(),
    username: input.username.trim(),
    created_at: new Date().toISOString(),
    password_location: input.password_location?.trim() || undefined,
    note: input.note?.trim() || undefined,
  };
  file[jobId] = [...(file[jobId] ?? []), account];
  accountsCache.set(dirs.slug, file);
  await writeJson(dirs.applyAccountsFile, file);
  return file[jobId];
}

export async function deleteAccount(
  dirs: ProfileDirs,
  jobId: string,
  index: number,
): Promise<ApplyAccount[]> {
  const file = await loadAccounts(dirs);
  const accounts = file[jobId] ?? [];
  if (index < 0 || index >= accounts.length) return accounts;
  const next = accounts.filter((_, i) => i !== index);
  if (next.length === 0) delete file[jobId];
  else file[jobId] = next;
  accountsCache.set(dirs.slug, file);
  await writeJson(dirs.applyAccountsFile, file);
  return next;
}

/** Every account recorded for this profile, so the panel can offer a known login. */
export async function allAccounts(dirs: ProfileDirs): Promise<ApplyAccount[]> {
  const file = await loadAccounts(dirs);
  return Object.values(file).flat();
}

// ---------------------------------------------------------------------- view

export async function getApplyView(dirs: ProfileDirs, jobId: string): Promise<ApplyView> {
  const [bank, plan, authorisations, accounts] = await Promise.all([
    readBank(dirs),
    loadPlan(dirs, jobId),
    loadAuthorisations(dirs),
    loadAccounts(dirs),
  ]);

  const authorisation = authorisations[jobId] ?? null;
  const currentHash = plan ? hashPlan(plan.fields, plan.form_url) : "";
  // Stale when the plan has moved, and also when there is an authorisation but
  // no plan at all: an approval with nothing to compare it against has not been
  // shown to still describe anything.
  const authorisation_stale =
    authorisation !== null && (plan === null || authorisation.plan_hash !== currentHash);

  return {
    job_id: jobId,
    plan,
    plan_note: plan ? undefined : "No plan has been built for this role yet.",
    authorisation,
    authorisation_stale,
    accounts: accounts[jobId] ?? [],
    bank,
  };
}
