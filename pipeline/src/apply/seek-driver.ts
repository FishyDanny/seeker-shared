// Fill and submit a SEEK Quick Apply form from an authorised plan.
//
// This is the only module in Seeker that can send something to an employer, and
// everything about its shape follows from that.
//
// ## It sets every field, and then reads every field back
//
// `docs/browser-automation.md` records the failure this exists to prevent: "One
// SEEK application went out carrying the previous employer's resume because the
// tool reported success, the page had not updated, and the stale selection
// persisted." SEEK also carries screening answers over from a previous
// application, so a field left untouched is not empty — it is filled with
// somebody else's answer.
//
// So the driver never skips a field because it looks right, and never trusts
// that setting one worked. It writes every planned field explicitly, then
// re-reads the DOM and compares. **Any mismatch aborts before submit.** An
// application that did not go out costs a re-run; one that went out with a wrong
// answer is a false statement to an employer that nobody saw.
//
// ## It fails closed, everywhere
//
// No submit control whose label it recognises: stop. A field it cannot verify:
// stop. A planned field it cannot locate on the page: stop. An unplanned
// question on screen: stop. A Continue that brings the same screen back: stop. A
// submit the site refuses: stop, and record nothing. Every one of those reports
// what it found rather than pressing the most likely button, because the cost of
// guessing wrong here is not a failed run.
//
// The plan hash is checked by the two callers before they get here -- `apply.ts`
// against the stored authorisation, and the server when the autopilot asks for
// one. This file used to claim it did that itself and never has; the check being
// upstream is fine, and the claim was not, because a reader looking for it here
// would have found nothing and assumed the worst about the wrong thing.
//
// ## SEEK's terms
//
// SEEK's terms prohibit automated applications. That is recorded in CLAUDE.md and
// in `docs/auto-apply.md`, the operator was told, and they directed this to be
// built anyway — which is theirs to decide about their own account. It is written
// down here so nobody later assumes it was overlooked.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";
import type { ApplyPlan, FieldResolution, PlannedField } from "./types.js";
import { jitter, type DelayPolicy } from "./policy.js";
import { MULTI_SEPARATOR } from "./match.js";

/**
 * Pacing used when no policy supplies one.
 *
 * The values a supervised run had hard-coded, kept so that behaviour does not
 * change for anyone driving a single role by hand. An unattended run passes a
 * policy and gets randomised intervals instead — see `DriveOptions.delay`.
 */
const FIXED_DELAY: DelayPolicy = {
  betweenApplicationsSeconds: { min: 0, max: 0 },
  betweenFieldsMs: { min: 0, max: 0 },
  afterScreenLoadMs: { min: 800, max: 800 },
};

/**
 * Button labels that advance the wizard without sending anything.
 *
 * Matched exactly against the normalised accessible name, as in seek-form.ts.
 */
const ADVANCE_LABELS = new Set(["continue", "next"]);

/**
 * Button labels that submit the application.
 *
 * Deliberately a short, exact list. If SEEK renames its button, this driver
 * stops and reports every label it saw rather than pressing whatever looks
 * plausible — the failure mode of a fuzzy match here is sending an application
 * from a screen nobody has read.
 */
/**
 * What SEEK says once an application has gone.
 *
 * Several wordings because SEEK has used several, and because the confirmation
 * appears both as a page of its own and as a banner over the job. Matching any
 * one of them is evidence the click did something; matching none is not
 * evidence that it did not, which is why the caller has an `unknown` verdict.
 */
const SENT_PHRASES =
  /[^.]*\b(?:application (?:has been )?(?:sent|submitted|received)|you(?:'|’)?ve applied|thanks for applying|we(?:'|’)?ve sent your application)\b[^.]*/i;

const SUBMIT_LABELS = new Set([
  "submit application",
  "submit",
  "send application",
  "confirm and submit",
]);

/** Wizard screens to traverse. One more than the reader, because this one reaches review. */
const MAX_STEPS = 6;

/**
 * Answerable controls on screen that are not part of the document step.
 *
 * Used only to check a plan that claims the ad asks nothing. Everything the
 * driver sets for itself is excluded by name — the document radios, the cover
 * letter method radios and its text box, the default-resume checkbox, and file
 * inputs — so anything this returns is a screening question nobody planned an
 * answer for.
 *
 * A string body rather than a callback, for the tsx/esbuild `__name` reason
 * documented on the other page scripts in this file.
 */
const UNPLANNED_QUESTION_JS = `(() => {
  var out = [];
  var nodes = Array.prototype.slice.call(
    document.querySelectorAll("input, select, textarea")
  );
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    var type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "hidden" || type === "file" || type === "submit" || type === "button") continue;
    var name = el.getAttribute("name") || "";
    // SEEK began suffixing these group names with a React id on 29 September
    // 2026 ("document-select-_r_7_"), so they are matched as prefixes.
    if (/^(document-select|coverLetter-method)(-|$)/.test(name)) continue;
    var id = el.id || "";
    if (/^coverLetter-text/i.test(id) || /^resume-file/i.test(id) || /^coverLetter-file/i.test(id)) continue;
    var testid = el.getAttribute("data-testid") || "";
    if (testid === "coverLetterTextInput") continue;
    var style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    // The default-resume checkbox sits in the document step and the driver owns it.
    var label = "";
    if (id) {
      var l = document.querySelector('label[for="' + CSS.escape(id) + '"]');
      if (l) label = (l.textContent || "").replace(/\\s+/g, " ").trim();
    }
    if (/make this my default resum/i.test(label)) continue;
    if (!label) {
      var wrap = el.closest("label");
      if (wrap) label = (wrap.textContent || "").replace(/\\s+/g, " ").trim();
    }
    if (!label && el.getAttribute("aria-label")) label = el.getAttribute("aria-label");

    // An unlabelled control that is not required is not a question.
    //
    // Same rule readStepFields applies when it drops these from a plan, and for
    // the same reason recorded there: a control with no resolvable label is not
    // something an operator could answer or even review. SEEK's review screen
    // carries one — no label, no surrounding text, not required, unchecked — and
    // treating it as an unanswered question refused every application at the
    // final screen.
    //
    // Unlabelled AND required is still reported. That is a question nobody can
    // read, which is a reason to stop rather than a reason to ignore it.
    if (!label && !el.required) continue;

    out.push((el.tagName.toLowerCase()) + ":" + (type || "-") + " " + (label || name || id || "(unlabelled, required)").slice(0, 50));
  }
  return out;
})()`;

