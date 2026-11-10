// The people this person knows, from their own LinkedIn export, and the roles
// at companies where one of them works.
//
// LinkedIn offers no API for an ordinary member's connections, and the
// portability API it does offer is for members in the EU only. What every
// member can do is ask for a copy of their own data (Settings, Data privacy),
// which includes `Connections.csv`. This reads that file, uploaded by the person
// whose connections they are, and nothing else -- no LinkedIn page is fetched,
// and nothing here reaches LinkedIn at all.
//
// ## These rows are about other people
//
// So the rules are tighter than for anything the person wrote about themselves:
//
// - **The email column is dropped on import and never stored.** A connection
//   who let their address show did not agree to be written to by software, and
//   a stored address is one a later feature would be tempted to use.
// - **Per profile, behind `resolveDirs`.** `sync/<slug>/network.json`, read by
//   no other account, held back by `sync-pi.mjs` as the operator's own record,
//   and never sent to a model.
// - **The person can delete it**, with one request, and the file is gone.
//
// ## A match is an exact employer name, or nothing
//
// The company on the connection and the company on the role are compared by the
// submission ledger's own key (`ledger-keys.ts`), exactly. No fuzzy matching:
// "Westpac Banking Corporation" matched "BNK Banking Corporation Limited" on two
// industry words in the mailbox scan, and a wrong "you know someone there" sends
// somebody to ask an acquaintance at the wrong company for a referral. A name
// made only of generic words, or shorter than three letters, matches nothing.
//
// A match says one thing: a person in their network lists that employer as
// their current company. It is not a contact, it is not promoted to one, and
// nothing composes a message to them.

import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { companyKey } from "./ledger-keys.js";
import type { ProfileDirs } from "./profiles.js";
import { listDashboardJobs } from "./store.js";

export interface Connection {
  first_name: string;
  last_name: string;
  /** Their LinkedIn profile URL, as the export gives it. */
  url: string;
  company: string;
  position: string;
  /** As the export writes it, e.g. "12 Mar 2024". */
  connected_on: string;
}

export interface NetworkFile {
  imported_at: string;
  source: "linkedin-export";
  connections: Connection[];
}

export interface NetworkSummary {
  imported_at: string | null;
  connections: number;
  companies: number;
}

export interface NetworkMatch {
  job_id: string;
  title: string;
  company: string;
  score: number;
  status: string;
  people: Array<{ name: string; position: string; url: string; connected_on: string }>;
}

/** Most rows a single import may hold. LinkedIn's own cap is 30,000. */
const MAX_ROWS = 30_000;

/**
 * Words that cannot identify an employer on their own.
 *
 * A subset of the mailbox scan's list, for the same reason: a key made only of
 * these says what kind of company it is, not which one.
 */
const GENERIC = new Set([
  "recruitment", "recruiting", "talent", "acquisition", "careers", "jobs", "staffing",
  "people", "employment", "hiring", "consulting", "consultancy", "solutions", "services",
  "group", "holdings", "partners", "agency", "global", "international", "digital",
  "self", "employed", "freelance", "freelancer", "stealth", "startup", "confidential",
  "various", "independent", "contractor", "unemployed", "retired", "student", "university",
]);

/**
 * An employer key that can identify one employer, or null.
 *
 * Also how employer-ratings.ts matches a Glassdoor rating to a role, for the
 * same reason: a wrong match there reads as Glassdoor's verdict on the wrong
 * company.
 */
export function usableKey(company: string): string | null {
  const key = companyKey(company);
  if (key.length < 3) return null;
  const tokens = key.split(" ").filter((t) => t !== "");
  if (tokens.length === 0 || tokens.every((t) => GENERIC.has(t))) return null;
  return key;
}

/** Split one CSV line, honouring double-quoted fields with doubled quotes. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      out.push(field);
      field = "";
    } else {
      field += c;
    }
  }
  out.push(field);
  return out.map((f) => f.trim());
}

export class NetworkImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkImportError";
  }
}

/**
 * Parse LinkedIn's `Connections.csv`.
 *
 * The export opens with a few lines of notes before the header, so the header
 * is found by its columns rather than assumed to be line one. A file without
 * the columns this needs is refused with what was missing, rather than read as
 * a network of nobody.
 */
