// The sign-in code SEEK emails, read from the mailbox the pipeline already reads.
//
// ## What this is for
//
// SEEK's candidate login is passwordless: you give it an address and it emails a
// six-digit code. There is no password field on the page, which is why this can
// exist without breaking the rule that Seeker never stores a credential — there
// is no credential to store. The code lands in the same mailbox step 9 already
// reads through Himalaya, from an address USER.md already records.
//
// ## What it changes about the safety argument, stated plainly
//
// `seek-session.ts` used to say the sign-in was the one command in the pipeline
// that needed a person. With `--auto-code` that is no longer true, and the
// consequence is not small: a host running the autopilot under a standing policy
// can now mint a fresh SEEK session and keep applying with nobody present, where
// before an expired session stopped everything until somebody signed in.
//
// That is a deliberate reversal, made because the alternative is worse in
// practice — a session nobody can renew means the nightly run dies silently and
// stays dead until a person notices. The interactive path is kept exactly as it
// was, and this is opt-in per invocation. It is not the default.
//
// ## The rule this file exists to enforce
//
// **A code is only ever accepted if it arrived after we asked for one.** Taking
// "the most recent code email" would read a stale code on a retry, and worse: a
// code that SEEK sent because somebody *else* tried to sign in as the operator
// would be typed into a live login by a machine with nobody watching. So the
// caller marks the mailbox first, and nothing outside that mark is eligible —
// there is no fallback to the newest code, and running out of patience is
// reported as a failure rather than resolved by guessing.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { parseOperatorProfile } from "./answers.js";
import { mailAccountFor } from "../mail-account.js";

const execFileAsync = promisify(execFile);

// Matched to email-scan.ts rather than imported from it: that module runs its
// own `main()` at import time, so importing it would start a mailbox scan as a
// side effect of asking for a code.
const HIMALAYA = process.env.HIMALAYA_BIN ?? join(homedir(), ".local", "bin", "himalaya.exe");
/**
 * Which Himalaya account to read, for this profile.
 *
 * Per-profile, and that became necessary the moment a second person's
 * applications were hosted on one machine. SEEK emails the code to the address
 * on the SEEK account, which is that person's own; a host reading one mailbox
 * can only ever see one person's codes.
 *
 * `HIMALAYA_ACCOUNT_<SLUG>` wins, then `HIMALAYA_ACCOUNT`, then "work" -- the
 * absent value being what every host already did, which is the rule `modelAccess`
 * and `tracksOf` both follow. An environment variable rather than a file for the
 * reason `SEEKER_OPEN_REGISTRATION` is one: `deploy-pi.mjs` excludes `config/`,
 * so a setting that lives there is set on the workstation and absent on the host
 * that actually runs at night.
 *
 * It names an account, never a credential. Himalaya holds the password, in a
 * config mounted read-only from the host.
 */


/**
 * The subject SEEK sends, verbatim: `905527 is your code for SEEK`.
 *
 * Read from the subject rather than the body because the code is right there in
 * it, and a body parser would be a second thing to get wrong for no gain. The
 * envelope table truncates long subjects with an ellipsis; this one is far too
 * short for that to bite.
 */
const CODE_SUBJECT = /^(\d{6}) is your code for SEEK/i;

/** The sender must look like SEEK, so a lookalike subject from elsewhere cannot match. */
const CODE_SENDER = /seek/i;

interface Envelope {
  id: string;
  subject: string;
  from: string;
  date: string;
}

/** A code email, and the message it came from. */
export interface EmailedCode {
  code: string;
  messageId: string;
  subject: string;
  from: string;
  date: string;
}

