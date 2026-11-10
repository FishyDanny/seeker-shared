// Fill an Ashby or Workable application form in the person's own window, and
// stop.
//
// `prefill.ts` fills a form Seeker read in advance into a plan, which Greenhouse
// and Lever allow. Ashby and Workable do not: Ashby's apply page loads its form
// from an API its robots.txt closes, and Workable's jobs board shows the form
// only after Apply is pressed. Until 22 October 2026 their roles were an answer
// sheet to copy from. Danny asked to send many more of them, so this fills one
// at the person's click, in a window on their machine, from the page they
// opened. Four properties make that a person using a form filler rather than
// Seeker reading those forms:
//
// - **At the person's click, headed, in their own window.** Nothing reads one of
//   these forms on a timer or ahead of time, and nothing runs without a screen.
// - **Nothing is kept.** What the page shows is read, matched and typed, and
//   returned as counts. No plan is written to `apply-plans/`: a stored plan
//   would be the reading in advance CLAUDE.md forbids, and would turn the role
//   into a `prefill` the next time it was listed.
// - **No button is ever clicked, and nothing may be added that clicks one.**
//   Measured on Ashby's form: its Yes and No answers are `type=submit` buttons
//   inside the form, beside the Submit Application button. So only text boxes,
//   text areas, native selects and native radio inputs are touched. A question
//   asked with buttons is left for the person, as is every file upload, as
//   `prefill.ts` leaves them.
// - **The employer's check is never touched.** Controls whose name or id says
//   captcha, reCAPTCHA, Turnstile or hCaptcha are skipped before anything else.
// - **Only Ashby's and Workable's own pages, and only what is on screen.** The
//   window is the person's and they can browse anywhere in it, so a page on any
//   other host, or one that navigates mid-fill, is never typed into
//   (`isFillableUrl`), and a hidden or off-screen field is never read. Their
//   name, email, phone and letter go only where they can see them going.
//
// Every value comes from `matchField`, the matcher plans use, so a live form is
// answered by exactly the rules a read one is, refusals included. The one other
// thing typed is the role's own cover letter into a box labelled "Cover letter":
// a letter that already passed `land/cover-letters.ts` for this role.
//
// Measured once on each, 22 October 2026: Ashby labels its text fields with
// `label[for]`; Workable names every field through `aria-labelledby` and asks
// yes/no with native radios whose wrapper names the question. A form built
// differently reports its fields as left for the person, never as an error.

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { matchField } from "./match.js";
import type { ApplyAnswer, ApplyAnswerBank, ApplyAnswerKey, PlannedField } from "./types.js";

/** One control the in-page reader found and tagged. */
export interface LiveControl {
  /** The `data-seeker-live` value this run tagged it with. */
  handle: string;
  question: string;
  /** Its name or id attribute, which some matching rules read. */
  fieldId: string;
  inputType: "text" | "textarea" | "select" | "radio";
  options: string[];
  required: boolean;
}

export interface LiveFillResult {
  /** Questions typed or chosen. */
  filled: string[];
  /** Questions the profile does not answer. Left for the person, never guessed. */
  unanswered: string[];
  /** Questions with an answer whose control would not take it. */
  missing: string[];
  /** Whether an application form appeared before the wait ran out. */
  formFound: boolean;
  /** The window is still open and the person is using it. */
  open: boolean;
  close: () => Promise<void>;
}

/**
 * Runs inside the page. A string, not a function, so a bundler cannot rewrite
 * it (esbuild's name helpers do not exist in the page). It tags each control it
 * reads with `data-seeker-live` and returns what it found; it clicks nothing.
 */
