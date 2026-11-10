// Roles that only certain people may apply for.
//
// Identified positions, special measures, and programmes reserved for a group.
// They score 96 to 97 against a well-matched profile, because the scorer is
// doing its job — the technical requirements do match. They are also roles the
// candidate cannot honestly apply to, and every document generated for one is a
// document that cannot be sent.
//
// Worse, they sit at the very top of the ranking. They are the first thing on
// the board every morning and they crowd out roles that can be applied to.
//
// ## Why this is a guardrail and not a filter preference
//
// Nothing else in the system reads the eligibility statement as a requirement.
// `gap_analysis` lists technical gaps and says nothing about the one that
// matters, so the evaluation reads as a strong match with no reservations. The
// letter argues a case for a candidate who does not meet the single
// non-negotiable condition.
//
// ## Written from real ads, and the corpus is why it is narrow
//
// Measured across 2188 scraped ads:
//
//   195  mention "Aboriginal and Torres Strait Islander"
//    69  mention "Indigenous"
//    38  mention "First Nations"
//     4  say "identified position"
//
// Nearly all of the 195 are ordinary encouragement — "we encourage applications
// from Aboriginal and Torres Strait Islander people" — on roles anybody may
// apply for. A detector that fired on the mention would hide 190-odd perfectly
// applicable jobs, which is far worse than the problem it set out to solve: an
// over-flagged role is invisible, an under-flagged one is merely at the top of a
// list where a person can see it.
//
// So this matches the **restriction**, never the group. The phrasings below are
// taken verbatim from ads in the corpus:
//
//   "This vacancy is open only to Aboriginal and Torres Strait Islander applicants"
//   "This role is open to Aboriginal and Torres Strait Islander people only"
//   "This is an identified position under Section 14(d) of the Anti-Discrimination Act 1977 (NSW)"
//
// Adding a pattern means finding it in a real ad first. A pattern written from
// imagination matches nothing, and matching nothing is indistinguishable from
// there being no restricted roles.

export interface RestrictionFinding {
  /**
   * Which phrasing matched, for the dashboard to group by and for a person
   * auditing the detector to see what it is keying on.
   */
  rule: string;
  /**
   * The sentence from the ad, verbatim.
   *
   * Load-bearing, exactly as it is for email signals. On the first live run of
   * the mail classifier, two messages saying an advertisement had closed were
   * classified as rejections, and the quote is what made that visible at a
   * glance. The same applies here: this detector will get something wrong, and
   * the quote is how anybody notices.
   */
  evidence: string;
}

interface Rule {
  name: string;
  pattern: RegExp;
  /**
   * Whether this construction is enough on its own.
   *
   * "Identified position" and "special measure" are terms of art in Australian
   * employment law and mean this specifically. A bare "open to X only" is not:
   * it is also how an ad says the client cannot sponsor a visa, or that it wants
   * somebody who has used a particular product. Those constructions have to name
   * a group as well.
   */
  needsGroup: boolean;
  /**
   * A shape that looks like this rule and is not a restriction, checked on the
   * matched sentence. Where a rule's own pattern cannot say "but not an
   * employee programme" without becoming unreadable, this says it beside it.
   */
  unless?: RegExp;
}

/**
 * A programme an employer runs for its staff, named in a benefits paragraph.
 *
 * "Our mentoring program is designed for women in engineering" is a programme
 * for women, and it is not the role: the role is whatever the ad is for, and
 * this sentence is about what comes with it. The programme nouns that only
 * ever describe such a thing are listed; "graduate program" and "intake" are
 * deliberately not, because those are what a reserved role belongs to.
 */
const EMPLOYEE_PROGRAMME =
  /\b(?:mentor(?:ing|ship)|networking|network|wellbeing|well-being|sponsorship|employee\s+resource|support|allyship|leadership\s+development|peer)\s+(?:program(?:me)?|initiative|group|circle|network)\b/i;

