// Does the score predict a reply?
//
// Three thresholds in this system rest on the fitness score — `minScore: 70` in
// the auto-apply policy, `tailorThreshold: 60`, `coverLetterThreshold: 60` — and
// nothing has ever checked the scale against what actually happened. This
// answers that, or says why it cannot.
//
// ## Saying "not enough data" is the feature
//
// Fifty-five applications is a small number and most cells are tiny. A reply
// rate of 100% over two applications is the kind of figure that gets acted on,
// so no cell under `MIN_CELL` prints a rate at all. Every figure carries its
// denominator.
//
// This is the discipline the rest of the repository already applies — report the
// evidence beside the claim, prefer saying nothing to saying something
// unsupported — and it is `docs/checks.md` rule 2 restated for a chart.
//
// ## What counts as an application, and why not the ledger alone
//
// `submission-ledger.json` is the record that an application was *sent*, and it
// is the authority on that. It is not usable on its own here, and the numbers
// say why:
//
//     55 ledger entries, of which 3 have a job_id that is an evaluation on disk
//
// Fifty-two were imported from SEEK's applied-jobs page, which knows the
// employer and the role and nothing about a score, because Seeker never scored
// them. Correlating a score against those is not possible and never will be.
//
// `status-overrides.json` is the operator's own record, and every one of its
// sixty rows is keyed on an evaluation id. So applications are the **union** of
// the two, and the linkage rate is reported rather than hidden — an analysis
// that silently drops 52 of 55 applications and prints a rate over the other
// three is worse than one that refuses.
//
// ## Two scoring instruments, never mixed
//
// CLAUDE.md is explicit that a 68 from the skill and a 68 from `score.ts` share
// a scale and are not the same measurement, and there is evidence it matters:
// 64 deterministic 70+ ads re-scored with the skill left 11. So every rate is
// broken out by `scored_by`, and an evaluation with no `scored_by` recorded is
// its own third group. It is not folded into either — the same rule `stale.ts`
// applies to `unknown`, for the same reason.
//
// ## It does not feed back
//
// Nothing here adjusts a threshold. Retuning the scale from outcomes is a
// judgement somebody makes deliberately after looking, not a loop that quietly
// changes what the system believes about a person's career.
//
// Still true of this file. Since 1 October 2026 something else does feed back,
// at Danny's request: `pipeline/src/outcome-lessons.ts` turns outcomes into
// lessons the scorer reads. Its header says how it answers the objection above
// -- lessons are about employers, can only lower a score, need eight decided
// applications, and are recorded on every evaluation they touched.
//
// ## Interviews come from the mailbox as well as from statuses (2 November 2026)
//
// `interviewed` was read from the person's own statuses only. status-overrides
// holds 0 of 108 records ever at Interviewing or Offered, so the interview
// column was 0 for ever while nine invitations had arrived. The view now reads
// reply signals the way `pipeline/src/channel-report.ts` does: a signal ties to
// an application by its job id, else by employer and title through the ledger's
// own keys (`ledger-keys.ts`); an interview or offer signal is an interview, an
// assessment or a rejection is a reply and not one. SEEK's confirmations
// (`applications_seen`) are applications too, when neither the ledger nor an
// evaluation already has the role.
//
// It also counts the replies the mailbox labeller (`mail-labels.json`) filed as
// an interview, assessment, offer or rejection that tie to no application, and
// says so in a caveat: those are in none of the figures. Reporting only. No
// status is written and nothing is fed back.
//
// ## And from his own stages, with a result he chose (9 November 2026)
//
// A stage on a role's timeline may carry a result (`stages.ts`). Two rules,
// stated once here and nowhere else:
//
//   - **An interview** is a stage of an interviewing kind (screening call,
//     one-way video, interview, final interview, assessment centre) carrying a
//     result, where the result is not `pending` or the stage is marked as
//     having happened. A booked interview with a pending result has not
//     happened yet and is not counted.
//   - **An offer** is a stage whose result is `offer`, or a stage of kind
//     `offer` carrying any result. An offer counts as an interview too, as the
//     Offered status does.
//
// A role is counted once however many sources say so: `interviews.roles` and
// `offers.roles` are distinct applications, and `by_source` says how many each
// source found, so the overlap is visible rather than added up. A stage on a
// role no application here knows (by id, or by employer and title through its
// evaluation) is an application in its own right, counted in
// `linkage.from_stages`, because an interview means one was sent. A stage file
// that will not read is said in a caveat, never read as no interviews.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { companyKey, titleKey } from "./ledger-keys.js";
import type { ProfileDirs } from "./profiles.js";
import { readTimelineFile, type Stage, type StageKind } from "./stages.js";
import { listDirectory } from "./storage.js";

