// The whole product, walked by somebody who has just been sent a link.
//
// Every other browser suite here checks a feature. This one checks the
// EXPERIENCE: it registers a brand-new account, then visits every screen that
// account can reach, with an empty profile, no SEEK session, no uploaded
// resume, no jobs and no model connected — which is the state every friend is
// in for their first hour and the state almost nothing else is ever tested in.
//
// What it asserts is not "does the page render". It is the four rules the
// product is meant to hold to:
//
//   1. **No jargon.** A screen a stranger reads must contain no filename, no
//      environment variable, no `npm`, no internal noun. They cannot act on any
//      of it, and an error nobody can act on is unfinished work.
//   2. **Empty is explained.** "Nothing found" and "nothing has run" are
//      different, and only one of them needs doing something about. A screen
//      that shows an empty list without saying which is showing somebody a
//      quiet fortnight and a broken install in the same picture.
//   3. **No dead ends.** A screen must not tell somebody to do something they
//      cannot do from it.
//   4. **Every claim is true.** A promise on a page is a thing the code must
//      still do. That has already been wrong once — the download page said the
//      app could not apply, a day after it could.
//
// It screenshots everything, so the pass is checkable by looking as well as by
// reading the output.

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:4455";
// Beside the other suite's screenshots, not inside the scratch root -- the
// harness deletes that on exit, so every shot this took was gone before anybody
// could look at one, which is most of the value of taking them.
const SHOTS =
  process.env.NEWCOMER_SHOTS ??
  join(process.env.TEMP ?? process.env.TMPDIR ?? "/tmp", "seeker-shots", "newcomer");

const problems = [];
let checks = 0;

