// Match a form's questions to the answer bank, deterministically.
//
// ## This is the step that makes the feature affordable
//
// A browser agent that reads a form and decides each field costs real money,
// because its context grows with every step and every step resends it — the
// arithmetic is in `docs/auto-apply.md` and the floor is somewhere near a dollar
// an application, not a few cents. Almost none of that spend buys anything: the
// twenty questions on a graduate application form are the same twenty questions
// every time, and matching "Are you legally entitled to work in Australia?" to a
// recorded answer is a table lookup.
//
// So the table does it, for nothing. What is left over is small, and small is
// what a model call can be spent on.
//
// ## The planner copies. It does not compose.
//
// A matched field is filled with the bank's value verbatim. There is no code
// path that writes a sentence, for the same structural reason `score.ts` has
// none: guardrails 1, 2, 5 and 7 then hold by construction rather than by
// inspection. A form field is prose about a real person's real history exactly
// as a resume bullet is.
//
// One exception exists and it is deliberately narrow. A yes/no question cannot
// be answered by copying "Australian citizen (no sponsorship required)" into it,
// because the field takes one of two options. `ENTAILMENTS` below is a fixed,
// reviewable list of (question shape, value shape) pairs that resolve to Yes or
// No. It is not a general inference: a value that does not match one of the
// listed shapes leaves the field unresolved rather than picking the likelier
// option. Sponsorship in particular is stated twice with opposite polarity,
// because "do you require sponsorship?" and "are you entitled to work?" have
// opposite correct answers from the same fact, and getting that backwards is a
// false statement to an employer rather than a blank box.
//
// ## Some questions are never matched at all
//
// `docs/browser-automation.md` lists what only the operator can decide, and
// `NEVER_MATCH` is that list made mechanical: legal declarations, criminal
// history, restraints of trade, consent to terms, and anything self-identifying.
// These are not "unsupported yet". A correct answer to them is still the
// operator's to give, so they are held back even when the bank could supply one.
//
// One question in that list may be answered, by Danny's decision of 18 October
// 2026, and only on a SEEK Quick Apply form: "why do you want this role"
// (`isWhyThisRoleQuestion`, an allowlist of whole questions), with an answer
// written through land/form-answers.ts
// from the line he recorded for the role's family. It is the one value in a
// plan that something wrote rather than copied, and the field says so in
// `written_by`. Every other held-back question stays held back.

import { annualPayRange } from "../pay.js";
import type { ApplyAnswer, ApplyAnswerKey, DomainExposure, PlannedField, WrittenMotivation } from "./types.js";

interface MatchRule {
  key: ApplyAnswerKey;
  patterns: RegExp[];
}

/**
 * Motivation essays: "Why do you want to join Figma?". A model asked to fill
 * this in would write new prose about why the operator wants the job, which is
 * guardrail 1 whatever it says. Held back rather than left to chance.
 *
 * Still held back, with one exception decided by Danny on 18 October 2026: a
 * "why do you want this role" question (`isWhyThisRoleQuestion`) on a SEEK Quick
 * Apply plan, answered from his own recorded line through land/form-answers.ts.
 * See the carve-out in resolveField.
 */
const MOTIVATION_ESSAY = /\bwhy (do|would) you\b|\bwhat (interests|excites|draws) you\b|\btell us (about|why)\b/i;

/**
 * Question shapes that must reach the operator regardless of what the bank holds.
 *
 * Checked before any match rule, so a question that is both (say) a work-rights
 * question and a legal declaration stays with the operator. Ordering this first
 * is the whole safety property: a rule added later cannot accidentally outrank it.
 */
// Each entry is named so a carve-out (`answerChosenForForms`) can say which one
// it steps past and check that no other entry reads the same question. The
// patterns and their order in NEVER_MATCH are unchanged from before 4 November
// 2026, when they were written inline.
//
// Restraints, notice obligations to a current employer, non-competes.
const RESTRAINT = /\b(employment agreement|post-employment|non-?compet|restraint of trade|garden leave)\b/i;
// Criminal history, security clearance, bankruptcy, disciplinary findings.
//
// "police check" used to be in this list and has been taken out, because it
// conflated two different questions. "Have you been convicted of an offence?"
// is criminal history and is never answered here. "Do you hold a current
// National Police Certificate?" asks about a credential, the operator has
// answered it in the bank, and blocking it meant a question they had
// explicitly answered still landed back on them. The criminal-history
// wordings below still match and still block.
//
// "security clearance" left this list on 29 September 2026 for the same
// reason. "Do you hold a security clearance?" asks about a credential and
// the record answers it. Whether one could be OBTAINED is a claim
// about how a vetting agency would judge the person, which nobody can record, so
// that wording is held back by the line after this one.
//
// Plurals (4 November 2026): `conviction\b` and `criminal conviction\b` never
// matched "convictions" or "criminal convictions", the wording most forms use,
// and "Do you have any criminal convictions and need visa sponsorship?" fell
// through to the sponsorship rule and was answered No. Holding more is safe.
const CRIMINAL_HISTORY =
  /\b(criminal (history|records?|convictions?)|convicted|convictions?|committed an offen[cs]e|bankrupt\w*|disciplinary (actions?|findings?))\b/i;
const CLEARANCE_ELIGIBILITY =
  /\b(obtain\w*|eligib\w*|attain\w*|gain\w*|undergo\w*|apply for|able to get|successfully)\b.{0,60}\b(security|baseline|nv ?[12]|negative vetting|government|defen[cs]e|agsva)\b.{0,20}\bclearance\b|\b(security|baseline|nv ?[12]|government|defen[cs]e|agsva)\b.{0,20}\bclearance\b.{0,60}\b(obtain\w*|eligib\w*)\b/i;
// Voluntary self-identification. Never answered here, at all.
//
// `pronouns?`, not `pronoun`: with the word boundary after it, the singular
// matched "What is your pronoun?" and let "What are your pronouns?" -- the
// wording FDM's form actually uses -- fall through to the rule table, where
// it resolved to no_matching_answer. Same field, same refusal, wrong reason:
// the report read it as a rule somebody could write.
//
// `disabilit\w*` and `ethnic\w*`, not `disabilit` and `ethnic` (4 November
// 2026): with the word boundary after them the stems matched neither
// "disability" nor "ethnicity", and those questions were held only because no
// rule happened to answer them. Holding more is the safe direction.
const SELF_IDENTIFICATION =
  /\b(gender|sex|race|ethnic\w*|disabilit\w*|veteran|indigenous|aboriginal|torres strait|lgbt|pronouns?|sexual orientation|age range|date of birth)\b/i;
// Consent, acknowledgement, and anything that is a signature in a text box.
//
// "I have read, understood and consent to the privacy statement." (PetSure,
// 30 August 2026) slipped past this: the verb is three words from the "I",
// and "statement" was not among the privacy nouns. So "I have read" is held
// back on its own -- nothing that starts that way is a fact about a career --
// and "privacy statement" joins the list.
const CONSENT =
  /\b(i (?:agree|consent|acknowledge|certify|declare)|i have read\b|terms and conditions|privacy (?:policy|collection|statement|notice)|electronic signature|e-?signature)\b/i;
// Marketing consent. "Do you opt-in to receive WhatsApp messages from Stripe
// Recruiting?" is a decision about being contacted, not a fact about a career.
const OPT_IN = /\bopt[- ]?in\b|\bsubscribe\b|\bmarketing (email|communication)/i;
// Referees, because naming a person commits them to something.
const REFEREE = /\b(referee|reference contact|reference details)\b/i;
// Accessibility and interview-accommodation questions. Adjacent to disability
// and phrased so warmly that the disability pattern above misses them —
// "It is important to us to create an accessible and inclusive interview
// experience" is on five of the twenty forms surveyed. Still not ours to answer.
//
// `accommodations?` and `adjustments?` (4 November 2026): the stem
// `accommodat` with a word boundary after it matched no word at all, and
// `adjustment` missed the plural every form uses. The verb ("able to
// accommodate weekend shifts") is a different question and is left alone.
const ACCOMMODATION = /\b(accommodations?|adjustments?|accessible|accessibility)\b/i;

const NEVER_MATCH: RegExp[] = [
  RESTRAINT,
  CRIMINAL_HISTORY,
  CLEARANCE_ELIGIBILITY,
  SELF_IDENTIFICATION,
  CONSENT,
  OPT_IN,
  REFEREE,
  ACCOMMODATION,
  MOTIVATION_ESSAY,
];

/**
 * What NEVER_MATCH holds back besides the motivation essay. A second guard
 * only: these patterns were written to read one question each, and do not
 * reliably find a held-back question bundled into a motivation label ("any
 * criminal convictions" slips past `conviction\b`). What keeps a bundled label
 * held is `isWhyThisRoleQuestion`, which accepts only the whole question.
 */
const HELD_BESIDES_MOTIVATION: RegExp[] = NEVER_MATCH.filter((p) => p !== MOTIVATION_ESSAY);

/**
 * The whole question as the allowlist below reads it: lower case, straight
 * apostrophes, single spaces, and without what the form adds around a
 * question (a required marker, a colon, the closing "?", a length hint such as
 * "(max 500 characters)").
 */
function normaliseQuestion(label: string): string {
  let question = label.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  // In either order: "Why do you want this role (max 500 characters)?" and
  // "Why do you want this role? (max 500 characters)" are the same question.
  for (let previous = ""; previous !== question; ) {
    previous = question;
    question = question.replace(/[\s*:?.!]+$/, "").replace(LENGTH_HINT, "").trim();
  }
  return question;
}

/**
 * A length the form puts after its question, in brackets: "(max 500
 * characters)", "(500 characters max)", "(maximum 200 words)", "(up to 300
 * characters)", "(500 character limit)". Read off the end of the question by
 * `normaliseQuestion` and enforced by `withinStatedLimit`.
 */
const LENGTH_HINT =
  /\s*\((?:max(?:imum)?\.?|up to|limit(?: of)?|no more than)?\s*\d[\d,]*\s*(?:characters?|chars?|words?)(?:\s*(?:max(?:imum)?|limit|or (?:less|fewer)))?\)$/;

/**
 * Whether an answer fits every length the question states, in characters or
 * in words. A question stating "max 300 characters" is not answered with 400:
 * the box may cut it mid-sentence, or the employer reads it as a form not
 * followed. Over the limit, the question stays with him (ruling of 21 October
 * 2026, round 2).
 */