/**
 * Attributes a role can be reserved for.
 *
 * Only consulted alongside a restricting construction, never on its own. This is
 * the list that makes "open to X only" mean a reserved role rather than a
 * requirement, and getting it wrong in the permissive direction costs one wasted
 * document while getting it wrong the other way hides a job.
 *
 * **Work rights are deliberately absent.** "Open to citizens and permanent
 * residents only" is a restriction and is not this one: it is an ordinary
 * eligibility condition that most candidates either meet or do not, USER.md
 * records the answer, and the application form asks about it directly. Treating
 * it as a reserved role would have hidden a Senior Product Designer ad from
 * somebody who is an Australian citizen — which the corpus caught on the first
 * run of this detector.
 */
const GROUP_WORDS =
  String.raw`aboriginal|torres\s+strait|first\s+nations|indigenous|wom[ae]n(?:-identifying)?|females?(?:-identifying)?|non-binary|people\s+with\s+(?:a\s+)?disabilit(?:y|ies)|disabilit(?:y|ies)|neurodiverg\w*|veterans?`;

const GROUPS = new RegExp(String.raw`\b(?:${GROUP_WORDS})\b`, "i");

/**
 * Phrasings that restrict who may apply.
 *
 * Each is anchored on the restricting construction rather than on the group, so
 * that mentioning a group never triggers one.
 */
