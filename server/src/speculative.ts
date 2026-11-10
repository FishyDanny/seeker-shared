// Speculative letters on the To do page (W18 part 3, workflow J11; 9 November
// 2026). Pipeline step `speculative-targets.ts` finds the employers, the
// address each published on its own site, and builds each letter; this picks
// at most five a week and records what he does with them.
//
// ## Seeker drafts, and Danny sends
//
// Nothing here sends anything, and nothing may be added that does. A letter is
// text on the page, a copy button and a `mailto:` link that opens his own mail
// client. "I sent it" records that he did, in his record of approaches
// (outreach.json, kind `speculative`), and never the words. "Not this one"
// records a skip. "They asked me not to write again" records an opt-out for
// the address it went to.
//
// ## Which five
//
// At most five a Sydney week (Monday to Sunday), less the letters already
// sent this week. An employer is left out when:
//
//   - it has a role in his four fields he can apply for now (New Match, not
//     closed, not reserved, not moved: `openInFieldRoles`, the filter the
//     referral list uses). He should apply instead.
//   - a speculative letter went to it in the last 90 days, or he said "Not
//     this one" in that time;
//   - anybody at it, or the address, asked not to be written to;
//   - it is inside the employer cooldown: an application, a pack, or a
//     speculative letter (employer-cooldown.ts, which counts that kind).
//
// ## What is trusted from the file
//
// `speculative-targets.json` is the pipeline's output, and this server only
// reads it. A target is shown only with an address whose domain is the site's
// registered domain or under it, found on a page of that domain, and a letter
// whose paragraphs are the concatenation of their parts; anything else in a
// hand-edited file is left off. Only a missing file is "never run"; one that
// will not read answers 503 and is never read as an empty list.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { employerCooldownOnServer } from "./employer-cooldown.js";
import { heldForPersonOnServer } from "./held.js";
import { ledgerEntriesFor } from "./ledger-routes.js";
import { companyKey } from "./ledger-keys.js";
import { mailtoUrl } from "./outreach.js";
import { readOutreachRecord, recordApproach, recordOptOut, recordSkip, sydneyDay, type OutreachRecord } from "./outreach-record.js";
import type { ProfileDirs } from "./profiles.js";
import { openInFieldRoles, type OpenRoleJob } from "./open-in-field-roles.js";
import { readPolicySettings } from "./settings.js";
import { listDashboardJobs } from "./store.js";

export const TARGETS_FILE = "speculative-targets.json";

/** The most letters a week, sent ones included. J11: five a week. */
export const SPECULATIVE_PER_WEEK = 5;

/** How long after a letter, or a "Not this one", the employer stays off the list. */
export const SPECULATIVE_GAP_DAYS = 90;

