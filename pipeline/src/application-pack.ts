// The application pack: the files Danny's own application folders hold, put
// together from documents that have already landed.
//
// His folders (<your-vault>/Applications/<Company>/) hold
// `JD.txt`, `Research notes.md`, `Sam-Example-<Role>-<Company>.txt` and `.pdf`,
// `Sam-Example-Cover-Letter-<Role>-<Company>.json` and `.pdf`, and
// `Application answers.md`. `assemblePack` writes the same files, under
// `sync/<slug>/applications/<id>/`, for a role he asked Seeker to make an
// application for. He checks them and sends the application himself.
//
// ## It assembles; it writes no prose
//
// Every document in a pack came through a `land/` door before it got here: the
// notes through `land/research-notes.ts`, the resume through
// `land/evaluations.ts`, the letter through `land/cover-letters.ts`. This file
// copies them, lays one letter out in his shape, and renders two Markdown files
// whose every line is a heading, a field of something that landed, or a value
// copied from his record. Nothing here composes a sentence about him or about
// an employer, and nothing may be added that does: a pack is what he opens and
// uploads, and a sentence no door read is the thing every other rule in this
// repository exists to keep out of it.
//
// ## What counts as a complete pack
//
// `pack.json` is written last, atomically, and it is what holds the role for
// him (the autopilot will not send a role that has one, until he says he sent
// it). So it is written only when every file it lists is on disk, and it lists
// what is there:
//
//   - the resume text, its PDF, the letter and the advertisement are required.
//     A missing one throws before anything is written;
//   - the letter PDF is optional. It is rendered by pdflatex, which the Pi does
//     not have (controller ruling, 18 October 2026): the workstation renders it
//     when it pulls the pack. A pack without one lists six files and says so by
//     omission, and never fails for a missing TeX install;
//   - a letter PDF older than the letter it was rendered from is left out. A
//     stale file in a pack he uploads from is worse than none;
//   - the resume PDF is required and must not be older than its text, for the
//     reason the autopilot refuses such a PDF: it carries whatever the text said
//     before it was rewritten;
//   - research notes are listed when they are on file, and then the documents
//     must have been written from them. Without notes the pack has no
//     `Research notes.md` and `research_digest` is null, which is true of
//     documents written before research, and is refused when the documents say
//     they were written from notes that are no longer there.
//
// A remade pack overwrites its files in place, each atomically, and replaces
// `pack.json` last. It never removes `pack.json` first: for those seconds the
// role would be held by nothing, and the autopilot reads it per role.
//
// Nothing here writes a dashboard-owned file. The letter edits, the answers he
// typed and the status record are read, never written; a pack is a pipeline
// artefact and may be made again.
//
// ## A pack being made holds its role too
//
// `pack.json` lands in the last second of a run that takes minutes. Until then
// the autopilot could send the very role he is making an application for, so
// make-application marks the role from the moment it starts:
// `applications/<id>/pending.json`, removed when the run ends either way. The
// autopilot's held list reads the marks (`packsInProgress`). A mark counts only
// while the run that wrote it still holds the profile's model-run lock, so a
// run that was killed (a server restart) leaves a mark that holds nothing,
// rather than holding an employer for a fortnight with no pack behind it.

