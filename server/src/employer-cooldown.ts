// The employer rule, asked at the authorise endpoint (final review C1,
// 22 October 2026).
//
// The autopilot asks it before a role's form is read and, since the same
// review, again after the pause between forms. But the pause is four to
// twenty-five minutes, a laptop's autopilot reads its own disk (where no pack
// or mark lands, and whose bundle leaves out only the held role itself), and
// the authorise endpoint is the one door every run passes through before
// anything is sent. So a policy authorisation is refused here too when the
// employer has had an application inside the policy's cooldown: one sent (the
// ledger) or one made, or being made, for the person to send himself (a pack
// or a mark). An agency advertising ten roles is ten applications from the
// same candidate to the person reading them.
//
// It only ever stops an application. A window of 0 days is off, and an empty or
// nameless employer is never compared: it identifies nobody.
//
// A speculative letter he sent the employer (outreach.json, kind
// `speculative`, 9 November 2026) counts too; a note to a recruiter and a
// follow-up do not, because each is about an application already counted.
//
// MIRRORED: a copy of `checkEmployerCooldown` in pipeline/src/apply/ledger.ts
// for the ledger, the held list and the speculative letters. A SEEK confirmation (`mailbox`) is the
// run's own half, read from email-signals.json, which the server does not read
// here. server/test/employer-cooldown-drift.test.ts runs both over the same
// table; change both, or neither.

import { NAMELESS_EMPLOYER } from "./application-pack.js";
import type { HeldApplication } from "./held.js";
import { companyKey } from "./ledger-keys.js";
import type { OutreachApproach } from "./outreach-record.js";

/** What the rule reads of an approach on record: only a `speculative` one counts. */
export type CooldownApproach = Pick<OutreachApproach, "kind" | "employer_key" | "sent_on">;

/** The answer, as `checkEmployerCooldown` gives it, without the ledger entry it matched. */
export interface CooldownVerdict {
  duplicate: boolean;
  reason?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Has this employer had an application of any role inside the cooldown? The
 * newest inside the window is named, from the ledger or from `held`; a held
 * application is named when it is newer than the newest send. A timestamp that
 * does not parse counts as inside the window.
 */
export function employerCooldownOnServer(
  entries: readonly unknown[],
  company: string,
  days: number,
  now: Date,
  held: readonly HeldApplication[] = [],
  approaches: readonly CooldownApproach[] = [],
): CooldownVerdict {
  if (!(days > 0)) return { duplicate: false };
  const key = companyKey(company);
  if (key === "" || NAMELESS_EMPLOYER.test(key)) return { duplicate: false };

  const cutoff = now.getTime() - days * 86_400_000;
  const inWindow = (iso: string): boolean => {
    const t = Date.parse(iso);
    return Number.isNaN(t) || t >= cutoff;
  };

  const policy = `the policy allows one application to an employer every ${days} days`;
  const sent = entries
    .filter(isRecord)
    .map((e) => ({ company_key: text(e.company_key), company: text(e.company), title: text(e.title), board: text(e.board), submitted_at: text(e.submitted_at) }))
    .filter((e) => e.company_key === key && inWindow(e.submitted_at))
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0];
  const waiting = held
    .filter((h) => companyKey(h.company) === key && inWindow(h.made_at))
    .sort((a, b) => b.made_at.localeCompare(a.made_at))[0];

  if (waiting !== undefined && (sent === undefined || waiting.made_at > sent.submitted_at)) {
    return {
      duplicate: true,
      reason:
        waiting.state === "pending"
          ? `an application to ${waiting.company} is being made for you now, and ${policy}`
          : waiting.state === "unreadable"
            ? `an application pack for ${waiting.company} is on file and could not be read, so it cannot be dated, and ${policy}`
            : waiting.state === "unreadable-pending"
              ? `a record of an application being made for ${waiting.company} could not be read, so it cannot be dated, and ${policy}`
              : `an application to ${waiting.company} was made for you on ${waiting.made_at.slice(0, 10)}, and ${policy}`,
    };
  }
  if (sent !== undefined) {
    return {
      duplicate: true,
      reason: `already applied to ${sent.company} — ${sent.title} on ${sent.submitted_at.slice(0, 10)} via ${sent.board}, and ${policy}`,
    };
  }
  // A speculative letter he sent the employer (W18 part 3, outreach.json) is
  // an approach to it, and counts as one. A note to a recruiter and a
  // follow-up are about an application already sent, which is counted above
  // already, so only kind `speculative` is read.
  const approached = approaches
    .filter((a) => a.kind === "speculative" && a.employer_key === key && inWindow(a.sent_on))
    .sort((a, b) => b.sent_on.localeCompare(a.sent_on))[0];
  if (approached !== undefined) {
    return { duplicate: true, reason: `a speculative letter went to ${company.trim()} on ${approached.sent_on}, and ${policy}` };
  }
  return { duplicate: false };
}
