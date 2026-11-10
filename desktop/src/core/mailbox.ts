// Reading this person's application mail, on this person's own computer.
//
// ## Why the credential is here and not on the server
//
// `server/src/gmail.ts` rules out one option outright: collecting other people's
// mailbox app passwords. Its reasoning is specific -- doing so "would store
// somebody else's mailbox credential on a Raspberry Pi and grant access to their
// whole inbox rather than to application mail". Every word of that is about
// storing it on a machine somebody else owns and administers.
//
// This is the other machine. The password is typed on the person's own laptop,
// written to their own disk, and read by a process running as them. That is
// exactly the arrangement the operator already has for his own mailbox -- a
// `chmod 600` file beside a config -- and it is what makes the rule above hold
// rather than something to work around.
//
// **No code path may carry an app password to the server.** Nothing here posts
// one, `server/src/account.ts` has no field for one, and if either changes the
// rule has been broken rather than reasoned about. The server learns only which
// addresses somebody wants read, which is not a secret.
//
// ## Why an app password rather than OAuth
//
// OAuth would be better on every axis and `gmail.ts` says so. It also needs a
// registered OAuth client, a verified application, and a consent screen review
// -- and `gmail.ts` records that its own implementation "has not been run
// against a real project" because no such client exists. Until one does, the
// choice is not between an app password and OAuth, it is between an app password
// and nobody's replies being read at all.
//
// A Gmail app password is narrower than it sounds and worth stating: it is
// revocable from the person's own Google account without telling anyone, it is
// listed there beside the date it was last used, and it does not grant access to
// the Google account itself.
//
// ## The binary is verified before it is trusted
//
// The archive is checked against a pinned SHA-256 per platform, the same
// discipline `Dockerfile.pipeline` applies. The two Linux digests below were
// computed independently and match the ones already pinned there, which is the
// check that the rest of this list was produced the same way. An unlisted
// platform is refused rather than downloaded unverified.

import { app } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile, chmod, rm, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Himalaya release this app installs. Pinned with the digests below. */
const VERSION = "2.0.0";

/**
 * Digest per release asset.
 *
 * Keys are the asset infix in `himalaya.<key>.tgz`. Computed on 26 August 2026;
 * `x86_64-linux` and `aarch64-linux` match Dockerfile.pipeline exactly.
 */
const DIGESTS: Record<string, string> = {
  "x86_64-windows": "06737d50343122c5cb89d711fda890df37aab448dbc8d79c2c1e2813eaec167a",
  "aarch64-darwin": "6bf1df5416bb5504e2437286859ff04132e11f0639e9f2a27161d95fe865d910",
  "x86_64-darwin": "493e1ac520a5862fa302e1e759b090d158384e8a5804864c7f4f6ce84bc4d25f",
  "x86_64-linux": "2c4184b43787b789de121e17b255d479b8cb03fc91b49fecc5197a2b7772bcf3",
  "aarch64-linux": "c395e87cef819fb16249adeb631c216424d61fdd99365842517585ef8f9c2a70",
};

/** This machine's asset key, or null if there is no pinned build for it. */
function assetKey(): string | null {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : null;
  if (arch === null) return null;
  const os =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "darwin"
        : process.platform === "linux"
          ? "linux"
          : null;
  if (os === null) return null;
  const key = `${arch}-${os}`;
  return DIGESTS[key] === undefined ? null : key;
}

/** Where the mail tools and their configuration live for this app alone. */
export function mailRoot(): string {
  return join(app.getPath("userData"), "mail");
}

export function himalayaBin(): string {
  return join(mailRoot(), process.platform === "win32" ? "himalaya.exe" : "himalaya");
}

/** The config this app writes, passed to the reader with `-c`. */
export function mailConfigPath(): string {
  return join(mailRoot(), "config.toml");
}

function secretPath(): string {
  return join(mailRoot(), "app-password");
}

/**
 * Whether the binary is on disk.
 *
 * Checked by looking for the file, never a flag this app set. `browsers.ts`
 * records why: a flag survives the file being deleted, and then the app reports
 * itself ready while every read fails.
 */
export function himalayaPresent(): boolean {
  return existsSync(himalayaBin());
}

/** Whether a mailbox has been connected. Same rule: the file, not a flag. */
export function mailConfigured(): boolean {
  return existsSync(mailConfigPath()) && existsSync(secretPath());
}

/** The address currently configured, or null. Never the password. */
export async function configuredAddress(): Promise<string | null> {
  if (!mailConfigured()) return null;
  try {
    const text = await readFile(mailConfigPath(), "utf8");
    const found = /imap\.sasl\.plain\.username\s*=\s*"([^"]+)"/.exec(text);
    return found?.[1] ?? null;
  } catch {
    return null;
  }
}

export interface Progress {
  line: string;
}

/**
 * Download and verify the mail reader.
 *
 * Resolves with whether the binary is present afterwards, checked on disk rather
 * than inferred from an exit code -- an extractor that exits 0 having written
 * nothing is the failure this codebase keeps meeting.
 */