const RESTRICTIONS: Rule[] = [
  {
    name: "open-only-to",
    // "This vacancy is open only to Aboriginal and Torres Strait Islander applicants"
    pattern: /\b(?:this|the)\s+(?:vacancy|role|position|opportunity|programme|program)\s+is\s+open\s+only\s+to\b/i,
    needsGroup: true,
  },
  {
    name: "open-to-x-only",
    // "This role is open to Aboriginal and Torres Strait Islander people only"
    pattern: /\b(?:this|the)\s+(?:vacancy|role|position|opportunity|programme|program)\s+is\s+open\s+to\b[^.!?]{0,90}\bonly\b/i,
    needsGroup: true,
  },
  {
    name: "identified-position",
    // "This is an identified position under Section 14(d) of the Anti-Discrimination Act"
    pattern: /\bidentified\s+(?:position|role|vacancy)\b/i,
    needsGroup: false,
  },
  {
    name: "special-measure",
    pattern: /\b(?:special|affirmative)\s+measure\b/i,
    needsGroup: false,
  },
  {
    name: "statutory-exemption",
    pattern: /\bexempt(?:ion)?\s+under\s+section\s+\d+/i,
    needsGroup: true,
  },
  {
    name: "only-applications-from",
    pattern: /\bonly\s+applications?\s+from\b[^.!?]{0,90}\b(?:will\s+be\s+considered|are\s+invited)\b/i,
    needsGroup: true,
  },
  // ## Programmes described as being for a group
  //
  // FDM Group's "Project Grace: Software Development Graduate Program" is a
  // programme for women. Its ad says so as a statement of purpose rather than
  // as an eligibility rule:
  //
  //   "Project Grace encourages more women to explore and succeed in technology careers"
  //
  // None of the rules above key on that shape, so the autopilot considered it
  // three times and only the pronoun question, which NEVER_MATCH holds back,
  // stopped it. The four rules below match the programme being *for* the group,
  // never the employer encouraging the group: "we encourage women to apply" has
  // no programme noun as its subject and ENCOURAGEMENT below also catches
  // "encourages ... to apply" on its own.
  {
    name: "programme-brings-group-into-careers",
    // "<Programme> encourages more women to explore and succeed in technology
    // careers": a programme noun, a purpose verb, the group, then "to" or
    // "into" a career, an industry, a field. The trailing career noun is what
    // keeps "our Women in Tech program supports women through mentoring" -- an
    // employee network mentioned in a benefits paragraph -- unflagged.
    pattern: new RegExp(
      String.raw`\b(?:program(?:me)?|initiative|project|pathway|academy|cohort|intake|scholarship|traineeship|cadetship|internship)\b[^.!?]{0,60}?` +
        String.raw`\b(?:encourag(?:es|ing)|support(?:s|ing)?|help(?:s|ing)?|enabl(?:es|ing)|empower(?:s|ing)?|bring(?:s|ing)?|get(?:s|ting)?|attract(?:s|ing)?|aims?\s+to\s+\w+|designed\s+to\s+\w+|exists\s+to\s+\w+)\s+` +
        String.raw`(?:more\s+)?(?:${GROUP_WORDS})\b[^.!?]{0,40}?\b(?:to|into)\b[^.!?]{0,60}?\b(?:careers?|technolog\w*|tech|stem|industry|profession\w*|workforce|engineering|software|roles?|sector)\b`,
      "i",
    ),
    needsGroup: true,
  },
  {
    name: "programme-for-group",
    // "This programme is designed for women ..." and "Project Grace is a
    // programme for women ...". The demonstrative or the "is a" is what
    // separates a programme the role belongs to from a mentoring programme
    // the employer happens to run.
    pattern: new RegExp(
      String.raw`(?:\b(?:this|the|our)\s+(?:[\w-]+\s+){0,2}(?:program(?:me)?|initiative|pathway|cohort|intake|academy|traineeship|internship)\s+is\s+` +
        String.raw`|\bis\s+an?\s+(?:[\w-]+\s+){0,3}(?:program(?:me)?|initiative|pathway|cohort|intake|academy|traineeship|internship)\s+)` +
        String.raw`(?:designed\s+|intended\s+|created\s+|built\s+|reserved\s+)?(?:exclusively\s+|solely\s+|specifically\s+)?for\s+` +
        String.raw`(?:(?:young|early[- ]career|aspiring|talented|emerging)\s+)?(?:${GROUP_WORDS})\b`,
      "i",
    ),
    needsGroup: true,
    // "Our mentoring program is designed for women in engineering" -- a
    // benefit, not the role. Found on review, 26 September 2026.
    unless: EMPLOYEE_PROGRAMME,
  },
  {
    name: "group-only",
    // "women-only", "female-only intake", "for women only".
    pattern: new RegExp(
      String.raw`\b(?:${GROUP_WORDS})[- ]only\b|\b(?:for|to)\s+(?:${GROUP_WORDS})\s+only\b`,
      "i",
    ),
    needsGroup: true,
    // "access to women-only networking events" is a benefit; the restriction
    // this rule is for is a women-only intake or stream. Found on review, 26
    // September 2026.
    unless: /[- ]only\s+(?:networking\s+)?(?:events?|network\w*|groups?|spaces?|sessions?|communit\w*|forums?|meetups?|circles?|workshops?)\b/i,
  },
  {
    name: "must-identify-as",
    // "Applicants must identify as a woman", "open to those who identify as
    // Aboriginal or Torres Strait Islander", "Eligibility Criteria: Identify as
    // Aboriginal and/or Torres Strait Islander" (Maxima Group Training, First
    // Nations Information Technology Traineeship). Self-identification as an
    // entry condition, which is a restriction whatever the group.
    //
    // The bare "people who identify as" was here until 26 September 2026 and
    // was wrong: on the workstation's 3,505 evaluations it flagged four roles,
    // and three were diversity statements -- "we welcome people of all
    // backgrounds, including ... those who identify as Aboriginal", "people who
    // identify as LGBTQ+", an employee-assistance line "for people who identify
    // as Aboriginal". Self-identification is a restriction only when the
    // sentence makes it a condition of applying, so the construction has to be
    // there: "open to", "reserved for", "must", or an eligibility heading.
    pattern: new RegExp(
      String.raw`\b(?:must|need\s+to|should|required\s+to)\s+identify\s+as\b` +
        String.raw`|\b(?:open|available)\s+(?:only\s+)?to\s+(?:applicants?|candidates?|people|those|anyone)\s+who\s+identif(?:y|ies)\s+as\b` +
        String.raw`|\b(?:reserved|exclusively)\s+for\s+(?:applicants?|candidates?|people|those|anyone)\s+who\s+identif(?:y|ies)\s+as\b` +
        // The eligibility heading has to sit right on the condition: "Eligibility
        // Criteria: Identify as Aboriginal ...". With forty characters of slack
        // it reached "You may be eligible for our support program if you
        // identify as neurodivergent", which is a benefit. Found on review, 26
        // September 2026.
        String.raw`|\beligib(?:le|ility)\b(?:\s+criteria)?\s*[:\-–]?\s*(?:you\s+)?(?:must\s+)?identify\s+as\b`,
      "i",
    ),
    needsGroup: true,
  },
  {
    name: "community-of-group",
    // "Through Project Grace, you'll be part of a supportive community of women
    // in tech" -- the same FDM ad, verbatim. The candidate is told they will be
    // a member of the group, which is a statement about who the cohort is. The
    // second person is what keeps it narrow: a benefits paragraph naming a
    // women's network describes something the employer runs, not something
    // "you'll be part of". Kept alongside programme-brings-group-into-careers so
    // a repost of this ad that drops its "encourages more women" sentence is
    // still found.
    pattern: new RegExp(
      String.raw`\byou(?:['’]ll|\s+will)\s+(?:be\s+part\s+of|join)\s+(?:a|an|the|our)\s+(?:[\w-]+\s+){0,2}?(?:community|cohort)\s+of\s+(?:${GROUP_WORDS})\b`,
      "i",
    ),
    needsGroup: true,
  },
  // The 28 September and 1 October 2026 reposts of Project Grace on Jora, and
  // its Data Analyst programme, dropped both sentences the two rules above key
  // on, and were not flagged. What they keep is the programme written to its
  // reader as a member of the group.
  {
    name: "why-group-choose",
    // "Why women choose FDM": a section of the ad addressed to the applicant as
    // one of the group. Only the group words make it one -- "Why Graduates
    // Choose FDM", from the same employer's open programme, names nobody.
    pattern: new RegExp(String.raw`\bwhy\s+(?:${GROUP_WORDS})\s+(?:choose|join|pick)\b`, "i"),
    needsGroup: true,
  },
  {
    name: "learn-alongside-group",
    // "Learn alongside women building technical careers together": the cohort
    // described as the group, which is what community-of-group catches in the
    // second person. Learning, training or studying only: "you will work
    // alongside women and men" describes a workplace.
    pattern: new RegExp(String.raw`\b(?:learn|train|study)\s+alongside\s+(?:other\s+)?(?:${GROUP_WORDS})\b`, "i"),
    needsGroup: true,
  },
];


