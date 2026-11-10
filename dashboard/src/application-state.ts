// What the "Make my application" panel and the paste-an-ad form say, and when.
//
// Kept out of the components so it can be tested without a browser. The wire
// shapes are the server's (server/src/application-pack.ts); nothing here asks
// the server anything.
//
// ## Three rules this file holds the page to
//
// - **Name the step the server reports, and nothing else about the run.** A run
//   prints a `step:` line as each part starts and the page shows the last one.
//   It does not say the steps before it are done, and it does not say where the
//   step sits in a list of seven: `make-application` skips `score` for a role
//   that is already scored and `letter` for one whose letter the person edited,
//   so a tick beside either would be a claim the run never made. A run that has
//   printed nothing yet is "Starting", and a step name this file does not know
//   is "Working on it".
// - **Never show a raw error.** A reason the server hands over is the script's
//   own sentence or, failing that, the first readable line of what it printed,
//   and the second can be a JavaScript error. Anything that looks like one is
//   replaced with a plain line; the server's log has the detail.
// - **A wait is not a failure.** A role that has not been scored because this
//   install leaves scoring to the operator's own Claude Code session is waiting
//   for that session. It is drawn calmly, not as something that went wrong.

import type {
  ApplicationBlocker,
  ApplicationBudget,
  ApplicationState,
  EmployerNote,
  PackFileKind,
  PackFileView,
  PastedAd,
  RequestFailure,
} from "./types";

// ---------------------------------------------------------------- the run's steps

/** The steps `make-application` prints as `step: <name>`, in the order it runs them. */
export const APPLICATION_STEPS = ["score", "research", "resume", "letter", "answers", "render", "pack"] as const;

export type ApplicationStep = (typeof APPLICATION_STEPS)[number];

const STEP_LABEL: Record<ApplicationStep, string> = {
  score: "Scoring the role",
  research: "Researching the employer",
  resume: "Writing the resume",
  letter: "Writing the letter",
  answers: "Preparing the form answers",
  render: "Making the PDFs",
  pack: "Putting the folder together",
};

function isStep(value: string | null): value is ApplicationStep {
  return value !== null && (APPLICATION_STEPS as readonly string[]).includes(value);
}

/** The step the run last reported, by its position in the script's order and in words. Null or an unknown name is "Starting". */
export function stepProgress(step: string | null): { index: number; total: number; label: string } {
  const total = APPLICATION_STEPS.length;
  if (!isStep(step)) return { index: 0, total, label: "Starting" };
  return { index: APPLICATION_STEPS.indexOf(step), total, label: STEP_LABEL[step] };
}

// ---------------------------------------------------------------- plain words

/** Ends a piece of text as a sentence, whatever the server left it as. */
function sentence(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed === "") return "";
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Whether a reason reads like something a program wrote for a programmer: an
 * error class, a stack frame, a file and line, a system error code, a value that
 * was never filled in, or a JSON dump.
 */
