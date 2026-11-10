// The employers worth asking somebody about: in-field roles on the board at a
// company where a person in the operator's own LinkedIn export works.
//
// W14 of docs/seeker-combined-spec.md, and step 2 of workflow J4. Danny picks
// three people a week from this list and writes to each in his own words. So
// the list says who and where, and stops there.
//
// ## What it never does
//
// - **It composes nothing.** No message, no wording, no subject line, and no
//   link to a person. CLAUDE.md: nothing composes a message to a connection,
//   and nothing may be added that does.
// - **It carries a name and a position, and nothing else about a person.** Each
//   person is built field by field from the stored row, never spread, so a
//   hand-edited `network.json` with an extra key (an address the import would
//   have dropped) cannot reach the response. No profile URL either: the page
//   must not link to anybody.
// - **It goes nowhere but its own route.** Not into `buildTodo` (the evening
//   email reads that, and the email lands in his inbox holding other people's
//   names), not into an MCP tool, not to a model. A test refuses any module but
//   `index.ts` importing this file.
//
// ## What a match is
//
// The employer key `network.ts` already matches on (`usableKey`, the submission
// ledger's `companyKey` with generic-only names refused), exactly. A wrong
// "you know someone there" sends him to an acquaintance at the wrong company.
//
// A role counts only when it is in his four fields (software, data, insurance,
// finance, by the server's mirror of `classifyRole`), still New Match, not
// marked closed, not reserved for somebody else, and not a copy of a role he
// has already moved on under another id. "Not marked closed" is not "open":
// nothing re-checks a scored listing until the recheck reaches it, so the page
// shows when each role was first seen.

import { usableKey, readNetwork, type Connection, type NetworkFile } from "./network.js";
import { titleKey } from "./ledger-keys.js";
import type { ProfileDirs } from "./profiles.js";
import type { RoleFamilyId } from "./role-family.js";
import { listDashboardJobs, type DashboardJob } from "./store.js";
// The role filter is shared with the speculative letters, from a module that carries no names.
import { IN_FIELD_FAMILIES, openInFieldRoles } from "./open-in-field-roles.js";

/** His four fields. Not the policy's `onlyFamilies`, which now holds client and operations too. */
export const REFERRAL_FAMILIES: ReadonlySet<RoleFamilyId> = IN_FIELD_FAMILIES;

export interface ReferralPerson {
  name: string;
  position: string;
}

export interface ReferralRole {
  id: string;
  title: string;
  /** `scraped_at`, else the evaluation's `date_found`, as the hand-over list reads it. */
  first_seen: string;
}

export interface ReferralTarget {
  /** As the freshest role's evaluation names the employer. */
  employer: string;
  /** Distinct roles (by the ledger's title key) that put the employer on the list. */
  roles: number;
  freshest: ReferralRole;
  people: ReferralPerson[];
}

export type ReferralTargetsView =
  | { state: "not_uploaded" }
  | {
      state: "ready";
      imported_at: string;
      targets: ReferralTarget[];
      /** Employers with at least one counted role, with or without a connection. */
      in_field_employers: number;
      /** Of those, how many nobody in the export lists. Says why a short list is short. */
      without_connection: number;
    };

/** A `network.json` that exists and is not a network. Never read as an empty one. */
export class NetworkUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkUnreadable";
  }
}

/** The fields of a stored connection the join reads: never the URL, never anything else. */
export type ReferralConnection = Pick<Connection, "first_name" | "last_name" | "company" | "position">;

/** The fields of a board row the join reads. */
export type ReferralJob = Pick<
  DashboardJob,
  "id" | "job_title" | "company" | "status" | "ad_closed" | "restricted" | "scraped_at" | "date_found"
>;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstSeen(job: ReferralJob): string {
  return job.scraped_at ?? job.date_found ?? "";
}

function time(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * The stored rows, checked. A file that parsed but holds no connections array,
 * or a row that is not an object, is a broken record rather than nobody.
 */
export function connectionsOf(file: NetworkFile): ReferralConnection[] {
  const rows: unknown = (file as { connections?: unknown }).connections;
  if (!Array.isArray(rows)) throw new NetworkUnreadable("network.json has no connections list.");
  return rows.map((row: unknown, i): ReferralConnection => {
    if (row === null || typeof row !== "object") {
      throw new NetworkUnreadable(`network.json row ${String(i)} is not a connection.`);
    }
    const r = row as Record<string, unknown>;
    // Field by field, never a spread: see the header.
    return {
      first_name: text(r.first_name),
      last_name: text(r.last_name),
      company: text(r.company),
      position: text(r.position),
    };
  });
}

/** Join the board to the export. Pure; the route reads the files. */
export function referralTargets(
  connections: readonly ReferralConnection[],
  jobs: readonly ReferralJob[],
): { targets: ReferralTarget[]; in_field_employers: number; without_connection: number } {
  const people = new Map<string, Map<string, ReferralPerson>>();
  for (const c of connections) {
    const key = usableKey(c.company);
    if (key === null) continue;
    const name = `${c.first_name} ${c.last_name}`.trim();
    if (name === "") continue;
    const person: ReferralPerson = { name, position: c.position };
    const atKey = people.get(key) ?? new Map<string, ReferralPerson>();
    atKey.set(`${name}|${c.position}`, person);
    people.set(key, atKey);
  }

  const byEmployer = new Map<string, { titles: Set<string>; freshest: ReferralJob }>();
  for (const job of openInFieldRoles(jobs)) {
    // A generic-only employer name can never match a person, so it is in
    // neither count rather than counted as "nobody there".
    const key = usableKey(job.company);
    if (key === null) continue;
    const entry = byEmployer.get(key);
    if (entry === undefined) {
      byEmployer.set(key, { titles: new Set([titleKey(job.job_title)]), freshest: job });
    } else {
      entry.titles.add(titleKey(job.job_title));
      if (time(firstSeen(job)) > time(firstSeen(entry.freshest))) entry.freshest = job;
    }
  }

  const targets: ReferralTarget[] = [];
  for (const [key, entry] of byEmployer) {
    const atKey = people.get(key);
    if (atKey === undefined || atKey.size === 0) continue;
    targets.push({
      employer: entry.freshest.company,
      roles: entry.titles.size,
      freshest: { id: entry.freshest.id, title: entry.freshest.job_title, first_seen: firstSeen(entry.freshest) },
      people: [...atKey.values()].sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  // Every employer here is advertising now by construction (a live New Match
  // role put it on), so the order is the freshest role, then the name.
  targets.sort(
    (a, b) => time(b.freshest.first_seen) - time(a.freshest.first_seen) || a.employer.localeCompare(b.employer),
  );
  return { targets, in_field_employers: byEmployer.size, without_connection: byEmployer.size - targets.length };
}

/**
 * The list for one profile. Absent `network.json` is "not uploaded"; one that
 * exists and will not read throws, and the route answers 500 for it.
 */
export async function listReferralTargets(dirs: ProfileDirs): Promise<ReferralTargetsView> {
  let file: NetworkFile | null;
  try {
    file = await readNetwork(dirs);
  } catch (err) {
    throw new NetworkUnreadable(`network.json could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (file === null) return { state: "not_uploaded" };
  const connections = connectionsOf(file);
  const jobs = await listDashboardJobs(dirs);
  return { state: "ready", imported_at: text(file.imported_at), ...referralTargets(connections, jobs) };
}
