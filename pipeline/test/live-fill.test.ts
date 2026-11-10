/**
 * The live filler for Ashby and Workable forms (apply/live-fill.ts).
 *
 * The page markup below copies what one form of each showed on 22 October 2026:
 * Ashby's `label[for]` text fields, its Yes/No answers as `type=submit` buttons
 * and its reCAPTCHA response box; Workable's `aria-labelledby` fields with "*"
 * and "(Optional)" in the visible label, and its native radios whose wrapper
 * names the question. Read in headless Chromium, because the reader runs in a
 * page; a browser that will not launch fails this test rather than skipping it.
 */

import { chromium } from "playwright";
import { cleanLabel, fillControl, isFillableUrl, planLiveControls, READ_CONTROLS, type LiveControl } from "../src/apply/live-fill.js";
import type { ApplyAnswer, ApplyAnswerBank, ApplyAnswerKey } from "../src/apply/types.js";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const ASHBY = `
<form>
  <div><label for="_systemfield_name">Name</label><input id="_systemfield_name" name="_systemfield_name" type="text" placeholder="Type here..." required></div>
  <div><label for="_systemfield_email">Email</label><input id="_systemfield_email" name="_systemfield_email" type="email" required></div>
  <div><label for="ph">Phone</label><input id="ph" name="5ec2d4ea" type="tel" required></div>
  <div class="_fieldEntry"><label for="487fe224">Days in office</label>
    <div class="_yesno"><button type="submit">Yes</button><button type="submit">No</button></div>
    <input type="checkbox" name="487fe224" style="display:none">
  </div>
  <div><label for="_systemfield_resume">CV</label><input id="_systemfield_resume" type="file"></div>
  <div><label for="why">Why Marloo?</label><textarea id="why" name="35b6950d" placeholder="Type here..." required></textarea></div>
  <textarea id="g-recaptcha-response-100000" name="g-recaptcha-response"></textarea>
  <button type="submit">Submit Application</button>
</form>`;

const WORKABLE = `
<form>
  <span id="l-first">First name</span><label for="firstname">*First name</label>
  <input id="firstname" name="firstname" type="text" aria-labelledby="l-first" required>
  <span id="l-email">Email</span><label for="email">*Email</label>
  <input id="email" name="email" type="email" aria-labelledby="l-email" required>
  <span id="l-notice">Notice Period</span><label for="CA_22450">Notice Period (Optional)</label>
  <textarea id="CA_22450" name="CA_22450" aria-labelledby="l-notice"></textarea>
  <span id="l-cover">Cover letter</span><label for="cover_letter">Cover letter (Optional)</label>
  <textarea id="cover_letter" name="cover_letter" aria-labelledby="l-cover"></textarea>
  <span id="q-spons">Sponsorship Required?</span>
  <div role="radio" id="wrapper_a" aria-labelledby="q-spons o-yes"><input type="radio" name="CA_22451" id="a"><label id="o-yes" for="a">YES</label></div>
  <div role="radio" id="wrapper_b" aria-labelledby="q-spons o-no"><input type="radio" name="CA_22451" id="b"><label id="o-no" for="b">NO</label></div>
</form>`;

const bank: ApplyAnswerBank = {
  slug: "test",
  answers: (
    [
      ["full_name", "Sam Example"],
      ["first_name", "Sam"],
      ["email", "operator@example.com"],
      ["phone", "0400 000 000"],
      ["notice_period", "Available to start immediately"],
      ["availability", "Available to start immediately"],
      ["work_rights", "Australian citizen (no sponsorship required)."],
    ] as [ApplyAnswerKey, string][]
  ).map(([key, value]) => ({ key, label: key, state: "answered", source: "source-of-truth", value }) as ApplyAnswer),
  domains: [],
} as unknown as ApplyAnswerBank;

console.log("labels as the matcher reads them");
check("the required star goes", cleanLabel("*First name"), "First name");
check("Optional goes", cleanLabel("Notice Period (Optional)"), "Notice Period");
check("Workable's icon fallback text goes", cleanLabel("Address (Optional)SVGs not supported by this browser."), "Address");

