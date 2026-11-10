// A visual pass over every screen that changed since the last one.
//
// `tsc -b` and `vite build` catch none of: a null deref at render, a hook order
// that changes between branches, a panel rendered outside its conditional. This
// loads each page in a real browser, fails on any page error or console error,
// and fails on a page that rendered almost nothing — because a React tree that
// threw renders an empty div and returns HTTP 200.
//
// Runs against a throwaway SEEKER_ROOT with copied data and no real account
// file, the same posture as scripts/run-smoke.sh.
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://127.0.0.1:4455";
const CODE = process.env.CODE;
// Screenshots are the record of what a clean run actually looked like. Written
// beside the temporary root so they are cleaned up with it, and overridable so
// a person chasing something can keep them.
const SHOTS = process.env.SHOTS ?? join(tmpdir(), "seeker-shots");
await mkdir(SHOTS, { recursive: true });
const problems = [];
const log = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + String(e)));
// Console text is too coarse to judge a failed request by, so failures are
// judged from the response itself and only two are tolerated:
//
//   401  before sign-in. That is the design.
//   404  on a cover letter. A role below the threshold, or a reserved one, has
//        none by design, and the page renders the absence rather than an error.
//
// Anything else — and every uncaught exception — fails the run.
page.on("console", (m) => {
  if (m.type() !== "error") return;
  if (/Failed to load resource/.test(m.text())) return;
  errors.push("console: " + m.text());
});
let signedIn = false;
page.on("response", (r) => {
  const status = r.status();
  if (status < 400) return;
  const url = r.url();
  if (status === 401 && !signedIn) return;
  if (status === 404 && /\/cover-letter(\?|$)/.test(url)) return;
  errors.push(`HTTP ${status} ${url.replace(BASE, "")}`);
});

async function snap(name, minChars = 60) {
  await page.waitForTimeout(1200);
  const text = await page.evaluate(() => document.body.innerText);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  log.push(`\n--- ${name} ---\n${text.slice(0, 1100)}`);
  if (errors.length) problems.push(`${name}: ${errors.join(" | ")}`);
  errors.length = 0;
  if (text.trim().length < minChars) {
    problems.push(`${name}: rendered almost nothing (${text.trim().length} chars) — a thrown render looks exactly like this`);
  }
  return text;
}

const PASSPHRASE = "throwaway-visual-check-passphrase";

// --- get onto the authenticated screens ------------------------------------
// Bootstrap on a fresh throwaway root; sign in on one this script has already
// run against. Either way the credentials are this file's own and the tree is a
// copy — nothing here touches a real account.
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
const first = await snap("01-first-run");

if (!/first[- ]run|Create the administrator|one-time code/i.test(first)) {
  log.push("\n(bootstrap already done on this root — signing in instead)");
  await page.fill('input[type="text"]', "visualcheck");
  await page.fill('input[type="password"]', PASSPHRASE);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(3000);
} else {
await page.fill('input[type="text"]', CODE);
await page.click('button[type="submit"]');
await page.waitForTimeout(1500);
const step2 = await snap("02-bootstrap-step2");
if (!/danny/i.test(step2)) problems.push("bootstrap: the profile on disk was not listed");

// Adopt the danny profile, then fill the account form.
const box = page.locator('input[type="checkbox"]').first();
if (await box.count()) await box.check().catch(() => {});
const inputs = page.locator("form input");
const n = await inputs.count();
log.push(`\n(bootstrap form has ${n} inputs)`);
// Only the four account fields. Leaving the "start a new profile" inputs empty
// is deliberate: filling them makes the server spawn profile-new.ts, which is a
// different thing to test and drags a subprocess into a rendering check.
let textFilled = 0;
for (let i = 0; i < n; i += 1) {
  const el = inputs.nth(i);
  const type = await el.getAttribute("type");
  if (type === "checkbox") continue;
  if (type === "password") {
    await el.fill(PASSPHRASE);
    continue;
  }
  textFilled += 1;
  if (textFilled > 2) break; // username, then name; everything after is the new-profile block
  await el.fill(textFilled === 1 ? "visualcheck" : "Visual Check");
}
await page.click('button[type="submit"]');
await page.waitForTimeout(3500);
}

signedIn = true;

