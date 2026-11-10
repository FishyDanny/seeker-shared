// What to do next about a role, and what the operator has already done about it.
//
// The split matters: the recommendation is DERIVED on every read from status,
// dates, whether the PDF exists and what correspondence is logged. Only the
// operator's own record — ticked, or dismissed — is stored. Persisting the
// recommendation list itself would go stale the moment a status changed, and a
// stale to-do list is worse than none because it reads as current.
//
// Nothing here asserts a fact Seeker does not have. "Contact the hiring manager"
// is a task, not a claim that a hiring manager has been identified. Contact
// discovery has since made it possible to have an address for a role, so this
// action now reports what was actually found — but only what was found. An
// address the employer published, or one the operator confirmed, completes the
// finding half of the task; a constructed guess does not, and the row says so
// rather than counting it. A wrong name attached to a helpful-looking label is
// exactly the kind of fabrication the guardrails exist to stop.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { TERMINAL_STATUSES } from "./types.js";
import type {
  ActionId,
  ActionRecord,
  ActionsFile,
  CorrespondenceEntry,
  JobActionRecords,
  JobStatus,
  RecommendedAction,
  StatusChange,
} from "./types.js";

/** How long after applying a follow-up starts being suggested. */
const FOLLOW_UP_DAYS = 7;
/** How close a closing date has to be before it is called out. */
const DEADLINE_WARNING_DAYS = 5;
const DAY_MS = 86_400_000;

const ACTION_IDS: ActionId[] = [
  "review_resume",
  "tailor_cover_letter",
  "contact_hiring_manager",
  "apply_before_deadline",
  "follow_up_email",
  "log_correspondence",
  "rehearse_talking_points",
];

// Read once per profile, then served from memory. The server is the only writer,
// so editing actions.json by hand while it is up has no effect until restart.
const cache = new Map<string, ActionsFile>();

function isRecord(raw: unknown): raw is ActionRecord {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (r.state === "done" || r.state === "dismissed") && typeof r.at === "string";
}

async function load(dirs: ProfileDirs): Promise<ActionsFile> {
  const cached = cache.get(dirs.slug);
  if (cached) return cached;

  const parsed: ActionsFile = {};
  try {
    const candidate = JSON.parse(await readFile(dirs.actionsFile, "utf8")) as unknown;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      for (const [jobId, records] of Object.entries(candidate as Record<string, unknown>)) {
        if (!records || typeof records !== "object") continue;
        const kept: JobActionRecords = {};
        for (const [actionId, record] of Object.entries(records as Record<string, unknown>)) {
          if (ACTION_IDS.includes(actionId as ActionId) && isRecord(record)) {
            kept[actionId] = record;
          }
        }
        if (Object.keys(kept).length > 0) parsed[jobId] = kept;
      }
    }
  } catch {
    // No records yet is the normal state, not an error.
  }
  cache.set(dirs.slug, parsed);
  return parsed;
}

async function save(dirs: ProfileDirs, file: ActionsFile): Promise<void> {
  cache.set(dirs.slug, file);
  await mkdir(dirname(dirs.actionsFile), { recursive: true });
  await writeFile(dirs.actionsFile, JSON.stringify(file, null, 2), "utf8");
}

export async function readActionRecords(
  dirs: ProfileDirs,
  jobId: string
): Promise<JobActionRecords> {
  const file = await load(dirs);
  return file[jobId] ?? {};
}

/** `open` clears any record, putting the action back under derivation. */
export async function setActionRecord(
  dirs: ProfileDirs,
  jobId: string,
  actionId: ActionId,
  state: "done" | "dismissed" | "open"
): Promise<JobActionRecords> {
  const file = await load(dirs);
  const records = { ...(file[jobId] ?? {}) };
  if (state === "open") {
    delete records[actionId];
  } else {
    records[actionId] = { state, at: new Date().toISOString() };
  }
  if (Object.keys(records).length === 0) delete file[jobId];
  else file[jobId] = records;
  await save(dirs, file);
  return file[jobId] ?? {};
}

export function isActionId(value: string): value is ActionId {
  return ACTION_IDS.includes(value as ActionId);
}

export interface ActionInputs {
  status: JobStatus;
  resumeReady: boolean;
  /**
   * Where the attached resume came from. "Review the tailored resume" is the
   * wrong instruction for a variant — a variant was never written for this ad,
   * so what needs checking is whether it fits, not whether the tailoring is
   * accurate.
   */
  resumeSource: "tailored" | "variant" | "none";
  /** A generated cover letter has been rendered for this role. */
  coverLetterReady: boolean;
  talkingPointCount: number;
  correspondence: CorrespondenceEntry[];
  statusHistory: StatusChange[];
  records: JobActionRecords;
  /** The operator's closing date, if they entered one. Never parsed from an ad. */
  deadline?: string;
  /**
   * Addresses for this role that are actually known — published in the ad,
   * already in the operator's inbox, or confirmed by them. Constructed guesses
   * are deliberately NOT counted: "you have a contact" is a claim, and a naming
   * convention that produced a well-formed string has not established one.
   */
  establishedContacts: number;
  /** Everything discovery turned up, guesses included. Used only to say so. */
  totalContacts: number;
  now: Date;
}

