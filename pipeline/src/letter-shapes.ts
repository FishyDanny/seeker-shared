// What a cover letter is arguing, as a fixed set of shapes.
//
// `LETTER_TEMPLATES` in latex.ts is about type: fonts, margins, whether there is
// a rule under the letterhead. It has nothing to say about what the letter
// claims. This file is the other half — the structure of the argument, which is
// the part that decides whether a letter lands.
//
// Until now that structure was one sentence in the skill: "Four paragraphs
// works: an opening that names the role and why it fits, two built from the
// strongest talking points, and a close that states the real gaps plainly." (The
// gap close was removed on 1 October 2026; see GAP_FORWARD below.) That
// is a good default and it is the wrong shape for a chunk of the corpus. Measured
// on 9 August 2026: 34 of one profile's 35 letters run to four paragraphs, and 20 of
// another's 36 run to five, because its strongest evidence is unpaid and student
// work that needs a paragraph to place before it can be used. The shapes were
// already varying. They were varying by feel, per letter, with nothing recorded.
//
// ## A shape defines slots, never sentences
//
// This is the whole safety argument and it is not negotiable.
//
// CLAUDE.md warns that a resume variant is the riskiest artefact in the system,
// because "one bad line in a variant ships to every role it is attached to rather
// than to one". A shape is riskier still: a variant is at least written from one
// profile's Source of Truth, and a shape is shared across every profile and every
// role. A single sentence of candidate-facing prose in this file would be a claim
// about two different people, asserted on every letter either of them ever sends.
//
// So no shape contains prose. Each slot states three things — what the paragraph
// argues, which evidence fills it, and what it must not do — and the sentences
// are still written per role, from verified blocks, by whoever is writing. A
// shape narrows the choice of what to say. It never supplies it.
//
// ## Selecting one is judgement, and stays judgement
//
// A deterministic selector was designed and abandoned. The obvious rule keys on
// the block id prefixes CLAUDE.md defines — `block:work-*` is paid employment,
// `block:study-*` is coursework, `block:extracurricular-*` is unpaid — and picks
// `early-career` when the strongest evidence is not employment.
//
// It does not work, and the way it fails is the one this codebase keeps getting
// caught by. danny's blocks predate that convention: across 35 letters his
// citations are 123 bare ids, 3 `study` and 1 `extracurricular`. A selector
// reading prefixes therefore sees almost no early-career evidence anywhere in his
// profile and returns `direct-match` for all of it — not by judging the roles,
// but because the signal it reads is absent. Absence passing a check that
// presence would fail, again.
//
// Nothing needs it either. The unattended writer is `claude -p`, which is a model
// and can weigh a role against a profile. So the writer chooses the shape and
// **records which one**, and the record is what makes the choice reviewable.

/** One paragraph's brief. Three fields, because a slot has to constrain as well as direct. */
export interface LetterSlot {
  /** What this paragraph argues. A purpose, not a sentence. */
  argues: string;
  /** Which evidence fills it, in the vocabulary of USER.md and the evaluation. */
  evidence: string;
  /** The failure this slot invites, stated so it can be avoided deliberately. */
  never: string;
}

export interface LetterShape {
  /** Stable key, recorded on the letter as `shape`. */
  id: string;
  name: string;
  /** How a writer decides this is the right shape for a given role. */
  whenToUse: string;
  slots: LetterSlot[];
  /**
   * A paragraph count this shape had before, which letters already on disk
   * still carry. `validate.ts` folds those into one line rather than warning
   * per letter; the door accepts only `slots.length`.
   */
  formerSlotCount?: number;
}

