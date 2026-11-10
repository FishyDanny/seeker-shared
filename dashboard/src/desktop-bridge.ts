// What this site may ask the desktop app to do, when it is shown inside it.
//
// When the dashboard is shown inside the Seeker app, the app's site view
// exposes `window.seekerDesktop`. Its presence is the only way the page can
// know it is inside a machine that can drive a browser -- the server cannot,
// and until this existed the Settings page told somebody already sitting in
// the app to go and get the app.
//
// It began as one call, "sign in to SEEK here". The launchpad added three more
// -- search from this computer, apply from this computer, and the whole
// workflow -- because the app is where both of those happen and the launchpad
// is where somebody presses the button. Every one of them is a call the app's
// own strip already offered; the bridge adds a second place to press it, not a
// second way to do it. Applying still goes through the app's own confirmation
// dialog and the policy set on the website, and nothing here can turn it on.
//
// The newer calls are optional. An app installed before them exposes only
// `connectSeek`, and the page asks for what exists rather than assuming.
//
// Mirrors `desktop/src/site-preload.ts` and must stay identical to it.

export interface DesktopRunEvent {
  kind: "step" | "log" | "done";
  step?: string;
  text: string;
  ok?: boolean;
}

export interface DesktopResult {
  ok: boolean;
  detail?: string;
}

export interface SeekerDesktopBridge {
  present: true;
  /** Open the SEEK sign-in window on this machine. Resolves when it closes. */
  connectSeek(): Promise<DesktopResult>;
  /** Sweep the job boards on this machine and send what was found to the dashboard. */
  runSearch?(): Promise<DesktopResult>;
  /** Apply on this machine, within the policy set on the website. Asks first. */
  applyNow?(): Promise<DesktopResult>;
  /** Search here, score and render the PDFs on the server, then apply here. Asks before applying. */
  runWorkflow?(): Promise<DesktopResult>;
  /**
   * Open one role's employer form on this machine with the answers filled in.
   * It never submits; the person reads it and sends it. Absent on older apps.
   */
  fillForm?(jobId: string): Promise<DesktopResult & { filled?: number; outstanding?: number }>;
  /** Whether the app is busy with any of the above. */
  runState?(): Promise<{ running: boolean }>;
  /** Progress lines from whatever the app is running. */
  onRunEvent?(listener: (event: DesktopRunEvent) => void): void;
  /** Stop delivering progress to every listener this page registered. */
  offRunEvents?(): void;
}

declare global {
  interface Window {
    seekerDesktop?: SeekerDesktopBridge;
  }
}

/** The bridge, or null in an ordinary browser. */
export function desktopBridge(): SeekerDesktopBridge | null {
  return typeof window !== "undefined" && window.seekerDesktop?.present === true
    ? window.seekerDesktop
    : null;
}

/** Whether this app is new enough to run the launchpad's buttons locally. */
export function desktopCanRun(bridge: SeekerDesktopBridge | null): boolean {
  return (
    bridge !== null &&
    typeof bridge.runSearch === "function" &&
    typeof bridge.applyNow === "function" &&
    typeof bridge.runWorkflow === "function" &&
    typeof bridge.onRunEvent === "function"
  );
}
