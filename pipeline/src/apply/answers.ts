// Read the Operator Profile out of USER.md as answers to application questions.
//
// ## Why this reads USER.md rather than offering boxes to type into
//
// An application form asks for work rights, availability, years of experience, a
// street line. Every one of those is already written down in
// `profiles/<slug>/USER.md` under Operator Profile, usually with the date it was
// established and often with a warning about how to answer it. Offering the
// operator a form field for "work rights" would create a second place that
// answer lives, and the copy they edit last would win without anything saying
// so. So the derived answers here are read-only, and the panel says where each
// one came from.
//
// The operator types in exactly one class of answer: the ones USER.md does not
// carry. Danny's salary band is the worked example and the reason is worth
// stating, because it is not an oversight. USER.md says of it: "The figure is
// deliberately NOT recorded here. `validate.ts` treats every number in this file
// as achievement-grade evidence, so a salary expectation living here would
// become quotable as a metric in a generated resume." That is correct, and it
// means the bank must be able to hold a value USER.md refuses to hold, which is
// the `withheld` state.
//
// ## The file marks its own answers, and that is what is keyed on
//
// The Operator Profile bolds the answer and leaves the provenance unbolded:
//
//     - Availability: **Available to start immediately.** Supplied by Sam Example on
//       5 August 2026, replacing the previous "two concurrent roles, 1 week
//       notice for both".
//
// So where an entry contains bold text, the bolded span is the answer and
// everything else is apparatus. This is the same rule the resume builder uses
// for `(VERIFIED)` markers, and it is what makes one parser work across two
// profiles that share no other conventions. An entry with no bold falls back to
// its first sentence, which is how the plain entries (`Name:`, `Phone:`) read.
//
// ## Every failure lands on "unanswered", and unanswered blocks
//
// A field spec that does not match, a label that moved, a value that came back
// empty, a placeholder like `[WORK_RIGHTS]` — all of them produce `unanswered`,
// and an unanswered field stops an application rather than being left blank or
// filled with something plausible. That is the same direction the rest of the
// pipeline errs in: a missing answer costs a paused application, and a guessed
// one costs a false statement to an employer over the operator's name.

import { readFile } from "node:fs/promises";
import type {
  ApplyAnswer,
  ApplyAnswerBank,
  ApplyAnswerKey,
  ApplyAnswerSource,
  DomainExposure,
} from "./types.js";

/** One `- Key: value` entry from the Operator Profile, with its continuation lines. */
interface ProfileEntry {
  label: string;
  /** The whole entry, continuation lines joined, markdown intact. */
  text: string;
}

interface FieldSpec {
  key: ApplyAnswerKey;
  label: string;
  /**
   * Operator Profile labels to look under, in order of preference.
   *
   * Matched exactly and case-insensitively, never by prefix. A profile may
   * carry `LinkedIn`, `LinkedIn headline` and `LinkedIn About` as three
   * separate entries, and a prefix match would put the headline in the URL box.
   */
  from?: string[];
  /**
   * Which bolded span to take, when the entry bolds more than one.
   *
   * One profile's experience entry bolds two facts in one bullet — "about four years
   * of practice" and "about three months of paid professional employment" — and
   * they answer two different form questions. Selecting by index is explicit
   * configuration; inferring which bold belongs to which question would be the
   * kind of guess this file exists to avoid. Defaults to the first.
   */
  boldIndex?: number;
  /**
   * When set, the entry is expected to be a `key | key | key` list and the value
   * is whichever segment matches this shape. A profile may record contact
   * details as `Contact: someone@example.com | 0400 111 222 | Example Suburb NSW 2000`.
   * Shape-matching an address against `@` is mechanical, not interpretive.
   */
  segment?: "email" | "phone" | "rest";
  /**
   * The value is a URL, so take the first address in the entry and nothing else.
   *
   * Needed because these entries carry their verification inline: one profile's
   * LinkedIn reads `https://... — read directly on 6 Aug 2026, so the address
   * itself is verified`, and its portfolio puts the link on a sub-bullet under
   * three paragraphs of caveat. Sentence-splitting returns the caveat; a URL
   * field wants the URL.
   */
  shape?: "url" | "given-name" | "family-name" | "trailing-segment" | "degree-names";
  /**
   * Labels whose entry holds more than this field and must be taken apart.
   *
   * `Name` holds a given name and a family name; `Location` holds a suburb, a
   * state and a country. When the matched entry is one of these, `shape` runs.
   * When it is any other label in `from`, the profile stated this field outright
   * and the value is read as written — a stated `First name:` is a fact, and a
   * split is a rule about how names are usually structured.
   */
  compound?: string[];
  /**
   * USER.md will never carry this value, so the operator types it in.
   *
   * `from` is still consulted where it is set — not for a value, but so the
   * panel can quote USER.md's own explanation of why it is withholding one.
   * Danny's `Salary expectations` entry is three sentences of reasoning about
   * validate.ts treating numbers as evidence, and that reasoning is a better
   * thing to put in front of the operator than a hint written here.
   */
  operatorOnly?: boolean;
  /** Shown beside an operator field, saying what it wants and why USER.md lacks it. */
  hint?: string;
}