/** The stage kinds that are an interview, when they carry a result. */
const INTERVIEW_STAGE_KINDS: ReadonlySet<StageKind> = new Set<StageKind>([
  "screening-call",
  "one-way-video",
  "interview",
  "final-interview",
  "assessment-centre",
]);

/** The header's rule for an interview from a stage. */
export function stageIsInterview(stage: Stage): boolean {
  if (stage.result === undefined) return false;
  if (stageIsOffer(stage)) return true;
  if (!INTERVIEW_STAGE_KINDS.has(stage.kind)) return false;
  return stage.result !== "pending" || stage.expected === false;
}

/** The header's rule for an offer from a stage. */
export function stageIsOffer(stage: Stage): boolean {
  if (stage.result === undefined) return false;
  return stage.result === "offer" || stage.kind === "offer";
}

/** Where an interview or an offer was read from. */
export type OutcomeSource = "status" | "mailbox" | "stages";

export interface SourcedCount {
  /** Distinct applications, however many sources found each. */
  roles: number;
  /** How many applications each source found. Overlapping: a role two sources found is in both. */
  by_source: Record<OutcomeSource, number>;
}

/**
 * Below this many applications, a cell reports its count and refuses a rate.
 *
 * Eight is a judgement, and a defensible floor rather than a statistical one:
 * one reply in eight is 12.5%, one in three is 33%, and the second reads as a
 * finding when it is a coin landing once.
 */
const MIN_CELL = 8;

/** Statuses that mean the employer came back with something. */
const REPLIED: ReadonlySet<string> = new Set([
  "Assessment",
  "Interviewing",
  "Offered",
  "Rejected",
]);

/** Statuses that mean the employer wanted to talk. A subset of REPLIED. */
const INTERVIEWED: ReadonlySet<string> = new Set(["Interviewing", "Offered"]);

/** The status that means an offer was made. */
const OFFERED: ReadonlySet<string> = new Set(["Offered"]);

/**
 * Reply signal kinds that mean the employer wanted to talk: the two that
 * `proposedStatus` in the pipeline's email-signals.ts maps to those statuses.
 * An assessment is a reply and is not an interview here either.
 */
const INTERVIEW_KINDS: ReadonlySet<string> = new Set(["interview", "offer"]);

/** The kinds the mailbox labeller files that are a reply about an application. */
const LABELLED_REPLY_KINDS = ["interview", "assessment", "offer", "rejection"] as const;
type LabelledReplyKind = (typeof LABELLED_REPLY_KINDS)[number];

/** Statuses that mean an application was actually sent. */
const SENT: ReadonlySet<string> = new Set([
  "Applied",
  "Assessment",
  "Interviewing",
  "Offered",
  "Rejected",
  "Ghosted",
]);

interface StatusHistoryEntry {
  status: string;
  at: string;
}

interface StatusOverride {
  status: string;
  updated_at?: string;
  history?: StatusHistoryEntry[];
}

interface LedgerEntry {
  job_id: string;
  company: string;
  title: string;
  board?: string;
  /** SEEK's own number for the ad, where the ledger recorded it. */
  board_job_id?: string;
  submitted_at: string;
}

interface SignalRecord {
  id?: string;
  job_id: string | null;
  kind: string;
  received_at: string;
  company?: string | null;
  role?: string;
}

/** One application SEEK confirmed by email (`MailboxApplication` in the pipeline). */
interface SeenRecord {
  received_at: string;
  role: string;
  company: string;
  seek_id: string | null;
}

interface LabelEntryShape {
  uid: string;
  subject: string;
  kind: string;
}

interface EvaluationShape {
  id: string;
  fitness_score?: number;
  scored_by?: string;
  url?: string;
  /** When Seeker first saw the ad. Not the employer's posting date, which no board states reliably. */
  scraped_at?: string;
  date_found?: string;
  company?: string;
  job_title?: string;
}