export function withinStatedLimit(label: string, answer: string): boolean {
  const text = label.toLowerCase();
  for (const m of text.matchAll(/(\d[\d,]*)\s*(characters?|chars?|words?)\b/g)) {
    const limit = Number((m[1] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(limit) || limit <= 0) continue;
    const used = /^w/.test(m[2] ?? "") ? answer.split(/\s+/).filter((w) => w !== "").length : answer.length;
    if (used > limit) return false;
  }
  return true;
}

/** The roles a question may be about, after "this", "the" or "our". */
const THIS_ROLE = /^(?:this|the|our) (?:role|position|job|team|company)$/;

/** Words of a company name that say nothing about which company it is. */
const GENERIC_NAME_WORDS = new Set(
  "the and of pty ltd limited group inc co company corporation holdings services international australia".split(" "),
);

function nameWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/[^a-z0-9&']+/)
    .filter((w) => w !== "");
}

/**
 * Whether what follows the question's verb is the role being applied for:
 * "us", this/the/our role, position, job, team or company (with "at" and the
 * employer's name after it, at most), or the employer's own name. The
 * employer's name counts only when every word is a word of the name the
 * evaluation records and one of them is not a generic company word, so
 * "Australia" or "Sydney" is never the employer.
 */
function isThisRole(object: string, employer: string | null): boolean {
  if (object === "us" || THIS_ROLE.test(object)) return true;
  if (employer === null || employer.trim() === "") return false;
  const named = (text: string): boolean => {
    const own = new Set(nameWords(employer));
    const words = nameWords(text);
    return words.length > 0 && words.every((w) => own.has(w)) && words.some((w) => !GENERIC_NAME_WORDS.has(w));
  };
  const at = /^((?:this|the|our) (?:role|position|job|team)) at (.+)$/.exec(object);
  if (at !== null) return named(at[2] ?? "");
  return named(object);
}

/**
 * The forms a "why do you want this role" question takes, each matched
 * against the WHOLE normalised question, with the object captured. Nothing
 * may come before the form and nothing after the object: no second clause, no
 * second question, no "and", "also" or "/" joining another request.
 */
const WHY_THIS_ROLE_FORMS: RegExp[] = [
  /^why (?:do|would) you (?:want|like|wish)(?: to (?:work (?:for|with|at)|join|apply (?:for|to)|be part of))? (.+)$/,
  /^why (?:are you|you're) (?:interested in|applying (?:for|to))(?: (?:working (?:for|with|at)|joining|applying (?:for|to)))? (.+)$/,
  // "Why are you interested to work for MONEYME?" (Danny, 30 October 2026):
  // the same question in the wording a form used, and only with one of these
  // verbs, so "interested to relocate" is not read as it.
  /^why (?:are you|you're) interested to (?:work (?:for|with|at)|join|apply (?:for|to)) (.+)$/,
  /^what (?:interests|attracts|draws) you (?:to|about)(?: (?:working (?:for|with|at)|joining))? (.+)$/,
  /^why (?:did you apply|have you applied) (?:for|to) (.+)$/,
];

/**
 * Whether a form's question is "why do you want this role" and nothing else:
 * the one question the autopilot may answer for him, and only on a SEEK Quick
 * Apply plan (Danny, 18 October 2026: "only for quick apply stuff").
 *
 * An allowlist, not a pattern, by the ruling of 21 October 2026: a pattern that
 * found the question inside a label also found it inside "Why do you want to
 * join us, and do you have any criminal convictions?", and typed his reason
 * into a criminal-history box. So the whole question must be ONE clause in one
 * of `WHY_THIS_ROLE_FORMS`, about this role, position, job, team, company,
 * "us", or `employer` by name. "Why do you want to work in Australia?", "...
 * part-time?", "Why are you applying for a role below your experience
 * level?" and every bundled question stay with him.
 */
export function isWhyThisRoleQuestion(label: string, employer: string | null): boolean {
  const question = normaliseQuestion(label);
  if (/[?;/,!]|\.\s|\balso\b|\band\b/.test(question)) {
    // A second question, clause or request. An employer whose own name holds
    // "and" or a comma is named some other way on the form, or not answered.
    return false;
  }
  for (const form of WHY_THIS_ROLE_FORMS) {
    const m = form.exec(question);
    if (m !== null && isThisRole(m[1] ?? "", employer)) return true;
  }
  return false;
}

/**
 * Question label to answer key.
 *
 * Patterns are matched against the label as the form wrote it, lowercased. They
 * are deliberately tight: a loose pattern that catches a question it should not
 * puts a confident wrong answer in a box, and the operator reviewing a plan of
 * forty fields is far more likely to miss a wrong value than a missing one.
 */
/**
 * "Are you based in Sydney?" and its variants: a yes/no on the location on
 * record. Declared ahead of RULES because both RULES and ENTAILMENTS use it.
 */
/**
 * "Are you currently studying HR, Business, or a related discipline?" A graduate
 * whose recorded graduation has passed answers No; see answerCurrentlyStudying.
 */
/**
 * "Have you completed, or will you complete, a bachelor's degree or higher by
 * January 2027?" (Hampshire Property Group, 13 October 2026). Answered Yes only
 * when the recorded graduation falls on or before the month asked; a later or
 * unreadable date leaves the question with the person. Never answered No: a
 * graduation after the date is a fact worth a person's eye, not a quiet refusal.
 */
const COMPLETED_BY = /\bcomplete[ds]?\b.{0,40}\b(?:bachelor|degree|undergraduate)\b.{0,60}\bby\s+([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})\b/i;

/**
 * "If you are not an Australia citizen or permanent resident, enter your visa
 * class" (Housing Australia, 7 October 2026). It is asked only of somebody who
 * is not a citizen, so for a recorded citizen or permanent resident the entry is
 * that status, copied from the record; nothing is composed. Without this the
 * question matched no rule and stopped the application every run.
 */
const IF_NOT_CITIZEN = /\bif you are not\b.{0,25}\bcitizen\b.{0,60}\bvisa\b/i;

const CURRENTLY_STUDYING = /\b(are you|currently|presently)\b.{0,20}\b(studying|enrolled|a (?:current )?(?:university )?student)\b/i;

/** "Are you willing to complete a criminal record check?", "...able to obtain a baseline clearance?" */
const WILLING_CHECK =
  /\b(willing|able|prepared|happy|agree)\b.{0,40}\b(complete|undergo|undertake|obtain|apply for|provide|consent to)\b.{0,40}\b(criminal (?:record|history) check|police (?:check|clearance)|bankruptcy check|background check|credit check|security clearance|baseline(?: security)? clearance|nv ?[12] clearance)/i;

/** Address fields asked one at a time: answered from the recorded location. */
const SUBURB_FIELD = /^\s*suburb\b/i;
const STATE_FIELD = /^\s*state\s*[*:]*\s*$/i;
const POSTCODE_FIELD = /^\s*post ?code\b/i;

const SYDNEY_BASED = /\b(are you|currently)\b.{0,25}\b(based|located|location|living|residing|live)\b.{0,15}\bsydney\b/i;

/**
 * A question asking whether the person can start straight away, with up to four
 * words between the verb and "immediately" ("available to start a new role
 * immediately"). Answered Yes only from a record that itself says immediately.
 */
const AVAILABLE_IMMEDIATELY =
  /\b(?:(?:available|able) to|can you|could you) (?:start|commence)\b(?:\s+[\w'’-]+){0,4}?\s+immediately\b|\bimmediate start\b/i;

/** "Do you currently have a valid Australian work visa or are an Australian Citizen?" */
const VISA_OR_CITIZEN = /\b(?:have|hold)\b.{0,30}\bvisa\b.{0,15}\bor\b.{0,25}\bcitizen\w*\b/i;

const RULES: MatchRule[] = [
  // Work authorisation leads the table, and the order is load-bearing.
  //
  // These questions are written with a country or a location inside them — "Are
  // you legally authorized to work in the country in which you are applying?",
  // "Will you now or in the future require sponsorship for a visa to remain in
  // your current location?" — so with `country` and `location` ahead of it, the
  // first resolved to "Australia" and the second to a suburb, and both landed in
  // a Yes/No select as an unmatched option. A location question never mentions
  // sponsorship or authorisation, so the reverse collision cannot happen.
  {
    key: "work_rights",
    patterns: [
      /\bwork(ing)? (rights|entitlement|authorisation|authorization)\b/i,
      // `\w*` rather than a bare space: the questions in the wild read
      // "authorized to work" and "eligible to work", so the alternation has to
      // absorb its own suffix. Requiring a space after "authoriz" meant this
      // pattern matched none of the five "Are you authorized to work in the
      // country for which you applied?" questions in the survey.
      /\b(legally )?(entitled|authoris\w*|authoriz\w*|eligible|permitted)\b.{0,40}\bwork\b/i,
      // The noun, only when it is directly about work: PetSure asks "please
      // confirm your eligibility to work in Australia" (30 August 2026). Not
      // `eligib\w*` in the alternation above -- that let "Do you meet all
      // eligibility criteria, e.g. able to work full-time in the office?"
      // reach this key and be answered Yes from citizenship.
      /\beligib\w*\s+(?:to|for)\s+(?:live and )?work\b/i,
      // "Are you an Aus/NZ citizen or perm resident?": the entailment table
      // answers it from the recorded citizenship.
      /\b(are you|do you hold)\b.{0,40}\b(citizen\w*|perm(?:anent)?\.? resid\w*)\b/i,
      // "I am an Australian citizen or permanent resident" (Royal Far West, 14
      // October 2026): a statement to tick. CHOICE_RULES ticks it for a citizen.
      /^i(?: am|'m) an? (?:australian )?citizen\b/i,
      IF_NOT_CITIZEN,
      // "Do you currently have a valid Australian work visa or are an
      // Australian Citizen?" (Omni Recruit, 5 October 2026): either one is
      // the right to work, so a citizen answers it.
      VISA_OR_CITIZEN,
      /\bright to work\b/i,
      /\bvisa status\b/i,
      // "Citizenship/Work Status:" (2 October 2026), a field rather than a question.
      /^citizenship\b|\bwork(?:ing)? status\b|\bresidency status\b/i,
      /\bwork permit\b/i,
      // Sponsorship, asked in the negative. The entailment table answers it No
      // for a citizen; without a rule here it never reaches the table at all.
      /\b(require|need|will you (now|need)|seeking)\b.{0,40}\bsponsor\w*\b/i,
      /\bsponsorship\b.{0,30}\b(visa|work|employment)\b/i,
      // "Sponsorship Required?" (a Workable form, 22 October 2026): the same
      // question with the words the other way round.
      /\bsponsorship\b.{0,15}\b(?:required|needed)\b/i,
    ],
  },
  // Ahead of `location` and `country`, because a relocation question names a
  // place ("relocate within Australia (either Sydney or Melbourne)") and would
  // otherwise be answered with a suburb.
  { key: "relocation", patterns: [/\brelocat\w*\b/i] },
  // Ahead of `availability`, whose /\bavailab(le|ility)\b/ would otherwise take
  // "Are you available to work from home?".
  {
    key: "remote_work",
    patterns: [/\bwork(ing)? from home\b/i, /\bwork(ing)? remotely\b/i, /\bremote work(ing)?\b/i],
  },
  // Questions Danny answered on 29 September 2026, after each stopped a form that
  // day. Ahead of `availability`, whose /\bavailab(le|ility)\b/ would otherwise
  // take "Are you available to work 38 hours per week?". Commuting goes before
  // on-site work because the Marsden Park question says both ("a showroom-based
  // (onsite) role, are you able to commute to Marsden Park?") and only the
  // commute rule checks where the place is. See answerCommute.
  { key: "commute", patterns: [/\bcommut\w*\b/i] },
  {
    key: "onsite_work",
    patterns: [
      /\bon-?site\b.{0,60}\b(comfortable|able|happy|willing|ok|okay|suit\w*)\b/i,
      /\b(comfortable|able|happy|willing|prepared)\b.{0,40}\bon-?site\b/i,
    ],
  },
  {
    // Danny's answer of 4 November 2026, after Pet Circle's form asked "Are you
    // comfortable working in a hybrid environment (mix of office and remote)?".
    key: "hybrid_work",
    patterns: [
      /\bhybrid\b.{0,60}\b(comfortable|able|happy|willing|ok|okay|open|suit\w*)\b/i,
      /\b(comfortable|able|happy|willing|prepared|open)\b.{0,40}\bhybrid\b/i,
    ],
  },
  {
    key: "travel",
    patterns: [
      /\b(willing|able|happy|comfortable|prepared|open)\b.{0,30}\btravel/i,
      /\btravel\w*\b.{0,60}\b(comfortable|willing|happy|okay|ok)\b/i,
    ],
  },
  {
    key: "weekly_hours",
    patterns: [/\bhours?\b.{0,20}\b(per|a|each) week\b/i, /\bweekly hours\b/i, /\bhow many hours\b/i],
  },
  {
    key: "english_proficiency",
    patterns: [
      /\benglish\b.{0,40}\b(proficien\w*|fluen\w*|level|ability|skills?|(first|second|additional|native) language)\b/i,
      /\b(proficien\w*|fluen\w*)\b.{0,30}\benglish\b/i,
      /\bnative (english|speaker)\b/i,
    ],
  },
  // "What is your level of proficiency in using Microsoft Office applications
  // (such as Word, Excel, and Outlook)?" (Nisbets, 14 October 2026). A level,
  // never a years question: those name years and are answered from the Office
  // years line instead.
  {
    key: "office_proficiency",
    patterns: [
      /^(?!.*\byears?\b)(?=.*\b(?:proficien\w*|level|rate|rating|skill\w*|competen\w*|confident|how (?:good|comfortable))\b).*(?:\b(?:microsoft|ms) (?:office|365|word|excel|powerpoint|outlook)\b|\boffice 365\b)/i,
      // A bare product name counts only capitalised: "your ability to excel under
      // pressure" is not a question about Excel.
      /^(?!.*\b[Yy]ears?\b)(?=.*\b(?:[Pp]roficien\w*|[Ll]evel|[Rr]ate|[Rr]ating|[Ss]kill\w*|[Cc]ompeten\w*|[Cc]onfident)\b).*\b(?:Word|Excel|PowerPoint|Outlook)\b/,
    ],
  },
  {
    key: "security_clearance",
    patterns: [/\b(security|baseline|nv ?[12]|negative vetting|government|defen[cs]e|agsva)\b.{0,20}\bclearance\b/i],
  },
  // "or equivalent" is left out: "a Master's degree or equivalent experience"
  // asks something a No would misstate.
  { key: "masters_degree", patterns: [/^(?!.*\bequivalent\b).*\bmaster'?s?\b.{0,20}\b(degree|qualification)\b/i] },
  // "Have you completed a chartered accountant (CA) qualification?" (Pet O) and
  // "Do you have a Certificate IV in Training and Assessment?" (Equinim), 14
  // October 2026. Holding a professional credential and nothing wider: a
  // numbered certificate, a certification, a chartered or CPA designation. A
  // degree, experience, something being studied for or that could be obtained,
  // a school certificate and the workplace tickets (first aid, RSA, white card,
  // food safety) are all left out, because "Certifications held: none" was
  // written about professional credentials and says nothing about them.
  {
    key: "certifications",
    patterns: [
      /^(?!.*\b(?:degree|bachelor|master'?s?|diploma|university|tertiary|school|hsc|year 12|experience|working towards|studying|currently (?:completing|enrolled|undertaking)|in progress|willing|able to|obtain|or higher|or above|or equivalent|police|first aid|cpr|food|safety|white card|construction|rsa|responsible service|rcg|licen[cs]e|clearance|children|wwcc|forklift)\b)(?=.*\b(?:completed|hold|have|obtained|attained|possess)\b).*(?:\bcertificate (?:i{1,3}|iv|v|[1-5])\b|\bcert\.? ?(?:i{1,3}|iv|[1-4])\b|\bcertification\b|\bcertified\b|\bchartered\b|\bcpa\b|\(ca\)|\bca qualification\b|\baccredit\w*\b)/i,
    ],
  },
  { key: "actuarial_exemptions", patterns: [/\bactuar\w*\b.{0,60}\bexempt\w*\b|\bexempt\w*\b.{0,60}\bactuar\w*\b/i] },
  // Ahead of `qualification_computer_science`: "Which best describes your
  // degree?" and "What is your degree discipline?" (Hampshire Property Group,
  // 13 October 2026) ask which field, not which level.
  {
    key: "degree_discipline",
    patterns: [
      /\bwhich (?:best )?describes your (?:degree|field of study)\b/i,
      /\bdegree (?:discipline|major|field|area|subject)\b/i,
      /\b(?:field|area|discipline) of (?:study|your degree)\b/i,
      /^discipline\b/i,
      /\bwhat (?:is|was) your (?:major|degree discipline)\b/i,
    ],
  },
  {
    key: "reason_for_leaving",
    patterns: [
      /\breasons? for (leaving|departure|wanting to leave)\b/i,
      /\bwhy (did|have) you (leave|left)\b/i,
      /\bwhy did your (last |previous |most recent )?(role|employment|position|job) end\b/i,
    ],
  },
  // Ahead of the general name rules: a form that splits the name into two boxes
  // asks for them by these labels, and "First Name" also matches /\bname\b/.
  {
    key: "preferred_name",
    patterns: [
      /\bpreferred (first )?name\b/i,
      /\bname you'?d prefer\b/i,
      /\bwhat should we call you\b/i,
      /\bgoes by\b/i,
      /\bnickname\b/i,
    ],
  },
  { key: "first_name", patterns: [/^first name$/i, /^given names?$/i, /\bfirst name\b/i] },
  {
    key: "last_name",
    patterns: [/^(last|family) name$/i, /^surname$/i, /\b(last|family) name\b/i, /\bsurname\b/i],
  },
  { key: "full_name", patterns: [/^(full |legal )?name$/i, /\bfull name\b/i, /\blegal name\b/i] },
  { key: "email", patterns: [/^e-?mail( address)?$/i, /\be-?mail address\b/i] },
  {
    key: "phone",
    patterns: [/^(phone|mobile|telephone|contact number)( number)?$/i, /\bphone number\b/i, /\bmobile number\b/i],
  },
  {
    key: "street_address",
    patterns: [/^(street |home |residential )?address( line ?1)?$/i, /\bstreet address\b/i],
  },
  // Ahead of `location`, whose pattern takes a bare "City".
  { key: "city", patterns: [/\bcity only\b/i, /^\s*(current )?city\s*[*:]*\s*$/i, /\bwhich city\b/i] },
  { key: "wam", patterns: [/\b(WAM|weighted average mark|GPA|grade point average)\b/i] },
  {
    key: "forklift_licence",
    patterns: [/\bforklift\b.{0,30}\b(licen[cs]e|ticket)\b/i, /\b(licen[cs]e|ticket)\b.{0,20}\bforklift\b/i],
  },
  {
    key: "location",
    patterns: [
      SUBURB_FIELD,
      STATE_FIELD,
      POSTCODE_FIELD,
      /^(current )?(location|city|suburb|city and state|city, state)$/i,
      /\bwhere are you (currently )?(located|based)\b/i,
      /\bcurrent location\b/i,
      SYDNEY_BASED,
    ],
  },
  {
    key: "linkedin_url",
    patterns: [/\blinkedin\b/i],
  },
  { key: "github_url", patterns: [/\bgithub\b/i, /\bgit hub\b/i] },
  {
    key: "portfolio_url",
    patterns: [/\bportfolio\b/i, /\bpersonal (web ?site|url)\b/i, /\bbehance\b/i, /\bdribbble\b/i],
  },
  {
    key: "country",
    patterns: [
      /^country$/i,
      // An ATS field name used as the label: "CandidateAddressCountry".
      /^(?:candidate)?(?:address)?country$/i,
      /\bcountry of residence\b/i,
      /\bcountry (in which|where) you\b/i,
      /\bwhich country\b/i,
      /\bfrom where do you intend to work\b/i,
      /\bcountry you (are|will be) (located|based|working)\b/i,
      /\bplease (choose|select) the country\b/i,
    ],
  },
  // The "or previous" and "most recent" wordings go first, and the ordering is
  // load-bearing in the same way work authorisation's is.
  //
  // Both profiles record a current employer of "N/A — between roles", which is
  // true. A form asking "Who is your current or previous employer?" is not asking
  // that question: a previous employer plainly exists, and answering N/A would be
  // false rather than merely unhelpful. With `current_employer` matched first,
  // "current or previous" fell into it, because "current" appears in both.
  {
    key: "most_recent_employer",
    patterns: [
      /\bcurrent or previous employer\b/i,
      /\bprevious (or current )?employer\b/i,
      /\bmost recent employer\b/i,
      /\blast employer\b/i,
    ],
  },
  {
    key: "most_recent_title",
    patterns: [
      /\bcurrent or previous (job )?title\b/i,
      /\bprevious (or current )?(job )?title\b/i,
      /\bmost recent (job )?title\b/i,
      /\blast (job )?title\b/i,
    ],
  },
  // Ahead of `current_employer`, and for the same reason work authorisation
  // leads the table. "How much notice are you required to give your current
  // employer?" contains the words "current employer", so with the employer rule
  // first this question was answered with the name of an employer — into a
  // dropdown offering "None, I'm ready to go now" and "1 week".
  { key: "notice_period", patterns: [/\bnotice period\b/i, /\bhow much notice\b/i, /\bnotice.{0,20}required to give\b/i] },
  {
    key: "police_check",
    patterns: [
      /\bpolice (check|certificate|clearance)\b/i,
      /\bnational police\b/i,
      /\bcriminal record check\b/i,
    ],
  },
  {
    key: "qualification_computer_science",
    patterns: [
      /\b(completed|hold|have) a qualification in\b/i,
      /\bhighest (level of )?(education|qualification)\b/i,
      /\bwhat qualification\b/i,
    ],
  },
  {
    key: "recent_graduate",
    patterns: [
      /\brecent (university |uni )?graduate\b/i,
      /\bare you a (recent )?graduate\b/i,
      /\bgraduation (date|year)\b/i,
      /\bwhen (did|will) you graduate\b/i,
      /\bgraduating in\b/i,
      /\bwhat year did you (graduate|complete)\b/i,
      /\byear (of|you) (graduation|graduated|completed)\b/i,
      /\bwhich year did you graduate\b/i,
      // "Have you completed your first Bachelor's before or after 2020?" (FDM,
      // 25 September 2026). Only the before-or-after wording: routed on
      // "completed your degree" alone, "Have you completed your degree in 2020
      // or later?" reached answerFromGraduationYear and came back No for a
      // 2025 graduate, because 2020 is not the year on record. See
      // BEFORE_OR_AFTER, which is the only thing that answers this shape.
      /\bcompleted your (?:first )?(?:bachelor|degree|undergraduate)[^?]{0,80}\b(?:before|prior to|after)\s+or\s+(?:before|after)\b/i,
      CURRENTLY_STUDYING,
      COMPLETED_BY,
    ],
  },
  {
    key: "current_employer",
    patterns: [/^current (company|employer)$/i, /\bcurrent employer\b/i, /\bcurrent company\b/i],
  },
  {
    key: "current_title",
    patterns: [/^current (title|job title|role|position)$/i, /\bcurrent job title\b/i],
  },
  {
    key: "referral_source",
    patterns: [
      /\bhow did you hear\b/i,
      /\bhow (did|do) you (find|learn)\b/i,
      /\breferral source\b/i,
      // "Where have you seen or searched for this position in the first place?" (MONEYME, 15 October 2026)
      /\bwhere (?:did|have) you (?:first )?(?:see|seen|find|found|hear|heard|search\w*)\b.{0,40}\b(?:position|role|job|ad|advert\w*|vacancy)\b/i,
    ],
  },
  { key: "visa_subclass", patterns: [/\bvisa (subclass|type|number)\b/i, /\bsubclass\b/i] },
  // A form's title field, never a job title: only the word "salutation", which
  // ATS field names carry ("CandidateSalutation").
  { key: "salutation", patterns: [/salutation/i] },
  {
    key: "data_platforms",
    patterns: [/\bcloud[- ]based data platforms?\b/i, /\bdata platforms?\b.{0,40}\bprogramming languages?\b/i],
  },
  {
    key: "availability",
    patterns: [
      /\b(when (can|could) you (start|commence))\b/i,
      // "When are you able to start?" (TMGM, 14 October 2026)
      /\bwhen (?:are|would|will) you (?:be )?(?:able|available) to (?:start|commence)\b/i,
      /\b(start|commencement|availability) date\b/i,
      /\bhow soon\b/i,
      /\bavailab(le|ility)\b/i,
      // "Can you start immediately?" names no availability at all.
      AVAILABLE_IMMEDIATELY,
    ],
  },
  { key: "notice_period", patterns: [/\bnotice period\b/i, /\bhow much notice\b/i] },
  {
    key: "years_experience_professional",
    // Ahead of the general rule, because a question that says "professional",
    // "commercial" or "paid" is the one Danny's USER.md warns about by name:
    // "If a form distinguishes professional or commercial experience, the answer
    // there is under one year."
    patterns: [
      /\byears? of (professional|commercial|paid|industry|full-?time)\b/i,
      /\b(professional|commercial|paid|industry) .{0,20}\bexperience\b.{0,20}\byears?\b/i,
    ],
  },
  {
    key: "years_experience_ai",
    patterns: [
      /\byears?\b.{0,40}\b(ai|artificial intelligence|machine learning|llm|copilot|pair programming with ai|ai-assisted)\b/i,
      /\b(ai|ai-assisted|generative ai)\b.{0,30}\byears?\b/i,
    ],
  },
  {
    key: "years_experience",
    patterns: [/\bhow many years\b/i, /\byears? of experience\b/i, /\byears'? experience\b/i],
  },
  {
    key: "car_access",
    patterns: [/\b(own|access to) a (car|vehicle)\b/i, /\breliable (car|vehicle|transport)\b/i],
  },
  {
    key: "drivers_licence",
    patterns: [/\bdriver'?s? (licence|license)\b/i, /\bfull (australian )?licence\b/i],
  },
  {
    key: "language_mandarin",
    patterns: [/\bmandarin\b/i, /\b(chinese|putonghua)\b.{0,20}\b(proficien|fluen|speak)\b/i],
  },
  {
    key: "salary_expectation",
    patterns: [
      /\bsalary expectation/i,
      /\bexpected salary\b/i,
      /\bremuneration expectation/i,
      /\bwhat are your salary\b/i,
      /\bdesired (salary|compensation)\b/i,
      // "Desired Total Salary Package:" and an ATS field named
      // "CandidateDesiredSalary" (2 October 2026).
      /\bdesired\b.{0,20}\b(salary|package|remuneration)\b/i,
      /^candidatedesiredsalary$/i,
      /\bcompensation expectation/i,
      /\bpay expectation/i,
      // "What's your expected annual base salary?" — the words are separated, so
      // the adjacent-pair patterns above all miss it.
      /\bexpected\b.{0,25}\b(salary|remuneration|package|rate)\b/i,
      /\bsalary\b.{0,20}\bexpect/i,
      /\bbase salary\b/i,
      // "What salary are you looking for?" (Wittner Shoes, 15 October 2026)
      /\bwhat salary\b.{0,20}\b(?:looking|seeking|after|want|hoping)\b/i,
    ],
  },
  { key: "salary_day_rate", patterns: [/\bday rate\b/i, /\bdaily rate\b/i, /\bhourly rate\b/i] },
  {
    key: "wwcc",
    patterns: [
      /\bworking with children\b/i,
      /\bwwcc?\b/i,
      /\bwwvp\b/i,
      /\bblue card\b/i,
      /\bochre card\b/i,
    ],
  },
];

/**
 * Yes/No questions the bank can answer, and the value shapes that answer them.
 *
 * Each entry says: when the question looks like this, and the bank's value for
 * this key looks like that, the answer is this option. Everything unlisted stays
 * unresolved. Read the polarity of each row carefully — two of them are the same
 * fact answered in opposite directions.
 */
interface Entailment {
  key: ApplyAnswerKey;
  question: RegExp;
  /** Value shapes that make the answer affirmative. */
  yes?: RegExp;
  /** Value shapes that make the answer negative. */
  no?: RegExp;
}

const ENTAILMENTS: Entailment[] = [
  {
    // "Are you legally entitled to work in Australia?" — a citizen or PR is yes.
    key: "work_rights",
    // `\w*` on the two verbs that inflect. The bare form matched none of the ten
    // "Are you authorized to work in..." questions in the survey, because the
    // word boundary after "authoriz" cannot fall before "ed". Same bug, same fix,
    // as the rule table above; they are separate patterns and were separately wrong.
    question:
      /\b(entitled|authoris\w*|authoriz\w*|eligible|permitted|able)\b.{0,40}\bwork\b|\bright to work\b|\bwork(ing)? rights\b/i,
    yes: /\b(citizen|permanent resident|pr\b|full working rights|unrestricted work)\b/i,
  },
  {
    // "Are you an Aus/NZ citizen or perm resident?" (1 October 2026). A citizen
    // answers Yes; the same record answers "or permanent resident" too.
    key: "work_rights",
    question: /\b(are you|do you hold)\b.{0,40}\b(citizen\w*|perm(?:anent)?\.? resid\w*)\b/i,
    yes: /\b(citizen|permanent resident)\b/i,
  },
  {
    // "Do you currently have a valid Australian work visa or are an Australian
    // Citizen?": one or the other, so a citizen is Yes. Only the "have/hold a
    // visa OR citizen" form: "a citizen or do you require a visa?" asks two
    // things and is left to the rows that read it.
    key: "work_rights",
    question: VISA_OR_CITIZEN,
    yes: /\b(citizen|permanent resident)\b/i,
  },
  {
    // The same fact, asked the other way round. A citizen does NOT require
    // sponsorship, so the correct answer here is No. Getting this row backwards
    // would tell an employer the opposite of the truth, which is why it is
    // written as its own rule rather than as a negation of the one above.
    key: "work_rights",
    // Wide `.{0,60}` because these are written at length: "Do you now, or will
    // you in the future, require immigration sponsorship for work authorisation".
    question:
      /\b(require|need|will you (now|need)|seeking)\b.{0,60}\b(sponsor\w*|visa support|work permit)\b|\bsponsorship\b.{0,15}\b(?:required|needed)\b/i,
    no: /\b(citizen|permanent resident|pr\b|no sponsorship|full working rights)\b/i,
  },
  {
    key: "car_access",
    question: /\b(own|have|access to)\b.{0,20}\b(car|vehicle)\b|\breliable transport\b/i,
    yes: /\b(owns|has|regular access|yes)\b/i,
  },
  {
    // "Do you have a current Police Check?" offers three choices — hold one, am
    // willing to get one, or no. The affirmative option begins "Yes", so the
    // ordinary yes/no picker resolves it once the answer is known to be a yes.
    // Nothing here selects "willing to undertake": that is a commitment, and it
    // is the operator's to make rather than a fallback for an unclear answer.
    key: "police_check",
    question: /\bpolice (check|certificate|clearance)\b|\bnational police\b/i,
    yes: /^yes\b/i,
    no: /^no\b/i,
  },
  {
    // Up to four words may sit between "start" and "immediately": Keegan Adams
    // asked "Are you available to start a new role immediately?" on 21 October
    // 2026, and the adjacent-words pattern refused it with the answer on record.
    key: "availability",
    question: AVAILABLE_IMMEDIATELY,
    yes: /\bimmediat/i,
  },
  {
    // "Are you based in Sydney?" (AAR Consulting, 29 September 2026) and "Are you
    // currently location in Sydney?". The record's location is Ashfield NSW, a
    // Sydney suburb, and the search is in Sydney only.
    key: "location",
    question: SYDNEY_BASED,
    yes: /\b(sydney|ashfield)\b/i,
  },
  // Danny's answers of 29 September 2026. Each records a plain Yes or No, so
  // each row reads only that word from the value.
  { key: "onsite_work", question: /\bon-?site\b/i, yes: /^yes\b/i },
  { key: "hybrid_work", question: /\bhybrid\b/i, yes: /^yes\b/i },
  { key: "forklift_licence", question: /\bforklift\b/i, yes: /^yes\b/i },
  { key: "commute", question: /\bcommut\w*\b/i, yes: /^yes\b/i },
  { key: "travel", question: /\btravel/i, yes: /^yes\b/i },
  // Polarity flips with the wording. A native speaker answers No to "Is English
  // your second language?", so that wording is matched first and the Yes row
  // refuses it outright rather than relying on the order.
  { key: "english_proficiency", question: /\b(second|additional|other) language\b|\bnon-?native\b|\besl\b/i, no: /^native\b/i },
  {
    key: "english_proficiency",
    question: /^(?!.*\b(second|additional|other) language\b|.*\bnon-?native\b).*\benglish\b/i,
    yes: /^native\b/i,
  },
  { key: "security_clearance", question: /\bclearance\b/i, no: /^no\b/i },
  { key: "masters_degree", question: /\bmaster/i, no: /^no\b/i },
  // "Certifications held: none" and "Actuaries Institute exemptions: None".
  // Only a No: neither line can say Yes to anything.
  { key: "certifications", question: /./, no: /^none\b/i },
  { key: "actuarial_exemptions", question: /./, no: /^none\b/i },
  {
    // "Do you have a current Australian driver's licence?" The record says "yes —
    // holds a current Australian driver's licence" and the Yes option was never
    // chosen, because only an exact match was tried (29 September 2026).
    key: "drivers_licence",
    question: /\b(driver'?s?|driving)\s+licen[cs]e\b|\bfull (australian )?licen[cs]e\b/i,
    yes: /^\s*yes\b|\bholds a (current|full)\b/i,
    no: /^\s*no\b/i,
  },
  {
    // "Do you have the ability to work from home when required?" The recorded
    // answer is a capability, so only a question asking about capability or
    // willingness is answered. Nothing here answers No: a question that the
    // recorded value does not affirm stays with the operator.
    key: "remote_work",
    question:
      /\b(able|ability|willing|happy|comfortable|open|prepared)\b.{0,30}\bwork(ing)? (from home|remotely)\b/i,
    yes: /\bcan work from home\b/i,
  },
];

/**
 * Answers that pick a specific option from a list longer than Yes/No.
 *
 * SEEK's standard work-rights question offers eleven options, from "I'm an
 * Australian citizen" through to "I require sponsorship to work for a new
 * employer (e.g. 482, 457)". None of them is the string the profile records, so
 * neither an exact match nor a yes/no entailment resolves it, and a question the
 * bank plainly answers was landing on the operator.
 *
 * Each rule is a triple: which key, what the recorded value has to look like,
 * and which option that licenses. `option` is matched against the whole option
 * label, anchored, so "I'm an Australian citizen" cannot be satisfied by
 * "I'm a permanent resident and/or NZ citizen" merely because both say citizen.
 *
 * Ordered, and the order matters: the first rule whose `value` matches wins, so
 * the most specific status is listed first. A profile whose value matches none
 * of them leaves the field unresolved, which is the safe direction — a wrong
 * answer here is a false statement about someone's immigration status.
 */
interface ChoiceRule {
  key: ApplyAnswerKey;
  question: RegExp;
  value: RegExp;
  option: RegExp;
}

// A question that offers the SEEK-style named statuses. "please confirm your
// eligibility to work in Australia" (PetSure, 30 August 2026) offers the same
// three options as SEEK's "Which of the following statements best describes
// your right to work in Australia?", and reached the rule table only to find
// no choice rule naming it.
// "What is your current visa status" (MONEYME, 15 October 2026) offers the same
// named statuses, and a citizen picks the anchored citizen option.
const WORK_STATUS_QUESTION =
  /\bright to work\b|\bwork(ing)? rights\b|\bdescribes your right\b|\beligib\w* to (?:live and )?work\b|\bentitle\w* to work\b|\b(?:visa|citizenship|residency) status\b/i;

const CHOICE_RULES: ChoiceRule[] = [
  // An English proficiency scale is read by rank in pickTopOfScale, not here.
  {
    // The statement itself, offered to tick: "I am an Australian citizen or
    // permanent resident" (Royal Far West, 14 October 2026). Anchored, so a
    // citizen never ticks a statement about a visa or a "not".
    key: "work_rights",
    question: /\bcitizen\b|\bpermanent resident\b/i,
    value: /\baustralian citizen\b/i,
    option: /^i(?: am|'m) an? australian citizen(?: or (?:an? )?(?:australian )?permanent resident)?\.?$/i,
  },
  // "What level of security clearance do you hold?" offers levels, and the
  // recorded No is the option saying there is none.
  {
    key: "security_clearance",
    question: /\bclearance\b/i,
    value: /^no\b/i,
    option: /^(none|nil|no clearance|n\/a|not applicable|i do not|i don'?t)\b/i,
  },
  {
    key: "work_rights",
    question: WORK_STATUS_QUESTION,
    value: /\baustralian citizen\b/i,
    option: /^i'?m an australian citizen$/i,
  },
  {
    // Recruiter forms name the status without the SEEK phrasing: "Citizen /
    // Resident" (RecruitShop, 28 September 2026). Anchored at the start, so a
    // citizen never selects "Not eligible to live and work" or a visa option.
    key: "work_rights",
    question: WORK_STATUS_QUESTION,
    value: /\baustralian citizen\b/i,
    option: /^(australian )?citizen\b/i,
  },
  {
    key: "work_rights",
    question: WORK_STATUS_QUESTION,
    value: /\b(permanent resident|\bpr\b|nz citizen|new zealand citizen)\b/i,
    option: /^i'?m a permanent resident\b/i,
  },
  {
    // "How much notice are you required to give your current employer?", whose
    // first option reads "None, I'm ready to go now". Someone between roles owes
    // no notice, and the profile records immediate availability — the same fact
    // its own caution insists on: write immediate availability, not a period.
    key: "notice_period",
    question: /\bnotice\b/i,
    value: /\bimmediat/i,
    option: /^(none\b|no notice\b|i'?m available now\b|immediate(?:ly)?\b|available immediately\b|0 (?:weeks?|days?)\b)/i,
  },
  {
    // "Have you completed a qualification in computer science?" offers a ladder
    // from certificate to doctorate. Anchored to the plain bachelor option so it
    // cannot select "(Honours)", which is a different award he does not hold.
    key: "qualification_computer_science",
    question: /\bqualification\b|\bhighest (level of )?(education|qualification)\b/i,
    value: /\bbachelor\b/i,
    option: /^yes,? bachelor degree$/i,
  },
  {
    // "What's your highest level of education?" (Windcave, 28 September 2026)
    // lists the award itself rather than "Yes, ...". Still anchored, so
    // "Bachelor Degree (Honours)" is never chosen.
    key: "qualification_computer_science",
    question: /\bhighest (level of )?(education|qualification)\b/i,
    value: /\bbachelor\b/i,
    option: /^bachelor'?s?( degree)?$/i,
  },
];

/**
 * Question shapes that ask whether someone has worked in a field.
 *
 * Matched loosely on purpose — the domain itself is what has to match tightly,
 * and it is matched separately below. "Do you have exposure to Financial Crime,
 * including AML, KYC, CTF, Fraud, Transaction Monitoring or Sanctions" and "Do
 * you have experience in machine learning?" are the same question wearing
 * different clothes.
 */
// "Have you had experience recommending, upselling or cross-selling products"
// (Tenacity CX, 14 October 2026) asks the same thing in the past tense.
const EXPOSURE_QUESTION =
  /\b(exposure to|experience (?:with|in|of)|worked (?:with|in|on)|background in|familiar(?:ity)? with|knowledge of|skilled in|proficien\w* (?:with|in))\b|\bdo you have\b.{0,60}\bexperience\b|\bhave you (?:had|got|gained)\b.{0,40}\bexperience\b/i;

/**
 * A question asking for an amount of experience rather than whether any exists.
 *
 * "Do you have 3+ years of AWS DevOps experience?" reads as an exposure question
 * and names a declared domain, but a declaration says the experience exists and
 * nothing about how much. Answering Yes there would be a claim about duration the
 * record never made, so such a question stays with the operator.
 */
const DURATION_QUESTION = /\b\d+\s*\+?\s*(years?|yrs?|months?)\b|\byears?\b/i;

/**
 * Answer a domain-exposure question from the profile's declarations.
 *
 * Returns the option to pick, or null when no declared domain is named in the
 * question. Null is the common case and the correct one: an undeclared domain
 * lands on the operator rather than being answered No, because "we have never
 * discussed this" and "he has none" are different statements and only one of
 * them is his to make.
 */
function answerFromDomains(
  label: string,
  options: string[],
  domains: DomainExposure[],
): { value: string; domain: DomainExposure } | null {
  if (!EXPOSURE_QUESTION.test(label)) return null;
  if (DURATION_QUESTION.test(label)) return null;
  const haystack = label.toLowerCase();

  // Longest term first, so "machine learning" is preferred over "data" when a
  // question names both and they belong to different declarations.
  const candidates = domains
    .flatMap((domain) => domain.terms.map((term) => ({ domain, term })))
    .sort((a, b) => b.term.length - a.term.length);

  for (const { domain, term } of candidates) {
    if (!termNamed(haystack, term, label)) continue;
    const option = pickOption(options, domain.has ? "yes" : "no");
    if (option) return { value: option, domain };
  }
  return null;
}

/**
 * Whether a question names a declared term: verbatim, and nothing looser.
 *
 * Stem matching was tried here on 26 September 2026 so that "experience
 * automating functional and non-functional tests" (Elegant Media) could reach
 * the "test automation" declaration written from it, and was taken out the
 * same day on review: "data" reached "database", "test frameworks" reached
 * "regulatory frameworks and compliance testing", and each was a Yes typed
 * onto a form as a fact about a person. The Elegant Media question is reached
 * instead by the declaration quoting it, which `domainTerms` in answers.ts
 * picks up verbatim.
 */
/** Office products whose names are also ordinary words. */
const PRODUCT_WORDS = new Set(["word", "excel", "teams", "outlook", "access", "project", "publisher"]);

function termNamed(haystack: string, term: string, original: string = haystack): boolean {
  // A product named by an ordinary word counts only as the product's name, a
  // capitalised whole word. The Microsoft Office declaration (16 October 2026)
  // also covers Word, Outlook and Teams, and "Do you have experience leading
  // teams?" is not a question about Microsoft Teams.
  if (PRODUCT_WORDS.has(term)) {
    return new RegExp(`(?<![A-Za-z0-9])${term[0].toUpperCase()}${term.slice(1)}(?![A-Za-z0-9])`).test(original);
  }
  // A short term is a whole word or nothing: "pos" inside "position", "sql"
  // inside "nosql". Longer terms keep the verbatim substring match above.
  if (term.length <= 4) {
    // Lookarounds rather than \b: "c#" ends in a non-word character, where \b
    // cannot fall before a space.
    return new RegExp(`(?<![a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9#+])`).test(haystack);
  }
  return haystack.includes(term);
}

/**
 * "Have you completed your first Bachelor's before or after 2020?" (FDM Group,
 * 25 September 2026). The options are the two sides of a year and the
 * graduation date on record is on one of them. The same arithmetic as
 * answerFromGraduationYear: two stated facts, no judgement. A graduation IN the
 * year asked is on neither side and stays with the operator, as does a question
 * naming no year or a record with no readable one.
 */
const BEFORE_OR_AFTER = /\b(?:before|prior to)\s+or\s+after\s+((?:19|20)\d{2})\b|\bafter\s+or\s+before\s+((?:19|20)\d{2})\b/i;

function answerBeforeOrAfter(label: string, options: string[], graduation: string): string | null {
  const asked = BEFORE_OR_AFTER.exec(label);
  const graduated = /\b(19|20)\d{2}\b/.exec(graduation);
  if (!asked || !graduated) return null;
  const year = Number(asked[1] ?? asked[2]);
  const got = Number(graduated[0]);
  if (got === year) return null;
  const side = got > year ? /\bafter\b/i : /\b(?:before|prior)\b/i;
  return options.find((o) => side.test(o)) ?? null;
}

/**
 * Answer "are you a recent graduate?" by comparing years, not words.
 *
 * The question names its own window — "Are you a recent university graduate?
 * (2024, 2025 or graduating in 2026)" — and the profile records a graduation
 * date. Neither a fixed regex nor a value-to-option table can bridge those,
 * because the window is different on every form.
 *
 * So the years are read out of the question and the graduation year is checked
 * against them. That is arithmetic on two stated facts rather than a judgement:
 * if the employer's list contains the year on record, the answer is yes; if it
 * plainly does not, no. A graduation value with no readable year returns null
 * and the field stays unresolved.
 */
/**
 * "What year did you graduate?" (The Aquarium, 26-27 September 2026), and its
 * "year of graduation" wording. Asks for a year, not whether one falls in a list.
 */
const WHAT_YEAR_GRADUATED =
  /\bwhat year did you (graduate|complete)\b|\byear (of|you) (graduation|graduated|completed)\b|\bwhich year did you graduate\b/i;

/**
 * The recorded graduation year, as the field takes it.
 *
 * A text box gets the four-digit year copied out of the record. A list gets the
 * option that is exactly that year, and nothing else: "2025 or later" and a
 * range are claims about a span, and a neighbouring year is simply false. No
 * year in the record, or no exact option, leaves the field with the operator.
 */
function answerGraduationYear(field: PlannedField, graduation: string): string | null {
  const year = /\b(?:19|20)\d{2}\b/.exec(graduation)?.[0];
  if (!year) return null;
  const options = field.options ?? [];
  if (options.length === 0) return field.input_type === "text" || field.input_type === "textarea" ? year : null;
  return options.find((o) => o.trim() === year) ?? null;
}

function answerFromGraduationYear(
  label: string,
  options: string[],
  graduation: string,
): string | null {
  const graduated = /\b(19|20)\d{2}\b/.exec(graduation);
  if (!graduated) return null;

  // A year named as the edge of a range is not a list to be a member of.
  // "Have you completed your degree in 2020 or later?" holds the year 2020,
  // a 2025 graduate is not "in 2020", and membership answered No -- a false
  // statement. A range is arithmetic BEFORE_OR_AFTER does for its one shape;
  // every other range wording stays with the operator.
  if (/\b(?:or later|or earlier|or before|or after|since|onwards|from|between|prior to|before|after)\b/i.test(label)) return null;

  const asked = [...label.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => Number(m[1]));
  if (asked.length === 0) return null;

  return pickOption(options, asked.includes(Number(graduated[0])) ? "yes" : "no");
}

/**
 * SEEK's "How many years' experience do you have as an X?" question.
 *
 * It is on most SEEK ads, the X is a different role every time, and the options
 * are a graduated band: No experience, Less than 1 year, 1 year, 2 years...
 *
 * The recorded answer cannot be copied into it — "about four years of practice
 * since January 2022" is not one of the choices — so these were all landing on
 * the operator, seven of them in a batch of eight roles.
 *
 * The profile settles it, and says so explicitly: "If a form distinguishes
 * professional or commercial experience, the answer there is under one year."
 * A question naming a specific role is distinguishing exactly that. So the
 * answer is the band that means under a year.
 *
 * **Not "No experience".** That is a stronger claim than the record supports —
 * he has done full-stack work at Harbourline Tax, so zero would be false there — and
 * this rule cannot tell which roles he has held. "Less than 1 year" is true for
 * every role on this profile: it never overclaims, and it never claims a zero
 * that is wrong. A profile whose professional experience is not under a year
 * does not match this rule at all and the question stays with the operator.
 */
const YEARS_AS_A_ROLE =
  /\bhow many years\b.{0,60}\bexperience\b|\byears'? experience\b.{0,40}\b(as|in|with)\b|\bhow many years of\b/i;

/**
 * A role the software-years statement speaks for. "Engineer" alone is not one:
 * a civil or mechanical engineer is not a developer.
 */
const SOFTWARE_ROLE =
  /\b(software|developer|programmer|full[\s-]?stack|front[\s-]?end|back[\s-]?end|web|devops)\b/i;

/** Word numbers a recorded answer may use, as the bands spell them in digits. */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/**
 * The band holding a recorded number of years: "3 years" exactly, or a range
 * such as "2-4 years" that contains it. "More than 5 years" and similar open
 * bands are never chosen, since they assert a floor the record does not.
 */
function pickYearsBand(options: string[], recorded: string): string | null {
  const text = recorded.toLowerCase();
  const digit = /\b(\d{1,2})\b/.exec(text)?.[1];
  const word = Object.keys(NUMBER_WORDS).find((w) => new RegExp(`\\b${w}\\b`).test(text));
  const years = digit !== undefined ? Number(digit) : word !== undefined ? NUMBER_WORDS[word] : NaN;
  if (!Number.isFinite(years)) return null;
  for (const option of options) {
    const o = option.trim().toLowerCase();
    if (new RegExp(`^${years}\\+?\\s*years?$`).test(o)) return option;
  }
  for (const option of options) {
    const range = /^(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*years?$/.exec(option.trim().toLowerCase());
    if (range && Number(range[1]) <= years && years <= Number(range[2])) return option;
  }
  return null;
}

/** The band meaning "some, but under a year". Ordered by preference. */
const UNDER_A_YEAR = [/^less than 1 year$/i, /^under 1 year$/i, /^less than one year$/i, /^0-1\b/];

/** True when the profile's professional experience is stated as under a year. */
function professionallyUnderAYear(bank: Map<ApplyAnswerKey, ApplyAnswer>): boolean {
  const professional = bank.get("years_experience_professional");
  if (!professional || professional.state !== "answered" || !professional.value) return false;
  const value = professional.value.toLowerCase();
  if (/\b(month|months|weeks?)\b/.test(value)) return true;
  if (/\bunder (a|one|1) year\b|\bless than (a|one|1) year\b/.test(value)) return true;
  return false;
}

/**
 * A years question that names nothing: "How many years of experience do you
 * have?". The only shape USER.md records the bare four-year answer for.
 */
const BARE_YEARS =
  /^(?:how many |number of |total )?years?(?:['’]s?)?\s*(?:of\s+)?(?:experience|exp)(?:\s+do you have)?(?:\s+(?:in total|overall|altogether))?$/i;

/** A scope too vague to say which kind of role it means: "in a similar role", "of work experience". */
const VAGUE_SCOPE =
  /\b(similar|relevant|related|this|that|such|same|equivalent|above|these|those)\b|^(work|working|job|employment|career|total|overall|general|practical|hands-on|previous|prior|life)$/i;

/** The products the recorded Office years line names: Microsoft Office, Word, PowerPoint and Excel. */
const OFFICE_YEARS_TOOL = /^(?:microsoft |ms )?(?:office(?: suite| applications| products| programs)?|word|excel|powerpoint)$/i;

/**
 * SQL itself, as the recorded SQL years line names it (29 October 2026). Never a
 * database product -- MySQL, PostgreSQL, SQL Server, T-SQL, PL/SQL -- which is
 * a different claim from writing SQL.
 */
const SQL_YEARS_TOOL = /^(?:sql|sql quer(?:y|ies|ying)|writing sql|structured query language)$/i;

/** What a "how many years" question asks about. */
type YearsScope =
  | { kind: "bare" }
  | { kind: "tools"; items: string[] }
  | { kind: "role"; software: boolean }
  | { kind: "unclear" };

function splitItems(text: string): string[] {
  return text
    .split(/,|\band\b|\bor\b|&|\/|\+/i)
    .map((t) => t.replace(/[()]/g, "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter((t) => t !== "");
}

/**
 * Read what a years question is scoped to, from its own words.
 *
 * Mitsui Sumitomo's Data Analyst form (14 October 2026) asked "How many years'
 * experience do you have as a Data Analyst?" and "How many years of experience
 * do you have using Microsoft Excel, Power BI and SQL?" in free-text boxes, and
 * both were typed "about four years of practice since January 2022" -- the
 * answer USER.md keeps for a bare years question and says every non-software
 * role must not get. A text box has no band to narrow the claim, so the scope
 * has to be read before anything is typed.
 */
function yearsScope(label: string): YearsScope {
  const q = label.replace(/[\s?*:.]+$/, "").trim();
  if (BARE_YEARS.test(q)) return { kind: "bare" };
  const using = /\b(?:using|with)\s+(.+)$/i.exec(q);
  // "with software development" names a discipline, not a tool.
  if (using && SOFTWARE_ROLE.test(using[1]) && /\b(development|engineering|programming)\b/i.test(using[1])) {
    return { kind: "role", software: true };
  }
  if (using) return { kind: "tools", items: splitItems(using[1]) };
  const of = /\byears?(?:['’]s?)?\s+of\s+(.+?)\s+experience\b/i.exec(q);
  if (of && splitItems(of[1]).some((item) => OFFICE_YEARS_TOOL.test(item) || SQL_YEARS_TOOL.test(item))) {
    return { kind: "tools", items: splitItems(of[1]) };
  }
  const object = (/\bas\s+(?:an?\s+)?(.+)$/i.exec(q) ?? /\bin\s+(?:an?\s+|the\s+)?(.+)$/i.exec(q) ?? of)?.[1]?.trim();
  if (object === undefined || object === "" || VAGUE_SCOPE.test(object)) return { kind: "unclear" };
  return { kind: "role", software: SOFTWARE_ROLE.test(object) };
}

/**
 * The band a recorded floor ("five or more years") entails: "5+ years", "5 years
 * or more", "More than 4 years". Never "5 years" or "More than 5 years" for a
 * floor of five -- the first caps what the record leaves open, the second
 * claims more than it says -- and never a closed range. The highest entailed
 * floor wins, so "5+" is preferred over "3+" when both are offered.
 */
function pickYearsFloorBand(options: string[], recorded: string): string | null {
  const text = recorded.toLowerCase();
  const digit = /\b(\d{1,2})\b/.exec(text)?.[1];
  const word = Object.keys(NUMBER_WORDS).find((w) => new RegExp(`\\b${w}\\b`).test(text));
  const floor = digit !== undefined ? Number(digit) : word !== undefined ? NUMBER_WORDS[word] : NaN;
  if (!Number.isFinite(floor)) return null;
  // "more than five" is a strict floor; "five or more" and "5+" are inclusive.
  const strict = /\b(more than|over)\b/.test(text);
  if (!strict && !/\bor more\b|\+|\bat least\b|\bor longer\b/.test(text)) return null;

  let best: { option: string; strength: number } | null = null;
  for (const option of options) {
    const o = option.trim().toLowerCase();
    const atLeast =
      /^(\d{1,2})\s*\+\s*(?:years?)?$/.exec(o) ??
      /^(\d{1,2})\s*years?\s*\+$/.exec(o) ??
      /^(\d{1,2})\s*(?:years?\s*)?(?:or more|and above|or longer|plus)(?:\s*years?)?$/.exec(o);
    const above = /^(?:more than|over)\s*(\d{1,2})\s*years?$/.exec(o);
    const n = Number((atLeast ?? above)?.[1] ?? NaN);
    if (!Number.isFinite(n)) continue;
    // ">= n" follows from ">= floor" when n <= floor; "> n" needs n < floor,
    // or n <= floor when the record is itself "more than".
    const entailed = atLeast ? n <= floor : strict ? n <= floor : n < floor;
    const strength = above ? n + 0.5 : n;
    if (entailed && (best === null || strength > best.strength)) best = { option, strength };
  }
  return best?.option ?? null;
}

/**
 * The band an exact recorded figure ("three years") entails: the band holding it
 * (`pickYearsBand`), or else the highest floor at or below it -- "3+ years", "1+
 * years", "More than 2 years" -- since an exact three is also at least three.
 * Never "More than 3 years", "4+" or "5+".
 */
function pickExactYearsBand(options: string[], recorded: string): string | null {
  return pickYearsBand(options, recorded) ?? pickYearsFloorBand(options, `${recorded} or more`);
}

/**
 * The recorded years lines a question naming tools may be answered from, each
 * with the tools it names and the band its figure entails. A question is
 * answered by one line only, and only when that line names every tool asked
 * about: Office and SQL are separate lines, so "Excel and SQL" stays with the
 * person.
 */
const TOOL_YEARS_LINES: ReadonlyArray<{ key: ApplyAnswerKey; tool: RegExp; band: (options: string[], recorded: string) => string | null }> = [
  // "five or more years" is a floor.
  { key: "years_experience_office", tool: OFFICE_YEARS_TOOL, band: pickYearsFloorBand },
  // "three years" is an exact figure.
  { key: "years_experience_sql", tool: SQL_YEARS_TOOL, band: pickExactYearsBand },
];

function isFreeText(field: PlannedField): boolean {
  return field.input_type === "text" || field.input_type === "textarea" || (field.options ?? []).length === 0;
}

/**
 * A years question, scoped before it is answered. Returns null to let the rest
 * of matchField decide, which it does for every band question it already
 * answered before 16 October 2026 except those naming tools.
 *
 * - Naming tools ("using Microsoft Excel, Power BI and SQL"): answered only from
 *   a recorded years line covering every tool named (TOOL_YEARS_LINES). One
 *   unrecorded tool keeps the whole question with the person, and so does a
 *   tool list with no line.
 * - Naming a role or field, in a text box: three years for a software one, from
 *   Danny's own statement; "Less than 1 year" for any other, the text form of
 *   the band a select already gets.
 * - Bare, in a text box: the recorded four-year answer, as USER.md says.
 * - Anything else in a text box ("relevant experience", "work experience")
 *   stays with the person. Which of those answers it means is not a rule.
 */
function answerYearsQuestion(
  field: PlannedField,
  label: string,
  key: ApplyAnswerKey,
  bank: Map<ApplyAnswerKey, ApplyAnswer>,
): PlannedField | null {
  const scope = yearsScope(label);
  const text = isFreeText(field);

  // Not for the professional key: five years of Office is practice, and a
  // question about professional years takes the professional answer.
  if (key === "years_experience" && scope.kind === "tools") {
    const line = TOOL_YEARS_LINES.find((l) => scope.items.length > 0 && scope.items.every((item) => l.tool.test(item)));
    if (line === undefined) return { ...field, answer_key: null, blocked_by: "no_matching_answer" };
    const recorded = bank.get(line.key);
    if (!recorded || recorded.state !== "answered" || !recorded.value) {
      return { ...field, answer_key: line.key, blocked_by: "answer_unanswered" };
    }
    if (text) return { ...field, answer_key: line.key, value: recorded.value };
    const band = line.band(field.options ?? [], recorded.value);
    return band
      ? { ...field, answer_key: line.key, value: band }
      : { ...field, answer_key: line.key, blocked_by: "no_matching_option" };
  }

  if (!text) return null;

  if (scope.kind === "role") {
    if (scope.software && key === "years_experience") {
      const software = bank.get("years_experience_software");
      if (software && software.state === "answered" && software.value) {
        return { ...field, answer_key: "years_experience_software", value: software.value };
      }
      return { ...field, answer_key: "years_experience_software", blocked_by: "answer_unanswered" };
    }
    if (professionallyUnderAYear(bank)) {
      return { ...field, answer_key: "years_experience_professional", value: UNDER_A_YEAR_TEXT };
    }
    return { ...field, answer_key: key, blocked_by: "no_matching_answer" };
  }
  // The AI line is its own recorded answer for a question about AI tooling.
  if (key === "years_experience_ai" || scope.kind === "bare") return null;
  return { ...field, answer_key: key, blocked_by: "no_matching_answer" };
}

/** "Less than 1 year" typed, the band SEEK offers for the same answer. */
const UNDER_A_YEAR_TEXT = "Less than 1 year";

/** A question asking how well, not whether. */
const LEVEL_QUESTION = /\b(level|rate|rating|how (?:proficient|skilled|good|confident|comfortable))\b/i;

/**
 * The top of an English scale, for a native speaker. "How would you rate your
 * English language skills?" stopped three forms from 14 to 16 October 2026
 * with nothing recorded; USER.md now says Native, and that a rating scale takes
 * its highest option. Ranked, because the options come in the employer's order
 * and "Advanced" listed before "Fluent" is not the higher of the two.
 */
const ENGLISH_SCALE: RegExp[] = [
  /^(?!.*\bnon[- ]?native\b).*\b(native|mother tongue|first language)\b/i,
  /\b(fluent|bilingual|full professional)\b/i,
  /\b(excellent|expert|exceptional|very good|superior)\b/i,
  /\b(advanced|proficient|professional working)\b/i,
];

function pickTopOfScale(options: string[], label: string): string | null {
  // A numbered scale's top is its largest number, unless the question says 1 is best.
  const numbers = options.map((o) => (/^\s*(\d{1,2})\s*$/.exec(o) ? Number(o) : NaN));
  if (options.length >= 3 && numbers.every(Number.isFinite)) {
    if (/\b1\s*(?:=|is|being)\s*(?:the\s+)?(?:best|highest|excellent|fluent|native)\b/i.test(label)) return null;
    return options[numbers.indexOf(Math.max(...numbers))];
  }
  const usable = options.filter((o) => !/\b(not|limited|basic|some|elementary|beginner|intermediate)\b/i.test(o));
  for (const level of ENGLISH_SCALE) {
    const hit = usable.find((o) => level.test(o));
    if (hit) return hit;
  }
  return null;
}

/** Office skill levels, highest last-but-one: Expert is the one level above Advanced. */
const OFFICE_LEVELS: [RegExp, number][] = [
  [/\b(expert|master\w*)\b/i, 5],
  [/\badvanced\b/i, 4],
  [/\b(proficient|strong|high|skilled|good)\b/i, 3],
  [/\b(intermediate|moderate|competent|working|average|fair)\b/i, 2],
  [/\b(basic|beginner|elementary|novice|limited|low|none|no experience)\b/i, 1],
];

/** A product the Office proficiency line does not cover. */
const UNCOVERED_OFFICE = /\b(power ?bi|access|visio|sharepoint|project|onenote|publisher|teams|power ?apps|power ?automate|dynamics|vba|macros?|pivot)\b/i;

/**
 * "Advanced", the level Danny recorded, or on a scale that tops out at Expert
 * without offering Advanced, the highest level below Expert, as he asked. A
 * scale offering neither stays with him.
 */
function pickOfficeLevel(options: string[], recorded: string): string | null {
  if (!/^advanced\b/i.test(recorded)) return null;
  const advanced = options.find((o) => /^advanced\b/i.test(o.trim()));
  if (advanced) return advanced;
  const rank = (o: string): number => OFFICE_LEVELS.find(([p]) => p.test(o))?.[1] ?? 0;
  if (!options.some((o) => rank(o) === 5)) return null;
  const below = options.filter((o) => rank(o) > 0 && rank(o) < 5).sort((a, b) => rank(b) - rank(a));
  return below[0] ?? null;
}

/**
 * The option naming one of the recorded degrees' disciplines: computer science
 * or IT first, then actuarial studies or mathematics, then STEM, which both
 * are. A multi-select ticks every option naming either degree. An option that
 * names neither is never chosen, whatever its neighbours.
 */
function pickDiscipline(options: string[], recorded: string, many: boolean): string | null {
  const computing = (o: string): boolean =>
    /\b(computer science|computing|information technology|software|computer engineering)\b/i.test(o) || /\b(IT|ICT)\b/.test(o);
  const actuarial = (o: string): boolean => /\b(actuarial|mathemat\w*|maths?|statistic\w*)\b/i.test(o);
  const stem = (o: string): boolean => /\bSTEM\b/.test(o);
  const usable = options.filter((o) => !/\b(not|none|other|no degree)\b/i.test(o));
  const tiers: ((o: string) => boolean)[] = [];
  if (/\bcomputer science\b/i.test(recorded)) tiers.push(computing);
  if (/\bactuarial\b/i.test(recorded)) tiers.push(actuarial);
  if (tiers.length === 0) return null;
  if (many) {
    const ticked = usable.filter((o) => tiers.some((t) => t(o)));
    if (ticked.length > 0) return ticked.join(MULTI_SEPARATOR);
  }
  for (const tier of [...tiers, stem]) {
    const hit = usable.find(tier);
    if (hit) return hit;
  }
  return null;
}

/**
 * The recorded lines read for a level, a field or a credential, ahead of the
 * free-text branch that would otherwise copy them whole. Null lets matchField
 * carry on.
 */
function answerRecordedScale(field: PlannedField, label: string, key: ApplyAnswerKey, recorded: string): PlannedField | null {
  const options = field.options ?? [];
  const text = isFreeText(field);
  const answered = (value: string | null): PlannedField =>
    value === null ? { ...field, answer_key: key, blocked_by: "no_matching_option" } : { ...field, answer_key: key, value };

  if (key === "english_proficiency" && !text && /^native\b/i.test(recorded) && !/\b(second|additional|other) language\b|\bnon-?native\b|\besl\b/i.test(label)) {
    const top = pickTopOfScale(options, label);
    if (top) return answered(top);
    return null; // a Yes/No wording goes on to the entailments
  }
  if (key === "office_proficiency") {
    if (UNCOVERED_OFFICE.test(label)) return { ...field, answer_key: key, blocked_by: "no_matching_answer" };
    return text ? answered(recorded) : answered(pickOfficeLevel(options, recorded));
  }
  if (key === "degree_discipline") {
    return text ? answered(recorded) : answered(pickDiscipline(options, recorded, field.input_type === "multiselect"));
  }
  if (key === "location" && !text && /\bwhere\b.{0,25}\b(based|located|live|living|reside|residing)\b/i.test(label)) {
    // "Where are you based?" and "Where are you currently located?" (Hampshire,
    // Housing Australia, 14 October 2026) offer places, not an address. The
    // most specific place the record names wins; Ashfield is a Sydney suburb, as
    // the Sydney-based entailment already reads it.
    const tiers: RegExp[] = [];
    if (/\b(ashfield|sydney)\b/i.test(recorded)) tiers.push(/^(?:greater )?sydney(?:\s*,?\s*(?:nsw|new south wales|australia))?\.?$/i);
    if (/\bNSW\b|\bnew south wales\b/i.test(recorded)) tiers.push(/^(?:nsw|new south wales)(?:\s*,?\s*australia)?\.?$/i);
    if (/\baustralia\b/i.test(recorded)) tiers.push(/^australia\.?$/i);
    for (const tier of tiers) {
      const place = options.find((o) => tier.test(o.trim()));
      if (place) return answered(place);
    }
    return null;
  }
  if ((key === "certifications" || key === "actuarial_exemptions") && text) {
    // A yes/no question gets the No the record entails; "Which ... do you
    // hold?" gets the recorded word itself.
    if (!/^none\b/i.test(recorded)) return null;
    return answered(/^(do|have|are|is|did|has)\b/i.test(label) ? "No" : "None");
  }
  return null;
}

/**
 * The lowest plausible salary the recorded expectation states.
 *
 * Read off the sentence rather than off the digits in it, and that distinction
 * cost two applications. The answer bank records its own provenance in the
 * value -- "$75,000+ per annum (minimum). Supplied by Sam Example 7 August 2026." --
 * and stripping every non-digit from that leaves `75,00072026`, which parses as
 * eight billion, exceeds every band on the form, and reports `no_matching_option`
 * on a question the profile answers. A recorded answer that reads as no answer
 * is the failure this repository keeps finding: the refusal is correct-looking
 * and the cause is invisible.
 *
 * So: prefer a figure the sentence marks as money -- `$75,000`, or `75k` -- and
 * only fall back to a bare number when it names none. A date, a version or a
 * count of years is then rejected by the plausibility bound rather than silently
 * understating what somebody will work for.
 */
function expectedSalary(expectation: string): number | null {
  const money =
    /\$\s*([\d][\d,]*(?:\.\d+)?)\s*(k|m)?/i.exec(expectation) ??
    /\b([\d][\d,]*(?:\.\d+)?)\s*(k|m)\b/i.exec(expectation) ??
    /\b([\d][\d,]*(?:\.\d+)?)\b/.exec(expectation);
  if (!money) return null;
  const raw = Number(money[1].replace(/,/g, ""));
  if (!Number.isFinite(raw) || raw === 0) return null;
  const suffix = (money[2] ?? "").toLowerCase();
  // "$80,000", "$80k" and a bare "80" are the same number written three ways.
  const amount = suffix === "m" ? raw * 1_000_000 : suffix === "k" || raw < 1000 ? raw * 1000 : raw;
  // A number that cannot be an annual salary is not one. Refusing here leaves
  // the question with the operator, which is what a value this cannot read
  // should do -- the alternative is picking a band off a year in the text.
  if (amount < 10_000 || amount > 2_000_000) return null;
  return amount;
}

/** Pick the salary band that first meets or exceeds the expectation. */
function pickSalaryBand(options: string[], expectation: string): string | null {
  const want = expectedSalary(expectation);
  if (want === null) return null;

  const banded = options
    .map((label) => {
      const m = /\$?\s*([\d,]+)\s*(k)?/i.exec(label);
      if (!m) return null;
      const n = Number(m[1].replace(/,/g, ""));
      if (!Number.isFinite(n)) return null;
      return { label, amount: m[2] ? n * 1000 : n < 1000 ? n * 1000 : n };
    })
    .filter((b): b is { label: string; amount: number } => b !== null)
    .sort((a, b) => a.amount - b.amount);

  // The first band at or above the expectation. Never a band below it: a salary
  // expectation understated to fit an option is a worse error than an unanswered
  // question, because it is acted on.
  return banded.find((b) => b.amount >= want)?.label ?? null;
}

/** Option labels that read as yes and as no, in the forms boards actually use. */
/**
 * Answer "are you flexible to relocate?" from a recorded home-city limit.
 *
 * The record says "Sydney only". A question asking about flexibility to move,
 * whether it names other cities ("either Sydney or Melbourne") or none at all, is
 * answered No, because the stated limit is exactly an absence of that
 * flexibility. A question whose only named destination is Sydney is not asking
 * him to move anywhere, and a No there would read as unwillingness to work where
 * he lives, so it stays with the operator.
 */
const RELOCATION_QUESTION =
  /\b(flexible|flexibility|willing|able|open|prepared|happy|consider)\b.{0,40}\brelocat\w*\b/i;
const OTHER_PLACES =
  /\b(melbourne|brisbane|perth|adelaide|canberra|hobart|darwin|gold coast|newcastle|wollongong|regional|interstate|overseas|anywhere|within australia|across australia|other (cities|states|locations))\b/i;

/** Whether a recorded graduation ("December 2025. UNSW...") is in the past. */
/** The last moment of a "Month YYYY" written in a string, or null. */
function endOfMonthIn(text: string): number | null {
  const m = /\b([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})\b/.exec(text);
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = m ? months.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) : -1;
  if (m === null || month < 0) return null;
  return Date.UTC(Number(m[2]), month + 1, 0, 23, 59, 59);
}

/** Whether the recorded graduation is on or before the month a COMPLETED_BY question names. */
export function completedByAskedDate(label: string, recorded: string): boolean {
  const asked = COMPLETED_BY.exec(label);
  if (asked === null) return false;
  const deadline = endOfMonthIn(`${asked[1] ?? ""} ${asked[2] ?? ""}`);
  const graduated = endOfMonthIn(recorded);
  return deadline !== null && graduated !== null && graduated <= deadline;
}

function graduationHasPassed(recorded: string, now: Date = new Date()): boolean {
  const m = /\b([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})\b/.exec(recorded);
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = m ? months.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) : -1;
  if (m === null || month < 0) return false;
  return new Date(Date.UTC(Number(m[2]), month + 1, 0, 23, 59, 59)).getTime() < now.getTime();
}

/**
 * A commute question naming somewhere well outside Sydney.
 *
 * The recorded Yes covers up to an hour and a half from Ashfield, which was
 * given for Marsden Park. It says nothing about Newcastle or the Central Coast,
 * so a question naming one of those stays with him.
 */
const FAR_FROM_SYDNEY = new RegExp(
  `${OTHER_PLACES.source}|\\b(central coast|blue mountains|hunter valley|illawarra|southern highlands|nowra|goulburn|bathurst|orange)\\b`,
  "i",
);

/** The hour figures written in a label or option, in the order they appear. */
function hoursIn(text: string): number[] {
  return [...text.matchAll(/\b(\d{1,3})(?:\.\d+)?\b/g)].map((m) => Number(m[1])).filter((n) => n > 0 && n <= 168);
}

interface HoursBand {
  low: number;
  high: number;
  lowOpen: boolean;
  highOpen: boolean;
}

/** Read an option such as "38+", "20-30 hours", "Less than 20" or "40" as a range. */
function hoursBand(option: string): HoursBand | null {
  const numbers = hoursIn(option);
  if (numbers.length === 0) return null;
  const first = numbers[0];
  if (/\b(less than|under|fewer than|below)\b/i.test(option)) return { low: 0, high: first, lowOpen: false, highOpen: true };
  if (/\bup to\b/i.test(option)) return { low: 0, high: first, lowOpen: false, highOpen: false };
  if (/\b(more than|over|above)\b/i.test(option)) return { low: first, high: Infinity, lowOpen: true, highOpen: false };
  if (/\+|\bor more\b/i.test(option)) return { low: first, high: Infinity, lowOpen: false, highOpen: false };
  return { low: Math.min(...numbers), high: Math.max(...numbers), lowOpen: false, highOpen: false };
}

function bandHolds(band: HoursBand, hours: number): boolean {
  const aboveLow = band.lowOpen ? hours > band.low : hours >= band.low;
  const belowHigh = band.highOpen ? hours < band.high : hours <= band.high;
  return aboveLow && belowHigh;
}

/**
 * Answer an hours-per-week question from the most Danny said he can work.
 *
 * A Yes/No question naming a figure is Yes when the figure is within the limit
 * and No when it is over. A banded question takes the band holding the limit,
 * or failing that the largest band he can work in full. A question naming no
 * figure and offering no bands resolves only for "full time", which sits inside
 * fifty hours; anything else stays open.
 */
function answerWeeklyHours(label: string, options: string[], recorded: string): string | null {
  const limit = hoursIn(recorded)[0];
  if (limit === undefined) return null;

  const yes = pickOption(options, "yes");
  const no = pickOption(options, "no");
  if (yes && no) {
    const asked = hoursIn(label);
    if (asked.length > 0) return Math.max(...asked) <= limit ? yes : no;
    return /\bfull[- ]?time\b/i.test(label) ? yes : null;
  }

  const bands = options
    .map((option) => ({ option, band: hoursBand(option) }))
    .filter((b): b is { option: string; band: HoursBand } => b.band !== null);
  const holding = bands.find((b) => bandHolds(b.band, limit));
  if (holding) return holding.option;
  const within = bands.filter((b) => b.band.high <= limit).sort((a, b) => b.band.high - a.band.high);
  if (within.length > 0) return within[0].option;
  if (bands.length === 0) return options.find((o) => /\bfull[- ]?time\b/i.test(o)) ?? null;
  return null;
}

/** An option meaning no notice at all. "N/A" is left out: it can mean the question does not apply. */
const NOTICE_NONE =
  /^(?:none\b|nil\b|no notice\b|i'?m available now\b|available (?:now|immediately)\b|immediate(?:ly)?\b|0 (?:weeks?|days?)\b)/i;

/** A band whose range starts at zero: "Less than 2 weeks", "0-2 weeks", "Up to 1 week", "1 week or less". */
const NOTICE_FROM_ZERO =
  /^(?:(?:less than|under|up to|within|<|≤)\s*(?:\d+|one|two|a)\b|0\s*(?:-|–|to)\s*\d+|(?:\d+|one|two|a)\s+(?:weeks?|days?|months?)\s+or less\b)/i;

/**
 * A notice period asked as choices, for a record that says the person can start
 * immediately (the bank fills notice period from Availability; see answers.ts).
 * No notice is a fact, and a band starting at zero holds it, so "Less than 2
 * weeks" is true where "1 week" is not. An option meaning none is preferred;
 * nothing else is chosen. Crown Equipment's "Notice Period" was refused on 21
 * October 2026 with this answer on record; its choices were not kept.
 */
function answerNoticeFromAvailability(options: string[], recorded: string): string | null {
  if (!/\bimmediat/i.test(recorded)) return null;
  return options.find((o) => NOTICE_NONE.test(o.trim())) ?? options.find((o) => NOTICE_FROM_ZERO.test(o.trim())) ?? null;
}

function answerRelocation(label: string, options: string[], recorded: string): string | null {
  if (!RELOCATION_QUESTION.test(label)) return null;
  const onlySydney = /\bsydney only\b/i.test(recorded);
  if (!onlySydney) return null;
  const namesSydney = /\bsydney\b/i.test(label);
  if (namesSydney && !OTHER_PLACES.test(label)) return null;
  return pickOption(options, "no");
}

/**
 * The option labels SEEK's standard tick-list questions offer, by list.
 *
 * SEEK renders "Which of the following programming languages are you
 * experienced in?" as a checkbox group whose legend is often missing, so the
 * question the form reader records is the first option ("JavaScript"). The list
 * is therefore recognised by what it offers rather than by what it asks.
 */
const TICK_LISTS: { key: ApplyAnswerKey; known: Set<string> }[] = [
  {
    key: "programming_languages",
    known: new Set([
      "javascript", "typescript", "html", "css", "java", "c", "c#", "c++", "python", ".net",
      "objective-c", "php", "swift", "ruby", "scala", "visual basic", "go", "golang", "rust",
      "kotlin", "r", "perl", "dart", "sql",
    ]),
  },
  {
    key: "databases",
    known: new Set([
      "mysql", "microsoft sql", "microsoft sql server", "sql server", "oracle", "postgresql",
      "sqlite", "db2", "informix", "sybase", "teradata", "mongodb", "redis", "mariadb",
      "dynamodb", "cassandra",
    ]),
  },
];

/** What a person wrote, as the options spell it. */
const TICK_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  postgres: "postgresql",
  pgsql: "postgresql",
  "postgre sql": "postgresql",
  mssql: "microsoft sql",
  "ms sql": "microsoft sql",
};

const NONE_OPTION = /^none\b/i;

/**
 * A qualifier that turns "have you used X" into a claim the list does not make:
 * paid, commercial or production use, or a length of time.
 */
const LIST_QUALIFIER =
  /\b(commercial\w*|professional\w*|paid|production|enterprise|in a role|role which|lead\w*|expert\w*|advanced)\b/i;

/**
 * Answer "Do you have experience using TypeScript?" from the recorded lists.
 *
 * Only an exposure question, only when the question names exactly one listed
 * item as a whole word, and never when it asks about duration or paid use: the
 * lists say he has used these, not for how long or where. Whole-word matching
 * is what keeps "C" from answering for "C#" and "Java" for "JavaScript".
 */
function answerFromRecordedList(
  label: string,
  options: string[],
  bank: Map<ApplyAnswerKey, ApplyAnswer>,
): { key: ApplyAnswerKey; value: string } | null {
  if (options.length === 0) return null;
  if (!EXPOSURE_QUESTION.test(label) || DURATION_QUESTION.test(label) || LIST_QUALIFIER.test(label)) {
    return null;
  }
  const haystack = ` ${label.toLowerCase().replace(/[^a-z0-9#+.]+/g, " ")} `;
  for (const key of ["programming_languages", "databases"] as ApplyAnswerKey[]) {
    const recorded = bank.get(key);
    if (!recorded || recorded.state !== "answered" || !recorded.value) continue;
    const items = recorded.value.split(",").map(normaliseTick).filter((t) => t.length > 0);
    const named = items.filter((item) => {
      const variants = [item, ...Object.entries(TICK_ALIASES).filter(([, v]) => v === item).map(([k]) => k)];
      if (item === "react") variants.push("reactjs", "react.js");
      return variants.some((v) => haystack.includes(` ${v} `) || haystack.includes(` ${v}? `) || haystack.includes(` ${v}. `));
    });
    if (named.length === 1) {
      const option = pickOption(options, "yes");
      if (option) return { key, value: option };
    }
  }
  return null;
}

/** Separates the chosen labels of a multi-select value, in option order. */
export const MULTI_SEPARATOR = "\n";

function normaliseTick(text: string): string {
  const t = text.trim().toLowerCase().replace(/[.;]+$/, "").trim();
  return TICK_ALIASES[t] ?? t;
}

/** Which tick-list this option set is, or null when it is not one we know. */
function tickListOf(options: string[]): ApplyAnswerKey | null {
  const real = options.filter((o) => !NONE_OPTION.test(o.trim())).map(normaliseTick);
  if (real.length < 3) return null;
  for (const list of TICK_LISTS) {
    const hits = real.filter((o) => list.known.has(o)).length;
    // Most of the offered options have to belong to the list. A form mixing
    // languages with frameworks is still a languages question; a form that
    // happens to offer "C" and "R" among grades is not.
    if (hits >= 3 && hits * 2 > real.length) return list.key;
  }
  return null;
}

/**
 * Tick exactly the offered options the recorded list names.
 *
 * Copies, never infers: an option is chosen only when its label is the same
 * word the operator wrote (after the aliases above). "None of these" is never
 * chosen, and a list that shares nothing with the record stays unresolved
 * rather than being answered None — an empty overlap may mean the form spelled
 * something differently, and None would then be false.
 */
function answerTickList(options: string[], recorded: string): string | null {
  const wanted = new Set(recorded.split(",").map(normaliseTick).filter((t) => t !== ""));
  const picked = options.filter((o) => !NONE_OPTION.test(o.trim()) && wanted.has(normaliseTick(o)));
  return picked.length > 0 ? picked.join(MULTI_SEPARATOR) : null;
}

/**
 * The Microsoft Office products a tick-list may offer, as `officeProduct` spells them.
 *
 * Five of the forms refused between 14 and 16 October 2026 stopped on a
 * checkbox group recorded as "Word": an Office tick-list whose question the
 * reader could not see. Recognised by its options, as the language and
 * database lists are, and answered from the Domain exposure declarations.
 */
const OFFICE_PRODUCTS = new Set([
  "office", "365", "office 365", "word", "excel", "powerpoint", "outlook", "access", "onenote",
  "publisher", "project", "visio", "sharepoint", "teams", "onedrive",
]);

/** "Microsoft Excel", "MS Word (2016)" and "Excel" are one product. */
function officeProduct(text: string): string {
  return text.trim().toLowerCase().replace(/\s*\([^)]*\)\s*$/, "").replace(/^(?:microsoft|ms)\s+/, "").trim();
}

function isOfficeList(options: string[]): boolean {
  const real = options.filter((o) => !NONE_OPTION.test(o.trim())).map(officeProduct);
  const hits = real.filter((o) => OFFICE_PRODUCTS.has(o)).length;
  return hits >= 3 && hits * 2 > real.length;
}

/**
 * Tick the offered products a declaration with a Yes names: "Microsoft Office"
 * also covering Word, PowerPoint, Outlook and Teams, "Microsoft Excel" on its
 * own line. A product nobody declared is left unticked, and "None of these" is
 * never ticked.
 */
function answerOfficeList(options: string[], domains: DomainExposure[]): string | null {
  const declared = new Set(domains.filter((d) => d.has).flatMap((d) => [d.name, ...d.terms]).map(officeProduct));
  const picked = options.filter((o) => !NONE_OPTION.test(o.trim()) && declared.has(officeProduct(o)));
  return picked.length > 0 ? picked.join(MULTI_SEPARATOR) : null;
}

/**
 * A tick-list question that asks for more than use. Only ever seen once the
 * reader finds the question itself; a list recorded under its first option
 * says nothing either way, and is answered as SEEK's standard wording asks.
 */
const TICK_QUALIFIER = new RegExp(`${LIST_QUALIFIER.source}|\\b(certif\\w*|accredit\\w*|licen[cs]\\w*|qualifi\\w*)\\b`, "i");

// "I have not" and "I am not" begin like a yes and are a no. Without the
// lookahead, an option list ordered "I am not a citizen" first answered a
// citizen's yes with it.
const YES_OPTION = /^(?:yes|y|true)\b|^i (?:do|am|have)\b(?!\s+not\b)/i;
const NO_OPTION = /^(no|n|false|i (do not|don't|am not|have not))\b/i;

function labelOf(field: PlannedField): string {
  // A form's required marker and colon are not part of the question:
  // "Country * :" missed /^country$/ on 2 October 2026.
  return field.question.replace(/[\s*:]+$/, "");
}

/** Find the option whose label reads as the given polarity. */
function pickOption(options: string[], polarity: "yes" | "no"): string | null {
  const pattern = polarity === "yes" ? YES_OPTION : NO_OPTION;
  return options.find((o) => pattern.test(o.trim())) ?? null;
}

/**
 * A sentence a recorded value carries about where it came from.
 *
 * The answer bank writes its provenance into the value: "$75,000+ per annum
 * (minimum). Supplied by Sam Example 7 August 2026." Salomon's form (2 October 2026)
 * and Mitsui Sumitomo's (14 October) had that typed into their salary boxes
 * whole, so two employers read a note about who supplied the figure and when.
 */
const PROVENANCE_SENTENCE =
  /^(?:supplied|operator[- ]supplied|recorded|confirmed|decided|added|updated|entered|provided|answered|established|clarified|stated|read)\b/i;
const PROVENANCE_CLAUSE =
  /\s*\((?:[^()]*\b(?:supplied|recorded|confirmed|updated|decided)\b[^()]*)\)|\s+[—–;]\s*(?:operator[- ])?(?:supplied|recorded|confirmed|updated|decided)\b.*$/gi;

/** A day-precise date, the shape a dated note takes: "7 August 2026", "2026-08-07", "7/8/2026". */
export const DAY_DATE =
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:19|20)\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,\s*(?:19|20)\d{2}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/(?:19|20)?\d{2}\b/i;

/** Keys whose answer is the person's name, or an address that may spell it. */
const NAME_BEARING_KEYS = new Set<ApplyAnswerKey>([
  "full_name", "first_name", "last_name", "preferred_name", "email",
  "linkedin_url", "github_url", "portfolio_url", "street_address",
]);

/** Drop the provenance a value carries, keeping the answer itself. */
export function stripProvenance(value: string): string {
  const sentences = value.split(/(?<=[.!?])\s+(?=[A-Z(])/);
  const kept = sentences.filter((s, i) => i === 0 || !PROVENANCE_SENTENCE.test(s.trim()));
  let out = kept.join(" ").replace(PROVENANCE_CLAUSE, "");
  if (kept.length < sentences.length || out !== kept.join(" ")) out = out.replace(/[\s.;,]+$/, "");
  return out.trim();
}

/**
 * The value as it will be typed, or null when it cannot be typed honestly.
 *
 * Only for a box the driver types into: a choice from the form's own list is
 * the employer's wording, not the bank's. After the provenance is stripped, a
 * value still holding a day-precise date or the person's own name is apparatus
 * the stripping did not recognise, and it is refused rather than typed.
 */
function typeableValue(value: string, key: ApplyAnswerKey | null, bank: Map<ApplyAnswerKey, ApplyAnswer>): string | null {
  const out = stripProvenance(value);
  if (out === "") return null;
  if (key !== null && NAME_BEARING_KEYS.has(key)) return out;
  if (DAY_DATE.test(out)) return null;
  const names = (["first_name", "preferred_name", "last_name"] as ApplyAnswerKey[])
    .map((k) => bank.get(k)?.value ?? "")
    .filter((n) => /^[A-Za-z][A-Za-z'-]{2,}$/.test(n));
  if (names.some((n) => new RegExp(`\\b${n}\\b`, "i").test(out))) return null;
  return out;
}

/**
 * Resolve one field against the bank.
 *
 * Mutates nothing: returns a new field carrying the answer, or carrying the
 * reason it has none. The reason matters as much as the answer — "no rule
 * matched this question" and "the rule matched but the profile has no work
 * rights recorded" send the operator to two different places.
 */
export function matchField(
  field: PlannedField,
  bank: Map<ApplyAnswerKey, ApplyAnswer>,
  domains: DomainExposure[] = [],
  context: MatchContext = {},
): PlannedField {
  const matched = resolveField(field, bank, domains, context);
  // A written answer is typed exactly as the door accepted it, or not at all.
  // Typing a version with a sentence stripped, or holding it back as "no
  // matching option", would each say something the door never read; the door
  // refuses what would change here, so this only ever holds a question back.
  if (matched.written_by !== undefined && matched.value !== undefined) {
    return typeableValue(matched.value, null, bank) === matched.value
      ? matched
      : { ...field, answer_key: null, blocked_by: "operator_only" };
  }
  if (matched.value === undefined || !isFreeText(field)) return matched;
  const typed = typeableValue(matched.value, matched.answer_key, bank);
  if (typed === null) return { ...matched, value: undefined, salary_source: undefined, blocked_by: "no_matching_option" };
  return typed === matched.value ? matched : { ...matched, value: typed };
}

/** What a plan knows about the role beyond its form. */
export interface MatchContext {
  /** The ad's `salary_range`, as the board published it. See annualPayRange. */
  advertisedSalary?: string;
  /**
   * A "why do you want this role" answer landed through land/form-answers.ts.
   * Only `buildPlan` sets it, only for a SEEK Quick Apply (`seek-dom`) read,
   * and only when the autopilot handed it one: see the carve-out in
   * resolveField.
   */
  writtenMotivation?: WrittenMotivation;
  /**
   * The ad's `location`, as the board published it. A work-rights question on
   * a role located outside Australia is not answered from Australian work
   * rights; see workRightsElsewhere.
   */
  roleLocation?: string;
}

/**
 * Places outside Australia a work-rights question can name (9 November 2026).
 *
 * The record says "Australian citizen (no sponsorship required).", and the
 * entailments read "citizen" and "no sponsorship" with no country, so until
 * this check "Are you legally authorized to work in the United States?" was
 * answered Yes and "Will you require sponsorship in the US?" No. Both false.
 *
 * A bare "us" is the pronoun ("authorised to work for us"), so the United
 * States is read only as a name, an initialism with stops, "the US", or "US"
 * before a status word. New Zealand is apart: "Aus/NZ citizen or perm
 * resident" (1 October 2026) asks about Australia too, and is still answered.
 */
const FOREIGN_PLACE = new RegExp(
  [
    String.raw`\bunited states\b`,
    String.raw`\bu\.s\.(?:a\.)?`,
    String.raw`\busa\b`,
    String.raw`\b(?:in|for|within|to) the us\b`,
    String.raw`\bus[\s-](?:citizen\w*|person|national|resident|based|green card|work\w*|employer|company|visa|sponsor\w*|location)\b`,
    String.raw`\bamerica\w*\b`,
    String.raw`\bgreen card\b`,
    String.raw`\bunited kingdom\b`,
    String.raw`\bu\.?k\.?(?![\w.])`,
    String.raw`\b(?:great )?britain\b`,
    String.raw`\bbritish\b`,
    String.raw`\bengland\b`,
    String.raw`\bscotland\b`,
    String.raw`\bwales\b`,
    String.raw`\bireland\b`,
    String.raw`\birish\b`,
    String.raw`\beu\b`,
    String.raw`\be\.u\.`,
    String.raw`\beuropean?\b`,
    String.raw`\beea\b`,
    String.raw`\bschengen\b`,
    String.raw`\bcanad\w*\b`,
    String.raw`\b(?:germany|german|france|french|netherlands|dutch|spain|spanish|portugal|italy|italian|sweden|swedish|norway|denmark|finland|switzerland|swiss|poland|austria|belgium)\b`,
    String.raw`\b(?:singapore\w*|hong kong|china|chinese|japan\w*|korea\w*|india|indian|philippines|filipino|malaysia\w*|indonesia\w*|vietnam\w*|thailand|taiwan\w*)\b`,
    String.raw`\b(?:uae|dubai|united arab emirates|israel\w*|south africa\w*|mexic\w*|brazil\w*|argentin\w*|chile\w*)\b`,
  ].join("|"),
  "i",
);
const NEW_ZEALAND = /\bnew zealand\b|\bnz\b/i;
const AUSTRALIA_NAMED = /\baustralia\w*\b|\baus\b|\bnsw\b|\bsydney\b/i;

/**
 * Whether a work-rights question is about somewhere the record says nothing
 * about: it names a country other than Australia, or New Zealand without
 * Australia, or names no country while the role is located outside Australia.
 * Such a question is left for the person. Holding it is the safe direction;
 * answering it from an Australian fact would state something false.
 */
export function workRightsElsewhere(label: string, roleLocation?: string): boolean {
  if (FOREIGN_PLACE.test(label)) return true;
  if (NEW_ZEALAND.test(label) && !AUSTRALIA_NAMED.test(label)) return true;
  if (AUSTRALIA_NAMED.test(label) || NEW_ZEALAND.test(label)) return false;
  const where = (roleLocation ?? "").trim();
  if (where === "" || AUSTRALIA_NAMED.test(where)) return false;
  return FOREIGN_PLACE.test(where) || NEW_ZEALAND.test(where);
}

/**
 * Each salary option as the span of annual pay it stands for. A range is its
 * two ends; "Under $50k" and "$150k+" are open at one end; SEEK's list of
 * single figures ("$70k", "$80k") has each stand for the span up to the next.
 */
function salaryBands(options: string[]): { label: string; low: number; high: number; halfOpen: boolean }[] {
  const figures = (s: string): number[] =>
    [...s.matchAll(/\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?/gi)]
      .map((m) => {
        const n = Number(m[1].replace(/,/g, ""));
        return m[2] !== undefined || n < 1000 ? n * 1000 : n;
      })
      .filter((n) => Number.isFinite(n) && n > 0);
  const bands: { label: string; low: number; high: number; halfOpen: boolean }[] = [];
  const points: { label: string; at: number }[] = [];
  for (const label of options) {
    const n = figures(label);
    if (n.length === 0) continue;
    if (/\b(under|less than|below|up to)\b/i.test(label)) bands.push({ label, low: 0, high: n[0], halfOpen: false });
    else if (/\+|\b(over|more than|above|or more|plus)\b/i.test(label)) bands.push({ label, low: n[0], high: Infinity, halfOpen: true });
    else if (n.length >= 2) bands.push({ label, low: Math.min(n[0], n[1]), high: Math.max(n[0], n[1]), halfOpen: false });
    else points.push({ label, at: n[0] });
  }
  points.sort((a, b) => a.at - b.at);
  points.forEach((p, i) => bands.push({ label: p.label, low: p.at, high: points[i + 1]?.at ?? Infinity, halfOpen: true }));
  return bands;
}

/**
 * The option holding an advertised figure. A range ending at the figure beats
 * one starting at it: an ad topping out at $75,000 is "$70,000 - $75,000", not
 * "$75,000 - $80,000", which would ask for more than the ad offers.
 */
function pickBandContaining(options: string[], amount: number): string | null {
  const bands = salaryBands(options);
  const inside =
    bands.find((b) => !b.halfOpen && b.low < amount && amount <= b.high) ??
    bands.find((b) => (b.halfOpen ? b.low <= amount && amount < b.high : b.low <= amount && amount <= b.high));
  return inside?.label ?? null;
}

/**
 * The salary question, from the ad's own figure where it is lower.
 *
 * Danny, 16 October 2026: adjust salary expectations if the listing advertises
 * lower. So an ad plainly stating an annual figure or range whose top is under
 * the recorded expectation is answered with that figure: the band holding the
 * top of its range, or the figure as the ad wrote it in a text box. Pay the
 * reader cannot read as plainly annual (hourly, daily, commission, an open
 * top) and pay at or above the expectation leave the recorded answer, which is
 * what every salary question got before. `salary_source` says which it was.
 */
function answerSalary(field: PlannedField, recorded: string, advertisedText: string | undefined): PlannedField | null {
  const options = field.options ?? [];
  const text = isFreeText(field);
  const want = expectedSalary(recorded);
  const advertised = annualPayRange(advertisedText);
  if (advertised !== null && want !== null && advertised.high < want) {
    if (text) return { ...field, answer_key: "salary_expectation", value: advertised.figure, salary_source: "advertised" };
    const band = pickBandContaining(options, advertised.high);
    if (band) return { ...field, answer_key: "salary_expectation", value: band, salary_source: "advertised" };
  }
  if (text) return { ...field, answer_key: "salary_expectation", value: recorded, salary_source: "recorded" };
  const band = pickSalaryBand(options, recorded);
  return band ? { ...field, answer_key: "salary_expectation", value: band, salary_source: "recorded" } : null;
}

function resolveField(
  field: PlannedField,
  bank: Map<ApplyAnswerKey, ApplyAnswer>,
  domains: DomainExposure[],
  context: MatchContext,
): PlannedField {
  const label = labelOf(field);

  // An attachment is not a question. The resume and cover letter are supplied by
  // the driver from the artefacts the pipeline already rendered, not answered
  // from the bank, so they are not reported as unresolved either.
  if (field.input_type === "attachment") return { ...field };

  // Two carve-outs from the never-answer list, each because Danny answered the
  // question himself on 1 October 2026 and recorded it in USER.md:
  // - willingness to complete a check or apply for a clearance, which is not
  //   criminal history or a declaration about one ("have you ever been
  //   convicted" still matches NEVER_MATCH and stays with him);
  // - pronouns, only while USER.md says `Pronouns on forms: Answer`.
  if (WILLING_CHECK.test(label) && !/\b(have you (ever )?been|convicted|charged|declared bankrupt)\b/i.test(label)) {
    const checks = bank.get("background_checks");
    if (checks?.state === "answered" && /^yes\b/i.test(checks.value ?? "")) {
      const options = field.options ?? [];
      if (options.length === 0) return { ...field, answer_key: "background_checks", value: "Yes" };
      const yes = pickOption(options, "yes");
      if (yes) return { ...field, answer_key: "background_checks", value: yes };
    }
  }
  if (/\bpronouns?\b/i.test(label)) {
    const optIn = bank.get("pronouns_on_forms");
    const pronouns = bank.get("pronouns");
    if (optIn?.state === "answered" && /^answer\b/i.test(optIn.value ?? "") && pronouns?.state === "answered" && pronouns.value) {
      const value = pronouns.value.replace(/[.*\s]+$/, "");
      const options = field.options ?? [];
      if (options.length === 0) return { ...field, answer_key: "pronouns", value };
      const norm = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, "");
      const picked = options.find((o) => norm(o) === norm(value) || norm(o).startsWith(norm(value)));
      if (picked) return { ...field, answer_key: "pronouns", value: picked };
    }
  }

  // The third carve-out, by Danny's decision of 18 October 2026: "why do you
  // want this role" on a SEEK Quick Apply form, answered with what
  // land/form-answers.ts accepted, which rests on the line he recorded for the
  // role's family and on the role's research. Only a box the driver types
  // into (a select is a choice among the employer's words, and a select with
  // no options read is still a select), only a question that is that one
  // question and nothing else (`isWhyThisRoleQuestion`, an allowlist), and,
  // as a second guard, never one any other NEVER_MATCH entry reads. The value
  // is part of the plan and its hash; it is never a `supplied` resolution,
  // which a policy authorisation is refused.
  const written = context.writtenMotivation;
  if (
    written !== undefined &&
    (field.input_type === "text" || field.input_type === "textarea") &&
    isWhyThisRoleQuestion(field.question, written.employer) &&
    withinStatedLimit(field.question, written.answer) &&
    !HELD_BESIDES_MOTIVATION.some((p) => p.test(label))
  ) {
    return { ...field, answer_key: null, value: written.answer, written_by: written.written_by };
  }

  // The fourth carve-out, by Danny's decision of 4 November 2026: the questions
  // he chose to have answered from his record. Each needs its "for forms" line
  // in USER.md; see answerChosenForForms.
  const chosen = answerChosenForForms(field, label, bank);
  if (chosen) return chosen;

  if (NEVER_MATCH.some((p) => p.test(label))) {
    return { ...field, answer_key: null, blocked_by: "operator_only" };
  }

  // Domain exposure is answered before the rule table, because these questions
  // are not about a canonical field at all — they are about whether a body of
  // work exists, and the profile declares that separately.
  const options0 = field.options ?? [];

  // A tick-list is recognised by its options, before any rule reads its label,
  // because the label the reader recorded is usually just the first option.
  if (field.input_type === "multiselect" && options0.length > 0) {
    // "Which of these are you certified in?" is not "which have you used".
    const qualified = !options0.includes(field.question) && TICK_QUALIFIER.test(label);
    if (isOfficeList(options0)) {
      if (qualified) return { ...field, answer_key: null, blocked_by: "no_matching_answer" };
      const ticked = answerOfficeList(options0, domains);
      if (ticked === null) return { ...field, answer_key: null, blocked_by: "no_matching_option" };
      return { ...field, answer_key: null, value: ticked };
    }
    const listKey = tickListOf(options0);
    if (listKey && qualified) return { ...field, answer_key: listKey, blocked_by: "no_matching_answer" };
    if (listKey) {
      const recorded = bank.get(listKey);
      if (!recorded || recorded.state !== "answered" || !recorded.value) {
        return { ...field, answer_key: listKey, blocked_by: "answer_unanswered" };
      }
      const ticked = answerTickList(options0, recorded.value);
      if (ticked === null) return { ...field, answer_key: listKey, blocked_by: "no_matching_option" };
      return { ...field, answer_key: listKey, value: ticked };
    }
  }

  if (options0.length > 0) {
    const fromDomain = answerFromDomains(label, options0, domains);
    if (fromDomain) return { ...field, answer_key: null, value: fromDomain.value };
  } else if ((field.input_type === "text" || field.input_type === "textarea") && !LEVEL_QUESTION.test(label)) {
    // SEEK renders some exposure questions as a text box ("Have you worked with
    // ReactJS?", PRA, 28 September 2026), and with no options to pick from the
    // declaration was never consulted. The answer typed is the declaration's
    // own verdict, Yes or No, and nothing composed around it. Never for a
    // question asking how well: "Yes" is not a level.
    const fromDomain = answerFromDomains(label, ["Yes", "No"], domains);
    if (fromDomain) return { ...field, answer_key: null, value: fromDomain.value };
  }

  // "Do you have experience using TypeScript?" (Viable Solutions, 28 September
  // 2026). The profile records the languages and databases he names for forms;
  // a Yes/No exposure question naming one of them is answered Yes from that
  // list. See answerFromRecordedList for what stays with the operator.
  {
    const typed = (field.input_type === "text" || field.input_type === "textarea") && !LEVEL_QUESTION.test(label);
    const yesNo = options0.length > 0 ? options0 : typed ? ["Yes", "No"] : [];
    const listed = answerFromRecordedList(label, yesNo, bank);
    if (listed) return { ...field, answer_key: listed.key, value: listed.value };
  }

  const rule = RULES.find((r) => r.patterns.some((p) => p.test(label)));
  if (!rule) return { ...field, answer_key: null, blocked_by: "no_matching_answer" };

  // Australian work rights answer only Australian questions (9 November 2026).
  if (rule.key === "work_rights" && workRightsElsewhere(label, context.roleLocation)) {
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_answer" };
  }

  const answer = bank.get(rule.key);
  if (!answer || answer.state !== "answered" || !answer.value) {
    return {
      ...field,
      answer_key: rule.key,
      blocked_by: answer?.state === "withheld" ? "answer_withheld" : "answer_unanswered",
    };
  }

  // "What year did you graduate?" asks for the year alone. Answered with the year
  // on record and nothing else: the whole recorded sentence in a year box, or a
  // neighbouring year from a list, would both be wrong. See answerGraduationYear.
  if (rule.key === "recent_graduate" && WHAT_YEAR_GRADUATED.test(label)) {
    const year = answerGraduationYear(field, answer.value);
    if (year) return { ...field, answer_key: rule.key, value: year };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  // Suburb, state and postcode asked as separate boxes: each is one piece of the
  // recorded location ("Ashfield, NSW 2131, Australia"), read off it, never guessed.
  if (rule.key === "location" && (SUBURB_FIELD.test(label) || STATE_FIELD.test(label) || POSTCODE_FIELD.test(label))) {
    const recorded = answer.value;
    const piece = SUBURB_FIELD.test(label)
      ? recorded.split(",")[0]?.trim()
      : STATE_FIELD.test(label)
        ? /\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/.exec(recorded)?.[1]
        : /\b(\d{4})\b/.exec(recorded)?.[1];
    if (!piece) return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
    const options = field.options ?? [];
    if (options.length === 0) return { ...field, answer_key: rule.key, value: piece };
    const picked = options.find((o) => o.trim().toLowerCase() === piece.toLowerCase() || o.toLowerCase().startsWith(`${piece.toLowerCase()} `));
    return picked ? { ...field, answer_key: rule.key, value: picked } : { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  // A WAM asked as bands ("70-74", "Credit (65-74)"): the band holding the mark.
  if (rule.key === "wam" && (field.options ?? []).length > 0) {
    const options = field.options ?? [];
    const band = options.find((o) => {
      const b = hoursBand(o);
      return b !== null && bandHolds(b, Math.floor(Number((answer.value ?? "").replace(/[^\d.]/g, "")) || 0));
    });
    if (band) return { ...field, answer_key: rule.key, value: band };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  // Ahead of the free-text branch, because a commute to Newcastle typed as "Yes."
  // is as wrong in a text box as in a dropdown. See FAR_FROM_SYDNEY.
  if (rule.key === "commute" && FAR_FROM_SYDNEY.test(label)) {
    return { ...field, answer_key: null, blocked_by: "no_matching_answer" };
  }

  if (rule.key === "weekly_hours" && (field.options ?? []).length > 0) {
    const hours = answerWeeklyHours(label, field.options ?? [], answer.value);
    if (hours) return { ...field, answer_key: rule.key, value: hours };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  // "Are you currently studying...?" is not asking for the graduation date, so
  // the recorded value is never typed into it. It is No once that date has
  // passed, and stays open before it.
  if (rule.key === "recent_graduate" && COMPLETED_BY.test(label)) {
    if (!completedByAskedDate(label, answer.value)) {
      return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
    }
    const options = field.options ?? [];
    if (options.length === 0) return { ...field, answer_key: rule.key, value: "Yes" };
    const yes = pickOption(options, "yes");
    if (yes) return { ...field, answer_key: rule.key, value: yes };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  if (rule.key === "work_rights" && IF_NOT_CITIZEN.test(label)) {
    if (!/\b(citizen|permanent resident)\b/i.test(answer.value)) {
      return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
    }
    const options = field.options ?? [];
    if (options.length === 0) return { ...field, answer_key: rule.key, value: answer.value };
    const status = options.find((o) => /^(not applicable|n\/a|none)\b|\bcitizen\b/i.test(o.trim()));
    if (status) return { ...field, answer_key: rule.key, value: status };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  if (rule.key === "recent_graduate" && CURRENTLY_STUDYING.test(label)) {
    const finished = graduationHasPassed(answer.value);
    if (!finished) return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
    const options = field.options ?? [];
    if (options.length === 0) return { ...field, answer_key: rule.key, value: "No" };
    const no = pickOption(options, "no");
    if (no) return { ...field, answer_key: rule.key, value: no };
    return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
  }

  const scaled = answerRecordedScale(field, label, rule.key, answer.value);
  if (scaled) return scaled;

  if (rule.key === "salary_expectation") {
    const salary = answerSalary(field, answer.value, context.advertisedSalary);
    if (salary) return salary;
  }

  // Ahead of the free-text branch, which typed the bare four-year answer into
  // every years box it met. See answerYearsQuestion.
  if (rule.key === "years_experience" || rule.key === "years_experience_ai") {
    const scoped = answerYearsQuestion(field, label, rule.key, bank);
    if (scoped) return scoped;
  }

  // A free-text field takes the recorded answer verbatim.
  if (field.input_type === "text" || field.input_type === "textarea") {
    return { ...field, answer_key: rule.key, value: answer.value };
  }

  const options = field.options ?? [];
  if (options.length === 0) {
    return { ...field, answer_key: rule.key, value: answer.value };
  }

  // An option matching the recorded answer outright is preferred over any
  // entailment: copying beats deriving wherever copying is possible. A final
  // full stop is not part of either, so "Mr" is the option "Mr.". Sharp &
  // Carter's CandidateSalutation was refused from 14 to 16 October 2026 with
  // "Mr" recorded; its options were not kept, and this is the likeliest gap.
  const bare = (s: string): string => s.trim().toLowerCase().replace(/\.$/, "");
  const exact = options.find((o) => bare(o) === bare(answer.value ?? ""));
  if (exact) return { ...field, answer_key: rule.key, value: exact };

  // A banded "how many years as a [software role]" question, from Danny's own
  // statement of 28 September 2026. Ahead of the under-a-year rule, and only for
  // a software role: three years as a developer says nothing about years as an
  // actuarial analyst. A software role with no band that holds the recorded
  // figure stays with the operator rather than falling through to "under a year",
  // which would contradict what he said.
  if (
    (rule.key === "years_experience" || rule.key === "years_experience_professional") &&
    YEARS_AS_A_ROLE.test(label) &&
    SOFTWARE_ROLE.test(label)
  ) {
    const software = bank.get("years_experience_software");
    if (software && software.state === "answered" && software.value) {
      const band = pickYearsBand(options, software.value);
      if (band) return { ...field, answer_key: "years_experience_software", value: band };
      return { ...field, answer_key: "years_experience_software", blocked_by: "no_matching_option" };
    }
  }

  // A banded "how many years as an X" question. See YEARS_AS_A_ROLE.
  if (
    (rule.key === "years_experience" ||
      rule.key === "years_experience_professional" ||
      // "How many years' experience do you have as an Artificial Intelligence
      // Engineer?" routes to the AI key, and it is still a question about years
      // in a role. The three years of AI-assisted development recorded on the
      // profile is tooling fluency, not time employed as an AI engineer, and
      // putting it here would be exactly the conflation USER.md warns against.
      rule.key === "years_experience_ai") &&
    YEARS_AS_A_ROLE.test(label) &&
    professionallyUnderAYear(bank)
  ) {
    const band = options.find((o) => UNDER_A_YEAR.some((p) => p.test(o.trim())));
    if (band) return { ...field, answer_key: "years_experience_professional", value: band };
  }

  if (rule.key === "relocation") {
    const moved = answerRelocation(label, options, answer.value);
    if (moved) return { ...field, answer_key: rule.key, value: moved };
  }

  if (rule.key === "recent_graduate") {
    const side = answerBeforeOrAfter(label, options, answer.value);
    if (side) return { ...field, answer_key: rule.key, value: side };
    const byYear = answerFromGraduationYear(label, options, answer.value);
    if (byYear) return { ...field, answer_key: rule.key, value: byYear };
  }

  // A named choice is tried before a yes/no entailment, because it is the more
  // specific statement: "I'm an Australian citizen" says more than "yes".
  for (const choice of CHOICE_RULES) {
    if (choice.key !== rule.key) continue;
    if (!choice.question.test(label)) continue;
    if (!choice.value.test(answer.value)) continue;
    const picked = options.find((o) => choice.option.test(o.trim()));
    if (picked) return { ...field, answer_key: rule.key, value: picked };
  }

  if (rule.key === "notice_period") {
    const notice = answerNoticeFromAvailability(options, answer.value);
    if (notice) return { ...field, answer_key: rule.key, value: notice };
  }

  for (const entailment of ENTAILMENTS) {
    if (entailment.key !== rule.key) continue;
    if (!entailment.question.test(label)) continue;
    if (entailment.yes && entailment.yes.test(answer.value)) {
      // Several kinds of Yes ("Yes, full licence" / "Yes, provisional") ask
      // something the recorded yes does not say. Only a single Yes is chosen.
      const yesOptions = options.filter((o) => YES_OPTION.test(o.trim()));
      if (entailment.key === "drivers_licence" && yesOptions.length > 1) continue;
      const option = pickOption(options, "yes");
      if (option) return { ...field, answer_key: rule.key, value: option };
    }
    if (entailment.no && entailment.no.test(answer.value)) {
      const option = pickOption(options, "no");
      if (option) return { ...field, answer_key: rule.key, value: option };
    }
  }

  return { ...field, answer_key: rule.key, blocked_by: "no_matching_option" };
}

/**
 * Whether no NEVER_MATCH entry reads this label except `allowed`.
 *
 * The guard every carve-out in answerChosenForForms runs: a question bundling a
 * second held-back request ("Gender and date of birth", "Do you agree to the
 * privacy policy and to receive marketing emails?") stays held whole.
 */
function heldOnlyBy(label: string, allowed: RegExp | null): boolean {
  return NEVER_MATCH.every((p) => p === allowed || !p.test(label));
}

/** The recorded value of a key, when USER.md carries one. */
function recordedValue(bank: Map<ApplyAnswerKey, ApplyAnswer>, key: ApplyAnswerKey): string | null {
  const answer = bank.get(key);
  if (answer?.state !== "answered" || !answer.value) return null;
  return answer.value.trim();
}

/**
 * The one option a predicate picks, or null when it picks none or several.
 * "Prefer not to say" is never his answer to anything below, so it is never picked.
 */
function onlyOption(options: string[], pick: (option: string) => boolean): string | null {
  const found = options.filter((o) => !/\bprefer not\b/i.test(o) && pick(o.trim()));
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** A field answered Yes or No: the form's own option, or the word in a text box. */
function answerYesNo(field: PlannedField, key: ApplyAnswerKey, polarity: "yes" | "no"): PlannedField | null {
  const options = field.options ?? [];
  if (options.length === 0) {
    if (field.input_type === "text" || field.input_type === "textarea") {
      return { ...field, answer_key: key, value: polarity === "yes" ? "Yes" : "No" };
    }
    return null;
  }
  if (field.input_type === "multiselect") return null;
  const option = pickOption(options, polarity);
  return option ? { ...field, answer_key: key, value: option } : null;
}

const GENDER_QUESTION = /\b(gender|sex)\b/i;

/**
 * Words that turn a question around, so the recorded answer would be false
 * typed into it: "Do you have a clean criminal record?", "Are you free of any
 * convictions?", "Is there any reason you are unable to...?". A question
 * holding one stays with him (security review of 4 November 2026).
 */
const INVERTS_THE_QUESTION = /\b(no|not|never|clean|free|without|unable|other than|except|none)\b/i;

/**
 * A second clause joined to the question: "Have you been convicted of an
 * offence and do you hold a driver's licence?". The shapes below are anchored
 * at the start only, so a joined clause would otherwise be answered with the
 * first one's answer (security review of 4 November 2026). Nouns joined by
 * "or" or "/" ("convictions or current proceedings", "conviction/bankruptcy")
 * are one question and are not caught.
 */
const JOINS_A_SECOND_CLAUSE =
  /(?:\band\b|\bor\b|\balso\b|[;,/]|\bplus\b)\s*(?:are|is|do|does|did|will|would|can|could|have|has|were|was|should|please)\b|;/i;

/**
 * The question as the allowlists below read it: normalised, with a form's
 * "(optional)" and a trailing "Click here to view" taken off.
 */
function askedQuestion(label: string): string {
  return normaliseQuestion(label)
    .replace(/[?.!]?\s*\(?click here(?: to (?:view|read))?(?: it)?\)?$/, "")
    .replace(/\s*\((?:optional|required)\)$/, "")
    .replace(/[\s*:?.!]+$/, "")
    .trim();
}

/** "Gender", "What is your gender?", "Please select your sex". Not "...a sex offence". */
const GENDER_PROMPT =
  /^(?:(?:what is|what's|please (?:select|indicate|state|specify|confirm)|select|choose|indicate|state|specify)\s+)?(?:your\s+)?(?:gender|sex)$|^(?:what|which) gender do you identify (?:as|with)$/;

// Every shape from here to RECORD_QUESTION_SHAPES is anchored at both ends: the
// whole question must be the shape and nothing may follow it, so a joined
// clause of any kind ("... and hold a licence?") is held (third security
// review of 4 November 2026: failing closed beats listing what may follow).
const ABORIGINAL_OR_TSI =
  "(?:an? )?(?:australian )?(?:aboriginal|torres strait islander|indigenous|first nations)(?: (?:and|or|and\\/or) (?:torres strait islander|aboriginal))?";

/** "Do you identify as Aboriginal and/or Torres Strait Islander?", "Indigenous status". */
const INDIGENOUS_PROMPT = new RegExp(
  `^(?:(?:do you|would you) identify as ${ABORIGINAL_OR_TSI}(?: (?:person|people|australian))?(?: or both)?` +
    `|are you (?:of )?${ABORIGINAL_OR_TSI}(?: (?:person|origin|descent))?` +
    `|(?:australian )?(?:aboriginal|indigenous)(?: (?:and|or|and\\/or) torres strait islander)? (?:status|origin|identity))$`,
);
/** An Indigenous question that is about work or knowledge, not about him. */
const INDIGENOUS_NOT_IDENTITY =
  /\b(experience|work\w*|communit\w*|knowledge|understanding|cultur\w*|engag\w*|services?|clients?|families|organisations?|programs?|policy|policies)\b/i;

/** The record questions answered No, read off the start of the one question asked. */
const RECORD_MODIFIERS = "(?:(?:past|previous|prior|current|pending|recorded|spent|unspent|outstanding) )*";
const RECORD_QUESTION_SHAPES: RegExp[] = [
  // Hollard: "Do you have any past convictions or current proceedings pending
  // which may lead to a conviction/bankruptcy?"
  new RegExp(
    `^do you have (?:any|a) ${RECORD_MODIFIERS}(?:criminal )?(?:convictions?|records?|history|charges)` +
      `(?: or ${RECORD_MODIFIERS}(?:criminal )?(?:convictions?|charges|proceedings)(?: pending)?)?` +
      `(?: (?:which|that) (?:may|could|might) lead to (?:a )?(?:conviction|bankruptcy|conviction\\/bankruptcy|conviction or bankruptcy))?$`,
  ),
  /^have you (?:ever )?been (?:convicted of|charged with|found guilty of) (?:a |an |any )?(?:criminal )?offen[cs]e(?: (?:in|within) the (?:last|past) \w+ years)?$/,
  /^have you (?:ever )?been (?:declared )?bankrupt(?: (?:in|within) the (?:last|past) \w+ years)?$/,
  /^are you (?:currently )?(?:an undischarged bankrupt|bankrupt|insolvent)$/,
  /^are there any (?:pending|outstanding|current) (?:criminal )?(?:charges|proceedings)(?: against you)?$/,
  /^have you (?:ever )?committed (?:a |an |any )?(?:criminal )?offen[cs]e$/,
];
const CONDITION = "(?:medical conditions?|pre-?existing (?:injur\\w*|conditions?|illness\\w*)|injur(?:y|ies)|illness\\w*)";
// Geyer Valmont: "Do you have any medical conditions or pre-existing injuries
// that could prevent you from performing the inherent requirements of the job
// you are applying for?"
const MEDICAL_CONDITION_SHAPE = new RegExp(
  `^do you have any ${CONDITION}(?: or ${CONDITION})? (?:that|which) (?:could|may|might|would) ` +
    `(?:prevent you from performing|affect your ability to (?:perform|carry out)|impact your ability to perform|limit your ability to perform) ` +
    `the inherent requirements of (?:the|this) (?:role|job|position)(?: you are applying for)?$`,
);
const MEDICAL_CHECK_SHAPE =
  /^are you (?:willing|able|prepared|happy) to (?:undergo|undertake|complete|attend) (?:a |an )?(?:pre-?employment )?medical (?:check|assessment|examination|exam|screening)(?: if required)?$/;
const AUSTRALIA_BASED_SHAPE = /^are you (?:currently )?(?:based|located|living|residing) in australia$/;

/** The privacy agreements answered Agree, as whole questions. */
// The slot before "privacy" and the "of <company>" tail hold a company name or
// a possessive at most: no "and", "or", "plus", "with" or "&", so "agree to
// the code of conduct and privacy policy" does not fit (security review of 4
// November 2026).
const PRIVACY_PROMPTS: RegExp[] = [
  /^(?:do you |i )?(?:agree|consent|accept)(?: to)? (?:the |our |this )?(?:(?!(?:and|or|plus|with)\b)[\w'.-]+ ){0,4}privacy (?:policy|notice|statement|collection notice)(?: of (?:(?!(?:and|or|plus|with)\b)[\w'.-]+ ?){1,5})?$/,
  /^i have read(?:,)? (?:and )?(?:understood,? )?(?:and )?(?:agree to|accept|consent to) (?:the |our )?(?:(?!(?:and|or|plus|with)\b)[\w'.-]+ ){0,4}privacy (?:policy|notice|statement|collection notice)$/,
];
/** Anything a privacy agreement may carry beyond reading the notice: sharing, checks, retention, marketing, terms. */
const PRIVACY_DENY =
  /\b(check\w*|shar\w*|disclos\w*|third[- ]?part\w*|overseas|retain\w*|retention|credit|marketing|contact\w*|future|stor\w*|transfer\w*|terms|conditions|certify|declar\w*|signature|true|accurate|complete|newsletter|opt)\b/;

/** A Covid-19 question naming a booster, another vaccine or "up to date". */
const COVID_DENY =
  /\b(booster\w*|boosted|third|3rd|fourth|4th|influenza|flu|up[- ]to[- ]date|hepatitis|measles|mmr|pertussis|whooping|varicella|chickenpox|polio|tetanus|vaccines|other)\b/i;
const COVID_YES_NO =
  /^(?:are you|have you been) (?:fully )?vaccinated (?:against|for) (?:covid(?:-?19)?|coronavirus)$/;
/** Self-identification he did not choose to answer, and gender questions that are not "which gender". */
const SELF_ID_NOT_CHOSEN =
  /\b(race|racial|ethnic\w*|disabilit\w*|veteran|lgbt\w*|pronouns?|sexual|orientation|age range|date of birth|identity|assigned|birth|trans\w*|religio\w*|culturally|first language|culture)\b/i;
const INDIGENOUS_QUESTION = /\b(aboriginal|torres strait|indigenous|first nations)\b/i;
const NOT_INDIGENOUS_OPTION =
  /^no\b|\bneither\b|\bnone of the above\b|\bnon[- ]?(?:indigenous|aboriginal)\b|\bnot (?:of )?(?:an? )?(?:aboriginal|indigenous|torres)|\bi (?:do not|don't) identify\b/i;

/** "Do you require any adjustments...?", "Please tell us what adjustments would assist you". */
const ADJUSTMENT_ASKED =
  /\b(require|need|request|would like|let us know|tell us|aware of|any)\b.{0,80}\b(adjustments?|accommodations?|accessibility requirements?)\b|\b(adjustments?|accommodations?)\b.{0,40}\b(would assist|would help|to support)\b/i;
const ADJUSTMENT_CONTEXT = /\b(recruitment|interview|application|selection|hiring|assessment|process|assist you|support you)\b/i;
const NO_ADJUSTMENT_OPTION = /^no\b|\bnone\b|\bnot required\b|\bno adjustments?\b|\bi do not (?:require|need)\b|\bi don't (?:require|need)\b/i;

/** A record question that is really consent to a check, or a statement to agree with. */
const NOT_A_DECLARATION_OF_FACT =
  /\b(understand|acknowledge|aware|consent|agree|willing|authori[sz]\w*|happy to|prepared to|able to obtain|provide a|obtain a)\b/i;
const NAMES_CRIME = /\b(criminal|convict\w*|offen[cs]es?|charge[sd]?|proceedings)\b/i;
const NAMES_BANKRUPTCY = /\b(bankrupt\w*|insolven\w*)\b/i;
const CHECK_DOCUMENT =
  /\b(?:criminal (?:record|history)|police|background|bankruptcy|national)\s+(?:check|certificate|clearance)s?\b/i;

/** A privacy notice he agrees to, and only that: not terms, not a declaration of truth, not a signature. */
const PRIVACY_NOTICE = /\bprivacy (?:policy|collection|statement|notice)\b/i;
const NOT_ONLY_PRIVACY =
  /\b(terms and conditions|terms of (?:use|service)|certify|declare|declaration|signature|true and correct|accurate and complete|marketing|newsletter)\b/i;
const AGREE_OPTION = /^(yes|i agree|agree|i consent|consent|i accept|accept|i have read)\b/i;

const COVID_QUESTION = /\b(covid|coronavirus|sars-cov-2)\b.{0,80}\bvaccin\w*|\bvaccin\w*\b.{0,80}\b(covid|coronavirus)\b/i;
const FULLY_VACCINATED_OPTION =
  /\bfully vaccinated\b|\bdouble[- ](?:dose|vaccinated)\b|\btwo doses\b|^(?:yes|i am)\b(?:,? fully)? vaccinated\b/i;
const NOT_FULLY_OPTION = /\b(not|un\w*|partial\w*|partly|one dose|single|exempt\w*|booster|boosted|third|3rd|fourth|4th)\b/i;

const MEDICAL_CHECK_QUESTION =
  /\b(willing|able|prepared|happy|agree)\b.{0,40}\b(undergo|undertake|complete|attend|participate in|sit)\b.{0,40}\b(?:pre-?employment )?medical (?:check|assessment|examination|exam|test|screening)\b/i;
const MEDICAL_CONDITION_QUESTION =
  /\b(medical conditions?|pre-?existing (?:injur\w*|conditions?|illness\w*)|injur(?:y|ies)|illness\w*)\b.{0,160}\b(inherent requirements|perform\w* the (?:duties|role|job|position)|carry out the (?:duties|role|job))\b/i;
const DRUG_OR_ALCOHOL = /\b(drug|alcohol|substance)\b/i;

/** "Are you currently based in Australia?". Not "...an Australian resident for tax purposes". */
const AUSTRALIA_BASED =
  /\b(are you|currently|presently)\b.{0,25}\b(based|located|living|residing|live|reside)\b.{0,15}\b(?:in )?australia\b(?!n)/i;

/**
 * Questions Danny chose on 4 November 2026 to have answered from his own record:
 * gender, Aboriginal or Torres Strait Islander status, recruitment adjustments,
 * criminal history and bankruptcy declarations, and agreement to an employer's
 * privacy notice ("Let the auto apply do the applications for me", after the
 * autopilot held Hollard, MoneyMe, Pet Circle and Recruitment Hive on one of
 * each). Also three he answered the same evening that no rule covered: Covid-19
 * vaccination, a pre-employment medical check, and medical conditions affecting
 * a job's inherent requirements; and being based in Australia, from the
 * location on record.
 *
 * Shaped like the pronouns carve-out before it. Each answer is a line in USER.md
 * labelled "for forms", which is both the fact and the opt-in: without the line
 * the question stays held exactly as before. Each branch is narrower than the
 * NEVER_MATCH entry it steps past, and `heldOnlyBy` keeps a question that also
 * asks anything else held back. What stays held whatever USER.md says: every
 * other self-identification (disability, ethnicity, orientation, age, pronouns
 * without their own opt-in), terms and conditions, declarations that the
 * application is true, signatures, marketing consent, referees, disciplinary
 * findings, eligibility to obtain a clearance, drug and alcohol testing, and
 * "prefer not to say", which is never picked for him.
 */
function answerChosenForForms(
  field: PlannedField,
  label: string,
  bank: Map<ApplyAnswerKey, ApplyAnswer>,
): PlannedField | null {
  const options = field.options ?? [];
  const typed = field.input_type === "text" || field.input_type === "textarea";
  const asked = askedQuestion(label);

  // Gender: "Man (Cisgender)" on record picks the one male option a form offers.
  // Only a question that is the gender prompt and nothing else: "Have you been
  // charged with a sex offence?" names "sex" too.
  if (GENDER_QUESTION.test(label) && !INDIGENOUS_QUESTION.test(label) && !SELF_ID_NOT_CHOSEN.test(label)) {
    if (!GENDER_PROMPT.test(asked)) return null;
    const gender = recordedValue(bank, "gender_for_forms");
    if (gender !== null && /^(?:man|male)\b/i.test(gender) && heldOnlyBy(label, SELF_IDENTIFICATION)) {
      if (options.length === 0) return typed ? { ...field, answer_key: "gender_for_forms", value: "Male" } : null;
      const male = (o: string): boolean => /\b(?:male|man|men)\b/i.test(o) && !/\b(?:trans\w*|non[- ]?binary|other|self[- ]describe)/i.test(o);
      const candidates = options.filter((o) => male(o.trim()) && !/\bprefer not\b/i.test(o));
      const picked =
        candidates.length === 1
          ? candidates[0]
          : (candidates.find((o) => /\bcis/i.test(o)) ?? candidates.find((o) => /^(?:male|man)$/i.test(o.trim())));
      return picked ? { ...field, answer_key: "gender_for_forms", value: picked } : null;
    }
    return null;
  }

  // Aboriginal or Torres Strait Islander: No, as the form words its No. Only a
  // question about his identity, never one about working with communities, and
  // never typed into a text box.
  if (INDIGENOUS_QUESTION.test(label) && !GENDER_QUESTION.test(label) && !SELF_ID_NOT_CHOSEN.test(label)) {
    if (!INDIGENOUS_PROMPT.test(asked) || INDIGENOUS_NOT_IDENTITY.test(asked) || options.length === 0) return null;
    const status = recordedValue(bank, "indigenous_for_forms");
    if (status !== null && /^no\b/i.test(status) && heldOnlyBy(label, SELF_IDENTIFICATION)) {
      const picked = onlyOption(options, (o) => NOT_INDIGENOUS_OPTION.test(o));
      return picked ? { ...field, answer_key: "indigenous_for_forms", value: picked } : null;
    }
    return null;
  }

  // Recruitment adjustments: none needed.
  if (ACCOMMODATION.test(label) && ADJUSTMENT_ASKED.test(label) && ADJUSTMENT_CONTEXT.test(label) && !/\bdisabilit\w*/i.test(label)) {
    if (/\b(not|never|without|unable)\b/i.test(label)) return null;
    const adjustments = recordedValue(bank, "adjustments_for_forms");
    if (adjustments !== null && /^(?:none|no)\b/i.test(adjustments) && heldOnlyBy(label, ACCOMMODATION)) {
      if (options.length === 0) return typed ? { ...field, answer_key: "adjustments_for_forms", value: "None" } : null;
      if (field.input_type === "multiselect") return null;
      const picked = onlyOption(options, (o) => NO_ADJUSTMENT_OPTION.test(o));
      return picked ? { ...field, answer_key: "adjustments_for_forms", value: picked } : null;
    }
    return null;
  }

  // Criminal history and bankruptcy: No, only to one question of a known shape
  // asking whether either exists, with every one it names recorded as No.
  if (CRIMINAL_HISTORY.test(label) || NAMES_BANKRUPTCY.test(label)) {
    // Read off the question itself: Hollard's label opens with a statement
    // ("Hollard conducts police and bankruptcy checks on all new employees.")
    // and ends with an instruction ("If yes, please provide details."), and
    // neither is what is asked. Two questions in one label stay with him.
    const sentences = label.split(/(?<=[.?!])\s+/).filter((s) => s.includes("?"));
    if (sentences.length > 1) return null;
    const question = askedQuestion(sentences[0] ?? label);
    if (!RECORD_QUESTION_SHAPES.some((shape) => shape.test(question))) return null;
    if (INVERTS_THE_QUESTION.test(question) || NOT_A_DECLARATION_OF_FACT.test(question)) return null;
    if (JOINS_A_SECOND_CLAUSE.test(question)) return null;
    if (/\bdisciplinary\b/i.test(label)) return null;
    // "Do you have a criminal record check dated in the last six months?" asks
    // about a document he may hold, not about a record.
    if (CHECK_DOCUMENT.test(question)) return null;
    if (!heldOnlyBy(label, CRIMINAL_HISTORY)) return null;
    const crime = NAMES_CRIME.test(question);
    const bankrupt = NAMES_BANKRUPTCY.test(question);
    if (!crime && !bankrupt) return null;
    const crimeNo = recordedValue(bank, "criminal_history_for_forms");
    const bankruptNo = recordedValue(bank, "bankruptcy_for_forms");
    if (crime && !(crimeNo !== null && /^(?:no|none)\b/i.test(crimeNo))) return null;
    if (bankrupt && !(bankruptNo !== null && /^(?:no|none)\b/i.test(bankruptNo))) return null;
    return answerYesNo(field, crime ? "criminal_history_for_forms" : "bankruptcy_for_forms", "no");
  }

  // Agreement to a privacy notice, and nothing more: a whole question of a
  // known shape, carrying no sharing, check, retention, marketing or terms.
  if (PRIVACY_NOTICE.test(label)) {
    if (NOT_ONLY_PRIVACY.test(label) || PRIVACY_DENY.test(asked) || !PRIVACY_PROMPTS.some((p) => p.test(asked))) return null;
    const consent = recordedValue(bank, "privacy_consent_for_forms");
    if (consent === null || !/^agree\b/i.test(consent) || !heldOnlyBy(label, CONSENT) || options.length === 0) return null;
    const picked = onlyOption(options, (o) => AGREE_OPTION.test(o) && !/\b(not|disagree|decline|do not)\b/i.test(o));
    return picked ? { ...field, answer_key: "privacy_consent_for_forms", value: picked } : null;
  }

  // The rest are not on the never-answer list, so nothing on it may read them.
  if (!heldOnlyBy(label, null)) return null;

  if (COVID_QUESTION.test(label)) {
    if (COVID_DENY.test(label) || INVERTS_THE_QUESTION.test(asked)) return null;
    const covid = recordedValue(bank, "covid_vaccination");
    if (covid === null || !/^fully vaccinated\b/i.test(covid)) return null;
    if (options.length === 0) return typed ? { ...field, answer_key: "covid_vaccination", value: "Fully vaccinated" } : null;
    if (field.input_type === "multiselect") return null;
    const picked = onlyOption(options, (o) => FULLY_VACCINATED_OPTION.test(o) && !NOT_FULLY_OPTION.test(o));
    if (picked) return { ...field, answer_key: "covid_vaccination", value: picked };
    // "Are you fully vaccinated against COVID-19?" Yes / No, and only that.
    return COVID_YES_NO.test(asked) ? answerYesNo(field, "covid_vaccination", "yes") : null;
  }

  if (MEDICAL_CHECK_QUESTION.test(label) && !DRUG_OR_ALCOHOL.test(label)) {
    if (!MEDICAL_CHECK_SHAPE.test(asked) || INVERTS_THE_QUESTION.test(asked) || JOINS_A_SECOND_CLAUSE.test(asked)) return null;
    const check = recordedValue(bank, "medical_check");
    return check !== null && /^willing\b/i.test(check) ? answerYesNo(field, "medical_check", "yes") : null;
  }

  if (MEDICAL_CONDITION_QUESTION.test(label) && !DRUG_OR_ALCOHOL.test(label)) {
    if (!MEDICAL_CONDITION_SHAPE.test(asked) || INVERTS_THE_QUESTION.test(asked) || JOINS_A_SECOND_CLAUSE.test(asked)) return null;
    const conditions = recordedValue(bank, "medical_conditions");
    return conditions !== null && /^(?:none|no)\b/i.test(conditions) ? answerYesNo(field, "medical_conditions", "no") : null;
  }

  if (AUSTRALIA_BASED.test(label)) {
    if (!AUSTRALIA_BASED_SHAPE.test(asked) || INVERTS_THE_QUESTION.test(asked)) return null;
    const where = recordedValue(bank, "country") ?? recordedValue(bank, "location");
    return where !== null && /\baustralia\b/i.test(where) ? answerYesNo(field, "country", "yes") : null;
  }

  return null;
}

/** Every canonical key a rule can produce, for the docs and for tests. */
export function matchableKeys(): ApplyAnswerKey[] {
  return RULES.map((r) => r.key);
}
