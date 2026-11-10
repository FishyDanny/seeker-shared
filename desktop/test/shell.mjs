// The wizard, rendered and driven, without Electron.
//
// `static/shell.html` is the first thing anybody sees after installing this, and
// `dist/shell.js` is the only code that decides what it shows. Both can break in
// ways that leave a window that opens, paints, and does nothing — which is
// indistinguishable from a slow start.
//
// So this loads the real page in a real browser with `window.seeker` stubbed,
// walks the four steps the way a person does, and screenshots each. The stub is
// the preload bridge's exact surface: if a method is added to preload and not
// here, the walk fails on the step that calls it rather than passing over a
// bridge that does not exist.

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(join(HERE, "..", "static", "shell.html")).href;
const SHOTS = process.env.SHOTS ?? join(HERE, "..", "shots");

const fails = [];
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    fails.push(`${name}${extra ? ` — ${extra}` : ""}`);
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });

// The stub. Every call is recorded so the walk can assert the app was actually
// asked to do the thing, rather than only that a screen changed.
const calls = [];
await page.addInitScript(() => {
  window.__calls = [];
  const record = (name, args) => {
    window.__calls.push({ name, args });
  };
  window.seeker = {
    getSettings: async () => {
      record("getSettings", []);
      return {
        server: "",
        profile: "",
        dailyAt: "07:30",
        lastRunAt: "",
        setupDone: false,
        hasToken: false,
      };
    },
    saveSettings: async (patch) => {
      record("saveSettings", [patch]);
      return {
        server: "https://seeker.example",
        profile: patch.profile ?? "danny",
        dailyAt: patch.dailyAt ?? "07:30",
        lastRunAt: "",
        setupDone: patch.setupDone === true,
        hasToken: true,
      };
    },
    openSite: async (server) => {
      record("openSite", [server]);
      return { ok: true };
    },
    showSite: async (visible) => {
      record("showSite", [visible]);
      return true;
    },
    connect: async () => {
      record("connect", []);
      return { ok: true, profiles: ["danny", "friend"] };
    },
    browsersStatus: async () => {
      record("browsersStatus", []);
      return { present: window.__browserPresent === true };
    },
    downloadBrowser: async () => {
      record("downloadBrowser", []);
      window.__browserPresent = true;
      return { ok: true };
    },
    runNow: async () => {
      record("runNow", []);
      return { ok: true };
    },
    seekStatus: async () => {
      record("seekStatus", []);
      return { present: window.__seekPresent === true };
    },
    connectSeek: async () => {
      record("connectSeek", []);
      window.__seekPresent = true;
      return { ok: true };
    },
    applyNow: async () => {
      record("applyNow", []);
      return { ok: true };
    },
    // Present because preload has them. The stub is meant to be the bridge's
    // exact surface, and these two were missing -- the walk reached them only
    // after an earlier failure was fixed, which is how a stub drifts.
    handovers: async () => {
      record("handovers", []);
      return { ok: true, rows: [] };
    },
    fillIn: async (jobId) => {
      record("fillIn", [jobId]);
      return { ok: true, filled: 0, outstanding: 0 };
    },
    openSettings: async () => {
      record("openSettings", []);
      return { ok: true };
    },
    mailStatus: async () => {
      record("mailStatus", []);
      return {
        installed: window.__mailInstalled === true,
        connected: window.__mailConnected === true,
        address: window.__mailConnected === true ? "someone@gmail.com" : null,
      };
    },
    installMail: async () => {
      record("installMail", []);
      window.__mailInstalled = true;
      return { ok: true };
    },
    connectMail: async (address, appPassword) => {
      // The password is recorded so the assertion below can prove it never
      // reached any other call. It is the whole point of typing it here.
      record("connectMail", [address, appPassword]);
      window.__mailConnected = true;
      return { ok: true, address };
    },
    disconnectMail: async () => ({ ok: true }),
    openGoogleAppPasswords: async () => {
      record("openGoogleAppPasswords", []);
      return { ok: true };
    },
    runState: async () => ({ running: false }),
    reset: async () => ({ ok: false }),
    onRunEvent: () => undefined,
    onBrowserProgress: () => undefined,
    onMailProgress: () => undefined,
    onSettings: () => undefined,
  };
});

await page.goto(PAGE);
await page.waitForTimeout(400);

const errors = [];
page.on("pageerror", (err) => errors.push(err.message));

