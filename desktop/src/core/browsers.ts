// Getting a browser onto this machine, once, with the person watching.
//
// Scraping SEEK and Jora needs a real browser. Shipping one inside the installer
// costs about 150 MB per platform and makes every update that size; downloading
// it on first run costs one wait, in a window that explains what is happening,
// and makes updates small.
//
// It goes into the app's own data directory rather than anywhere shared, so
// removing the app removes it, and so this can never disturb a Playwright
// install somebody already had for their own work.
//
// ## Why it shells out to Playwright's own installer
//
// Playwright pins a browser build per release and keeps a registry on disk with
// its own layout. Fetching a zip ourselves would mean reimplementing that
// mapping and getting it wrong on the release where it changes — and the symptom
// would be a scraper that cannot launch, which reads as a board with nothing on
// it. So this runs the installer that ships with the version we depend on.
//
// It runs under Electron's own Node (`ELECTRON_RUN_AS_NODE`), because a packaged
// app has no `node` on PATH and no `npx` at all. That is the same reason this
// app exists.

import { app } from "electron";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { unpackedRoot } from "./paths.js";

/** Where browsers are kept for this app, and nowhere else. */
export function browsersPath(): string {
  return join(app.getPath("userData"), "browsers");
}

/**
 * Whether a usable Chromium is already there.
 *
 * Checks for a directory Playwright would have created, rather than trusting a
 * flag we set ourselves. A flag survives the directory being deleted, and then
 * the app reports itself ready and every scrape fails to launch.
 */
export async function chromiumPresent(): Promise<boolean> {
  const root = browsersPath();
  if (!existsSync(root)) return false;
  try {
    return (await readdir(root)).some((name) => /^chromium/.test(name));
  } catch {
    return false;
  }
}

function playwrightCli(): string {
  // Resolved from the unpacked tree, not the archive. Playwright reads its own
  // registry off disk and spawns executables, and neither works inside an asar.
  return join(unpackedRoot(), "node_modules", "playwright", "cli.js");
}

export interface DownloadProgress {
  /** A line of the installer's own output, for showing progress honestly. */
  line: string;
}

/**
 * Download Chromium, reporting progress as it goes.
 *
 * Resolves with whether a browser is present afterwards — checked on disk, not
 * inferred from the exit code. An installer that exits 0 having written nothing
 * is the failure this whole codebase keeps guarding against, and here it would
 * present as a first run that looked fine and a scraper that never launches.
 */
export function downloadChromium(onProgress: (p: DownloadProgress) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [playwrightCli(), "install", "chromium"], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        PLAYWRIGHT_BROWSERS_PATH: browsersPath(),
      },
      windowsHide: true,
    });

    const relay = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim() !== "") onProgress({ line: line.trim() });
      }
    };
    child.stdout.on("data", relay);
    child.stderr.on("data", relay);

    child.on("error", (err: Error) => {
      onProgress({ line: `could not start the download: ${err.message}` });
      resolve(false);
    });
    child.on("close", () => {
      void chromiumPresent().then(resolve);
    });
  });
}
