// A signed-in SEEK session, saved once and reused by every later run.
//
// ## Why this exists at all
//
// SEEK publishes no application form. Greenhouse hands over its whole form as
// JSON; SEEK's Quick Apply is a wizard that only exists inside an authenticated
// browser session, so reading it means being signed in, and an unattended run
// means being signed in without anybody there to sign in.
//
// ## What this does NOT do
//
// **It never handles the password.** `--seek-login` opens a real browser window
// and waits. The operator signs in themselves, including any two-factor step, and
// the only thing this code touches is the resulting session cookie. There is no
// field for a password anywhere in Seeker and there must not be one — the same
// rule `apply-accounts.json` follows, for the same reason.
//
// That rule is untouched by `--auto-code`, and worth being precise about: SEEK's
// candidate login is passwordless, so the automated path types an address and a
// six-digit code read from the operator's own mailbox. There is still no password
// anywhere in this system, because SEEK's login has no password field.
//
// **It used to say this was the one command that needed a person.** With
// `--auto-code` that is no longer true. See `seek-otp.ts` for what that changes
// about the safety argument and why it was done deliberately rather than as a
// convenience; the interactive path below is unchanged and remains the default.
//
// The saved state is a bearer credential: anyone holding the file is signed in as
// the operator until it expires. It lives outside the repository under `sync/`
// (gitignored), never in `profiles/`, and it is not synced to the Pi.

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

import { mailboxReachable, markMailbox, waitForCode } from "./seek-otp.js";

/**
 * Where the session lives.
 *
 * Under `sync/` because that whole tree is gitignored, and per-profile because
 * two profiles are two different people and must never share a login.
 */
export function sessionPath(syncRoot: string): string {
  return join(syncRoot, "seek-session.json");
}

/** The realistic desktop UA the scrapers already use. Kept identical on purpose. */
export const SEEK_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export interface SessionStatus {
  path: string;
  exists: boolean;
  /** Age in hours, or null when there is no session. */
  ageHours: number | null;
}

export async function sessionStatus(syncRoot: string): Promise<SessionStatus> {
  const path = sessionPath(syncRoot);
  if (!existsSync(path)) return { path, exists: false, ageHours: null };
  const info = await stat(path);
  return { path, exists: true, ageHours: (Date.now() - info.mtimeMs) / 3_600_000 };
}

/**
 * How SEEK actually says "signed in".
 *
 * It authenticates through Auth0's SPA SDK, which parks the access token in
 * localStorage under a key beginning `@@auth0spajs@@`. That key is the signal,
 * and nothing else is.
 *
 * The first version of this watched cookies instead, with a pattern that
 * included `sol_id`. That is an analytics visitor id, present before anyone
 * signs in, so the very first run saved a signed-out session, reported success,
 * and the failure only surfaced later when the apply flow bounced to a login
 * page. A credential check that can pass while signed out is worse than no check
 * — it converts a clear failure into a confusing one.
 */
const AUTH0_KEY = "@@auth0spajs@@";

/** Origins whose storage must be in the saved state for the apply flow to work. */
const SEEK_ORIGINS = ["https://www.seek.com.au/", "https://au.seek.com/"];

const HAS_TOKEN_JS = `(() => {
  try {
    return Object.keys(localStorage).some((k) => k.indexOf("${AUTH0_KEY}") === 0);
  } catch (e) {
    return false;
  }
})()`;

/**
 * The latest expiry among the stored Auth0 entries, in epoch seconds. 0 = none.
 *
 * Presence is not liveness, and the difference is not academic: SEEK serves its
 * site chrome from the cookie session and gates the apply SPA on this token. A
 * context whose token has expired therefore renders a page that looks signed in
 * — avatar, "Sign out", the lot — with nothing at all where the form should be.
 * Read against `HAS_TOKEN_JS` alone that is indistinguishable from a healthy
 * session, which is how a five-day-expired token on 12 August 2026 reported
 * "session is live" while every probe came back with zero fields.
 */
const TOKEN_EXPIRY_JS = `(() => {
  try {
    let latest = 0;
    for (const key of Object.keys(localStorage)) {
      if (key.indexOf("${AUTH0_KEY}") !== 0) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(localStorage.getItem(key) || "");
      } catch (e) {
        continue;
      }
      const at = parsed && parsed.expiresAt;
      if (typeof at === "number" && at > latest) latest = at;
    }
    return latest;
  } catch (e) {
    return 0;
  }
})()`;

