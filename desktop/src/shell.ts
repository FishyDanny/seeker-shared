// The window's own behaviour: the four-step wizard, and the strip along the top.
//
// It has no Node and no filesystem. Everything it can do is on `window.seeker`,
// which is the fixed list in preload.ts.
//
// The wizard's ordering is the whole design. Somebody who has just downloaded
// this has, in order: no idea where their dashboard is, no session, no chosen
// profile, no browser to search with, and no schedule. Each step asks for
// exactly one of those and cannot be reached until the one before it is true —
// so there is never a screen where the honest answer is "it depends what you did
// earlier".

export {};

interface RunEvent {
  kind: "step" | "log" | "done";
  step?: string;
  text: string;
  ok?: boolean;
}

interface SettingsView {
  server: string;
  profile: string;
  dailyAt: string;
  lastRunAt: string;
  setupDone: boolean;
  hasToken: boolean;
}

interface SeekerApi {
  getSettings(): Promise<SettingsView>;
  saveSettings(patch: Record<string, unknown>): Promise<SettingsView>;
  openSite(server: string): Promise<{ ok: boolean; detail?: string }>;
  showSite(visible: boolean): Promise<boolean>;
  connect(): Promise<{ ok: boolean; profiles?: string[]; detail?: string }>;
  browsersStatus(): Promise<{ present: boolean }>;
  downloadBrowser(): Promise<{ ok: boolean }>;
  /** Whether the mail reader is installed, and whether a mailbox is connected. */
  mailStatus(): Promise<{ installed: boolean; connected: boolean; address: string | null }>;
  installMail(): Promise<{ ok: boolean }>;
  /** The app password stops here. Nothing in the main process sends it on. */
  connectMail(
    address: string,
    appPassword: string,
  ): Promise<{ ok: boolean; detail?: string; address?: string | null }>;
  disconnectMail(): Promise<{ ok: boolean }>;
  openGoogleAppPasswords(): Promise<{ ok: boolean }>;
  runNow(): Promise<{ ok: boolean; detail?: string }>;
  /**
   * `present` is whether SEEK is signed in on this machine; `applyingOn` is the
   * standing policy on the website. Null means it could not be asked — which is
   * not the same as off, and must not be drawn as off.
   */
  seekStatus(): Promise<{ present: boolean; applyingOn: boolean | null }>;
  /** Navigate the embedded site to the Settings page. Opens it; changes nothing. */
  openSettings(): Promise<{ ok: boolean }>;
  /** Applications whose form has been read and answered, for the person to send. */
  handovers(): Promise<{ ok: boolean; rows?: HandoverRow[]; detail?: string }>;
  /** Open one with the answers already in it. Never sends it. */
  fillIn(jobId: string): Promise<{ ok: boolean; filled?: number; outstanding?: number; detail?: string }>;
  connectSeek(): Promise<{ ok: boolean; detail?: string }>;
  applyNow(): Promise<{ ok: boolean; detail?: string }>;
  runState(): Promise<{ running: boolean }>;
  reset(): Promise<{ ok: boolean; settings?: SettingsView }>;
  /** The strip's Settings dialog. Says what was chosen; performs nothing itself. */
  appSettings(): Promise<{ action: "schedule" | "site" | "signout" | "cancel" }>;
  onRunEvent(cb: (e: RunEvent) => void): void;
  onBrowserProgress(cb: (line: string) => void): void;
  onMailProgress(cb: (line: string) => void): void;
  onSettings(cb: (s: SettingsView) => void): void;
}

declare global {
  interface Window {
    seeker: SeekerApi;
  }
}

const api = window.seeker;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`missing element: ${id}`);
  return node as T;
}

// --- wizard -----------------------------------------------------------------

let settings: SettingsView | null = null;

