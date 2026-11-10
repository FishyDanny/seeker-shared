// Cover letter templates, for the route where the model may choose but not write.
//
// ## The rule this exists to keep
//
// CLAUDE.md says there is deliberately no deterministic cover letter, and the
// reasoning is exact: turning a talking point into a sentence means writing "I
// took" where the block says "took", choosing connectives, and joining facts
// into sentences — which is composing prose about somebody's experience, and
// being structurally incapable of that is what makes the unattended paths safe.
//
// That reasoning was about code assembling a letter with no judgement anywhere.
// It is not an argument that a letter must be written from nothing by a large
// model; it is an argument that whatever produces the sentence must not be
// making claims up. There is a third arrangement, and this is it:
//
//   **the sentences are written here, once, by a person, and they say nothing
//   about any candidate; a model chooses which of the person's own recorded
//   sentences goes into each gap.**
//
// Every word that reaches an employer is therefore either fixed scaffolding
// written into this file, or a span copied character-for-character out of that
// person's USER.md or out of the advertisement. `fillTemplate` verifies the
// second kind against its source and drops anything that is not verbatim. A
// small model on the local router cannot fabricate through this, because it is
// never asked for a sentence — the failure available to it is choosing a
// slightly worse quote, and that produces a plainer letter rather than a false
// one.
//
// The letter is plainer than one Claude writes. That is stated on the AI page
// where somebody chooses, rather than discovered later from a thin letter.
//
// ## Why there are several per shape
//
// One template per shape would mean every letter this install has ever sent
// shares its sentence structure, and an employer who receives two of them can
// see it. So each shape carries several openings and several closings, chosen by
// the id of the ad — stable, so regenerating a letter does not reshuffle it, and
// spread, so two letters written the same night differ.
//
// ## What is NOT here
//
// No template says anything about the candidate. Not "I have strong
// experience", not "my background aligns" — those are claims, and a claim in a
// shared file is a claim asserted on every letter by every person using this
// install. This is stricter than the rule for `resume-variants/`, which are at
// least written from one profile's Source of Truth, and it is the same rule
// `letter-shapes.ts` already states about itself.

/**
 * A sentence the model may choose, offered by reference rather than by text.
 *
 * The first design asked for the text and checked it was verbatim. That is the
 * right check and it worked — measured against the live router on a real
 * profile, it rejected every single quote, because a small model asked to copy a
 * sentence rewrites it. Correct, and the letter came out as bare scaffolding.
 *
 * So the model is not asked to transcribe anything. It is handed a numbered list
 * and returns a number. There is nothing to paraphrase, and the sentence that
 * reaches the page is the one out of the file, byte for byte, by construction.
 *
 * The verbatim check is still here and still runs, for a caller that supplies
 * text — the provider route can, and a backstop that costs nothing stays.
 */
export interface Quotable {
  /** `B3`, `A7`. What the model returns. */
  ref: string;
  text: string;
  /** The block it came from, or undefined for a phrase from the ad. */
  block_id?: string;
}

/** What the model returned for one slot: a reference, or text to be checked. */
export interface Quote {
  /** A `ref` from the offered list. Preferred, and unfalsifiable. */
  ref?: string;
  /** Raw text, checked character-for-character against its source before use. */
  text?: string;
  /** Where raw text must appear: a block, or the ad. */
  from?: "block" | "ad";
  /** Which block, when `from` is "block". */
  block_id?: string;
}

/**
 * Number every sentence a letter could quote.
 *
 * Block sentences come from `metrics`, which `profile-index.ts` has already
 * filtered to the citable, verified ones — so nothing in this list is a sentence
 * that was not already cleared for use in a document.
 *
 * Ad phrases are the requirement TERMS `extractRequirements` already reads out
 * of the body — short noun phrases, which is what the templates are written
 * around. Capped, because the model has to be able to read the list.
 */
export function quotableFrom(
  blocks: Array<{ id: string; metrics: string[] }>,
  adTerms: string[],
): { fromBlocks: Quotable[]; fromAd: Quotable[] } {
  const fromBlocks: Quotable[] = [];
  for (const block of blocks) {
    // Metric sentences only. A `Role:` line was in this list at first and it
    // produced "I am applying for X at Y. UNSW Capstone Project — Roster
    // Management System (Sep 2025 - Dec 2025)" — a title where the template
    // expects a sentence. Every slot in every template reads as prose, so only
    // things that are already sentences may fill one.
    for (const sentence of block.metrics) {
      const text = sentence.trim();
      if (text.length < 20) continue;
      fromBlocks.push({ ref: `B${String(fromBlocks.length + 1)}`, text, block_id: block.id });
    }
  }
  const fromAd: Quotable[] = [];
  const seen = new Set<string>();
  for (const term of adTerms) {
    // Short requirement TERMS, not sentences off the page. The templates say
    // things like "The ad asks for {x}" and "I have not done {x}", which only
    // reads if x is a noun phrase. Feeding whole sentences in produced "I have
    // not done We use PostgreSQL, but any RDBMS background is fine. in a paid
    // role." — every word of it verbatim, and unreadable.
    const text = term.trim().replace(/\s+/g, " ");
    if (text.length < 3 || text.length > 60) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fromAd.push({ ref: `A${String(fromAd.length + 1)}`, text });
    if (fromAd.length >= 40) break;
  }
  return { fromBlocks, fromAd };
}

