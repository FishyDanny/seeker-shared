// The door every "why do you want this role" answer comes through.
//
// Danny decided on 18 October 2026 that the autopilot may answer this one
// question for him, "only for quick apply stuff": on a SEEK Quick Apply form,
// from the line he recorded for that kind of role (`- Motivation, for <family>
// roles:` in USER.md's Operator Profile) and from what the employer has
// published about itself. That reverses step 7's rule that a motivation essay
// is never answered, for this question and this board only. Every other
// held-back question stays held back, and with no line recorded for the
// role's family this one stays with him too: a motivation nobody wrote down is
// guardrail 1 pointed at what he wants rather than at what he did.
//
// An answer is prose about a real person sent under his name, so it is held
// to a letter's rules, and to a much stricter one (the rulings of 21 October
// 2026, strict on purpose): the reason it gives is his recorded line,
// verbatim, with nothing removed, reordered or added, followed at most by one
// complete sentence of one cited fact's quote, also verbatim, that names the
// employer and says nothing about him. Nothing here repairs an answer: a
// refused one is asked for again whole, or the question waits for him. It is
// the one place in step 7 where a model writes into a form, and what it may
// write is fixed: his own sentence as he recorded it, and the employer's own
// words about itself.
//
// `formAnswerFaults` is the whole check, used where an answer lands
// (`landFormAnswer`) and again before the autopilot uses one
// (`usableFormAnswer`), so an answer written before a rule existed, or before
// his line or the notes changed, is not sent.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeTell, findBlockingTells } from "../ai-tells.js";
import { consentCovers, MOTIVATION_ANSWERS_SINCE, type ApplyConsent } from "../apply/consent.js";
import { DAY_DATE, stripProvenance } from "../apply/match.js";
import { writeFileAtomic } from "../atomic-write.js";
import { namesAnyOf, recordNames } from "../guardrail8.js";
import { motivationLines, senderName } from "../letter-facts.js";
import type { Profile } from "../profile.js";
import { isSafeNotesId } from "../research/role-notes.js";
import { FAMILIES, classifyRole, type RoleFamilyId } from "../role-families.js";
import { loadProfileIndex } from "../scoring/profile-index.js";
import type { JobOpportunity, RawAd } from "../types.js";
import {
  documentContext,
  leftOffProblem,
  letterDocumentProblems,
  type DocumentContext,
} from "./document-quality.js";
import { BatchRefused } from "./evaluations.js";
import { figureKeys, letterNumberProblems, letterRecord, namesEmployer, sentencesOf, type NumberContext } from "./letter-numbers.js";
import { loadResearchNotes, syncRootOf } from "./research-notes.js";

export const FORM_ANSWERS_DIR = "form-answers";

/** At most this many characters, so the answer fits the boxes SEEK's screening questions give. */
export const MAX_ANSWER_CHARS = 700;

/** One answer to "why do you want this role", as `sync/<slug>/form-answers/<id>.json` keeps it. */
export interface FormAnswer {
  /** The advertisement's id. */
  id: string;
  kind: "why-this-role";
  /** The text typed into the form, one plain paragraph. */
  answer: string;
  /** The role's family, which says which of his lines it rests on. */
  family: RoleFamilyId;
  /** His recorded line for that family, as it stood when the answer was written. */
  motivation_line: string;
  /** The research facts its sentences about the employer rest on, as the notes hold them. */
  employer_facts: Array<{ id: string; quote: string; url: string }>;
  /** The digest of the research notes it was written from. */
  research_digest: string;
  /** The instrument that wrote it, as `api-key:gpt-5.5`. */
  written_by: string;
  /** When it landed. */
  written_at: string;
}

/** What `formAnswerProblems` is told beside the answer. */
export interface FormAnswerContext {
  doc: DocumentContext;
  /** His recorded line for the answer's family, or null when he recorded none. */
  recordedLine: string | null;
  /** For guardrail 5: the record's figures, the title's, and the employer. */
  numbers: NumberContext;
  /** The facts the answer cites, already shown to be its notes' own: its one quoted sentence is one of theirs. */
  facts: ReadonlyArray<{ quote: string }>;
  /** Every name on the applicant's record (`recordNames`): the quoted sentence names none of them. */
  ownNames: ReadonlyArray<string>;
  /** The words of his own name (USER.md's `Name:` line): the quoted sentence names him nowhere. */
  person: ReadonlyArray<string>;
  /** The advertised title and the employer, whose words an answer may repeat. */
  quoted: string;
  /** Requirements the evaluation found no evidence for, which no answer may say he wants to learn. */
  missing?: string[];
}