function showStep(n: number): void {
  for (let i = 0; i < 4; i += 1) {
    el(`step${String(i)}`).classList.toggle("hide", i !== n);
    el(`dot${String(i)}`).classList.toggle("on", i <= n);
  }
  // The site is visible only on the sign-in step, where the person is meant to
  // be looking at it. Everywhere else the wizard owns the window.
  void api.showSite(n === 1);
  el("wizard").classList.add("on");
  // ...and on that one step the wizard shrinks to the strip the site does not
  // cover. A full-height wizard there puts its own button underneath the
  // website, which is unreachable and looks like a broken header.
  el("wizard").classList.toggle("compact", n === 1);
}

function finishWizard(): void {
  el("wizard").classList.remove("on");
  el("wizard").classList.remove("compact");
  void api.showSite(true);
}

/**
 * What the person asked for on the first screen.
 *
 * Read once when they press Continue, so unticking something after the fact
 * cannot leave a half-finished download with no card to watch it on.
 */
const wanted = { browser: true, mail: true };

el("startSetup").addEventListener("click", () => {
  wanted.browser = el<HTMLInputElement>("wantBrowser").checked;
  wanted.mail = el<HTMLInputElement>("wantMail").checked;
  showStep(1);
});

el("connect").addEventListener("click", () => {
  void (async () => {
    const err = el("connectErr");
    err.classList.add("hide");
    const result = await api.connect();
    if (!result.ok) {
      err.textContent = result.detail ?? "Could not connect.";
      err.classList.remove("hide");
      return;
    }
    const select = el<HTMLSelectElement>("profile");
    select.innerHTML = "";
    for (const slug of result.profiles ?? []) {
      const option = document.createElement("option");
      option.value = slug;
      option.textContent = slug;
      select.appendChild(option);
    }
    if ((result.profiles ?? []).length === 0) {
      // Said plainly rather than left as an empty dropdown, which reads as a
      // broken control rather than as an account with nothing set up yet.
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No job search set up yet — do that on the website first";
      select.appendChild(option);
    }
    showStep(2);
    void refreshBrowserState();
    void refreshMailState();
  })();
});

async function refreshBrowserState(): Promise<void> {
  el("browserCard").classList.toggle("hide", !wanted.browser);
  el("mailCard").classList.toggle("hide", !wanted.mail);

  const { present } = await api.browsersStatus();
  el("browserState").textContent = present
    ? "Ready — the browser is already downloaded."
    : "Not downloaded yet.";
  el("browserState").className = present ? "note good" : "note warn";
  el("getBrowser").classList.toggle("hide", present);

  // Only the browser gates Continue.
  //
  // Without it nothing can search at all, so continuing would mean finishing
  // setup with an app that cannot do the thing it is for. Mail is different:
  // it is worth having and its absence costs a person nothing but checking
  // their own inbox, and somebody who cannot get an app password right now
  // must not be stuck on this screen because of it.
  el<HTMLButtonElement>("toSchedule").disabled = wanted.browser && !present;
}

/** The mail card: install, then connect, then say which address. */
async function refreshMailState(): Promise<void> {
  if (!wanted.mail) return;
  const status = await api.mailStatus();
  const state = el("mailState");

  if (status.connected) {
    state.textContent = `Reading ${status.address ?? "your mailbox"}.`;
    state.className = "note good";
    el("mailForm").classList.add("hide");
    return;
  }
  if (!status.installed) {
    state.textContent = "Setting up the mail reader…";
    state.className = "note";
    el("mailForm").classList.add("hide");
    el("mailLog").classList.remove("hide");
    const result = await api.installMail();
    if (!result.ok) {
      // Not fatal, and said so. Everything else on this screen still works.
      state.textContent =
        "The mail reader could not be set up, so replies will not be read. Everything else works.";
      state.className = "note bad";
      return;
    }
  }
  state.textContent = "Connect the mailbox employers reply to.";
  state.className = "note";
  el("mailForm").classList.remove("hide");
}

el("googlePage").addEventListener("click", () => {
  void api.openGoogleAppPasswords();
});

api.onMailProgress((line: string) => {
  const log = el("mailLog");
  log.textContent = `${log.textContent ?? ""}${line}
`;
  log.scrollTop = log.scrollHeight;
});