/**
 * The argument a letter makes, the same for every shape: one, about the
 * employer's situation, as the research facts show it in the words of their
 * pages, with the strongest evidence under it in the same paragraph. The
 * shapes differ in how the evidence is chosen and told; none differs in having
 * one argument. With no research the argument is the ad's own account of the
 * work.
 *
 * Not the notes' angle: since 22 October 2026 the writer is never handed a
 * sentence a model wrote about the role or the person (research/for-writers.ts),
 * so a slot that asked for the angle would ask for something it cannot see.
 *
 * Until 18 October 2026 each evidence slot argued a point of its own, one piece
 * of evidence apiece, and the employer came in as a sentence in the first of
 * them. Danny's own letters make one argument about the company and fit two or
 * three pieces of evidence under it.
 */
const ARGUE_THE_SITUATION =
  "The one argument of the letter, about the employer's situation as the research facts show it: what they are doing " +
  "and why this role exists, in a sentence or two and in the employer's terms (every statement about them rests on a " +
  "fact you cite in fact_ids). With no research facts, the ad's central area of work in its own words. Then, in the " +
  "same paragraph, ";

/**
 * The close, the same for every shape: one or two sentences on something the
 * employer has done, from the research fact cited as `close_fact_id` and tied
 * to the argument; then the motivation, only where the profile records one
 * (letter-facts.ts), because with none recorded a reason for wanting the role
 * is a claim about the person nobody made; then the closing sentences given.
 *
 * Replaces the close of "the part of the role the evidence above connects to",
 * which every letter ended on and which said nothing about the employer. With
 * no research it falls back to that, and to nothing about the employer.
 */
const CLOSE_ON_THE_EMPLOYER =
  "One or two sentences on something the employer has done, from the research fact you cite as close_fact_id, in that " +
  "fact's own words and tied to the argument above; then, only where the profile records one, the person's own reason " +
  "for wanting this kind of role, restated; then the closing sentences you are given, word for word. With no fact to " +
  "close on (close_fact_id null), one sentence naming the part of this role's work the evidence connects to, in the " +
  "ad's own words, and nothing about the employer.";

/** What fills the close, the same for every shape. */
const CLOSE_EVIDENCE =
  "The research fact whose id you give as close_fact_id, and the recorded motivation line where one is given. " +
  "Otherwise nothing: scaffolding.";

/** What the close must not do, added to each shape's own refusal. */
const CLOSE_NEVER =
  "State the employer's news as the employer's and never as the person's reason for wanting the job: a reason is " +
  "given only by the recorded line. Call a fact recent, new or just announced only if its quote says so.";

/**
 * The default, and the shape the skill described before this file existed.
 *
 * For a role where the evaluation found real coverage: the requirements are
 * largely evidenced, and the letter's job is to put the strongest evidence in
 * front of the reader without ceremony.
 */
const DIRECT_MATCH: LetterShape = {
  id: "direct-match",
  name: "Direct match",
  whenToUse:
    "The evaluation evidences most of the ad's requirements from paid work in the same " +
    "discipline. The reader needs convincing that you have done this, not that you could.",
  slots: [
    {
      argues: "Which role this is for, and the two or three facts that make you a plausible candidate at all.",
      evidence:
        "The role title and company from the evaluation, plus standing facts from USER.md's " +
        "Operator Profile — qualification, most recent title and its months, and work rights and " +
        "availability where they are handed to you as recorded.",
      never:
        "Say that you are writing, excited, or confident. Name the role and move to the evidence. " +
        "Do not write a notice period or salary expectation into a letter; those are form fields.",
    },
    {
      argues: `${ARGUE_THE_SITUATION}the single strongest reason you can do this job.`,
      evidence:
        "The research facts you are given, cited in fact_ids; then the talking point whose block most " +
        "directly answers the ad's central requirement.",
      never:
        "Put anything about the person in the sentences on the employer, or anything about the employer that " +
        "is not one of the facts you cite. Restate the resume. The letter is for the one thing the reader would " +
        "otherwise have to infer from a bullet.",
    },
    {
      argues:
        "The rest of the evidence under the same argument: a second piece, covering a different requirement from the " +
        "first, and a third where the ad's other main area of work needs one.",
      evidence: "One or two further talking points, each citing a different block, two or three pieces in all across the letter.",
      never:
        "Start a second argument, or cite the same block twice under two headings. Two paragraphs from one block " +
        "is one piece of evidence presented as two.",
    },
    {
      argues: CLOSE_ON_THE_EMPLOYER,
      evidence: CLOSE_EVIDENCE,
      never:
        "List what the person lacks. Since 1 October 2026 a letter argues only from what they have: the gaps stay in the evaluation's gap_analysis, where the operator reads them, and a letter that volunteers them costs the interview it is asking for. " +
        CLOSE_NEVER,
    },
  ],
};