export async function downloadHimalaya(onProgress: (p: Progress) => void): Promise<boolean> {
  const key = assetKey();
  if (key === null) {
    onProgress({
      line: `There is no verified build of the mail reader for this computer (${process.platform}/${process.arch}).`,
    });
    return false;
  }

  await mkdir(mailRoot(), { recursive: true });
  const url = `https://github.com/pimalaya/himalaya/releases/download/v${VERSION}/himalaya.${key}.tgz`;
  const archive = join(mailRoot(), "himalaya.tgz");

  onProgress({ line: "Downloading the mail reader…" });
  try {
    const res = await fetch(url);
    if (!res.ok) {
      onProgress({ line: `The download failed (${String(res.status)}). Check your connection and try again.` });
      return false;
    }
    const bytes = Buffer.from(await res.arrayBuffer());

    // Before anything is written where it could be run.
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== DIGESTS[key]) {
      onProgress({
        line: "The download did not match what was expected, so it was thrown away. Nothing was installed.",
      });
      return false;
    }
    onProgress({ line: "Checked. Unpacking…" });
    await writeFile(archive, bytes);
  } catch (err) {
    onProgress({ line: `The download failed: ${err instanceof Error ? err.message : String(err)}` });
    return false;
  }

  // `tar` ships with Windows 10 and later, macOS and Linux. Shelling out beats
  // adding a tar implementation for one archive a person unpacks once.
  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn("tar", ["-xzf", archive, "-C", mailRoot()], { windowsHide: true });
    child.on("error", (e: Error) => {
      onProgress({ line: `Could not unpack it: ${e.message}` });
      resolve(false);
    });
    child.on("close", () => resolve(true));
  });

  await rm(archive, { force: true });
  if (!ok) return false;

  if (process.platform !== "win32") {
    try {
      await chmod(himalayaBin(), 0o755);
    } catch {
      // Reported by the presence check below rather than thrown: a binary that
      // is there but not executable and one that is missing need the same
      // next step from the person, which is to try again.
    }
  }

  const present = himalayaPresent();
  onProgress({ line: present ? "The mail reader is installed." : "Unpacking finished but the program is not there." });
  return present;
}

/** What went wrong connecting a mailbox, or null. */
export type ConnectProblem = string | null;

/**
 * Write the configuration for one Gmail account.
 *
 * The password goes into its own file rather than into the config, `chmod 600`,
 * and the config names a command that reads it -- byte for byte the arrangement
 * on the operator's own two machines. One file to protect, one file to delete,
 * and the password is not in the file somebody would paste when asking for help.
 */
export async function connectMailbox(address: string, appPassword: string): Promise<ConnectProblem> {
  const clean = address.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
    return "That does not look like an email address.";
  }
  // Google shows it as four groups of four. People paste it with the spaces in,
  // and Google itself accepts it either way, so the spaces are removed here
  // rather than made into an error message about formatting.
  const secret = appPassword.replace(/\s+/g, "");
  if (secret.length !== 16) {
    return "An app password is 16 letters. Copy the whole thing from the Google page — the spaces do not matter.";
  }

  await mkdir(mailRoot(), { recursive: true });
  await writeFile(secretPath(), secret, { mode: 0o600 });
  try {
    await chmod(secretPath(), 0o600);
  } catch {
    // Windows ignores the mode. The file is inside this user's own AppData,
    // which is the protection there.
  }

  // Windows has no `cat`. This is the one line that differs between the
  // operator's two existing configs, and for the same reason.
  const read =
    process.platform === "win32"
      ? `cmd /C type "${secretPath()}"`
      : `cat "${secretPath()}"`;

  const toml = [
    "# Written by the Seeker app. Safe to delete: disconnecting rewrites it.",
    "#",
    "# The app password is NOT in this file. It is in `app-password` beside it,",
    "# readable only by you, and the command below reads it when needed.",
    "#",
    "# Revoke it any time at https://myaccount.google.com/apppasswords — it is",
    "# listed there with the date it was last used, and revoking it stops this",
    "# app reading your mail without affecting your Google account.",
    "",
    "[accounts.seeker]",
    "default = true",
    "",
    'mailbox.alias.inbox = "Inbox"',
    "",
    'imap.server = "imaps://imap.gmail.com:993"',
    `imap.sasl.plain.username = "${clean}"`,
    `imap.sasl.plain.password.command = "${read.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
    "",
    'smtp.server = "smtps://smtp.gmail.com:465"',
    `smtp.sasl.plain.username = "${clean}"`,
    `smtp.sasl.plain.password.command = "${read.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
    "",
  ].join("\n");
  await writeFile(mailConfigPath(), toml, "utf8");

  // Proved rather than assumed, while the person is still looking at the form.
  // A wrong password discovered at 3am reads as a mailbox with no replies in
  // it, which is the failure this whole area is written against.
  return await checkMailbox();
}

/** Ask Himalaya to actually reach the mailbox. Null when it works. */
export async function checkMailbox(): Promise<ConnectProblem> {
  if (!himalayaPresent()) return "The mail reader is not installed yet.";
  if (!mailConfigured()) return "No mailbox is connected yet.";

  return await new Promise<ConnectProblem>((resolve) => {
    const child = spawn(
      himalayaBin(),
      ["-c", mailConfigPath(), "-a", "seeker", "envelope", "list", "--page-size", "1"],
      { windowsHide: true },
    );
    let err = "";
    child.stderr.on("data", (c: Buffer) => (err += c.toString()));
    child.on("error", (e: Error) => resolve(`Could not run the mail reader: ${e.message}`));
    child.on("close", (code) => {
      if (code === 0) {
        resolve(null);
        return;
      }
      const first = err.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
      // Google's refusal is unmistakable and its fix is specific, so it is
      // named rather than passed through as a protocol error.
      if (/AUTHENTICATIONFAILED|Invalid credentials/i.test(err)) {
        resolve(
          "Google would not accept that. Make sure it is an app password made at " +
            "myaccount.google.com/apppasswords, not your normal Google password.",
        );
        return;
      }
      resolve(first === "" ? "Could not reach the mailbox." : first);
    });
  });
}

/** Forget the mailbox. Deletes the password first, so a failure cannot leave it. */
export async function disconnectMailbox(): Promise<void> {
  await rm(secretPath(), { force: true });
  await rm(mailConfigPath(), { force: true });
}
