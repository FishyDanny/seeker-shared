// Sorting a pile of uploaded documents into what each one is.
//
// Somebody setting up has a folder: a resume, maybe two, a transcript, a couple
// of reference letters, an award, a note with a referral contact in it. Asking
// them to tell us which is which, one at a time, is a form; the useful thing is
// to take the pile and say what we think we got.
//
// ## What this decides, and what it very deliberately does not
//
// It decides **what kind of document each file is**, and nothing else. It does
// not read facts out of them, does not fill anything in, and does not write to
// USER.md — `sot-append.ts` remains the only writer, reached only by a person
// pressing Add on text they have read. CLAUDE.md is explicit that a wizard
// filling in somebody's history would be composing claims about their life, and
// a classifier that quietly promoted itself into an extractor would be exactly
// that with an extra step.
//
// So the output is a label and a reason, and the reason is a phrase found in
// their document. A label somebody can see the evidence for is one they can
// correct; a label with no evidence is one they have to take on trust.
//
// ## Why this is not a model call
//
// It runs on every upload, on a Pi, and the answer feeds a screen somebody is
// waiting on. More importantly a wrong label here costs nothing — the person
// sees it and the documents are all listed either way — so the accuracy a model
// would buy is not worth the failure modes it brings: a step that needs a key,
// or a router, or a network, to tell a transcript from a resume.
//
// Every rule below is a phrase that appears in the document itself. That makes a
// wrong answer explainable, which is the property that matters when it is wrong.

export type DocumentKind =
  | "resume"
  | "transcript"
  | "reference"
  | "award"
  | "referral"
  | "cover-letter"
  | "other";

export interface Triaged {
  name: string;
  kind: DocumentKind;
  /** The phrase in the document that decided it, or "" for a guess from the name. */
  because: string;
  /** What this kind is useful for, in words, for the panel. */
  useful: string;
}

interface Rule {
  kind: DocumentKind;
  useful: string;
  /** Phrases in the text. First match wins, so order is a decision. */
  phrases: RegExp[];
  /** Phrases in the filename, which is weaker and only consulted after the text. */
  named: RegExp[];
}

/**
 * The rules, most specific first.
 *
 * Order is load-bearing in one direction: a reference letter and a cover letter
 * share most of their vocabulary — both are addressed to somebody, both praise
 * a person — and the thing that separates them is who is being written about.
 * "I am writing to recommend" appears only in the first, so it is tested first
 * and a cover letter is only reached by not being one.
 */
const RULES: Rule[] = [
  {
    kind: "transcript",
    useful: "your subjects and results, for education entries",
    phrases: [
      /academic transcript/i,
      /statement of (?:academic )?results/i,
      /\bwam\b|weighted average mark/i,
      /\bgrade point average\b|\bgpa\b/i,
      /\bunit of study\b|\bcourse code\b/i,
    ],
    named: [/transcript|results|academic/i],
  },
  {
    kind: "reference",
    useful: "who will vouch for you, and what they said",
    phrases: [
      /(?:writing|write) to (?:recommend|endorse)/i,
      /letter of (?:recommendation|reference)/i,
      /it is my pleasure to recommend/i,
      /\bin (?:his|her|their) (?:time|role) (?:with|at) (?:us|our)/i,
    ],
    named: [/reference|recommendation|referee/i],
  },
  {
    kind: "award",
    useful: "an achievement worth an entry of its own",
    phrases: [
      /certificate of (?:achievement|excellence|completion)/i,
      /is (?:hereby )?awarded/i,
      /\bdean'?s (?:list|award)\b/i,
      /\bscholarship\b.*\bawarded\b|\bawarded\b.*\bscholarship\b/i,
      /in recognition of/i,
    ],
    named: [/award|certificate|prize|scholarship|honour|honor/i],
  },
  {
    kind: "referral",
    useful: "somebody who can put your name forward",
    phrases: [
      /happy to refer you/i,
      /referral (?:code|link|program)/i,
      /\bemployee referral\b/i,
    ],
    named: [/referral|intro|contact/i],
  },
  {
    kind: "cover-letter",
    useful: "how you write about yourself, for tone",
    phrases: [
      /dear (?:hiring|recruitment|sir|madam|team)/i,
      /i am (?:writing to )?(?:apply|applying) for/i,
      /\bposition of\b.*\badvertised\b/i,
    ],
    named: [/cover.?letter|application.?letter/i],
  },
  {
    kind: "resume",
    useful: "your roles and what you did in them — the main source for entries",
    phrases: [
      /\bcurriculum vitae\b|\bresum[eé]\b/i,
      /\b(?:work|professional|employment) (?:experience|history)\b/i,
      /\bkey (?:skills|achievements)\b/i,
      /\btechnical skills\b/i,
    ],
    named: [/resume|cv\b|curriculum/i],
  },
];

/**
 * What one document appears to be.
 *
 * Text first, filename only as a fallback. A filename is what somebody's phone
 * called a download, and deciding from it alone would label `document(3).pdf` by
 * coin flip — so a match there is reported with no quoted reason, which is how
 * the panel knows to show it as the weaker answer it is.
 */
export function triageOne(name: string, text: string | null): Triaged {
  const body = (text ?? "").slice(0, 20_000);

  for (const rule of RULES) {
    for (const phrase of rule.phrases) {
      const hit = phrase.exec(body);
      if (hit) {
        return {
          name,
          kind: rule.kind,
          // The matched phrase, with a little of what surrounds it, so somebody
          // can see the sentence rather than a regex's opinion of it.
          because: context(body, hit.index, hit[0].length),
          useful: rule.useful,
        };
      }
    }
  }

  for (const rule of RULES) {
    if (rule.named.some((p) => p.test(name))) {
      return { name, kind: rule.kind, because: "", useful: rule.useful };
    }
  }

  return {
    name,
    kind: "other",
    because: "",
    useful: "kept for you to read — nothing is written from it on its own",
  };
}

/** A short window around a match, tidied onto one line. */
function context(body: string, at: number, length: number): string {
  const from = Math.max(0, at - 30);
  const to = Math.min(body.length, at + length + 40);
  return `${from > 0 ? "…" : ""}${body.slice(from, to).replace(/\s+/g, " ").trim()}${
    to < body.length ? "…" : ""
  }`;
}

export function triageAll(
  uploads: Array<{ name: string; text?: string | null }>,
): Triaged[] {
  return uploads.map((u) => triageOne(u.name, u.text ?? null));
}
