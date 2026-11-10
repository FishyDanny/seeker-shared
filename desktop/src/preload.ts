// The only things the window may ask the app to do.
//
// A fixed list. `contextIsolation` is on and `nodeIntegration` is off, so the
// page has no filesystem, no child processes and no network beyond fetch — and
// what it can reach is whatever appears below and nothing else. A page that
// could name an arbitrary channel would be a page that could name one somebody
// adds later for a different purpose.

import { contextBridge, ipcRenderer } from "electron";

export interface RunEvent {
  kind: "step" | "log" | "done";
  step?: string;
  text: string;
  ok?: boolean;
}

const api = {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke("settings:save", patch),

  openSite: (server: string) => ipcRenderer.invoke("site:open", server),
  openSettings: () => ipcRenderer.invoke("site:settings"),
  handovers: () => ipcRenderer.invoke("handover:list"),
  fillIn: (jobId: string) => ipcRenderer.invoke("handover:open", jobId),
  showSite: (visible: boolean) => ipcRenderer.invoke("site:show", visible),
  connect: () => ipcRenderer.invoke("auth:connect"),

  browsersStatus: () => ipcRenderer.invoke("browsers:status"),
  downloadBrowser: () => ipcRenderer.invoke("browsers:download"),

  // Reading this person's replies. The app password crosses this bridge and
  // goes no further -- core/mailbox.ts writes it to their own disk and nothing
  // in the main process sends it anywhere.
  mailStatus: () => ipcRenderer.invoke("mail:status"),
  installMail: () => ipcRenderer.invoke("mail:install"),
  connectMail: (address: string, appPassword: string) =>
    ipcRenderer.invoke("mail:connect", address, appPassword),
  disconnectMail: () => ipcRenderer.invoke("mail:disconnect"),
  openGoogleAppPasswords: () => ipcRenderer.invoke("mail:googlePage"),

  runNow: () => ipcRenderer.invoke("run:now"),
  seekStatus: () => ipcRenderer.invoke("seek:status"),
  connectSeek: () => ipcRenderer.invoke("seek:connect"),
  applyNow: () => ipcRenderer.invoke("apply:now"),
  runState: () => ipcRenderer.invoke("run:state"),
  reset: () => ipcRenderer.invoke("app:reset"),
  appSettings: () => ipcRenderer.invoke("app:settings"),

  onRunEvent: (cb: (event: RunEvent) => void) => {
    ipcRenderer.on("run:event", (_e, payload: RunEvent) => cb(payload));
  },
  onBrowserProgress: (cb: (line: string) => void) => {
    ipcRenderer.on("browsers:progress", (_e, payload: { line: string }) => cb(payload.line));
  },
  onMailProgress: (cb: (line: string) => void) => {
    ipcRenderer.on("mail:progress", (_e, payload: { line: string }) => cb(payload.line));
  },
  onSettings: (cb: (settings: unknown) => void) => {
    ipcRenderer.on("settings", (_e, payload: unknown) => cb(payload));
  },
};

contextBridge.exposeInMainWorld("seeker", api);

export type SeekerApi = typeof api;
