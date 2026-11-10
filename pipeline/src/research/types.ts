// The shapes of the per-role research: what is known about an employer, and the
// notes written for one application.
//
// ## Research is about the employer, never about the applicant
//
// `EmployerFacts` is what the web and the advertisement say about a company.
// `RoleResearchNotes` is those facts turned into an argument for one role, with
// the applicant's own recorded blocks named only by id. Nothing in either is a
// fact about the person: a claim about them belongs to USER.md, and a figure or
// fact about the employer that has no source in the notes must never reach a
// letter. Every `EmployerFact` therefore carries the page it came from and the
// exact words on that page, so that the claim can be checked by anyone who
// opens the link and by the code that read the page.
//
// The notes are a pipeline artefact and may be regenerated. Their `digest`
// covers the content only, so a repost carried to a new advertisement id keeps
// notes (and the documents written from them) that are still current.

/**
 * The standard the documents are written to. A resume or letter stamps it, and
 * the autopilot sends only documents carrying the current one, so changing how
 * documents are written means changing this and nothing older goes out.
 */
export const DOCUMENT_STANDARD = "2026-10-18";

/**
 * What `researched_by` says for an employer there was nothing to research: no
 * instrument answered, so none is named. A consumer compares against this and
 * not against a literal.
 */
export const UNRESEARCHED_BY = "none";

/** One checked statement about an employer. */
export interface EmployerFact {
  /** `F1`, `F2` ... in the order the facts were kept; assigned in code, never by a model. */
  id: string;
  /** The fact in one sentence, in the third person. */
  claim: string;
  /**
   * Exact words from the page, found on that page by this install (`web`), or
   * from the advertisement's own text (`ad`). A quote nobody read is not kept.
   */
  quote: string;
  /** The page the quote is on. For an `ad` fact, the advertisement's own link. */
  url: string;
  title: string;
  /**
   * When the page says it was published, as `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
   * Reported by the search and not checked against the page, so it orders and
   * labels facts and is never evidence of anything.
   */
  published: string | null;
  source: "web" | "ad";
}

/** What is known about one employer, kept for 30 days and shared by every role it advertises. */
export interface EmployerFacts {
  company: string;
  /** The ledger's key for the company, which also names the file. */
  key: string;
  researched_at: string;
  /** What answered, as `api-key:gpt-5.5`. */
  researched_by: string;
  /** False for an employer there is nothing to research: a nameless advertiser, an agency. */
  researchable: boolean;
  why_not?: string;
  facts: EmployerFact[];
  /** Everything proposed and not kept, with the reason. An empty search says so here. */
  dropped: Array<{ claim: string; url: string; why: string }>;
}

/** The notes for one application, in the shape of the ones Danny writes by hand. */
export interface RoleResearchNotes {
  /** The advertisement's id; the file is `research-notes/<id>.json`. */
  id: string;
  company: string;
  job_title: string;
  standard: string;
  written_at: string;
  written_by: string;
  researchable: boolean;
  /** One paragraph: what the role is and where the employer stands. */
  summary: string;
  /** An argument about the employer's situation, resting on `angle_fact_ids`. */
  angle: string;
  angle_fact_ids: string[];
  facts: EmployerFact[];
  /** Block ids to lead with. Each is a block a document may be written from. */
  lead_with: string[];
  /** What the advertisement asks for that nothing recorded supports. Told to the person; never written into a letter. */
  gaps: string[];
  interview_prep: string[];
  /** Over the content only; see `notesDigest`. */
  digest: string;
}
