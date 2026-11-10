// Pipeline step 3 and step 3b, using a provider key, the local model router, or
// Danny's Claude subscription through the official CLI (ai/claude-cli.ts, for
// the profiles and steps config/seeker.json lists; docs/claude-cli-route.md).
//
//   npm run score:ai -- --profile danny
//   npm run score:ai -- --profile danny --dry-run
//   npm run score:ai -- --profile danny --rescore <id> [<id>...]
//   npm run score:ai -- --profile danny --mode slots
//   npm run score:ai -- --profile danny --prepare [--limit 3] [--dry-run] [<id>...]
//
// ## What this is, and what it is not
//
// It is a third instrument, alongside the `seek-intelligence` skill and
// `score.ts`. It exists because CLAUDE.md's arrangement left two of the three
// people this install serves with nothing: whoever has an API key was told on
// the AI page that "overnight runs can score and sort mail on their own", and a
// key scored nothing — it read the mailbox and drafted blocks and that was all.
// Whoever had neither was told the built-in model made "scores rougher and
// letters plainer", and it made neither. Both were shown a working system and
// given a keyword-matcher.
//
// It is NOT a second write path. Every evaluation it produces goes through
// `land/evaluations.ts` and every letter through `land/cover-letters.ts` — the
// same functions the CLI the skill uses calls, running the same checks in the
// same order. Numbers are checked against USER.md, guardrail 8 placement is
// checked, thresholds are enforced in both directions, a reserved role is
// refused a letter, and anything on the AI-tells list is refused. There is no
// argument to this script that skips any of that.
//
// **Nothing here repairs a refused entry.** That rule is stated for the MCP
// route in CLAUDE.md and the reasoning generalises exactly: a repair pass runs
// after every guardrail has judged the content, which is precisely where one
// must not run. What this does instead is check each entry on its own before the
// batch is landed, and DROP the ones that fail, naming each. A dropped role is
// simply not scored this run — visible, countable, and tried again next time.
//
// ## Two modes, and the route decides
//
// `prose` — a capable provider model writes the resume body and the letter
// paragraphs itself, under the instructions in `ai/instructions.ts`. This is
// what an API key gets, and it is the closest thing to what the skill produces.
//
// `slots` — the model chooses which of the person's own recorded sentences fills
// each gap in a template from `ai/templates.ts`, and every span it returns is
// verified character-for-character against the source before it is used. This is
// what the local router gets, because the router runs whatever small model is
// free and a small model asked to write persuasive prose about a real person's
// career writes something plausible. Guardrail 2 — select, do not invent —
// implemented as the shape of the request rather than as an instruction.
//
// The default follows `route.kind` and `--mode` overrides it. A provider model
// can be asked for slots (cheaper, plainer, and the letters still verify); the
// router can be asked for prose, which is available and not recommended, and the
// run says so.

import { readFile, access, readdir } from "node:fs/promises";
import { isEstimate } from "./scoring/instrument.js";
import { headlineProblem, resumeHeadline } from "./scoring/resume.js";
import { join, dirname } from "node:path";
import {
  CLAUDE_CLI_EFFORTS,
  CLAUDE_CLI_MODELS,
  CONFIG,
  type ClaudeCliEffort,
  type ClaudeCliModel,
  type ClaudeCliSetting,
  type ClaudeCliStep,
  type JudgementFallbackTo,
  type ModelAccess,
} from "./config.js";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { loadBlocks } from "./sot.js";
import { heldTitles, loadProfileIndex, resumeEducationFor, resumeSummaryFor, type ProfileIndex } from "./scoring/profile-index.js";
import {
  askJson,
  describeFailure,
  resolveRoute,
  type AskFailure,
  instrumentName,
  isReasoningModel,
  withAttemptGate,
  type GatedAttempt,
} from "./ai/client.js";
import { claudeCliRoute, claudeCliRouteWith, preparingRoute, routerRoute, type ModelRoute } from "./model-route.js";
import { claudeCliRole } from "./ai/claude-cli.js";
import { COVER_LETTER, RESUME_BODY, SCORING, SLOT_FILLING, SYSTEM, WHY_THIS_ROLE, jsonContract } from "./ai/instructions.js";
import { lessonsPrompt, loadOutcomeLessons, MIN_DECIDED } from "./outcome-lessons.js";
import {
  chooseTemplate,
  fillTemplate,
  quotableFrom,
  SLOT_MEANING,
  type Quote,
} from "./ai/templates.js";
import { LETTER_SHAPES } from "./letter-shapes.js";
import {
  chooseClose,
  describeLetterFacts,
  describeStandingFacts,
  letterFacts,
  motivationLines,
  standingFacts,
} from "./letter-facts.js";
import { currentUsageProfile, localDay, setUsageContext, withUsageObserver, withUsageStep, type UsageLine } from "./ai/usage.js";
import { loadEnv } from "./env.js";
import { BatchRefused, inspectBatch, landEvaluations, type EvaluationEntry } from "./land/evaluations.js";
import { ANCHOR_WORDS_NEEDED, anchorProblem, distinctiveQuoteWords, factIdLeaks, landCoverLetters } from "./land/cover-letters.js";
import { figureKeys, letterNumberProblems, letterRecord } from "./land/letter-numbers.js";
import { landResearchNotes, loadResearchNotes } from "./land/research-notes.js";
import { formAnswerFaults, landFormAnswer, loadFormAnswer, type FormAnswer } from "./land/form-answers.js";
import { DOCUMENT_STANDARD, type RoleResearchNotes } from "./research/types.js";
import { forWriters, forWritersOrNull, type QuotedFact, type WriterResearch } from "./research/for-writers.js";
import { editedLetters, freshDocuments, freshSteps, preparesJustInTime, type FreshSteps } from "./research/fresh.js";
import {
  employerResearchable,
  loadEmployerFacts,
  researchEmployer,
  saveEmployerFacts,
  type ThrottleOptions,
} from "./research/employer-facts.js";
import { isSafeNotesId, notesForRole, type NotesInput } from "./research/role-notes.js";
import type { FetchDeps } from "./extract/guarded-fetch.js";
import { CALL_ESTIMATE_USD, CEILING_REFUSAL_START, allows, claimCall, overCeiling, writingBudget, type WritingBudget } from "./spend.js";
import { ROOT, SYNC_DIR } from "./paths.js";
import { isOwned } from "./ownership.js";
import { clearPrepareAttempt, readPrepareAttempts, recordPrepareAttempt, rewroteForSendOn } from "./prepare-attempts.js";
import { coerceRecord, type LetterFact } from "./cover-letter.js";
import {
  documentContext,
  leftOffProblem,
  letterClaimRecord,
  letterDocumentProblems,
  mostRecentPaidRole,
  resumeDocumentProblems,
  type DocumentContext,
} from "./land/document-quality.js";
import { resumeQualityProblems } from "./land/resume-quality.js";
import { resumeCitations } from "./resume-evidence.js";
import { buildWorkList, HANDOVER_LETTER_SHARE, ledgerJobIds, linkOutIds, needsAPerson, sendableIds, withShare } from "./work-list.js";
import { fieldRank, firstSeenDay, loadPolicy } from "./apply/policy.js";
import { inChosenFields, type LevelPreference } from "./apply/autopilot.js";
import { readSeekJobPage, type SeekPageReader } from "./applyability.js";
import { NO_FORM_SKIP_DAYS } from "./apply/no-form-memory.js";
import { judgementRoute, type JudgementRoute } from "./judgement-route.js";
import { describeTell, findBlockingTells } from "./ai-tells.js";
import {
  EARLY_CAREER,
  EARLY_CAREER_GUIDANCE,
  PROGRAMME_GUIDANCE,
  classifyRole,
  isSalesTitle,
  resumeSectionOrder,
  roleGuidance,
  technicalSummaryFits,
  type RoleContext,
} from "./role-families.js";
import { withModelRunLock } from "./model-run.js";
import { writeFileAtomic } from "./atomic-write.js";
import { loadCoverLetter } from "./apply/letter-text.js";
import { documentDigest, readReviews, reviewMatches, REVIEWS_FILE } from "./apply/document-review.js";
import {
  ATTEMPTS_FILE,
  REVIEW_CONTRACT,
  REVIEW_SYSTEM,
  alreadyTried,
  appendReviewLog,
  checkReview,
  lessonsFromLog,
  readReviewLog,
  summariseLog,
  feedbackFor,
  readAttempts,
  revisionTargets,
  reviewReask,
  type ReviewAttempts,
  type ReviewProblem,
  type ReviewReply,
} from "./apply/auto-review.js";
import { exemplarLevelOf, exemplarSection, loadExemplars, pickExemplars, type Exemplar } from "./ai/exemplars.js";
import type { JobOpportunity, Queue, RawAd, TalkingPoint } from "./types.js";

const DEFAULT_MODEL = "gpt-4o-mini";

/**
 * The route resumes and letters are written through, when it is not the
 * scorer's.
 *
 * Added 12 October 2026. Scoring reads every ad that clears the pre-filter,
 * up to two thousand a day, and stays on `SEEKER_OPENAI_MODEL`; a resume or a
 * letter is written only for the few that clear the threshold, and that is
 * where a model inventing filler costs an application. So `SEEKER_WRITER_MODEL`
 * names a stronger model for the prose alone. Each document records which one
 * wrote it (`written_by`, `resume_written_by`), because two instruments are
 * not the same measurement. Only the api-key route takes it: the local router
 * chooses its own model per call.
 *
 * Letters always; resumes only when one is being rewritten (`--rewrite-failing`
 * and `--review`). Measured on the Pi on 12 October 2026, the same ten roles
 * through the same checks, nothing landed: gpt-5.5 passed 8 of 8 letters at the
 * first answer against 3 of 8 for gpt-4.1 (one never passed), and resumes were
 * level (8 of 9 either way). A first-pass resume is written for every role over
 * the threshold, a hundred or more a day, and the stronger model bought nothing
 * there at several times the price.
 */
let WRITER: ModelRoute | null = null;
let RESUME_WRITER: ModelRoute | null = null;

/**
 * The route a revision is written through: Danny's subscription where
 * `claudeCli.rewrite` (or, with none, `claudeCli.write`) is set for the
 * profile, set once per run. Null where neither is, and then a revision is
 * written by the writer, as before. A revision is the writer's call made by
 * `rewriteFailingDocuments`, whoever asked for it: a person with
 * `--rewrite-failing`, the reviewer, or prepare's rewrite of documents the
 * autopilot would not send (the effort design, 23 October 2026: a rewrite is
 * named faults on a document that already exists, and a smaller model at
 * medium effort meets it).
 */
let REWRITER: ModelRoute | null = null;

/**
 * The route the why-this-role answer is written through: `claudeCli.answer`
 * (or, with none, `claudeCli.write`) for the profile, set once per run, else
 * the writer. The answer is his recorded line and at most one quoted sentence,
 * which the door checks word for word, so it needs little thought.
 */
let ANSWERER: ModelRoute | null = null;

/**
 * The route an employer is researched through, set once per run: Danny's
 * subscription where `claudeCli.research` is set for the profile, else the
 * key's writer (research needs the provider's web search). Null when neither,
 * and then nothing is researched.
 */
let RESEARCHER: ModelRoute | null = null;

/**
 * The reviewer, set once per run: the CLI's review model where
 * `claudeCli.review` is set for the profile, else the key's review model
 * (`SEEKER_REVIEW_MODEL`). Null when neither: the router never reviews, since a
 * judge that changes model every call is not a judge.
 */
let REVIEWER: ModelRoute | null = null;

/**
 * Whether this host prepares this profile's documents just in time, set once
 * per run from `preparingRoute`, the one definition the autopilot, validate
 * and the button also read. Not the run's own route: a scoring run on the CLI
 * says nothing about whether anything can research.
 */
let PREPARES_JIT = false;

/**
 * The profile's sync directory, set once per run, where the review log is read
 * from. The research notes a letter is written from are loaded per role, by
 * `loadResearchNotes`, from the same directory.
 */
let SYNC_ROOT = "";

/**
 * What the reviewer has found most often in the last fortnight, per document,
 * appended to the writer's request as things not to do. Set once per run from
 * `review-log.jsonl`; empty until a fault recurs. See apply/auto-review.ts.
 */
let REVIEW_LESSONS: { resume: string; letter: string } = { resume: "", letter: "" };

/** The person's own documents as examples of the standard (ai/exemplars.ts). Set once per run. */
let EXEMPLARS: Exemplar[] = [];

/** The route a letter is written through. */
function writerFor(route: ModelRoute): ModelRoute {
  return WRITER ?? route;
}

/** The route a resume is written through. */
function resumeWriterFor(route: ModelRoute): ModelRoute {
  return RESUME_WRITER ?? route;
}

/** The route the why-this-role answer is written through. */
function answererFor(route: ModelRoute): ModelRoute {
  return ANSWERER ?? writerFor(route);
}

/** The route a revision is written through. */
function rewriterFor(route: ModelRoute): ModelRoute {
  return REWRITER ?? writerFor(route);
}

/**
 * `work`, with the rewrite route as the writer of both documents, and the
 * writers put back after. Everything a revision asks and records (the resume,
 * the letter, `resume_written_by`, `written_by`, the run's tally line) reads
 * the writer through `writerFor` and `resumeWriterFor`, so this is where a
 * revision becomes the rewrite step's. A run is one role at a time, so nothing
 * else reads the writers while they are swapped. Exported for its test, with
 * `useWritersForTest` and `writersInForce`: the writers come back however the
 * revision ends, stopped, refused or thrown.
 */
export async function asRewrite<T>(work: () => Promise<T>): Promise<T> {
  if (REWRITER === null) return work();
  const writer = WRITER;
  const resumeWriter = RESUME_WRITER;
  WRITER = REWRITER;
  RESUME_WRITER = REWRITER;
  try {
    return await work();
  } finally {
    WRITER = writer;
    RESUME_WRITER = resumeWriter;
  }
}

/** The writers a run sets, as a test sets them for `asRewrite`. */
export interface WritersForTest {
  writer: ModelRoute | null;
  resumeWriter: ModelRoute | null;
  rewriter: ModelRoute | null;
}

/** Set the writers a run would set. For tests: nothing in a run calls this, and nothing else may. */
export function useWritersForTest(next: WritersForTest): void {
  WRITER = next.writer;
  RESUME_WRITER = next.resumeWriter;
  REWRITER = next.rewriter;
}

/** The writers in force now. For tests: nothing in a run reads this. */
export function writersInForce(): { writer: ModelRoute | null; resumeWriter: ModelRoute | null } {
  return { writer: WRITER, resumeWriter: RESUME_WRITER };
}

/** A route's model as a log line says it: `haiku`, or `haiku at medium effort`. */
function modelLabel(route: ModelRoute): string {
  return route.effort === undefined ? route.model : `${route.model} at ${route.effort} effort`;
}

/** A stronger model for prose on the api-key route, or null for none. */
export function writerRoute(route: ModelRoute, env: NodeJS.ProcessEnv = process.env): ModelRoute | null {
  if (route.kind !== "api-key") return null;
  const model = (env.SEEKER_WRITER_MODEL ?? "").trim();
  return model === "" || model === route.model ? null : { ...route, model };
}
const MAX_AD_CHARS = 12_000;

/**
 * How much of the ad the slot-filling route sees.
 *
 * A third of what the prose route gets. The requirement terms are extracted
 * before the request is built and go in as a numbered list, so the body is there
 * for context rather than to be read closely -- and the model on the other end
 * is whichever small one the router picked, which is exactly the model a long
 * prompt defeats.
 */
const SLOT_AD_CHARS = 4_000;

type Mode = "prose" | "slots";

/**
 * What a run needs, and nothing `score.ts` cannot supply.
 *
 * `mode` and `limit` are optional so that `score.ts` can delegate with its own
 * options object. That is the compatibility rule the rest of this repository
 * follows -- absent means what the caller already did -- rather than making the
 * deterministic scorer aware of a flag that only means something here.
 */
export interface AiScoreOptions {
  /**
   * Write letters for roles that already have an evaluation at or above the
   * letter threshold and no letter -- the ones the autopilot recorded as
   * skipped_no_letter and waited on. Scores nothing. Capped by `limit`,
   * default 25, highest scores first.
   */
  lettersOnly?: boolean;
  /** Rewrite resumes and letters on disk that fail the document checks. */
  rewriteFailing?: boolean;
  /**
   * A reviewer's reason to rewrite the named roles' documents although they
   * pass every check: "lead with the insurance-pricing project". Only with
   * `--rewrite-failing` and explicit ids. The new document lands through the
   * same doors as any other; this changes what is asked for, never what is
   * accepted. Added 7 October 2026 for review before sending.
   */
  feedback?: string;
  /** Which document the feedback is for. Default both. */
  feedbackOn?: "resume" | "letter" | "both";
  /**
   * Separate feedback per document, set by the automatic reviewer so a resume
   * is not rewritten to the letter's plan. Wins over `feedback`.
   */
  feedbackByDocument?: { resume: string; letter: string };
  /**
   * Blocks to add to a role's citations before its documents are rewritten:
   * the reviewer found evidence stronger than what the evaluation cited, and
   * the writer is shown only cited blocks. Ids are checked against the record.
   */
  extraBlocks?: Record<string, string[]>;
  /**
   * What the send loop's own document rules found wrong with the named roles'
   * documents (`documentFaultsFor`), as "resume ..." and "letter ..." lines:
   * the reasons a rewrite is asked for when the doors find none. Set by the
   * prepare step, once a day per role. Like `feedback`, it changes what is
   * asked for, never what is accepted.
   */
  sendFaults?: Record<string, string[]>;
  /**
   * Review the documents the autopilot is waiting on, revise them through the
   * doors, and record an approval when the reviewer gives one. Step 5f, added
   * 12 October 2026; see apply/auto-review.ts.
   */
  review?: boolean;
  /**
   * `--prepare`: research, write and review the roles the autopilot would
   * reach next (`chooseForDocuments`), or the roles named, inside the daily
   * ceiling on research and writing. Added 21 October 2026; see
   * `prepareDocuments`.
   */
  prepare?: boolean;
  /**
   * `--for-person`: with `--prepare`, the documents are for a person to check
   * and send themselves, so the reviewer is not asked. Set by make-application.
   */
  forPerson?: boolean;
  /**
   * How research reads the pages it cites. The real, pinned transport when
   * absent, which is always the case from the command line: this exists so a
   * test can serve the pages itself and touch no network.
   */
  researchTransport?: ResearchTransport;
  /**
   * How prepare reads a chosen role's SEEK page before researching it
   * (`chooseOpenForDocuments`). `readSeekJobPage` when absent, which is always
   * the case from the command line: this exists so a test reads no network.
   */
  seekPage?: SeekPageReader;
  /**
   * Told as a prepare run reaches each step of a role and how each role ended,
   * for a caller that shows progress (make-application, whose `step:` lines
   * the role page reads while the run is going). It changes nothing the run
   * does.
   */
  progress?: PrepareProgress;
  /**
   * `--compare-score haiku@medium,sonnet@low`: the measurement taken before a
   * model and effort are set for scoring (the effort design, 23 October 2026).
   * Each named instrument scores the most recent roles a key-era model already
   * scored, through the route's own scoring request, and a table per
   * instrument says how far each landed from the recorded score. Writes no
   * evaluation and no document; see `compareScores`.
   */
  compareScore?: string;
  /**
   * `--recorded-at-least 60`, with `--compare-score`: only roles the key-era
   * model put at or above it. The first measurement (24 October 2026) took 30
   * roles all under 60, so it could not say whether an instrument scores the
   * strong roles lower, which is the question once nothing reaches 60.
   */
  recordedAtLeast?: number;
  dryRun: boolean;
  rescore: boolean;
  mode?: Mode | null;
  limit?: number;
  ids: string[];
}

/** The page reads behind research: the fetch and lookup, and the per-host spacing. */
export interface ResearchTransport {
  deps: FetchDeps;
  throttle?: ThrottleOptions;
}

/** One step of a role's preparation, as a caller showing progress names it. */
export type PrepareStep = "research" | "resume" | "letter";

/** How a role's preparation ended (`PrepareResult`'s kinds). */
export type PrepareOutcome = "approved" | "prepared" | "failed" | "waits" | "stopped";