const DAY_MS = 86_400_000;
const EMAIL = /^[a-z0-9._%-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** The file exists and will not read. Never read as no targets. */
export class SpeculativeTargetsUnreadable extends Error {}

/** A request this refuses on its merits, as opposed to a file that failed. */
export class SpeculativeRequestError extends Error {}

export interface LetterPart {
  kind: "scaffold" | "record" | "employer";
  text: string;
  from?: string;
}

export interface SpeculativeCard {
  employer_key: string;
  employer: string;
  family: string | null;
  in_field_roles: number;
  to: string;
  /** A hiring mailbox (careers, graduates ...) rather than a general one. */
  hiring: boolean;
  /** The employer's page the address was linked from. */
  address_page: string;
  found_on: string;
  /** The employer's page the quoted sentence is on, or null when the letter quotes none. */
  quote_page: string | null;
  subject: string;
  paragraphs: string[];
  parts: LetterPart[][];
  source_of_truth_blocks: string[];
  mailto: string;
}

export interface SentLetter {
  employer_key: string;
  employer: string;
  to: string;
  sent_on: string;
  opted_out: boolean;
}

export interface SpeculativeView {
  state: "never" | "read";
  generated_at: string | null;
  targets: SpeculativeCard[];
  /** Speculative letters in the last 90 days, newest first, for "They asked me not to write again". */
  sent: SentLetter[];
  week_starts: string;
  /** The most a week, sent ones included. */
  per_week: number;
  sent_this_week: number;
  counts: {
    ready: number;
    advertising: number;
    approached: number;
    skipped: number;
    opted_out: number;
    cooldown: number;
    over_week: number;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The domain an address sits on is the site's registered domain, or under it. */
function onDomain(host: string, registered: string): boolean {
  const h = host.toLowerCase();
  const r = registered.toLowerCase();
  return r !== "" && (h === r || h.endsWith(`.${r}`));
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : null;
  } catch {
    return null;
  }
}

/** One target from the file, checked, as the card it becomes; null when it is not ready or not believable. */
export function cardFrom(raw: unknown): (Omit<SpeculativeCard, "mailto"> & { candidate: boolean }) | null {
  if (!isRecord(raw) || !isRecord(raw.site) || !isRecord(raw.address) || !isRecord(raw.letter)) return null;
  const registered = text(raw.site.registered);
  const email = text(raw.address.email).toLowerCase();
  const page = text(raw.address.page_url);
  if (!EMAIL.test(email)) return null;
  if (!onDomain(email.split("@")[1] ?? "", registered)) return null;
  const pageHost = hostOf(page);
  if (pageHost === null || !onDomain(pageHost, registered)) return null;
  const letter = raw.letter;
  if (!Array.isArray(letter.paragraphs) || !Array.isArray(letter.parts) || letter.parts.length !== letter.paragraphs.length) return null;
  const parts: LetterPart[][] = [];
  for (let i = 0; i < letter.parts.length; i += 1) {
    const paragraph: unknown = letter.parts[i];
    if (!Array.isArray(paragraph)) return null;
    const list: LetterPart[] = [];
    for (const p of paragraph) {
      if (!isRecord(p) || typeof p.text !== "string" || (p.kind !== "scaffold" && p.kind !== "record" && p.kind !== "employer")) return null;
      list.push({ kind: p.kind, text: p.text, ...(typeof p.from === "string" ? { from: p.from } : {}) });
    }
    // The paragraph shown is its parts, so what the page says each piece is cannot drift from what it shows.
    if (list.map((p) => p.text).join("") !== letter.paragraphs[i]) return null;
    parts.push(list);
  }
  const quotePart = parts.flat().find((p) => p.kind === "employer");
  const quotePage = quotePart?.from ?? null;
  if (quotePage !== null) {
    const host = hostOf(quotePage);
    if (host === null || !onDomain(host, registered)) return null;
  }
  const key = text(raw.employer_key);
  const subject = text(letter.subject);
  if (key === "" || subject === "") return null;
  return {
    employer_key: key,
    employer: text(raw.employer),
    family: typeof raw.family === "string" ? raw.family : null,
    in_field_roles: typeof raw.in_field_roles === "number" ? raw.in_field_roles : 0,
    to: email,
    hiring: raw.address.hiring === true,
    address_page: page,
    found_on: text(raw.address.found_on),
    quote_page: quotePage,
    subject,
    paragraphs: parts.map((p) => p.map((x) => x.text).join("")),
    parts,
    source_of_truth_blocks: Array.isArray(letter.source_of_truth_blocks) ? letter.source_of_truth_blocks.filter((b): b is string => typeof b === "string") : [],
    candidate: raw.candidate === true,
  };
}

/** The file, or null when the step has never written it. */
async function readTargets(dirs: ProfileDirs): Promise<{ generated_at: string | null; targets: unknown[] } | null> {
  let source: string;
  try {
    source = await readFile(join(dirs.syncRoot, TARGETS_FILE), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SpeculativeTargetsUnreadable(`${TARGETS_FILE} could not be read: ${String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    throw new SpeculativeTargetsUnreadable(`${TARGETS_FILE} will not parse: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.targets)) throw new SpeculativeTargetsUnreadable(`${TARGETS_FILE} is not a list of targets`);
  return { generated_at: typeof parsed.generated_at === "string" ? parsed.generated_at : null, targets: parsed.targets };
}

/** Monday of the Sydney week a moment falls in, YYYY-MM-DD. */
export function sydneyWeekStart(now: Date): string {
  const day = sydneyDay(now);
  const noon = new Date(`${day}T12:00:00Z`);
  const weekday = (noon.getUTCDay() + 6) % 7; // Monday 0
  return new Date(noon.getTime() - weekday * DAY_MS).toISOString().slice(0, 10);
}

function within(day: string, days: number, now: Date): boolean {
  const t = Date.parse(day.length === 10 ? `${day}T12:00:00Z` : day);
  // A date that does not parse cannot be shown to be old.
  return Number.isNaN(t) || now.getTime() - t < days * DAY_MS;
}

export interface SelectionInputs {
  cards: ReadonlyArray<Omit<SpeculativeCard, "mailto"> & { candidate: boolean }>;
  record: OutreachRecord;
  jobs: readonly OpenRoleJob[];
  ledger: readonly unknown[];
  held: Parameters<typeof employerCooldownOnServer>[4];
  cooldownDays: number;
  now: Date;
}

/** The week's letters and the counts of what was left out. Pure; the route reads the files. */
export function selectTargets(input: SelectionInputs): Pick<SpeculativeView, "targets" | "sent" | "week_starts" | "per_week" | "sent_this_week" | "counts"> {
  const { record, now } = input;
  const weekStart = sydneyWeekStart(now);
  const speculative = record.approaches.filter((a) => a.kind === "speculative");
  const sentThisWeek = speculative.filter((a) => a.sent_on >= weekStart).length;
  const advertising = new Set(openInFieldRoles(input.jobs).map((j) => companyKey(j.company)));
  const approached = new Set(speculative.filter((a) => within(a.sent_on, SPECULATIVE_GAP_DAYS, now)).map((a) => a.employer_key));
  const skipped = new Set(record.skips.filter((s) => within(s.recorded_on, SPECULATIVE_GAP_DAYS, now)).map((s) => s.employer_key));
  const optedOutAddresses = new Set(record.opt_outs.map((o) => o.address.toLowerCase()));
  const optedOutEmployers = new Set(record.opt_outs.map((o) => o.employer_key));
  const counts = { ready: 0, advertising: 0, approached: 0, skipped: 0, opted_out: 0, cooldown: 0, over_week: 0 };
  const eligible: Array<Omit<SpeculativeCard, "mailto">> = [];
  for (const card of input.cards) {
    if (!card.candidate) continue;
    counts.ready += 1;
    if (advertising.has(card.employer_key)) {
      counts.advertising += 1;
      continue;
    }
    if (approached.has(card.employer_key)) {
      counts.approached += 1;
      continue;
    }
    if (skipped.has(card.employer_key)) {
      counts.skipped += 1;
      continue;
    }
    if (optedOutAddresses.has(card.to) || optedOutEmployers.has(card.employer_key)) {
      counts.opted_out += 1;
      continue;
    }
    if (employerCooldownOnServer(input.ledger, card.employer, input.cooldownDays, now, input.held, record.approaches).duplicate) {
      counts.cooldown += 1;
      continue;
    }
    const { candidate: _candidate, ...shown } = card;
    eligible.push(shown);
  }
  eligible.sort((a, b) => Number(b.hiring) - Number(a.hiring) || b.in_field_roles - a.in_field_roles || a.employer.localeCompare(b.employer));
  const room = Math.max(0, SPECULATIVE_PER_WEEK - sentThisWeek);
  counts.over_week = Math.max(0, eligible.length - room);
  const targets = eligible.slice(0, room).map((c) => ({ ...c, mailto: mailtoUrl(c.to, c.subject, c.paragraphs) }));
  const names = new Map(input.cards.map((c) => [c.employer_key, c.employer]));
  const sent = speculative
    .filter((a) => within(a.sent_on, SPECULATIVE_GAP_DAYS, now) && a.to !== null)
    .sort((a, b) => b.sent_on.localeCompare(a.sent_on))
    .map((a) => ({
      employer_key: a.employer_key,
      employer: names.get(a.employer_key) ?? a.employer_key,
      to: a.to ?? "",
      sent_on: a.sent_on,
      opted_out: optedOutAddresses.has((a.to ?? "").toLowerCase()),
    }));
  return { targets, sent, week_starts: weekStart, per_week: SPECULATIVE_PER_WEEK, sent_this_week: sentThisWeek, counts };
}

/** Everything the To do section shows. A record or a file that will not read throws. */
export async function buildSpeculativeView(dirs: ProfileDirs, now: Date = new Date()): Promise<SpeculativeView> {
  const file = await readTargets(dirs);
  const record = await readOutreachRecord(dirs);
  if (file === null) {
    const empty = selectTargets({ cards: [], record, jobs: [], ledger: [], held: [], cooldownDays: 0, now });
    return { state: "never", generated_at: null, ...empty };
  }
  const cards = file.targets.map(cardFrom).filter((c): c is NonNullable<ReturnType<typeof cardFrom>> => c !== null);
  const [jobs, ledger, held, policy] = await Promise.all([listDashboardJobs(dirs), ledgerEntriesFor(dirs), heldForPersonOnServer(dirs.syncRoot), readPolicySettings(dirs.slug)]);
  return {
    state: "read",
    generated_at: file.generated_at,
    ...selectTargets({ cards, record, jobs, ledger, held, cooldownDays: policy.employerCooldownDays, now }),
  };
}

function employerKeyOf(body: unknown): string {
  if (!isRecord(body)) throw new SpeculativeRequestError("Say which employer.");
  const key = text(body.employer_key);
  if (key === "") throw new SpeculativeRequestError("Name the employer.");
  return key;
}

/**
 * "I sent it" on a speculative letter. Refuses one the page is not offering,
 * so a hand-rolled request cannot write arbitrary rows into his record. The
 * address recorded is the one on the page, never one the request names.
 */
export async function markSpeculativeSent(dirs: ProfileDirs, body: unknown, now: Date = new Date()): Promise<SpeculativeView> {
  const key = employerKeyOf(body);
  const view = await buildSpeculativeView(dirs, now);
  const card = view.targets.find((t) => t.employer_key === key);
  if (card === undefined) throw new SpeculativeRequestError("There is no speculative letter to that employer on the page.");
  await recordApproach(
    dirs,
    { kind: "speculative", job_id: null, employer_key: key, to: card.to, person: null, address_source: "employer-site", sent_on: sydneyDay(now) },
    now,
  );
  return buildSpeculativeView(dirs, now);
}

/** "Not this one": the employer leaves the list for 90 days, and nothing was sent. */
export async function markSpeculativeSkipped(dirs: ProfileDirs, body: unknown, now: Date = new Date()): Promise<SpeculativeView> {
  const key = employerKeyOf(body);
  const view = await buildSpeculativeView(dirs, now);
  if (!view.targets.some((t) => t.employer_key === key)) throw new SpeculativeRequestError("There is no speculative letter to that employer on the page.");
  await recordSkip(dirs, key, now);
  return buildSpeculativeView(dirs, now);
}

/**
 * "They asked me not to write again", after a speculative letter. Only for an
 * address a speculative letter on record went to: the reply asking him to
 * stop arrives after the letter has left the list.
 */
export async function markSpeculativeOptOut(dirs: ProfileDirs, body: unknown, now: Date = new Date()): Promise<SpeculativeView> {
  const key = employerKeyOf(body);
  const record = await readOutreachRecord(dirs);
  const sent = record.approaches.find((a) => a.kind === "speculative" && a.employer_key === key && a.to !== null);
  if (sent === undefined || sent.to === null) throw new SpeculativeRequestError("No speculative letter to that employer is on record.");
  await recordOptOut(dirs, { address: sent.to, job_id: null, employer_key: key }, now);
  return buildSpeculativeView(dirs, now);
}
