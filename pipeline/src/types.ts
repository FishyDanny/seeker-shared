// Shared types for the Seeker pipeline. Mirrors /schema/job.schema.json and the
// intermediate artefacts the deterministic steps exchange.
// No explicit any anywhere; every shape is a named interface.

/**
 * The application pipeline. Mirrors the enum in schema/job.schema.json.
 *
 * The scoring step only ever writes "New Match"; everything past that is the
 * operator's, recorded through the dashboard.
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

export interface TalkingPoint {
  pain_point: string;
  evidence_block_id: string;
  pitch: string;
}

/**
 * Where an ad came from.
 *
 * `employer` is not a board — it is the company's own applicant tracking system,
 * read through the public JSON board its vendor publishes. Worth distinguishing
 * from the three aggregators because the application goes straight to the
 * employer and the ad was never syndicated anywhere, so a role here has a
 * materially smaller applicant pool than the same role on SEEK would.
 *
 * `pasted` is not a board either: it is an ad the person typed or pasted in
 * themselves (`ingest-url.ts --from-file`), for a role no scraper reaches. Its
 * `url` is the link they gave, or `pasted:<hash8>` when they gave none. It is
 * kept apart from `employer` because the text was not read from the employer's
 * page by this install, and nothing downstream should mistake one for the other.
 */
export type AdSource =
  | "seek"
  | "jora"
  | "workforce"
  | "employer"
  | "workable"
  | "unsw-connect"
  | "employment-hero"
  | "pasted";

/** One scraped ad, written by a scraper, consumed by the skill. */
export interface RawAd {
  id: string;
  /** Which board it came from. Absent on ads scraped before sources existed. */
  source?: AdSource;
  job_title: string;
  company: string;
  location?: string;
  salary_range?: string;
  url: string;
  body: string;
  body_hash: string;
  scraped_at: string;
  /**
   * Employer screening questions shown on the ad itself. Only Workforce
   * Australia publishes these before you open the form; SEEK and Jora reveal
   * them mid-application, so this stays optional.
   */
  application_questions?: string[];
  /** Closing date as the board displays it, e.g. "Closes 17 Aug 2026". */
  closes_at?: string;
  /**
   * Full time, contract, casual — as the source published it, never inferred.
   *
   * Only the sources that state it structurally set this: Workforce Australia's
   * API, and an ATS board. SEEK and Jora bury it in the ad body, and pulling it
   * out of prose would be a guess dressed as a field.
   */
  employment_type?: string;
  /**
   * Whether the ad is applied for on the board itself or hands off elsewhere.
   * Only Workforce Australia records this at scrape time; SEEK's equivalent is
   * resolved separately by applyability.ts.
   */
  apply_mode?: "on-platform" | "link-out";
  /**
   * Where the source says the application is made, when that is not `url`:
   * the employer's own form, or `mailto:` for an application sent by email.
   * Only a source that states it structurally sets this (UNSW Connect), and the
   * hand-over list links to it rather than to a listing page whose own Apply
   * button sits behind the portal's sign-in.
   */
  apply_url?: string;
}

/** One pre-filter decision, retained so a rejection can be audited later. */
export interface QueueVerdict {
  id: string;
  in_scope: boolean;
  disqualifier: string;
  reason: string;
  /**
   * Which track put this ad in scope, or null.
   *
   * Null covers three different situations and deliberately does not distinguish
   * them here: a rejection, an ad nothing could read, and a queue written before
   * tracks existed. The first two are told apart by `in_scope` and `reason`; the
   * third is told apart by nothing, which is correct — an evaluation from before
   * this field existed has no track, and inventing one would label a role with a
   * discipline nothing ever checked it against.
   *
   * Optional so a queue.json written by an older run still parses.
   */
  track?: string | null;
  /**
   * Set on a role a person pasted (`source: "pasted"`), which the pre-filter
   * passes whatever its title and the work list puts first. Absent otherwise.
   */
  pasted?: true;
}

/**
 * One role that was listed more than once. `primary` is the copy to score;
 * `copies` are the other ad files standing for the same role.
 */
export interface DuplicateGroup {
  primary: string;
  copies: string[];
}

/**
 * Pre-filter verdict set, written by prefilter.ts and annotated by dedupe.ts.
 *
 * `pass` is the skill's work list. `verdicts` is the full audit record including
 * why each rejection happened — without it a bad filter silently discards roles
 * and there is no way to notice.
 *
 * `duplicates` is deliberately separate from `pass` rather than removed from it.
 * `pass` answers "is this ad in scope?", which is the pre-filter's question and
 * stays true of every copy; whether two in-scope ads are the same role is a
 * different question with a different owner. Keeping them apart means re-running
 * either step cannot silently undo the other.
 */