/** One row of a breakdown: a label, how many applications, how many replied. */
export interface OutcomeCell {
  label: string;
  applications: number;
  replies: number;
  /**
   * Null when the cell is too small to report, which is a different statement
   * from a rate of zero and must render differently.
   */
  rate: number | null;
  /**
   * Of those, how many reached an interview. Counted apart from replies
   * because a rejection is a reply, and a breakdown that cannot tell a quick no
   * from a screen cannot say where effort pays.
   */
  interviews: number;
  /** Same rule as `rate`: null under the minimum cell size. */
  interview_rate: number | null;
}

export interface OutcomesView {
  /** Applications counted, and where each was established from. */
  applications: number;
  linkage: {
    ledger_entries: number;
    /** Ledger entries whose job_id is an evaluation on disk. The rest cannot carry a score. */
    ledger_linked: number;
    /** Applications established from the operator's own status record. */
    from_status: number;
    /** Applications with a score attached, which is the denominator every rate below actually uses. */
    scored: number;
    /**
     * Applications known only from SEEK's confirmation email: in no ledger row
     * (by SEEK's number or by employer and title) and no evaluation a status names.
     */
    seek_confirmations: number;
    /** Applications known only from his own stages: no ledger row, status or confirmation has the role. */
    from_stages: number;
  };
  /** Applications that reached an interview, and which source said so. */
  interviews: SourcedCount;
  /** Applications that reached an offer, and which source said so. */
  offers: SourcedCount;
  /**
   * The stage file: `never` when nothing was ever recorded, `unreadable` when
   * it is there and will not parse. `with_result` counts the stages carrying a
   * result he chose.
   */
  stages: { state: "read" | "never" | "unreadable"; with_result: number };
  /** How small a cell has to be before it refuses to print a rate. */
  min_cell: number;
  by_score: { scored_by: string; cells: OutcomeCell[] }[];
  by_document: OutcomeCell[];
  by_letter: OutcomeCell[];
  /** By the shape the letter was written to, for applications that had one. */
  by_shape: OutcomeCell[];
  /** By days from Seeker first seeing the ad to the application going out. */
  by_freshness: OutcomeCell[];
  by_board: OutcomeCell[];
  /**
   * Days from application to the first reply, one entry per reply.
   *
   * A list rather than a mean: with a handful of replies a mean is one number
   * standing in for two, and the distribution is the honest shape.
   */
  days_to_reply: number[];
  /** Email signals on file, and how many of them say anything about an outcome. */
  signals: { total: number; outcome_bearing: number };
  /**
   * The replies the mailbox labeller filed as an interview, assessment, offer or
   * rejection, against the applications above. Those that match nothing are in
   * none of the figures, so they are counted out loud.
   */
  labelled_replies: LabelledReplies;
  /** What is missing, in words, so an empty chart is never mistaken for a finding. */
  caveats: string[];
}

export interface LabelledReplies {
  /**
   * `never` when the labeller has not run on this host (no mail-labels.json),
   * `unreadable` when the file is there and will not parse. Neither is "all
   * matched": a count over a record nobody could read says nothing.
   */
  state: "read" | "never" | "unreadable";
  /** Decided entries of the four reply kinds. */
  total: number;
  /** Tied to an application through a signal. */
  matched: number;
  /** Not turned into a signal by step 9 at all (outside its window, or read differently). */
  no_signal: number;
  /** Has a signal, and the signal ties to no application on file. */
  no_application: number;
  /** The unmatched ones (no_signal plus no_application), by what the labeller called them. */
  unmatched: Record<LabelledReplyKind, number>;
}

function emptyLabelled(state: LabelledReplies["state"]): LabelledReplies {
  return {
    state,
    total: 0,
    matched: 0,
    no_signal: 0,
    no_application: 0,
    unmatched: { interview: 0, assessment: 0, offer: 0, rejection: 0 },
  };
}

/** The ledger's own key for a role, or null when either half is empty. */
function roleKey(company: string | null | undefined, title: string | null | undefined): string | null {
  if (typeof company !== "string" || typeof title !== "string") return null;
  const c = companyKey(company);
  const t = titleKey(title);
  return c === "" || t === "" ? null : `${c}|${t}`;
}

/** Step 9's `signalId`: the mailbox id and the subject, so a label entry finds its signal. */
function signalIdOf(uid: string, subject: string): string {
  return createHash("sha1").update(`${uid}|${subject}`).digest("hex").slice(0, 12);
}

/**
 * The labeller's decided replies. A missing file is `never` and a file that
 * will not parse is `unreadable`; both are named, neither is an empty record.
 */
