// The consent flow as a person does it: read, agree, type, on.
//
// The API tests establish the server refuses correctly. They cannot establish
// that the controls exist, appear in the right order, or say the right thing --
// and the whole point of this change is that somebody is told what they are
// agreeing to before they agree to it.

import { chromium } from "playwright";

//   node dashboard/test/consent.live.mjs <base-url> <username> <password>
//
// Run it against a THROWAWAY account. It turns applying on, which on an account
// with a SEEK session and roles above the floor is a live instruction to apply.
const [, , SITE, USER, PASS] = process.argv;
if (!SITE || !USER || !PASS) {
  console.error("usage: consent.live.mjs <base-url> <username> <password>");
  process.exit(2);
}
const PHRASE = "send applications without asking me";

const fails = [];
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    fails.push(name);
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

// SEEKER_CHROMIUM is an escape hatch, not the normal path. A workspace whose
// playwright is older than any browser on the machine goes looking for a build
// that was never downloaded, and the fix is either `npx playwright install` or
// pointing at one that exists -- rather than pulling another 150 MB.
const exe = (process.env.SEEKER_CHROMIUM ?? "").trim();
const browser = await chromium.launch(exe === "" ? {} : { executablePath: exe });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });

await page.goto(`${SITE}/#/`);
await page.waitForTimeout(1500);
await page.fill('input[type="email"], input[autocomplete="username"]', USER);
await page.fill('input[autocomplete="current-password"]', PASS);
await page.click('button[type="submit"]');
await page.waitForTimeout(3000);

// The onboarding overlay swallows clicks; skip it if it is there.
const skip = page.locator("text=Skip").first();
if (await skip.isVisible().catch(() => false)) {
  await skip.click();
  await page.waitForTimeout(800);
}

await page.goto(`${SITE}/#/settings?profile=${USER}`);
await page.waitForTimeout(3000);

const body = () => page.locator("body").innerText();

// --- the starting state ------------------------------------------------------

check("the Applying card is on the page for a non-admin", /Applying/.test(await body()));
check(
  "and it says nothing is sent automatically",
  /Unattended applications are off/.test(await body()),
);
check(
  "with the agreement named as what is missing",
  /read what it means and agree to it|withdrew your agreement/i.test(await body()),
);

// The phrase box must NOT be reachable yet. This is the ordering claim.
const boxBefore = page.locator(`input[placeholder="${PHRASE}"]`);
check(
  "the confirmation box is not offered before agreeing",
  (await boxBefore.count()) === 0,
  `${await boxBefore.count()} found`,
);

// --- read it -----------------------------------------------------------------

await page.click("text=Read what it means");
await page.waitForTimeout(900);
const shown = await body();
check("the wording opens", /WHAT IT WILL DO/.test(shown));
check("it names what cannot be undone", /cannot be undone/i.test(shown));
check("it discloses the SEEK terms", /terms prohibit automated applications/i.test(shown));
check("it says what will stop it", /WHAT WILL STOP IT/.test(shown));
check("and how to withdraw", /YOU CAN WITHDRAW THIS/.test(shown));
check("with a version on it", /Version 2026-/.test(shown));

// --- agree -------------------------------------------------------------------

await page.click("text=I have read this and I agree");
await page.waitForTimeout(2500);
const afterAgree = await body();
check("agreeing records the date", /You agreed to this on \d{4}-\d{2}-\d{2}/.test(afterAgree), afterAgree.slice(0, 0));
check(
  "and agreeing alone does NOT switch applying on",
  /Unattended applications are off/.test(afterAgree),
);

// --- now the phrase ----------------------------------------------------------

const box = page.locator(`input[placeholder="${PHRASE}"]`);
check("the confirmation box is offered now", (await box.count()) === 1);

const turnOn = page.locator('button:has-text("Turn on")');
check("and Turn on is disabled until the phrase matches", await turnOn.isDisabled());
await box.fill("send applications");
await page.waitForTimeout(300);
check("still disabled on a near miss", await turnOn.isDisabled());
await box.fill(PHRASE);
await page.waitForTimeout(300);
check("enabled on the exact phrase", !(await turnOn.isDisabled()));

await turnOn.click();
await page.waitForTimeout(2500);
check("applying is now on", /Unattended applications are ON/.test(await body()));

// --- withdraw ----------------------------------------------------------------
//
// Reachable from the on state? No -- deliberately. On is "Turn off" only, and
// withdrawing is offered once applying is off, so the destructive-looking control
// is not beside the one somebody uses in a hurry.
await page.click('button:has-text("Turn off")');
await page.waitForTimeout(2500);
check("turning off works", /Unattended applications are off/.test(await body()));
check("and the agreement is still on file", /You agreed to this on/.test(await body()));

await page.click("text=Withdraw my agreement");
await page.waitForTimeout(2500);
const afterWithdraw = await body();
check("withdrawing says so with a date", /You withdrew your agreement on \d{4}-\d{2}-\d{2}/.test(afterWithdraw));
check(
  "and the phrase box is gone again",
  (await page.locator(`input[placeholder="${PHRASE}"]`).count()) === 0,
);

await browser.close();
console.log("");
console.log(fails.length === 0 ? "  all good" : `  ${fails.length} FAILED`);
process.exitCode = fails.length === 0 ? 0 : 1;
