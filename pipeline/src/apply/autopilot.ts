// The unattended run: pick roles, authorise them against the standing policy,
// send them, and write down what happened.
//
// ## The order of the checks is the design
//
// Every gate below is arranged so the cheapest and most certain refusals happen
// before anything touches an employer's website. Score, ad age, blocklist and
// the duplicate check are all local file reads; they run first, and a role that
// fails one of them never causes a request. Only what survives all of that gets
// a plan built, which is the step that walks somebody's form.
//
// ## Nothing here can send an application on its own
//
// Four separate things must all hold, and they are enforced in four different
// places on purpose:
//
//   1. `policy.ts` must be `enabled` and list this board. (config)
//   2. The plan must resolve completely — no unresolved field, no supplied
//      answer, no deferral. (honesty.ts)
//   3. The server must accept the authorisation, which recomputes the plan hash
//      itself and refuses a policy authorisation that supplies or defers.
//   4. The driver must set every field, read every one back, and match. (driver)
//
// A bug in any one of them is caught by the others. That redundancy is
// deliberate: this is the only code path in Seeker that says something to a
// stranger who is deciding whether to employ somebody, and it cannot be undone.
//
// ## The daily cap is counted from the ledger, not from this run
//
// A crashed run that sent three applications and then died must not let the next
// run send five more. So the count comes from the record of what was actually
// sent, which is the only number that survives the process.

import { readFile, stat, writeFile } from "node:fs/promises";
import { buildResumePdf, DEFAULT_TEMPLATE, TEMPLATES } from "../pdf.js";
import { join } from "node:path";
import { documentContext, leftOffProblem, letterDocumentProblems, placeholderSlots, resumeDocumentProblems, type DocumentContext } from "../land/document-quality.js";
import { readEdits } from "../cover-letter.js";
import { resumeQualityProblems } from "../land/resume-quality.js";
import { loadProfileIndex } from "../scoring/profile-index.js";
import { describeTell, findBlockingTells } from "../ai-tells.js";
import type { BrowserContext } from "playwright";
import type { Profile } from "../profile.js";
import { verifySignedIn } from "./seek-session.js";
import type { JobOpportunity, Queue, RawAd } from "../types.js";
import { isStudentOnly } from "../restricted.js";
import type { ApplyPlan, WrittenMotivation } from "./types.js";
import { buildPlan, hashPlan, mergeOperatorAnswers, readOperatorAnswers } from "./plan.js";
import type { ApplyConsent } from "./consent.js";
import { usableFormAnswer } from "../land/form-answers.js";
import { locateSeekJob } from "./fields.js";
import { driveSeekApplication, writeRunRecord } from "./seek-driver.js";
import {
  appendToLedger,
  checkEmployerCooldown,
  companyKey,
  countOnDay,
  makeEntry,
  readLedger,
  type HeldApplication,
  type Ledger,
} from "./ledger.js";
import { checkPlanHonesty, type HonestyRefusal } from "./honesty.js";
import { answerBankDigest, rememberedRefusals, type RememberedRefusal } from "./honesty-memory.js";
import { documentDigest, readReviews, reviewMatches, type DocumentReviews } from "./document-review.js";
import { bringSharedLedgerHere, ledgerSyncConfigured, pushEntry } from "./ledger-sync.js";
import { SENIOR_TITLE, headlineProblem } from "../scoring/resume.js";
import { fieldRank, firstSeenDay, loadPolicy, pause, pauseSeconds, type LoadedPolicy, type ProfilePolicy } from "./policy.js";
import {
  GATES_AFTER_DOCUMENTS,
  GATES_BEFORE_DOCUMENTS,
  GATES_BEFORE_QUARANTINE,
  SWEEP_GATES,
  adAgeDays,
  loadApplyability,
  localSkip,
  refusedOnlyForUnanswered,
  type ApplyabilityVerdict,
  type LocalGateContext,
  type LocalSkip,
} from "./local-gates.js";
import { readPause } from "./pause.js";
import { NO_FORM_SKIP_DAYS, recentlyNoForm, rememberNoForm } from "./no-form-memory.js";
import { recordVerdicts } from "../liveness.js";
import { deadIds } from "../work-list.js";
import { classifySeekPage, type SeekPageReader, type SeekPageVerdict } from "../applyability.js";
import { loadCoverLetter } from "./letter-text.js";
import { CONFIG } from "../config.js";
import { payBasisAllowed } from "../pay.js";
import { classifyRole, type RoleFamilyId } from "../role-families.js";
import { loadMailboxApplications } from "./mailbox-duplicates.js";
import { deriveAnswerBank } from "./answers.js";
import type { MailboxApplication } from "../email-signals.js";
import { attemptedOn, readPrepareAttempts } from "../prepare-attempts.js";
import { editedLetters, freshDocuments } from "../research/fresh.js";
import { heldForPerson, movedRoleKeys, recordedStatuses } from "./held.js";
import { readOutreachRecord } from "../outreach-record.js";

/** Where the authorisation endpoint lives. The Pi's compose network resolves `seeker`. */
const API_BASE = process.env.SEEKER_API ?? "http://127.0.0.1:8082";

/**
 * How this container proves it is allowed to record an authorisation.
 *
 * The app grew a login on 19 August 2026 and every `/api/` path except health
 * and the auth endpoints now needs a principal. This is a machine, so it holds
 * the one token that is not a person: SEEKER_SERVICE_TOKEN, set on both
 * services in docker-compose.yml from the same value.
 *
 * Unset, this is empty and the POST below fails with a 401 that
 * `authoriseThroughServer` reports verbatim. That is the correct outcome and
 * not a reason to fall back to writing the file directly:
 * `apply-authorisations.json` is dashboard-owned with the server as its only
 * writer, so a second writer here would drop the operator's own decisions
 * without saying so. A run that cannot record an authorisation must not send
 * an application.
 */
const SERVICE_TOKEN = process.env.SEEKER_SERVICE_TOKEN ?? "";

/**
 * A personal access token, for a host that is not the server.
 *
 * The desktop app applies for one person on their own machine, and it must NOT
 * hold `SEEKER_SERVICE_TOKEN`: that is the single principal which bypasses
 * ownership, and a copy of it on a friend's laptop would let that machine read
 * everybody's record. A personal token reaches exactly the profiles its account
 * owns, which is precisely the authority applying for yourself requires.
 *
 * The service token still wins where both are set, because that is the Pi, where
 * the pipeline container genuinely is a service.
 */
const USER_TOKEN = process.env.SEEKER_TOKEN ?? "";

/** What happened to one candidate. Every candidate gets exactly one of these. */
export interface CandidateOutcome {
  job_id: string;
  company: string;
  title: string;
  score: number;
  board: string;
  outcome:
    | "submitted"
    /**
     * A dry run reached the point of sending and stopped.
     *
     * Its own outcome rather than `submitted` with a caveat in the reason. These
     * reports are read back weeks later, and a row saying `submitted` for an
     * application that was never sent is the kind of artefact somebody believes.
     */
    | "would_send"
    | "skipped_duplicate"
    /**
     * Another role at this employer was applied to inside the policy's
     * `employerCooldownDays`, in an earlier run, earlier in this one, as an
     * application made (or being made) for the person to send, or by hand
     * through SEEK, which only SEEK's confirmation email records. The reason
     * names it and its date.
     *
     * Its own outcome rather than `skipped_duplicate`, which means this exact
     * role: an agency advertising ten roles is ten of these and no duplicate, and
     * a night of them reads differently from a night of reposts.
     */
    | "skipped_same_employer"
    /**
     * An application for this very role was made for the person to send
     * himself, or is being made now (apply/held.ts). The role is his: a copy
     * sent from here would be a second application from the same candidate,
     * perhaps while he is checking the first. Keyed on the role's id, and a
     * pack on the ledger's employer-and-role key too, so it holds whatever the
     * employer is called and whatever the employer cooldown is, and a repost
     * or a second evaluation of the role as well. A pack that will not read
     * holds its role all the same.
     *
     * Read again for every role, before its form is read and before anything
     * is authorised, so a pack started after the run gathered its candidates
     * holds the role too; the server refuses a policy authorisation for one
     * as well. It ends when he records an outcome ("I sent it" writes the
     * ledger row the duplicate checks then report first); a closed ad ends
     * nothing (final review C3).
     */
    | "skipped_held_for_person"
    /**
     * The raw ad has `source: "pasted"`: he put this role in himself
     * (`ingest-url.ts`, from the paste form's text or its link, which is
     * written as pasted since final review D1), to check it and send it
     * himself. The autopilot never sends it, and the source is what says so,
     * not the link: a pasted SEEK job page is a Quick Apply candidate by its
     * host, and would otherwise be sent from here without anyone having asked.
     * Nor is a pasted listing ever the one another listing of the role is sent
     * through (`resolveSeekSource`).
     *
     * Asked before every other gate, so the closed-ad sweep never loads its page
     * and the writer never prepares documents for it. Stop-only, like the rest,
     * and counted in the run report under its own name so a night of them reads
     * as what it is. A role he wants an application made for goes through
     * "Make my application", which holds the role from the autopilot.
     */
    | "skipped_pasted"
    /**
     * He moved the role, or another listing of it dedupe grouped with it, past
     * New Match: archived it, applied by hand, was rejected (final review C4,
     * 22 October 2026, reversing ruling 396). A status is the person's
     * decision, and the autopilot considers only a role still at New Match.
     * Read from `status-overrides.json` (the dashboard's record, read only),
     * at the start of the run and again just before a form is read; a file
     * that will not read stops the run. Stop-only.
     */
    | "skipped_status"
    | "skipped_score"
    | "skipped_stale_ad"
    /**
     * First seen longer ago than the policy's `maxDaysSinceFirstSeen`, whatever
     * has confirmed it open since. Prepare asks the same gate. Stop-only.
     */
    | "skipped_old_ad"
    | "skipped_blocklist"
    /**
     * The title names sales work and the policy's `skipSalesTitles` is on.
     * Prepare asks the same gate. Stop-only.
     */
    | "skipped_sales_title"
    | "skipped_no_form"
    /**
     * The ad's Apply button hands off to the employer's own system.
     *
     * Recognised from `applyability.json` **before** a browser opens the page,
     * which is the whole point of it being its own outcome. Previously these
     * were read like any other role, produced a flow that is not a form, and
     * were recorded as a failed read — spending one of the run's fifteen form
     * reads to learn something already on disk.
     *
     * It is 281 of the 620 roles last checked. Nearly half the queue.
     *
     * Only a `false` verdict acts. `true` is never trusted to skip the check
     * that follows and `null` means nobody looked, because the risk is
     * asymmetric: refusing a role that could have been applied to costs an
     * application, and a verdict is a fact about an ad rather than about the
     * candidate, so an old one is usually still true but not worth betting an
     * application on in the permissive direction.
     */
    | "skipped_external_apply"
    /**
     * An earlier role from this employer timed out mid-read, so the rest of
     * theirs are not attempted this run.
     *
     * Quarantine is per employer and lasts one run. It is not a judgement about
     * them: a form that hangs once usually hangs again, and each attempt costs
     * the full role timeout, so trying the other four roles from the same
     * employer spends twenty minutes to learn the same thing four times.
     *
     * Nothing persists it. A quarantine written to disk would silently stop
     * applying to an employer whose site was slow one night, and the symptom --
     * no applications to them ever again -- is invisible.
     */
    | "skipped_quarantined"
    /**
     * The documents on disk were written before the role was researched, or
     * from research notes that have since changed (`research/fresh.ts`).
     *
     * Only on a host that prepares just in time (`preparesJustInTime`): there
     * the autopilot sends only documents written from the role's current
     * research, and `score:ai --prepare` writes them for the roles this run
     * would reach next, so this resolves by waiting, as `skipped_no_letter`
     * does. Asked before the letter, because a letter written without research
     * is one of the documents that is not sent.
     */
    | "skipped_needs_documents"
    /**
     * The role earned a tailored cover letter and does not have one yet.
     *
     * Distinct from every other skip because it is the only one that resolves by
     * waiting. The letter is written on the workstation, by the skill, and
     * arrives here on the next `sync-pi.mjs push` — so this row means "not yet",
     * where `skipped_honesty` means "not by this system" and `skipped_no_form`
     * means "not at all".
     */
    | "skipped_no_letter"
    /**
     * The tailored resume or the generated letter fails a rule the landing doors
     * enforce (land/resume-quality.ts, land/document-quality.ts, ai-tells.ts), or
     * the PDF is older than the text it was rendered from. Resolves when the
     * document is rewritten and rendered again.
     */
    | "skipped_quality"
    /**
     * The ad sets an instruction a form fill cannot follow: a word to include,
     * a link in the letter field, selection criteria to address. See
     * `applicationInstructions` in screening.ts. Only with the policy's
     * `holdAdsWithInstructions`; a person applies to these by hand.
     */
    | "skipped_instructions"
    /**
     * The policy's `requireReview` is on and these documents carry no matching
     * review: never read, or rewritten since. Resolves when a person reads them
     * and records it with `npm run review-docs`.
     */
    | "skipped_unreviewed"
    | "skipped_honesty"
    | "refused_authorisation"
    | "driver_stopped"
    | "error";
  reason: string;
  /** The honesty refusals, where those were the reason. */
  refusals?: HonestyRefusal[];
  /**
   * Digest of USER.md, the answer bank and the matching rules when a role was
   * refused for its questions. A later run skips the form while it still
   * matches (apply/honesty-memory.ts).
   */
  bank_digest?: string;
  /** When the refused form was actually read; a remembered skip keeps the original. */
  refused_at?: string;
  submitted_at?: string;
}

export interface AutopilotReport {
  slug: string;
  started_at: string;
  finished_at: string;
  /** True when nothing could ever have been sent, e.g. the policy is off. */
  inert: boolean;
  /** True when the operator's stop switch was on. Its own field, not just a message. */
  paused?: boolean;
  policy_hash: string;
  dry_run: boolean;
  /** Applications already in the ledger for today, before this run. */
  already_today: number;
  cap: number;
  /** Applications actually sent. Never incremented by a dry run. */
  submitted: number;
  /** Applications a dry run would have sent. Never incremented by a live run. */
  would_send: number;
  considered: number;
  /**
   * Roles dropped before they ever became candidates, by reason.
   *
   * `considered` counts what survived four filters that run inside
   * `gatherCandidates` — the score floor, the reserved-role check, the scorer
   * check, and the closed-ad check — and none of them can produce an outcome
   * row. So the "where they went" breakdown, whose whole purpose is telling a
   * broken night from a quiet one, structurally could not account for them: a
   * board of two thousand roles and a board of none both printed
   * `considered: 0`.
   *
   * They were printed to the console, which is the right place for somebody
   * watching a terminal and no place at all for the morning report, the run
   * record on disk, or the dashboard.
   */
  dropped_before_considering: {
    below_score: number;
    /** Not early-career, and under the policy's `minScoreOtherLevels` bar. */
    other_level: number;
    /** Outside the policy's `onlyFamilies` and `onlyTracks`. Absent on older reports. */
    other_field?: number;
    /** Hourly or casual, and outside the families the policy sends. Absent on older reports. */
    pay_basis?: number;
    reserved: number;
    /** For current students only, and USER.md records a finished degree. Absent on older reports. */
    not_open?: number;
    wrong_scorer: number;
    closed: number;
    unreadable: number;
    /** No SEEK form (closed, or applied for elsewhere) when last read in the past fortnight. Absent on older reports. */
    no_form?: number;
  };
  outcomes: CandidateOutcome[];
  /**
   * Things worth saying about the run that are not about one candidate.
   *
   * Where a warning goes when it is neither fatal nor an outcome -- an
   * application that was sent but could not be recorded on the server, for
   * instance, which stops nothing and must not be silent.
   */
  notes: string[];
  /** Anything that stopped the whole run rather than one candidate. */
  fatal?: string;
  /**
   * True when `fatal` describes a budget being spent rather than something going
   * wrong — the day's cap already used, or the run's form-read budget reached.
   *
   * A flag rather than the caller matching on the wording. A scheduled run that
   * printed FAIL because it had nothing left to do would train whoever reads the
   * log to ignore it, which is the same failure as not logging at all.
   */
  fatal_is_benign?: boolean;
}