// --- the welcome, which a brand new account gets --------------------------------
//
// Asserted rather than merely dismissed. The fixture account is created fresh
// every run, so it is exactly the case this exists for, and if it stopped
// appearing every new person would land on an empty board with four unexplained
// rail entries and no idea which one to open.
//
// It also has to be dismissible, and dismissal has to stick. It is a modal
// overlay, so a Skip that did not work would block every screen below this line
// -- which is how this check came to exist.
const welcome = await snap("19-welcome", 600);
if (!/Welcome/i.test(welcome)) {
  problems.push("welcome: a brand new account was not greeted at all");
} else {
  if (!/Applying for you/.test(welcome) && !/switched on/i.test(welcome)) {
    log.push("(note: the welcome opened on a step that does not list the settings)");
  }
  const skip = page.getByRole("button", { name: /^Skip$/ });
  if ((await skip.count()) === 0) {
    problems.push("welcome: no way out of it, and it covers the whole app");
  } else {
    await skip.first().click();
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => document.body.innerText);
    if (/Welcome,/i.test(after)) {
      problems.push("welcome: Skip did not dismiss it");
    }
  }
}

const board = await snap("03-board", 300);
if (/Sign in/.test(board) && !/Roles|New Match/.test(board)) {
  problems.push("bootstrap did not sign in — every screen below is unverified");
}

// --- the screens that changed ----------------------------------------------
// A job page, chosen as one of the four the restriction backfill just flagged,
// so the reserved-role block is actually on screen rather than assumed.
const RESTRICTED_ID = "ipart-nsw-graduate-analyst-identified-dd36402d";

await page.goto(`${BASE}/#/job/${RESTRICTED_ID}`, { waitUntil: "domcontentloaded" });
const job = await snap("04-job-restricted", 200);
if (!/identified/i.test(job)) {
  problems.push("job page: the restriction is not shown on a role the detector flagged");
}

// An ordinary job page, to be sure the restriction block is inside its
// conditional rather than rendering on everything.
//
// The `if (await x.count())` guards below are written to FAIL when they find
// nothing, not to skip. A check that quietly does not run is the vacuous pass
// docs/checks.md is about, and it is just as available in a browser test as in
// a shell script — the first version of this file skipped two of its four
// assertions and still printed "none".
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);
// The board renders rows as links rather than a <table>, so this asks for what
// is actually there. Written against the real DOM after a first version looked
// for `table tbody tr`, found nothing, and skipped the whole check.
const firstRow = page.locator('a[href*="#/job/"]').first();
if ((await firstRow.count()) === 0) {
  problems.push("board: no role links found, so the ordinary-job-page check did not run");
} else {
  await firstRow.click().catch(() => {});
  await page.waitForTimeout(2000);
  const ordinary = await snap("05-job-ordinary", 200);
  if (!/Fitness score/i.test(ordinary)) {
    problems.push("job page: clicking a board row did not open a role");
  }
  if (/THIS ROLE IS RESERVED/i.test(ordinary)) {
    problems.push("job page: the reserved block rendered on a role that is not reserved");
  }
}

await page.goto(`${BASE}/#/setup`, { waitUntil: "domcontentloaded" });
const setup = await snap("06-setup", 200);

// Editing the search from the app. Without it, somebody handed an account keeps
// whatever the scaffold put in search.json and their board fills with the wrong
// discipline in the wrong city -- silently, because a wrong filter and a quiet
// market look identical.
if (!/What you are looking for/.test(setup)) {
  problems.push("setup: no search panel, so a non-technical person cannot say what they want");
} else {
  const where = page.locator("#search-where");
  const wordsField = page.locator("#search-words");
  if ((await where.count()) === 0) problems.push("setup: the search panel has no location field");

  // Three shapes now, and exactly one of them must be on screen.
  //
  //   1. one search, editable      -- the #search-words box
  //   2. one search, hand-written  -- the read-only pattern and its explanation
  //   3. several tracks            -- a card per discipline, each with its own box
  //
  // Asserted as "at least one", not as "the one I expected". This check failed
  // the day danny's profile grew a second track: the panel was working
  // perfectly and the assertion knew about two shapes out of three, which is a
  // test reporting on its own age rather than on the product.
  const readOnly = /written by hand/.test(setup);
  const multiTrack = /What kinds of work you are looking for/.test(setup);
  if ((await wordsField.count()) === 0 && !readOnly && !multiTrack) {
    problems.push("setup: no keywords field, no read-only pattern, and no tracks");
  }
  if ((await wordsField.count()) > 0 && readOnly) {
    problems.push("setup: a hand-written allowlist is shown as an editable keyword box");
  }
}
// Tracks, where the profile has them.
//
// The control that ADDS one is asserted separately from the tracks themselves:
// a panel that renders two existing cards and offers no way to add a third is a
// feature only reachable by editing JSON, which is the thing this panel exists
// to avoid.
if (/What kinds of work you are looking for/.test(setup)) {
  if (!/Look for another kind of work/.test(setup)) {
    problems.push("setup: tracks are shown but there is no way to add one");
  }
  // Every track has to say which one it is. A card with no name is a search
  // nobody can tell apart from the other search.
  const named = await page.evaluate(() =>
    Array.from(document.querySelectorAll('input[aria-label^="Name of the"]')).length,
  );
  if (named < 2) {
    problems.push(`setup: ${named} named track(s) on a profile that declares several`);
  }
}