/**
 * Real paid experience, in a different domain from the ad.
 *
 * The discriminator against `early-career` is the *domain*, not the seniority:
 * this shape is for someone who has done the work somewhere else. Where both fit,
 * `early-career` wins, because it carries the tighter guardrail-8 constraint and
 * the looser shape must not be used to escape it.
 */
const TRANSFERABLE: LetterShape = {
  id: "transferable",
  name: "Transferable",
  whenToUse:
    "The evidence is paid work, but in a different industry, stack or function from the ad. " +
    "The reader's real question is whether any of it carries across, and that question has to " +
    "be answered rather than talked around.",
  slots: [
    {
      argues: "Which role this is for, and the standing facts.",
      evidence: "As `direct-match`: the evaluation's role and company, and the Operator Profile.",
      never: "Apologise for the difference, or open by naming the domain you are coming from.",
    },
    {
      argues: `${ARGUE_THE_SITUATION}the part of the person's work that is the same work, whatever it was called.`,
      evidence:
        "The research facts you are given, cited in fact_ids; then the talking point whose block shares " +
        "a mechanism with the ad — the same tools, the same constraint, the same kind of problem.",
      never:
        "Put anything about the person in the sentences on the employer, or anything about the employer that is not " +
        "one of the facts you cite. Assert that skills transfer. Show one that does, concretely, and let the reader " +
        "draw the conclusion.",
    },
    {
      argues: "That the difference in domain is smaller than it looks, on one specific axis, under the same argument.",
      evidence:
        "A second block, chosen for the axis the first did not cover — scale, audience, " +
        "regulatory constraint, delivery cadence.",
      never:
        "Start a second argument, or claim domain knowledge you do not have. The argument is that the work is " +
        "comparable, never that the industry is already familiar.",
    },
    {
      argues: "A third requirement from the ad that you do meet, with its evidence, under the same argument.",
      evidence: "A block not yet cited, matched to a requirement the first two paragraphs did not cover.",
      never:
        "List what the person lacks. Since 1 October 2026 a letter argues only from what they have: the gaps stay in the evaluation's gap_analysis, where the operator reads them, and a letter that volunteers them costs the interview it is asking for."
    },
    {
      argues: CLOSE_ON_THE_EMPLOYER,
      evidence: CLOSE_EVIDENCE,
      never:
        "Add a new claim about the person, or say they want to learn a skill the ad asks for. If it needed " +
        `saying it belonged in a slot with evidence behind it. ${CLOSE_NEVER}`,
    },
  ],
};

/**
 * The strongest evidence is not paid employment.
 *
 * The risky shape, and the reason its slots are written the way they are. A brief
 * that says "lead with your projects" is one rendering decision away from a
 * `block:study-*` sitting under an EXPERIENCE heading, which guardrail 8 calls
 * fabrication even when every fact inside the block is true — and which
 * `validate.ts` cannot see, because it cannot see headings. So the constraint is
 * written into the slots rather than left to the writer to remember.
 */