/**
 * The questions application forms actually ask, and where each is answered.
 *
 * Ordered as a form tends to ask them. Adding a row is how a new question gets
 * supported; until a row exists, a form asking it lands in the plan's unresolved
 * list, which is visible rather than silent.
 */
const FIELDS: FieldSpec[] = [
  { key: "full_name", label: "Full name", from: ["Name"] },
  {
    key: "first_name",
    label: "First name",
    // A profile that states its own given name wins; the split is the fallback.
    // Which is the point of listing both: "First name" is a fact the operator
    // can write down, and a rule that splits on whitespace is a guess about how
    // their name is structured that happens to be right for two-part names.
    from: ["First name", "Given name", "Name"],
    compound: ["Name"],
    shape: "given-name",
  },
  {
    key: "last_name",
    label: "Last name",
    from: ["Last name", "Family name", "Surname", "Name"],
    compound: ["Name"],
    shape: "family-name",
  },
  {
    key: "preferred_name",
    label: "Preferred name",
    // Only ever stated, never split. A form asking what to call someone through
    // an interview process is asking a question about preference, and answering
    // it from the legal name would be answering a different question.
    from: ["Preferred name", "Preferred first name", "Goes by"],
  },
  {
    key: "country",
    label: "Country",
    from: ["Country", "Location"],
    compound: ["Location", "Contact"],
    shape: "trailing-segment",
  },
  {
    key: "current_employer",
    label: "Current employer",
    // Only ever stated in the Operator Profile, never read out of an achievement
    // block. A block records what someone did at a company; whether they are
    // still there today is a different fact with a different expiry, and reading
    // "most recent block" as "current employer" would keep answering an ended
    // role as a current one for as long as nobody noticed.
    from: ["Current employer", "Current company"],
  },
  {
    key: "qualification_computer_science",
    label: "Highest qualification",
    from: ["Highest qualification", "Qualification", "Degree"],
  },
  {
    key: "recent_graduate",
    label: "Graduation",
    from: ["Graduation", "Graduated", "Graduation date"],
  },
  {
    // "Which best describes your degree?" and "What is your degree discipline?"
    // (Hampshire Property Group, 13 October 2026). The awards as the record
    // names them, copied: both lines restate the Education section.
    key: "degree_discipline",
    label: "Degree",
    from: ["Highest qualification", "Graduation"],
    shape: "degree-names",
  },
  {
    key: "current_title",
    label: "Current job title",
    from: ["Current title", "Current job title", "Current role"],
  },
  // Kept apart from the two above, and the separation earns its keep the moment
  // somebody is between roles. Both profiles now record a current employer of
  // "N/A", and a form asking "Who is your current or previous employer?" wants
  // Northgate Studio or Harbourline Tax — answering N/A there would be false rather than merely
  // unhelpful, because a previous employer plainly exists. The matcher routes
  // any question mentioning "previous" or "most recent" here instead.
  {
    key: "most_recent_employer",
    label: "Most recent employer",
    from: ["Most recent employer", "Previous employer", "Last employer"],
  },
  {
    key: "most_recent_title",
    label: "Most recent job title",
    from: ["Most recent title", "Previous title", "Last title", "Most recent job title"],
  },
  {
    key: "referral_source",
    label: "How you heard about the role",
    operatorOnly: true,
    hint:
      'Answers "How did you hear about this job?". Something like "Company careers page" ' +
      "or the board the ad was found on. Applies to every application until changed.",
  },
  { key: "email", label: "Email", from: ["Email", "Contact"], segment: "email" },
  { key: "phone", label: "Phone", from: ["Phone", "Contact"], segment: "phone" },
  {
    key: "street_address",
    label: "Street address",
    from: ["Street address"],
  },
  { key: "location", label: "Suburb, state and postcode", from: ["Location", "Contact"], segment: "rest" },
  { key: "linkedin_url", label: "LinkedIn", from: ["LinkedIn"], shape: "url" },
  { key: "github_url", label: "GitHub", from: ["GitHub"], shape: "url" },
  { key: "portfolio_url", label: "Portfolio", from: ["Portfolio"], shape: "url" },
  { key: "work_rights", label: "Work rights", from: ["Work rights"] },
  {
    key: "visa_subclass",
    label: "Visa subclass",
    operatorOnly: true,
    hint:
      "Only asked of applicants who are not citizens or permanent residents. " +
      "Leave empty when work rights already say citizen.",
  },
  { key: "availability", label: "Availability", from: ["Availability"] },
  {
    key: "notice_period",
    label: "Notice period",
    // Deliberately the same entry as availability rather than its own answer.
    // Danny's USER.md replaced a previous "1 week notice" with immediate
    // availability and says to write that instead; a separate notice-period box
    // would let the superseded answer back in through a different door.
    from: ["Availability"],
  },
  {
    key: "years_experience",
    label: "Years of experience",
    from: [
      'Software development experience, for "how many years" application questions',
      'Experience, for "how many years" application questions',
    ],
    boldIndex: 0,
  },
  {
    key: "years_experience_professional",
    label: "Years of paid professional experience",
    from: [
      'Software development experience, for "how many years" application questions',
      'Experience, for "how many years" application questions',
    ],
    boldIndex: 1,
  },
  {
    key: "years_experience_ai",
    label: "Years of AI-assisted development",
    from: ['AI-assisted development, for "how many years" application questions'],
    boldIndex: 0,
  },
  {
    // Danny's own statement, 28 September 2026. Reached only through the
    // role-years band question for a software role; see SOFTWARE_ROLE in match.ts.
    key: "years_experience_software",
    label: "Years as a software developer",
    from: ["Years as a software developer"],
    boldIndex: 0,
  },
  {
    // Danny's answer of 16 October 2026, after Mitsui Sumitomo's form asked for
    // years using Excel. It names Word, PowerPoint and Excel, and match.ts reads
    // it only for a question naming nothing beyond those; see OFFICE_YEARS_TOOL.
    key: "years_experience_office",
    label: "Years using Microsoft Office",
    from: ['Microsoft Office experience, for "how many years" application questions'],
    boldIndex: 0,
  },
  {
    // Added 29 October 2026, after Hollard's and
    // Woolloo's forms asked for years using SQL queries. An exact figure, and
    // match.ts reads it only for a question naming SQL and nothing else; see
    // SQL_YEARS_TOOL.
    key: "years_experience_sql",
    label: "Years using SQL",
    from: ['SQL experience, for "how many years" application questions'],
    boldIndex: 0,
  },
  { key: "car_access", label: "Car access", from: ["Car access"], boldIndex: 0 },
  {
    key: "drivers_licence",
    label: "Driver's licence",
    // The second bolded span of the car-access entry, which in one profile
    // reads "Whether a current Australian driver's licence is held is still
    // unconfirmed". Recorded as its own field precisely because it is a
    // different question from car access and was left blank on a form rather
    // than guessed.
    from: ["Driver's licence", "Drivers licence", "Car access"],
    compound: ["Car access"],
    boldIndex: 1,
  },
  {
    key: "language_mandarin",
    label: "Languages",
    // Two profiles record this two ways and both are legitimate. One file has
    // a single dated `Mandarin language proficiency` entry, written when one form
    // asked; another has a `Languages` line covering every language it holds. Reading
    // the specific label first and falling back to the general one means neither
    // profile has to restructure to answer a question about language.
    from: ["Mandarin language proficiency", "Languages", "Language skills"],
    boldIndex: 0,
  },
  { key: "remote_work", label: "Remote work", from: ["Remote work"] },
  { key: "relocation", label: "Relocation", from: ["Relocation"] },
  // Rows added 29 September 2026, each for a question that stopped a SEEK form
  // that day and that Danny then answered himself.
  { key: "onsite_work", label: "On-site work", from: ["On-site work"] },
  // Added 4 November 2026.
  { key: "hybrid_work", label: "Hybrid work", from: ["Hybrid work"], boldIndex: 0 },
  { key: "commute", label: "Commuting", from: ["Commuting"] },
  { key: "travel", label: "Travel for work", from: ["Travel for work"] },
  { key: "weekly_hours", label: "Hours per week", from: ["Hours per week"] },
  { key: "english_proficiency", label: "English proficiency", from: ["English language proficiency"] },
  // Answers Danny gave on 16 October 2026, for questions that stopped forms
  // from 14 to 16 October: Nisbets' Office proficiency, Pet O's chartered
  // accountant qualification and Equinim's Certificate IV.
  { key: "office_proficiency", label: "Microsoft Office proficiency", from: ["Microsoft Office proficiency, for forms"] },
  { key: "certifications", label: "Certifications held", from: ["Certifications held"] },
  { key: "actuarial_exemptions", label: "Actuaries Institute exemptions", from: ["Actuaries Institute exemptions"] },
  { key: "security_clearance", label: "Security clearance", from: ["Security clearance"] },
  { key: "masters_degree", label: "Master's degree", from: ["Master's degree"] },
  // Answers Danny gave on 1 October 2026.
  { key: "wam", label: "WAM", from: ["WAM, for forms"] },
  { key: "background_checks", label: "Background checks", from: ["Willing to complete background checks"] },
  { key: "city", label: "City", from: ["City, for forms"] },
  { key: "forklift_licence", label: "Forklift licence", from: ["Forklift licence"] },
  // Read only because USER.md opts in (`Pronouns on forms`); see matchField.
  { key: "pronouns", label: "Pronouns", from: ["Pronouns"] },
  { key: "pronouns_on_forms", label: "Pronouns on forms", from: ["Pronouns on forms"] },
  // Danny's decision of 4 November 2026: the autopilot answers these from his
  // record. Each line in USER.md is both the answer and the opt-in, and is read
  // only by answerChosenForForms in match.ts; without the line, the question
  // stays held exactly as before.
  { key: "gender_for_forms", label: "Gender", from: ["Gender, for forms"], boldIndex: 0 },
  {
    key: "indigenous_for_forms",
    label: "Aboriginal or Torres Strait Islander",
    from: ["Aboriginal or Torres Strait Islander, for forms"],
    boldIndex: 0,
  },
  { key: "adjustments_for_forms", label: "Recruitment adjustments", from: ["Recruitment adjustments, for forms"], boldIndex: 0 },
  { key: "criminal_history_for_forms", label: "Criminal history", from: ["Criminal history, for forms"], boldIndex: 0 },
  { key: "bankruptcy_for_forms", label: "Bankruptcy", from: ["Bankruptcy, for forms"], boldIndex: 0 },
  {
    key: "privacy_consent_for_forms",
    label: "Privacy-policy consent",
    from: ["Privacy-policy consent, for forms"],
    boldIndex: 0,
  },
  { key: "covid_vaccination", label: "Covid-19 vaccination", from: ["Covid-19 vaccination, for forms"], boldIndex: 0 },
  { key: "medical_check", label: "Pre-employment medical check", from: ["Pre-employment medical check, for forms"], boldIndex: 0 },
  {
    key: "medical_conditions",
    label: "Medical conditions affecting a job's inherent requirements",
    from: ["Medical conditions affecting a job's inherent requirements, for forms"],
    boldIndex: 0,
  },
  {
    key: "reason_for_leaving",
    label: "Reason for leaving",
    from: ["Reason for leaving most recent role", "Reason for leaving"],
  },
  // Tick-list answers. Each is a comma-separated list the operator stated for
  // forms, deliberately apart from Core Skills: a form list may name a tool no
  // block evidences, and Core Skills is quotable into a resume.
  {
    key: "programming_languages",
    label: "Programming languages",
    from: ["Programming languages, for forms"],
  },
  { key: "databases", label: "Databases", from: ["Databases, for forms"] },
  // Added 13 October 2026 from answers Danny gave for Sharp & Carter's
  // "CandidateSalutation" and Talent Connect's "What cloud-based data platforms
  // and programming languages are you experienced in?". Each is one recorded
  // line, copied as it stands.
  { key: "salutation", label: "Salutation", from: ["Salutation"] },
  {
    key: "data_platforms",
    label: "Data platforms and languages",
    from: ["Data platforms and languages, for forms"],
  },
  {
    key: "salary_expectation",
    label: "Salary expectation",
    from: ["Salary expectations", "Salary expectation"],
    operatorOnly: true,
    hint:
      "USER.md deliberately does not carry this: validate.ts treats every number " +
      "there as achievement-grade evidence, so a salary figure would become " +
      "quotable as a metric in a generated resume. Nothing here reaches a resume.",
  },
  {
    key: "salary_day_rate",
    label: "Contract day rate",
    operatorOnly: true,
    hint:
      "A separate question from an annual expectation, and one an annual figure " +
      "does not convert into. Leave empty if you have not decided one.",
  },
  {
    key: "wwcc",
    label: "Working with Children Check",
    operatorOnly: true,
    hint: "The clearance number and its expiry, as you would type them on a form.",
  },
  {
    key: "police_check",
    label: "Police check",
    operatorOnly: true,
    hint: "Whether you hold a current national police check, and its date.",
  },
];

