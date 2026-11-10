// Assemble a resume body without writing a sentence.
//
// Every line this emits is one of three things: a heading, a field copied
// verbatim from USER.md, or a mechanical rearrangement of one (an em dash turned
// into a hyphen, a date range moved into a trailing parenthetical). Nothing is
// composed, rephrased, or summarised. That is what makes guardrails 1, 2, 5 and
// 7 hold structurally rather than by inspection — there is no code path here
// that can produce a claim that was not already written down and verified.
//
// Two consequences worth stating plainly rather than hiding:
//
//   - **There is no generated professional summary.** A summary is new prose
//     about a person, which is exactly the thing this cannot do safely. If
//     USER.md states one under `Resume summary:`, it is copied verbatim; if it
//     does not, the section is omitted and the run says so. An invented summary
//     would be the single easiest place for this to start fabricating.
//   - **Placement is declared, never inferred.** Guardrail 8 makes the section a
//     block sits under a claim in its own right: coursework under EXPERIENCE
//     reads as employment even when every fact in the block is true. So a block
//     with no declared section is not placed, and if a profile declares none,
//     no resume is written at all rather than a dozen half-built ones.
//
// The output format is a contract with `pipeline/src/pdf.ts`, which infers the
// document structure from it — ALL CAPS short lines become headings, a trailing
// parenthetical containing a year becomes a right-aligned date, `- ` becomes a
// bullet. Deviating renders as flat body copy rather than failing.

import { educationForRole, heldTitles, resumeSummaryFor, type IndexedBlock, type ProfileIndex, type ResumeSection } from "./profile-index.js";
import type { RequirementMatch } from "./evaluate.js";
import { contentWords } from "./requirements.js";
import { classifyRole, PROGRAMME_TITLE, resumeSectionOrder, technicalSummaryFits } from "../role-families.js";
import { COURSE_GROUP, periodEnd, SENIORITY_WORDS, THIRD_PERSON } from "../land/document-quality.js";

// The pattern lives in role-families.ts, which classifyRole needs; it is
// exported from here too because this is where it decides line 2.
export { PROGRAMME_TITLE };

/** Titles that would claim seniority the profile has not declared. */
const SENIORITY_PREFIX =
  /^\s*(senior|snr\.?|sr\.?|lead|principal|staff|head\s+of|chief|executive|director\s+of)\s+/i;

const SECTION_HEADINGS: Record<ResumeSection, string> = {
  experience: "EXPERIENCE",
  projects: "PROJECTS",
  leadership: "LEADERSHIP",
};

/** The order sections appear in, strongest evidence first. */
const SECTION_ORDER: ResumeSection[] = ["experience", "projects", "leadership"];

/**
 * How many entries each section may render, most relevant first.
 *
 * The same reasoning that caps bullets per entry applies to entries per section:
 * a resume that lists everything says nothing, and the renderer fits about 45
 * lines to a page. A profile with fifteen project blocks would otherwise put all
 * fifteen on every resume regardless of the ad, which buries the four that
 * answer it.
 *
 * Projects cut from five to three and leadership from three to two on
 * 23 September 2026, measured rather than guessed: see MAX_BULLETS_PER_ENTRY.
 * The old numbers assumed a bullet was a line, and live output ran to three and
 * four pages.
 *
 * EXPERIENCE is deliberately uncapped. Dropping a job to save space leaves an
 * unexplained hole in an employment history, and a reader treats a gap as a
 * question — the opposite of what trimming is for. Projects and leadership carry
 * no such expectation of completeness, so they are ranked and truncated.
 */
const SECTION_LIMITS: Record<ResumeSection, number> = {
  experience: Number.POSITIVE_INFINITY,
  projects: 3,
  leadership: 2,
};

export interface ResumeResult {
  body: string;
  /** Blocks actually rendered, for the evaluation's audit trail. */
  blockIds: string[];
  /** Anything the operator should know about how this was built. */
  notes: string[];
}

export interface ResumeRefusal {
  body: null;
  reason: string;
  /** The one-line fix, ready to paste into USER.md. */
  remedy: string[];
}

/**
 * A target title that mirrors the ad without inflating the role.
 *
 * Guardrail 6 forbids promoting a title beyond what the blocks state, and the
 * ad's own title is the obvious thing to mirror — but mirroring "Senior Platform
 * Engineer" onto an early-career profile is precisely the inflation the
 * guardrail names. Stripping the seniority prefix is the only transformation
 * applied, and it can only ever move the claim downwards.
 */