/** Strip the invisible characters SEEK renders inside its labels. See seek-form.ts. */
function normaliseLabel(raw: string): string {
  return raw
    .replace(/[​-‍⁠﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface FilledField {
  field_id: string;
  question: string;
  intended: string;
  /** What the DOM held after setting it. */
  observed: string;
  verified: boolean;
}

export interface DriveResult {
  job_id: string;
  /**
   * The raw ad id whose URL the application went through, when it was not
   * `job_id`'s own.
   *
   * A role scraped from Jora first has the Jora listing as its evaluated id,
   * and the autopilot applies through the SEEK copy dedupe grouped with it.
   * The evaluation, resume and letter are `job_id`'s; the form was the copy's.
   * Absent when the evaluated ad was itself the SEEK page.
   */
  url_supplied_by?: string;
  /** True only when the application was actually sent. */
  submitted: boolean;
  /** Where the run ended, in words. Always populated. */
  stopped_at: string;
  filled: FilledField[];
  /** Anything that went wrong, in the order it happened. */
  errors: string[];
  /** Screenshot of the last screen reached, relative to the sync root. */
  screenshot?: string;
  /** Which document was attached, and how it was chosen. */
  document?: string;
  /**
   * Whether SEEK confirmed the submission, as opposed to the click not erroring.
   *
   * Three states, and the third is the point: `submitted: false` is nothing
   * sent; `submitted: true, submission_confirmed: true` is a confirmation SEEK
   * showed us; `submitted: true, submission_confirmed: false` is a click that
   * was not refused and was not acknowledged either.
   *
   * The unknown case still counts as sent everywhere it matters — it is written
   * to the ledger, and the role is not retried. That is the conservative
   * direction and it is chosen deliberately: applying twice is visible to the
   * employer and cannot be undone, while an application that went out
   * unrecorded is a role this system stops offering. Between a silent duplicate
   * and a silent gap, the gap is the one somebody can see on their own board.
   *
   * It is reported separately so that "sent" and "probably sent" never read the
   * same in the morning.
   */
  submission_confirmed?: boolean;
  /** What the page said after the submit click, in words. */
  confirmation?: string;
  /**
   * Set when the run failed for a reason that is true of the whole account
   * rather than of this role.
   *
   * There is one: SEEK's ten-document cap is reached and nothing on the list can
   * be safely deleted. That is not a property of this advertisement, so trying
   * the next role costs another walk through somebody's apply wizard to be told
   * the same thing — and `maxFormReadsPerRun` is fifteen, so a full account
   * spends the entire budget learning one fact fifteen times.
   *
   * The caller stops the run when this is set. It is deliberately not a general
   * "stop everything" flag: anything that is true of one role only must keep
   * being a per-role refusal, because a run that stops on the first awkward
   * employer is the bug #32 is about.
   */
  account_blocked?: string;
  /**
   * What happened to the cover letter, in words.
   *
   * Always populated, including "no letter for this role". A blank field would
   * make "this role had no letter" and "the letter silently failed to attach"
   * look identical in the morning report, and only one of those needs acting on.
   */
  cover_letter?: string;
  /**
   * What was on each screen the driver reached.
   *
   * Recorded because the first real run reported "gave up after 6 screens" with
   * no errors and nothing filled, and there was no way to tell whether the
   * wizard had not loaded, had shown a different first screen, or had refused to
   * advance. A driver that cannot say what it saw cannot be debugged against a
   * site that changes.
   */
  screens: Array<{ index: number; url: string; heading: string; controlIds: string[]; buttons: string[] }>;
  driven_at: string;
}

export interface DriveOptions {
  context: BrowserContext;
  plan: ApplyPlan;
  /** The operator's decisions about fields the plan could not fill. */
  resolutions: FieldResolution[];
  /** SEEK's numeric job id. */
  seekJobId: string;
  /** Where to write screenshots. */
  syncRoot: string;
  /** The rendered resume PDF for this role, when one exists. */
  resumePdf?: string;
  /**
   * When false, everything is filled and verified and the run stops at the
   * review screen without submitting. This is the default, and it has to be
   * asked for explicitly to become a real application.
   */
  submit: boolean;
  /**
   * The cover letter to type into SEEK's own box, where one exists.
   *
   * Plain text, already merged with whatever the operator edited. Passed in
   * rather than read here so the driver never has to know that
   * `cover-letter-edits.json` is dashboard-owned; it receives the final words
   * and types exactly those.
   */
  coverLetter?: string;
  /**
   * Filenames this pipeline generated and has already submitted, so they may be
   * deleted from SEEK's ten-document list to make room.
   *
   * Comes from the submission ledger. Empty means nothing may be deleted, which
   * is the correct default for a run driven by hand: the operator is there and
   * can decide for themselves which document to remove.
   */
  deletableDocuments?: string[];
  /**
   * Randomised pacing. Omitted, the driver runs at the fixed intervals a
   * supervised single-role run has always used.
   *
   * Randomised rather than merely slow. A fixed interval is a signature: five
   * applications spaced at exactly 180 seconds is a pattern no person produces,
   * and it is visible in a request log without any analysis at all.
   */
  delay?: DelayPolicy;
}

/** The value to type for one planned field, including the operator's own answers. */
function intendedValue(field: PlannedField, resolutions: FieldResolution[]): string | null {
  if (field.value !== undefined) return field.value;
  const decision = resolutions.find((r) => r.field_id === (field.field_id ?? ""));
  if (decision?.disposition === "supplied" && decision.value) return decision.value;
  return null;
}

/**
 * Locate a control by the id the reader recorded.
 *
 * Attribute selectors rather than `#id`, and the reason is not style: SEEK's
 * screening fields are named `questionnaire.AU_Q_6_V_10` and
 * `questionnaire.indirect_d1dc2187-...`. A dot inside `#id` is a class selector,
 * so `#questionnaire.AU_Q_6_V_10` asks for an element with id `questionnaire`
 * and class `AU_Q_6_V_10` — it matches nothing, silently, on every screening
 * question SEEK asks. `CSS.escape` is also unavailable here: this runs in Node,
 * not in the page.
 */
function selectorFor(fieldId: string): string {
  const quoted = fieldId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  // The two driver-owned radio groups carry a React-generated suffix since 29
  // September 2026 ("document-select-_r_7_"); every other field id is exact.
  const suffixed =
    fieldId === "document-select" || fieldId === "coverLetter-method" ? `, [name^="${quoted}-"]` : "";
  return `[id="${quoted}"], [name="${quoted}"]${suffixed}`;
}

function controlFor(page: Page, fieldId: string): Locator {
  return page.locator(selectorFor(fieldId)).first();
}

/**
 * Read back what a control now holds.
 *
 * Returns the visible option label for a select rather than its value, because
 * that is what the plan carries and what a person reviewing the run would see.
 */
async function observedValue(page: Page, fieldId: string): Promise<string> {
  return (await page.evaluate(
    `(() => {
      const id = ${JSON.stringify(fieldId)};
      const el = document.querySelector(${JSON.stringify(selectorFor(fieldId))});
      if (!el) return "";
      if (el.tagName.toLowerCase() === "select") {
        const opt = el.options[el.selectedIndex];
        return opt ? (opt.textContent || "").trim() : "";
      }
      if (el.type === "checkbox") {
        // Every ticked member, in page order, which is the order the plan's
        // options were read in. Reading only the first would verify a
        // multi-select against one of its answers and pass it.
        const group = document.querySelectorAll(${JSON.stringify(selectorFor(fieldId))});
        const ticked = [];
        for (const m of group) {
          if (m.checked) {
            const lab = m.closest("label") || document.querySelector('label[for="' + CSS.escape(m.id) + '"]');
            ticked.push(lab ? (lab.textContent || "").trim() : "on");
          }
        }
        return ticked.join(${JSON.stringify(MULTI_SEPARATOR)});
      }
      if (el.type === "radio") {
        const group = document.querySelectorAll(${JSON.stringify(selectorFor(fieldId))});
        for (const m of group) {
          if (m.checked) {
            const lab = m.closest("label") || document.querySelector('label[for="' + CSS.escape(m.id) + '"]');
            return lab ? (lab.textContent || "").trim() : "on";
          }
        }
        return "";
      }
      return (el.value || "").trim();
    })()`,
  )) as string;
}

/**
 * What kind of control this is, read through `page.evaluate`.
 *
 * Not `locator.evaluate`. That one requires a function, and a function cannot be
 * used here because tsx's esbuild transform wraps it in a `__name()` helper the
 * page does not have. Passing it a string instead throws — and the first version
 * of this caught that throw and fell back to an empty tag, so every field
 * silently "was not on this screen". Nothing was filled, nothing was reported,
 * and six screens went by. A catch that turns a real error into a plausible
 * negative is worse than no catch at all.
 */
async function controlKind(page: Page, fieldId: string): Promise<{ tag: string; type: string }> {
  return (await page.evaluate(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selectorFor(fieldId))});
      if (!el) return { tag: "", type: "" };
      return { tag: el.tagName.toLowerCase(), type: (el.getAttribute("type") || "").toLowerCase() };
    })()`,
  )) as { tag: string; type: string };
}

/** Set one control. Returns false when the control is not on this screen. */
async function setControl(page: Page, fieldId: string, value: string): Promise<boolean> {
  const control = controlFor(page, fieldId);
  if ((await control.count()) === 0) return false;

  const { tag } = await controlKind(page, fieldId);
  if (tag === "select") {
    // By visible label, because that is what the plan holds. SEEK's option
    // values are opaque ids and matching on them would break the moment the
    // employer reorders their choices.
    await control.selectOption({ label: value });
    return true;
  }
  if (tag === "input" || tag === "textarea") {
    const type = ((await control.getAttribute("type")) ?? "").toLowerCase();
    if (type === "checkbox") return await setCheckboxGroup(page, fieldId, value.split(MULTI_SEPARATOR));
    if (type === "radio") return await pickRadio(page, fieldId, value);
    await control.fill("");
    await control.fill(value);
    return true;
  }
  return false;
}

/**
 * Check the member of a radio group whose visible label matches.
 *
 * SEEK renders these as an input with a React-generated id and a sibling label
 * pointing at it, not as an input wrapped in a label — so walking up to an
 * ancestor `<label>` finds nothing. The label is resolved the way the browser
 * resolves it (`label[for=...]`, then a wrapping label), and the input is clicked
 * by its own id, which is stable for the length of one page render even though
 * it changes between them.
 *
 * Clicks the input rather than setting `.checked`, because a React form only
 * registers a change it received as an event.
 */
async function pickRadio(page: Page, fieldId: string, value: string): Promise<boolean> {
  const targetId = (await page.evaluate(
    `(() => {
      const wanted = ${JSON.stringify(value.trim().toLowerCase())};
      const members = Array.from(document.querySelectorAll(${JSON.stringify(selectorFor(fieldId))}));
      const labelOf = (el) => {
        if (el.id) {
          const byFor = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (byFor) return (byFor.textContent || "").trim();
        }
        const wrap = el.closest("label");
        return wrap ? (wrap.textContent || "").trim() : "";
      };
      for (const m of members) {
        if (labelOf(m).toLowerCase() === wanted) return m.id || "";
      }
      // Fall back to a prefix match, which covers an option whose label carries a
      // trailing hint the plan did not record. Never a substring match in the
      // other direction: "No" must not select "Not applicable".
      for (const m of members) {
        if (labelOf(m).toLowerCase().startsWith(wanted)) return m.id || "";
      }
      return "";
    })()`,
  )) as string;

  if (targetId === "") return false;
  await page.locator(`[id="${targetId.replace(/"/g, '\\"')}"]`).check({ force: true });
  return true;
}

