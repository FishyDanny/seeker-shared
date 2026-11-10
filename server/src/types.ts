// Shared types for the Seeker backend. Mirrors /schema/job.schema.json.
// No implicit any anywhere — every shape is an explicit interface.

/**
 * The application pipeline.
 *
 * "New Match" through "Offered" are stages a live application moves through;
 * the last four are outcomes. Splitting the outcomes out is what makes response
 * rate and ghost rate answerable at all: with a single "Archived" bucket, a role
 * that was rejected, one that went silent and one the operator never wanted are
 * indistinguishable after the fact.
 *
 * "Ghosted" is a judgement the operator makes, not one Seeker infers from
 * silence — an employer who is slow is not an employer who has ghosted you.
 */
export type JobStatus =
  | "New Match"
  | "Applied"
  | "Assessment"
  | "Interviewing"
  | "Offered"
  | "Rejected"
  | "Ghosted"
  | "Withdrawn"
  | "Archived";

/** Every status, in pipeline order. The single source of truth for validation. */
export const JOB_STATUSES: JobStatus[] = [
  "New Match",
  "Applied",
  "Assessment",
  "Interviewing",
  "Offered",
  "Rejected",
  "Ghosted",
  "Withdrawn",
  "Archived",
];

/** Statuses where the application is over. No further action is recommended. */
export const TERMINAL_STATUSES: JobStatus[] = [
  "Rejected",
  "Ghosted",
  "Withdrawn",
  "Archived",
];

/**
 * Statuses that mean the employer came back, whatever the answer was.
 * "Applied" is not one: an application with no reply has not had a response.
 */
export const RESPONDED_STATUSES: JobStatus[] = [
  "Assessment",
  "Interviewing",
  "Offered",
  "Rejected",
];

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === "string" && (JOB_STATUSES as string[]).includes(value);
}

export interface TalkingPoint {
  pain_point: string;
  evidence_block_id: string;
  pitch: string;
}

/**
 * How a fitness_score was arrived at, as recorded by the scoring step.
 *
 * This is written at scoring time and never recomputed. The components cannot
 * be recovered from ad_keywords_matched/missing after the fact: the requirement
 * set the scorer worked from is not the same size as those two arrays combined,
 * so deriving a breakdown from them produces numbers that look authoritative
 * and are wrong. Jobs scored before this field existed simply do not have it,
 * and the dashboard says so rather than filling the gap.
 */
export interface ScoreBreakdown {
  /** Size of the requirement set R extracted from the ad. */
  requirement_count: number;
  /** How many of those had an available block behind them. */
  matched_count: number;
  /** matched / requirement_count x 60. */
  keyword_score: number;
  /** 0-40, for metrics that credibly satisfy the ad's quantitative asks. */
  metric_score: number;
  /** Why metric_score landed where it did, in one or two sentences. */
  metric_rationale?: string;
}

export interface JobOpportunity {
  id: string;
  /**
   * Which search track brought this role in.
   *
   * A label saying which keyword list matched the title, and nothing about
   * whether the role suits -- that is the score's job. Absent on evaluations
   * written before tracks existed and on any profile that declares none, and
   * absent renders no badge rather than a default one: attributing a role to a
   * discipline nothing matched it against is a wrong label, and a missing label
   * is visibly missing.
   */
  track?: string;

  job_title: string;
  company: string;
  location?: string;
  salary_range?: string;
  url: string;
  date_found: string;
  fitness_score: number;
  gap_analysis: string;
  talking_points: TalkingPoint[];
  resume_path: string;
  status: JobStatus;
  source_of_truth_blocks: string[];
  ad_keywords_matched?: string[];
  ad_keywords_missing?: string[];
  score_breakdown?: ScoreBreakdown;
  scraped_at?: string;
  evaluated_at?: string;
  /**
   * Which instrument produced this score. See pipeline/src/types.ts.
   *
   * Absent, or "skill", means Claude judged it; "deterministic-lexical" and
   * "deterministic-semantic" mean score.ts calculated it. Served to the dashboard
   * because the two share a 0-100 scale and are not the same measurement — a 68
   * from one is a judgement about whether the experience meets the ad, a 68 from
   * the other is a calibrated guess from keyword coverage and title seniority.
   * Nothing else on screen would tell a reader which they are looking at.
   */
  scored_by?: string;
}

// The raw object Hermes writes; status is optional there and defaulted by the store.
/** Why a role is not open to this candidate, and the sentence that says so. */
export interface RoleRestriction {
  rule: string;
  evidence: string;
}

export interface RawJobFile {
  id: string;
  /**
   * Which search track brought this role in.
   *
   * A label saying which keyword list matched the title, and nothing about
   * whether the role suits -- that is the score's job. Absent on evaluations
   * written before tracks existed and on any profile that declares none, and
   * absent renders no badge rather than a default one: attributing a role to a
   * discipline nothing matched it against is a wrong label, and a missing label
   * is visibly missing.
   */
  track?: string;