/** What a prepare run tells a caller showing its progress. See `AiScoreOptions.progress`. */
export interface PrepareProgress {
  /** A role reached this step, whether it pays for it or uses what is on file. */
  step?: (id: string, step: PrepareStep) => void;
  /** A role's preparation ended: how, and the line the run prints for it (with the refusal's words when it was stopped). */
  ended?: (id: string, kind: PrepareOutcome, outcome: string) => void;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

/**
 * Whether the command line asks for the measurement, in any form: the flag
 * with its value, `--compare-score=<value>`, or the flag alone. The flag is the
 * mode (fix round 1, I1, 24 October 2026): read by its value, a flag with none
 * fell through to an ordinary scoring run, which lands evaluations, from the
 * one command whose promise is that it writes nothing.
 */
export function asksCompareScore(args: string[]): boolean {
  return args.some((a) => a === "--compare-score" || a.startsWith("--compare-score="));
}

/**
 * The measurement's instruments as written, "" when the flag names none (no
 * value, an empty `=`, or another flag where its value should be), and
 * undefined when the flag is not there.
 */
function compareScoreValue(args: string[]): string | undefined {
  if (!asksCompareScore(args)) return undefined;
  const joined = args.find((a) => a.startsWith("--compare-score="));
  if (joined !== undefined) return joined.slice("--compare-score=".length);
  const next = args[args.indexOf("--compare-score") + 1];
  return next === undefined || next.startsWith("--") ? "" : next;
}

/** The command line, as a run reads it. Exported for its test. */
export function readOptions(args: string[]): AiScoreOptions {
  const modeArg = flag(args, "mode");
  const consumed = new Set<string>();
  for (const name of ["mode", "limit", "feedback", "feedback-on", "compare-score", "recorded-at-least"]) {
    const i = args.indexOf(`--${name}`);
    if (i >= 0 && i + 1 < args.length) consumed.add(args[i + 1] as string);
  }
  return {
    dryRun: args.includes("--dry-run"),
    rescore: args.includes("--rescore"),
    mode: modeArg === "prose" || modeArg === "slots" ? modeArg : null,
    limit: Number(flag(args, "limit") ?? "0") || 0,
    lettersOnly: args.includes("--letters-only"),
    rewriteFailing: args.includes("--rewrite-failing"),
    review: args.includes("--review"),
    prepare: args.includes("--prepare"),
    forPerson: args.includes("--for-person"),
    compareScore: compareScoreValue(args),
    recordedAtLeast: ((): number | undefined => {
      const n = Number(flag(args, "recorded-at-least"));
      return Number.isFinite(n) && n > 0 && n <= 100 ? n : undefined;
    })(),
    feedback: flag(args, "feedback"),
    feedbackOn: ((): "resume" | "letter" | "both" => {
      const on = flag(args, "feedback-on");
      return on === "resume" || on === "letter" ? on : "both";
    })(),
    ids: args.filter((a) => !a.startsWith("-") && !consumed.has(a)),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the letters-only pass should ask a model for a letter on this role.
 *
 * A reserved role is not a candidate, however high it scores. It can never
 * have a generated letter -- land/cover-letters.ts refuses one, and refuses
 * the batch it arrived in -- and because the experience genuinely matches it
 * scores into the top of every list, so asking would discard every other
 * draft in the batch, every cycle. Nothing is asked for; nothing is repaired.
 */
export function wantsLetter(job: JobOpportunity, threshold: number): boolean {
  if (typeof job.fitness_score !== "number" || job.fitness_score < threshold) return false;
  if (isEstimate(job.scored_by)) return false;
  if (!Array.isArray(job.source_of_truth_blocks) || job.source_of_truth_blocks.length === 0) return false;
  if (job.restricted) return false;
  return true;
}

async function readAd(profile: Profile, id: string): Promise<RawAd | null> {
  try {
    return JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as RawAd;
  } catch {
    return null;
  }
}

/**
 * Which ads to score.
 *
 * Copies `score.ts`'s rules exactly, including the duplicate skip: a copy whose
 * primary is in the work list is not scored, because the two are the same role
 * advertised twice and scoring both spends a model call to produce a second
 * entry the board then has to hide.
 */
async function workList(profile: Profile, options: AiScoreOptions): Promise<string[]> {
  // One list for every scorer, and it reads liveness. See work-list.ts.
  //
  // This is a model, so an estimate on disk is not a score: it is re-read as
  // unscored, within the policy's ad-age window, and the list is ordered
  // quick-apply first and newest first. score.ts never passes this: the
  // deterministic scorer must not re-score what a model wrote, and its own
  // estimate re-scored is the same estimate.
  const { policy } = await loadPolicy(profile.slug);
  return buildWorkList(dirname(profile.jobsDir), {
    ids: options.ids,
    rescore: options.rescore,
    limit: options.limit ?? 0,
    revisitEstimates: { maxAgeDays: policy.maxAdAgeDays },
  });
}

/**
 * The most a fallback scores in one run. The morning run scores about fourteen
 * hours after the evening's last sitting, so a fallback is its usual route, and
 * on 21 October 2026 the full list was 517 roles on gpt-4.1.
 */
const FALLBACK_SCORE_CAP = 40;

/**
 * The same on the Claude route (Danny, 26 October 2026). The 40 was set against
 * a key's dollars; a CLI call costs none, only his shared usage allowance, and
 * 570 roles were waiting that night at 40 a run.
 */
const CLI_FALLBACK_SCORE_CAP = 100;

/** The most a fallback scores in one run, on this scoring route. */
export function fallbackScoreCap(route: ModelRoute): number {
  return route.kind === "claude-cli" ? CLI_FALLBACK_SCORE_CAP : FALLBACK_SCORE_CAP;
}

/**
 * An associate title that is not a senior one: "Associate Software Engineer"
 * is where Danny scores (50 and 60 on 26 October), "Associate Director" is not.
 * Ordering only; `EARLY_CAREER` itself is left alone, because the writers read it.
 */
const JUNIOR_ASSOCIATE = /\bassociate\b/i;
const SENIOR_WORD = /\b(director|partner|principal|manager|lead|head|senior)\b/i;

/** Whether a title is scored first: early-career, or a junior associate title. */
export function scoredFirst(title: string): boolean {
  return EARLY_CAREER.test(title) || (JUNIOR_ASSOCIATE.test(title) && !SENIOR_WORD.test(title));
}

/**
 * Early-career titles first, then the rest, each in the order given. On 26
 * October the 40 a fallback scored went to ASX and BOQ roles at 8 to 38 while
 * graduate roles waited behind them; the early-career ones are where he scores.
 */
export function orderForScoring(rows: ReadonlyArray<{ id: string; title: string }>): string[] {
  return [...rows.filter((r) => scoredFirst(r.title)), ...rows.filter((r) => !scoredFirst(r.title))].map((r) => r.id);
}

/**
 * Whether a role is in a field the policy sends, by the autopilot's own field
 * gate (`inChosenFields`, with the track the pre-filter recorded). Read once
 * and asked per role, by a fallback score (`fallbackScope`) and by the
 * measurement (`compareScores`).
 */
async function chosenFieldsGate(profile: Profile): Promise<(id: string, title: string) => boolean> {
  const { policy } = await loadPolicy(profile.slug);
  const levels: LevelPreference = {
    minScoreOtherLevels: policy.minScoreOtherLevels,
    preferEarlyCareer: policy.preferEarlyCareer,
    skipOtherDisciplines: policy.skipOtherDisciplines,
    onlyFamilies: policy.onlyFamilies,
    onlyTracks: policy.onlyTracks,
  };
  const trackOf = new Map<string, string>();
  try {
    const queue = JSON.parse(await readFile(profile.queueFile, "utf8")) as {
      verdicts?: Array<{ id?: string; track?: string | null }>;
    };
    for (const v of queue.verdicts ?? []) {
      if (typeof v.id === "string" && typeof v.track === "string" && v.track !== "") trackOf.set(v.id, v.track);
    }
  } catch {
    // No queue: every role is judged on its title alone, which only narrows.
  }
  // A sales title the policy skips is never sent (the `sales_title` gate), so a
  // fallback score spent on one is spent on nothing.
  return (id, title) =>
    !(policy.skipSalesTitles && isSalesTitle(title)) && inChosenFields(classifyRole(title).family?.id ?? null, trackOf.get(id) ?? null, levels, title);
}

/**
 * What a fallback scores: the listed roles the autopilot could send, by the
 * policy's own field gate (`inChosenFields`, with the track the pre-filter
 * recorded), early-career titles first (`orderForScoring`), and capped
 * (`fallbackScoreCap`). The rest keep their estimates and wait; on 21 October
 * 158 listed roles held one in a chosen field.
 */
async function fallbackScope(profile: Profile, ids: string[], cap: number): Promise<string[]> {
  const inFields = await chosenFieldsGate(profile);
  const rows: Array<{ id: string; title: string }> = [];
  for (const id of ids) {
    let title = "";
    try {
      title = (JSON.parse(await readFile(join(profile.rawDir, `${id}.json`), "utf8")) as { job_title?: string }).job_title ?? "";
    } catch {
      continue;
    }
    if (inFields(id, title)) rows.push({ id, title });
  }
  const kept = orderForScoring(rows).slice(0, cap);
  const first = rows.filter((r) => scoredFirst(r.title)).length;
  console.log(
    `ai-score [${profile.slug}]: fallback scope: ${rows.length} of ${ids.length} listed role(s) are in the fields the policy sends,` +
      ` ${first} of them early-career, scored first; ${kept.length} this run (at most ${cap}); the rest wait for the next run or a sitting`,
  );
  return kept;
}

/** One block, as the model is shown it. */
interface BlockView {
  id: string;
  role: string;
  section: string;
  text: string;
  metrics: string[];
  tags: string[];
  /**
   * The block's dates as recorded. Not shown before 29 September 2026, and
   * gpt-4o-mini wrote an ended role as "(present)" on eleven sent resumes.
   */
  period: string;
  /**
   * The block's recorded `Stack:` line. Shown because it is evidence: six of
   * danny's blocks list PostgreSQL, Prisma or Supabase there and nowhere else,
   * and with it left out every data role on 28 September 2026 was scored as
   * "SQL not evidenced in the record".
   */
  stack: string[];
}

/**
 * The heading a block may sit under, in the words the layout uses.
 *
 * Guardrail 8 is stated forty lines above the blocks in RESUME_BODY, and on
 * 26 September 2026 a personal project running to "present" was filed under
 * EXPERIENCE twice in a row although its block said `section: projects`. So
 * the rule is now beside each block, and the door still refuses a placement
 * that ignores it.
 */
function headingFor(b: BlockView): string {
  if (b.section === "experience") return "EXPERIENCE (paid employment)";
  if (b.section === "projects" || b.section === "leadership") {
    return "PROJECTS only -- never EXPERIENCE, whatever its dates: unpaid, coursework or personal work";
  }
  return "none declared -- do not use this block on the resume";
}

/**
 * The rest of the record, shortened: enough to write one to three bullets from
 * each, without every block's every sentence on every resume request. Every
 * sentence shown is still verbatim, and the grounding check reads the whole
 * block either way.
 */
function describeBlocksBrief(blocks: BlockView[]): string {
  return blocks
    .map(
      (b) =>
        `id: ${b.id}\nrole: ${b.role}\nperiod: ${b.period || "(not recorded)"}\nsection: ${b.section}\nheading: ${headingFor(b)}\nverified sentences:\n` +
        b.metrics
          .slice(0, 3)
          .map((m) => `  - ${m}`)
          .join("\n") +
        (b.stack.length > 0 ? `\nstack (tools this block records as used): ${b.stack.join(", ")}` : ""),
    )
    .join("\n\n");
}

/**
 * Record on the evaluation which blocks the resume drew on. See
 * resume-evidence.ts for why it is what was used rather than what was handed.
 * Called wherever a resume body is accepted, before the letter, so the letter
 * and the resume rest on the same evidence: the arrangement
 * `citeMostRecentPaidRole` already made for one block.
 */
function recordResumeCitations(job: JobOpportunity, resume: string, index: ProfileIndex, blocks: BlockView[]): void {
  const result = resumeCitations(
    resume,
    job.source_of_truth_blocks,
    blocks.map((b) => b.id),
    index.blocks,
  );
  job.source_of_truth_blocks = result.ids;
  if (result.added.length > 0 || result.unattributed > 0) {
    console.log(
      `  ${job.id}: resume drew on ${result.added.length} block(s) the score had not cited` +
        (result.added.length > 0 ? ` (${result.added.join(", ")})` : "") +
        (result.unattributed > 0 ? `; ${result.unattributed} entr${result.unattributed === 1 ? "y" : "ies"} matched no single block` : ""),
    );
  }
}

function describeBlocks(blocks: BlockView[], full = true): string {
  return blocks
    .map(
      (b) =>
        `id: ${b.id}\nrole: ${b.role}\nperiod: ${b.period || "(not recorded)"}\nsection: ${b.section}\nheading: ${headingFor(b)}\nverified sentences:\n` +
        b.metrics.map((m) => `  - ${m}`).join("\n") +
        (b.stack.length > 0 ? `\nstack (tools this block records as used): ${b.stack.join(", ")}` : "") +
        `\ntags: ${b.tags.join(", ")}`,
    )
    .join("\n\n");
}

function describeAd(ad: RawAd, chars = MAX_AD_CHARS): string {
  return [
    `title: ${ad.job_title}`,
    `company: ${ad.company}`,
    `location: ${ad.location}`,
    `salary as advertised: ${ad.salary_range ?? "not stated"}`,
    "",
    "advertisement:",
    ad.body.slice(0, MAX_AD_CHARS),
  ].join("\n");
}

/** The person's standing facts, restated for a prompt. Never inferred. */
/**
 * The Core Skills section of USER.md, the only source for a resume's SKILLS.
 * Set once per run in main. Before this the model was told to list "verified
 * tags" and printed "customer-facing" and "api-integration" to employers.
 */
let CORE_SKILLS = "";

/**
 * USER.md and its blocks, for the document checks in land/document-quality.ts.
 * Set once in runAiScoring, beside CORE_SKILLS, so a letter or resume can be
 * checked the moment it comes back and asked for again rather than dropped.
 */
let DOC_CTX: DocumentContext | null = null;

/**
 * What employers have done with this profile's past applications, as the block
 * appended to every scoring request, and its digest. Empty when there are too
 * few outcomes to say anything, so the request is then exactly as before. Set
 * once in runAiScoring from `outcome-lessons.json`. See outcome-lessons.ts.
 */
let LESSONS: { text: string; digest: string } = { text: "", digest: "" };

/** `ad` is set for a resume request, so the summary is offered only where it fits the role. */
function describeProfile(index: ProfileIndex, ad?: RawAd): string {
  const role = ad === undefined ? null : classifyRole(ad.job_title, ad.company, ad.body ?? "");
  const education =
    role === null || DOC_CTX === null
      ? index.resumeEducation
      : resumeEducationFor(
          DOC_CTX.sot,
          { family: role.family?.id ?? null, earlyCareer: role.earlyCareer },
          `${ad?.job_title ?? ""}\n${ad?.body ?? ""}`,
        );
  // The summary written for this role's family, else the general one on a
  // technical role, else the non-technical one (16 October 2026). With no ad,
  // the general one, as before.
  const summary =
    ad === undefined || role === null
      ? index.resumeSummary
      : resumeSummaryFor(index, {
          family: role.family?.id ?? null,
          technical: technicalSummaryFits(ad.job_title, ad.company, ad.body ?? ""),
        });
  return [
    CORE_SKILLS === "" ? "skills: NONE RECORDED." : `skills (the only source for the SKILLS section):\n${CORE_SKILLS}`,
    // Stated, because "how many years" is one of the commonest requirements in
    // an ad and a model with no date cannot answer it against a period ending
    // in "present". Without this the same run reported a two-and-a-half-year
    // tenure as unevidenced.
    `today's date: ${new Date().toISOString().slice(0, 10)}`,
    `name: ${index.name}`,
    `contact line, to be copied verbatim onto the resume: ${index.contactLine || "(none recorded)"}`,
    `target roles: ${[...index.targetRoleWords].join(", ") || "(none recorded)"}`,
    `seniority as they state it: ${index.seniority || "(not stated)"}`,
    summary === ""
      ? index.resumeSummary === "" && index.resumeSummaries.size === 0
        ? "professional summary: NONE RECORDED. Omit the section; do not compose one."
        : "professional summary: NOT FOR THIS ROLE. Omit the PROFESSIONAL SUMMARY section; do not compose one."
      : `recorded professional summary (tailor it as PROFESSIONAL SUMMARY says): ${summary}`,
    education.length === 0
      ? "education: NONE RECORDED. Omit the section."
      : `education lines, to be copied verbatim as the EDUCATION section with nothing added:\n${education.map((l) => `  ${l}`).join("\n")}`,
    index.education.length === 0
      ? ""
      : `academic record, evidence for judging fit only (never copy it onto the resume):\n${index.education.map((l) => `  ${l}`).join("\n")}`,
  ].join("\n");
}

interface ScoreReply {
  fitness_score?: number;
  gap_analysis?: string;
  ad_keywords_matched?: string[];
  ad_keywords_missing?: string[];
  source_of_truth_blocks?: string[];
  talking_points?: Array<{ pain_point?: string; evidence_block_id?: string; pitch?: string }>;
  score_breakdown?: {
    requirement_count?: number;
    matched_count?: number;
    keyword_score?: number;
    metric_score?: number;
    metric_rationale?: string;
  };
}

/**
 * The scoring answer, and only the scoring answer.
 *
 * The resume body and the letter used to be fields on this, and one request
 * asked for all three. That failed in a specific way worth recording, because
 * more tokens do not fix it: the local router resolves `auto/best-fast` to
 * whatever is free, it landed on a model that emits `reasoning_content` before
 * answering, and a three-part answer meant the reasoning plus the answer never
 * fit — refused at 8,000 tokens, at 16,000, and again with a third of the prompt
 * removed.
 *
 * Splitting it is also what `ai/instructions.ts` says to do in its own header:
 * "a model asked to do four things in one prompt does the first one well". The
 * instructions were written per step; the requests now are too.
 */
const SCORE_SCHEMA = `{
  "fitness_score": <integer 0-100>,
  "gap_analysis": "<one or two sentences>",
  "ad_keywords_matched": ["<term>"],
  "ad_keywords_missing": ["<term>"],
  "source_of_truth_blocks": ["<block id>"],
  "talking_points": [
    { "pain_point": "<what the ad needs>", "evidence_block_id": "<block id>", "pitch": "<the evidence, in the ad's words>" }
  ],
  "score_breakdown": {
    "requirement_count": <integer>,
    "matched_count": <integer>,
    "keyword_score": <number 0-60>,
    "metric_score": <number 0-40>,
    "metric_rationale": "<one or two sentences>"
  }
}`;

interface ResumeReply {
  resume_body?: string;
}

const RESUME_SCHEMA = `{
  "resume_body": "<the whole resume as one string, with real newlines>"
}`;

interface LetterReply {
  letter_shape?: string;
  letter_paragraphs?: string[];
  /** The research facts the letter's statements about the employer rest on. */
  fact_ids?: unknown;
  /** The fact the last paragraph closes on, or null. */
  close_fact_id?: unknown;
}

/**
 * The reply's shape, drawn out. `fact_ids` and `close_fact_id` are asked for on
 * every letter, researched or not: a letter with no research says `[]` and
 * `null`, and a letter that names a fact it was not given is asked for again.
 */
export function letterSchema(required: { shape: string; slots: number } | null): string {
  const cited = `  "fact_ids": ["<F1>", "<F2>"],
  "close_fact_id": "<F1, or null>"`;
  if (required === null) {
    return `{
  "letter_shape": "<direct-match | transferable | early-career | gap-forward>",
  "letter_paragraphs": ["<paragraph>", "<paragraph>"],
${cited}
}`;
  }
  // The exact number of entries, drawn out.
  //
  // Telling a model "exactly five paragraphs" in prose did not work twice
  // running: gpt-4o-mini chose `early-career`, was told in three separate places
  // that it takes five, and wrote four both times. Showing the shape of the
  // answer works where describing it did not, which is the same reason the rest
  // of these requests carry a JSON skeleton rather than a description of one.
  const slots = Array.from(
    { length: required.slots },
    (_unused, i) => `    "<paragraph ${String(i + 1)} of ${String(required.slots)}>"`,
  ).join(",\n");
  return `{
  "letter_shape": "${required.shape}",
  "letter_paragraphs": [
${slots}
  ],
${cited}
}`;
}

interface SlotReply {
  fitness_score?: number;
  gap_analysis?: string;
  ad_keywords_matched?: string[];
  ad_keywords_missing?: string[];
  source_of_truth_blocks?: string[];
  talking_points?: Array<{ pain_point?: string; evidence_block_id?: string; pitch?: string }>;
}

/** The second, separate call on the slot route: which reference fills which gap. */
interface SlotChoiceReply {
  letter_shape?: string;
  quotes?: Record<
    string,
    string | { ref?: string; text?: string; from?: string; block_id?: string }
  >;
}

const SLOT_CHOICE_SCHEMA = `{
  "letter_shape": "<direct-match | transferable | early-career | gap-forward>",
  "quotes": { "<slot name>": "<one reference, like B3 or A7>" }
}`;

/**
 * Three talking points, without inventing one.
 *
 * `land/evaluations.ts` requires exactly three, and a thin profile answering a
 * narrow ad will not produce three that genuinely answer it. `score.ts` solved
 * this years ago and its answer is the honest one: fill the remainder from the
 * profile's strongest available blocks and SAY, in the pain point itself, that
 * the ad asks nothing this block answers.
 *
 * The first version of this file did something different — it substituted
 * `availableBlocks[0].id` for any block id the model got wrong, and when there
 * were no usable points at all it wrote one whose pain point read "Role
 * requirements match verified experience". Both are fabrications: the first
 * attributes a pitch to a block that did not produce it, the second asserts a
 * match nothing established.
 */
function threeTalkingPoints(
  reply: { talking_points?: Array<{ pain_point?: string; evidence_block_id?: string; pitch?: string }> },
  blocks: BlockView[],
): { points: TalkingPoint[]; dropped: string[] } {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  // Every block id in this file starts `block:`, and a model that answers
  // `work-brightline-studio` has named the same block — measured, gpt-4o-mini
  // does it consistently. Accepting the bare form is resolving an identifier,
  // not repairing a claim: the block it points at is the one it named, and if
  // no block answers to either form it is still rejected.
  const resolveId = (raw: string): string | null => {
    if (byId.has(raw)) return raw;
    const prefixed = `block:${raw}`;
    return byId.has(prefixed) ? prefixed : null;
  };
  const dropped: string[] = [];
  const points: TalkingPoint[] = [];

  for (const raw of reply.talking_points ?? []) {
    if (points.length === 3) break;
    const id = resolveId(typeof raw.evidence_block_id === "string" ? raw.evidence_block_id.trim() : "") ?? "";
    const pitch = typeof raw.pitch === "string" ? raw.pitch.trim() : "";
    const pain = typeof raw.pain_point === "string" ? raw.pain_point.trim() : "";
    if (!byId.has(id)) {
      // Named rather than reassigned. A pitch whose block does not exist is a
      // pitch about nothing, and moving it onto a block that happens to be
      // available would attribute somebody's sentence to evidence that did not
      // produce it.
      dropped.push(
        `talking point cites ${String(raw.evidence_block_id ?? "no block")}, which is not an available block`,
      );
      continue;
    }
    if (pitch === "" || pain === "") {
      dropped.push(`talking point for ${id} has no pitch or no pain point`);
      continue;
    }
    points.push({ pain_point: pain, evidence_block_id: id, pitch });
  }

  // The shortfall, filled the way score.ts fills it and labelled the way it
  // labels it — but drawing on SENTENCES rather than on blocks.
  //
  // The door requires exactly three talking points, and the first version filled
  // the gap from unused blocks. A profile with one block therefore could never
  // land an evaluation at all: every role came back "the model gave no usable
  // answer", measured on a real account that had just been through the whole
  // sign-up, upload and transcribe flow and had exactly one job on its record.
  // That is every new person, on their first search.
  //
  // Three points from one block is honest when the block answers three things:
  // each cites a different verified sentence, and the pain point says plainly
  // that the ad asks nothing this one answers directly. What would not be honest
  // is repeating one sentence three times, so a sentence is used once.
  if (points.length < 3) {
    const usedBlocks = new Set(points.map((p) => p.evidence_block_id));
    const usedSentences = new Set(points.map((p) => p.pitch.trim()));
    const pool: Array<{ id: string; sentence: string; fresh: boolean }> = [];
    for (const block of blocks) {
      for (const sentence of [...block.metrics, block.role]) {
        const text = sentence.trim();
        if (text === "" || usedSentences.has(text)) continue;
        pool.push({ id: block.id, sentence: text, fresh: !usedBlocks.has(block.id) });
      }
    }
    // A block nothing has cited yet first, so three separate pieces of evidence
    // beat three sentences about one job wherever the profile has three.
    pool.sort((a, b) => Number(b.fresh) - Number(a.fresh));
    for (const candidate of pool) {
      if (points.length === 3) break;
      if (usedSentences.has(candidate.sentence)) continue;
      usedSentences.add(candidate.sentence);
      points.push({
        pain_point:
          "The ad states no requirement this answers directly; included as supporting evidence.",
        evidence_block_id: candidate.id,
        pitch: candidate.sentence,
      });
    }
    if (points.length < 3) {
      dropped.push(
        `only ${String(points.length)} talking point(s) could be supported: this profile has ` +
          `${String(blocks.length)} usable entr${blocks.length === 1 ? "y" : "ies"} and the record ` +
          "needs enough verified sentences for three",
      );
    }
  }

  return { points, dropped };
}

/** Every block id a talking point cites has to be in the audit trail. */
function auditTrail(declared: string[] | undefined, points: TalkingPoint[], blocks: BlockView[]): string[] {
  const valid = new Set(blocks.map((b) => b.id));
  const out = new Set<string>();
  for (const id of declared ?? []) if (valid.has(id)) out.add(id);
  for (const point of points) out.add(point.evidence_block_id);
  return [...out];
}

function clampScore(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.max(0, Math.min(100, n));
}

interface Prepared {
  entry: EvaluationEntry;
  letter: Record<string, unknown> | null;
  notes: string[];
}

/**
 * The label a run's model calls fall back to in `ai-usage.jsonl`.
 *
 * It follows the same order `runAiScoring` dispatches in: a prepare run is
 * `prepare`, a letters-only run is `letters`, a review run is `review`, a
 * standalone `--rewrite-failing` run is `rewrite` (it is not a score, whatever
 * else it is called), and everything else -- scoring and the resume and letter
 * written beside a score -- is `score`.
 *
 * **Nothing here files a call under `research` or `write`.** Those are the two
 * labels the daily ceiling counts (`spend.ts`), and a call may carry one only
 * where something asks `allows()` before making it. So the callers that are
 * gated claim them themselves with `withUsageStep`, around exactly the calls
 * they gate: research (`research/`), and every resume or letter written by
 * prepare or by a rewrite, a review's included (`underCeiling`). Since 21
 * October 2026 a review's rewrites are `write`, not `review`: they are writing,
 * and the ceiling counts writing. The reviewer's own calls stay `review`.
 *
 * Scoring files its resume under `score` on purpose: a scoring run that wrote
 * against the ceiling could spend the day's budget before the morning's
 * research and writing began, with nothing having asked first. Since 21
 * October 2026 it writes no letter on a host that prepares just in time
 * (`preparesJustInTime`): the autopilot sends only a letter written from
 * research, so the only letter path left on such a host outside `prepare` is
 * `--letters-only`, and that one writes under the ceiling as `write` too.
 *
 * `prepare` itself should never appear on a line: every paid call of a prepare
 * run is wrapped in its own label. One that is not shows up under `prepare`,
 * outside the ceiling and visible, rather than hiding under `review`.
 */
export function usageStepFor(options: Pick<AiScoreOptions, "lettersOnly" | "review" | "rewriteFailing" | "prepare">): string {
  if (options.prepare === true) return "prepare";
  if (options.lettersOnly === true) return "letters";
  if (options.review === true) return "review";
  if (options.rewriteFailing === true) return "rewrite";
  return "score";
}

/**
 * Whether this run's judgement is left to the operator's Claude Code session,
 * so that it spends nothing here. The one place that question is asked.
 *
 * Danny decided on 21 October 2026 that the key prepares each role's research,
 * resume and letter, and prepare's own bounded review, unattended and capped at
 * $5 a day, while his Claude Code session keeps the scoring. So this answers
 * for scoring, a standalone `--review` and `--letters-only`, and **never for
 * `--prepare`**: a prepare stopped here would leave every role's documents
 * old-style, and the autopilot sends none of those.
 *
 * The setting is `judgementBy` in config/seeker.json (12574ae), which falls
 * back to `modelAccess` when absent. It is read here and nowhere else in this
 * script: `runAiScoring` asks this function rather than the setting, so no
 * second early return can stop a prepare run on a host (the Pi) that leaves
 * scoring to the session while keeping `modelAccess: api-key` for the mailbox.
 */
export function judgementLeftToSession(
  options: Pick<AiScoreOptions, "prepare">,
  judgementBy: ModelAccess = CONFIG.judgementBy,
): boolean {
  if (options.prepare === true) return false;
  return judgementBy === "claude-code";
}

/**
 * Which instrument answers a fallback run, or null when this run is not one.
 *
 * Only a judgement run that the fallback reached: `--prepare` is never a
 * fallback (see `judgementLeftToSession`) and keeps writing on the key inside
 * the daily ceiling. `judgementFallbackTo: local-router` sends the rest to the
 * router even on a host with a key, which is the point: Danny asked on 23
 * October 2026 for the router to answer when his subscription is not.
 */
export function fallbackInstrument(
  route: JudgementRoute["route"],
  options: Pick<AiScoreOptions, "prepare">,
  fallbackTo: JudgementFallbackTo,
): JudgementFallbackTo | null {
  if (route !== "fallback" || options.prepare === true) return null;
  return fallbackTo;
}

/**
 * Which `claudeCli` step a run is, in the order `runAiScoring` dispatches:
 * preparing and letters are writing, a review is the review, `--rewrite-failing`
 * is a rewrite (which takes write's setting where it has none of its own), and
 * everything else is scoring. Research inside a prepare run has its own model
 * (`RESEARCHER`), and the rewrite and the answer inside any run theirs
 * (`REWRITER`, `ANSWERER`), resolved beside this.
 */
export function claudeCliStepFor(options: Pick<AiScoreOptions, "prepare" | "lettersOnly" | "review" | "rewriteFailing">): ClaudeCliStep {
  if (options.prepare === true || options.lettersOnly === true) return "write";
  if (options.review === true) return "review";
  if (options.rewriteFailing === true) return "rewrite";
  return "score";
}

/** The provider's review model: `SEEKER_REVIEW_MODEL`, else gpt-5.5. */
function reviewModel(): string {
  return (process.env.SEEKER_REVIEW_MODEL ?? "").trim() || "gpt-5.5";
}

/** What a score is asked against: the profile's index, the blocks the scorer is shown, and each block's own text. */
interface ScoringContext {
  index: ProfileIndex;
  blocks: BlockView[];
  /** Each block's text as USER.md holds it, by id, for the slot-filling route's verbatim checks. */
  blockText: Map<string, string>;
}

/**
 * Read what every request about this person is built from, and set the
 * module's copies of it (`CORE_SKILLS`, `DOC_CTX`, `POSITIONING`, `LESSONS`).
 * One reader for a run and for the measurement (`compareScores`), so the
 * measurement asks exactly what the route asks. Null, said and failed, for a
 * profile with nothing that may be written about.
 */
async function loadScoringContext(profile: Profile): Promise<ScoringContext | null> {
  const index = await loadProfileIndex(profile.sotPath);
  {
    const sot = await readFile(profile.sotPath, "utf8");
    const m = /^## Core Skills[^\n]*\n([\s\S]*?)(?=^## )/m.exec(sot);
    CORE_SKILLS = (m?.[1] ?? "").trim();
    DOC_CTX = documentContext(sot, index.blocks);
    POSITIONING = positioningNote(sot);
  }
  {
    // Refused outright for a profile with no mailbox, even when a file is on
    // disk: lessons built without the replies say "avoid" about everything.
    const loaded = await loadOutcomeLessons(dirname(profile.jobsDir), profile.slug);
    const lessons = loaded.file;
    const text = lessons === null ? "" : lessonsPrompt(lessons);
    LESSONS = { text, digest: text === "" || lessons === null ? "" : lessons.digest };
    console.log(
      loaded.refused !== null
        ? `ai-score [${profile.slug}]: no outcome lessons: ${loaded.refused}`
        : LESSONS.text === ""
          ? `ai-score [${profile.slug}]: no outcome lessons (run outcome-lessons; it needs ${MIN_DECIDED}+ known outcomes per group).`
          : `ai-score [${profile.slug}]: scoring with outcome lessons ${LESSONS.digest} (${lessons?.lessons.length ?? 0} lesson(s)).`,
    );
  }
  const rawBlocks = await loadBlocks(profile.sotPath);
  const blockText = new Map(rawBlocks.map((b) => [b.id, b.text]));

  // Only blocks that are available AND placed. An unplaced block cannot be put
  // under a heading, and `readiness.ts` reports that as a blocker for the same
  // reason: nothing knows what the block is. A block on USER.md's leave-off
  // line is never handed to the scorer or a writer either (16 October 2026):
  // the doors refuse a document citing it, so a score resting on it would
  // describe documents that can never be written.
  const blocks: BlockView[] = index.blocks
    .filter((b) => b.available && b.section !== null && !index.leaveOff.has(b.id))
    .map((b) => ({
      id: b.id,
      role: b.role,
      period: b.period,
      section: String(b.section),
      text: blockText.get(b.id) ?? b.text,
      metrics: b.metrics,
      tags: b.tags,
      stack: b.stack,
    }));

  if (blocks.length === 0) {
    console.error(
      `ai-score [${profile.slug}]: no available, placed blocks in USER.md. Nothing can be ` +
        "written about this person yet. Fill in the profile first — the Setup page says what is missing.",
    );
    process.exitCode = 1;
    return null;
  }
  return { index, blocks, blockText };
}

/**
 * Score a profile's queue with whatever model this host can reach.
 *
 * Exported because `score.ts` delegates to it: that keeps ONE step called
 * "score" for every caller — the nightly, the dashboard button, the desktop
 * app — and lets the instrument depend on what the host has rather than on the
 * caller knowing to ask for a different script. `scored_by` still records which
 * one answered, which is what makes the delegation safe.
 */
export async function runAiScoring(profile: Profile, options: AiScoreOptions): Promise<void> {
  // The measurement first, and on its own terms: it asks only the instruments
  // it names, on Danny's subscription for a listed profile, and writes no
  // score, so neither the session on duty nor the run's own route decides it.
  if (options.compareScore !== undefined) {
    await compareScores(profile, options);
    return;
  }
  // A host whose operator's Claude Code session does the judgement spends
  // nothing here, and says so in the words run-steps.ts reads as a skip: a
  // run that exits 0 having done nothing reads as a quiet night otherwise.
  // `score.ts` already writes estimates instead, which earn no document.
  // `--prepare` is never stopped here; see `judgementLeftToSession`.
  //
  // With `judgementFallbackMinutes` set, a session quiet for longer than that
  // hands the step back to the key (judgement-route.ts); a fallback score is
  // narrowed to the fields the policy sends, and capped (`fallbackScope`).
  const judgement = await judgementRoute(dirname(profile.jobsDir));
  if (judgementLeftToSession(options) && judgement.route === "session") {
    const what = options.review === true ? "the document review" : options.lettersOnly === true ? "cover letters" : "scoring";
    console.log(
      `skipped: ${what} is left to the operator's Claude Code session (${judgement.reason}); ` +
        "nothing was sent to a provider. Research and writing for the roles the autopilot will send are still prepared (--prepare), on the key or on the Claude CLI where it is configured.",
    );
    return;
  }
  // After the session, Danny's Claude subscription, through the CLI, for the
  // step this run is, where `claudeCli` sets a model for it and the profile is on
  // `claudeCliProfiles` (`claudeCliRoute` checks both). It answers before any
  // key or router, and it is how this run answers a quiet session where it is
  // configured: the fallback below is reached only where it is not. A session
  // on duty still spends nothing, above, CLI or not: two instruments scoring
  // one board is the mixing CLAUDE.md forbids.
  const cliStep = claudeCliStepFor(options);
  const cli = claudeCliRoute(profile.slug, cliStep);
  const fallbackTo = cli === null ? fallbackInstrument(judgement.route, options, CONFIG.judgementFallbackTo) : null;
  if (cli !== null) {
    console.log(
      `ai-score [${profile.slug}]: Claude answers through the CLI (claudeCli.${cliStep}: ${modelLabel(cli)})` +
        (judgement.route === "fallback" ? `: ${judgement.reason}` : ""),
    );
  } else if (fallbackTo !== null) {
    console.log(`ai-score [${profile.slug}]: ${fallbackTo === "local-router" ? "the router answers" : "the key answers"}: ${judgement.reason}`);
  }
  if (fallbackTo === "local-router" && routerRoute("judge") === null) {
    console.log(
      "skipped: the fallback is set to the router (judgementFallbackTo) and this host names none (SEEKER_FALLBACK_AI_URL); " +
        "nothing was sent to a provider.",
    );
    return;
  }
  // Whose calls these are, and which kind of run, for the usage record. Set here
  // rather than in main() so `score.ts` delegating in-process is metered too.
  setUsageContext({ profile: profile.slug, step: usageStepFor(options) });
  // The router is asked for its judgement model here (SEEKER_ROUTER_JUDGE_MODEL):
  // everything this script asks of it is a score, a letter or a resume.
  const router = fallbackTo === "local-router" ? routerRoute("judge") : null;
  const provider = router ?? resolveRoute(DEFAULT_MODEL, "judge");
  const route = cli ?? provider;
  if ("ok" in route) {
    console.error(`ai-score: ${describeFailure(route as AskFailure)}`);
    process.exitCode = 1;
    return;
  }

  // Each step on its own: the CLI where it is configured for this profile,
  // otherwise the route that step had before the CLI existed. When this run's
  // own route is the CLI and writing is not, the key writes if there is one,
  // and otherwise the CLI that answers this run does: it is the only route
  // there is, and `written_by` says which wrote.
  const keyed = "ok" in provider || provider.kind !== "api-key" ? null : provider;
  const keyWriter = keyed === null ? null : (writerRoute(keyed) ?? keyed);
  WRITER = claudeCliRoute(profile.slug, "write") ?? (route.kind === "claude-cli" ? keyWriter : writerRoute(route));
  RESUME_WRITER = options.rewriteFailing === true || options.review === true || options.prepare === true ? WRITER : null;
  RESEARCHER = claudeCliRoute(profile.slug, "research") ?? keyWriter;
  REVIEWER = claudeCliRoute(profile.slug, "review") ?? (keyed === null ? null : { ...keyed, model: reviewModel() });
  // A revision and the why-this-role answer on their own model and effort where
  // the CLI sets one (each takes write's where it has none), otherwise on the
  // writer, as they were.
  REWRITER = claudeCliRoute(profile.slug, "rewrite");
  ANSWERER = claudeCliRoute(profile.slug, "answer");
  PREPARES_JIT = preparesJustInTime(preparingRoute(profile.slug));
  SYNC_ROOT = dirname(profile.jobsDir);
  {
    const log = await readReviewLog(SYNC_ROOT);
    const resumeLessons = lessonsFromLog(log.entries, "resume", new Date());
    const letterLessons = lessonsFromLog(log.entries, "letter", new Date());
    REVIEW_LESSONS = { resume: resumeLessons.text, letter: letterLessons.text };
    const loaded = await loadExemplars(dirname(profile.sotPath));
    EXEMPLARS = loaded.exemplars;
    if (EXEMPLARS.length > 0 || loaded.skipped.length > 0) {
      console.log(
        `ai-score [${profile.slug}]: ${String(EXEMPLARS.length)} example document(s) of the standard` +
          (loaded.skipped.length === 0 ? "" : `; not read, no valid header: ${loaded.skipped.join(", ")}`),
      );
    }
    if (resumeLessons.text !== "" || letterLessons.text !== "") {
      console.log(
        `ai-score [${profile.slug}]: writing with reviewer lessons (resume ${resumeLessons.digest || "none"}, letter ${letterLessons.digest || "none"})`,
      );
    }
  }
  if (WRITER !== null) {
    console.log(
      `ai-score [${profile.slug}]: letters written with ${modelLabel(WRITER)}` +
        (RESUME_WRITER === null ? "" : `, and rewritten resumes with ${modelLabel(RESUME_WRITER)}`),
    );
  }
  for (const [what, own] of [["revisions", REWRITER], ["why-this-role answers", ANSWERER]] as const) {
    if (own !== null && (WRITER === null || instrumentName(own) !== instrumentName(WRITER))) {
      console.log(`ai-score [${profile.slug}]: ${what} written with ${modelLabel(own)}`);
    }
  }
  const mode: Mode = (options.mode ?? null) ?? (route.kind === "local-router" ? "slots" : "prose");
  console.log(
    `ai-score [${profile.slug}]: ${route.kind} (${route.model}), mode ${mode}` +
      (mode === "prose" && route.kind === "local-router"
        ? " — asking a small model for prose. Letters will be thinner than the template route's, and every guardrail still applies."
        : ""),
  );

  const context = await loadScoringContext(profile);
  if (context === null) return;
  const { index, blocks, blockText } = context;

  if (options.prepare === true) {
    await prepareDocuments(profile, options, route, index, blocks);
    return;
  }
  if (options.lettersOnly === true) {
    await writeMissingLetters(profile, options, route, index, blocks);
    return;
  }
  if (options.review === true) {
    await reviewWaiting(profile, options, route, index, blocks);
    return;
  }

  if (options.rewriteFailing === true) {
    // Its stop line is printed inside; the exit code is set here, where the run
    // is its own (review M9). A stop that is a fault (the CLI not signed in or
    // not installed, a refused key) fails the run, as on every other path; the
    // ceiling and Claude's limit do not. The review and prepare call the same
    // function and judge its stop themselves.
    const { stopped } = await rewriteFailingDocuments(profile, options, route, index, blocks);
    if (stopped !== null && !stopsCleanly(stopped)) process.exitCode = 1;
    return;
  }

  const listed = await workList(profile, options);
  // A fallback narrows the list it built to the fields the policy sends. Roles
  // named by id are not narrowed: a person named them (make-application, a
  // pasted role), and narrowing would print "nothing to evaluate" for the one
  // role they asked about (final review A, finding 9).
  const ids =
    judgement.route === "fallback" && options.ids.length === 0 ? await fallbackScope(profile, listed, fallbackScoreCap(route)) : listed;
  if (ids.length === 0) {
    console.log(`ai-score [${profile.slug}]: nothing to evaluate`);
    return;
  }
  console.log(`ai-score [${profile.slug}]: ${ids.length} role(s) to evaluate`);

  const prepared: Prepared[] = [];
  const skipped: string[] = [];
  // Claude's usage limit, or a CLI that cannot answer: every later role would
  // meet it too, so the run stops there and lands what it has.
  let stopped: AskFailure | null = null;
  let reached = 0;

  for (const id of ids) {
    reached += 1;
    // Refusals are counted per role (`refusedFor`).
    claudeCliRole(id);
    const ad = await readAd(profile, id);
    if (ad === null) {
      skipped.push(`${id}: no raw ad on disk`);
      continue;
    }

    const result =
      mode === "prose"
        ? await scoreWithProse(route, ad, index, blocks)
        : await scoreWithSlots(route, ad, index, blocks, blockText);

    if (result === null) {
      skipped.push(`${id}: the model gave no usable answer`);
      continue;
    }
    if ("problem" in result) {
      if (cliStops(result)) {
        stopped = result;
        break;
      }
      skipped.push(`${id}: ${describeFailure(result)}`);
      continue;
    }
    prepared.push(result);
    console.log(
      `  ${id} -> ${result.entry.job.fitness_score}` +
        (result.entry.resume === undefined ? "" : ", resume") +
        (result.letter === null ? "" : ", letter") +
        (result.notes.length > 0 ? ` (${result.notes.join("; ")})` : ""),
    );
  }
  if (stopped !== null) {
    console.log(`ai-score [${profile.slug}]: ${await stopLine(stopped, ids.length - reached + 1)}`);
    if (!stopsCleanly(stopped)) process.exitCode = 1;
  }

  if (options.dryRun) {
    console.log(
      `ai-score [${profile.slug}]: DRY RUN — ${prepared.length} would be written, ` +
        `${skipped.length} skipped. Nothing was written.`,
    );
    for (const line of skipped) console.log(`  skipped ${line}`);
    return;
  }

  // Check each entry alone before landing, so one bad entry costs one role
  // rather than the whole run. The door re-checks everything that survives.
  const good: EvaluationEntry[] = [];
  for (const item of prepared) {
    const problems = await inspectBatch(profile, [item.entry]);
    if (problems.length > 0) {
      skipped.push(`${item.entry.job.id}: refused — ${problems.join("; ")}`);
      item.letter = null;
      continue;
    }
    good.push(item.entry);
  }

  if (good.length > 0) {
    try {
      const landed = await landEvaluations(profile, good);
      for (const line of landed.lines) console.log(line);
    } catch (err: unknown) {
      if (err instanceof BatchRefused) {
        console.error(`ai-score: the batch was refused and nothing was written:\n${err.message}`);
        process.exitCode = 1;
        return;
      }
      throw err;
    }
  }

  // Guardrail 5 over each letter, alone, before any of them land.
  //
  // The evaluations above already do this, for the reason their comment gives:
  // one bad entry should cost one role rather than the whole run. Letters had no
  // equivalent, and the consequences compounded in two directions. Downstream,
  // `landCoverLetters` refuses the *batch*, and the catch below writes none of
  // them — so a single bad letter cost every letter that night. Further
  // downstream, any letter that did land carrying a number outside USER.md made
  // `validate` exit 1, and `pi-daily.sh` stops the profile on that exit code
  // before the autopilot runs. Measured on the live Pi on 22 September 2026:
  // eight such letters, nothing sent, and the same eight rewritten every night.
  //
  // The rule is exactly the door's and `validate`'s (land/letter-numbers.ts):
  // figures the record states as fact, plus figures already in that ad's own
  // title, and in a sentence naming the employer only the title's. A model
  // writing "the 2027 Graduate Program at ASIC"
  // is quoting the employer; one writing "0-3 years' experience" from the ad's
  // body is stating a requirement as though it were a fact about the candidate,
  // and that stays refused.
  interface LetterDraft {
    paragraphs?: unknown;
  }
  const sotForLetters = await readFile(profile.sotPath, "utf8");
  const letters: Record<string, unknown>[] = [];
  for (const item of prepared) {
    if (item.letter === null) continue;
    if (!good.some((g) => g.job.id === item.entry.job.id)) continue;

    const draft = item.letter as LetterDraft;
    const paragraphs = Array.isArray(draft.paragraphs)
      ? draft.paragraphs.filter((p): p is string => typeof p === "string")
      : [];
    const offending = letterNumberFault(item.letter, paragraphs, item.entry.job, sotForLetters, index);
    if (offending !== undefined) {
      skipped.push(
        `${item.entry.job.id}: letter refused — ${offending}. The evaluation stands; the role ` +
          `waits for a letter rather than losing its score.`,
      );
      continue;
    }
    letters.push(item.letter as Record<string, unknown>);
  }
  if (letters.length > 0) {
    try {
      const landed = await landCoverLetters(profile, letters);
      for (const line of landed.lines) console.log(line);
    } catch (err: unknown) {
      if (err instanceof BatchRefused) {
        // The evaluations are already on disk and are correct. A refused letter
        // batch is not a reason to unwrite them, and the roles simply have no
        // letter — which the autopilot already handles by name, as
        // `skipped_no_letter`, and which resolves on the next run.
        console.error(`ai-score: the letters were refused and none were written:\n${err.message}`);
        process.exitCode = 1;
      } else {
        throw err;
      }
    }
  }

  console.log(
    `ai-score [${profile.slug}]: ${good.length} evaluation(s), ${letters.length} letter(s), ` +
      `${skipped.length} skipped`,
  );
  for (const line of skipped) console.log(`  skipped ${line}`);
}

/**
 * Letters for roles that earned one and have none.
 *
 * The autopilot records `skipped_no_letter` and waits; nothing wrote the
 * letter on the next night, because `ai-score` only ever worked on unscored
 * ids. Those roles come first here, then every other evaluation at or above
 * the letter threshold with no letter, capped, with a third of the batch kept
 * for roles only a person can send (16 October 2026).
 *
 * Every letter still lands through `landCoverLetters` with the same numbers
 * check and the same refusals. A refused letter is reported and the role
 * waits; nothing here repairs prose.
 *
 * Since 21 October 2026 the apply cycles no longer run this: on a host that
 * prepares just in time the autopilot sends only a letter written from the
 * role's research, which `--prepare` writes. A person's own request still
 * reaches it (the role page's letter button, or `--letters-only` run by hand;
 * `write_letters` left the dashboard's steps on 22 October 2026),
 * and on such a host every letter here is written under the daily ceiling.
 */
async function writeMissingLetters(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<void> {
  const cap = options.limit && options.limit > 0 ? options.limit : 25;
  const syncRoot = dirname(profile.jobsDir);

  let files: string[];
  try {
    files = (await readdir(profile.jobsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    files = [];
  }
  let letters: Set<string>;
  try {
    letters = new Set((await readdir(join(syncRoot, "cover-letters"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));
  } catch {
    letters = new Set();
  }
  const waiting = await skippedIds(join(syncRoot, "apply-runs"), "skipped_no_letter");
  const sent = await ledgerJobIds(syncRoot);
  const sendable = await sendableIds(syncRoot);
  const wanted = new Set(options.ids);

  const candidates: Array<{ id: string; job: JobOpportunity; score: number }> = [];
  for (const file of files) {
    const id = file.slice(0, -5);
    if (letters.has(id) || sent.has(id) || (wanted.size > 0 && !wanted.has(id))) continue;
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    if (!wantsLetter(job, CONFIG.coverLetterThreshold)) continue;
    candidates.push({ id, job, score: job.fitness_score as number });
  }
  // The roles the autopilot could act on today come first, then the policy's
  // family order, then score. But a role only a person can send is not "no
  // application behind it": on 16 October 2026 the strongest graduate finance,
  // actuarial and data roles were all of that kind, and under this order they
  // waited behind every Quick Apply role for a letter. So a third of each batch
  // is kept for them (withShare), still written and landed below like any other.
  const { policy } = await loadPolicy(profile.slug);
  const familyRank = (job: JobOpportunity): number =>
    fieldRank(classifyRole(job.job_title ?? "", job.company ?? "").family?.id ?? null, policy.onlyFamilies);
  candidates.sort(
    (a, b) =>
      Number(waiting.has(b.id)) - Number(waiting.has(a.id)) ||
      Number(sendable.has(b.id)) - Number(sendable.has(a.id)) ||
      familyRank(a.job) - familyRank(b.job) ||
      b.score - a.score,
  );
  const linkOut = await linkOutIds(syncRoot);
  const byPerson = (c: { id: string; job: JobOpportunity }): boolean =>
    !waiting.has(c.id) && !sendable.has(c.id) && needsAPerson(c.job.url ?? "", c.id, linkOut);
  const chosen = withShare(candidates, byPerson, cap, HANDOVER_LETTER_SHARE);
  console.log(
    `ai-score [${profile.slug}]: letters-only, ${candidates.length} unsent role(s) at or above ${CONFIG.coverLetterThreshold} with no letter` +
      ` (${[...waiting].filter((id) => candidates.some((c) => c.id === id)).length} the autopilot waited on, ` +
      `${candidates.filter((c) => sendable.has(c.id)).length} quick-apply and live, ` +
      `${candidates.filter(byPerson).length} only a person can send); writing ${chosen.length}, ` +
      `${chosen.filter(byPerson).length} of them for a person to send`,
  );
  if (chosen.length === 0) return;

  const sotForLetters = await readFile(profile.sotPath, "utf8");
  const drafts: Record<string, unknown>[] = [];
  const skipped: string[] = [];
  // On a host that prepares just in time every letter here is writing, and is
  // written under the daily ceiling on research and writing like any other
  // (`underCeiling`): the role page's letter button and `--letters-only` run by
  // hand still reach this, and no letter path may spend outside the
  // ceiling. The first refusal stops the run. On any other host it writes as it
  // always did. A letter on Danny's subscription is asked of no ceiling (it
  // costs no dollars), and its own limit stops the run on any host.
  const gated = PREPARES_JIT;
  let stopped: AskFailure | null = null;
  let reached = 0;
  for (const { id, job } of chosen) {
    reached += 1;
    claudeCliRole(id);
    const ad = await readAd(profile, id);
    if (ad === null) {
      skipped.push(`${id}: no raw ad on disk`);
      continue;
    }
    citeMostRecentPaidRole(job, index);
    // The research this role's documents are written from, where there is any,
    // as a writer may read it (research/for-writers.ts).
    const research = forWritersOrNull(await loadResearchNotes(syncRoot, id));
    const ask = (avoid: string | null): Promise<LetterAnswer | AskFailure> =>
      gated
        ? underCeiling("letter", () => requestLetter(route, ad, index, blocks, job, null, avoid, research))
        : requestLetter(route, ad, index, blocks, job, null, avoid, research);
    const first = await ask(null);
    if (isAskFailure(first)) {
      if ((gated || cliStops(first)) && stopsTheRun(first)) {
        stopped = first;
        break;
      }
      skipped.push(`${id}: ${refusedFor(first) ? describeFailure(first) : "the model gave no usable letter"}`);
      continue;
    }
    let answer: LetterAnswer = first;
    const resume = await readFile(join(profile.resumesDir, `${id}.txt`), "utf8").catch(() => undefined);
    const build = (a: LetterAnswer) =>
      buildLetterRecord({
        ad,
        index,
        score: job.fitness_score,
        shape: a.shape,
        paragraphs: a.paragraphs,
        blocks: job.source_of_truth_blocks,
        instrument: instrumentName(writerFor(route)),
        resume,
        missing: job.ad_keywords_missing,
        research,
        factIds: a.factIds,
        closeFactId: a.closeFactId,
      });
    let built = build(answer);
    // Asked again with the reasons, never repaired, as on the scoring route.
    // Twice: on 1 October 2026 a third of the letters failed their one retry
    // on a different fault from the first, and each answer is a fresh one
    // through every check.
    const reasons: string[] = [];
    // A refused retry ends the role, and its line names the refusal rather
    // than the fault of the answer before it (re-review 3 Minor 3).
    let refused: AskFailure | null = null;
    for (let attempt = 0; attempt < 2 && built.record === null && built.notes.length > 0; attempt += 1) {
      reasons.push(...built.notes);
      const again = await ask([...new Set(reasons)].join("; "));
      if (isAskFailure(again)) {
        if ((gated || cliStops(again)) && stopsTheRun(again)) stopped = again;
        else if (refusedFor(again)) refused = again;
        break;
      }
      answer = again;
      built = build(again);
    }
    if (stopped !== null) break;
    if (refused !== null) {
      skipped.push(`${id}: ${describeFailure(refused)}`);
      continue;
    }
    if (built.record === null) {
      skipped.push(`${id}: ${built.notes.join("; ") || "no letter built"}`);
      continue;
    }
    const offending = letterNumberFault(built.record, answer.paragraphs, job, sotForLetters, index);
    if (offending !== undefined) {
      skipped.push(`${id}: letter refused — ${offending}`);
      continue;
    }
    // Landed one at a time, as it is written: a run that waits for the whole
    // batch keeps every letter from an autopilot already running, and one
    // refusal at the door would discard the other fifty-nine.
    try {
      const landed = await landCoverLetters(profile, [built.record]);
      for (const line of landed.lines) console.log(line);
      drafts.push(built.record);
    } catch (err: unknown) {
      if (err instanceof BatchRefused) {
        skipped.push(`${id}: refused at the door: ${err.message.split("\n").join(" ")}`);
      } else {
        throw err;
      }
    }
  }

  console.log(`ai-score [${profile.slug}]: ${drafts.length} letter(s) written, ${skipped.length} skipped`);
  for (const line of skipped) console.log(`  skipped ${line}`);
  if (stopped !== null) {
    console.log(`ai-score [${profile.slug}]: ${await stopLine(stopped, chosen.length - reached + 1)}`);
    if (!stopsCleanly(stopped)) process.exitCode = 1;
  }
}

/** How `rewriteFailingDocuments` ended. */
interface RewriteResult {
  /** The first refusal from the daily ceiling, or a stop like it; nothing was asked after it. */
  stopped: AskFailure | null;
  /**
   * The roles whose rewrite the API refused (`refusedFor`), each with its
   * refusal. Each ended there, so a review that asked for the rewrite ends the
   * role too, rather than reading it again and asking for the same document
   * (re-review 3 Important 1, 23 October 2026).
   */
  refused: ReadonlyMap<string, AskFailure>;
}

/**
 * `--rewrite-failing`: fresh documents for roles whose resume or letter fails a
 * rule the doors now enforce.
 *
 * The autopilot skips such a role (`skipped_quality`), and nothing else would
 * ever write it again, because every other path here works on roles with no
 * document. So this finds them: every model-scored role not yet sent, at or
 * above the tailoring threshold, whose resume on disk fails resume-quality.ts,
 * document-quality.ts or the headline rule, and every one at or above the letter
 * threshold whose generated letter fails document-quality.ts or the tells.
 *
 * It rewrites, it does not repair. The old document is discarded whole and the
 * model is asked for a new one with the reasons named -- the arrangement the
 * letter retry already has -- and the new one lands through the same doors as
 * anything else. The score is not asked for again: re-rolling a score to get a
 * different number is the move CLAUDE.md forbids, and nothing here needs one.
 * Letters the operator edited are theirs and are left alone.
 *
 * Since 21 October 2026 every resume and letter written here is written under
 * the daily ceiling on research and writing (`underCeiling`), whoever asked for
 * it -- a person, the reviewer, or prepare -- and from the role's research
 * notes where it has any, so a role prepared just in time stays fresh after a
 * review's revision. The first write the ceiling refuses stops the run; what
 * was already written still lands, and the result says the rest wait.
 *
 * Every document written here is the rewrite step's (`asRewrite`): on
 * `claudeCli.rewrite`'s model and effort where the CLI sets one, else write's,
 * else the writer as before, and recorded under it.
 */
async function rewriteFailingDocuments(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<RewriteResult> {
  return asRewrite(() => rewriteWithWriter(profile, options, route, index, blocks));
}

/** `rewriteFailingDocuments`, on the writers in force. */
async function rewriteWithWriter(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<RewriteResult> {
  const cap = options.limit && options.limit > 0 ? options.limit : 50;
  const syncRoot = dirname(profile.jobsDir);
  const sotText = await readFile(profile.sotPath, "utf8");

  const sent = await ledgerJobIds(syncRoot);
  const sendable = await sendableIds(syncRoot);
  const waiting = await skippedIds(join(syncRoot, "apply-runs"), "skipped_quality");
  const edited = await editedLetters(syncRoot);

  const wanted = new Set(options.ids ?? []);
  const files = (await readdir(profile.jobsDir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
  const work: Array<{ id: string; job: JobOpportunity; resumeFaults: string[]; letterFaults: string[]; resumeText?: string }> = [];
  const leftOffScores: string[] = [];
  for (const file of files) {
    const id = file.slice(0, -5);
    if (sent.has(id) || (wanted.size > 0 && !wanted.has(id))) continue;
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    if (typeof job.fitness_score !== "number" || isEstimate(job.scored_by) || job.restricted) continue;
    if (job.fitness_score < CONFIG.tailorThreshold) continue;

    let resumeFaults: string[] = [];
    let resumeText: string | undefined;
    try {
      const resume = await readFile(join(profile.resumesDir, `${id}.txt`), "utf8");
      resumeText = resume;
      // Judged as the door judges it: a resume written from research has its
      // summary held to the blocks its evaluation records it used.
      resumeFaults = resumeProblems(resume, index, `${job.job_title ?? ""} ${job.company ?? ""}`, freshOptionOf(job));
      const headline = headlineProblem(resume, sotText);
      if (headline !== null) resumeFaults.push(headline);
    } catch {
      resumeFaults = [];
    }

    let letterFaults: string[] = [];
    if (job.fitness_score >= CONFIG.coverLetterThreshold && !edited.has(id)) {
      try {
        const letter = JSON.parse(await readFile(join(syncRoot, "cover-letters", `${id}.json`), "utf8")) as {
          paragraphs?: string[];
          greeting?: string;
          sign_off?: string;
          source_of_truth_blocks?: string[];
        };
        const paragraphs = letter.paragraphs ?? [];
        const leftOff = DOC_CTX === null ? null : leftOffProblem(paragraphs.join("\n\n"), DOC_CTX);
        letterFaults = [
          ...(DOC_CTX === null
            ? []
            : letterDocumentProblems(paragraphs, DOC_CTX, `${job.job_title ?? ""} ${job.company ?? ""}`, {
                resume: resumeText,
                missing: job.ad_keywords_missing,
                title: job.job_title,
                employer: job.company,
                cited: Array.isArray(letter.source_of_truth_blocks) ? letter.source_of_truth_blocks : [],
                framing: { greeting: letter.greeting, signOff: letter.sign_off },
              })),
          ...findBlockingTells(paragraphs.join("\n\n")).map(describeTell),
          ...(leftOff === null ? [] : [leftOff]),
        ];
      } catch {
        letterFaults = [];
      }
    }
    // A reviewer's feedback asks for a rewrite of a named role's documents even
    // when they pass every check; it is the reason the model is given.
    if (wanted.has(id)) {
      const feedback = options.feedback?.trim() ?? "";
      const onResume = options.feedbackByDocument?.resume ?? (options.feedbackOn !== "letter" ? feedback : "");
      const onLetter = options.feedbackByDocument?.letter ?? (options.feedbackOn !== "resume" ? feedback : "");
      if (onResume.trim() !== "") resumeFaults.push(`a reviewer asked for this: ${onResume.trim()}`);
      if (onLetter.trim() !== "" && job.fitness_score >= CONFIG.coverLetterThreshold && !edited.has(id)) {
        letterFaults.push(`a reviewer asked for this: ${onLetter.trim()}`);
      }
      const known = new Set(blocks.map((b) => b.id));
      for (const extra of options.extraBlocks?.[id] ?? []) {
        if (known.has(extra) && !job.source_of_truth_blocks.includes(extra)) job.source_of_truth_blocks.push(extra);
      }
      // The send loop's own refusals, which the doors above may not have found
      // (a printed third page). A letter fault where the letter is the
      // person's own is theirs to fix, as with the doors' faults.
      for (const fault of options.sendFaults?.[id] ?? []) {
        if (fault.startsWith("letter ")) {
          if (job.fitness_score >= CONFIG.coverLetterThreshold && !edited.has(id)) {
            letterFaults.push(`the autopilot would not send it: ${fault.slice("letter ".length)}`);
          }
        } else {
          resumeFaults.push(`the autopilot would not send it: ${fault.replace(/^resume /, "")}`);
        }
      }
    }
    if (resumeFaults.length === 0 && letterFaults.length === 0) continue;
    // A block put on the leave-off list after this role was scored: the
    // rewritten documents are never handed it, so it leaves the citations. If
    // a talking point rests on it, the door would refuse the evaluation however
    // good a new resume (validate.ts requires a talking point's block to be
    // cited), so the resume is named and left for scoring again rather than
    // paid for twice. A letter lands on its own citations and is still rewritten.
    const restsOnLeftOff = job.talking_points.filter((p) => index.leaveOff.has(p.evidence_block_id));
    if (restsOnLeftOff.length > 0 && resumeFaults.length > 0) {
      leftOffScores.push(`${id} (${[...new Set(restsOnLeftOff.map((p) => p.evidence_block_id))].join(", ")})`);
      resumeFaults = [];
      if (letterFaults.length === 0) continue;
    }
    job.source_of_truth_blocks = job.source_of_truth_blocks.filter((cited) => !index.leaveOff.has(cited));
    work.push({ id, job, resumeFaults, letterFaults, resumeText });
  }
  // The roles the last run reached and skipped for these faults come first:
  // the next run reaches them again.
  work.sort(
    (a, b) =>
      Number(waiting.has(b.id)) - Number(waiting.has(a.id)) ||
      Number(sendable.has(b.id)) - Number(sendable.has(a.id)) ||
      (b.job.fitness_score as number) - (a.job.fitness_score as number),
  );
  const chosen = work.slice(0, cap);
  if (leftOffScores.length > 0) {
    console.log(
      `ai-score [${profile.slug}]: ${leftOffScores.length} role(s) left alone because a talking point rests on a ` +
        `block on the leave-off list; score them again: ${leftOffScores.slice(0, 10).join(", ")}` +
        (leftOffScores.length > 10 ? ", ..." : ""),
    );
  }
  console.log(
    `ai-score [${profile.slug}]: rewrite-failing, ${work.length} unsent role(s) with a failing document ` +
      `(${work.filter((w) => w.resumeFaults.length > 0).length} resumes, ${work.filter((w) => w.letterFaults.length > 0).length} letters, ` +
      `${work.filter((w) => waiting.has(w.id)).length} the autopilot skipped); rewriting ${chosen.length}`,
  );

  const evaluations: EvaluationEntry[] = [];
  const letters: Record<string, unknown>[] = [];
  const skipped: string[] = [];
  // Which attempt passed the checks, per document: [first, second, neither].
  // Printed by --dry-run, which is how two writer models are compared on the
  // same roles without landing anything.
  const tally = { resume: [0, 0, 0], letter: [0, 0, 0] };
  // The first refusal from the daily ceiling. Nothing more is asked for after
  // it; what was already written still lands below.
  let stopped: AskFailure | null = null;
  const refused = new Map<string, AskFailure>();
  let reached = 0;
  roles: for (const { id, job, resumeFaults, letterFaults, resumeText } of chosen) {
    reached += 1;
    // The role in hand already when a review or prepare asks for this, which
    // leaves it the role it was (`claudeCliRole`).
    claudeCliRole(id);
    const ad = await readAd(profile, id);
    if (ad === null) {
      skipped.push(`${id}: no raw ad on disk`);
      continue;
    }
    citeMostRecentPaidRole(job, index);
    // The resume the letter will be sent with, and the evaluation it goes with:
    // the rewritten ones when there are.
    let letterResume = resumeText;
    let letterJob: JobOpportunity = job;
    // The research this role's documents are written from, where there is any,
    // as a writer may read it (research/for-writers.ts): the quotes the notes
    // cite and the blocks they say to lead with.
    const research = forWritersOrNull(await loadResearchNotes(syncRoot, id));

    if (resumeFaults.length > 0) {
      let reason = resumeFaults.join("; ");
      let resume: string | null = null;
      let accepted: JobOpportunity = job;
      // A resume written from notes says so, with their digest and the
      // standard it was written to; one written from none carries neither, so
      // it is never mistaken for one written just in time. The door checks the
      // digest against the notes on file, and holds a fresh summary to the
      // blocks the resume used, so both are set before it is asked.
      const stamped: JobOpportunity = { ...job };
      if (research !== null) {
        stamped.research_digest = research.digest;
        stamped.documents_standard = DOCUMENT_STANDARD;
      } else {
        delete stamped.research_digest;
        delete stamped.documents_standard;
      }
      // Every check the door makes, numbers and placement included, so a
      // rounded figure ("over 13,000") is named and asked about again rather
      // than costing the role its rewrite.
      for (let attempt = 0; attempt < 2 && resume === null; attempt++) {
        const body = await underCeiling("resume", () => requestResume(route, ad, index, blocks, stamped, reason, research));
        if (typeof body !== "string") {
          if (stopsTheRun(body)) {
            stopped = body;
            break roles;
          }
          // A refusal ends the role, its letter included: nothing more is
          // asked for a refused role in the run (`refusedFor`). Each failing
          // document passed neither time.
          if (refusedFor(body)) {
            refused.set(id, body);
            (tally.resume[2] as number) += 1;
            if (letterFaults.length > 0) (tally.letter[2] as number) += 1;
            skipped.push(`${id}: ${describeFailure(body)}`);
            continue roles;
          }
          break;
        }
        const candidate = withTargetTitle(body, ad, index);
        // The citations this resume draws on are recorded before the door is
        // asked (a fresh summary is held to them), on a copy, so a refused
        // answer's blocks do not stay on the evaluation.
        const trial = withResumeCitations(stamped, candidate, index, blocks);
        const problems = (await inspectBatch(profile, [{ job: trial, resume: candidate }])).map((p) =>
          p.replace(`${id}: `, ""),
        );
        if (problems.length === 0) {
          resume = candidate;
          accepted = trial;
          (tally.resume[attempt] as number) += 1;
        } else reason = problems.join("; ");
      }
      if (resume === null) (tally.resume[2] as number) += 1;
      if (resume === null) skipped.push(`${id}: resume still failing after two fresh answers: ${reason}`);
      else {
        if (RESUME_WRITER !== null) accepted.resume_written_by = instrumentName(RESUME_WRITER);
        else delete accepted.resume_written_by;
        evaluations.push({ job: accepted, resume });
        letterResume = resume;
        letterJob = accepted;
      }
    }

    if (letterFaults.length > 0) {
      let reason = letterFaults.join("; ");
      let record: Record<string, unknown> | null = null;
      for (let attempt = 0; attempt < 2 && record === null; attempt++) {
        const answer = await underCeiling("letter", () => requestLetter(route, ad, index, blocks, letterJob, null, reason, research));
        if (isAskFailure(answer)) {
          if (stopsTheRun(answer)) {
            stopped = answer;
            break roles;
          }
          // Refused, it is named as refused: no letter was written to fail.
          if (refusedFor(answer)) {
            refused.set(id, answer);
            (tally.letter[2] as number) += 1;
            skipped.push(`${id}: ${describeFailure(answer)}`);
            continue roles;
          }
          break;
        }
        const built = buildLetterRecord({
          ad,
          index,
          score: letterJob.fitness_score,
          shape: answer.shape,
          paragraphs: answer.paragraphs,
          blocks: letterJob.source_of_truth_blocks,
          instrument: instrumentName(writerFor(route)),
          resume: letterResume,
          missing: letterJob.ad_keywords_missing,
          research,
          factIds: answer.factIds,
          closeFactId: answer.closeFactId,
        });
        const offending = letterNumberFault(built.record, answer.paragraphs, letterJob, sotText, index);
        if (built.record !== null && offending === undefined) {
          record = built.record;
          (tally.letter[attempt] as number) += 1;
        } else reason = offending ?? built.notes.join("; ");
      }
      if (record === null) (tally.letter[2] as number) += 1;
      if (record === null) skipped.push(`${id}: letter still failing after two fresh answers: ${reason}`);
      else letters.push(record);
    }
  }

  console.log(
    `ai-score [${profile.slug}]: writer ${instrumentName(writerFor(route))}: resumes (${instrumentName(resumeWriterFor(route))}) passed first/second/neither ` +
      `${tally.resume.join("/")}, letters ${tally.letter.join("/")}`,
  );
  if (stopped !== null) {
    console.log(`ai-score [${profile.slug}]: ${await stopLine(stopped, chosen.length - reached + 1)}`);
  }
  if (options.dryRun) {
    for (const line of skipped) console.log(`  not passed ${line}`);
    console.log(`ai-score [${profile.slug}]: --dry-run, nothing landed.`);
    return { stopped, refused };
  }

  // Each lands alone, so one refusal costs one role rather than the night.
  let resumesWritten = 0;
  for (const entry of evaluations) {
    try {
      const landed = await landEvaluations(profile, [entry], { keepEvaluation: true });
      for (const line of landed.lines) console.log(line);
      resumesWritten += 1;
    } catch (err: unknown) {
      if (!(err instanceof BatchRefused)) throw err;
      skipped.push(`${entry.job.id}: resume refused at the door — ${err.message}`);
    }
  }
  let lettersWritten = 0;
  for (const record of letters) {
    try {
      const landed = await landCoverLetters(profile, [record]);
      for (const line of landed.lines) console.log(line);
      lettersWritten += 1;
    } catch (err: unknown) {
      if (!(err instanceof BatchRefused)) throw err;
      skipped.push(`${String(record.id)}: letter refused at the door — ${err.message}`);
    }
  }
  console.log(
    `ai-score [${profile.slug}]: rewrote ${resumesWritten} resume(s) and ${lettersWritten} letter(s), ${skipped.length} not rewritten. ` +
      "Render the resumes again before the autopilot runs: it will not send a PDF older than its text.",
  );
  for (const line of skipped) console.log(`  skipped ${line}`);
  return { stopped, refused };
}

/** What the reviewer is, and what it reads, for one run. */
interface ReviewSetup {
  syncRoot: string;
  /**
   * `REVIEWER`: the CLI's review model or the key's. Null only for a prepare
   * run whose documents are for a person to send, which asks nobody.
   */
  reviewer: ModelRoute | null;
  known: ReadonlySet<string>;
  /**
   * Roles whose letter carries the person's own edits (cover-letter-edits.json).
   * The letter is theirs and is never rewritten; a revision asked of one is
   * left for them.
   */
  edited: ReadonlySet<string>;
  /** `document-review-attempts.json`, kept current as roles are reviewed. */
  attempts: ReviewAttempts;
}

/** How one role's review ended. */
type ReviewResult =
  | { kind: "approved"; outcome: string }
  /** Judged and not approved: recorded against the documents' digest. */
  | { kind: "unapproved"; outcome: string }
  /** Never judged (the reviewer did not answer), so nothing is recorded. */
  | { kind: "transient"; outcome: string }
  /** Answered with no verdict: recorded against the documents for today only (`no_verdict_on`). */
  | { kind: "no_verdict"; outcome: string }
  /** A revision the API refused: that role's failure, recorded against the documents for today only (`refused_on`). */
  | { kind: "refused"; outcome: string }
  /** A revision the daily ceiling would not pay for: recorded against the documents for today only (`deferred_on`). */
  | { kind: "stopped"; outcome: string; failure: AskFailure };

/** Reviews per role per run, at most. */
const REVIEW_ROUNDS = 3;

/** How long a review run (or a prepare run, which reviews) may keep beginning roles. */
function reviewMinutes(): number {
  return Number(process.env.REVIEW_MAX_MINUTES ?? "25") || 25;
}

async function reviewSetup(syncRoot: string, reviewer: ModelRoute | null, blocks: BlockView[]): Promise<ReviewSetup> {
  return {
    syncRoot,
    reviewer,
    known: new Set(blocks.map((b) => b.id)),
    edited: await editedLetters(syncRoot),
    attempts: await readAttempts(syncRoot),
  };
}

/**
 * Step 5f: read the documents the autopilot is waiting on, and approve or revise them.
 *
 * The work list is the newest autopilot run's `skipped_unreviewed` roles: the
 * ones it would have sent had they been reviewed, after every other gate. So
 * this never re-derives eligibility and never reviews a role nothing would
 * send. Explicit ids review those roles instead, and also retry one already
 * given up on. On a host that prepares just in time the list holds only roles
 * whose documents are fresh (`research/fresh.ts`): the reviewer reads only
 * what the autopilot would send.
 *
 * A revision is a fresh document from the writer, through `rewriteFailingDocuments`
 * in this process (a child `score:ai` would be refused the model-run lock this
 * one holds), and through every door. Three reviews at most per role per run,
 * and a role that ends unapproved is recorded against its documents' digest
 * and left alone until they change. See apply/auto-review.ts and `reviewRole`.
 */
async function reviewWaiting(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<void> {
  const syncRoot = dirname(profile.jobsDir);
  const reviewer = REVIEWER;
  if (reviewer === null) {
    console.log(
      `ai-score [${profile.slug}]: review skipped: the reviewer needs a provider key, or Claude through the CLI ` +
        "(claudeCli.review). The built-in router chooses a small model per call, and a judge that changes every call is not a judge.",
    );
    return;
  }
  const setup = await reviewSetup(syncRoot, reviewer, blocks);
  const cap = options.limit !== undefined && options.limit > 0 ? options.limit : 8;

  const waiting = await skippedIds(join(syncRoot, "apply-runs"), "skipped_unreviewed");
  const explicit = options.ids.length > 0;
  const wanted = explicit ? new Set(options.ids) : waiting;
  const sent = await ledgerJobIds(syncRoot);
  // On a host that prepares just in time the autopilot sends only documents
  // written from current research (research/fresh.ts), so reading any others
  // pays the reviewer for documents nothing will send. A person naming a role
  // still has it read.
  const freshOnly = !explicit && PREPARES_JIT;
  let notFresh = 0;

  const work: Array<{ id: string; job: JobOpportunity }> = [];
  for (const id of wanted) {
    if (!/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id) || sent.has(id)) continue;
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    if (freshOnly && !(await freshDocuments(syncRoot, id, wantsLetter(job, CONFIG.coverLetterThreshold))).fresh) {
      notFresh += 1;
      continue;
    }
    const digest = await documentDigest(syncRoot, id);
    if (digest === null || reviewMatches(await readReviews(syncRoot), id, digest)) continue;
    if (!explicit && alreadyTried(setup.attempts, id, digest)) continue;
    work.push({ id, job });
  }
  // Software, data, actuarial and finance roles first, then by score. On the
  // first day the backlog was 382 roles at eight a cycle, and Danny's goal on
  // 7 October was actuarial and computer science roles; the highest scores
  // were retail and sales roles, which would otherwise be read first.
  // Since 15 October 2026 the order is the policy's own `onlyFamilies` order
  // (fieldRank), the same one the autopilot reads forms in, so the roles it
  // reaches first are the ones reviewed first. Danny's lists insurance and
  // finance ahead of data and software.
  // Since 16 October 2026 the rest of the autopilot's order follows too:
  // early-career first when the policy prefers it, then the newest day an ad
  // was first seen, then score (`firstSeenDay`).
  const { policy } = await loadPolicy(profile.slug);
  const placed = new Map(work.map(({ id, job }) => [id, classifyRole(job.job_title ?? "", job.company ?? "")]));
  const technical = (id: string): number => fieldRank(placed.get(id)?.family?.id ?? null, policy.onlyFamilies);
  const early = (id: string): number => (policy.preferEarlyCareer && placed.get(id)?.earlyCareer === true ? 1 : 0);
  const seen = (job: JobOpportunity): string => firstSeenDay(job.scraped_at ?? job.date_found);
  work.sort(
    (a, b) =>
      technical(a.id) - technical(b.id) ||
      early(b.id) - early(a.id) ||
      seen(b.job).localeCompare(seen(a.job)) ||
      (b.job.fitness_score ?? 0) - (a.job.fitness_score ?? 0),
  );
  const chosen = work.slice(0, cap);
  console.log(
    `ai-score [${profile.slug}]: review: ${String(wanted.size)} role(s) asked for, ${String(work.length)} to review ` +
      `(the rest approved, sent, or already tried on these documents` +
      (notFresh === 0 ? "" : `; ${String(notFresh)} written before research, which the next prepare writes again`) +
      `), reviewing ${String(chosen.length)} with ${reviewer.model}`,
  );

  // A time budget, because this runs inside units with a timeout and ahead of
  // the autopilot: a review that ran on would take the autopilot's hour with
  // it. A role is never cut off mid-review; the next one is simply not begun.
  const budgetMinutes = reviewMinutes();
  const startedAt = Date.now();
  let approved = 0;
  let unapproved = 0;
  for (const [i, { id, job }] of chosen.entries()) {
    if ((Date.now() - startedAt) / 60_000 >= budgetMinutes) {
      console.log(`  stopped after ${String(budgetMinutes)} minutes; the rest wait for the next run`);
      break;
    }
    claudeCliRole(id);
    const ad = await readAd(profile, id);
    if (ad === null) {
      console.log(`  ${id}: no raw ad on disk; not reviewed`);
      continue;
    }
    const result = await reviewRole(profile, options, route, index, blocks, setup, id, job, ad);
    console.log(`  ${id}: ${result.outcome}`);
    if (result.kind === "approved") approved += 1;
    else if (result.kind === "unapproved") unapproved += 1;
    else if (result.kind === "stopped") {
      // Every revision from here on would be refused the same way. Reviewing on
      // would spend the reviewer's calls on plans nothing can carry out today.
      // Claude's usage limit stops it the same way, and cleanly.
      console.log(`  ${await stopLine(result.failure, chosen.length - i)}`);
      if (!stopsCleanly(result.failure)) process.exitCode = 1;
      break;
    }
  }
  console.log(
    `ai-score [${profile.slug}]: review: approved ${String(approved)}, left for a person ${String(unapproved)}. ` +
      "Render resumes again before the autopilot runs: a rewritten resume has a stale PDF.",
  );
  console.log(`ai-score [${profile.slug}]: review: ${summariseLog((await readReviewLog(syncRoot)).entries, new Date())}`);
}

/**
 * Review one role's documents: up to three readings, revising through
 * `rewriteFailingDocuments` between them, and the outcome recorded.
 *
 * An approval is written to `document-reviews.json` against the digest of the
 * documents read. A role that ends unapproved is written to
 * `document-review-attempts.json` against the digest of the documents it ended
 * on, so it is not reviewed again until they change. A role whose revision the
 * daily ceiling refused is written there too, marked `deferred_on` today, and is
 * not reviewed again until tomorrow or until its documents change: the
 * reviewer would ask for the same revision and the ceiling would refuse it
 * again. A role whose review was paid for and gave no verdict (an answer cut
 * off at its length, empty, or not the verdict asked for) is written there too,
 * marked `no_verdict_on` today, and is not read again until tomorrow or until
 * its documents change: until 22 October 2026 it was recorded nowhere, and a
 * reviewer that ran out of room spent its whole budget on the same role every
 * cycle (final review A, finding 11). Since 29 October 2026 an answer that
 * would not parse is first asked for once more, as the next of the role's
 * rounds, naming why (`reviewReask`); only a second unreadable answer, or one
 * in the last round, ends there. A role whose revision the API refused
 * ends there, written there marked `refused_on` today, so it is not read again
 * and the same document asked for again (re-review 3 Important 1). A reviewer
 * that did not answer at all (the provider down, a dropped connection) is
 * recorded nowhere: nothing was learned, and the next run asks again.
 *
 * The reviewer's own calls are filed under `review`, outside the ceiling and
 * bounded by the rounds and the run's minutes. The revisions it asks for are
 * writing, and are filed and gated as writing (`underCeiling`).
 */
async function reviewRole(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
  setup: ReviewSetup,
  id: string,
  job: JobOpportunity,
  ad: RawAd,
): Promise<ReviewResult> {
  const { syncRoot, reviewer, known, edited, attempts } = setup;
  if (reviewer === null) return { kind: "transient", outcome: "nobody on this host can review these documents; they wait" };
  // `model:api-key:gpt-5.5` or `model:claude-cli:claude-opus-...`, as an
  // approval records it. Named when it is written, never before the reviewer
  // has answered: on the Claude CLI the model behind an alias is known only
  // from its answer (`instrumentName`).
  const reviewedBy = (): string => `model:${instrumentName(reviewer)}`;
  const history: string[] = [];
  let outcome = "";
  let transient = false;
  let noVerdict = false;
  let refusedRevision = false;
  let stopped: AskFailure | null = null;
  let rounds = 0;
  let lastProblems: ReviewProblem[] = [];
  // Why the last answer could not be read, for the one re-ask a role gets.
  let reask: string | null = null;
  let reasked = false;
  for (let round = 1; round <= REVIEW_ROUNDS; round++) {
    rounds = round;
    const digest = await documentDigest(syncRoot, id);
    const resume = await readFile(join(syncRoot, "resumes", `${id}.txt`), "utf8").catch(() => "");
    const letter = (await loadCoverLetter(syncRoot, id)) ?? "";
    if (digest === null || resume === "") {
      outcome = "no resume text";
      break;
    }
    const research = forWritersOrNull(await loadResearchNotes(syncRoot, id));
    const request = reviewRequest(ad, index, blocks, job, resume, letter, history, research);
    const reply = await withUsageStep("review", () =>
      askJson<ReviewReply>(reviewer, {
        system: REVIEW_SYSTEM,
        user: reask === null ? request : `${request}\n\n${reviewReask(reask)}`,
        maxTokens: 24_000,
        reasoningEffort: "medium",
      }),
    );
    reask = null;
    if (!reply.ok) {
      // Claude's usage limit, or a CLI that cannot answer: never judged, so
      // not recorded, and the run stops here rather than asking again for
      // every role after it.
      if (cliStops(reply)) return { kind: "stopped", outcome: `the reviewer did not answer: ${describeFailure(reply)}`, failure: reply };
      if (unanswered(reply) || stopsTheRun(reply)) {
        // Not recorded as an attempt: the documents were never judged.
        outcome = `the reviewer did not answer: ${describeFailure(reply)}`;
        transient = true;
        break;
      }
      // An answer that would not parse is asked for once more, now, naming why
      // (29 October 2026): a trailing comma or an answer cut off cost a role a
      // day. It takes the next of the role's three reviews, so it is a review
      // call like any other and the bound is unchanged; with none left, or
      // already asked once, the role ends as before. The second answer goes
      // through every branch here exactly as the first did.
      if (reply.problem === "unparseable" && !reasked && round < REVIEW_ROUNDS) {
        reasked = true;
        // The reason, without the answer's own opening words: a fresh answer is
        // asked for, not a repair of that one.
        reask = reply.detail.replace(/; it begins: [\s\S]*$/, "");
        console.log(`  ${id} round ${String(round)}: the answer could not be read (${describeFailure(reply)}); asked once more`);
        continue;
      }
      // Answered, paid for, and no verdict in it: recorded for today.
      outcome = `the reviewer gave no verdict (${describeFailure(reply)}); it is read again tomorrow`;
      noVerdict = true;
      break;
    }
    const checked = checkReview(reply.value, { resume, letter }, known);
    if (checked === null) {
      outcome = "the reviewer gave no verdict; it is read again tomorrow";
      noVerdict = true;
      break;
    }
    lastProblems = checked.problems;
    await appendReviewLog(syncRoot, {
      at: new Date().toISOString().slice(0, 10),
      id,
      round,
      verdict: checked.verdict,
      overruled: checked.overruled !== null,
      problems: checked.problems.map((p) => ({ document: p.document, kind: p.kind, quote: p.quote })),
      digest,
    });
    console.log(
      `  ${id} round ${String(round)}: ${checked.verdict}${checked.overruled === null ? "" : ` (${checked.overruled})`}, ` +
        `${String(checked.problems.length)} problem(s)` +
        (checked.dropped > 0 ? `, ${String(checked.dropped)} dropped as not in the document` : "") +
        `: ${checked.note}`,
    );
    for (const p of checked.problems) console.log(`    ${p.document} ${p.kind}: "${p.quote.slice(0, 140)}"`);

    if (checked.verdict === "approve") {
      // Re-read immediately before writing: a person may have reviewed meanwhile.
      const reviews = await readReviews(syncRoot);
      reviews[id] = {
        digest,
        reviewed_at: new Date().toISOString(),
        note: checked.note === "" ? "approved by the automatic reviewer" : checked.note,
        reviewer: reviewedBy(),
      };
      await writeFileAtomic(join(syncRoot, REVIEWS_FILE), `${JSON.stringify(reviews, null, 2)}\n`);
      outcome = "approved";
      break;
    }
    if (round === REVIEW_ROUNDS) {
      outcome = `not approved after ${String(REVIEW_ROUNDS)} reviews`;
      break;
    }
    if (typeof job.fitness_score !== "number" || job.fitness_score < CONFIG.tailorThreshold) {
      outcome = `scored ${String(job.fitness_score)}, under the tailoring threshold, so nothing here may rewrite its documents`;
      break;
    }
    const target = revisionTargets(checked);
    if (target === null) {
      outcome = "asked for a revision and named nothing to revise";
      break;
    }
    if (target !== "resume" && edited.has(id)) {
      outcome = "the letter carries your own edits, so nothing here may rewrite it: read the reviewer's points above and edit it yourself";
      break;
    }
    const onResume = target === "letter" ? "" : feedbackFor(checked, "resume");
    const onLetter = target === "resume" ? "" : feedbackFor(checked, "letter");
    history.push(
      `Round ${String(round)} asked: ` +
        [onResume === "" ? "" : `resume: ${onResume}`, onLetter === "" ? "" : `letter: ${onLetter}`]
          .filter((x) => x !== "")
          .join(" | "),
    );
    const rewrite = await rewriteFailingDocuments(
      profile,
      {
        ...options,
        ids: [id],
        limit: 1,
        dryRun: false,
        feedback: undefined,
        feedbackByDocument: { resume: onResume, letter: onLetter },
        extraBlocks: { [id]: checked.useBlocks },
      },
      route,
      index,
      blocks,
    );
    // The job's citations may have grown with the rewrite.
    try {
      Object.assign(job, JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity);
    } catch {
      // Kept as it was.
    }
    // The API refused a request the revision made: that role's failure, as
    // any refusal is (`refusedFor`). It ends here, whatever of the revision
    // landed, and is recorded for today saying it was refused. Read again, the
    // same document would be asked for again and refused again, and the
    // record would blame a door that never saw it (re-review 3 Important 1).
    const refusal = rewrite.refused.get(id);
    if (refusal !== undefined) {
      outcome = `the revision it asked for was refused: ${describeFailure(refusal)}`;
      refusedRevision = true;
      break;
    }
    if (rewrite.stopped !== null && (await documentDigest(syncRoot, id)) === digest) {
      stopped = rewrite.stopped;
      outcome =
        rewrite.stopped.problem === "usage_limit"
          ? "the revision it asked for waits: Claude's usage limit is reached"
          : rewrite.stopped.problem === "over_budget"
            ? "the revision it asked for waits: the daily ceiling on research and writing would not pay for it"
            : `the revision it asked for waits: ${describeFailure(rewrite.stopped)}`;
      break;
    }
    if ((await documentDigest(syncRoot, id)) === digest) {
      outcome = "the rewrite did not land (refused at the door twice)";
      break;
    }
  }

  if (outcome === "approved") {
    if (attempts[id] !== undefined) {
      delete attempts[id];
      await writeFileAtomic(join(syncRoot, ATTEMPTS_FILE), `${JSON.stringify(attempts, null, 2)}\n`);
    }
    return { kind: "approved", outcome };
  }
  if (transient) return { kind: "transient", outcome };
  if (noVerdict || refusedRevision) {
    // Recorded against these documents for today only, as a deferral is.
    const today = localDay(new Date());
    attempts[id] = {
      digest: (await documentDigest(syncRoot, id)) ?? "",
      rounds,
      at: new Date().toISOString(),
      reviewer: reviewedBy(),
      outcome,
      problems: lastProblems.map((p) => ({ document: p.document, kind: p.kind, quote: p.quote })),
      ...(refusedRevision ? { refused_on: today } : { no_verdict_on: today }),
    };
    await writeFileAtomic(join(syncRoot, ATTEMPTS_FILE), `${JSON.stringify(attempts, null, 2)}\n`);
    return refusedRevision ? { kind: "refused", outcome } : { kind: "no_verdict", outcome };
  }
  // Judged and not approved, or judged and its revision refused by the daily
  // ceiling. The second is recorded too, for the day only (`deferred_on`):
  // recorded nowhere, every later cycle that day paid the reviewer to read the
  // same documents and ask for the same revision the ceiling would refuse again.
  attempts[id] = {
    digest: (await documentDigest(syncRoot, id)) ?? "",
    rounds,
    at: new Date().toISOString(),
    reviewer: reviewedBy(),
    outcome,
    problems: lastProblems.map((p) => ({ document: p.document, kind: p.kind, quote: p.quote })),
    ...(stopped === null ? {} : { deferred_on: localDay(new Date()) }),
  };
  await writeFileAtomic(join(syncRoot, ATTEMPTS_FILE), `${JSON.stringify(attempts, null, 2)}\n`);
  if (stopped !== null) return { kind: "stopped", outcome, failure: stopped };
  return { kind: "unapproved", outcome };
}

// --- the daily ceiling, for writing ------------------------------------------------

/** What a paid call is, for asking the ceiling about it (`CALL_ESTIMATE_USD`). */
export type CeilingKind = keyof typeof CALL_ESTIMATE_USD;

function usd(amount: number): string {
  return amount.toFixed(2);
}

/** The refusal for a call with no profile on the usage context: it would be recorded under no profile's name. */
const NO_PROFILE: AskFailure = {
  ok: false,
  problem: "no_profile",
  detail: "research and writing are recorded against a profile and counted against the daily ceiling, and no profile is on the usage context",
};

/**
 * Why a call of this kind may not be made now, or null when it may.
 *
 * The ceiling is the host's (`spend.ts`): today's research and writing across
 * every profile, read fresh, because a reading taken earlier in the run is not
 * a stop. A call with no profile on the context is refused, and a record that
 * cannot be read, any profile's, refuses too: it is not a record of nothing
 * spent. This only asks; the call itself is asked about again, and reserved,
 * by the gate `underCeiling` sets (`claimUnderCeiling`).
 *
 * A call on Danny's subscription (`route` of kind `claude-cli`) is never
 * refused here: it costs no dollars, and a ceiling already spent by paid calls
 * must not stop it. Its own limit stops it instead (ai/claude-cli.ts).
 *
 * Exported for make-application, which asks it before scoring a role whose
 * score writes a first resume.
 */
export async function ceilingRefusal(kind: CeilingKind, route: Pick<ModelRoute, "kind"> | null = null): Promise<AskFailure | null> {
  if (route !== null && route.kind === "claude-cli") return null;
  if (currentUsageProfile() === null) return NO_PROFILE;
  let budget: WritingBudget;
  try {
    budget = await writingBudget(SYNC_DIR);
  } catch (err: unknown) {
    return { ok: false, problem: "over_budget", detail: err instanceof Error ? err.message : String(err) };
  }
  if (allows(budget, CALL_ESTIMATE_USD[kind])) return null;
  return { ok: false, problem: "over_budget", detail: overCeiling(budget, `a ${kind} call`, CALL_ESTIMATE_USD[kind]) };
}

/**
 * The gate for one attempt of a writing call: the ceiling asked, and the
 * attempt reserved at the most it may cost before it is sent, in one step
 * (`claimCall`). The id it returns is what the answer's line settles.
 */
async function claimUnderCeiling(kind: CeilingKind, attempt: GatedAttempt): Promise<AskFailure | { call: string }> {
  if (currentUsageProfile() === null) return NO_PROFILE;
  const claimed = await claimCall({ route: attempt.route, estimateUsd: CALL_ESTIMATE_USD[kind], maxCostUsd: attempt.maxCostUsd, what: `a ${kind} call` });
  return "refused" in claimed ? { ok: false, problem: "over_budget", detail: claimed.refused } : claimed;
}

/**
 * A resume or letter written under the ceiling: filed under `write`, and every
 * attempt the writer makes, its own retries included, asked about and reserved
 * before it is sent (`withAttemptGate`, `claimUnderCeiling`). What it returns
 * when the ceiling says no is the refusal, which the caller tells apart with
 * `stopsTheRun`.
 *
 * Exported for make-application, whose scoring of an estimate role writes a
 * tailored resume (the door requires one at or above the threshold), so the
 * whole of that step is writing and runs under this.
 */
export function underCeiling<T>(kind: "resume" | "letter" | "answer", work: () => Promise<T>): Promise<T> {
  return withUsageStep("write", () => withAttemptGate((attempt) => claimUnderCeiling(kind, attempt), work));
}

/** A failure after which nothing more can be paid for, or asked of Claude, in this run. */
function stopsTheRun(failure: AskFailure): boolean {
  return (
    failure.problem === "over_budget" ||
    failure.problem === "no_profile" ||
    failure.problem === "bad_key" ||
    failure.problem === "no_route" ||
    cliStops(failure)
  );
}

/**
 * The Claude CLI's own stops: its usage limit, a CLI that cannot answer on
 * this host (not installed, not signed in, or crashing every call:
 * `cli_failed`), and Claude not answering several calls in a row
 * (`claude_unavailable`). Every later call in the run would
 * meet the same, so a run stops on these wherever it meets them, including the
 * paths that skip a role for any other failure. A failure of one role's call
 * is not among them, and the run goes on: one timeout or overloaded answer is a
 * role that waits (`unanswered`), and one refusal (`request_refused`) is that
 * role's failure, recorded for the day.
 */
function cliStops(failure: AskFailure): boolean {
  return failure.problem === "usage_limit" || failure.problem === "cli_failed" || failure.problem === "claude_unavailable";
}

/**
 * A stop that is not a fault: the day's ceiling, Claude's usage limit, or
 * Claude not answering several calls in a row (an incident on Anthropic's
 * side). The run exits as a run that finished, and its roles wait for the
 * next one; any other stop is a fault somebody has to fix, and fails the run.
 */
function stopsCleanly(failure: AskFailure): boolean {
  return failure.problem === "over_budget" || failure.problem === "usage_limit" || failure.problem === "claude_unavailable";
}

/**
 * The API refused this request (`request_refused`): terminal for its role in
 * every loop that would ask again, the resume's, the letter's and the
 * why-this-role answer's (re-review 2 Important 1, 23 October 2026), and in a
 * review whose revision was refused (`RewriteResult.refused`, re-review 3
 * Important 1). Asked again inside the role, it is refused again. Prepare
 * records the role as failed for the day (`afterFailure`), the review records
 * it for the day (`refused_on`), and the other paths skip it and go on.
 *
 * Refusals are counted per role (the coordinator's ruling on re-review 3
 * Minor 1): each loop names the role it works on (`claudeCliRole`), and three
 * roles in a row that ended in a refusal, at any step, fail the run. An
 * answered call does not start the count again, since the refused step may be
 * a role's last; a role that ends without a refusal does.
 */
function refusedFor(failure: AskFailure): boolean {
  return failure.problem === "request_refused";
}

/** The provider did not answer: nothing was learned about the role, and it is tried at the next run. */
function unanswered(failure: AskFailure): boolean {
  return failure.problem === "request_failed" || failure.problem === "provider_error";
}

function isAskFailure(value: unknown): value is AskFailure {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false;
}

/** The line a run prints when the ceiling (or something like it) stopped it. */
async function stopLine(failure: AskFailure, waiting: number): Promise<string> {
  const wait = `${String(waiting)} role(s) wait`;
  if (failure.problem === "usage_limit" || failure.problem === "claude_unavailable") return `${failure.detail}; ${wait} for the next run`;
  if (failure.problem === "over_budget") {
    try {
      // Only for the ceiling's own refusal: a reservation that could not be
      // written, or a lock that could not be had, is said in its own words below.
      if (failure.detail.startsWith(CEILING_REFUSAL_START)) {
        const budget = await writingBudget(SYNC_DIR);
        return `today's research and writing budget is spent ($${usd(budget.spentUsd)} of $${usd(budget.ceilingUsd)}); ${wait}`;
      }
    } catch {
      // The record cannot be read; the refusal's own words say so, below.
    }
  }
  return `stopped: ${describeFailure(failure)}; ${wait}`;
}

// --- prepare: research, write and review just in time --------------------------------

/** How one role's preparation ended. Its kinds are `PrepareOutcome`. */
type PrepareResult =
  /** Its documents are approved, now or before. */
  | { kind: "approved"; outcome: string }
  /** Fresh documents for a person to send; nobody was asked to review them. */
  | { kind: "prepared"; outcome: string }
  /** Ended without approved documents: recorded, and not chosen again today. */
  | { kind: "failed"; outcome: string; notesDigest: string | null }
  /** Nothing was learned about the role (the provider did not answer, or it cannot be prepared from here); tried next run. */
  | { kind: "waits"; outcome: string }
  /** The ceiling, or something like it, stopped the run here. */
  | { kind: "stopped"; outcome: string; failure: AskFailure };

/** What one prepare run reads once and every role uses. */
interface PrepareRun {
  syncRoot: string;
  transport: ResearchTransport | undefined;
  /** USER.md's figures, as the letter door reads them (land/letter-numbers.ts). */
  /** USER.md as it stands, for the letter door's figures (land/letter-numbers.ts). */
  sot: string;
  sent: ReadonlySet<string>;
  review: ReviewSetup;
  progress: PrepareProgress | undefined;
}

/**
 * Which of a role's three prepared artefacts can be used as they stand, each
 * on its own, so a run stopped or refused partway pays next time only for what
 * is missing.
 *
 * Until 21 October 2026 this was one answer for all three: a role whose notes
 * and resume had landed and whose letter the ceiling refused paid for new notes
 * the next day, whose new digest made the landed resume stale, so it paid for
 * the resume again too, about $0.80 of a $5 day for nothing.
 */
type PreparedSteps = FreshSteps;

/**
 * What can be reused. The same check the autopilot's freshness gate makes
 * (`research/fresh.ts`), so a role prepare calls done is a role the send loop
 * calls fresh, and the other way round.
 */
function preparedSteps(
  syncRoot: string,
  job: JobOpportunity,
  ad: RawAd,
  needsLetter: boolean,
  edited: ReadonlySet<string>,
): Promise<PreparedSteps> {
  return freshSteps(syncRoot, job, ad, needsLetter, edited);
}

/**
 * `--prepare`: research, write and review the few roles the autopilot would
 * reach next, inside the daily ceiling on research and writing.
 *
 * Added 21 October 2026 (smarter applications, Part B). Writing used to follow
 * scoring: every role at or above the threshold got a resume and a letter, and
 * the reviewer read hundreds of them, at $60 to $87 a day. Spend now follows
 * sends: the roles are the ones `chooseForDocuments` says the autopilot would
 * reach, through the same local gates in the same order, or the roles named.
 *
 * For each role, in order:
 *
 *   1. what is known about the employer (`employer-facts/`, kept 30 days), else
 *      researched; then the role's notes, landed through `land/research-notes.ts`;
 *   2. a resume on the writer model from the notes, asked again once with the
 *      door's reasons, landed through `land/evaluations.ts` with the notes'
 *      digest and the current standard;
 *   3. where the role earns a letter, the letter, asked again up to twice with
 *      the reasons, landed through `land/cover-letters.ts`;
 *   4. unless the documents are for a person to send, the reviewer.
 *
 * Each of steps 1 to 3 is skipped when what it would make is already on file
 * and current (`preparedSteps`): a role whose documents are all fresh goes
 * straight to step 4, and one stopped partway pays next time only for what is
 * missing. Nothing is researched or written twice. Every research and writing call asks the
 * ceiling first, and the first refusal stops the run, saying how many roles
 * wait. A role that ends without approved documents (refused at a door, not
 * approved after three readings, or already given up on) is recorded in
 * `prepare-attempts.json` and is not chosen again today. Nothing here repairs a
 * refused document: each retry is a fresh answer through every check.
 *
 * Only where something can research and write for the profile
 * (`preparingRoute`): a provider key, whose web search research needs, or
 * Danny's subscription through the CLI where `claudeCli.research` and
 * `claudeCli.write` are set for a listed profile (23 October 2026). And only
 * for a profile an account owns, because `chooseForDocuments` does not look
 * and documents written for nobody are money spent on nobody.
 *
 * Research and writing on the CLI cost no dollars, so the ceiling is not asked
 * for them (`ceilingRefusal`) and its figures are not read when nothing in the
 * run spends against it. Claude's usage limit stops the run instead, cleanly,
 * as the ceiling does. The per-day and per-role bounds here are unchanged.
 */
async function prepareDocuments(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<void> {
  const tag = `ai-score [${profile.slug}]: prepare`;
  const syncRoot = dirname(profile.jobsDir);
  const researcher = RESEARCHER;
  if (!PREPARES_JIT || researcher === null) {
    console.log(
      `${tag} skipped: researching an employer needs a provider key and its web search, or Claude through the CLI ` +
        `(claudeCli.research and claudeCli.write, for a profile on claudeCliProfiles), and this host has ` +
        `${route.kind === "local-router" ? "the built-in model" : route.kind === "claude-cli" ? "the CLI for other steps only" : route.kind}. ` +
        "Nothing was researched or written.",
    );
    return;
  }
  if (options.forPerson !== true && REVIEWER === null) {
    console.log(
      `${tag} skipped: its documents are reviewed before they are sent, and the reviewer needs a provider key or ` +
        "Claude through the CLI (claudeCli.review). Nothing was researched or written.",
    );
    return;
  }

  let owned: boolean;
  try {
    owned = await isOwned(join(ROOT, "config", "users.json"), profile.slug);
  } catch (err: unknown) {
    console.error(`${tag}: could not check who owns "${profile.slug}": ${String(err)}. Nothing was researched or written.`);
    process.exitCode = 1;
    return;
  }
  if (!owned) {
    console.error(
      `${tag}: no account owns the profile "${profile.slug}". Nothing was researched or written: ` +
        "documents are prepared only for somebody who can see them and send them.",
    );
    process.exitCode = 3;
    return;
  }

  let ids: string[];
  if (options.ids.length > 0) {
    ids = [...new Set(options.ids)];
  } else {
    // Imported here rather than at the top: the autopilot module is large and
    // nothing else this script does needs it.
    const { chooseForDocuments, chooseOpenForDocuments } = await import("./apply/autopilot.js");
    const wanted = options.limit !== undefined && options.limit > 0 ? options.limit : undefined;
    // Each chosen role's ad is read first, and one closed or handed off is
    // replaced by the next (29 October 2026). A dry run reads no page and
    // remembers nothing.
    const open = options.dryRun
      ? null
      : await chooseOpenForDocuments({ profile, syncRoot, limit: wanted, readPage: options.seekPage ?? readSeekJobPage });
    const choice = open?.choice ?? (await chooseForDocuments({ profile, syncRoot }));
    ids = open !== null ? open.chosen.map((c) => c.id) : choice.chosen.slice(0, wanted ?? choice.chosen.length).map((c) => c.id);
    const passed = Object.entries(choice.skipped)
      .map(([why, n]) => `${why} ${String(n)}`)
      .join(", ");
    console.log(
      `${tag}: the autopilot can send ${String(choice.open)} more today; ${String(choice.waiting)} role(s) are ` +
        `already prepared and waiting to be sent; it would reach ${String(choice.chosen.length)} more role(s) next` +
        `${passed === "" ? "" : ` (passed over: ${passed})`}`,
    );
    // By name: a slot held by a role that will never go is otherwise a number
    // that looks like work waiting (2 November 2026).
    if (choice.waiting_ids.length > 0) console.log(`${tag}: waiting to be sent: ${choice.waiting_ids.join(", ")}`);
    for (const { candidate, why } of open?.gone ?? []) {
      console.log(
        `${tag}: ${candidate.id} (${candidate.company}, ${candidate.title}): ${why}, so nothing is researched or written for it; ` +
          `left out for ${String(NO_FORM_SKIP_DAYS)} days, as the autopilot leaves an ad with no form`,
      );
    }
    // Said, never passed over in silence: each holds its role and its employer.
    for (const id of choice.unreadable_packs) {
      console.log(`${tag}: the application record for ${id} could not be read; that role and its employer stay held until it reads again or is removed`);
    }
  }

  const roles = `${tag}: ${String(ids.length)} role(s)${ids.length === 0 ? "" : `: ${ids.join(", ")}`}.`;
  if ([researcher, writerFor(route), resumeWriterFor(route), rewriterFor(route), answererFor(route)].every((r) => r.kind === "claude-cli")) {
    // Nothing in this run spends dollars, so the day's figures are not read:
    // a record another account cannot read must not stop work that costs
    // nobody anything. Claude's own limit is what stops this run.
    console.log(`${roles} Research and writing on Claude through the CLI: no dollars, inside Claude's own usage limit.`);
  } else {
    let budget: WritingBudget;
    try {
      budget = await writingBudget(SYNC_DIR);
    } catch (err: unknown) {
      console.error(`${tag}: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
      return;
    }
    const perRole = CALL_ESTIMATE_USD.facts + CALL_ESTIMATE_USD.notes + CALL_ESTIMATE_USD.resume + CALL_ESTIMATE_USD.letter;
    console.log(
      `${roles} Research and writing today: ` +
        `$${usd(budget.spentUsd)} of $${usd(budget.ceilingUsd)} on this server. About $${usd(perRole)} a role before any revision, ` +
        `$${usd(perRole * ids.length)} for these.`,
    );
  }
  if (options.dryRun) {
    console.log(`${tag}: --dry-run, nothing was researched, written or reviewed, and no ad was read.`);
    return;
  }
  if (ids.length === 0) return;

  const run: PrepareRun = {
    syncRoot,
    transport: options.researchTransport,
    sot: await readFile(profile.sotPath, "utf8"),
    sent: await ledgerJobIds(syncRoot),
    review: await reviewSetup(syncRoot, REVIEWER, blocks),
    progress: options.progress,
  };
  const budgetMinutes = reviewMinutes();
  const startedAt = Date.now();
  const counts: Record<PrepareResult["kind"], number> = { approved: 0, prepared: 0, failed: 0, waits: 0, stopped: 0 };
  for (const [i, id] of ids.entries()) {
    // Never mid-role: a role begun is finished, the next is simply not begun.
    if ((Date.now() - startedAt) / 60_000 >= budgetMinutes) {
      console.log(`${tag}: stopped after ${String(budgetMinutes)} minutes; ${String(ids.length - i)} role(s) wait for the next run`);
      break;
    }
    claudeCliRole(id);
    const result = await prepareRole(profile, options, route, index, blocks, run, id);
    console.log(`  ${id}: ${result.outcome}`);
    run.progress?.ended?.(id, result.kind, result.kind === "stopped" ? `${result.outcome}: ${describeFailure(result.failure)}` : result.outcome);
    counts[result.kind] += 1;
    if (result.kind === "stopped") {
      console.log(`${tag}: ${await stopLine(result.failure, ids.length - i)}`);
      if (!stopsCleanly(result.failure)) process.exitCode = 1;
      break;
    }
    if (result.kind === "failed") {
      await recordPrepareAttempt(syncRoot, id, { day: localDay(new Date()), outcome: result.outcome, notes_digest: result.notesDigest });
    } else if (result.kind === "approved") {
      await clearPrepareAttempt(syncRoot, id, localDay(new Date()));
    }
  }
  console.log(
    `${tag}: ${String(counts.approved)} approved, ${String(counts.prepared)} prepared for a person to send, ` +
      `${String(counts.failed)} out for today, ${String(counts.waits)} waiting for the next run. ` +
      "Render resumes again before the autopilot runs: a new resume has no PDF yet.",
  );
}

/** One role, through the four steps. See `prepareDocuments`. */
async function prepareRole(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
  run: PrepareRun,
  id: string,
): Promise<PrepareResult> {
  const { syncRoot } = run;
  if (!isSafeNotesId(id)) return { kind: "waits", outcome: "not a job id; nothing done" };
  if (run.sent.has(id)) return { kind: "waits", outcome: "already sent; nothing done" };
  let job: JobOpportunity;
  try {
    job = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
  } catch {
    return { kind: "waits", outcome: "no evaluation on disk; it is scored before anything is written for it" };
  }
  if (isEstimate(job.scored_by)) {
    return { kind: "waits", outcome: `scored by an estimate (${job.scored_by ?? "unrecorded"}); a model scores it before anything is written` };
  }
  if (typeof job.fitness_score !== "number" || job.fitness_score < CONFIG.tailorThreshold) {
    return { kind: "waits", outcome: `scored ${String(job.fitness_score)}, under the tailoring threshold of ${String(CONFIG.tailorThreshold)}; nothing is written for it` };
  }
  if (job.restricted) return { kind: "waits", outcome: `reserved (${job.restricted.rule}); nothing is written for it` };
  const ad = await readAd(profile, id);
  if (ad === null) return { kind: "waits", outcome: "no raw ad on disk; nothing done" };

  // A score resting on a block now on the leave-off list: the door refuses any
  // evaluation whose talking point cites one, however good a new resume, so it
  // is named and left for scoring again rather than paid for twice. Out for the
  // day, so it does not hold a place every other role could use.
  const restsOnLeftOff = [
    ...new Set((job.talking_points ?? []).filter((p) => index.leaveOff.has(p.evidence_block_id)).map((p) => p.evidence_block_id)),
  ];
  if (restsOnLeftOff.length > 0) {
    return {
      kind: "failed",
      outcome: `a talking point rests on ${restsOnLeftOff.join(", ")}, which USER.md leaves off every document; score it again`,
      notesDigest: null,
    };
  }
  job.source_of_truth_blocks = (job.source_of_truth_blocks ?? []).filter((cited) => !index.leaveOff.has(cited));

  const needsLetter = wantsLetter(job, CONFIG.coverLetterThreshold);
  const steps = await preparedSteps(syncRoot, job, ad, needsLetter, run.review.edited);
  let notesDigest: string | null;
  if (steps.notes !== null && steps.missing === null) {
    console.log(`  ${id}: documents already written from its current research; nothing is researched or written again`);
    notesDigest = steps.notes.digest;
  } else {
    console.log(`  ${id}: ${steps.missing ?? "nothing missing"}; ${steps.notes === null ? "researching and writing" : "writing only what is missing"}`);
    const written = await writeFreshDocuments(profile, route, index, blocks, run, job, ad, needsLetter, steps);
    if (written.kind !== "written") return written;
    notesDigest = written.notesDigest;
  }

  if (options.forPerson === true) {
    return { kind: "prepared", outcome: "fresh documents for you to check and send; not reviewed" };
  }

  // The answer to a "why do you want this role" question, which the autopilot
  // may type on a SEEK Quick Apply form (Danny, 18 October 2026). Never for a
  // person to send: the button's output does not draft one. Before the review,
  // so a role approved and waiting to be sent is never left without one.
  const answered = await writeAnswerStep(profile, route, run, id, ad);
  if (answered !== null) return answered;

  // The send loop's own document rules, which the doors do not all make: the
  // printed page count, and a summary or skill USER.md no longer supports.
  // Documents they refuse would be prepared, approved and never sent, every
  // cycle, so they are rewritten here, under the ceiling, at most once a local
  // day; a role still refused is out until tomorrow.
  const refused = await refusedAtSend(profile, options, route, index, blocks, syncRoot, id, notesDigest);
  if (refused !== null) return refused;

  // Step 4. The reviewer honours its own record here, as it does for the
  // autopilot's list: documents it already gave up on are not read again until
  // they change, where a person naming a role with --review gets a retry.
  const digest = await documentDigest(syncRoot, id);
  if (digest === null) return { kind: "failed", outcome: "no resume text to review", notesDigest };
  if (reviewMatches(await readReviews(syncRoot), id, digest)) {
    return { kind: "approved", outcome: "these documents are already approved" };
  }
  if (alreadyTried(run.review.attempts, id, digest)) {
    const tried = run.review.attempts[id];
    return {
      kind: "failed",
      outcome:
        tried?.no_verdict_on !== undefined
          ? "the reviewer gave no verdict on these documents today; they are read again tomorrow"
          : tried?.refused_on !== undefined
            ? "the revision the reviewer asked for was refused today; these documents are read again tomorrow"
            : tried?.deferred_on === undefined
              ? "the reviewer already gave up on these documents; they are not reviewed again until they change"
              : "the revision the reviewer asked for waits for tomorrow's research and writing budget; these documents are not reviewed again today",
      notesDigest,
    };
  }
  let current: JobOpportunity = job;
  try {
    current = JSON.parse(await readFile(join(profile.jobsDir, `${id}.json`), "utf8")) as JobOpportunity;
  } catch {
    // Kept as it was read.
  }
  const reviewed = await reviewRole(profile, options, route, index, blocks, run.review, id, current, ad);
  switch (reviewed.kind) {
    case "approved":
      return { kind: "approved", outcome: "approved by the reviewer" };
    case "unapproved":
      return { kind: "failed", outcome: reviewed.outcome, notesDigest: (await loadResearchNotes(syncRoot, id))?.digest ?? notesDigest };
    case "transient":
      return { kind: "waits", outcome: reviewed.outcome };
    case "no_verdict":
    case "refused":
      return { kind: "failed", outcome: reviewed.outcome, notesDigest };
    case "stopped":
      return { kind: "stopped", outcome: reviewed.outcome, failure: reviewed.failure };
  }
}

/**
 * The send loop's document rules over a role's fresh documents, and one
 * rewrite a day when they refuse them. Null when nothing stands in the way of
 * the review; otherwise how the role's preparation ends.
 *
 * Added 21 October 2026. A fresh, approved role the send loop refused at every
 * run held one of the day's slots in `chooseForDocuments` for good: prepare
 * counted it as waiting, never chose it, and nothing else rewrote it. The rule
 * that refuses is the autopilot's own (`documentFaultsFor`, checked without
 * rendering), so what passes here passes there.
 *
 * The rewrite is recorded in `prepare-attempts.json` before it is made, with
 * the day, so a run stopped partway does not make a second one today, and a
 * role refused again later today is passed over until tomorrow. It goes
 * through `rewriteFailingDocuments`, every write under the ceiling and through
 * the doors, from the role's notes, so the documents stay fresh.
 */
async function refusedAtSend(
  profile: Profile,
  options: AiScoreOptions,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
  syncRoot: string,
  id: string,
  notesDigest: string | null,
): Promise<PrepareResult | null> {
  const { documentFaultsFor } = await import("./apply/autopilot.js");
  const faults = await documentFaultsFor(profile, syncRoot, id);
  if (faults.length === 0) return null;
  const today = localDay(new Date());
  if (rewroteForSendOn(await readPrepareAttempts(syncRoot), id, today)) {
    return {
      kind: "failed",
      outcome: `the autopilot would not send these documents (${faults.join("; ")}), and they were already rewritten once today`,
      notesDigest,
    };
  }
  await recordPrepareAttempt(syncRoot, id, {
    day: today,
    outcome: `the autopilot would not send these documents (${faults.join("; ")}); rewritten once today`,
    notes_digest: notesDigest,
    send_rewrite_day: today,
  });
  console.log(`  ${id}: the autopilot would not send these documents (${faults.join("; ")}); rewriting them, once today`);
  const rewrite = await rewriteFailingDocuments(
    profile,
    { ...options, ids: [id], limit: 1, dryRun: false, feedback: undefined, feedbackByDocument: undefined, extraBlocks: undefined, sendFaults: { [id]: faults } },
    route,
    index,
    blocks,
  );
  if (rewrite.stopped !== null) {
    return { kind: "stopped", outcome: "stopped before rewriting the documents the autopilot would not send", failure: rewrite.stopped };
  }
  // Refused: the role's failure for the day, named as a refusal, and nothing
  // more is asked for it, its review included (`refusedFor`).
  const refusal = rewrite.refused.get(id);
  if (refusal !== undefined) {
    return afterFailure(refusal, "rewriting the documents the autopilot would not send", notesDigest);
  }
  const still = await documentFaultsFor(profile, syncRoot, id);
  if (still.length > 0) {
    return { kind: "failed", outcome: `the autopilot would still not send these documents after one rewrite: ${still.join("; ")}`, notesDigest };
  }
  return null;
}

/**
 * Steps 1 to 3 for one role: research, the resume, the letter, each only where
 * `steps` says what is on file cannot be used. New notes mean a new digest, so
 * after them the resume and the letter are always written again.
 */
async function writeFreshDocuments(
  profile: Profile,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
  run: PrepareRun,
  job: JobOpportunity,
  ad: RawAd,
  needsLetter: boolean,
  steps: PreparedSteps,
): Promise<PrepareResult | { kind: "written"; notesDigest: string }> {
  const { syncRoot } = run;
  // The notes on the writer's model, as Task 7's client expects. The employer
  // on the research route (`RESEARCHER`): the key's writer, or the CLI's
  // research model where `claudeCli.research` is set.
  const writer = writerFor(route);
  const researcher = RESEARCHER ?? writer;

  // 1. The employer, then the role's notes, unless current notes are on file.
  // An employer there is nothing to research (a nameless advertiser, an
  // agency) is not looked up: its notes are argued from the advertisement alone.
  run.progress?.step?.(job.id, "research");
  let notes: RoleResearchNotes;
  if (steps.notes !== null) {
    notes = steps.notes;
    console.log(`  ${job.id}: the research notes on file are current; not researched again`);
  } else {
    let facts = await loadEmployerFacts(syncRoot, ad.company);
    if (facts === null && employerResearchable(ad.company, ad.body ?? "").researchable) {
      const refused = await ceilingRefusal("facts", researcher);
      if (refused !== null) return stoppedAt(refused, "researching the employer");
      const found = await researchEmployer(researcher, ad, run.transport?.deps, run.transport?.throttle ?? {});
      if (isAskFailure(found)) return afterFailure(found, "researching the employer", null);
      facts = found;
      await saveEmployerFacts(syncRoot, facts);
    }
    const input: NotesInput = {
      ad,
      job,
      facts,
      blocks: blocks.map((b) => ({ id: b.id, role: b.role, text: b.text })),
    };
    // A set of notes the door refuses is asked for once more, with its reasons
    // named, as a refused letter and resume are (24 October 2026: three of four
    // roles prepared that day died here for an id written without `block:` and
    // a figure copied out of the advertisement, and each was out for the day).
    // The first draft is discarded whole and nothing is written from it; the
    // second is a fresh answer through every check from the start, and is not
    // edited to fit. The ceiling is asked before each call, and a failure of
    // either call is handled as the first one's always was.
    const refusals: string[][] = [];
    let landed: RoleResearchNotes | null = null;
    for (let attempt = 0; attempt < 2 && landed === null; attempt++) {
      const refused = await ceilingRefusal("notes", writer);
      if (refused !== null) return stoppedAt(refused, "writing the research notes");
      const draft = await notesForRole(writer, attempt === 0 ? input : { ...input, refusedBecause: (refusals[0] ?? []).join("\n") });
      if (isAskFailure(draft)) return afterFailure(draft, "writing the research notes", null);
      try {
        landed = await landResearchNotes(profile, draft);
      } catch (err: unknown) {
        if (!(err instanceof BatchRefused)) throw err;
        refusals.push(refusalReasons(err));
        if (attempt === 0) console.log(`  ${job.id}: the research notes were refused at the door (${(refusals[0] ?? []).join("; ")}); asking once more`);
      }
    }
    if (landed === null) {
      return { kind: "failed", outcome: `the research notes were refused twice: ${refusals.map((reasons) => reasons.join("; ")).join("; ")}`, notesDigest: null };
    }
    notes = landed;
  }

  // What the writers are handed from the notes: the quotes they cite and the
  // blocks to lead with, never a sentence the notes model wrote
  // (research/for-writers.ts).
  const research = forWriters(notes);

  // 2. The resume, from the notes, unless one written from these notes is on file.
  run.progress?.step?.(job.id, "resume");
  const kept = steps.notes !== null && steps.notes.digest === notes.digest ? steps.resume : null;
  if (kept !== null) {
    console.log(`  ${job.id}: the resume on file was written from these notes; not written again`);
    return writeLetterStep(profile, route, index, blocks, run, job, ad, needsLetter, research, kept, steps.letter);
  }
  citeMostRecentPaidRole(job, index);
  const stamped: JobOpportunity = { ...job, research_digest: notes.digest, documents_standard: DOCUMENT_STANDARD };
  let resume: string | null = null;
  let accepted: JobOpportunity = stamped;
  let reason: string | null = null;
  for (let attempt = 0; attempt < 2 && resume === null; attempt++) {
    const refused = await ceilingRefusal("resume", resumeWriterFor(route));
    if (refused !== null) return stoppedAt(refused, "writing the resume");
    const body = await underCeiling("resume", () => requestResume(route, ad, index, blocks, stamped, reason, research));
    if (typeof body !== "string") {
      if (stopsTheRun(body) || unanswered(body) || refusedFor(body)) return afterFailure(body, "writing the resume", notes.digest);
      reason = `the writer gave no usable resume: ${describeFailure(body)}`;
      continue;
    }
    const candidate = withTargetTitle(body, ad, index);
    // Its citations recorded first, on a copy: a fresh summary is held to them.
    const trial = withResumeCitations(stamped, candidate, index, blocks);
    trial.resume_written_by = instrumentName(resumeWriterFor(route));
    const problems = (await inspectBatch(profile, [{ job: trial, resume: candidate }])).map((p) => p.replace(`${job.id}: `, ""));
    if (problems.length === 0) {
      resume = candidate;
      accepted = trial;
    } else reason = problems.join("; ");
  }
  if (resume === null) return { kind: "failed", outcome: `the resume was refused twice: ${reason ?? "no answer"}`, notesDigest: notes.digest };
  try {
    const landed = await landEvaluations(profile, [{ job: accepted, resume }], { keepEvaluation: true });
    for (const line of landed.lines) console.log(`  ${line}`);
  } catch (err: unknown) {
    if (!(err instanceof BatchRefused)) throw err;
    return { kind: "failed", outcome: `the resume was refused at the door: ${err.message.split("\n").join(" ")}`, notesDigest: notes.digest };
  }

  // 3. The letter. One already written from these notes is kept, as it was
  // before the resume was written again.
  const letterKept = steps.notes !== null && steps.notes.digest === notes.digest && steps.letter;
  return writeLetterStep(profile, route, index, blocks, run, accepted, ad, needsLetter, research, resume, letterKept);
}

/**
 * The reasons a door gave for refusing, one each, in its words: the bulleted
 * lines of a `BatchRefused` message (`landResearchNotes` writes one to a
 * reason), or the whole message when it has none. Read, never mended.
 */
function refusalReasons(err: BatchRefused): string[] {
  const lines = err.message.split(/\r?\n/);
  const bullets = lines.flatMap((line) => {
    const reason = /^\s*-\s+(\S.*?)\s*$/.exec(line)?.[1];
    return reason === undefined ? [] : [reason];
  });
  return bullets.length > 0 ? bullets : [lines.map((line) => line.trim()).filter((line) => line !== "").join(" ")];
}

/** The run stops here: the ceiling, or something like it, refused a call. */
function stoppedAt(failure: AskFailure, during: string): PrepareResult {
  return { kind: "stopped", outcome: `stopped before ${during}`, failure };
}

/** A failure from a call: the run stops, the role waits for the next run, or it counts as this role's failure. */
function afterFailure(failure: AskFailure, during: string, notesDigest: string | null): PrepareResult {
  if (stopsTheRun(failure)) return stoppedAt(failure, during);
  if (unanswered(failure)) return { kind: "waits", outcome: `${during}: the provider did not answer (${describeFailure(failure)}); tried again next run` };
  return { kind: "failed", outcome: `${during}: ${describeFailure(failure)}`, notesDigest };
}

/**
 * Step 3: the letter, where the role earns one, unless one written from these
 * notes is on file (`kept`). One the person edited is theirs and is never
 * written here.
 */
async function writeLetterStep(
  profile: Profile,
  route: ModelRoute,
  index: ProfileIndex,
  blocks: BlockView[],
  run: PrepareRun,
  accepted: JobOpportunity,
  ad: RawAd,
  needsLetter: boolean,
  research: WriterResearch,
  resume: string,
  kept: boolean,
): Promise<PrepareResult | { kind: "written"; notesDigest: string }> {
  if (!needsLetter || run.review.edited.has(accepted.id)) return { kind: "written", notesDigest: research.digest };
  run.progress?.step?.(accepted.id, "letter");
  if (kept) {
    console.log(`  ${accepted.id}: the letter on file was written from these notes; not written again`);
    return { kind: "written", notesDigest: research.digest };
  }
  let record: Record<string, unknown> | null = null;
  const reasons: string[] = [];
  for (let attempt = 0; attempt < 3 && record === null; attempt++) {
    const refused = await ceilingRefusal("letter", writerFor(route));
    if (refused !== null) return stoppedAt(refused, "writing the letter");
    const answer = await underCeiling("letter", () =>
      requestLetter(route, ad, index, blocks, accepted, null, reasons.length === 0 ? null : [...new Set(reasons)].join("; "), research),
    );
    if (isAskFailure(answer)) {
      if (stopsTheRun(answer) || unanswered(answer) || refusedFor(answer)) return afterFailure(answer, "writing the letter", research.digest);
      reasons.push(`the writer gave no usable letter: ${describeFailure(answer)}`);
      continue;
    }
    const built = buildLetterRecord({
      ad,
      index,
      score: accepted.fitness_score,
      shape: answer.shape,
      paragraphs: answer.paragraphs,
      blocks: accepted.source_of_truth_blocks,
      instrument: instrumentName(writerFor(route)),
      resume,
      missing: accepted.ad_keywords_missing,
      research,
      factIds: answer.factIds,
      closeFactId: answer.closeFactId,
    });
    const offending = built.record === null ? undefined : letterNumberFault(built.record, answer.paragraphs, accepted, run.sot, index);
    if (built.record !== null && offending === undefined) record = built.record;
    else reasons.push(offending ?? (built.notes.join("; ") || "no letter was built"));
  }
  if (record === null) {
    return { kind: "failed", outcome: `the letter was refused three times: ${[...new Set(reasons)].join("; ")}`, notesDigest: research.digest };
  }
  try {
    const landed = await landCoverLetters(profile, [record]);
    for (const line of landed.lines) console.log(`  ${line}`);
  } catch (err: unknown) {
    if (!(err instanceof BatchRefused)) throw err;
    return { kind: "failed", outcome: `the letter was refused at the door: ${err.message.split("\n").join(" ")}`, notesDigest: research.digest };
  }
  return { kind: "written", notesDigest: research.digest };
}

/**
 * The answer to "why do you want this role", for the autopilot to type on a
 * SEEK Quick Apply form, landed through land/form-answers.ts. Null when the
 * role's preparation goes on (written, kept, or not written and the question
 * stays with the person); otherwise how it ends.
 *
 * Written only where he recorded a `Motivation, for <family> roles:` line for
 * the role's family: with none, nothing composes a reason for him, and the
 * question waits for him. One answer written from the role's current notes is
 * kept, so a later run pays nothing for it. Under the ceiling as writing,
 * asked again once with the door's reasons, never repaired: an answer the
 * door refuses twice is not written, and the question stays with him, which
 * never makes the role's documents fail. A request the API refuses does
 * (the coordinator's ruling of 23 October 2026): it is the role's failure,
 * recorded for the day, so its documents are written but neither reviewed nor
 * sent today, and it is out until tomorrow (`refusedFor`).
 */
async function writeAnswerStep(profile: Profile, route: ModelRoute, run: PrepareRun, id: string, ad: RawAd): Promise<PrepareResult | null> {
  const sot = await readFile(profile.sotPath, "utf8");
  const family = classifyRole(ad.job_title, ad.company, ad.body).family?.id ?? null;
  const line = family === null ? undefined : motivationLines(sot).get(family);
  if (family === null || line === undefined) {
    console.log(`  ${id}: no reason recorded for ${family ?? "this kind of"} roles; a why-this-role question on its form stays with you`);
    return null;
  }
  const notes = await loadResearchNotes(run.syncRoot, id);
  if (notes === null) return null;
  const existing = await loadFormAnswer(run.syncRoot, id);
  if (existing !== null && existing.research_digest === notes.digest && (await formAnswerFaults(profile, existing)).length === 0) {
    console.log(`  ${id}: the why-this-role answer on file was written from these notes; not written again`);
    return null;
  }
  const facts = forWriters(notes).facts;
  const during = "writing the why-this-role answer";
  let reason: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const refused = await ceilingRefusal("answer", answererFor(route));
    if (refused !== null) return stoppedAt(refused, during);
    const reply = await underCeiling("answer", () => requestAnswer(route, ad, facts, line, reason));
    if (isAskFailure(reply)) {
      if (stopsTheRun(reply)) return stoppedAt(reply, during);
      // Refused: that role's failure, recorded for the day, and nothing more is
      // asked for it, its review included (`refusedFor`). Unlike an answer the
      // door refuses, this costs the role its day: see the header.
      if (refusedFor(reply)) return afterFailure(reply, during, notes.digest);
      // A provider that did not answer costs the answer, not the role: its
      // documents go on to the review, and the question waits for him.
      if (unanswered(reply)) {
        console.log(`  ${id}: ${during}: the provider did not answer (${describeFailure(reply)}); that question on its form stays with you`);
        return null;
      }
      reason = `the writer gave no usable answer: ${describeFailure(reply)}`;
      continue;
    }
    const unknown = reply.factIds.filter((fid) => !facts.some((f) => f.id === fid));
    if (unknown.length > 0) {
      reason = `fact_ids names facts you were not given (${unknown.join(", ")})`;
      continue;
    }
    const answer: FormAnswer = {
      id,
      kind: "why-this-role",
      answer: reply.answer.replace(/\s+/g, " ").trim(),
      family,
      motivation_line: line,
      employer_facts: facts.filter((f) => reply.factIds.includes(f.id)).map((f) => ({ id: f.id, quote: f.quote, url: f.url })),
      research_digest: notes.digest,
      written_by: instrumentName(answererFor(route)),
      written_at: new Date().toISOString(),
    };
    try {
      await landFormAnswer(profile, answer);
      console.log(`  ${id}: wrote the why-this-role answer from the reason recorded for ${family} roles`);
      return null;
    } catch (err: unknown) {
      if (!(err instanceof BatchRefused)) throw err;
      reason = err.message
        .split("\n")
        .slice(1)
        .map((l) => l.replace(/^\s*-\s*/, ""))
        .join("; ");
    }
  }
  console.log(`  ${id}: the why-this-role answer was refused twice (${reason ?? "no answer"}); that question on its form stays with you`);
  return null;
}

interface AnswerReply {
  why_this_role_answer?: unknown;
  fact_ids?: unknown;
}

const ANSWER_SCHEMA = `{
  "why_this_role_answer": "<their line exactly as recorded, then at most one whole sentence copied exactly from a fact's quote>",
  "fact_ids": ["<F1>"]
}`;

/**
 * Ask the writer for the answer: the role, his recorded line, the facts the
 * notes cite (each quote and its page), and WHY_THIS_ROLE. Nothing else from
 * the notes (research/for-writers.ts) and nothing else from the Operator
 * Profile.
 */
async function requestAnswer(
  route: ModelRoute,
  ad: RawAd,
  facts: readonly QuotedFact[],
  line: string,
  avoid: string | null,
): Promise<{ answer: string; factIds: string[] } | AskFailure> {
  const factLinesForAnswer = facts.flatMap((f) => [`  ${f.id}: "${f.quote}"`, `      page: ${f.url}`]);
  const user = [
    "THE ROLE",
    `company: ${ad.company}`,
    `title: ${ad.job_title}`,
    "",
    "THEIR OWN REASON, which they recorded for this kind of role:",
    line,
    "",
    ...(facts.length === 0
      ? ["FACTS: none. The answer is their line, exactly as recorded, and nothing else. fact_ids is [].", ""]
      : ["FACTS about the employer, each quote as it stands on its page. A sentence after the line is one whole sentence of one of these, copied exactly:", ...factLinesForAnswer, ""]),
    WHY_THIS_ROLE,
    ...(avoid === null
      ? []
      : [
          "",
          `Your previous answer was discarded and nothing was kept from it. The reason: ${avoid}. ` +
            "Write it again from their reason and the facts. Do not edit the old one -- it is gone.",
        ]),
    "",
    jsonContract(ANSWER_SCHEMA),
  ].join("\n");
  const writer = answererFor(route);
  const reply = await askJson<AnswerReply>(writer, {
    system: SYSTEM,
    user,
    maxTokens: isReasoningModel(writer.model) ? 8000 : 800,
    reasoningEffort: "medium",
    temperature: 0.4,
  });
  if (!reply.ok) return reply;
  return {
    answer: typeof reply.value.why_this_role_answer === "string" ? reply.value.why_this_role_answer : "",
    factIds: idsOf(reply.value.fact_ids),
  };
}

/** A fact as the writer and the reviewer read it: its id, the words on the page, and the page. */
function factLines(facts: readonly QuotedFact[]): string[] {
  return facts.flatMap((f) => [`  ${f.id}: "${f.quote}"`, `      page: ${f.url}`]);
}

/**
 * The words that decide whether a close can rest on each fact, as the door
 * computes them against this profile's USER.md and the advertised title.
 *
 * Without them the writer cannot know which words of a quote the door will
 * count (it drops every word the whole of USER.md already uses), and every
 * first attempt at a close is blind. A fact left with fewer than two such
 * words can never anchor a close, so it is marked as one the writer must not
 * give as `close_fact_id`. The words are a subset of the quote, so nothing from
 * the notes beyond the quotes reaches the writer.
 */
function anchoredFactLines(facts: readonly QuotedFact[], sot: string, adTitle: string): string[] {
  return facts.flatMap((f) => {
    const words = distinctiveQuoteWords(f.quote, sot, adTitle);
    const head = [`  ${f.id}: "${f.quote}"`, `      page: ${f.url}`];
    if (words.length >= ANCHOR_WORDS_NEEDED) {
      return [...head, `      anchor words (a close on this fact must use at least ${String(ANCHOR_WORDS_NEEDED)} of them): ${words.join(", ")}`];
    }
    return [
      ...head,
      `      NOT CLOSABLE: ${words.length === 0 ? "no anchor word" : `only ${String(words.length)} anchor word (${words.join(", ")})`}, and a close needs ${String(ANCHOR_WORDS_NEEDED)}. ` +
        "Cite it in fact_ids if a sentence rests on it, but never give it as close_fact_id.",
    ];
  });
}

/**
 * The blocks the notes say to lead with, among those the writer was given.
 * A block it was not given is left out: nothing outside the lists the writer
 * has may appear.
 */
function leadLine(research: WriterResearch, shown: ReadonlyArray<{ id: string }>): string[] {
  const given = new Set(shown.map((b) => b.id));
  const lead = research.lead_with.filter((id) => given.has(id));
  return lead.length === 0 ? [] : [`Lead with these blocks where they answer the advertisement: ${lead.join(", ")}`];
}

/**
 * The research for the letter writer: the quotes of the facts the notes cite,
 * each with its page, and the blocks to lead with. Nothing else from the notes
 * (research/for-writers.ts).
 *
 * **Never a sentence a model wrote.** Not the angle: until 22 October 2026 it
 * was handed over as "the one argument of the letter", and an angle saying
 * the candidate had done something USER.md does not record would have been
 * written into the letter as his (final review A, finding 1). Not a fact's
 * claim either, which is the model's paraphrase of its quote and was never
 * checked against the page. Not the summary, the gaps or the interview
 * preparation: the gaps are for the person to read and no letter may state
 * one. And not the date the search reported, which is a label nobody checked
 * and must never be written as a date. The letter argues from the quotes, the
 * advertisement and the blocks.
 *
 * With no notes, or an employer that was not researched, the writer is told
 * so, and told to cite nothing: the letter then says nothing about the
 * employer that the advertisement does not.
 */
export function researchSection(
  research: WriterResearch | null,
  sot: string,
  adTitle: string,
  shown: ReadonlyArray<{ id: string }> = [],
): string[] {
  const nothing = "fact_ids is [] and close_fact_id is null.";
  if (research === null) {
    return [
      "RESEARCH ON THE EMPLOYER: none on file. Say nothing about the employer beyond what the advertisement says; the " +
        `argument is the ad's own account of the work. ${nothing}`,
      "",
    ];
  }
  const facts = research.facts;
  return [
    "RESEARCH ON THE EMPLOYER. The letter's one argument is about the employer's situation: what the facts below " +
      "show the employer doing, in the words of their pages, and the work the advertisement describes. It is never a " +
      "claim about the candidate beyond the blocks.",
    ...leadLine(research, shown),
    ...(facts.length === 0
      ? [`FACTS: none. Say nothing about the employer beyond what the advertisement says. ${nothing}`]
      : [
          "FACTS, each with the words on its page and the anchor words a close on it must use. Say only what a quote " +
            "says. List in fact_ids the id of every fact a sentence about the employer rests on, and give the one the " +
            "close rests on as close_fact_id (null if none of them is something the employer has done, or none is closable).",
          ...anchoredFactLines(facts, sot, adTitle),
          ...(facts.some((f) => distinctiveQuoteWords(f.quote, sot, adTitle).length >= ANCHOR_WORDS_NEEDED)
            ? []
            : ["No fact above is closable, so close_fact_id is null."]),
        ]),
    "",
  ];
}

/**
 * The same research for the reviewer: the facts that are the only support for
 * what the letter says about the employer, each with its id, its quote and its
 * page. Never the notes' angle or a fact's claim (research/for-writers.ts): a
 * reviewer told what argument the letter was meant to make would read a claim
 * in it as the intended one.
 */
export function reviewResearchSection(research: WriterResearch | null): string[] {
  if (research === null) {
    return ["EMPLOYER RESEARCH: none on file. Anything the letter says about the employer must come from the advertisement.", ""];
  }
  const facts = research.facts;
  return [
    "EMPLOYER RESEARCH. The facts below are the only support for what the letter says about the employer beyond the " +
      "advertisement, each as the words on its page, and the letter cites them by id.",
    ...(facts.length === 0 ? ["FACTS: none. The letter may say nothing about the employer beyond the advertisement."] : factLines(facts)),
    "",
  ];
}

function words(text: string): number {
  return text.split(/\s+/).filter((w) => w !== "").length;
}

/** Printed lines at about 100 characters, as land/document-quality.ts counts them. */
function wrappedLines(text: string): number {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 100)), 0);
}

/**
 * The page plan the resume was written to, for the reviewer.
 *
 * The writer is told, per kind of reader, which sections come first, which
 * paid roles appear and how many projects (role-families.ts). A reviewer not
 * told the same judges the page against a standard of its own, and every
 * revision it asks for pays to rewrite a resume back towards it. So it is shown
 * the plan as a thing the system set, like line 2 and the closing sentences.
 * Candidate-neutral, as role-families.ts is.
 */
export function reviewPagePlan(role: RoleContext): string[] {
  if (role.family === null) {
    return ["THE PAGE PLAN: this role is in no family the system plans a page for, so judge the resume by THE STANDARD alone.", ""];
  }
  const order = resumeSectionOrder(role) ?? role.family.sectionOrder;
  return [
    `THE PAGE PLAN the resume was written to, for this ${role.family.label.toLowerCase()} reader${role.earlyCareer ? " at an early-career level" : ""}. ` +
      "The system set it: hold the resume to it, and never ask for a different one.",
    `Section order: ${order.join(", ")}.`,
    ...role.family.pagePlan.map((line) => `- ${line}`),
    ...(role.earlyCareer ? EARLY_CAREER_GUIDANCE.map((line) => `- ${line}`) : []),
    ...(role.programme ? [`- ${PROGRAMME_GUIDANCE}`] : []),
    "",
  ];
}

/** What the reviewer is shown: the whole record, the ad, and the documents. */
function reviewRequest(
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
  resume: string,
  letter: string,
  history: string[],
  research: WriterResearch | null,
): string {
  return [
    "THE CANDIDATE'S RECORD. These are the only facts that may appear in either document.",
    describeProfile(index, ad),
    "",
    // What the letter may state beyond the blocks. Without it a letter saying
    // "available to start immediately" reads to the reviewer as an unrecorded
    // claim, and a revision asks the writer to drop what it was told to write.
    describeLetterFacts(letterFacts(DOC_CTX?.sot ?? "", classifyRole(ad.job_title, ad.company, ad.body).family?.id ?? null)),
    "",
    describeBlocks(blocks, true),
    "",
    "THE ADVERTISEMENT",
    describeAd(ad),
    "",
    ...reviewPagePlan(classifyRole(ad.job_title, ad.company, ad.body ?? "")),
    ...reviewResearchSection(research),
    `The evaluation cites these blocks: ${job.source_of_truth_blocks.join(", ") || "(none)"}`,
    `Requirements the scorer found no evidence for. They must not be claimed, and the letter must not mention them: ${job.ad_keywords_missing?.join(", ") || "none"}`,
    "",
    ...(history.length === 0
      ? []
      : [
          "EARLIER ROUNDS. These documents were rewritten from the plans below. Your plan must be complete: carry forward whatever still applies.",
          ...history,
          "",
        ]),
    `THE RESUME (measured: ${String(words(resume))} words, about ${String(wrappedLines(resume))} printed lines; two pages is about 88)`,
    resume.trim(),
    "",
    letter.trim() === "" ? "THE COVER LETTER" : `THE COVER LETTER (measured: ${String(words(letter))} words)`,
    letter.trim() === "" ? "(none: this role is sent without a letter)" : letter.trim(),
    "",
    REVIEW_CONTRACT,
  ].join("\n");
}

/** Ids the newest autopilot report recorded as skipped_no_letter. */
/** Ids the newest finished autopilot run skipped with this outcome. */
async function skippedIds(applyRunsDir: string, outcome: string): Promise<Set<string>> {
  let names: string[];
  try {
    names = (await readdir(applyRunsDir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort();
  } catch {
    return new Set();
  }
  const newest = names[names.length - 1];
  if (newest === undefined) return new Set();
  try {
    // Outcomes carry `job_id`. This read `id` until 1 October 2026, so it
    // found nothing on every run and the roles the autopilot was waiting on
    // were never put first: "0 the autopilot waited on", every time.
    const run = JSON.parse(await readFile(join(applyRunsDir, newest), "utf8")) as {
      outcomes?: Array<{ job_id?: unknown; outcome?: unknown }>;
    };
    return new Set(
      (run.outcomes ?? []).filter((o) => o.outcome === outcome && typeof o.job_id === "string").map((o) => o.job_id as string),
    );
  } catch {
    return new Set();
  }
}

/**
 * The scoring request, for every route that asks a model for a score: the key,
 * the router's slots, the Claude CLI and the measurement. `sot` is USER.md's
 * text, read for the recorded circumstances.
 *
 * The circumstances were not in it until 28 October 2026, so an ad naming
 * citizenship or a graduation window was judged against the blocks, which
 * record neither, and DXC's graduate programme scored 26 for a citizenship the
 * profile states. See standingFacts in letter-facts.ts.
 */
export function scoreRequest(ad: RawAd, index: ProfileIndex, blocks: BlockView[], full: boolean, sot: string): string {
  return [
    describeProfile(index),
    "",
    describeStandingFacts(standingFacts(sot)),
    "",
    "EVIDENCE BLOCKS. These are the only facts about their work you may use.",
    describeBlocks(blocks, full),
    "",
    "THE ADVERTISEMENT",
    describeAd(ad, full ? MAX_AD_CHARS : SLOT_AD_CHARS),
    "",
    SCORING,
    ...(LESSONS.text === "" ? [] : ["", LESSONS.text]),
    "",
    jsonContract(SCORE_SCHEMA),
  ].join("\n");
}

/** The provider route: the model writes the body and the letter. */
/**
 * Step 3, on its own, for both routes.
 *
 * One request, one small answer. The resume body and the letter are separate
 * calls made only when the score earns them, which is both cheaper and the only
 * shape a reasoning model on the local router can actually complete.
 */
async function askForScore(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  full: boolean,
): Promise<{ job: JobOpportunity; notes: string[] } | AskFailure | null> {
  const user = scoreRequest(ad, index, blocks, full, DOC_CTX?.sot ?? "");

  const reply = await askJson<ScoreReply>(route, {
    system: SYSTEM,
    user,
    maxTokens: 4000,
    temperature: 0,
  });
  if (!reply.ok) return reply;

  const value = reply.value;
  const score = clampScore(value.fitness_score);
  const { points, dropped } = threeTalkingPoints(value, blocks);
  // Three is what the door requires, and `threeTalkingPoints` fills a shortfall
  // from the profile's own strongest blocks. Fewer than three here means the
  // profile has fewer than three verified sentences in total, which is a fact
  // about the record rather than about this ad -- and it is reported as that,
  // rather than as "the model gave no usable answer", which is what a caller
  // seeing `null` used to print. A person whose profile is too thin to score
  // needs to be told to write more of it, not that an AI failed.
  if (points.length < 3) {
    return {
      ok: false,
      problem: "unparseable",
      detail:
        "this profile does not yet have enough verified detail for three talking points. " +
        "Add another entry, or more detail to the one that is there.",
    };
  }

  const job: JobOpportunity = {
    id: ad.id,
    job_title: ad.job_title,
    company: ad.company,
    location: ad.location,
    salary_range: ad.salary_range,
    url: ad.url,
    date_found: ad.scraped_at,
    fitness_score: score,
    gap_analysis: (value.gap_analysis ?? "").trim() || "No gap analysis was returned.",
    ad_keywords_matched: value.ad_keywords_matched ?? [],
    ad_keywords_missing: value.ad_keywords_missing ?? [],
    source_of_truth_blocks: auditTrail(value.source_of_truth_blocks, points, blocks),
    talking_points: points,
    resume_path: `${ad.id}.pdf`,
    scored_by: reply.instrument,
    ...(LESSONS.digest === "" ? {} : { outcome_lessons_digest: LESSONS.digest }),
    ...(value.score_breakdown === undefined
      ? {}
      : {
          score_breakdown: {
            requirement_count: value.score_breakdown.requirement_count ?? 0,
            matched_count: value.score_breakdown.matched_count ?? 0,
            keyword_score: value.score_breakdown.keyword_score ?? 0,
            metric_score: value.score_breakdown.metric_score ?? 0,
            ...(value.score_breakdown.metric_rationale === undefined
              ? {}
              : { metric_rationale: value.score_breakdown.metric_rationale }),
          },
        }),
  };
  return { job, notes: dropped };
}

/**
 * Line 2 is the target title, set from the ad rather than trusted to the model:
 * sent resumes carried "Team - Core Web" and "Full Stack Engineer | Sydney |
 * Permanent" from a model copying it loosely. For a programme, an internship or
 * a title outside the person's fields that names no job, it is their own
 * `Resume headline, general:` line instead (resumeHeadline, 16 October 2026).
 * Since 18 October 2026 a software role gets a title the record holds
 * (heldTitles), and no job gets the ad's title once a general headline exists.
 */
function headlineFor(ad: RawAd, index: ProfileIndex): string {
  const family = classifyRole(ad.job_title, ad.company, ad.body ?? "").family?.id ?? null;
  return resumeHeadline(ad.job_title, ad.company ?? "", { family }, index.resumeHeadline, heldTitles(index));
}

function withTargetTitle(body: string, ad: RawAd, index: ProfileIndex): string {
  const lines = body.split(/\r?\n/);
  if (lines.length > 1) lines[1] = headlineFor(ad, index);
  return lines.join("\n");
}

/**
 * The person's own `## Positioning by kind of role` note, blockquote markers
 * off, or empty. USER.md calls it "selection guidance, not evidence" that says
 * which blocks to lead with per kind of role and wins where it differs from
 * role-families.ts, which may not name anybody's employer or project. W6 of the
 * 16 October 2026 diagnosis asked for exactly what it records (which of a job's
 * facts lead for a data, finance or actuarial reader), and nothing read it.
 */
let POSITIONING = "";

function positioningNote(sot: string): string {
  const m = /^##\s+Positioning by kind of role[ \t\r]*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(sot);
  if (m === null) return "";
  return (m[1] ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*>\s?/, ""))
    .join("\n")
    .trim();
}

/**
 * Every check the door will make on a resume's prose, run before it gets there.
 *
 * `fresh` is set for a resume written from research notes (its evaluation
 * carries a `research_digest`): the door holds such a resume's summary to the
 * blocks the evaluation cites, which record what the resume used, and so must
 * this, or a fresh resume's summary fault is found only at the door and costs
 * the role its rewrite instead of being named in the request for one.
 */
function resumeProblems(resume: string, index: ProfileIndex, quoted = "", fresh?: { cited: string[] }): string[] {
  return [
    ...resumeQualityProblems(resume, index.blocks),
    ...(DOC_CTX === null ? [] : resumeDocumentProblems(resume, DOC_CTX, quoted, fresh === undefined ? {} : { fresh })),
  ];
}

/** The door's `fresh` option for a role's evaluation as it stands: set only beside a research digest. */
function freshOptionOf(job: JobOpportunity): { cited: string[] } | undefined {
  return job.research_digest === undefined ? undefined : { cited: Array.isArray(job.source_of_truth_blocks) ? job.source_of_truth_blocks : [] };
}

/**
 * Cite the most recent paid role on every tailored role.
 *
 * The resume and letter are built only from the blocks the score cited, so a
 * sales role cited the 2021 retail block alone and every document written from
 * it left Harbourline Tax out: 120 of 315 queued resumes on 29 September 2026. The
 * document checks refuse that now, and they could only ever be satisfied if the
 * block is handed over. Adding a citation is not a claim: the block is real, and
 * source_of_truth_blocks is what the audit trail says the documents drew on.
 */
function citeMostRecentPaidRole(job: JobOpportunity, index: ProfileIndex): void {
  const recent = mostRecentPaidRole(index.blocks);
  if (recent === null || job.source_of_truth_blocks.includes(recent.block.id)) return;
  job.source_of_truth_blocks = [...job.source_of_truth_blocks, recent.block.id];
}

/**
 * What the resume writer is shown of the research: the blocks the notes say to
 * lead with, and nothing else from them (research/for-writers.ts).
 *
 * Projects are chosen around what the advertisement asks for, and the notes'
 * choice of blocks is the research's word on that. Until 22 October 2026 the
 * writer was shown the notes' angle as "the argument" to choose around; an
 * angle is a sentence a model wrote, and one claiming something of the
 * candidate would have steered the resume towards it (final review A, finding
 * 1). It is not shown the facts, the summary, the gaps or the interview
 * preparation either: the gaps are for the person to read, and a fact about
 * the employer on a resume would have to survive the numbers check against
 * USER.md. A block named to lead with that the writer was not given is left
 * out: nothing outside the lists the writer has may appear. Empty with no
 * research, or none to lead with.
 */
export function resumeArgumentSection(research: WriterResearch | null, shown: ReadonlyArray<{ id: string }>): string[] {
  if (research === null) return [];
  const lead = leadLine(research, shown);
  if (lead.length === 0) return [];
  return [
    "THE RESEARCH'S CHOICE OF EVIDENCE. Choose the PROJECTS, and the bullets within every entry, that answer the " +
      "advertisement, starting with the blocks named here: the entries that answer it come first in their sections, " +
      "and the five to eight projects are the ones it turns on. No figure or fact about the employer appears on the resume.",
    ...lead,
    "",
  ];
}

/**
 * Step 3's second half on the prose route: the tailored body, asked for alone.
 * Null for no usable answer. Claude's own stops (`cliStops`) come back as they
 * are, for the run to stop on: the third role in a row refused may be the
 * run's last, and read as no answer it would end the run as though nothing
 * were wrong (re-review 3 Minor 1).
 */
async function askForResume(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
  /** Set on the second attempt, naming what the first answer did wrong. */
  avoid: string | null = null,
  /** The research for this role as a writer may read it, or null when there is none. */
  research: WriterResearch | null = null,
): Promise<string | AskFailure | null> {
  const answer = await requestResume(route, ad, index, blocks, job, avoid, research);
  if (typeof answer === "string") return answer;
  return cliStops(answer) ? answer : null;
}

/**
 * The tailored body, or why there is none.
 *
 * `askForResume` reads every failure but Claude's own stops as "no answer",
 * which is all scoring needs. Prepare and the rewrites write under the daily ceiling, and a refusal
 * from the ceiling must stop the run where a bad answer only costs the role an
 * attempt; this is the same request, keeping the difference.
 */
async function requestResume(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
  avoid: string | null,
  research: WriterResearch | null,
): Promise<string | AskFailure> {
  const chosen = blocks.filter((b) => job.source_of_truth_blocks.includes(b.id));
  // The rest of the placed record. Until 14 October 2026 the writer saw only
  // the cited blocks, two or three on most roles, and could not write the
  // two-page resume the layout asks for. Which paid roles and how many projects
  // the page holds is the page plan's call (role-families.ts), not this text's:
  // on 18 October 2026 this line still said "every paid role belongs in
  // EXPERIENCE" beside a software plan that leaves the others off.
  const rest = chosen.length > 0 ? blocks.filter((b) => !job.source_of_truth_blocks.includes(b.id)) : [];
  const resumeRole = classifyRole(ad.job_title, ad.company, ad.body);
  const user = [
    describeProfile(index, ad),
    "",
    "THE BLOCKS CHOSEN FOR THIS AD. Lead with these.",
    describeBlocks(chosen.length > 0 ? chosen : blocks, true),
    "",
    ...(rest.length === 0
      ? []
      : [
          "THE REST OF THE RECORD. Use these to complete the page as the page plan for this reader says: " +
            "which paid roles are included (a paid role goes under EXPERIENCE when it is included, and the page " +
            "plan decides which are; a block whose section is projects or leadership never goes there), and the " +
            "projects this reader weighs. Nothing outside these two lists may appear.",
          describeBlocksBrief(rest),
          "",
        ]),
    "THE ADVERTISEMENT",
    describeAd(ad),
    "",
    ...resumeArgumentSection(research, blocks),
    `This role scored ${String(job.fitness_score)}, which is at or above the tailoring threshold of ${String(CONFIG.tailorThreshold)}.`,
    // Line 2 is handed over, never asked for. The instructions used to say
    // "mirror the ad's own title", and the door refuses a headline claiming a
    // level no Role line holds (guardrail 6), so "3 x Senior Front End Software
    // Engineers" could never land: the model copied "Senior" as told, twice.
    // The deterministic builder's own headline (resumeHeadline), which strips
    // seniority and can only move the claim downwards.
    `target title, to be copied verbatim onto line 2 of the resume: ${headlineFor(ad, index)}`,
    "",
    // Which of the blocks to lead with, for the kind of reader this ad has.
    // Candidate-neutral and shared by every profile; role-families.ts says why
    // it can never supply evidence or choose a letter shape.
    roleGuidance(resumeRole, "resume"),
    "",
    ...(POSITIONING === ""
      ? []
      : [
          "THE PERSON'S OWN POSITIONING NOTE. Selection guidance they wrote, not evidence: it says which of " +
            "the blocks above lead for each kind of role. Where it differs from WHO WILL READ THIS, it wins. " +
            "It adds no fact, and a block it names that is not in the lists above stays off the page.",
          POSITIONING,
          "",
        ]),
    RESUME_BODY,
    "",
    ...(avoid === null
      ? []
      : [
          `Your previous resume was discarded and nothing was kept from it. The reason: ${avoid}. ` +
            "Write the resume again from the evidence. Do not edit the old one -- it is gone.",
          "",
        ]),
    ...exemplarSection(pickExemplars(EXEMPLARS, "resume", resumeRole.family?.id ?? null, exemplarLevelOf(resumeRole)), "resume"),
    ...(REVIEW_LESSONS.resume === "" ? [] : [REVIEW_LESSONS.resume, ""]),
    jsonContract(RESUME_SCHEMA),
  ].join("\n");

  const writer = resumeWriterFor(route);
  const reply = await askJson<ResumeReply>(writer, {
    system: SYSTEM,
    user,
    // A reasoning model's thinking is billed out of this budget.
    maxTokens: isReasoningModel(writer.model) ? 16_000 : 4000,
    temperature: 0.2,
    reasoningEffort: "medium",
  });
  if (!reply.ok) return reply;
  const body = (reply.value.resume_body ?? "").trim();
  return body === "" ? { ok: false, problem: "empty_reply", detail: "the writer returned no resume body" } : body;
}

/**
 * The evaluation as a resume would leave it: the blocks the resume draws on
 * recorded on a copy, so that the door, which holds a fresh summary to them,
 * judges the resume against what it used, and a refused answer's blocks never
 * reach the evaluation itself.
 */
function withResumeCitations(job: JobOpportunity, resume: string, index: ProfileIndex, blocks: BlockView[]): JobOpportunity {
  const copy: JobOpportunity = { ...job, source_of_truth_blocks: [...job.source_of_truth_blocks] };
  recordResumeCitations(copy, resume, index, blocks);
  return copy;
}

/** What a letter writer answers: the shape, the paragraphs, and the research facts the letter rests on. */
interface LetterAnswer {
  shape: string | undefined;
  paragraphs: string[];
  /** The facts every statement about the employer rests on, by id. */
  factIds: string[];
  /** The fact the last paragraph closes on, or null. */
  closeFactId: string | null;
}

/** The ids a reply lists, each once, in order. Anything that is not a list of strings is no ids. */
function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (id !== "" && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The close fact a reply names: a non-empty string, and not the word "null" a model sometimes writes. */
function closeIdOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id === "" || id.toLowerCase() === "null" ? null : id;
}

/** Step 3b on the prose route: the letter, asked for alone. Null for no usable answer; a stop comes back as `askForResume`'s does. */
async function askForLetter(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
  /** Set on the second attempt, naming the count the first one got wrong. */
  required: { shape: string; slots: number } | null = null,
  /** Set on the second attempt, naming what the first answer did wrong. */
  avoid: string | null = null,
  /** The research for this role as a writer may read it, or null when there is none. */
  research: WriterResearch | null = null,
): Promise<LetterAnswer | AskFailure | null> {
  const answer = await requestLetter(route, ad, index, blocks, job, required, avoid, research);
  if (!isAskFailure(answer)) return answer;
  return cliStops(answer) ? answer : null;
}

/** The letter, or why there is none: `requestResume`'s reason, for letters. */
async function requestLetter(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
  required: { shape: string; slots: number } | null,
  avoid: string | null,
  research: WriterResearch | null,
): Promise<LetterAnswer | AskFailure> {
  const chosen = blocks.filter((b) => job.source_of_truth_blocks.includes(b.id));
  const role = classifyRole(ad.job_title, ad.company, ad.body);
  const facts = letterFacts(DOC_CTX?.sot ?? "", role.family?.id ?? null);
  const shapes = Object.values(LETTER_SHAPES)
    .map(
      (s) =>
        `${s.id} (${String(s.slots.length)} paragraphs) - ${s.name}\n` +
        s.slots
          .map((slot, i) => `  ${String(i + 1)}. argues: ${slot.argues}\n     never: ${slot.never}`)
          .join("\n"),
    )
    .join("\n\n");

  const user = [
    describeProfile(index),
    "",
    "THE BLOCKS THIS LETTER MAY DRAW ON. Nothing else may appear.",
    describeBlocks(chosen.length > 0 ? chosen : blocks, true),
    "",
    "THE ADVERTISEMENT",
    describeAd(ad),
    "",
    ...researchSection(research, DOC_CTX?.sot ?? "", ad.job_title, chosen.length > 0 ? chosen : blocks),
    `The ad asks for these and none of the blocks above shows them. Do not mention them in the letter, and do not imply them: ${job.ad_keywords_missing?.join(", ") ?? "none"}`,
    "",
    // Availability, work rights and the person's own recorded reason for
    // wanting this kind of role, and the close for this ad (letter-facts.ts).
    describeLetterFacts(facts, chooseClose(ad.id, facts)),
    "",
    roleGuidance(role, "letter"),
    "",
    COVER_LETTER,
    "",
    "THE SHAPES",
    shapes,
    "",
    // Said again, on its own line, immediately before the contract. The count is
    // the one thing about a letter that is checked mechanically, and the whole
    // letter is refused over it: measured, gpt-4o-mini chose `early-career`,
    // was told in two places that it takes five, and wrote four.
    "The number of paragraphs MUST equal the number of slots in the shape you choose: " +
      Object.values(LETTER_SHAPES)
        .map((sh) => `${sh.id} takes exactly ${String(sh.slots.length)}`)
        .join(", ") +
      ".",
    ...(required === null
      ? []
      : [
          `The shape is decided: "${required.shape}". Write exactly ${String(required.slots)} ` +
            "paragraphs, no more and no fewer. Your previous answer had the wrong number and was " +
            "discarded, so this is the one thing that has to be right.",
        ]),
    ...(avoid === null
      ? []
      : [
          `Your previous answer was discarded and nothing was kept from it. The reason: ${avoid}. ` +
            "Write the letter again from the evidence. Do not edit the old one -- it is gone.",
        ]),
    "",
    ...exemplarSection(pickExemplars(EXEMPLARS, "letter", role.family?.id ?? null, exemplarLevelOf(role)), "letter"),
    ...(REVIEW_LESSONS.letter === "" ? [] : [REVIEW_LESSONS.letter]),
    "",
    jsonContract(letterSchema(required)),
  ].join("\n");

  const writer = writerFor(route);
  const reply = await askJson<LetterReply>(writer, {
    system: SYSTEM,
    user,
    maxTokens: isReasoningModel(writer.model) ? 16_000 : 3000,
    reasoningEffort: "medium",
    // Not zero. A letter written at zero temperature is grammatical and
    // lifeless, and the whole cost of a bad letter is that it reads as
    // machine-written.
    temperature: 0.4,
  });
  if (!reply.ok) return reply;
  return {
    shape: typeof reply.value.letter_shape === "string" ? reply.value.letter_shape : undefined,
    paragraphs: reply.value.letter_paragraphs ?? [],
    factIds: idsOf(reply.value.fact_ids),
    closeFactId: closeIdOf(reply.value.close_fact_id),
  };
}

/** The provider route: the model scores, then writes the body, then the letter. */
async function scoreWithProse(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
): Promise<Prepared | AskFailure | null> {
  const scored = await askForScore(route, ad, index, blocks, true);
  if (scored === null || "problem" in scored) return scored;
  const { job } = scored;
  const notes = [...scored.notes];

  let resume: string | undefined;
  if (job.fitness_score >= CONFIG.tailorThreshold) {
    citeMostRecentPaidRole(job, index);
    const first = await askForResume(route, ad, index, blocks, job);
    if (first === null) {
      // A score at or above the threshold with no body is refused by the door,
      // and correctly: it is a role somebody would want to apply for and cannot.
      // So the role is skipped rather than landed without one.
      return null;
    }
    // Claude's limit, or a CLI that cannot answer: the run stops here.
    if (isAskFailure(first)) return first;
    resume = withTargetTitle(first, ad, index);
    if (RESUME_WRITER !== null) job.resume_written_by = instrumentName(RESUME_WRITER);
    // Asked again once, never repaired: the arrangement the letter already has.
    // The second answer goes through every check at the door like the first.
    const problems = resumeProblems(resume, index, `${ad.job_title} ${ad.company}`);
    if (problems.length > 0) {
      notes.push(`first resume discarded: ${problems.join("; ")}; asked again`);
      const second = await requestResume(route, ad, index, blocks, job, problems.join("; "), null);
      if (typeof second === "string") resume = withTargetTitle(second, ad, index);
      else if (cliStops(second)) return second;
      // Refused: nothing more is asked for this role, its letter included
      // (`refusedFor`).
      else if (refusedFor(second)) return null;
    }
    recordResumeCitations(job, resume, index, blocks);
  }

  let record: Record<string, unknown> | null = null;
  // On a host that prepares just in time the letter is not written here. The
  // autopilot sends only a letter written from the role's research, which
  // `--prepare` writes for the few roles it would reach next, so one written
  // beside every score above the threshold would never be sent: a writer-model
  // call per role, on the scoring budget, for nothing.
  if (job.fitness_score >= CONFIG.coverLetterThreshold && !PREPARES_JIT) {
    const asked = await askForLetter(route, ad, index, blocks, job);
    if (isAskFailure(asked)) return asked;
    let letter = asked;
    // Asked again, never repaired.
    //
    // The paragraph count is the only mechanical check on a letter, and a
    // mismatch loses the whole thing. Writing the missing paragraph here would
    // be composing prose about somebody after every guardrail had judged the
    // content -- exactly the repair pass CLAUDE.md forbids. Asking the model
    // again, telling it the number it got wrong, is a fresh answer that goes
    // through every check from the start.
    let built =
      letter === null
        ? null
        : buildLetterRecord({
            ad,
            index,
            score: job.fitness_score,
            shape: letter.shape,
            paragraphs: letter.paragraphs,
            blocks: job.source_of_truth_blocks,
            instrument: instrumentName(writerFor(route)),
            resume,
            missing: job.ad_keywords_missing,
            research: null,
            factIds: letter.factIds,
            closeFactId: letter.closeFactId,
          });

    // One more attempt, and it is a fresh answer rather than a repair.
    //
    // The distinction matters and CLAUDE.md draws it sharply: "Nothing rewrites
    // prose to remove a tell, and nothing may be added that does", because such
    // a pass runs after every guardrail has judged the content. Nothing here
    // edits what came back. The first answer is discarded whole, the model is
    // told what was wrong with it, and the second answer goes through every
    // check from the beginning -- the tells list, the shape, the slot count, and
    // then the door in `land/cover-letters.ts`, which refuses the batch either
    // way and is what actually enforces this.
    //
    // Both of the reasons this fires were measured on a real ad: gpt-4o-mini
    // chose `early-career`, was told twice that it takes five paragraphs, and
    // wrote four; asked again with the count drawn out in the schema it got that
    // right and opened with "I am eager", which is on the tells list that was in
    // its own instructions.
    if (letter !== null && built !== null && built.record === null && built.notes.length > 0) {
      const wanted = letter.shape === undefined ? undefined : LETTER_SHAPES[letter.shape];
      const reason = built.notes.join("; ");
      notes.push(`first letter discarded: ${reason}; asked again`);
      const second = await askForLetter(
        route,
        ad,
        index,
        blocks,
        job,
        wanted === undefined ? null : { shape: wanted.id, slots: wanted.slots.length },
        reason,
      );
      if (isAskFailure(second)) return second;
      if (second !== null) {
        letter = second;
        built = buildLetterRecord({
          ad,
          index,
          score: job.fitness_score,
          shape: second.shape,
          paragraphs: second.paragraphs,
          blocks: job.source_of_truth_blocks,
          instrument: instrumentName(writerFor(route)),
          resume,
          missing: job.ad_keywords_missing,
          research: null,
          factIds: second.factIds,
          closeFactId: second.closeFactId,
        });
      }
    }

    if (built === null) {
      notes.push("the letter request failed; this role goes without one");
    } else {
      record = built.record;
      notes.push(...built.notes);
    }
  }

  return { entry: resume === undefined ? { job } : { job, resume }, letter: record, notes };
}

/**
 * The router route: the model scores, then chooses references, and a template
 * supplies every sentence around them.
 *
 * Two calls rather than one, for the reason `SCORE_SCHEMA` records: the model on
 * the other end is whichever small one the router picked, several of them reason
 * at length before answering, and a two-part answer never fits. Splitting also
 * means a role that scores below the letter threshold costs one call instead of
 * one large one.
 */
async function scoreWithSlots(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  blockText: Map<string, string>,
): Promise<Prepared | AskFailure | null> {
  const scored = await askForScore(route, ad, index, blocks, false);
  if (scored === null || "problem" in scored) return scored;
  const { job } = scored;
  const notes = [...scored.notes];
  const score = job.fitness_score;

  // The resume body on this route is built by the deterministic builder, not by
  // the model. `scoring/resume.ts` selects blocks and quotes them, and it cannot
  // produce a sentence that was not already in USER.md — which is exactly the
  // property this route is chosen for. The model's contribution here is the
  // score, the gap analysis and the talking points.
  let resume: string | undefined;
  if (score >= CONFIG.tailorThreshold) {
    const { extractRequirements } = await import("./scoring/requirements.js");
    const { matchRequirements } = await import("./scoring/evaluate.js");
    const { buildResume } = await import("./scoring/resume.js");
    const matches = matchRequirements(extractRequirements(ad.body, index.extraLexicon), index);
    const built = buildResume(ad.job_title, index, matches, ad.company ?? "", ad.body ?? "");
    if (built.body) resume = built.body;
    else notes.push("no resume body could be built from the placed blocks");
    // A score at or above the threshold with no body is refused by the door, and
    // correctly: it is a role somebody would want to apply for and cannot.
    if (resume === undefined) return null;
  }

  let letterRecord: Record<string, unknown> | null = null;
  // Not on a host that prepares just in time, for the reason scoreWithProse
  // gives. The router's own host never prepares, so its templated letter stays.
  if (score >= CONFIG.coverLetterThreshold && !PREPARES_JIT) {
    const chosen = await askForSlots(route, ad, index, blocks, job);
    if (chosen === null) {
      notes.push("the slot request failed; this role goes without a letter");
    } else {
      const shape =
        typeof chosen.reply.letter_shape === "string" && chosen.reply.letter_shape in LETTER_SHAPES
          ? chosen.reply.letter_shape
          : "direct-match";
      const template = chooseTemplate(shape, ad.id);
      if (template === null) {
        notes.push(`no template for shape ${shape}`);
      } else {
        const quotes: Record<string, Quote | undefined> = {};
        for (const [slot, raw] of Object.entries(chosen.reply.quotes ?? {})) {
          // A bare string is the reference form, and is what the schema asks
          // for. An object is accepted too, because a model that ignores the
          // scheme and answers with a sentence should get the verbatim check
          // rather than be dropped without one.
          if (typeof raw === "string") {
            quotes[slot] = { ref: raw };
            continue;
          }
          if (raw === null || typeof raw !== "object") continue;
          const obj = raw as { ref?: unknown; text?: unknown; from?: unknown; block_id?: unknown };
          quotes[slot] = {
            ...(typeof obj.ref === "string" ? { ref: obj.ref } : {}),
            ...(typeof obj.text === "string" ? { text: obj.text } : {}),
            from: obj.from === "ad" ? "ad" : "block",
            ...(typeof obj.block_id === "string" ? { block_id: obj.block_id } : {}),
          };
        }
        const filled = fillTemplate(
          template,
          quotes,
          { role_title: ad.job_title, company: ad.company },
          {
            ad: ad.body,
            blocks: blockText,
            offered: [...chosen.offered.fromBlocks, ...chosen.offered.fromAd],
          },
        );
        for (const bad of filled.rejected) notes.push(`slot ${bad.slot} dropped: ${bad.reason}`);
        const built = buildLetterRecord({
          ad,
          index,
          score,
          shape: template.shape,
          paragraphs: filled.paragraphs,
          blocks: [...new Set([...job.source_of_truth_blocks, ...filled.cited])],
          instrument: job.scored_by ?? "",
          resume,
          missing: job.ad_keywords_missing,
          research: null,
          factIds: [],
          closeFactId: null,
        });
        letterRecord = built.record;
        notes.push(...built.notes);
      }
    }
  }

  return {
    entry: resume === undefined ? { job } : { job, resume },
    letter: letterRecord,
    notes,
  };
}

/** Step 3b on the slot route: which numbered sentence fills which gap. */
async function askForSlots(
  route: ModelRoute,
  ad: RawAd,
  index: ProfileIndex,
  blocks: BlockView[],
  job: JobOpportunity,
): Promise<{ reply: SlotChoiceReply; offered: ReturnType<typeof quotableFrom> } | null> {
  const { extractRequirements } = await import("./scoring/requirements.js");
  const chosen = blocks.filter((b) => job.source_of_truth_blocks.includes(b.id));
  // The menu. Every sentence a letter could carry, numbered, so that choosing
  // one is picking a number rather than retyping a sentence — which is the
  // difference between a letter with evidence in it and a letter of scaffolding.
  const offered = quotableFrom(
    chosen.length > 0 ? chosen : blocks,
    extractRequirements(ad.body, index.extraLexicon).map((r) => r.term),
  );

  const menu = [
    "SENTENCES FROM THE RECORD. Refer to one by its B number; never retype it.",
    ...offered.fromBlocks.map((q) => `  ${q.ref}: ${q.text}`),
    "",
    "PHRASES FROM THE ADVERTISEMENT. Refer to one by its A number.",
    ...offered.fromAd.map((q) => `  ${q.ref}: ${q.text}`),
  ].join("\n");

  const slotList = Object.entries(SLOT_MEANING)
    .map(([slot, meaning]) => `  ${slot}: ${meaning}`)
    .join("\n");

  const shapes = Object.values(LETTER_SHAPES)
    .map((s) => `  ${s.id} - ${s.name}: ${s.slots[0]?.argues ?? ""}`)
    .join("\n");

  const user = [
    `This role is ${ad.job_title} at ${ad.company}.`,
    `The ad asks for these and none of the blocks above shows them. Do not mention them in the letter, and do not imply them: ${job.ad_keywords_missing?.join(", ") ?? "none"}`,
    "",
    SLOT_FILLING,
    "",
    menu,
    "",
    "CHOOSE A SHAPE. Where two fit and one is early-career, choose early-career.",
    shapes,
    "",
    'THE SLOTS TO FILL. Each value is one reference, like "B3" or "A7".',
    slotList,
    "",
    jsonContract(SLOT_CHOICE_SCHEMA),
  ].join("\n");

  const reply = await askJson<SlotChoiceReply>(route, {
    system: SYSTEM,
    user,
    maxTokens: 4000,
    temperature: 0,
  });
  if (!reply.ok) return null;
  return { reply: reply.value, offered };
}

/**
 * The door's guardrail 5 (land/letter-numbers.ts), run before a letter lands so
 * one bad letter costs one role rather than the batch. The first problem, or
 * undefined. The greeting and the sign-off are read with the paragraphs, as at
 * the door.
 */
export function letterNumberFault(
  letter: unknown,
  paragraphs: string[],
  job: JobOpportunity,
  sot: string,
  index: ProfileIndex,
): string | undefined {
  const record = coerceRecord(letter);
  return letterNumberProblems(
    paragraphs,
    {
      record: letterRecord(sot, index.blocks),
      title: figureKeys(job.job_title ?? ""),
      employer: job.company ?? "",
      // The door reads the letter's citations for a length of time their dates license; so does this check.
      claims: letterClaimRecord(index.blocks, { cited: record?.source_of_truth_blocks }),
    },
    { greeting: record?.greeting, signOff: record?.sign_off },
  )[0];
}

/**
 * Assemble the letter record the door expects, or say why there is none.
 *
 * The tells check runs here as well as at the door, for one reason: at the door
 * it refuses the whole batch, and one bad sentence would then cost every other
 * letter in the run. Here it costs one. The door still runs it, and the door is
 * still what decides.
 */
export function buildLetterRecord(args: {
  ad: RawAd;
  index: ProfileIndex;
  score: number;
  shape: string | undefined;
  paragraphs: string[];
  blocks: string[];
  instrument: string;
  template?: string;
  /** The resume the letter goes with, for the recital check. */
  resume?: string;
  /** The evaluation's unevidenced requirements, which no "want to learn" may name. */
  missing?: string[];
  /** The research the letter was written from, as its writer read it, or null when it was written without any. */
  research: WriterResearch | null;
  /** The facts the writer says its statements about the employer rest on. */
  factIds: string[];
  /** The fact the writer says the last paragraph closes on. */
  closeFactId: string | null;
}): { record: Record<string, unknown> | null; notes: string[] } {
  const notes: string[] = [];
  if (args.score < CONFIG.coverLetterThreshold) return { record: null, notes };

  const paragraphs = args.paragraphs.map((p) => p.trim()).filter((p) => p !== "");
  if (paragraphs.length === 0) return { record: null, notes: ["no letter paragraphs were returned"] };

  const shape = typeof args.shape === "string" && args.shape in LETTER_SHAPES ? args.shape : null;
  if (shape === null) {
    return { record: null, notes: [`unknown letter shape "${args.shape ?? ""}"; no letter written`] };
  }
  const slots = LETTER_SHAPES[shape]?.slots.length ?? 0;
  if (paragraphs.length !== slots) {
    return {
      record: null,
      notes: [`shape ${shape} needs ${slots} paragraphs and ${paragraphs.length} were written`],
    };
  }

  const tells = findBlockingTells(paragraphs.join("\n\n"));
  if (tells.length > 0) {
    return {
      record: null,
      notes: [`letter reads as model-written: ${tells.map(describeTell).join("; ")}`],
    };
  }

  // The same faults the door refuses (land/document-quality.ts), found here so
  // the letter is asked for again instead of costing the role its letter.
  const faults =
    DOC_CTX === null
      ? []
      : letterDocumentProblems(paragraphs, DOC_CTX, `${args.ad.job_title} ${args.ad.company}`, {
          resume: args.resume,
          missing: args.missing,
          title: args.ad.job_title,
          employer: args.ad.company,
          // The blocks the record will cite, as the door reads them.
          cited: args.blocks.filter((id) => !args.index.leaveOff.has(id)),
        });
  if (faults.length > 0) {
    return { record: null, notes: [`letter ${faults.join("; ")}`] };
  }

  const research = researchStamp(args, paragraphs);
  if (typeof research === "string") return { record: null, notes: [research] };

  return {
    record: {
      id: args.ad.id,
      sender: { name: args.index.name, contact: args.index.contactLine },
      recipient: "Hiring Manager",
      company: "",
      job_title: "",
      date: new Date().toLocaleDateString("en-AU", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
      greeting: "Dear Hiring Manager,",
      paragraphs,
      sign_off: "Kind regards,",
      // An older evaluation may cite a block now on the leave-off list. The
      // writer was never handed it, so the letter does not rest on it, and
      // citing it would have the door refuse a letter that never mentions it.
      source_of_truth_blocks: args.blocks.filter((id) => !args.index.leaveOff.has(id)),
      generated_at: "",
      template: args.template === undefined ? "" : "",
      shape,
      written_by: args.instrument,
      ...research,
    },
    notes,
  };
}

/**
 * What a letter written from research notes carries, or why it cannot.
 *
 * With no notes a letter carries nothing of the four fields (not even a null
 * close), so the door and the freshness check read it as written before
 * research; and it may cite nothing. With notes, even for an employer that was
 * not researched, it carries the notes' digest, the facts it cites copied from
 * the notes by id (the ones the writer was shown, and the close fact added if
 * the writer left it out of its list), the close fact and the standard.
 *
 * A fact the writer was not shown is refused, never dropped: it would be a
 * fact id the writer made up or guessed. So is a close that is not anchored,
 * which the door would refuse in any case.
 */
function researchStamp(
  args: { ad: RawAd; research: WriterResearch | null; factIds: string[]; closeFactId: string | null },
  paragraphs: string[],
): Record<string, unknown> | string {
  const { research, closeFactId } = args;
  const wanted = [...new Set([...args.factIds, ...(closeFactId === null ? [] : [closeFactId])])];
  if (research === null) {
    return wanted.length === 0 ? {} : `cites ${wanted.join(", ")}, and there is no research for this role: fact_ids is [] and close_fact_id is null`;
  }
  if (closeFactId !== null && !research.researchable) {
    return `names close fact ${closeFactId}, and this employer was not researched: there is no research to close on (close_fact_id is null)`;
  }
  const shown = research.facts;
  const strangers = wanted.filter((id) => !shown.some((f) => f.id === id));
  if (strangers.length > 0) {
    return `cites ${strangers.join(", ")}, which the research does not give for this letter (it gives ${shown.map((f) => f.id).join(", ") || "none"})`;
  }
  const cited: LetterFact[] = shown.filter((f) => wanted.includes(f.id)).map((f) => ({ id: f.id, quote: f.quote, url: f.url }));
  const sot = DOC_CTX?.sot ?? "";
  const fact = closeFactId === null ? undefined : cited.find((f) => f.id === closeFactId);
  if (fact !== undefined) {
    const problem = anchorProblem(fact.id, fact.quote, paragraphs[paragraphs.length - 1] ?? "", sot, args.ad.job_title);
    if (problem !== null) return problem;
  }
  // The same refusal the door makes, found here so the letter is asked for again
  // instead of costing the role its letter: a fact id is a citation, never prose.
  const leaks = factIdLeaks(paragraphs, cited.map((f) => f.id), sot);
  if (leaks.length > 0) return leaks.join("; ");
  return { research_digest: research.digest, employer_facts: cited, close_fact_id: closeFactId, standard: DOCUMENT_STANDARD };
}

// --- the measurement before an instrument is set for scoring ---------------------------
//
// `--compare-score haiku@medium,sonnet@low` (the effort design of 23 October
// 2026, item 6). Scoring is the one step on Danny's subscription with volume,
// forty to eighty calls a day, and the design puts it on Haiku at medium effort
// only if Haiku lands near what the key era's models said about the same roles;
// Sonnet at low effort is the alternative. So this asks each named instrument
// for a score of the same roles, through the request the route sends
// (`askForScore`, after `loadScoringContext`), and says how far each landed.
//
// It writes nothing but the usage record: no evaluation, no resume, no letter,
// nothing under jobs/, resumes/, cover-letters/, research-notes/ or
// form-answers/. A score from it is never landed, so no role on the board is
// scored by two instruments, and the session on duty has nothing to guard.

/** The instruments the key era scored with that the measurement compares against first. */
const REFERENCE_PREFERRED = ["api-key:gpt-5.5", "skill"];

/** How many roles a measurement takes when no limit is given. */
const COMPARE_DEFAULT_LIMIT = 30;

/** One role measured: its recorded score, who gave it, and the ad it is asked about again. */
interface CalibrationRole {
  id: string;
  ad: RawAd;
  recorded: number;
  recordedBy: string;
}

/** What one instrument answered over a measurement. */
interface CalibrationResult {
  /** As the flag named it: `haiku@medium`. */
  spec: string;
  route: ModelRoute;
  /** Its score, by role id, for each role it answered. */
  scores: Map<string, number>;
  /** Tokens in and out, one entry per call whose counts the CLI reported. */
  promptTokens: number[];
  completionTokens: number[];
  /** Milliseconds, one entry per call asked. */
  times: number[];
}

/**
 * `haiku@medium,sonnet@low` as settings: each a model alias the CLI takes,
 * with an effort after `@` or none. Anything else is refused whole, naming the
 * entry, before anything is asked: a measurement of an instrument nobody
 * meant spends the subscription on nothing. Exported for its test.
 */
export function parseCompareInstruments(text: string): ClaudeCliSetting[] | string {
  if (text.trim() === "") return "--compare-score names no instrument; name them as haiku@medium,sonnet@low";
  const entries = text.split(",").map((e) => e.trim());
  if (entries.some((e) => e === "")) return `"${text}" leaves an instrument out; name them as haiku@medium,sonnet@low`;
  const out: ClaudeCliSetting[] = [];
  for (const entry of entries) {
    const [model, effort, extra] = entry.split("@");
    if (extra !== undefined || !CLAUDE_CLI_MODELS.includes(model as ClaudeCliModel)) {
      return `"${entry}" is not one of the models the CLI takes (${CLAUDE_CLI_MODELS.join(", ")}), with an effort after @ or none`;
    }
    if (effort !== undefined && !CLAUDE_CLI_EFFORTS.includes(effort as ClaudeCliEffort)) {
      return `"${entry}" names an effort the CLI does not take (${CLAUDE_CLI_EFFORTS.join(", ")})`;
    }
    const setting: ClaudeCliSetting = { model: model as ClaudeCliModel, effort: (effort as ClaudeCliEffort | undefined) ?? null };
    if (out.some((s) => s.model === setting.model && s.effort === setting.effort)) return `"${entry}" is named twice`;
    out.push(setting);
  }
  return out;
}

/**
 * Why the measurement this command line asks for cannot run, or null when it
 * can or is not asked for. Asked before the model-run lock is taken, so a
 * measurement that names no instrument, or one it cannot read, holds nothing
 * and asks nothing. `compareScores` asks again, for a caller in process.
 */
export function compareScoreRefusal(args: string[]): string | null {
  const value = compareScoreValue(args);
  if (value === undefined) return null;
  const parsed = parseCompareInstruments(value);
  return typeof parsed === "string" ? `ai-score: compare-score: ${parsed}. Nothing was asked.` : null;
}

/** The name the model-run lock is held under: the run that is going, in the order `runAiScoring` dispatches. */
export function runLabel(argv: string[]): string {
  if (asksCompareScore(argv)) return "ai-score --compare-score";
  if (argv.includes("--prepare")) return "ai-score --prepare";
  if (argv.includes("--letters-only")) return "ai-score --letters-only";
  if (argv.includes("--review")) return "ai-score --review";
  return "ai-score";
}

/** A setting as the flag names it. */
function specOf(setting: ClaudeCliSetting): string {
  return setting.effort === null ? setting.model : `${setting.model}@${setting.effort}`;
}

/**
 * A score from the key era to compare against: the skill's, or a provider
 * key's. Never an estimate, the router's (a different instrument that changes
 * model per call) or the CLI's own, which is what is being measured.
 */
function isReferenceScore(scoredBy: string): boolean {
  return scoredBy === "skill" || scoredBy.startsWith("api-key:");
}

/**
 * The roles to measure: the most recent a key-era model scored, `api-key:gpt-5.5`
 * and `skill` before any other key, in the fields the policy sends
 * (`chosenFieldsGate`) and with their ad on disk, up to `limit`.
 */
async function calibrationRoles(profile: Profile, limit: number, recordedAtLeast = 0): Promise<CalibrationRole[]> {
  const files = (await readdir(profile.jobsDir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
  const scored: Array<{ id: string; recorded: number; recordedBy: string; at: string; preferred: boolean }> = [];
  for (const file of files) {
    let job: JobOpportunity;
    try {
      job = JSON.parse(await readFile(join(profile.jobsDir, file), "utf8")) as JobOpportunity;
    } catch {
      continue;
    }
    const by = typeof job.scored_by === "string" ? job.scored_by : "";
    if (!isReferenceScore(by) || typeof job.fitness_score !== "number") continue;
    if (job.fitness_score < recordedAtLeast) continue;
    scored.push({
      id: file.slice(0, -5),
      recorded: job.fitness_score,
      recordedBy: by,
      at: job.evaluated_at ?? job.date_found ?? "",
      preferred: REFERENCE_PREFERRED.includes(by),
    });
  }
  scored.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const inFields = await chosenFieldsGate(profile);
  const roles: CalibrationRole[] = [];
  for (const s of scored) {
    if (roles.length >= limit) break;
    const ad = await readAd(profile, s.id);
    if (ad === null || !inFields(s.id, ad.job_title)) continue;
    roles.push({ id: s.id, ad, recorded: s.recorded, recordedBy: s.recordedBy });
  }
  return roles;
}

/** A whole number with its thousands marked, or the words for none. */
function counted(values: number[]): string | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length).toLocaleString("en-AU");
}

/** Milliseconds as minutes and seconds. */
function minutes(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
}

/**
 * One instrument's table, as `compareScores` prints it. The difference and the
 * crossings are over `compared`, the roles every instrument answered, so two
 * tables are never means over two different sets of roles (fix round 1, M2):
 * a role one instrument gave no score for, or that the limit cut in half, is
 * in neither. `chosen` is how many roles the measurement took.
 */
function calibrationTable(result: CalibrationResult, compared: CalibrationRole[], chosen: number, threshold: number): string[] {
  const pairs = compared.flatMap((r) => {
    const now = result.scores.get(r.id);
    return now === undefined ? [] : [{ was: r.recorded, now }];
  });
  const meanDiff = pairs.length === 0 ? null : pairs.reduce((sum, p) => sum + Math.abs(p.now - p.was), 0) / pairs.length;
  const sameSide = pairs.filter((p) => p.now >= threshold === p.was >= threshold).length;
  const up = pairs.filter((p) => p.was < threshold && p.now >= threshold).length;
  const down = pairs.filter((p) => p.was >= threshold && p.now < threshold).length;
  const tokensIn = counted(result.promptTokens);
  const tokensOut = counted(result.completionTokens);
  const total = result.times.reduce((sum, t) => sum + t, 0);
  const each = result.times.length === 0 ? 0 : total / result.times.length / 1000;
  return [
    `${instrumentName(result.route)} (asked as ${result.spec})`,
    `  answered             ${String(result.scores.size)} of ${String(chosen)}`,
    `  compared over        ${String(pairs.length)} role(s) every instrument answered`,
    `  mean |difference|    ${meanDiff === null ? "nothing to compare" : `${meanDiff.toFixed(1)} points from the recorded score`}`,
    `  same side of ${String(threshold)}      ${String(sameSide)} of ${String(pairs.length)}`,
    `  crossed ${String(threshold)} upward    ${String(up)} (recorded under ${String(threshold)}, now ${String(threshold)} or more)`,
    `  crossed ${String(threshold)} downward  ${String(down)} (recorded ${String(threshold)} or more, now under ${String(threshold)})`,
    `  mean tokens          ${tokensIn === null || tokensOut === null ? "not reported" : `${tokensIn} in, ${tokensOut} out`}`,
    `  wall time            ${minutes(total)}, ${each.toFixed(1)} s a call`,
  ];
}

/**
 * The instruments against each other, pair by pair, over the roles every one
 * answered: the mean difference between them and how often both land on the
 * same side of the threshold (fix round 1, M3). The recorded scores were made
 * under older outcome lessons, an older scoring request and an older USER.md,
 * so the difference from them mixes the instrument with that drift; two
 * instruments asked the same request today differ by the instrument alone.
 */
function agreementTable(results: CalibrationResult[], compared: CalibrationRole[], threshold: number): string[] {
  if (results.length < 2) return [];
  const lines = [`between the instruments, over the ${String(compared.length)} role(s) every instrument answered:`];
  for (const [i, a] of results.entries()) {
    for (const b of results.slice(i + 1)) {
      const pairs = compared.flatMap((r) => {
        const x = a.scores.get(r.id);
        const y = b.scores.get(r.id);
        return x === undefined || y === undefined ? [] : [{ x, y }];
      });
      const meanDiff = pairs.length === 0 ? null : pairs.reduce((sum, p) => sum + Math.abs(p.x - p.y), 0) / pairs.length;
      const sameSide = pairs.filter((p) => p.x >= threshold === p.y >= threshold).length;
      lines.push(
        `  ${a.spec} and ${b.spec}   ` +
          (meanDiff === null
            ? "nothing to compare"
            : `mean |difference| ${meanDiff.toFixed(1)} points, same side of ${String(threshold)} for ${String(sameSide)} of ${String(pairs.length)}`),
      );
    }
  }
  return lines;
}

/**
 * `--compare-score`: each named instrument scores the chosen roles, and a table
 * per instrument says how far it landed from the recorded scores, then a table
 * of the instruments against each other. Refused, asking nothing, for an
 * instrument it cannot read and for a profile not on `claudeCliProfiles`
 * (`claudeCliRouteWith`): the subscription is Danny's alone. Each call is a
 * usage line under `calibration`, at no cost. Roles are asked one at a time,
 * each of every instrument in turn, and every figure is over the roles every
 * instrument answered; a role one did not answer, or that Claude's usage limit
 * cut partway, is named as left out. A run stopped by the limit stops cleanly
 * and still prints what it measured.
 */
async function compareScores(profile: Profile, options: AiScoreOptions): Promise<void> {
  const tag = `ai-score [${profile.slug}]: compare-score`;
  const settings = parseCompareInstruments(options.compareScore ?? "");
  if (typeof settings === "string") {
    console.error(`${tag}: ${settings}. Nothing was asked.`);
    process.exitCode = 1;
    return;
  }
  const routes: ModelRoute[] = [];
  for (const setting of settings) {
    const route = claudeCliRouteWith(profile.slug, setting);
    if (route === null) {
      console.error(
        `${tag}: ${profile.slug} is not on claudeCliProfiles in config/seeker.json, and the measurement asks Danny's ` +
          "Claude subscription, which answers for no other profile. Nothing was asked.",
      );
      process.exitCode = 1;
      return;
    }
    routes.push(route);
  }
  setUsageContext({ profile: profile.slug, step: "calibration" });
  const context = await loadScoringContext(profile);
  if (context === null) return;
  const limit = options.limit !== undefined && options.limit > 0 ? options.limit : COMPARE_DEFAULT_LIMIT;
  const roles = await calibrationRoles(profile, limit, options.recordedAtLeast ?? 0);
  if (options.recordedAtLeast !== undefined) {
    console.log(`${tag}: only roles the key-era model put at ${String(options.recordedAtLeast)} or more`);
  }
  const specs = settings.map(specOf);
  console.log(
    `${tag}: ${String(roles.length)} role(s) a key-era model scored (${REFERENCE_PREFERRED.join(" and ")} first, most recent first), ` +
      `in the fields the policy sends, each asked of ${specs.join(" and ")}. Nothing is written but the usage record, under calibration.`,
  );
  if (options.dryRun) {
    for (const role of roles) console.log(`  ${role.id}  recorded ${String(role.recorded)} (${role.recordedBy})  ${role.ad.job_title}`);
    console.log(`${tag}: --dry-run, nothing was asked.`);
    return;
  }
  if (roles.length === 0) return;

  const results: CalibrationResult[] = routes.map((route, i) => ({
    spec: specs[i] ?? route.model,
    route,
    scores: new Map<string, number>(),
    promptTokens: [],
    completionTokens: [],
    times: [],
  }));
  let stopped: AskFailure | null = null;
  // Where the stop fell: the role, and how many of its instruments came before it.
  let stoppedIn: { id: string; after: number } | null = null;
  let reached = 0;
  roles: for (const role of roles) {
    reached += 1;
    claudeCliRole(role.id);
    for (const [at, result] of results.entries()) {
      const lines: UsageLine[] = [];
      const started = Date.now();
      const answer = await withUsageObserver(
        (line) => lines.push(line),
        () => askForScore(result.route, role.ad, context.index, context.blocks, true),
      );
      result.times.push(Date.now() - started);
      for (const line of lines) {
        if (line.prompt_tokens !== null) result.promptTokens.push(line.prompt_tokens);
        if (line.completion_tokens !== null) result.completionTokens.push(line.completion_tokens);
      }
      if (answer === null || isAskFailure(answer)) {
        if (answer !== null && stopsTheRun(answer)) {
          stopped = answer;
          stoppedIn = { id: role.id, after: at };
          break roles;
        }
        console.log(`  ${role.id}: ${result.spec} gave no score${answer === null ? "" : `: ${describeFailure(answer)}`}`);
        continue;
      }
      result.scores.set(role.id, answer.job.fitness_score);
    }
  }

  // A role the stop fell on before any instrument was asked was not measured;
  // one it cut partway was, by some instruments, and is left out below.
  const measured = roles.slice(0, reached).filter((r) => !(stoppedIn !== null && stoppedIn.id === r.id && stoppedIn.after === 0));
  const compared = measured.filter((r) => results.every((res) => res.scores.has(r.id)));
  const threshold = CONFIG.tailorThreshold;
  console.log(`${tag}: each role, its recorded score and each instrument's:`);
  for (const role of measured) {
    const now = results.map((r) => `${r.spec} ${String(r.scores.get(role.id) ?? "none")}`).join("  ");
    console.log(`  ${role.id}  recorded ${String(role.recorded)} (${role.recordedBy})  ${now}`);
  }
  const leftOut = measured
    .filter((r) => !compared.includes(r))
    .map((r) => `${r.id} (no score from ${results.filter((res) => !res.scores.has(r.id)).map((res) => res.spec).join(" or ")})`);
  console.log(
    `${tag}: compared over ${String(compared.length)} role(s) every instrument answered` +
      (leftOut.length === 0 ? "" : `; left out: ${leftOut.join(", ")}`),
  );
  console.log("");
  for (const result of results) {
    for (const line of calibrationTable(result, compared, roles.length, threshold)) console.log(line);
    console.log("");
  }
  const agreement = agreementTable(results, compared, threshold);
  if (agreement.length > 0) {
    for (const line of agreement) console.log(line);
    console.log("");
  }
  if (stopped !== null) {
    const partial = stoppedIn !== null && stoppedIn.after > 0 ? `${stoppedIn.id} was measured by only some instruments, and ` : "";
    console.log(`${tag}: stopped: ${describeFailure(stopped)}; ${partial}${String(roles.length - measured.length)} role(s) were not measured`);
    if (!stopsCleanly(stopped)) process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  // The key as it stands on disk. A key saved on the settings page after the
  // server started is in `.env` and not in the environment the server hands
  // down, so a scoring run started from the dashboard would not see it. The
  // real environment still wins (env.ts), so the Pi's compose-supplied key is
  // untouched.
  loadEnv();
  const profile = await loadProfile();
  await runAiScoring(profile, readOptions(stripProfileArgs()));
}

// Only when run as a CLI. `score.ts` imports `runAiScoring` and must not trigger
// a second run by importing this file.
if (
  process.argv[1]?.endsWith("ai-score.ts") === true ||
  process.argv[1]?.endsWith("ai-score.js") === true
) {
  // Under the profile's model-run lock: the nightly, the apply cycle, the
  // morning's fallback and the dashboard's buttons all start this, and two
  // over one work list pay twice. See model-run.ts.
  //
  // A measurement it cannot run is refused first, before the lock: it must
  // hold nothing and ask nothing (fix round 1, I1).
  const refusal = compareScoreRefusal(stripProfileArgs());
  if (refusal !== null) {
    console.error(refusal);
    process.exit(1);
  }
  // In the order runAiScoring dispatches, so the lock names the run that is going.
  withModelRunLock(runLabel(process.argv.slice(2)), main).catch((err: unknown) => {
    console.error("ai-score failed:", err);
    process.exit(1);
  });
}
