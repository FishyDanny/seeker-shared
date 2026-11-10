// The reset-code path, driven the way a person drives it: an administrator
// mints a code on the Accounts table, and the account holder redeems it on the
// sign-in screen and chooses their own password.
//
// Two browser contexts, because that is two people. A single context would have
// tested the same session doing both, which is not the thing.
import { chromium } from "playwright";
const BASE = process.env.BASE ?? "http://127.0.0.1:4455";
const ADMIN = { u: "visualcheck", p: "throwaway-visual-check-passphrase" };
const fails = [];

const b = await chromium.launch();

/**
 * Get past the welcome, the way a person does.
 *
 * Every fixture account here is brand new, so it is greeted -- which is the
 * behaviour the visual suite asserts. It is a modal overlay, so anything below
 * it is unclickable until this runs, and a suite that did not know about it
 * fails with a thirty-second timeout on an element that is right there.
 */
async function dismissWelcome(page) {
  const skip = page.getByRole("button", { name: /^Skip$/ });
  if ((await skip.count()) > 0) {
    await skip.first().click();
    await page.waitForTimeout(600);
  }
}

async function signIn(page, username, password) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  await page.fill('input[type="email"], input[type="text"]', username);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(2500);
  await dismissWelcome(page);
  return await page.evaluate(() => document.body.innerText);
}

// --- the administrator ------------------------------------------------------
const admin = await (await b.newContext()).newPage();
await signIn(admin, ADMIN.u, ADMIN.p);
// The Accounts table moved to #/admin. Setup is now only about filling in
// your own record; everybody's email address does not belong on it.
await admin.goto(BASE + "/#/admin", { waitUntil: "domcontentloaded" });
await admin.waitForTimeout(2500);
await dismissWelcome(admin);

// Make a second account to reset, so the test never touches the one it signed in
// with — an administrator resetting themselves would prove less and could lock
// the run out of its own fixture.
const addBtns = await admin.getByRole("button", { name: /add|new account|create/i }).count();
let target = "resetme";
const rowText = await admin.evaluate(() => document.body.innerText);
if (!rowText.includes(target)) {
  // Created through the API with the admin's own cookies, because the form for
  // it is a different screen and this test is about the code, not the form.
  const made = await admin.evaluate(async (name) => {
    const res = await fetch("/api/admin/users", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: name,
        display_name: "Reset Me",
        password: "first-password-for-the-test",
        profiles: [],
      }),
    });
    return res.status;
  }, target);
  if (made >= 400) fails.push(`could not create the target account: HTTP ${made}`);
  await admin.reload();
  await admin.waitForTimeout(2500);
  // Again after the reload: Skip records "welcomed" asynchronously, so a reload
  // that beats that request brings the modal back.
  await dismissWelcome(admin);
}

const row = admin.locator("tr", { hasText: target });
if ((await row.count()) === 0) {
  fails.push("the target account is not in the Accounts table");
} else {
  await row.first().getByRole("button", { name: "Send a code" }).click();
  // Wait for the code to appear rather than for a second and a half. Minting one
  // is a round trip and a re-render, and a fixed wait lost the race often enough
  // to report "no code was shown" on a panel that showed one moments later --
  // which reads as a broken feature rather than as a slow test.
  await admin
    .waitForFunction(() => /[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/.test(document.body.innerText), null, {
      timeout: 15000,
    })
    .catch(() => undefined);
}
const panel = await admin.evaluate(() => document.body.innerText);
const m = panel.match(/([0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4})/);
if (!m) fails.push("no code was shown after clicking Send a code");
const code = m ? m[1] : null;
console.log("code shown to the admin:", code);
if (!/only time this code is shown/i.test(panel)) {
  fails.push("the panel does not say the code is shown once");
}

// --- the account holder -----------------------------------------------------
if (code) {
  const them = await (await b.newContext()).newPage();
  await them.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await them.waitForTimeout(1200);
  // Two clicks now, and the first is the only labelled control on the screen.
  // On a host that can send mail it opens the email form; on one that cannot it
  // goes straight here. "I already have a code" is present in both, which is
  // what makes this navigation work either way -- and an administrator-minted
  // code is exactly the case where somebody has one already.
  await them.getByRole("button", { name: /forgot your password/i }).click();
  await them.waitForTimeout(800);
  const already = them.getByRole("button", { name: /already have a code/i });
  if ((await already.count()) > 0) {
    await already.click();
    await them.waitForTimeout(800);
  }
  const onCodeForm = await them.evaluate(() => document.body.innerText);
  if (!/Use a reset code/i.test(onCodeForm)) {
    fails.push(`could not reach the code form: ${onCodeForm.slice(0, 160)}`);
  }
  const fields = them.locator("form input");
  await fields.nth(0).fill(target);
  await fields.nth(1).fill(code);
  await fields.nth(2).fill("a-password-only-they-know");
  await fields.nth(3).fill("a-password-only-they-know");
  await them.getByRole("button", { name: /set my password/i }).click();
  await them.waitForTimeout(3000);
  await dismissWelcome(them);
  const after = await them.evaluate(() => document.body.innerText);
  if (/Sign in|Use a reset code/.test(after)) {
    fails.push("redeeming the code did not sign them in: " + after.slice(0, 200));
  } else {
    console.log("redeemed and signed in");
  }

  // Single use: the same code again must fail.
  const second = await them.evaluate(async (args) => {
    const res = await fetch("/api/auth/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: args.u, code: args.c, new_password: "another-password-here" }),
    });
    return res.status;
  }, { u: target, c: code });
  if (second !== 403) fails.push(`a used code was accepted again: HTTP ${second}`);
  else console.log("the used code is refused with 403");

  // And an unknown username must be refused identically.
  const unknown = await them.evaluate(async (c) => {
    const res = await fetch("/api/auth/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "nobody-here", code: c, new_password: "another-password-here" }),
    });
    return { status: res.status, body: await res.text() };
  }, code);
  if (unknown.status !== 403) fails.push(`unknown user answered ${unknown.status}, not 403`);
  else console.log("an unknown username is refused the same way");
}

console.log("\n================ PROBLEMS ================");
console.log(fails.length ? fails.map((f) => "  " + f).join("\n") : "  none");
await b.close();
process.exit(fails.length ? 1 : 0);
