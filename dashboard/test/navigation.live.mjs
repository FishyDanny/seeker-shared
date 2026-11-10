// The rail and the account menu, driven against the live site in a real browser.
//
// Run:  SEEKER_TEST_USER=... SEEKER_TEST_PASS=... node dashboard/test/navigation.live.mjs
//
// It needs a real account because everything here is behind a session, and it
// needs a browser because every one of these defects rendered a page. That is
// the point: none of them produced an error anywhere. "Account settings" went
// to the jobs board because `hrefFor` had no case for it and fell through to
// the board; Legal replaced the whole application with a bare document. Both
// navigated, both painted, and neither logged anything.
//
// Two traps it hit while being written, kept as comments below because both
// produce confident wrong answers rather than failures: the phone strip is in
// the DOM at every width, so a text match that ignores visibility reads a menu
// nobody can see; and a newly made account is met by the onboarding overlay,
// which swallows every click until it is dismissed.
//
// Each one is a thing that "worked" in the sense that a page rendered, which is
// why none of them showed up as an error anywhere: Account settings navigated
// to the board, and Legal navigated to a document with no rail on it.

import { chromium } from "playwright";

const SITE = process.env.SEEKER_TEST_SITE ?? "https://seeker.example.com";
const USER = process.env.SEEKER_TEST_USER ?? "testuser";
const PASS = process.env.SEEKER_TEST_PASS ?? "";

const fails = [];
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    fails.push(name);
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

await page.goto(`${SITE}/#/`);
await page.waitForTimeout(1500);

// Sign in the way a person does.
await page.fill('input[autocomplete="username"]', USER);
await page.fill('input[autocomplete="current-password"]', PASS);
await page.click('button[type="submit"]');
await page.waitForTimeout(3000);

// A newly made account is met by the onboarding tour, which is a full-screen
// overlay. It has to go before anything in the rail can be clicked -- and it is
// worth saying that this check found it by being blocked rather than by anybody
// predicting it.
const tour = page.locator('div[class*="fixed"][class*="inset-0"]').first();
if (await tour.isVisible().catch(() => false)) {
  await tour.getByText("Skip", { exact: true }).click();
  await page.waitForTimeout(1200);
}

const rail = page.locator("nav").first();
check("signed in and the rail is showing", await rail.isVisible());

/** Only what a person can actually see. The phone strip is in the DOM at every
    width, so a text match that ignores visibility reads the wrong menu -- which
    is how the first run of this reported entries that were not on screen. */
/** Click the one a person could actually click. The phone strip is in the DOM
    at every width, so an unfiltered match reaches an element nobody can see. */
async function clickNav(label) {
  for (const el of await rail.locator("a, button").all()) {
    if (!(await el.isVisible())) continue;
    if ((await el.innerText()).split(/\r?\n/)[0].trim() === label) {
      await el.click();
      await page.waitForTimeout(1500);
      return true;
    }
  }
  throw new Error(`nothing visible in the rail says "${label}"`);
}

async function visibleNav() {
  const out = [];
  for (const el of await rail.locator("a, button").all()) {
    if (await el.isVisible()) out.push((await el.innerText()).split(/\r?\n/)[0].trim());
  }
  return out;
}

// --- 1. Legal is not a rail entry -------------------------------------------
const railText = await rail.innerText();
check("the rail no longer has its own Legal entry", !/^Legal$/m.test(railText), railText.replace(/\n/g, " | "));
check("and the ordinary destinations are still there", /Jobs/.test(railText) && /Get the app/.test(railText));

// --- 2. the account menu, and Legal second-last -----------------------------
// The rail is remounted on every navigation, so the menu closes behind you.
// Opening it is therefore something this has to do each time rather than once,
// and it asserts it actually opened -- a click that silently did nothing would
// otherwise surface as "the rail has no Legal in it", which is the opposite of
// what would have happened.
const openMenu = async () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const items = await visibleNav();
    if (items.includes("Sign out")) return;
    await rail.locator("button", { hasText: USER }).first().click();
    await page.waitForTimeout(700);
  }
  throw new Error(`the account menu did not open: ${JSON.stringify(await visibleNav())}`);
};
await openMenu();

const menuItems = (await visibleNav()).filter((t) =>
  ["Account settings", "Legal", "Sign out"].includes(t),
);
check(
  "the menu holds Account settings, Legal, Sign out in that order",
  JSON.stringify(menuItems) === JSON.stringify(["Account settings", "Legal", "Sign out"]),
  JSON.stringify(menuItems),
);
check("so Legal is second to last", menuItems[menuItems.length - 2] === "Legal", JSON.stringify(menuItems));

// --- 3. Account settings actually reaches the account page ------------------
await clickNav("Account settings");
await page.waitForTimeout(1500);
check(
  "Account settings goes to the account page, not the board",
  page.url().includes("#/account"),
  page.url(),
);
// Read from the whole page rather than the first h1, which is the shell's own
// heading and belongs to the layout rather than to this page.
const accountText = await page.locator("main, body").first().innerText();
check(
  "and it is the account page",
  /Your account/.test(accountText),
  accountText.split(/\r?\n/).slice(0, 3).join(" | "),
);
check(
  "with the things it is meant to hold",
  /Your name/.test(await page.locator("body").innerText()) &&
    /Two-step sign-in/.test(await page.locator("body").innerText()),
);

// --- 4. Legal keeps the rail ------------------------------------------------
await openMenu();
await clickNav("Legal");
await page.waitForTimeout(1500);
check("Legal opens the legal page", page.url().includes("#/terms"), page.url());
check("and the rail is still there", await page.locator("nav").first().isVisible());
check(
  "with both documents reachable from it",
  /Terms of use/.test(await page.locator("body").innerText()) &&
    /Privacy notice/.test(await page.locator("body").innerText()),
);

// The privacy half too, since it is a separate route through the same change.
await page.click("text=Privacy notice");
await page.waitForTimeout(1200);
check("the privacy half keeps the rail as well", await page.locator("nav").first().isVisible());

// --- 5. Get the app keeps the rail ------------------------------------------
await clickNav("Get the app");
await page.waitForTimeout(1500);
check("Get the app opens the download page", page.url().includes("#/download"), page.url());
check("and the rail is still there", await page.locator("nav").first().isVisible());

// The presence assertion for the rail checks above: a locator that matched
// something invisible-but-present on every page would pass them all. Signing
// out must remove it.
await openMenu();
await clickNav("Sign out");
await page.waitForTimeout(2000);
check(
  "and signing out removes the rail, so those checks meant something",
  !(await page.locator("nav").first().isVisible().catch(() => false)),
);

await browser.close();
console.log("");
console.log(fails.length === 0 ? "  all good" : `  ${fails.length} FAILED`);
process.exitCode = fails.length === 0 ? 0 : 1;
