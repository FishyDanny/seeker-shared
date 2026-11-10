// The house style, made mechanical.
//
// A cover letter that reads as though a language model wrote it is worse than no
// cover letter: the recruiter's conclusion is not "this is well written", it is
// "this person did not write this", and that conclusion is applied to the whole
// application including the parts that are true. So the tells are enumerated
// here rather than left to taste.
//
// ## Why this is a detector and never a rewriter
//
// The deterministic paths in this pipeline are safe because of a structural
// property, not a careful one: `score.ts` cannot fabricate an achievement because
// it has no mechanism for writing a sentence, and `write-letter.ts` reproduces
// talking points VERBATIM for the same reason. A pass that rewrote generated
// prose to sound more human would be exactly such a mechanism, bolted on at the
// last step, operating on the text after every guardrail check had passed. A
// regex that turns "leveraged" into "used" is harmless; the same pass reflowing a
// sentence is where a metric moves.
//
// So nothing here edits anything. It reports, and the callers decide:
//
//   write-cover-letters.ts  REFUSES a batch containing a tell. That file is where
//                           model-written letters land, so it is where the rule
//                           has to bite.
//   write-letter.ts         REFUSES to emit one. Its own scaffolding is fixed and
//                           clean, so a tell here means the text came from a
//                           verified block, which is a finding about USER.md.
//   validate.ts             WARNS over what is already on disk. Style is not a
//                           guardrail: a tell is embarrassing, a wrong number is
//                           a false statement, and validate's exit code gates the
//                           autopilot. Conflating the two would let a stray
//                           "furthermore" stop a night's applications.
//
// ## On the list itself
//
// It is deliberately a fixed, readable list rather than a cleverer classifier,
// for the reason `ENTAILMENTS` in apply/match.ts is: a human being has to be able
// to read the whole thing and disagree with an entry. Every pattern below was
// checked against the profiles' own verified blocks and against the letters
// already on disk before it was added, because a rule that fires on the Source of
// Truth is a rule that will be switched off rather than obeyed.

/** How loudly a tell should be reported. Callers map these onto their own severities. */
export type TellWeight = "strong" | "soft";

export interface TellRule {
  /** Stable id, so a finding can be traced back to the line that produced it. */
  id: string;
  pattern: RegExp;
  /** What a reader would conclude, phrased for the person reading the report. */
  why: string;
  weight: TellWeight;
}

export interface Tell {
  rule_id: string;
  /** The text that matched, so the operator can find it without a line number. */
  matched: string;
  why: string;
  weight: TellWeight;
}

/**
 * Openings a model reaches for and a person does not.
 *
 * These are the highest-signal entries in the file. "I am writing to express my
 * interest in the position" is the single most recognisable sentence in the
 * genre, and it is recognisable because it says nothing.
 */