el("mailConnect").addEventListener("click", () => {
  void (async () => {
    const button = el<HTMLButtonElement>("mailConnect");
    const err = el("mailErr");
    err.classList.add("hide");
    button.disabled = true;
    button.textContent = "Checking…";
    // Proved against the real mailbox before it is called connected. A wrong
    // password that is only discovered by a run at 3am reads as a mailbox with
    // no replies in it, which is the failure this whole area is written
    // against.
    const result = await api.connectMail(
      el<HTMLInputElement>("mailAddress").value,
      el<HTMLInputElement>("mailPassword").value,
    );
    button.disabled = false;
    button.textContent = "Connect";
    if (!result.ok) {
      err.textContent = result.detail ?? "That did not work.";
      err.classList.remove("hide");
      return;
    }
    // Cleared on success so the 16 letters are not left sitting in a form.
    el<HTMLInputElement>("mailPassword").value = "";
    await refreshMailState();
  })();
});

el("getBrowser").addEventListener("click", () => {
  void (async () => {
    const button = el<HTMLButtonElement>("getBrowser");
    button.disabled = true;
    button.textContent = "Downloading…";
    el("browserLog").classList.remove("hide");
    const result = await api.downloadBrowser();
    button.disabled = false;
    button.textContent = "Download it";
    if (!result.ok) {
      el("browserState").textContent =
        "The download did not finish. Check your connection and try again.";
      el("browserState").className = "note bad";
      return;
    }
    await refreshBrowserState();
  })();
});

api.onBrowserProgress((line: string) => {
  const log = el("browserLog");
  log.textContent = `${log.textContent ?? ""}${line}\n`;
  log.scrollTop = log.scrollHeight;
});

el("toSchedule").addEventListener("click", () => {
  void (async () => {
    const profile = el<HTMLSelectElement>("profile").value;
    await api.saveSettings({ profile });
    showStep(3);
  })();
});

el("finish").addEventListener("click", () => {
  void (async () => {
    const dailyAt = el<HTMLInputElement>("dailyAt").value || "07:30";
    settings = await api.saveSettings({ dailyAt, setupDone: true });
    finishWizard();
    paintStatus();
  })();
});

// --- the strip --------------------------------------------------------------

const logLines: string[] = [];

function paintStatus(): void {
  if (settings === null) return;
  const title = el("statusTitle");
  const line = el("statusLine");

  if (!settings.setupDone) {
    title.textContent = "Setting up…";
    line.textContent = "";
    return;
  }
  title.textContent = settings.profile === "" ? "Seeker" : `Seeker — ${settings.profile}`;
  // "Never" said out loud rather than left blank. A blank slot and a machine
  // that has never run once look the same, and only one of them needs doing
  // something about.
  const last =
    settings.lastRunAt === ""
      ? "has not looked for jobs yet"
      : `last looked ${new Date(settings.lastRunAt).toLocaleString()}`;
  const daily = settings.dailyAt === "" ? "only when you ask" : `every day at ${settings.dailyAt}`;
  line.textContent = `${last} · ${daily}`;
  void paintApplyButton();
}

/**
 * The Applying button says what state applying is in, not just where the panel is.
 *
 * It read "Applying…" -- a label that looks like a progress report -- while
 * saying nothing about whether anything could be sent. Three facts decide
 * that and the button now carries the one that is blocking, if any: no SEEK
 * session on this machine, applying switched off on the website, or neither.
 */
async function paintApplyButton(): Promise<void> {
  if (settings === null || !settings.setupDone) return;
  const button = el<HTMLButtonElement>("applyBtn");
  try {
    const seek = await api.seekStatus();
    if (!seek.present) {
      button.textContent = "Applying · not signed in to SEEK";
      button.className = "quiet warn";
    } else if (seek.applyingOn === false) {
      button.textContent = "Applying · off";
      button.className = "quiet";
    } else if (seek.applyingOn === null) {
      button.textContent = "Applying · cannot check";
      button.className = "quiet";
    } else {
      button.textContent = "Applying · on";
      button.className = "quiet good";
    }
  } catch {
    button.textContent = "Applying";
    button.className = "quiet";
  }
}