export interface Candidate {
  id: string;
  company: string;
  title: string;
  score: number;
  url: string;
  board: string;
  /** SEEK's numeric id, when this is a SEEK role. */
  boardJobId?: string;
  /**
   * The raw ad id whose URL is being sent to, when it is not this candidate's.
   *
   * Set only when the evaluation's own ad is not a SEEK page and a duplicate
   * copy of the role is. `id`, `ad`, the resume and the letter all stay the
   * primary's; only the address changes. Recorded so the run record can say
   * which listing the application actually went through.
   */
  urlFrom?: string;
  ad: RawAd;
  /**
   * The other listings dedupe grouped with this one (queue.json's duplicate
   * groups), its own id left out. His status on any of them stops the role
   * (local-gates.ts's `status`). Absent means none are known.
   */
  copyIds?: readonly string[];
  /**
   * The id of a listing in this role's duplicate group that he pasted in
   * himself (`source: "pasted"`), when one is. The pasted gate stops the role
   * for it (final review C-N2): the evaluation may sit on a scraped listing
   * dedupe grouped with his paste, and he chose to handle that role.
   */
  pastedCopy?: string;
  resumeFile: string;
  /** A graduate, junior, intern or trainee role, by `classifyRole`. */
  earlyCareer?: boolean;
  /** The role's family by `classifyRole`, ranked by the policy's `onlyFamilies` order. */
  family?: string | null;
  /** An ad placed by a recruitment agency for a client, by `classifyRole`. */
  recruiter?: boolean;
}

/** The two level settings a policy carries, as `readCandidates` needs them. */
export interface LevelPreference {
  minScoreOtherLevels: number | null;
  preferEarlyCareer: boolean;
  /** See otherDiscipline. */
  skipOtherDisciplines?: boolean;
  /** See ProfilePolicy.onlyFamilies. */
  onlyFamilies?: string[];
  onlyTracks?: string[];
}

const NO_LEVEL_PREFERENCE: LevelPreference = { minScoreOtherLevels: null, preferEarlyCareer: false };

/**
 * The policy's level settings as `readCandidates` and `candidateOrder` take
 * them. One place, so the run and `chooseForDocuments` cannot read the same
 * policy two ways.
 */
export function levelsOf(policy: ProfilePolicy): LevelPreference {
  return {
    minScoreOtherLevels: policy.minScoreOtherLevels,
    preferEarlyCareer: policy.preferEarlyCareer,
    skipOtherDisciplines: policy.skipOtherDisciplines,
    onlyFamilies: policy.onlyFamilies,
    onlyTracks: policy.onlyTracks,
  };
}

/**
 * Shop-floor, warehouse, factory and hospitality jobs. A title in no family
 * that names one is not admitted on its track: "Retail Consultant, Mt Druitt",
 * "Chef de Partie" and "Field Forklift Mechanic" were found by a software or
 * data track and would have been sent on it (16 October 2026). Jobs rather
 * than industries, because "Product Manager Retail - Deposits" and
 * "Restaurant Infrastructure Platform Owner" are not floor work; and not when
 * the title is also a technical one, as `otherDiscipline` reads it.
 */
const FLOOR_WORK =
  /\b(retail\s+(assistant|associate|sales|consultant|team\s+member|leadership|supervisor|manager)|store\s*(person|assistant|manager|team\s+member|supervisor)|in[\s-]?store|showroom|warehouse|forklift|pick(er|ing)?\s*(and\s+|&\s*)?pack\w*|packer|process\s+worker|factory\s+hand|labourer|production\s+(worker|operator|line|technician|support)|barista|chef|cook|kitchen\s+hand|waiter|waitress|bartender|bar\s+attendant|venue\s+(host|manager|support|attendant)|housekeep\w*|room\s+attendant|cleaner|cashier|checkout|merchandiser|delivery\s+driver|courier|crew\s+member|team\s+member)\b/i;

/**
 * What a title has to say to count as work of a chosen family when
 * `classifyRole` placed it in none. Title only, never the body: an ad's body
 * mentions "technology" or "analytical skills" in nearly every role.
 *
 * Added 18 October 2026. A family-less title used to be admitted on the search
 * track that found it, and the software track found "Administrator", "HR
 * Coordinator", "Graduate Consultant", "Product Coordinator" and "Graduate
 * Program" in one day, none of which says anything about software, data,
 * finance or insurance work. The track says where the ad was found, not what
 * the role is, so the title now has to name the work itself.
 *
 * The lists use broad words ("analyst", "technology", "risk") because they only
 * ever see a title no `classifyRole` matcher placed, and a graduate programme
 * that names the field is the case they exist for. A family not in
 * `FAMILY_WORK` (client, operations) names nothing here: the policy lists them
 * for the titles `classifyRole` places in them.
 */
export const FAMILY_WORK: Readonly<Partial<Record<RoleFamilyId, RegExp>>> = {
  software:
    /\b(software|technolog(?:y|ies|ical)|tech|digital\s+(?:technology|transformation|product|engineer\w*|developer|analyst)|cyber|cloud|computer|computing|coding|programming|developer|devops|automation|platform\s+(?:owner|engineer\w*|analyst|specialist|manager)|infrastructure\s+(?:engineer\w*|analyst|specialist|platform|owner|manager)|engineering\s+(?:graduate|intern|trainee|cadet))\b/i,
  data: /\b(data|analytics|analysts?|insights?|statistic\w*|quantitative|machine\s+learning|ai|artificial\s+intelligence)\b/i,
  finance:
    /\b(financ\w*|banking|invest\w*|wealth|markets?|trading|treasury|credit|lending|loans?|deposits?|mortgages?|funds?|economic\w*|commerce|payments?)\b/i,
  insurance: /\b(insur\w*|actuar\w*|underwrit\w*|claims|risk|pricing|reserving|superannuation|pension\w*)\b/i,
};

/**
 * Phrases whose broad word `FAMILY_WORK` would otherwise read as the family's
 * work, taken out of the title before that family's pattern sees it. Measured
 * on the Pi on 21 October 2026, two family-less titles scored 80 reached the
 * autopilot's candidates this way: "Data Centre Technician - Trainee Program"
 * (hardware, read as data by the bare word) and "Retail Claims Administrator"
 * (a shop's returns desk, read as insurance by "claims"). The data matcher in
 * role-families.ts already excludes data entry and data centre; this reads them
 * the same way. Only the phrase goes, so "Data Centre Data Analyst" and an
 * insurer's "Claims Administrator" still name the work.
 */
const NOT_FAMILY_WORK: Readonly<Partial<Record<RoleFamilyId, RegExp>>> = {
  data: /\bdata[\s-]+(?:entry|cent(?:re|er)s?)\b/gi,
  insurance: /\b(?:retail|warranty)\s+claims\b/gi,
};

/**
 * Software work is also named by the acronym. Case-sensitive on purpose:
 * titles write IT and ICT in capitals, and a case-insensitive `it` would match
 * ordinary English.
 */
const IT_ACRONYM = /\b(?:IT|ICT)\b/;

/**
 * Whether a title names work of a family the policy chose. Nothing chosen, or
 * only families `FAMILY_WORK` does not read, names nothing.
 */
export function namesChosenWork(title: string, onlyFamilies: readonly string[]): boolean {
  for (const [id, pattern] of Object.entries(FAMILY_WORK)) {
    if (pattern === undefined || !onlyFamilies.includes(id)) continue;
    const notWork = NOT_FAMILY_WORK[id as RoleFamilyId];
    if (pattern.test(notWork === undefined ? title : title.replace(notWork, " "))) return true;
  }
  return onlyFamilies.includes("software") && IT_ACRONYM.test(title);
}

/**
 * Whether a role is in a field the policy sends. No `onlyFamilies` sends every
 * field. A title in a family is judged by the family alone, so a warehouse role
 * found by the software track is still operations; a title in no family needs
 * to name work of a chosen family and to have been found by a chosen search
 * track, unless the title names floor work, which is out whatever it was found
 * by.
 */
export function inChosenFields(family: string | null, track: string | null, levels: LevelPreference, title = ""): boolean {
  const families = levels.onlyFamilies ?? [];
  if (families.length === 0) return true;
  if (family !== null) return families.includes(family);
  if (FLOOR_WORK.test(title) && !TECHNICAL_TITLE.test(title)) return false;
  if (!namesChosenWork(title, families)) return false;
  return track !== null && (levels.onlyTracks ?? []).includes(track);
}

/**
 * A role in a discipline whose degree the person does not hold.
 *
 * Danny, 1 October 2026, after soil technician, HAZMAT consultant and graduate
 * environmental scientist applications went out on the strength of the word
 * "graduate": stop, "unless in the JD it mentions something related to
 * technical skills or problem solving but nothing that explicitly needs a
 * degree that I don't have". So a role is skipped when its title names another
 * discipline and is not also a technical role, unless the ad asks for technical
 * skills or problem solving AND does not require that discipline's degree.
 */
const OTHER_DISCIPLINE =
  /\b(civil|environmental|geotechnical|geotech|soil|geolog\w*|hydrogeolog\w*|chemist\w*|chemical|laborator\w*|lab (?:technician|assistant)|hazmat|hazardous|asbestos|mechanical|electrical|structural|mining|surveyor|architect\w*|nurs\w*|pharmac\w*|physio\w*|dental|veterinar\w*|midwi\w*|radiograph\w*|occupational therap\w*|psycholog\w*|teacher|childcare|early childhood|aged care|disability support|social work\w*|paralegal|lawyer|solicitor|biolog\w*|microbiolog\w*|ecolog\w*|agronom\w*)\b/i;
const TECHNICAL_TITLE = /\b(software|data|developer|programmer|it|ict|systems|digital|analytics|cyber|cloud|web|computer|automation|technology)\b/i;
const ASKS_TECHNICAL = /\b(technical skills|problem[- ]solving|programming|coding|python|software|data analysis|analytical skills|excel)\b/i;
const NEEDS_THEIR_DEGREE =
  /\b(degree|qualification|bachelor|diploma|tertiary)\b[^.]{0,80}\b(civil|environmental|geotechnical|geology|chemistry|chemical|mechanical|electrical|structural|mining|nursing|pharmacy|biology|ecology|engineering|environmental science|earth science)\b|\b(registered nurse|chartered engineer|eligible for registration|ahpra)\b/i;

/**
 * Accounting and insolvency. Added 18 October 2026, after two accountant roles
 * got through: each ad asked for Excel and analytical skills, which is the
 * exception below, and `NEEDS_THEIR_DEGREE` has no accounting term to cancel
 * it. So this is decided on the title before either exception is consulted,
 * and "Systems Accountant" (a `TECHNICAL_TITLE` word) is still accounting.
 */
const ACCOUNTING_TITLE = /\b(accountants?|accounting|insolvenc\w*)\b/i;

/**
 * Office work in another discipline's setting. Added 4 November 2026, when Danny
 * chose to let the autopilot send MediPaws' "Operations Administrator
 * (Veterinary)" ($70-75k): the job runs the hospital's office, and its title
 * named "veterinary" only for where it is. A title naming administration,
 * reception or office work is that work, wherever it sits; the accounting rule
 * above is still asked first.
 */
const OFFICE_TITLE = /\b(administrat\w*|admin|receptionist|front\s+desk|office\s+(manager|coordinator|assistant))\b/i;

export function otherDiscipline(title: string, body: string): boolean {
  if (ACCOUNTING_TITLE.test(title)) return true;
  if (!OTHER_DISCIPLINE.test(title) || TECHNICAL_TITLE.test(title) || OFFICE_TITLE.test(title)) return false;
  return !(ASKS_TECHNICAL.test(body) && !NEEDS_THEIR_DEGREE.test(body));
}

/**
 * Candidate order: the policy's field order, then early-career first when the
 * policy prefers it, then ads a recruitment agency placed (under the same
 * preference), then the day the ad was first seen, newest first (see
 * `firstSeenDay`), then score, then the exact time. Ordering only; nothing
 * here drops a candidate.
 *
 * Agencies come after early-career roles because of what the replies showed by
 * 8 October 2026: every application that got past a first screen was
 * early-career or an agency's ad, and the two recruiters who phoned were
 * reached through ads. A recruiter's screen is a client brief, and an agency
 * that passes once has other roles to offer. Freshness then orders within
 * those groups (16 October 2026).
 */
export function candidateOrder(levels: LevelPreference): (a: Candidate, b: Candidate) => number {
  const families = levels.onlyFamilies ?? [];
  const prefer = levels.preferEarlyCareer;
  return (a, b) =>
    fieldRank(a.family ?? null, families) - fieldRank(b.family ?? null, families) ||
    (prefer ? Number(b.earlyCareer === true) - Number(a.earlyCareer === true) : 0) ||
    (prefer ? Number(b.recruiter === true) - Number(a.recruiter === true) : 0) ||
    firstSeenDay(b.ad.scraped_at).localeCompare(firstSeenDay(a.ad.scraped_at)) ||
    b.score - a.score ||
    (b.ad.scraped_at ?? "").localeCompare(a.ad.scraped_at ?? "");
}

/**
 * A ceiling on how long one role may take, whatever it is doing.
 *
 * Playwright's own timeouts cover a navigation and a selector wait, but nothing
 * covers the whole of reading a six-screen wizard, and an unattended run has
 * nobody to notice that it has been on the same form for an hour. Without this
 * the only backstop is systemd's TimeoutStartSec, which kills the run having
 * done nothing and reports it as a failure of the whole night.
 *
 * Generous, because a slow form is not a broken one: SEEK's wizard takes the
 * better part of a minute to read on a good run.
 */
/**
 * How many minutes a single form read may take before the run gives up on it.
 *
 * Overridable so the decision below can be exercised without waiting six
 * minutes per case. The scrapers already take SCRAPE_DELAY_MS and
 * LIVENESS_DELAY_MS the same way. Nothing in a real run sets it.
 */
const ROLE_TIMEOUT_MS = Number(process.env.AUTOPILOT_ROLE_TIMEOUT_MS ?? String(6 * 60_000));

/** What a timed-out form read leads to. See decideAfterTimeout. */
export interface TimeoutDecision {
  /** The quarantine key to add, or null when the employer has no usable name. */
  quarantine: string | null;
  action: "renew" | "stop";
  /** Set only when stopping. The text that lands in `report.fatal`. */
  reason?: string;
}

/**
 * Decide what a timed-out form read means for the rest of the run.
 *
 * Lifted out of the loop for one reason: **this path has never run.** It was
 * written for #32 against a failure nobody can reproduce on demand, the
 * rehearsal that would exercise it needs a signed-in SEEK session, and the
 * session on this machine expired on 13 August 2026. A branch that decides
 * whether tonight's remaining applications happen should not also be the branch
 * nothing has ever executed.
 *
 * It is a pure function of the run's state, so the test does not need a browser,
 * a profile or a board. What it cannot prove is the part that needs one: that a
 * replacement context actually reads the next form. That is box 4 of #32 and it
 * stays open.
 */
export function decideAfterTimeout(state: {
  company: string;
  canRenew: boolean;
  renewals: number;
  maxRenewals: number;
  submitted: number;
  slug: string;
}): TimeoutDecision {
  // Keyed on the employer's name, so an ad with no name cannot participate:
  // adding "" would make one timeout on a nameless employer skip every other
  // nameless employer for the rest of the run, reported as
  // `skipped_quarantined`, which reads exactly like the feature working.
  const key = state.company.trim().toLowerCase();
  const quarantine = key === "" ? null : key;

  if (!state.canRenew || state.renewals >= state.maxRenewals) {
    return {
      quarantine,
      action: "stop",
      reason:
        `stopped after a form read timed out on ${state.company}. ` +
        (!state.canRenew
          ? "The browser context cannot be trusted afterwards and no replacement is available, "
          : `The context was already replaced ${state.renewals} time(s) this run, `) +
        "so the remaining roles were not attempted. " +
        `${state.submitted} sent before this.`,
    };
  }
  return { quarantine, action: "renew" };
}

/** Reject rather than wait forever. Returns null on timeout, never throws. */
async function withDeadline<T>(work: Promise<T>, label: string): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.log(`[autopilot] ${label} exceeded ${ROLE_TIMEOUT_MS / 60_000} minutes; moving on`);
      resolve(null);
    }, ROLE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Local calendar day, which is what a daily cap means to a person. */