/**
 * Make a checkbox group hold exactly the wanted labels.
 *
 * Unticks as well as ticks. SEEK carries screening answers over from the
 * previous application, so ticking only what this plan wants would send the
 * union of this answer and the last one. Labels are matched exactly, never by
 * prefix: "C" must not tick "C#" or "C++". A wanted label missing from the group
 * returns false, which leaves the field pending and stops the submit rather than
 * sending a partial answer.
 */
async function setCheckboxGroup(page: Page, fieldId: string, wanted: string[]): Promise<boolean> {
  const plan = (await page.evaluate(
    `(() => {
      const wanted = ${JSON.stringify(wanted.map((w) => w.trim().toLowerCase()))};
      const members = Array.from(document.querySelectorAll(${JSON.stringify(selectorFor(fieldId))}));
      const labelOf = (el) => {
        if (el.id) {
          const byFor = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (byFor) return (byFor.textContent || "").trim();
        }
        const wrap = el.closest("label");
        return wrap ? (wrap.textContent || "").trim() : "";
      };
      const rows = members.map((m) => ({ id: m.id || "", label: labelOf(m).toLowerCase(), checked: m.checked }));
      const missing = wanted.filter((w) => !rows.some((r) => r.label === w));
      return { rows, missing };
    })()`,
  )) as { rows: { id: string; label: string; checked: boolean }[]; missing: string[] };

  if (plan.rows.length === 0 || plan.missing.length > 0) return false;
  const want = new Set(wanted.map((w) => w.trim().toLowerCase()));
  for (const row of plan.rows) {
    if (row.id === "") return false;
    const locator = page.locator(`[id="${row.id.replace(/"/g, '\\"')}"]`);
    if (want.has(row.label) && !row.checked) await locator.check({ force: true });
    if (!want.has(row.label) && row.checked) await locator.uncheck({ force: true });
  }
  return true;
}

/** The advance or submit control, when one with a recognised label is visible. */
async function findControl(page: Page, labels: Set<string>): Promise<Locator | null> {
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
    if (labels.has(label) && (await control.isVisible().catch(() => false))) return control;
  }
  return null;
}

/** Every clickable label on the screen, for a failure report that can be acted on. */
async function visibleLabels(page: Page): Promise<string[]> {
  const labels = (await page.evaluate(
    `Array.from(document.querySelectorAll("button, [role=button], input[type=submit]"))
      .map((e) => String(e.innerText || e.textContent || e.value || "").trim())
      .filter((t) => t !== "").slice(0, 40)`,
  )) as string[];
  return labels;
}

/**
 * A cheap fingerprint of the screen, for telling "it moved on" from "it came
 * back".
 *
 * The URL alone is useless here: SEEK's apply flow is a single-page app and the
 * address does not change between questionnaire screens. The heading plus the
 * set of control ids does change, and is stable across the re-render that
 * happens when a screen is merely revalidated.
 */
async function screenSignature(page: Page): Promise<string> {
  return (await page.evaluate(
    `(() => {
      const h = (document.querySelector("h1, h2") || {}).textContent || "";
      const ids = Array.from(document.querySelectorAll("input, select, textarea"))
        .map((e) => (e.id || e.name || e.type || "?"))
        .sort()
        .join(",");
      return h.trim() + "|" + ids;
    })()`,
  )) as string;
}

/**
 * The validation message a form is showing, if it is showing one.
 *
 * Read so that a refusal can say what the form objected to instead of only that
 * it objected. Deliberately tolerant about where the message lives — SEEK has
 * changed the markup twice — and deliberately capped, because the alternative
 * to a wrong short answer here is a wrong long one.
 */
async function visibleComplaint(page: Page): Promise<string | null> {
  const found = (await page.evaluate(
    `(() => {
      const sel = '[role=alert], [aria-invalid="true"], [data-testid*="error"], [class*="rror"]';
      for (const node of Array.from(document.querySelectorAll(sel))) {
        const t = (node.innerText || node.textContent || "").trim();
        if (t.length > 2 && t.length < 300) return t;
      }
      return "";
    })()`,
  )) as string;
  const text = found.replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

/**
 * Did SEEK accept the application, refuse it, or say nothing either way?
 *
 * Three answers, and the third is not folded into either of the others. This is
 * the same rule `stale.ts` follows about `unknown` and the same one the ledger
 * follows about an unreadable file: a state nobody observed must not be reported
 * as one somebody did.
 *
 * - **yes** — the page says so, or the submit control is gone and the form with
 *   it. Either is a change SEEK made in response to the click.
 * - **no** — the review screen is still up AND it is complaining. That is a
 *   refused submit, and nothing was sent, so nothing may be recorded as sent.
 * - **unknown** — anything else, including the case where the page simply has
 *   not changed and is not complaining either.
 *
 * A screenshot of the answer is already written by the caller before the click,
 * so a wrong verdict here is diagnosable rather than mysterious.
 */
async function confirmSubmission(
  page: Page,
  beforeUrl: string,
): Promise<{ state: "yes" | "no" | "unknown"; detail: string }> {
  // Long enough for a submit round-trip on a slow connection, and it returns as
  // soon as any of the three signals is decisive rather than always waiting.
  const deadline = Date.now() + 25_000;
  let lastComplaint: string | null = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(1500);

    const url = page.url();
    if (/success|complete|submitted|confirmation|thank/i.test(url) && url !== beforeUrl) {
      return { state: "yes", detail: `SEEK moved to ${url}` };
    }

    // Matched here rather than inside page.evaluate. A regex written into a
    // TypeScript template literal is escaped twice, and the first attempt at
    // this put a real newline and a real backspace character into the pattern
    // instead of the escapes they were meant to be -- a bug that compiles, runs,
    // and quietly never matches. The page hands back text; Node does the matching.
    const bodyText = ((await page
      .evaluate(`document.body.innerText || ""`)
      .catch(() => "")) as string).replace(/\s+/g, " ");
    const said = SENT_PHRASES.exec(bodyText);
    if (said !== null) {
      return { state: "yes", detail: `the page says: "${said[0].trim().slice(0, 200)}"` };
    }

    const stillThere = await findControl(page, SUBMIT_LABELS);
    if (!stillThere) {
      return { state: "yes", detail: "the submit control and the form are gone" };
    }

    lastComplaint = await visibleComplaint(page);
    if (lastComplaint !== null) {
      return { state: "no", detail: lastComplaint };
    }
  }
  return {
    state: "unknown",
    detail:
      "the submit control is still on screen, the page is not showing an error, and nothing " +
      "said the application was sent. Check this one on SEEK yourself.",
  };
}