/** Answers the operator supplies, in the order the panel should offer them. */
export const OPERATOR_KEYS: ApplyAnswerKey[] = FIELDS.filter((f) => f.operatorOnly).map(
  (f) => f.key,
);

export function isApplyAnswerKey(value: unknown): value is ApplyAnswerKey {
  return typeof value === "string" && FIELDS.some((f) => f.key === value);
}

/** An operator answer may only be supplied for a field USER.md does not carry. */
export function isOperatorAnswerKey(value: unknown): value is ApplyAnswerKey {
  return typeof value === "string" && OPERATOR_KEYS.includes(value as ApplyAnswerKey);
}

/**
 * A bracketed placeholder, meaning the fact is not established.
 *
 * The same convention CLAUDE.md defines for achievement blocks: "Bracketed
 * placeholders mean that block is not yet ready. Treat unreadied blocks as
 * UNAVAILABLE — never substitute a guess."
 *
 * It matches anywhere in the entry, including inside prose. That caught a real
 * mistake: one profile's work rights were resolved by a line that then *mentioned*
 * the placeholder token it had replaced, and the field went on reporting itself
 * unanswered. The behaviour is right — a token no reader can distinguish from a
 * live placeholder should block — so the rule for these files is simply that a
 * resolved entry describes the placeholder rather than reprinting it.
 */