if (!/who has opened|opened your profile/i.test(setup)) {
  log.push("(note: the viewing-record panel is absent — expected when nobody has viewed)");
}

// Two screens now, and which panel is on which is the assertion.
//
// Profile carries what is true of the person; Settings carries how the machine
// behaves for everybody. A card on the wrong one is not cosmetic: the install
// controls on Profile would read to somebody handed an account as theirs to
// set, and their own mailbox consent on Settings is buried behind a page they
// have no reason to open.
//
// So each is checked for what it must have AND for what it must not, which is
// the presence half `docs/checks.md` asks for. Asserting only "the panel is
// somewhere" would pass a build that put all nine cards on both.
await page.goto(`${BASE}/#/profile`, { waitUntil: "domcontentloaded" });
const settings = await snap("07-profile", 200);

if (!/Your information/.test(settings)) {
  problems.push("profile: no 'Your information' card, so the page did not render");
}
if (!/What you are looking for/.test(settings)) {
  problems.push("profile: no search settings, so nobody can change which jobs are brought to them");
}
if (/Applying|daily cap|Daily cap/.test(settings)) {
  problems.push("profile: an install-level applying control is on the personal page");
}

// The mailbox digest opt-in. Absent is a failure rather than a skip: it is the
// only way anybody turns this on, and an opt-in reachable only by curl has not
// shipped. The checkbox is asserted separately from the heading, because a card
// that rendered its title and then threw would satisfy the heading alone.
if (!/Tell me about new replies/.test(settings)) {
  problems.push("settings: no mailbox digest panel, so nobody can opt in");
} else {
  // Scoped to its own label, not `.first()` on the page.
  //
  // It WAS `.first()`, and the moment a search panel with checked board toggles
  // landed above it on the same screen the suite reported the digest opt-in as
  // on by default. Nothing about the digest had changed. A locator that means
  // "whichever control happens to be first" asserts something about layout while
  // claiming to assert something about consent, and the failure it produces
  // points at the wrong code.
  const optIn = page
    .locator("label", { hasText: "Email me a daily digest" })
    .locator('input[type="checkbox"]');
  if ((await optIn.count()) === 0) {
    problems.push("profile: the digest panel rendered with no opt-in control on it");
  } else if (await optIn.first().isChecked()) {
    problems.push("profile: the digest opt-in is ON by default, which it must never be");
  }
  if (!/Send it to/.test(settings)) {
    problems.push("settings: the digest panel has no address field");
  }

  // The mailbox connection. On a host with no OAuth client this must say so
  // plainly rather than offering a button that cannot work, because "nothing is
  // wrong with your account" is a different message from "connect".
  if (!/Your application mail/.test(settings)) {
    problems.push("settings: no mailbox panel, so nobody can connect a mailbox");
  } else if (!/no Google connection set up|Connect Gmail/.test(settings)) {
    problems.push("settings: the mailbox panel says neither 'connect' nor 'not set up here'");
  }
  // The rule from #28, asserted on screen rather than only in the digest text.
  if (!/never changes\s+a status|never changes a status/.test(settings)) {
    problems.push("settings: the panel does not say a digest changes no status");
  }
}

// --- settings, which is now the install rather than the person ---------------
await page.goto(`${BASE}/#/settings`, { waitUntil: "domcontentloaded" });
const install = await snap("07-settings", 200);

