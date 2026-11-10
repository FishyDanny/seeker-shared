// Read SEEK's Quick Apply wizard as structured fields.
//
// ## This module cannot submit anything
//
// That is a structural property, not a promise. The only navigation it performs
// is a click on a control whose accessible name is an exact, case-insensitive
// match for one of `ADVANCE_LABELS` below — "continue" or "next". Any other
// label, including every wording SEEK uses on the final step, is not in the list
// and is never clicked. There is no code path here that presses a button by
// coordinate, by index, or by "the only button on the page", because each of
// those would eventually press the wrong one.
//
// `docs/browser-automation.md` records why that matters more than it sounds:
// "One SEEK application went out carrying the previous employer's resume because
// the tool reported success, the page had not updated, and the stale selection
// persisted." A reader that can advance a wizard is one bad selector away from
// being a submitter.
//
// ## Why a browser at all
//
// Of the sources this pipeline reads, only Greenhouse publishes its application
// form and only Workforce Australia publishes its screening questions. SEEK
// publishes neither: Quick Apply exists only inside an authenticated session.
// So this is the one place in the intake design where a rendered page has to be
// read, and it is bounded to the apply flow rather than used for ad bodies.

import type { BrowserContext, Page } from "playwright";
import type { PlannedField } from "./types.js";

/**
 * The only button labels this module will ever click.
 *
 * Matched exactly against the trimmed, lowercased accessible name. "Submit",
 * "Submit application", "Send application" and anything else are absent by
 * design; adding one to this list is the single change that would turn a reader
 * into a submitter, so it should be treated as that rather than as a tweak.
 */
const ADVANCE_LABELS = new Set(["continue", "next"]);

/**
 * Controls on the documents screen that are not questions.
 *
 * SEEK's first screen offers a `<select>` of previously uploaded resumes, a file
 * input beside it, a three-way cover-letter method chooser, and a "make this my
 * default" checkbox. Read naively they look like four employer questions with no
 * answer in the bank, which is how the first measurement came out: 1 filled of 8,
 * where four of the eight were never questions.
 *
 * Matched on the stable part of the id. SEEK mixes stable ids (`document-select`,
 * `coverLetter-method`, `resume-fileFile`) with React-generated ones that change
 * between renders (`id-_r_s_`, `coverLetter-text-_r_46_`), so anything keyed on
 * the volatile ones would work once and then quietly stop.
 */
const DOCUMENT_CONTROL = /^(document-select|resume-file|coverLetter-)/i;

/** The default-resume checkbox, which has no stable id — matched on its label. */
const DOCUMENT_PREFERENCE = /make this my default resum/i;

/**
 * Strip the invisible characters SEEK renders inside its button labels.
 *
 * Its Continue button is literally `Continue⁠` — a word joiner, invisible on
 * screen and in a terminal, which made an exact match against "continue" fail and
 * reported the flow as having no advance control at all. Zero-width spaces,
 * joiners and the BOM all turn up in this class of markup, so all of them go.
 */
