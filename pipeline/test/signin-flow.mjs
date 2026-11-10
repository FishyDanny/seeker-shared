// The front door, driven the way a stranger drives it.
//
// Somebody who has never seen Seeker lands on the sign-in screen. Two things
// have to be true of it and neither is visible to a compiler:
//
//   - the controls that lead somewhere are on screen, and the ones that do not
//     are absent. `canRegister` and `canMail` come from the server, and a
//     Register link on an install that refuses signups is the "Open Setup"
//     button that re-rendered its own screen all over again.
//   - the paths behind them actually complete. A registration form that posts
//     and leaves you on the form, or a reset that mints a code and mails it
//     nowhere, both look like a working page.
//
// So this registers a real account through the form, signs out, asks for a
// reset, reads the code out of the message the server really sent, and uses it.
// The transport is `fake-mail.mjs`, which obeys the whole SEEKER_MAIL_COMMAND
// contract and appends to a file -- so the code read here came through
// `mail.ts` and the actual send path rather than out of a stubbed function.
//
// The CLOSED case is asserted in server/test/self-serve.test.ts. A shell script
// cannot change a running server's environment, and standing up a second server
// to check that two booleans are false is not worth the minute.

import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

// Same directory the other suites use, so one folder holds every screen.
// Photographs rather than assertions: these catch the things nobody thought to
// assert -- a control off the bottom edge, two panels overlapping, a colour that
// vanishes on a dark background.
const SHOTS = process.env.SEEKER_SHOTS ?? join(process.env.TEMP ?? "/tmp", "seeker-shots");
mkdirSync(SHOTS, { recursive: true });
const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

const BASE = process.env.BASE ?? "http://127.0.0.1:4455";
const OUTBOX = process.env.SEEKER_MAIL_OUTBOX ?? "";
const fails = [];

// Distinct from every other suite's fixture, because they share one server and
// a username collision would report as "registration is broken".