// The admin fixture signs in as an administrator, so the install cards are
// expected here. A non-admin sees none of them, which the join-flow suite
// checks separately — the two together are what say the gate works rather than
// that the page is empty.
if (!/SEEK connection/.test(install)) {
  problems.push("settings: no SEEK connection card, so the install page did not render for an admin");
}
if (/Your information/.test(install)) {
  problems.push("settings: the personal details card is on the install page");
}
if (/Tell me about new replies/.test(install)) {
  problems.push("settings: the personal digest opt-in is on the install page");
}

// --- the AI page -------------------------------------------------------------
//
// Both routes to a model have to be on it. The MCP half is the one that costs
// nothing and is harder to set up, so its configuration is generated rather than
// described -- if that block stopped rendering, somebody would be left reading
// a page that tells them to connect Claude and does not say how.
await page.goto(`${BASE}/#/ai`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
// Three cards, one open at a time; the MCP instructions are under "Your
// Claude", which is not the default card when a key is in force. Open it
// first -- the assertion is that the free route is reachable, not that it is
// the default.
const yourClaude = page.getByRole("button", { name: /^Your Claude/ });
if (await yourClaude.count()) await yourClaude.first().click();
const ai = await snap("09-ai", 400);

if (!/Use your own Claude/.test(ai)) {
  problems.push("ai: the MCP section is missing, so the free route is unreachable");
} else {
  if (!/Make a token/.test(ai)) problems.push("ai: no way to mint a token");
  // The generated config, with this host's own address already in it. A page
  // that described the shape instead would be a page nobody completes. The
  // connector is served over HTTP now (`/api/mcp` with an x-api-key header);
  // the downloadable file is the older way and sits behind a disclosure.
  if (!/api\/mcp/.test(ai)) problems.push("ai: the config block does not name this host's /api/mcp address");
  if (!/x-api-key/.test(ai)) problems.push("ai: the config block does not say how the token is sent");
  if (!/claude mcp add/.test(ai)) problems.push("ai: no ready-made command for Claude Code");
  if (!/older way/i.test(ai)) problems.push("ai: the file-based connector is no longer offered at all");
}
if (!/resume/i.test(ai)) {
  problems.push("ai: no upload section, so an existing resume cannot be used at all");
}
// The limit on what an upload may be used for is the guardrail, and it has to be
// on the screen rather than only in a header comment.
if (!/has not been recorded yet/.test(ai)) {
  problems.push("ai: the upload section does not say a fact only in an upload is not recorded");
}
if (!/API key/i.test(ai)) {
  problems.push("ai: the key option is missing for an administrator");
}

// --- the admin page ----------------------------------------------------------
//
// The fixture signs in as an administrator, so everything here is expected. The
// negative half -- that a non-admin sees no link and gets no page -- is in the
// join-flow suite, which has an account that is not one.
await page.goto(`${BASE}/#/admin`, { waitUntil: "domcontentloaded" });
const adminPage = await snap("08-admin", 200);

if (!/Accounts/.test(adminPage)) {
  problems.push("admin: no Accounts section, so the page did not render for an administrator");
} else {
  if (!/Send a code/.test(adminPage)) {
    problems.push("admin: no control that mints a reset code");
  }
  if (!/View as|view as/.test(adminPage)) {
    problems.push("admin: no impersonation control on screen");
  }
  // The address column, which is the reason this page exists rather than the
  // Accounts table staying on Setup.
  // Case-insensitive, because the header is uppercased by CSS and innerText
  // returns what the CSS did. /Email/ failed against a column reading EMAIL,
  // which is a test asserting a stylesheet rather than a feature.
  if (!/email/i.test(adminPage)) {
    problems.push("admin: the accounts table has no email column");
  }
  // And the absence half, asserted rather than assumed. A build that started
  // showing signup dates or a last-seen would otherwise ship silently.
  if (/Last seen|last seen|Joined|Registered on/.test(adminPage)) {
    problems.push("admin: the page shows activity, which it is not meant to");
  }
}

// It also has to be OFF the page it came from, or it is in two places and one
// of them will drift.
if (/Audit/.test(setup) && /Accounts/.test(setup)) {
  problems.push("setup: the admin sections are still on Setup as well as on Admin");
}

// Those two checks used to live here, against Setup, because that is where the
// Accounts table was. It moved to #/admin and they moved with it, rather than
// being deleted -- a check dropped along with a relocation is how a feature
// quietly stops being tested at the moment it is most likely to break.

// --- the roles table -------------------------------------------------------
// Windowed rows, bulk selection and the phone layout, all of which are the kind
// of thing that compiles perfectly and does the wrong thing on screen.
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.getByRole("button", { name: /^Roles/ }).click();
await page.waitForTimeout(2500);
const rolesText = await snap("10-roles", 300);

const drawn = await page.locator('tbody tr:not([aria-hidden="true"])').count();
const nodes = await page.evaluate(() => document.querySelectorAll("*").length);
const total = Number((rolesText.match(/of (\d+)\.\s*Sorting/) ?? [0, "0"])[1]);
log.push(`\n(roles: ${drawn} rows drawn of ${total}, ${nodes} DOM nodes)`);
if (total > 60 && drawn > 80) {
  problems.push(`roles: ${drawn} rows are in the DOM for ${total} roles - windowing is not running`);
}
if (total > 60 && drawn === 0) problems.push("roles: no rows drawn at all");
// A node budget, because the regression this catches does not change what is on
// screen. Hiding the phone layout with `md:hidden` rather than not rendering it
// put 5,400 invisible nodes back into every desktop page and nothing looked
// different. 1340 roles at roughly 1,200 nodes; 6,000 is generous and would
// still catch that.
if (total > 60 && nodes > 6000) {
  problems.push(`roles: ${nodes} DOM nodes for ${drawn} drawn rows - something off screen is being rendered`);
}

// The scrollbar has to be the length it would be if every row were drawn,
// otherwise the window is a lie about how much there is.
const scrollCheck = await page.evaluate(() => {
  const el = [...document.querySelectorAll("div")].find(
    (d) => d.scrollHeight > d.clientHeight + 500 && d.querySelector("table"),
  );
  if (!el) return null;
  const before = document.querySelector("tbody tr:not([aria-hidden]) a")?.textContent ?? "";
  el.scrollTop = el.scrollHeight / 2;
  return { before, scrollHeight: el.scrollHeight };
});
if (!scrollCheck) {
  problems.push("roles: no scroll container, so the windowing checks did not run");
} else {
  await page.waitForTimeout(900);
  const after = await page.evaluate(
    () => document.querySelector("tbody tr:not([aria-hidden]) a")?.textContent ?? "",
  );
  if (after === scrollCheck.before) {
    problems.push("roles: scrolling halfway did not change which rows are drawn");
  }

  // The scroll container has to be as tall as the rows would be if they were
  // all drawn. This is the assertion that catches the failure the spacers make
  // possible and nothing else can see: an assumed row height that is a few
  // pixels short leaves the container thousands of pixels shorter than its
  // contents, and the last few hundred roles simply cannot be scrolled to. The
  // table looks completely normal.
  const geometry = await page.evaluate(() => {
    const el = [...document.querySelectorAll("div")].find(
      (d) => d.scrollHeight > d.clientHeight + 500 && d.querySelector("table"),
    );
    if (!el) return null;
    const row = el.querySelector('tbody tr:not([aria-hidden="true"])');
    el.scrollTop = el.scrollHeight;
    return {
      scrollHeight: el.scrollHeight,
      rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
    };
  });
  await page.waitForTimeout(900);

  if (geometry && geometry.rowHeight > 0) {
    const expected = total * geometry.rowHeight;
    const drift = Math.abs(geometry.scrollHeight - expected);
    log.push(
      `\n(scroll height ${geometry.scrollHeight}px vs ${total} rows x ${geometry.rowHeight}px = ${expected}px)`,
    );
    // Allowance is for the header and the footer line, which are inside the
    // container and are not rows. Anything past that is drift.
    if (drift > 400) {
      problems.push(
        `roles: the scroll container is ${geometry.scrollHeight}px for ${expected}px of rows ` +
          `(off by ${drift}px) - the assumed row height is wrong and rows at one end are unreachable`,
      );
    }
  }

  // And the very last role has to be reachable, which is the thing the drift
  // actually costs.
  const footer = await page.evaluate(
    () => (document.body.innerText.match(/Showing rows \d+.\d+ of (\d+)/) ?? [])[0] ?? "",
  );
  const end = footer.match(/(\d+) of (\d+)/);
  if (end && end[1] !== end[2]) {
    problems.push(`roles: scrolling to the bottom stops at row ${end[1]} of ${end[2]}`);
  }
}

// Selecting a row has to survive a re-sort, which is the whole reason selection
// is keyed on ids rather than on positions.
const boxes = page.locator('tbody input[type="checkbox"]');
if ((await boxes.count()) === 0) {
  problems.push("roles: no row checkboxes, so the bulk-selection checks did not run");
} else {
  await boxes.first().check();
  await page.waitForTimeout(400);
  if (!/1 selected/.test(await page.evaluate(() => document.body.innerText))) {
    problems.push("roles: ticking a row did not open the bulk bar");
  }
  await page.getByRole("button", { name: /^Company/ }).click();
  await page.waitForTimeout(800);
  const stillSelected = await page.evaluate(
    () => (document.body.innerText.match(/(\d+) selected/) ?? [null, "0"])[1],
  );
  if (stillSelected !== "1") {
    problems.push(`roles: the selection did not survive a re-sort (${stillSelected} selected)`);
  }
  await snap("11-roles-selected", 300);
  await page.getByRole("button", { name: /^Clear$/ }).click();
}

// --- press the button ------------------------------------------------------
// Everything above stops at the edge of the thing that does the work. The first
// version of these checks ticked a row, watched the bar open, watched the
// selection survive a re-sort, and clicked Clear - so `applyBulk` had never
// once run, and it shipped destroying its own report: clearing the selection
// unmounted the bar the progress count lived inside. On the case it exists for,
// archiving from a filtered tab, the rows left the view as their status landed
// and the report was gone before a single number appeared.
//
// Safe to run for real here: this is the copied tree, and the only thing it
// writes is the copy's own status-overrides.json.
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.getByRole("button", { name: /^Roles/ }).click();
await page.waitForTimeout(2500);
// The `New` tab specifically, because archiving from it removes each row from
// the view mid-run. That is what made the report vanish.
const newTab = page.getByRole("button", { name: /^New/ });
if ((await newTab.count()) === 0) {
  problems.push("roles: no New status tab, so the bulk-apply check did not run");
} else {
  await newTab.first().click();
  await page.waitForTimeout(1500);
  const rowBoxes = page.locator('tbody input[type="checkbox"]');
  if ((await rowBoxes.count()) < 2) {
    problems.push("roles: fewer than two rows under New, so the bulk-apply check did not run");
  } else {
    // Ids, not titles. Titles repeat - there are several "Senior Software
    // Engineer" ads - so looking the role back up by title finds whichever one
    // the API listed first and reports a persistence failure over the wrong
    // record. Exactly the tiered-matching rule email-scan.ts already follows.
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll('tbody tr:not([aria-hidden]) a[href*="#/job/"]')]
        .map((a) => ((a.getAttribute("href") ?? "").split("#/job/")[1] ?? "").split("?")[0])
        .filter(Boolean),
    );
    await rowBoxes.nth(0).check();
    await rowBoxes.nth(1).check();
    // Whatever the bulk dropdown is actually set to, read off the page rather
    // than assumed. An earlier version asserted a status it had failed to
    // select, and reported a persistence failure over a change that had
    // persisted perfectly - to the default.
    const wantedStatus = await page.evaluate(() => {
      const bar = [...document.querySelectorAll("div")].find((d) =>
        /Set status to/.test(d.textContent ?? ""),
      );
      return bar?.querySelector("select")?.value ?? "";
    });
    await page.getByRole("button", { name: /^Apply to/ }).click();
    // Wait for the report to be FINISHED, not merely present. `applyBulk` is
    // sequential and renders progress as it goes, so "0 of 2 set to Archived..."
    // appears immediately and matches any pattern looking for a report.
    //
    // That one line explains a run of intermittent failures that looked like
    // three different bugs: a fixed four-second wait landed mid-progress and
    // read "1 of 2", the API check then found one row unwritten and reported a
    // persistence failure, and waiting for the report text instead made it worse
    // by matching the very first progress render. None of it was the product.
    //
    // `bulk.finished` gates both the trailing ellipsis and the Dismiss button,
    // so the button is the unambiguous signal and the text is not.
    await page
      .getByRole("button", { name: "Dismiss" })
      .waitFor({ state: "visible", timeout: 25000 })
      .catch(() => undefined);
    const report = await page.evaluate(() => document.body.innerText);
    // Deliberately excludes a line still carrying the progress ellipsis, so a
    // read that somehow lands early fails loudly instead of asserting over a
    // half-finished number.
    const line = (report.match(/\d+ of \d+ set to [A-Za-z ]+(?!…)/) ?? [])[0];
    log.push(`\n(bulk apply reported: ${line ?? "nothing"})`);
    if (!line) {
      problems.push("roles: applying a bulk status change reported nothing at all");
    } else if (!/2 of 2/.test(line)) {
      problems.push(`roles: the bulk report stopped at "${line}" rather than 2 of 2`);
    }
    await snap("13-roles-bulk-applied", 300);

    // And it has to have stuck. A report is not evidence the write landed.
    const stuck = await page.evaluate(async (wanted) => {
      const res = await fetch("/api/jobs?profile=danny", { credentials: "same-origin" });
      const jobs = await res.json();
      return wanted
        .map((id) => jobs.find((j) => j.id === id))
        .filter(Boolean)
        .map((j) => j.status);
    }, ids.slice(0, 2));
    if (stuck.length === 0) {
      problems.push("roles: neither role came back from the API, so persistence was not checked");
    } else if (!stuck.every((s) => s === wantedStatus)) {
      problems.push(
        `roles: the bulk change did not persist - asked for ${wantedStatus}, got ${stuck.join(", ")}`,
      );
    }
  }
}

