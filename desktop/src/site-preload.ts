// What the website may ask the app to do, when it is shown inside the app.
//
// The dashboard is one site whether it is opened in a browser or in this
// window, and it cannot tell which. That mattered on the Settings page: it
// told somebody sitting in the app to "get the app" to sign in to SEEK,
// because the server cannot drive a browser and the page had no way to know a
// machine that can was right here.
//
// ## This used to be one call, and that reversal is deliberate
//
// It said: "One call, no arguments... Nothing here reads settings, nothing runs
// a search." The launchpad changed that on 29 September 2026. It is where a
// friend handed an account presses Find jobs, Apply and Complete workflow, and
// in the app those have to run HERE -- searching needs a real browser, applying
// needs the SEEK session this machine holds. A launchpad that could only say
// "now press the same button on the strip above" is two places to press one
// thing, and the one that works is not the one on the page.
//
// What keeps it narrow, and none of it is optional:
//
// - **The same work, not new work.** Each call is something the strip already
//   offers. No call takes an argument, so the page chooses which button and
//   nothing about how it runs.
// - **Applying still asks.** `site:apply` and `site:workflow` go through the
//   same native dialog the strip's Apply does, and the policy still comes from
//   the website, where turning it on needs an agreement and a typed phrase.
//   Nothing here reads, writes or can turn on that policy, and nothing may be
//   added that does.
// - **Only the configured site.** `main.ts` checks every invoke's sender frame
//   against the server this app was set up for, so a page the view was
//   redirected to cannot start anything.
// - **No settings, no token, no files.** The page learns whether something is
//   running and what it printed, and nothing else about this machine.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

interface RunEventPayload {
  kind: "step" | "log" | "done";
  step?: string;
  text: string;
  ok?: boolean;
}

type Listener = (event: IpcRendererEvent, payload: RunEventPayload) => void;
const listeners: Listener[] = [];

const bridge = {
  /** True so the page can render the button; the object's presence says the same. */
  present: true,
  /** Open the SEEK sign-in window on this machine. Resolves when it closes. */
  connectSeek: (): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke("seek:connect"),
  /** Sweep the job boards here and hand what was found to the dashboard. */
  runSearch: (): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke("site:search"),
  /** Apply here, within the policy set on the website. Asks first. */
  applyNow: (): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke("site:apply"),
  /** Search here, score and render the PDFs on the server, then apply here. Asks before applying. */
  runWorkflow: (): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke("site:workflow"),
  /** Open one role's employer form here, filled in, for the person to send. Sends nothing. */
  fillForm: (jobId: string): Promise<{ ok: boolean; detail?: string; filled?: number; outstanding?: number }> =>
    ipcRenderer.invoke("site:fill-form", jobId),
  /** Whether any of the above is running. */
  runState: (): Promise<{ running: boolean }> => ipcRenderer.invoke("site:run-state"),
  /** Progress lines from whatever is running. */
  onRunEvent: (callback: (event: RunEventPayload) => void): void => {
    const listener: Listener = (_e, payload) => callback(payload);
    listeners.push(listener);
    ipcRenderer.on("site:run-event", listener);
  },
  /** Stop delivering progress to every listener this page registered. */
  offRunEvents: (): void => {
    for (const listener of listeners.splice(0)) ipcRenderer.removeListener("site:run-event", listener);
  },
};

contextBridge.exposeInMainWorld("seekerDesktop", bridge);

export type SeekerDesktopBridge = typeof bridge;