// --- step 1: what to set up --------------------------------------------------
//
// This screen asked for the dashboard address until 26 August 2026. That was
// one question too many for the first thing somebody sees: they had just
// downloaded the app from that address, so it was asking for the address they
// had used to get the app. It is baked in now.
check("the first screen is visible", await page.locator("#step0").isVisible());
const firstScreen = await page.locator("#step0").innerText();
check(
  "and does not ask where the dashboard is",
  !/where is your dashboard|https:\/\/seeker\.example/i.test(firstScreen),
  firstScreen,
);
check(
  "and does not open with jargon",
  !/USER\.md|search\.json|npm |token|profile slug/i.test(firstScreen),
  firstScreen,
);
// Both optional components are offered, ticked, and say they are recommended.
// A default of off would mean the ordinary install produces an app that cannot
// search, which is the one outcome nobody wants and nobody would choose.
check(
  "it offers the browser and the mail reader",
  (await page.locator("#wantBrowser").isChecked()) && (await page.locator("#wantMail").isChecked()),
);
check("and says both are recommended", /recommended/i.test(firstScreen), firstScreen);
await page.screenshot({ path: join(SHOTS, "01-setup.png") });

await page.click("#startSetup");
await page.waitForTimeout(300);

// --- step 2: sign in ---------------------------------------------------------
// The glitch, as an invariant.
//
// The website is a native view laid over this page below a 92px strip. So the
// wizard being visible at full height while the site is shown puts the wizard
// underneath the dashboard, with only a band of step dots poking out above it --
// which is what somebody sent in as "a weird glitch where a header usually is".
// Two interfaces at once, neither wrong on its own.
//
// Either the wizard owns the window and the site is hidden, or the site is shown
// and the wizard has shrunk to the strip the site does not cover. Never both at
// full height.
async function sitePolicy() {
  const shown = await page.evaluate(() => {
    const calls = window.__calls.filter((c) => c.name === "showSite");
    return calls.length === 0 ? null : calls[calls.length - 1].args[0] === true;
  });
  const cls = await page.locator("#wizard").getAttribute("class");
  return { shown, on: (cls ?? "").includes("on"), compact: (cls ?? "").includes("compact") };
}

const atSignIn = await sitePolicy();
check(
  "on the sign-in step the site is shown and the wizard is only the strip",
  atSignIn.shown === true && atSignIn.on && atSignIn.compact,
  JSON.stringify(atSignIn),
);

check("it moves to signing in", await page.locator("#step1").isVisible());
check(
  "and the site is shown for it, since that is where they sign in",
  await page.evaluate(() => window.__calls.some((c) => c.name === "showSite" && c.args[0] === true)),
);
check(
  "it says plainly that the app never sees the password",
  /never sees your password/i.test(await page.locator("#step1").innerText()),
);
await page.screenshot({ path: join(SHOTS, "02-signin.png") });

await page.click("#connect");
await page.waitForTimeout(300);

// --- step 3: profile and browser --------------------------------------------
const atChoose = await sitePolicy();
// The presence assertion for the pair: the step before said shown === true, so
// a stub that always answered false would have failed there rather than making
// this one hold for free.
check(
  "and off it, the wizard has the window to itself",
  atChoose.shown === false && atChoose.on && !atChoose.compact,
  JSON.stringify(atChoose),
);

check("it moves to choosing a search", await page.locator("#step2").isVisible());
check(
  "both profiles are offered",
  (await page.locator("#profile option").count()) === 2,
  String(await page.locator("#profile option").count()),
);
check(
  "Continue is blocked until there is a browser to search with",
  await page.locator("#toSchedule").isDisabled(),
);
check(
  "and the browser download says how big it is before asking",
  /150 MB/.test(await page.locator("#step2").innerText()),
  await page.locator("#step2").innerText(),
);
await page.screenshot({ path: join(SHOTS, "03-setup.png") });

await page.click("#getBrowser");
await page.waitForTimeout(400);
check("once it is downloaded, Continue opens up", !(await page.locator("#toSchedule").isDisabled()));