export interface Queue {
  generated_at: string;
  /** What did the filtering, e.g. "title rules". Named by prefilter.ts. */
  filter: string;
  pass: string[];
  reject: string[];
  errors: string[];
  verdicts: QueueVerdict[];
  /** Absent until dedupe.ts has run over this queue. */
  duplicates?: DuplicateGroup[];
}

/**
 * Whether one ad is still on offer, checked after scraping rather than during it.
 *
 * A board keeps serving an ad page after the vacancy closes — SEEK swaps the body
 * for "no longer advertised" and Jora answers 410 — so a scrape succeeding is no
 * evidence the role exists. `reason` records which signal decided it.
 */
export interface LivenessVerdict {
  id: string;
  url: string;
  live: boolean;
  http_status: number;
  reason: string;
  checked_at: string;
  /**
   * True when the page served but its text could not be read, so the closed
   * check never ran.
   *
   * `live` is still true for these, because the whole design of this step is to
   * fail open and drop nothing on a transient fault. But "live because the page
   * did not say it was closed" and "live because nothing looked" are different
   * statements, and only the first is evidence.
   *
   * It is not hypothetical. `jobs.workable.com` renders its listing on the
   * client, so `document.body.innerText` is empty at `domcontentloaded` and
   * every Workable ad would otherwise have reported "ad page still serving the
   * listing" about a page this step never read a word of.
   */
  unchecked?: boolean;
  /** "autopilot" on a verdict merged in by `recordVerdicts`; absent on this step's own. */
  source?: string;
}

/**
 * Liveness sweep over a queue, written to sync/<slug>/liveness.json.
 *
 * Deliberately a separate artefact rather than a field on the queue or on the
 * evaluation. The queue is the pre-filter's and dedupe's to write, and an ad's
 * status in the dashboard is the operator's alone — inferring "Archived" from a
 * dead link would overwrite a judgement only they can make. This file only
 * reports what the board said, and leaves the decision where it belongs.
 */
export interface LivenessReport {
  generated_at: string;
  checked: number;
  live: number;
  dead: number;
  errors: number;
  /**
   * How many of `checked` served a page whose text could not be read.
   *
   * Counted in `live` as well, because they are not known to be dead. Reported
   * separately because `live - unchecked` is the number with evidence behind it,
   * and a board that renders on the client would otherwise inflate the first
   * number indefinitely with ads nothing ever looked at.
   */
  unchecked?: number;
  verdicts: LivenessVerdict[];
}

/**
 * Whether one SEEK ad's application form is hosted on SEEK or handed off.
 *
 * `quick_apply` is null when SEEK did not say, which is deliberately distinct
 * from false — an unread page is not evidence either way, and guessing wrong in
 * either direction wastes the operator's time.
 */
export interface ApplyabilityVerdict {
  id: string;
  url: string;
  quick_apply: boolean | null;
  reason: string;
  checked_at: string;
}

/** Applyability sweep over the SEEK ads in a queue, written to applyability.json. */
export interface ApplyabilityReport {
  generated_at: string;
  checked: number;
  quick_apply: number;
  link_out: number;
  unknown: number;
  /**
   * Link-out verdicts kept from earlier runs, listed after tonight's in
   * `verdicts` and in none of the counts above. Absent on older files.
   */
  carried_link_out?: number;
  verdicts: ApplyabilityVerdict[];
}

/**
 * How a fitness_score was arrived at, recorded by the skill at scoring time.
 * Never reconstructed afterwards — the requirement set it counts is not
 * recoverable from the keyword arrays.
 */
export interface ScoreBreakdown {
  requirement_count: number;
  matched_count: number;
  keyword_score: number;
  metric_score: number;
  metric_rationale?: string;
}

