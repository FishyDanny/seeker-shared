// Who to write to about a role, and what the operator has decided about them.
//
// Two files, and the split is the same one the cover letters use:
//
//   sync/<slug>/contacts/<id>.json is the pipeline's discovery report. It is
//   regenerated every time discovery runs and nothing here writes to it.
//
//   sync/<slug>/contact-state.json is the operator's. It holds their verdict on
//   each candidate and any address they found and typed in themselves. This
//   server is its only writer, and re-running discovery never touches it.
//
// Merging them is this file's job, and the merge has one rule that matters:
// a candidate is `established` only when the address was published in the ad,
// has already written to the operator, or the operator confirmed it themselves.
// A constructed address is never established no matter how plausible it looks or
// how many MX records answered — the whole point of separating the sources is
// that the panel can tell the operator which of these they actually know.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import type { ProfileDirs } from "./profiles.js";
import { isSafeJobId } from "./pipeline-run.js";
import type {
  ContactCandidate,
  ContactDecision,
  ContactPerson,
  ContactPhone,
  ContactReport,
  ContactSourceKind,
  ContactStateFile,
  ContactVerification,
  ContactView,
  ContactsView,
  DomainCandidate,
  JobContactState,
} from "./types.js";

// Read once per profile, then served from memory. The server is the only writer,
// so editing contact-state.json by hand while it is up has no effect until restart.
const cache = new Map<string, ContactStateFile>();

const SOURCES: ContactSourceKind[] = ["ad", "correspondence", "provider", "pattern", "operator"];

const VERIFICATIONS: ContactVerification[] = [
  "unchecked",
  "no_mx",
  "mx_ok",
  "smtp_accepted",
  "smtp_rejected",
  "catch_all",
  "inconclusive",
];

export function isVerification(value: unknown): value is ContactVerification {
  return typeof value === "string" && (VERIFICATIONS as string[]).includes(value);
}

const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function isEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && EMAIL_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceDecision(raw: unknown): ContactDecision | null {
  if (!isRecord(raw)) return null;
  if (raw.state !== "confirmed" && raw.state !== "rejected") return null;
  if (typeof raw.at !== "string") return null;
  return {
    state: raw.state,
    at: raw.at,
    note: typeof raw.note === "string" && raw.note.trim() !== "" ? raw.note.trim() : undefined,
  };
}

function coerceCandidate(raw: unknown): ContactCandidate | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id === "") return null;
  if (!isEmail(raw.email)) return null;
  if (!SOURCES.includes(raw.source as ContactSourceKind)) return null;

  const evidence = isRecord(raw.evidence) ? raw.evidence : {};
  return {
    id: raw.id,
    email: raw.email.toLowerCase(),
    name: typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : undefined,
    role_title:
      typeof raw.role_title === "string" && raw.role_title.trim() !== ""
        ? raw.role_title.trim()
        : undefined,
    domain: typeof raw.domain === "string" ? raw.domain : raw.email.split("@")[1] ?? "",
    source: raw.source as ContactSourceKind,
    confidence: typeof raw.confidence === "number" ? raw.confidence : 0,
    verification: isVerification(raw.verification) ? raw.verification : "unchecked",
    verified_at: typeof raw.verified_at === "string" ? raw.verified_at : undefined,
    evidence: {
      summary: typeof evidence.summary === "string" ? evidence.summary : "",
      quote: typeof evidence.quote === "string" ? evidence.quote : undefined,
      url: typeof evidence.url === "string" ? evidence.url : undefined,
    },
    found_at: typeof raw.found_at === "string" ? raw.found_at : new Date().toISOString(),
    generic: raw.generic === true ? true : undefined,
  };
}

function coercePerson(raw: unknown): ContactPerson | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || raw.name.trim() === "" || typeof raw.quote !== "string") return null;
  return {
    name: raw.name.trim(),
    role_title: typeof raw.role_title === "string" && raw.role_title.trim() !== "" ? raw.role_title.trim() : undefined,
    quote: raw.quote,
  };
}

