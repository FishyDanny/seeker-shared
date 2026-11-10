// Hand somebody their own record back.
//
// Everything about a person lives on one machine they do not own: their
// USER.md, their scored roles, their tailored resumes, their letters and the
// edits they typed over them, their contact verdicts, their authorisations, and
// the submission ledger — the one thing that cannot be regenerated and the one
// they would most want if they stopped using this.
//
// Asking for it back is fine between friends and is exactly the thing people
// find awkward to ask. A button removes the asking.
//
// ## What is in it, and what is deliberately not
//
// In: the profile's authored input, every generated artefact, and every file
// under `sync/<slug>/` that records the operator's own decisions.
//
// Not in, ever:
//
//   - `config/users.json` or anything about any account, including their own.
//     This is a record of a career, not a copy of an installation.
//   - Any other profile. Every path comes from the `ProfileDirs` the caller was
//     given, and there is no slug in this file.
//
// ## The README is part of the deliverable
//
// An archive of `sync/danny/jobs/*.json` is useful to this software and to
// nobody else. The manifest says what each directory is in plain words, so the
// export is a record a person can read rather than a backup only Seeker can
// restore.
//
// ## Impersonation cannot trigger one
//
// Not carved out here — `requireAuth` refuses impersonated requests by method
// and this is a GET, so the refusal is stated in `impersonationRefusal` beside
// the other bulk-read exceptions rather than as a check somebody could forget
// to copy into the next endpoint.

import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { profileRoot } from "./profiles.js";
import { ZipStream } from "./zip.js";

/** Directories under sync/<slug> that are copied wholesale. */
/** Directories under profiles/<slug>/ whose files are exported one by one. */
const PROFILE_SUBDIRECTORIES = ["resume-variants", "uploads"];

const SYNC_DIRECTORIES: { name: string; describe: string }[] = [
  { name: "jobs", describe: "One scored evaluation per role, as JSON. The score, the gap analysis, the talking points, and which Source of Truth blocks each one cited." },
  { name: "resumes", describe: "The resume written for each role: a .txt body and the .pdf that was rendered from it." },
  { name: "cover-letters", describe: "Generated cover letters and their rendered PDFs. What you typed over one is in cover-letter-edits.json, not here." },
  { name: "contacts", describe: "Contact discovery reports, one per role. Your own verdicts about them are in contact-state.json." },
  { name: "apply-plans", describe: "The fill plan for each application form: which question was answered from where, and which were left for you." },
  { name: "apply-runs", describe: "What the unattended applier did on each role it looked at." },
  { name: "raw", describe: "The advertisement as it was scraped, before anything was judged about it. This is the evidence every evaluation rests on." },
];

/** Files directly under sync/<slug>. The first group is yours; the second is regenerable. */
const SYNC_FILES: { name: string; describe: string; yours: boolean }[] = [
  { name: "submission-ledger.json", describe: "Every application actually sent, with when and to whom. This is the irreplaceable one: it is the only record that an application happened, and losing it means applying to those employers a second time where they can see it.", yours: true },
  { name: "status-overrides.json", describe: "The status you set on each role, with its full history.", yours: true },
  { name: "correspondence.json", describe: "Emails you logged against a role.", yours: true },
  { name: "actions.json", describe: "Follow-up actions you ticked off.", yours: true },
  { name: "job-meta.json", describe: "Priorities, closing dates and notes you typed, and which pre-written variant you attached to which role.", yours: true },
  { name: "cover-letter-edits.json", describe: "What you typed over a generated letter. Yours, and it wins at render time.", yours: true },
  { name: "contact-state.json", describe: "Which contacts you confirmed or added by hand.", yours: true },
  { name: "apply-answers.json", describe: "Answers you supplied that USER.md deliberately withholds — a salary band, a clearance number.", yours: true },
  { name: "apply-authorisations.json", describe: "Which applications you authorised, and against which version of which plan.", yours: true },
  { name: "apply-accounts.json", describe: "Which job boards you have a login on, and under what username. There is no password in here and there never was.", yours: true },
  { name: "outreach.json", describe: "Which notes to recruiters and follow-ups you said you sent, to whom and on what day, and who asked not to be written to again. No message text is kept.", yours: true },
  { name: "network.json", describe: "The LinkedIn connections you imported from your own export: names, employers, positions and profile links. Email addresses were dropped on import and are not in here.", yours: true },
  { name: "email-signals.json", describe: "What the mailbox scan found in replies, with the employer's own words quoted. Regenerable by re-scanning.", yours: false },
  { name: "employer-ratings.json", describe: "The employer ratings and listing pay that Glassdoor's job alerts in your mailbox printed, as printed, with each alert's date. Shown on a role's page and used for nothing else.", yours: false },
  { name: "queue.json", describe: "Which scraped ads passed the pre-filter on the last run.", yours: false },
  { name: "liveness.json", describe: "Which advertisements were still up when last checked.", yours: false },
  { name: "applyability.json", describe: "Which roles can be applied to through their own board.", yours: false },
];

export interface ExportPlan {
  slug: string;
  files: number;
  bytes: number;
  /** What could not be read. Reported rather than dropped silently. */
  unreadable: string[];
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.sort();
  } catch {
    return [];
  }
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/**
 * What an export would contain, without building it.
 *
 * Answered before the download starts, because "a few hundred megabytes" is
 * something somebody should be told before they click, especially on a phone.
 */
