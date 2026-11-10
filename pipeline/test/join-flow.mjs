// Redeeming an invitation, driven the way a friend drives it.
//
// This is the one screen in Seeker that somebody who has never seen it will use
// unsupervised, on a link they were sent, with no account and nobody beside
// them. It is also the screen that asks them to agree to their email being read.
// Both of those make "it compiled" a long way short of "it works".
//
// A fresh browser context with no cookies, because that is what they have.
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:4455";
const ROOT = process.env.SEEKER_SCRATCH ?? "";
const fails = [];

if (ROOT === "") {
  console.error("join-flow: SEEKER_SCRATCH is not set, so the invite cannot be minted.");
  process.exit(1);
}

// Mint an invite by writing the file the server reads. The CLI is the real path
// and is covered by the server suite; what this needs is a token it knows.
const TOKEN = "seeker_inv_browsercheckinvitetoken0000000";
// A distinct secret, not a suffix on the first: two invites sharing a prefix
// would still hash differently, but a typo that made them equal would silently
// turn this into a second test of the same link.
const BARE_TOKEN = "seeker_inv_noprofilegrantedtoken00000000";
await mkdir(join(ROOT, "config"), { recursive: true });
await writeFile(
  join(ROOT, "config", "invites.json"),
  JSON.stringify({
    version: 1,
    invites: [
      {
        id: "inv_browser",
        hash: createHash("sha256").update(TOKEN).digest("hex"),
        created_at: new Date().toISOString(),
        created_by: "join-flow",
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        // Granted a real profile, because that is what a real invite does and
        // because the Settings assertions below need a dashboard to render. An
        // invite granting nothing is a legitimate path -- the account lands on
        // "Nothing here yet", which explains itself and points at Setup -- but
        // it is not the path this suite is about.
        profiles: ["danny"],
      },
      {
        // The other kind, and the one this suite used to say was out of scope.
        //
        // An invite granting no profile is not an edge case: it is what an
        // administrator sends before they have made anybody a profile, so it is
        // the first screen a real friend sees. Nothing tested it, and the one
        // control on it -- "Open Setup" -- moved the hash, re-rendered, and
        // landed back on the same screen, because the early return that draws
        // it had no route check. A click that does nothing does not look like a
        // bug, which is why it sat there.
        id: "inv_bare",
        hash: createHash("sha256").update(BARE_TOKEN).digest("hex"),
        created_at: new Date().toISOString(),
        created_by: "join-flow",
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        profiles: [],
      },
    ],
  }),
  "utf8",
);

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

const b = await chromium.launch();
const friend = await (await b.newContext()).newPage();

// --- the link they were sent --------------------------------------------------
await friend.goto(`${BASE}/#/join/${TOKEN}`, { waitUntil: "domcontentloaded" });
await friend.waitForTimeout(2500);
const text = await friend.evaluate(() => document.body.innerText);

if (!/Set up your account/i.test(text)) {
  fails.push("the invite link did not reach the signup screen");
}
// The consent wording has to be on the page, not behind a link. Asserting a
// sentence from the middle of it, so a page that rendered the heading and then
// threw does not pass.
if (!/Raspberry Pi/i.test(text)) {
  fails.push("the consent wording is not on screen (no mention of where the data lives)");
}
if (!/read-only/i.test(text)) {
  fails.push("the consent wording does not disclose that an administrator can view the account");
}

// Somebody arriving on a link has no context, so the guide has to be reachable
// from here without an account. It is served without a session for exactly that
// reason, and a link to a page that 404s is worse than no link.
const guide = friend.locator('a[href="/docs/getting-started.md"]');
if ((await guide.count()) === 0) {
  fails.push("no link to the guide on the signup screen");
} else {
  const res = await friend.evaluate(async () => {
    const r = await fetch("/docs/getting-started.md");
    return { status: r.status, len: (await r.text()).length };
  });
  if (res.status !== 200 || res.len < 500) {
    fails.push(`the guide link does not resolve (${res.status}, ${res.len} bytes)`);
  }
}

const boxes = friend.locator('input[type="checkbox"]');
if ((await boxes.count()) === 0) {
  fails.push("no consent checkbox on the signup screen");
} else if (await boxes.first().isChecked()) {
  fails.push("the consent checkbox is ticked by default, which it must never be");
}

