// What this installation of the app remembers between launches.
//
// One JSON file in Electron's userData directory. Not a database, not a
// keychain: it holds a server address, a profile slug, a schedule, and one
// personal access token.
//
// ## About that token
//
// It is a credential and it is stored in a plain file, and that is a deliberate
// trade rather than an oversight. The alternative is the OS keychain, which on
// Linux means a native dependency and a prompt on every launch, and on Windows
// means DPAPI bound to the machine — both of which are real work for a token
// that: reaches only the profiles its account owns, cannot change a password,
// cannot mint another token, and cannot administer anything. It is revocable
// from the AI page at any time, and revoking it is the whole recovery story.
//
// What is NOT stored here, ever: the person's password. The app never sees one.
// They sign in on the real dashboard, in a real browser view, against the real
// site — and the app mints its worker token from that session afterwards.

import { app } from "electron";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface Settings {
  /** Where the dashboard lives, e.g. https://seeker.example. No trailing slash. */
  server: string;
  /** The worker's token, minted from a signed-in session. Empty until then. */
  token: string;
  /** Which profile this machine works on. */
  profile: string;
  /** Local time of day to run, as "HH:MM". Empty means only when asked. */
  dailyAt: string;
  /** ISO timestamp of the last run that finished, successful or not. */
  lastRunAt: string;
  /** Whether the first-run wizard has been completed. */
  setupDone: boolean;
}

/**
 * Where the dashboard is, unless this install was built for somewhere else.
 *
 * The first screen of this app used to ask. That was one question too many for
 * the first thing somebody sees after installing: they had just downloaded it
 * from the site, so the app was asking for an address they had reached in order
 * to obtain the app. Nobody who could not answer it should have had the
 * installer in the first place.
 *
 * Baked at build time so a different install can point elsewhere, rather than
 * hard-coded in three places. A person can still change it: the stored value
 * wins, and it is only consulted when nothing is stored.
 */
export const HOME_SERVER = (process.env.SEEKER_HOME_URL ?? "https://seeker.example.com")
  .trim()
  .replace(/\/+$/, "");

const DEFAULTS: Settings = {
  server: HOME_SERVER,
  token: "",
  profile: "",
  dailyAt: "07:30",
  lastRunAt: "",
  setupDone: false,
};

function file(): string {
  return join(app.getPath("userData"), "settings.json");
}

/** Where scraped ads and the pulled profile live on this machine. */
export function dataRoot(): string {
  return join(app.getPath("userData"), "seeker-data");
}

let cached: Settings | null = null;

export async function loadSettings(): Promise<Settings> {
  if (cached !== null) return cached;
  try {
    const raw = JSON.parse(await readFile(file(), "utf8")) as Partial<Settings>;
    // Field by field rather than a spread of whatever was in the file, so a
    // hand-edited or half-written settings file cannot introduce a type the
    // rest of the app does not expect.
    cached = {
      // An empty stored value is treated as absent, not as an answer. Settings
      // written before there was a default hold "", and honouring that would
      // leave those installs asking a question this version no longer has a
      // screen for.
      server:
        typeof raw.server === "string" && raw.server.trim() !== ""
          ? raw.server.replace(/\/+$/, "")
          : DEFAULTS.server,
      token: typeof raw.token === "string" ? raw.token : DEFAULTS.token,
      profile: typeof raw.profile === "string" ? raw.profile : DEFAULTS.profile,
      dailyAt: /^\d{2}:\d{2}$/.test(String(raw.dailyAt)) ? String(raw.dailyAt) : DEFAULTS.dailyAt,
      lastRunAt: typeof raw.lastRunAt === "string" ? raw.lastRunAt : DEFAULTS.lastRunAt,
      setupDone: raw.setupDone === true,
    };
  } catch {
    cached = { ...DEFAULTS };
  }
  return cached;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings();
  const next: Settings = { ...current, ...patch };
  if (typeof next.server === "string") next.server = next.server.replace(/\/+$/, "");
  cached = next;
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(file(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

/**
 * Settings safe to hand to the window.
 *
 * The token is reported as present or absent and never sent. The window is our
 * own page, so this is not a security boundary so much as a habit — the same one
 * the server keeps about the API key, for the same reason: the moment something
 * returns a credential, something else starts relying on being able to read it.
 */
export interface SettingsView extends Omit<Settings, "token"> {
  hasToken: boolean;
}

export function viewOf(settings: Settings): SettingsView {
  const { token, ...rest } = settings;
  return { ...rest, hasToken: token !== "" };
}