/** Visible labels of a radio group, in DOM order, paired with each input's id. */
export async function radioOptions(page: Page, groupName: string): Promise<Array<{ id: string; label: string }>> {
  return (await page.evaluate(
    `(() => {
      const members = Array.from(document.querySelectorAll(${JSON.stringify('[name="GROUP"], [name^="GROUP-"]')}.replace(/GROUP/g, ${JSON.stringify(groupName)})));
      return members.map((m) => {
        let label = "";
        if (m.id) {
          const byFor = document.querySelector('label[for="' + CSS.escape(m.id) + '"]');
          if (byFor) label = (byFor.textContent || "").trim();
        }
        if (!label) {
          const wrap = m.closest("label");
          if (wrap) label = (wrap.textContent || "").trim();
        }
        return { id: m.id || "", label: label };
      });
    })()`,
  )) as Array<{ id: string; label: string }>;
}

/**
 * Attach the resume for this role, and say which document it chose.
 *
 * SEEK renders the saved documents as a **radio group named `document-select`**,
 * not as a `<select>` — ten radios, which is the ten-document cap made visible.
 * The first version of this looked for an element with that id, found nothing,
 * and returned without an error, so the run proceeded with whatever document was
 * already selected. That is precisely the documented failure: "One SEEK
 * application went out carrying the previous employer's resume."
 *
 * So this fails loudly instead. It prefers an already-uploaded document whose
 * name matches this role, uploads only when it must, and verifies the selection
 * reads back either way. If it cannot put this role's resume on the application,
 * it says so and the run does not submit.
 */
/**
 * Delete one saved document to make room, and say which.
 *
 * ## Why the choice of which to delete is not "the oldest"
 *
 * SEEK's document list is filenames in an opaque order, and nothing on the page
 * says when any of them was uploaded. Picking "the oldest" would be picking the
 * first one rendered, which is a guess about SEEK's ordering — and if it is
 * wrong, the thing deleted is a document the operator uploaded by hand.
 *
 * So the rule is evidence-based instead: a document may be deleted only if the
 * submission ledger records that Seeker generated it and already sent it. That
 * makes deletion provably safe in both directions — it is ours, and it has
 * already done its job. Deleting it does not retract the application it went
 * with, which was verified against `my-activity/applied-jobs` before this was
 * built.
 *
 * If nothing on the list meets that test, this returns undefined and the caller
 * refuses. A full document list nobody can safely prune is a reason to stop, not
 * a reason to start deleting hopefully.
 */
async function makeRoomForDocument(
  page: Page,
  options: Array<{ id: string; label: string }>,
  deletable: Set<string>,
  errors: string[],
): Promise<string | undefined> {
  const victim = options.find((o) => deletable.has(o.label));
  if (!victim) {
    errors.push(
      "SEEK is at its ten-document cap and none of the saved documents is one this pipeline " +
        "generated and has already sent, so none can be safely deleted. Delete one by hand at " +
        "seek.com.au/profile/me.",
    );
    return undefined;
  }

  return (await deleteSavedDocument(page, victim.label, errors)) ? victim.label : undefined;
}

/**
 * Delete one saved document by its filename, and verify it is gone.
 *
 * Extracted from `makeRoomForDocument` so the daily document prune can reuse it
 * rather than carry a second implementation of a destructive operation. The
 * choice of *what* to delete stays with the caller, which is where the safety
 * argument lives; this only performs a deletion the caller has already justified.
 */
export async function deleteSavedDocument(
  page: Page,
  label: string,
  errors: string[],
): Promise<boolean> {
  // Each saved document carries its own menu, and the menu is where Delete
  // lives. Deleting through it names the document being removed, so the wrong
  // one cannot be deleted by a mis-selection in a shared control.
  const menu = await documentMenus(page);
  const entry = menu.find((m) => m.file === label);
  if (!entry) {
    errors.push(
      `could not find the options menu belonging to ${label}; nothing was deleted. ` +
        `Menus found for: ${menu.map((m) => m.file).join(" | ") || "(none)"}`,
    );
    return false;
  }

  // Clear anything already open. A menu left up by an earlier attempt renders
  // into SEEK's modal container, and that container swallows every click on the
  // page underneath it — which surfaces as a timeout on an unrelated button
  // rather than as anything to do with the menu.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  await page.locator(`[id="${entry.optionsId}"]`).click({ force: true });

  // Wait for the item to exist rather than sleeping a guessed interval. The
  // menu is rendered on open, so a fixed wait is a race that fails on a slow
  // response and reports it as "SEEK offered no Delete item".
  const deleteItem = page.locator(`[id="${entry.deleteId}"]`).first();
  try {
    await deleteItem.waitFor({ state: "attached", timeout: 8000 });
  } catch {
    errors.push(
      `opened the options menu for ${label} and it offered no Delete item within 8s; ` +
        `nothing was deleted. Items on screen: ${(await visibleLabels(page)).join(" | ")}`,
    );
    await page.keyboard.press("Escape");
    return false;
  }
  await deleteItem.click({ force: true });
  await page.waitForTimeout(1500);

  // SEEK may or may not ask to confirm. Clicking a confirmation when one is
  // present is part of the same deletion; the check that it worked is the read
  // back below, not the presence of this dialog.
  const confirm = await findControl(page, new Set(["delete", "delete document", "remove", "confirm"]));
  if (confirm) {
    await confirm.click({ force: true });
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(1500);

  // Verify, rather than assume. A delete that silently did nothing would send
  // the next upload into the same full list, and the caller would report having
  // made room that does not exist.
  const remaining = await radioOptions(page, "document-select");
  if (remaining.some((o) => o.label === label)) {
    errors.push(
      `asked SEEK to delete ${label} and it is still in the document list; nothing was ` +
        "freed. Delete one by hand at seek.com.au/profile/me.",
    );
    return false;
  }
  return true;
}

/**
 * Leave the profile's default resume where the person put it.
 *
 * SEEK's document step offers "Make this my default resumé", ticked unless
 * somebody unticks it, and the default is the resume a recruiter sees on the
 * profile. So every tailored upload became Danny's public resume: on 16 October
 * 2026 it was one written for a single role, and he set a general
 * one back by hand. Unticked before each upload. Not finding the box changes
 * nothing about the application, so a failure here is not one.
 */
async function keepProfileDefaultResume(page: Page): Promise<void> {
  const box = page.getByRole("checkbox", { name: /make this my default resum/i }).first();
  try {
    if ((await box.count()) > 0 && (await box.isChecked())) await box.uncheck({ timeout: 5000 });
  } catch {
    // The application is the same either way; only the profile default differs.
  }
}

/**
 * Put a file into SEEK's document list, and wait for it to appear.
 *
 * Two routes, and the first is the one that works. SEEK's upload is a React
 * component behind a button; setting files directly on the hidden
 * `#resume-fileFile` input does not run the handler that uploads them, so the
 * file lands in the DOM and nowhere else. Clicking the button is what starts the
 * upload — and the OS file dialog that would normally block a headless run never
 * opens, because Playwright intercepts it as a `filechooser` event.
 *
 * The old comment here said clicking Upload "opens the OS dialog, which blocks
 * the browser entirely". That is true of a click nobody is waiting for the
 * chooser on, and it is why this was never attempted. Waiting for the event
 * first is the whole difference.
 *
 * The direct-input route is kept as a fallback rather than deleted: it costs one
 * attempt, and if SEEK ever renders a plain input again it is the simpler path.
 * Neither route is trusted — the caller re-reads the document list and only
 * proceeds if the file is actually in it.
 */
async function uploadDocument(page: Page, file: string): Promise<void> {
  await keepProfileDefaultResume(page);
  const button = page
    .locator('[data-testid="upload-button"], button[id^="resume-file-"]')
    .first();

  if ((await button.count()) > 0) {
    try {
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 5000 }),
        button.click({ force: true }),
      ]);
      await chooser.setFiles(file);
      // Uploading is a round trip to SEEK, not a DOM update.
      await page.waitForTimeout(6000);
      return;
    } catch {
      // No chooser appeared. Fall through and try the input directly.
    }
  }

  const input = page.locator("#resume-fileFile");
  if ((await input.count()) > 0) {
    await input.setInputFiles(file);
    await page.waitForTimeout(6000);
  }
}