import type { Dirent } from "node:fs";
import { readFile, readdir, rmdir, stat, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { deriveAnswerBank } from "./apply/answers.js";
import type { HeldApplication } from "./apply/ledger.js";
import { isWhyThisRoleQuestion, stripProvenance } from "./apply/match.js";
import { modelRunHolder } from "./apply/model-run-lock.js";
import { mergeOperatorAnswers, readOperatorAnswers } from "./apply/plan.js";
import type { ApplyAnswer, ApplyAnswerBank, ApplyAnswerKey, ApplyPlan, PlannedField } from "./apply/types.js";
import { localDay } from "./ai/usage.js";
import { writeFileAtomic } from "./atomic-write.js";
import { coerceEdits, mergeLetter, readRecord, type CoverLetterEdits, type CoverLetterRecord } from "./cover-letter.js";
import type { LetterContent } from "./latex.js";
import { loadResearchNotes, syncRootOf } from "./land/research-notes.js";
import { motivationLines } from "./letter-facts.js";
import { classifyRole } from "./role-families.js";
import { freshDocuments } from "./research/fresh.js";
import { renderResearchNotes } from "./research/notes-markdown.js";
import { isSafeNotesId } from "./research/role-notes.js";
import type { RoleResearchNotes } from "./research/types.js";
import type { Profile } from "./profile.js";
import { loadProfileIndex } from "./scoring/profile-index.js";
import type { JobOpportunity, RawAd } from "./types.js";

/** `sync/<slug>/applications/`, one directory per role. */
export const APPLICATIONS_DIR = "applications";

/** The record that a pack exists, written last. */
export const PACK_FILE = "pack.json";

/** The mark a run making a pack puts on its role while it works. See the header. */
export const PENDING_FILE = "pending.json";

/**
 * How old a reading of the form may be and still be used for the answers file.
 * The same fortnight `make-application` allows a SEEK plan on disk: an older
 * one was built against a record and a form that may both have moved.
 */
export const PLAN_USABLE_DAYS = 14;

export type PackFileKind = "jd" | "notes" | "resume-txt" | "resume-pdf" | "letter-json" | "letter-pdf" | "answers";

/** Every kind a pack lists. Exported for the server's mirror, which the drift test holds to it. */
export const PACK_FILE_KINDS: readonly PackFileKind[] = ["jd", "notes", "resume-txt", "resume-pdf", "letter-json", "letter-pdf", "answers"];

export interface PackFile {
  /** The file's name inside the pack directory: no separator, no `..`. */
  name: string;
  kind: PackFileKind;
  bytes: number;
}

export interface PackManifest {
  /** The advertisement's id; the pack is `applications/<id>/`. */
  id: string;
  /** The employer as the role's evaluation names it. The autopilot's employer rule keys on this. */
  company: string;
  role: string;
  /** ISO timestamp. A pack counts against its employer for 14 days from here. */
  made_at: string;
  /** The instruments that wrote the documents in it, as they recorded themselves. */
  made_by: string;
  /** The digest of the research notes it was made from, or null when it was made without any. */
  research_digest: string | null;
  /** Where the application is made: an http(s) link or a `mailto:`, or empty when there is none. */
  apply_url: string;
  files: PackFile[];
}

// --- his file names ------------------------------------------------------------------

/** Legal forms on the end of a company name; his folders name the company without them. */
const LEGAL_FORM = /^(?:pty|ltd|limited|proprietary|inc|incorporated|llc|plc)$/i;

/** Longest stem before the extension. A file name past ~200 bytes fails on a filesystem, and ATS uploads truncate far sooner. */
const MAX_STEM = 150;

/**
 * The words of a name, as his file names have them: accents dropped, "&" as
 * "and", every bracket and mark of punctuation a break between words. His
 * "Software-and-Applications-Programmer", "E-Commerce" and "Backend" (from
 * "(Backend)") all come out of this, and nothing else does.
 */
function wordsOf(text: string, max: number, dropLegalForm = false): string[] {
  const cleaned = text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();
  const words = cleaned === "" ? [] : cleaned.split(" ");
  // A legal form is dropped only after a name that is not made of one.
  if (dropLegalForm) while (words.length > 1 && LEGAL_FORM.test(words[words.length - 1] ?? "")) words.pop();
  return words.slice(0, max);
}

function stemOf(parts: string[]): string {
  const stem = parts.filter((p) => p !== "").join("-");
  if (stem.length <= MAX_STEM) return stem;
  const cut = stem.slice(0, MAX_STEM);
  const at = cut.lastIndexOf("-");
  return at > 0 ? cut.slice(0, at) : cut;
}

/**
 * What the resume and the letter are called in a pack, without an extension:
 * `Sam-Example-Graduate-Software-Engineer-RecordPoint` and
 * `Sam-Example-Cover-Letter-Graduate-Software-Engineer-RecordPoint`.
 *
 * Not `resumeFileName`. That one names the PDF Seeker uploads itself, and
 * drops bracketed words, filler words and a company's "Group" and "Solutions",
 * which his folders keep. Both results are made only of letters, digits and
 * hyphens, so neither can name a path.
 */
export function packFileNames(person: string, role: string, company: string): { resume: string; letter: string } {
  const who = wordsOf(person, 4).join("-");
  const title = wordsOf(role, 10).join("-");
  const employer = wordsOf(company, 6, true).join("-");
  return {
    resume: stemOf([who, title, employer]) || "Resume",
    letter: stemOf([who, "Cover-Letter", title, employer]),
  };
}

// --- JD.txt --------------------------------------------------------------------------

/** A link a person may be sent to: http(s) or one `mailto:`. A pasted ad's `pasted:<hash>` is not one. */
function usableLink(value: string | undefined): string {
  const link = (value ?? "").trim();
  return /^(?:https?:\/\/\S+|mailto:\S+)$/i.test(link) ? link : "";
}

/**
 * The advertisement as his `JD.txt` files have it: the title, the employer with
 * what the ad says of where and what it pays, the link, then the body exactly as
 * it was scraped.
 */
function jdText(ad: RawAd, title: string, company: string): string {
  const where = [company, ad.location ?? "", ad.salary_range ?? ""].map((p) => p.trim()).filter((p) => p !== "");
  const link = usableLink(ad.url);
  const apply = usableLink(ad.apply_url);
  const head = [title, where.join(" - "), link, apply !== "" && apply !== link ? `Apply: ${apply}` : ""].filter((l) => l !== "");
  return `${head.join("\n")}\n\n${ad.body}${ad.body.endsWith("\n") ? "" : "\n"}`;
}

// --- Application answers.md ----------------------------------------------------------

export interface ApplicationAnswersInput {
  company: string;
  role: string;
  /** The day it was made, written out: "18 October 2026". */
  madeOn: string;
  applyUrl: string;
  /** The form as it was read, or null when none was read or the reading is too old to use. */
  plan: ApplyPlan | null;
  bank: ApplyAnswerBank;
  /** The `Motivation, for <family> roles:` line he recorded for this role's family, or null. */
  motivationLine: string | null;
}

/** The answers the sheet leads with: the fields forms ask first, in the order they ask them. */
const STANDARD_KEYS: readonly ApplyAnswerKey[] = [
  "full_name",
  "email",
  "phone",
  "location",
  "linkedin_url",
  "github_url",
  "portfolio_url",
  "work_rights",
  "availability",
];

const SOURCE_WORDS: Record<ApplyPlan["source"], string> = {
  "ats-api": "the application system's published form",
  "ats-page": "the employer's application page",
  "seek-dom": "SEEK's application form",
  none: "no published form",
};

/** One line: a label's own line breaks are not structure here. */
function inline(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join("; ");
}

/** A recorded value as it would be typed: provenance notes ("Supplied by Sam Example ...") are not part of an answer. */
function typedValue(answer: ApplyAnswer): string {
  const raw = answer.value ?? "";
  const stripped = stripProvenance(raw);
  return inline(stripped === "" ? raw : stripped);
}

function heading(out: string[], title: string): void {
  out.push(`## ${title}`);
}

/** The ending the answers file has whatever its body: one newline. */
function finish(out: string[]): string {
  return `${out.join("\n").trimEnd()}\n`;
}

function opening(input: ApplicationAnswersInput): string[] {
  const out = [`# ${inline(input.company)} - ${inline(input.role)} - application answers (${input.madeOn})`, ""];
  if (input.applyUrl.trim() !== "") out.push(`Apply here: ${input.applyUrl.trim()}`, "");
  return out;
}

function sheetEntry(answer: ApplyAnswer): string[] {
  const lines = [`- **${inline(answer.label)}:** ${typedValue(answer)}`];
  if (answer.caution !== undefined && answer.caution.trim() !== "") lines.push(`  - Caution, from your record: ${inline(answer.caution)}`);
  return lines;
}

/**
 * The answers file for a role whose form was not read: his recorded answers, the
 * standard fields first, each with the caution his record attaches to it, and a
 * list of what the record has not established. Every value is the bank's own.
 */
function answerSheet(input: ApplicationAnswersInput): string {
  const out = opening(input);
  out.push("No current reading of this role's form was available, so this is your recorded answer sheet and not the form's own questions.", "");

  const answered = input.bank.answers.filter((a) => a.state === "answered" && (a.value ?? "").trim() !== "");
  const standard = STANDARD_KEYS.map((key) => answered.find((a) => a.key === key)).filter((a): a is ApplyAnswer => a !== undefined);
  if (standard.length > 0) {
    heading(out, "Standard fields");
    for (const answer of standard) out.push(...sheetEntry(answer));
    out.push("");
  }

  const others = answered.filter((a) => !STANDARD_KEYS.includes(a.key));
  if (others.length > 0) {
    heading(out, "Other recorded answers");
    for (const answer of others) out.push(...sheetEntry(answer));
    out.push("");
  }

  const missing = input.bank.answers.filter((a) => a.state !== "answered" || (a.value ?? "").trim() === "");
  if (missing.length > 0) {
    heading(out, "Not answered in your record");
    for (const answer of missing) {
      const why = answer.reason === undefined || answer.reason.trim() === "" ? "" : `: ${inline(answer.reason)}`;
      out.push(`- **${inline(answer.label)}:** ${answer.state === "withheld" ? "held back on purpose" : "not established"}${why}`);
    }
    out.push("");
  }
  return finish(out);
}

/** Why a question the form asked has no value, in words that say where to go next. */
function whyNot(field: PlannedField, bank: ApplyAnswerBank): string {
  const answer = field.answer_key === null ? undefined : bank.answers.find((a) => a.key === field.answer_key);
  const note = (text: string | undefined): string => (text === undefined || text.trim() === "" ? "" : ` (${inline(text)})`);
  switch (field.blocked_by) {
    case "no_matching_answer":
      return "no recorded answer matches this question";
    case "answer_unanswered":
      return `your record has not established this${note(answer?.reason)}`;
    case "answer_withheld":
      return `your record holds this back on purpose${note(answer?.hint ?? answer?.reason)}`;
    case "no_matching_option":
      return `none of the form's choices carries your recorded answer${field.options === undefined || field.options.length === 0 ? "" : `; the choices are ${field.options.map(inline).join("; ")}`}`;
    default:
      return "no answer was recorded for it";
  }
}

/** What stands beside a copied value when something other than the record chose it. */
function annotation(field: PlannedField): string {
  if (field.written_by !== undefined) return ` (written by ${field.written_by} from your recorded line; read it before you use it)`;
  if (field.salary_source === "advertised") return " (the advertised pay)";
  if (field.salary_source === "recorded") return " (your recorded expectation)";
  return "";
}

/**
 * The answers file for a role whose form was read: each question as the form put
 * it, with its value copied, or what is left to him and why.
 *
 * A question that is his to answer is never drafted. A "why do you want this
 * role" question shows the line he recorded for the role's family, labelled as
 * his own words, so the words in front of him are the ones he wrote; any other
 * question that is his (a declaration, a consent, an essay) says only that it is.
 */
function formAnswers(input: ApplicationAnswersInput, plan: ApplyPlan): string {
  const out = opening(input);
  const readAt = new Date(plan.generated_at);
  out.push(`The form was read from ${SOURCE_WORDS[plan.source]}${Number.isNaN(readAt.getTime()) ? "" : ` on ${longDay(readAt)}`}.`, "");

  const required = (f: PlannedField): string => (f.required ? " (required)" : "");
  const question = (f: PlannedField): string => `**${inline(f.question)}**`;
  const attach = plan.fields.filter((f) => f.input_type === "attachment");
  const rest = plan.fields.filter((f) => f.input_type !== "attachment");
  const copied = rest.filter((f) => f.value !== undefined && f.value.trim() !== "");
  const his = rest.filter((f) => !copied.includes(f) && f.blocked_by === "operator_only");
  const open = rest.filter((f) => !copied.includes(f) && f.blocked_by !== "operator_only");

  if (copied.length > 0) {
    heading(out, "Answered from your record");
    for (const f of copied) out.push(`- ${question(f)}${required(f)}: ${inline(f.value ?? "")}${annotation(f)}`);
    out.push("");
  }
  if (his.length > 0) {
    heading(out, "Yours to answer");
    for (const f of his) {
      out.push(`- ${question(f)}${required(f)}: yours to answer.`);
      if (input.motivationLine !== null && isWhyThisRoleQuestion(f.question, input.company)) {
        out.push(`  - Your own words, from your record: ${inline(input.motivationLine)}`);
      }
    }
    out.push("");
  }
  if (open.length > 0) {
    heading(out, "Not answered, and why");
    for (const f of open) out.push(`- ${question(f)}${required(f)}: ${whyNot(f, input.bank)}.`);
    out.push("");
  }
  if (attach.length > 0) {
    heading(out, "Files to attach");
    for (const f of attach) out.push(`- ${question(f)}${required(f)}`);
    out.push("");
  }
  return finish(out);
}

/**
 * `Application answers.md`: copies and headings only.
 *
 * With a readable form (one that names its questions), each question with its
 * value, "yours to answer" for what is held back for him, and the reason for
 * everything else unanswered. Without one, the answer sheet and the link.
 */
export function applicationAnswersMarkdown(input: ApplicationAnswersInput): string {
  const plan = input.plan;
  // A plan with no questions is not a form that asks nothing: a closed ad, or a
  // read that found nothing, yields exactly that, and presenting it as "no
  // questions" would be the vacuous pass docs/checks.md names.
  if (plan === null || plan.source === "none" || plan.fields.length === 0) return answerSheet(input);
  return formAnswers(input, plan);
}

// --- reading what landed -------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === "ENOENT";
}