function localDay(now: Date): string {
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

/**
 * How many years of paid commercial work the profile records.
 *
 * Read from the answer bank's own words rather than from a number in a config,
 * so a change in USER.md moves it. "Under one year" and "less than 1 year" both
 * mean zero whole years for the purpose of comparing against an ad's gate, and
 * anything unparseable is zero — the direction that refuses more roles rather
 * than fewer.
 */
export function recordedCommercialYears(bankJson: string): number {
  try {
    const bank = JSON.parse(bankJson) as {
      answers?: Array<{ key?: string; value?: string; state?: string }>;
    };
    const entry = (bank.answers ?? []).find(
      (a) => a.key === "years_experience_professional" && a.state === "answered",
    );
    const value = entry?.value ?? "";
    if (/under|less than|below/i.test(value)) return 0;
    const match = value.match(/(\d{1,2})/);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

/** How long the app has to answer its health check. It answers at once, or something is wrong. */
const APP_PROBE_MS = 15_000;

/**
 * What a failed request failed on. Node's fetch says only "fetch failed" and
 * keeps the reason on `cause`, so the run reports of 30 October 2026 recorded
 * that sentence sixteen times, and not that the name would not resolve.
 */
function whyUnreachable(err: unknown): string {
  if (!(err instanceof Error)) return "?";
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

/**
 * Whether the app that records authorisations is answering, as a sentence when
 * it is not.
 *
 * Asked once, before anything is read. On 30 October 2026 a deploy was cut off
 * during `docker compose up -d seeker`, which left the container created and
 * never started, and `restart: unless-stopped` does not start one that has never
 * run. For two and a third days all 16 runs signed in, read forms and spent
 * their pauses, then stopped at the first authorisation. No application can be
 * sent without the app, so a run finding it gone has nothing to do.
 */
export async function appProblem(base: string = API_BASE): Promise<string | null> {
  try {
    const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(APP_PROBE_MS) });
    if (response.ok) return null;
    return `the app at ${base} answered ${String(response.status)} to its health check, so no application can be authorised.`;
  } catch (err: unknown) {
    return (
      `the app is not answering at ${base} (${whyUnreachable(err)}), so no application can be authorised. ` +
      "The dashboard and the evening report run in it, so they are down too. On the Pi, " +
      "`docker ps -a --filter name=seeker` shows its state; one left Created by a deploy that was cut off starts with `docker compose up -d seeker`."
    );
  }
}

/**
 * Record the policy authorising this plan, through the server.
 *
 * Deliberately an HTTP call to the one process that owns
 * `apply-authorisations.json`, not a write. CLAUDE.md makes that file the
 * dashboard's, `store.ts` caches operator-owned files and would write a stale
 * cache back over anything written underneath it, and `sync-pi.mjs` holds it
 * back from a push. A second writer here would lose the operator's own decisions
 * silently, which is the failure mode that takes weeks to notice.
 *
 * Resolutions are always empty: a policy only ever authorises a plan that needed
 * none, and the server refuses one that supplies or defers.
 */
async function authoriseThroughServer(
  slug: string,
  jobId: string,
  policyHash: string,
  planHash: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const url = `${API_BASE}/api/jobs/${encodeURIComponent(jobId)}/apply/authorise?profile=${encodeURIComponent(slug)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(SERVICE_TOKEN === ""
          ? USER_TOKEN === ""
            ? {}
            : { authorization: `Bearer ${USER_TOKEN}` }
          : { "x-seeker-service-token": SERVICE_TOKEN }),
      },
      body: JSON.stringify({
        resolutions: [],
        authorised_by: "policy",
        policy_hash: policyHash,
        // The hash of the plan this run built and checked. The server refuses
        // unless it matches the plan on disk, so a plan that moved between the
        // write above and this call is not authorised as something else.
        plan_hash: planHash,
        note: `autopilot, policy ${policyHash}`,
      }),
    });
  } catch (err: unknown) {
    return {
      ok: false,
      reason:
        `could not reach the authorisation endpoint at ${API_BASE} ` +
        `(${whyUnreachable(err)}). Nothing was sent.`,
    };
  }
  if (response.ok) return { ok: true };
  const body = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    // Worth naming, because the symptom of a missing service token is a run
    // that reads every form, refuses every authorisation and reports nothing
    // obviously wrong — which reads exactly like a night with no eligible roles.
    return {
      ok: false,
      reason:
        `the server would not accept this container as a caller (${response.status}). ` +
        (SERVICE_TOKEN === ""
          ? "SEEKER_SERVICE_TOKEN is not set on the pipeline service. "
          : "SEEKER_SERVICE_TOKEN is set here but did not match the app's. ") +
        `Both services read it from the same .env. Nothing was sent. ${body.slice(0, 200)}`,
    };
  }
  return { ok: false, reason: `the server refused (${response.status}): ${body.slice(0, 300)}` };
}

export interface AutopilotOptions {
  slug: string;
  profile: Profile;
  syncRoot: string;
  /** A signed-in SEEK context. Required, because reading a SEEK form needs one. */
  seekContext: BrowserContext;
  /**
   * Open a replacement context after one has been abandoned mid-read.
   *
   * Optional, and its absence keeps the old behaviour exactly: a timeout ends
   * the run. That is deliberate -- the safety argument was never "a timeout is
   * survivable", it was "the context cannot be trusted afterwards", and that is
   * still true. `withDeadline` stops waiting and cannot stop the work, so the
   * abandoned page is still open and still attached. What changes is that the
   * whole context is thrown away and replaced rather than reused, which is the
   * one thing that makes continuing safe.
   *
   * Returning null means renewal failed and the run ends as it does today.
   */
  renewContext?: () => Promise<{ context: BrowserContext; close: () => Promise<void> } | null>;
  /** The answer bank as JSON, already derived once by the caller. */
  bankJson: string;
  /**
   * Plan and check everything, authorise nothing, send nothing.
   *
   * The honest rehearsal: it makes exactly the same decisions and does exactly
   * the same board reads, so a dry run that says "would have sent these three"
   * is evidence about the live run and not a different code path.
   */
  dryRun: boolean;
  /** Override the policy's cap downward for one run. Never upward. */
  limit?: number;
  /**
   * Send only documents written from the role's current research
   * (`research/fresh.ts`), and record `skipped_needs_documents` for the rest.
   *
   * Required, and decided once by whoever starts the run
   * (`sendsOnlyFreshDocuments`): `apply.ts` loads `.env` first, so a host whose
   * key lives only in that file refuses old-style documents exactly as one whose
   * key is in the environment does, and a worker takes the server's answer.
   * Nothing here reads the environment for it: a default that did made the
   * gate, and every older test of this loop, depend on whichever shell ran it.
   * Only ever stops a send.
   */
  requireFreshDocuments: boolean;
  /**
   * Asked once before anything is read: a sentence when the app that records
   * authorisations cannot be reached, null when it can (`appProblem`). Absent
   * asks nothing, for a caller with no app. Only ever stops a run.
   */
  appCheck?: () => Promise<string | null>;
}

export async function runAutopilot(options: AutopilotOptions): Promise<AutopilotReport> {
  const { slug, profile, syncRoot, dryRun } = options;
  // Mutable, because a timed-out read replaces it rather than reusing it.
  let seekContext = options.seekContext;
  // Contexts this function opened and must close. The caller still owns the one
  // it passed in; closing that here would turn the call site's own
  // `finally { await opened.close() }` into a double close.
  const ownedContexts: Array<() => Promise<void>> = [];
  const quarantined = new Set<string>();
  // A browser that dies repeatedly is a broken host, not a slow employer. Two
  // replacements is enough to get past a bad pair of ads and few enough that a
  // run cannot spend its night relaunching Chromium.
  const MAX_RENEWALS = 2;
  let renewals = 0;
  const now = new Date();
  const loaded: LoadedPolicy = await loadPolicy(slug);
  const policy = loaded.policy;

  const report: AutopilotReport = {
    slug,
    started_at: now.toISOString(),
    finished_at: now.toISOString(),
    inert: true,
    policy_hash: loaded.hash,
    dry_run: dryRun,
    already_today: 0,
    cap: 0,
    submitted: 0,
    would_send: 0,
    considered: 0,
    dropped_before_considering: {
      below_score: 0,
      other_level: 0,
      reserved: 0,
      wrong_scorer: 0,
      closed: 0,
      unreadable: 0,
    },
    outcomes: [],
    notes: [],
  };

  // A dry run is allowed to proceed against a disabled policy, and that is not a
  // loophole — it is the only way to see what turning the policy on would do
  // before turning it on. `dryRun` reaches no authorisation endpoint and no
  // submit control, so the strongest thing it can produce is a list.
  if (!policy.enabled && !dryRun) {
    // Three ways to be off, and they need three different things from whoever
    // reads this. The consent one is the one worth spelling out: the file says
    // to apply, so a message reading "disabled" would send somebody to look at
    // a setting that is already correct.
    report.fatal = policy.consentBlocked
      ? `the autopilot policy for "${slug}" says enabled, but nobody has agreed to ` +
        `automatic applying for this profile` +
        (policy.consent?.withdrawn_at !== undefined
          ? ` -- consent was withdrawn on ${policy.consent.withdrawn_at.slice(0, 10)}.`
          : ` -- there is no consent record at all.`) +
        ` Nothing was considered. Agree on the Settings page to turn it on.`
      : loaded.usedDefaults
        ? `no autopilot policy for "${slug}" in ${loaded.path}. Nothing runs until one exists and says enabled: true.`
        : `the autopilot policy for "${slug}" is disabled. Nothing was considered. ` +
          `Re-run with --dry-run to see what enabling it would do.`;
    return report;
  }
  if (!policy.boards.includes("seek")) {
    report.fatal = `the policy does not list "seek" as an authorised board. Nothing was considered.`;
    return report;
  }

  // Checked after the policy and before anything is gathered, so a paused
  // installation does no work at all rather than doing the reading and stopping
  // at the end. A dry run honours it too: rehearsing what a paused system would
  // send is a question nobody asked.
  // `pauseState`, not `pause` — `pause` is the sleep helper imported from
  // policy.ts, and shadowing it here made the dry-run delay call the state
  // object. The compiler caught it; at runtime it would have been an unpaced run.
  const pauseState = await readPause(syncRoot);
  if (pauseState.paused) {
    report.inert = false;
    report.fatal =
      `paused${pauseState.since ? ` since ${pauseState.since.slice(0, 16).replace("T", " ")}` : ""}` +
      `${pauseState.reason ? `: ${pauseState.reason}` : "."} Nothing was considered.`;
    report.fatal_is_benign = true;
    report.paused = true;
    return report;
  }

  // Before anything is considered, bring the shared record here.
  //
  // On the server's own host this does nothing: the local ledger IS the shared
  // one. On a laptop it is the difference between a duplicate check that can see
  // what has already been sent and one that cannot -- and one that cannot will
  // find every employer new and write to them a second time, where they can see
  // it. So a failure to pull STOPS the run: an empty ledger and an unreachable
  // one look identical to the check, and only one of them is safe to act on.
  if (ledgerSyncConfigured()) {
    try {
      const { pulled } = await bringSharedLedgerHere(slug, syncRoot);
      report.notes.push(`shared record: ${String(pulled)} application(s) already on file`);
    } catch (err: unknown) {
      report.inert = false;
      report.fatal =
        `could not read the shared record of what has already been sent ` +
        `(${err instanceof Error ? err.message : "?"}). Nothing was considered, because ` +
        `applying without it risks writing to an employer twice.`;
      return report;
    }
  }

  // The local record, which on the server's own host IS the shared one -- so
  // the pull guard above never runs there, and this is the only thing standing
  // between an unreadable ledger and a night of second applications.
  let ledger;
  try {
    ledger = await readLedger(syncRoot);
  } catch (err: unknown) {
    report.inert = false;
    report.fatal = `${err instanceof Error ? err.message : String(err)} Nothing was considered.`;
    return report;
  }
  // What SEEK confirmed by email, which sees applications the ledger cannot:
  // see mailbox-duplicates.ts. Unreadable stops the run, like the ledger.
  let mailboxApplications: MailboxApplication[];
  try {
    mailboxApplications = await loadMailboxApplications(syncRoot);
  } catch (err: unknown) {
    report.inert = false;
    report.fatal =
      `email-signals.json exists and could not be read (${err instanceof Error ? err.message : String(err)}), ` +
      "so applications SEEK confirmed outside the ledger cannot be checked. Nothing was considered.";
    return report;
  }
  const today = localDay(now);
  report.already_today = countOnDay(ledger, today);

  const cap = dailyCapOf(policy, options.limit);
  report.cap = cap;

  let remaining = cap - report.already_today;
  if (remaining <= 0) {
    report.inert = false;
    report.fatal = `today's cap of ${cap} is already used (${report.already_today} sent). Nothing more today.`;
    report.fatal_is_benign = true;
    return report;
  }

  // Before any page is loaded. A dry run authorises nothing, so it does not ask.
  if (!dryRun && options.appCheck !== undefined) {
    const problem = await options.appCheck();
    if (problem !== null) {
      report.inert = false;
      report.fatal = `${problem} Nothing was read and nothing was sent.`;
      return report;
    }
  }

  // Read once. An unreadable file stops the run rather than reading as
  // "nothing reviewed", which under requireReview would only skip, but the
  // same file read as empty by a later change would not.
  const reviews: DocumentReviews = policy.requireReview ? await readReviews(syncRoot) : {};

  // What the local gates read (local-gates.ts), built by the loader the writer
  // uses too. The ledger here is the one read before the run; the send loop
  // swaps in the working ledger per role.
  // Anything the loader cannot read stops the run here, said, rather than
  // escaping as an exception: a list of applications made for the person that
  // cannot be listed could otherwise read as nothing held. A pack or a mark
  // that will not read does not stop it: it holds its own role and is named
  // (apply/held.ts).
  let gateContext: LocalGateContext;
  try {
    gateContext = await loadLocalGateContext({
      profile,
      syncRoot,
      policy,
      now,
      ledger,
      mailbox: mailboxApplications,
      bankJson: options.bankJson,
    });
  } catch (err: unknown) {
    report.inert = false;
    report.fatal = `${err instanceof Error ? err.message : String(err)}. Nothing was considered.`;
    return report;
  }
  if (gateContext.bankDigest === null) console.log("[autopilot] the matching rules could not be read, so no honesty refusal is remembered this run");

  // A pack or a mark that will not read holds its role and its employer, and
  // is said once, in the log and in the report, wherever this run first reads
  // it.
  const unreadableNamed = new Set<string>();
  const nameUnreadable = (list: readonly HeldApplication[]): void => {
    for (const h of list) {
      if ((h.state !== "unreadable" && h.state !== "unreadable-pending") || unreadableNamed.has(`${h.id}|${h.state}`)) continue;
      unreadableNamed.add(`${h.id}|${h.state}`);
      const note =
        (h.state === "unreadable"
          ? `the application pack for ${h.id} could not be read; `
          : `the record of an application being made for ${h.id} could not be read; `) +
        (h.company === "" ? "that role stays" : `that role and ${h.company} stay`) +
        " held until it reads again or is removed";
      report.notes.push(note);
      console.log(`[autopilot] ${note}`);
    }
  };
  nameUnreadable(gateContext.held);

  // Old-style documents are not sent from a host that prepares just in time:
  // only documents written from the role's current research (research/fresh.ts).
  // Said every run, because a gate that is off reads exactly like one that
  // passed everything.
  const freshOnly = options.requireFreshDocuments;
  console.log(
    freshOnly
      ? "[autopilot] sending only documents written from each role's current research; the prepare step writes the rest"
      : "[autopilot] not judging freshness here: this host has no provider key to prepare documents with, or it is a worker whose server judged them when it handed the roles over",
  );
  // The letter rule is the loop's own: a role at or above the letter threshold
  // is not sent without one.
  const documentsFresh = async (c: Candidate): Promise<boolean> =>
    (await freshDocuments(syncRoot, c.id, c.score >= CONFIG.coverLetterThreshold)).fresh;

  // The local checks the send loop makes before any form read, asked early so
  // the closed-ad sweep does not load pages for roles the loop will pass over.
  // Only the sweep uses it; the loop still makes every check itself.
  const loopWillSkip = async (c: Candidate): Promise<boolean> => {
    if (localSkip(c, gateContext, SWEEP_GATES) !== null) return true;
    if (freshOnly && !(await documentsFresh(c))) return true;
    return policy.requireReview && !reviewMatches(reviews, c.id, await documentDigest(syncRoot, c.id));
  };

  const gathered = await gatherCandidates(options, policy.minScore, policy.requireScoredBy, {
    maxAdAgeDays: policy.maxAdAgeDays,
    applyability: gateContext.applyability,
    now,
    loopWillSkip,
  }, levelsOf(policy));
  const candidates = gathered.candidates;
  report.considered = candidates.length;
  report.dropped_before_considering = gathered.dropped;
  report.inert = false;

  let workingLedger: Ledger = ledger;

  /**
   * Forms read so far. Counted separately from applications sent, because a form
   * that turned out to be unanswerable still cost a full walk through somebody's
   * apply wizard and did not consume a daily slot. See ProfilePolicy.
   */
  let formReads = 0;

  /** Said out loud as it happens. A four-hour run that prints only at the end is
   * indistinguishable from a hung one, and the first thing anybody does with a
   * silent unattended process is kill it. */
  const say = (outcome: CandidateOutcome): void => {
    report.outcomes.push(outcome);
    const mark =
      outcome.outcome === "submitted" ? "+" : outcome.outcome === "would_send" ? "~" : "-";
    console.log(
      `[autopilot] ${mark} ${String(outcome.score).padStart(3)} ${outcome.company} — ` +
        `${outcome.title}\n            ${outcome.outcome}: ${outcome.reason}`,
    );
  };

  // A SEEK sign-in lasts about an hour, and a run that outlives it reads empty
  // forms for the rest of its list: on 29 September 2026 the nightly run sent
  // nothing after its first hour and recorded 23 driver stops. AUTOPILOT_MAX_MINUTES
  // ends the run cleanly at a budget so the next cycle signs in fresh; unset
  // means no budget, which is what every run did before.
  const maxMinutes = Number(process.env.AUTOPILOT_MAX_MINUTES ?? "0");
  const runStarted = Date.now();
  let emptyFormStops = 0;

  // The rules the landing doors apply, read once for the whole run. See
  // documentFaults: a document written before a rule existed is still on disk,
  // and this is the last place it can be stopped.
  const qualityContext = await loadQualityContext(profile);

  // The hold on a role made for the person, what he recorded for it, and the
  // employer rule with what is held counted, read from disk again at the two
  // moments the reads at the top of the loop are out of date: immediately
  // before the form is read, after the pause between forms (four to
  // twenty-five minutes live); and after the read (90-300 seconds), before
  // anything is authorised. A pack he started or a status he set while this
  // run was waiting or reading stops the role, and so does a pack or a mark
  // for another role at its employer (final review C1, 22 October 2026: the
  // employer half was asked once, before the pause, and an agency could have
  // two applications inside minutes). Null when nothing does; throws when the
  // list or the status file cannot be read. The server asks the same at the
  // authorise endpoint.
  const movedRoleMemo = new Map<string, string | null>();
  const heldSince = async (c: Candidate): Promise<LocalSkip | null> => {
    const held = await heldForPerson(syncRoot);
    nameUnreadable(held);
    const statuses = await recordedStatuses(syncRoot);
    const movedRoles = await movedRoleKeys(syncRoot, statuses, movedRoleMemo);
    return localSkip(c, { ...gateContext, ledger: workingLedger, held, statuses, movedRoles }, ["status", "held_for_person", "same_employer"]);
  };

  for (const candidate of candidates) {
    if (remaining <= 0) break;
    if (maxMinutes > 0 && Date.now() - runStarted > maxMinutes * 60_000) {
      report.fatal =
        `stopped at the ${maxMinutes}-minute run budget so the next cycle signs in to SEEK fresh. ` +
        `${report.submitted} sent.`;
      report.fatal_is_benign = true;
      break;
    }
    if (emptyFormStops >= 2) {
      report.fatal =
        "two forms in a row read as empty while SEEK showed questions, which is what an expired " +
        `session looks like. Stopped so the next cycle can sign in again. ${report.submitted} sent.`;
      report.fatal_is_benign = true;
      break;
    }
    if (formReads >= policy.maxFormReadsPerRun) {
      report.fatal =
        `stopped after reading ${formReads} application forms without filling the day's cap. ` +
        `${report.submitted} sent. This is the run budget, not an error — raise ` +
        "maxFormReadsPerRun if the skipped reasons above look like they would clear.";
      report.fatal_is_benign = true;
      break;
    }

    const base = {
      job_id: candidate.id,
      company: candidate.company,
      title: candidate.title,
      score: candidate.score,
      board: candidate.board,
    };

    // The roles held for the person, read again for this role: a pack started
    // after this run gathered its candidates holds its role, and its
    // employer, as surely as one that was there at the start. A list that
    // cannot be read, or a mark that will not, stops the run, as at the start.
    let heldNow: readonly HeldApplication[];
    try {
      heldNow = await heldForPerson(syncRoot);
      nameUnreadable(heldNow);
    } catch (err: unknown) {
      report.fatal = `${err instanceof Error ? err.message : String(err)}. Stopped, so nothing made for you could be sent. ${report.submitted} sent.`;
      break;
    }

    // The ad and the record, asked in the loop's order (local-gates.ts). The
    // ledger is the working one: it holds what this run has already sent, so a
    // repost of a role sent a minute ago is a duplicate and a second role at
    // that agency is held behind it. The held list is the one just read.
    const gates: LocalGateContext = { ...gateContext, ledger: workingLedger, held: heldNow };
    const pastedOrBlocked = localSkip(candidate, gates, GATES_BEFORE_QUARANTINE);
    if (pastedOrBlocked !== null) {
      say({ ...base, ...pastedOrBlocked });
      continue;
    }

    // Keyed on the employer's name, so an ad with no name cannot participate:
    // adding "" would make one timeout on a nameless employer skip every other
    // nameless employer for the rest of the run, reported as
    // `skipped_quarantined`, which reads exactly like the feature working.
    //
    // The weaker half is stated rather than fixed: one employer advertising
    // under three name strings quarantines under one and is re-read under the
    // others. That is the same keying problem `queue.json` has with cross-run
    // reposts, it costs one extra form read rather than a wrong application, and
    // fixing it properly means an employer identity this repository does not
    // have.
    const quarantineKey = candidate.company.trim().toLowerCase();
    if (quarantineKey !== "" && quarantined.has(quarantineKey)) {
      say({
        ...base,
        outcome: "skipped_quarantined",
        reason:
          `an earlier role from ${candidate.company} timed out mid-read, so the rest of ` +
          "theirs are not attempted this run",
      });
      continue;
    }

    // Link-out, stale ad, the ledger and mailbox duplicates, the employer
    // cooldown, the years gate and an ad's own instructions: before the form
    // read, and before the browser is involved at all.
    const local = localSkip(candidate, gates, GATES_BEFORE_DOCUMENTS);
    if (local !== null) {
      say({ ...base, ...local });
      continue;
    }

    // Documents written before the role was researched, or from notes that
    // have changed since, are not sent from a host that prepares: the next
    // `score:ai --prepare` writes them from the role's research. Before the
    // letter, because a letter written without research is one of them, and
    // reporting it as a missing letter would send the role to the wrong fix.
    if (freshOnly) {
      const fresh = await freshDocuments(syncRoot, candidate.id, candidate.score >= CONFIG.coverLetterThreshold);
      if (!fresh.fresh) {
        say({
          ...base,
          outcome: "skipped_needs_documents",
          reason: `written before research, or for notes that have since changed; the next prepare writes fresh ones (${fresh.why})`,
        });
        continue;
      }
    }

    // The cover letter is loaded here rather than beside the resume at the point
    // of sending, and that placement is the whole of this check.
    //
    // `loadCoverLetter` returns undefined for a role with no letter, and the
    // driver reads undefined as "no letter for this role" and tells SEEK not to
    // include one. Below `coverLetterThreshold` that is correct and is what the
    // threshold is for. Above it, it is a decision made by omission — the same
    // failure shape letter-text.ts was extracted to fix on the supervised path,
    // one layer further back: there the letter existed and was not passed, here
    // it was never written.
    //
    // It matters more unattended than it looks. The autopilot's own `minScore`
    // is 70 and the letter threshold is 60, so every candidate that reaches this
    // line has earned a letter, and a Pi with no letters would otherwise send a
    // full day's applications each of which explicitly declined to include one.
    // Nothing in the run record would have said so.
    //
    // Checked before the form read, with the other local checks, so waiting for
    // a letter costs no walk through anybody's apply wizard and consumes no
    // slice of `maxFormReadsPerRun`.
    //
    // Deliberately here and not in the shared `--drive` path. Supervised, a
    // person is watching the run and can see the letter is missing; the whole
    // argument for a hard stop is that unattended there is nobody to notice.
    // Adding it there too would stop the operator doing something they can see
    // themselves doing, which is the line CLAUDE.md draws when it lets the
    // dashboard defer a field that a policy may not.
    const coverLetter = await loadCoverLetter(syncRoot, candidate.id);
    if (coverLetter === undefined && candidate.score >= CONFIG.coverLetterThreshold) {
      say({
        ...base,
        outcome: "skipped_no_letter",
        reason:
          `scored ${candidate.score} (>= ${CONFIG.coverLetterThreshold}) and has earned a ` +
          "tailored cover letter, but none has been written yet. Sending now would tell the " +
          "employer not to include one. Write it with the seek-intelligence skill on a machine " +
          "with a model and push it across; this role is waiting, not refused.",
      });
      continue;
    }

    // The documents about to go to an employer, held to the rules every door now
    // applies. On 29 September 2026, 186 of the 315 queued resumes and 46 of the
    // 56 queued letters failed one of them: "I am completing" a degree finished
    // nine months earlier, Harbourline Tax left off entirely, "(present)" on a job that
    // had ended, PowerPoint listed as a skill nothing records. Each was written
    // before its rule existed, so no door ever saw it. Skipped rather than sent,
    // with the reason, and `ai-score --rewrite-failing` writes a fresh one.
    const faults = await documentFaults(profile, syncRoot, candidate.id, candidate.resumeFile, `${candidate.title} ${candidate.company}`, qualityContext, true);
    if (faults.length > 0) {
      say({
        ...base,
        outcome: "skipped_quality",
        reason: `its documents would say something false or damaging: ${faults.join("; ")}`,
      });
      continue;
    }

    // Only documents a person has read go out, when the policy asks for that.
    // Checked after the document rules, so a review is never asked of a
    // document the doors would refuse, and before any form is read.
    if (policy.requireReview && !reviewMatches(reviews, candidate.id, await documentDigest(syncRoot, candidate.id))) {
      say({
        ...base,
        outcome: "skipped_unreviewed",
        reason:
          reviews[candidate.id] === undefined
            ? "the policy sends only reviewed documents, and nobody has reviewed these yet"
            : "these documents changed after they were reviewed, so the review no longer covers them",
      });
      continue;
    }

    // A form refused under the same answers and rules would be refused again,
    // and reading it costs a pause and one of the run's form reads. Asked after
    // the documents and the review, as it always was: a role waiting for a
    // letter, a rewrite or a review is found by those outcomes, and reporting it
    // as refused would hide it from all three for the week the memory lasts.
    const refusedBefore = localSkip(candidate, gates, GATES_AFTER_DOCUMENTS);
    if (refusedBefore !== null) {
      say({ ...base, ...refusedBefore });
      continue;
    }

    // Everything above was a local file read and cost nothing. From here a real
    // website is being walked, so this counts against the run's budget whatever
    // the outcome — including, especially, the outcomes that are not an
    // application.
    formReads += 1;
    if (formReads > 1) {
      // A dry run walks the same real wizards, so it is paced — but at seconds
      // rather than minutes. Pacing a rehearsal at the live interval would make
      // a fifteen-form dry run take four hours, and a check nobody can afford to
      // run is a check nobody runs.
      const waited = dryRun
        ? await pause({ min: 4000, max: 12_000 })
        : (await pauseSeconds(policy.delay.betweenApplicationsSeconds)) * 1000;
      console.log(`[autopilot] waited ${Math.round(waited / 1000)}s`);
    }

    // A "why do you want this role" answer, where one was written through
    // land/form-answers.ts and may be typed now: the agreement on file covers
    // it, and it still passes that door against the role's notes and the line
    // he recorded. buildPlan uses it only on a SEEK Quick Apply read. An
    // answer on file that cannot be used is said out loud, because the form
    // then refuses at that question and the log should say why.
    // A read that fails here leaves the question with him rather than ending
    // the run: no answer is the state every form was in before this existed.
    const motivation = await motivationForPlan(profile, policy.consent, candidate.id).catch(
      (err: unknown): { written?: WrittenMotivation; why?: string } => ({
        why: `it could not be read (${err instanceof Error ? err.message : String(err)})`,
      }),
    );
    if (motivation.why !== undefined) {
      console.log(`[autopilot] ${candidate.id}: the why-this-role answer on file is not used: ${motivation.why}`);
    }

    // Immediately before the form is read. Not counted as a read: none was made.
    let heldBeforeRead: LocalSkip | null;
    try {
      heldBeforeRead = await heldSince(candidate);
    } catch (err: unknown) {
      report.fatal = `${err instanceof Error ? err.message : String(err)}. Stopped, so nothing made for you could be sent. ${report.submitted} sent.`;
      break;
    }
    if (heldBeforeRead !== null) {
      formReads -= 1;
      say({ ...base, ...heldBeforeRead });
      continue;
    }

    let plan: ApplyPlan | null = null;
    try {
      const built = await withDeadline(
        buildPlan({
          slug,
          jobId: candidate.id,
          url: candidate.url,
          sotPath: profile.sotPath,
          answersFile: profile.applyAnswersFile,
          seekContext,
          advertisedSalary: candidate.ad.salary_range,
          adLocation: candidate.ad.location,
          writtenMotivation: motivation.written,
        }),
        `reading the form for ${candidate.company}`,
      );
      if (built === null) {
        say({
          ...base,
          outcome: "error",
          reason: `the form did not finish loading within ${ROLE_TIMEOUT_MS / 60_000} minutes`,
        });
        // A timeout quarantines the employer and REPLACES the context. It does
        // not continue on the old one, and it does not simply skip the role.
        //
        // `withDeadline` stops WAITING; it cannot stop the work. The abandoned
        // page is still open, still loading, and still attached to the shared
        // browser context — and the run that first hit this went on to report
        // `browserContext.newPage: Target crashed` on the very next role, with a
        // message blaming an expired session. Reading every later role through a
        // browser in an unknown state is exactly the "incomplete read that
        // presents as a clean pass" this design has to avoid.
        //
        // That argument is about the context, not about the run, and for months
        // it was answered by ending the run. The cost of that is the whole
        // reason #32 exists: one slow employer costs every role behind it in the
        // queue, and the run reports success-shaped output with a zero in it.
        //
        // So the context is thrown away and a new one opened. The old one is
        // closed on a promise nobody waits for, because closing a browser whose
        // page is wedged can itself hang, and this run will not touch it again
        // either way.
        const renewer = options.renewContext;
        const decision = decideAfterTimeout({
          company: candidate.company,
          canRenew: renewer !== undefined,
          renewals,
          maxRenewals: MAX_RENEWALS,
          submitted: report.submitted,
          slug,
        });
        if (decision.quarantine !== null) quarantined.add(decision.quarantine);
        if (decision.action === "stop" || renewer === undefined) {
          report.fatal = decision.reason;
          break;
        }
        const stale = seekContext;
        const replacement = await renewer().catch(() => null);
        if (replacement === null) {
          report.fatal =
            `stopped after a form read timed out on ${candidate.company}, and a replacement ` +
            `browser context could not be opened. ${report.submitted} sent before this.`;
          break;
        }
        // Verified, not assumed. `openSignedInContext` returns a context whenever
        // the storage-state file exists; it checks nothing. And a form read that
        // hangs is a plausible symptom of a session going bad, so renewal is
        // precisely when a signed-out context is most likely.
        //
        // Nothing unsafe would be submitted either way — `readSeekForm` lands on
        // the login page and reports it per role. What it would cost is the rest
        // of the run: fifteen form reads spent learning one fact fifteen times,
        // which is the exact waste `account_blocked` exists to prevent.
        ownedContexts.push(replacement.close);
        if (!(await verifySignedIn(replacement.context))) {
          report.fatal =
            `stopped after a form read timed out on ${candidate.company}. A replacement ` +
            "browser context opened but is not signed in to SEEK, so every remaining role " +
            `would have been read as a login page. ${report.submitted} sent before this. ` +
            `Fix: npm run apply -- --profile ${slug} --seek-login`;
          break;
        }
        renewals += 1;
        seekContext = replacement.context;
        void stale.close().catch(() => undefined);
        console.log(
          `[autopilot] ${candidate.company} timed out mid-read. Quarantined for this run, ` +
            `browser context replaced (${renewals}/${MAX_RENEWALS}), continuing with the queue.`,
        );
        continue;
      }
      plan = built.plan ?? null;
      if (!plan) {
        say({
          ...base,
          outcome: "skipped_no_form",
          reason: built.note ?? "no readable application form",
        });
        // Remembered when it is a fact about the ad, so the next run does not
        // spend a pause and a form read learning it again; see noFormKind. A
        // closure is also recorded where the work list and the board read it.
        if (built.no_form !== undefined && !dryRun) {
          await rememberNoForm(profile.applyPlansDir, [candidate.id]).catch((err: unknown) =>
            console.error(`[autopilot] could not remember the missing form: ${String(err)}`),
          );
          if (built.no_form === "closed") {
            await recordVerdicts(syncRoot, [{ id: candidate.id, live: false, reason: built.note ?? "no longer advertised", url: candidate.url }]).catch(
              (err: unknown) => console.error(`[autopilot] could not record the closed ad: ${String(err)}`),
            );
          }
        }
        continue;
      }
    } catch (err: unknown) {
      say({
        ...base,
        outcome: "error",
        reason: `building the plan failed: ${err instanceof Error ? err.message : "?"}`,
      });
      continue;
    }

    const refusals = checkPlanHonesty(plan, candidate.ad.body, {
      recordedCommercialYears: gateContext.commercialYears,
      maxYearsGateBeyondRecord: policy.maxYearsGateBeyondRecord,
      skipRoleYearsUnderOne: policy.skipRoleYearsUnderOne && candidate.earlyCareer !== true,
    });
    if (refusals.length > 0) {
      // The question is named, not just the reason. "no rule covers this
      // question" on its own is unactionable — the whole value of this report is
      // that a repeated refusal tells you which match rule to write, and that
      // needs the employer's own wording.
      say({
        ...base,
        outcome: "skipped_honesty",
        reason:
          `${refusals.length} question(s) refused. First: ` +
          (refusals[0].question ? `"${refusals[0].question}" — ` : "") +
          refusals[0].detail,
        refusals,
        ...(gateContext.bankDigest === null ? {} : { bank_digest: gateContext.bankDigest }),
        refused_at: new Date().toISOString(),
      });
      continue;
    }

    // After the form was read and before anything is authorised or sent.
    let heldAfterRead: LocalSkip | null;
    try {
      heldAfterRead = await heldSince(candidate);
    } catch (err: unknown) {
      report.fatal = `${err instanceof Error ? err.message : String(err)}. Stopped, so nothing made for you could be sent. ${report.submitted} sent.`;
      break;
    }
    if (heldAfterRead !== null) {
      say({ ...base, ...heldAfterRead });
      continue;
    }

    if (dryRun) {
      say({
        ...base,
        outcome: "would_send",
        reason: "the plan resolved completely and every check passed; nothing was sent",
      });
      report.would_send += 1;
      remaining -= 1;
      // In memory only, never written: a rehearsal decides the later roles as
      // the live run would, which holds a second role at this employer and a
      // repost of this role behind the one it would have sent.
      workingLedger = {
        ...workingLedger,
        entries: [
          ...workingLedger.entries,
          makeEntry({
            company: candidate.company,
            title: candidate.title,
            board: candidate.board,
            job_id: candidate.id,
            board_job_id: candidate.boardJobId,
            resume: candidate.resumeFile,
            authorised_by: "policy",
            submitted_at: new Date().toISOString(),
          }),
        ],
      };
      continue;
    }

    // The plan on disk must be the plan the server hashes. buildPlan returned it
    // but the caller writes it, so write it here before authorising: an
    // authorisation computed over a stale file is approval for content nobody
    // produced.
    await writePlan(profile.applyPlansDir, candidate.id, plan);

    const authorised = await authoriseThroughServer(
      slug,
      candidate.id,
      loaded.hash,
      hashPlan(plan.fields, plan.form_url),
    );
    if (!authorised.ok) {
      say({
        ...base,
        outcome: "refused_authorisation",
        reason: authorised.reason,
      });
      // A server that is unreachable will be unreachable for the next candidate
      // too, and quietly trying nine more is how a run produces a hundred lines
      // of the same failure. Stop and say so.
      if (authorised.reason.includes("could not reach")) {
        report.fatal = authorised.reason;
        break;
      }
      continue;
    }

    const seekJobId = candidate.boardJobId;
    if (seekJobId === undefined) {
      say({
        ...base,
        outcome: "error",
        reason: "authorised but the SEEK job id could not be resolved from the form URL",
      });
      continue;
    }

    const resumePdf = join(profile.resumesDir, candidate.resumeFile);
    const result = await driveSeekApplication({
      context: seekContext,
      plan,
      resolutions: [],
      seekJobId,
      syncRoot,
      resumePdf,
      submit: true,
      delay: policy.delay,
      // Loaded once, above, with the local checks. Re-reading here would let the
      // letter that was checked and the letter that is sent be different files.
      coverLetter,
      // Only documents this pipeline generated AND already sent may be deleted
      // to make room under SEEK's ten-document cap. The current role's own
      // document is excluded even though it cannot be in the ledger yet, because
      // a re-run after a partial failure could put it there.
      deletableDocuments: workingLedger.entries
        .map((e) => e.resume ?? "")
        .filter((name) => name !== "" && name !== candidate.resumeFile),
    });
    // The record is filed under the evaluation's id, which for a Jora-primary
    // role is not the listing that was applied through. Say which one was.
    if (candidate.urlFrom !== undefined) result.url_supplied_by = candidate.urlFrom;
    await writeRunRecord(syncRoot, result);

    if (result.submitted) {
      const submittedAt = new Date().toISOString();
      const entry = makeEntry({
        company: candidate.company,
        title: candidate.title,
        board: candidate.board,
        job_id: candidate.id,
        board_job_id: candidate.boardJobId,
        resume: candidate.resumeFile,
        authorised_by: "policy",
        submitted_at: submittedAt,
      });
      // Written immediately, one at a time, rather than batched at the end. If
      // this process dies on the next candidate the ledger must already know
      // about this one, or the next run applies to it again.
      workingLedger = await appendToLedger(syncRoot, [entry]);
      // Straight on to the shared record, for the same reason the local write is
      // not batched: this application has already gone out, and the next machine
      // to run must not be able to send a second one.
      //
      // A failure here does NOT stop the run -- refusing to continue would not
      // unsend it -- but it is said loudly, because a local entry that never
      // reached the server is the one case where another host could apply again.
      if (ledgerSyncConfigured() && !(await pushEntry(slug, entry))) {
        report.notes.push(
          `WARNING: ${entry.company} — ${entry.title} was sent, but could not be recorded on the ` +
            `server. Another machine may not know about it. Run again when the connection is back.`,
        );
      }
      // "Sent" and "probably sent" must not read the same in the morning.
      //
      // The driver now distinguishes a submission SEEK acknowledged from a click
      // it did not refuse and did not confirm. Both are written to the ledger --
      // the conservative direction, because applying twice is visible to the
      // employer and cannot be undone -- but only one of them is something this
      // run actually observed, and the report says which.
      const confirmed = result.submission_confirmed !== false;
      if (!confirmed) {
        report.notes.push(
          `UNCONFIRMED: ${entry.company} — ${entry.title} was submitted and SEEK did not ` +
            `acknowledge it. It is recorded as sent so nothing applies twice. Check this one on ` +
            `SEEK yourself. ${result.confirmation ?? ""}`.trim(),
        );
      }
      say({
        ...base,
        outcome: "submitted",
        reason:
          (confirmed ? "sent" : "sent, UNCONFIRMED by SEEK") +
          ` — document ${result.document ?? "?"}; ${result.cover_letter ?? "letter not recorded"}` +
          (confirmed ? "" : `; ${result.confirmation ?? "no confirmation was shown"}`),
        submitted_at: submittedAt,
      });
      report.submitted += 1;
      remaining -= 1;
      emptyFormStops = 0;
    } else {
      say({
        ...base,
        outcome: "driver_stopped",
        reason: result.stopped_at + (result.errors.length > 0 ? ` — ${result.errors[0]}` : ""),
      });
      // The two signatures of a form read through an expired session. Counted
      // consecutively, so one odd form does not end a healthy run.
      const stoppedText = `${result.stopped_at} ${result.errors.join(" ")}`;
      if (/no document chooser was found|the plan has no answerable field, but the wizard is showing/.test(stoppedText)) {
        emptyFormStops += 1;
      } else {
        emptyFormStops = 0;
      }

      // A refusal that is true of the account rather than of this role ends the
      // run. There is exactly one: SEEK's document cap is full and nothing on
      // the list can be safely deleted, which the next role would discover in
      // the same way at the cost of another walk through the apply wizard —
      // fifteen of them, and the run would end having learned one fact fifteen
      // times and sent nothing.
      //
      // Deliberately narrow. Anything true of one role only stays a per-role
      // refusal, because a run that stops on the first awkward employer is the
      // failure #32 is about, and this must not become the general case of it.
      if (result.account_blocked !== undefined) {
        report.fatal =
          `${result.account_blocked} ${report.submitted} sent before this. ` +
          "Nothing further was attempted, because every remaining role would have failed " +
          "the same way for the same reason.";
        break;
      }
    }

    // No pause here. The wait happens at the top of the next iteration, before
    // the next form is read, so a skipped role is spaced from its neighbours
    // exactly as a sent one is. Pausing in both places would double every gap
    // and make the run take twice as long for no extra cover.
  }

  // Only the ones this function opened. The caller closes the context it passed
  // in, and closing it here as well would be a double close in its `finally`.
  for (const close of ownedContexts) await close().catch(() => undefined);

  // The one skip a person resolves by reading. Named with its count and the
  // command, because on 7 October 2026 a run reached 216 of these, sent 2, and
  // the log read like a quiet day at the cap.
  const unreviewed = report.outcomes.filter((o) => o.outcome === "skipped_unreviewed").length;
  if (unreviewed > 0) {
    report.notes.push(
      `${String(unreviewed)} role(s) cleared every other check and wait for a person to read their documents. ` +
        `npm run review-docs -- --profile ${profile.slug} --queue 10 lists the next ten in this run's order.`,
    );
  }

  report.finished_at = new Date().toISOString();
  return report;
}

interface QualityContext {
  doc: DocumentContext;
  sot: string;
}

async function loadQualityContext(profile: Profile): Promise<QualityContext> {
  const sot = await readFile(profile.sotPath, "utf8");
  return { sot, doc: documentContext(sot, (await loadProfileIndex(profile.sotPath)).blocks) };
}

/**
 * What is wrong with the documents a role would be sent with, by the send
 * loop's own rules (`documentFaults`), read from the role's evaluation: its
 * resume file, title and employer, as `readCandidates` reads them. Empty means
 * nothing the doors check for.
 *
 * Judged as the send loop will judge them once the resume is rendered, and
 * without rendering anything: a PDF that is missing or older than its text is
 * laid out in memory and its pages counted, because the render step or the
 * send loop itself makes it before anything is sent.
 *
 * Exported so the prepare step runs the autopilot's document rules rather than
 * a copy of them, on what it has just written and on what it is about to count
 * as waiting: a role prepared to documents these rules refuse is a role
 * prepared every cycle and never sent.
 */
export async function documentFaultsFor(profile: Profile, syncRoot: string, id: string): Promise<string[]> {
  const job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
  let ad: Partial<RawAd> = {};
  try {
    ad = JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
  } catch {
    ad = {};
  }
  const resumeFile = typeof job.resume_path === "string" && job.resume_path.trim() !== "" ? job.resume_path.trim() : `${id}.pdf`;
  const quoted = `${job.job_title || ad.job_title || ""} ${job.company || ad.company || ""}`;
  return documentFaults(profile, syncRoot, id, resumeFile, quoted, await loadQualityContext(profile), false);
}

/** Pages in a PDF, counted the way the send loop counts them. */
function pdfPages(latin1: string): number {
  return latin1.match(/\/Type\s*\/Page[^s]/g)?.length ?? 0;
}

/**
 * The pages of the PDF a resume will be sent as, without writing one: the PDF
 * on disk when it is at least as new as its text, else the one the render
 * would make from the text, laid out in memory. Zero when neither can be had.
 */
async function laidOutPages(textPath: string, pdfPath: string, resume: string): Promise<number> {
  const current = await Promise.all([stat(textPath), stat(pdfPath)])
    .then(([text, pdf]) => pdf.mtimeMs >= text.mtimeMs)
    .catch(() => false);
  if (current) return pdfPages(await readFile(pdfPath, "latin1"));
  const template = process.env.RESUME_TEMPLATE ?? DEFAULT_TEMPLATE;
  if (!(template in TEMPLATES)) return 0;
  return pdfPages(buildResumePdf(resume.replace(/\r\n/g, "\n").split("\n"), { template }).toString("latin1"));
}

/**
 * What is wrong with the documents this role would be sent with. Empty means
 * nothing the doors check for.
 *
 * Only generated text is judged. A letter the operator edited in the dashboard
 * is theirs (CLAUDE.md, guardrail 3), so its generated paragraphs are not
 * checked once an edit exists; a role with no tailored resume text carries an
 * operator-attached variant and is not judged here either.
 */
async function documentFaults(
  profile: Profile,
  syncRoot: string,
  id: string,
  resumeFile: string,
  /** The role's title and company, whose own spelling a document may repeat. */
  quoted: string,
  ctx: QualityContext,
  /**
   * True in the send loop, which renders a stale PDF in place before it judges
   * it. False for a check that must change nothing (`documentFaultsFor`): the
   * PDF the render would make is laid out in memory instead, and its age is not
   * a fault, since the render fixes it without a word changing.
   */
  render: boolean,
): Promise<string[]> {
  const faults: string[] = [];
  const textPath = join(profile.resumesDir, `${id}.txt`);
  let resume: string | null = null;
  try {
    resume = await readFile(textPath, "utf8");
  } catch {
    resume = null;
  }
  if (resume !== null) {
    // A resume written from research notes is judged as the door judged it:
    // its summary held to the blocks its evaluation records it used. A summary
    // the record no longer supports (USER.md changed since) is not sent.
    let fresh: { cited: string[] } | undefined;
    try {
      const job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
      fresh =
        job.research_digest === undefined
          ? undefined
          : { cited: Array.isArray(job.source_of_truth_blocks) ? job.source_of_truth_blocks : [] };
    } catch {
      fresh = undefined;
    }
    const found = [
      ...resumeQualityProblems(resume, ctx.doc.blocks),
      ...resumeDocumentProblems(resume, ctx.doc, quoted, fresh === undefined ? {} : { fresh }),
    ];
    const headline = headlineProblem(resume, ctx.sot);
    if (headline !== null) found.push(headline);
    faults.push(...found.map((f) => `resume ${f}`));
    if (!render) {
      // The page count of the PDF the send loop will upload: the one on disk
      // when it is current, else the one the render will make from this text.
      // Only for a text that passes, as the send loop renders only those.
      if (found.length === 0) {
        const pages = await laidOutPages(textPath, join(profile.resumesDir, resumeFile), resume);
        if (pages > 2) faults.push(`resume runs to ${pages} pages; two at most`);
      }
    } else {
      try {
        // The PDF is what is uploaded. One older than its text carries whatever
        // the text said before it was last rewritten.
        const pdfPath = join(profile.resumesDir, resumeFile);
        let [text, pdf] = await Promise.all([stat(textPath), stat(pdfPath)]);
        // A text that passes every check and only lacks a fresh PDF is rendered
        // here, under the name it already has. Rendering is step 4a and changes
        // no word; skipping instead cost 73 of one round's roles on 1 October
        // 2026, because a section refresh had touched every unsent body and a
        // render ahead of the run cannot know which roles the run will reach.
        if (pdf.mtimeMs < text.mtimeMs && found.length === 0) {
          const template = process.env.RESUME_TEMPLATE ?? DEFAULT_TEMPLATE;
          if (template in TEMPLATES) {
            await writeFile(pdfPath, buildResumePdf(resume.replace(/\r\n/g, "\n").split("\n"), { template }));
            console.log(`[autopilot] rendered ${resumeFile} again: its text was newer`);
            [text, pdf] = await Promise.all([stat(textPath), stat(pdfPath)]);
          }
        }
        if (pdf.mtimeMs < text.mtimeMs) faults.push("resume PDF is older than its text; render it again");
        // The printed length, counted rather than estimated. One page from 30
        // September 2026; two since 12 October, when Danny set the standard at
        // one or two pages after his own October applications, every one of which
        // ran to two (land/document-quality.ts MAX_WRAPPED_LINES says the same).
        const pages = pdfPages(await readFile(join(profile.resumesDir, resumeFile), "latin1"));
        if (pages > 2) faults.push(`resume runs to ${pages} pages; two at most`);
      } catch {
        // No PDF is the driver's refusal to make, with its own message.
      }
    }
  }

  // Edited, by the same reading freshness uses (research/fresh.ts): his only
  // when he replaced the paragraphs.
  if (!(await editedLetters(syncRoot)).has(id)) {
    try {
      const letter = JSON.parse(await readFile(join(syncRoot, "cover-letters", `${id}.json`), "utf8")) as {
        paragraphs?: string[];
        greeting?: string;
        sign_off?: string;
        job_title?: string;
        company?: string;
        source_of_truth_blocks?: string[];
      };
      const paragraphs = letter.paragraphs ?? [];
      // The resume's leave-off check is inside resumeDocumentProblems; a letter's
      // is separate so the letter checks stay as they are (16 October 2026).
      const leftOff = leftOffProblem(paragraphs.join("\n\n"), ctx.doc);
      // The generated greeting and sign-off are read as the door reads them. A
      // greeting or sign-off he typed is his text, which CLAUDE.md makes a
      // warning and never a refusal, so only an unfilled slot stops it: that
      // is visibly broken rather than a claim (final review B, round 3,
      // departure 9 struck).
      const edit = (await readEdits(join(syncRoot, "cover-letter-edits.json")))[id];
      const typedSlots = placeholderSlots([edit?.greeting ?? "", edit?.sign_off ?? ""].join("\n"));
      faults.push(
        ...letterDocumentProblems(paragraphs, ctx.doc, quoted, {
          atSend: true,
          title: letter.job_title,
          employer: letter.company,
          cited: Array.isArray(letter.source_of_truth_blocks) ? letter.source_of_truth_blocks : [],
          framing: { greeting: letter.greeting, signOff: letter.sign_off },
        }).map((f) => `letter ${f}`),
        ...(typedSlots.length === 0
          ? []
          : [`letter carries a placeholder in the greeting or sign-off you typed: ${typedSlots.slice(0, 3).join(", ")}`]),
        ...findBlockingTells(paragraphs.join("\n\n")).map((t) => `letter ${describeTell(t)}`),
        ...(leftOff === null ? [] : [`letter ${leftOff}`]),
      );
    } catch {
      // No letter: the letter check above has already decided whether that matters.
    }
  }
  return faults;
}

async function writePlan(dir: string, id: string, plan: ApplyPlan): Promise<void> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${id}.json`),
    JSON.stringify({ ...plan, plan_hash: hashPlan(plan.fields, plan.form_url) }, null, 2),
    "utf8",
  );
}

/**
 * Roles worth considering, best first.
 *
 * Sorted by score and then by how recently the ad was seen. Both matter and the
 * order between them is a real choice: a 95 seen three weeks ago is usually a
 * filled role, and an 80 posted yesterday is a live one. Score leads because the
 * age filter above already removes the worst of the stale ones.
 */
/**
 * Read the ad page and report whether a Quick Apply control is on it.
 *
 * Returns the control's label, or null when there is none. Run inside the page,
 * so it sees what a signed-in candidate sees.
 */
const APPLY_CONTROL_JS = `(() => {
  const els = Array.from(document.querySelectorAll("a,button"));
  for (const el of els) {
    const label = (el.innerText || "").trim();
    if (/^(quick apply|apply)\\b/i.test(label)) return label.slice(0, 40);
  }
  return null;
})()`;

/**
 * Drop ads that have already closed, before anything opens a browser.
 *
 * ## Why this is here and not only in the nightly liveness step
 *
 * An ad that closed is not a near miss, it is a role with no apply wizard behind
 * it. The reader waits for a form that will never render, times out after six
 * minutes, and the run stops — `runOne` cannot trust the browser context after a
 * timeout, so every remaining role goes unattempted. Because candidates are
 * sorted by score, **one dead ad at the top of the ranking produces zero
 * applications for the whole run**, indefinitely, and the log reads as a form
 * that would not load rather than as an ad that is gone. Observed on 17 August
 * 2026: six of fourteen candidates had closed, and the highest-scoring of them
 * aborted the run before anything was sent.
 *
 * ## Why the test is the apply control and not closure wording
 *
 * Three checks were tried against real ads on 17 August 2026 and only the third
 * works:
 *
 * - **`fetch` or `curl` for the closure phrase.** Cloudflare answers 403 to both
 *   from the Pi whatever headers they carry, and a 403 is indistinguishable from
 *   a live ad, so this passed everything and changed nothing.
 * - **The closure phrase in the rendered page.** SEEK keeps a listing viewable
 *   after applications close. Pivot Wealth, Hachiko and Star X all rendered a
 *   complete, normal-looking ad with no closure wording anywhere on it, and all
 *   three had no way to apply.
 * - **The apply control itself**, which is what this does. An ad you cannot
 *   apply to has no button, whatever the rest of the page says.
 *
 * It also catches a second failure that closure checks never could. Compass
 * Education offered **"Apply"** rather than **"Quick apply"**: an external
 * application that leaves SEEK for the employer's own site. The driver reads
 * SEEK's own wizard, so it waited six minutes for a form that was never going to
 * render, and because a timed-out context cannot be trusted the whole run
 * stopped with nothing sent. Sorted by score, one such ad at the top of the
 * ranking produces zero applications every night, and the log reads as a slow
 * form rather than as the wrong kind of ad.
 *
 * One page load per candidate on the one context, cheap next to a wizard walk,
 * and it only ever removes an application.
 *
 * **A page that cannot be read leaves the candidate in.** The absence of a
 * control is only believed when the page was actually read; a timeout or a
 * navigation error is this machine failing to look, and treating that as
 * "cannot apply" would silently stop applying whenever the network wobbled, the
 * same shape of error as reading `Ghosted` out of silence.
 */
/**
 * What one candidate's apply control means: whether this run drops it, and
 * whether that is a fact about the ad being closed.
 *
 * Those were one decision until 1 October 2026, and they are not the same. An
 * ad whose Apply hands off to the employer's own site is open -- it is the kind
 * of role the hand-over list exists for -- and a Jora page never carries SEEK's
 * control at all, whether or not the role is open. Both were recorded into
 * liveness.json as `live: false`, so the hand-over list read SEEK link-outs as
 * closed and left out exactly the roles it is for, and the repost step read the
 * same ad on SEEK and on Jora as a closed ad and its repost.
 *
 * Only a SEEK page with no apply control at all is a closure. Everything else
 * that is not Quick Apply is dropped from this run and recorded nowhere;
 * `applyability.ts` owns "how would you apply".
 */
export function controlVerdict(url: string, label: string | null): { drop: boolean; closed: boolean; why: string } {
  let seek = false;
  try {
    seek = /(^|\.)seek\.com(\.au)?$/i.test(new URL(url).hostname);
  } catch {
    seek = false;
  }
  if (label === null) {
    return seek
      ? { drop: true, closed: true, why: "no apply control on the ad" }
      : { drop: true, closed: false, why: "not a SEEK page, so there is no Quick Apply to use" };
  }
  if (!/^quick apply/i.test(label)) {
    return { drop: true, closed: false, why: `applications go through the employer's own site ("${label}")` };
  }
  return { drop: false, closed: false, why: "" };
}

