/**
 * A model's check of the documents about to go to an employer, held to the
 * same record a person's check is.
 *
 * Added 12 October 2026. `requireReview` (7 October) made the autopilot send
 * only documents somebody had read, and on the Pi nobody reads them overnight:
 * from 8 to 12 October the autopilot held back 375 roles as unreviewed and sent
 * nothing. Danny asked for the Pi to run on its own, so a model now reads them
 * first, and either approves or says what to change.
 *
 * What makes it safe to leave running is what it cannot do:
 *
 * - **It writes no sentence that reaches an employer.** A revision comes back
 *   as a plan -- which block, which recorded fact, in which paragraph -- and the
 *   writer is asked for a fresh document from it, which then goes through every
 *   door in `land/` like any other. The reviewer composes nothing about Danny.
 * - **Every problem it names is quoted from the document**, and a quote that is
 *   not in the document is dropped, as `quoteIsVerbatim` drops a mailbox label.
 *   A reviewer that invents a fault would otherwise send a true document to be
 *   rewritten into a worse one.
 * - **An approval that names a false claim is not an approval.** A verdict of
 *   approve beside a truth or weakness problem is read as revise.
 * - **It is bounded across runs, not only within one.** A role still failing
 *   after its rounds is recorded against the digest of its documents and not
 *   reviewed again until they change -- four cycles a day re-reviewing an
 *   unfixable role is a loop that spends somebody's money.
 *
 * `document-reviews.json` records the approval with `reviewer` naming the
 * instrument, so Danny's own reviews and the model's stay distinguishable.
 * `document-review-attempts.json` is this file's own record of what failed.
 */

import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { localDay } from "../ai/usage.js";
import { ALL_CLOSES } from "../letter-facts.js";

/** What a problem is. The first five are about truth and stop an approval. */
export const PROBLEM_KINDS = [
  "unrecorded_claim",
  "ad_duty_copied",
  "wrong_employer",
  "placement",
  "weakness",
  "missing_strength",
  "generic",
  "filler",
  "length",
  "other",
] as const;

export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** Kinds that mean the document must not be sent as it stands. */
const BLOCKING: ReadonlySet<ProblemKind> = new Set<ProblemKind>([
  "unrecorded_claim",
  "ad_duty_copied",
  "wrong_employer",
  "placement",
  "weakness",
]);

export interface ReviewProblem {
  document: "resume" | "letter";
  kind: ProblemKind;
  /** Copied from the document. Checked to be in it. */
  quote: string;
  why: string;
}

/** The reviewer's answer as asked for. Every field is checked before use. */
export interface ReviewReply {
  verdict?: unknown;
  note?: unknown;
  problems?: unknown;
  plan?: unknown;
  use_blocks?: unknown;
}

export interface CheckedReview {
  verdict: "approve" | "revise";
  note: string;
  problems: ReviewProblem[];
  /** Problems dropped because their quote is not in the document. */
  dropped: number;
  plan: { resume: string; letter: string };
  /** Block ids the plan rests on that exist in the record. */
  useBlocks: string[];
  /** Why an approve was read as revise, when it was. */
  overruled: string | null;
}