/**
 * One paragraph of a template.
 *
 * `lead` and `tail` are fixed scaffolding. `slot` names which chosen quote goes
 * between them. A paragraph whose quote does not verify renders as `lead` and
 * `tail` joined, which is a shorter honest sentence rather than a gap.
 */
export interface TemplateParagraph {
  lead: string;
  slot: string;
  tail: string;
  /**
   * Rendered instead when the slot has no verified quote.
   *
   * Present on every paragraph that would read as a non-sentence without its
   * quote. Absent means lead + tail already read correctly on their own.
   */
  withoutQuote?: string;
}

export interface LetterTemplate {
  id: string;
  /** Which `letter-shapes.ts` shape this fills. Slot count must match. */
  shape: string;
  paragraphs: TemplateParagraph[];
}

/**
 * The named gaps every template draws on.
 *
 * Stated once so a caller building the request can describe them to the model
 * without each template restating what "strongest_evidence" means.
 *
 * `gap` and `unpaid_context` went on 16 October 2026 with the templates that
 * used them: "What I have not done is {gap}" and "Most of what I can point at
 * is study and unpaid work rather than a job" were a gap statement the letter
 * door has refused since 1 October and a sentence about the candidate in a
 * shared file. Every letter this route built was refused at the door for the
 * first, and "From my record:" (the pipeline's own word, refused since 29
 * September) opened most of them.
 */
export const SLOT_MEANING: Record<string, string> = {
  ad_central_requirement: "the A-reference stating the ad's single most important requirement",
  ad_second_requirement: "an A-reference stating a second, different requirement",
  strongest_evidence:
    "the B-reference whose sentence most directly answers the ad's central requirement",
  second_evidence: "a B-reference from a DIFFERENT entry, answering a different requirement",
  third_evidence: "a B-reference from a third entry, or omit it if there is no useful third",
  standing_fact: "the B-reference that states a qualification or the current role",
  transfer_context: "the B-reference naming the industry or setting the work was done in",
};

/**
 * Every quote is introduced, and none is spliced into the middle of a sentence.
 *
 * This is a hard rule for every template below, and it was learned from output.
 * A block's metric sentences are written as resume bullets — "migrated the
 * backend off Supabase", "builds internal tooling" — so they carry no subject,
 * start in lower case, and are in whatever tense the person wrote. Dropping one
 * after a full stop produced:
 *
 *   "I am applying for Software Developer at Example Insurance Partners Pty Ltd.
 *    builds internal tooling and outward-facing platforms..."
 *
 * Every word of that is verbatim and it is unreadable. The fix is NOT to tidy
 * the quote — that is the one thing this whole arrangement exists never to do.
 * It is to introduce it with a colon, so a bullet fragment reads as what it
 * actually is: something quoted out of a record.
 *
 * Every close is a plain offer to talk and says nothing about the candidate,
 * and none names what the ad asks for that the record lacks (16 October 2026).
 */
const DIRECT_MATCH: LetterTemplate[] = [
  {
    id: "direct-a",
    shape: "direct-match",
    paragraphs: [
      {
        lead: "I am applying for the {role_title} role at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I am applying for the {role_title} role at {company}.",
      },
      {
        lead: "The ad asks for {ad_central_requirement}. What I have done towards it: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote:
          "The ad asks for {ad_central_requirement}. My resume sets out the work that bears on it.",
      },
      {
        lead: "On {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume covers {ad_second_requirement} in more detail.",
      },
      {
        lead: "",
        slot: "",
        tail: "Thank you for considering my application. I am happy to talk through any of this.",
      },
    ],
  },
  {
    id: "direct-b",
    shape: "direct-match",
    paragraphs: [
      {
        lead: "This is an application for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "This is an application for {role_title} at {company}.",
      },
      {
        lead: "Where I have done {ad_central_requirement}: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote: "My resume sets out the work that bears on {ad_central_requirement}.",
      },
      {
        lead: "And on {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "It covers {ad_second_requirement} as well.",
      },
      {
        lead: "",
        slot: "",
        tail: "If this is worth a conversation, I would be glad to have one. Thank you for reading my application.",
      },
    ],
  },
  {
    id: "direct-c",
    shape: "direct-match",
    paragraphs: [
      {
        lead: "I would like to be considered for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I would like to be considered for {role_title} at {company}.",
      },
      {
        lead:
          "The requirement I can speak to most directly is {ad_central_requirement}. What I have done: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote:
          "The requirement I can speak to most directly is {ad_central_requirement}; my resume says where.",
      },
      {
        lead: "Separately, on {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume covers {ad_second_requirement} separately.",
      },
      {
        lead: "",
        slot: "",
        tail: "I am available to talk about any of it, and thank you for your time.",
      },
    ],
  },
];

