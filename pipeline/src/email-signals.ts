// What the mailbox says happened to an application.
//
// ## This file records evidence. It does not record a status.
//
// CLAUDE.md is unambiguous and it is not being bent here: `status-overrides.json`
// is the operator's own record, the pipeline never writes to it, and the four
// outcome statuses are judgements only they can make. A step that read the
// mailbox and set a role to Rejected would be the pipeline writing the
// operator's file, whatever it was reading when it did so.
//
// The pattern that satisfies what this is actually for already exists in the
// repository, twice. Contacts: `contacts/<id>.json` is a regenerable pipeline
// artefact, `contact-state.json` holds the operator's verdicts, and the two are
// merged at read. Cover letters: the generated record and
// `cover-letter-edits.json`. So `email-signals.json` is the artefact, the
// dashboard shows the proposed status beside the sentence the employer wrote,
// and applying it goes through the same status endpoint a person clicking a
// dropdown uses. The record then says the operator decided, because they did.
//
// The distinction worth being precise about: a rejection email is a fact the
// employer stated, not an inference, and that is exactly why it is worth
// surfacing. It is still not the same thing as the operator having read it and
// decided, and only the second belongs in their record.
//
// ## Nothing here is ever produced by silence
//
// CLAUDE.md: "Never infer `Ghosted` from elapsed silence." There is no code path
// in the scanner that emits a signal for an application, and no value of
// `SignalKind` that can be reached without a message to point at. Every signal
// carries the message id, date, sender and a quoted line, because a signal
// nobody can check against the mail is a rumour. If a future change makes it
// possible to produce a signal from an empty search result, that change is
// wrong however it is spelled.

import type { JobStatus } from "./types.js";

/**
 * What one message says about an application.
 *
 * Deliberately coarse. These are the distinctions that change what the operator
 * does next; finer grades ("phone screen" vs "technical interview") would be a
 * classification the mail often does not support and nothing downstream reads.
 */
export type SignalKind =
  /** Received, under review, no outcome. The commonest and least interesting. */
  | "acknowledgement"
  /** An online test, coding challenge, or psychometric assessment. */
  | "assessment"
  /** An invitation to talk, at any stage. */
  | "interview"
  | "offer"
  | "rejection"
  /** Correspondence about an application that says none of the above. */
  | "other";

/**
 * How the message was tied to a role, which is a different question from what it says.
 *
 * Kept separate and never collapsed, for the reason contacts keep `ad` apart
 * from `pattern`: a signal matched on a SEEK tracking link is a fact, and one
 * matched because the employer's name appeared in the subject is a guess that
 * happens to be usually right. A wrong match files a real rejection against the
 * wrong role, which is worse than not matching at all.
 */
export type SignalMatch =
  /** The SEEK application-confirmation link, carrying the ad's own numeric id. */
  | "seek-tracking-link"
  /** The sender's domain matched an employer in the submission ledger. */
  | "sender-domain"
  /** The employer's name appeared in the subject or body. Weakest, and says so. */
  | "employer-name"
  /** Nothing tied it to a role. Kept, because a rejection nobody can file is still news. */
  | "unmatched";

export interface EmailSignal {
  /** Stable id, derived from the message so a re-scan does not duplicate it. */
  id: string;
  /** The mailbox's own message id, for going and reading it. */
  message_id: string;
  received_at: string;
  from: string;
  subject: string;
  kind: SignalKind;
  /**
   * The sentence the classification rests on, verbatim from the message.
   *
   * The single most important field. A classification without it is an assertion
   * the operator has to take on trust, and this whole file exists so that they
   * do not have to — the memory of this mailbox records that most hits on
   * "unsuccessful" and "other candidates" are newsletter boilerplate, so a quote
   * is what makes a wrong classification visible in one glance.
   */
  quote: string;
  /** The Seeker job id, where the message could be tied to one. */
  job_id: string | null;
  match: SignalMatch;
  /** Company, as the ledger records it. Null when unmatched. */
  company: string | null;
  /**
   * The status this signal would justify, or null where it justifies none.
   *
   * A proposal. Nothing applies it: the dashboard shows it and the operator
   * clicks, and until they do the role's status is whatever they last set.
   */
  proposed_status: JobStatus | null;
  /**
   * Which model classified it, so a re-run with a different one is visible.
   * `seek-template` when it was one of SEEK's fixed notices, read without a
   * model (see `mail-text.ts`); `linkedin-template` for LinkedIn's rejection
   * notice, read the same way (`linkedInRejectionSignal` in email-scan.ts).
   */
  classified_by: string;
  scanned_at: string;
  /** The role the message names, where it names one. SEEK's notices always do. */
  role?: string;
  /**
   * The screening questions SEEK says the application failed, verbatim.
   *
   * Present only on SEEK's "unlikely to progress further" notice, which lists
   * them under "Application feedback". This is the employer's own filter saying
   * why, and it is the evidence `outcome-lessons.ts` is built on.
   */
  screening_feedback?: ScreeningFeedbackRecord;
}

/** Mirrors `ScreeningFeedback` in `mail-text.ts`, kept here so readers need no mail code. */
export interface ScreeningFeedbackRecord {
  no_match: string[];
  partial_match: string[];
}

/**
 * One application SEEK confirmed by email.
 *
 * Read from SEEK's "Your application was successfully submitted" notice, which
 * SEEK sends for every application whoever sent it. That is what makes it worth
 * recording: on 1 October 2026, 66 of the 207 applications SEEK had confirmed
 * were in no submission ledger, because they were sent by something that did not
 * write one. The autopilot's duplicate check reads the ledger only, so it could
 * not see them and applied to four of those roles a second time.
 *
 * This is not the ledger and nothing here writes it. It is evidence an
 * application exists, which can only ever stop a send.
 */
export interface MailboxApplication {
  message_id: string;
  received_at: string;
  role: string;
  company: string;
  seek_id: string | null;
}

export interface EmailSignalsFile {
  slug: string;
  /** When the mailbox was last read, and how far back. */
  scanned_at: string;
  since: string;
  /** Messages the deterministic pre-filter kept, and how many reached the model. */
  examined: number;
  classified: number;
  signals: EmailSignal[];
  /** Every SEEK application confirmation in the window. Absent before 1 October 2026. */
  applications_seen?: MailboxApplication[];
}

/**
 * The status a kind of message justifies.
 *
 * A fixed table rather than a judgement, and one entry is deliberately null:
 * an acknowledgement means the application arrived, which is what `Applied`
 * already says. Proposing `Applied` for it would put a confirm button under
 * every application in the list and train the operator to click without reading.
 *
 * There is no entry that produces `Ghosted`, `Withdrawn` or `Archived`. Those
 * three are decisions about what the operator is going to do rather than reports
 * of what happened, and no message can establish one.
 */
export function proposedStatus(kind: SignalKind): JobStatus | null {
  switch (kind) {
    case "assessment":
      return "Assessment";
    case "interview":
      return "Interviewing";
    case "offer":
      return "Offered";
    case "rejection":
      return "Rejected";
    case "acknowledgement":
    case "other":
      return null;
  }
}

/** Whether a kind is worth showing at the top of the list. */
export function isActionable(kind: SignalKind): boolean {
  return proposedStatus(kind) !== null;
}
