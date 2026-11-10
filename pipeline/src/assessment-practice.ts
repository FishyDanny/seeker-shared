/**
 * What kind of assessment an invitation names, and the publisher's own page for
 * practising it.
 *
 * Added 9 November 2026 (W15 of docs/seeker-combined-spec.md). Coached practice
 * on ability tests raised scores by d = 0.70, against 0.24 for practice alone
 * (Hausknecht et al. 2007, a meta-analysis), and 23 assessment emails had been
 * labelled by 18 October with nothing pointing at practice for any of them.
 * `prep-docs.ts` calls this for a reply of kind `assessment`.
 *
 * Two rules hold it to what the rest of step 9c is:
 *
 *   - **The format is read from the employer's own sentence**, the quote and
 *     subject the signal already carries, by fixed words. Nothing is inferred
 *     from the role, and an invitation that names no format is said to name
 *     none. It says nothing about the person.
 *   - **Every link is a fixed entry, written by a person and checked by hand**
 *     to be the publisher's own candidate practice or candidate help page,
 *     with the date it was checked. A publisher with no such page found is
 *     named and given no link: a guessed URL is worse than none, because it
 *     reads as the publisher's while being somebody's guess.
 *
 * Checked on 9 November 2026, each by fetching the page and reading it:
 *   SHL         https://www.shl.com/shldirect/en/practice-tests/  practice tests, by test type
 *   Criteria    https://www.criteriacorp.com/candidates/practice-tests  mini practice tests
 *   Arctic Shores https://www.arcticshores.com/candidate-guidance  candidate guidance, practice assessment
 *   Sova        https://www.sovaassessment.com/candidate-preparation-hub  practice test (SJT, video, ability)
 *   HireVue     https://www.hirevue.com/candidates  candidate tips and help centre (no practice test)
 *   HackerRank  https://www.hackerrank.com/interview/interview-preparation-kit  coding practice
 *   Codility    https://app.codility.com/programmers/  lessons and practice tasks
 *   CodeSignal  https://codesignal.com/blog/interview-prep/  assessment and interview preparation
 *
 * Tried on the same day and left out, none of them confirmed:
 *   Korn Ferry / Talent Q  (no candidate page found; two guessed paths answered 404)
 *   Aon / cut-e            (the old practice page now redirects to a corporate page)
 *   Cappfinity             (its candidate link goes to hub.preparationplus.com, whose page says only its title)
 *   Revelian               (not named on Criteria's practice page, so Criteria's link is not offered for it)
 *   Pymetrics / Harver     (no candidate page on harver.com; the guessed one answered 404)
 */

export type AssessmentFormat =
  | "numerical"
  | "verbal"
  | "logical"
  | "inductive"
  | "situational-judgement"
  | "coding"
  | "one-way-video"
  | "game-based";

export const FORMAT_LABELS: Record<AssessmentFormat, string> = {
  numerical: "numerical reasoning",
  verbal: "verbal reasoning",
  logical: "logical or deductive reasoning",
  inductive: "inductive or abstract reasoning",
  "situational-judgement": "situational judgement",
  coding: "a coding test",
  "one-way-video": "a one-way (recorded) video interview",
  "game-based": "a game-based assessment",
};

/**
 * A test word within three words after an ability word: "verbal reasoning",
 * "numerical and verbal tests", "logical ability assessment". Without it,
 * "strong verbal communication" or "the logical next step" would be read as a
 * test the email never named.
 */
const TEST_AFTER = String.raw`(?=(?:\W+\w+){0,3}?\W+(?:reasoning|tests?|ability|assessments?|comprehension|questions)\b)`;