const TRANSFERABLE: LetterTemplate[] = [
  {
    id: "transfer-a",
    shape: "transferable",
    paragraphs: [
      {
        lead: "I am applying for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I am applying for {role_title} at {company}.",
      },
      {
        lead: "Where the work was done: ",
        slot: "transfer_context",
        tail: "",
        withoutQuote: "My resume sets out where the work was done.",
      },
      {
        lead: "The part that carries over is {ad_central_requirement}. What I have done: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote:
          "The part that carries over is {ad_central_requirement}, and my resume shows where.",
      },
      {
        lead: "On {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume covers {ad_second_requirement}.",
      },
      {
        lead: "",
        slot: "",
        tail: "I am happy to talk about how much of this carries over. Thank you for considering my application.",
      },
    ],
  },
  {
    id: "transfer-b",
    shape: "transferable",
    paragraphs: [
      {
        lead: "This is an application for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "This is an application for {role_title} at {company}.",
      },
      {
        lead: "The setting of the work: ",
        slot: "transfer_context",
        tail: "",
        withoutQuote: "My resume sets out the setting of the work.",
      },
      {
        lead: "The ad asks for {ad_central_requirement}. What I have done: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote: "The ad asks for {ad_central_requirement}; my resume sets out the work that bears on it.",
      },
      {
        lead: "On {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume covers the {ad_second_requirement} part.",
      },
      {
        lead: "",
        slot: "",
        tail: "If the overlap is worth testing, I would be glad to talk. Thank you for your time.",
      },
    ],
  },
];

const EARLY_CAREER: LetterTemplate[] = [
  {
    id: "early-a",
    shape: "early-career",
    paragraphs: [
      {
        lead: "I am applying for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I am applying for {role_title} at {company}.",
      },
      {
        lead: "On {ad_central_requirement}: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote: "My resume sets out the work that bears on {ad_central_requirement}.",
      },
      {
        lead: "And on {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume also covers {ad_second_requirement}.",
      },
      {
        lead: "",
        slot: "",
        tail: "Thank you for considering my application. I am available to talk about any of it.",
      },
    ],
  },
  {
    id: "early-b",
    shape: "early-career",
    paragraphs: [
      {
        lead: "I would like to be considered for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I would like to be considered for {role_title} at {company}.",
      },
      {
        lead: "The ad asks for {ad_central_requirement}, and the nearest work to it is this: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote:
          "The ad asks for {ad_central_requirement}; my resume sets out the nearest work to it.",
      },
      {
        lead: "On {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "My resume covers {ad_second_requirement} as well.",
      },
      {
        lead: "",
        slot: "",
        tail: "If this is worth a conversation, I would be glad to have one. Thank you for reading my application.",
      },
    ],
  },
];

const GAP_FORWARD: LetterTemplate[] = [
  {
    id: "gap-a",
    shape: "gap-forward",
    paragraphs: [
      {
        lead: "I am applying for {role_title} at {company}. In brief: ",
        slot: "standing_fact",
        tail: "",
        withoutQuote: "I am applying for {role_title} at {company}.",
      },
      {
        lead: "On {ad_central_requirement}, the nearest work is this: ",
        slot: "strongest_evidence",
        tail: "",
        withoutQuote: "My resume sets out the nearest work to {ad_central_requirement}.",
      },
      {
        lead: "On {ad_second_requirement}: ",
        slot: "second_evidence",
        tail: "",
        withoutQuote: "It also covers {ad_second_requirement}.",
      },
      {
        lead: "Also relevant: ",
        slot: "third_evidence",
        tail: " Thank you for considering my application; I am happy to talk through any of it.",
        withoutQuote: "Thank you for considering my application; I am happy to talk through any of it.",
      },
    ],
  },
];