// --- filling it in ------------------------------------------------------------
const inputs = {
  username: friend.locator('input[autocomplete="username"]'),
  password: friend.locator('input[autocomplete="new-password"]'),
  email: friend.locator('input[autocomplete="email"]'),
};
for (const [name, loc] of Object.entries(inputs)) {
  if ((await loc.count()) === 0) fails.push(`no ${name} field on the signup screen`);
}

if (fails.length === 0) {
  await inputs.username.fill("browserfriend");
  await inputs.password.fill("a-long-enough-passphrase");
  await inputs.email.fill("friend@example.com");
  await boxes.first().check();
  await friend.click('button[type="submit"]');
  await friend.waitForTimeout(3000);

  await dismissWelcome(friend);
  const after = await friend.evaluate(() => document.body.innerText);
  if (/Set up your account/i.test(after)) {
    fails.push(`still on the signup screen after submitting: ${after.slice(0, 200)}`);
  }
  // The token is spent, so it must not still be in the address bar for somebody
  // to find in their history and believe.
  const hash = await friend.evaluate(() => window.location.hash);
  if (hash.includes(TOKEN)) fails.push("the spent invite token is still in the URL");

  // Redeeming signs you in. Sending somebody to a login form thirty seconds
  // after they chose a password proves nothing and reads, to a person who has
  // never seen this, as the signup not having worked.
  const check = await friend.evaluate(async () => {
    const res = await fetch("/api/auth/session");
    return await res.json();
  });
  if (check?.authenticated !== true) {
    fails.push(`redeeming did not sign them in: ${JSON.stringify(check).slice(0, 160)}`);
  }
  if (check?.user?.username !== "browserfriend") {
    fails.push(`signed in as somebody else: ${JSON.stringify(check?.user?.username)}`);
  }
}

// Whether the account was actually created. Everything below depends on it, and
// running these checks after a failed redemption would report a second failure
// that is really the first one wearing a different message.
const redeemed = fails.length === 0;

// --- what a non-administrator sees on Settings --------------------------------
//
// Four of the cards there run the machine rather than the account: the SEEK
// session, the applying policy, where judgement comes from, and the API key are
// one-per-install and shared by everybody. A friend has no use for the
// autopilot's daily cap, and a page mixing "your email address" with "how hard
// this machine applies on everyone's behalf" teaches them none of it is theirs.
//
// Asserted from the account just created, which is deliberately not an admin.
if (redeemed) {
  await friend.goto(`${BASE}/#/profile`, { waitUntil: "domcontentloaded" });
  // A hash change on the same document does not remount the app, so the session
  // it read on the previous load would still be the one on screen. Reload.
  await friend.reload({ waitUntil: "domcontentloaded" });
  await friend.waitForTimeout(2500);
  const settings = await friend.evaluate(() => document.body.innerText);

  // The presence half first, so the absences below are not satisfied by a page
  // that failed to render at all.
  if (!/Your information/.test(settings)) {
    fails.push("profile: a non-admin sees no 'Your information' card, so the page did not render");
  }
  for (const hidden of ["API key", "This installation"]) {
    if (new RegExp(hidden).test(settings)) {
      fails.push(`profile: a non-admin can see the "${hidden}" card, which runs the whole install`);
    }
  }
  // And the things that ARE theirs are still there.
  for (const shown of ["Your application mail", "Tell me about new replies", "What you are looking for"]) {
    if (!new RegExp(shown).test(settings)) {
      fails.push(`profile: a non-admin cannot see "${shown}", which is their own setting`);
    }
  }

  // Settings itself, which for a non-admin is now every install card hidden and
  // nothing else. It must still RENDER — a blank page and a correctly-empty page
  // look identical, and only one of them is the intent. The rail is the presence
  // check: it is on every screen, so finding it proves the app drew something.
  await friend.goto(`${BASE}/#/settings`, { waitUntil: "domcontentloaded" });
  await friend.waitForTimeout(1500);
  const theirSettings = await friend.evaluate(() => document.body.innerText);
  if (!/Jobs/.test(theirSettings) || !/Profile/.test(theirSettings)) {
    fails.push("settings: the sidebar is missing for a non-admin, so the page did not render");
  }
  for (const hidden of ["API key"]) {
    if (new RegExp(hidden).test(theirSettings)) {
      fails.push(`settings: a non-admin can see the "${hidden}" card, which runs the whole install`);
    }
  }

  // The Admin page, which they must not have a link to and must not be able to
  // reach by typing the hash. Both halves matter and they fail differently: a
  // missing link is a design mistake, a reachable page is a disclosure.
  const adminLink = await friend.evaluate(() =>
    Array.from(document.querySelectorAll("nav a")).some((a) =>
      a.textContent?.trim().startsWith("Admin"),
    ),
  );
  if (adminLink) {
    fails.push("nav: a non-admin is offered the Admin page");
  }

  await friend.goto(`${BASE}/#/admin`, { waitUntil: "domcontentloaded" });
  await friend.waitForTimeout(1500);
  const adminAttempt = await friend.evaluate(() => document.body.innerText);
  if (/Send a code|View as/.test(adminAttempt)) {
    fails.push("admin: a non-admin typing the hash reached the accounts controls");
  }
  if (/@/.test(adminAttempt.replace(/[^\n]*Seeker[^\n]*/g, ""))) {
    // Weak on its own, which is why the line above is the real check. An address
    // on this screen for an account that cannot administer is the disclosure
    // that would matter most, so it is worth a second look from another angle.
    fails.push("admin: an email address is on screen for a non-admin");
  }

  // And the rail itself, which is the whole point of the navigation change: the
  // board had no link to it anywhere and was reachable only by knowing that the
  // bare hash goes there.
  const jobsLink = await friend.evaluate(() =>
    Array.from(document.querySelectorAll("nav a")).some((a) => a.textContent?.trim().startsWith("Jobs")),
  );
  if (!jobsLink) {
    fails.push("nav: there is no link to the jobs board, so it is reachable only by editing the URL");
  }
}