export const READ_CONTROLS = String.raw`(() => {
  const SKIP = /captcha|turnstile|cf-chl/i;
  const text = (el) => (el && el.textContent ? el.textContent : "").replace(/\s+/g, " ").trim();
  // A field the person cannot see is never typed into: hidden or off-screen
  // inputs are how a page would collect what nobody meant to give it.
  const shown = (el) => {
    if (!el || el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > -window.scrollY;
  };
  const byIds = (ids) => ids.split(/\s+/).map((id) => text(document.getElementById(id))).filter(Boolean);
  const labelOf = (el) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = byIds(lb).join(" "); if (t) return t; }
    if (el.labels && el.labels.length > 0) { const t = Array.from(el.labels).map(text).join(" "); if (t) return t; }
    const aria = el.getAttribute("aria-label"); if (aria) return aria;
    const ph = el.getAttribute("placeholder"); if (ph && !/^type here/i.test(ph)) return ph;
    return el.getAttribute("name") || el.id || "";
  };
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (SKIP.test((el.getAttribute("name") || "") + " " + (el.id || ""))) continue;
    const tag = el.tagName.toLowerCase();
    const type = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : tag;
    if (["hidden", "submit", "button", "reset", "image", "file", "checkbox", "radio", "search", "password"].includes(type)) continue;
    if (el.disabled || el.readOnly || !shown(el)) continue;
    const kind = tag === "textarea" ? "textarea" : tag === "select" ? "select" : "text";
    const handle = "s" + n++;
    el.setAttribute("data-seeker-live", handle);
    out.push({
      handle, question: labelOf(el), fieldId: el.getAttribute("name") || el.id || "", inputType: kind,
      options: kind === "select" ? Array.from(el.options).map((o) => text(o)).filter(Boolean) : [],
      required: el.required || el.getAttribute("aria-required") === "true",
    });
  }
  const groups = new Map();
  for (const el of document.querySelectorAll("input[type=radio]")) {
    const name = el.getAttribute("name") || "";
    if (!name || SKIP.test(name + " " + (el.id || ""))) continue;
    // A styled radio hides its input and shows its label; one of them must be seen.
    if (!shown(el) && !shown(el.labels && el.labels[0])) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(el);
  }
  for (const [name, radios] of groups) {
    const options = radios.map((r) => (r.labels && r.labels.length ? text(r.labels[0]) : r.getAttribute("aria-label") || r.value || ""));
    let question = "";
    const fs = radios[0].closest("fieldset");
    if (fs) question = text(fs.querySelector("legend"));
    if (!question) {
      const rg = radios[0].closest("[role=radiogroup]");
      if (rg) question = rg.getAttribute("aria-label") || (rg.getAttribute("aria-labelledby") ? byIds(rg.getAttribute("aria-labelledby")).join(" ") : "");
    }
    for (let a = radios[0].parentElement, i = 0; !question && a && i < 3; a = a.parentElement, i++) {
      const lb = a.getAttribute("aria-labelledby");
      if (lb) question = byIds(lb).filter((t) => !options.includes(t)).join(" ");
    }
    if (!question) continue;
    const handle = "g" + n++;
    radios.forEach((r, i) => r.setAttribute("data-seeker-live", handle + "-" + i));
    out.push({ handle, question, fieldId: name, inputType: "radio", options, required: radios.some((r) => r.required) });
  }
  return out;
})()`;

/** True once the page holds an application form: an email box is on every one measured. */
const FORM_PRESENT = `document.querySelector("input[type=email], input[name*=email i]") !== null`;

/** The only hosts a live fill types into. */
const FORM_HOSTS = new Set(["jobs.ashbyhq.com", "jobs.workable.com", "apply.workable.com"]);

/**
 * Whether a page's address is one this may fill: https, on Ashby's or
 * Workable's own host. The window is the person's, and they can browse
 * anywhere in it; a redirect, a link they followed or a page another site
 * opened must never receive their name, email, phone or letter.
 */