/**
 * Each saved document's filename, paired with the ids of its own menu.
 *
 * SEEK renders one `resume-options-<uuid>` trigger per document, and opening it
 * reveals `resume-download-<uuid>` and `resume-delete-<uuid>`. The uuid is the
 * document's, so the delete id is derivable from the trigger id and the menu
 * only has to be opened for the item to exist in the DOM.
 *
 * Read out of the page rather than assumed: until 13 August 2026 this code
 * expected a `docLimitExceededDropdown` shown by clicking Upload at the cap.
 * That control no longer exists, and because the failure was "the dialog did not
 * appear" rather than "the delete failed", nothing was ever deleted and every
 * application at the cap refused to attach its own resume.
 */
async function documentMenus(
  page: Page,
): Promise<Array<{ file: string; optionsId: string; deleteId: string }>> {
  const found = await page.evaluate(`(() => {
    var t = function (el) { return (el.textContent || "").replace(/\\s+/g, " ").trim(); };
    var triggers = Array.prototype.slice.call(document.querySelectorAll('[id^="resume-options-"]'));
    return triggers.map(function (b) {
      var node = b;
      var file = "";
      for (var i = 0; i < 8 && node; i++) {
        node = node.parentElement;
        if (!node) break;
        var strong = node.querySelector("strong");
        if (strong && /\\.pdf$|\\.docx?$/i.test(t(strong))) { file = t(strong); break; }
      }
      return { file: file, optionsId: b.id };
    });
  })()`);

  const rows = Array.isArray(found) ? (found as Array<{ file?: unknown; optionsId?: unknown }>) : [];
  return rows
    .filter(
      (r): r is { file: string; optionsId: string } =>
        typeof r.file === "string" && r.file !== "" && typeof r.optionsId === "string",
    )
    .map((r) => ({
      ...r,
      deleteId: r.optionsId.replace("resume-options-", "resume-delete-"),
    }));
}

/**
 * How many documents SEEK stores per profile.
 *
 * Named once because it appears in a comparison, in two messages and in a
 * comment, and a cap written four times is a cap that will be changed three
 * times. SEEK enforces it with no error of any kind: the upload control keeps
 * rendering, the file chooser accepts the file, and nothing is added.
 */
const DOCUMENT_CAP = 10;

/**
 * Whether SEEK may hold an older copy of this resume under the same name.
 *
 * The driver picks a saved document by its filename, and a name says nothing
 * about content. On 29-30 September 2026 resumes were rewritten after an earlier
 * attempt had uploaded them and stopped short of sending, and the next attempt
 * found the name already on SEEK and sent that copy -- the one written before
 * the rewrite. This role's last run record says which document it left on SEEK
 * and when; a local PDF newer than that run is not what SEEK holds.
 */
async function seekCopyIsStale(syncRoot: string, jobId: string, resumePdf: string | undefined): Promise<boolean> {
  if (resumePdf === undefined || !existsSync(resumePdf)) return false;
  try {
    const record = JSON.parse(await readFile(join(syncRoot, "apply-runs", `${jobId}.json`), "utf8")) as {
      document?: unknown;
      driven_at?: unknown;
    };
    const document = typeof record.document === "string" ? record.document : "";
    if (!document.startsWith(basename(resumePdf))) return false;
    const drivenAt = Date.parse(String(record.driven_at));
    return Number.isFinite(drivenAt) && (await stat(resumePdf)).mtimeMs > drivenAt;
  } catch {
    // No earlier run for this role: nothing of ours can be on SEEK under this name.
    return false;
  }
}

