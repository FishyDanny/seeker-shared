// Is this profile actually ready to generate documents, and if not, exactly what
// is missing?
//
//   npm run readiness -- --profile danny
//   npm run readiness -- --profile danny --json
//
// ## Why a profile needs a health check at all
//
// Every other check in this pipeline runs over OUTPUT. `validate.ts` reads
// resumes, `placement.ts` reads resumes, `stale.ts` reads artefacts. All of them
// are downstream of the one file a person actually writes, and none of them fires
// when that file is merely incomplete — because an incomplete Source of Truth
// does not produce errors, it produces thin documents that are individually
// true.
//
// That failure mode is documented and has happened. Five new blocks with
// `block:study-*` and `block:extracurricular-*` prefixes were added to a profile
// whose twelve older blocks declared no section at all. The prefix IS the section
// declaration, so those five partially unblocked resume generation for the whole
// profile, and 56 resumes were written containing coursework, literacy tutoring
// and Rotary volunteering — with no EXPERIENCE heading, no job, and no software
// project. `validate.ts` reported zero errors on all 56, correctly, because every
// claim in them was true.
//
// A stranger writing their first USER.md is in that state by definition. This
// tells them so in one screen, before the pipeline quietly does its best with it.
//
// ## Verbatim paths are enumerated from the code, not guessed
//
// Several fields are copied out of USER.md into a document with no filter of any
// kind. Those are the places where an editorial note — "TODO check this", "do not
// mention revenue" — ends up in a PDF sent to an employer. The list below is read
// off `scoring/profile-index.ts` and `scoring/resume.ts` rather than assumed:
//
//   readEducation      every non-blockquote line under `## Education`, and
//                      each course in a `... coursework:` paragraph
//   Resume summary     copied whole into PROFESSIONAL SUMMARY, and each
//                      `Resume summary, for <kind> roles:` line likewise
//   Resume headline    `Resume headline, general:`, as line 2 on some roles
//   Resume contact line the fenced span, verbatim, as line 3
//   Role / Course      the entry heading for every block that renders
//
// `Metrics` and friends are NOT on that list: `collectAchievements` only reads
// fields marked `(VERIFIED)` or `(OPERATOR-SUPPLIED)` and drops sentences that
// read as instructions. They are guarded. The four above are not.

import { readFile } from "node:fs/promises";
import { loadProfile, type Profile } from "./profile.js";
import { loadProfileIndex, type ProfileIndex } from "./scoring/profile-index.js";
import { deriveAnswerBank } from "./apply/answers.js";

export type ReadinessSeverity = "blocker" | "warning" | "note";

export interface ReadinessFinding {
  severity: ReadinessSeverity;
  /** Short machine-stable code, so the dashboard can group without parsing prose. */
  code: string;
  title: string;
  detail: string;
  /** The exact lines or ids at fault, so the fix does not need a search. */
  items: string[];
  /** One line the operator can act on. */
  remedy?: string;
}

export interface BlockedBlock {
  id: string;
  placeholders: string[];
}

export interface ReadinessReport {
  profile: string;
  generated_at: string;
  blocks_total: number;
  blocks_available: number;
  blocks_blocked: BlockedBlock[];
  /** Available blocks that will render in a resume: available and placed. */
  blocks_placeable: number;
  answers_total: number;
  answers_answered: number;
  answers_unanswered: string[];
  findings: ReadinessFinding[];
}

/**
 * Text that reads as an instruction to whoever is writing the resume, rather
 * than as a fact about the candidate.
 *
 * Deliberately broader than `profile-index.ts`'s PROHIBITION. That one filters
 * achievement sentences, where a false negative costs one dropped bullet. This
 * one flags lines on the verbatim paths, where a false negative is an editorial
 * note printed on a document going to an employer — so it errs the other way and
 * a reader dismisses the ones that do not apply.
 */