// --- the mailbox, and the password that must not travel ----------------------
//
// The app password is typed on this screen and written to this computer.
// server/src/gmail.ts rules out collecting other people's mailbox passwords
// because that meant storing them on a machine somebody else administers; the
// assertion below is the mechanical half of that promise.
await page.evaluate(() => {
  window.__calls.length = 0;
});
await page.locator("#mailForm").waitFor({ state: "visible" });
await page.fill("#mailAddress", "someone@gmail.com");
await page.fill("#mailPassword", "abcd efgh ijkl mnop");
await page.click("#mailConnect");
await page.waitForTimeout(300);

check(
  "connecting a mailbox reaches the app",
  await page.evaluate(() => window.__calls.some((c) => c.name === "connectMail")),
  await page.evaluate(() => JSON.stringify(window.__calls.map((c) => c.name))),
);
// The presence assertion above is what stops this one being vacuous: with no
// connectMail call at all, "the password went nowhere else" holds trivially.
check(
  "and the password reaches nothing else",
  await page.evaluate(() =>
    window.__calls
      .filter((c) => c.name !== "connectMail")
      .every((c) => !JSON.stringify(c.args ?? []).includes("abcdefghijklmnop")),
  ),
  await page.evaluate(() => JSON.stringify(window.__calls)),
);
check(
  "the spaces Google shows are accepted rather than rejected",
  await page.evaluate(() =>
    window.__calls.some((c) => c.name === "connectMail" && String(c.args[1]).includes(" ")),
  ),
);
check(
  "and the 16 letters are not left sitting in the form",
  (await page.locator("#mailPassword").inputValue()) === "",
);
await page.screenshot({ path: join(SHOTS, "03-mail.png") });

await page.click("#toSchedule");
await page.waitForTimeout(300);

// --- step 4: schedule --------------------------------------------------------
check("it moves to the schedule", await page.locator("#step3").isVisible());
check(
  "the chosen profile was saved before moving on",
  await page.evaluate(() =>
    window.__calls.some((c) => c.name === "saveSettings" && typeof c.args[0].profile === "string"),
  ),
);
await page.screenshot({ path: join(SHOTS, "04-schedule.png") });

await page.click("#finish");
await page.waitForTimeout(400);

// --- done --------------------------------------------------------------------
check("the wizard closes", !(await page.locator("#wizard").evaluate((n) => n.classList.contains("on"))));
check(
  "setup is recorded as finished, so it does not ask again",
  await page.evaluate(() => window.__calls.some((c) => c.name === "saveSettings" && c.args[0].setupDone === true)),
);
const status = await page.locator("#statusLine").innerText();
check(
  "and a machine that has never run says so, rather than showing a blank",
  /has not looked for jobs yet/.test(status),
  status,
);
await page.screenshot({ path: join(SHOTS, "05-ready.png") });

// --- applying ----------------------------------------------------------------
//
// The panel exists so a button that cannot work is never the thing somebody
// presses. So what is asserted is the ORDER: with no SEEK sign-in there is no
// Apply button at all, and it appears only once signing in has happened.
await page.click("#applyBtn");
await page.waitForTimeout(300);

check("the applying panel opens", await page.locator("#applying").isVisible());
check(
  "with no SEEK sign-in, there is no Apply button to press",
  await page.locator("#applyRow").isHidden(),
);
check(
  "and it offers the one thing that can be fixed from here",
  await page.locator("#seekRow").isVisible(),
);
check(
  "which says the app never sees the sign-in",
  /never sees it/i.test(await page.locator("#seekRow").innerText()),
  await page.locator("#seekRow").innerText(),
);
await page.screenshot({ path: join(SHOTS, "06-applying-blocked.png") });

await page.click("#seekBtn");
await page.waitForTimeout(500);

check("once signed in, Apply appears", await page.locator("#applyRow").isVisible());
check("and the SEEK prompt goes away", await page.locator("#seekRow").isHidden());
check(
  "the panel is honest that the website's limits decide what is sent",
  /limits you set on the website/i.test(await page.locator("#applyState").innerText()),
  await page.locator("#applyState").innerText(),
);
await page.screenshot({ path: join(SHOTS, "07-applying-ready.png") });

await page.click("#applyNow");
await page.waitForTimeout(300);
check(
  "pressing it asks the app to apply",
  await page.evaluate(() => window.__calls.some((c) => c.name === "applyNow")),
);

check("nothing threw while walking through it", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(`\nshots in ${SHOTS}`);
console.log("\n================ PROBLEMS ================");
console.log(fails.length ? fails.map((f) => `  ${f}`).join("\n") : "  none");
process.exit(fails.length ? 1 : 0);