/** The evaluation the skill writes to sync/jobs/<id>.json. */
export interface JobOpportunity {
  id: string;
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
  /**
   * Which instrument produced this evaluation.
   *
   * Absent, or "skill", means Claude wrote it through `seek-intelligence`.
   * "deterministic-lexical" and "deterministic-semantic" mean `score.ts` did,
   * with and without a small local embedding model.
   *
   * Recorded because the scores are not interchangeable even though they share a
   * scale: a 68 from the skill is a judgement about whether the experience meets
   * the ad, a 68 from the deterministic scorer is a calibrated guess from
   * keyword coverage and title seniority. Nothing else on the record would tell
   * an operator which of those they are reading, and the benchmark needs to know
   * so it does not grade the scorer against its own past output.
   */
  scored_by?: string;
  /**
   * Which instrument wrote the resume body, when it was not the one that
   * scored. Since 12 October 2026 the api-key route may write with a stronger
   * model (`SEEKER_WRITER_MODEL`) than it scores with; absent means the scorer
   * wrote it.
   */
  resume_written_by?: string;
  /**
   * The digest of the research notes (`research-notes/<id>.json`) the resume was
   * written from, when it was written from any. Absent means it was written
   * without them: every evaluation before 18 October 2026, and any role whose
   * documents nobody prepared.
   *
   * Honest only because the door checks it: `landEvaluations` refuses an entry
   * whose digest is not the digest of the notes on file for that role, so
   * nothing may stamp a research marker onto a document that was not written
   * from those notes. It is also what tells `refresh-sections` that the summary
   * was written for this role and is not to be replaced by a recorded one.
   */
  research_digest?: string;
  /**
   * The `DOCUMENT_STANDARD` the resume was written to (`research/types.ts`).
   * Absent means an older standard. The autopilot sends only documents that
   * carry the current one, so changing how documents are written means
   * changing the constant and nothing older goes out.
   */
  documents_standard?: string;
  /**
   * The digest of each cited block as it stood when this evaluation and its
   * resume body were written. See `sot-digest.ts`.
   *
   * This is what makes a superseded fact detectable. `validate.ts` checks that
   * every number in a resume appears in USER.md; it cannot check the numbers, job
   * titles and end dates that are no longer there, so an edit to a block leaves
   * every artefact generated before it asserting the old text with a green
   * validate. Comparing these digests against USER.md as it stands answers that
   * without a clock, without history, and identically on both hosts.
   *
   * Optional: every evaluation written before 12 August 2026 lacks it, and
   * absence means "nothing can be established" rather than "unchanged".
   */
  sot_block_hashes?: Record<string, string>;
  /**
   * The ad id this evaluation was made for, when it was carried to a repost of
   * the same advertisement (identical body, same employer). `evaluated_at` and
   * `sot_block_hashes` are then the original's: nothing re-judged it, and the
   * record says so rather than reading as a fresh score. See carry-reposts.ts.
   */
  carried_from?: string;
  /**
   * The digest of the outcome lessons the scorer was shown, when it was shown
   * any (`outcome-lessons.ts`). Absent means it scored without them.
   *
   * Recorded for the reason `scored_by` is: a lesson can cap a score, so two
   * evaluations of one ad made with and without lessons are not the same
   * measurement, and the difference has to be recoverable afterwards.
   */
  outcome_lessons_digest?: string;
  /**
   * Set when the ad restricts who may apply on a protected attribute.
   *
   * An identified position, a special measure, a programme reserved for a group.
   * Recorded as a structured field rather than as prose in `gap_analysis`,
   * because it is not a gap in the candidate's experience — the experience
   * usually matches, which is exactly why these score 96 to 97 and sit at the
   * top of the board.
   *
   * Deterministic, computed from the ad body by `restricted.ts` at the moment
   * the evaluation is written. Never a model judgement: the whole point is that
   * it is the same answer every run, and it is a question about a sentence in
   * the ad rather than about the person.
   */
  /**
   * Which search track brought this role in, when the queue recorded one.
   *
   * A label, not a judgement: it says which keyword list matched the title, and
   * nothing about whether the role suits. Absent on every evaluation written
   * before tracks existed and on any profile that declares none -- and absent
   * stays absent, because inventing one would attribute a role to a discipline
   * nothing ever checked it against.
   */
  track?: string;
  restricted?: RoleRestriction;
}

/** Why a role is not open to this candidate, and the sentence that says so. */
export interface RoleRestriction {
  rule: string;
  evidence: string;
}

/** One achievement block parsed out of profile/USER.md. */
export interface AchievementBlock {
  id: string;
  /** Raw markdown of the block, used for number extraction. */
  text: string;
  /** True when no bracketed placeholder remains, so the block may be cited. */
  available: boolean;
  /** Placeholder tokens still unfilled, e.g. ["[COMPANY_A]"]. */
  placeholders: string[];
}

export interface ValidationIssue {
  file: string;
  severity: "error" | "warning";
  message: string;
}

// Contact discovery — who to send a follow-up to, and on what evidence.
//
// The same restraint the resume guardrails impose applies here, for the same
// reason: an address is a claim about a real person. Every candidate therefore
// carries where it came from and what was actually checked, and a constructed
// address is labelled a construction for its whole life. Presenting a guess and
// a quoted address identically would be the contact-book version of inventing an
// achievement — it reads as knowledge and it is not.

/**
 * Where one candidate address came from.
 *
 * The order is the confidence order, and it is load-bearing: `ad` is text the
 * employer published, `pattern` is arithmetic on a naming convention. Nothing
 * downstream may promote the second into the first.
 */