/**
 * Phrasings that mention a group without restricting anything.
 *
 * Checked against the matched sentence, not the whole ad: an ad can carry both a
 * restriction in one paragraph and an encouragement in another, and letting a
 * boilerplate diversity statement anywhere in the body suppress a genuine
 * restriction would be the failure this module exists to prevent.
 */
const ENCOURAGEMENT: RegExp[] = [
  /\b(?:we\s+)?(?:strongly\s+)?(?:encourage|welcome|invite)\s+(?:applications|expressions\s+of\s+interest)\b/i,
  // "We encourage women to apply", "our program encourages women to apply":
  // an invitation, whoever the subject is. What the programme rules above match
  // is a group being brought INTO a career, not asked to apply for a role.
  /\bencourag\w*\b[^.!?]{0,40}?\bto\s+apply\b/i,
  /\b(?:welcome|invite)s?\b[^.!?]{0,40}?\bto\s+apply\b/i,
  /\bapplications\s+(?:are\s+)?(?:strongly\s+)?(?:encouraged|welcomed)\b/i,
  /\bequal\s+opportunit(?:y|ies)\s+employer\b/i,
  /\bcommitted\s+to\s+(?:diversity|inclusion)\b/i,
];

/** Split into sentences well enough to quote one. Not a parser, and not trying to be. */
function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Quote the part of a sentence the pattern actually matched.
 *
 * Job ad bodies are frequently scraped without sentence punctuation — headings
 * and bullets run together into one enormous "sentence". Quoting from its start
 * put "WHAT YOU WILL LEARN Full-stack web development..." under a restriction
 * finding, which is worse than no quote: the evidence is the thing a person
 * checks the detector against, and evidence pointing at the wrong text teaches
 * them to distrust the finding rather than the detector.
 */
function quoteAround(sentence: string, pattern: RegExp): string {
  const match = sentence.match(pattern);
  if (!match || match.index === undefined) return sentence.slice(0, 400);
  const start = Math.max(0, match.index - 60);
  const end = Math.min(sentence.length, match.index + match[0].length + 200);
  return (start > 0 ? "..." : "") + sentence.slice(start, end).trim() + (end < sentence.length ? "..." : "");
}