const OPENERS: TellRule[] = [
  {
    id: "opener-express-interest",
    pattern: /\bI am writing to express my (?:strong |keen |sincere )?interest\b/i,
    why: 'the standard model opening. Say which role and why you can do it, not that you are writing.',
    weight: "strong",
  },
  {
    id: "opener-excited",
    // Written as an alternation of whole forms rather than `I (?:am|'m)`, which
    // never matched "I'm": there is no space before the apostrophe, and the
    // contraction is the commoner spelling of the two. Found by testing the rule
    // against the sentence it exists to catch.
    pattern: /\b(?:I am|I'm|I would be) (?:very |so |really |truly )?(?:excited|thrilled|delighted|eager|enthusiastic)\b/i,
    why: "stated enthusiasm reads as filler. Evidence of interest is more convincing than a claim of it.",
    weight: "strong",
  },
  {
    id: "opener-pleased-to-apply",
    pattern: /\b(?:I am|I'm) (?:pleased|honou?red|grateful) to (?:apply|submit)\b/i,
    why: "the same filler in a different register.",
    weight: "strong",
  },
];

/**
 * Vocabulary.
 *
 * Each of these is a word a person might use once and a model uses reliably.
 * Checked against both profiles' USER.md before inclusion: "streamline",
 * "optimise" and "scalable" were considered and LEFT OUT, because they appear in
 * verified blocks describing what the work actually was, and a rule that fires on
 * the Source of Truth is worse than no rule.
 */
const VOCABULARY: TellRule[] = [
  {
    id: "vocab-delve",
    pattern: /\bdelv(?:e|ed|ing)\b/i,
    why: 'the signature tell. Nobody writes "delve" in a cover letter.',
    weight: "strong",
  },
  {
    id: "vocab-leverage",
    // The verb only, and the distinction is not pedantry. An existing letter
    // reads "on using AI as leverage rather than as a substitute", which is the
    // noun, is precise, and is the sort of line worth keeping — the first
    // version of this rule rejected it, which is exactly the "a rule that fires
    // on good text gets switched off" failure this file warns about above.
    //
    // Inflected forms are unambiguously verbal. The bare form needs a marker in
    // front of it, so "leverage our platform" is caught and "as leverage" is not.
    pattern:
      /\bleverag(?:ed|es|ing)\b|\b(?:to|can|could|will|would|should|help(?:s|ed)?|I|we|they|you)\s+leverage\b/i,
    why: 'as a verb it almost always means "use". Say what was used.',
    weight: "strong",
  },
  {
    id: "vocab-passionate",
    pattern: /\b(?:passionate|passion) (?:about|for)\b/i,
    why: "an unbacked claim about a feeling, and the most common one in the genre.",
    weight: "strong",
  },
  {
    id: "vocab-proven-track-record",
    pattern: /\b(?:proven track record|wealth of experience|demonstrated ability to)\b/i,
    why: "resume boilerplate that asserts what the evidence should show.",
    weight: "strong",
  },
  {
    id: "vocab-hit-ground-running",
    pattern: /\b(?:hit the ground running|bring to the table|value[- ]add)\b/i,
    why: "an idiom that carries no information.",
    weight: "strong",
  },
  {
    id: "vocab-fast-paced-tapestry",
    pattern: /\b(?:in today's (?:fast[- ]paced|ever[- ]evolving|digital)|tapestry|testament to|treasure trove)\b/i,
    why: "stock model phrasing.",
    weight: "strong",
  },
  {
    id: "vocab-latinate-connectors",
    pattern: /(?:^|[.!?]\s+|\n)\s*(?:Furthermore|Moreover|Additionally|In conclusion|Consequently)\b/,
    why: "essay connectives. A letter of four paragraphs does not need signposting.",
    weight: "strong",
  },
  {
    id: "vocab-inflated-adjectives",
    pattern: /\b(?:cutting[- ]edge|state[- ]of[- ]the[- ]art|world[- ]class|best[- ]in[- ]class|unparalleled|myriad|plethora|meticulous(?:ly)?)\b/i,
    why: "superlatives the writer cannot back and the reader discounts.",
    weight: "strong",
  },
  {
    id: "vocab-seamless",
    pattern: /\bseamless(?:ly)?\b/i,
    why: "describes an outcome as effortless, which is never the interesting claim.",
    weight: "soft",
  },
  {
    id: "vocab-verbs-of-transformation",
    pattern: /\b(?:unlock|empower|harness|elevate|spearhead(?:ed|ing)?|navigat(?:e|ing) the complexit)/i,
    why: "marketing verbs. What was actually done is more specific and more credible.",
    weight: "soft",
  },
  {
    id: "vocab-align-resonate",
    pattern: /\b(?:aligns? (?:perfectly |closely |well )?with|resonate[sd]? with|deeply (?:committed|invested))\b/i,
    why: "asserts a fit rather than showing one.",
    weight: "soft",
  },
];

/**
 * Sentence shapes.
 *
 * Harder to notice than vocabulary and just as diagnostic, because a model
 * reaches for the same three rhetorical moves regardless of subject.
 */
const STRUCTURE: TellRule[] = [
  {
    id: "structure-not-only-but-also",
    // "but also" is only one of the shapes: "but I also", "but it also" and a
    // bare "but" continuing the clause are all the same construction. Allowing a
    // few words between "but" and "also" catches them; the first version matched
    // the two words adjacently and missed "Not only did I build it, but I also
    // maintained it", which is the canonical example.
    pattern: /\bnot (?:only|just)\b[^.!?]{0,120}?\bbut\b(?:\s+\w+){0,3}\s+(?:also|as well|rather)\b/i,
    why: "the most overused construction in generated prose.",
    weight: "strong",
  },
  {
    id: "structure-isnt-just-its",
    pattern: /\b(?:is|are|was|were|isn't|wasn't)\s+n[o']t\s+just\b[^.!?]{0,80}?[—-]\s*it(?:'s| is)\b/i,
    why: 'the "it\'s not X, it\'s Y" reveal. A letter is not an essay opening.',
    weight: "strong",
  },
  {
    id: "structure-confident-that",
    pattern: /\bI (?:am|'m) confident (?:that|in my)\b/i,
    why: "a claim about your own confidence, which the reader has no reason to weigh.",
    weight: "strong",
  },
  {
    id: "structure-would-be-privilege",
    pattern: /\b(?:it would be (?:a |an )?(?:privilege|honou?r|dream)|I would love the opportunity)\b/i,
    why: "over-warm closing. A plain offer to talk reads as more confident.",
    weight: "strong",
  },
  {
    id: "structure-em-dash-aside",
    // Whole words on both sides rather than single characters. The match is
    // printed back to the operator to find the sentence with, and "r — D" is not
    // something anybody can search a letter for.
    pattern: /\w+\s+[—–]\s+\w+/,
    why:
      "a spaced em dash used as an aside. Common in model prose and rare in a letter " +
      "somebody typed; a comma or a full stop usually reads better.",
    weight: "soft",
  },
];

/** The whole list, in the order a report should read. */
export const TELL_RULES: TellRule[] = [...OPENERS, ...VOCABULARY, ...STRUCTURE];

/**
 * Every tell in a piece of prose.
 *
 * Takes the text as one string because several rules span a sentence boundary,
 * and returns findings rather than a boolean because the caller has to be able to
 * print what it objected to. A rule reports once per text, not once per
 * occurrence: three "leveraged"s are one problem to fix and one line to read.
 */
export function findTells(text: string): Tell[] {
  const found: Tell[] = [];
  for (const rule of TELL_RULES) {
    const match = rule.pattern.exec(text);
    if (match === null) continue;
    found.push({
      rule_id: rule.id,
      matched: match[0].trim(),
      why: rule.why,
      weight: rule.weight,
    });
  }
  return found;
}

/** Only the tells a generator must refuse to emit. Soft ones are reported, not blocking. */
export function findBlockingTells(text: string): Tell[] {
  return findTells(text).filter((tell) => tell.weight === "strong");
}

/** One line per tell, for a console report or a validation message. */
export function describeTell(tell: Tell): string {
  return `"${tell.matched}" — ${tell.why}`;
}