/** A file that must be there and be JSON: its absence is named, never defaulted. */
async function readRequiredJson(path: string, what: string, id: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err: unknown) {
    if (isMissing(err)) throw new Error(`pack: ${id} has no ${what} on disk`);
    throw new Error(`pack: the ${what} for ${id} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`pack: the ${what} for ${id} is not readable JSON`);
  }
}

/** His dashboard edits to letters. Absent is none; one that will not read stops the pack rather than dropping his edits. */
async function readEditsStrictly(file: string): Promise<CoverLetterEdits> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err: unknown) {
    if (isMissing(err)) return {};
    throw new Error(`pack: the letter edits file could not be read (${err instanceof Error ? err.message : String(err)}), so the letter would not carry your edits`);
  }
  try {
    return coerceEdits(JSON.parse(text));
  } catch {
    throw new Error("pack: the letter edits file is not readable JSON, so the letter would not carry your edits");
  }
}

async function modifiedAt(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs;
  } catch (err: unknown) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * The reading of the form on disk, when it is recent enough to answer from.
 * A plan is a pipeline artefact and regenerable, so one that will not read is
 * simply not used.
 */
async function currentPlan(profile: Profile, id: string, now: Date): Promise<ApplyPlan | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(profile.applyPlansDir, `${id}.json`), "utf8")) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.fields)) return null;
  const source = raw.source;
  if (source !== "ats-api" && source !== "ats-page" && source !== "seek-dom" && source !== "none") return null;
  const readAt = typeof raw.generated_at === "string" ? Date.parse(raw.generated_at) : Number.NaN;
  if (Number.isNaN(readAt) || now.getTime() - readAt > PLAN_USABLE_DAYS * 86_400_000) return null;
  const fields: PlannedField[] = [];
  for (const entry of raw.fields) {
    if (!isRecord(entry) || typeof entry.question !== "string") return null;
    fields.push({
      ...(entry as unknown as PlannedField),
      input_type: typeof entry.input_type === "string" ? entry.input_type : "unknown",
      required: entry.required === true,
      answer_key: (entry.answer_key ?? null) as ApplyAnswerKey | null,
    });
  }
  return {
    job_id: typeof raw.job_id === "string" ? raw.job_id : id,
    slug: typeof raw.slug === "string" ? raw.slug : profile.slug,
    form_url: typeof raw.form_url === "string" ? raw.form_url : "",
    source,
    fields,
    unresolved: [],
    generated_at: raw.generated_at as string,
  };
}

/** The instruments the documents recorded, once each. "not recorded" is what it says when none did. */
function instrumentsOf(parts: Array<string | undefined>): string {
  const seen = [...new Set(parts.map((p) => (p ?? "").trim()).filter((p) => p !== ""))];
  return seen.length === 0 ? "not recorded" : seen.join(", ");
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The local day of `now` as "18 October 2026", the way his files date themselves. */
function longDay(now: Date): string {
  const [year, month, day] = localDay(now).split("-");
  return `${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ""} ${year ?? ""}`;
}

// --- assembling ----------------------------------------------------------------------

/** One file ready to write, and what it is. */
interface Planned {
  name: string;
  kind: PackFileKind;
  data: string | Buffer;
}

/**
 * Assemble the pack for a role from what has landed, and record it.
 *
 * Throws, naming what is missing, before anything is written when a required
 * file is absent, a resume PDF is older than its text, or the documents were not
 * written from the research notes on file. Writes `pack.json` last, and only
 * when every file it lists exists.
 */
export async function assemblePack(profile: Profile, id: string, now: Date = new Date()): Promise<PackManifest> {
  // The id is joined into paths below.
  if (!isSafeNotesId(id)) throw new Error(`pack: "${String(id)}" is not a job id`);
  const syncRoot = syncRootOf(profile);

  const job = (await readRequiredJson(join(profile.jobsDir, `${id}.json`), "evaluation", id)) as JobOpportunity;
  const ad = (await readRequiredJson(join(profile.rawDir, `${id}.json`), "advertisement", id)) as RawAd;
  if (!isRecord(job) || !isRecord(ad) || typeof ad.body !== "string" || ad.body.trim() === "") {
    throw new Error(`pack: the evaluation or advertisement for ${id} is not usable (no advertisement text)`);
  }
  const company = (job.company || ad.company || "").trim();
  const role = (job.job_title || ad.job_title || "").trim();

  // The resume: its text and the PDF recorded against it. Both are required.
  const textPath = join(profile.resumesDir, `${id}.txt`);
  let resumeText: Buffer;
  try {
    resumeText = await readFile(textPath);
  } catch (err: unknown) {
    if (isMissing(err)) throw new Error(`pack: ${id} has no resume text on disk`);
    throw err;
  }
  if (resumeText.toString("utf8").trim() === "") throw new Error(`pack: the resume text for ${id} is empty`);
  const pdfName = typeof job.resume_path === "string" ? job.resume_path : "";
  // `resume_path` is a file name in resumes/, never a path.
  if (pdfName === "" || basename(pdfName) !== pdfName || pdfName.includes("..")) {
    throw new Error(`pack: ${id} has no rendered resume PDF recorded (run the render step)`);
  }
  const pdfPath = join(profile.resumesDir, pdfName);
  const pdfAt = await modifiedAt(pdfPath);
  if (pdfAt === null) throw new Error(`pack: the resume PDF ${pdfName} for ${id} is not on disk (run the render step)`);
  const textAt = await modifiedAt(textPath);
  if (textAt !== null && pdfAt < textAt) {
    throw new Error(`pack: the resume PDF ${pdfName} is older than its text, so it would carry what the text said before it was rewritten (run the render step)`);
  }
  const resumePdf = await readFile(pdfPath);

  // The letter: his edits win over the generated text, as they do at render.
  const record = await readRecord(profile.coverLettersDir, id);
  if (record === null) throw new Error(`pack: ${id} has no readable letter on disk`);
  const edits = await readEditsStrictly(profile.coverLetterEditsFile);
  const merged = mergeLetter(record, edits[id]);

  // The letter PDF is optional, and left out when it is older than what it was
  // rendered from: the letter itself, or an edit made to it since.
  let letterPdf: Buffer | null = null;
  const letterPdfPath = join(profile.coverLettersDir, `${id}.pdf`);
  const letterPdfAt = await modifiedAt(letterPdfPath);
  if (letterPdfAt !== null) {
    const letterAt = (await modifiedAt(join(profile.coverLettersDir, `${id}.json`))) ?? 0;
    const editedAt = Date.parse(edits[id]?.updated_at ?? "");
    if (letterPdfAt >= letterAt && (Number.isNaN(editedAt) || letterPdfAt >= editedAt)) letterPdf = await readFile(letterPdfPath);
  }

  // The research: the notes, and the documents must have been written from them.
  const notes = await loadResearchNotes(syncRoot, id);
  if (notes !== null) {
    const fresh = await freshDocuments(syncRoot, id, true);
    if (!fresh.fresh) throw new Error(`pack: the documents for ${id} were not written from the research notes on file (${fresh.why})`);
  } else if (job.research_digest !== undefined || record.research_digest !== undefined) {
    throw new Error(`pack: the documents for ${id} say they were written from research notes, and there are none on file`);
  }

  // His record: the name for the file names, the roles for the notes, the line for the answers.
  const index = await loadProfileIndex(profile.sotPath);
  const sot = await readFile(profile.sotPath, "utf8");
  const person = index.name.trim() !== "" ? index.name : record.sender.name;
  const names = packFileNames(person, role, company);
  const blockRoles = new Map(index.blocks.map((b) => [b.id, b.role] as const));

  const plan = await currentPlan(profile, id, now);
  const applyUrl = usableLink(ad.apply_url) || usableLink(plan?.form_url) || usableLink(ad.url);
  const bank = mergeOperatorAnswers(await deriveAnswerBank(profile.slug, profile.sotPath), await readOperatorAnswers(profile.applyAnswersFile));
  const family = classifyRole(ad.job_title, ad.company, ad.body).family?.id;
  const motivationLine = family === undefined ? null : (motivationLines(sot).get(family) ?? null);

  const planned: Planned[] = [{ name: "JD.txt", kind: "jd", data: jdText(ad, ad.job_title || role, ad.company || company) }];
  if (notes !== null) {
    // The section of other roles at the employer is left out: it would mean
    // reading every evaluation and the status and send records for a line of
    // context, and the renderer leaves out an empty section.
    planned.push({ name: "Research notes.md", kind: "notes", data: renderResearchNotes(notes, { otherRoles: [], blockRoles, applyAt: applyUrl }) });
  }
  planned.push(
    { name: `${names.resume}.txt`, kind: "resume-txt", data: resumeText },
    { name: `${names.resume}.pdf`, kind: "resume-pdf", data: resumePdf },
    { name: `${names.letter}.json`, kind: "letter-json", data: `${JSON.stringify(hisLetter(merged.content, record, merged.template), null, 2)}\n` },
  );
  if (letterPdf !== null) planned.push({ name: `${names.letter}.pdf`, kind: "letter-pdf", data: letterPdf });
  planned.push({
    name: "Application answers.md",
    kind: "answers",
    data: applicationAnswersMarkdown({ company, role, madeOn: longDay(now), applyUrl, plan, bank, motivationLine }),
  });

  // Two files may not share a name, and none may be the record itself.
  const lower = planned.map((p) => p.name.toLowerCase());
  if (new Set(lower).size !== lower.length || lower.includes(PACK_FILE) || lower.includes(PENDING_FILE)) {
    throw new Error(`pack: the file names for ${id} collide (${planned.map((p) => p.name).join(", ")})`);
  }

  // Writing. Each file is atomic; the record that holds the role goes last.
  const dir = join(syncRoot, APPLICATIONS_DIR, id);
  const files: PackFile[] = [];
  for (const p of planned) {
    await writeFileAtomic(join(dir, p.name), p.data);
    files.push({ name: p.name, kind: p.kind, bytes: (await stat(join(dir, p.name))).size });
  }

  const manifest: PackManifest = {
    id,
    company,
    role,
    made_at: now.toISOString(),
    made_by: instrumentsOf([notes?.written_by, job.resume_written_by ?? job.scored_by, record.written_by]),
    research_digest: notes === null ? null : notes.digest,
    apply_url: applyUrl,
    files,
  };
  await writeFileAtomic(join(dir, PACK_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  await sweepStrays(dir, manifest);
  return manifest;
}

/** The letter as his own `.json` files have it (`render-external` reads this shape). */
export interface PackLetter extends LetterContent {
  source_of_truth_blocks: string[];
  template: string;
}

/** These keys, in this order, and nothing the pipeline keeps for itself (digests, facts, who wrote it). */
function hisLetter(content: LetterContent, record: CoverLetterRecord, template: string): PackLetter {
  return {
    sender: content.sender,
    recipient: content.recipient,
    company: content.company,
    job_title: content.job_title,
    date: content.date,
    greeting: content.greeting,
    paragraphs: content.paragraphs,
    sign_off: content.sign_off,
    source_of_truth_blocks: record.source_of_truth_blocks,
    template,
  };
}

/**
 * Remove files from an earlier pack that the new record does not list: a resume
 * named for a title that has since changed, a letter PDF now left out as stale.
 * Only after the new record is written, so the role is never held by nothing,
 * and only regular files directly in this pack's own directory.
 */
async function sweepStrays(dir: string, manifest: PackManifest): Promise<void> {
  const listed = new Set([PACK_FILE, ...manifest.files.map((f) => f.name)]);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && !listed.has(entry.name)) await unlink(join(dir, entry.name)).catch(() => undefined);
  }
}

// --- reading a pack ------------------------------------------------------------------

function isSafePackName(name: unknown): name is string {
  return typeof name === "string" && name !== "" && name !== PACK_FILE && name !== PENDING_FILE && !/[\\/]/.test(name) && !name.includes("..");
}

/** A manifest from JSON, or null when it is not one. Exported for the readers that mirror this one. */
export function coercePack(raw: unknown): PackManifest | null {
  if (!isRecord(raw)) return null;
  const { id, company, role, made_at, made_by, research_digest, apply_url, files } = raw;
  if (typeof id !== "string" || id === "" || typeof company !== "string" || typeof role !== "string") return null;
  if (typeof made_at !== "string" || Number.isNaN(Date.parse(made_at)) || typeof made_by !== "string") return null;
  if (research_digest !== null && typeof research_digest !== "string") return null;
  if (typeof apply_url !== "string" || !Array.isArray(files)) return null;
  const listed: PackFile[] = [];
  for (const entry of files) {
    if (!isRecord(entry) || !isSafePackName(entry.name)) return null;
    const { kind, bytes } = entry;
    if (typeof kind !== "string" || !(PACK_FILE_KINDS as readonly string[]).includes(kind)) return null;
    if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
    listed.push({ name: entry.name, kind: kind as PackFileKind, bytes });
  }
  return { id, company, role, made_at, made_by, research_digest: research_digest ?? null, apply_url, files: listed };
}

/**
 * The pack on file for a role, or null when there is none.
 *
 * Absent, or an id that is not a job id, is null. A record that exists and will
 * not read as one is thrown, never null: the autopilot holds a role while it has
 * a pack, and a pack it cannot read must stop it rather than read as "nothing
 * held". Only a missing file is an empty answer.
 */
export async function readPack(syncRoot: string, id: string): Promise<PackManifest | null> {
  if (!isSafeNotesId(id)) return null;
  const path = join(syncRoot, APPLICATIONS_DIR, id, PACK_FILE);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err: unknown) {
    if (isMissing(err)) return null;
    throw new Error(`the pack record for ${id} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  let manifest: PackManifest | null = null;
  try {
    manifest = coercePack(JSON.parse(text) as unknown);
  } catch {
    manifest = null;
  }
  if (manifest === null || manifest.id !== id) throw new Error(`the pack record for ${id} could not be read: it is not a pack record for that role`);
  return manifest;
}

// --- a pack being made ---------------------------------------------------------------

/** A run making a pack, as its mark records it. */
export interface PendingPack extends HeldApplication {
  /**
   * When the run's model-run lock was taken, as the lock itself records it
   * (`modelRunHolder().since`): the run this mark belongs to.
   */
  run_since: string;
}

/**
 * A mark from JSON, or null when it is not one. `role` is optional: a mark
 * written before 22 October 2026 names none and holds its own id only. One
 * that is there and not text is not a mark (final review C7/D4).
 */
function coercePending(raw: unknown): PendingPack | null {
  if (!isRecord(raw)) return null;
  const { id, company, made_at, run_since, role } = raw;
  if (!isSafeNotesId(id) || typeof company !== "string" || typeof made_at !== "string" || typeof run_since !== "string") return null;
  if (Number.isNaN(Date.parse(made_at)) || run_since === "") return null;
  if (role !== undefined && typeof role !== "string") return null;
  return { id, company, made_at, run_since, ...(role === undefined ? {} : { role }) };
}

/** Mark a role as having a pack made for it, from the start of the run. */
export async function markPending(syncRoot: string, pending: PendingPack): Promise<void> {
  // The id is joined into a path.
  if (!isSafeNotesId(pending.id)) throw new Error(`pack: "${String(pending.id)}" is not a job id`);
  await writeFileAtomic(join(syncRoot, APPLICATIONS_DIR, pending.id, PENDING_FILE), `${JSON.stringify(pending, null, 2)}\n`);
}

/**
 * Remove a role's mark. Absent is already cleared. The role's directory goes
 * too when the mark was all it held (a run that failed before any pack), and
 * never otherwise: `rmdir` removes only an empty directory.
 */
export async function clearPending(syncRoot: string, id: string): Promise<void> {
  if (!isSafeNotesId(id)) return;
  const dir = join(syncRoot, APPLICATIONS_DIR, id);
  try {
    await unlink(join(dir, PENDING_FILE));
  } catch (err: unknown) {
    if (!isMissing(err)) throw err;
  }
  await rmdir(dir).catch(() => undefined);
}

/**
 * The roles a run is making a pack for right now, as the autopilot's held list
 * takes them: each counts against its employer, and so holds the role itself.
 *
 * A mark counts only while the run that wrote it holds the profile's model-run
 * lock (the same `since`); one left by a run that died holds nothing. No
 * `applications/` directory is none.
 *
 * A mark that exists and will not read is returned as `unreadable-pending`
 * for its directory's role, undated and naming no employer, whatever the lock
 * says: it cannot be shown to be dead, so it holds, and it never reads as
 * nothing held. It does not stop anything (21 October 2026, reversing the
 * first rule that it threw): one bad file costs one role, not every send.
 * apply/held.ts fills in the employer from the role's evaluation.
 */
export async function packsInProgress(syncRoot: string): Promise<HeldApplication[]> {
  const dir = join(syncRoot, APPLICATIONS_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if (isMissing(err)) return [];
    throw new Error(`the applications being made could not be listed (${err instanceof Error ? err.message : String(err)})`);
  }
  const marks: PendingPack[] = [];
  const unreadable: HeldApplication[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeNotesId(entry.name)) continue;
    let text: string;
    try {
      text = await readFile(join(dir, entry.name, PENDING_FILE), "utf8");
    } catch (err: unknown) {
      if (isMissing(err)) continue;
      unreadable.push({ id: entry.name, company: "", made_at: "", state: "unreadable-pending" });
      continue;
    }
    let mark: PendingPack | null;
    try {
      mark = coercePending(JSON.parse(text) as unknown);
    } catch {
      mark = null;
    }
    if (mark === null || mark.id !== entry.name) {
      unreadable.push({ id: entry.name, company: "", made_at: "", state: "unreadable-pending" });
      continue;
    }
    marks.push(mark);
  }
  if (marks.length === 0) return unreadable;
  const holder = await modelRunHolder(syncRoot);
  const live = marks
    .filter((m) => holder !== null && holder.since === m.run_since)
    .map(({ id, company, made_at, role }) => ({ id, company, made_at, ...(role === undefined ? {} : { role }) }));
  return [...live, ...unreadable];
}