/**
 * Whole days from today until a closing date, counted as calendar days in local
 * time.
 *
 * Not a timestamp subtraction. The operator types a local calendar date, so
 * parsing "2026-08-04" as UTC midnight and differencing against `now` reports 5
 * days left on a date that is plainly 3 days away — the offset between Sydney
 * and UTC is enough to push the ceiling over. Comparing local midnights gives
 * the number a person would give, and rounding absorbs the 23- and 25-hour days
 * either side of a daylight-saving change.
 *
 * Seeker's server runs on the operator's own machine, so its local timezone is
 * theirs. That would need revisiting if this were ever hosted.
 */
function daysUntilDate(isoDate: string, now: Date): number | null {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [year, month, day] = parts;
  const closes = new Date(year, month - 1, day);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((closes.getTime() - today.getTime()) / DAY_MS);
}

/** The last moment of a closing date, in local time, as an ISO instant. */
function endOfDay(isoDate: string): string | null {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [year, month, day] = parts;
  return new Date(year, month - 1, day, 23, 59, 59).toISOString();
}

/** When the role first moved to Applied, if it ever did. */
function appliedAt(history: StatusChange[]): string | null {
  const entry = history.find((h) => h.status === "Applied");
  return entry ? entry.at : null;
}

function time(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** The most recent message the operator sent, if any. */
function lastSent(entries: CorrespondenceEntry[]): string | null {
  const sent = entries
    .filter((e) => e.direction === "sent")
    .map((e) => time(e.at))
    .filter((t): t is number => t !== null);
  if (sent.length === 0) return null;
  return new Date(Math.max(...sent)).toISOString();
}

/**
 * Build the action list for one role.
 *
 * An action the operator has recorded always wins over the derived state — a
 * dismissed suggestion stays dismissed even when the conditions that raised it
 * still hold. The exception is `automatic` actions, whose completion is a fact
 * about the data rather than an opinion about it.
 */
export function recommendActions(input: ActionInputs): RecommendedAction[] {
  const { status, records, now } = input;

  // A finished application gets no suggestions. This tests the terminal set
  // rather than naming statuses: everything below is written as "when the role
  // is in stage X", so a status nobody thought about here would otherwise fall
  // through to the unconditional review_resume row and tell the operator to
  // polish a resume for a job they were rejected from a month ago.
  if (TERMINAL_STATUSES.includes(status)) return [];

  const out: RecommendedAction[] = [];
  const applied = appliedAt(input.statusHistory);
  const sentAt = lastSent(input.correspondence);

  const record = (id: ActionId): ActionRecord | undefined => records[id];

  const manual = (
    id: ActionId,
    label: string,
    detail: string,
    state: "recommended" | "blocked",
    blockedDetail?: string
  ): void => {
    const rec = record(id);
    if (rec) {
      out.push({
        id,
        label,
        detail,
        state: rec.state,
        completed_at: rec.state === "done" ? rec.at : undefined,
        automatic: false,
      });
      return;
    }
    out.push({
      id,
      label,
      detail: state === "blocked" && blockedDetail ? blockedDetail : detail,
      state,
      automatic: false,
    });
  };

  // Only worth reviewing while the resume can still change what happens. Once
  // the employer has come back, the document has done its job.
  if (status === "New Match" || status === "Applied") {
    manual(
      "review_resume",
      // Three labels for three states. "Review the tailored resume" against a
      // role with no resume, or one carrying a variant, describes a document that
      // does not exist.
      input.resumeSource === "variant"
        ? "Check the attached variant fits"
        : input.resumeSource === "none"
          ? "Attach a resume"
          : "Review the tailored resume",
      input.resumeSource === "variant"
        ? "This is a pre-written variant, not written for this ad. Check it says the right things for this role before it goes out."
        : "Read it before it goes out. The wording is tailored to this ad, and the gaps below are what it does not claim.",
      input.resumeReady ? "recommended" : "blocked",
      "Nothing attached. This role scored below the tailoring threshold, so no bespoke resume was written — attach a variant if you want to apply.",
    );
  }

  // The letter itself is generated and number-checked against the Source of
  // Truth like a resume is; what is not checked is whatever the operator types
  // over it, which is exactly why reading it before it goes out is the action.
  if (status === "New Match" || record("tailor_cover_letter")) {
    manual(
      "tailor_cover_letter",
      input.coverLetterReady ? "Review the cover letter" : "Write a cover letter",
      input.coverLetterReady
        ? "A letter has been generated from the cited blocks. Read it, edit the fields to suit, and re-render before sending."
        : "No letter was generated for this role. Use the talking points below as the raw material.",
      "recommended",
    );
  }

  if (status === "New Match" || status === "Applied") {
    const established = input.establishedContacts;
    const guesses = input.totalContacts - established;

    manual(
      "contact_hiring_manager",
      established > 0
        ? "Write to the contact you have"
        : "Find and contact the hiring manager",
      established > 0
        ? `${established} address${established === 1 ? "" : "es"} for this role ${established === 1 ? "is" : "are"} published or confirmed. Draft a follow-up from the contacts panel.`
        : guesses > 0
          ? // Deliberately not phrased as progress. Constructed addresses are the
            // starting point for checking, not a result — calling them contacts
            // would tell the operator they have something they do not.
            `Nothing published: the ${guesses} address${guesses === 1 ? "" : "es"} found ${guesses === 1 ? "was" : "were"} constructed from the company's likely naming convention. Confirm one on LinkedIn or the company site before using it.`
          : "No address has been found for this role. Run the search in the contacts panel, then check the ad and LinkedIn.",
      "recommended",
    );
  }

  // Applications close whether or not anyone is watching, so this is the one
  // action that becomes urgent on its own. It only exists when the operator has
  // entered a date: no date is entered means no date is known, not "no rush".
  if (status === "New Match" && input.deadline) {
    const daysLeft = daysUntilDate(input.deadline, now);
    const dueAt = endOfDay(input.deadline);
    const rec = record("apply_before_deadline");
    if (rec) {
      out.push({
        id: "apply_before_deadline",
        label: "Apply before the closing date",
        detail: `Closes ${input.deadline}.`,
        state: rec.state,
        completed_at: rec.state === "done" ? rec.at : undefined,
        due_at: dueAt ?? undefined,
        automatic: false,
      });
    } else if (daysLeft !== null) {
      const passed = daysLeft < 0;
      out.push({
        id: "apply_before_deadline",
        label: passed ? "Closing date has passed" : "Apply before the closing date",
        detail: passed
          ? `Applications closed on ${input.deadline}. Archive the role or correct the date.`
          : daysLeft <= DEADLINE_WARNING_DAYS
            ? `Closes ${input.deadline} — ${daysLeft === 0 ? "today" : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`}.`
            : `Closes ${input.deadline}.`,
        state: passed || daysLeft <= DEADLINE_WARNING_DAYS ? "recommended" : "waiting",
        due_at: dueAt ?? undefined,
        automatic: false,
      });
    }
  }

  if (status === "Applied") {
    const rec = record("follow_up_email");
    const appliedMs = time(applied);
    const sentMs = time(sentAt);
    const followedUp = appliedMs !== null && sentMs !== null && sentMs > appliedMs;

    if (followedUp && !rec) {
      out.push({
        id: "follow_up_email",
        label: "Send a follow-up email",
        detail: "A sent message is logged after the application date.",
        state: "done",
        completed_at: sentAt ?? undefined,
        automatic: true,
      });
    } else if (rec) {
      out.push({
        id: "follow_up_email",
        label: "Send a follow-up email",
        detail: "Recorded by you.",
        state: rec.state,
        completed_at: rec.state === "done" ? rec.at : undefined,
        automatic: false,
      });
    } else if (appliedMs === null) {
      // The move to Applied predates status history, so there is no date to
      // count from. Suggest it without inventing a due date.
      out.push({
        id: "follow_up_email",
        label: "Send a follow-up email",
        detail: "No application date was recorded for this role, so there is no due date to work from.",
        state: "recommended",
        automatic: false,
      });
    } else {
      const due = new Date(appliedMs + FOLLOW_UP_DAYS * DAY_MS);
      const isDue = now.getTime() >= due.getTime();
      out.push({
        id: "follow_up_email",
        label: "Send a follow-up email",
        // The waiting case carries a due date the UI renders separately, so the
        // detail says why rather than repeating when.
        detail: isDue
          ? `Applied ${Math.floor((now.getTime() - appliedMs) / DAY_MS)} days ago with no reply logged.`
          : `A week is the usual gap before chasing an application.`,
        state: isDue ? "recommended" : "waiting",
        due_at: due.toISOString(),
        automatic: false,
      });
    }
  }

  if (status === "Applied" || status === "Assessment" || status === "Interviewing" || status === "Offered") {
    const count = input.correspondence.length;
    if (count > 0) {
      out.push({
        id: "log_correspondence",
        label: "Keep the email trail logged",
        detail: `${count} message${count === 1 ? "" : "s"} logged.`,
        state: "done",
        automatic: true,
      });
    } else {
      manual(
        "log_correspondence",
        "Log the emails for this role",
        "Nothing logged yet. Anything you add appears on the timeline and drives the follow-up reminder.",
        "recommended",
      );
    }
  }

  if (status === "Assessment" || status === "Interviewing") {
    manual(
      "rehearse_talking_points",
      "Rehearse the three talking points",
      "Each one cites the verified block behind it, so you can back every claim in the room.",
      input.talkingPointCount > 0 ? "recommended" : "blocked",
      "No talking points were generated for this role.",
    );
  }

  return out;
}