/** The words that name each format in an invitation. Matched on word boundaries, ignoring case. */
const FORMAT_WORDS: Record<AssessmentFormat, RegExp> = {
  numerical: new RegExp(String.raw`\bnumerical\b${TEST_AFTER}|\bnumeracy\b`, "i"),
  verbal: new RegExp(String.raw`\bverbal\b${TEST_AFTER}`, "i"),
  logical: new RegExp(String.raw`\b(?:logical|deductive)\b${TEST_AFTER}`, "i"),
  inductive: /\binductive\b|\babstract reasoning\b|\bdiagrammatic\b/i,
  "situational-judgement": /\bsituational judge?ment\b|\bSJT\b/,
  coding: /\bcoding\b|\bprogramming (?:test|challenge|assessment)\b|\btechnical (?:test|challenge)\b|\bcode challenge\b/i,
  "one-way-video": /\bone[- ]way (?:video|interview)\b|\brecorded (?:video|interview)\b|\bvideo interview\b|\basynchronous (?:video|interview)\b/i,
  "game-based": /\bgame[- ]based\b|\bgamified\b/i,
};

export interface PracticePage {
  url: string;
  /** What the page is, in a few words, as it was found. */
  what: string;
  /** When a person read the page and confirmed it is the publisher's own. */
  confirmed: string;
}

export interface Publisher {
  id: string;
  name: string;
  words: RegExp;
  /** Formats the publisher runs, so an invitation naming a format and no publisher can list theirs. */
  formats: readonly AssessmentFormat[];
  /** Null when no page of the publisher's own could be confirmed. */
  practice: PracticePage | null;
}

export const PUBLISHERS: readonly Publisher[] = [
  {
    id: "shl",
    name: "SHL",
    words: /\bSHL\b/i,
    formats: ["numerical", "verbal", "logical", "inductive", "situational-judgement", "coding", "one-way-video"],
    practice: { url: "https://www.shl.com/shldirect/en/practice-tests/", what: "SHL's practice tests, by test type", confirmed: "2026-11-09" },
  },
  {
    id: "korn-ferry",
    name: "Korn Ferry (Talent Q)",
    words: /\bKorn ?Ferry\b|\bTalent ?Q\b/i,
    formats: ["numerical", "verbal", "logical", "inductive"],
    practice: null,
  },
  {
    id: "aon",
    name: "Aon (cut-e)",
    words: /\bAon\b|\bcut-e\b/i,
    formats: ["numerical", "verbal", "logical", "inductive", "game-based", "one-way-video"],
    practice: null,
  },
  {
    id: "criteria",
    name: "Criteria",
    words: /\bCriteria Corp\b|\bCriteria(?= (?:assessment|test|cognitive|aptitude))|\bCCAT\b|\bcriteriacorp\b/i,
    formats: ["numerical", "verbal", "logical"],
    practice: { url: "https://www.criteriacorp.com/candidates/practice-tests", what: "Criteria's mini practice tests", confirmed: "2026-11-09" },
  },
  {
    id: "revelian",
    name: "Revelian",
    words: /\bRevelian\b/i,
    formats: ["numerical", "verbal", "logical", "game-based"],
    practice: null,
  },
  {
    id: "cappfinity",
    name: "Cappfinity",
    words: /\bCappfinity\b|\bKoru\b/i,
    formats: ["numerical", "verbal", "situational-judgement", "one-way-video"],
    practice: null,
  },
  {
    id: "sova",
    name: "Sova",
    words: /\bSova\b/i,
    formats: ["numerical", "verbal", "logical", "situational-judgement", "one-way-video"],
    practice: {
      url: "https://www.sovaassessment.com/candidate-preparation-hub",
      what: "Sova's candidate preparation hub, with a practice test",
      confirmed: "2026-11-09",
    },
  },
  {
    id: "arctic-shores",
    name: "Arctic Shores",
    words: /\bArctic Shores\b/i,
    formats: ["game-based"],
    practice: {
      url: "https://www.arcticshores.com/candidate-guidance",
      what: "Arctic Shores' candidate guidance, which points to its practice assessment",
      confirmed: "2026-11-09",
    },
  },
  {
    id: "hirevue",
    name: "HireVue",
    words: /\bHire ?Vue\b/i,
    formats: ["one-way-video", "game-based"],
    practice: { url: "https://www.hirevue.com/candidates", what: "HireVue's candidate tips and help centre (no practice test)", confirmed: "2026-11-09" },
  },
  {
    id: "hackerrank",
    name: "HackerRank",
    words: /\bHacker ?Rank\b/i,
    formats: ["coding"],
    practice: {
      url: "https://www.hackerrank.com/interview/interview-preparation-kit",
      what: "HackerRank's interview preparation kit",
      confirmed: "2026-11-09",
    },
  },
  {
    id: "codility",
    name: "Codility",
    words: /\bCodility\b/i,
    formats: ["coding"],
    practice: { url: "https://app.codility.com/programmers/", what: "Codility's lessons and practice tasks", confirmed: "2026-11-09" },
  },
  {
    id: "codesignal",
    name: "CodeSignal",
    words: /\bCode ?Signal\b/i,
    formats: ["coding"],
    practice: { url: "https://codesignal.com/blog/interview-prep/", what: "CodeSignal's assessment and interview preparation", confirmed: "2026-11-09" },
  },
  {
    id: "pymetrics",
    name: "Pymetrics (Harver)",
    words: /\bpymetrics\b|\bHarver\b/i,
    formats: ["game-based"],
    practice: null,
  },
];