/** A word that names a job, as opposed to a place, a site or a team. */
const ROLE_NOUN =
  /\b(?:assistants?|associates?|packers?|workers?|hands?|officers?|managers?|consultants?|developers?|engineers?|analysts?|coordinators?|administrators?|representatives?|advisers?|advisors?|agents?|specialists?|clerks?|operators?|technicians?|interns?|internship|graduates?|trainees?|traineeship|cadet(?:ship)?|apprentice(?:ship)?|staff|crew|members?|attendants?|receptionists?|storeperson|storeman|labourers?|drivers?|cashiers?|baristas?|waitstaff|chefs?|cooks?|executives?|planners?|scientists?|designers?|testers?|architects?|leads?|support|sales|merchandisers?|ambassadors?|brokers?|accountants?|bookkeepers?|tellers?)\b/i;

/** Distinctive words of an employer's name, for spotting it in an ad title. */
function employerWords(company: string): string[] {
  return company
    .toLowerCase()
    .replace(/\b(?:pty|ltd|limited|group|australia|australian|the|and|of|services?|recruitment|sydney)\b/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

export function targetTitle(adTitle: string, company = ""): string {
  // Anywhere in the title, not only as a prefix: "Cyber Security Engineering
  // Lead" and "Data Scientist (X2 Senior & Junior)" went out as the headline
  // on an early-career profile, and validate.ts did not look at the line.
  // What an ad title carries that is not the role (29 September 2026, from sent
  // resumes): a location or terms after "|" or "//", "x2" for two openings, and a
  // trailing "- Sydney" or "- Permanent". Taken off before anything else.
  // 1 October 2026: "EOI- Retail Sales Assistant" and "[Backend Software
  // Engineer] Project Intern - 2026 Start" went onto headlines. An expression of
  // interest marker, square brackets and a dash followed by a year are the ad's
  // bookkeeping, not the role.
  const role = adTitle
    .replace(/^\s*(?:EOI|expressions? of interest)\s*(?:[-–—:|]|for\b)?\s*/i, "")
    .replace(/\[([^\]]*)\]/g, "$1")
    .replace(/\s*[-–—]\s*(?:19|20)\d{2}\b.*$/, "")
    // "Graduate Quantitative Researcher 2027": an intake year, not the role.
    .replace(/\s+(?:19|20)\d{2}(?:\s+(?:intake|start|program(?:me)?))?\s*$/i, "")
    .split(/\s(?:\||\/\/|--)\s|\s\/\/|\/\/\s/)[0]
    .replace(/\bx\s?\d+\b/gi, " ")
    .replace(/\s[-–—]\s(?:sydney|nsw|melbourne|remote|hybrid|permanent|contract|full[\s-]?time|part[\s-]?time|casual|immediate start)\b.*$/i, "")
    // 2 October 2026, from sent headlines: "Customer Service Representative -
    // No Experience + Paid training", "Luxury Sales Associate【Sydney Arcade】"
    // and "Account Service Associate - Bank of China Sydney". Recruiting terms,
    // full-width brackets and the employer's own name are not the role.
    .replace(/[【（][^】）]*[】）]/g, " ")
    .replace(/\s[-–—]\s[^-–—]*\b(?:no experience|paid training|full training|training provided|in-house|new store)\b.*$/i, "")
    .replace(/\s[-–—]\s([^-–—]+)$/, (whole: string, tail: string) => {
      const words = employerWords(company);
      const tailWords = tail.toLowerCase().split(/[^a-z0-9]+/);
      return words.length > 0 && words.some((w) => tailWords.includes(w)) ? "" : whole;
    })
    // "INGRITY 2027 Graduate Program – Digital, Data & AI.": the employer's
    // name leading the title, an intake year inside it, and a full stop.
    .replace(/^(\S+)\s+/, (whole: string, first: string) =>
      employerWords(company).includes(first.toLowerCase().replace(/[^a-z0-9]/g, "")) ? "" : whole,
    )
    .replace(/(?:^|\s)(?:19|20)\d{2}\s/g, " ")
    // "Casual Sales Associates- Miranda": a place hung off a hyphen typed
    // against the word before it.
    .replace(/(?<=[a-z])[-–—]\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+)?$/, "")
    // "Seasonal Retail Manager Opportunity": the ad's word for itself.
    .replace(/\s+(?:opportunity|opportunities|position|vacancy)\s*$/i, "")
    // "Casual Pick Packer - Kemps Creek", "Process Workers - Food Production -
    // Taren Point": a trailing segment naming no role is a place or a site.
    .replace(/^(.*?)((?:\s[-–—]\s[^-–—]+)+)$/, (whole: string, head: string, tails: string) => {
      if (!ROLE_NOUN.test(head)) return whole;
      const kept = tails.split(/\s[-–—]\s/).filter((t) => t.trim() !== "");
      while (kept.length > 0 && !ROLE_NOUN.test(kept[kept.length - 1] ?? "")) kept.pop();
      return kept.length === 0 ? head : `${head} - ${kept.join(" - ")}`;
    })
    .replace(/\.\s*$/, "");
  const stripped = role
    .replace(/\([^)]*\)/g, " ")
    // An opening bracket whose close was cut off with a trailing "- Hybrid)":
    // "Sales Development Representative (Software - Entry-Level" went out as a
    // headline (16 October 2026). The unclosed part goes, and any stray close.
    .replace(/\s*[([][^)\]]*$/, "")
    .replace(/[()[\]]/g, " ")
    .replace(SENIORITY_PREFIX, "")
    .replace(SENIORITY_ANYWHERE, " ")
    .replace(/\s*[-\u2013\u2014|/,]\s*$/g, "")
    .replace(/^\s*[-\u2013\u2014|/,]\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (stripped === "") return adTitle.trim();
  // A fragment left by removing a level word ("Team Lead - Core Web" became
  // "Team - Core Web") names no role. The title the record holds is used instead.
  if ((/^\S+\s[-–—]\s/.test(stripped) || (!/\s/.test(stripped) && !ROLE_NOUN.test(stripped))) && SENIORITY_WORDS.test(adTitle)) {
    SENIORITY_WORDS.lastIndex = 0;
    return "Software Engineer";
  }
  SENIORITY_WORDS.lastIndex = 0;
  // An all-capitals title reads as shouting on a resume: "BACKEND & SYSTEMS
  // DEVELOPER/ENGINEER" becomes "Backend & Systems Developer/Engineer".
  const letters = stripped.replace(/[^A-Za-z]/g, "");
  if (letters.length > 3 && letters === letters.toUpperCase()) {
    return stripped
      .toLowerCase()
      .replace(/(^|[\s/&(-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
      // "IT INTERN" became "It Intern" (16 October 2026): an acronym stays one.
      .replace(/[A-Za-z][A-Za-z&]*/g, (w) => (ACRONYMS.has(w.toUpperCase()) ? w.toUpperCase() : w));
  }
  return stripped;
}

/** Acronyms an all-capitals title is not allowed to turn into words. */
const ACRONYMS = new Set([
  "IT", "ICT", "AI", "ML", "BI", "QA", "UX", "UI", "HR", "SQL", "AWS", "GCP", "SAP", "CRM", "ERP", "API",
  "GIS", "ETL", "PMO", "SOC", "IAM", "CX", "ESG", "WHS", "SDR", "BDR", "SRE", "DBA", "NSW", "CBD", "R&D",
  "M&A", "FP&A", "AML", "KYC", "BA", "EA", "PA", "IOT", "NLP", "SEO", "CPA", "CFA", "AR", "AP",
]);

/**
 * The families a technical summary fits (role-families.ts technicalSummaryFits).
 * Any other family, a family added later, or none, is outside them.
 */
const IN_FIELD_FAMILIES = new Set(["software", "data", "finance", "insurance"]);

/**
 * Line 2 of a resume: a title the person has held, or the profile's own
 * `Resume headline, general:` line, verbatim. Never the ad's own title once a
 * general headline is recorded.
 *
 * Until 18 October 2026 this was the ad's title (targetTitle) on any job in the
 * person's fields, which put "Graduate FY27" under a name and a title nobody
 * holds on every resume. Danny's own applications carry a title he has held, or
 * "Computer Science and Actuarial Studies Graduate". So:
 *
 *   - a programme, internship or seasonal intake is not a job anybody holds:
 *     the general headline;
 *   - a software reader (the ad is a software role, or a data role titled
 *     engineer or developer) gets the first software title among `held`, the
 *     titles of the paid roles the record holds (heldTitles). A title held is
 *     not an inflation: guardrail 6 compares line 2 with the Role lines;
 *   - anything else, including a data analyst, a customer role and a title that
 *     names no job: the general headline. A customer role is never given an
 *     old sales title.
 *
 * With no general headline recorded the ad's title is used as before
 * (targetTitle), held titles or not: a profile that has not recorded one has
 * not chosen to be described that way.
 */
export function resumeHeadline(
  adTitle: string,
  company: string,
  role: { family: string | null },
  general: string,
  held: readonly string[] = [],
): string {
  const target = targetTitle(adTitle, company);
  const recorded = general.trim();
  if (recorded === "") return target;
  if (PROGRAMME_TITLE.test(adTitle)) return recorded;
  const softwareReader = role.family === "software" || (role.family === "data" && /\b(?:engineer|developer)\b/i.test(adTitle));
  if (softwareReader) {
    const title = held.find((t) => classifyRole(t).family?.id === "software");
    if (title !== undefined) return title;
  }
  return recorded;
}

/**
 * A title a profile may choose to skip altogether (`rejectSeniorTitles`).
 * "Leader" is included ("Team Leader"); "Leading" is not.
 */
export const SENIOR_TITLE = /\b(senior|snr|sr\.?|lead|leader|principal|staff|head)\b/i;

/**
 * The seniority words a headline may not claim unless the record holds them.
 * Defined beside the letter door's own level check (land/document-quality.ts),
 * which this file imports, so the two read one list; re-exported for validate.
 */
export { SENIORITY_WORDS };

/**
 * Guardrail 6 on a resume's headline (line 2): a level word it claims that no
 * `Role:` line in USER.md holds. Null when the headline is fine. Lives here,
 * beside the word list, so validate.ts and the landing step read one rule.
 */
export function headlineProblem(resumeText: string, sotText: string): string | null {
  const lines = resumeText.split(/\r?\n/);
  const headline = lines[1]?.trim() ?? "";
  if (headline === "") return null;
  const held = new Set<string>();
  for (const m of sotText.matchAll(/^\s*(?:-\s*)?Role:\s*(.+)$/gim)) {
    for (const word of m[1].matchAll(SENIORITY_WORDS)) held.add(word[1].toLowerCase());
  }
  for (const word of headline.matchAll(SENIORITY_WORDS)) {
    const w = word[1].toLowerCase();
    if (!held.has(w)) {
      return `resume line 2 (the headline) claims "${word[1]}" in "${headline}", a level no Role line in USER.md holds -- guardrail 6`;
    }
  }
  return null;
}
const SENIORITY_ANYWHERE = /\b(senior|snr\.?|sr\.?|lead|principal|chief|head\s+of|director\s+of|director)\b/gi;

/**
 * Render a block's Role line as a resume entry heading.
 *
 * The Source of Truth writes "Systems Developer — Harbourline Tax (Harbourline Group), Homebush
 * NSW" with an em dash; `pdf.ts` reads a hyphen. The date, where the Role line
 * does not already carry one, is appended as the trailing parenthetical the
 * renderer turns into a right-aligned date range.
 */
function entryHeading(block: IndexedBlock): string {
  const role = block.role.replace(/\s*—\s*/g, " - ").replace(/\s+/g, " ").trim();
  const hasDate = /\([^()]*(?:\d{4}|present|current)[^()]*\)\s*$/i.test(role);
  if (hasDate || block.period === "") return role;
  return `${role} (${block.period})`;
}

/**
 * Rank the blocks in one section by how much of this ad they answer.
 *
 * Relevance first, then the amount of verified detail available, so the entries
 * an employer reads first are the ones that speak to their ad. Blocks that
 * answer nothing still appear — a resume with a hole where a job was is worse
 * than one whose later entries are less targeted.
 */
function orderBlocks(blocks: IndexedBlock[], matches: RequirementMatch[]): IndexedBlock[] {
  const hits = new Map<string, number>();
  for (const match of matches) {
    if (!match.matched) continue;
    for (const id of match.blockIds) hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  return [...blocks].sort(
    (a, b) =>
      (hits.get(b.id) ?? 0) - (hits.get(a.id) ?? 0) ||
      b.metrics.length - a.metrics.length ||
      a.id.localeCompare(b.id),
  );
}

/**
 * Fold blocks that describe the same position into one entry.
 *
 * A Source of Truth may split one job across two blocks so a resume can lead
 * with whichever half an ad is about — one profile does exactly that for one employer,
 * and says so in a Note: "same role and dates... **Never render both as separate
 * positions.**" A reader honours that instruction; this cannot read it.
 *
 * What it can do is notice that two blocks carry an identical Role line, which
 * is the same fact the Note is stating, and merge them. Bullets from both are
 * kept in block order, so nothing is lost and the employer sees one job once.
 */
interface MergedEntry {
  block: IndexedBlock;
  /** Every block folded into this entry, so the audit trail keeps all of them. */
  sourceIds: string[];
}

function mergeSameRole(blocks: IndexedBlock[]): MergedEntry[] {
  const byRole = new Map<string, MergedEntry>();
  const order: string[] = [];

  for (const block of blocks) {
    const key = block.role.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const existing = byRole.get(key);
    if (existing === undefined) {
      byRole.set(key, { block: { ...block, metrics: [...block.metrics] }, sourceIds: [block.id] });
      order.push(key);
      continue;
    }
    existing.sourceIds.push(block.id);
    for (const metric of block.metrics) {
      if (!existing.block.metrics.includes(metric)) existing.block.metrics.push(metric);
    }
  }

  return order.map((key) => byRole.get(key) as MergedEntry);
}

/**
 * How many bullets one role may contribute.
 *
 * Five until 23 September 2026, and five was chosen against a line budget that
 * assumed one bullet renders as one line. It does not. `pdf.ts` measures real
 * glyph widths and wraps, and these bullets are long — one JobAutoApp metric is
 * a single 60-word sentence that occupies four lines on its own. Counted on
 * live output: a resume of 75 content lines rendered as **three pages**, and
 * some ran to four. Every resume the nightly has sent has been that shape.
 *
 * Three is not a guess at the right number either, but it is measured rather
 * than assumed: with the section limits below it puts a typical build near the
 * 45 lines that actually fit a page, and the worst case at two pages instead of
 * four. The honest position is that bullet *length* dominates bullet count here
 * and cannot be fixed from this end — truncating a verified metric would change
 * the claim, which guardrail 5 forbids outright.
 */
const MAX_BULLETS_PER_ENTRY = 3;

/**
 * Keep the bullets this ad actually cares about, in the block's own order.
 *
 * One role produced nineteen verified achievements, which is nineteen
 * true sentences and a useless resume — the renderer fits roughly 45 content
 * lines on a page, and an employer reads the first three. Bullets are therefore
 * scored by how many of the ad's matched requirement words they contain, the
 * strongest kept, and the survivors restored to their original order so the
 * narrative still reads the way the Source of Truth wrote it.
 *
 * Selection only ever drops; it never rewrites. A dropped bullet is a true
 * sentence the operator can add back by hand, which is a very different thing
 * from a sentence this had to compose.
 */
function selectBullets(metrics: string[], wanted: Set<string>, limit = MAX_BULLETS_PER_ENTRY): string[] {
  if (metrics.length <= limit) return metrics;

  const scored = metrics.map((metric, order) => {
    let hits = 0;
    for (const word of contentWords(metric)) if (wanted.has(word)) hits += 1;
    return { metric, order, hits };
  });

  return scored
    .sort((a, b) => b.hits - a.hits || a.order - b.order)
    .slice(0, limit)
    .sort((a, b) => a.order - b.order)
    .map((s) => s.metric);
}

/**
 * Whether a paid role keeps its full set of bullets on this ad's resume.
 *
 * W6 of the 16 October 2026 diagnosis: page one went to the wrong evidence on 14
 * of 20 sent resumes, because every paid role kept several bullets. Every paid
 * role is still listed; one in another field than the ad's gets one bullet. A
 * role in the ad's own family keeps its bullets, and so does a technical role on
 * a technical ad (an engineering job is the evidence a data or finance reader
 * has). An ad in no family is not judged, and every role keeps its bullets.
 */
function fullEntry(block: IndexedBlock, adFamily: string | null): boolean {
  if (adFamily === null) return true;
  const own = classifyRole(block.role.split(/\s[—–-]\s/)[0] ?? "").family?.id ?? null;
  if (own === adFamily) return true;
  return own !== null && IN_FIELD_FAMILIES.has(own) && IN_FIELD_FAMILIES.has(adFamily);
}

/** Skills to list: terms this ad asked for that the profile actually evidences. */
function skillsLine(matches: RequirementMatch[], index: ProfileIndex): string {
  // Only a term the blocks write themselves. A canonical lexicon term reached
  // through an alias ("Collaboration" from a teamwork tag) is a word USER.md
  // never uses, and the door refuses a SKILLS item it cannot find there.
  const recorded = index.blocks.map((b) => `${b.text}\n${b.tags.join(" ")}\n${b.stack.join(" ")}`).join("\n").toLowerCase();
  const terms = matches
    .filter((m) => m.matched && m.requirement.known && index.vocabulary.has(m.requirement.term))
    .map((m) => m.requirement.term)
    .filter((t) => recorded.includes(t.toLowerCase()));
  return [...new Set(terms)].join(", ");
}

/**
 * Build the resume body, or refuse and say what is missing.
 *
 * Refusing is a real outcome rather than an error path. A profile whose blocks
 * predate the `block:work-*` naming convention declares no sections, and the
 * honest response is one message naming the fix — not twelve resumes built on a
 * guess about which of those jobs were jobs.
 */
export function buildResume(
  adTitle: string,
  index: ProfileIndex,
  matches: RequirementMatch[],
  company = "",
  body = "",
): ResumeResult | ResumeRefusal {
  const role = classifyRole(adTitle, company, body);
  const family = role.family?.id ?? null;
  const usable = index.blocks.filter((b) => b.available && b.section !== null && !index.leaveOff.has(b.id));

  if (usable.length === 0) {
    const undeclared = index.blocks.filter((b) => b.available && b.section === null);
    return {
      body: null,
      reason:
        `no block in this profile declares which resume section it belongs to, so ` +
        `nothing can be placed. Guardrail 8 makes placement a claim: rendering ` +
        `coursework under EXPERIENCE would read as employment even though every ` +
        `fact in the block is true, and this step will not guess which is which.`,
      remedy: undeclared.map(
        (b) =>
          `  ${b.id}  ->  add "- Section: experience | projects | leadership" ` +
          `(or rename the block to block:work-* / block:study-* / block:extracurricular-*)`,
      ),
    };
  }

  const notes: string[] = [];
  const lines: string[] = [];
  const rendered: string[] = [];

  // A software job carries no LEADERSHIP section (18 October 2026), whichever
  // route builds the resume; a programme may. Decided before the sections are
  // built, because `rendered` is the audit trail of what was printed: a block
  // recorded here and left off the page would say the resume rests on evidence
  // it does not carry.
  const noLeadership = family === "software" && !role.programme;

  // The vocabulary this ad actually asked for, used to choose which of a role's
  // verified achievements are worth the page space.
  const wanted = new Set<string>();
  for (const match of matches) {
    if (!match.matched) continue;
    for (const word of contentWords(match.requirement.term)) wanted.add(word);
  }

  lines.push(index.name === "" ? "" : index.name);
  lines.push(resumeHeadline(adTitle, company, { family }, index.resumeHeadline, heldTitles(index)));
  if (index.contactLine === "") {
    notes.push("USER.md states no contact details, so the resume has no contact line");
  } else {
    lines.push(index.contactLine);
    if (index.contactLineSource === "composed") {
      notes.push(
        "contact line was composed from the Location/Phone/Email/LinkedIn fields — " +
          'add a "Resume contact line" to USER.md to control it exactly',
      );
    }
  }

  // A summary only where USER.md authored one, and the one for this role's
  // family where it has one. See the header for why this step will not write its own.
  const summary = resumeSummaryFor(index, { family, technical: technicalSummaryFits(adTitle, company, body) });
  if (summary !== "") {
    lines.push("", "PROFESSIONAL SUMMARY", summary);
  } else {
    notes.push(
      'no PROFESSIONAL SUMMARY was written — add "- Resume summary:" to USER.md if ' +
        "one is wanted; this step will not compose prose about the candidate",
    );
  }

  // Each section's lines, placed in the reader's order at the end.
  const sections = new Map<string, string[]>();

  for (const section of SECTION_ORDER) {
    if (section === "leadership" && noLeadership) continue;
    const ranked = orderBlocks(
      usable.filter((b) => b.section === section),
      matches,
    );
    if (ranked.length === 0) continue;

    // Paid roles most recent first, which the door checks (a resume listing an
    // older job above a newer one reads as careless or as hiding something);
    // relevance only breaks a tie. Projects and leadership stay by relevance.
    const blocks = (
      section === "experience"
        ? [...ranked].sort((a, b) => {
            const [x, y] = [periodEnd(a.period) ?? -1, periodEnd(b.period) ?? -1];
            return x === y ? 0 : y > x ? 1 : -1;
          })
        : ranked
    ).slice(0, SECTION_LIMITS[section]);
    if (blocks.length < ranked.length) {
      // Reported, not silent: the operator has to be able to see that a project
      // they expected is missing because it ranked low for this ad, rather than
      // because the block is broken.
      notes.push(
        `${SECTION_HEADINGS[section]} holds ${ranked.length} available blocks; the ` +
          `${blocks.length} most relevant to this ad were rendered. Omitted: ` +
          `${ranked
            .slice(SECTION_LIMITS[section])
            .map((b) => b.id)
            .join(", ")}`,
      );
    }

    const out: string[] = [];
    sections.set(SECTION_HEADINGS[section], out);
    for (const { block, sourceIds } of mergeSameRole(blocks)) {
      out.push(entryHeading(block));
      // A verified sentence about the person in the third person ("with his
      // team"), or one carrying a course-group code, is skipped rather than
      // quoted: the door refuses both, and this step cannot reword either.
      const quotable = block.metrics.filter((m) => !THIRD_PERSON.test(m) && !COURSE_GROUP.test(m));
      const limit = section === "experience" && !fullEntry(block, family) ? 1 : MAX_BULLETS_PER_ENTRY;
      const bullets = selectBullets(quotable, wanted, limit);
      if (bullets.length < block.metrics.length) {
        notes.push(
          `${block.id} has ${block.metrics.length} verified achievements; the ` +
            `${bullets.length} most relevant to this ad were used. A resume that lists ` +
            `everything says nothing, and the renderer fits about 45 lines to a page.`,
        );
      }
      for (const metric of bullets) {
        // Sentence case for a bullet, which is the only text transformation
        // applied anywhere in this file and cannot change a fact.
        out.push(`- ${metric.charAt(0).toUpperCase()}${metric.slice(1)}`);
      }
      if (block.metrics.length === 0) {
        notes.push(`${block.id} has no Metrics field, so it renders as a heading with no bullets`);
      }
      rendered.push(...sourceIds);

      // Guardrail 8's second half: the placement is right, but a study block
      // still has to name its course and an unpaid one has to say so. That text
      // lives in the Role line and is the operator's to write, so this reports
      // rather than edits.
      if (section === "leadership" && !/unpaid|volunteer/i.test(block.role)) {
        notes.push(
          `${block.id} renders under LEADERSHIP but its Role line does not say "unpaid" — ` +
            `guardrail 8 wants unpaid work marked as such`,
        );
      }
    }
  }

  const skills = skillsLine(matches, index);
  if (skills !== "") sections.set("SKILLS", [skills]);

  // The EDUCATION lines chosen for this role, as the model route is given them.
  const education = educationForRole(
    index.ownResumeEducation,
    index.educationParts,
    { family, earlyCareer: role.earlyCareer },
    `${adTitle}\n${body}`,
  );
  const validEdu = education.filter((l) => !/\[[A-Z][A-Z0-9_]*\]/.test(l));
  if (validEdu.length > 0) sections.set("EDUCATION", validEdu);

  // The reader's order, as roleGuidance gives it to a model; LEADERSHIP after
  // PROJECTS where the order does not place it.
  const order = (resumeSectionOrder(role) ?? (role.earlyCareer ? EARLY_CAREER_ORDER : DEFAULT_ORDER)).filter(
    (h) => h !== "PROFESSIONAL SUMMARY",
  );
  if (!order.includes("LEADERSHIP") && !noLeadership) order.splice(order.indexOf("PROJECTS") + 1, 0, "LEADERSHIP");
  for (const heading of order) {
    const content = sections.get(heading);
    if (content !== undefined && content.length > 0) lines.push("", heading, ...content);
  }

  return { body: `${lines.join("\n").trim()}\n`, blockIds: rendered, notes };
}

/** The order with no family to follow: the builder's own, before 16 October 2026. */
const DEFAULT_ORDER = ["EXPERIENCE", "PROJECTS", "LEADERSHIP", "SKILLS", "EDUCATION"];
/** An early-career reader with no family: EDUCATION under the summary, as EARLY_CAREER_GUIDANCE says. */
const EARLY_CAREER_ORDER = ["EDUCATION", "EXPERIENCE", "PROJECTS", "LEADERSHIP", "SKILLS"];
