// Applications the person recorded themselves, as entries the mailbox scan can
// match a reply against.
//
// ## Why the ledger was not enough
//
// Step 9 matched replies only against `submission-ledger.json`, which holds what
// the autopilot sent and what "I sent it" recorded from the hand-over list. A
// role applied to anywhere else -- through UNSW Connect, from a JD pasted into
// the external workflow, on an employer's site found by a person -- was
// invisible to it however the person recorded it. On 15 October 2026 an employer
// invited the operator to a phone screen for exactly such a role, and the
// To do page never showed it.
//
// ## What counts as an application, and what does not
//
// The person's own status record says so, and nothing is inferred beyond it. A
// role counts when its history holds a status that means an application went
// out (Applied, Assessment, Interviewing, Offered), or when its status is an
// outcome that can only follow one (Rejected, Ghosted). Withdrawn and Archived
// count only when the history shows the role was applied to first: "Not
// pursuing" on the To do page withdraws a role nothing was sent for.
//
// It is dated from when the person says it was applied to, which is what
// `sentBefore` in email-scan.ts filters on: mail older than the application is
// not about it.
//
// ## What this does not do
//
// It writes nothing, not to the ledger and not anywhere else. The ledger stays
// the record of what Seeker or "I sent it" sent, and the duplicate guard reads
// it alone. These entries exist only for the length of one scan, so that a
// reply from an employer the person applied to by hand is matched by the same
// tiered rules -- distinctive name, the employer's own domain, the role it
// names -- as every other reply. Nothing about matching is loosened for them.

import { companyKey, titleKey } from "./apply/ledger.js";
import type { LedgerEntry } from "./email-scan.js";

/** One role's entry in `status-overrides.json`, as read from disk and not yet trusted. */
export interface StatusOverrideRecord {
  status?: unknown;
  updated_at?: unknown;
  history?: unknown;
}

/** What the scan needs to know about a role from its evaluation. */
export interface RoleFacts {
  company: string;
  job_title: string;
}

/** Statuses that say an application went out. */
const SENT_STATUSES: ReadonlySet<string> = new Set(["Applied", "Assessment", "Interviewing", "Offered"]);

/** Outcomes that can only follow an application: nobody is rejected for, or ghosted by, a role they never applied to. */
const AFTER_SENDING: ReadonlySet<string> = new Set(["Rejected", "Ghosted"]);

/** A job id, as the server's `isSafeJobId` accepts one. Anything else is never joined into a path. */
const SAFE_JOB_ID = /^[a-z0-9][a-z0-9-]{0,199}$/i;

interface Change {
  status: string;
  at: string;
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function changesOf(record: StatusOverrideRecord): Change[] | null {
  if (!Array.isArray(record.history)) return null;
  const out: Change[] = [];
  for (const raw of record.history) {
    if (raw === null || typeof raw !== "object") continue;
    const { status, at } = raw as { status?: unknown; at?: unknown };
    if (typeof status === "string" && isDate(at)) out.push({ status, at });
  }
  return out;
}

function earliest(changes: Change[], statuses: ReadonlySet<string>): string | null {
  const dates = changes.filter((c) => statuses.has(c.status)).map((c) => c.at);
  dates.sort((a, b) => Date.parse(a) - Date.parse(b));
  return dates[0] ?? null;
}

/**
 * When the person's record says this role was applied to, or null when it
 * does not say it was.
 */
export function sentAt(record: StatusOverrideRecord): string | null {
  const status = typeof record.status === "string" ? record.status : "";
  const changes = changesOf(record);
  if (changes !== null && changes.length > 0) {
    const sent = earliest(changes, SENT_STATUSES);
    if (sent !== null) return sent;
    if (AFTER_SENDING.has(status)) {
      return earliest(changes, AFTER_SENDING) ?? (isDate(record.updated_at) ? record.updated_at : null);
    }
    return null;
  }
  // Written before history existed: the status alone, timed by when it was set.
  if (SENT_STATUSES.has(status) || AFTER_SENDING.has(status)) {
    return isDate(record.updated_at) ? record.updated_at : null;
  }
  return null;
}

/** The roles whose record says they were applied to, by ids safe to read from disk. */
export function sentStatusIds(overrides: Record<string, StatusOverrideRecord>): string[] {
  return Object.entries(overrides)
    .filter(([id, record]) => SAFE_JOB_ID.test(id) && sentAt(record) !== null)
    .map(([id]) => id);
}

/**
 * Entries for the roles the person applied to outside the ledger.
 *
 * A role already in the ledger, by its id or by its employer and role (a
 * repost carries a new id), is not added again: the ledger's entry is the
 * better-dated one. A role whose evaluation is gone has no employer to match
 * and is left out.
 */
export function handSentEntries(
  overrides: Record<string, StatusOverrideRecord>,
  roles: Map<string, RoleFacts>,
  ledger: LedgerEntry[],
): LedgerEntry[] {
  const ids = new Set(ledger.map((e) => e.job_id));
  const keys = new Set(ledger.map((e) => `${e.company_key}|${titleKey(e.title)}`));
  const out: LedgerEntry[] = [];
  for (const id of sentStatusIds(overrides)) {
    if (ids.has(id)) continue;
    const facts = roles.get(id);
    const submitted = sentAt(overrides[id] ?? {});
    if (facts === undefined || submitted === null) continue;
    const company = facts.company.trim();
    const title = facts.job_title.trim();
    if (company === "" || title === "") continue;
    const company_key = companyKey(company);
    const key = `${company_key}|${titleKey(title)}`;
    if (company_key === "" || keys.has(key)) continue;
    keys.add(key);
    out.push({ company, company_key, title, job_id: id, submitted_at: submitted });
  }
  return out;
}