async function dropClosedAds(
  candidates: Candidate[],
  context: BrowserContext,
  syncRoot: string,
  /** Where to remember a hand-off to the employer's site; null in a dry run. */
  noFormDir: string | null,
): Promise<Candidate[]> {
  if (candidates.length === 0) return candidates;

  const verdicts: Array<{ candidate: Candidate; drop: boolean; closed: boolean; why: string }> = [];
  const page = await context.newPage();
  try {
    for (const candidate of candidates) {
      try {
        await page.goto(candidate.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        // The control is rendered by the SPA rather than served with the
        // document, so a settle is needed before concluding it is absent.
        await page.waitForTimeout(4000);
        const label = await page.evaluate(APPLY_CONTROL_JS);
        verdicts.push({ candidate, ...controlVerdict(candidate.url, typeof label === "string" ? label : null) });
      } catch {
        verdicts.push({ candidate, drop: false, closed: false, why: "" });
      }
    }
  } finally {
    await page.close().catch(() => undefined);
  }

  const dropped = verdicts.filter((v) => v.drop);
  if (dropped.length > 0) {
    console.log(`[autopilot] ${dropped.length} role(s) dropped: cannot Quick Apply.`);
    for (const { candidate, why } of dropped) {
      console.log(`[autopilot]   ${candidate.company} — ${candidate.title}: ${why}`);
    }
  }
  // Only real closures are recorded, so the work list stops scoring and writing
  // for them. A hand-off is open and is left for the hand-over list.
  const closed = verdicts.filter((v) => v.closed);
  if (closed.length > 0) {
    await recordVerdicts(
      syncRoot,
      closed.map(({ candidate, why }) => ({ id: candidate.id, live: false, reason: why, url: candidate.url })),
    ).catch((err: unknown) => console.error(`[autopilot] could not record closed ads: ${String(err)}`));
  }
  // A labelled Apply that is not Quick Apply is a fact about the ad, and is
  // remembered so the next run does not load the page again (16 October
  // 2026). A page with no control at all is not: a slow render looks the same,
  // so it is swept again next run as before.
  const handedOff = verdicts.filter((v) => v.drop && !v.closed).map((v) => v.candidate.id);
  if (noFormDir !== null && handedOff.length > 0) {
    await rememberNoForm(noFormDir, handedOff).catch((err: unknown) =>
      console.error(`[autopilot] could not remember the hand-offs: ${String(err)}`),
    );
  }
  return verdicts.filter((v) => !v.drop).map((v) => v.candidate);
}

/** What `gatherCandidates` found, and what it threw away getting there. */
export interface GatherResult {
  candidates: Candidate[];
  dropped: {
    below_score: number;
    other_level: number;
    other_field: number;
    /** Hourly or casual, and outside the families the policy sends. */
    pay_basis: number;
    reserved: number;
    not_open: number;
    wrong_scorer: number;
    closed: number;
    unreadable: number;
    /** No SEEK form when last read, within the no-form memory's window. */
    no_form: number;
  };
}

/**
 * Does this evaluation's instrument satisfy the policy?
 *
 * Matched on the instrument FAMILY, not the exact string. `scored_by` records
 * what actually answered — `skill`, `api-key:gpt-4o`, `local-router:big-pickle`,
 * `deterministic-lexical` — because CLAUDE.md is right that a number's meaning
 * depends on what produced it and that the exact producer must be recoverable
 * afterwards. A policy, though, is a statement about the KIND of judgement it
 * trusts, and writing `requireScoredBy: ["api-key:gpt-4o-2026-05"]` would mean a
 * provider version bump silently stops every application overnight — which is
 * the failure this repository is written against, not a safety property.
 *
 * So `api-key` in the policy matches `api-key:anything`, and an exact string
 * still matches exactly. `deterministic-lexical` does not match `deterministic`
 * unless the policy says `deterministic`, which no default does.
 *
 * An evaluation with no `scored_by` matches nothing, as before: the instrument
 * is unknown, and unknown is not evidence.
 */
function scorerAccepted(scoredBy: string, requireScoredBy: string[]): boolean {
  if (scoredBy === "") return false;
  const family = scoredBy.split(":")[0] ?? scoredBy;
  return requireScoredBy.some((want) => want === scoredBy || want === family);
}

/**
 * The other listings of each role, from the duplicate groups dedupe wrote into
 * queue.json, keyed by every member of a group: the primary first, then the
 * copies, the member itself left out.
 *
 * Keyed by every member, not only by the primary, since 4 October 2026. The
 * work list no longer scores a fresh primary whose role already holds a score
 * under another listing, so the evaluation can sit on a copy -- a role scored
 * under Jora whose SEEK listing later became the primary -- and a lookup by
 * primary alone would drop that role as unreadable.
 *
 * A queue that dedupe has not annotated, or no queue at all, yields an empty
 * map, which means every role is judged on its own ad exactly as before. This
 * is the only place the autopilot reads the queue, and it reads it for one
 * purpose: to find another listing of a role it already holds an evaluation
 * for. It never uses the queue to decide what to score.
 */
export async function loadDuplicateCopies(queueFile: string): Promise<Map<string, string[]>> {
  const others = new Map<string, string[]>();
  let queue: Queue;
  try {
    queue = JSON.parse(await readFile(queueFile, "utf8")) as Queue;
  } catch {
    return others;
  }
  for (const group of queue.duplicates ?? []) {
    if (typeof group.primary !== "string" || !Array.isArray(group.copies)) continue;
    const members = [group.primary, ...group.copies.filter((c): c is string => typeof c === "string")];
    for (const member of members) {
      others.set(
        member,
        members.filter((m) => m !== member),
      );
    }
  }
  return others;
}

/** Where an application for one candidate is sent, and which ad said so. */
interface SeekSource {
  url: string;
  boardJobId: string;
  /** The copy's raw id, when the URL is not the evaluated ad's own. */
  urlFrom?: string;
}

/**
 * The SEEK page to apply through for an evaluated ad, or null when there is none.
 *
 * The evaluated ad's own URL wins when it is a SEEK job page. When it is not --
 * the role was scraped from Jora first, so dedupe made the Jora listing the
 * group's primary and the work list scored that one -- the group's copies are
 * tried in order and the first whose raw URL is a SEEK job page supplies the
 * address. The evaluation, resume and letter are the primary's and stay so;
 * a Jora "apply on company site" link for such a role redirects to SEEK's own
 * apply wizard, so the same form is reached either way, but only a SEEK URL
 * gives the driver the numeric job id it needs.
 *
 * Before this, such a role was scored and then dropped here as `unreadable`
 * every night, and the workaround was landing the identical evaluation a
 * second time under the SEEK id, which put one role on the board twice.
 *
 * A copy that cannot be read is skipped rather than fatal: the primary's own ad
 * was read, so the role is real, and the question is only whether an address
 * exists. No copy with a SEEK URL is the same outcome as before.
 *
 * A copy he pasted is never chosen (final review C6 = D1, 22 October 2026). He
 * pasted it to check and send himself; a Jora role dedupe grouped with his
 * pasted SEEK link was a candidate sending through that link, which the pasted
 * gate, reading only the candidate's own ad, never saw. The evaluated ad's own
 * pasted link is left to that gate, which stops it before anything else.
 */
async function resolveSeekSource(
  ad: RawAd,
  copyIds: readonly string[],
  rawDir: string,
): Promise<SeekSource | null> {
  const own = locateSeekJob(ad.url);
  if (own !== null) return { url: ad.url, boardJobId: own };
  for (const copyId of copyIds) {
    let copy: RawAd;
    try {
      copy = JSON.parse(await readFile(join(rawDir, `${copyId}.json`), "utf8")) as RawAd;
    } catch {
      continue;
    }
    if (copy.source === "pasted") continue;
    const fromCopy = locateSeekJob(copy.url);
    if (fromCopy !== null) return { url: copy.url, boardJobId: fromCopy, urlFrom: copyId };
  }
  return null;
}

/**
 * The first listing in a role's duplicate group that he pasted in himself, or
 * null. A copy whose raw ad cannot be read is skipped here as it is in
 * `resolveSeekSource`: the evaluated ad was read, so the role is real, and
 * what a missing copy would have said is unknowable.
 */
async function pastedListingIn(copyIds: readonly string[], rawDir: string): Promise<string | null> {
  for (const copyId of copyIds) {
    try {
      const copy = JSON.parse(await readFile(join(rawDir, `${copyId}.json`), "utf8")) as RawAd;
      if (copy.source === "pasted") return copyId;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * What the score alone says about a role.
 *
 * The floor is `max(minScore, tailorThreshold)`. A role under the tailoring
 * threshold gets no tailored resume or letter, and the writer may not tailor
 * for it later (Part B), so it can never have fresh documents: it is not a
 * candidate however low `minScore` is set. `max`, so a setting can only raise
 * the bar, never lower it below either number.
 *
 * `other_level` is the policy's separate, higher bar for a role that is not
 * early-career; it too is never under the floor. An early-career role is held
 * to the floor alone.
 */
export function scoreDecision(
  score: number,
  earlyCareer: boolean,
  minScore: number,
  minScoreOtherLevels: number | null,
  tailorThreshold: number,
): "ok" | "below_score" | "other_level" {
  const floor = Math.max(minScore, tailorThreshold);
  if (score < floor) return "below_score";
  if (!earlyCareer && score < Math.max(floor, minScoreOtherLevels ?? floor)) return "other_level";
  return "ok";
}

/**
 * Read every evaluation under `jobs/` and keep the ones that can be applied to.
 *
 * Everything here is a local file read. The browser step -- confirming each
 * candidate's page is still open -- is `gatherCandidates`' and sits on top, so
 * this half can be exercised without a signed-in SEEK context.
 */
export async function readCandidates(
  profile: Profile,
  minScore: number,
  requireScoredBy: string[],
  levels: LevelPreference = NO_LEVEL_PREFERENCE,
): Promise<GatherResult> {
  const dropped = { below_score: 0, other_level: 0, other_field: 0, pay_basis: 0, reserved: 0, not_open: 0, wrong_scorer: 0, closed: 0, unreadable: 0, no_form: 0 };
  const tailorThreshold = CONFIG.tailorThreshold;
  const { readdir } = await import("node:fs/promises");
  let files: string[];
  try {
    files = (await readdir(profile.jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return { candidates: [], dropped };
  }
  const duplicateCopies = await loadDuplicateCopies(profile.queueFile);

  const out: Candidate[] = [];
  for (const file of files) {
    const id = file.slice(0, -5);
    let evaluation: JobOpportunity;
    try {
      evaluation = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      dropped.unreadable += 1;
      continue;
    }
    // `earlyCareer` is not known yet (the raw ad is not read), so it is passed
    // as true: this call asks only the floor, and the other-level bar is asked
    // again below once the role is classified.
    if (
      typeof evaluation.fitness_score !== "number" ||
      scoreDecision(evaluation.fitness_score, true, minScore, levels.minScoreOtherLevels, tailorThreshold) === "below_score"
    ) {
      dropped.below_score += 1;
      continue;
    }
    // The profile's own choice to skip senior and lead titles, applied to roles
    // already scored as well as to new ads (the pre-filter does those).
    if (profile.search?.prefilter?.rejectSeniorTitles === true && SENIOR_TITLE.test(evaluation.job_title ?? "")) {
      dropped.below_score += 1;
      continue;
    }

    // A role reserved for a group this candidate is not part of. Checked before
    // the scorer test rather than after, because unlike that one this is not a
    // question about how well the role was measured — it is a role that cannot
    // be applied to at any score, by any instrument, on any night.
    //
    // Counted separately and printed, for the reason every other skip here is:
    // an eligible-looking role that is silently absent is indistinguishable from
    // a role that was never scraped.
    // Counted apart from the identity rules: a student-only role is a different
    // fact, and folding it in would make "reserved for a group" jump for no
    // reason anybody could see in the log.
    if (evaluation.restricted) {
      if (isStudentOnly(evaluation.restricted)) dropped.not_open += 1;
      else dropped.reserved += 1;
      continue;
    }

    // Checked after the score so the count means "cleared the bar but was not
    // measured by an instrument this policy trusts", which is the number worth
    // printing. An evaluation with no `scored_by` at all is dropped too: the
    // scorer that wrote it is unknown, and unknown is not evidence.
    if (requireScoredBy.length > 0) {
      const scoredBy = typeof evaluation.scored_by === "string" ? evaluation.scored_by : "";
      if (!scorerAccepted(scoredBy, requireScoredBy)) {
        dropped.wrong_scorer += 1;
        continue;
      }
    }

    let ad: RawAd;
    try {
      ad = JSON.parse(await readFile(join(profile.rawDir, file), "utf8")) as RawAd;
    } catch {
      // No raw ad means the body cannot be checked and the URL is unknown. A
      // role that cannot be read is not a role that can be applied to.
      dropped.unreadable += 1;
      continue;
    }
    // Checked once the ad is read, because a graduate programme is often named
    // only in the body ("Technology Analyst" under a 2027 Graduate Program).
    const role = classifyRole(evaluation.job_title || ad.job_title, evaluation.company || ad.company, ad.body);
    const earlyCareer = role.earlyCareer;
    if (scoreDecision(evaluation.fitness_score, earlyCareer, minScore, levels.minScoreOtherLevels, tailorThreshold) === "other_level") {
      dropped.other_level += 1;
      continue;
    }
    if (levels.skipOtherDisciplines && otherDiscipline(evaluation.job_title || ad.job_title, ad.body ?? "")) {
      dropped.other_level += 1;
      continue;
    }
    if (!inChosenFields(role.family?.id ?? null, evaluation.track ?? null, levels, evaluation.job_title || ad.job_title)) {
      dropped.other_field += 1;
      continue;
    }
    // A casual or hourly ad whose title is in no chosen family but names chosen
    // work. Stop-only: it holds a role the check above admitted on its track.
    if (!payBasisAllowed(role.family?.id ?? null, levels.onlyFamilies ?? [], ad)) {
      dropped.pay_basis += 1;
      continue;
    }

    const source = await resolveSeekSource(ad, duplicateCopies.get(id) ?? [], profile.rawDir);
    if (source === null) {
      dropped.unreadable += 1;
      continue;
    }
    if (source.urlFrom !== undefined) {
      console.log(
        `[autopilot] ${id} is not a SEEK listing; applying through its duplicate ` +
          `${source.urlFrom} (SEEK ${source.boardJobId}) with ${id}'s evaluation, resume and letter.`,
      );
    }

    const pastedCopy = await pastedListingIn(duplicateCopies.get(id) ?? [], profile.rawDir);
    out.push({
      id,
      company: evaluation.company || ad.company,
      title: evaluation.job_title || ad.job_title,
      score: evaluation.fitness_score,
      url: source.url,
      board: "seek",
      boardJobId: source.boardJobId,
      ...(source.urlFrom === undefined ? {} : { urlFrom: source.urlFrom }),
      ad,
      copyIds: duplicateCopies.get(id) ?? [],
      ...(pastedCopy === null ? {} : { pastedCopy }),
      resumeFile:
        typeof evaluation.resume_path === "string" && evaluation.resume_path.trim() !== ""
          ? evaluation.resume_path.trim()
          : `${id}.pdf`,
      earlyCareer,
      family: role.family?.id ?? null,
      recruiter: role.recruiter,
    });
  }

  return { dropped, candidates: out.sort(candidateOrder(levels)) };
}

async function gatherCandidates(
  options: AutopilotOptions,
  minScore: number,
  requireScoredBy: string[],
  age: {
    maxAdAgeDays: number;
    applyability: ReadonlyMap<string, ApplyabilityVerdict>;
    now: Date;
    /**
     * True for a candidate the send loop will skip on a local check (already
     * sent, unreviewed, a remembered refusal), which therefore needs no page
     * load. Such a candidate still goes to the loop, which makes the decision.
     */
    loopWillSkip?: (c: Candidate) => Promise<boolean>;
  },
  levels: LevelPreference = NO_LEVEL_PREFERENCE,
): Promise<GatherResult> {
  const read = await readCandidates(options.profile, minScore, requireScoredBy, levels);
  const dropped = read.dropped;

  // A role whose form read found no SEEK form in the last fortnight, because
  // the ad closed or applications go through the employer's own site, is not
  // swept or read again. Each such read cost a 90-300 second pause: 85 of the
  // 103 roles read that way between 12 and 16 October 2026 were read again in
  // a later run, Karbon's 26 times (16 October 2026). See noFormKind in plan.ts.
  const noForm = await recentlyNoForm(options.profile.applyPlansDir, age.now);
  const candidates = read.candidates.filter((c) => !noForm.has(c.id));
  dropped.no_form = read.candidates.length - candidates.length;
  if (dropped.no_form > 0) {
    console.log(
      `[autopilot] ${dropped.no_form} role(s) had no SEEK form (closed, or applied for on the employer's own ` +
        `site) when last read in the past ${NO_FORM_SKIP_DAYS} days; left out.`,
    );
  }

  // Too old to apply to, taken out BEFORE the page-by-page closed-ad sweep. The
  // same test the send loop applies later (adAgeDays against the applyability
  // verdict or the scrape date), so nothing is dropped here that the loop would
  // have kept. It exists because the sweep loads every candidate's ad at 5-8
  // seconds each: with the floor lowered to 40 on 28 September 2026 that was
  // over an hour spent loading ads the loop then skipped as stale, and the run
  // printed nothing the whole time.
  const fresh =
    age.maxAdAgeDays > 0
      ? candidates.filter((c) => {
          const verdict = age.applyability.get(c.id);
          const seen = verdict?.quick_apply === true ? verdict.checked_at : undefined;
          return adAgeDays(c.ad, age.now, seen) <= age.maxAdAgeDays;
        })
      : candidates;
  if (fresh.length < candidates.length) {
    console.log(
      `[autopilot] ${candidates.length - fresh.length} role(s) last confirmed more than ` +
        `${age.maxAdAgeDays} days ago, left out before the closed-ad check; ` +
        `${fresh.length} to check.`,
    );
  }

  // A candidate the applyability step confirmed as a live Quick Apply within the
  // last twelve hours skips the sweep: re-loading its page repeats a check made
  // this morning, and at a thousand candidates the sweep alone outlasted the SEEK
  // session (28-29 September 2026). Everything else is still swept. The form read
  // that follows is the authoritative test either way, and it records a closed ad.
  const TRUST_MS = 12 * 60 * 60 * 1000;
  const trusted: Candidate[] = [];
  const toSweep: Candidate[] = [];
  let linkOut = 0;
  for (const c of fresh) {
    const verdict = age.applyability.get(c.id);
    const checked = verdict === undefined ? NaN : Date.parse(verdict.checked_at);
    const recent = Number.isFinite(checked) && age.now.getTime() - checked < TRUST_MS;
    if (recent && verdict?.quick_apply === true) trusted.push(c);
    else if (recent && verdict?.quick_apply === false) linkOut += 1;
    else toSweep.push(c);
  }
  if (trusted.length > 0 || linkOut > 0) {
    console.log(
      `[autopilot] ${trusted.length} role(s) confirmed Quick Apply and ${linkOut} confirmed link-out ` +
        `in the last 12 hours skip the closed-ad check; ${toSweep.length} to check.`,
    );
  }

  // The sweep costs 5-8 seconds a page and runs before anything is sent, inside
  // a SEEK sign-in that lasts about an hour. Past SWEEP_LIMIT pages the rest go
  // to the send loop unswept instead, where the form read is the authoritative
  // test and records a closed ad as it finds one.
  //
  // A candidate the loop will skip without reading its form is not loaded
  // either. On 16 October 2026 a third of each run's candidates were already
  // sent and a quarter unreviewed, and the sweep's sixty pages went largely on
  // them while the roles that would be read went unswept.
  const SWEEP_LIMIT = 60;
  const passOver: Candidate[] = [];
  const worthSweeping: Candidate[] = [];
  for (const c of toSweep) {
    if (age.loopWillSkip !== undefined && (await age.loopWillSkip(c))) passOver.push(c);
    else worthSweeping.push(c);
  }
  if (passOver.length > 0) {
    console.log(`[autopilot] ${passOver.length} role(s) the send loop will skip on a local check are not loaded.`);
  }
  const sweepNow = worthSweeping.slice(0, SWEEP_LIMIT);
  const unswept = worthSweeping.slice(SWEEP_LIMIT);
  if (unswept.length > 0) {
    console.log(`[autopilot] ${unswept.length} role(s) beyond the ${SWEEP_LIMIT}-page sweep limit go to the form read unswept.`);
  }
  const swept = await dropClosedAds(sweepNow, options.seekContext, options.syncRoot, options.dryRun ? null : options.profile.applyPlansDir);
  const out = [...trusted, ...passOver, ...swept, ...unswept];
  dropped.closed = sweepNow.length - swept.length + linkOut;

  // Reported rather than merely counted. Dropping every candidate on the scorer
  // check is a legitimate state — it means nothing has been scored by an
  // instrument whose number means what the policy thinks it means — but it
  // looks exactly like an empty board, so the run says so explicitly.
  // Said out loud for the reason every drop here is: a role that silently
  // vanishes reads as one that was never advertised.
  //
  // The score printed is the floor `readCandidates` applied, which is the
  // tailoring threshold when that is higher than the policy's `minScore`.
  const scoreFloor = Math.max(minScore, CONFIG.tailorThreshold);
  if (dropped.other_level > 0) {
    console.log(
      `[autopilot] ${dropped.other_level} role(s) scored ${scoreFloor}+ but are not graduate, junior or ` +
        `intern roles and scored under ${String(levels.minScoreOtherLevels)}, the policy's bar for other levels.`,
    );
  }
  if (dropped.other_field > 0) {
    console.log(
      `[autopilot] ${String(dropped.other_field)} role(s) scored ${scoreFloor}+ but are outside the fields the policy sends ` +
        `(${(levels.onlyFamilies ?? []).join(", ")}). They stay on the board.`,
    );
  }
  if (dropped.pay_basis > 0) {
    console.log(
      `[autopilot] ${String(dropped.pay_basis)} role(s) scored ${scoreFloor}+ pay by the hour or are casual, and are not in the fields ` +
        `the policy sends (${(levels.onlyFamilies ?? []).join(", ")}). They stay on the board.`,
    );
  }
  if (dropped.reserved > 0) {
    console.log(
      `[autopilot] ${dropped.reserved} role(s) scored ${scoreFloor}+ and are reserved for a ` +
        `group this profile is not part of. Not applied to, at any score.`,
    );
  }

  if (dropped.not_open > 0) {
    console.log(
      `[autopilot] ${dropped.not_open} role(s) scored ${scoreFloor}+ and are for current students only; ` +
        "USER.md records a finished degree. Not applied to, at any score.",
    );
  }

  if (dropped.wrong_scorer > 0) {
    console.log(
      `[autopilot] ${dropped.wrong_scorer} role(s) scored ${scoreFloor}+ but not by ` +
        `${requireScoredBy.join(" or ")}, and were not considered.`,
    );
    if (out.length === 0) {
      console.log(
        "[autopilot] that leaves nothing to apply to. This is a scoring gap rather than an " +
          "empty board — re-score those ads with the seek-intelligence skill.",
      );
    }
  }

  return { dropped, candidates: out.sort(candidateOrder(levels)) };
}

/** The day's cap on SEEK, as the run and the writer both count it. `limit` only ever lowers it. */
function dailyCapOf(policy: ProfilePolicy, limit?: number): number {
  const boardCap = policy.perBoardDailyCap.seek ?? policy.dailyCap;
  return Math.min(policy.dailyCap, boardCap, limit ?? Number.MAX_SAFE_INTEGER);
}

/**
 * Everything the local gates read, built in one place for the run and for
 * `chooseForDocuments`.
 *
 * The writer chooses exactly the roles the run would reach only while the two
 * ask the same gates of the same inputs. An input added later -- applications
 * waiting for the person, which count against their employer -- is added here
 * and reaches both; built twice, it would reach the run alone, and the writer
 * would pay to prepare roles the run then holds back.
 *
 * The ledger and SEEK's confirmations are read by the caller and handed in.
 * What an unreadable one means is the caller's to say (the run reports it and
 * considers nothing, the writer throws), and the run checks the day's cap
 * between reading them and reading anything here.
 */
export async function loadLocalGateContext(input: {
  profile: Profile;
  syncRoot: string;
  policy: ProfilePolicy;
  now: Date;
  ledger: Ledger;
  mailbox: MailboxApplication[];
  /** The answer bank as JSON, as apply.ts builds it for the run. */
  bankJson: string;
}): Promise<LocalGateContext> {
  const { profile, syncRoot, policy, now } = input;
  // Refusals already learned under the same USER.md, answer bank and rules.
  const bankDigest = await answerBankDigest(profile.sotPath, profile.applyAnswersFile);
  const remembered =
    bankDigest === null ? new Map<string, RememberedRefusal>() : await rememberedRefusals(join(syncRoot, "apply-runs"), bankDigest, now);
  const applyability = await loadApplyability(syncRoot);
  // The roles held for the person (apply/held.ts): every application pack
  // made for him to send himself, and every one being made now -- a mark
  // counts while its run holds the model-run lock (application-pack.ts). Each
  // holds its own role and counts against its employer. A pack or a mark
  // that will not read holds its own role, undated. The send loop reads this
  // again, through the same function, for every role it reaches. Nothing he
  // records ends a hold, and neither does a closed ad (final review C3, C4).
  const held: readonly HeldApplication[] = await heldForPerson(syncRoot);
  // What he recorded for each role: the autopilot considers only a role still
  // at New Match (final review C4). A file that will not read throws, and the
  // run says so and considers nothing.
  const statuses = await recordedStatuses(syncRoot);
  const movedRoles = await movedRoleKeys(syncRoot, statuses);
  // The speculative letters he sent (outreach.json): each counts against its
  // employer like an application (9 November 2026). A record that will not
  // read throws, and the run says so and considers nothing: read as empty, it
  // would let the autopilot apply to an employer he wrote to last week.
  const approaches = (await readOutreachRecord(syncRoot)).approaches;
  // A role remembered as refused for unanswered fields alone, whose "why do
  // you want this role" answer can be given now: by when it first could. The
  // gate asks, with the role's employer, whether those fields were that one
  // question (refusedOnlyForMotivation). An answer that cannot be read is no
  // answer: the refusal holds, and the run goes on.
  const motivationReady = new Map<string, string>();
  for (const [id, known] of remembered) {
    if (!refusedOnlyForUnanswered(known)) continue;
    const usable = await usableFormAnswer(profile, policy.consent, id).catch((): { answer?: undefined } => ({}));
    if (usable.answer === undefined) continue;
    const granted = policy.consent?.granted_at ?? "";
    const written = usable.answer.written_at;
    motivationReady.set(id, Date.parse(granted) > Date.parse(written) ? granted : written);
  }
  return {
    ledger: input.ledger,
    mailbox: input.mailbox,
    policy,
    now,
    blocked: new Set(policy.employerBlocklist.map((c) => companyKey(c))),
    applyability,
    commercialYears: recordedCommercialYears(input.bankJson),
    remembered,
    bankDigest,
    held,
    statuses,
    movedRoles,
    motivationReady,
    approaches,
  };
}

/**
 * The "why do you want this role" answer the send loop hands `buildPlan` for
 * a role, or why one on file is not handed over.
 *
 * Only when the agreement on file covers these answers (version
 * `MOTIVATION_ANSWERS_SINCE` or later) and the answer still passes
 * land/form-answers.ts against the role's research notes as they stand (its
 * digest matches them) and against the line he recorded for the role's
 * family. Danny decided on 18 October 2026 that the autopilot may answer this
 * question for him on SEEK Quick Apply only; `buildPlan` applies it to a
 * `seek-dom` read and to nothing else. With no answer written, `why` is
 * absent: the question simply stays with him, as it always has.
 */
export async function motivationForPlan(
  profile: Profile,
  consent: ApplyConsent | null | undefined,
  id: string,
): Promise<{ written?: WrittenMotivation; why?: string }> {
  const usable = await usableFormAnswer(profile, consent, id);
  if (usable.answer === undefined || usable.employer === undefined) return usable.why === undefined ? {} : { why: usable.why };
  return { written: { answer: usable.answer.answer, written_by: usable.answer.written_by, employer: usable.employer } };
}

/** What `chooseForDocuments` chose, and what it passed over getting there. */
export interface DocumentChoice {
  /** At most `remaining` roles, in the order the autopilot reads them. */
  chosen: Candidate[];
  /** Applications the day's cap still allows: the cap less what was sent today. */
  open: number;
  /**
   * Roles the writer may still prepare today: `open`, less `waiting`.
   */
  remaining: number;
  /**
   * Roles already prepared and waiting to be sent: their documents are fresh
   * and, where the policy requires a review, approved, and no gate the run asks
   * before a form stops them. Each holds one of the day's applications.
   */
  waiting: number;
  /** Which roles those are, in the autopilot's order, so a slot held by a role that will never go can be seen. */
  waiting_ids: string[];
  /**
   * Roles passed over before the last one chosen, by outcome, or `no_form`,
   * `closed`, `prepared_waiting`, `prepare_failed_today` and
   * `same_employer_chosen` (a role at an employer another role in this choice
   * already holds, chosen or waiting).
   */
  skipped: Record<string, number>;
  /**
   * Roles whose application pack, or mark of one being made, will not read.
   * Each holds its role and its employer, as a readable one does, and is
   * named so the caller says so.
   */
  unreadable_packs: string[];
}

/**
 * The roles the autopilot would reach next, for the writer to prepare.
 *
 * The questions the run asks before it opens a browser, through the same
 * function and in the same order, and none of the ones it asks after: the
 * letter, the document rules and the review are what preparing writes. So a
 * role chosen here has only its documents between it and the form, and a role
 * the run would pass over for any other reason costs no research and no
 * writing.
 *
 * What it cannot do is look. The closed-ad sweep and the form read find
 * closures and hand-offs only a browser sees; liveness, the applyability
 * verdicts and the no-form memory are what they leave on disk, and those are
 * read.
 *
 * Nothing is chosen when the run would consider nothing: applying off (which
 * includes no consent), SEEK not among the policy's boards, the stop switch
 * on, or the day's cap used. A ledger or a mailbox record that will not parse
 * throws, as it stops the run, because an unreadable record and an empty one
 * look the same to a duplicate check.
 *
 * A role the prepare step already worked on today and could not bring to
 * approved documents (`prepare-attempts.json`) is left out until tomorrow, so
 * one stubborn role does not pay for research and two documents every cycle.
 * It is counted as `prepare_failed_today`, after every gate the run asks, so a
 * role the run would pass over anyway is counted under the run's own reason.
 * When that record will not parse it throws, as the ledger does.
 *
 * A role already prepared and waiting to be sent is not chosen, and it takes
 * one of the day's applications from what is left to prepare: its documents
 * are fresh (`research/fresh.ts`, with the run's own letter rule) and, where
 * the policy requires a review, approved. Leaving it out of the list alone
 * would not be enough: each cycle would then prepare up to the whole of what
 * is left of the cap again, and pay for documents the cap will never let the
 * run send. A fresh role the reviewer gave up on is not waiting -- the run
 * would not send it -- and holds no slot; with no review required, the run
 * would send it, so it does. Nor is a fresh, approved role the send loop's
 * document rules refuse (`documentFaults`, checked without rendering): it is
 * chosen, and prepare rewrites it at most once a local day, recorded in
 * `prepare-attempts.json`, so it is passed over as `prepare_failed_today` for
 * the rest of the day if it is still refused.
 *
 * A role chosen, or counted waiting, holds its employer for the rest of the
 * choice, as a send holds it in the run's dry run: the run sends one
 * application an employer inside the policy's cooldown, so a second role there
 * is passed over as `same_employer_chosen` rather than paid for and held back
 * (final review A, finding 6; 22 October 2026). Waiting roles hold their
 * employers first, wherever they fall in the order, because they are what the
 * run will send: a second waiting role at an employer is then neither waiting
 * nor chosen, and holds no slot. The rule is the run's own
 * (`checkEmployerCooldown`, over the roles taken here as ledger entries held in
 * memory), so a nameless advertiser is never one employer and a policy with no
 * cooldown holds nothing.
 */
export async function chooseForDocuments(input: { profile: Profile; syncRoot: string; now?: Date }): Promise<DocumentChoice> {
  const { profile, syncRoot } = input;
  const now = input.now ?? new Date();
  const skipped: Record<string, number> = {};
  const nothing: DocumentChoice = { chosen: [], open: 0, remaining: 0, waiting: 0, waiting_ids: [], skipped, unreadable_packs: [] };

  const { policy } = await loadPolicy(profile.slug);
  if (!policy.enabled || !policy.boards.includes("seek")) return nothing;
  if ((await readPause(syncRoot)).paused) return nothing;

  // The local ledger only. The run first pulls the shared record when
  // SEEKER_LEDGER_SYNC is set, which only a laptop does, and a laptop does not
  // prepare documents; a caller that ever does would need that pull first.
  const ledger = await readLedger(syncRoot);
  const mailbox = await loadMailboxApplications(syncRoot);
  const open = Math.max(0, dailyCapOf(policy) - countOnDay(ledger, localDay(now)));
  if (open === 0) return nothing;

  // The answer bank as the run is handed it (apply.ts), for the years gate.
  const bank = mergeOperatorAnswers(
    await deriveAnswerBank(profile.slug, profile.sotPath),
    await readOperatorAnswers(profile.applyAnswersFile),
  );
  const ctx = await loadLocalGateContext({ profile, syncRoot, policy, now, ledger, mailbox, bankJson: JSON.stringify(bank) });

  const read = await readCandidates(profile, policy.minScore, policy.requireScoredBy, levelsOf(policy));
  const noForm = await recentlyNoForm(profile.applyPlansDir, now);
  // No liveness report means nothing is known closed, not that everything is.
  // A report that will not parse reads the same way. That errs towards
  // preparing documents for a closed ad, which costs spend and never sends:
  // the run's own sweep and form read still find the closure.
  const closed = (await deadIds(syncRoot)) ?? new Set<string>();
  const prepared = await readPrepareAttempts(syncRoot);
  const reviews: DocumentReviews = policy.requireReview ? await readReviews(syncRoot) : {};
  const today = localDay(now);

  // Every candidate is judged before any is chosen, because how many may be
  // chosen depends on how many are already waiting, wherever they fall in the
  // order. Each is recorded as the reason it is passed over, as waiting, or as
  // one the writer may choose.
  const verdicts: Array<{ candidate: Candidate; passed: string | null }> = [];
  let waiting = 0;
  // The send loop's document rules, read once and only if a fresh role needs
  // them. Checked without rendering anything (`render` false).
  let quality: QualityContext | null = null;
  const sendFaults = async (c: Candidate): Promise<string[]> => {
    quality ??= await loadQualityContext(profile);
    return documentFaults(profile, syncRoot, c.id, c.resumeFile, `${c.title} ${c.company}`, quality, false);
  };
  for (const candidate of read.candidates) {
    if (noForm.has(candidate.id)) {
      verdicts.push({ candidate, passed: "no_form" });
      continue;
    }
    if (closed.has(candidate.id)) {
      verdicts.push({ candidate, passed: "closed" });
      continue;
    }
    const skip = localSkip(candidate, ctx);
    if (skip !== null) {
      verdicts.push({ candidate, passed: skip.outcome });
      continue;
    }
    const fresh = (await freshDocuments(syncRoot, candidate.id, candidate.score >= CONFIG.coverLetterThreshold)).fresh;
    // Waiting only if the send loop would send it: fresh, approved where a
    // review is required, and passing the send loop's own document rules. One
    // those rules refuse (a printed third page, a summary USER.md no longer
    // supports) is not waiting -- it would hold a slot every day and never go
    // -- and is chosen, so prepare rewrites it, once a day.
    if (
      fresh &&
      (!policy.requireReview || reviewMatches(reviews, candidate.id, await documentDigest(syncRoot, candidate.id))) &&
      (await sendFaults(candidate)).length === 0
    ) {
      waiting += 1;
      verdicts.push({ candidate, passed: "prepared_waiting" });
      continue;
    }
    if (attemptedOn(prepared, candidate.id, today)) {
      verdicts.push({ candidate, passed: "prepare_failed_today" });
      continue;
    }
    verdicts.push({ candidate, passed: null });
  }

  // The employers this choice has taken, as the dry run holds a send: ledger
  // entries in memory, never written, judged by the run's own employer rule.
  let taken: Ledger = { version: 1, entries: [] };
  const take = (candidate: Candidate): void => {
    taken = {
      ...taken,
      entries: [
        ...taken.entries,
        makeEntry({
          company: candidate.company,
          title: candidate.title,
          board: candidate.board,
          job_id: candidate.id,
          board_job_id: candidate.boardJobId,
          authorised_by: "policy",
          submitted_at: now.toISOString(),
        }),
      ],
    };
  };
  const employerTaken = (candidate: Candidate): boolean =>
    checkEmployerCooldown(taken, candidate.company, policy.employerCooldownDays, now, [], ctx.approaches ?? []).duplicate;
  for (const verdict of verdicts) {
    if (verdict.passed !== "prepared_waiting") continue;
    if (employerTaken(verdict.candidate)) {
      waiting -= 1;
      verdict.passed = "same_employer_chosen";
    } else {
      take(verdict.candidate);
    }
  }

  const remaining = Math.max(0, open - waiting);
  const chosen: Candidate[] = [];
  for (const { candidate, passed } of verdicts) {
    if (chosen.length >= remaining) break;
    const reason = passed ?? (employerTaken(candidate) ? "same_employer_chosen" : null);
    if (reason !== null) {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
      continue;
    }
    chosen.push(candidate);
    take(candidate);
  }
  const unreadable = [...new Set(ctx.held.filter((h) => h.state === "unreadable" || h.state === "unreadable-pending").map((h) => h.id))];
  const waitingIds = verdicts.filter((v) => v.passed === "prepared_waiting").map((v) => v.candidate.id);
  return { chosen, open, remaining, waiting, waiting_ids: waitingIds, skipped, unreadable_packs: unreadable };
}

/** Choices made at most by `chooseOpenForDocuments`, so a run of bad pages cannot loop. */
const PAGE_CHECK_ROUNDS = 3;

/** What `chooseOpenForDocuments` chose. */
export interface OpenChoice {
  /** The last choice `chooseForDocuments` made. */
  choice: DocumentChoice;
  /** The roles to prepare, at most `limit`, in its order: each page read and not found closed or handed off. */
  chosen: Candidate[];
  /** Roles whose page said closed or handed off: remembered as having no form, and left out. */
  gone: Array<{ candidate: Candidate; why: string }>;
}

/**
 * `chooseForDocuments`, with each chosen role's SEEK page read before anything
 * is researched or written for it.
 *
 * Added 29 October 2026. That afternoon prepare researched and wrote for eight
 * roles and three were dead on arrival -- one handing off to the employer's
 * site, two closed -- which only the autopilot's browser sweep found, after
 * about four minutes each of the run's thirty had gone on them. The sweep
 * reads only roles whose documents are fresh, so a role waiting for documents
 * was never looked at first.
 *
 * One unauthenticated GET per role (`readSeekJobPage`), of the SEEK listing
 * the autopilot would send through, which `resolveSeekSource` already chose
 * (`candidate.boardJobId`), read by `classifySeekPage`:
 *
 * - closed or handed off, the role is remembered in the no-form memory, as the
 *   autopilot remembers a hand-off it finds, and left out; `recentlyNoForm`
 *   then keeps it from prepare and from the autopilot for NO_FORM_SKIP_DAYS.
 *   Never in liveness.json: a 404 seen once from a plain GET is not evidence
 *   enough to close a role for good, and closures there are kept for good.
 *   Nothing here writes a status.
 * - anything else, a page that would not read included, leaves the role in.
 *
 * It only ever takes roles out of what prepare writes for. The roles taken out
 * are replaced by choosing again, which reads the memory just written, at most
 * PAGE_CHECK_ROUNDS times; a role is read once however many choices hold it.
 * After the last choice only roles whose page was read are returned.
 */
export async function chooseOpenForDocuments(input: {
  profile: Profile;
  syncRoot: string;
  now?: Date;
  /** How many roles prepare will take; only that many are read. All chosen when absent. */
  limit?: number;
  readPage: SeekPageReader;
}): Promise<OpenChoice> {
  const gone: Array<{ candidate: Candidate; why: string }> = [];
  const goneIds = new Set<string>();
  const kept = new Set<string>();
  let choice = await chooseForDocuments(input);
  for (let round = 1; ; round += 1) {
    // Filtered here as well as by the memory, in case writing it failed.
    const wanted = choice.chosen.filter((c) => !goneIds.has(c.id)).slice(0, input.limit ?? choice.chosen.length);
    let found = 0;
    for (const candidate of wanted) {
      if (kept.has(candidate.id)) continue;
      let verdict: SeekPageVerdict;
      try {
        verdict =
          candidate.boardJobId === undefined
            ? { kind: "unknown", why: "no SEEK job number" }
            : classifySeekPage(await input.readPage(candidate.boardJobId));
      } catch (err: unknown) {
        verdict = { kind: "unknown", why: `the page could not be read: ${String(err).slice(0, 70)}` };
      }
      if (verdict.kind !== "closed" && verdict.kind !== "link-out") {
        kept.add(candidate.id);
        continue;
      }
      await rememberNoForm(input.profile.applyPlansDir, [candidate.id], input.now ?? new Date()).catch((err: unknown) =>
        console.error(`[prepare] could not remember ${candidate.id} as having no form: ${String(err)}`),
      );
      gone.push({ candidate, why: verdict.why });
      goneIds.add(candidate.id);
      found += 1;
    }
    if (found === 0 || round >= PAGE_CHECK_ROUNDS) return { choice, chosen: wanted.filter((c) => kept.has(c.id)), gone };
    choice = await chooseForDocuments(input);
  }
}