function check(where, name, ok, extra = "") {
  checks += 1;
  if (ok) {
    console.log(`  PASS  [${where}] ${name}`);
  } else {
    problems.push(`[${where}] ${name}${extra ? ` — ${extra}` : ""}`);
    console.log(`  FAIL  [${where}] ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

/**
 * Words a stranger cannot act on.
 *
 * Each one is here because it names something they have no way to reach: a file
 * they cannot open, a variable they cannot set, a command they have no terminal
 * for, or a word that means something only inside this repository.
 *
 * Deliberately not a spell-check of the whole vocabulary. "Profile", "board" and
 * "score" are ordinary words used in their ordinary sense. What is banned is the
 * vocabulary of the implementation.
 */
const JARGON = [
  /\bnpm run\b/i,
  /\bnpx\b/i,
  /USER\.md/,
  /search\.json/,
  /queue\.json/,
  /users\.json/,
  /\bSEEKER_[A-Z_]+/,
  /\bdocker[- ]compose\b/i,
  // Any real path under sync/ or profiles/, not only the literal <slug>
  // placeholder. The first version of this matched `sync/<slug>/` and nothing
  // else, so a footer reading "sync/danny/raw/" walked straight past it.
  /\bsync\/[a-z0-9_<][^\s]*\//i,
  /\bprofiles\/[a-z0-9_<][^\s]*\//i,
  /\bprofiles\/</i,
  /\bstdout\b/i,
  /\bexit code\b/i,
  /\bcwd\b/i,
  /\bENOENT\b/,
  /\bSource of Truth\b/,
];

function jargonIn(text) {
  // The sentence it appears in, not only which pattern matched. A report that
  // names a regex sends somebody hunting through the source; a report that
  // quotes the screen tells them what to rewrite.
  const found = [];
  for (const r of JARGON) {
    const wide = new RegExp(`.{0,70}${r.source}.{0,70}`, r.flags.replace('g', ''));
    const m = wide.exec(text);
    if (m !== null) found.push(`"${m[0].replace(/\s+/g, ' ').trim()}"`);
  }
  return found;
}

/**
 * The page's prose: everything except the blocks that exist to be copied.
 *
 * A `<pre>` beside a Copy button is not something a stranger reads and has to
 * understand, it is something they paste. The command that connects Claude
 * genuinely contains two variable names, and there is no version of it that does
 * not -- so banning them there would be banning the feature rather than the
 * jargon.
 *
 * Everything else stays strict, including an inline `<code>` in a sentence,
 * which IS prose and IS something they are being asked to read.
 */
async function proseOf(p) {
  return p.evaluate(() => {
    const clone = document.body.cloneNode(true);
    for (const node of Array.from(clone.querySelectorAll("pre"))) node.remove();
    return clone.innerText ?? clone.textContent ?? "";
  });
}

/**
 * Whether an apparently empty screen says WHY it is empty.
 *
 * The distinction this repository exists to protect. A board with nothing on it
 * is either a quiet fortnight or a pipeline that has never run, and those need
 * opposite responses from the person looking at it.
 */
function explainsEmptiness(text) {
  return /nothing has (run|looked)|has not (run|looked|been)|not been (set up|checked|scanned)|never (run|looked)|no (search|job board) (has|is)|nothing has searched|not set up yet|has not searched/i.test(
    text,
  );
}

/**
 * Get past the welcome, wherever it appears.
 *
 * It is a modal overlay, so anything under it is unclickable while it is up, and
 * Skip records itself asynchronously -- a navigation that beats that write
 * brings it straight back. So this runs after every navigation rather than once,
 * and a suite that forgot it fails with a thirty-second timeout on a control
 * that is plainly there.
 */
async function dismissWelcome(p) {
  for (let i = 0; i < 3; i += 1) {
    const skip = p.getByRole("button", { name: /^Skip$/ });
    if ((await skip.count()) === 0) return;
    await skip.first().click().catch(() => undefined);
    await p.waitForTimeout(700);
  }
}

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });

const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(e.message));

// --------------------------------------------------------------------------
// Registering, which is the very first thing that happens
// --------------------------------------------------------------------------
const who = `newcomer${String(Date.now()).slice(-7)}`;

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.screenshot({ path: join(SHOTS, "00-front-door.png"), fullPage: true });

const frontDoor = await page.evaluate(() => document.body.innerText);
check("front door", "no jargon", jargonIn(frontDoor).length === 0, jargonIn(frontDoor).join(", "));
check(
  "front door",
  "there is a way to make an account",
  /create an account/i.test(frontDoor),
  frontDoor.slice(0, 200),
);
check("front door", "and a way to get the app", /get the app/i.test(frontDoor));

await page.getByRole("button", { name: /create an account/i }).click();
await page.waitForTimeout(600);
await page.screenshot({ path: join(SHOTS, "01-register.png"), fullPage: true });

const registerText = await page.evaluate(() => document.body.innerText);
check("register", "no jargon", jargonIn(registerText).length === 0, jargonIn(registerText).join(", "));

// Filled by label rather than by position. A positional fill silently puts the
// email in the "what kind of work" box the day a field is added, and then the
// whole walk fails somewhere else entirely.
const fillByLabel = async (label, value) => {
  // Through the caption span rather than the label's own text: the label wraps
  // the caption AND a hint, so an anchored match on the label never fits, and an
  // unanchored one matches "Password" inside "Repeat password".
  //
  // The caption is uppercased in CSS, and Chromium's innerText reflects that
  // while textContent does not -- so this compares case-insensitively rather
  // than relying on which one Playwright happens to read.
  const handle = await page.evaluateHandle((wanted) => {
    const spans = Array.from(document.querySelectorAll("label > span"));
    const span = spans.find((n) => (n.textContent ?? "").trim().toLowerCase() === wanted.toLowerCase());
    return span?.closest("label")?.querySelector("input") ?? null;
  }, label);
  const input = handle.asElement();
  if (input === null) return false;
  await input.fill(value);
  return true;
};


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

for (const [label, value] of [
  ["Your name", "Newcomer Walk"],
  ["What kind of work", "software engineering"],
  ["Email", `${who}@example.com`],
  ["Password", "a-long-enough-password-here"],
  ["Repeat password", "a-long-enough-password-here"],
]) {
  check("register", `there is a "${label}" box`, await fillByLabel(label, value));
}

const consent = page.locator('input[type="checkbox"]');
if ((await consent.count()) > 0) await consent.first().check();
await page.getByRole("button", { name: /create my account/i }).click();
await page.waitForTimeout(5000);

const afterRegister = await page.evaluate(() => document.body.innerText);
await page.screenshot({ path: join(SHOTS, "01b-after-register.png"), fullPage: true });
check(
  "register",
  "registering asks them to confirm the address rather than leaving them at the form",
  /confirm your email/i.test(afterRegister),
  // The page's own words, so a refusal says WHY rather than only that it did.
  (afterRegister.match(/(that username[^\n]*|could not[^\n]*|already[^\n]*|must[^\n]*|too short[^\n]*)/i) ??
    [afterRegister.slice(0, 160)])[0],
);
const confirmProblem = await followConfirmation(page, `${who}@example.com`);
check("register", "the confirmation link in the mail signs them in", confirmProblem === null, confirmProblem ?? "");
await page.screenshot({ path: join(SHOTS, "02-first-sight.png"), fullPage: true });

// --------------------------------------------------------------------------
// The welcome, which is the first thing they are asked to read
// --------------------------------------------------------------------------
const welcome = page.getByRole("button", { name: /^Skip$/ });
const greeted = (await welcome.count()) > 0;
check("welcome", "a brand-new account is greeted rather than dropped on an empty board", greeted);
if (greeted) {
  const welcomeText = await page.evaluate(() => document.body.innerText);
  check("welcome", "no jargon", jargonIn(welcomeText).length === 0, jargonIn(welcomeText).join(", "));
  check(
    "welcome",
    "it points at what to do first",
    /setup|get started|start/i.test(welcomeText),
    welcomeText.slice(0, 240),
  );
  await dismissWelcome(page);
}

// --------------------------------------------------------------------------
// Every screen in the rail, with nothing set up
// --------------------------------------------------------------------------
const screens = [
  ["jobs", "/#/"],
  ["profile", "/#/profile"],
  ["ai", "/#/ai"],
  ["setup", "/#/setup"],
  ["settings", "/#/settings"],
  ["download", "/#/download"],
];

for (const [name, path] of screens) {
  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2200);
  // Dismiss the welcome if it came back; Skip records itself asynchronously and
  // a fast navigation can beat the write.
  await dismissWelcome(page);
  await page.screenshot({ path: join(SHOTS, `10-${name}.png`), fullPage: true });

  const text = await page.evaluate(() => document.body.innerText);
  const found = jargonIn(await proseOf(page));
  check(name, "no jargon", found.length === 0, found.join(", "));
  check(name, "the page is not blank", text.trim().length > 80, `${String(text.trim().length)} chars`);
  check(
    name,
    "nothing tells them to run a command",
    !/\brun:? (cd|npm|npx|node)\b/i.test(text),
    (text.match(/.{0,60}\brun:? (cd|npm|npx|node)\b.{0,60}/i) ?? [""])[0],
  );
}

// --------------------------------------------------------------------------
// The empty board, which is the screen most likely to be misread
// --------------------------------------------------------------------------
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2200);
await dismissWelcome(page);
const board = await page.evaluate(() => document.body.innerText);
check(
  "jobs",
  "an empty board says nothing has looked yet, not merely that there is nothing",
  explainsEmptiness(board),
  board.slice(0, 300),
);

// Every tab, because each is its own empty state and each can be misread on its
// own terms.
for (const tab of ["Today", "Auto-applied", "Roles", "Scraped ads", "Analytics", "Outcomes"]) {
  const control = page.getByRole("button", { name: new RegExp(`^${tab}`, "i") });
  if ((await control.count()) === 0) continue;
  await control.first().click();
  await page.waitForTimeout(1200);
  const text = await page.evaluate(() => document.body.innerText);
  const prose = await proseOf(page);
  const slug = tab.toLowerCase().replace(/[^a-z]+/g, "-");
  await page.screenshot({ path: join(SHOTS, `20-tab-${slug}.png`), fullPage: true });
  check(`tab:${tab}`, "no jargon", jargonIn(prose).length === 0, jargonIn(prose).join(", "));
  check(
    `tab:${tab}`,
    "an empty tab explains itself rather than showing an empty list",
    explainsEmptiness(text) || /no |none|nothing|not yet|0 /i.test(text),
    text.slice(0, 200),
  );
}

// --------------------------------------------------------------------------
// The empty board, for somebody whose profile is not ready
// --------------------------------------------------------------------------
//
// A brand-new account has a profile with nothing usable in it, and scoring --
// the LAST step of the search -- refuses in that state, rightly. So offering
// the search here means waiting several minutes to be told to go and do the
// thing that could have been done first. Run against a real fresh account on
// the real server, which is the only state in which this is true.
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await dismissWelcome(page);
// Back to Roles explicitly. The tab is component state, so navigating to `#/`
// leaves whichever tab the loop above finished on -- and checking the empty
// Roles board while looking at Outcomes passes or fails for reasons that have
// nothing to do with what is being tested.
const rolesTab = page.getByRole("button", { name: /^Roles/i });
if ((await rolesTab.count()) > 0) {
  await rolesTab.first().click();
  await page.waitForTimeout(1200);
}
// Readiness spawns a pipeline step, so the answer arrives after the first
// paint. Waited for rather than slept through: a fixed sleep either flakes or
// is always too long.
await page
  .waitForFunction(() => !/Checking your profile/.test(document.body.innerText), null, { timeout: 30000 })
  .catch(() => undefined);
const emptyBoard = await page.evaluate(() => document.body.innerText);

check(
  "jobs",
  "an unready profile is told to finish it rather than offered a search that will stop",
  /finish your profile/i.test(emptyBoard),
  emptyBoard.replace(/\s+/g, " ").slice(-320),
);
check(
  "jobs",
  "and it says why, rather than only what to do",
  /nothing to match jobs against|nothing that can be used/i.test(emptyBoard),
  emptyBoard.replace(/\s+/g, " ").slice(-320),
);
// The presence assertion beside it: the link goes somewhere that exists.
const finishLink = page.getByRole("link", { name: /finish your profile/i });
check("jobs", "the way to finish it is a link, not an instruction", (await finishLink.count()) > 0);
await page.screenshot({ path: join(SHOTS, "11-board-unready.png"), fullPage: true });

// Two things that were on this exact screen and are about somebody else's
// machine rather than about them.
check(
  "jobs",
  "a brand-new account is not warned about a SEEK sign-in it does not need",
  !/No SEEK session|Not signed in to SEEK/i.test(emptyBoard),
  "a sign-in is only needed to SEND applications, and this account has not switched applying on",
);
check(
  "jobs",
  "and is not shown the name of the machine serving the page",
  (await page.locator("span.font-mono").count()) === 0,
  await page.locator("span.font-mono").allInnerTexts().then((t) => t.join(", ")),
);
// --------------------------------------------------------------------------
// Setup, which is the screen that is supposed to tell them what to do
// --------------------------------------------------------------------------
await page.goto(`${BASE}/#/setup`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await dismissWelcome(page);
const setup = await page.evaluate(() => document.body.innerText);

check("setup", "it says how far along they are", /\d+ of \d+/.test(setup), setup.slice(0, 200));
check(
  "setup",
  "the first thing to do is reachable from here",
  /upload|connect|profile page|ai page/i.test(setup),
  setup.slice(0, 400),
);
// Every link on the page resolves. A setup guide that points somewhere broken is
// worse than one that points nowhere.
const links = await page.locator("a[href]").evaluateAll((nodes) =>
  nodes.map((n) => n.getAttribute("href")).filter((h) => h && !h.startsWith("mailto:")),
);
const externalish = links.filter((h) => h.startsWith("/") && !h.startsWith("//"));
for (const href of [...new Set(externalish)]) {
  const res = await page.request.get(`${BASE}${href}`);
  check("setup", `${href} resolves`, res.status() < 400, `got ${res.status()}`);
}

// --------------------------------------------------------------------------
await page.screenshot({ path: join(SHOTS, "30-setup-full.png"), fullPage: true });
check("all", "no page threw while being walked", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

await browser.close();

console.log(`\n${String(checks)} checks, screenshots in ${SHOTS}`);
console.log("\n================ WHAT A NEWCOMER HITS ================");
console.log(problems.length ? problems.map((p) => `  ${p}`).join("\n") : "  nothing");
process.exit(problems.length ? 1 : 0);
