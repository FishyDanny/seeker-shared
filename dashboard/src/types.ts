// Frontend types — mirror the backend DashboardJob shape. No implicit any.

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

/** Every status, in pipeline order. */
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

export type JobPriority = "High" | "Medium" | "Low";

export const JOB_PRIORITIES: JobPriority[] = ["High", "Medium", "Low"];

export interface JobMeta {
  priority?: JobPriority;
  /** ISO date, YYYY-MM-DD. Entered by the operator, never parsed from an ad. */
  deadline?: string;
  notes?: string;
  rejection_reason?: string;
  /**
   * Which pre-written variant is attached. Set by the variant picker, not the
   * notes form: it records what was attached, not something typed.
   */
  resume_variant?: string;
  updated_at?: string;
}

export interface TalkingPoint {
  pain_point: string;
  evidence_block_id: string;
  pitch: string;
}

/**
 * The scorer's working, as it recorded it. Optional: jobs scored before the
 * field existed do not have one, and it is never derived client-side — the
 * keyword arrays do not add up to the requirement set, so a computed breakdown
 * would be a confident guess wearing the clothes of a record.
 */
export interface ScoreBreakdown {
  requirement_count: number;
  matched_count: number;
  keyword_score: number;
  metric_score: number;
  metric_rationale?: string;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** One `- Label: value` bullet in USER.md's Operator Profile. */
export interface OperatorEntry {
  label: string;
  value: string;
  /**
   * Indented lines hanging under the bullet, shown beside the field read-only.
   *
   * Never editable, and that is deliberate. A years-of-experience entry can
   * carry a caution such as "Never let that become a claim of that many years of
   * employment" as a continuation — a caution the apply panel surfaces beside the
   * value, and the reason a form gets answered honestly. An editor that rewrote
   * the entry wholesale would drop it silently.
   */
  continuations: string[];
  line: number;
}

export interface PolicyRange {
  min: number;
  max: number;
}

/** What somebody agreed to before applications could be sent for them. */
export interface PolicyConsentView {
  granted_at: string;
  version: string;
  withdrawn_at?: string;
  /** False when the wording has changed since they agreed. Reported, not enforced. */
  current: boolean;
}

export interface PolicySettings {
  /**
   * What the file says, which is not the same as whether anything will be
   * sent. `applying` is that. The two differ when somebody turned it on and
   * later withdrew their agreement.
   */
  enabled: boolean;
  /** Null when nobody has agreed. */
  consent: PolicyConsentView | null;
  /** `enabled` and consent together -- what the autopilot will actually do. */
  applying: boolean;
  boards: string[];
  dailyCap: number;
  maxFormReadsPerRun: number;
  minScore: number;
  /**
   * The higher bar for a role that is not early-career (graduate, junior,
   * intern, trainee). Null when there is none and every role uses `minScore`.
   * The autopilot takes the larger of the two, so a bar at or under the floor
   * binds nothing and the server refuses one.
   */
  minScoreOtherLevels: number | null;
  /** Early-career roles are considered first in each run. Ordering only. */
  preferEarlyCareer: boolean;
  /**
   * Hold an ad that sets its own application test instead of sending it.
   * Stops applications only. Absent from a server that predates the field,
   * which is why the panel reads it as `=== true`.
   */
  holdAdsWithInstructions: boolean;
  /**
   * Send only roles in these families, and read them in this order. Empty
   * sends every family. Stops applications only; the saved order is the
   * person's, so it is never sorted.
   */
  onlyFamilies: string[];
  /**
   * Skip a role in another discipline whose degree the person lacks. Stops
   * applications only. Like `holdAdsWithInstructions`, absent from a server
   * that predates it, so the panel reads it as `=== true`.
   */
  skipOtherDisciplines: boolean;
  /**
   * Skip a role whose title names sales work. Stops applications only. Absent
   * from a server that predates it, so the panel reads it as `=== true`.
   */
  skipSalesTitles: boolean;
  duplicateCooldownDays: number;
  /**
   * Days after applying to an employer before another role there may be
   * applied to. 0 turns it off. Stops applications only.
   */
  employerCooldownDays: number;
  /**
   * Days after an ad was first seen that it may still take a slot, whatever has
   * confirmed it open since. 0 turns it off. Stops applications only.
   */
  maxDaysSinceFirstSeen: number;
  employerBlocklist: string[];
  maxYearsGateBeyondRecord: number;
  forcedChoice: "skip" | "lowest-with-recorded-explanation";
  betweenApplicationsSeconds: PolicyRange;
}

/**
 * One change to the standing policy.
 *
 * `consent` is a verb here and a record in `PolicySettings`, which is why this
 * is not simply `Partial<PolicySettings>` -- "grant" is an instruction to the
 * server, not a value a client may write. The server sets `granted_at` and the
 * digest itself; a client that could post them could post an agreement to
 * wording nobody ever displayed.
 *
 * `applying` is omitted for the same reason from the other direction: it is
 * derived from `enabled` and the consent record, so a client sending it would
 * be asserting a conclusion rather than asking for a change.
 */
export type PolicyPatch = Omit<Partial<PolicySettings>, "consent" | "applying"> & {
  confirm?: string;
  consent?: "grant" | "withdraw";
};

export interface KeyStatus {
  present: boolean;
  /** Enough to tell one key from another; never enough to use one. */
  fingerprint: string | null;
  source: "environment" | "file" | "none";
}

/**
 * Where judgement comes from.
 *
 * `claude-code` — a person's Claude Code session runs the skill against the
 * repository. No key, no spend. `api-key` — additionally lets an unattended host
 * classify mailbox replies itself, which is the only thing a key buys.
 * `local-router` — the same, through a router this install already runs, so
 * there is nothing to obtain and nothing to install. A smaller model than
 * Claude, which the page says rather than letting somebody infer it from worse
 * output.
 */
export type ModelAccess = "claude-code" | "api-key" | "local-router";

export interface SotSections {
  operatorEntries: OperatorEntry[];
  education: string;
  skills: string;
  resumeSummary: string;
  resumeContactLine: string;
}

/** The built-in router, if this install runs one. Never carries a credential. */
export interface RouterStatus {
  configured: boolean;
  url: string | null;
  model: string | null;
}

export interface Judgement {
  mode: ModelAccess;
  key: KeyStatus;
  /** The mode expects a key and none is stored. The inverse is fine and is not flagged. */
  needs_key: boolean;
  unattended_email_classification: boolean;
  router: RouterStatus;
  /**
   * Which route is actually taken right now, whatever tab is on screen.
   *
   * Sent by the server rather than worked out here. A page that decided this
   * for itself would eventually decide differently from the pipeline, and the
   * symptom is a panel reporting a model that nothing is calling.
   *
   * `claude-cli` is Danny's Claude subscription through the official CLI on
   * the server, for a profile it is set up for (23 October 2026).
   */
  in_force: ModelAccess | "claude-cli" | "none";
  /**
   * For this profile: whether Claude through the CLI is set up to score, and
   * whether the server holds a sign-in for it. Set up with no sign-in is not in
   * force, and the page says so. Null read for the host; absent on an older
   * server.
   */
  claude_cli?: { scores: boolean; signed_in: boolean } | null;
}

export interface SeekConnection {
  exists: boolean;
  age_hours: number | null;
  /** Null means no readable expiry was found — "cannot tell", never "expired". */
  token_expires_at: string | null;
  expired: boolean | null;
  login_command: string;
}

export interface SettingsView {
  policy: PolicySettings;
  key: KeyStatus;
  judgement: Judgement;
  seek: SeekConnection;
  entries: OperatorEntry[];
  /** Whether settings mutations need an x-seeker-token header. */
  token_required: boolean;
  /** The phrase that must be typed to turn unattended applications on. */
  enable_confirmation: string;
  /** The consent wording, served by the server so there is no third copy of it. */
  apply_consent: { version: string; text: string; sha: string };
}

// ---------------------------------------------------------------------------
// Profile health — is the Source of Truth ready, and do the documents match it?
// ---------------------------------------------------------------------------

export type ReadinessSeverity = "blocker" | "warning" | "note";

export interface ReadinessFinding {
  severity: ReadinessSeverity;
  /** Stable code, so grouping never depends on parsing the title. */
  code: string;
  title: string;
  detail: string;
  /** The exact block ids or lines at fault. */
  items: string[];
  remedy?: string;
}

export interface ReadinessReport {
  profile: string;
  generated_at: string;
  blocks_total: number;
  blocks_available: number;
  blocks_blocked: Array<{ id: string; placeholders: string[] }>;
  /** Available AND placed — the blocks that will actually render in a resume. */
  blocks_placeable: number;
  answers_total: number;
  answers_answered: number;
  answers_unanswered: string[];
  findings: ReadinessFinding[];
}

/**
 * `unknown` is a real verdict and never collapses into `current`.
 *
 * An artefact written before block digests were recorded is not evidence of
 * anything. Counting it as current is the false assurance the whole check exists
 * to avoid, so the UI keeps the three apart.
 */
export type StaleVerdict = "stale" | "unknown" | "current";

export interface StaleFinding {
  kind: string;
  id: string;
  verdict: StaleVerdict;
  changed: string[];
  removed: string[];
  detail: string;
}

export interface StaleReport {
  profile: string;
  generated_at: string;
  findings: StaleFinding[];
  counts: Record<string, { stale: number; unknown: number; current: number }>;
}

export interface ProfileHealth {
  readiness: ReadinessReport | null;
  readiness_error: string | null;
  staleness: StaleReport | null;
  staleness_error: string | null;
}

// ---------------------------------------------------------------------------
// Reminders — closing dates and follow-ups falling due across the whole board
// ---------------------------------------------------------------------------

export type ReminderBucket = "overdue" | "today" | "soon" | "later";

export interface Reminder {
  job_id: string;
  company: string;
  job_title: string;
  status: JobStatus;
  fitness_score: number;
  action_id: ActionId;
  label: string;
  detail: string;
  due_at?: string;
  /** Whole days from today; negative once it has passed. */
  days_until: number | null;
  bucket: ReminderBucket;
}

export interface RemindersView {
  generated_at: string;
  reminders: Reminder[];
  counts: Record<ReminderBucket, number>;
  /** Live roles with no closing date recorded, so the list's coverage is legible. */
  without_deadline: number;
}

export interface DashboardJob {
  id: string;
  job_title: string;
  company: string;
  /**
   * Set when the ad reserves this role for a group.
   *
   * Its own state rather than a score adjustment. Subtracting points would be a
   * lie about the fit and would lose the information that the role matched well
   * — a person may be eligible for a programme they had not thought of, and only
   * they can say.
   */
  restricted?: RoleRestriction;
  /**
   * Which search track brought this role in.
   *
   * A label saying which keyword list matched the title, and nothing about
   * whether the role suits — that is what the score is for. Absent on
   * evaluations written before tracks existed and on any profile that declares
   * none, and absent renders no badge rather than a default one: attributing a
   * role to a discipline nothing matched it against is a wrong label, and a
   * missing label is visibly missing.
   */
  track?: string;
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
   * Which instrument produced `fitness_score`.
   *
   * Absent or "skill" means Claude judged the ad against the Source of Truth;
   * "deterministic-lexical" and "deterministic-semantic" mean score.ts
   * calculated it from keyword coverage and title seniority. The two share the
   * 0-100 scale and are not the same measurement, so the table renders which
   * one produced each number — see ScoredByBadge.
   */
  scored_by?: string;
  resume_ready: boolean;
  /**
   * Where the attached resume came from. `resume_ready` alone cannot say: since
   * the tailoring threshold landed, a resume on a low-scoring role is a
   * pre-written variant the operator attached, not one written for that ad.
   */
  resume_source: ResumeSource;
  cover_letter_ready: boolean;
  priority?: JobPriority;
  deadline?: string;
  /**
   * Straight-line kilometres from the suburb in USER.md's `- Location:` line
   * to the suburb the ad names (server/src/distance.ts). Absent when the ad
   * names only a region, such as "Sydney NSW".
   */
  distance_km?: number;
  /**
   * The ad was seen closed: by the scheduled check of roles over 30 days old,
   * or by liveness and the autopilot. While the status is still New Match the
   * board files the role under Closed. Nothing writes a status for it.
   */
  ad_closed?: { checked_at: string; reason: string };
}

/**
 * A row of the jobs table: a DashboardJob without the role page's fields.
 *
 * `GET /api/jobs?fields=board` sends this. The full list was 37 MB on the Pi,
 * every minute, for a table that shows none of the gap analysis, talking
 * points, cited blocks or keyword lists; the role page reads those from
 * `/api/jobs/:id`. Typed apart so nothing on the board can read a field the
 * board never received.
 */
export type BoardJob = Omit<
  DashboardJob,
  | "gap_analysis"
  | "talking_points"
  | "source_of_truth_blocks"
  | "ad_keywords_matched"
  | "ad_keywords_missing"
  | "score_breakdown"
>;

export type ResumeSource = "tailored" | "variant" | "none";

/** A pre-written resume body the operator can attach to any role. */
export interface VariantSummary {
  name: string;
  /** The target title the variant leads with — what distinguishes them. */
  headline: string;
  lines: number;
}

export type LetterTemplate = "classic" | "sans" | "modern" | "compact";

/** One cover letter, exactly as stored. */
export interface CoverLetterRecord {
  id: string;
  sender: { name: string; contact: string };
  recipient: string;
  company: string;
  job_title: string;
  date: string;
  greeting: string;
  paragraphs: string[];
  sign_off: string;
  source_of_truth_blocks: string[];
  generated_at: string;
  template: string;
}

/**
 * The letter as the dashboard sees it: the merged current text, plus the
 * pipeline's original so "revert to generated" is offerable.
 */
export interface CoverLetterView {
  id: string;
  current: CoverLetterRecord;
  generated: CoverLetterRecord;
  edited: boolean;
  pdf_ready: boolean;
}

/**
 * Whether a role's letter can be written from its page, and how the last
 * attempt went (`GET /api/jobs/:id/cover-letter/write`). The server decides
 * eligibility, so the page never offers a button the letter checks refuse.
 */
export interface LetterWriteState {
  eligible: boolean;
  /** Why not, in words for a person. */
  blocker: { code: string; detail: string } | null;
  written: boolean;
  running: boolean;
  finished_at: string | null;
  ok: boolean | null;
  /** The writer's own reason, when its last run produced no letter. */
  reason: string | null;
}

// Make my application. Mirrors server/src/application-pack.ts and
// server/src/held.ts; the wire shapes are the server's, so a field the server
// adds is read here only once something draws it.

/** What a pack file is. Mirrors `PackFileKind` in pipeline/src/application-pack.ts. */
export type PackFileKind = "jd" | "notes" | "resume-txt" | "resume-pdf" | "letter-json" | "letter-pdf" | "answers";

/** One file a pack lists. The server serves exactly these names and no others. */
export interface PackFileView {
  name: string;
  kind: PackFileKind;
  bytes: number;
}

/** The record of an application made for a role to send himself (`pack.json`). */
export interface PackView {
  id: string;
  company: string;
  role: string;
  /** ISO timestamp. */
  made_at: string;
  /** The instruments that wrote the documents in it, as they recorded themselves. */
  made_by: string;
  research_digest: string | null;
  /** An http(s) link or a `mailto:`, or empty when the ad gave none. */
  apply_url: string;
  files: PackFileView[];
}

/**
 * Why an application cannot be made for a role now, with the server's own
 * sentence. `code` stays a plain string so a code the server adds later still
 * reaches the page; `application-state.ts` words the ones it knows.
 */
export interface ApplicationBlocker {
  code: string;
  detail: string;
}

/** Today's spending on research and writing, against the day's limit. */
export interface ApplicationBudget {
  spent_usd: number;
  ceiling_usd: number;
  remaining_usd: number;
  /** Set when a price is overridden: the limit is still counted with the built-in prices. */
  prices_note: string | null;
}

/** An earlier application at the same employer inside the last fortnight. */
export interface EmployerNote {
  what: string;
  /** `YYYY-MM-DD`, or empty when the record cannot be dated. */
  when: string;
}

/** `GET /api/jobs/:id/application`: what the role page needs to draw the panel. */
export interface ApplicationState {
  /** The run may be started now (no blocker). A run going or a pack on file does not change it. */
  eligible: boolean;
  blocker: ApplicationBlocker | null;
  running: boolean;
  /** The last `step:` the run printed, or null before it printed one. */
  step: string | null;
  finished_at: string | null;
  ok: boolean | null;
  /** When the last run did not finish, the reason it gave. */
  reason: string | null;
  pack: PackView | null;
  /** A pack record is on file and cannot be read. It counts as a pack; making it again replaces it. */
  pack_problem: string | null;
  /** Null when the record of today's spending cannot be read. */
  budget: ApplicationBudget | null;
  same_employer: EmployerNote[];
}

/** An ad that is not on the board: a link, or a title, company and the ad's text. */
export interface PastedAd {
  url?: string;
  title?: string;
  company?: string;
  text?: string;
}

/**
 * What the server answers once it has taken a pasted ad in. 202 starts the run
 * (`started: true`); 200 means the ad is in and waits for scoring that this
 * install leaves to a Claude Code session (`started: false`, `waiting` names
 * why).
 */
export interface PasteResult {
  id: string;
  started: boolean;
  waiting: string | null;
  detail: string | null;
  state: ApplicationState;
}

/** A refused application request, with the status and code the server gave. */
export interface RequestFailure {
  status: number;
  code: string;
  /** The server's own sentence, where it wrote one. */
  detail: string;
  /** Set when the ad was taken in before the refusal: the role exists and its page can be opened. */
  id: string | null;
}

export type ContactProvider = "none" | "hunter";

/**
 * What contact discovery is configured to do. The panel reads this to explain
 * what a run will and will not attempt, rather than leaving an empty result
 * looking like "there is nobody to find".
 */
export interface ContactsConfig {
  provider: ContactProvider;
  smtpProbe: boolean;
  maxPatternCandidates: number;
}

/** Server-held thresholds, so the client never hardcodes 60. */
export interface SeekerConfig {
  tailorThreshold: number;
  coverLetterThreshold: number;
  letterTemplates: LetterTemplate[];
  contacts: ContactsConfig;
}

// Contact discovery — mirrors server/src/types.ts.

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
  /** The exact text the address was read out of. Rendered verbatim, never trimmed to fit. */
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

export interface ContactDecision {
  state: "confirmed" | "rejected";
  at: string;
  note?: string;
}

export interface ContactView extends ContactCandidate {
  decision?: ContactDecision;
  /** Published, already in your inbox, or confirmed by you. A guess never is. */
  established: boolean;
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
}

export interface ContactsView {
  job_id: string;
  report: ContactReport | null;
  contacts: ContactView[];
  domains: DomainCandidate[];
  attempted: ContactAttempt[];
  provider: string;
  generated_at: string | null;
}

/** A follow-up email built from talking points that already cite their blocks. */
export interface OutreachDraft {
  job_id: string;
  to: string | null;
  recipient_name: string | null;
  subject: string;
  paragraphs: string[];
  source_of_truth_blocks: string[];
  mailto: string | null;
  warnings: string[];
}

export interface CorrespondenceEntry {
  id: string;
  direction: "sent" | "received";
  at: string;
  subject: string;
  from?: string;
  body?: string;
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
  /** Has not happened yet — a follow-up falling due, for instance. */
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

export type ActionState = "recommended" | "waiting" | "blocked" | "done" | "dismissed";

export interface RecommendedAction {
  id: ActionId;
  label: string;
  detail: string;
  state: ActionState;
  due_at?: string;
  completed_at?: string;
  /** Derived from pipeline data rather than recorded, so it cannot be ticked. */
  automatic: boolean;
}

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

export interface JobDetail {
  job: DashboardJob;
  /** Null when the raw ad is no longer on disk — seed jobs never had one. */
  ad: JobAd | null;
  filter: JobFilterVerdict | null;
  timeline: TimelineEvent[];
  correspondence: CorrespondenceEntry[];
  actions: RecommendedAction[];
  meta: JobMeta;
}

// Pipeline analytics. Rates are null rather than 0 when there is nothing to
// divide by, so the UI can say "no applications yet" instead of drawing zeroes
// that read as "nobody replied".

export interface StatusCount {
  status: JobStatus;
  count: number;
}

export interface VelocityWeek {
  week_start: string;
  applications: number;
}

export interface CompanyOutcome {
  company: string;
  applications: number;
  responded: number;
  ghosted: number;
  rejected: number;
}

export interface FunnelStage {
  stage: string;
  reached: number;
}

export interface AwaitingResponse {
  id: string;
  company: string;
  job_title: string;
  days: number;
}

export interface Analytics {
  total_scored: number;
  total_applied: number;
  has_data: boolean;
  thin_sample: boolean;
  response_rate: number | null;
  ghost_rate: number | null;
  offer_rate: number | null;
  median_days_to_response: number | null;
  response_sample: number;
  response_time_sample: number;
  status_counts: StatusCount[];
  funnel: FunnelStage[];
  velocity: VelocityWeek[];
  companies: CompanyOutcome[];
  awaiting_response: AwaitingResponse[];
  average_score: number | null;
  average_score_responded: number | null;
  average_score_silent: number | null;
}

export interface NewCorrespondence {
  direction: "sent" | "received";
  at: string;
  subject: string;
  from?: string;
  body?: string;
}

export interface ApiError {
  error: string;
  /**
   * A sentence for the operator, where the endpoint has one.
   *
   * The apply endpoints lean on this: refusing an authorisation because eleven
   * questions have no answer is only useful if the reason reaches the screen,
   * and `authorisation_refused` on its own reads as a bug rather than as the
   * design working.
   */
  detail?: string;
  /** Field ids an authorisation did not account for. */
  missing?: string[];
}

// ----------------------------------------------------------------- auto-apply
//
// Mirrors server/src/apply-types.ts, which mirrors pipeline/src/apply/types.ts.
// The chain duplicates shapes only — the one implementation of "what does
// USER.md say" lives in the pipeline, and everything else asks it.

export type ApplyAnswerState = "answered" | "unanswered" | "withheld";
export type ApplyAnswerSource = "source-of-truth" | "operator";

export interface ApplyAnswer {
  key: string;
  label: string;
  state: ApplyAnswerState;
  source: ApplyAnswerSource;
  value?: string;
  /** The USER.md line this was read out of, shown verbatim rather than summarised. */
  provenance?: string;
  reason?: string;
  /** An instruction USER.md attaches to the answer, shown beside it. */
  caution?: string;
  hint?: string;
  updated_at?: string;
}

export interface ApplyAnswerBank {
  slug: string;
  answers: ApplyAnswer[];
  /** Operator Profile entries no field spec claimed. */
  unmapped: string[];
}

export type FieldBlockReason =
  | "operator_only"
  | "no_matching_answer"
  | "answer_unanswered"
  | "answer_withheld"
  | "no_matching_option";

export interface PlannedField {
  question: string;
  field_id?: string;
  input_type: string;
  required: boolean;
  options?: string[];
  answer_key: string | null;
  value?: string;
  blocked_by?: FieldBlockReason;
}

export interface ApplyPlan {
  job_id: string;
  slug: string;
  form_url: string;
  /**
   * How the questions were read, and it must match the server's own union.
   *
   * This said `"ats-api" | "none"` while the server had been writing
   * `"seek-dom"` as well, so a comparison against it was a type error rather
   * than a check — the panel could not ask which kind of form it was holding.
   *
   * `ats-api` is a form published as data (Greenhouse); `ats-page` is one read
   * out of server-rendered HTML (Lever); `seek-dom` is the signed-in wizard,
   * and it is the only one anything can submit.
   */
  source: "ats-api" | "ats-page" | "seek-dom" | "none";
  fields: PlannedField[];
  unresolved: PlannedField[];
  generated_at: string;
  plan_hash?: string;
}

export type FieldDisposition = "supplied" | "deferred" | "skip";

export interface FieldResolution {
  field_id: string;
  disposition: FieldDisposition;
  value?: string;
}

export interface ApplyAuthorisation {
  job_id: string;
  authorised_at: string;
  resolutions: FieldResolution[];
  /** True when a field was deferred, so a driver must hand over rather than submit. */
  requires_handover: boolean;
  plan_hash: string;
  form_url: string;
  note?: string;
  /**
   * Who decided. Absent on records written before autopilot, and those were
   * people. Shown in the panel rather than inferred, because five applications a
   * policy sent and five you considered are not the same thing to look back on.
   */
  authorised_by?: "operator" | "policy";
  /** Hash of the standing policy that granted it. Only ever set for `policy`. */
  policy_hash?: string;
}

export interface ApplyAccount {
  job_id: string;
  host: string;
  username: string;
  created_at: string;
  /** Where the operator filed the password. Never the password. */
  password_location?: string;
  note?: string;
}

export interface ApplyView {
  job_id: string;
  plan: ApplyPlan | null;
  plan_note?: string;
  authorisation: ApplyAuthorisation | null;
  /** The plan has moved since the authorisation was given. */
  authorisation_stale: boolean;
  accounts: ApplyAccount[];
  bank: ApplyAnswerBank;
}

/** Why a role is not open to this candidate, and the sentence that says so. */
export interface RoleRestriction {
  rule: string;
  evidence: string;
}

export interface ProfileSummary {
  slug: string;
  /** Display name for the switcher. The slug stays the identifier in every URL. */
  name: string;
  label: string;
}

export interface ProfilesResponse {
  profiles: ProfileSummary[];
  /**
   * Which profile to open first, or null when this account owns none.
   *
   * Nullable since the login landed. It used to be the installation-wide
   * default and could not be absent; it is now the caller's own first
   * profile, and a newly created account has no profile until somebody
   * grants or scaffolds one. That state is not an error and is the first
   * screen a new person sees, so the app renders it deliberately rather
   * than sitting on a spinner.
   */
  default: string | null;
}

// Pre-evaluation pipeline state: what the scraper found and what the pre-filter
// decided about it, before anything reaches the scored table.

export type FilterVerdict = "pass" | "reject" | "unfiltered";

/** One place a role was seen. A role listed twice has two of these. */
export interface ScrapedAdSighting {
  id: string;
  source?: string;
  url: string;
  location?: string;
  scraped_at: string;
}

export interface ScrapedAd {
  id: string;
  /** Board the ad came from. Absent on ads scraped before sources were tracked. */
  source?: string;
  job_title: string;
  company: string;
  location?: string;
  salary_range?: string;
  url: string;
  body: string;
  body_chars: number;
  scraped_at: string;
  verdict: FilterVerdict;
  disqualifier?: string;
  filter_reason?: string;
  evaluated: boolean;
  /** Every listing this row stands for, oldest first. Always at least one. */
  sightings?: ScrapedAdSighting[];
  /** Listings folded into this row. Zero for a role seen once. */
  duplicate_count?: number;
}

export interface ScrapeSummary {
  /** Ad files on disk, before duplicates are collapsed. */
  total: number;
  /** Distinct roles — the number of rows rendered. */
  unique: number;
  /** Ad files folded into another row. */
  duplicates_collapsed: number;
  passed: number;
  rejected: number;
  unfiltered: number;
  evaluated: number;
  filter_by: string | null;
  filtered_at: string | null;
  ads: ScrapedAd[];
  /**
   * Set when the rows were left out on purpose (`?counts=1`, what the board
   * polls with). An empty `ads` without it means no ads; with it, nothing
   * about the rows was said.
   */
  rows_omitted?: boolean;
}
// ------------------------------------------------------------------ autopilot

/** One role the unattended run considered, and what became of it. */
export interface AutopilotOutcome {
  job_id: string;
  company: string;
  title: string;
  score: number;
  board: string;
  outcome: string;
  reason: string;
  submitted_at?: string;
}

export interface AutopilotRun {
  slug: string;
  started_at: string;
  finished_at: string;
  dry_run: boolean;
  paused?: boolean;
  policy_hash: string;
  already_today: number;
  cap: number;
  submitted: number;
  would_send?: number;
  considered: number;
  outcomes: AutopilotOutcome[];
  fatal?: string;
  /** True when `fatal` is a budget being spent rather than something going wrong. */
  fatal_is_benign?: boolean;
}

export interface AutopilotPause {
  paused: boolean;
  since?: string;
  reason?: string;
}

export interface AutopilotSession {
  exists: boolean;
  /** The saved verdict of the last real check. Null is "never checked", not "live". */
  live: boolean | null;
  checked_at: string | null;
  expires_at: string | null;
  /**
   * Hours since the session file was written. NOT a claim that it still works —
   * proving that needs a browser, which is what `--heartbeat` does.
   */
  age_hours: number | null;
}

export interface AutopilotView {
  slug: string;
  pause: AutopilotPause;
  session: AutopilotSession;
  last_run: AutopilotRun | null;
  sent_total: number;
  sent_today: number;
  /** Refused questions across recent runs. Each one is a match rule worth writing. */
  recurring_refusals: Array<{ question: string; count: number }>;
  policy_enabled: boolean;
  /** True when the file asks to apply and no agreement is on file for it. */
  policy_consent_missing: boolean;
  /** The operative numbers, so "what will it do tonight?" is answerable on screen. */
  policy: { daily_cap: number; min_score: number; boards: string[] } | null;
}

/** One field the driver filled, and what the DOM held when it read it back. */
export interface AnsweredQuestion {
  field_id: string;
  question: string;
  intended: string;
  observed: string;
  verified: boolean;
}

/** What one email said about an application. A proposal, never an applied status. */
export interface EmailSignalView {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: string;
  /** The sentence the classification rests on, verbatim from the message. */
  quote: string;
  match: string;
  proposed_status: JobStatus | null;
}

export interface AutoApplication {
  job_id: string;
  company: string;
  title: string;
  board: string;
  submitted_at: string;
  authorised_by: string;
  resume: string | null;
  status: JobStatus | null;
  /**
   * Whether a driver run report exists.
   *
   * Not the same as `questions` being empty. Applications imported from the
   * hand-kept record have no report and cannot have one, so a card must say "no
   * record of the form" rather than "no questions were asked".
   */
  has_run_record: boolean;
  questions: AnsweredQuestion[];
  errors: string[];
  screenshot: string | null;
  cover_letter: string | null;
  cover_letter_edited: boolean;
  signals: EmailSignalView[];
}

export interface AutoApplicationDay {
  day: string;
  applications: AutoApplication[];
}

export interface AutoApplicationsView {
  slug: string;
  today: AutoApplication[];
  history: AutoApplicationDay[];
  total: number;
  /** When the mailbox was last read, or null if it never has been. */
  email_scanned_at: string | null;
  pending_signals: number;
}

/** One row of an outcomes breakdown. `rate` is null when the cell is too small to support one. */
export interface OutcomeCell {
  label: string;
  applications: number;
  replies: number;
  rate: number | null;
  /** Of those, how many reached an interview. A rejection is a reply; this is not. */
  interviews: number;
  interview_rate: number | null;
}

/** A count of applications, with how many each source found (overlapping). */
export interface SourcedCount {
  roles: number;
  by_source: { status: number; mailbox: number; stages: number };
}

export interface OutcomesResponse {
  applications: number;
  linkage: {
    ledger_entries: number;
    ledger_linked: number;
    from_status: number;
    scored: number;
    /** Applications known only from SEEK's confirmation email. */
    seek_confirmations: number;
    /** Applications known only from a stage he recorded with a result. Absent on a server older than 9 November 2026. */
    from_stages?: number;
  };
  /** Distinct applications that reached an interview, and how many each source found. Absent on an older server. */
  interviews?: SourcedCount;
  offers?: SourcedCount;
  stages?: { state: "read" | "never" | "unreadable"; with_result: number };
  min_cell: number;
  by_score: { scored_by: string; cells: OutcomeCell[] }[];
  by_document: OutcomeCell[];
  by_letter: OutcomeCell[];
  by_shape: OutcomeCell[];
  by_freshness: OutcomeCell[];
  by_board: OutcomeCell[];
  days_to_reply: number[];
  signals: { total: number; outcome_bearing: number };
  /** Replies the mailbox labeller filed, against the applications on file. */
  labelled_replies: {
    state: "read" | "never" | "unreadable";
    total: number;
    matched: number;
    no_signal: number;
    no_application: number;
    unmatched: { interview: number; assessment: number; offer: number; rejection: number };
  };
  caveats: string[];
}

export interface SearchHit {
  job_id: string | null;
  job_title: string | null;
  company: string | null;
  kind: "resume" | "cover-letter" | "cover-letter-edit" | "evaluation" | "variant";
  label: string;
  snippets: { text: string; at: number; length: number }[];
  blocks: string[];
}

export interface SearchResponse {
  query: string;
  block: string | null;
  /** Documents examined. Printed beside the result so nothing found is distinguishable from nothing read. */
  examined: number;
  matched: number;
  truncated: boolean;
  hits: SearchHit[];
  known_blocks: string[];
}

export interface ExportPlan {
  slug: string;
  files: number;
  bytes: number;
  unreadable: string[];
}

/** What one block records, and what its siblings record that it does not. */
export interface BlockMirrorEntry {
  id: string;
  headline: string | null;
  records: string[];
  missing: { label: string; used_by: number; of: number }[];
  has_numbers: boolean;
  has_dates: boolean;
  size: number;
  placeholders: string[];
}

export interface BlockMirrorReport {
  slug: string;
  sot_modified: string | null;
  blocks: BlockMirrorEntry[];
  vocabulary: { label: string; used_by: number }[];
  /** How many written documents cite each block. An omission costs what this says. */
  citations: Record<string, number>;
}

export type StageKind =
  | "applied"
  | "acknowledged"
  | "screening-call"
  | "one-way-video"
  | "technical-assessment"
  | "take-home"
  | "assessment-centre"
  | "interview"
  | "final-interview"
  | "reference-check"
  | "offer"
  | "declined"
  | "rejected"
  | "withdrawn"
  | "other";

/** One thing that happened after an application went out, or one date in the diary. */
export interface Stage {
  id: string;
  kind: StageKind;
  /** YYYY-MM-DD. A date rather than a timestamp: nobody records an assessment centre to the minute. */
  on: string;
  /** In the diary rather than already happened. Not derivable from the date. */
  expected: boolean;
  note?: string;
  prepare?: string;
  /** How it turned out, chosen by him. Nothing sets it for him. */
  result?: StageResult;
  /** HH:MM, 24-hour, in `tz`. A stage with no time is an all-day calendar entry. */
  time?: string;
  /** IANA zone; present only with a time. */
  tz?: string;
}

export type StageResult = "pending" | "progressed" | "unsuccessful" | "offer";

export type DebriefKind = "interview" | "assessment";

/** One debrief he wrote after an interview or an assessment. Every text field is his. */
export interface DebriefEntry {
  id: string;
  kind: DebriefKind;
  date: string;
  format?: string;
  asked?: string;
  went_well?: string;
  change?: string;
  result?: string;
  notes?: string;
}

export interface RoleDebriefs {
  entries: DebriefEntry[];
  company?: string;
  job_title?: string;
  updated_at: string;
}

export interface RoleTimeline {
  stages: Stage[];
  updated_at: string;
}

/**
 * What Glassdoor's job alerts said about a role's employer, from
 * `GET /api/jobs/:id/employer-rating` (server/src/employer-ratings.ts).
 * Every text field is as the alert printed it.
 */
export interface EmployerRating {
  state: "found" | "none" | "not-collected";
  rating?: { text: string; value: number; company: string; date: string; subject: string };
  pay?: { text: string; basis: "glassdoor-estimate" | "employer-estimate"; title: string; date: string; subject: string };
}

export interface UpcomingStage extends Stage {
  job_id: string;
  job_title: string;
  company: string;
  /** Negative when the date has already passed, which is when it matters most. */
  days_away: number;
}

// ---------------------------------------------------------------------------
// The account — the login, not the career record
// ---------------------------------------------------------------------------

/** One address on an account, and whether its mail should be read. */
export interface AccountAddress {
  address: string;
  /** The account address: where confirmations and password resets go. */
  primary: boolean;
  track: boolean;
  /**
   * Null on an account that predates confirmation, which is not the same as
   * unconfirmed and must not draw a warning against somebody never asked.
   */
  confirmed: boolean | null;
}

/**
 * Whether anything is actually reading this person's mail.
 *
 * Reported separately from `track` on purpose. `track` is what they asked for;
 * this is what is happening. A tick that silently meant nothing would read as
 * "my replies are being watched" to somebody whose replies are not, and the
 * symptom — an empty list of signals — is identical to a quiet fortnight.
 */
export interface MailReading {
  here: boolean;
  detail: string;
}

export interface AccountView {
  username: string;
  display_name: string;
  admin: boolean;
  addresses: AccountAddress[];
  reading: MailReading;
  two_factor: { enabled: boolean };
  /** An administrator is viewing as this account, so everything is read-only. */
  viewing_as: boolean;
}

/**
 * One application this person has to send themselves. Mirrors
 * server/src/handovers.ts.
 *
 * `prefill`: the form was read, and the desktop app can open it filled in.
 * `answer-sheet`: the form cannot be read in advance, so it opens in the
 * person's own browser with the answers beside it to copy.
 * `live-fill`: an Ashby or Workable role. The desktop app opens it and fills
 * the form from the answers as it appears on screen; nothing is read ahead.
 */
export interface HandoverItem {
  id: string;
  title: string;
  company: string;
  score: number;
  scored_by: string;
  kind: "prefill" | "answer-sheet" | "live-fill";
  apply_url: string;
  where: string;
  answered: number | null;
  outstanding: number | null;
  resume_path: string;
  resume_ready: boolean;
  cover_letter_ready: boolean;
  /** A letter was written, rendered or not. Its text can be copied either way. */
  letter_written: boolean;
  found_at: string;
  /** The kind of reader the title names. Absent from an older server. */
  family?: "software" | "data" | "finance" | "insurance" | "operations" | null;
  /** yyyy-mm-dd: the closing date entered on the role, else the ad's own. */
  closes_on?: string | null;
  /**
   * An application pack was made for this role for the person to send
   * himself: the autopilot never sends it, so it is listed whatever its board.
   * Absent from an older server.
   */
  made_for_you?: boolean;
  /** Early career by the title, or a graduate programme the ad names. Absent from an older server. */
  early_career?: boolean;
}

/** One role in the hand-send queue. Mirrors `HandSendItem` in server/src/hand-send-queue.ts. */
export interface HandSendItem {
  id: string;
  title: string;
  company: string;
  family: "software" | "data" | "finance" | "insurance";
  score: number;
  /** When Seeker first saw the ad. */
  first_seen: string;
  closes_on: string | null;
  kind: "prefill" | "answer-sheet" | "live-fill";
  apply_url: string;
  where: string;
  /** Why it is in the queue: field, level, when found. */
  why: string;
  /** The documents were written from the role's current research. */
  documents_fresh: boolean;
  documents_why: string | null;
  /** "Make my application" has made a pack for it. */
  pack_ready: boolean;
}

/** The hand-send queue: at most five roles to send yourself. Mirrors server/src/hand-send-queue.ts. */
export interface HandSendQueueView {
  generated_at: string;
  items: HandSendItem[];
  limit: number;
  days: number;
  families: string[];
  considered: number;
  left_out: {
    not_in_field: number;
    not_early_career: number;
    older_than_window: number;
    closing_passed: number;
    skipped: number;
    over_limit: number;
  };
  handovers_left_out: HandoverView["left_out"];
}

export interface HandoverView {
  items: HandoverItem[];
  threshold: number;
  left_out: {
    status_moved: number;
    same_role_moved: number;
    already_in_ledger: number;
    closed: number;
    seek_quick_apply: number;
    seek_unknown: number;
    /** Reserved for a group, or for current students. Absent from an older server. */
    not_open_to_you?: number;
    /** A pack is being made for the role right now. Absent from an older server. */
    being_made_for_you?: number;
  };
  /** Roles whose application pack will not read; each is still held and listed. Absent from an older server. */
  unreadable_packs?: string[];
}

/** The person's imported LinkedIn connections, in summary. Mirrors server/src/network.ts. */
export interface NetworkSummary {
  imported_at: string | null;
  connections: number;
  companies: number;
}

/** A role at an employer somebody in the person's network currently lists. */
export interface NetworkMatch {
  job_id: string;
  title: string;
  company: string;
  score: number;
  status: string;
  people: Array<{ name: string; position: string; url: string; connected_on: string }>;
}

/**
 * An employer worth asking somebody about: an in-field role on the board where
 * a person in the operator's own export works. Names and positions only, never
 * an address or a link to a person. See server/src/referral-targets.ts.
 */
export interface ReferralTarget {
  employer: string;
  roles: number;
  freshest: { id: string; title: string; first_seen: string };
  people: Array<{ name: string; position: string }>;
}

export type ReferralTargetsView =
  | { state: "not_uploaded" }
  | {
      state: "ready";
      imported_at: string;
      targets: ReferralTarget[];
      in_field_employers: number;
      without_connection: number;
    };

/** A search the boards do not cover, asked for on the Special requests page. */
export interface SpecialRequestRole {
  id: string;
  /** The result named this role and its evaluation is no longer on the server. */
  missing?: boolean;
  job_title?: string;
  company?: string;
  location?: string;
  url?: string;
  fitness_score?: number;
  status?: string;
  /** The rendered resume's file name, only when that PDF exists. */
  resume_path?: string | null;
  letter?: boolean;
  note?: string;
}

export interface SpecialRequestNotRead {
  source: string;
  url: string;
  reason: string;
}

export interface SpecialRequestView {
  id: string;
  text: string;
  created_at: string;
  withdrawn_at: string | null;
  status: "pending" | "done" | "withdrawn";
  result?: {
    completed_at: string;
    completed_by: string;
    summary: string;
    roles: SpecialRequestRole[];
    not_read: SpecialRequestNotRead[];
    queued?: number;
  };
}

export interface SpecialRequestsResponse {
  requests: SpecialRequestView[];
  pending: number;
}

// ---------------------------------------------------------------------------
// To do: what needs the person. See server/src/todo.ts.

export interface TodoSignal {
  id: string;
  kind: string;
  received_at: string;
  from: string;
  subject: string;
  /** The employer's own sentence, verbatim. */
  quote: string;
  match: string;
  proposed_status: JobStatus | null;
}

export interface ReplyItem {
  /** `job:<id>` for a role's replies, `signal:<id>` for a reply matched to no role. */
  key: string;
  job_id: string | null;
  /**
   * Whether the role has an evaluation here. A reply matched to a sent
   * application recorded from SEEK's activity page has a ledger key and no
   * page, diary or status, so it is cleared like an unmatched reply.
   */
  on_board: boolean;
  company: string;
  job_title: string;
  /** Null when the role is not on the board. */
  status: JobStatus | null;
  /** The newest proposal among its messages, only when it differs from the status. */
  proposed_status: JobStatus | null;
  /** Every message since the person last recorded something, newest first. */
  signals: TodoSignal[];
  latest_at: string;
  /** The next-steps document written from these replies, when there is one. */
  prep?: string | null;
}

/** Mail the labeller read as an interview, a test or an offer and could not check (server/src/todo.ts). */
export interface UnverifiedMessage {
  received_at: string;
  from: string;
  subject: string;
  read_as: "interview" | "assessment" | "offer";
}

/** What the nightly follow-ups step last wrote; null when it has not run. */
export interface FollowupsSummary {
  generated_at: string;
  act: number;
  chase_due: number;
  chase_waiting: number;
  no_channel: number;
  file: string;
}

/**
 * A form question holding prepared applications back. Mirrors the wire shape
 * of server/src/awaiting-answers.ts.
 */
export type AwaitingKind = "fact" | "motivation" | "no_rule" | "operator_only" | "withheld" | "no_option";

export interface AwaitingRole {
  job_id: string;
  company: string;
  title: string;
  refused_at: string;
}

export interface AwaitingItem {
  question_key: string;
  kind: AwaitingKind;
  /** The form's own words; a motivation item names its family instead. */
  question: string;
  roles: AwaitingRole[];
  count: number;
  employers: string[];
  latest_at: string;
  answer_key: string | null;
  /** The USER.md label an answer is written under. */
  label: string | null;
  /** Whether the server will write an answer to it now. */
  offered: boolean;
  not_offered_reason?: string;
  options?: string[];
  family?: string;
  /** A drafted motivation line on file. Always null until the drafts writer exists. */
  draft?: string | null;
}

export interface AwaitingView {
  state: "read" | "never" | "unreadable";
  window_days: number;
  bank: "read" | "unavailable" | "not_needed";
  answer: AwaitingItem[];
  on_the_form: AwaitingItem[];
  elsewhere: AwaitingItem[];
  no_rule: AwaitingItem[];
  unreadable_runs: number;
}

export interface AwaitingAnswerWritten {
  question_key: string;
  label: string;
  line: string;
  /** Whether the answer bank now reads the fact; null when it could not tell. */
  answered: boolean | null;
}

export interface TodoView {
  generated_at: string;
  mailbox: { state: "read" | "never" | "unreadable"; scanned_at: string | null };
  /** The mail labeller's last run (step 9d): coloured Gmail labels every 15 minutes. */
  labeller: {
    state: "ran" | "never" | "unreadable";
    last_run_at: string | null;
    last_error: string | null;
    /** Absent from a server older than 20 October 2026, which never listed any. */
    unverified?: UnverifiedMessage[];
  };
  replies: ReplyItem[];
  diary: UpcomingStage[];
  reminders: RemindersView;
  followups: FollowupsSummary | null;
  /** Form questions holding applications back. Absent from a server older than 9 November 2026. */
  awaiting?: AwaitingView;
  /** The one number the rail, Today and the page all show: replies and near diary dates, not reminders. */
  needs_you: number;
  counts: { replies: number; diary: number };
}

export type HandledHow = "not-a-task" | "dealt-with";

/** A watched graduate programme as step 1k last read its page (server/src/programmes.ts). */
export interface ProgrammeView {
  employer: string;
  programme: string;
  /** The programme's page, http or https, or null. */
  link: string | null;
  note: string | null;
  state: "open" | "closed" | "unknown";
  /** The page's sentence that decided the state, word for word. */
  quote: string | null;
  /** A sentence that said the opposite, when the page said both. */
  conflicting: string[];
  closes: { date: string | null; quote: string } | null;
  eligibility: Array<{ about: Array<"graduation" | "degree" | "citizenship">; quote: string }>;
  checked_at: string | null;
  changed_at: string | null;
  attempted_at: string | null;
  /** Why the last attempt did not read the page; the state above is from the last read that worked. */
  problem: string | null;
  opened_recently: boolean;
}

export interface ProgrammeWatchView {
  record: "never" | "read";
  listed: boolean;
  updated_at: string | null;
  programmes: ProgrammeView[];
  opened_recently: number;
}

/** A phone number the ad printed, as printed. */
export interface OutreachPhone {
  number: string;
  name?: string;
  quote: string;
}

/** The note to the recruiter, drafted the day an application went. See server/src/outreach-drafts.ts. */
export interface RecruiterNote {
  job_id: string;
  company: string;
  job_title: string;
  employer_key: string;
  family: string | null;
  in_field: boolean;
  sent_on: string;
  recruiter_posted: boolean;
  to: string | null;
  generic: boolean;
  recipient_name: string | null;
  recipient_title: string | null;
  phone: OutreachPhone | null;
  quote: string;
  reach: "email" | "phone" | "linkedin";
  draft: { subject: string; paragraphs: string[]; sentences: string[]; source_of_truth_blocks: string[] } | null;
  mailto: string | null;
  linkedin: string | null;
  source_of_truth_blocks: string[];
  opt_out_keys: string[];
}

/** The one follow-up to an address the employer printed or wrote from, due today. */
export interface DueFollowup {
  key: string;
  job_id: string;
  job_ids: string[];
  company: string;
  title: string;
  family: string | null;
  in_field: boolean;
  first_sent: string;
  due: string;
  until: string;
  to: string;
  recipient_name: string | null;
  address_source: "ad" | "correspondence";
  subject: string;
  body: string;
  mailto: string;
}

export interface OutreachView {
  generated_at: string;
  notes: RecruiterNote[];
  followups: DueFollowup[];
  followups_state: "read" | "never" | "unreadable";
  followups_generated_at: string | null;
  unread: { job_id: string; company: string; job_title: string; sent_on: string }[];
  unsigned: boolean;
  counts: {
    sent_recently: number;
    notes: number;
    nothing_printed: number;
    unread: number;
    already_sent: number;
    opted_out: number;
  };
}

export type OutreachSentVia = "email" | "phone" | "linkedin";

/** One piece of a speculative letter: scaffolding, a line of his record, or the employer's own words. */
export interface SpeculativeLetterPart {
  kind: "scaffold" | "record" | "employer";
  text: string;
  from?: string;
}

/** One speculative letter on To do (server/src/speculative.ts). Built, never written. */
export interface SpeculativeCard {
  employer_key: string;
  employer: string;
  family: string | null;
  in_field_roles: number;
  to: string;
  hiring: boolean;
  address_page: string;
  found_on: string;
  quote_page: string | null;
  subject: string;
  paragraphs: string[];
  parts: SpeculativeLetterPart[][];
  source_of_truth_blocks: string[];
  mailto: string;
}

export interface SpeculativeSent {
  employer_key: string;
  employer: string;
  to: string;
  sent_on: string;
  opted_out: boolean;
}

export interface SpeculativeView {
  state: "never" | "read";
  generated_at: string | null;
  targets: SpeculativeCard[];
  sent: SpeculativeSent[];
  week_starts: string;
  per_week: number;
  sent_this_week: number;
  counts: {
    ready: number;
    advertising: number;
    approached: number;
    skipped: number;
    opted_out: number;
    cooldown: number;
    over_week: number;
  };
}