export type ContactSourceKind =
  /** Read verbatim out of the scraped ad body. */
  | "ad"
  /** Already exchanged mail about this role, from the correspondence log. */
  | "correspondence"
  /** Returned by a third-party lookup API. */
  | "provider"
  /** Constructed from a name and a domain. A GUESS, always. */
  | "pattern"
  /** Typed in by the operator, who found it themselves. */
  | "operator";

/**
 * What verification actually established.
 *
 * `mx_ok` deliberately does not mean the mailbox exists — it means the domain
 * accepts mail at all, which is only enough to rule an address OUT. `catch_all`
 * exists because a server that accepts every recipient has told you nothing, and
 * recording that as acceptance would turn a non-result into false assurance.
 */
export type ContactVerification =
  | "unchecked"
  /** The domain publishes no MX. Every address at it is undeliverable. */
  | "no_mx"
  /** The domain accepts mail. Says nothing about this mailbox. */
  | "mx_ok"
  | "smtp_accepted"
  | "smtp_rejected"
  /** The server accepts every recipient, so acceptance proves nothing. */
  | "catch_all"
  /** A probe ran and the server did not answer usefully. */
  | "inconclusive";

/** Why a candidate is believed. Quoted, never paraphrased. */
export interface ContactEvidence {
  /** One line naming the source, e.g. "quoted from the ad body". */
  summary: string;
  /** The exact text the address or name was read out of. */
  quote?: string;
  /** A URL backing the claim, when the source supplied one. */
  url?: string;
}

export interface ContactCandidate {
  /** Stable hash of job id, email and source. Survives a re-run unchanged. */
  id: string;
  email: string;
  /** The person, when a source named one. Never inferred from an address. */
  name?: string;
  /** Their title as the source stated it, e.g. "Talent Acquisition Partner". */
  role_title?: string;
  domain: string;
  source: ContactSourceKind;
  /**
   * 0-100. For a `pattern` candidate this scores the naming convention, NOT the
   * likelihood that the person exists — it is a guess ranked against other
   * guesses and the UI says so.
   */
  confidence: number;
  verification: ContactVerification;
  verified_at?: string;
  evidence: ContactEvidence;
  found_at: string;
  /**
   * A shared mailbox — careers@, hr@ — rather than a person's.
   *
   * Worth distinguishing because the failure modes differ completely. A wrong
   * guess at a person's address is mail addressed to someone who may not exist;
   * a wrong guess at careers@ is mail nobody reads.
   */
  generic?: boolean;
}

/** One domain considered for a company, and how it was arrived at. */
export interface DomainCandidate {
  domain: string;
  /** "read from an address in the ad", "constructed from the company name". */
  origin: string;
  /** Whether the domain publishes MX records. Null when the lookup failed. */
  mx: boolean | null;
  /** Ranking hint only. A constructed domain never outranks an observed one. */
  confidence: number;
}

/** One lookup that ran, so an empty result set is readable rather than blank. */
export interface ContactAttempt {
  source: ContactSourceKind | "domain";
  /** What was tried, in words. */
  detail: string;
  found: number;
  /** Present when the lookup could not run at all. */
  error?: string;
}

/**
 * The discovery artefact for one role, at sync/<slug>/contacts/<id>.json.
 *
 * A pipeline output, so it may be regenerated freely. The operator's verdicts
 * live in a separate dashboard-owned file for exactly that reason — re-running
 * discovery must never discard a contact they confirmed by hand.
 */
export interface ContactReport {
  job_id: string;
  company: string;
  domains: DomainCandidate[];
  candidates: ContactCandidate[];
  attempted: ContactAttempt[];
  generated_at: string;
  /** Which provider ran, or "none" when only the local sources did. */
  provider: string;
  /**
   * The people the ad invited applicants to contact, whether or not it printed
   * an address for them, read out of the ad by `harvestPeople` and quoted.
   *
   * Added 9 November 2026 for the note to the recruiter (W18): a named person
   * with no address is someone the operator can look up on LinkedIn himself.
   * Absent on a report written before then, which is not the same as "nobody".
   */
  people?: ContactPerson[];
  /** Phone numbers the ad printed, each with the sentence around it. Never constructed. */
  phones?: ContactPhone[];
  /** Whether a recruitment agency placed the ad (`recruiterPosted`). */
  recruiter_posted?: boolean;
}

/** A person the ad names as the one to contact. */
export interface ContactPerson {
  name: string;
  role_title?: string;
  /** The sentence it was read from, verbatim. */
  quote: string;
}

/** A phone number printed in the ad. */
export interface ContactPhone {
  /** As printed, with its white space collapsed. */
  number: string;
  /** The person named in the same sentence, when one is. */
  name?: string;
  quote: string;
}