const EARLY_CAREER: LetterShape = {
  id: "early-career",
  name: "Early career",
  whenToUse:
    "The blocks that answer this ad are coursework, unpaid or student-society work, or " +
    "self-directed projects rather than employment. Common for a graduate role, and for any " +
    "ad whose requirements land outside what the paid work covered.",
  // Four slots since 16 October 2026; five before. The fourth was "whatever
  // paid work exists", with "do not skip this paragraph when the paid work is
  // unrelated", and in 17 sent letters it put a paragraph of packing or retail
  // into 8, ran the median to 346 words against Danny's 249 to 295, and
  // repeated the same Harbourline Tax facts in nearly every letter. Danny's own
  // October letters are four paragraphs and give older paid work a clause in
  // the opening at most. So it is one clause of the opener now.
  formerSlotCount: 5,
  slots: [
    {
      // Until 12 October 2026 this also said "and that you are early in this",
      // which the letter door refuses as a gap statement ("early in my
      // career"): a slot whose instruction the door refuses is a defect in the
      // slot. The qualification and its date already say where somebody is.
      argues:
        "Which role this is for, and where you are: the qualification and when it was completed, the most " +
        "recent paid role by month, and availability or work rights where they are recorded. Older paid work " +
        "outside the field gets at most one clause here and never a paragraph of its own.",
      evidence:
        "The evaluation's role and company; the qualification as the education lines give it, written as " +
        "prose; the most recent paid block's title, employer and months; availability and work rights as " +
        "handed to you; any older paid block named by its title and employer only.",
      never:
        "Inflate a title or imply employment. Guardrail 6. A graduate is a graduate and the reader has read " +
        "the resume. And do not say so in words: 'I am early in my career', 'I am new to this' and 'at the " +
        "start of my career' are never written, because they hand the reader the reason to stop. The " +
        "completion date says it without apology. Date a job by month, never to the day ('[Month] to [Month " +
        "Year]', not '[day Month Year] to [day Month Year]', which reads as a count of weeks), and never paste " +
        "a resume heading ('[Title] — [Employer] ([Group]), [Suburb]') into a sentence.",
    },
    {
      argues:
        `${ARGUE_THE_SITUATION}the strongest piece of work the person has done, named for what it actually was, in its own facts.`,
      evidence:
        "The research facts you are given, cited in fact_ids; then the leading talking point, " +
        "with what shipped, who used it and the numbers from the same block, " +
        "verbatim (guardrail 5). A `block:study-*` names its course; a `block:extracurricular-*` names the " +
        "organisation and says it was unpaid; a personal project is called a personal project. Where the " +
        "strongest work is paid employment, it is named as the job it was ('As a Software Engineer at X, I " +
        "built...'), never called a project: 'the strongest project I have completed was at' a company " +
        "relabels a job.",
      never:
        "Put anything about the person in the sentences on the employer, or anything about the employer that is " +
        "not one of the facts you cite. Let coursework or unpaid work read as a job. Guardrail 8, and this is the shape that invites the " +
        "breach — the sentence 'I built X for Y' says employment unless the letter has already said what X " +
        "was. Round a duration up or a scale out. Write about the assessment itself ('was assessed as part " +
        "of my coursework', 'contributed to my final grade'): a reader takes it as given that coursework was " +
        "marked, and the sentence says nothing.",
    },
    {
      argues:
        "The rest of the evidence under the same argument: a second piece of work, answering a different requirement " +
        "of the ad from the first, and a third where the ad's other main area of work needs one.",
      evidence:
        "A different block from the paragraph before, chosen for a requirement that paragraph did not cover, " +
        "named the same way: its course, unpaid, personal, or the job it was. Two or three pieces in all across the letter.",
      never:
        "Start a second argument, cite the same block twice, or string resume bullets together: one piece of " +
        "evidence told with its detail reads as a person, four bullets in a row read as the resume again.",
    },
    {
      argues: CLOSE_ON_THE_EMPLOYER,
      evidence: CLOSE_EVIDENCE,
      never:
        "List what the person lacks. Since 1 October 2026 a letter argues only from what they have: the gaps stay in the evaluation's gap_analysis, where the operator reads them, and a letter that volunteers them costs the interview it is asking for. " +
        CLOSE_NEVER,
    },
  ],
};

