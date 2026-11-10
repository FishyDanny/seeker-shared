// Fill an employer's application form in a real browser, and stop.
//
// ## Why this exists, and why it stops
//
// Greenhouse and Lever publish their forms, so Seeker can read every question
// and answer most of them from the profile. Neither can be SUBMITTED by
// anything: measured on the live pages, Greenhouse serves an invisible
// reCAPTCHA and Lever serves hCaptcha. A programmatic POST needs a token those
// exist to withhold, and producing one means defeating the check. CLAUDE.md
// records that as a wall rather than a gap, and this file does not go near it.
//
// What was left was a person retyping answers Seeker already had. So: open the
// real form in a real window, put the answers in the boxes, and hand it over.
// The person reads what is there, answers anything left, satisfies whatever the
// employer's check asks of them, and presses send themselves.
//
// **Nothing here clicks submit, and nothing may be added that does.** Not a
// flag, not a "confirm" argument. The submit control is never located, so there
// is nothing for a later edit to accidentally reach for. That is the same
// structural argument `score.ts` makes about writing prose: being incapable is
// worth more than being careful.
//
// **Headed, always.** Same reason `seek-session.ts` records for signing in: this
// is a window a person is about to use. A headless run would fill a form nobody
// can see, on a machine with no screen, and leave it there.
//
// ## What it does not try to be
//
// It does not stealth anything. No user-agent forging, no timing that imitates
// typing, nothing aimed at how the employer's check decides. It fills fields the
// way a form filler does and the check decides whatever it decides. If a form
// refuses to be filled by anything but a human hand, that answer is respected.

import { chromium, type Browser, type Page } from "playwright";
import type { ApplyPlan, PlannedField } from "./types.js";

export interface PrefillResult {
  /** Fields whose control was found and filled. */
  filled: string[];
  /** Fields with an answer whose control could not be found on the page. */
  missing: string[];
  /** Fields the plan had no answer for. Left for the person, never guessed. */
  unanswered: string[];
  /** The window is still open and the person is using it. */
  open: boolean;
}

/**
 * Every selector worth trying for one field, strongest first.
 *
 * Both boards name their controls, which is what makes this possible at all —
 * `first_name` on Greenhouse, `urls[LinkedIn]` on Lever. The id and the
 * data-attribute forms are fallbacks for the same control under a different
 * build.
 */
function selectorsFor(fieldId: string): string[] {
  const escaped = fieldId.replace(/["\\]/g, "\\$&");
  return [
    `[name="${escaped}"]`,
    `#${CSS_ESCAPE(fieldId)}`,
    `[data-name="${escaped}"]`,
    `[id="${escaped}"]`,
  ];
}

/** Minimal CSS.escape, which is not available in every runtime this runs in. */
function CSS_ESCAPE(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

async function fillOne(page: Page, field: PlannedField): Promise<boolean> {
  const value = field.value;
  if (value === undefined || value === null || String(value).trim() === "") return false;
  const text = String(value);

  for (const selector of selectorsFor(field.field_id ?? "")) {
    const control = page.locator(selector).first();
    let present = false;
    try {
      present = (await control.count()) > 0;
    } catch {
      present = false;
    }
    if (!present) continue;

    try {
      if (field.input_type === "select" || field.input_type === "multiselect") {
        // By visible label, because the plan holds what the person would read
        // rather than the value attribute behind it. A label that is not one of
        // the options throws, and that is the right outcome: a wrong option
        // silently chosen is a false answer to an employer.
        await control.selectOption({ label: text }, { timeout: 5_000 });
      } else if (field.input_type === "attachment") {
        // Deliberately skipped. Attaching the right file is a decision about
        // which resume goes to this employer, and the person is standing at the
        // window — a wrong attachment is not recoverable once sent.
        return false;
      } else {
        await control.fill(text, { timeout: 5_000 });
      }
      return true;
    } catch {
      // Fall through to the next selector rather than reporting filled.
    }
  }
  return false;
}

/**
 * Open the form, fill what is answered, and leave the window to the person.
 *
 * Returns once the filling is done. The browser stays open: closing it would
 * throw away the thing this produced. The caller holds it until the person is
 * finished.
 */
export async function prefillForm(
  plan: ApplyPlan,
): Promise<PrefillResult & { close: () => Promise<void> }> {
  if (plan.source === "seek-dom") {
    throw new Error(
      "SEEK applications go through the sign-in this app already does, not through this.",
    );
  }
  if (plan.form_url === "") throw new Error("This plan has no form address to open.");

  const browser: Browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(plan.form_url, { waitUntil: "domcontentloaded", timeout: 60_000 });

  const filled: string[] = [];
  const missing: string[] = [];
  const unanswered: string[] = [];

  for (const field of plan.fields) {
    const hasAnswer =
      field.value !== undefined && field.value !== null && String(field.value).trim() !== "";
    if (!hasAnswer) {
      unanswered.push(field.question);
      continue;
    }
    if (await fillOne(page, field)) filled.push(field.question);
    else missing.push(field.question);
  }

  return {
    filled,
    missing,
    unanswered,
    open: true,
    close: async () => {
      await browser.close();
    },
  };
}