export const LETTER_TEMPLATES_BY_SHAPE: Record<string, LetterTemplate[]> = {
  "direct-match": DIRECT_MATCH,
  transferable: TRANSFERABLE,
  "early-career": EARLY_CAREER,
  "gap-forward": GAP_FORWARD,
};

/**
 * Pick a template for one ad, stably.
 *
 * Keyed on the ad id so that regenerating a letter produces the same one — a
 * letter that changes shape on every run is one nobody can review — and spread
 * across the available templates so two letters written the same night do not
 * share a sentence structure.
 */
export function chooseTemplate(shape: string, adId: string): LetterTemplate | null {
  const family = LETTER_TEMPLATES_BY_SHAPE[shape];
  if (family === undefined || family.length === 0) return null;
  let hash = 0;
  for (let i = 0; i < adId.length; i += 1) hash = (hash * 31 + adId.charCodeAt(i)) >>> 0;
  return family[hash % family.length] ?? null;
}

/** Collapse the whitespace a missing quote leaves behind. */
function tidy(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
}

export interface FillResult {
  paragraphs: string[];
  /** Slots whose quote could not be verified, and were therefore not used. */
  rejected: Array<{ slot: string; reason: string }>;
  /** Block ids of every quote that WAS used. The letter's audit trail. */
  cited: string[];
}

/**
 * Render a template from chosen quotes, using only what verifies.
 *
 * This is the whole safety argument in one function. A quote is used if and only
 * if it appears character for character in the source it claims to come from.
 * Anything else is dropped and named — never corrected, never approximated,
 * never used with a caveat. `draft-blocks.ts` already takes this position about
 * evidence lines and states why: a paraphrase presented as a quote is worse than
 * no quote, because it reads as confirmation while being the model's own
 * sentence.
 *
 * @param sources what each `from` means: the ad body, and each block's text.
 */
export function fillTemplate(
  template: LetterTemplate,
  quotes: Record<string, Quote | undefined>,
  literals: Record<string, string>,
  sources: { ad: string; blocks: Map<string, string>; offered?: Quotable[] },
): FillResult {
  const rejected: FillResult["rejected"] = [];
  const cited = new Set<string>();
  const byRef = new Map((sources.offered ?? []).map((q) => [q.ref.toUpperCase(), q]));

  const verified = new Map<string, string>();
  for (const [slot, quote] of Object.entries(quotes)) {
    if (quote === undefined) continue;

    // A reference first. Nothing to verify, because the text never left this
    // process: the model picked a number out of a list this function built.
    const ref = (quote.ref ?? "").trim().toUpperCase();
    if (ref !== "") {
      const found = byRef.get(ref);
      if (found === undefined) {
        rejected.push({ slot, reason: `chose ${ref}, which is not on the list it was given` });
        continue;
      }
      verified.set(slot, found.text);
      if (found.block_id !== undefined) cited.add(found.block_id);
      continue;
    }

    // Raw text, checked. The provider route can supply it, and a model that
    // ignores the reference scheme and answers with a sentence anyway still gets
    // the honest treatment rather than a silent pass.
    const text = (quote.text ?? "").trim();
    if (text === "") continue;
    if (quote.from === "ad") {
      if (!sources.ad.includes(text)) {
        rejected.push({ slot, reason: "not present verbatim in the advertisement" });
        continue;
      }
      verified.set(slot, text);
      continue;
    }
    const blockText = quote.block_id === undefined ? undefined : sources.blocks.get(quote.block_id);
    if (blockText === undefined) {
      rejected.push({ slot, reason: `cites ${quote.block_id ?? "no block"}, which is not available` });
      continue;
    }
    if (!blockText.includes(text)) {
      rejected.push({ slot, reason: `not present verbatim in ${quote.block_id ?? "the block"}` });
      continue;
    }
    verified.set(slot, text);
    if (quote.block_id !== undefined) cited.add(quote.block_id);
  }

  const substitute = (text: string): string =>
    text.replace(/\{([a-z_]+)\}/g, (_whole, key: string) => literals[key] ?? verified.get(key) ?? "");

  const paragraphs = template.paragraphs.map((paragraph) => {
    const quote = paragraph.slot === "" ? "" : (verified.get(paragraph.slot) ?? "");
    if (paragraph.slot !== "" && quote === "" && paragraph.withoutQuote !== undefined) {
      return tidy(substitute(paragraph.withoutQuote));
    }
    return tidy(substitute(`${paragraph.lead}${quote}${paragraph.tail}`));
  });

  return { paragraphs, rejected, cited: [...cited] };
}
