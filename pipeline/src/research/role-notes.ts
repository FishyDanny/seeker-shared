// The research notes for one application: written by a model from the employer's
// checked facts and the applicant's recorded blocks, and checked here before they
// are kept.
//
// ## What the model is asked, and what it is never asked
//
// It is asked for a judgement, an angle, the blocks to lead with, the gaps and
// the interview preparation, in the shape of the notes Danny writes by hand. It
// is handed the employer's facts with their ids and the recorded blocks with
// theirs, and answers in ids: it does not write a fact, a quote or a link, and
// the facts in the notes are copied from the ones it was given, whatever it
// says. It is asked for no reason the applicant wants the job: that is theirs.
//
// ## The door below it
//
// `researchNotesProblems` is what `land/research-notes.ts` runs before anything
// is written, and it refuses where a model could have drifted:
//
// - a fact with no page or no quote, or one written in the first person or
//   naming the person, because research is about the employer and nothing in it
//   may be a fact about the applicant;
// - an angle resting on a fact that is not in the notes, and a block to lead
//   with that no document may be written from;
// - an angle in the first person, naming the applicant, or addressing them
//   (you, your): it is an argument about the employer. Until 22 October 2026 a
//   letter writer read it, and these checks were all that stood between a claim
//   in it and a letter. That was never enough ("the candidate has shipped
//   payroll integrations" passes every one of them), so no writer or reviewer
//   is handed the angle now, or any fact's claim (research/for-writers.ts):
//   the angle is for the person to read, in Research notes.md. The checks stay,
//   because what he reads should still be about the employer;
// - a figure in the angle that the quote of a fact it rests on (or the advertised
//   title) does not carry. USER.md is not a source for the angle: a figure there
//   is about the applicant, and in a sentence about the employer it is an
//   employer figure with no source;
// - a figure in a preparation line that is in none of USER.md, a fact's quote
//   and the advertised title, and a figure in a gap that is in none of those and
//   not in the role's own advertisement either. A gap is a requirement the
//   advertisement states, so the advertisement is its source: until 25 October
//   2026 it was not, and Ferrero's internship ("December 2026 to mid-February
//   2027") and Ochre's closing date ("Wednesday 21 October 2026") each cost a
//   role for the day over a figure the ad printed. The door reads the body from
//   the role's stored advertisement, never from the notes. No writer or reviewer
//   is handed a gap (research/for-writers.ts), so nothing a gap repeats from the
//   advertisement reaches a letter. A fact's `published` date is never a source
//   for any of them: it is a label from the search and is not checked against
//   the page, so a year or a day read out of it would be an unverified figure.
//
// Nothing is repaired. A refused set of notes is asked for again whole or the
// role waits, exactly as a refused letter is: once, with the door's reasons named
// in the request (`NotesInput.refusedBecause`), the first draft discarded and the
// second a fresh answer through every check (`writeFreshDocuments`, ai-score.ts).
//
// ## The digest
//
// `notesDigest` covers the content and not the bookkeeping. A repost carried to
// a new advertisement id (`carry-reposts.ts`) can then take its notes with it
// unchanged, and the resume and letter already written from them stay current,
// instead of paying again for research and writing. Fields are serialised in a
// fixed order and every fact is rebuilt field by field, so the same notes read
// from two JSON files with their keys in different orders hash alike.

import { createHash } from "node:crypto";
import type { AskFailure } from "../ai/client.js";
import { withUsageStep } from "../ai/usage.js";
import { askWithWebSearch } from "../ai/web-search.js";
import type { ModelRoute } from "../model-route.js";
import { extractNumbers } from "../sot.js";
import type { JobOpportunity, RawAd } from "../types.js";
import { pageAboutEmployer } from "../research-company.js";
import { employerResearchable, speaksInFirstPerson } from "./employer-facts.js";
import { DOCUMENT_STANDARD, type EmployerFact, type EmployerFacts, type RoleResearchNotes } from "./types.js";
import { normaliseForMatch } from "./verify.js";