export function isFillableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && FORM_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** A label as the matcher should read it: no required star, no "(Optional)", no icon fallback text. */
export function cleanLabel(raw: string): string {
  return raw
    .replace(/SVGs not supported by this browser\.?/gi, " ")
    .replace(/\bChoose file\b/gi, " ")
    .replace(/\((?:optional|required)\)/gi, " ")
    .replace(/\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const COVER_LETTER = /^cover letter$/i;

export interface PlannedLive {
  control: LiveControl;
  field: PlannedField;
}

/** Match each control the page showed against the bank, as a plan's fields are. */
export function planLiveControls(controls: LiveControl[], bank: ApplyAnswerBank, letter: string | null): PlannedLive[] {
  const lookup = new Map<ApplyAnswerKey, ApplyAnswer>();
  for (const answer of bank.answers) lookup.set(answer.key, answer);
  return controls.map((control) => {
    const question = cleanLabel(control.question);
    const base: PlannedField = {
      question,
      field_id: control.fieldId,
      input_type: control.inputType,
      required: control.required,
      options: control.options,
      answer_key: null,
    };
    if (control.inputType === "textarea" && COVER_LETTER.test(question) && letter !== null && letter.trim() !== "") {
      return { control, field: { ...base, value: letter } };
    }
    return { control, field: matchField(base, lookup, bank.domains) };
  });
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Type or choose one planned answer. Clicks no button; exported for its test. */
export async function fillControl(page: Page, planned: PlannedLive): Promise<boolean> {
  const value = planned.field.value ?? "";
  const { control } = planned;
  try {
    if (control.inputType === "radio") {
      const index = control.options.findIndex((o) => same(o, value));
      if (index < 0) return false;
      await page.locator(`[data-seeker-live="${control.handle}-${index}"]`).check({ force: true, timeout: 5_000 });
      return true;
    }
    const target = page.locator(`[data-seeker-live="${control.handle}"]`);
    if (control.inputType === "select") {
      // By visible label. A value that is not one of the options throws, and
      // that is right: a wrong option silently chosen is a false answer.
      await target.selectOption({ label: value }, { timeout: 5_000 });
      return true;
    }
    await target.fill(value, { timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/** Wait for an application form on any page of the window, or for the person to close it. */
async function waitForForm(context: BrowserContext, browser: Browser, waitMs: number): Promise<Page | null> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && browser.isConnected()) {
    for (const page of context.pages()) {
      if (page.isClosed() || !isFillableUrl(page.url())) continue;
      try {
        if ((await page.evaluate(FORM_PRESENT)) === true) return page;
      } catch {
        // A page mid-navigation; look again on the next pass.
      }
    }
    if (context.pages().every((p) => p.isClosed())) return null;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return null;
}

/**
 * Open the role, wait for its form (on Workable, after the person presses
 * Apply), fill what the profile answers, and leave the window to the person.
 */
export async function liveFill(
  url: string,
  bank: ApplyAnswerBank,
  letter: string | null,
  waitMs = 5 * 60_000,
): Promise<LiveFillResult> {
  if (!isFillableUrl(url)) {
    throw new Error("Only Ashby and Workable forms are filled this way, and this address is neither.");
  }
  const browser: Browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const close = async (): Promise<void> => {
    if (browser.isConnected()) await browser.close();
  };

  const formPage = await waitForForm(context, browser, waitMs);
  if (formPage === null) {
    return { filled: [], unanswered: [], missing: [], formFound: false, open: browser.isConnected(), close };
  }
  // The form renders field by field; a short settle keeps a late field from
  // being missed rather than reported.
  await formPage.waitForTimeout(1_500);
  // The address the form was found at. Every field is typed only while the page
  // is still there: if it navigates mid-fill, the rest is left unfilled.
  const formUrl = formPage.url();
  const stillThere = (): boolean => !formPage.isClosed() && formPage.url() === formUrl && isFillableUrl(formUrl);
  const controls = stillThere() ? ((await formPage.evaluate(READ_CONTROLS)) as LiveControl[]) : [];

  const filled: string[] = [];
  const unanswered: string[] = [];
  const missing: string[] = [];
  for (const planned of planLiveControls(controls, bank, letter)) {
    const value = planned.field.value;
    if (value === undefined || value.trim() === "") {
      unanswered.push(planned.field.question);
      continue;
    }
    if (stillThere() && (await fillControl(formPage, planned))) filled.push(planned.field.question);
    else missing.push(planned.field.question);
  }
  return { filled, unanswered, missing, formFound: true, open: true, close };
}