  /**
   * Set when the ad reserves the role for a group, by the pipeline's own
   * detector. Not a gap in experience — these usually match well, which is why
   * they score 96 to 97 and sit at the top of the board.
   */
  restricted?: RoleRestriction;
  job_title: string;
  company: string;
  location?: string;
  salary_range?: string;
  url: string;
  date_found: string;
  fitness_score: number;
  gap_analysis: string;
  talking_points: TalkingPoint[];
  resume_path: string;
  status?: JobStatus;
  source_of_truth_blocks: string[];
  ad_keywords_matched?: string[];
  ad_keywords_missing?: string[];
  score_breakdown?: ScoreBreakdown;
  scraped_at?: string;
  evaluated_at?: string;
  scored_by?: string;
}

export interface StatusChange {
  status: JobStatus;
  at: string;
}

/**
 * One job's dashboard-owned state.
 *
 * `history` was added after the file already existed in the wild, so it is
 * optional: an entry written by the older shape is still valid and the reader
 * synthesises a single-entry history from `status` and `updated_at`.
 */
export interface StatusOverrideEntry {
  status: JobStatus;
  updated_at: string;
  history?: StatusChange[];
}

export interface StatusOverrides {
  // job id -> the operator's state for that job
  [jobId: string]: StatusOverrideEntry;
}

/** One logged message about a job. Manually entered today; see correspondence.ts. */
export interface CorrespondenceEntry {
  id: string;
  /** Who sent it, from the operator's point of view. */
  direction: "sent" | "received";
  /** ISO 8601. The date on the message, not when it was logged. */
  at: string;
  subject: string;
  from?: string;
  body?: string;
  /** How it got here. "manual" is the only producer at present. */
  origin: "manual";
  logged_at: string;
}

export type TimelineKind =
  | "scraped"
  | "scored"
  | "resume_rendered"
  | "status"
  | "correspondence"
  | "action";

export interface TimelineEvent {
  kind: TimelineKind;
  at: string;
  label: string;
  detail?: string;
  /** True for events that have not happened yet, such as a follow-up falling due. */
  upcoming?: boolean;
}

export type ActionId =
  | "review_resume"
  | "tailor_cover_letter"
  | "contact_hiring_manager"
  | "apply_before_deadline"
  | "follow_up_email"
  | "log_correspondence"
  | "rehearse_talking_points";

/**
 * `blocked` means the action cannot be started yet (no PDF to review).
 * `waiting` means it is not due yet and carries a `due_at`.
 */
export type ActionState = "recommended" | "waiting" | "blocked" | "done" | "dismissed";

export interface RecommendedAction {
  id: ActionId;
  label: string;
  /** Why this is being suggested now, or what is holding it up. */
  detail: string;
  state: ActionState;
  due_at?: string;
  completed_at?: string;
  /**
   * True when the state is observed from pipeline data rather than recorded by
   * the operator — a logged email completes "log the correspondence" by itself.
   * These cannot be ticked by hand, so the UI renders them differently.
   */
  automatic: boolean;
}

/** What the operator recorded about an action. Everything else is derived. */
export interface ActionRecord {
  state: "done" | "dismissed";
  at: string;
}

export interface JobActionRecords {
  [actionId: string]: ActionRecord;
}

export interface ActionsFile {
  [jobId: string]: JobActionRecords;
}

export type JobPriority = "High" | "Medium" | "Low";

export const JOB_PRIORITIES: JobPriority[] = ["High", "Medium", "Low"];

export function isJobPriority(value: unknown): value is JobPriority {
  return typeof value === "string" && (JOB_PRIORITIES as string[]).includes(value);
}

/**
 * Operator-entered detail about a role that no pipeline step can know.
 *
 * The closing date in particular is typed in, never parsed out of the ad body.
 * A wrongly extracted date does not degrade gracefully — it means a missed
 * application, and an ad that says "applications close soon" or quotes a date in
 * a timezone nobody stated is exactly the input that produces one.
 */
export interface JobMeta {
  priority?: JobPriority;
  /** ISO date (YYYY-MM-DD). Applications close at the end of this day. */
  deadline?: string;
  notes?: string;
  /** Only meaningful once the role reaches Rejected. */
  rejection_reason?: string;
  /**
   * Name of the pre-written resume variant attached to this role, if any. Absent
   * means the resume is bespoke (or that there is none). The variant's text was
   * copied into sync/<slug>/resumes/<id>.txt at attach time, so this records
   * which one it came from — the copy itself carries no provenance.
   */
  resume_variant?: string;
  updated_at?: string;
}

export interface JobMetaFile {
  [jobId: string]: JobMeta;
}

/** The raw ad behind a job, when it is still on disk. */
export interface JobAd {
  id: string;
  source?: string;
  url: string;
  body: string;
  scraped_at?: string;
}

export interface JobFilterVerdict {
  in_scope: boolean;
  disqualifier: string;
  reason: string;
}

// Contact discovery. Mirrors the shapes in pipeline/src/types.ts, plus the
// operator-owned half the pipeline never sees.

export type ContactSourceKind = "ad" | "correspondence" | "provider" | "pattern" | "operator";