el("runBtn").addEventListener("click", () => {
  void (async () => {
    const button = el<HTMLButtonElement>("runBtn");
    button.disabled = true;
    button.textContent = "Looking…";
    logLines.length = 0;
    el("report").classList.add("on");
    await api.runNow();
    button.disabled = false;
    button.textContent = "Look for jobs now";
  })();
});

// --- applying ---------------------------------------------------------------
//
// Opening the panel asks what the state actually is rather than assuming.
// Whether SEEK is signed in on this machine is a fact about this machine, and it
// changes when somebody signs in from here — so it is read each time the panel
// opens, not cached from startup.
interface HandoverRow {
  jobId: string;
  title: string;
  company: string;
  formUrl: string;
  answered: number;
  outstanding: number;
  /** An Ashby or Workable role, filled from the page when it opens. */
  live: boolean;
}

/**
 * The applications this person finishes themselves.
 *
 * Three states, said apart. Nothing prepared yet is not the same as the website
 * being unreachable, and neither is the same as a list — an empty area would
 * read as all three.
 */
async function paintHandovers(): Promise<void> {
  const note = el("handoverNote");
  const list = el("handoverList");
  list.innerHTML = "";
  note.textContent = "Checking…";

  const res = await api.handovers();
  if (!res.ok) {
    note.textContent =
      res.detail ?? "The website could not be asked which applications are ready.";
    return;
  }
  const rows = res.rows ?? [];
  if (rows.length === 0) {
    note.textContent =
      "Nothing prepared yet. Once a job is scored highly enough, its form is read and the " +
      "answers gathered, and it appears here.";
    return;
  }
  note.textContent =
    `${String(rows.length)} ready. These employers check that a person is applying, so you ` +
    "press send yourself — the answers are already in the boxes.";
  for (const row of rows) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = row.live
      ? `${row.title}${row.company === "" ? "" : ` — ${row.company}`} (filled in when the form opens)`
      : `${row.title}${row.company === "" ? "" : ` — ${row.company}`} (${String(row.answered)} answered` +
        `${row.outstanding > 0 ? `, ${String(row.outstanding)} for you` : ""})`;
    const button = document.createElement("button");
    button.textContent = "Fill it in";
    button.addEventListener("click", () => {
      void (async () => {
        button.disabled = true;
        button.textContent = "Opening…";
        const done = await api.fillIn(row.jobId);
        button.disabled = false;
        button.textContent = done.ok ? "Opened" : "Try again";
        if (!done.ok) note.textContent = done.detail ?? "That could not be opened.";
        else if ((done.outstanding ?? 0) > 0) {
          note.textContent =
            `Opened with ${String(done.filled ?? 0)} answers filled in. ` +
            `${String(done.outstanding)} question(s) are left for you in the window.`;
        } else {
          note.textContent = `Opened with ${String(done.filled ?? 0)} answers filled in. Read it, then send it.`;
        }
      })();
    });
    li.appendChild(label);
    li.appendChild(button);
    list.appendChild(li);
  }
}

async function paintApplying(): Promise<void> {
  const seek = await api.seekStatus();
  void paintHandovers();

  // Two things stand between here and an application, and this read only one.
  //
  // A person whose standing policy is off — which every new account's is, since
  // it stays off until they type a phrase on the website — was told "Ready",
  // pressed Apply now and got nothing. Switched off and nothing eligible looked
  // identical, which is the failure this whole system is written against.
  //
  // The switch is deliberately not offered here. It lives on the website behind
  // a typed phrase, and a second way to turn it on would be a second
  // authorisation. This says where it is.
  const applyingOff = seek.applyingOn === false;
  el("seekRow").classList.toggle("hide", seek.present);
  el("policyRow").classList.toggle("hide", !applyingOff);
  el("applyRow").classList.toggle("hide", !seek.present || applyingOff);

  el("applyState").textContent = applyingOff
    ? "Applying is switched off for your account, so nothing will be sent."
    : !seek.present
      ? "Not ready yet."
      : seek.applyingOn === null
        ? "Signed in to SEEK. The website could not be reached just now, so whether applying is switched on could not be checked."
        : "Ready. Whether anything is actually sent depends on the limits you set on the website — how many a day, and how good a match a job has to be.";
}

