// Application-answer and fill-plan shapes. Mirrors pipeline/src/apply/types.ts.
//
// Duplicated rather than imported because the server compiles with `rootDir:
// src` and cannot reach across into the pipeline. The one thing that is NOT
// duplicated is the USER.md parser itself: the server shells out to
// `apply.ts --answers` for that, so there is exactly one answer to "what does
// this profile say about work rights". These are wire shapes only.

export type ApplyAnswerKey =
  | "full_name"
  | "first_name"
  | "last_name"
  | "preferred_name"
  | "country"
  | "current_employer"
  | "current_title"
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
 * Keys the operator may type an answer for.
 *
 * The gate that stops the dashboard becoming a second Source of Truth. It is
 * enforced here AND in the pipeline's merge, so neither a crafted request nor a
 * hand-edited answers file can put a typed value over something read from
 * USER.md. Keep in step with the `operatorOnly` specs in
 * pipeline/src/apply/answers.ts — a key that drifts out of this list silently
 * stops being editable, and one that drifts in silently becomes overridable.
 */
export const OPERATOR_ANSWER_KEYS: readonly ApplyAnswerKey[] = [
  "referral_source",
  "visa_subclass",
  "salary_expectation",
  "salary_day_rate",
  "wwcc",
  "police_check",
];

export function isOperatorAnswerKey(value: unknown): value is ApplyAnswerKey {
  return typeof value === "string" && OPERATOR_ANSWER_KEYS.includes(value as ApplyAnswerKey);
}

export type ApplyAnswerState = "answered" | "unanswered" | "withheld";
export type ApplyAnswerSource = "source-of-truth" | "operator";

export interface ApplyAnswer {
  key: ApplyAnswerKey;
  label: string;
  state: ApplyAnswerState;
  source: ApplyAnswerSource;
  value?: string;
  provenance?: string;
  reason?: string;
  caution?: string;
  hint?: string;
  /**
   * The Operator Profile bullet that answers this key, as the pipeline reports
   * it (`ApplyAnswer.source_label`). Read by the To do page's "Waiting for
   * your answer", which writes a fact under this label and no other.
   */
  source_label?: string;
  updated_at?: string;
}

export interface ApplyAnswerBank {
  slug: string;
  answers: ApplyAnswer[];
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
  answer_key: ApplyAnswerKey | null;
  value?: string;
  blocked_by?: FieldBlockReason;
  salary_source?: "advertised" | "recorded";
  /**
   * Who wrote the value, on the one field something writes rather than
   * copies: a "why do you want this role" answer, which a policy may
   * authorise only on a SEEK Quick Apply plan under a consent that covers it.
   * Mirror of `PlannedField.written_by` in pipeline/src/apply/types.ts.
   */
  written_by?: string;
}

export interface ApplyPlan {
  job_id: string;
  slug: string;
  form_url: string;
  /** Mirror of `ApplyPlan.source` in pipeline/src/apply/types.ts. */
  source: "ats-api" | "ats-page" | "seek-dom" | "none";
  fields: PlannedField[];
  unresolved: PlannedField[];
  generated_at: string;
  /** Written by the pipeline alongside the plan. Recomputed here, never trusted. */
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
  requires_handover: boolean;
  plan_hash: string;
  form_url: string;
  note?: string;
  /**
   * Who decided. Absent on records written before autopilot existed, and those
   * are read as `operator` because that is what they were.
   *
   * This is the same distinction `scored_by` draws between the skill and the
   * deterministic scorer, and it is drawn for the same reason: a policy decision
   * and a person's decision are both authorisations and they are not the same
   * measurement. A morning report that could not tell them apart would let five
   * automated applications read as five considered ones.
   */
  authorised_by?: "operator" | "policy";
  /**
   * Hash of the policy that granted it, when a policy did.
   *
   * The policy file is editable, so the hash is what makes "why was this sent?"
   * answerable after two subsequent edits. It never varies for an operator
   * authorisation, which has a person instead.
   */
  policy_hash?: string;
}

export interface ApplyAccount {
  job_id: string;
  host: string;
  username: string;
  created_at: string;
  password_location?: string;
  note?: string;
}

export interface ApplyView {
  job_id: string;
  plan: ApplyPlan | null;
  plan_note?: string;
  authorisation: ApplyAuthorisation | null;
  authorisation_stale: boolean;
  accounts: ApplyAccount[];
  bank: ApplyAnswerBank;
}

export type ApplyAuthorisationsFile = Record<string, ApplyAuthorisation>;
export type ApplyAccountsFile = Record<string, ApplyAccount[]>;
export type ApplyAnswersFile = Record<string, { value: string; updated_at?: string }>;
