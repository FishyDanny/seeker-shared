// Shapes for the application-answer bank and the authorised apply request.
//
// The bank exists because an application form asks a couple of dozen questions
// that a resume never asks: a street line, a notice period, years of experience
// as a number, a salary figure. Most of those are already answered in
// `profiles/<slug>/USER.md` under Operator Profile, and that is the whole design
// constraint here — where USER.md answers a question, the bank must READ it
// rather than offer a box to type a different answer into. A second place to
// record work rights is a second source of truth, and the one the operator edits
// last wins silently.
//
// So every answer carries where it came from, and the two classes never merge:
// `source-of-truth` is derived and read-only, `operator` is typed here because
// USER.md does not carry it. That split is the same one contacts draw between an
// address printed in an ad and one constructed from a naming convention.

/** Canonical question this answers, independent of what a given form calls it. */
export type ApplyAnswerKey =
  | "full_name"
  | "first_name"
  | "last_name"
  | "preferred_name"
  | "country"
  | "current_employer"
  | "current_title"
  | "recent_graduate"
  | "qualification_computer_science"
  | "most_recent_employer"
  | "most_recent_title"
  | "referral_source"
  | "email"
  | "phone"
  | "street_address"
  | "location"
  | "linkedin_url"
  | "github_url"
  | "portfolio_url"
  | "work_rights"
  | "visa_subclass"
  | "availability"
  | "notice_period"
  | "years_experience"
  | "years_experience_professional"
  | "years_experience_ai"
  | "years_experience_software"
  | "years_experience_office"
  | "years_experience_sql"
  | "car_access"
  | "drivers_licence"
  | "language_mandarin"
  | "remote_work"
  | "relocation"
  | "programming_languages"
  | "databases"
  | "salary_expectation"
  | "salary_day_rate"
  | "wwcc"
  | "police_check"
  | "onsite_work"
  | "commute"
  | "travel"
  | "weekly_hours"
  | "english_proficiency"
  | "security_clearance"
  | "masters_degree"
  | "reason_for_leaving"
  | "wam"
  | "background_checks"
  | "city"
  | "forklift_licence"
  | "pronouns"
  | "pronouns_on_forms"
  | "salutation"
  | "data_platforms"
  | "degree_discipline"
  | "office_proficiency"
  | "certifications"
  | "actuarial_exemptions"
  // Answers Danny chose on 4 November 2026 to have the autopilot give from his
  // record; each is read only by answerChosenForForms in match.ts.
  | "gender_for_forms"
  | "indigenous_for_forms"
  | "adjustments_for_forms"
  | "criminal_history_for_forms"
  | "bankruptcy_for_forms"
  | "privacy_consent_for_forms"
  | "covid_vaccination"
  | "medical_check"
  | "medical_conditions"
  | "hybrid_work";

/**
 * Whether this question can be answered, and if not, why not.
 *
 * The three not-answered states are kept apart because they need different
 * things from the operator and they must not all render as an empty box.
 *
 * - `unanswered` — nothing establishes it. A driver's licence recorded as still
 *   unconfirmed, because it was left blank on a form rather than guessed, stays
 *   unanswered until the operator establishes it. Work rights reading
 *   `[WORK_RIGHTS]` were the other worked example;
 *   a bracketed placeholder anywhere in the Operator Profile lands here.
 * - `withheld` — USER.md knows the answer exists and deliberately does not carry
 *   it. Danny's salary band is the case: `validate.ts` treats every number in
 *   USER.md as achievement-grade evidence, so a salary figure living there would
 *   become quotable as a metric in a generated resume. The fix is to type it
 *   here, where nothing renders it into a document.
 * - `answered` needs no fix.
 */
export type ApplyAnswerState = "answered" | "unanswered" | "withheld";

/** Read from USER.md, or typed into the dashboard. Nothing promotes one to the other. */
export type ApplyAnswerSource = "source-of-truth" | "operator";