/**
 * The ad names hard requirements the profile cannot evidence.
 *
 * Until 1 October 2026 this shape opened by naming the requirement not met, and
 * every other shape closed by listing the gaps. Danny read the letters that went
 * out and asked for that to stop: a letter volunteering what the candidate lacks
 * hands the reader the reason to stop reading. Guardrail 4 is about not papering
 * over a gap with invented experience, and the evaluation's `gap_analysis` still
 * records every one; a letter now simply argues from what the person has, and
 * `land/document-quality.ts` refuses one that lists what they lack.
 *
 * What this shape still means is that the nearest evidence to the hardest
 * requirement comes early, cited as what it is and never as its equivalent.
 */
const GAP_FORWARD: LetterShape = {
  id: "gap-forward",
  name: "Gap forward",
  whenToUse:
    "The ad's stated requirements include something the profile plainly does not have and " +
    "that the reader will notice immediately — a named technology, a certification, a number " +
    "of years. Lead with the nearest real evidence to it, and never name the gap.",
  slots: [
    {
      argues: "Which role this is for, and the standing facts.",
      evidence: "The evaluation's role and company, and the Operator Profile.",
      never:
        "List what the person lacks. Since 1 October 2026 a letter argues only from what they have: the gaps stay in the evaluation's gap_analysis, where the operator reads them, and a letter that volunteers them costs the interview it is asking for." 
    },
    {
      argues: `${ARGUE_THE_SITUATION}the evidence closest to the ad's hardest requirement, cited as what it is.`,
      evidence:
        "The research facts you are given, cited in fact_ids; then the talking point closest to " +
        "that requirement, cited as itself.",
      never:
        "Put anything about the person in the sentences on the employer, or anything about the employer that is not " +
        "one of the facts you cite. Present the evidence as equivalent to what the ad asked for, or name what is " +
        "missing. Guardrail 5: if the ad wants five years and the block shows one, the one is written as one.",
    },
    {
      argues: "The requirements the person does meet, at their strongest, under the same argument: one or two further pieces.",
      evidence: "The remaining talking points, the ones with the most direct block coverage. Two or three pieces in all across the letter.",
      never: "Start a second argument, or over-claim here to compensate for the paragraph above.",
    },
    {
      argues: CLOSE_ON_THE_EMPLOYER,
      evidence: CLOSE_EVIDENCE,
      never:
        `Add a new claim about the person, say they want to learn a skill the ad asks for, or mention anything they lack. ${CLOSE_NEVER}`,
    },
  ],
};

/** Every shape, keyed by the id recorded on a letter. */
export const LETTER_SHAPES: Record<string, LetterShape> = {
  [DIRECT_MATCH.id]: DIRECT_MATCH,
  [TRANSFERABLE.id]: TRANSFERABLE,
  [EARLY_CAREER.id]: EARLY_CAREER,
  [GAP_FORWARD.id]: GAP_FORWARD,
};

/**
 * The shape to *reach for* when the role does not call for one of the others.
 *
 * A suggestion to a writer choosing, and **never a fallback for a letter that
 * did not record one**. `record.shape ?? DEFAULT_LETTER_SHAPE` is the obvious
 * line to write and it must not be written: it would label all 71 letters that
 * predate this field as `direct-match`, which is a claim about how they were
 * argued that nobody made and nobody checked. Absent means absent.
 */
export const DEFAULT_LETTER_SHAPE = DIRECT_MATCH.id;

/**
 * How many body paragraphs a shape expects.
 *
 * Worth being exact about what a count check buys, because it is easy to read it
 * as more. It catches a letter written to one shape and labelled another, which
 * is the common way this record goes stale. It cannot tell whether a paragraph
 * argues what its slot says — nothing mechanical can — so it is a check on the
 * record's honesty, not on the prose.
 */
export function slotCount(shapeId: string): number | null {
  const shape = LETTER_SHAPES[shapeId];
  return shape === undefined ? null : shape.slots.length;
}

/** The shapes a writer may choose, for an error message that has to list them. */
export function shapeIds(): string[] {
  return Object.keys(LETTER_SHAPES);
}