/**
 * Whether this ad restricts who may apply, and the sentence that says so.
 *
 * Returns null for the overwhelming majority of ads, including every ad that
 * merely mentions a group, every ad that encourages applications from one, and
 * every ad whose restriction is about work rights or experience.
 */
export function detectRestriction(body: string, person?: GraduationStatus): RestrictionFinding | null {
  if (typeof body !== "string" || body.trim() === "") return null;

  for (const sentence of sentences(body)) {
    for (const rule of RESTRICTIONS) {
      if (!rule.pattern.test(sentence)) continue;
      if (rule.needsGroup && !GROUPS.test(sentence)) continue;
      if (rule.unless !== undefined && rule.unless.test(sentence)) continue;
      // A sentence that both matches a restriction and reads as encouragement is
      // treated as encouragement. The asymmetry is deliberate: a missed
      // restriction costs one wasted document that a person will notice, and a
      // false one hides a job they could have had and will not.
      if (ENCOURAGEMENT.some((p) => p.test(sentence))) continue;
      return { rule: rule.name, evidence: quoteAround(sentence, rule.pattern) };
    }
  }
  return person?.graduated === true ? detectStudentOnly(body) : null;
}

// ---------------------------------------------------------------------------
// Roles for current students, and only for somebody whose degree is finished.
//
// Added 13 October 2026. UNSW Connect lists internships and vacationer
// programmes that say, in so many words, that the applicant must still be
// studying: "Be currently in the penultimate year of your degree", "Applicants
// must be ... currently enrolled". Somebody who finished their degree cannot
// apply, and those roles scored 60+ and were written letters.
//
// ## Why the portal's graduation window is not used
//
// Every UNSW Connect listing states a graduation window, and 132 of the 214
// measured excluded a December 2025 graduate. But 43 of those 132 say in their
// own text that recent graduates may apply ("final year of study in 2026 or
// recently graduated", "completing or have recently completed"). The window is
// a field employers set loosely; the sentence is what they meant. So this reads
// the sentence, and the window stays in the body for the scorer to weigh.
//
// ## The asymmetry, again
//
// A hidden role leaves no trace, so ambiguity falls on the visible side:
//
//   - **Only for a person whose record says they have graduated.** A current
//     student on this install is exactly who these roles are for. No
//     `Graduation:` line, or one still a placeholder, means nothing is checked.
//   - **Any recent-graduate allowance anywhere in the ad wins.** "Currently
//     studying or recently graduated" is two routes in, and one is open.
//   - **A sentence with a negation is skipped.** "We're unable to accommodate
//     current students" says the opposite of what its words match.
//
// Measured on the 214 listings: 21 matched a student-only sentence; 2 were
// these false positives (fixed by the last two rules), and the rest were EY's
// vacationer programmes, co-op and intern programmes requiring current
// enrolment, and one tutoring role for a current student.
// ---------------------------------------------------------------------------