export interface ApplyAnswer {
  key: ApplyAnswerKey;
  /** What to call this question on screen, in the operator's terms. */
  label: string;
  state: ApplyAnswerState;
  source: ApplyAnswerSource;
  /** The answer itself. Absent unless `state` is `answered`. */
  value?: string;
  /**
   * The USER.md line this was read out of, verbatim.
   *
   * Shown rather than summarised. An operator checking whether "four years" is
   * the right thing to put in a box needs the sentence that established it, not
   * a restatement of it.
   */
  provenance?: string;
  /** Why it cannot be answered, quoted from USER.md where USER.md says. */
  reason?: string;
  /**
   * A warning USER.md attaches to this answer, quoted.
   *
   * Danny's years-of-experience entry carries "Never let that become a claim of
   * four years of employment as a developer" and "If a form distinguishes
   * professional or commercial experience, the answer there is under one year".
   * Those are the operative instructions when a form is in front of you, so they
   * are surfaced beside the value rather than filtered out of it. This is the
   * one place the pipeline shows a USER.md instruction instead of obeying it
   * silently, because obeying it correctly depends on what the form asked.
   */
  caution?: string;
  /** Shown next to an operator field to say what it wants and why USER.md lacks it. */
  hint?: string;
  /**
   * The `- Label:` bullet in USER.md's Operator Profile that answers this.
   *
   * Distinct from `label`, which is what to call the question on screen. The
   * settings editor writes back to this bullet, and guessing it from the display
   * label would put "Suburb, state and postcode" into a file that says "Location".
   * Absent for operator-only keys, which USER.md deliberately does not carry.
   */
  source_label?: string;
  /** ISO timestamp of when the operator last typed this. Operator answers only. */
  updated_at?: string;
}

/**
 * One domain the operator has declared exposure to, or declared they have not.
 *
 * Screening forms ask "do you have exposure to X" constantly and X is different
 * every time, so no fixed answer key can cover it. This is the general form: the
 * profile declares a domain once with the blocks that evidence it, and every
 * form asking about that domain is answered from the declaration.
 *
 * Deliberately declared rather than inferred. The alternative — deciding from
 * block text whether someone "has exposure to financial crime" — is the one
 * inference in this system that would put a false statement about competence in
 * front of an employer, and `docs/browser-automation.md` already rules on it:
 * answer against USER.md, not against the ad. A domain nobody has declared is
 * unanswered, and unanswered blocks the application.
 */
export interface DomainExposure {
  /** The domain as the profile named it, e.g. "AI and machine learning". */
  name: string;
  /** Words that identify this domain in a question, lowercased. */
  terms: string[];
  has: boolean;
  /** The whole USER.md entry, shown so the evidence travels with the answer. */
  provenance: string;
  /** A warning the entry attaches, surfaced beside the answer. */
  caution?: string;
}

export interface ApplyAnswerBank {
  slug: string;
  answers: ApplyAnswer[];
  /** Declared domain exposure. See DomainExposure. */
  domains: DomainExposure[];
  /**
   * Operator Profile entries the field table did not claim.
   *
   * Reported rather than dropped so a fact the operator wrote down does not sit
   * in USER.md invisible to the panel that needs it. This is how a missing field
   * spec gets noticed instead of looking like a profile that never recorded it.
   */
  unmapped: string[];
}

/**
 * A question on a real application form, and what the bank says to put in it.
 *
 * `answer_key` is null when nothing in the bank matches. That is the case the
 * whole cost argument turns on: matching is deterministic and free, and only the
 * leftovers are worth a model call.
 */
