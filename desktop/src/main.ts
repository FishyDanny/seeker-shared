// The app itself: one window, showing the real dashboard, with a strip along the
// top that says what this machine is doing.
//
// ## Why the dashboard is the website
//
// "Sync the dashboards between the app and the website" has two possible
// answers. One is to build a second dashboard here and keep it in step, which
// means two implementations of every screen and a synchronisation problem
// underneath them. The other is for there to be one dashboard, which both the
// browser and this window point at.
//
// The second is what this does, and it is not a shortcut. The record lives on
// the server: statuses, notes, authorisations, the submission ledger. A local
// copy of any of that would have to be merged back, and the submission ledger in
// particular is append-only and irreplaceable — overwriting one host's copy with
// another's does not lose a file, it re-applies to an employer.
//
// So this app holds no record. It runs the work that needs a real browser and a
// real machine, hands the results back, and shows the same page the website
// shows.
//
// ## Why signing in happens in the page, not in a form here
//
// The app never sees a password. The person signs in on the real site, in the
// view below, exactly as they would in a browser — same page, same URL bar
// underneath, same everything. Afterwards the app asks that signed-in session
// for a token of its own, which is what the background work uses.
//
// A native sign-in form would mean this app handling somebody's password to send
// it somewhere. There is no reason for it to ever hold one.