el("applyBtn").addEventListener("click", () => {
  void (async () => {
    el("report").classList.remove("on");
    el("applying").classList.toggle("on");
    if (el("applying").classList.contains("on")) await paintApplying();
  })();
});
el("applyingClose").addEventListener("click", () => {
  el("applying").classList.remove("on");
});

// Opens the website's own Settings page. The switch is not offered here.
el("policyBtn").addEventListener("click", () => {
  void api.openSettings();
});

el("seekBtn").addEventListener("click", () => {
  void (async () => {
    const button = el<HTMLButtonElement>("seekBtn");
    button.disabled = true;
    button.textContent = "A window is opening…";
    logLines.length = 0;
    await api.connectSeek();
    button.disabled = false;
    button.textContent = "Sign in to SEEK";
    await paintApplying();
    await paintApplyButton();
  })();
});

el("applyNow").addEventListener("click", () => {
  void (async () => {
    const button = el<HTMLButtonElement>("applyNow");
    button.disabled = true;
    button.textContent = "Applying…";
    logLines.length = 0;
    el("applying").classList.remove("on");
    el("report").classList.add("on");
    await api.applyNow();
    button.disabled = false;
    button.textContent = "Apply now";
  })();
});

el("reportBtn").addEventListener("click", () => {
  el("applying").classList.remove("on");
  el("report").classList.toggle("on");
});
el("reportClose").addEventListener("click", () => {
  el("report").classList.remove("on");
});

el("settingsBtn").addEventListener("click", () => {
  void (async () => {
    const choice = await api.appSettings();
    if (choice.action === "schedule") {
      // The schedule step of the wizard, on its own. Finishing it saves the
      // time and returns to the site exactly as first-run setup does.
      showStep(3);
      return;
    }
    if (choice.action === "site") {
      void api.openSettings();
      return;
    }
    if (choice.action !== "signout") return;
    const result = await api.reset();
    if (result.ok && result.settings !== undefined) {
      settings = result.settings;
      showStep(0);
      paintStatus();
    }
  })();
});

api.onRunEvent((event: RunEvent) => {
  // Steps and conclusions are kept; the raw output of a scraper is not. Somebody
  // watching this wants to know what is happening, and a wall of scraper logging
  // buries the one line that says what came of it. The full output is still on
  // the server's own report.
  if (event.kind === "log" && logLines.length > 200) return;
  logLines.push(event.text);
  el("reportLog").textContent = logLines.join("\n");
  el("reportLog").scrollTop = el("reportLog").scrollHeight;

  if (event.kind === "step" || event.kind === "done") {
    el("statusLine").textContent = event.text;
  }
  if (event.kind === "done") {
    el("statusLine").className = event.ok === true ? "line good" : "line warn";
  }
});

api.onSettings((next: SettingsView) => {
  settings = next;
  paintStatus();
});

void (async () => {
  const initial = await api.getSettings();
  settings = initial;
  paintStatus();
  if (!initial.setupDone) {
    // Step 0 is now "what to set up" rather than "where is the dashboard", so
    // it is where a fresh install starts regardless of the address. Somebody
    // returning mid-setup, with a token already minted, resumes where they
    // stopped -- and takes both components with them, because they answered
    // that question on a screen they are not being shown again.
    showStep(initial.hasToken ? 2 : 0);
    if (initial.hasToken) {
      void refreshBrowserState();
      void refreshMailState();
    }
  } else {
    finishWizard();
  }
})();