// --- outcomes, search and export -------------------------------------------
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.getByRole("button", { name: /^Outcomes/ }).first().click();
await page.waitForTimeout(4000);
const outcomes = await snap("14-outcomes", 400);
if (!/applications on file/.test(outcomes)) {
  problems.push("outcomes: the view did not render");
}
// The rule the whole view exists for: nothing prints a percentage without the
// counts beside it, and a cell too small to support one says so.
if (/%/.test(outcomes) && !/\d+ of \d+/.test(outcomes)) {
  problems.push("outcomes: a percentage is on screen with no denominator beside it");
}
if (!/too few to rate/.test(outcomes)) {
  problems.push("outcomes: no cell refused a rate, so the small-cell rule was not exercised");
}

await page.getByRole("button", { name: /^Search/ }).first().click();
await page.waitForTimeout(1500);
await page.locator('input[type="search"]').first().fill("Minishift");
await page.waitForTimeout(2500);
const searched = await snap("15-search", 300);
if (!/documents matched/.test(searched)) {
  problems.push("search: no result line, so nothing says how much was examined");
}
if (!/of \d+ documents matched/.test(searched)) {
  problems.push("search: the result count has no denominator");
}
await page.getByRole("button", { name: /^Roles/ }).first().click();

// The export button states its size before it is pressed.
await page.goto(`${BASE}/#/setup`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3500);
await page.waitForTimeout(6000); // the block mirror spawns a pipeline script
const setupAgain = await page.evaluate(() => document.body.innerText);
if (!/Take your record with you/.test(setupAgain)) {
  problems.push("setup: no export section");
} else if (!/Download \d+ files/.test(setupAgain)) {
  problems.push("setup: the export button does not say how much it would download");
}