/** What the saved session is actually good for. */
export interface SessionLiveness {
  /** An Auth0 entry exists at all. */
  present: boolean;
  /** Its expiry, or null when there is no entry to read one from. */
  expiresAt: Date | null;
  /** Present and not yet expired. The only state the apply flow works in. */
  live: boolean;
}

/**
 * Write the session out, then check what was written actually holds a token.
 *
 * Extracted so the interactive and automated paths cannot drift into two
 * different ideas of what counts as success. A saved file is not evidence of a
 * saved session — that is the failure this whole module has been rewritten
 * around twice — so the file is read back and the token looked for by name.
 */
async function saveVerifiedSession(
  context: BrowserContext,
  page: Page,
  syncRoot: string,
): Promise<boolean> {
  // Visit each origin the apply flow uses before saving. storageState only
  // records localStorage for origins this context has actually loaded, and
  // SEEK serves the job page from one host and the apply SPA from another.
  for (const origin of SEEK_ORIGINS) {
    try {
      await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForTimeout(600);
    } catch {
      // A slow origin is not a reason to discard a good login.
    }
  }

  const path = sessionPath(syncRoot);
  await mkdir(dirname(path), { recursive: true });

  // Written beside the real file and moved over it only once the token is
  // confirmed present. This used to write straight to `path` and check
  // afterwards, which was survivable while the only caller was a person with no
  // session to lose — but `--auto-code` can run unattended and on a schedule, and
  // a capture that failed halfway would have replaced a working credential with a
  // signed-out one. Nothing then reports it until the next night's run.
  const staging = `${path}.new`;
  await context.storageState({ path: staging });

  const saved = JSON.parse(await readFile(staging, "utf8")) as {
    origins?: Array<{ origin: string; localStorage?: Array<{ name: string }> }>;
  };
  const withToken = (saved.origins ?? []).filter((o) =>
    (o.localStorage ?? []).some((i) => i.name.startsWith(AUTH0_KEY)),
  );
  if (withToken.length === 0) {
    await rm(staging, { force: true });
    console.error("[seek-login] signed in, but no token survived into the saved state.");
    console.error("[seek-login] nothing usable was written, and any existing session is untouched.");
    return false;
  }
  await rename(staging, path);
  console.log(`[seek-login] session saved to ${path}`);
  console.log(`[seek-login] token present for: ${withToken.map((o) => o.origin).join(", ")}`);
  console.log("[seek-login] treat that file like a password: anyone holding it is signed in as you.");
  return true;
}

/**
 * Open a real browser and wait for the operator to sign in.
 *
 * Headed and deliberately so. This is the one command in the pipeline that needs
 * a person, and it needs them exactly once. It watches for the token rather than
 * asking them to confirm, so there is nothing to mistime.
 */
export async function captureSession(syncRoot: string, timeoutMs = 300_000): Promise<boolean> {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ userAgent: SEEK_USER_AGENT });
  const page = await context.newPage();

  console.log("[seek-login] a browser window is open.");
  console.log("[seek-login] sign in to SEEK yourself — this process never sees your password.");
  console.log("[seek-login] it will save the session and close on its own once you are in.");
  console.log(`[seek-login] waiting up to ${Math.round(timeoutMs / 60_000)} minutes.`);

  await page.goto("https://www.seek.com.au/", { waitUntil: "domcontentloaded" });

  const deadline = Date.now() + timeoutMs;
  let signedIn = false;
  // Counted down out loud, because the whole wait used to be silent. Over the
  // Pi's VNC path the operator is watching a browser in one window and this log
  // in another, and a silent process is indistinguishable from a dead one — so
  // the first failed attempt gave no way to tell "still waiting" from "the
  // viewer never attached".
  let nextNotice = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (Date.now() >= nextNotice) {
      const left = Math.ceil((deadline - Date.now()) / 60_000);
      console.log(`[seek-login] still waiting for a signed-in session — ${left} min left.`);
      nextNotice = Date.now() + 30_000;
    }
    try {
      // localStorage is per-origin, so the token can only be read once the
      // operator is back on a seek origin. While they are on login.seek.com
      // there is nothing here to see and checking would read the wrong store.
      if (!/login\.seek\.com/i.test(page.url())) {
        if ((await page.evaluate(HAS_TOKEN_JS)) === true) {
          signedIn = true;
          break;
        }
      }
    } catch {
      // A navigation mid-check throws; the next iteration re-reads the new page.
    }
    await page.waitForTimeout(1500);
  }

  if (signedIn) {
    signedIn = await saveVerifiedSession(context, page, syncRoot);
  } else {
    console.error(
      `[seek-login] timed out after ${Math.round(timeoutMs / 60_000)} minutes before a signed-in ` +
        "session appeared. Nothing was saved.",
    );
    console.error(`[seek-login] the last page open was ${page.url()}`);
    console.error("[seek-login] give yourself longer with: --login-timeout <minutes>");
  }

  await context.close();
  await browser.close();
  return signedIn;
}