async function readLabelledEntries(
  file: string,
): Promise<{ state: "read"; entries: LabelEntryShape[] } | { state: "never" | "unreadable" }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "never" };
    console.error("[outcomes] mail-labels.json could not be read:", err);
    return { state: "unreadable" };
  }
  let parsed: { entries?: unknown } | null;
  try {
    parsed = JSON.parse(text) as { entries?: unknown } | null;
  } catch {
    return { state: "unreadable" };
  }
  const entries = parsed?.entries;
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) return { state: "unreadable" };
  const out: LabelEntryShape[] = [];
  for (const value of Object.values(entries)) {
    const e = value as { state?: unknown; kind?: unknown; uid?: unknown; subject?: unknown } | null;
    if (e === null || typeof e !== "object" || e.state !== "done") continue;
    if (typeof e.kind !== "string" || typeof e.uid !== "string" || typeof e.subject !== "string") continue;
    if (!(LABELLED_REPLY_KINDS as readonly string[]).includes(e.kind)) continue;
    out.push({ uid: e.uid, subject: e.subject, kind: e.kind });
  }
  return { state: "read", entries: out };
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function cell(label: string, rows: Application[]): OutcomeCell {
  const applications = rows.length;
  const replies = rows.filter((a) => a.replied).length;
  const interviews = rows.filter((a) => a.interviewed).length;
  const big = applications >= MIN_CELL;
  return {
    label,
    applications,
    replies,
    rate: big ? Math.round((replies / applications) * 100) : null,
    interviews,
    interview_rate: big ? Math.round((interviews / applications) * 100) : null,
  };
}

/** Distinct applications with any source, and each source's own count. */
function sourced(rows: Application[], of: (a: Application) => Set<OutcomeSource>): SourcedCount {
  const by_source: Record<OutcomeSource, number> = { status: 0, mailbox: 0, stages: 0 };
  let roles = 0;
  for (const row of rows) {
    const sources = of(row);
    if (sources.size === 0) continue;
    roles += 1;
    for (const s of sources) by_source[s] += 1;
  }
  return { roles, by_source };
}

/** The freshness buckets, in order. "not recorded" is its own, never folded in. */
const FRESHNESS = ["same day", "1-2 days", "3-7 days", "8 days or more", "not recorded"] as const;
type Freshness = (typeof FRESHNESS)[number];

const DAY_MS = 86_400_000;

function freshness(firstSeen: string | undefined, sentAt: string | null): Freshness {
  if (firstSeen === undefined || sentAt === null) return "not recorded";
  const gap = Date.parse(sentAt) - Date.parse(firstSeen);
  // A send recorded a day before the ad was first seen is a date-only ledger
  // entry meeting a timestamp; more than that is a record that does not add up.
  if (Number.isNaN(gap) || gap < -DAY_MS) return "not recorded";
  const days = Math.max(0, Math.floor(gap / DAY_MS));
  if (days === 0) return "same day";
  if (days <= 2) return "1-2 days";
  if (days <= 7) return "3-7 days";
  return "8 days or more";
}

/** Score band label: 90-99, 80-89 and so on. Ten-point bands, because the score is a 0-100 integer. */
function band(score: number): string {
  const low = Math.max(0, Math.min(90, Math.floor(score / 10) * 10));
  return `${low}-${low + 9}`;
}

function boardOf(evaluation: EvaluationShape | undefined, ledger: LedgerEntry | undefined): string {
  if (ledger?.board) return ledger.board;
  const url = evaluation?.url ?? "";
  if (url.includes("jora.com")) return "jora";
  if (url.includes("seek.com")) return "seek";
  if (url.includes("workforceaustralia")) return "workforce";
  if (url === "") return "unrecorded";
  return "employer board";
}

interface Application {
  id: string;
  score: number | null;
  scoredBy: string;
  replied: boolean;
  interviewed: boolean;
  offered: boolean;
  interviewSources: Set<OutcomeSource>;
  offerSources: Set<OutcomeSource>;
  /** The letter's recorded shape, "no letter", or "shape not recorded". */
  shape: string;
  freshness: Freshness;
  daysToReply: number | null;
  document: "tailored" | "variant" | "none";
  letter: boolean;
  board: string;
}