// The account is not signed in by registering any more: the confirmation
// link in the mail is what signs it in. The transport in these runs is
// pipeline/test/fake-mail.mjs, which appends every message to
// SEEKER_MAIL_OUTBOX, so the link can be read back out of the file the server
// actually wrote to.
async function followConfirmation(page, email) {
  const outbox = process.env.SEEKER_MAIL_OUTBOX;
  if (!outbox) return "SEEKER_MAIL_OUTBOX is not set, so the confirmation link cannot be read";
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(outbox, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const mail = lines.filter((m) => m.to === email && /confirm/i.test(m.subject)).pop();
  const link = mail?.body.match(/https?:\/\/\S+verify\S+/)?.[0];
  if (!link) return `no confirmation mail for ${email} in the outbox`;
  await page.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
  await page.waitForTimeout(3500);
  return null;
}

const NEW = {
  username: "signinflow",
  name: "Sign In Flow",
  password: "a-passphrase-long-enough-to-pass",
  email: "signinflow@example.com",
  discipline: "software engineering",
};

const b = await chromium.launch();
const page = await (await b.newContext()).newPage();

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

// --- what the front door offers ----------------------------------------------
await shot("20-signin");
const front = await page.evaluate(() => document.body.innerText);

// The presence half first. Everything below is an assertion about controls on
// this screen, and a screen that failed to render has none of them -- which
// would read as "the links are correctly absent".
if (!/Sign in/i.test(front)) {
  fails.push(`the sign-in screen did not render: ${front.slice(0, 160)}`);
}
if (!/Forgot your password/i.test(front)) {
  fails.push("no forgot-password control on the sign-in screen");
}
if (!/Create an account/i.test(front)) {
  fails.push("no register control, on a server started with SEEKER_OPEN_REGISTRATION=1");
}

// --- the two legal pages ------------------------------------------------------
//
// Signed out, which is the whole point: they are linked from the signup form, so
// by definition the person reading them has no account. A privacy notice behind
// a login is one nobody can read before deciding whether to sign up.
//
// Each is checked for a sentence from the MIDDLE of the document rather than for
// its heading. A page that rendered its title and then threw would satisfy a
// heading check, and an empty legal page is worse than none.
if (fails.length === 0) {
  if (!/Terms of use/i.test(front) || !/Privacy/i.test(front)) {
    fails.push("the sign-in screen does not link to the terms or the privacy notice");
  }

  for (const [route, marker, name] of [
    ["#/terms", /New South Wales/i, "terms"],
    ["#/privacy", /Raspberry Pi/i, "privacy"],
  ]) {
    await page.goto(`${BASE}/${route}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    const text = await page.evaluate(() => document.body.innerText);
    if (!marker.test(text)) {
      fails.push(`the ${name} page did not render its body: ${text.slice(0, 160)}`);
    }
    // Dated, and dated the same on both. A version date that drifts between two
    // documents nobody reads side by side is how one of them silently becomes
    // the old one.
    if (!/20 August 2026/.test(text)) {
      fails.push(`the ${name} page carries no version date`);
    }
    // And it is a page, not the app with a legal panel bolted on. The rail
    // appearing here would mean the route fell through to the dashboard.
    if (/What is still left to fill in/.test(text)) {
      fails.push(`the ${name} route rendered the app instead of the document`);
    }
  }

  await shot("23-privacy");
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
}

// --- registering --------------------------------------------------------------
if (fails.length === 0) {
  await page.getByRole("button", { name: /create an account/i }).click();
  await page.waitForTimeout(1500);

  await shot("21-register");
  const form = await page.evaluate(() => document.body.innerText);
  if (!/Create your account/i.test(form)) {
    fails.push(`the register form did not open: ${form.slice(0, 160)}`);
  }
  // The consent wording, fetched from the server rather than written into the
  // bundle. Absent means the box cannot be shown, and a signup that silently
  // skipped the question would record agreement nobody was asked for.
  if (!/Raspberry Pi/i.test(form)) {
    fails.push("the consent wording is not on the register form");
  }
  const box = page.locator('input[type="checkbox"]');
  if ((await box.count()) === 0) {
    fails.push("no consent checkbox on the register form");
  } else if (await box.first().isChecked()) {
    fails.push("the consent checkbox is ticked by default, which it must never be");
  }

  await page.locator('input[autocomplete="name"]').fill(NEW.name);
  // No username box any more: the handle is derived from the address.
  await page.locator('input[type="email"]').fill(NEW.email);
  const passwords = page.locator('input[autocomplete="new-password"]');
  await passwords.nth(0).fill(NEW.password);
  await passwords.nth(1).fill(NEW.password);

  // The discipline field has no autocomplete of its own, so it is found by the
  // label a person reads rather than by index -- an nth() here would silently
  // move the day somebody adds a field above it.
  await page
    .locator("label")
    .filter({ hasText: "What kind of work" })
    .locator("input")
    .fill(NEW.discipline);

  await page.click('button[type="submit"]');
  await page.waitForTimeout(4000);

  let after = await page.evaluate(() => document.body.innerText);
  if (/Create your account/i.test(after)) {
    fails.push(`still on the register form after submitting: ${after.slice(0, 220)}`);
  } else if (!/Confirm your email/i.test(after)) {
    fails.push(`registering did not ask for the address to be confirmed: ${after.slice(0, 220)}`);
  }
  const confirmProblem = await followConfirmation(page, NEW.email);
  if (confirmProblem) fails.push(confirmProblem);
  after = await page.evaluate(() => document.body.innerText);
  if (!/Jobs/.test(after) || !/Profile/.test(after)) {
    // Signed in means the app, which means the rail. Checking for the rail
    // rather than for the absence of the form: "not the form" is also true of a
    // blank page and of an error screen.
    fails.push(`registering did not land in the app: ${after.slice(0, 220)}`);
  }

  // The profile it scaffolded, which is the difference between an account and a
  // waiting list. A registered account with no profile lands on "Nothing here
  // yet" and can do nothing at all.
  if (/Nothing here yet/i.test(after)) {
    fails.push("registering created an account with no profile");
  }
}

// --- forgetting the password ---------------------------------------------------
if (fails.length === 0) {
  await page.evaluate(async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
  });
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);

  await page.getByRole("button", { name: /forgot your password/i }).click();
  await page.waitForTimeout(1000);

  await shot("22-forgot");
  const resetForm = await page.evaluate(() => document.body.innerText);
  if (!/Reset your password/i.test(resetForm)) {
    fails.push(`the reset form did not open: ${resetForm.slice(0, 160)}`);
  } else {
    await page.locator('input[autocomplete="username"]').fill(NEW.username);
    await page.click('button[type="submit"]');
    await page.waitForTimeout(3000);

    const answered = await page.evaluate(() => document.body.innerText);
    if (!/on its way|reset code/i.test(answered)) {
      fails.push(`the reset form said nothing back: ${answered.slice(0, 200)}`);
    }
    // And it must not have said whether the account exists, which is the whole
    // reason that endpoint answers the way it does.
    if (new RegExp(NEW.username, "i").test(answered.replace(/value=/g, ""))) {
      const echoed = await page.evaluate(
        () => document.body.innerText.replace(/[\s\S]*?(on its way|reset code)/i, "$1"),
      );
      if (/exists|found|no such|unknown/i.test(echoed)) {
        fails.push("the reset answer says whether the account exists");
      }
    }
  }
}

// --- the message that was really sent -------------------------------------------
let code = null;
if (fails.length === 0) {
  if (OUTBOX === "" || !existsSync(OUTBOX)) {
    fails.push(`no outbox at ${OUTBOX || "(SEEKER_MAIL_OUTBOX unset)"}, so nothing was sent`);
  } else {
    const lines = readFileSync(OUTBOX, "utf8").trim().split("\n").filter((l) => l !== "");
    const mine = lines
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((m) => m !== null && m.to === NEW.email);

    if (mine.length === 0) {
      fails.push(`no reset message reached ${NEW.email} (${lines.length} message(s) in the outbox)`);
    } else {
      const last = mine[mine.length - 1];
      // Three groups of four, which is what mintResetCode produces.
      const found = /\b([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(last.body ?? "");
      if (found === null) {
        fails.push(`the reset message carries no code: ${(last.body ?? "").slice(0, 200)}`);
      } else {
        code = found[1];
      }
      if (!/reset/i.test(last.subject ?? "")) {
        fails.push(`the reset message subject does not say what it is: ${last.subject}`);
      }
      // The password must never travel. Nothing should put one here, and this
      // is the only place in the suite that can see what actually left.
      if ((last.body ?? "").includes(NEW.password)) {
        fails.push("the reset message contains the account password");
      }
    }
  }
}

// --- and the code works ----------------------------------------------------------
if (code !== null) {
  const NEXT = "a-different-passphrase-entirely";
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: /forgot your password/i }).click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /already have a code/i }).click();
  await page.waitForTimeout(800);

  // The code form asks for the address now, and takes a username too.
  await page.locator('input[type="email"]').fill(NEW.username);
  await page
    .locator("label")
    .filter({ hasText: "Reset code" })
    .locator("input")
    .fill(code);
  const fresh = page.locator('input[autocomplete="new-password"]');
  await fresh.nth(0).fill(NEXT);
  await fresh.nth(1).fill(NEXT);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(3500);

  const done = await page.evaluate(() => document.body.innerText);
  if (/Use a reset code/i.test(done)) {
    fails.push(`the code was refused: ${done.slice(0, 220)}`);
  } else if (!/Jobs/.test(done)) {
    fails.push(`redeeming the code did not land in the app: ${done.slice(0, 220)}`);
  }

  // Single use. A code that still works after being redeemed is a live
  // credential sitting in whatever inbox it was mailed to.
  const second = await page.evaluate(
    async ([u, c]) => {
      const res = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: u, code: c, new_password: "yet-another-passphrase-here" }),
      });
      return res.status;
    },
    [NEW.username, code],
  );
  if (second < 400) {
    fails.push(`a spent reset code still works (HTTP ${second})`);
  }
}

await b.close();

console.log("");
console.log("================ SIGN-IN FLOW ================");
if (fails.length === 0) {
  console.log("  a stranger can register, and get back in when they forget the password");
} else {
  for (const f of fails) console.log(`  ${f}`);
}
process.exit(fails.length === 0 ? 0 : 1);
