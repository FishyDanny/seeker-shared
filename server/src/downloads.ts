// The desktop app's installers, if this install has any.
//
// A directory on the host — `downloads/` beside `profiles/` and `config/` —
// which an operator drops built installers into. Nothing here builds anything;
// `electron-builder` does that on a machine that can sign, and the result is
// copied across.
//
// ## Why it lists what is there rather than what should be there
//
// The download page could hardcode three links and let two of them 404. That is
// the same defect as a Register link on an install that refuses signups: the
// page promises something the server does not have, and the person finds out by
// following it. So the page asks, and the server answers with what is on disk.
//
// An install with no `downloads/` directory is the ordinary case — most people
// running this will never build an installer — and it answers with an empty list
// rather than an error, which the page states plainly.
//
// ## What is deliberately not here
//
// No upload endpoint. Installers arrive by whatever means the operator already
// uses to put files on their own host, and a web route that writes executables
// into a directory the server then hands to anybody is a large amount of new
// surface for something that happens once a release.

import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "./profiles.js";

export interface DesktopBuild {
  platform: string;
  url: string;
  size: string;
}

/** Where an operator puts built installers. */
export function downloadsDir(): string {
  return join(ROOT, "downloads");
}

/**
 * Which platform an installer is for, from its extension.
 *
 * Extension only. Filenames carry version numbers, architectures and whatever
 * the build tool felt like, and guessing from those would eventually put a
 * Windows build under macOS for somebody. A file whose extension is not one of
 * these is not offered at all — this directory is served to anybody who reaches
 * the port, so the list is what may be downloaded, not merely what is there.
 */
const PLATFORMS: Record<string, string> = {
  ".exe": "win",
  ".dmg": "mac",
  ".appimage": "linux",
  // A plain zip of the app, needing no installer. It was what this shipped in
  // while the note here said electron-builder could not build an NSIS installer
  // on this machine. That was checked again on 26 August 2026 and is no longer
  // true -- it builds, downloading its own toolchain -- so Windows ships as an
  // installer and the zip is kept for anyone who would rather extract and run.
  //
  // Signing is still unbought, and the download page still says so. An
  // installer that is unsigned warns harder than a zip that is unsigned, which
  // is a reason to say it plainly, not a reason to ship the weaker artefact.
  ".zip": "win-zip",
};

/** Filenames that may be served. No paths, no surprises. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,120}$/;

function human(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export async function listBuilds(): Promise<DesktopBuild[]> {
  const dir = downloadsDir();
  if (!existsSync(dir)) return [];

  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }

  const builds: DesktopBuild[] = [];
  for (const name of names) {
    if (!SAFE_NAME.test(name)) continue;
    const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
    const platform = PLATFORMS[ext];
    if (platform === undefined) continue;
    // One per platform: the newest, so a directory left with several releases in
    // it offers the current one rather than whichever readdir happened to return
    // first.
    try {
      const info = await stat(join(dir, name));
      const existing = builds.find((b) => b.platform === platform);
      if (existing !== undefined) {
        const previous = await stat(join(dir, decodeURIComponent(existing.url.split("/").pop() ?? "")));
        if (previous.mtimeMs >= info.mtimeMs) continue;
        builds.splice(builds.indexOf(existing), 1);
      }
      builds.push({
        platform,
        url: `/api/downloads/${encodeURIComponent(name)}`,
        size: human(info.size),
      });
    } catch {
      // A file that vanished between the listing and the stat is simply not
      // offered.
    }
  }
  return builds;
}

/**
 * The full path of one installer, or null.
 *
 * The name is matched against the listing rather than joined onto the directory.
 * Traversal is then not something defended against, it is absent — the only
 * strings that resolve are ones this module already decided to publish.
 */
export async function buildPath(name: string): Promise<string | null> {
  if (!SAFE_NAME.test(name)) return null;
  const builds = await listBuilds();
  const wanted = `/api/downloads/${encodeURIComponent(name)}`;
  if (!builds.some((b) => b.url === wanted)) return null;
  return join(downloadsDir(), name);
}