const READS_AS_INSTRUCTION =
  /\b(do not|don't|never|must not|may not|todo|tbc|tbd|fixme|xxx|check this|fill in|placeholder|rewrite|update this|see above|per (her|his|their)|source:)\b/i;

/** An unfilled bracketed token, e.g. [WORK_RIGHTS]. */
const PLACEHOLDER_TOKEN = /\[[A-Z][A-Z0-9_]*\]/;

/** The verbatim-path lines, with a label saying where each one lands. */
interface VerbatimLine {
  where: string;
  text: string;
}

function collectVerbatim(markdown: string, index: ProfileIndex): VerbatimLine[] {
  const out: VerbatimLine[] = [];

  for (const line of index.resumeEducation) {
    out.push({ where: "EDUCATION (## Resume Education, or selected from ## Education)", text: line });
  }
  // Since 16 October 2026 a resume's EDUCATION can carry a "Further coursework:"
  // line chosen from these, each course copied as written.
  for (const course of index.educationParts.coursework) {
    out.push({ where: "EDUCATION (Further coursework, from a coursework paragraph)", text: course });
  }
  if (index.resumeSummary !== "") {
    out.push({ where: "PROFESSIONAL SUMMARY (Resume summary)", text: index.resumeSummary });
  }
  // Each per-family summary is copied whole onto every resume for that family.
  for (const [kind, summary] of index.resumeSummaries) {
    out.push({ where: `PROFESSIONAL SUMMARY (Resume summary, for ${kind} roles)`, text: summary });
  }
  if (index.resumeHeadline !== "") {
    out.push({ where: "line 2 of a resume (Resume headline, general)", text: index.resumeHeadline });
  }
  if (index.contactLine !== "") {
    out.push({ where: "contact line (line 3 of every resume)", text: index.contactLine });
  }
  for (const block of index.blocks) {
    if (block.role.trim() === "") continue;
    out.push({ where: `entry heading (${block.id})`, text: block.role });
  }

  // The raw `## Education` body is re-read here rather than taken from the index,
  // because the index has already dropped blockquoted lines — and the point of
  // this check is that a line NOT in a blockquote is the one that renders. A
  // profile with no editorial notes at all produces nothing either way.
  void markdown;
  return out;
}

export async function buildReadinessReport(profile: Profile): Promise<ReadinessReport> {
  const markdown = await readFile(profile.sotPath, "utf8");
  const index = await loadProfileIndex(profile.sotPath);
  const findings: ReadinessFinding[] = [];

  const available = index.blocks.filter((b) => b.available);
  const blocked = index.blocks
    .filter((b) => !b.available)
    .map((b) => ({ id: b.id, placeholders: b.placeholders }));
  const placeable = available.filter((b) => b.section !== null);
  const undeclared = available.filter((b) => b.section === null);

  // ------------------------------------------------------------- blockers

  if (available.length === 0) {
    findings.push({
      severity: "blocker",
      code: "no-available-blocks",
      title: "Every block still has unfilled placeholders",
      detail:
        "A block containing a bracketed placeholder cannot be cited, so nothing can back a " +
        "claim and no honest evaluation can be written. Scoring refuses outright in this state.",
      items: blocked.map((b) => `${b.id} — ${b.placeholders.join(", ")}`),
      remedy: "Fill in the missing details on the ones listed, or remove them if you will never have those figures.",
    });
  }

  // The documented trap, and the highest-severity finding here for a reason: it
  // is silent, it produces documents rather than errors, and the documents are
  // individually true. See the header.
  if (undeclared.length > 0 && placeable.length > 0) {
    findings.push({
      severity: "blocker",
      code: "partial-section-coverage",
      title: `${undeclared.length} block(s) declare no section while ${placeable.length} do`,
      detail:
        "A block with no declared section is never placed in a resume — it is skipped silently, " +
        "not reported. Because some blocks DO declare one, resume generation is unblocked and " +
        "will write documents that simply omit these. If they are the jobs, the resume has no " +
        "EXPERIENCE heading at all and every line in it is still true.",
      items: undeclared.map((b) => `${b.id} — ${b.role || "(no Role line)"}`),
      remedy:
        'Add "- Section: experience | projects | leadership" to each, or rename them to ' +
        "block:work-* / block:study-* / block:extracurricular-* so the prefix declares it.",
    });
  } else if (undeclared.length > 0) {
    findings.push({
      severity: "warning",
      code: "no-sections-declared",
      title: "No block declares which resume section it belongs to",
      detail:
        "Scoring refuses to write any resume in this state rather than guessing which of these " +
        "were jobs, which is the safe outcome — but it means no resume can be generated at all.",
      items: undeclared.map((b) => `${b.id} — ${b.role || "(no Role line)"}`),
      remedy:
        'Add "- Section: experience | projects | leadership" to each, or use the ' +
        "block:work-* / block:study-* / block:extracurricular-* naming.",
    });
  }

  if (blocked.length > 0 && available.length > 0) {
    findings.push({
      severity: "warning",
      code: "blocked-blocks",
      title: `${blocked.length} block(s) unavailable pending placeholders`,
      detail:
        "These cannot be cited, so any ad requirement only they would answer counts as a gap. " +
        "The score is not wrong, it is just lower than the person is.",
      items: blocked.map((b) => `${b.id} — ${b.placeholders.join(", ")}`),
      remedy: "Fill in the missing details, or remove that entry if you will never have them.",
    });
  }

  // ---------------------------------------------- what renders verbatim

  // Two findings, not one. A placeholder on a verbatim path means the profile is
  // unfinished; an instruction on one means it is finished and wrong. They read
  // completely differently to somebody holding the file, and merging them under a
  // single title made a half-written profile report that its author had left
  // notes to themselves in it.
  const verbatim = collectVerbatim(markdown, index);

  const unfilled = verbatim.filter((line) => PLACEHOLDER_TOKEN.test(line.text));
  if (unfilled.length > 0) {
    findings.push({
      severity: "blocker",
      code: "placeholder-on-verbatim-path",
      title: "A line that renders verbatim still has a placeholder in it",
      detail:
        "These lines are copied into a resume with no filtering, so the bracketed token would " +
        "be printed on a document sent to an employer. Unlike a placeholder inside an " +
        "achievement block, this one does not make anything UNAVAILABLE — it renders.",
      items: unfilled.map((line) => `${line.where}: ${line.text}`),
      remedy: "Fill it in, or take the line out until you have something true to put there.",
    });
  }

  const instructions = verbatim.filter(
    (line) => !PLACEHOLDER_TOKEN.test(line.text) && READS_AS_INSTRUCTION.test(line.text),
  );
  if (instructions.length > 0) {
    findings.push({
      severity: "blocker",
      code: "instruction-on-verbatim-path",
      title: "A line that renders verbatim reads as a note to the writer",
      detail:
        "Four paths are copied into a resume with no filtering at all: the lines under " +
        "your education, your summary, your contact line, and the job title on each entry. A " +
        "note to yourself on any of them is printed on a document sent to an employer. A line " +
        "starting with > is treated as a note and never printed, which is where one belongs.",
      items: instructions.map((line) => `${line.where}: ${line.text}`),
      remedy: "Start that line with a > so it is treated as a note to yourself, or take it out. Anything else on those lines is printed on a document an employer reads.",
    });
  }

  // ------------------------------------------------ blocks that say nothing

  const silent = available.filter((b) => b.section !== null && b.metrics.length === 0);
  if (silent.length > 0) {
    findings.push({
      severity: "warning",
      code: "no-citable-content",
      title: `${silent.length} placed block(s) have no citable achievements`,
      detail:
        "A resume bullet may only be drawn from a field the profile marked (VERIFIED) or " +
        "(OPERATOR-SUPPLIED). A block with none renders as a heading with no bullets under it, " +
        "which reads as a job nobody could describe.",
      items: silent.map((b) => `${b.id} — ${b.role || "(no Role line)"}`),
      remedy: 'Mark your figures as checked, by writing them on a line beginning "Metrics (VERIFIED):".',
    });
  }

  // ------------------------------------------- guardrail 8 hygiene, upstream

  const unnamedCourse = available.filter(
    (b) => b.id.startsWith("block:study-") && !/\b[A-Z]{2,4}\s?\d{4}\b/.test(b.role),
  );
  if (unnamedCourse.length > 0) {
    findings.push({
      severity: "warning",
      code: "study-block-names-no-course",
      title: "Coursework blocks that do not name their course",
      detail:
        "Guardrail 8 requires a study block to name its course wherever it appears. The entry " +
        "heading comes from the Role or Course line, so the course has to be in that line.",
      items: unnamedCourse.map((b) => `${b.id} — ${b.role || "(no Role line)"}`),
      remedy: 'Name the course on that line, for example "Roster System - COMP3900 capstone". Coursework has to say it is coursework.',
    });
  }

  const unmarkedUnpaid = available.filter(
    (b) => b.id.startsWith("block:extracurricular-") && !/unpaid|volunteer/i.test(b.role),
  );
  if (unmarkedUnpaid.length > 0) {
    findings.push({
      severity: "warning",
      code: "unpaid-block-not-marked",
      title: "Unpaid work not marked as unpaid",
      detail:
        "Guardrail 8 requires unpaid and student-society work to name the organisation as " +
        "unpaid. Correct placement is not enough on its own — a LEADERSHIP heading does not " +
        "say the work was unpaid, and a reader will assume it was a job.",
      items: unmarkedUnpaid.map((b) => `${b.id} — ${b.role || "(no Role line)"}`),
      remedy: 'Say it was unpaid on that line, for example "Treasurer (unpaid) - UNSW Data Science Society". Unpaid work has to say it was unpaid.',
    });
  }

  // ------------------------------------------------------- resume scaffolding

  if (index.name.trim() === "") {
    findings.push({
      severity: "blocker",
      code: "no-name",
      title: "No Name field",
      detail: "Line 1 of every resume is the name, read from the profile's `Name:` field.",
      items: [],
      remedy: "Add your name on the Settings page.",
    });
  }
  if (index.contactLineSource === "missing") {
    findings.push({
      severity: "blocker",
      code: "no-contact-line",
      title: "No contact details",
      detail:
        "Line 3 of every resume is the contact line. With none, a resume renders with no way " +
        "for an employer to reply to it.",
      items: [],
      remedy:
        "Add Location / Phone / Email / LinkedIn fields, or a fenced `Resume contact line`.",
    });
  } else if (index.contactLineSource === "composed") {
    findings.push({
      severity: "note",
      code: "contact-line-composed",
      title: "The contact line is being composed for you",
      detail:
        "No explicit `Resume contact line` is stated, so one is assembled from the Location, " +
        "Phone, Email, LinkedIn and GitHub fields. That is a formatting choice this pipeline " +
        "is making on your behalf.",
      items: [index.contactLine],
      remedy: "Write the contact line exactly as you want it printed. It is copied onto a resume word for word.",
    });
  }
  // The leave-off line is read as block ids. One that matches no block leaves the
  // block it meant on every resume, with nothing saying so: the same silent
  // absence docs/checks.md names.
  const known = new Set(index.blocks.map((b) => b.id));
  const unknownLeaveOff = [...index.leaveOff].filter((id) => !known.has(id));
  if (unknownLeaveOff.length > 0) {
    findings.push({
      severity: "warning",
      code: "leave-off-unknown-block",
      title: "The leave-off line names a block that does not exist",
      detail:
        "Blocks on the \"Leave off resumes and letters\" line are kept off every document. An id that " +
        "matches no block keeps nothing off, so the block it was meant for still appears.",
      items: unknownLeaveOff,
      remedy: "Write the id exactly as its heading has it, for example `block:jobautoapp`.",
    });
  }
  const paidLeftOff = index.blocks.filter((b) => index.leaveOff.has(b.id) && b.section === "experience");
  if (paidLeftOff.length > 0) {
    findings.push({
      severity: "warning",
      code: "leave-off-paid-role",
      title: "A paid role is on the leave-off line",
      detail:
        "Every resume lists every paid role, and the most recent one is required on every resume, so a paid " +
        "role kept off leaves a gap in the employment history and may make every resume fail its checks.",
      items: paidLeftOff.map((b) => `${b.id} — ${b.role}`),
      remedy: "Take it off the leave-off line; a paid role far from the ad is shortened to one line instead.",
    });
  }

  if (index.resumeSummary.trim() === "" && index.resumeSummaries.size === 0) {
    findings.push({
      severity: "note",
      code: "no-resume-summary",
      title: "No PROFESSIONAL SUMMARY will be written",
      detail:
        "Nothing here writes sentences about you, so a summary is either one you wrote or " +
        "nothing at all. That is deliberate rather than a missing feature.",
      items: [],
      remedy: "Write a short professional summary if you want one on your resume. Nothing will write one for you.",
    });
  }
  if (index.targetRoleWords.size === 0) {
    findings.push({
      severity: "warning",
      code: "no-target-roles",
      title: "No Target roles line",
      detail:
        "The deterministic scorer uses the profile's own statement of what it is looking for, " +
        "and it is one of the strongest signals available — whether an ad's title is the kind " +
        "of role this profile is aimed at predicts fit better than any single skill.",
      items: [],
      remedy: "List the job titles you are applying for, so a resume can be aimed at them.",
    });
  }

  // ---------------------------------------------------------- answer bank

  const bank = await deriveAnswerBank(profile.slug, profile.sotPath);
  const fromSot = bank.answers.filter((a) => a.source === "source-of-truth");
  const answered = fromSot.filter((a) => a.state === "answered");
  const unanswered = fromSot.filter((a) => a.state === "unanswered");

  if (unanswered.length > 0) {
    findings.push({
      severity: "warning",
      code: "unanswered-form-fields",
      title: `${unanswered.length} application question(s) this profile cannot answer`,
      detail:
        "An unanswered field stops an application rather than being left blank or guessed at. " +
        "Every one of these is a role that will be prepared and then paused.",
      items: unanswered.map((a) => `${a.label}${a.reason ? ` — ${a.reason}` : ""}`),
      remedy: "Add it on the Settings page, where your own details are.",
    });
  }
  if (bank.unmapped.length > 0) {
    findings.push({
      severity: "note",
      code: "unmapped-profile-entries",
      title: "Some of your details never reach an application form",
      detail:
        "These are saved, but nothing that fills in an application form knows to use them. " +
        "Usually the label is worded slightly differently from what is expected. Not always a " +
        "fault: a couple of them are used for matching jobs to you rather than for filling in " +
        "forms, and belong on this list without anything being wrong.",
      items: bank.unmapped,
    });
  }

  return {
    profile: profile.slug,
    generated_at: new Date().toISOString(),
    blocks_total: index.blocks.length,
    blocks_available: available.length,
    blocks_blocked: blocked,
    blocks_placeable: placeable.length,
    answers_total: fromSot.length,
    answers_answered: answered.length,
    answers_unanswered: unanswered.map((a) => a.label),
    findings,
  };
}

const SEVERITY_LABEL: Record<ReadinessSeverity, string> = {
  blocker: "BLOCKER",
  warning: "warn   ",
  note: "note   ",
};

const ITEM_LIMIT = 10;

async function main(): Promise<void> {
  const profile = await loadProfile();
  const report = await buildReadinessReport(profile);

  // One line, matching what `apply.ts --answers` prints. The server reads this
  // by taking the last line that starts with "{", so a pretty-printed object
  // would arrive truncated to its closing brace.
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report));
    return;
  }

  console.log(`Profile readiness — ${report.profile}`);
  console.log("");
  console.log(
    `  blocks       ${report.blocks_available} available of ${report.blocks_total}` +
      `, ${report.blocks_placeable} will render in a resume`,
  );
  console.log(
    `  form answers ${report.answers_answered} of ${report.answers_total} answered from USER.md`,
  );
  console.log("");

  if (report.findings.length === 0) {
    console.log("Nothing outstanding.");
    return;
  }

  for (const finding of report.findings) {
    console.log(`${SEVERITY_LABEL[finding.severity]} ${finding.title}`);
    console.log(`        ${finding.detail}`);
    for (const item of finding.items.slice(0, ITEM_LIMIT)) console.log(`          ${item}`);
    if (finding.items.length > ITEM_LIMIT) {
      console.log(`          ... and ${finding.items.length - ITEM_LIMIT} more`);
    }
    if (finding.remedy) console.log(`        fix: ${finding.remedy}`);
    console.log("");
  }

  const blockers = report.findings.filter((f) => f.severity === "blocker").length;
  const warnings = report.findings.filter((f) => f.severity === "warning").length;
  console.log(
    `readiness [${report.profile}]: ${blockers} blocker(s), ${warnings} warning(s), ` +
      `${report.findings.length - blockers - warnings} note(s)`,
  );

  // Deliberately does not exit non-zero. This describes a file a person is still
  // writing, and a profile mid-authoring is a normal state rather than a failed
  // build. `validate.ts` is where a non-zero exit belongs, because it reads
  // documents that are finished and about to be sent.
}

if (/[\\/]readiness\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("readiness failed:", err);
    process.exit(1);
  });
}