async function attachResume(
  page: Page,
  resumePdf: string | undefined,
  errors: string[],
  deletable: Set<string>,
  capBlocked: { blocked?: string },
  staleCopy = false,
): Promise<string | undefined> {
  // `basename`, not a hand-rolled split. A regex character class written for
  // both separators is one escaping mistake away from matching only forward
  // slashes, which on Windows leaves the whole path as the "filename" and makes
  // every comparison against SEEK's document labels fail.
  const wanted = resumePdf ? basename(resumePdf) : "";
  let options = await radioOptions(page, "document-select");
  if (options.length === 0) {
    errors.push("no document chooser was found on the first screen of the apply flow");
    return undefined;
  }

  const pick = async (): Promise<string | undefined> => {
    const match = options.find((o) => o.label === wanted);
    if (!match || match.id === "") return undefined;
    await page.locator(`[id="${match.id}"]`).check({ force: true });
    await page.waitForTimeout(600);
    const observed = await observedValue(page, "document-select");
    if (observed !== wanted) {
      errors.push(`resume selection did not stick: chose ${wanted}, the page shows "${observed}"`);
      return undefined;
    }
    return wanted;
  };

  if (wanted !== "" && staleCopy && options.some((o) => o.label === wanted)) {
    // Ours, uploaded by an earlier attempt at this same role (seekCopyIsStale),
    // and older than the resume now on disk. Deleted and uploaded again rather
    // than sent; if it cannot be deleted, nothing is sent.
    if (!(await deleteSavedDocument(page, wanted, errors))) {
      errors.push(`SEEK holds an older copy of ${wanted} that could not be replaced. Refusing to send it.`);
      return undefined;
    }
    // The reload between a delete and an upload is load-bearing: see below.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    options = await radioOptions(page, "document-select");
  } else if (wanted !== "") {
    const already = await pick();
    if (already) return `${already} (already uploaded)`;
  }

  if (resumePdf && existsSync(resumePdf)) {
    {
      // Counted BEFORE the upload, which is the order this used to be in
      // reverse. Uploading first and inferring the cap from the failure works —
      // SEEK accepts the file and silently does not add it — but it means the
      // refusal is a deduction from an absence rather than a fact read off the
      // page, and an absence is the thing this repository keeps getting wrong.
      //
      // Documents, not radio options: the group ends with a "Don't include a
      // resumé" choice, so `options.length` reports eleven on a full account and
      // makes the cap look like an off-by-one.
      const beforeUpload = options.filter((o) => /\.(pdf|docx?)$/i.test(o.label));
      if (beforeUpload.length >= DOCUMENT_CAP && deletable.size === 0) {
        errors.push(
          `SEEK caps saved documents at ${DOCUMENT_CAP} and there are ${beforeUpload.length} on ` +
            `the account. None of them is recorded in the submission ledger as generated by this ` +
            `pipeline and already sent, so none can be safely deleted. Uploading would be ` +
            `accepted and silently ignored, and the application would go out carrying whichever ` +
            `document SEEK still had selected. Delete one at seek.com.au/profile/me and re-run.`,
        );
        // Account-wide, so the caller stops rather than trying the next role.
        capBlocked.blocked =
          `SEEK's ${DOCUMENT_CAP}-document cap is full and nothing on the list can be safely ` +
          `deleted. Every remaining role would fail the same way.`;
        return undefined;
      }

      await uploadDocument(page, resumePdf);
      options = await radioOptions(page, "document-select");
      const uploaded = await pick();
      if (uploaded) return `${uploaded} (uploaded now)`;

      // The upload did not take. Count documents, not radio options: the group
      // ends with a "Don't include a resumé" choice, so `options.length` reports
      // eleven on a full account and makes the cap look like an off-by-one
      // rather than the cap.
      //
      // This is the cap, and until 9 August 2026 the story ended here. The
      // make-room branch below was written for the case where SEEK stops
      // rendering the upload control at ten — but it does not stop rendering it.
      // It renders the control, accepts the file, and silently does not add it,
      // which is what the operator's notes already said. So the control always
      // existed, this branch always returned first, and the deletion path was
      // unreachable on every real account that had filled up.
      const saved = options.filter((o) => /\.(pdf|docx?)$/i.test(o.label));
      if (saved.length >= DOCUMENT_CAP && deletable.size > 0) {
        const deleted = await makeRoomForDocument(page, saved, deletable, errors);
        if (deleted !== undefined) {
          // Reload before uploading, and this is load-bearing rather than
          // defensive. Observed twice on 13 August 2026: a delete followed by an
          // upload in the same page session always reported the file as not
          // added, and the identical upload on a freshly loaded page always
          // worked. SEEK's document list is client state that a delete leaves
          // behind, so the upload posts against a list the server has already
          // changed. Both applications that day cost an extra run to this.
          //
          // Safe here because attachResume runs on the first screen of the
          // wizard, before any answer has been typed — there is no form state to
          // lose. Do not move this call later without revisiting that.
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForTimeout(4000);

          await uploadDocument(page, resumePdf);
          options = await radioOptions(page, "document-select");
          const second = await pick();
          if (second) return `${second} (uploaded after deleting ${deleted})`;
          errors.push(
            `deleted ${deleted} to make room, and uploading ${wanted} still did not add it. ` +
              "Refusing to send a different document.",
          );
          return undefined;
        }
        // makeRoomForDocument already said why nothing could be deleted.
        return undefined;
      }

      errors.push(
        `uploading ${wanted} did not add it to the document list. SEEK caps saved documents at ten ` +
          `and enforces the cap without any error — there are ${saved.length} on the account, and ` +
          `${deletable.size} of them are recorded in the submission ledger as generated by this ` +
          `pipeline and already sent, so none can be safely deleted. Delete one at ` +
          `seek.com.au/profile/me and re-run. Refusing to send a different document.`,
      );
      return undefined;
    }
  }

  // Reaching here means the tailored resume is not in the list and there was no
  // upload control to add it with. That is the ten-document cap: SEEK stops
  // offering the upload once ten documents are saved, with no message, and the
  // operator's own notes record it as "the 10-resumé cap blocks uploads
  // silently".
  //
  // The temptation here is to fall back to a generic resume that IS in the list.
  // That is exactly the documented incident — an application going out carrying a
  // document chosen by the tool rather than by anyone — so that is never done.
  // What IS done, once, is making room: see makeRoomForDocument for why the
  // choice of which document to delete is evidence-based rather than positional.
  const saved = options.filter((o) => /\.pdf$|\.docx?$/i.test(o.label));
  if (saved.length >= 10 && resumePdf && existsSync(resumePdf) && deletable.size > 0) {
    const deleted = await makeRoomForDocument(page, saved, deletable, errors);
    if (deleted !== undefined) {
      const input = page.locator("#resume-fileFile");
      if ((await input.count()) > 0) {
        await keepProfileDefaultResume(page);
        await input.setInputFiles(resumePdf);
        await page.waitForTimeout(3000);
        options = await radioOptions(page, "document-select");
        const uploaded = await pick();
        if (uploaded) return `${uploaded} (uploaded after deleting ${deleted})`;
      }
      errors.push(
        `deleted ${deleted} to make room, and uploading ${wanted} still did not add it. ` +
          "Refusing to send a different document.",
      );
      return undefined;
    }
    // makeRoomForDocument already said why. Fall through to the refusal.
  }

  errors.push(
    saved.length >= 10
      ? `this role's resume (${wanted || "none rendered"}) could not be attached: SEEK is at its ` +
        `ten-document cap with ${saved.length} saved. Delete one at ` +
        `seek.com.au/profile/me and re-run. Refusing to send a different document.`
      : `this role's resume (${wanted || "none rendered"}) is not on the application and no upload ` +
        `control was found. Refusing to send whichever document was pre-selected.`,
  );
  return undefined;
}

/**
 * Choose how the cover letter is supplied, explicitly, and type it if there is one.
 *
 * The method is set even when there is no letter, and that is the point: SEEK
 * remembers the choice from the last application, so leaving it alone can attach
 * a letter written for a different employer. "Don't include a cover letter" is a
 * decision; whatever happens to be selected is not.
 *
 * ## Why a missing text box degrades rather than aborts
 *
 * Every other failure in this driver stops the run, because every other failure
 * risks sending something wrong. This one does not: an application with no cover
 * letter is the behaviour this driver had until now, and it says nothing untrue.
 * So if the box cannot be found, the method is set back to "don't include", the
 * outcome is recorded, and the application proceeds. Aborting here would trade a
 * complete honest application for no application at all.
 */