export async function planExport(dirs: ProfileDirs): Promise<ExportPlan> {
  let files = 0;
  let bytes = 0;
  const unreadable: string[] = [];

  const add = async (path: string, label: string): Promise<void> => {
    const size = await sizeOf(path);
    if (size === null) {
      unreadable.push(label);
      return;
    }
    files += 1;
    bytes += size;
  };

  const root = profileRoot(dirs.slug);
  for (const name of await listFiles(root)) {
    if (PROFILE_SUBDIRECTORIES.includes(name)) continue;
    await add(join(root, name), `profile/${name}`);
  }
  // The two directories under profiles/<slug>/ are walked by name. Until 24
  // September 2026 `uploads/` was not, so it hit `sizeOf` as a directory,
  // landed in `unreadable`, and stayed out of the zip -- the documents the
  // person handed over to be transcribed, missing from "everything".
  for (const sub of PROFILE_SUBDIRECTORIES) {
    for (const name of await listFiles(join(root, sub))) {
      await add(join(root, sub, name), `profile/${sub}/${name}`);
    }
  }
  for (const directory of SYNC_DIRECTORIES) {
    const dir = join(dirs.syncRoot, directory.name);
    for (const name of await listFiles(dir)) {
      await add(join(dir, name), `${directory.name}/${name}`);
    }
  }
  for (const file of SYNC_FILES) {
    const path = join(dirs.syncRoot, file.name);
    const size = await sizeOf(path);
    // A file that does not exist is not unreadable — most profiles have never
    // written most of these — so it is silently absent rather than reported.
    if (size === null) continue;
    files += 1;
    bytes += size;
  }

  return { slug: dirs.slug, files, bytes, unreadable };
}

function readme(dirs: ProfileDirs, plan: ExportPlan, exportedAt: string): string {
  const lines: string[] = [];
  lines.push(`# Your Seeker record — ${dirs.slug}`);
  lines.push("");
  lines.push(`Exported ${exportedAt}. ${plan.files} files.`);
  lines.push("");
  lines.push(
    "This is everything Seeker holds about you. It is yours, it is plain text and PDF, and " +
      "nothing in here needs Seeker to read it.",
  );
  lines.push("");
  lines.push("## Start here");
  lines.push("");
  lines.push(
    "- `submission-ledger.json` — every application actually sent. If you keep one file, keep " +
      "this one: it is the only record that an application happened, and nothing can rebuild it.",
  );
  lines.push(
    "- `profile/USER.md` — your Source of Truth. Every sentence Seeker ever wrote about you was " +
      "built from this file, and every number in a resume had to appear here first.",
  );
  lines.push("- `resumes/` and `cover-letters/` — the documents that were sent, as text and as PDF.");
  lines.push("");
  lines.push("## What each directory is");
  lines.push("");
  lines.push("- `profile/` — what you wrote: your Source of Truth, your search configuration, any pre-written resume variants, and the documents you uploaded to be transcribed (`profile/uploads/`).");
  for (const directory of SYNC_DIRECTORIES) {
    lines.push(`- \`${directory.name}/\` — ${directory.describe}`);
  }
  lines.push("");
  lines.push("## Files you own");
  lines.push("");
  lines.push("These record decisions you made. Nothing in Seeker can reconstruct them.");
  lines.push("");
  for (const file of SYNC_FILES.filter((f) => f.yours)) {
    lines.push(`- \`${file.name}\` — ${file.describe}`);
  }
  lines.push("");
  lines.push("## Files that could be rebuilt");
  lines.push("");
  lines.push("Included for completeness. Re-scraping and re-scoring would produce them again.");
  lines.push("");
  for (const file of SYNC_FILES.filter((f) => !f.yours)) {
    lines.push(`- \`${file.name}\` — ${file.describe}`);
  }
  lines.push("");
  lines.push("## What is deliberately not in here");
  lines.push("");
  lines.push(
    "- Anything about any account, including your own. Seeker stores no password you could " +
      "export, and this archive is a record of a career rather than a copy of an installation.",
  );
  lines.push("- Any other person's profile.");
  lines.push(
    "- Your session. Sessions are signed rather than stored, so there is nothing to hand over.",
  );
  if (plan.unreadable.length > 0) {
    lines.push("");
    lines.push("## Could not be read");
    lines.push("");
    lines.push(
      "These were listed on disk and could not be opened when the export ran. They are named " +
        "here rather than left out quietly, because an archive missing something without saying " +
        "so is worse than one that says so.",
    );
    lines.push("");
    for (const name of plan.unreadable) lines.push(`- \`${name}\``);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Build the archive.
 *
 * Nothing is read here; entries are named and the stream reads them one at a
 * time as the response is consumed.
 */
export async function buildExport(
  dirs: ProfileDirs,
  plan: ExportPlan,
  exportedAt: string,
): Promise<ZipStream> {
  const zip = new ZipStream();

  zip.addBuffer("README.md", readme(dirs, plan, exportedAt));

  const root = profileRoot(dirs.slug);
  for (const name of await listFiles(root)) {
    if (PROFILE_SUBDIRECTORIES.includes(name)) continue;
    if ((await sizeOf(join(root, name))) === null) continue;
    zip.addFile(`profile/${name}`, join(root, name));
  }
  for (const sub of PROFILE_SUBDIRECTORIES) {
    for (const name of await listFiles(join(root, sub))) {
      if ((await sizeOf(join(root, sub, name))) === null) continue;
      zip.addFile(`profile/${sub}/${name}`, join(root, sub, name));
    }
  }
  for (const directory of SYNC_DIRECTORIES) {
    const dir = join(dirs.syncRoot, directory.name);
    for (const name of await listFiles(dir)) {
      zip.addFile(`${directory.name}/${basename(name)}`, join(dir, name));
    }
  }
  for (const file of SYNC_FILES) {
    const path = join(dirs.syncRoot, file.name);
    if ((await sizeOf(path)) === null) continue;
    zip.addFile(file.name, path);
  }

  return zip;
}
