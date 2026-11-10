// Where the app's own files are, once it is packaged.
//
// `electron-builder` puts the app in `app.asar`, an archive Electron can read
// through its patched `fs`. Two kinds of file cannot live in there:
//
//   - **Playwright**, which reads its own browser registry off disk and spawns
//     executables. An archive is not a filesystem to anything that is not
//     Electron.
//   - **The compiled pipeline steps**, which are forked as real files.
//
// Both are listed in `asarUnpack`, so the packager writes them beside the
// archive in `app.asar.unpacked/`. This returns the right root for either case.
//
// It is worth being exact about the failure it prevents, because it is the
// quiet kind: in development there is no archive, both paths are the same, and
// everything works. It breaks only in the packaged build — the one nobody runs
// until it is in front of somebody else.

import { app } from "electron";

/**
 * The directory to resolve unpacked resources from.
 *
 * In development this is the project directory. In a packaged app
 * `getAppPath()` ends in `app.asar`, and the unpacked tree sits next to it under
 * `app.asar.unpacked`, mirroring the same layout.
 */
export function unpackedRoot(): string {
  const base = app.getAppPath();
  return base.includes("app.asar") ? base.replace("app.asar", "app.asar.unpacked") : base;
}