async function setCoverLetter(
  page: Page,
  letter: string | undefined,
  delay: DelayPolicy,
  errors: string[],
): Promise<string> {
  const options = await radioOptions(page, "coverLetter-method");
  if (options.length === 0) {
    // A form with no cover-letter control at all, and a selector that stopped
    // matching, are the same observation from here — and they are opposite
    // situations. The first is fine; the second is precisely the stale-carryover
    // failure this whole function exists to prevent, because SEEK remembers the
    // previous application's cover letter and leaving the control alone submits
    // whatever it remembered.
    //
    // This returned a sentence and pushed nothing onto `errors`, so nothing
    // stopped the submit and the run reported "no cover-letter control on this
    // form" as though it were a fact it had established.
    //
    // Now it depends on whether there is anything to lose. With a letter to
    // attach, not finding the control means the letter silently does not go —
    // that is a real loss and the run stops. With no letter for this role there
    // is nothing to carry over from our side, but SEEK may still be holding the
    // last one, so it is recorded as unverified rather than as clean.
    if (letter !== undefined && letter.trim() !== "") {
      errors.push(
        "this role has a cover letter and no cover-letter control was found on the form, so it " +
          "could not be attached and SEEK may still be holding the previous application's letter",
      );
      return "NOT SET: the cover-letter control was not found, and this role has a letter";
    }
    return (
      "no cover-letter control was found on this form. This role has no letter, so nothing of " +
      "ours was lost — but SEEK's own carry-over could not be cleared either."
    );
  }

  const choose = async (pattern: RegExp): Promise<boolean> => {
    const match = options.find((o) => pattern.test(o.label));
    if (!match || match.id === "") return false;
    await page.locator(`[id="${match.id}"]`).check({ force: true });
    await page.waitForTimeout(jitter(delay.afterScreenLoadMs));
    return true;
  };

  if (letter === undefined || letter.trim() === "") {
    if (!(await choose(/don'?t include/i))) {
      errors.push(
        `could not set the cover-letter method; options were: ${options.map((o) => o.label).join(" | ")}`,
      );
      return "could not set the method";
    }
    return "no letter for this role; explicitly set to do not include";
  }

  if (!(await choose(/write a cover letter/i))) {
    errors.push(
      `could not select "write a cover letter"; options were: ${options.map((o) => o.label).join(" | ")}`,
    );
    return "could not select the write option";
  }

  // SEEK's textarea id is not something to guess at from memory, and it has
  // changed shape before. Try the names it has used, then fall back to the only
  // textarea on the screen — which at this point in the wizard is the letter box,
  // because selecting "write a cover letter" is what made one appear.
  const candidates = [
    '[id="coverLetter-text"]',
    '[name="coverLetter-text"]',
    '[id="coverLetterText"]',
    '[name="coverLetterText"]',
    'textarea[aria-label*="cover letter" i]',
    "textarea",
  ];
  for (const selector of candidates) {
    const box = page.locator(selector).first();
    if ((await box.count()) === 0) continue;
    if (!(await box.isVisible().catch(() => false))) continue;
    await box.fill("");
    await box.fill(letter);
    await page.waitForTimeout(jitter(delay.betweenFieldsMs));
    // Read it back, as with every other field. A letter that did not land is a
    // letter the employer will not see, and the review screen would not say so.
    const observed = ((await box.inputValue().catch(() => "")) ?? "").trim();

    // Compare the text, not its length. Until 13 August 2026 this asserted only
    // that the box held at least as many characters as were typed, which is not
    // verification: every substitution passes it, and so would an entirely
    // different letter of similar length. A "100%" that reached an employer as
    // "100&" is the case that made the difference concrete — one character, in a
    // metric, in a document about somebody's work.
    //
    // Newlines are normalised before comparing because a textarea reports
    // "\r\n" for a "\n" that was typed, and only that. Nothing else is
    // smoothed over: this is the same read-back-and-compare every other field
    // gets, and it is the whole reason the driver is trusted to type at all.
    const canonical = (s: string): string => s.replace(/\r\n/g, "\n").trim();
    const typed = canonical(letter);
    const held = canonical(observed);
    if (held === typed) {
      return `letter of ${typed.length} characters typed and verified`;
    }

    let at = 0;
    while (at < typed.length && at < held.length && typed[at] === held[at]) at += 1;
    errors.push(
      held.length === 0
        ? `the cover letter did not stick: typed ${typed.length} characters, the box is empty`
        : `the cover letter box does not hold what was typed. First difference at character ` +
          `${at}: expected "${typed.slice(Math.max(0, at - 20), at + 20)}", ` +
          `the box holds "${held.slice(Math.max(0, at - 20), at + 20)}"`,
    );
    return "letter did not match what was typed";
  }

  // No box. Put the method back to a truthful state and carry on without one.
  await choose(/don'?t include/i);
  return "no cover-letter text box was found; sent without a letter";
}

/**
 * Fill an authorised plan, and submit it only if asked and only if it verified.
 */
export async function driveSeekApplication(options: DriveOptions): Promise<DriveResult> {
  const { context, plan, resolutions, seekJobId, syncRoot } = options;
  const result: DriveResult = {
    job_id: plan.job_id,
    submitted: false,
    stopped_at: "not started",
    filled: [],
    errors: [],
    screens: [],
    driven_at: new Date().toISOString(),
  };

  const delay = options.delay ?? FIXED_DELAY;
  const deletable = new Set(options.deletableDocuments ?? []);

  const page = await context.newPage();
  try {
    await page.goto(`https://www.seek.com.au/job/${encodeURIComponent(seekJobId)}/apply`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    if (/login|oauth|signin/i.test(page.url())) {
      result.stopped_at = "not signed in — run `npm run apply -- --seek-login`";
      return result;
    }

    const pending = new Map<string, PlannedField>();
    // A planned field with no id cannot be located, cannot be typed, and cannot
    // be read back — so it must not be silently dropped.
    //
    // It was. The loop below only ever entered a field into `pending` when it
    // had an id, which meant a field the plan had a real answer for could be
    // skipped entirely and every later guard would agree the form was complete:
    // `pending.size > 0` cannot see a field that was never put in the map. The
    // server's own anonymous-field refusal does not close this either — it
    // inspects the UNRESOLVED fields, so a field that resolved to a good answer
    // and had no id passed every gate and was never filled in.
    //
    // SEEK produces exactly this shape: `READ_STEP_FIELDS_JS` records
    // `field_id: name || undefined`, so any labelled control without a `name` or
    // `id` arrives here anonymous. The application would go out with that
    // question unanswered, under somebody's name, and the run would report a
    // clean submit.
    const anonymous: string[] = [];
    for (const field of plan.fields) {
      if (field.input_type === "attachment" || field.input_type === "hidden") continue;
      if (field.field_id) {
        pending.set(field.field_id, field);
        continue;
      }
      if (intendedValue(field, resolutions ?? []) !== null) anonymous.push(field.question);
    }
    if (anonymous.length > 0) {
      result.stopped_at =
        `the form has ${anonymous.length} question(s) this plan answers but cannot locate on the ` +
        `page, because the control has no name or id: ${anonymous.join("; ")}. ` +
        "Sending would leave them blank.";
      return result;
    }

    // Third line on the empty plan, and the only one that stands between an empty
    // plan and a real submission.
    //
    // The checks below are all about fields going wrong. None of them fires when
    // there are no fields: `pending` is empty, nothing is unverified, and the run
    // walks to the review screen and presses Submit having set nothing at all.
    // On SEEK that does not mean an empty application — it means whatever
    // screening answers the previous application left behind, sent under
    // somebody's name to an employer who will read them.
    // A plan with no answerable field is checked on screen rather than refused
    // outright.
    //
    // The hazard this guards is real and is stated below: none of the checks in
    // the loop fires when there is nothing to fill, so the run would walk to
    // review and submit whatever screening answers SEEK carried over from the
    // previous application. But refusing every such plan also refuses every ad
    // that asks no questions, and a large share of SEEK ads ask none — five of
    // six eligible roles on 17 August 2026.
    //
    // So the assumption is verified instead of assumed away: on each screen, if
    // any answerable control appears that the plan does not know about, the run
    // stops before submitting and names it. That is strictly stronger than the
    // blanket refusal, because it also catches a question that appeared *after*
    // the plan was read — which the old check could not see at all.
    const verifyNoQuestions = pending.size === 0 && options.submit;

    for (let step = 0; step < MAX_STEPS; step += 1) {
      // Wait for the wizard rather than for a fixed interval. SEEK's apply flow
      // is a single-page app and a timeout that is long enough on one run is not
      // on the next; waiting for a control that only the loaded form has is the
      // difference between reading the form and reading its loading state.
      await page
        .waitForSelector('#document-select, [id^="questionnaire"], form', { timeout: 20_000 })
        .catch(() => undefined);
      // Randomised, not fixed. Waiting for the selector is what makes the run
      // correct; the extra pause on top is what stops six screens arriving at
      // machine-uniform intervals.
      await page.waitForTimeout(jitter(delay.afterScreenLoadMs));

      result.screens.push({
        index: step,
        url: page.url(),
        heading:
          (await page.textContent("h1, h2").catch(() => "")) ?? "",
        controlIds: (await page.evaluate(
          `Array.from(document.querySelectorAll("input, select, textarea"))
            .map((e) => e.tagName.toLowerCase() + ":" + (e.type || "") + " id=" + (e.id || "-") + " name=" + (e.name || "-"))
            .slice(0, 30)`,
        )) as string[],
        buttons: await visibleLabels(page),
      });

      // The plan said this ad asks nothing. Confirm that against the screen in
      // front of us before any of it can be submitted.
      if (verifyNoQuestions) {
        const unplanned = (await page.evaluate(UNPLANNED_QUESTION_JS)) as string[];
        if (Array.isArray(unplanned) && unplanned.length > 0) {
          result.stopped_at =
            "refused: the plan has no answerable field, but the wizard is showing " +
            `${unplanned.length} question control(s) it did not know about: ` +
            `${unplanned.slice(0, 5).join(" | ")}. SEEK carries screening answers over between ` +
            "applications, so submitting here would send whatever the last one left behind.";
          result.errors.push(result.stopped_at);
          return result;
        }
      }

      if (step === 0) {
        // SEEK keeps a draft of an application an earlier run left at review,
        // and reopens it on the review screen with that run's resume, letter and
        // answers already chosen (AustLII, 29 September 2026: another role's
        // resume was sitting in it). Refusing there is right, but it strands the
        // role for good. Step back to "Choose documents" first; from there the
        // normal flow sets every document and answer again and verifies each.
        if ((await radioOptions(page, "document-select")).length === 0) {
          const back = page.getByText("Choose documents", { exact: true }).first();
          if ((await back.count()) > 0) {
            await back.click().catch(() => undefined);
            await page
              .waitForSelector('[name="document-select"], [name^="document-select-"]', { timeout: 15_000 })
              .catch(() => undefined);
            await page.waitForTimeout(jitter(delay.afterScreenLoadMs));
          }
        }
        {
          const capState: { blocked?: string } = {};
          result.document = await attachResume(
            page,
            options.resumePdf,
            result.errors,
            deletable,
            capState,
            await seekCopyIsStale(syncRoot, plan.job_id, options.resumePdf),
          );
          if (capState.blocked !== undefined) result.account_blocked = capState.blocked;
        }
        // Always set, never left as SEEK remembered it. See setCoverLetter.
        result.cover_letter = await setCoverLetter(
          page,
          options.coverLetter,
          delay,
          result.errors,
        );
      }

      // Set every planned field that is on this screen, then read it back. Both
      // halves matter: the write is what stops a stale pre-filled answer going
      // out, and the read is what proves the write took.
      for (const [fieldId, field] of [...pending]) {
        const intended = intendedValue(field, resolutions);
        if (intended === null) continue;
        let applied = false;
        try {
          applied = await setControl(page, fieldId, intended);
        } catch (err: unknown) {
          result.errors.push(
            `${field.question}: could not be set (${err instanceof Error ? err.message : "?"})`,
          );
          pending.delete(fieldId);
          continue;
        }
        if (!applied) continue;

        // A pause between fields, randomised. A form completed in 40 milliseconds
        // is not a form a person filled in, and the interval between answers is
        // the cheapest signal a site has.
        await page.waitForTimeout(jitter(delay.betweenFieldsMs));

        const observed = await observedValue(page, fieldId);
        const verified = observed.trim() === intended.trim();
        result.filled.push({ field_id: fieldId, question: field.question, intended, observed, verified });
        if (!verified) {
          result.errors.push(
            `${field.question}: set to "${intended}" but the page shows "${observed}"`,
          );
        }
        pending.delete(fieldId);
      }

      const submitControl = await findControl(page, SUBMIT_LABELS);
      if (submitControl) {
        const shot = join(syncRoot, "apply-runs", `${plan.job_id}-review.png`);
        await mkdir(dirname(shot), { recursive: true });
        await page.screenshot({ path: shot, fullPage: true });
        result.screenshot = shot;

        // Everything that could stop a submit is checked here, together, so the
        // reason recorded is the real one rather than whichever fired first.
        const unverified = result.filled.filter((f) => !f.verified);
        if (result.errors.length > 0 || unverified.length > 0) {
          result.stopped_at = `reached review but did not submit: ${result.errors.length} error(s), ${unverified.length} unverified field(s)`;
          return result;
        }
        if (pending.size > 0) {
          result.stopped_at =
            `reached review but ${pending.size} planned field(s) were never found on any screen: ` +
            [...pending.values()].map((f) => f.question).join("; ");
          return result;
        }
        if (!options.submit) {
          result.stopped_at = "reached review and stopped, because this was a dry run";
          return result;
        }

        // A person reads the review screen before pressing send. Pausing here is
        // both the honest simulation of that and the last moment at which a
        // screenshot of exactly what went out is guaranteed to have been written.
        await page.waitForTimeout(jitter(delay.afterScreenLoadMs));
        const beforeUrl = page.url();
        await submitControl.click();

        // Every field on this form was set and read back before we got here.
        // The click that actually sends it was the one thing taken on trust:
        // `submitted = true` was assigned unconditionally four seconds after the
        // click, with no confirmation read, no URL check and no error banner
        // read. That is the assignment the ledger append is driven from, and the
        // ledger then suppresses this employer for `duplicateCooldownDays` — 180
        // by default. So a click that silently did nothing produced a permanent
        // record saying it had, and the role was never tried again.
        //
        // It is the only irreversible step in the system whose success was
        // inferred, and it inferred in the direction that loses an application
        // without anybody seeing it happen.
        const outcome = await confirmSubmission(page, beforeUrl);
        result.confirmation = outcome.detail;
        if (outcome.state === "no") {
          // The form is still on screen and complaining. Nothing was sent, so
          // nothing may be written to the ledger.
          result.errors.push(`submit was refused: ${outcome.detail}`);
          result.stopped_at = `pressed submit and it was refused: ${outcome.detail}`;
          return result;
        }
        result.submitted = true;
        result.submission_confirmed = outcome.state === "yes";
        result.stopped_at =
          outcome.state === "yes"
            ? `submitted (${outcome.detail})`
            : `submitted, but SEEK did not confirm it: ${outcome.detail}`;
        return result;
      }

      const advance = await findControl(page, ADVANCE_LABELS);
      if (!advance) {
        result.stopped_at =
          "no control labelled Continue, Next or Submit was found. Buttons on screen: " +
          (await visibleLabels(page)).join(" | ");
        return result;
      }
      // Verified, not assumed. SEEK re-renders the same screen when Continue is
      // refused — `plan.ts` documents that, which is why the form reader dedupes
      // on field id — and the driver had no way to notice: it clicked, waited
      // for a load state a single-page app never emits, and spent one of its six
      // screens. Six refusals in a row therefore read as "gave up after 6
      // screens without reaching a submit control", which names the symptom and
      // not one word of the cause.
      const advanceFrom = await screenSignature(page);
      await advance.click();
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
      await page.waitForTimeout(jitter(delay.afterScreenLoadMs));
      if ((await screenSignature(page)) === advanceFrom) {
        const complaint = await visibleComplaint(page);
        result.stopped_at =
          "pressed Continue and the same screen came back, so the form did not accept it" +
          (complaint === null ? "." : `: ${complaint}`);
        return result;
      }
    }

    result.stopped_at = `gave up after ${MAX_STEPS} screens without reaching a submit control`;
    return result;
  } catch (err: unknown) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    result.stopped_at = "failed with an error";
    return result;
  } finally {
    await page.close();
  }
}

/** Write the run record. A pipeline artefact — the dashboard reads it, never writes it. */
export async function writeRunRecord(syncRoot: string, result: DriveResult): Promise<string> {
  const path = join(syncRoot, "apply-runs", `${result.job_id}.json`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(result, null, 2), "utf8");
  return path;
}