/**
 * Sign in with no person present, using the code SEEK emails.
 *
 * Written against the login page as it actually is, read on 17 August 2026:
 * `au.seek.com/oauth/login` redirects to an Auth0-hosted form at
 * `login.seek.com` carrying `input#emailAddress` and a submit button reading
 * "Email me a sign in code"; the next step shows an input labelled `verification
 * input` and `button#submit-OTP`. Selectors are anchored on the id and the
 * accessible label rather than on class names, which are generated.
 *
 * Headed under whatever display the caller provides, exactly like the
 * interactive path, and that is what this was built and verified against.
 * Headless is untested here and should not be assumed equivalent: a headless
 * context replaying an old session drew Cloudflare's bot interstitial twice
 * while this was being written, which presents as a login form that will not
 * fill. That was a different scenario — a dead session rather than a fresh
 * context — so it is a reason for caution, not a finding about this path.
 *
 * The order here is load-bearing. The mailbox is marked BEFORE the code is
 * requested, so the only code this can accept is one that arrived afterwards.
 */
export async function captureSessionWithEmailedCode(
  syncRoot: string,
  email: string,
  slug: string,
  timeoutMs = 300_000,
): Promise<boolean> {
  // Per profile. One host can now hold more than one person's applications, and
  // SEEK emails the code to the address on the SEEK account -- so which mailbox
  // to read is a property of whose sign-in this is, not of the machine.
  const reachable = await mailboxReachable(slug);
  if (!reachable.ok) {
    // Checked before a browser opens, because requesting a code we then cannot
    // read would burn a real code and leave the operator to notice by hand.
    console.error(`[seek-login] the mailbox is not readable: ${reachable.detail}`);
    console.error("[seek-login] no code was requested. Sign in interactively instead.");
    return false;
  }
  console.log(`[seek-login] reading codes from ${reachable.detail}`);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    userAgent: SEEK_USER_AGENT,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const deadline = Date.now() + timeoutMs;
  let signedIn = false;

  try {
    await page.goto("https://au.seek.com/oauth/login?returnUrl=%2F", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });

    const emailField = page.locator("#emailAddress");
    await emailField.waitFor({ state: "visible", timeout: 45_000 });

    // Marked while the form is on screen and before anything is submitted.
    const mark = await markMailbox(slug);
    console.log(`[seek-login] mailbox marked (${mark.seen.size} existing code email(s) ignored)`);

    await emailField.fill(email);
    console.log(`[seek-login] requesting a code for ${email}`);
    await page.locator('button[type=submit]:has-text("Email me a sign in code")').click();

    const otpField = page.locator('input[aria-label="verification input"]');
    await otpField.waitFor({ state: "visible", timeout: 60_000 });
    console.log("[seek-login] SEEK is asking for the code");

    const remaining = Math.max(30_000, deadline - Date.now());
    // The address is passed so the code can be checked against it. Subject and
    // sender say a message is a SEEK code; only the recipient says whose.
    const emailed = await waitForCode(slug, email, mark, remaining);
    if (emailed === null) {
      console.error("[seek-login] no new sign-in code arrived in time. Nothing was saved.");
      console.error("[seek-login] a code that was already in the mailbox is never used.");
      return false;
    }
    console.log(`[seek-login] code from "${emailed.subject}" (${emailed.date})`);

    // Typed rather than filled: the control is a segmented one-time-code input
    // in some renderings, and typing drives whatever per-character handlers it
    // has instead of setting one value they never see.
    await otpField.click();
    await page.keyboard.type(emailed.code, { delay: 60 });

    // The field submits itself once the sixth digit lands. On the first live run
    // the page had already navigated to au.seek.com by the time this line ran,
    // and waiting on a button that no longer existed failed a sign-in that had
    // in fact succeeded. So pressing it is best-effort and the token poll below
    // is what actually decides the outcome.
    await page
      .locator("#submit-OTP")
      .click({ timeout: 5_000 })
      .catch(() => {
        console.log("[seek-login] no submit button to press — the code field submitted itself");
      });

    while (Date.now() < deadline) {
      try {
        if (!/login\.seek\.com/i.test(page.url())) {
          if ((await page.evaluate(HAS_TOKEN_JS)) === true) {
            signedIn = true;
            break;
          }
        }
      } catch {
        // A navigation mid-check throws; the next pass reads the new page.
      }
      await page.waitForTimeout(1500);
    }

    if (signedIn) {
      signedIn = await saveVerifiedSession(context, page, syncRoot);
    } else {
      console.error("[seek-login] the code was submitted but no session appeared.");
      console.error(`[seek-login] the last page open was ${page.url()}`);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
    console.error(`[seek-login] the automated sign-in could not complete: ${detail}`);
    console.error(`[seek-login] the last page open was ${page.url()}`);
    console.error("[seek-login] fall back to the interactive sign-in.");
    signedIn = false;
  } finally {
    await context.close();
    await browser.close();
  }

  return signedIn;
}