/** What the person's own record says about whether their degree is finished. */
export interface GraduationStatus {
  /** True when USER.md records a graduation month that has passed; null when it records none. */
  graduated: boolean | null;
  /** The USER.md line it was read from, verbatim, or "" when there is none. */
  line: string;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/**
 * Read the `- Graduation:` bullet from a USER.md.
 *
 * A month and year ("December 2025") counts from the end of that month; a bare
 * year from the end of that year. A placeholder, or a line that names neither,
 * is null: unknown is not graduated, and nothing is hidden on its account.
 */
export function graduationStatus(sotText: string, now: Date = new Date()): GraduationStatus {
  const match = /^\s*-\s*Graduation:\s*(.+)$/im.exec(sotText);
  if (match === null) return { graduated: null, line: "" };
  const line = match[0].trim();
  const value = match[1].replace(/\*/g, "");
  if (/\[[A-Z_]+\]/.test(value)) return { graduated: null, line };
  const monthYear = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/i.exec(value);
  const yearOnly = /\b(20\d{2})\b/.exec(value);
  let endOfPeriod: Date;
  if (monthYear !== null) {
    const month = MONTHS.indexOf(monthYear[1].toLowerCase());
    endOfPeriod = new Date(Number(monthYear[2]), month + 1, 1);
  } else if (yearOnly !== null) {
    endOfPeriod = new Date(Number(yearOnly[1]) + 1, 0, 1);
  } else {
    return { graduated: null, line };
  }
  return { graduated: endOfPeriod.getTime() <= now.getTime(), line };
}

/** Sentences that confine a role to people still studying. Each found in a real ad first. */
const STUDENT_ONLY: Array<{ name: string; pattern: RegExp }> = [
  // "Be currently in the penultimate year of your degree (graduating in 2027)" -- EY
  { name: "penultimate-year", pattern: /\bpenultimate[- ]year\b/i },
  // "Must be in your penultimate or final year of an undergraduate
  // qualification" -- CSIRO Generation STEM Links, for DesignStreet, scored 80
  // for a graduate on 21 October 2026. Neither year rule saw it: "penultimate"
  // is not followed by "year", and "final year" has no "in your" before it.
  {
    name: "penultimate-or-final-year",
    pattern:
      /\b(?:penultimate|final)(?:[- ]years?)?\s*(?:or|and|\/)\s*(?:(?:the|your|their)\s+)?(?:penultimate|final)[- ]years?\b/i,
  },
  // "three paid summer internships for high-performing final-year university
  // students" -- StoneX, sent on 7 October 2026; "Be in your final year of
  // undergraduate study in 2027" -- SG Fleet. Added 16 October 2026. "Final year
  // student or recent graduate" is the allowance below, not this.
  {
    name: "final-year",
    pattern:
      /\b(?:in\s+(?:your|their|the)\s+final\s+year|final[- ]year\s+(?:university\s+|undergraduate\s+|tertiary\s+|uni\s+)?students?|approaching\s+(?:your\s+|their\s+)?final\s+year)\b/i,
  },
  // "currently enrolled in a single or dual-degree" -- MetLife co-op; "Currently
  // enrolled and in the final year of a Bachelor's" -- Milliman
  { name: "currently-enrolled", pattern: /\b(?:currently|must\s+be|be\s+currently)\s+enrolled\b/i },
  // "Currently completing a Bachelor's degree or higher" -- Jemena intern programme.
  //
  // The object has to be a degree, within a few words. The bare verb matched
  // "our customer is currently undertaking a major infrastructure
  // transformation" and "CA/CPA qualified or currently studying" on the first
  // dry run over danny's 12,886 evaluations (13 October 2026).
  {
    name: "currently-studying",
    pattern:
      /\bcurrently\s+(?:studying|undertaking|completing|pursuing)\b(?:\s+[\w'’/-]+){0,4}?\s+(?:bachelor|degree|master|undergraduate|postgraduate|university|tertiary|studies|juris|llb|phd)/i,
  },
  // "Currently studying law" in an ad for law clerks. A discipline is enough
  // after "studying", never after "undertaking", which an employer uses about
  // its own projects.
  {
    name: "currently-studying-discipline",
    pattern:
      /\bcurrently\s+studying\s+(?:(?:a|an|in|towards?)\s+)?(?:law|engineering|commerce|accounting|actuarial|computer\s+science|data\s+science|information\s+technology|economics|finance|nursing)\b/i,
  },
  // "A current university student with strong subject knowledge" -- tutoring.
  //
  // Not when the students are somebody else's: "support to prospective and
  // current students" is an RTO describing its customers, and "Current Student
  // Membership of the API" is a professional grade.
  {
    name: "current-student",
    pattern:
      /(?<!\b(?:and|or|prospective|our|existing|future|former|past|with|of|support|supporting|help|helping|assist|assisting|serve|serving)\s+)\bcurrent\s+(?:university\s+|undergraduate\s+|tertiary\s+|uni\s+)?students?\b(?!\s+(?:member|visa|loan|support|services?|experience|body))/i,
  },
  { name: "not-yet-graduated", pattern: /\b(?:not\s+yet\s+graduated|yet\s+to\s+(?:graduate|complete))\b/i },
];

/**
 * An ad that also lets a graduate in. Read across the whole body, because the
 * allowance is often a separate sentence from the requirement.
 */
const GRADUATE_ALLOWANCE =
  /\b(?:recent(?:ly)?[- ]graduat\w*|recently\s+completed|have\s+(?:recently\s+)?completed|or\s+(?:have\s+)?completed|graduated\s+(?:with)?in\s+the\s+(?:last|past)|within\s+the\s+(?:last|past)\s+(?:\w+\s+)?(?:years?|months)|completed\s+(?:your|a|their)\s+(?:degree|studies)|have\s+graduated|(?:hold|have),?\s+or\s+(?:be\s+)?(?:currently\s+)?(?:enrolled|studying|completing))\b/i;

/** "We're unable to accommodate current students" -- the words, meaning the opposite. */
const NEGATION = /\b(?:unable|cannot|can't|can\s+not|not|no|don't|do\s+not|won't|excluding|except)\b/i;

/**
 * Studying offered as one way in, or as a nice-to-have, rather than as the
 * condition: "qualified or currently studying", "if currently studying,
 * evidence of your enrolment", "whether you're returning to the workforce,
 * currently studying law, or seeking part-time work", "is desirable".
 *
 * Read near the match rather than across the sentence, because a scraped body
 * often has no punctuation and one "sentence" is the whole ad.
 *
 * The "or" between two student years is not a way in: "penultimate or final
 * year" names two years of a degree still under way, and reading its "or final"
 * as an alternative let CSIRO's internship through (21 October 2026).
 */
const NOT_A_CONDITION =
  /\b(?:(?<!\b(?:penultimate|final)(?:[- ]years?)?\s*)or\s+(?:be\s+)?(?:in\s+)?(?:your\s+)?(?:currently|a\s+current|current|penultimate|final)|if\s+(?:you(?:'re|\s+are)\s+)?currently|or\s+equivalent\s+(?:\w+\s+)?experience|is\s+(?:also\s+)?open\s+to|whether|desirable|desired|preferred|advantageous|a\s+plus|bonus|highly\s+regarded|well\s+regarded|could\s+(?:also\s+)?suit|would\s+(?:also\s+)?suit|welcome[sd]?|planning\s+to)\b/i;

function nearMatch(sentence: string, pattern: RegExp): string {
  const match = pattern.exec(sentence);
  if (match === null) return sentence;
  return sentence.slice(Math.max(0, match.index - 80), match.index + match[0].length + 160);
}

/**
 * "Including but not limited to" introduces a list and negates nothing.
 * Citigroup's "including but not limited to Computer Science" vetoed "Are a
 * penultimate or final year student" beside it (21 October 2026).
 */
const NOT_A_NEGATION = /\bbut\s+not\s+limited\s+to\b/gi;

/**
 * Each line of the body, split into sentences. A bullet is a clause of its
 * own: `sentences` joins lines, so a list with no full stops read as one
 * sentence, and Freelancer's "This won't be a cog-in-the-machine role", under
 * Benefits, vetoed "Only considering students in their penultimate and final
 * year" two bullets above it (21 October 2026).
 */
function clauses(body: string): string[] {
  return body.split(/\r?\n/).flatMap((line) => sentences(line));
}

function detectStudentOnly(body: string): RestrictionFinding | null {
  if (GRADUATE_ALLOWANCE.test(body.replace(/\s+/g, " "))) return null;
  for (const sentence of clauses(body)) {
    for (const rule of STUDENT_ONLY) {
      if (!rule.pattern.test(sentence)) continue;
      // Near the match, not anywhere in the sentence: a requirements list with
      // no full stops reads as one sentence, and Bloomberg's 2,067-character
      // one had "will not require visa sponsorship" far from "To be currently
      // enrolled at university", which let a graduate's application through
      // to three paid reviews (21 October 2026).
      // The idiom goes before the window is cut, which can end mid-phrase.
      if (NEGATION.test(nearMatch(sentence.replace(NOT_A_NEGATION, " "), rule.pattern))) continue;
      if (NOT_A_CONDITION.test(nearMatch(sentence, rule.pattern))) continue;
      return { rule: `student-only:${rule.name}`, evidence: quoteAround(sentence, rule.pattern) };
    }
  }
  return null;
}

/** Whether a restriction is the student-only kind, for wording and counting it apart. */
export function isStudentOnly(restriction: { rule: string } | undefined | null): boolean {
  return restriction !== undefined && restriction !== null && restriction.rule.startsWith("student-only");
}