function coercePhone(raw: unknown): ContactPhone | null {
  if (!isRecord(raw) || typeof raw.number !== "string" || typeof raw.quote !== "string") return null;
  // Digits, spaces, brackets, a plus and dashes only: it becomes a tel: link.
  if (!/^[+\d\s()-]{8,24}$/.test(raw.number)) return null;
  return {
    number: raw.number,
    name: typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : undefined,
    quote: raw.quote,
  };
}

/** Every role's verdicts and manual contacts, from the parsed file. Anything malformed is skipped. */
function coerceState(candidate: unknown): ContactStateFile {
  const parsed: ContactStateFile = {};
  if (isRecord(candidate)) {
    for (const [jobId, value] of Object.entries(candidate)) {
        if (!isRecord(value)) continue;
        const verdicts: { [id: string]: ContactDecision } = {};
        if (isRecord(value.verdicts)) {
          for (const [id, decision] of Object.entries(value.verdicts)) {
            const coerced = coerceDecision(decision);
            if (coerced) verdicts[id] = coerced;
          }
        }
        const manual = Array.isArray(value.manual)
          ? value.manual.map(coerceCandidate).filter((c): c is ContactCandidate => c !== null)
          : [];
        if (Object.keys(verdicts).length > 0 || manual.length > 0) {
          parsed[jobId] = { verdicts, manual };
        }
    }
  }
  return parsed;
}

async function load(dirs: ProfileDirs): Promise<ContactStateFile> {
  const cached = cache.get(dirs.slug);
  if (cached) return cached;

  let parsed: ContactStateFile = {};
  try {
    parsed = coerceState(JSON.parse(await readFile(dirs.contactStateFile, "utf8")) as unknown);
  } catch {
    // No decisions yet is the normal state, not an error.
  }
  cache.set(dirs.slug, parsed);
  return parsed;
}

export class ContactStateUnreadable extends Error {}

/**
 * One role's verdicts, read strictly: only a missing file is no verdicts.
 *
 * The outreach drafts use this, not the cached reader above, because a file
 * that will not parse read as "no verdicts" would offer a draft to an address
 * he rejected (W18, 9 November 2026).
 */