/**
 * Open a context using the saved session, or return null when there is none.
 *
 * Returns null rather than throwing, and the caller reports it. An expired
 * session is the normal end state of this design — SEEK will invalidate it
 * eventually — and an unattended run that hits one has to say so clearly rather
 * than fail in a way that reads as the board changing its markup.
 */
export async function openSignedInContext(
  syncRoot: string,
): Promise<{ context: BrowserContext; close: () => Promise<void> } | null> {
  const path = sessionPath(syncRoot);
  if (!existsSync(path)) return null;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: path,
    userAgent: SEEK_USER_AGENT,
    viewport: { width: 1440, height: 1000 },
  });
  return {
    context,
    close: async (): Promise<void> => {
      await context.close();
      await browser.close();
    },
  };
}

/**
 * What the saved session is good for, read from a live seek origin.
 *
 * Two revisions of history are worth keeping here, because each fixed a check
 * that passed while the apply flow was broken. The first version navigated to
 * `/profile/me` and asked whether the URL still said "login", which passed on a
 * session holding cookies but no Auth0 token. The second asked whether a token
 * existed, which passed on a token that had expired five days earlier. Both
 * failures look identical from outside: the SPA renders no form, the reader
 * returns zero fields, and the run reports the ad rather than the session.
 */
export async function sessionLiveness(context: BrowserContext): Promise<SessionLiveness> {
  const page = await context.newPage();
  const dead: SessionLiveness = { present: false, expiresAt: null, live: false };
  try {
    await page.goto("https://www.seek.com.au/", {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    const present = (await page.evaluate(HAS_TOKEN_JS)) === true;
    if (!present) return dead;

    const seconds = await page.evaluate(TOKEN_EXPIRY_JS);
    if (typeof seconds !== "number" || seconds <= 0) {
      // A token with no readable expiry is treated as live rather than dead: it
      // is a shape this code did not anticipate, and refusing on it would ground
      // the whole apply path over a field rename. The empty-plan guards remain.
      return { present: true, expiresAt: null, live: true };
    }
    const expiresAt = new Date(seconds * 1000);
    return { present: true, expiresAt, live: expiresAt.getTime() > Date.now() };
  } catch {
    return dead;
  } finally {
    await page.close();
  }
}

/** True only when the apply flow will actually render. */
export async function verifySignedIn(context: BrowserContext): Promise<boolean> {
  return (await sessionLiveness(context)).live;
}

/** Record the session file so a stray commit cannot carry it. */
export async function ensureIgnored(syncRoot: string): Promise<void> {
  // sync/ is already gitignored wholesale; this writes a local marker so the
  // reason is discoverable from the directory rather than only from this file.
  const note = join(syncRoot, "SEEK-SESSION-README.txt");
  if (existsSync(note)) return;
  await mkdir(syncRoot, { recursive: true });
  await writeFile(
    note,
    "seek-session.json is a signed-in SEEK session cookie.\n" +
      "Anyone holding it is signed in as you until SEEK expires it.\n" +
      "It is never committed (sync/ is gitignored) and never synced to the Pi.\n" +
      "Delete it to sign out. Re-create it with: npm run apply -- --seek-login\n",
    "utf8",
  );
}