console.log("only Ashby's and Workable's own pages are filled");
check("an Ashby application page", isFillableUrl("https://jobs.ashbyhq.com/marloo/8a88/application"), true);
check("a Workable posting", isFillableUrl("https://jobs.workable.com/view/abc/role"), true);
check("Workable's apply host", isFillableUrl("https://apply.workable.com/acme/j/123/apply/"), true);
check("plain http is not", isFillableUrl("http://jobs.ashbyhq.com/a/b"), false);
check("a lookalike host is not", isFillableUrl("https://jobs.ashbyhq.com.evil.example/a"), false);
check("any other site is not", isFillableUrl("https://example.com/apply"), false);
check("about:blank is not", isFillableUrl("about:blank"), false);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();

  console.log("Ashby, as measured");
  await page.setContent(ASHBY);
  const ashby = (await page.evaluate(READ_CONTROLS)) as LiveControl[];
  check("reads the text fields by their labels", ashby.map((c) => c.question), ["Name", "Email", "Phone", "Why Marloo?"]);
  check("never reads the reCAPTCHA box", ashby.some((c) => /captcha/i.test(c.fieldId)), false);
  check("never reads a file input", ashby.some((c) => c.question === "CV"), false);
  check("a yes/no asked with buttons is not a control it fills", ashby.some((c) => c.question === "Days in office"), false);
  const ashbyPlan = planLiveControls(ashby, bank, "Dear Hiring Manager,");
  check("Name takes the full name", ashbyPlan.find((p) => p.field.question === "Name")?.field.value, "Sam Example");
  check("Email takes the email", ashbyPlan.find((p) => p.field.question === "Email")?.field.value, "operator@example.com");
  check("a motivation essay is left for the person", ashbyPlan.find((p) => p.field.question === "Why Marloo?")?.field.value, undefined);

  console.log("Workable, as measured");
  await page.setContent(WORKABLE);
  const workable = (await page.evaluate(READ_CONTROLS)) as LiveControl[];
  check(
    "reads names through aria-labelledby",
    workable.map((c) => c.question),
    ["First name", "Email", "Notice Period", "Cover letter", "Sponsorship Required?"],
  );
  const radio = workable.find((c) => c.inputType === "radio");
  check("a radio group carries its options", radio?.options, ["YES", "NO"]);
  const letter = "Dear Hiring Manager,\n\nI am applying for the role.\n\nKind regards,\nSam Example";
  const workablePlan = planLiveControls(workable, bank, letter);
  check("notice period says immediately", workablePlan.find((p) => p.field.question === "Notice Period")?.field.value, "Available to start immediately");
  check("the cover letter box takes the role's letter", workablePlan.find((p) => p.field.question === "Cover letter")?.field.value, letter);
  check("no letter means the box is left", planLiveControls(workable, bank, null).find((p) => p.field.question === "Cover letter")?.field.value, undefined);
  check("sponsorship is answered No for a citizen", workablePlan.find((p) => p.field.question === "Sponsorship Required?")?.field.value, "NO");

  console.log("filling Workable's form submits nothing");
  await page.evaluate(`window.__submitted = false; document.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); window.__submitted = true; })`);
  let typed = 0;
  for (const planned of workablePlan) if (planned.field.value !== undefined && (await fillControl(page, planned))) typed += 1;
  check("every answered field took its answer", typed, workablePlan.filter((p) => p.field.value !== undefined).length);
  check("the first name box holds the name", await page.inputValue("#firstname"), "Sam");
  check("the letter box holds the letter", await page.inputValue("#cover_letter"), letter);
  check("the NO radio is chosen", await page.isChecked("#b"), true);
  check("the form was never submitted", await page.evaluate("window.__submitted"), false);

  console.log("a field the person cannot see is never read");
  await page.setContent(`
    <form>
      <label for="vis">Phone</label><input id="vis" name="phone" type="tel">
      <label for="gone">Email</label><input id="gone" name="email2" type="email" style="display:none">
      <label for="away">Mobile</label><input id="away" name="mobile" type="tel" style="position:absolute;left:-9999px">
      <label for="tiny">Address</label><input id="tiny" name="address" type="text" style="width:0;height:0;border:0;padding:0">
      <label for="unseen">Last name</label><input id="unseen" name="lastname" type="text" style="visibility:hidden">
      <div style="display:none"><input type="radio" name="q" id="r1"><label for="r1">Yes</label></div>
    </form>`);
  const seen = (await page.evaluate(READ_CONTROLS)) as LiveControl[];
  check("only the visible field is read", seen.map((c) => c.question), ["Phone"]);

  console.log("tagging is the only change the reader makes");
  await page.setContent(ASHBY);
  await page.evaluate(READ_CONTROLS);
  check("no field was given a value", await page.evaluate(`Array.from(document.querySelectorAll("input:not([type=file]):not([type=checkbox]), textarea")).every((e) => e.value === "")`), true);
} finally {
  await browser.close();
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