export async function readContactStateStrict(dirs: ProfileDirs, jobId: string): Promise<JobContactState> {
  let text: string;
  try {
    text = await readFile(dirs.contactStateFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { verdicts: {}, manual: [] };
    throw new ContactStateUnreadable(`contact-state.json could not be read: ${String(err)}`);
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(text) as unknown;
  } catch (err) {
    throw new ContactStateUnreadable(`contact-state.json will not parse: ${String(err)}`);
  }
  if (!isRecord(candidate)) throw new ContactStateUnreadable("contact-state.json is not an object");
  return coerceState(candidate)[jobId] ?? { verdicts: {}, manual: [] };
}

async function save(dirs: ProfileDirs, file: ContactStateFile): Promise<void> {
  cache.set(dirs.slug, file);
  await mkdir(dirname(dirs.contactStateFile), { recursive: true });
  await writeFile(dirs.contactStateFile, JSON.stringify(file, null, 2), "utf8");
}

/** The discovery report for one role, or null if discovery has never run. */
export async function readReport(
  dirs: ProfileDirs,
  jobId: string,
): Promise<ContactReport | null> {
  // See cover-letters.ts readGenerated: an id that could leave this profile's
  // directory reads nothing, whichever caller passed it.
  if (!isSafeJobId(jobId)) return null;
  try {
    const parsed = JSON.parse(
      await readFile(join(dirs.contactsDir, `${jobId}.json`), "utf8"),
    ) as unknown;
    if (!isRecord(parsed)) return null;
    const candidates = Array.isArray(parsed.candidates)
      ? parsed.candidates.map(coerceCandidate).filter((c): c is ContactCandidate => c !== null)
      : [];
    return {
      job_id: jobId,
      company: typeof parsed.company === "string" ? parsed.company : "",
      domains: Array.isArray(parsed.domains) ? (parsed.domains as DomainCandidate[]) : [],
      candidates,
      attempted: Array.isArray(parsed.attempted) ? parsed.attempted : [],
      generated_at:
        typeof parsed.generated_at === "string" ? parsed.generated_at : new Date().toISOString(),
      provider: typeof parsed.provider === "string" ? parsed.provider : "none",
      // Field by field, as everything else here is: a report is read, never trusted whole.
      people: Array.isArray(parsed.people) ? parsed.people.map(coercePerson).filter((p): p is ContactPerson => p !== null) : undefined,
      phones: Array.isArray(parsed.phones) ? parsed.phones.map(coercePhone).filter((p): p is ContactPhone => p !== null) : undefined,
      recruiter_posted: typeof parsed.recruiter_posted === "boolean" ? parsed.recruiter_posted : undefined,
    } as ContactReport;
  } catch {
    return null;
  }
}

export async function readContactState(
  dirs: ProfileDirs,
  jobId: string,
): Promise<JobContactState> {
  const file = await load(dirs);
  return file[jobId] ?? { verdicts: {}, manual: [] };
}

/**
 * Sources whose addresses somebody actually published or received.
 *
 * "operator" is here because typing an address in IS the operator asserting they
 * found it. "provider" is not: a lookup service reporting an address is a third
 * party's claim, and the operator confirming it is what turns that into
 * knowledge — which is exactly what the confirm button is for.
 */
const PUBLISHED_SOURCES: ContactSourceKind[] = ["ad", "correspondence", "operator"];

function isEstablished(candidate: ContactCandidate, decision?: ContactDecision): boolean {
  if (decision?.state === "rejected") return false;
  if (decision?.state === "confirmed") return true;
  return PUBLISHED_SOURCES.includes(candidate.source);
}

/** Established first, then by confidence. A rejected candidate sinks to the bottom. */
function sortViews(views: ContactView[]): ContactView[] {
  return [...views].sort((a, b) => {
    const aRejected = a.decision?.state === "rejected" ? 1 : 0;
    const bRejected = b.decision?.state === "rejected" ? 1 : 0;
    if (aRejected !== bRejected) return aRejected - bRejected;
    if (a.established !== b.established) return a.established ? -1 : 1;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.email.localeCompare(b.email);
  });
}

/**
 * The report and the operator's state, merged.
 *
 * A manual entry wins over a discovered row for the same address: if the
 * operator typed it, they know something discovery did not, and overwriting
 * their entry with a constructed guess at the same string would demote a fact to
 * a guess in front of them.
 */
export async function getContacts(dirs: ProfileDirs, jobId: string): Promise<ContactsView> {
  const [report, state] = await Promise.all([
    readReport(dirs, jobId),
    readContactState(dirs, jobId),
  ]);

  const byEmail = new Map<string, ContactCandidate>();
  for (const candidate of report?.candidates ?? []) byEmail.set(candidate.email, candidate);
  for (const candidate of state.manual) byEmail.set(candidate.email, candidate);

  const contacts: ContactView[] = [...byEmail.values()].map((candidate) => {
    const decision = state.verdicts[candidate.id];
    return { ...candidate, decision, established: isEstablished(candidate, decision) };
  });

  return {
    job_id: jobId,
    report,
    contacts: sortViews(contacts),
    domains: report?.domains ?? [],
    attempted: report?.attempted ?? [],
    provider: report?.provider ?? "none",
    generated_at: report?.generated_at ?? null,
  };
}

/**
 * Record a verdict, or clear one with "open".
 *
 * The candidate must exist in the report or in the manual list. A verdict
 * against an id nothing produced would sit in the file forever, invisible,
 * and quietly mark a future candidate that happened to hash the same way.
 */
export async function setDecision(
  dirs: ProfileDirs,
  jobId: string,
  candidateId: string,
  state: "confirmed" | "rejected" | "open",
  note?: string,
): Promise<boolean> {
  const view = await getContacts(dirs, jobId);
  if (!view.contacts.some((c) => c.id === candidateId)) return false;

  const file = await load(dirs);
  const existing = file[jobId] ?? { verdicts: {}, manual: [] };
  const verdicts = { ...existing.verdicts };

  if (state === "open") {
    delete verdicts[candidateId];
  } else {
    verdicts[candidateId] = {
      state,
      at: new Date().toISOString(),
      note: note && note.trim() !== "" ? note.trim() : undefined,
    };
  }

  const next: JobContactState = { verdicts, manual: existing.manual };
  if (Object.keys(verdicts).length === 0 && next.manual.length === 0) delete file[jobId];
  else file[jobId] = next;
  await save(dirs, file);
  return true;
}

export interface NewContact {
  email: string;
  name?: string;
  role_title?: string;
  note?: string;
}

/**
 * Add an address the operator found themselves.
 *
 * Recorded as source "operator" and established on arrival: they are asserting
 * they found it, and Seeker is in no position to second-guess a person who has
 * just read the company's website. The note is kept as the evidence summary so
 * the row explains itself six weeks later, when "where did this come from?" is
 * the only question that matters.
 */
export async function addManualContact(
  dirs: ProfileDirs,
  jobId: string,
  input: NewContact,
): Promise<ContactCandidate> {
  const email = input.email.trim().toLowerCase();
  const id = createHash("sha256").update(`${jobId}|${email}|operator`).digest("hex").slice(0, 12);
  const now = new Date().toISOString();

  const candidate: ContactCandidate = {
    id,
    email,
    name: input.name?.trim() || undefined,
    role_title: input.role_title?.trim() || undefined,
    domain: email.slice(email.lastIndexOf("@") + 1),
    source: "operator",
    confidence: 100,
    verification: "unchecked",
    evidence: {
      summary:
        input.note && input.note.trim() !== ""
          ? `you added this: ${input.note.trim()}`
          : "you added this by hand",
    },
    found_at: now,
  };

  const file = await load(dirs);
  const existing = file[jobId] ?? { verdicts: {}, manual: [] };
  file[jobId] = {
    verdicts: existing.verdicts,
    manual: [...existing.manual.filter((c) => c.email !== email), candidate],
  };
  await save(dirs, file);
  return candidate;
}

/**
 * Remove an address the operator added. Returns false for anything else.
 *
 * Discovered rows cannot be deleted here on purpose — rejecting one records a
 * judgement that survives the next discovery run, whereas deleting it would let
 * the same address come back at the next run with the rejection forgotten.
 */
export async function removeManualContact(
  dirs: ProfileDirs,
  jobId: string,
  candidateId: string,
): Promise<boolean> {
  const file = await load(dirs);
  const existing = file[jobId];
  if (!existing) return false;
  const kept = existing.manual.filter((c) => c.id !== candidateId);
  if (kept.length === existing.manual.length) return false;

  const verdicts = { ...existing.verdicts };
  delete verdicts[candidateId];
  if (kept.length === 0 && Object.keys(verdicts).length === 0) delete file[jobId];
  else file[jobId] = { verdicts, manual: kept };
  await save(dirs, file);
  return true;
}

/**
 * Store a fresh verification result against one address.
 *
 * Written into whichever file owns the row: a manual entry is the operator's and
 * lives in contact-state.json, a discovered one belongs to the report. Writing a
 * verification into the report is the one exception to this server not touching
 * that file, and it is a narrow one — a verification is an observation about an
 * address, not a claim about who it belongs to, and the alternative is a
 * verification the next page load forgets.
 */
export async function recordVerification(
  dirs: ProfileDirs,
  jobId: string,
  candidateId: string,
  verification: ContactVerification,
): Promise<boolean> {
  const now = new Date().toISOString();

  const file = await load(dirs);
  const existing = file[jobId];
  if (existing) {
    const index = existing.manual.findIndex((c) => c.id === candidateId);
    if (index >= 0) {
      const manual = [...existing.manual];
      manual[index] = { ...manual[index], verification, verified_at: now };
      file[jobId] = { verdicts: existing.verdicts, manual };
      await save(dirs, file);
      return true;
    }
  }

  const report = await readReport(dirs, jobId);
  if (!report) return false;
  const index = report.candidates.findIndex((c) => c.id === candidateId);
  if (index < 0) return false;

  const candidates = [...report.candidates];
  candidates[index] = { ...candidates[index], verification, verified_at: now };
  await mkdir(dirs.contactsDir, { recursive: true });
  await writeFile(
    join(dirs.contactsDir, `${jobId}.json`),
    `${JSON.stringify({ ...report, candidates }, null, 2)}\n`,
    "utf8",
  );
  return true;
}

/** The address a follow-up should go to, or null when none is trustworthy enough. */
export function bestContact(view: ContactsView): ContactView | null {
  const usable = view.contacts.filter((c) => c.decision?.state !== "rejected");
  return usable.find((c) => c.established) ?? usable[0] ?? null;
}