export interface PlannedField {
  /** The form's own label, verbatim. */
  question: string;
  /** The form's field identifier, where the source publishes one. */
  field_id?: string;
  /**
   * text, textarea, select, multiselect, attachment, or unknown.
   *
   * `attachment` covers both a file upload and the paste-the-text box beside it.
   * Greenhouse offers "Resume/CV" as an upload and a textarea for the same
   * question, and neither is answered from the bank: the driver attaches the
   * PDF the pipeline rendered, or pastes the resume body it was rendered from.
   * Marking them as their own type is what keeps them out of the unresolved
   * list, where they would read as twenty-five missing answers on a form that
   * has nothing missing.
   */
  input_type: string;
  required: boolean;
  /** Choices, where the form constrains the answer to a list. */
  options?: string[];
  answer_key: ApplyAnswerKey | null;
  value?: string;
  /**
   * Why this has no value.
   *
   * The four reasons send the operator to four different places, which is why
   * they are not collapsed into one "unresolved":
   *
   * - `operator_only` — held back on purpose. A legal declaration, a consent, a
   *   self-identification, a motivation essay. Nothing will ever fill these and
   *   the panel should not imply that a better rule would. The one exception
   *   is a "why do you want this role" question on a SEEK Quick Apply plan,
   *   which the autopilot may answer from the person's recorded line (see
   *   `written_by`); without that answer it is held here like the rest.
   * - `no_matching_answer` — no rule covers this question yet. A rule can be added.
   * - `answer_unanswered` — the rule matched a key the profile has not established.
   *   The fix is in USER.md.
   * - `answer_withheld` — the rule matched a key USER.md holds back. The fix is to
   *   type it into the dashboard.
   * - `no_matching_option` — there is an answer, but none of the form's choices
   *   carry it. Someone has to pick.
   */
  blocked_by?:
    | "operator_only"
    | "no_matching_answer"
    | "answer_unanswered"
    | "answer_withheld"
    | "no_matching_option";
  /**
   * Which figure a salary answer came from: the ad's own stated annual pay,
   * where it tops out under the recorded expectation (Danny, 16 October 2026),
   * or the recorded expectation. Absent on every other field.
   */
  salary_source?: "advertised" | "recorded";
  /**
   * Who wrote the value, where something wrote it rather than copying it:
   * only a "why do you want this role" answer on a SEEK Quick Apply plan,
   * landed through `land/form-answers.ts` and named for its instrument
   * (`api-key:gpt-5.5`). Absent on every field copied from the record.
   *
   * Not part of the plan's hash: the value is, and the value is what an
   * authorisation covers.
   */
  written_by?: string;
}

/**
 * A "why do you want this role" answer, as a plan may carry it: the text the
 * door accepted, and the instrument that wrote it. See `land/form-answers.ts`.
 */
export interface WrittenMotivation {
  answer: string;
  written_by: string;
  /**
   * The employer the answer was written for, as the role's evaluation names
   * it. A question naming its employer ("Why do you want to work for Xero?")
   * is answered only when it names this one.
   */
  employer: string;
}

export interface ApplyPlan {
  job_id: string;
  slug: string;
  /** Where the form lives, and therefore who is being applied to. */
  form_url: string;
  /**
   * How the questions were read. `none` means the source publishes no form.
   *
   * `ats-api` is a form published as data — Greenhouse. `ats-page` is one read
   * out of server-rendered HTML — Lever, which publishes no form endpoint at
   * all. `seek-dom` is the signed-in apply wizard.
   *
   * Kept apart because they are different strengths of contract, and an
   * evaluation that recorded them as the same thing could not later tell which
   * plans rest on a vendor keeping an attribute name.
   */
  source: "ats-api" | "ats-page" | "seek-dom" | "none";
  fields: PlannedField[];
  /** Fields with no value. An application cannot proceed while this is non-empty. */
  unresolved: PlannedField[];
  generated_at: string;
}

/**
 * The operator saying "apply to this one".
 *
 * Kept as an explicit record rather than a fire-and-forget button press because
 * `docs/browser-automation.md` is right about submission: it happens once, it
 * cannot be undone, and it is visible to a stranger who is deciding whether to
 * employ you. An authorisation names what was on screen when it was given — the
 * plan hash — so a plan that changes afterwards invalidates it rather than
 * riding on a decision made about different content.
 */