async function himalaya(account: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(HIMALAYA, ["-a", account, ...args], {
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

/**
 * The newest envelopes, parsed out of Himalaya's box-drawn table.
 *
 * Columns are separated by `┆`, exactly as `email-scan.ts` and `ingest-email.ts`
 * already read them, so the row splits without knowing the widths.
 */
async function listEnvelopes(account: string, limit: number): Promise<Envelope[]> {
  const stdout = await himalaya(account, ["envelope", "list", "--page-size", String(limit)]);
  const out: Envelope[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("│")) continue;
    const cells = line.split("┆").map((c) => c.replace(/^[│\s]+|[│\s]+$/g, ""));
    if (cells.length < 6) continue;
    const id = cells[0];
    if (!/^\d+$/.test(id)) continue;
    out.push({ id, subject: cells[2], from: cells[3], date: cells[4] });
  }
  return out;
}

/**
 * Runs `attempt` up to `tries` times, waiting `waitMs` between failures, and
 * throws the last failure. `say` is told about each retry.
 *
 * Himalaya 2.0.0 sometimes refuses a command outright ("Resource temporarily
 * unavailable (os error 11)") while another IMAP session is open, and the mail
 * labeller opens one every fifteen minutes. On 23 October 2026 the 16:03 and the
 * 19:13 apply cycles each lost their sign-in to one such refusal, in the
 * reachability check and in the mark, and sent nothing. `waitForCode` already
 * reads through a refusal; these two reads gave up on the first.
 */
export async function retrying<T>(
  attempt: () => Promise<T>,
  tries: number,
  waitMs: number,
  say: (message: string) => void = (message) => console.error(message),
): Promise<T> {
  let last: unknown = new Error("no attempt was made");
  for (let n = 1; n <= tries; n += 1) {
    try {
      return await attempt();
    } catch (err) {
      last = err;
      if (n === tries) break;
      const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
      say(`[seek-otp] the mailbox did not answer (attempt ${n} of ${tries}: ${detail}); trying again in ${Math.round(waitMs / 1000)}s`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw last;
}

/** How many times the mark and the reachability check read the mailbox, and how long they wait between reads. */
const MAILBOX_TRIES = 3;
const MAILBOX_RETRY_MS = 20_000;

function isCodeEmail(envelope: Envelope): boolean {
  return CODE_SUBJECT.test(envelope.subject) && CODE_SENDER.test(envelope.from);
}

/**
 * The set of code emails already in the mailbox, taken BEFORE a code is asked for.
 *
 * Everything in here is ineligible for the rest of the run. This is the whole
 * mechanism: it is what makes "the code we just asked for" a fact rather than an
 * assumption about ordering.
 */
export interface MailboxMark {
  seen: Set<string>;
  takenAt: Date;
}

/**
 * How many envelopes each side reads.
 *
 * **The mark window must never be narrower than the poll window.** The mark is
 * what makes a code eligible, so a code email that the poll can see but the mark
 * did not read would be treated as newly arrived when it is not — which is the
 * one failure this whole file exists to prevent. Raising POLL_WINDOW without
 * raising MARK_WINDOW silently removes the guarantee.
 */
const MARK_WINDOW = 30;
const POLL_WINDOW = 15;

export async function markMailbox(slug: string): Promise<MailboxMark> {
  const resolved = mailAccountFor(slug);
  if (resolved.account === null) {
    // Refused rather than defaulted. This reads a mailbox looking for a
    // sign-in code, and reading the wrong person's to sign in as this one is
    // worse than not signing in.
    throw new Error(`cannot watch for a sign-in code: ${resolved.reason}`);
  }
  const account = resolved.account;
  // Taken before the code is asked for, however many reads it takes, so the
  // guarantee below is unchanged by the retries.
  const envelopes = await retrying(() => listEnvelopes(account, MARK_WINDOW), MAILBOX_TRIES, MAILBOX_RETRY_MS);
  const seen = new Set<string>();
  for (const envelope of envelopes) {
    if (isCodeEmail(envelope)) seen.add(envelope.id);
  }
  return { seen, takenAt: new Date() };
}

/** Is Himalaya reachable and configured? Checked before a browser is opened. */
export async function mailboxReachable(slug: string): Promise<{ ok: boolean; detail: string }> {
  const resolved = mailAccountFor(slug);
  if (resolved.account === null) return { ok: false, detail: resolved.reason };
  const account = resolved.account;
  try {
    await retrying(() => listEnvelopes(account, 1), MAILBOX_TRIES, MAILBOX_RETRY_MS);
    return { ok: true, detail: `${HIMALAYA} account "${account}"` };
  } catch (err) {
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ok: false, detail };
  }
}

/**
 * Wait for a code email that is not in the mark.
 *
 * Returns null on running out of time. The caller reports that and stops; it
 * must never widen the search, because the only reason this is safe is that
 * every candidate it will accept demonstrably arrived after the request.
 */
/**
 * Whether a candidate code email was actually addressed to this person.
 *
 * The envelope table Himalaya prints has no recipient column, so this reads the
 * message and checks the headers. One extra round trip, only for a message that
 * already looks like a code, which is rare.
 *
 * **This is what makes hosting two people's applications safe.** Subject and
 * sender alone identify a SEEK code email; they do not identify WHOSE. With one
 * person on a machine that distinction did not exist. With two it decides
 * whether a code SEEK sent to one of them gets typed into the other's login
 * form -- and the mark, which guarantees the code arrived after the request,
 * says nothing about who it arrived for.
 *
 * A message whose headers cannot be read is NOT accepted. The whole value here
 * is refusing what cannot be confirmed, and "could not check" is not "checked".
 */
async function addressedTo(
  account: string,
  messageId: string,
  address: string,
): Promise<boolean> {
  let raw: string;
  try {
    raw = await himalaya(account, ["message", "read", messageId, "--raw"]);
  } catch {
    return false;
  }
  // Headers only. A code email quotes the address in its body too, and matching
  // there would accept a message addressed to somebody else that merely mentions
  // this person.
  const headerBlock = raw.split(/\r?\n\r?\n/)[0] ?? "";
  const wanted = address.trim().toLowerCase();
  if (wanted === "") return false;
  for (const line of headerBlock.split(/\r?\n/)) {
    if (!/^(to|delivered-to|x-original-to|cc)\s*:/i.test(line)) continue;
    if (line.toLowerCase().includes(wanted)) return true;
  }
  return false;
}

export async function waitForCode(
  slug: string,
  address: string,
  mark: MailboxMark,
  timeoutMs = 180_000,
  pollMs = 5_000,
): Promise<EmailedCode | null> {
  const resolved = mailAccountFor(slug);
  // Same refusal as above. Reaching here without a mailbox would poll the
  // operator's inbox for somebody else's sign-in code.
  if (resolved.account === null) throw new Error(resolved.reason);
  const account = resolved.account;
  const deadline = Date.now() + timeoutMs;
  let announced = false;

  while (Date.now() < deadline) {
    let envelopes: Envelope[] = [];
    try {
      envelopes = await listEnvelopes(account, POLL_WINDOW);
    } catch (err) {
      // A transient mailbox error is not a reason to give up the whole sign-in;
      // the deadline is what ends this loop.
      const detail = err instanceof Error ? err.message.split("\n")[0] : String(err);
      if (!announced) {
        console.error(`[seek-otp] could not read the mailbox: ${detail}`);
        announced = true;
      }
    }

    for (const envelope of envelopes) {
      if (!isCodeEmail(envelope)) continue;
      if (mark.seen.has(envelope.id)) continue;
      const match = CODE_SUBJECT.exec(envelope.subject);
      if (match === null) continue;
      // Whose code is this? Checked before it is returned, never after.
      if (!(await addressedTo(account, envelope.id, address))) {
        console.log(
          `[seek-otp] ignoring a SEEK code that is not addressed to ${address} ` +
            "— this mailbox carries more than one person's mail.",
        );
        continue;
      }
      return {
        code: match[1],
        messageId: envelope.id,
        subject: envelope.subject,
        from: envelope.from,
        date: envelope.date,
      };
    }

    const left = Math.ceil((deadline - Date.now()) / 1000);
    console.log(`[seek-otp] no new code yet — ${left}s left`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  return null;
}

/**
 * The operator's own email address, from USER.md's Operator Profile.
 *
 * Read from the Source of Truth rather than a flag or a config file, for the
 * reason the apply answers are: a second place to record a fact is a second
 * source of truth, and the copy edited last wins silently.
 */
export async function readOperatorEmail(sotPath: string): Promise<string> {
  const markdown = await readFile(sotPath, "utf8");
  const entry = parseOperatorProfile(markdown).find((e) => /^email$/i.test(e.label.trim()));
  if (entry === undefined) {
    throw new Error(`no "- Email:" entry in the Operator Profile of ${sotPath}`);
  }

  // The entry carries its whole text including any provenance note, so take the
  // address itself rather than the line.
  const address = /[\w.+-]+@[\w-]+\.[\w.-]+/.exec(entry.text);
  if (address === null) {
    throw new Error(`the "- Email:" entry in ${sotPath} holds no address: ${entry.text.slice(0, 80)}`);
  }
  if (/\[[A-Z_]+\]/.test(entry.text)) {
    throw new Error(`the "- Email:" entry in ${sotPath} is still a placeholder`);
  }
  return address[0];
}