/** Lower-case, one space, straight quotes and hyphens: how a quote is compared. */
export function normaliseForQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a quote appears in the document, ignoring case, spacing and the dots that close it. */
export function quoteInDocument(quote: string, document: string): boolean {
  // An ellipsis joins two spans that must each be there.
  const parts = normaliseForQuote(quote)
    .split(/\.{3}|…/)
    .map((p) => p.replace(/^["'.,;:\s]+|["'.,;:\s]+$/g, "").trim())
    .filter((p) => p !== "");
  // Two words at least: one word is in every document and proves nothing.
  if (parts.join(" ").split(" ").filter((w) => w !== "").length < 2) return false;
  const doc = normaliseForQuote(document);
  return parts.every((part) => doc.includes(part));
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A quote lying wholly inside the closing sentences the system sets
 * (letter-facts.ts). Since 16 October 2026 the writer is told to end on one
 * of them word for word, so a problem naming one would ask the next writer to
 * drop what it is told to write, and a lesson built from it would tell every
 * writer the same. Dropped, as a quote not in the document is.
 */
export function inSystemClose(quote: string): boolean {
  const q = normaliseForQuote(quote).replace(/^["'.,;:\s]+|["'.,;:\s]+$/g, "");
  return q.split(" ").length >= 3 && ALL_CLOSES.some((c) => normaliseForQuote(c).includes(q));
}

/**
 * Read the reviewer's answer against the documents it was shown.
 *
 * Returns null for an answer with no usable verdict: that is not an approval
 * and not a revision, and the role is left for the next run.
 */
export function checkReview(
  reply: ReviewReply,
  docs: { resume: string; letter: string },
  knownBlocks: ReadonlySet<string>,
): CheckedReview | null {
  const verdict = reply.verdict === "approve" || reply.verdict === "revise" ? reply.verdict : null;
  if (verdict === null) return null;

  const problems: ReviewProblem[] = [];
  let dropped = 0;
  for (const raw of Array.isArray(reply.problems) ? (reply.problems as unknown[]) : []) {
    if (raw === null || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const document = p.document === "letter" ? "letter" : p.document === "resume" ? "resume" : null;
    const kind = (PROBLEM_KINDS as readonly string[]).includes(str(p.kind)) ? (str(p.kind) as ProblemKind) : "other";
    const quote = str(p.quote);
    if (document === null || quote === "") {
      dropped += 1;
      continue;
    }
    // Length and a missing strength are about what is absent, so there may be
    // nothing to quote; they are kept without one. Everything else must point
    // at words that are there.
    const absent = kind === "length" || kind === "missing_strength";
    if (!absent && !quoteInDocument(quote, document === "resume" ? docs.resume : docs.letter)) {
      dropped += 1;
      continue;
    }
    if (document === "letter" && inSystemClose(quote)) {
      dropped += 1;
      continue;
    }
    problems.push({ document, kind, quote, why: str(p.why) });
  }

  const planRaw = reply.plan !== null && typeof reply.plan === "object" ? (reply.plan as Record<string, unknown>) : {};
  const plan = { resume: str(planRaw.resume), letter: str(planRaw.letter) };
  const useBlocks = (Array.isArray(reply.use_blocks) ? (reply.use_blocks as unknown[]) : [])
    .map(str)
    .filter((id) => knownBlocks.has(id));

  let final: "approve" | "revise" = verdict;
  let overruled: string | null = null;
  const blocking = problems.filter((p) => BLOCKING.has(p.kind));
  if (verdict === "approve" && blocking.length > 0) {
    final = "revise";
    overruled = `approved while naming ${blocking.map((p) => p.kind).join(", ")}`;
  }
  return { verdict: final, note: str(reply.note), problems, dropped, plan, useBlocks, overruled };
}

/** Which documents a revision asks to be rewritten. */
export function revisionTargets(review: CheckedReview): "resume" | "letter" | "both" | null {
  const resume = review.plan.resume !== "" || review.problems.some((p) => p.document === "resume");
  const letter = review.plan.letter !== "" || review.problems.some((p) => p.document === "letter");
  if (resume && letter) return "both";
  if (resume) return "resume";
  if (letter) return "letter";
  return null;
}

/**
 * The reason handed to the writer: the complete plan and every problem quoted.
 *
 * Complete rather than a diff, because each rewrite starts from nothing and
 * sees only this; on 7 October a strength asked for in round one was dropped
 * in round two whenever round two's note did not repeat it.
 */
export function feedbackFor(review: CheckedReview, target: "resume" | "letter"): string {
  const problems = review.problems.filter((p) => p.document === target);
  const plan = target === "resume" ? review.plan.resume : review.plan.letter;
  return [
    plan === "" ? "" : `Follow this plan, built only from the record: ${plan}`,
    problems.length === 0
      ? ""
      : "Do not repeat these from the discarded version: " +
        problems.map((p) => `"${p.quote}" (${p.kind.replace(/_/g, " ")}${p.why === "" ? "" : `: ${p.why}`})`).join("; "),
  ]
    .filter((s) => s !== "")
    .join(" ");
}

/** A role the reviewer could not bring to an approval, against the documents it last read. */
export interface ReviewAttempt {
  digest: string;
  rounds: number;
  at: string;
  reviewer: string;
  /** Why it stopped, in a line. */
  outcome: string;
  problems: Array<{ document: string; kind: string; quote: string }>;
  /**
   * Set when the reviewer was not given up on but its revision could not be
   * paid for: the daily ceiling on research and writing refused the rewrite.
   * The local day it happened, `YYYY-MM-DD`. Such an attempt holds only for that
   * day (or until the documents change): the next day's budget can pay for the
   * revision, and the role is reviewed again then. Without it, every later
   * cycle that day paid the reviewer to read the same documents and ask for the
   * same revision, and logged the same faults again (21 October 2026).
   */
  deferred_on?: string;
  /**
   * Set when the reviewer answered, was paid for, and gave no verdict: an
   * answer cut off at its length, an empty one, or not the verdict asked for.
   * The local day it happened. It holds for that day only (or until the
   * documents change), as a deferral does: until 22 October 2026 such a review
   * was recorded nowhere, and a reviewer that ran out of room paid its whole
   * budget for the same role every cycle (final review A, finding 11).
   */
  no_verdict_on?: string;
  /**
   * Set when the API refused a revision the reviewer asked for (a request the
   * writer was never given to answer). The local day it happened. It holds for
   * that day only (or until the documents change), as a deferral does: a
   * refusal is that role's failure for the day, and the record says it was
   * refused rather than that a door refused what was written (re-review 3
   * Important 1, 23 October 2026).
   */
  refused_on?: string;
}

export type ReviewAttempts = Record<string, ReviewAttempt>;

export const ATTEMPTS_FILE = "document-review-attempts.json";

/** The recorded attempts. A file that exists and will not parse throws. */
export async function readAttempts(syncRoot: string): Promise<ReviewAttempts> {
  let raw: string;
  try {
    raw = await readFile(join(syncRoot, ATTEMPTS_FILE), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${ATTEMPTS_FILE} is not an object`);
  }
  return parsed as ReviewAttempts;
}

/**
 * Whether a role's documents are the ones a finished attempt already gave up
 * on, or whose revision was deferred today for want of budget or refused
 * today, or whose review gave no verdict today. A deferral, a refusal and a
 * review with no verdict hold only on their own local day; a giving-up holds
 * until the documents change.
 */
export function alreadyTried(attempts: ReviewAttempts, id: string, digest: string, today: string = localDay(new Date())): boolean {
  const attempt = attempts[id];
  if (attempt === undefined || attempt.digest !== digest) return false;
  const day = attempt.no_verdict_on ?? attempt.deferred_on ?? attempt.refused_on;
  return day === undefined || day === today;
}

/** The instructions the reviewer works to. Candidate-neutral. */
export const REVIEW_SYSTEM = [
  "You review a job application's resume and cover letter before it is sent, for a candidate whose whole verified record you are given.",
  "You are the last check, and two things matter equally: that every claim is true to the record, and that the documents make the strongest true case for this employer.",
  "",
  "TRUTH. A claim is true only when the record states it. Name, with a verbatim quote from the document:",
  "- unrecorded_claim: a tool, duty, result, number, team size, user group or purpose the record does not state. Generic phrasing that adds a fact counts (\"used by staff\", \"distributed systems\", a tool given a purpose). So does a statement about the employer that neither the advertisement nor a listed research fact (given with its id and page) supports, and any figure about the employer at all: a letter states none, and the facts it is shown carry none.",
  // Final review B, round 3 (22 October 2026): the door checks only what a
  // string match decides exactly, that each figure appears somewhere in the
  // record or the title. Whether it is the right figure for the claim is this
  // reviewer's, and it is told so in as many words.
  "- Read every figure, every length of time, every claim to have led or managed people and every level word (senior, lead, principal, head, chief, director, vice president) in both documents against the blocks they cite, as the record words them. A figure must count what the block's figure counts (a mark of 80 in a course is never 80 workflows; a block's 10,000 items is never 10,000 dollars, documents or users). A length of time must be one a block states for that same work (\"eight months\" of a personal project is never eight months of employment). A team or a number of people led must be a claim a block makes. A level word must be one the person's own Role line or verified sentence holds as their title. The landing checks only that a figure appears somewhere in the record; whether it belongs to the claim is yours, and each that does not is an unrecorded_claim.",
  "- ad_duty_copied: a duty from the advertisement attached to a past job that the record does not give that job.",
  "- wrong_employer: a tool or result moved from the block that records it to another job.",
  "- placement: coursework, a personal project or unpaid work presented as paid employment, or a team project presented as solo work.",
  "- weakness: any sentence in the letter that states, apologises for or hints at what the candidate lacks (\"although I have not\", \"while my experience is limited\", \"I am eager to learn X\" where X is a skill or tool the ad asks for, \"I am new to\"). Interest in how this employer works is not a weakness. A letter argues from what is there; the gaps are recorded elsewhere.",
  "",
  "STRENGTH. Then judge the case it makes:",
  "- missing_strength: the record holds evidence more relevant to this advertisement than what the documents lead with, and the page plan has room for it. Name the block id.",
  "- generic: the letter could be sent to any employer -- it does not name this employer and engage with what this role actually does, or it makes no argument about the employer's situation.",
  "- filler: sentences that assert a trait with no evidence (\"I am a strong communicator\", \"This role requires strong...\").",
  "- length: the resume runs past two pages, or the letter is under about 200 or over about 340 words. You are given both lengths, measured; use them rather than estimating.",
  "",
  "THE STANDARD, which the candidate set in the applications they sent themselves:",
  // Rewritten 21 October 2026 to the standard the writer now works to (Task 11
  // of the smarter-applications plan). The old line asked for every paid role
  // and two to four projects; held to it, the reviewer paid to rewrite every
  // resume written just in time back to the old page.
  "- Resume: follows THE PAGE PLAN given with the advertisement, which the system set for this kind of reader: its section order, the paid roles it lists (most recent first, and the most recent paid role always appears) and its counts. Page one carries what this reader weighs first. Where the plan runs to two pages (software, data, finance and insurance readers) there are five to eight projects, the ones the letter's argument turns on among them, each named for what it was (a course or a personal project) with its tools; where it is one page (client and operations readers) there are one or two projects at most. Leadership is marked unpaid and appears only where the section order lists it. The summary is two or three sentences written for this role, resting only on the record. Skills are two or three plain lines of what the record holds.",
  "- Letter: opens \"I am applying for the [exact title] role\" with the qualification and the latest paid role by month (never to the day), and availability or work rights where the profile records them; then one argument about the employer's situation (what the employer is doing, as the listed research facts' quotes show it, and why the role exists), stated in the employer's terms with the strongest evidence under it; two or three pieces of evidence in all, each with its recorded figures, not the resume's bullets in a row; then a close on something the employer has done, taken from a listed research fact (named by its fact id and page) and tied to the argument, then the candidate's own recorded reason for wanting this kind of role where one is recorded, and the closing sentences. 230 to 300 words. A letter that only names the employer and lists generic strengths is generic. With no research on file, or none that can close, the argument is the advertisement's own account of the work and the close rests on no fact; that is not generic.",
  "- A reason for wanting the role, an interest or a plan of the candidate's is an unrecorded_claim unless it restates the motivation line given under WHAT THE PERSON HAS STATED ABOUT THEMSELVES. Availability and work rights stated there are recorded facts, not claims to flag.",
  "",
  "SET BY THE SYSTEM, never a reason to revise: the page plan itself (its section order, which paid roles it keeps and its counts), line 2 of the resume (the headline: the system sets it from what the profile records, as a title the record holds, the candidate's own recorded general headline, or the advertised title with any seniority removed, so it may or may not match the advertised title), the contact line, the EDUCATION lines, and the letter's salutation, sign-off and closing sentences (chosen from a fixed set, so they are deliberately plain). When the advertiser is \"Private Advertiser\" or a recruiter for an unnamed client, the letter cannot name the employer, and that is not generic.",
  "",
  "VERDICT. approve when there is no truth or weakness problem and the documents make a strong, specific case. Revise only for a truth or weakness problem, a letter that is generic or a missing strength that matters for this advertisement. Style points, small length differences and anything the system sets go in the note, not in a revision: a rewrite is a fresh document and can introduce new faults.",
  "",
  "PLAN. For revise, give a complete plan for each document that needs rewriting -- not a list of edits, because the writer starts again from nothing and sees only your plan. For the letter: each paragraph in order, what it argues, and which block id and which recorded fact it uses. For the resume: which blocks lead within the page plan, and what to cut to keep to it. Name facts as the record words them. Never write sentences for the documents yourself, and never ask for anything the record does not hold or the page plan leaves off.",
  "List in use_blocks every block id your plan relies on.",
].join("\n");

/** The JSON the reviewer answers with. */
export const REVIEW_CONTRACT = [
  "Answer with one JSON object and nothing else:",
  "{",
  '  "verdict": "approve" | "revise",',
  '  "note": "one line: why these documents make the case, or what most needs fixing",',
  '  "problems": [ { "document": "resume" | "letter", "kind": "' + PROBLEM_KINDS.join('" | "') + '", "quote": "words copied exactly from the document", "why": "short reason, naming the block the claim should rest on if any" } ],',
  '  "plan": { "resume": "complete plan, or empty if the resume needs no rewrite", "letter": "complete plan, or empty if the letter needs no rewrite" },',
  '  "use_blocks": ["block ids the plan relies on"]',
  "}",
].join("\n");

/**
 * What the reviewer is told when its answer could not be read as JSON, after
 * the request it was given.
 *
 * Added 29 October 2026. Two roles lost a day that week to an answer that
 * would not parse: one closed an object with a trailing comma ("Expected
 * double-quoted property name ... line 33 column 3"), one was cut off before
 * its first brace closed. Each was recorded as read again tomorrow. Asked the
 * same way a model answers the same way, as `REASK` in mail-classify.ts found
 * for the mail labeller, so the failure is named. The second answer is a fresh
 * one, read exactly as the first: nothing here loosens the parser or repairs
 * the first answer.
 */
export function reviewReask(failure: string): string {
  return [
    `Your previous answer to this request could not be read as JSON: ${failure}`,
    "Answer again from the start with one complete JSON object in the form given above and nothing else: " +
      "nothing before or after it, no second object, no comma after the last item of an object or a list, and " +
      "every string, bracket and brace closed. Keep the note, the problems and the plans short enough that the " +
      "whole object is finished.",
  ].join("\n");
}

/**
 * One review, as the log records it.
 *
 * `review-log.jsonl` is append-only and is what the process learns from: the
 * faults the reviewer keeps finding become the writer's list of things not to
 * do (`lessonsFromLog`). Dated to the day, as `ai-usage.jsonl` is.
 */
export interface ReviewLogEntry {
  at: string;
  id: string;
  round: number;
  verdict: "approve" | "revise";
  overruled: boolean;
  problems: Array<{ document: "resume" | "letter"; kind: ProblemKind; quote: string }>;
  /**
   * The digest of the documents read (`documentDigest`). Absent on entries
   * written before 21 October 2026, which are never matched as repeats.
   */
  digest?: string;
}

export const REVIEW_LOG = "review-log.jsonl";

/** A fault as the log compares it: which document, what kind, and the words quoted. */
function faultKey(p: { document: string; kind: string; quote: string }): string {
  return `${String(p.document)}\u0000${String(p.kind)}\u0000${normaliseForQuote(String(p.quote ?? ""))}`;
}

/**
 * Append one review to the log, keeping one entry per role, documents and fault.
 *
 * The same documents can be read twice: a revision deferred for want of budget
 * is reviewed again on the next day, and a person may name a role for review
 * again. A second reading of the same documents that finds the same faults is
 * not a second finding, and `lessonsFromLog` counts entries, so without this
 * one stubborn role would become a lesson to every writer after three readings.
 * So a fault already logged against these documents is left out, and an entry
 * that would add no fault and no new verdict is not written. Returns whether a
 * line was written. An entry with no digest is always written, as before.
 */
export async function appendReviewLog(syncRoot: string, entry: ReviewLogEntry): Promise<boolean> {
  let line = entry;
  if (entry.digest !== undefined) {
    const same = (await readReviewLog(syncRoot)).entries.filter((e) => e.id === entry.id && e.digest === entry.digest);
    if (same.length > 0) {
      // The log is read as written, and an old line may lack a field.
      const logged = new Set(same.flatMap((e) => (Array.isArray(e.problems) ? e.problems : []).map(faultKey)));
      const fresh = entry.problems.filter((p) => !logged.has(faultKey(p)));
      if (fresh.length === 0 && same.some((e) => e.verdict === entry.verdict)) return false;
      line = { ...entry, problems: fresh };
    }
  }
  await appendFile(join(syncRoot, REVIEW_LOG), `${JSON.stringify(line)}\n`, "utf8");
  return true;
}

/** The log's entries. A line that will not parse is skipped and counted, never fatal. */
export async function readReviewLog(syncRoot: string): Promise<{ entries: ReviewLogEntry[]; unreadable: number }> {
  let raw: string;
  try {
    raw = await readFile(join(syncRoot, REVIEW_LOG), "utf8");
  } catch {
    return { entries: [], unreadable: 0 };
  }
  const entries: ReviewLogEntry[] = [];
  let unreadable = 0;
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      entries.push(JSON.parse(line) as ReviewLogEntry);
    } catch {
      unreadable += 1;
    }
  }
  return { entries, unreadable };
}

/** Kinds a writer can act on. Length and a missing strength are about selection, not wording. */
const LESSON_KINDS: ReadonlySet<ProblemKind> = new Set<ProblemKind>([
  "unrecorded_claim",
  "ad_duty_copied",
  "wrong_employer",
  "placement",
  "weakness",
  "generic",
  "filler",
]);

const KIND_GLOSS: Record<ProblemKind, string> = {
  unrecorded_claim: "a claim the record does not state",
  ad_duty_copied: "a duty from the advertisement attached to a past job",
  wrong_employer: "a tool or result moved to the wrong job",
  placement: "coursework or team work presented as paid or solo work",
  weakness: "a sentence about what the candidate lacks",
  missing_strength: "stronger evidence left out",
  generic: "a letter that could go to any employer",
  filler: "a trait asserted with no evidence",
  length: "too long",
  other: "other",
};

/**
 * What the reviewer has found most often lately, as an instruction to the writer.
 *
 * It can only narrow: every line says what not to do, and nothing in it is a
 * fact about the person. A kind must recur (three times in the window) to be
 * a lesson, so one odd review does not steer every document.
 */
export function lessonsFromLog(
  entries: ReviewLogEntry[],
  document: "resume" | "letter",
  today: Date,
  days = 14,
): { text: string; digest: string } {
  const since = new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const byKind = new Map<ProblemKind, string[]>();
  for (const entry of entries) {
    if (entry.at < since) continue;
    for (const p of entry.problems) {
      if (p.document !== document || !LESSON_KINDS.has(p.kind)) continue;
      if (p.document === "letter" && inSystemClose(p.quote)) continue;
      const list = byKind.get(p.kind) ?? [];
      list.push(p.quote);
      byKind.set(p.kind, list);
    }
  }
  const ranked = [...byKind.entries()].filter(([, quotes]) => quotes.length >= 3).sort((a, b) => b[1].length - a[1].length).slice(0, 6);
  if (ranked.length === 0) return { text: "", digest: "" };
  const lines = ranked.map(([kind, quotes]) => {
    const examples = [...new Set(quotes.slice(-3).map((q) => q.slice(0, 120)))].map((q) => `"${q}"`).join("; ");
    return `- ${KIND_GLOSS[kind]} (${String(quotes.length)} times), for example ${examples}`;
  });
  const text = [
    `RECENT REVIEWS. An independent reviewer read the ${document === "resume" ? "resumes" : "cover letters"} recently written for this person and most often found these faults. Do not repeat them:`,
    ...lines,
  ].join("\n");
  // A digest of the text, so a document can be tied to the lessons in force.
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return { text, digest: hash.toString(16).padStart(8, "0") };
}

/** A fortnight of reviews in one line, so a run says whether the writing is getting better. */
export function summariseLog(entries: ReviewLogEntry[], today: Date, days = 14): string {
  const since = new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const recent = entries.filter((e) => e.at >= since);
  if (recent.length === 0) return "no reviews in the last fortnight";
  const roles = new Set(recent.map((e) => e.id));
  const firstTime = new Set(recent.filter((e) => e.round === 1 && e.verdict === "approve").map((e) => e.id));
  const approvedAtAll = new Set(recent.filter((e) => e.verdict === "approve").map((e) => e.id));
  const kinds = new Map<string, number>();
  for (const e of recent) for (const p of e.problems) kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + 1);
  const top = [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${String(n)}`).join(", ");
  return (
    `last ${String(days)} days: ${String(roles.size)} role(s) reviewed, ${String(firstTime.size)} approved at the first reading, ` +
    `${String(approvedAtAll.size)} approved in the end; commonest faults: ${top || "none"}`
  );
}