const PLACEHOLDER = /\[[A-Z][A-Z0-9_]*\]/;

/** Wording USER.md uses when it has recorded that something is NOT known. */
const UNESTABLISHED =
  /\b(still unconfirmed|not established|unconfirmed|not yet (?:established|recorded|supplied)|has not answered)\b/i;

/** Wording USER.md uses when it is holding a value back on purpose. */
const WITHHELD = /\bdeliberately (?:not|NOT) recorded\b/i;

/**
 * Sentences that instruct rather than state.
 *
 * Surfaced beside the answer rather than dropped from it, because on a form the
 * instruction is the operative part: "If a form distinguishes professional or
 * commercial experience, the answer there is under one year" is not commentary,
 * it is the answer to a question the form might ask.
 */
const CAUTION = /^(never|do not|don't|answer|if a form|use this|leave|write|confirm|resolve)\b/i;

/**
 * A web address, with or without a scheme.
 *
 * Bare hosts are admitted because these files write them that way — one
 * profile records `linkedin.com/in/example-handle` and another records the full
 * https form, and both are the answer to the same question.
 */
const URL_PATTERN = /\b((?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s)>\]]*)/i;

/**
 * An entry saying the question does not apply.
 *
 * Distinct from an entry that says nothing, and the difference is the whole
 * reason this exists: an unanswered field blocks an application and sends the
 * operator off to establish a fact, while "N/A" is the fact. Anchored to the
 * start so it cannot match a stray "none" in the middle of a sentence.
 */