import { app, BrowserWindow, WebContentsView, ipcMain, shell, dialog, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { chromiumPresent, downloadChromium } from "./core/browsers.js";
import {
  applyOnce,
  connectSeek,
  isRunning,
  runOnce,
  runWorkflow,
  seekSessionPresent,
  type RunEvent,
  apiGet,
} from "./core/runner.js";
import { fetchHandovers, letterText, liveFillTarget } from "./core/handover.js";
import { prefillForm } from "../../pipeline/src/apply/prefill.js";
import { liveFill } from "../../pipeline/src/apply/live-fill.js";
import { loadSettings, saveSettings, viewOf, type SettingsView } from "./core/store.js";
import {
  configuredAddress,
  connectMailbox,
  disconnectMailbox,
  downloadHimalaya,
  himalayaPresent,
  mailConfigured,
} from "./core/mailbox.js";

/** Height of the app's own strip above the dashboard. */
const CHROME_HEIGHT = 92;

let win: BrowserWindow | null = null;
let siteView: WebContentsView | null = null;

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

/**
 * Progress from a run, to the strip and to the page.
 *
 * The launchpad on the website starts runs through the site bridge and has to
 * see them too, so every run event goes to both. The site view gets its own
 * channel name, because it is a different preload with a different, narrower
 * surface, and sharing a name would couple the two.
 */
function broadcastRun(event: RunEvent): void {
  send("run:event", event);
  siteView?.webContents.send("site:run-event", event);
}

/**
 * Whether an invoke came from this app's own strip, or from the dashboard at
 * the address this app is set up for.
 *
 * The site view's preload runs on whatever that view navigates to. Links out
 * open in the real browser, but a redirect or a compromised page is still a
 * page, and one that is not the configured server must not be able to start a
 * search or an application on this machine.
 */
async function trustedSender(e: IpcMainInvokeEvent): Promise<boolean> {
  if (win !== null && e.sender === win.webContents) return true;
  if (siteView === null || e.sender !== siteView.webContents) return false;
  const settings = await loadSettings();
  try {
    const frame = e.senderFrame;
    if (frame === null) return false;
    return new URL(frame.url).origin === new URL(settings.server).origin;
  } catch {
    return false;
  }
}

/**
 * The question asked before anything is sent.
 *
 * Cancel is button 0 and so is `cancelId`, which is what Escape and closing
 * the dialog return. It was `cancelId: 1`, which made Escape mean "Apply now":
 * the one dialog in this app whose whole purpose is to stop an accidental
 * press, answering an accidental keypress with the irreversible choice.
 *
 * This is not a second authorisation and must never become one. The policy
 * authorises; `POST /api/jobs/:id/apply/authorise` records that against a
 * specific plan's hash. This only stops somebody pressing a button by accident.
 */
async function confirmApply(): Promise<boolean> {
  const answer = await dialog.showMessageBox({
    type: "warning",
    buttons: ["Cancel", "Apply now"],
    defaultId: 0,
    cancelId: 0,
    message: "Send applications now?",
    detail:
      "This applies to real jobs, in your name, using the limits you set on the website — " +
      "how many a day, and how good a match a job has to be. It will not apply to anything " +
      "twice, and it stops if it cannot check what has already been sent.\n\n" +
      "You can see everything that goes out on your dashboard afterwards.",
  });
  return answer.response === 1;
}

function layout(): void {
  if (win === null || siteView === null) return;
  const { width, height } = win.getContentBounds();
  siteView.setBounds({ x: 0, y: CHROME_HEIGHT, width, height: Math.max(0, height - CHROME_HEIGHT) });
}

/** Show or hide the website, so the wizard can have the window to itself. */
function showSite(visible: boolean): void {
  if (win === null || siteView === null) return;
  siteView.setVisible(visible);
  if (visible) layout();
}

async function createWindow(): Promise<void> {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Seeker",
    backgroundColor: "#f8fafc",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await win.loadFile(join(__dirname, "..", "static", "shell.html"));

  siteView = new WebContentsView({
    webPreferences: {
      // A persistent partition, so signing in survives closing the app. This is
      // the same thing a browser profile does and for the same reason.
      partition: "persist:seeker",
      contextIsolation: true,
      nodeIntegration: false,
      // The one bridge the site gets: "sign in to SEEK from here". See
      // site-preload.ts for why it is this narrow.
      preload: join(__dirname, "site-preload.cjs"),
    },
  });
  win.contentView.addChildView(siteView);
  siteView.setVisible(false);
  win.on("resize", layout);

  // Links to anywhere else open in the real browser. An employer's job ad is not
  // something to trap inside an app window with no address bar.
  siteView.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  const settings = await loadSettings();
  // Loaded whether or not setup has been done.
  //
  // It used to wait for setup, because setup was where the address was typed.
  // Now the address is known before the app opens, and the sign-in step of the
  // wizard shows the real site behind it -- so there is nothing left to wait
  // for, and waiting would leave that step showing an empty rectangle.
  if (settings.server !== "") {
    // The launchpad, not the board. Inside the app is the one place every
    // button on it runs for real -- searching and applying on this machine --
    // so it is the page somebody opened the app to use.
    await openSite(settings.server, settings.profile, "#/launchpad");
    // Loaded either way, so the sign-in step has the real site behind it.
    // Revealed only when there is no wizard to cover it -- the renderer
    // decides the rest a moment later, and this is what it looks like until
    // then.
    showSite(settings.setupDone);
  }
  send("settings", viewOf(settings));
}

/**
 * Point the embedded site at a page.
 *
 * **It does not decide whether the site is on screen.** It used to end with
 * `showSite(true)`, which was harmless while it was only ever called after
 * setup was finished. Once the site started loading at startup, that call
 * revealed the site while the wizard still owned the window -- and `#wizard`
 * is `position: absolute; inset: 0`, so it covers the 92px header strip that
 * the site view sits below. The result was the wizard visible as a band
 * across the top with the dashboard underneath it: two interfaces at once,
 * neither of them wrong on its own.
 *
 * Visibility now has exactly one owner, the wizard state, and every caller
 * that wants the site on screen asks for it in its own line.
 */
async function openSite(server: string, profile: string, route = "#/"): Promise<void> {
  if (siteView === null) return;
  // The profile travels in the query the way every link on the site does, so a
  // person landing here is looking at their own account rather than whichever
  // one the server happens to default to.
  const query = profile === "" ? "" : `?profile=${encodeURIComponent(profile)}`;
  const url = `${server}/${route}${query}`;
  await siteView.webContents.loadURL(url);
}

/**
 * Ask the signed-in page for a token of this app's own.
 *
 * Run inside the page, so it goes out with the session cookie the person just
 * created by signing in normally. Nothing here touches a password, and the token
 * that comes back is the only credential this app ever stores.
 *
 * It is minted per machine and named after it, so somebody looking at their
 * tokens on the website can tell which is which and revoke one without breaking
 * the others.
 */
async function mintToken(): Promise<{ ok: boolean; token?: string; detail?: string }> {
  if (siteView === null) return { ok: false, detail: "no window" };
  const name = `Seeker app on ${sanitiseHost()}`;
  try {
    const result = (await siteView.webContents.executeJavaScript(
      `(async () => {
         const res = await fetch("/api/auth/tokens", {
           method: "POST",
           credentials: "same-origin",
           headers: { "content-type": "application/json" },
           body: JSON.stringify({ name: ${JSON.stringify(name)} })
         });
         if (!res.ok) return { ok: false, status: res.status };
         const body = await res.json();
         return { ok: true, token: body.token };
       })()`,
      true,
    )) as { ok: boolean; token?: string; status?: number };

    if (!result.ok || typeof result.token !== "string") {
      return {
        ok: false,
        detail:
          result.status === 401
            ? "You are not signed in on this page yet."
            : `The website refused to give this app a key (error ${String(result.status ?? "?")}).`,
      };
    }
    return { ok: true, token: result.token };
  } catch (err: unknown) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function sanitiseHost(): string {
  // Machine names contain all sorts. This is shown on the website's token list,
  // so it is trimmed to something readable rather than passed through.
  const raw = process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? "this computer";
  return raw.replace(/[^A-Za-z0-9 _.-]/g, "").slice(0, 40) || "this computer";
}

/** Which profiles this token can reach, so the wizard can offer a choice. */
async function listProfiles(server: string, token: string): Promise<string[]> {
  try {
    const res = await fetch(`${server}/api/profiles`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { profiles?: Array<{ slug?: unknown }> };
    return (body.profiles ?? [])
      .map((p) => (typeof p.slug === "string" ? p.slug : ""))
      .filter((s) => s !== "");
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// What the window may ask for
// ---------------------------------------------------------------------------

ipcMain.handle("settings:get", async (): Promise<SettingsView> => viewOf(await loadSettings()));

ipcMain.handle("settings:save", async (_e, patch: Partial<Record<string, unknown>>) => {
  const next = await saveSettings(patch as never);
  return viewOf(next);
});

ipcMain.handle("site:open", async (_e, server: string) => {
  const trimmed = String(server).replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    return { ok: false, detail: "That does not look like a web address." };
  }
  await saveSettings({ server: trimmed });
  await openSite(trimmed, "");
  showSite(true);
  return { ok: true };
});

ipcMain.handle("site:show", (_e, visible: boolean) => {
  showSite(Boolean(visible));
  return true;
});

ipcMain.handle("auth:connect", async () => {
  const minted = await mintToken();
  if (!minted.ok || minted.token === undefined) return { ok: false, detail: minted.detail };
  const settings = await saveSettings({ token: minted.token });
  const profiles = await listProfiles(settings.server, settings.token);
  return { ok: true, profiles };
});

ipcMain.handle("browsers:status", async () => ({ present: await chromiumPresent() }));

ipcMain.handle("browsers:download", async () => {
  const ok = await downloadChromium((p) => send("browsers:progress", p));
  return { ok };
});

// --- reading this person's mail, on this person's machine ------------------
//
// The app password is typed here and stays here. core/mailbox.ts records why
// that does not break the rule in server/src/gmail.ts against collecting other
// people's app passwords: that rule is about storing them on a machine somebody
// else administers, and this is the person's own laptop.
//
// **Nothing below sends it anywhere.** There is no fetch in this section.

ipcMain.handle("mail:status", async () => ({
  installed: himalayaPresent(),
  connected: mailConfigured(),
  address: await configuredAddress(),
}));

ipcMain.handle("mail:install", async () => {
  const ok = await downloadHimalaya((p) => send("mail:progress", p));
  return { ok };
});

ipcMain.handle("mail:connect", async (_e, address: string, appPassword: string) => {
  const problem = await connectMailbox(String(address), String(appPassword));
  return { ok: problem === null, detail: problem ?? undefined, address: await configuredAddress() };
});

ipcMain.handle("mail:disconnect", async () => {
  await disconnectMailbox();
  return { ok: true };
});

// Opened in the real browser rather than inside this window. It is a Google
// sign-in page, and asking somebody to sign in to Google inside an app window
// with no address bar is exactly the shape of the thing they should refuse.
ipcMain.handle("mail:googlePage", async () => {
  await shell.openExternal("https://myaccount.google.com/apppasswords");
  return { ok: true };
});

ipcMain.handle("run:now", async () => {
  if (isRunning()) return { ok: false, detail: "It is already running." };
  const ok = await runOnce(broadcastRun);
  await saveSettings({ lastRunAt: new Date().toISOString() });
  send("settings", viewOf(await loadSettings()));
  return { ok };
});

/**
 * What actually stands between this machine and an application being sent.
 *
 * Two separate things, and the panel used to read only the first. A person
 * whose standing policy is off — which every new account's is, because it stays
 * off until they type a phrase on the website — was told "Ready", pressed Apply
 * now, and nothing happened. That is the empty result this whole system is
 * written to prevent: switched off and nothing eligible look identical.
 *
 * The policy is read from the server, never from anything here. It cannot be
 * edited on this machine and this does not edit it; it asks.
 */
/**
 * Show the website's Settings page in the view this app already is.
 *
 * Not a new window and not a copy of the setting. The switch lives on the site,
 * behind a typed phrase, and this only navigates to it — the app must not become
 * a second place applying can be turned on.
 */
ipcMain.handle("site:settings", async () => {
  const settings = await loadSettings();
  if (settings.server === "") return { ok: false };
  await openSite(settings.server, settings.profile, "#/settings");
  // Asked for explicitly, because opening a page is now a separate act from
  // showing one.
  showSite(true);
  return { ok: true };
});

/**
 * The applications a person can finish now, and filling one in.
 *
 * Employer boards check that a person is applying, so nothing may submit one.
 * This opens the form with the answers already in it and hands over — it never
 * locates a submit control, and must not gain one.
 */
ipcMain.handle("handover:list", async () => {
  try {
    return { ok: true, rows: await fetchHandovers((path) => apiGet(path)) };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
});

/**
 * Open one role's form with the answers in it, and leave the window open.
 *
 * Shared by the app's own strip and the dashboard's "Fill it in for me", so
 * there is one way a form gets filled. The id is checked against the shape a
 * job id has before it goes into a URL, as the server checks it again.
 */
async function fillHandover(jobId: unknown): Promise<{ ok: boolean; detail?: string; filled?: number; outstanding?: number }> {
  if (typeof jobId !== "string" || !/^[a-z0-9][a-z0-9-]{0,199}$/i.test(jobId)) {
    return { ok: false, detail: "That is not a role id." };
  }
  try {
    const res = await apiGet(`/api/jobs/${encodeURIComponent(jobId)}/apply`);
    if (res.status !== 200) return { ok: false, detail: "That application could not be read." };
    const view = JSON.parse(res.body) as {
      plan: Parameters<typeof prefillForm>[0] | null;
      bank?: Parameters<typeof liveFill>[1];
    };
    if (view.plan === null) {
      // An Ashby or Workable role has no plan, by design: its form is never read
      // in advance. It is filled as it stands on screen, at this click, and
      // nothing it shows is kept (pipeline/src/apply/live-fill.ts).
      const list = await apiGet("/api/handovers");
      const target = list.status === 200 ? liveFillTarget(list.body, jobId) : null;
      if (target === null || view.bank === undefined) return { ok: false, detail: "That role has no form to fill in." };
      const letterRes = await apiGet(`/api/jobs/${encodeURIComponent(jobId)}/cover-letter`);
      const letter = letterRes.status === 200 ? letterText(letterRes.body) : null;
      const live = await liveFill(target, view.bank, letter);
      if (!live.formFound) {
        return {
          ok: false,
          detail: live.open
            ? "No application form appeared within five minutes. On Workable, press Apply in that window, then choose Fill it in again."
            : "The window was closed before the form appeared.",
        };
      }
      return { ok: true, filled: live.filled.length, outstanding: live.unanswered.length + live.missing.length };
    }
    const filled = await prefillForm(view.plan);
    // The window is left open on purpose: it is the thing this produced. The
    // person reads it, answers what is left, and sends it themselves.
    return {
      ok: true,
      filled: filled.filled.length,
      outstanding: filled.unanswered.length + filled.missing.length,
    };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

ipcMain.handle("handover:open", async (_e, jobId: string) => await fillHandover(jobId));

ipcMain.handle("seek:status", async () => {
  const present = await seekSessionPresent();
  let applyingOn: boolean | null = null;
  try {
    const settings = await loadSettings();
    const res = await fetch(`${settings.server}/api/apply-policy?profile=${encodeURIComponent(settings.profile)}`, {
      headers: { authorization: `Bearer ${settings.token}` },
    });
    if (res.ok) {
      const body = (await res.json()) as { profiles?: Record<string, { enabled?: boolean }> };
      applyingOn = body.profiles?.[settings.profile]?.enabled === true;
    }
  } catch {
    // Unreachable is not "off". Saying off would send somebody to the website to
    // switch on something that is already on; null draws neither claim.
    applyingOn = null;
  }
  return { present, applyingOn };
});

ipcMain.handle("seek:connect", async (e) => {
  if (!(await trustedSender(e))) return { ok: false, detail: "Not allowed from this page." };
  if (isRunning()) return { ok: false, detail: "Something is already running." };
  const ok = await connectSeek(broadcastRun);
  return { ok };
});

/**
 * Apply, once, on this machine.
 *
 * Behind a confirmation, and the confirmation names the two things somebody
 * would want to have understood before pressing it: that real applications go to
 * real employers under their name, and that what limits it is the setting they
 * made on the website rather than anything decided here.
 *
 * This is not a second authorisation and must never become one. The policy
 * authorises; `POST /api/jobs/:id/apply/authorise` records that against a
 * specific plan's hash. This dialog only stops somebody pressing a button by
 * accident.
 */
ipcMain.handle("apply:now", async () => {
  if (isRunning()) return { ok: false, detail: "Something is already running." };
  if (!(await confirmApply())) return { ok: false, detail: "cancelled" };
  const ok = await applyOnce(broadcastRun);
  return { ok };
});

// ---------------------------------------------------------------------------
// What the dashboard's launchpad may ask for, through site-preload.ts
// ---------------------------------------------------------------------------
//
// Each is a thing the strip above already offers, reached from a second place.
// None of them decides anything: applying still asks through `confirmApply`,
// still pulls its policy from the website, and still cannot be turned on here.

ipcMain.handle("site:search", async (e) => {
  if (!(await trustedSender(e))) return { ok: false, detail: "Not allowed from this page." };
  if (isRunning()) return { ok: false, detail: "Something is already running." };
  const ok = await runOnce(broadcastRun, { then: null });
  await saveSettings({ lastRunAt: new Date().toISOString() });
  send("settings", viewOf(await loadSettings()));
  return { ok };
});

ipcMain.handle("site:apply", async (e) => {
  if (!(await trustedSender(e))) return { ok: false, detail: "Not allowed from this page." };
  if (isRunning()) return { ok: false, detail: "Something is already running." };
  if (!(await confirmApply())) return { ok: false, detail: "cancelled" };
  const ok = await applyOnce(broadcastRun);
  return { ok };
});

ipcMain.handle("site:workflow", async (e) => {
  if (!(await trustedSender(e))) return { ok: false, detail: "Not allowed from this page." };
  if (isRunning()) return { ok: false, detail: "Something is already running." };
  const ok = await runWorkflow(broadcastRun, confirmApply);
  await saveSettings({ lastRunAt: new Date().toISOString() });
  send("settings", viewOf(await loadSettings()));
  return { ok };
});

// The dashboard's hand-over list asking this machine to fill one form in. It
// sends nothing: `prefillForm` never locates a submit control.
ipcMain.handle("site:fill-form", async (e, jobId: unknown) => {
  if (!(await trustedSender(e))) return { ok: false, detail: "Not allowed from this page." };
  return await fillHandover(jobId);
});

ipcMain.handle("site:run-state", async (e) => {
  if (!(await trustedSender(e))) return { running: false };
  return { running: isRunning() };
});

ipcMain.handle("run:state", () => ({ running: isRunning() }));

/**
 * What "Settings" on the strip offers.
 *
 * It used to go straight to the sign-out confirmation, so the one button
 * labelled Settings did the one thing nobody opens Settings for. The app has
 * exactly two settings of its own -- when it runs, and which account it is
 * signed in as -- and this names both. Everything else about the job search is
 * on the website, which is what the third choice opens.
 */
ipcMain.handle("app:settings", async (): Promise<{ action: "schedule" | "site" | "signout" | "cancel" }> => {
  const settings = await loadSettings();
  const daily = settings.dailyAt === "" ? "only when you ask" : `every day at ${settings.dailyAt}`;
  const answer = await dialog.showMessageBox({
    type: "none",
    buttons: ["Cancel", "Change when it runs", "Open the website's settings", "Sign this app out"],
    defaultId: 1,
    cancelId: 0,
    message: "This app's settings",
    detail:
      `Signed in as ${settings.profile === "" ? "nobody yet" : settings.profile} at ${settings.server}.\n` +
      `It looks for jobs ${daily}.\n\n` +
      "How many applications a day, how good a match has to be, and whether applying is on at " +
      "all are set on the website, not here.",
  });
  if (answer.response === 1) return { action: "schedule" };
  if (answer.response === 2) return { action: "site" };
  if (answer.response === 3) return { action: "signout" };
  return { action: "cancel" };
});

ipcMain.handle("app:reset", async () => {
  // Deliberately does NOT revoke the token on the server. Signing out of an app
  // and destroying a credential another machine might be using are different
  // acts, and the website's own AI page is where tokens are listed and revoked.
  const answer = await dialog.showMessageBox({
    type: "question",
    buttons: ["Cancel", "Sign out"],
    defaultId: 0,
    cancelId: 0,
    message: "Sign this app out?",
    detail:
      "It will forget the website address and its key, and you will set it up again. " +
      "Nothing on your dashboard changes, and the key stays listed on the website until " +
      "you remove it there.",
  });
  if (answer.response !== 1) return { ok: false };
  await saveSettings({ token: "", profile: "", setupDone: false });
  showSite(false);
  return { ok: true, settings: viewOf(await loadSettings()) };
});

// ---------------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------------

/**
 * Check every minute whether today's run is due.
 *
 * A minute-resolution poll rather than one long timer, because a laptop sleeps.
 * A timer set for 07:30 on a machine that is closed at 07:30 fires late or not
 * at all depending on the platform; a poll notices as soon as the machine is
 * awake and the time has passed, which is the behaviour somebody expects from
 * "run it every morning".
 *
 * It runs at most once per calendar day. `lastRunAt` is compared by local date
 * rather than by elapsed hours, so a run at 07:31 and one at 23:59 the same day
 * are the same day.
 */
function startScheduler(): void {
  setInterval(() => {
    void (async () => {
      if (isRunning()) return;
      const settings = await loadSettings();
      if (!settings.setupDone || settings.dailyAt === "" || settings.token === "") return;

      const now = new Date();
      const [h, m] = settings.dailyAt.split(":").map((n) => Number(n));
      if (Number.isNaN(h) || Number.isNaN(m)) return;

      const dueToday = new Date(now);
      dueToday.setHours(h, m, 0, 0);
      if (now < dueToday) return;

      if (settings.lastRunAt !== "") {
        const last = new Date(settings.lastRunAt);
        if (last.toDateString() === now.toDateString()) return;
      }

      broadcastRun({ kind: "step", text: "Starting today's search…" });
      await runOnce(broadcastRun);
      await saveSettings({ lastRunAt: new Date().toISOString() });
      send("settings", viewOf(await loadSettings()));
    })();
  }, 60_000);
}

void app.whenReady().then(async () => {
  await createWindow();
  startScheduler();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