export interface AssessmentReading {
  formats: AssessmentFormat[];
  publishers: Publisher[];
}

/** The formats and publishers the employer's own words name, in the fixed order above. */
export function readAssessment(text: string): AssessmentReading {
  const formats = (Object.keys(FORMAT_WORDS) as AssessmentFormat[]).filter((f) => FORMAT_WORDS[f].test(text));
  const publishers = PUBLISHERS.filter((p) => p.words.test(text));
  return { formats, publishers };
}

/**
 * The practice section of a next-steps document, as markdown lines. Fixed text
 * and fixed links only: what the invitation named, and for each named
 * publisher its own page; for a format with no publisher named, every
 * publisher that runs it, each labelled as "if the test is theirs" rather than
 * asserted.
 */
export function practiceSection(reading: AssessmentReading): string[] {
  const out: string[] = ["## Practice for this assessment", ""];
  const named = reading.formats.map((f) => FORMAT_LABELS[f]);
  out.push(
    named.length === 0
      ? "The invitation does not say what kind of assessment it is. Look in the email or the platform's own instructions; the publishers' own practice pages are below."
      : `The invitation names ${named.join(", ")}.`,
  );
  if (reading.publishers.length > 0) out.push(`It names the publisher: ${reading.publishers.map((p) => p.name).join(", ")}.`);
  out.push("");
  out.push("Practise in timed sessions, on the device you will use, and record each attempt and result in the assessment record on the role page.");
  out.push("");

  const link = (p: Publisher, conditional: boolean): string => {
    const who = conditional ? `If the test is ${p.name}'s` : p.name;
    return p.practice === null
      ? `- ${who}: no practice page of their own has been checked, so none is linked. Look in the invitation for their instructions.`
      : `- ${who}: ${p.practice.url} (${p.practice.what})`;
  };

  if (reading.publishers.length > 0) {
    for (const p of reading.publishers) out.push(link(p, false));
  } else {
    const formats: readonly AssessmentFormat[] = reading.formats.length > 0 ? reading.formats : (Object.keys(FORMAT_WORDS) as AssessmentFormat[]);
    const candidates = PUBLISHERS.filter((p) => p.practice !== null && p.formats.some((f) => formats.includes(f)));
    for (const p of candidates) out.push(link(p, true));
    if (candidates.length === 0) out.push("- No publisher's own practice page for this format has been checked.");
  }
  out.push("");
  out.push("Do not use AI during the live test. Employers report it as the commonest misconduct and check for it.");
  out.push("");
  return out;
}