/**
 * Words naming or describing the applicant, which the sentence about the
 * employer may not hold even when the employer's own quote does: typed under
 * his name, "We are rebuilding search" or "Xero values experience" reads as a
 * claim of his. The ruling's list (I, my, me, applicant, he, his, candidate,
 * experience, skills) and the forms of it nearest to hand. Not "they" or
 * "their": an employer's quote uses them of its customers.
 */
const APPLICANT_WORDS: ReadonlySet<string> = new Set(
  (
    "i me my mine myself we us our ours he his him himself " +
    "applicant applicants candidate candidates experience experienced experiences skill skills skilled"
  ).split(" "),
);

/**
 * The words of a text as the door compares them: lower case, straight
 * apostrophes, a possessive read as its noun ("Xero's" is "xero"), and a
 * figure kept whole ("4.2", "1,000"). Punctuation is not a word.
 */
export function answerWords(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/'s\b/g, "")
      .match(/[a-z0-9]+(?:[.,'][a-z0-9]+)*/g) ?? []
  );
}

function clip(sentence: string): string {
  const flat = sentence.trim();
  return flat.length <= 140 ? flat : `${flat.slice(0, 140)} ...`;
}

/**
 * Text as the verbatim comparisons read it: runs of white space as one space,
 * and typographic apostrophes and quotation marks as plain ones. Nothing else
 * changes: no word, no case, no punctuation inside the text.
 */
function plainText(text: string): string {
  return text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

/** A text without its closing full stop, the one closing mark the comparisons normalise. */
function withoutStop(text: string): string {
  return text.endsWith(".") ? text.slice(0, -1) : text;
}

/**
 * The characters of the answer that are neither his line's own characters nor
 * printable ASCII (ruling of 21 October 2026, round 3).
 *
 * Every word check here reads the Latin alphabet, so text in any other script
 * was invisible to all of them: "...small business platform 我有三年经验" (three
 * years' experience) passed the whole door. The line is his own and may hold
 * what it holds (a dash, an accent); everything else the answer types is
 * plain keyboard text.
 */
function foreignCharacters(answer: string, line: string): string[] {
  const own = new Set([...line]);
  const found: string[] = [];
  for (const ch of answer) {
    const code = ch.codePointAt(0) ?? 0;
    if (own.has(ch) || (code >= 0x20 && code <= 0x7e)) continue;
    const named = `"${ch}" (U+${code.toString(16).toUpperCase().padStart(4, "0")})`;
    if (!found.includes(named)) found.push(named);
  }
  return found;
}

/**
 * What follows his recorded line in the answer, or null when the answer does
 * not begin with the line word for word.
 *
 * The ruling of 21 October 2026 (round 2): the motivation part of an answer IS
 * the recorded line. Only white space, typographic quotation marks and the
 * line's closing full stop are normalised: the stop may be typed or left off,
 * and no other mark stands in for it. Nothing is removed, reordered or added.
 * Taking words out of a wish turns it into a claim ("I would like to learn
 * from experienced developers" without "would like to" says he does), so no
 * deletion is allowed, however small. Something may follow the line only after
 * its closing punctuation and a space.
 */
function afterRecordedLine(answer: string, line: string): string | null {
  const body = withoutStop(plainText(line));
  const text = plainText(answer);
  if (body === "" || !text.startsWith(body)) return null;
  // A line that closes on its own "!" or "?" keeps it; after a line that
  // closes on a full stop, the stop is the only mark allowed.
  const closesItself = /[!?]$/.test(body);
  const m = (closesItself ? /^$|^ (.+)$/ : /^\.?$|^\. (.+)$/).exec(text.slice(body.length));
  if (m === null) return null;
  return (m[1] ?? "").trim();
}

/**
 * The applicant speaking. "I" is case-sensitive (an "i" is never the pronoun);
 * the rest count capitalised too, since a sentence opens with "We" or "Our".
 * "US" is a country and does not count.
 */
export const FIRST_PERSON = /\b(?:I|I'm|I've|I'd)\b|\b(?:[Mm]e|[Mm]y|[Mm]yself|[Mm]ine|[Ww]e|[Ww]e've|[Oo]ur|[Oo]urs|[Oo]urselves|[Uu]s)\b/;

/** The applicant in the third person. */
const HIM = /\b(?:he|his|him|himself)\b/i;

/** Whether a sentence names the applicant: a word of his name as written ("Danny", "Li"), or he, his, him. */
function namesHim(sentence: string, person: ReadonlyArray<string>): boolean {
  if (HIM.test(sentence)) return true;
  return person.some((word) => word.length >= 2 && new RegExp(`(?<![A-Za-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(sentence));
}

/** The words of the applicant's own name, from USER.md's `Name:` line ("Sam Example" gives Danny and Li). */
export function personWords(name: string): string[] {
  return name.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'-]+$/.test(w));
}

/**
 * Whether a quote's sentence may stand in an answer typed under his name: it
 * names the employer (`namesEmployer`, the letter door's one reading of a
 * name), has no first person, and names neither him nor anything of his own.
 * Not a reading of whose figures a sentence may carry: since 22 October 2026
 * a sentence naming the employer carries none but the ad title's, here as in
 * a letter.
 */
export function employerSentence(
  sentence: string,
  employer: string,
  ownNames: ReadonlyArray<string>,
  person: ReadonlyArray<string> = [],
  recordWords: ReadonlySet<string> = new Set(),
): boolean {
  if (FIRST_PERSON.test(sentence) || namesHim(sentence, person) || namesAnyOf(sentence, ownNames)) return false;
  return namesEmployer(sentence, employer, recordWords);
}

/**
 * Why the text after his line is not a sentence the answer may carry, or null
 * when it is (ruling of 21 October 2026, round 3).
 *
 * It must be ONE complete sentence of one cited fact's quote, copied verbatim
 * under the line's normalisation (white space, typographic quotation marks, the
 * closing full stop): nothing appended, removed or reordered. A run of most of
 * a quote, which round 1 allowed, let "has not started" become "has started",
 * let a trailing "which is not yet live" fall away, and let a claim about him
 * be assembled from the quote's own words ("and this graduate is at Xero").
 * Copied whole, the employer's sentence says what the employer said.
 *
 * The sentence must also be about the employer as typed under his name: it
 * names them (or says "your"), has no first person and no word naming or
 * describing the applicant, and names nothing of his own. A quote sentence
 * that is not, cannot be used.
 */
function tailProblem(tail: string, ctx: FormAnswerContext): string | null {
  if (ctx.facts.length === 0) return "there is no cited fact for it to be a sentence of";
  const wanted = withoutStop(plainText(tail));
  const sentence = ctx.facts
    .flatMap((f) => sentencesOf(f.quote))
    .map((s) => plainText(s))
    .find((s) => withoutStop(s) === wanted);
  if (sentence === undefined) {
    return "is not one whole sentence of a cited fact's quote, copied word for word: nothing appended, removed or reordered";
  }
  const about = answerWords(sentence).find((w) => APPLICANT_WORDS.has(w));
  if (about !== undefined) return `says something that reads as the applicant ("${about}")`;
  if (!employerSentence(sentence, ctx.numbers.employer, ctx.ownNames, ctx.person, ctx.numbers.record.words)) {
    return "does not name the employer, speaks in the first person, or names something of his own";
  }
  return null;
}

/**
 * Every reason this answer may not be typed into a form, or none.
 *
 * What the door enforces, by the rulings of 21 October 2026, strict on
 * purpose:
 *
 * - a line is recorded for the answer's family, and the answer was written
 *   from that line as it stands;
 * - the answer begins with that line VERBATIM: only white space, typographic
 *   quotation marks and the line's closing full stop (typed or left off) are
 *   normalised; nothing is removed, reordered or added (`afterRecordedLine`);
 * - after it, at most ONE complete sentence of one cited fact's quote, copied
 *   verbatim under the same normalisation, which names the employer and says
 *   nothing in the first person or about him (`tailProblem`);
 * - no character that is neither one of his line's own nor printable ASCII
 *   (`foreignCharacters`);
 * - at most `MAX_ANSWER_CHARS` characters, one plain paragraph;
 * - nothing on the AI-tells list, every letter rule (a gap, wanting to learn or
 *   gain, a standing fact the profile does not record, a degree still under
 *   way), guardrail 5 over every figure, no block on the leave-off list;
 * - nothing the form's own typing would strip or refuse: his name, a date to
 *   the day, a provenance sentence.
 *
 * A limit the form's question states ("max 500 characters") is checked where
 * the question is read (`withinStatedLimit` in apply/match.ts): the answer is
 * written before any form is.
 */
export function formAnswerProblems(a: FormAnswer, ctx: FormAnswerContext): string[] {
  const line = ctx.recordedLine;
  if (line === null) {
    return [
      `no reason is recorded for ${a.family} roles ("- Motivation, for ${a.family} roles:" in the Operator Profile), ` +
        "so the question stays with the person: a motivation nobody wrote down is a claim about what they want",
    ];
  }
  const problems: string[] = [];
  if (a.motivation_line !== line) {
    problems.push(`was written from a line other than the one recorded for ${a.family} roles; write it again from the recorded line`);
  }
  const text = a.answer;
  if (text.trim() === "") return [...problems, "is empty"];
  if (text !== text.replace(/\s+/g, " ").trim()) {
    problems.push("is not one plain paragraph: a form box takes it as typed, so no line breaks and no runs of spaces");
  }
  if (text.length > MAX_ANSWER_CHARS) {
    problems.push(`is ${String(text.length)} characters long; at most ${String(MAX_ANSWER_CHARS)}`);
  }
  const foreign = foreignCharacters(text, line);
  if (foreign.length > 0) {
    problems.push(`types ${foreign.slice(0, 6).join(", ")}, which is neither in his line nor plain keyboard text`);
  }

  // His line, word for word, then at most one sentence of a cited quote, word for word.
  const rest = afterRecordedLine(text, line);
  if (rest === null) {
    problems.push(
      `does not restate his recorded line word for word ("${clip(line)}"): the reason is his line exactly as recorded, ` +
        "with nothing removed, reordered or added, and anything after it follows its closing full stop",
    );
  } else if (rest !== "") {
    const tail = tailProblem(rest, ctx);
    if (tail !== null) problems.push(`the sentence after his line ${tail}: "${clip(rest)}"`);
  }

  const tells = findBlockingTells(text);
  if (tells.length > 0) problems.push(`reads as model-written: ${tells.map((t) => describeTell(t)).join("; ")}`);
  // A duration, a team or a level stands only where the record states it, as
  // in a letter. An answer is his line and one quote sentence, each verbatim,
  // so one can come only from his own line; the quote's is a figure in a
  // sentence naming the employer, refused below.
  for (const p of letterDocumentProblems([text], ctx.doc, ctx.quoted, { missing: ctx.missing ?? [], employer: ctx.numbers.employer })) problems.push(p);
  for (const p of letterNumberProblems([text], ctx.numbers)) problems.push(`guardrail 5, ${p.replace(/^paragraph 1: /, "")}`);

  // What typing it would change: the form's own guard (match.ts) strips a
  // provenance sentence and refuses a dated note or the person's own name.
  // Refused here, so what lands is what is typed.
  const names = (senderName(ctx.doc.sot) ?? "").split(/\s+/).filter((n) => /^[A-Za-z][A-Za-z'-]{2,}$/.test(n));
  const named = names.find((n) => new RegExp(`\\b${n}\\b`, "i").test(text));
  if (named !== undefined) problems.push(`names the applicant ("${named}"); the answer is in his own voice and never says his name`);
  const dated = DAY_DATE.exec(text);
  if (dated !== null) problems.push(`carries a date to the day ("${dated[0]}"), which reads as a note rather than an answer`);
  if (stripProvenance(text) !== text.trim()) problems.push("has a sentence that reads as a note about where something came from");
  const leftOff = leftOffProblem(text, ctx.doc);
  if (leftOff !== null) problems.push(leftOff);
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFamily(value: unknown): value is RoleFamilyId {
  return typeof value === "string" && FAMILIES.some((f) => f.id === value);
}

/** A `FormAnswer` from parsed JSON, or null when it is not one. */
export function coerceFormAnswer(value: unknown): FormAnswer | null {
  if (!isRecord(value)) return null;
  const text = (key: string): string | null => (typeof value[key] === "string" ? (value[key] as string) : null);
  const id = text("id");
  const answer = text("answer");
  const line = text("motivation_line");
  const digest = text("research_digest");
  const writtenBy = text("written_by");
  const writtenAt = text("written_at");
  if (id === null || answer === null || line === null || digest === null || writtenBy === null || writtenAt === null) return null;
  if (value.kind !== "why-this-role" || !isFamily(value.family) || writtenBy.trim() === "") return null;
  if (!Array.isArray(value.employer_facts)) return null;
  const facts: FormAnswer["employer_facts"] = [];
  for (const f of value.employer_facts as unknown[]) {
    if (!isRecord(f) || typeof f.id !== "string" || typeof f.quote !== "string" || typeof f.url !== "string") return null;
    facts.push({ id: f.id, quote: f.quote, url: f.url });
  }
  return {
    id,
    kind: "why-this-role",
    answer,
    family: value.family,
    motivation_line: line,
    employer_facts: facts,
    research_digest: digest,
    written_by: writtenBy,
    written_at: writtenAt,
  };
}

async function readJsonFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Whether the answer's facts are the facts its notes hold: the notes on file
 * for the role, digest for digest (recomputed from disk, so notes edited or
 * written again since no longer match), and each fact with the same quote and
 * page. The letter door's `researchLinkProblems`, for an answer.
 */
async function noteLinkProblems(a: FormAnswer, syncRoot: string): Promise<string[]> {
  const notes = await loadResearchNotes(syncRoot, a.id);
  if (notes === null) return [`was written from research notes ${a.research_digest}, and there are none on file for this role`];
  if (notes.digest !== a.research_digest) {
    return [`the research notes have changed since the answer was written from them (answer ${a.research_digest}, notes on file ${notes.digest})`];
  }
  const problems: string[] = [];
  for (const fact of a.employer_facts) {
    const kept = notes.facts.find((f) => f.id === fact.id);
    if (kept === undefined) problems.push(`employer fact ${fact.id} is not in the research notes`);
    else if (kept.quote !== fact.quote || kept.url !== fact.url) {
      problems.push(`employer fact ${fact.id} does not carry the quote and page the research notes hold for it`);
    }
  }
  return problems;
}

/**
 * Everything wrong with an answer for this profile as it stands now. Empty
 * means it may be typed.
 *
 * Reads the role's evaluation and advertisement (for its title, employer and
 * family), its research notes, and USER.md, so it says no to an answer whose
 * notes or line have changed since it was written, as well as to one that was
 * never right.
 */
export async function formAnswerFaults(profile: Profile, a: FormAnswer): Promise<string[]> {
  return (await checkFormAnswer(profile, a)).problems;
}

/** `formAnswerFaults`, with the employer the role's evaluation names, when it could be read. */
async function checkFormAnswer(profile: Profile, a: FormAnswer): Promise<{ problems: string[]; employer: string | null }> {
  const refused = (problem: string): { problems: string[]; employer: string | null } => ({ problems: [problem], employer: null });
  // The id is joined into paths below, so it is judged first.
  if (!isSafeNotesId(a.id)) return refused(`id "${String(a.id)}" is not a job id`);
  if (a.kind !== "why-this-role") return refused(`kind "${String(a.kind)}" is not an answer this door takes`);
  const syncRoot = syncRootOf(profile);
  const job = await readJsonFile<JobOpportunity>(join(profile.jobsDir, `${a.id}.json`));
  if (job === null) return refused("has no evaluation on disk to say which role it answers for");
  const ad = await readJsonFile<RawAd>(join(syncRoot, "raw", `${a.id}.json`));
  if (ad === null) return refused("has no advertisement on disk to say which kind of role it is");
  const family = classifyRole(ad.job_title, ad.company, ad.body).family?.id ?? null;
  if (family === null) return refused("the role is in no family, and a reason is recorded only for a family of roles");
  if (family !== a.family) return refused(`says it is for ${a.family} roles, and this is a ${family} role`);

  const link = await noteLinkProblems(a, syncRoot);
  const sot = await readFile(profile.sotPath, "utf8");
  const index = await loadProfileIndex(profile.sotPath);
  const title = job.job_title || ad.job_title;
  const employer = job.company || ad.company;
  // The facts are trusted only once they are shown to be the notes' own.
  const facts = link.length === 0 ? a.employer_facts : [];
  const problems = formAnswerProblems(a, {
    doc: documentContext(sot, index.blocks),
    recordedLine: motivationLines(sot).get(family) ?? null,
    numbers: {
      // His recorded line is restated whole: its figures are its own.
      record: letterRecord(sot, index.blocks, [motivationLines(sot).get(family) ?? ""]),
      title: figureKeys(title),
      employer,
    },
    facts,
    ownNames: recordNames(index.blocks),
    person: personWords(index.name),
    quoted: `${title} ${employer}`,
    missing: job.ad_keywords_missing ?? [],
  });
  return { problems: [...link, ...problems], employer };
}

/**
 * Check an answer and keep it, stamped with the moment it landed.
 *
 * Throws `BatchRefused`, naming every problem, and writes nothing, when it
 * fails a check.
 */
export async function landFormAnswer(profile: Profile, a: FormAnswer): Promise<void> {
  if (!isSafeNotesId(a.id)) throw new BatchRefused(`form answer: id "${String(a.id)}" is not a job id`);
  const faults = await formAnswerFaults(profile, a);
  if (faults.length > 0) {
    throw new BatchRefused(
      `${a.id}: the why-this-role answer was refused. Write it again from the recorded line:\n${faults.map((f) => `    - ${f}`).join("\n")}`,
    );
  }
  const kept: FormAnswer = { ...a, written_at: new Date().toISOString() };
  await writeFileAtomic(join(syncRootOf(profile), FORM_ANSWERS_DIR, `${a.id}.json`), `${JSON.stringify(kept, null, 2)}\n`);
}

/**
 * The answer on file for a role, or null when there is none.
 *
 * Absent, an id that is not a job id, or a file that is not an answer are all
 * null, which leaves the question with the person. Any other failure to read
 * the file is thrown.
 */
export async function loadFormAnswer(syncRoot: string, id: string): Promise<FormAnswer | null> {
  if (!isSafeNotesId(id)) return null;
  let text: string;
  try {
    text = await readFile(join(syncRoot, FORM_ANSWERS_DIR, `${id}.json`), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const answer = coerceFormAnswer(parsed);
  return answer !== null && answer.id === id ? answer : null;
}

/**
 * The answer the autopilot may type for a role now, with the employer the
 * role's evaluation names (which a question naming its employer is read
 * against), or why it may not.
 *
 * Usable means: an answer on file, an agreement to automatic applying that
 * covers these answers (version `MOTIVATION_ANSWERS_SINCE` or later), and
 * every check in `formAnswerFaults` passing against the role's notes and his
 * line as they stand. With no answer on file there is nothing to say and
 * `why` is absent; otherwise `why` names what stands in the way.
 */
export async function usableFormAnswer(
  profile: Profile,
  consent: ApplyConsent | null | undefined,
  id: string,
): Promise<{ answer?: FormAnswer; employer?: string; why?: string }> {
  const answer = await loadFormAnswer(syncRootOf(profile), id);
  if (answer === null) return {};
  if (!consentCovers(consent, MOTIVATION_ANSWERS_SINCE)) {
    return {
      why:
        `the agreement to automatic applying on file (version ${consent?.version ?? "none"}${consent?.withdrawn_at === undefined ? "" : ", withdrawn"}) ` +
        `is not to ${MOTIVATION_ANSWERS_SINCE} or later, the wording that says a why-this-role question may be answered; agree again on the Settings page`,
    };
  }
  const checked = await checkFormAnswer(profile, answer);
  if (checked.problems.length > 0 || checked.employer === null) return { why: checked.problems.join("; ") };
  return { answer, employer: checked.employer };
}