// --- an invite that grants no profile yet -------------------------------------
//
// Redeemed in its own context, so it cannot inherit the first account's session.
const bare = await (await b.newContext()).newPage();
await bare.goto(`${BASE}/#/join/${BARE_TOKEN}`, { waitUntil: "domcontentloaded" });
await bare.waitForTimeout(2500);
// Same selectors the first redemption uses, by autocomplete rather than by
// name -- that is what the form actually carries, and a `name=` selector here
// would have filled nothing and blamed the screen for it.
await bare.locator('input[autocomplete="username"]').fill("barefriend");
await bare.locator('input[autocomplete="new-password"]').fill("another-long-passphrase");
await bare.locator('input[autocomplete="email"]').fill("bare@example.com");
await bare.locator('input[type="checkbox"]').first().check();
await bare.click('button[type="submit"]');
await bare.waitForTimeout(3000);

await dismissWelcome(bare);
const bareText = await bare.evaluate(() => document.body.innerText);
if (!/Nothing here yet/i.test(bareText)) {
  fails.push(`an invite granting no profile did not land on the explainer: ${bareText.slice(0, 160)}`);
} else {
  // The button, actually clicked. Asserting it is on screen would have passed
  // for the whole time it did nothing -- which is the presence-versus-effect
  // distinction docs/checks.md is about, in its most literal form.
  await bare.locator('a:has-text("Open Setup")').first().click();
  await bare.waitForTimeout(2500);
  const afterClick = await bare.evaluate(() => document.body.innerText);
  if (/Nothing here yet/i.test(afterClick)) {
    fails.push("'Open Setup' on the no-profile screen goes nowhere: it re-renders the same screen");
  } else if (!/Setup|set up|still left/i.test(afterClick)) {
    fails.push(`'Open Setup' left the explainer but reached no setup screen: ${afterClick.slice(0, 160)}`);
  }
}

// --- a link that has been used ------------------------------------------------
//
// Only meaningful if the redemption above actually happened. Run unconditionally
// it reports "a spent invite did not say so" whenever an earlier assertion
// stopped the form being filled, which points at the wrong thing and is the kind
// of knock-on failure that makes people distrust a suite.
const second = redeemed ? await (await b.newContext()).newPage() : null;
if (second !== null) {
  await second.goto(`${BASE}/#/join/${TOKEN}`, { waitUntil: "domcontentloaded" });
  await second.waitForTimeout(2500);
  const secondText = await second.evaluate(() => document.body.innerText);
  if (!/will not work|not usable/i.test(secondText)) {
    fails.push(`a spent invite did not say so: ${secondText.slice(0, 160)}`);
  }
} else {
  fails.push("(the spent-invite check did not run, because the redemption above failed)");
}

await b.close();

console.log("");
console.log("================ JOIN FLOW ================");
if (fails.length === 0) {
  console.log("  a stranger with a link can create an account, and a spent link says so");
} else {
  for (const f of fails) console.log(`  ${f}`);
}
process.exit(fails.length === 0 ? 0 : 1);
