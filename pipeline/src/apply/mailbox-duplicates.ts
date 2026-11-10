// A second duplicate check, against the applications SEEK confirmed by email.
//
// The submission ledger is the duplicate guard and stays the authority on what
// this system sent. It cannot see what something else sent. On 1 October 2026,
// 66 of the 207 applications SEEK had confirmed for danny were in no ledger --
// batches of 24, 18 and 11 on single days, sent by something that did not write
// one -- and the autopilot then applied to HowToo, Rugby Australia, Upstate Group
// and The Onset a second time. HowToo got three. The employer sees every copy.
//
// `email-scan.ts` now records every SEEK confirmation in the window as
// `applications_seen`. This reads that list and can only ever stop a send: a
// role it matches is skipped as a duplicate, and nothing here writes the ledger
// (CLAUDE.md names the ledger's writers, and this is not one of them).

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EmailSignalsFile, MailboxApplication } from "../email-signals.js";
import { companyKey, titleKey, type HeldApplication } from "./ledger.js";

/**
 * The confirmations step 9 last recorded, or an empty list when it never ran.
 *
 * Only a missing file is empty. A file that exists and will not parse throws,
 * and the caller stops: an unreadable list and an empty one look identical to a
 * duplicate check, and only one of them is safe to send against. The same rule
 * the ledger is held to.
 */
export async function loadMailboxApplications(syncRoot: string): Promise<MailboxApplication[]> {
  let text: string;
  try {
    text = await readFile(join(syncRoot, "email-signals.json"), "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const parsed = JSON.parse(text) as EmailSignalsFile;
  return Array.isArray(parsed.applications_seen) ? parsed.applications_seen : [];
}

export interface MailboxDuplicate {
  application: MailboxApplication;
  reason: string;
}

/** Himalaya writes "2026-09-30 21:23+00:00"; Date wants a T. */
function receivedMs(value: string): number {
  return Date.parse(value.replace(" ", "T"));
}

/**
 * The confirmations as applications that count against their employer, for
 * the one-per-employer rule (`checkEmployerCooldown`).
 *
 * An application sent by hand through SEEK is in no ledger, and SEEK's email
 * is the only record of it, so without this an agency written to by hand on
 * Monday could be written to again by the autopilot on Tuesday. Each carries
 * the date SEEK confirmed it as an ISO timestamp, because the cooldown parses
 * the date and reads one it cannot parse as inside the window: Himalaya's own
 * format fed in raw would hold every employer in the file for as long as the
 * file keeps it. One that still does not parse is left out, as
 * `checkMailboxDuplicate` leaves it out: an undated confirmation starts no
 * fortnight.
 */
export function heldByMailbox(seen: readonly MailboxApplication[]): HeldApplication[] {
  const held: HeldApplication[] = [];
  for (const a of seen) {
    const at = receivedMs(a.received_at);
    if (!Number.isFinite(at)) continue;
    held.push({ id: a.message_id, company: a.company, made_at: new Date(at).toISOString(), state: "mailbox", role: a.role });
  }
  return held;
}

/**
 * The confirmed application this candidate repeats, or null.
 *
 * The exact SEEK ad first, then employer and role by the ledger's own keys
 * inside the same cooldown the ledger check uses, so the two checks agree on
 * what counts as the same application.
 */
export function checkMailboxDuplicate(
  seen: MailboxApplication[],
  candidate: { company: string; title: string; board_job_id?: string },
  cooldownDays: number,
  now: Date,
): MailboxDuplicate | null {
  if (candidate.board_job_id !== undefined && candidate.board_job_id !== "") {
    const exact = seen.find((a) => a.seek_id === candidate.board_job_id);
    if (exact !== undefined) {
      return {
        application: exact,
        reason:
          `SEEK confirmed an application to this exact ad (${exact.seek_id}) on ${exact.received_at.slice(0, 10)}, ` +
          "which is not in the submission ledger",
      };
    }
  }
  const company = companyKey(candidate.company);
  const title = titleKey(candidate.title);
  if (company === "" || title === "") return null;
  const cutoff = now.getTime() - cooldownDays * 86_400_000;
  const match = seen
    .filter((a) => companyKey(a.company) === company && titleKey(a.role) === title)
    .filter((a) => {
      const at = receivedMs(a.received_at);
      return Number.isFinite(at) && at >= cutoff;
    })
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  if (match === undefined) return null;
  return {
    application: match,
    reason:
      `SEEK confirmed an application to ${match.company} - ${match.role} on ${match.received_at.slice(0, 10)}, ` +
      `inside the ${cooldownDays}-day window; it is not in the submission ledger`,
  };
}