/**
 * What the operator decided about one field the plan could not fill.
 *
 * Every unresolved field needs one of these before an authorisation is accepted,
 * and the endpoint rejects the authorisation outright if any is missing. That
 * check is the difference between a record that says "they approved this" and
 * one that says "they approved this, having seen that these eleven questions had
 * no answer and said what should happen to each". `ApplyPlan.unresolved` carried
 * a comment claiming an application could not proceed while it was non-empty;
 * this is that claim made mechanical, in the same spirit as write-evaluations.ts
 * refusing a batch that breaks the tailoring threshold.
 */
export interface FieldResolution {
  /** The form's field identifier, matching PlannedField.field_id. */
  field_id: string;
  /**
   * `supplied` — the operator typed an answer for this application only.
   * `deferred` — they will answer it themselves in the browser. The driver must
   * stop at the review screen rather than submit.
   * `skip` — the field is optional and they are leaving it empty.
   */
  disposition: "supplied" | "deferred" | "skip";
  /** Present only for `supplied`. */
  value?: string;
}

export interface ApplyAuthorisation {
  job_id: string;
  /** ISO timestamp. */
  authorised_at: string;
  /**
   * One entry per unresolved field, all of them required.
   *
   * A one-off answer lives here rather than in the answer bank on purpose. "What
   * attracted you to this role?" typed for one application is not a standing
   * fact about the operator, and promoting it to the bank would put it on the
   * next form that asked something similar.
   */
  resolutions: FieldResolution[];
  /**
   * True when any resolution is `deferred`, so the driver must hand over rather
   * than submit. Stored rather than recomputed so the record states what was
   * agreed even if the plan is later regenerated.
   */
  requires_handover: boolean;
  /**
   * Hash of the plan the operator reviewed.
   *
   * If the form changes, or an answer is edited, the hash moves and the
   * authorisation no longer covers what would now be submitted. The operator
   * reviews and authorises again. Silently applying an old approval to new
   * content is the failure this prevents.
   */
  plan_hash: string;
  /** What they saw, kept so the panel can show it after the fact. */
  form_url: string;
  /** Free-text note the operator attached at the point of authorising. */
  note?: string;
  /**
   * Who decided: a person in the dashboard, or the standing policy.
   *
   * Absent on records written before autopilot, and read as `operator` because
   * that is what they were. The same distinction `scored_by` draws, for the same
   * reason — both are authorisations, and they are not the same measurement.
   */
  authorised_by?: "operator" | "policy";
  /** Hash of the policy that granted it. See apply/policy.ts. */
  policy_hash?: string;
}

/**
 * An account a driver created on the operator's behalf.
 *
 * The password is not here and there is no field for it. Seeker does not store
 * credentials: a driver that creates an account shows the password once, and the
 * operator puts it in their own password manager. What persists is the part that
 * is not a secret — which site, which username, when — because that is what
 * answers "do I already have a login for this ATS?" six weeks later, and it is
 * the only part of the question a job-search tool should be holding.
 */
export interface ApplyAccount {
  job_id: string;
  /** Host the account exists on, e.g. `boards.greenhouse.io`. */
  host: string;
  /** Username or email the account was registered under. */
  username: string;
  created_at: string;
  /** Where the operator says they filed the password. Free text, never a secret. */
  password_location?: string;
  note?: string;
}

/** Everything the apply panel needs for one role, in one response. */
export interface ApplyView {
  job_id: string;
  plan: ApplyPlan | null;
  /** Why there is no plan, when there is none. */
  plan_note?: string;
  authorisation: ApplyAuthorisation | null;
  /** True when the plan has moved since the authorisation was given. */
  authorisation_stale: boolean;
  accounts: ApplyAccount[];
  /** The bank, so the panel can offer the missing answers inline. */
  bank: ApplyAnswerBank;
}
