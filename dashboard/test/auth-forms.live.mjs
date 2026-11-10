// The two screens a stranger sees first, in a real browser.
//
// The API tests prove the server takes an address. They cannot prove the form
// asks for one, that no username field survived, or that a password manager will
// offer the right thing -- and a broken signup screen on ship day is fatal in a
// way a broken endpoint is not, because nobody gets far enough to report it.

import { chromium } from "playwright";

const SITE = process.argv[2] ?? "https://seeker.example.com";
const exe = (process.env.SEEKER_CHROMIUM ?? "").trim();

const fails = [];
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    fails.push(name);
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const browser = await chromium.launch(exe === "" ? {} : { executablePath: exe });
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });

// --- sign in ------------------------------------------------------------------

await page.goto(`${SITE}/#/`);
await page.waitForTimeout(2000);

const signInText = await page.locator("body").innerText();
// Case-insensitive: the label is styled uppercase, so innerText reads
// "EMAIL ADDRESS". Asserting the cased form failed against a screen that was
// perfectly correct -- a test wrong in the direction that wastes an hour.
check("the sign-in screen asks for an email address", /email address/i.test(signInText));
check("and no longer says Username", !/username/i.test(signInText.split("If your account predates")[0]), signInText.slice(0, 200));
check(
  "with the compatibility note for older accounts",
  /predates this and has a username/i.test(signInText),
);
check(
  "the field is typed as an email, so a password manager offers the right thing",
  (await page.locator('input[autocomplete="email"]').count()) >= 1,
);
check(
  "and there is no username input left on the screen",
  (await page.locator('input[autocomplete="username"]').count()) === 0,
);

// --- register -----------------------------------------------------------------

const reg = page.locator("text=Create an account").first();
const canRegister = await reg.isVisible().catch(() => false);
check("registration is offered (the server says it is open)", canRegister);

if (canRegister) {
  await reg.click();
  await page.waitForTimeout(1800);
  const regText = await page.locator("body").innerText();

  check("the signup screen has no Username field", !/username/i.test(regText), regText.slice(0, 300));
  check("it asks for an email address", /Email/i.test(regText));
  check("a password", /Password/i.test(regText));
  check("their name", /Your name|What goes at the top/i.test(regText));
  check("and what kind of work, which seeds the search", /kind of work/i.test(regText));

  check(
    "there is no username input on it either",
    (await page.locator('input[autocomplete="username"]').count()) === 0,
  );

  // The presence assertion for the two absence checks above: a page that failed
  // to render at all has no username field either.
  check(
    "and the form really did render, so those absences mean something",
    (await page.locator('input[type="password"]').count()) >= 1,
    `${await page.locator('input[type="password"]').count()} password inputs`,
  );
}

await browser.close();
console.log("");
console.log(fails.length === 0 ? "  all good" : `  ${fails.length} FAILED`);
process.exitCode = fails.length === 0 ? 0 : 1;