export async function getOutcomes(dirs: ProfileDirs): Promise<OutcomesView> {
  const [overrides, ledgerFile, signalsFile, meta, labelFile, stageFile] = await Promise.all([
    readJson<Record<string, StatusOverride>>(dirs.statusFile),
    readJson<{ entries?: LedgerEntry[] }>(join(dirs.syncRoot, "submission-ledger.json")),
    readJson<{ signals?: SignalRecord[]; applications_seen?: SeenRecord[] }>(join(dirs.syncRoot, "email-signals.json")),
    // Which roles have a pre-written variant attached rather than a tailored
    // body. Read from job-meta.json, the same place listDashboardJobs reads it:
    // the recorded assignment is the only evidence of where a body came from,
    // and the file's existence is not.
    readJson<Record<string, { resume_variant?: string }>>(dirs.metaFile),
    readLabelledEntries(join(dirs.syncRoot, "mail-labels.json")),
    readTimelineFile(dirs),
  ]);

  const ledger = Array.isArray(ledgerFile?.entries) ? ledgerFile.entries : [];
  const signals = Array.isArray(signalsFile?.signals) ? signalsFile.signals : [];
  const seen = Array.isArray(signalsFile?.applications_seen) ? signalsFile.applications_seen : [];
  const statuses = overrides ?? {};

  const evaluationFiles = new Set(
    (await listDirectory(dirs.jobsDir, `${dirs.slug} evaluations`, readdir)).filter((f) =>
      f.endsWith(".json"),
    ),
  );
  const letterFiles = new Set(
    (
      await listDirectory(dirs.coverLettersDir, `${dirs.slug} cover letters`, readdir).catch(
        () => [] as string[],
      )
    ).filter((f) => f.endsWith(".json")),
  );
  const resumeFiles = new Set(
    await listDirectory(dirs.resumesDir, `${dirs.slug} resumes`, readdir).catch(
      () => [] as string[],
    ),
  );

  const ledgerById = new Map<string, LedgerEntry>();
  for (const entry of ledger) ledgerById.set(entry.job_id, entry);
  const ledgerLinked = ledger.filter((e) => evaluationFiles.has(`${e.job_id}.json`)).length;

  // Signals that say something about an outcome, as opposed to an
  // acknowledgement or an advertisement closing. `email-scan.ts` is deliberate
  // that the second kind is not evidence about the candidate.
  const outcomeSignals = signals.filter((s) => s.kind !== "acknowledgement" && s.kind !== "other");

  // The union: every role the operator marked as sent, plus every ledger entry
  // that points at an evaluation. Keyed on the evaluation id, which is the only
  // key both sides share.
  const ids = new Set<string>();
  let fromStatus = 0;
  for (const [id, override] of Object.entries(statuses)) {
    const everSent =
      SENT.has(override.status) ||
      (override.history ?? []).some((h) => SENT.has(h.status));
    if (!everSent) continue;
    ids.add(id);
    fromStatus += 1;
  }
  // Every ledger entry, not only the ones that resolve to an evaluation.
  //
  // The first version added only the linked ones, which meant the view reported
  // 63 applications when 55 had been sent and 52 of those were nowhere in the
  // total. An analysis that silently drops most of its subject and prints a
  // clean number over the remainder is exactly the failure the caveats below
  // exist to prevent, committed one line above them.
  //
  // An unlinked entry contributes to the application count and to the board
  // breakdown, and is excluded from the score breakdown because it has no
  // score - which is stated rather than implied.
  for (const entry of ledger) ids.add(entry.job_id);

  // --- who each application is ----------------------------------------------
  interface Draft {
    id: string;
    evaluation: EvaluationShape | null;
    /** SEEK's own notice, for an application nothing else on file knows. */
    seen: SeenRecord | null;
    signals: SignalRecord[];
    /** His stages for the role that carry a result. */
    stages: Stage[];
  }
  const drafts: Draft[] = [];
  const draftById = new Map<string, Draft>();
  // The ledger's employer-and-title key, as channel-report.ts files a role: a
  // reply or a confirmation carries a name and a title and often no job id.
  const draftByKey = new Map<string, Draft>();
  const claimKey = (key: string | null, draft: Draft): void => {
    if (key !== null && !draftByKey.has(key)) draftByKey.set(key, draft);
  };
  for (const id of ids) {
    const evaluation = evaluationFiles.has(`${id}.json`)
      ? await readJson<EvaluationShape>(join(dirs.jobsDir, `${id}.json`))
      : null;
    const draft: Draft = { id, evaluation, seen: null, signals: [], stages: [] };
    drafts.push(draft);
    draftById.set(id, draft);
    const row = ledgerById.get(id);
    if (row !== undefined) claimKey(roleKey(row.company, row.title), draft);
    claimKey(roleKey(evaluation?.company, evaluation?.job_title), draft);
  }

  // SEEK's confirmations: an application SEEK confirmed that no ledger row has,
  // by SEEK's number or by employer and title, and no evaluation a status names.
  // On 1 October 2026 66 of the 207 SEEK had confirmed were in no ledger.
  const ledgerSeekIds = new Set<string>();
  for (const entry of ledger) {
    if (entry.board_job_id) ledgerSeekIds.add(entry.board_job_id);
    const imported = entry.job_id.match(/^imported:seek:(\d+)$/)?.[1];
    if (imported) ledgerSeekIds.add(imported);
  }
  let seekConfirmations = 0;
  for (const notice of seen) {
    if (notice.seek_id !== null && ledgerSeekIds.has(notice.seek_id)) continue;
    const key = roleKey(notice.company, notice.role);
    if (key === null || draftByKey.has(key)) continue;
    const draft: Draft = { id: `seek:${notice.seek_id ?? key}`, evaluation: null, seen: notice, signals: [], stages: [] };
    drafts.push(draft);
    draftById.set(draft.id, draft);
    draftByKey.set(key, draft);
    seekConfirmations += 1;
  }

  // His stages that carry a result, tied to an application by the role's id,
  // else by employer and title through its evaluation. A role no application
  // here knows becomes one: an interview means one was sent. Placed before the
  // replies are tied, so a reply about such a role finds it.
  let fromStages = 0;
  let stagesWithResult = 0;
  if (stageFile.state === "read") {
    for (const [jobId, timeline] of Object.entries(stageFile.timelines)) {
      const resulted = (Array.isArray(timeline?.stages) ? timeline.stages : []).filter((s) => s.result !== undefined);
      if (resulted.length === 0) continue;
      stagesWithResult += resulted.length;
      let draft = draftById.get(jobId);
      if (draft === undefined) {
        const evaluation = evaluationFiles.has(`${jobId}.json`)
          ? await readJson<EvaluationShape>(join(dirs.jobsDir, `${jobId}.json`))
          : null;
        const key = roleKey(evaluation?.company, evaluation?.job_title);
        draft = key === null ? undefined : draftByKey.get(key);
        if (draft === undefined) {
          draft = { id: jobId, evaluation, seen: null, signals: [], stages: [] };
          drafts.push(draft);
          draftById.set(jobId, draft);
          claimKey(key, draft);
          fromStages += 1;
        }
      }
      draft.stages.push(...resulted);
    }
  }

  // A reply ties to an application by its job id, else by employer and title.
  // The first draft with a key owns it, so one reply is never counted twice.
  const tied = new Set<SignalRecord>();
  for (const signal of outcomeSignals) {
    const draft =
      (signal.job_id !== null ? draftById.get(signal.job_id) : undefined) ??
      draftByKey.get(roleKey(signal.company, signal.role) ?? "");
    if (draft === undefined) continue;
    draft.signals.push(signal);
    tied.add(signal);
  }

  const applications: Application[] = [];
  for (const draft of drafts) {
    const { id, evaluation } = draft;
    const override = statuses[id];

    // Ever, not only now: a role that went to interview and was then rejected
    // reached an interview, and its current status says Rejected. A mailbox
    // invitation counts the same, whatever the person did or did not record,
    // and so does a stage he gave a result.
    const everStatus = (wanted: ReadonlySet<string>): boolean =>
      wanted.has(override?.status ?? "") || (override?.history ?? []).some((h) => wanted.has(h.status));
    const interviewSources = new Set<OutcomeSource>();
    if (everStatus(INTERVIEWED)) interviewSources.add("status");
    if (draft.signals.some((s) => INTERVIEW_KINDS.has(s.kind))) interviewSources.add("mailbox");
    if (draft.stages.some(stageIsInterview)) interviewSources.add("stages");
    const offerSources = new Set<OutcomeSource>();
    if (everStatus(OFFERED)) offerSources.add("status");
    if (draft.signals.some((s) => s.kind === "offer")) offerSources.add("mailbox");
    if (draft.stages.some(stageIsOffer)) offerSources.add("stages");
    const interviewed = interviewSources.size > 0;
    const offered = offerSources.size > 0;
    const replied = REPLIED.has(override?.status ?? "") || draft.signals.length > 0 || interviewed;

    // Days from the first "sent" status to the first reply. Both have to be on
    // file; a reply with no recorded send date contributes a reply and no
    // duration rather than a guessed one.
    let daysToReply: number | null = null;
    const history = override?.history ?? [];
    const sentAt =
      history.find((h) => SENT.has(h.status))?.at ??
      ledgerById.get(id)?.submitted_at ??
      draft.seen?.received_at ??
      null;
    const signalTimes = draft.signals
      .map((s) => s.received_at)
      .filter((at) => !Number.isNaN(Date.parse(at)))
      .sort((a, b) => Date.parse(a) - Date.parse(b));
    const repliedAt = history.find((h) => REPLIED.has(h.status))?.at ?? signalTimes[0] ?? null;
    if (replied && sentAt !== null && repliedAt !== null) {
      const gap = Date.parse(repliedAt) - Date.parse(sentAt);
      if (!Number.isNaN(gap) && gap >= 0) daysToReply = Math.round(gap / 86_400_000);
    }

    let shape = "no letter";
    if (letterFiles.has(`${id}.json`)) {
      const letter = await readJson<{ shape?: unknown }>(join(dirs.coverLettersDir, `${id}.json`));
      shape = typeof letter?.shape === "string" && letter.shape !== "" ? letter.shape : "shape not recorded";
    }

    const hasVariant = meta?.[id]?.resume_variant !== undefined;
    const resumeName = (evaluation as { resume_path?: string } | null)?.resume_path;
    const hasResume = typeof resumeName === "string" && resumeFiles.has(resumeName);

    applications.push({
      id,
      score: typeof evaluation?.fitness_score === "number" ? evaluation.fitness_score : null,
      // Absent is its own group and is never folded into either instrument.
      scoredBy: evaluation?.scored_by ?? "unrecorded",
      replied,
      interviewed,
      offered,
      interviewSources,
      offerSources,
      shape,
      freshness: freshness(evaluation?.scraped_at ?? evaluation?.date_found, sentAt),
      daysToReply,
      document: hasVariant ? "variant" : hasResume ? "tailored" : "none",
      letter: letterFiles.has(`${id}.json`),
      board: draft.seen !== null ? "seek" : boardOf(evaluation ?? undefined, ledgerById.get(id)),
    });
  }

  // The labeller's replies against those applications. A reply with no signal
  // was never read by step 9 (outside its window, or read as something else); a
  // reply whose signal ties to nothing names an employer with no application on
  // file. Neither is in any figure on this page.
  const labelled = emptyLabelled(labelFile.state);
  if (labelFile.state === "read") {
    const signalById = new Map<string, SignalRecord>();
    for (const signal of signals) if (typeof signal.id === "string") signalById.set(signal.id, signal);
    for (const entry of labelFile.entries) {
      labelled.total += 1;
      const signal = signalById.get(signalIdOf(entry.uid, entry.subject));
      if (signal !== undefined && tied.has(signal)) {
        labelled.matched += 1;
        continue;
      }
      if (signal === undefined) labelled.no_signal += 1;
      else labelled.no_application += 1;
      labelled.unmatched[entry.kind as LabelledReplyKind] += 1;
    }
  }

  const scored = applications.filter((a) => a.score !== null);

  // --- breakdowns -----------------------------------------------------------
  const byScore: { scored_by: string; cells: OutcomeCell[] }[] = [];
  const instruments = [...new Set(scored.map((a) => a.scoredBy))].sort();
  for (const instrument of instruments) {
    const group = scored.filter((a) => a.scoredBy === instrument);
    const bands = [...new Set(group.map((a) => band(a.score as number)))].sort().reverse();
    byScore.push({
      scored_by: instrument,
      cells: bands.map((label) => cell(label, group.filter((a) => band(a.score as number) === label))),
    });
  }

  const group = <T extends string>(
    key: (a: Application) => T,
    labels: readonly T[],
  ): OutcomeCell[] =>
    labels.map((label) => cell(label, applications.filter((a) => key(a) === label)));

  const boards = [...new Set(applications.map((a) => a.board))].sort();

  const caveats: string[] = [];
  if (ledger.length > 0 && ledgerLinked < ledger.length) {
    caveats.push(
      `${ledger.length - ledgerLinked} of ${ledger.length} ledger entries were imported from a ` +
        `board's own applied-jobs list rather than applied to through Seeker, so they carry no ` +
        `score and cannot appear in the score breakdown.`,
    );
  }
  if (seekConfirmations > 0) {
    caveats.push(
      `${seekConfirmations} ${seekConfirmations === 1 ? "application is" : "applications are"} known only from SEEK's ` +
        `confirmation email: in no ledger row and no status of yours. They are counted in the totals ` +
        `and under the seek board, and carry no score.`,
    );
  }
  if (applications.length > 0 && scored.length < applications.length) {
    caveats.push(
      `${applications.length - scored.length} of ${applications.length} applications have no ` +
        `evaluation on disk and therefore no score. They are counted in the totals and in the ` +
        `board breakdown, and every rate by score is over the other ${scored.length}.`,
    );
  }
  if (outcomeSignals.length === 0 && signals.length > 0) {
    caveats.push(
      `${signals.length} email signals are on file and none of them reports an outcome — they ` +
        `are acknowledgements and advertisement closures. Replies here come from statuses you ` +
        `set yourself.`,
    );
  }
  if (labelled.state === "unreadable") {
    caveats.push(
      "The mailbox labeller's record (mail-labels.json) could not be read, so how many labelled " +
        "replies match no application is not known. That is not the same as all of them matching.",
    );
  }
  const unmatchedReplies = labelled.no_signal + labelled.no_application;
  if (labelled.state === "read" && unmatchedReplies > 0) {
    const { interview, assessment, offer, rejection } = labelled.unmatched;
    caveats.push(
      `${unmatchedReplies} of ${labelled.total} replies the mailbox labeller filed as an interview, ` +
        `assessment, offer or rejection match no application on file (${interview + assessment + offer} ` +
        `asking for something, ${rejection} rejections; ${labelled.no_signal} never became a signal ` +
        `and ${labelled.no_application} name an employer with no application here). They are in ` +
        `none of the figures on this page, so interviews and replies are a floor.`,
    );
  }
  if (stageFile.state === "unreadable") {
    caveats.push(
      "Your stage timeline (stages.json) could not be read, so no interview or offer you recorded " +
        "on a role page is counted here. That is not the same as none.",
    );
  }
  if (fromStages > 0) {
    caveats.push(
      `${fromStages} ${fromStages === 1 ? "application is" : "applications are"} known only from a stage ` +
        `you recorded with a result: in no ledger row, status or SEEK confirmation. They are counted ` +
        `in the totals, because an interview means an application went out.`,
    );
  }
  if (applications.filter((a) => a.replied).length === 0) {
    caveats.push(
      "No application on file has a reply recorded, so every rate below is zero over its own " +
        "denominator. That is a statement about what has been recorded, not about what happened: " +
        "a reply that was never entered as a status and never matched by the mailbox scan is " +
        "invisible here.",
    );
  }

  return {
    applications: applications.length,
    linkage: {
      ledger_entries: ledger.length,
      ledger_linked: ledgerLinked,
      from_status: fromStatus,
      scored: scored.length,
      seek_confirmations: seekConfirmations,
      from_stages: fromStages,
    },
    interviews: sourced(applications, (a) => a.interviewSources),
    offers: sourced(applications, (a) => a.offerSources),
    stages: { state: stageFile.state, with_result: stagesWithResult },
    min_cell: MIN_CELL,
    by_score: byScore,
    by_document: group((a) => a.document, ["tailored", "variant", "none"] as const),
    by_letter: [
      cell("with a letter", applications.filter((a) => a.letter)),
      cell("without", applications.filter((a) => !a.letter)),
    ],
    by_shape: [...new Set(applications.filter((a) => a.letter).map((a) => a.shape))]
      .sort()
      .map((label) => cell(label, applications.filter((a) => a.letter && a.shape === label))),
    by_freshness: group((a) => a.freshness, FRESHNESS),
    by_board: boards.map((label) => cell(label, applications.filter((a) => a.board === label))),
    days_to_reply: applications
      .map((a) => a.daysToReply)
      .filter((d): d is number => d !== null)
      .sort((a, b) => a - b),
    signals: { total: signals.length, outcome_bearing: outcomeSignals.length },
    labelled_replies: labelled,
    caveats,
  };
}