export type ContactVerification =
  | "unchecked"
  | "no_mx"
  | "mx_ok"
  | "smtp_accepted"
  | "smtp_rejected"
  | "catch_all"
  | "inconclusive";

export interface ContactEvidence {
  summary: string;
  quote?: string;
  url?: string;
}

export interface ContactCandidate {
  id: string;
  email: string;
  name?: string;
  role_title?: string;
  domain: string;
  source: ContactSourceKind;
  confidence: number;
  verification: ContactVerification;
  verified_at?: string;
  evidence: ContactEvidence;
  found_at: string;
  /** A shared mailbox — careers@, hr@ — rather than a person's. */
  generic?: boolean;
}

export interface DomainCandidate {
  domain: string;
  origin: string;
  mx: boolean | null;
  confidence: number;
}

export interface ContactAttempt {
  source: ContactSourceKind | "domain";
  detail: string;
  found: number;
  error?: string;
}

export interface ContactReport {
  job_id: string;
  company: string;
  domains: DomainCandidate[];
  candidates: ContactCandidate[];
  attempted: ContactAttempt[];
  generated_at: string;
  provider: string;
  /**
   * What the ad printed beyond addresses (9 November 2026, W18), read and
   * quoted by pipeline step 6. Absent on a report written before then, which
   * is not the same as the ad naming nobody.
   */
  people?: ContactPerson[];
  phones?: ContactPhone[];
  recruiter_posted?: boolean;
}

/** A person the ad names as the one to contact, quoted. */
export interface ContactPerson {
  name: string;
  role_title?: string;
  quote: string;
}

/** A phone number the ad printed, as printed, with the sentence around it. */
export interface ContactPhone {
  number: string;
  name?: string;
  quote: string;
}

/**
 * What the operator decided about one candidate.
 *
 * "confirmed" means they established it themselves — a reply landed, LinkedIn
 * agreed, someone said so on the phone. It is not a synonym for "looks right":
 * confirming promotes a guess to a fact in every view that reads this file, and
 * nothing downstream re-derives it.
 */
export interface ContactDecision {
  state: "confirmed" | "rejected";
  at: string;
  /** How they established it. Free text, theirs. */
  note?: string;
}

/**
 * One role's contact state, owned by the dashboard.
 *
 * Kept apart from the discovery report for the same reason cover-letter edits
 * are kept apart from the generated letter: the report is a pipeline artefact
 * that may be regenerated at any time, and re-running discovery must not wipe a
 * verdict or a hand-typed address.
 */
export interface JobContactState {
  /** candidate id -> verdict */
  verdicts: { [candidateId: string]: ContactDecision };
  /** Addresses the operator found and typed in themselves. */
  manual: ContactCandidate[];
}

export interface ContactStateFile {
  [jobId: string]: JobContactState;
}

/** One candidate as the dashboard sees it: the record plus the operator's verdict. */
export interface ContactView extends ContactCandidate {
  decision?: ContactDecision;
  /**
   * True when this address is safe to treat as a real person's: it was published
   * in the ad, it has already written to you, or you confirmed it yourself.
   * A constructed address is never established, however plausible it looks.
   */
  established: boolean;
}

export interface ContactsView {
  job_id: string;
  /** Null until discovery has been run for this role. */
  report: ContactReport | null;
  /** Every candidate, established first, then by confidence. */
  contacts: ContactView[];
  /** Copied from the report so the panel can explain an empty result. */
  domains: DomainCandidate[];
  attempted: ContactAttempt[];
  provider: string;
  generated_at: string | null;
}

/**
 * A follow-up email drafted for one role.
 *
 * Assembled deterministically from artefacts that already passed the guardrails
 * — the evaluation's talking points, each of which cites its block — rather than
 * written fresh. That is the whole reason it is safe to generate at all: nothing
 * here is a new claim about the operator's experience, so there is no new claim
 * to fabricate. The connective sentences say nothing about them.
 */
export interface OutreachDraft {
  job_id: string;
  to: string | null;
  recipient_name: string | null;
  subject: string;
  /** Paragraphs, in order. The operator edits before sending; nothing sends itself. */
  paragraphs: string[];
  /** Every block cited by the talking points this draft reuses. */
  source_of_truth_blocks: string[];
  /** A mailto: URL with the subject and body prefilled, when an address is known. */
  mailto: string | null;
  /** Why the draft is thin, when it is — no talking points, no confirmed address. */
  warnings: string[];
}

export interface JobDetail {
  job: JobOpportunity & {
    resume_ready: boolean;
    resume_source: "tailored" | "variant" | "none";
    cover_letter_ready: boolean;
  };
  /**
   * Null when the raw ad is no longer on disk. Seed data has never had one, so
   * this is a normal state and the UI renders an explanation rather than a
   * blank panel.
   */
  ad: JobAd | null;
  filter: JobFilterVerdict | null;
  timeline: TimelineEvent[];
  correspondence: CorrespondenceEntry[];
  actions: RecommendedAction[];
  meta: JobMeta;
}