// The block mirror. Its whole safety argument is that it suggests nothing, so
// the assertion is that it reports absences and counts and no proposed fact.
if (!/What your blocks do not say/.test(setupAgain)) {
  problems.push("setup: no block mirror");
} else if (!/blocks are worth re-reading/.test(setupAgain)) {
  problems.push("block mirror: rendered its heading and no findings");
} else if (!/cited by \d+/.test(setupAgain)) {
  problems.push("block mirror: no citation counts, so nothing says what an omission has cost");
}
await snap("16-blocks", 400);

// Mobile. #25 was "the dashboard is unusable on a phone"; the number was 273px
// of horizontal overflow, and zero is the acceptance.
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
await snap("09-board-mobile", 200);
await page.getByRole("button", { name: /^Roles/ }).click();
await page.waitForTimeout(2500);
await snap("12-roles-mobile", 200);
const overflows = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
log.push(`\n(mobile horizontal overflow on the roles table: ${overflows}px)`);
if (overflows > 0) {
  problems.push(`mobile: the page scrolls ${overflows}px sideways on a 390px viewport`);
}

console.log(log.join("\n"));
console.log("\n================ PROBLEMS ================");
console.log(problems.length ? problems.map((p) => "  " + p).join("\n") : "  none");
console.log(`\nscreenshots in ${SHOTS}`);
await browser.close();
process.exit(problems.length ? 1 : 0);