export function parseConnectionsCsv(text: string): Connection[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const headerAt = lines.findIndex((l) => /first name/i.test(l) && /company/i.test(l));
  if (headerAt === -1) {
    throw new NetworkImportError(
      "This does not look like LinkedIn's Connections.csv: no header with First Name and Company.",
    );
  }
  const header = splitCsvLine(lines[headerAt]).map((h) => h.toLowerCase());
  const col = (name: string): number => header.indexOf(name);
  const first = col("first name");
  const last = col("last name");
  const url = col("url");
  const company = col("company");
  const position = col("position");
  const connected = col("connected on");
  if (first === -1 || company === -1) {
    throw new NetworkImportError("The file has no First Name or Company column.");
  }

  const rows: Connection[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    if (line.trim() === "") continue;
    const cells = splitCsvLine(line);
    const at = (i: number): string => (i === -1 ? "" : (cells[i] ?? ""));
    const row: Connection = {
      first_name: at(first),
      last_name: at(last),
      url: at(url),
      company: at(company),
      position: at(position),
      connected_on: at(connected),
    };
    // The email column is never read. See the header.
    if (row.first_name === "" && row.last_name === "") continue;
    rows.push(row);
    if (rows.length > MAX_ROWS) {
      throw new NetworkImportError(`More than ${String(MAX_ROWS)} connections; that is not one person's export.`);
    }
  }
  return rows;
}

function networkPath(dirs: ProfileDirs): string {
  return join(dirs.syncRoot, "network.json");
}

export async function readNetwork(dirs: ProfileDirs): Promise<NetworkFile | null> {
  try {
    return JSON.parse(await readFile(networkPath(dirs), "utf8")) as NetworkFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function importNetwork(dirs: ProfileDirs, csv: string): Promise<NetworkSummary> {
  const connections = parseConnectionsCsv(csv);
  const file: NetworkFile = {
    imported_at: new Date().toISOString(),
    source: "linkedin-export",
    connections,
  };
  // Replaces rather than merges: an export is the whole network as it stands,
  // and merging would keep people the person has since removed.
  await writeFileAtomic(networkPath(dirs), `${JSON.stringify(file, null, 2)}\n`);
  return summarise(file);
}

export async function deleteNetwork(dirs: ProfileDirs): Promise<void> {
  await rm(networkPath(dirs), { force: true });
}

export function summarise(file: NetworkFile | null): NetworkSummary {
  if (file === null) return { imported_at: null, connections: 0, companies: 0 };
  const companies = new Set<string>();
  for (const c of file.connections) {
    const key = usableKey(c.company);
    if (key !== null) companies.add(key);
  }
  return { imported_at: file.imported_at, connections: file.connections.length, companies: companies.size };
}

/** Roles at an employer somebody in the network currently lists. Best score first. */
export function matchNetwork(
  connections: Connection[],
  jobs: Array<{ id: string; job_title: string; company: string; fitness_score: number; status: string }>,
): NetworkMatch[] {
  const byCompany = new Map<string, Connection[]>();
  for (const c of connections) {
    const key = usableKey(c.company);
    if (key === null) continue;
    byCompany.set(key, [...(byCompany.get(key) ?? []), c]);
  }
  const out: NetworkMatch[] = [];
  for (const job of jobs) {
    const key = usableKey(job.company);
    if (key === null) continue;
    const people = byCompany.get(key);
    if (people === undefined) continue;
    out.push({
      job_id: job.id,
      title: job.job_title,
      company: job.company,
      score: job.fitness_score,
      status: job.status,
      people: people.slice(0, 5).map((p) => ({
        name: `${p.first_name} ${p.last_name}`.trim(),
        position: p.position,
        url: p.url,
        connected_on: p.connected_on,
      })),
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

const CLOSED = new Set(["Rejected", "Ghosted", "Withdrawn", "Archived"]);

export async function networkMatches(dirs: ProfileDirs): Promise<NetworkMatch[]> {
  const file = await readNetwork(dirs);
  if (file === null) return [];
  const jobs = (await listDashboardJobs(dirs)).filter((j) => !CLOSED.has(j.status));
  return matchNetwork(file.connections, jobs);
}