/** Notes before their digest is stamped. */
export type NotesDraft = Omit<RoleResearchNotes, "digest">;

/** What the door knows that the notes do not. */
export interface NotesContext {
  /** Blocks a document may be written from (`writableBlocks`): available, and not left off. */
  writableBlockIds: ReadonlySet<string>;
  /** The applicant's name, so that research naming them can be refused. Empty when USER.md has none. */
  personName: string;
  /** Every figure in USER.md, as `extractNumbers` reads them. */
  sotNumbers: ReadonlySet<string>;
  /**
   * Every figure in the body of the role's stored advertisement, as
   * `extractNumbers` reads them. A source for a gap and for nothing else. Empty
   * when the advertisement cannot be read, which leaves a gap the sources a
   * preparation line has.
   */
  adNumbers: ReadonlySet<string>;
}

/**
 * A job id as every other layer accepts one. The id names a file under the
 * profile, so nothing else is ever joined into a path. Mirrors the pattern in
 * `land/evaluations.ts` and `server/src/pipeline-run.ts`.
 */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

export function isSafeNotesId(id: unknown): id is string {
  return typeof id === "string" && SAFE_JOB_ID.test(id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// --- the digest ----------------------------------------------------------------------

/** The notes' content, in a fixed order, with every fact rebuilt field by field. */
function canonicalContent(notes: NotesDraft): unknown {
  return {
    company: notes.company,
    job_title: notes.job_title,
    standard: notes.standard,
    researchable: notes.researchable,
    summary: notes.summary,
    angle: notes.angle,
    angle_fact_ids: [...notes.angle_fact_ids],
    facts: notes.facts.map((f) => ({
      id: f.id,
      claim: f.claim,
      quote: f.quote,
      url: f.url,
      title: f.title,
      published: f.published ?? null,
      source: f.source,
    })),
    lead_with: [...notes.lead_with],
    gaps: [...notes.gaps],
    interview_prep: [...notes.interview_prep],
  };
}

/**
 * Sixteen hex characters identifying what the notes say.
 *
 * Never the id, the time or the instrument: those say who wrote them and when,
 * and a repost's notes are the same notes.
 */
export function notesDigest(notes: NotesDraft): string {
  return createHash("sha256").update(JSON.stringify(canonicalContent(notes))).digest("hex").slice(0, 16);
}

// --- the checks ----------------------------------------------------------------------

/** Whether `text` contains the name as whole words, in either order for a two-part name. */
function namesPerson(text: string, name: string): boolean {
  const words = (value: string): string[] => normaliseForMatch(value).split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  const wanted = words(name);
  if (wanted.length === 0) return false;
  const haystack = ` ${words(text).join(" ")} `;
  const orders = [wanted];
  if (wanted.length === 2) orders.push([...wanted].reverse());
  return orders.some((order) => haystack.includes(` ${order.join(" ")} `));
}

/**
 * Whether the text uses the applicant's first name, written as a name.
 *
 * The full-name check misses "Danny's platform". Only the capitalised form
 * counts, so a first name that is also a word ("Mark", "Grace") does not refuse
 * every angle that says "mark" or "grace" in lower case.
 */
function namesFirstName(text: string, name: string): boolean {
  const first = name.trim().split(/\s+/)[0] ?? "";
  if (first.length < 3 || !/^\p{L}+$/u.test(first)) return false;
  const written = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  return new RegExp(`(?<![\\p{L}\\p{N}])${written}(?![\\p{L}\\p{N}])`, "u").test(text);
}

/** "you", "your", "you're" ...: not "young" or "youth". */
const ADDRESSES_APPLICANT = /\b(?:you|your|yours|yourself|yourselves)\b|\byou['’](?:re|ve|ll|d)\b/i;

/** Figures in a line, leaving out the fact ids ("F2") a writer may have put in it. */
function figuresOf(line: string): string[] {
  return [...extractNumbers(line.replace(/\bF\d+\b/g, " "))];
}

function stringsProblem(name: string, value: unknown, problems: string[]): value is string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    problems.push(`${name} must be a list of strings`);
    return false;
  }
  return true;
}

/**
 * Everything wrong with a set of notes, by name. Empty means they may be kept.
 *
 * Offline and total: it reads nothing from disk and the same notes always give
 * the same answer. The pages behind the facts were read when the facts were
 * found; this cannot read them again, and it is not pretending to.
 */
export function researchNotesProblems(notes: NotesDraft, ctx: NotesContext): string[] {
  const problems: string[] = [];

  if (!isSafeNotesId(notes.id)) problems.push(`id "${String(notes.id)}" is not a job id`);
  for (const field of ["company", "job_title", "summary", "angle"] as const) {
    if (typeof notes[field] !== "string" || notes[field].trim() === "") problems.push(`${field} is empty`);
  }

  const factList = Array.isArray(notes.facts) ? notes.facts : null;
  if (factList === null) problems.push("facts must be a list");
  const factIds = new Set<string>();
  const quoteById = new Map<string, string>();
  // Figures from quotes only. The claim is the model's sentence about the quote
  // and `published` is a label nobody checked; neither is a source.
  const quoteFigures = new Set<string>();
  for (const [i, fact] of (factList ?? []).entries()) {
    if (!isRecord(fact)) {
      problems.push(`fact ${String(i + 1)} is not an object`);
      continue;
    }
    const id = typeof fact.id === "string" ? fact.id.trim() : "";
    const label = id === "" ? `fact ${String(i + 1)}` : `fact ${id}`;
    if (id === "") problems.push(`${label} has no id`);
    else if (factIds.has(id)) problems.push(`${label}: the id is used twice`);
    else factIds.add(id);

    const claim = typeof fact.claim === "string" ? fact.claim : "";
    const quote = typeof fact.quote === "string" ? fact.quote : "";
    const url = typeof fact.url === "string" ? fact.url.trim() : "";
    if (claim.trim() === "") problems.push(`${label} has no claim`);
    if (quote.trim() === "") problems.push(`${label} has no quote`);
    if (url === "") problems.push(`${label} has no url`);
    else if (fact.source === "web" && !/^https?:\/\/\S+$/i.test(url)) problems.push(`${label}: "${url.slice(0, 80)}" is not a web page`);
    if (fact.source !== "web" && fact.source !== "ad") problems.push(`${label}: the source must be "web" or "ad"`);

    if (speaksInFirstPerson(claim) || speaksInFirstPerson(quote)) {
      problems.push(`${label} is written in the first person, and research is about the employer`);
    }
    if (namesPerson(`${claim} ${quote}`, ctx.personName)) {
      problems.push(`${label} names ${ctx.personName}, and research is about the employer`);
    }
    if (id !== "" && !quoteById.has(id)) quoteById.set(id, quote);
    for (const figure of extractNumbers(quote)) quoteFigures.add(figure);
  }

  if (stringsProblem("angle_fact_ids", notes.angle_fact_ids, problems)) {
    for (const id of notes.angle_fact_ids) {
      if (!factIds.has(id)) problems.push(`the angle rests on "${id}", which is not one of the facts`);
    }
  }
  if (stringsProblem("lead_with", notes.lead_with, problems)) {
    for (const id of notes.lead_with) {
      if (!ctx.writableBlockIds.has(id)) problems.push(`lead_with names "${id}", which is not a block a document may be written from`);
    }
  }

  const titleFigures = typeof notes.job_title === "string" ? extractNumbers(notes.job_title) : new Set<string>();

  // The angle is about the employer. It must not be the applicant speaking,
  // naming or being spoken to. No writer reads it (research/for-writers.ts);
  // the person does, and it should not tell him about himself.
  if (typeof notes.angle === "string") {
    if (speaksInFirstPerson(notes.angle)) problems.push("the angle is written in the first person, and it is an argument about the employer");
    if (namesPerson(notes.angle, ctx.personName) || namesFirstName(notes.angle, ctx.personName)) {
      problems.push(`the angle names ${ctx.personName}, and it is an argument about the employer`);
    }
    if (ADDRESSES_APPLICANT.test(notes.angle)) problems.push("the angle addresses the applicant (you, your), and it is an argument about the employer");

    // Figures: only the quotes of the facts it rests on, and the advertised title.
    const cited = new Set<string>(titleFigures);
    if (Array.isArray(notes.angle_fact_ids)) {
      for (const id of notes.angle_fact_ids) for (const figure of extractNumbers(quoteById.get(id) ?? "")) cited.add(figure);
    }
    const stray = figuresOf(notes.angle).filter((figure) => !cited.has(figure));
    if (stray.length > 0) {
      problems.push(`the angle states ${stray.join(", ")}, which is in neither the quote of a fact it rests on nor the advertised title`);
    }
  }

  const allowed = new Set<string>([...ctx.sotNumbers, ...quoteFigures, ...titleFigures]);
  // A gap is what the advertisement asks for, so its figures are a gap's own
  // source. Nothing else here takes them: no writer reads a gap, and the angle
  // and the preparation lines are not about what the ad asks.
  const allowedInGap = new Set<string>([...allowed, ...ctx.adNumbers]);
  const checkFigures = (where: string, line: unknown, sources: ReadonlySet<string>, named: string): void => {
    if (typeof line !== "string") return;
    const stray = figuresOf(line).filter((figure) => !sources.has(figure));
    if (stray.length > 0) problems.push(`${where} states ${stray.join(", ")}, which is in none of ${named}`);
  };
  if (stringsProblem("gaps", notes.gaps, problems)) {
    notes.gaps.forEach((line, i) => checkFigures(`gap ${String(i + 1)}`, line, allowedInGap, "USER.md, the advertisement, a fact's quote and the advertised title"));
  }
  if (stringsProblem("interview_prep", notes.interview_prep, problems)) {
    notes.interview_prep.forEach((line, i) => checkFigures(`preparation line ${String(i + 1)}`, line, allowed, "USER.md, a fact's quote and the advertised title"));
  }
  return problems;
}

// --- asking for the notes ------------------------------------------------------------

const NOTES_SYSTEM = [
  "You prepare research notes for ONE job application. The applicant reads them before applying.",
  "",
  "Return a JSON object with exactly these keys:",
  '{"summary": string, "angle": string, "angle_fact_ids": string[], "lead_with": string[], "gaps": string[], "interview_prep": string[]}',
  "",
  "- summary: one paragraph. What the role is, where the employer stands, and your plain judgement of how the applicant's recorded evidence fits. If it fits badly, say so.",
  "- angle: two to four sentences arguing why this role at this employer makes sense, about the EMPLOYER'S SITUATION (what they are doing and why the role exists), resting only on the employer facts listed. When no facts are listed, argue from the advertisement alone and say nothing about the employer beyond it. The angle is written in the third person about the employer: no \"I\", no \"you\" or \"your\", no name of the applicant, nothing about the applicant at all.",
  "- angle_fact_ids: the ids of the listed facts the angle rests on. [] when there are none.",
  '- lead_with: the ids of the recorded blocks whose evidence best answers what the advertisement asks, at most six, most relevant first. Only ids from the list, each copied whole from its "id:" line.',
  "- gaps: what the advertisement asks for that no recorded block supports, one short line each, written to the applicant. They are for the applicant alone and never go in a letter.",
  "- interview_prep: three to six short lines on what to be ready to explain, drawn from the blocks and the facts.",
  "",
  "Rules:",
  "- The listed employer facts are the only source of anything about the employer beyond the advertisement. Add no fact, figure, date or name about the employer that is not listed.",
  "- Write no figure in a gap or a preparation line unless it appears in the applicant's record, in the quote of a listed fact, or in the advertised role title. A gap may also repeat a figure the advertisement states, as the advertisement states it (an intake period, a closing date, a number of years asked for); a preparation line may not: describe it in words instead, such as \"several years\" or \"a team\".",
  "- The angle states a figure only if the quote of a fact in angle_fact_ids carries that figure. It never states a figure from a recorded block, a date, or a figure of your own.",
  "- Claim nothing about the applicant that the blocks do not state. What the blocks do not show is a gap, never a strength.",
  "- State no reason the applicant wants this job and no enthusiasm for it. That is theirs to write.",
  "- Name every block by its full id, exactly as listed, including the \"block:\" prefix: for example \"block:work-acme\", never \"work-acme\". An id without the prefix is refused.",
  "- Do not write the ids (F1, F2 ...) into the text; use angle_fact_ids.",
  "- Plain Australian English, no hype, no first person.",
].join("\n");

const BODY_LIMIT = 7000;
const BLOCK_LIMIT = 800;
/** How many of the door's reasons, and how much of each, a second request quotes. A reason is a short sentence; the bound is for an id the model made up at length. */
const MAX_REASONS = 20;
const REASON_LIMIT = 300;

function clip(text: string, limit: number): string {
  const flat = text.trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)} ...`;
}

function factLines(facts: EmployerFact[]): string[] {
  return facts.flatMap((f) => [`${f.id}${f.published === null ? "" : ` [${f.published}]`} ${f.claim}`, `    "${f.quote}"`]);
}

function notesRequest(input: NotesInput, facts: EmployerFact[], researchable: boolean): string {
  const company = input.job.company || input.ad.company;
  const lines = [
    "ADVERTISEMENT",
    `Employer: ${company}`,
    `Role: ${input.job.job_title || input.ad.job_title}`,
    input.ad.location === undefined || input.ad.location.trim() === "" ? "" : `Location: ${input.ad.location}`,
    "",
    clip(input.ad.body ?? "", BODY_LIMIT),
    "",
    "EMPLOYER FACTS (each checked against the page it came from)",
  ];
  if (facts.length > 0) lines.push(...factLines(facts));
  else {
    lines.push(
      researchable
        ? "None. Nothing about this employer was found that could be checked. Argue from the advertisement alone."
        : "None. This employer is not researched (an agency or an advertiser who is not named). Argue from the advertisement alone.",
    );
  }
  lines.push("", "THE APPLICANT'S RECORDED BLOCKS (the only evidence there is)");
  // The id on a line of its own, labelled, as the scoring request shows it. As
  // "block:road-safety-ml: Role ..." the model read "block:" as a label and
  // answered every lead_with id without it (ASX, 25 October 2026), which the
  // door refuses, rightly: the prefix says what kind of evidence a block is.
  for (const block of input.blocks) {
    lines.push("", `id: ${block.id}`, `role: ${block.role}`, `    ${clip(block.text, BLOCK_LIMIT).replace(/\n+/g, "\n    ")}`);
  }
  // The second ask for a role's notes only. The reasons are the door's own words,
  // quoted as they came, and the first draft is not shown: it was discarded whole,
  // and an answer written from the start is the only kind the door takes.
  const reasons = (input.refusedBecause ?? "")
    .split(/\r?\n/)
    .map((reason) => reason.trim())
    .filter((reason) => reason !== "")
    .slice(0, MAX_REASONS);
  if (reasons.length > 0) {
    lines.push(
      "",
      "THE NOTES YOU WROTE FOR THIS ROLE BEFORE WERE REFUSED",
      "They were checked and nothing in them was kept. The reasons, as the check gave them:",
      ...reasons.map((reason) => `- ${clip(reason, REASON_LIMIT)}`),
      "Write the notes again from the start, as a new answer that none of these reasons applies to. Do not refer to the earlier notes.",
    );
  }
  lines.push("", "Return the notes as the JSON object described.");
  return lines.filter((line, i, all) => !(line === "" && all[i - 1] === "")).join("\n");
}

export interface NotesInput {
  ad: RawAd;
  job: JobOpportunity;
  /** What was found about the employer, or null when nothing was looked for. */
  facts: EmployerFacts | null;
  /** The blocks a document may be written from, as the model is to see them. */
  blocks: Array<{ id: string; role: string; text: string }>;
  /**
   * Why the door refused the notes written for this role a moment ago, one
   * reason to a line, in its words. Present only on the second ask, which quotes
   * them; absent (or blank), the request is the one the first ask sends.
   */
  refusedBecause?: string;
}

export interface NotesOptions {
  now?: () => Date;
}

interface Judgement {
  summary: string;
  angle: string;
  angle_fact_ids: string[];
  lead_with: string[];
  gaps: string[];
  interview_prep: string[];
}

/** The model's answer as a `Judgement`, or what is wrong with it. Nothing is mended. */
function readJudgement(value: unknown): Judgement | string {
  if (!isRecord(value)) return "the answer is not a JSON object";
  const text = (key: string): string | null => (typeof value[key] === "string" ? (value[key] as string).trim() : null);
  const list = (key: string): string[] | null => {
    const raw = value[key];
    if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) return null;
    return (raw as string[]).map((v) => v.trim());
  };
  const summary = text("summary");
  const angle = text("angle");
  const angleFactIds = list("angle_fact_ids");
  const leadWith = list("lead_with");
  const gaps = list("gaps");
  const prep = list("interview_prep");
  if (summary === null || angle === null) return "summary and angle must be strings";
  if (angleFactIds === null || leadWith === null || gaps === null || prep === null) {
    return "angle_fact_ids, lead_with, gaps and interview_prep must each be a list of strings";
  }
  return { summary, angle, angle_fact_ids: angleFactIds, lead_with: leadWith, gaps, interview_prep: prep };
}

/**
 * Write the notes for one role.
 *
 * The facts in the notes are the facts it was given, copied; the model chooses
 * among them by id and cannot add one. With no facts (an employer nothing was
 * found about, or one that is not researched) it argues from the advertisement,
 * and says that is what it did. Returns the model call's failure for the caller
 * to act on, or notes without a digest: `landResearchNotes` checks them and
 * stamps it. The route is the writer's, and the call is filed under `research`,
 * refused with no profile and asked of the daily ceiling like any other.
 */
export async function notesForRole(route: ModelRoute, input: NotesInput, options: NotesOptions = {}): Promise<NotesDraft | AskFailure> {
  const company = input.job.company || input.ad.company;
  // Both must agree. Facts that say the employer is researchable do not make a
  // nameless advertiser one, and an advertisement that names an employer does
  // not make facts found for nobody usable.
  const researchable = employerResearchable(company, input.ad.body ?? "").researchable && (input.facts === null || input.facts.researchable);
  // A web fact only from the employer's own pages, or a site this ad links
  // (`pageAboutEmployer`). Research applies the rule before it fetches; this
  // applies it again to what is on file, which may have been kept for 30 days
  // from before the rule existed, and the ad here may link a different site.
  const facts = researchable
    ? (input.facts?.facts ?? []).filter((f) => f.source === "ad" || pageAboutEmployer(f.url, company, input.ad.body ?? ""))
    : [];

  const answer = await withUsageStep("research", () =>
    askWithWebSearch<unknown>(route, { system: NOTES_SYSTEM, user: notesRequest(input, facts, researchable), jsonMode: true }),
  );
  if (!answer.ok) return answer;

  const judgement = readJudgement(answer.value.value);
  if (typeof judgement === "string") return { ok: false, problem: "unparseable", detail: judgement };

  return {
    id: input.job.id,
    company,
    job_title: input.job.job_title || input.ad.job_title,
    standard: DOCUMENT_STANDARD,
    written_at: (options.now ?? (() => new Date()))().toISOString(),
    written_by: answer.instrument,
    researchable,
    ...judgement,
    facts: facts.map((f) => ({ ...f })),
  };
}
