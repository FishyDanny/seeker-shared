// Which mailbox belongs to which profile — and the refusal when nobody knows.
//
// ## The bug this exists to close
//
// This was a two-line function copied into `email-scan.ts` and
// `apply/seek-otp.ts`, and both copies ended with:
//
//     return process.env.HIMALAYA_ACCOUNT ?? "work";
//
// That was correct while one person owned every profile on the disk. It stopped
// being correct the moment a second person's profile was on the same disk, and
// it stopped silently, which is the shape this repository keeps meeting.
//
// Measured on the live install on 26 August 2026: the Pi had no `HIMALAYA_*`
// variable set at all, and its Himalaya config had one job-search account —
// the operator's. `pi-nightly-all.sh` iterates every profile and runs
// `pi-daily.sh` for each, which runs `email-scan` for each. So every profile,
// including one created minutes earlier by a stranger through the registration
// page, resolved to the operator's mailbox and had signals written into its
// `email-signals.json` from mail addressed to somebody else.
//
// The submission ledger limits how much of that surfaces, because a signal has
// to match an application that profile actually sent. It does not make it safe:
// the `employer-name` tier is explicitly a guess, two accounts applying to the
// same large employer is the ordinary case rather than the exotic one, and the
// read itself is of a mailbox that account has no relationship with and never
// consented to. `gmail.ts` was written to avoid exactly this and says so.
//
// ## The rule
//
// **A profile is scanned only when something names its mailbox.** There is no
// default, because the default was another person's inbox.
//
//   - `HIMALAYA_ACCOUNT_<SLUG>` names one profile's account. Most specific, and
//     the only form that should be used for a new profile.
//   - `HIMALAYA_ACCOUNT` still names the shared account, but now applies only to
//     the slugs listed in `HIMALAYA_ACCOUNT_PROFILES`. That list is what turns
//     "whoever runs on this host" into "these people, named".
//   - Anything else is `null`, and the caller must skip and say so.
//
// This is a deliberate exception to the rule that an absent field means what the
// host already did. That rule exists so a control cannot switch itself off
// quietly, and it is the right default nearly everywhere here. It does not
// survive contact with a default that reads the wrong person's mail: between a
// mailbox that stops being read and a mailbox that is read on somebody else's
// behalf, only the first is recoverable, and only the first can be made loud.
//
// So the caller must print the refusal. A profile that is not being scanned and
// a profile with no replies look identical from a dashboard, and CLAUDE.md
// names that as the failure worth the most noise.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./paths.js";

/** Why a profile has no mailbox, in words a person can act on. */
export interface MailAccountMiss {
  account: null;
  /** Printed by the caller. Names the variable, because the reader is an operator. */
  reason: string;
}

export interface MailAccountHit {
  account: string;
  /** Which rule matched, so a log says whether this was named or inherited. */
  via: "config-file" | "per-profile" | "shared-list";
}

export type MailAccountResult = MailAccountHit | MailAccountMiss;

/** `danny-two` -> `HIMALAYA_ACCOUNT_DANNY_TWO`. */
function envNameFor(slug: string): string {
  return `HIMALAYA_ACCOUNT_${slug.toUpperCase().replace(/-/g, "_")}`;
}

/** The slugs the shared account covers. Empty when the variable is unset. */
function sharedProfiles(): string[] {
  return (process.env.HIMALAYA_ACCOUNT_PROFILES ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== "");
}

/**
 * The Himalaya account for a profile, or a reason there is none.
 *
 * Never throws and never guesses. A caller that wants the old behaviour has to
 * ask for it by naming the profile in an environment variable, which is the
 * point: the naming is the act of saying "this mailbox is that person's".
 */
/**
 * config/mailboxes.json: `{ "danny": "work" }`, slug to Himalaya account.
 *
 * The environment names were a code change per friend (compose listed each
 * profile's variable by hand), and "no mailbox is configured for X" was the reason
 * the mailbox was not read on the live install for five weeks. A file the
 * administrator edits from the dashboard is read first; the environment
 * still works and still wins for a slug the file does not name.
 */
export function mailboxFileFor(slug: string, file = join(ROOT, "config", "mailboxes.json")): string | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const value = raw[slug.toLowerCase()];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  } catch {
    return null;
  }
}

export function mailAccountFor(slug: string): MailAccountResult {
  const fromFile = mailboxFileFor(slug);
  if (fromFile !== null) return { account: fromFile, via: "config-file" };

  const own = process.env[envNameFor(slug)];
  if (own !== undefined && own.trim() !== "") {
    return { account: own.trim(), via: "per-profile" };
  }

  const shared = (process.env.HIMALAYA_ACCOUNT ?? "").trim();
  const covered = sharedProfiles();
  if (shared !== "" && covered.includes(slug.toLowerCase())) {
    return { account: shared, via: "shared-list" };
  }

  // Both halves of the diagnosis, because they need different fixes and look
  // the same from the dashboard.
  if (shared !== "" && covered.length === 0) {
    return {
      account: null,
      reason:
        `no mailbox is configured for "${slug}". HIMALAYA_ACCOUNT is set but ` +
        `HIMALAYA_ACCOUNT_PROFILES is not, so it covers nobody. List the slugs that ` +
        `share that mailbox, or set ${envNameFor(slug)} for this one.`,
    };
  }
  return {
    account: null,
    reason:
      `no mailbox is configured for "${slug}". Name it in config/mailboxes.json ` +
      `(from the Admin page), or set ${envNameFor(slug)} to the Himalaya account ` +
      `holding their application mail. Until then their replies are not being read, ` +
      `and nothing is guessed.`,
  };
}