function looksRaw(text: string): boolean {
  return (
    /\b[A-Za-z]*(?:Error|Exception)\b/.test(text) ||
    /\bundefined\b|\bNaN\b|\[object \w+\]/.test(text) ||
    /\bat\s+\S+\s+\(/.test(text) ||
    /\.(?:ts|tsx|js|jsx|mjs|cjs):\d+/.test(text) ||
    /\b(?:ENOENT|EACCES|EPERM|EPIPE|EEXIST|EBUSY|EISDIR|ENOTDIR|EMFILE|ETIMEDOUT|ECONN\w+)\b/.test(text) ||
    /[A-Za-z]:\\/.test(text) ||
    /node_modules/.test(text) ||
    /^\s*[{[]/.test(text)
  );
}

/** The reason a run gave for stopping, if it reads as a sentence for a person; otherwise null. */
function plainReason(reason: string | null): string | null {
  if (reason === null) return null;
  const cleaned = reason.replace(/\s+/g, " ").trim();
  if (cleaned === "" || looksRaw(cleaned)) return null;
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}...` : cleaned;
}

const RUNNING_MESSAGE: Record<ApplicationStep, (employer: string | null) => string> = {
  score: () => "Scoring the role against your record…",
  research: (employer) => `Researching ${employer ?? "the employer"}…`,
  resume: () => "Writing the resume…",
  letter: () => "Writing the letter…",
  answers: () => "Preparing the form answers…",
  render: () => "Making the PDFs…",
  pack: () => "Putting the folder together…",
};

function runningMessage(step: string | null, employer: string | null): string {
  if (step === null) return "Starting…";
  return isStep(step) ? RUNNING_MESSAGE[step](employer) : "Working on it…";
}

function failureMessage(state: ApplicationState): string {
  const why = plainReason(state.reason);
  const head = why === null ? "The last attempt stopped before it finished." : `The last attempt stopped: ${sentence(why)}`;
  return state.pack === null ? head : `${head} The application made earlier is still here.`;
}

const GENERIC_BLOCKER = "Seeker cannot make an application for this role right now.";

/** What to do next for each refusal, after the server's own sentence says what is wrong. */
const NEXT_STEP: Record<string, string> = {
  no_provider_key: "An AI provider key can be added on the AI page.",
  restricted: "Look for a role that is open to you.",
  below_threshold: "You can still attach one of your own resume variants in Documents below.",
  no_evidence: "It needs a fresh score that cites your record before an application can be made.",
  below_letter_threshold:
    "No letter is written below that score, so there is nothing to make here. " +
    "You can still attach one of your own resume variants in Documents below.",
  budget_unreadable: "Tell whoever looks after this install; the server log names the problem.",
  ledger_unreadable: "Tell whoever looks after this install.",
};

/**
 * A role that has no model score yet, on an install that leaves scoring to the
 * operator's Claude Code session. It is waiting, and the sentence says so
 * before anything else: the server's words for it are a refusal, and this is not
 * one.
 */
const WAITING_FOR_SESSION =
  "This role has no score from a model yet. Scoring on this install is done by your own Claude Code session, " +
  "so it waits for that session. Nothing has gone wrong. Once it is scored, come back and make the application.";

/**
 * Why no application can be made now, and what to do about it, in words for a
 * person. The server's sentence leads where it carries something specific to the
 * role (the score, the ad's own words); a code this page does not know falls
 * back to the server's sentence alone.
 */
export function blockerMessage(blocker: ApplicationBlocker): string {
  if (blocker.code === "scoring_left_to_session") return WAITING_FOR_SESSION;
  const detail = sentence(blocker.detail);
  const next = NEXT_STEP[blocker.code];
  const body = detail === "" ? GENERIC_BLOCKER : detail;
  return next === undefined ? body : `${body} ${next}`;
}

export type BlockerTone = "neutral" | "warning";

/** A wait, or something already done, is calm; a limit or a rule that says no is a warning. */
export function blockerTone(code: string): BlockerTone {
  return code === "scoring_left_to_session" || code === "already_sent" ? "neutral" : "warning";
}

type MessageSource = "running" | "failure" | "sent" | "pack_problem" | "pack" | "blocker" | "idle";

/** Which fact the opening sentence is about: the first of these that holds. */
function messageSource(state: ApplicationState): MessageSource {
  if (state.running) return "running";
  if (state.ok === false) return "failure";
  if (state.blocker?.code === "already_sent") return "sent";
  if (state.pack_problem !== null) return "pack_problem";
  if (state.pack !== null) return "pack";
  if (state.blocker !== null) return "blocker";
  return "idle";
}

/**
 * The one sentence the panel opens with. A run going comes first, then the last
 * run's failure, a role already sent, a pack that cannot be read, a pack, and
 * lastly the refusal; with none of those, what pressing the button will do.
 *
 * `employer` is the role's company, which the state does not carry.
 */
export function stateMessage(state: ApplicationState, employer: string | null = null): string {
  switch (messageSource(state)) {
    case "running":
      return runningMessage(state.step, employer);
    case "failure":
      return failureMessage(state);
    case "sent":
    case "blocker":
      return blockerMessage(state.blocker ?? { code: "", detail: "" });
    case "pack_problem":
      return sentence(state.pack_problem ?? "");
    case "pack":
      return "Ready. Check it, send it, then press I sent it.";
    case "idle":
      return (
        `Seeker will research ${employer ?? "the employer"}, write a resume and a cover letter for this role, and put them ` +
        "in one folder for you to check and send. This usually takes a few minutes."
      );
  }
}

export type MessageTone = "danger" | "warning" | "neutral";

/**
 * How the opening sentence is drawn: null for plain text (nothing to report, or
 * a run going), a danger only for a run that stopped, calm for a finished
 * application, a wait or a role already sent, and a warning for a rule that says
 * no or a pack that cannot be read.
 */
export function messageTone(state: ApplicationState): MessageTone | null {
  switch (messageSource(state)) {
    case "running":
    case "idle":
      return null;
    case "failure":
      return "danger";
    case "sent":
    case "blocker":
      return blockerTone(state.blocker?.code ?? "");
    case "pack_problem":
      return "warning";
    case "pack":
      return "neutral";
  }
}

/**
 * The refusal that is not the opening sentence's subject: an application is on
 * file (or a run just failed) and something now stops making another, which the
 * person needs to know to see why the button is not pressable. Null when the
 * opening sentence already says it, while a run is going, or when nothing stops it.
 */
export function extraBlockerMessage(state: ApplicationState): string | null {
  if (state.blocker === null) return null;
  const source = messageSource(state);
  if (source === "running" || source === "sent" || source === "blocker") return null;
  return blockerMessage(state.blocker);
}

// ---------------------------------------------------------------- the button

export interface ButtonSpec {
  label: "Make my application" | "Make it again";
  /** A limit or a rule stops it: drawn, with the reason beside it, but not pressable. */
  disabled: boolean;
}

/**
 * The one button, or none. None while a run is going, and none for a role already
 * sent or when the ledger cannot be read: neither is a pack to replace, so
 * offering "Make it again" there would be offering to do the thing the ledger
 * exists to prevent.
 */
export function buttonFor(state: ApplicationState): ButtonSpec | null {
  if (state.running) return null;
  const code = state.blocker?.code;
  if (code === "already_sent" || code === "ledger_unreadable") return null;
  const made = state.pack !== null || state.pack_problem !== null;
  return { label: made ? "Make it again" : "Make my application", disabled: state.blocker !== null };
}

/** Refusals that pass: the day's limit, a score still to come, a ledger to be read again. */
const WAITS = new Set(["budget_spent", "budget_unreadable", "scoring_left_to_session", "ledger_unreadable"]);

/**
 * Whether this role can have an application pack, now or once something
 * passes. The old "Write the cover letter" button steps aside where it can: a
 * letter written that way has no research, and the autopilot never sends one.
 * Where no pack can come (no key, a reserved role, a score too low, a role
 * already sent) it stays, and the letter's own checks say whatever they say.
 */
export function canHavePack(state: ApplicationState): boolean {
  if (state.running || state.pack !== null || state.pack_problem !== null || state.eligible) return true;
  return state.blocker !== null && WAITS.has(state.blocker.code);
}

// ---------------------------------------------------------------- figures and notes

function usd(value: number): string {
  return value > 0 && value < 0.01 ? "under $0.01" : `$${value.toFixed(2)}`;
}

/**
 * What has been spent today on research and writing, or that it could not be
 * read: never a zero for that. The limit is one total for the server, shared by
 * every account on it (since 22 October 2026), so the line says so.
 */
export function budgetLine(budget: ApplicationBudget | null): string {
  if (budget === null) return "Today's spending could not be read.";
  return `Today: ${usd(budget.spent_usd)} of ${usd(budget.ceiling_usd)} spent on research and writing on this server, by everyone on it, ${usd(budget.remaining_usd)} left.`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** `2026-10-15` as `15 October 2026`; anything else as it came. Read from the text, so no time zone moves the day. */
function dayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const month = match === null ? undefined : MONTHS[Number(match[2]) - 1];
  if (match === null || month === undefined) return day;
  return `${String(Number(match[3]))} ${month} ${match[1]}`;
}

/** An earlier application at the same employer, with the day it was made when that is known. */
export function employerNoteLine(note: EmployerNote): string {
  return note.when === "" ? note.what : `${note.what} (${dayLabel(note.when)})`;
}

/** An address the page may draw a link to as an ad's own page: a web address, never a mail address. */
export function webLink(url: string | null | undefined): string | null {
  const value = (url ?? "").trim();
  return /^https?:\/\/\S+$/i.test(value) ? value : null;
}

/**
 * An address the page may draw a link to: a web address or one mail address.
 * Mirrors what the pack records as its apply link. A pasted ad's stand-in
 * address (`pasted:<hash>`), an empty one and anything else is no link, and the
 * page draws no anchor for it.
 */
export function webOrMailLink(url: string | null | undefined): string | null {
  const value = (url ?? "").trim();
  return /^(?:https?:\/\/\S+|mailto:\S+)$/i.test(value) ? value : null;
}

// ---------------------------------------------------------------- a pack's files

const FILE_ORDER: PackFileKind[] = ["resume-pdf", "letter-pdf", "answers", "notes", "jd", "resume-txt", "letter-json"];

const FILE_LABEL: Record<PackFileKind, string> = {
  "resume-pdf": "Resume (PDF)",
  "letter-pdf": "Cover letter (PDF)",
  answers: "Form answers",
  notes: "Research notes",
  jd: "The ad",
  "resume-txt": "Resume (text)",
  "letter-json": "Cover letter (data file)",
};

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface PackFileLine {
  name: string;
  kind: PackFileKind;
  label: string;
  size: string;
}

/** The pack's files, the documents first, each named in words. A kind this page does not know goes last under its file name. */
export function orderedPackFiles(files: PackFileView[]): PackFileLine[] {
  const rank = (kind: PackFileKind): number => {
    const at = FILE_ORDER.indexOf(kind);
    return at < 0 ? FILE_ORDER.length : at;
  };
  return files
    .map((file, position) => ({ file, position }))
    .sort((a, b) => rank(a.file.kind) - rank(b.file.kind) || a.position - b.position)
    .map(({ file }) => ({
      name: file.name,
      kind: file.kind,
      label: FILE_LABEL[file.kind] ?? file.name,
      size: fileSize(file.bytes),
    }));
}

// ---------------------------------------------------------------- a refused request

const NOT_STARTED = "That could not be started. Try again; if it keeps failing, reload the page.";
const AI_BUSY = "Something else that uses the AI is already running for you. Wait for it to finish, then try again.";
const LOCK_HELD = "Another process on this server is using the AI for you. Try again in a few minutes.";

/** Why pressing the button did not start a run, in words for a person. */
export function startProblem(failure: RequestFailure): string {
  if (failure.status === 422) return blockerMessage({ code: failure.code, detail: failure.detail });
  if (failure.status === 503) return LOCK_HELD;
  if (failure.code === "already_running") return "This application is already being made. The progress shows here.";
  if (failure.code === "pack_exists") return "An application has already been made for this role. Use Make it again to replace it.";
  if (failure.code === "model_busy") return AI_BUSY;
  if (failure.status === 404) return "This role could not be found. It may have been removed; reload the page.";
  return NOT_STARTED;
}

// ---------------------------------------------------------------- an ad from outside the board

export type PasteMode = "link" | "text";
export type PastedField = "url" | "title" | "company" | "text";

export interface PastedFields {
  url: string;
  title: string;
  company: string;
  text: string;
}

export type PastedCheck = { ok: true; ad: PastedAd } | { ok: false; errors: Partial<Record<PastedField, string>> };

/** The shortest a pasted ad may be. Mirrors `MIN_BODY` in pipeline/src/ingest-url.ts; the server holds the real one. */
export const MIN_AD_CHARACTERS = 200;
/** The most a pasted ad may be, in bytes. Mirrors the server's 64 KB limit. */
export const MAX_AD_BYTES = 64 * 1024;
/** The longest a title or company may be. Mirrors `MAX_NAME` in pipeline/src/ingest-url.ts. */
export const MAX_NAME_CHARACTERS = 200;
/** The longest link the server will take. */
const MAX_LINK_CHARACTERS = 2048;

/** Why a link is not one the server will take, or null when it is. */
function linkProblem(link: string): string | null {
  if (link.length > MAX_LINK_CHARACTERS) return "That link is too long. Paste the address from your browser's address bar.";
  if (!/^https?:\/\/\S+$/i.test(link)) return "That does not look like a web address. It should start with http:// or https:// and have no spaces.";
  return null;
}

/**
 * Checks what was typed before it is sent, with each problem named beside its
 * field. Only the fields the chosen mode uses are sent. The server holds the
 * same rules and answers in its own words if one slips past.
 */
export function checkPastedAd(mode: PasteMode, fields: PastedFields): PastedCheck {
  const errors: Partial<Record<PastedField, string>> = {};
  const url = fields.url.trim();

  if (mode === "link") {
    if (url === "") errors.url = "Paste the link to the ad.";
    else {
      const bad = linkProblem(url);
      if (bad !== null) errors.url = bad;
    }
    return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, ad: { url } };
  }

  const title = fields.title.trim();
  const company = fields.company.trim();
  const text = fields.text.trim();
  if (title === "") errors.title = "Enter the job title.";
  else if (title.length > MAX_NAME_CHARACTERS) errors.title = `Keep the job title to ${String(MAX_NAME_CHARACTERS)} characters or fewer.`;
  if (company === "") errors.company = "Enter the company.";
  else if (company.length > MAX_NAME_CHARACTERS) errors.company = `Keep the company to ${String(MAX_NAME_CHARACTERS)} characters or fewer.`;
  if (text === "") errors.text = "Paste the ad's text.";
  else if (new TextEncoder().encode(text).length > MAX_AD_BYTES) {
    errors.text = "That is too long for a job ad (the limit is 64 KB). Paste the ad itself, not the whole page.";
  } else if (text.length < MIN_AD_CHARACTERS) {
    errors.text = "That is too short to be a whole ad. Paste all of it, from the title down.";
  }
  if (url !== "") {
    const bad = linkProblem(url);
    if (bad !== null) errors.url = bad;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, ad: url === "" ? { title, company, text } : { url, title, company, text } };
}

export interface PasteProblem {
  /** The field the sentence belongs beside, or null for the form as a whole. */
  field: PastedField | null;
  message: string;
  /** Set when the ad was taken in before the refusal: the role exists and its page can be opened. */
  id: string | null;
}

/**
 * Why a pasted ad did not become an application, in words for a person, and
 * where on the form to put the sentence. When the refusal came after the ad was
 * taken in, the sentence says so and the id is kept, so the role's page (which
 * has the full reason and the button) can still be opened.
 */
export function pasteProblem(failure: RequestFailure, mode: PasteMode): PasteProblem {
  const id = failure.id;
  const taken = id !== null;
  const detail = sentence(failure.detail);

  if (failure.status === 413 || failure.code === "too_large") {
    return { field: "text", message: detail === "" ? "That is too long for a job ad. Paste the ad itself." : detail, id };
  }
  if (failure.status === 429) {
    return { field: null, message: detail === "" ? "That is a lot of ads at once. Try again in a few minutes." : detail, id };
  }
  if (failure.code === "paste_in_progress") {
    return { field: null, message: "An ad is already being read for you. Wait for it to finish, then try again.", id };
  }
  if (failure.code === "ad_not_taken") {
    // The ingest's own sentence, or the page's: never what a crashed child
    // printed (final review D, M7), which names an error class and a path.
    const fallback = mode === "link" ? "Seeker could not read that page. Paste the ad's text instead." : "Seeker could not take that ad in.";
    return { field: mode === "link" ? "url" : "text", message: detail === "" || looksRaw(detail) ? fallback : detail, id };
  }
  if (failure.code === "pack_exists") {
    return { field: null, message: "You already have an application made for this ad. Open the role to see it.", id };
  }
  if (failure.code === "already_running") {
    // The same ad pasted twice is one role, and its run is already going.
    return { field: null, message: "An application is already being made for this ad. Open the role to follow it.", id };
  }
  if (failure.code === "model_busy" || failure.status === 503) {
    const busy = failure.status === 503 ? LOCK_HELD : AI_BUSY;
    return {
      field: null,
      message: taken ? `The ad was taken in, but no application was started. ${busy} Open the role and press Make my application when it has finished.` : busy,
      id,
    };
  }
  if (failure.status === 422) {
    const why = blockerMessage({ code: failure.code, detail: failure.detail });
    return { field: null, message: taken ? `The ad was taken in, but no application was started. ${why}` : why, id };
  }
  if (failure.status === 400) {
    const named = /^The (title|company) may/.exec(detail);
    const field: PastedField | null = named === null ? null : (named[1] as "title" | "company");
    return { field, message: detail === "" ? "That was not understood. Check the ad and try again." : detail, id };
  }
  return { field: null, message: NOT_STARTED, id };
}

/**
 * The field to put focus on when the form has problems: the first of the fields
 * this mode draws, in the order the form draws them. In text mode the optional
 * link is the last field on the form, so a missing title comes before it.
 */
export function firstFieldWithProblem(mode: PasteMode, problems: Partial<Record<PastedField, string>>): PastedField | null {
  const order: PastedField[] = mode === "link" ? ["url"] : ["title", "company", "text", "url"];
  return order.find((field) => problems[field] !== undefined) ?? null;
}