const NOT_APPLICABLE = /^(n\/?a|none|not applicable|does not apply)\b/i;

function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Bolded spans in source order, markdown removed. */
function boldSpans(text: string): string[] {
  const spans: string[] = [];
  const pattern = /\*\*(.+?)\*\*/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const span = match[1].replace(/\s+/g, " ").trim();
    if (span !== "") spans.push(span);
    match = pattern.exec(text);
  }
  return spans;
}

function sentences(text: string): string[] {
  return stripMarkdown(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Parse the Operator Profile section into entries.
 *
 * Only that section. The rest of USER.md is achievement blocks, and a block's
 * `Metrics:` line answering a form field called "metrics" would be exactly the
 * kind of accident the section boundary exists to prevent.
 */
export function parseOperatorProfile(markdown: string): ProfileEntry[] {
  const lines = markdown.split(/\r?\n/);
  const entries: ProfileEntry[] = [];

  let inSection = false;
  let current: ProfileEntry | null = null;

  const flush = (): void => {
    if (current && current.text.trim() !== "") entries.push(current);
    current = null;
  };

  for (const line of lines) {
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      inSection = /^operator profile\b/i.test(heading[1].trim());
      continue;
    }
    if (!inSection) continue;

    const bullet = /^-\s+([^:]{1,120}):\s*(.*)$/.exec(line);
    if (bullet) {
      flush();
      current = { label: bullet[1].trim(), text: bullet[2] };
      continue;
    }
    // A continuation line is indented under its bullet. A blank line does not
    // end the entry: several entries in these files wrap across a paragraph.
    if (current && /^\s+\S/.test(line)) {
      current.text = `${current.text} ${line.trim()}`;
      continue;
    }
    if (/^-\s+\S/.test(line)) flush();
  }
  flush();
  return entries;
}

/** Split a `a | b | c` contact line and pick the segment matching a shape. */
function pickSegment(text: string, shape: "email" | "phone" | "rest"): string | null {
  const parts = stripMarkdown(text)
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (parts.length <= 1) return null;

  const isEmail = (p: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p);
  const isPhone = (p: string): boolean => /^[+\d][\d\s()+-]{6,}$/.test(p);

  if (shape === "email") return parts.find(isEmail) ?? null;
  if (shape === "phone") return parts.find(isPhone) ?? null;
  return parts.find((p) => !isEmail(p) && !isPhone(p)) ?? null;
}

/**
 * Reduce one entry to the answer it states.
 *
 * Bold wins where the entry uses it; otherwise the first sentence. Everything
 * after that is provenance, which is returned separately rather than discarded.
 */
function valueFromEntry(entry: ProfileEntry, spec: FieldSpec): string | null {
  // An explicit "N/A" is an answer, and it is checked before every shape rule
  // below. A GitHub line reading "**N/A.** Not a developer" is true,
  // useful, and invisible to a URL extractor, which found no address and reported
  // the field unestablished. "Nobody has established whether there is a GitHub"
  // and "there is none" are different things to put in front of an
  // operator, and only the second is what that file says.
  const stated = boldSpans(entry.text)[0] ?? sentences(entry.text)[0] ?? "";
  if (NOT_APPLICABLE.test(stated)) return stated;

  // A profile that states the field outright is read as-is; the splitting rules
  // below only ever apply to a compound entry they were asked to take apart.
  const isCompound = (spec.compound ?? []).some(
    (label) => label.toLowerCase() === entry.label.toLowerCase(),
  );

  if ((spec.shape === "given-name" || spec.shape === "family-name") && isCompound) {
    // Split on whitespace: first token is the given name, the rest is the family
    // name. Right for "Sam Example" and "Pat Example", and wrong for a name with a
    // multi-part surname or a family name written first. It is a fallback for
    // exactly that reason — a profile can state `First name:` and `Last name:`
    // and this never runs. The provenance line says the value was split, so the
    // preflight shows the operator what was assumed about their own name.
    const parts = stripMarkdown(entry.text)
      .split(/\s+/)
      .filter((p) => p !== "");
    if (parts.length < 2) return null;
    return spec.shape === "given-name" ? parts[0] : parts.slice(1).join(" ");
  }

  if (spec.shape === "trailing-segment" && isCompound) {
    // The last comma-separated piece of a location line: "Ashfield, NSW 2131,
    // Australia" gives "Australia". Rejected when the piece carries punctuation
    // or runs long, because that means the entry was prose rather than an
    // address — a line like "Sydney, Australia (Ashfield, in the inner west)"
    // ends in a parenthetical, and "in the city's west)" is not a country.
    const segments = stripMarkdown(entry.text)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    const last = segments[segments.length - 1];
    if (!last || segments.length < 2) return null;
    if (last.length > 40 || /[()[\]:;]/.test(last)) return null;
    return last;
  }

  if (spec.shape === "degree-names") {
    // The awards themselves, read out of the line verbatim: "Bachelor of Science
    // (Computer Science) and Bachelor of Actuarial Studies". A line naming no
    // award has not answered the question, whatever it bolds.
    const award = /\b(?:Bachelor|Master|Doctor|Diploma|Advanced Diploma|Associate Degree|Graduate (?:Certificate|Diploma)) of [^.,;—]+/.exec(
      stripMarkdown(entry.text),
    );
    return award ? award[0].trim() : null;
  }

  if (spec.shape === "url") {
    // Deliberately ahead of the bold rule. One portfolio entry bolds the
    // word "not" inside "That it opens for a stranger is **not** verified" —
    // emphasis in prose, not an answer marker — and reading bold first put the
    // word "not" in the portfolio field.
    const match = URL_PATTERN.exec(stripMarkdown(entry.text));
    return match ? match[1].replace(/[.,]$/, "") : null;
  }

  if (spec.segment) {
    const segment = pickSegment(entry.text, spec.segment);
    if (segment !== null) return segment;
    // A single-segment entry (`Email: x@y.z`) is not a contact line; fall through
    // and read it as an ordinary value.
    if (spec.segment !== "rest" && entry.label.toLowerCase() === "contact") return null;
  }

  // `boldIndex` selects a span out of a compound entry. Where a spec names
  // compound labels, it applies only to those — a field the profile later gave
  // its own line is read as written. Without that, splitting a compound entry
  // apart silently broke the field that was split out: the licence spec went on
  // asking the car-access entry for a second bold span it no longer had, and a
  // question that now had an answer reported itself unanswered.
  const selectsSpan = spec.compound === undefined || isCompound;

  const spans = boldSpans(entry.text);
  if (spans.length > 0) {
    const index = selectsSpan ? spec.boldIndex ?? 0 : 0;
    // A spec asking for the second bolded span of an entry that only bolds one
    // has not found its answer. Falling back to the first would answer "do you
    // hold a licence?" with "he has a car".
    if (index >= spans.length) return null;
    return spans[index];
  }
  if (selectsSpan && spec.boldIndex !== undefined && spec.boldIndex > 0) return null;

  const first = sentences(entry.text)[0];
  return first ?? null;
}

/** The sentences of an entry that instruct, joined. Empty when there are none. */
function cautionFromEntry(entry: ProfileEntry, value: string): string {
  const bare = stripMarkdown(value);
  const warnings = sentences(entry.text).filter(
    (s) => CAUTION.test(s) && s !== bare && !s.startsWith(bare),
  );
  return warnings.join(" ");
}

/** Everything in the entry that is not the answer, as one line. */
function provenanceFromEntry(entry: ProfileEntry): string {
  return `${entry.label}: ${stripMarkdown(entry.text)}`;
}

function findEntry(entries: ProfileEntry[], labels: string[]): ProfileEntry | null {
  for (const label of labels) {
    const found = entries.find((e) => e.label.toLowerCase() === label.toLowerCase());
    if (found) return found;
  }
  return null;
}

function derive(entries: ProfileEntry[], spec: FieldSpec): ApplyAnswer {
  const source: ApplyAnswerSource = spec.operatorOnly ? "operator" : "source-of-truth";
  const base: ApplyAnswer = { key: spec.key, label: spec.label, state: "unanswered", source };
  if (spec.hint) base.hint = spec.hint;
  // The USER.md bullet this reads, so an editor can write back to the right line
  // rather than guessing from the display label. `spec.label` is what to call the
  // question on screen ("Suburb, state and postcode"); `from[0]` is the bullet the
  // file actually carries ("Location"), and they are routinely different.
  if (!spec.operatorOnly && spec.from && spec.from.length > 0) {
    base.source_label = spec.from[0];
  }

  const entry = findEntry(entries, spec.from ?? []);

  if (spec.operatorOnly) {
    // No value is read from USER.md for these, but its explanation is: where the
    // file says why it is not carrying a figure, that sentence is a better thing
    // to put in front of the operator than a hint written in this file.
    // `withheld` rather than `unanswered` because the distinction is real and
    // actionable — the fact exists, the file just will not hold it.
    const held: ApplyAnswer = { ...base, state: "withheld" };
    if (entry) {
      held.reason = stripMarkdown(entry.text);
      held.provenance = provenanceFromEntry(entry);
    }
    return held;
  }

  if (!entry) return base;

  const whole = stripMarkdown(entry.text);
  if (PLACEHOLDER.test(entry.text)) {
    return {
      ...base,
      state: "unanswered",
      reason: whole,
      provenance: provenanceFromEntry(entry),
    };
  }
  if (WITHHELD.test(entry.text)) {
    return {
      ...base,
      state: "withheld",
      reason: whole,
      provenance: provenanceFromEntry(entry),
    };
  }

  const value = valueFromEntry(entry, spec);
  if (value === null || value === "") return base;

  // A value that says the thing is not known is not a value. One car-access
  // entry bolds "Whether a current Australian driver's licence is held is still
  // unconfirmed" as its second span, and putting that sentence in a licence box
  // would be worse than leaving it empty.
  if (UNESTABLISHED.test(value)) {
    return {
      ...base,
      state: "unanswered",
      reason: value,
      provenance: provenanceFromEntry(entry),
    };
  }

  // A split value says so in its provenance. The operator reviewing a plan needs
  // to see that "Li" is what this code decided their family name is, not
  // something they wrote down — that is the difference between confirming a fact
  // and confirming an assumption.
  const wasSplit =
    spec.shape !== undefined &&
    spec.shape !== "url" &&
    (spec.compound ?? []).some((l) => l.toLowerCase() === entry.label.toLowerCase());

  const answer: ApplyAnswer = {
    ...base,
    state: "answered",
    value: stripMarkdown(value).replace(/\s*[.,;]$/, ""),
    provenance: wasSplit
      ? `split from ${provenanceFromEntry(entry)}`
      : provenanceFromEntry(entry),
  };
  const caution = cautionFromEntry(entry, value);
  if (caution !== "") answer.caution = caution;
  return answer;
}

/**
 * Build the derived half of the bank from a profile's USER.md.
 *
 * The operator half is merged on top by the server, which owns it. This
 * function never reads it, so a run of the pipeline cannot be influenced by
 * something typed into the dashboard without the merge being visible at the
 * call site.
 */
/**
 * Entries declaring exposure to a domain, e.g.
 * `- Domain exposure — AI and machine learning: **Yes.** Also covers ...`
 *
 * The em dash is what the label carries in these files; a hyphen is accepted too
 * because that is what gets typed when the em dash is inconvenient.
 */
const DOMAIN_LABEL = /^domain exposure\s*[—-]\s*(.+)$/i;

/**
 * Words in a domain entry that identify it in a question.
 *
 * Taken from the domain's own name plus the "Also covers ..." sentence, which is
 * how an entry declares its synonyms — "AI and machine learning" also covering
 * data analytics, automation and generative AI. Everything else in the entry is
 * evidence and cautions, and matching on those would let a citation of
 * `block:road-safety-ml` make the entry answer a question about road safety.
 *
 * Plus every question the entry quotes. Declarations are written from the
 * form that asked -- "when an Elegant Media form asked \"Do you have experience
 * automating functional and non-functional tests?\"" -- and that wording is
 * the one fact about the question the record holds. Matched verbatim, it is
 * exact; the alternative tried on 26 September 2026, matching word stems,
 * answered Yes to questions that merely shared a prefix with a synonym.
 */
function domainTerms(name: string, text: string): string[] {
  const plain = stripMarkdown(text);
  const covers = /also covers ([^.]+)\./i.exec(plain);
  const raw = [name, covers?.[1] ?? ""].join(", ");
  const terms = raw
    .split(/,| and | or |\//)
    .map((t) => t.trim().toLowerCase())
    // "c#" and "c++" name a language in two or three characters; other short
    // tokens ("go", "ai") are too common to identify a declaration.
    .filter((t) => t.length >= 3 || /[#+]/.test(t));
  for (const quoted of plain.matchAll(/[“"]([^”"]{12,240}\?)[”"]/g)) {
    terms.push(quoted[1].replace(/\s+/g, " ").trim().toLowerCase());
  }
  // An acronym in the declaration's own name ("POS systems", "AWS DevOps")
  // names it too: "Do you have experience using point of sale (POS) software?"
  // stopped a form on 1 October 2026 beside a POS declaration answered Yes.
  // Matched as a whole word only (termNamed), so "pos" never reaches "position".
  for (const acronym of name.match(/\b[A-Z]{3,5}\b/g) ?? []) terms.push(acronym.toLowerCase());
  return terms;
}

/** Parse the Domain exposure entries out of the Operator Profile. */
function deriveDomains(entries: ProfileEntry[]): DomainExposure[] {
  const domains: DomainExposure[] = [];
  for (const entry of entries) {
    const match = DOMAIN_LABEL.exec(entry.label.trim());
    if (!match) continue;

    const name = match[1].trim();
    const spans = boldSpans(entry.text);
    const verdict = (spans[0] ?? sentences(entry.text)[0] ?? "").trim();

    // Only an explicit yes or no counts. An entry that says something else has
    // not declared anything, and guessing which way it leans is the inference
    // this whole mechanism exists to avoid.
    let has: boolean;
    if (/^yes\b/i.test(verdict)) has = true;
    else if (/^no\b/i.test(verdict)) has = false;
    else continue;

    const domain: DomainExposure = {
      name,
      terms: domainTerms(name, entry.text),
      has,
      provenance: provenanceFromEntry(entry),
    };
    const caution = cautionFromEntry(entry, verdict);
    if (caution !== "") domain.caution = caution;
    domains.push(domain);
  }
  return domains;
}

export async function deriveAnswerBank(slug: string, userFile: string): Promise<ApplyAnswerBank> {
  let markdown = "";
  try {
    markdown = await readFile(userFile, "utf8");
  } catch {
    // No USER.md means no derived answers, which means every field blocks. That
    // is the correct outcome and not an error worth throwing over.
  }

  const entries = parseOperatorProfile(markdown);
  const answers = FIELDS.map((spec) => derive(entries, spec));

  const claimed = new Set<string>();
  for (const spec of FIELDS) {
    for (const label of spec.from ?? []) claimed.add(label.toLowerCase());
  }
  const unmapped = entries
    .filter((e) => !claimed.has(e.label.toLowerCase()))
    .filter((e) => !DOMAIN_LABEL.test(e.label.trim()))
    .map((e) => e.label);

  return { slug, answers, domains: deriveDomains(entries), unmapped };
}