function normaliseLabel(raw: string): string {
  return raw
    .replace(/[​-‍⁠﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * How many wizard screens to read.
 *
 * SEEK's stepper names four: Choose documents, Answer employer questions, Update
 * SEEK Profile, Review and submit. Three means at most two advances, so this
 * cannot reach the review screen where the submit control lives. That bound is
 * the safety property, and it is arithmetic rather than a text match.
 *
 * The first version tried to detect the review step from the page's text. It
 * could not work: the stepper renders all four step names on every screen, so
 * "Review and submit" is present from the first one. A guard that matches
 * everywhere either stops the walk immediately or never, and it is not obvious
 * from reading it which — the worst property a safety check can have.
 */
const MAX_STEPS = 3;

export interface SeekFormStep {
  index: number;
  url: string;
  heading: string;
  fields: PlannedField[];
  /**
   * Every clickable control on the step, with its label.
   *
   * Recorded so that "no control labelled Continue or Next" is a diagnosable
   * outcome rather than a dead end. The first probe reported exactly that, and
   * without this there was no way to tell whether SEEK had renamed the button,
   * rendered it as a link, or not rendered it at all.
   */
  controls: Array<{ tag: string; label: string; automation: string | null }>;
}

export interface SeekFormRead {
  jobId: string;
  steps: SeekFormStep[];
  /** Every field across every step, in order. What a plan is built from. */
  fields: PlannedField[];
  /** True when the walk stopped because it reached the review step. */
  reachedReview: boolean;
  /** Why the walk ended, for a log line that says something useful. */
  stoppedBecause: string;
  /**
   * Controls dropped because they carried no readable question. See readStepFields.
   * Reported so a silent drop is not silent.
   */
  unlabelled: number;
  /** Resume options SEEK offered, by visible label. See the ten-document cap. */
  resumeOptions: string[];
  coverLetterOptions: string[];
}

/**
 * Extract every answerable control on the current step.
 *
 * Runs in the page rather than through a chain of Playwright locators because a
 * single pass over the DOM sees the relationship between a control, its label
 * and its options, and three separate queries do not.
 */
async function readStepFields(
  page: Page,
): Promise<{ heading: string; fields: PlannedField[]; unlabelled: number }> {
  // Passed as a source string rather than a function literal, deliberately.
  //
  // The pipeline runs under tsx, whose esbuild transform wraps every function in
  // a `__name(...)` helper to preserve names for stack traces. Playwright
  // serialises the function and evaluates it inside the page, where that helper
  // does not exist, so a perfectly correct function fails with
  // "ReferenceError: __name is not defined" the first time it runs in a browser.
  // A string is never transformed, so it arrives as written.
  const read = (await page.evaluate(READ_STEP_FIELDS_JS)) as {
    heading: string;
    fields: PlannedField[];
  };
  // Reclassify the documents screen's controls. Done here rather than inside the
  // page script so the rule sits beside its explanation, and so the raw DOM read
  // stays a faithful record of what was on screen.
  const mapped = read.fields.map((field): PlannedField => {
    const id = field.field_id ?? "";
    if (DOCUMENT_CONTROL.test(id) || DOCUMENT_PREFERENCE.test(field.question)) {
      return { ...field, input_type: "attachment" };
    }
    return field;
  });

  // Drop controls that carry no question at all.
  //
  // SEEK renders some optional checkboxes with a React id, no name, and no label
  // this reader can resolve — so the "question" comes out as `id-_r_6o_`. That is
  // not something an operator can answer or even review, and it blocked two plans
  // apiece with a row of gibberish.
  //
  // Only ever dropped when it is **not required** and offers **no options**. A
  // required control with no label is a different problem: it is a question
  // nobody can read, and it should stop the application rather than vanish from
  // it. The count travels with the result so the drop is visible.
  const unlabelled = mapped.filter(
    (f) =>
      f.question === (f.field_id ?? "") &&
      !f.required &&
      (f.options ?? []).length === 0 &&
      f.input_type !== "attachment",
  );
  const fields = mapped.filter((f) => !unlabelled.includes(f));
  return { heading: read.heading, fields, unlabelled: unlabelled.length };
}

// A checkbox group carries no legend on SEEK, so its question was recorded as
// its first option. Every multiselect in the Pi's SEEK probes read that way
// ("Yes, domestic travel" for questionnaire.AU_Q_143, beside radio groups whose
// legends read fine), and between 14 and 16 October 2026 the autopilot refused
// forms over "Word" (5 roles), "Version control", "MYOB", "Yes" and "Yes,
// domestic travel" -- option labels no rule can answer, because the question
// they belong to was never read.
//
// `groupQuestion` looks for the question beside the group instead: an
// aria-labelledby on a container, or the text that comes before the options
// inside the block that holds them. It climbs only while the block contains no
// control but the group's own, so it cannot borrow the previous question's
// wording, and it returns nothing rather than an option's own label. Nothing
// found leaves the old reading in place, which still refuses.
export const READ_STEP_FIELDS_JS = `(() => {
  const textOf = (node) => (node && node.textContent ? node.textContent.replace(/\\s+/g, " ").trim() : "");

  const groupQuestion = (members, options) => {
    if (members.length === 0) return "";
    const own = new Set(members);
    const onlyOwn = (node) =>
      Array.from(node.querySelectorAll("input, select, textarea")).every((c) => own.has(c) || c.type === "hidden");
    const optionTexts = options.map((o) => o.replace(/\\s+/g, " ").trim());
    const isOption = (t) => optionTexts.indexOf(t) !== -1;
    let node = members[0];
    for (let depth = 0; depth < 8 && node.parentElement; depth += 1) {
      const parent = node.parentElement;
      if (!onlyOwn(parent)) break;
      const ids = parent.getAttribute("aria-labelledby");
      if (ids) {
        const named = ids.split(/\\s+/).map((id) => textOf(document.getElementById(id))).filter((t) => t !== "").join(" ");
        if (named !== "" && !isOption(named)) return named;
      }
      const before = [];
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.querySelector("input, select, textarea")) break;
        const t = textOf(sib);
        if (t !== "" && !isOption(t)) before.unshift(t);
      }
      if (before.length > 0) return before.join(" ");
      node = parent;
    }
    return "";
  };

  const labelFor = (el) => {
    const id = el.getAttribute("id");
    if (id) {
      const byFor = document.querySelector('label[for="' + CSS.escape(id) + '"]');
      if (byFor && byFor.textContent) return byFor.textContent.trim();
    }
    const wrapping = el.closest("label");
    if (wrapping && wrapping.textContent) return wrapping.textContent.trim();
    const labelled = el.getAttribute("aria-label");
    if (labelled) return labelled.trim();
    const describedBy = el.getAttribute("aria-labelledby");
    if (describedBy) {
      const target = document.getElementById(describedBy);
      if (target && target.textContent) return target.textContent.trim();
    }
    const fs = el.closest("fieldset");
    const legend = fs ? fs.querySelector("legend") : null;
    if (legend && legend.textContent) return legend.textContent.trim();
    return "";
  };

  const out = [];
  const seenGroups = new Set();

  for (const el of Array.from(document.querySelectorAll("input, textarea, select"))) {
    const type = (el.getAttribute("type") || el.tagName).toLowerCase();
    if (type === "hidden" || type === "submit" || type === "button") continue;

    const name = el.getAttribute("name") || el.getAttribute("id") || "";
    const question = labelFor(el);
    const required = el.required === true || el.getAttribute("aria-required") === "true";

    if (type === "radio" || type === "checkbox") {
      const groupKey = name || question;
      if (!groupKey || seenGroups.has(groupKey)) continue;
      seenGroups.add(groupKey);
      const members = name
        ? Array.from(document.querySelectorAll('input[name="' + CSS.escape(name) + '"]'))
        : [el];
      const options = members.map(labelFor).filter((t) => t !== "");
      const fs2 = el.closest("fieldset");
      const legendText = fs2 && fs2.querySelector("legend") ? fs2.querySelector("legend").textContent.trim() : "";
      out.push({
        question: legendText || groupQuestion(members, options) || question || groupKey,
        field_id: name || undefined,
        input_type: type === "radio" ? "select" : "multiselect",
        required: required,
        options: options,
        answer_key: null,
      });
      continue;
    }

    if (el.tagName.toLowerCase() === "select") {
      out.push({
        question: question || name,
        field_id: name || undefined,
        input_type: "select",
        required: required,
        options: Array.from(el.options).map((o) => (o.textContent || "").trim()).filter(Boolean),
        answer_key: null,
      });
      continue;
    }

    if (type === "file") {
      out.push({
        question: question || name || "file upload",
        field_id: name || undefined,
        input_type: "attachment",
        required: required,
        answer_key: null,
      });
      continue;
    }

    out.push({
      question: question || name,
      field_id: name || undefined,
      input_type: el.tagName.toLowerCase() === "textarea" ? "textarea" : "text",
      required: required,
      answer_key: null,
    });
  }

  const h = document.querySelector("h1, h2, [data-automation*='heading']");
  return { heading: h && h.textContent ? h.textContent.trim() : "", fields: out };
})()`;

/** Visible labels of the documents SEEK is offering for this application. */
async function readDocumentOptions(page: Page): Promise<{ resumes: string[]; letters: string[] }> {
  // String source for the same tsx/esbuild reason as above.
  return (await page.evaluate(READ_DOCUMENT_OPTIONS_JS)) as { resumes: string[]; letters: string[] };
}

const READ_CONTROLS_JS = `(() => {
  const nodes = Array.from(document.querySelectorAll("button, a, [role=button], input[type=submit]"));
  return nodes.slice(0, 60).map((e) => ({
    tag: e.tagName.toLowerCase(),
    label: (String(e.innerText || e.textContent || e.value || e.getAttribute("aria-label") || "").trim()).slice(0, 60),
    automation: e.getAttribute("data-automation"),
  })).filter((c) => c.label !== "");
})()`;

/**
 * The saved documents SEEK offers, read from the radio groups themselves.
 *
 * This used to query `[data-automation*="resume"]`, which returns nothing on the
 * current markup and had been returning nothing for as long as it mattered: the
 * page still carries 95 elements with a `data-automation` attribute, so the
 * attribute was not removed wholesale, it simply is not on these controls any
 * more. An empty resume list is not a visible failure — the driver reads it as an
 * account with no saved documents — so nothing reported it.
 *
 * The groups are `input[name="document-select"]` and
 * `input[name="coverLetter-method"]`, each labelled by a `label[for]` carrying
 * the filename. The old selectors are kept as a fallback so a partial rollback on
 * SEEK's side does not break this again in the other direction.
 */
const READ_DOCUMENT_OPTIONS_JS = `(() => {
  const labelOf = (input) => {
    if (input.id) {
      const l = document.querySelector('label[for="' + CSS.escape(input.id) + '"]');
      if (l) return (l.textContent || "").trim();
    }
    const wrap = input.closest("label");
    if (wrap) return (wrap.textContent || "").trim();
    return "";
  };
  const byName = (name) =>
    Array.from(document.querySelectorAll('input[name="' + name + '"], input[name^="' + name + '-"]'))
      .map(labelOf)
      .filter((t) => t !== "");
  const legacy = (selector) =>
    Array.from(document.querySelectorAll(selector))
      .map((e) => (e.textContent || "").trim())
      .filter((t) => t !== "");

  const resumes = byName("document-select");
  const letters = byName("coverLetter-method");
  return {
    resumes: resumes.length > 0
      ? resumes
      : legacy('[data-automation*="resume"] label, [data-automation*="resume"] option'),
    letters: letters.length > 0
      ? letters
      : legacy('[data-automation*="coverLetter"] label, [data-automation*="cover"] option'),
  };
})()`;

/** The advance control, if one is present and its label is on the allowlist. */
async function findAdvanceControl(page: Page): Promise<import("playwright").Locator | null> {
  const candidates = page.locator("button, [role=button], input[type=submit]");
  const count = await candidates.count();
  for (let i = 0; i < count; i += 1) {
    const control = candidates.nth(i);
    let label = "";
    try {
      label = normaliseLabel(
        (await control.textContent()) || (await control.getAttribute("aria-label")) || "",
      );
    } catch {
      continue;
    }
    if (ADVANCE_LABELS.has(label)) {
      if (await control.isVisible().catch(() => false)) return control;
    }
  }
  return null;
}

/**
 * Name the screen the walk could not advance past.
 *
 * "No control labelled Continue or Next" is true of every screen this walk
 * fails on and says nothing about which one it was. That single sentence has
 * been the reported cause of most refused reads in this repository, and it
 * covers at least four different situations with different next moves: a
 * document-selection step whose button this driver cannot name, an ad that
 * hands off to the employer's own system, a wizard that had not finished
 * rendering, and SEEK genuinely changing its markup. Only the last is a bug in
 * the selector, and it is the one people assume.
 *
 * This does not click anything new. Deliberately: a control recognised by a
 * rule nobody has watched run is a control pressed on somebody's real
 * application, and `docs/browser-automation.md` settles that trade. It says
 * what was on the screen so the next live run answers the question instead of
 * re-posing it.
 */
export function describeStuckScreen(
  step: SeekFormStep | undefined,
  resumeOptions: string[],
  sawContinueTestId: boolean,
): string {
  const buttons = (step?.controls ?? [])
    .map((c) => c.label)
    .filter((label) => label.length > 0);
  const shown = buttons.length > 0 ? buttons.slice(0, 8).join(", ") : "none";

  // SEEK's own name for the advance control. Present but unmatched means the
  // button is there under a label this driver does not accept, which is a
  // one-line fix somebody can make with confidence. Absent means the screen has
  // no advance control at all and the fix is not in the label list.
  const testIdNote = sawContinueTestId
    ? "SEEK's own continue-button test id WAS on the screen, so the control exists " +
      "under a label this driver does not accept"
    : "SEEK's continue-button test id was not on the screen either";

  if (resumeOptions.length > 0) {
    return (
      "the document-selection screen: it offered " +
      `${resumeOptions.length} saved document(s) and no control labelled Continue or Next. ` +
      `${testIdNote}. Buttons seen: ${shown}`
    );
  }

  if (buttons.some((label) => /employer|company site|apply on|external/i.test(label))) {
    return (
      "an external-apply hand-off rather than a form — the page offers to send the " +
      `application to the employer's own system. Buttons seen: ${shown}`
    );
  }

  if (buttons.length === 0 && (step?.fields.length ?? 0) === 0) {
    return (
      "a screen with no controls and no fields at all, which is what a wizard that " +
      `had not finished rendering looks like. ${testIdNote}`
    );
  }

  return `no control labelled Continue or Next. ${testIdNote}. Buttons seen: ${shown}`;
}

/**
 * Walk the Quick Apply wizard and record what it asks.
 *
 * Stops at the review step, at the step cap, or as soon as no control whose
 * label is exactly "continue" or "next" is visible — whichever comes first.
 */
export async function readSeekForm(
  context: BrowserContext,
  jobId: string,
): Promise<SeekFormRead> {
  const page = await context.newPage();
  const steps: SeekFormStep[] = [];
  let reachedReview = false;
  let stoppedBecause = "no advance control";
  let resumeOptions: string[] = [];
  let coverLetterOptions: string[] = [];
  let unlabelledTotal = 0;
  let sawContinueTestId = false;

  try {
    await page.goto(`https://www.seek.com.au/job/${encodeURIComponent(jobId)}/apply`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });

    // A signed-out session lands on a login page instead of the wizard. Reported
    // as its own outcome rather than as a form with no fields, which is what it
    // would otherwise look like.
    if (/login|oauth|signin/i.test(page.url())) {
      return {
        jobId,
        steps: [],
        fields: [],
        reachedReview: false,
        stoppedBecause: "not signed in — run `npm run apply -- --seek-login`",
        unlabelled: 0,
        resumeOptions: [],
        coverLetterOptions: [],
      };
    }

    for (let index = 0; index < MAX_STEPS; index += 1) {
      // Wait for the wizard to actually render, rather than for a fixed interval.
      //
      // This was `waitForTimeout(1500)` alone, which is enough on a workstation
      // and is not enough on the Pi: SEEK's apply flow is client-rendered, and on
      // 17 August 2026 every candidate in an autopilot run there reported "no
      // control labelled Continue or Next" while a probe against the same ads,
      // waiting nine seconds, found a full wizard with a Continue button on it.
      // A fixed wait turns a slow host into a board that appears to have changed
      // its markup, which is the most expensive way to be wrong about this.
      //
      // `continue-button` is SEEK's own test id and is present on every screen
      // this walk reads. Failing to find it is not fatal — the fixed settle below
      // still runs and the existing "no advance control" path still reports it.
      await page
        .waitForSelector('[data-testid="continue-button"]', {
          state: "visible",
          timeout: 30_000,
        })
        .catch(() => undefined);
      await page.waitForTimeout(1500);
      // Recorded rather than acted on. See describeStuckScreen.
      sawContinueTestId = await page
        .locator('[data-testid="continue-button"]')
        .first()
        .isVisible()
        .catch(() => false);
      const { heading, fields, unlabelled } = await readStepFields(page);
      unlabelledTotal += unlabelled;
      const controls = (await page.evaluate(READ_CONTROLS_JS)) as Array<{
        tag: string;
        label: string;
        automation: string | null;
      }>;
      steps.push({ index, url: page.url(), heading, fields, controls });

      if (index === 0) {
        const docs = await readDocumentOptions(page);
        resumeOptions = docs.resumes;
        coverLetterOptions = docs.letters;
      }

      const advance = await findAdvanceControl(page);
      if (!advance) {
        stoppedBecause = describeStuckScreen(
          steps[steps.length - 1],
          resumeOptions,
          sawContinueTestId,
        );
        break;
      }
      await advance.click();
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
      if (index === MAX_STEPS - 1) {
        stoppedBecause = `stopped at the ${MAX_STEPS}-screen cap, short of the review step`;
      }
    }
  } finally {
    await page.close();
  }

  return {
    jobId,
    steps,
    fields: steps.flatMap((s) => s.fields),
    reachedReview,
    stoppedBecause,
    unlabelled: unlabelledTotal,
    resumeOptions,
    coverLetterOptions,
  };
}
