// Pipeline step 9 — read the mailbox and record what it says about applications.
//
//   npm run email-scan -- --profile danny
//   npm run email-scan -- --profile danny --since 2026-07-01
//   npm run email-scan -- --profile danny --dry-run      # classify, write nothing
//   npm run email-scan -- --profile danny --no-model     # pre-filter only
//
// Writes `sync/<slug>/email-signals.json`. Nothing here writes a status: see the
// header of email-signals.ts for why that separation is the whole design.
//
// ## The pre-filter is the point, not the model
//
// This mailbox receives job-alert digests from Indeed, Jora, SEEK and LinkedIn
// every day, several of them 80 KiB of HTML. Classifying all of it would be both
// expensive and pointless. So a deterministic pass runs first and the model only
// ever sees what survives it:
//
//   1. drop senders that are known to be automated job alerts;
//   2. keep only messages inside the window applications were actually sent in;
//   3. keep a message only if something ties it to a real application — a SEEK
//      confirmation link, a sender domain matching an employer in the submission
//      ledger, or an employer's name in the subject.
//
// Everything else is dropped without a token being spent.
//
// ## Why there is a model call at all
//
// Because keyword matching demonstrably does not work here, and that is recorded
// rather than assumed. The note kept on this mailbox says: *most hits on
// "unsuccessful" / "other candidates" are newsletter and acknowledgement
// boilerplate, not rejections.* "We received your application and will be in
// touch if you are unsuccessful" is an acknowledgement containing the word a
// rejection filter looks for.
//
// The live mailbox has a cleaner example still. A real assessment invitation
// arrived as *"Your Event ID for Grad 2027 Cog3+Emotify+Etiquette at Westpac
// Banking Corporation"*, from `DO-NOT-REPLY@criteriacorp.com`. No word in that
// subject means "assessment", the sender is a testing vendor rather than the
// employer, and no rule anybody would write catches it.
//
// So the model is asked to read a short, already-filtered message and pick one of
// six labels plus the sentence it picked on. It is given no ability to write
// anything else, which is the same structural argument `score.ts` makes: the
// output is a label and a quotation, so it cannot compose a claim.
//
// ## Cost
//
// About 700 tokens in and 60 out per surviving message, on a small model, only
// for messages the deterministic pass could already tie to an application. A
// day's mail typically clears the filter with a handful of messages. This is the
// only thing in the repository that calls OpenAI.

import { setUsageContext } from "./ai/usage.js";
import { classify, CLASSIFIER_MODEL } from "./mail-classify.js";
import { isNoise, isSeekConfirmation, type Envelope } from "./mail-rules.js";
import { modelRoute, NO_ROUTE_DETAIL } from "./model-route.js";
import { mailAccountFor } from "./mail-account.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import { acquireLock, LockHeldError } from "./apply/file-lock.js";
import { evidenceText, readLabelRecord, reusableFor, type MailLabelsFile } from "./mail-labels.js";
import { loadEnv, requireEnv } from "./env.js";
import {
  proposedStatus,
  type EmailSignal,
  type EmailSignalsFile,
  type MailboxApplication,
  type SignalMatch,
} from "./email-signals.js";
import {
  appliedSeekId,
  containsWord,
  linkedInApplicationTo,
  linkedInNotice,
  linkedInRejection,
  linkedInSentTo,
  messageText,
  quoteIsVerbatim,
  seekRelay,
  seekTemplate,
  withoutLinkedInFooter,
} from "./mail-text.js";
import { companyKey, titleKey } from "./apply/ledger.js";
import { handSentEntries, sentStatusIds, type RoleFacts, type StatusOverrideRecord } from "./hand-sent.js";
import { describeExecError, withRetries } from "./retry.js";
import { CONFIG } from "./config.js";
import { writeFileAtomic } from "./atomic-write.js";

const execFileAsync = promisify(execFile);

const HIMALAYA = process.env.HIMALAYA_BIN ?? join(homedir(), ".local", "bin", "himalaya.exe");
const HIMALAYA_CONFIG = (process.env.HIMALAYA_CONFIG ?? "").trim();
const MAX_MESSAGE_BYTES = 4_000_000;

/** The most envelopes one scan lists. See the comment where it is used. */
const ENVELOPE_LIMIT = 6000;

// The SEEK application link, and why only the `-jobapplied` one counts, is
// `appliedSeekId` in mail-text.ts.

export interface LedgerEntry {
  company: string;
  company_key: string;
  title: string;
  job_id: string;
  board_job_id?: string;
  submitted_at: string;
}

export type { Envelope } from "./mail-rules.js";

/** The part of Himalaya's `--json envelope search` output read here. */
interface JsonEnvelopeList {
  envelopes?: {
    id?: string | number;
    "message-id"?: string | null;
    from?: { name?: string | null; email?: string | null }[];
  }[];
}

/**
 * The account in force for this run, set once from the profile before anything
 * reads mail.
 *
 * A module-level value rather than a parameter threaded through nine call sites,
 * and that is honest here rather than lazy: this script runs one profile per
 * invocation. `pi-nightly-all.sh` spawns it once per person, so there is exactly
 * one answer for the life of the process. It is set in `main` before the first
 * read, and a run that somehow reached a mailbox before that would be reading
 * the wrong person's -- so it starts as the empty string and `himalaya` refuses.
 */
let mailAccount = "";

/**
 * How long one Himalaya call may take. Without a limit a hung IMAP connection
 * hung the scan, and since 17 October 2026 a hung scan holds .email-scan.lock
 * -- kept fresh by its own heartbeat -- so every later scan, from all three
 * timers and the mail labeller, would stop at the lock. A listing of a
 * 120-day window is the slow call; a read is one message.
 */
const LIST_TIMEOUT_MS = 300_000;
const READ_TIMEOUT_MS = 90_000;

async function himalaya(args: string[], timeout = READ_TIMEOUT_MS): Promise<string> {
  if (mailAccount === "") {
    throw new Error("the mailbox account was not resolved before reading mail");
  }
  // A config this process was pointed at, when it was.
  //
  // Two hosts read mail now. The operator's has one config in the usual place
  // holding several accounts; the desktop app keeps its own inside its data
  // directory, so uninstalling it takes the mailbox password with it and it can
  // never disturb a Himalaya somebody already had. Absent means the usual
  // place, which is what the operator's hosts do and did before this existed.
  const configArgs = HIMALAYA_CONFIG === "" ? [] : ["-c", HIMALAYA_CONFIG];
  const { stdout } = await execFileAsync(HIMALAYA, [...configArgs, "-a", mailAccount, ...args], {
    maxBuffer: MAX_MESSAGE_BYTES,
    windowsHide: true,
    timeout,
  });
  return stdout;
}

/**
 * Envelopes since a date.
 *
 * Himalaya renders a box-drawn table and `ingest-email.ts` already parses the id
 * out of it the same way. Columns are separated by `┆`, so the row splits
 * cleanly without needing to know the widths, which change with the terminal.
 */
async function listEnvelopes(since: string, limit: number): Promise<Envelope[]> {
  const stdout = await himalaya(
    ["envelope", "search", "-s", String(limit), `after ${since}`],
    LIST_TIMEOUT_MS,
  );

  const out: Envelope[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("│")) continue;
    const cells = line.split("┆").map((c) => c.replace(/^[│\s]+|[│\s]+$/g, ""));
    // id, flags, subject, from, date, size
    if (cells.length < 6) continue;
    const id = cells[0];
    if (!/^\d+$/.test(id)) continue;
    out.push({ id, subject: cells[2], from: cells[3], date: cells[4] });
  }

  // The table gives only the display name, and for a person writing directly
  // that is their own name: the employer is in the address. A second listing,
  // as JSON, carries it. Kept beside the table rather than replacing it,
  // because the table's dates are what every stored signal already holds. A
  // failure here loses only the domain tier, and says so.
  try {
    const json = await himalaya(["--json", "envelope", "search", "-s", String(limit), `after ${since}`], LIST_TIMEOUT_MS);
    const parsed = JSON.parse(json) as JsonEnvelopeList;
    const addresses = new Map<string, string>();
    // The RFC Message-ID too: it is how a message is found in the mail
    // labeller's record (mail-labels.ts), whose answer this scan reuses.
    const messageIds = new Map<string, string>();
    for (const e of parsed.envelopes ?? []) {
      const email = e.from?.[0]?.email;
      if (e.id !== undefined && typeof email === "string" && email !== "") addresses.set(String(e.id), email);
      const mid = e["message-id"];
      if (e.id !== undefined && typeof mid === "string" && mid !== "") messageIds.set(String(e.id), mid);
    }
    for (const envelope of out) {
      envelope.address = addresses.get(envelope.id);
      envelope.messageId = messageIds.get(envelope.id) ?? null;
    }
  } catch (err: unknown) {
    console.warn(`email-scan: sender addresses could not be listed, so mail is matched without them: ${String(err).slice(0, 160)}`);
  }
  return out;
}

/** How many messages are read at once. */
const READ_CONCURRENCY = 6;

/** Read several messages with a fixed number in flight. A failed read is absent. */
async function readMessages(ids: string[], concurrency: number): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const queue = [...ids];
  async function worker(): Promise<void> {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      // Once more on failure: Himalaya returns a short error object instead of
      // the message often enough to matter, and a second attempt usually works.
      const raw = (await readMessage(id)) || (await readMessage(id));
      if (raw !== "") out.set(id, raw);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
  return out;
}

async function readMessage(id: string): Promise<string> {
  try {
    const raw = await himalaya(["message", "read", id, "--raw"]);
    // Himalaya returns a short JSON error object often enough to matter, and
    // parsing whatever came back as a message is how a scan reports nonsense.
    if (raw.length < 400 && raw.trimStart().startsWith("{")) return "";
    return raw;
  } catch {
    return "";
  }
}

/**
 * Words that name an industry rather than an employer.
 *
 * Every entry here was put in by a wrong match on real mail, and the four that
 * built the list are worth keeping as the argument for it:
 *
 *   "Westpac Banking Corporation"     matched  "BNK Banking Corporation Limited"
 *   "GBCA Recruitment"                matched  "Genesis IT Recruitment"
 *   "Westpac Talent Acquisition Team" matched  "Map Talent Group"
 *
 * Each of those would have filed a real assessment invitation or rejection
 * against a different employer's application. The note kept on this mailbox
 * already said so — *match on the numeric SEEK id, never on company and title* —
 * and this is the same finding arrived at from the other direction.
 */
const GENERIC_TOKENS = new Set([
  "recruitment", "recruiting", "recruiters", "talent", "acquisition", "careers", "career",
  "jobs", "staffing", "staff", "people", "workforce", "employment", "hiring",
  "banking", "bank", "corporation", "corporate", "company", "consulting", "consultancy",
  "consultants", "solutions", "services", "service", "systems", "technology", "technologies",
  "software", "digital", "media", "group", "holdings", "partners", "associates", "agency",
  "resources", "resourcing", "search", "capital", "ventures", "labs", "studio",
  "global", "national", "international", "pacific", "asia", "australia", "australian",
  "sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra",
  "health", "energy", "finance", "financial", "insurance", "property", "retail",
  "engineering", "management", "industries", "enterprises", "limited", "group's",
  // 2 October 2026: "Recruitment Studio - SEEK Winner Outstanding Progress
  // Diversity Inclusion and Equity 2023 and SEEK Winner Small Agency of the
  // Year 2025" is one employer's name in the ledger, and "seek" in it matched
  // fifty SEEK sign-in codes as Assessment invitations from them. The board's
  // own name, and the words of an award, identify nobody. "data" matched
  // Google's "You shared some Google Account data" to Tech & Data People.
  "seek", "linkedin", "indeed", "data", "tech", "winner", "outstanding", "progress",
  "diversity", "inclusion", "equity", "year", "small",
  // 4 October 2026: Hays is in the ledger as "Hays | Office Support" and
  // "Hays | Contact Centres", and "China Unicom (Australia) Operations" is an
  // employer. Google's "You shared some Google Account data" matched the
  // first on "support", and a Hays acknowledgement for a Financial Services
  // Operations Administrator matched China Unicom on "operations". A Google
  // Cloud "Gen AI Academy" newsletter matched Sydney Academy of Chess.
  "office", "support", "operations", "contact", "centre", "centres", "center", "academy",
  "computer", "computers",
]);

/**
 * Systems that send mail on behalf of many employers.
 *
 * An applicant tracking system or an assessment vendor is a postman, not a
 * correspondent, and its name says nothing about which employer a message is
 * about. This matters because a vendor's name can also be an employer's:
 * `JobAdder Pty Ltd` is in the submission ledger as an employer — it posted a
 * role of its own — and mail relayed by JobAdder for three other companies
 * matched that entry, one of which proposed an Assessment.
 *
 * Used twice, and it has to be both: barred as a sender, and barred as a company
 * token. Barring only the sender moved the match one tier down, where "jobadder"
 * in an ATS footer in the body matched just as wrongly.
 */
const RELAY_SENDERS = [
  "jobadder",
  "criteriacorp",
  "workable",
  "greenhouse",
  "lever.co",
  "smartrecruiters",
  "hirevue",
  "myinterview",
  "vervoe",
  "sonru",
  "livehire",
  "pageuppeople",
  "elmotalent",
  "recruitwizard",
  "expr3ss",
];

function normaliseCompany(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(pty|ltd|inc|llc|p\/l|the|and|of)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Tokens long enough and specific enough to be worth matching a company on.
 *
 * Relay names are excluded here as well as in the sender check, because barring
 * them from one tier only moves the problem down a tier. `JobAdder Pty Ltd` is
 * in the ledger as an employer, and mail from Decipher Bureau and Galileo Search
 * matched it on the word "jobadder" appearing in an ATS footer in the body —
 * having already been barred from matching it on the sender. One of the three
 * proposed an Assessment.
 *
 * The cost is that a genuine application to JobAdder-the-company is reachable
 * only through a SEEK link, since that is now its whole token set. That is the
 * right trade: an unmatched signal is reported and ignored, a wrongly matched
 * one changes the status of an application that is still live.
 */
function companyTokens(name: string): string[] {
  return normaliseCompany(name)
    .split(" ")
    .filter(
      (t) =>
        t.length >= 4 &&
        !GENERIC_TOKENS.has(t) &&
        !RELAY_SENDERS.some((relay) => relay.includes(t) || t.includes(relay)),
    );
}

export interface EntryTokens {
  entry: LedgerEntry;
  /** Tokens unique to this employer across the whole ledger. */
  distinctive: string[];
  /**
   * How a message must name this employer to be filed against it: its whole
   * name, or its non-generic words in order when those run to seven
   * characters or more, and either way holding a distinctive token.
   */
  phrases: string[];
}

/**
 * The phrases a message must contain to name an employer.
 *
 * One common word was enough until 4 October 2026, and every wrong match in
 * that day's calibration was one: "building" filed Alpaca and SEEK Grad
 * newsletters against the Green Building Council of Australia, "change" an
 * AustralianSuper notice against Change Recruitment, "medical" a Westpac
 * rejection against BluePrint Medical, and "action" an Employment Hero
 * reminder for another employer against Action Workforce. Each employer's own
 * mail names it in full.
 */
export function namePhrases(company: string, distinctive: string[]): string[] {
  const holdsDistinctive = (phrase: string): boolean => distinctive.some((d) => containsWord(phrase, d));
  const phrases: string[] = [];
  const full = normaliseCompany(company);
  if (full !== "" && holdsDistinctive(full)) phrases.push(full);
  const stripped = companyTokens(company).join(" ");
  if (stripped.length >= 7 && stripped !== full && holdsDistinctive(stripped)) phrases.push(stripped);
  return phrases;
}

/**
 * Tokens that identify exactly one employer in the ledger.
 *
 * The stoplist above catches industry words; this catches the rest. A token
 * shared by two employers on file cannot identify either of them, whatever it
 * means in English, and dropping it is cheaper than deciding which one wins.
 *
 * An employer left with no distinctive token is reachable only through a SEEK
 * tracking link. That is the right outcome rather than a shortfall: an employer
 * whose name is entirely generic words is one this cannot tell apart from its
 * neighbours, and saying so beats a coin toss.
 */
function distinctiveTokens(ledger: LedgerEntry[]): EntryTokens[] {
  const seen = new Map<string, number>();
  const perEntry = ledger.map((entry) => ({ entry, tokens: companyTokens(entry.company) }));
  for (const { entry, tokens } of perEntry) {
    // Counted once per employer, not once per application: the same company
    // applied to twice must not make its own name ambiguous.
    void entry;
    for (const token of new Set(tokens)) seen.set(token, (seen.get(token) ?? 0) + 1);
  }
  const byCompany = new Map<string, Set<string>>();
  for (const { entry, tokens } of perEntry) {
    const key = entry.company_key;
    if (!byCompany.has(key)) byCompany.set(key, new Set());
    for (const token of tokens) byCompany.get(key)?.add(token);
  }
  const companyCount = new Map<string, number>();
  for (const tokens of byCompany.values()) {
    for (const token of tokens) companyCount.set(token, (companyCount.get(token) ?? 0) + 1);
  }
  return perEntry.map(({ entry, tokens }) => {
    const distinctive = [...new Set(tokens)].filter((t) => companyCount.get(t) === 1);
    return { entry, distinctive, phrases: namePhrases(entry.company, distinctive) };
  });
}

/**
 * The one employer a piece of text names, or null.
 *
 * Null covers two different situations and deliberately does not distinguish
 * them to the caller, because the action is the same: nothing matched, or more
 * than one thing did. An ambiguous match resolved by taking the first entry in
 * the ledger is a guess wearing the clothes of a finding, and this is the field
 * a rejection gets filed against.
 */
function soleMatch(text: string, tokens: EntryTokens[]): LedgerEntry | null {
  const hits = new Map<string, LedgerEntry>();
  // Normalised as the names are, so "Green Building Council of Australia" in a
  // message reads as the phrase "green building council australia".
  const flat = normaliseCompany(text);
  for (const { entry, phrases } of tokens) {
    // Whole words: "link" (TP-Link) was found inside "LinkedIn" and "west"
    // (West Recruitment) inside "Westpac", filing LinkedIn notifications and a
    // Westpac graduate-programme rejection against the wrong applications.
    // And whole names: see namePhrases.
    if (phrases.some((phrase) => containsWord(flat, phrase))) hits.set(entry.company_key, entry);
  }
  return hits.size === 1 ? [...hits.values()][0] : null;
}

/** The real From address, which the envelope table does not carry. */
function fromHeader(raw: string): string {
  const match = raw.match(/^From:\s*(.+)$/im);
  return (match?.[1] ?? "").toLowerCase();
}

function isRelaySender(from: string): boolean {
  return RELAY_SENDERS.some((v) => from.includes(v));
}

/**
 * Mailbox providers, whose domain says nothing about who is writing.
 */
const FREE_MAIL_LABELS = new Set([
  "gmail", "googlemail", "outlook", "hotmail", "live", "msn", "yahoo", "icloud", "me",
  "bigpond", "optusnet", "tpg", "iinet", "protonmail", "proton", "aol", "zoho", "gmx",
]);

/** Suffixes under which the label before them is the organisation's own. */
const PUBLIC_SUFFIXES = [
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
  "co.nz", "org.nz", "co.uk", "org.uk", "com.sg", "com.hk", "co.jp",
  "com", "net", "org", "io", "co", "ai", "au", "nz", "uk", "app", "dev", "jobs",
];

/**
 * The organisation's own label in a sender's address, or null.
 *
 * `chris@tafs.com.au` is "tafs", `pat.example@robertwalters.com.au` is
 * "robertwalters", `recruitment@jobs.auspost.com.au` is "auspost". Read from
 * the address, never the display name, which for a person writing directly is
 * their own name and says nothing about the employer.
 */
export function senderDomainLabel(from: string): string | null {
  const address = (/<([^<>\s]+@[^<>\s]+)>/.exec(from)?.[1] ?? /([^\s<>"]+@[^\s<>"]+)/.exec(from)?.[1] ?? "").toLowerCase();
  const host = address.split("@")[1]?.replace(/[>.]+$/, "") ?? "";
  if (host === "") return null;
  const suffix = PUBLIC_SUFFIXES.find((s) => host === s || host.endsWith(`.${s}`));
  if (suffix === undefined || host === suffix) return null;
  const labels = host.slice(0, -(suffix.length + 1)).split(".");
  const label = labels[labels.length - 1] ?? "";
  if (label.length < 3 || FREE_MAIL_LABELS.has(label)) return null;
  return label;
}

/**
 * The forms an employer's own mail domain takes: the whole name run together
 * ("evolvescientific", "robertwalters", "pra"), one of its name tokens
 * ("rugby" for Rugby Australia, "labourpower"), or its initials ("tafs" for
 * Tasman Asset Finance Studio).
 *
 * Compared to a domain label for equality only. A substring test is what filed
 * a Westpac rejection against West Recruitment on 2 October 2026; equality
 * cannot do that.
 */
export function domainForms(company: string): string[] {
  const forms = new Set<string>();
  const normalised = normaliseCompany(company);
  const joined = normalised.replace(/ /g, "");
  if (joined.length >= 3) forms.add(joined);
  // The leading words run together too: the ledger holds "Recruitment Studio -
  // SEEK Winner Outstanding Progress ... Small Agency of the Year 2025" as one
  // employer's name, and its rejection of 5 October 2026 came from
  // recruitmentstudio.co.nz.
  const leading = normalised.split(" ");
  for (const n of [2, 3]) if (leading.length > n) forms.add(leading.slice(0, n).join(""));
  for (const token of companyTokens(company)) forms.add(token);
  const words = company
    .toLowerCase()
    .replace(/\b(pty|ltd|limited|inc|llc|p\/l)\b/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");
  if (words.length >= 3) forms.add(words.map((w) => w[0]).join(""));
  return [...forms];
}

/** Each domain form, and the employers on file that take it. */
export function domainIndex(ledger: LedgerEntry[]): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const entry of ledger) {
    if (isRelaySender(entry.company.toLowerCase().replace(/\s+/g, ""))) continue;
    for (const form of domainForms(entry.company)) {
      if (!index.has(form)) index.set(form, new Set());
      index.get(form)?.add(entry.company_key);
    }
  }
  return index;
}

/**
 * The application a message from an employer's own domain is about.
 *
 * One employer must own the label. Where that employer was applied to for one
 * role, it is that role; where for several, the role the message names, and
 * nothing when it names none or more than one. "Application Unsuccessful" from
 * pra.com.au, where two PRA roles are on file, says "the Frontend Developer
 * position" in its body, and that is what picks between them.
 */
export function attributeByDomain(
  label: string,
  text: string,
  ledger: LedgerEntry[],
  index: Map<string, Set<string>> = domainIndex(ledger),
): { entry: LedgerEntry | null; ambiguous: boolean } {
  const owners = index.get(label);
  if (owners === undefined) return { entry: null, ambiguous: false };
  // Every application to the employers that own this domain. Hays is three
  // employers in the ledger ("Hays | Banking", "Hays | Contact Centres",
  // "Hays | Office Support") behind one hays.com.au, and its acknowledgements
  // name the role, which is what tells them apart.
  const roles = new Map<string, LedgerEntry>();
  for (const e of ledger) if (owners.has(e.company_key)) roles.set(`${e.company_key}|${titleKey(e.title)}`, e);
  if (roles.size === 1) return { entry: [...roles.values()][0] ?? null, ambiguous: false };
  const flat = ` ${text.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ")} `;
  const named = [...roles.values()].filter((e) => {
    const role = titleKey(e.title);
    return role !== "" && flat.includes(` ${role} `);
  });
  if (named.length === 1) return { entry: named[0] ?? null, ambiguous: false };
  return { entry: null, ambiguous: roles.size > 1 };
}

/** How long before a recorded send a reply may still be about it. */
const SEND_RECORD_SLACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The applications a message received at `date` can be about: those sent
 * before it, with a week's slack for a send recorded late by "I sent it".
 *
 * On the 4 October 2026 scan every wrong match from an employer's own domain
 * was mail weeks older than the application it was filed against: Harbourline Group's
 * August offboarding notes against a 2 October application to Harbourline Group,
 * SustainRecruit's August reference request, Hays's August acknowledgements of
 * other roles. An unreadable date filters nothing.
 */
export function sentBefore(ledger: LedgerEntry[], date: string): LedgerEntry[] {
  const received = Date.parse(date.trim().replace(" ", "T"));
  if (Number.isNaN(received)) return ledger;
  return ledger.filter((e) => {
    const sent = Date.parse(e.submitted_at);
    return Number.isNaN(sent) || sent <= received + SEND_RECORD_SLACK_MS;
  });
}

/** SEEK's "your application was successfully submitted" notice, from the envelope alone. */
/**
 * The ledger entry for one employer and role, by the ledger's own keys.
 *
 * Used for SEEK's rejection notice, which names both exactly as the ad did.
 * Null unless exactly one employer answers, for the reason `soleMatch` gives.
 */
function ledgerByRole(ledger: LedgerEntry[], company: string, role: string): LedgerEntry | null {
  const c = companyKey(company);
  const t = titleKey(role);
  if (c === "" || t === "") return null;
  const hits = ledger.filter((e) => e.company_key === c && titleKey(e.title) === t);
  const employers = new Set(hits.map((e) => e.company_key));
  return employers.size === 1 ? (hits[hits.length - 1] ?? null) : null;
}

/**
 * The last scan's file, for the confirmations it already read.
 *
 * Absent is ordinary (a first scan). Unreadable is treated the same way here,
 * and that is safe for this one use: the cost is re-reading confirmations, never
 * a wrong answer, because every one is read from the mailbox again.
 */
async function readPreviousSignals(syncRoot: string): Promise<EmailSignalsFile | null> {
  try {
    return JSON.parse(await readFile(join(syncRoot, "email-signals.json"), "utf8")) as EmailSignalsFile;
  } catch {
    return null;
  }
}

/**
 * A SEEK numeric ad id resolved to the Seeker id the dashboard renders.
 *
 * Two hops, and the second is the one that is easy to miss. A re-scrape whose
 * body changed mints a new Seeker id for the same ad, so one SEEK id can map to
 * several raw files — six copies of one ad have been seen. Picking an arbitrary
 * one files the mail against a twin the dashboard never shows. The submission
 * ledger records `board_job_id` for everything actually applied to, so it
 * answers this directly and is checked first.
 */
function resolveSeekId(seekId: string, ledger: LedgerEntry[]): LedgerEntry | null {
  // Entries imported from SEEK's applied-jobs page carry the id in their job_id
  // as well, and some carry it nowhere else.
  return ledger.find((e) => e.board_job_id === seekId || e.job_id === `imported:seek:${seekId}`) ?? null;
}

/** The SEEK confirmation for an employer, and the role when one is named, when exactly one answers. */
function seenByRole(seen: MailboxApplication[], company: string, role: string | null): MailboxApplication | null {
  const c = companyKey(company);
  if (c === "") return null;
  const hits = seen.filter((a) => companyKey(a.company) === c && (role === null || titleKey(a.role) === titleKey(role)));
  const roles = new Set(hits.map((a) => titleKey(a.role)));
  return roles.size === 1 ? (hits[0] ?? null) : null;
}

/** The ledger entry for an employer alone, when exactly one role there was applied to. */
function ledgerByCompany(ledger: LedgerEntry[], company: string): LedgerEntry | null {
  const key = companyKey(company);
  if (key === "") return null;
  const hits = ledger.filter((e) => e.company_key === key);
  const roles = new Set(hits.map((e) => titleKey(e.title)));
  return roles.size === 1 ? (hits[hits.length - 1] ?? null) : null;
}

/** What the name tiers found for one message. */
export interface NameMatch {
  entry: LedgerEntry | null;
  how: SignalMatch | null;
  /** More than one employer's name was in it; counted, never resolved. */
  ambiguous: boolean;
}

/**
 * The employer a message names, by the sender and then by the words in it --
 * the two weakest tiers, run when no SEEK id, template or relay matched.
 */
export function attributeByName(
  envelope: Envelope,
  raw: string,
  body: string,
  ledger: LedgerEntry[],
  tokens: EntryTokens[] = distinctiveTokens(ledger),
): NameMatch {
  // LinkedIn's own notifications are not read for names at all. On 3 October
  // 2026 the Pi had 65 of them -- "your application was sent to Fastlane",
  // "24 people viewed your profile", "is popular in your network" -- filed
  // against West Recruitment, whose one distinctive token is "west": every
  // kind matched the same employer, so the match was on text LinkedIn puts in
  // all of them (its footer gives an address on West Maude Avenue). Its Easy
  // Apply confirmation names the employer in the subject, and that name is
  // matched by the ledger's own keys or not at all.
  if (linkedInNotice(envelope.from)) {
    const sentTo = linkedInSentTo(envelope.subject);
    const entry = sentTo === null ? null : ledgerByCompany(ledger, sentTo);
    return { entry, how: entry === null ? null : "employer-name", ambiguous: false };
  }

  // Then the real From header. Not the envelope's `from` column, which
  // Himalaya renders as the display name -- "GBCA Recruitment", "Criteria",
  // "Westpac Talent Acquisition Team" -- with no address in it at all.
  const sender = fromHeader(raw);
  // Only applications already sent when the message arrived; see sentBefore.
  // Distinctiveness is still judged against the whole ledger.
  const sent = sentBefore(ledger, envelope.date);
  const sentIds = new Set(sent.map((e) => e.job_id));
  const sentTokens = tokens.filter((t) => sentIds.has(t.entry.job_id));
  if (!isRelaySender(sender)) {
    // The employer's own domain, by equality, and first: it is the strongest
    // evidence short of a SEEK link. A person writing directly signs with
    // their own name, so on 2 October 2026 "Chris Recruiter" inviting a Loom video
    // for the Junior Asset Finance Broker role, from chris@tafs.com.au, matched
    // nothing: "tafs" is no word in "Tasman Asset Finance Studio", only its
    // initials. Evolve Scientific, Robert Walters, Rugby Australia and PRA were
    // missed the same way.
    //
    // Mail from an employer on file is about that employer or about nobody.
    // Letting it fall through to the name tiers filed a Hays acknowledgement
    // against China Unicom on the word "operations".
    const label = senderDomainLabel(sender);
    if (label !== null && domainIndex(ledger).has(label)) {
      const byDomain = attributeByDomain(label, `${envelope.subject} ${body.slice(0, 4000)}`, sent);
      return byDomain.entry !== null
        ? { entry: byDomain.entry, how: "sender-domain", ambiguous: false }
        : { entry: null, how: null, ambiguous: byDomain.ambiguous };
    }
    const hit = soleMatch(sender, sentTokens);
    if (hit !== null) return { entry: hit, how: "sender-domain", ambiguous: false };
  }

  // Weakest, and labelled as such on the signal so nobody reads it as a fact.
  // A person writing via LinkedIn is read on their own words, without the
  // footer LinkedIn appends.
  const haystack = `${envelope.subject} ${withoutLinkedInFooter(body).slice(0, 2000)}`.toLowerCase();
  const hit = soleMatch(haystack, sentTokens);
  if (hit !== null) return { entry: hit, how: "employer-name", ambiguous: false };
  return { entry: null, how: null, ambiguous: sentTokens.some((t) => t.distinctive.some((tok) => haystack.includes(tok))) };
}

/** Whether an envelope looks like LinkedIn's application notice, before its body is read. */
export function isLinkedInApplicationNotice(envelope: Envelope): boolean {
  return linkedInNotice(envelope.from) && linkedInApplicationTo(envelope.subject) !== null;
}

/**
 * LinkedIn's notice that an employer declined an application, as a signal read
 * without a model, or null for any other message.
 *
 * "Your application to Full Stack Engineer at Ridgeway Talent" has a plain part
 * reading only "Your update from Ridgeway Talent"; the sentence is in the HTML
 * part, and LinkedIn's template name is in every link of both. Step 9 read the
 * plain part, so it never recorded one: eight arrived between 7 and 17 October
 * 2026. Read the way SEEK's rejection notice is read (`seekTemplate`): the
 * template decides, the quote is LinkedIn's own sentence, and the role and
 * employer come from the subject and are matched by the ledger's own keys or
 * not at all -- never by a word in LinkedIn's boilerplate (see attributeByName).
 * A rejection nothing on file matches is kept with no job id and no proposed
 * status, as SEEK's is: a rejection nobody can file is still news.
 */
export function linkedInRejectionSignal(
  envelope: Envelope,
  raw: string,
  ledger: LedgerEntry[],
  scannedAt: string,
): EmailSignal | null {
  if (!linkedInNotice(envelope.from)) return null;
  const named = linkedInApplicationTo(envelope.subject);
  if (named === null) return null;
  const header = fromHeader(raw);
  const address = envelope.address ?? header.match(/<([^>]+)>/)?.[1] ?? header;
  const template = linkedInRejection(address, raw);
  if (template === null) return null;
  const entry = ledgerByRole(ledger, named.company, named.role);
  return {
    id: signalId(envelope.id, envelope.subject),
    message_id: envelope.id,
    received_at: envelope.date,
    from: envelope.from,
    subject: envelope.subject,
    kind: "rejection",
    quote: template.quote,
    job_id: entry?.job_id ?? null,
    match: entry === null ? "unmatched" : "employer-name",
    company: entry?.company ?? named.company,
    proposed_status: entry === null ? null : proposedStatus("rejection"),
    classified_by: "linkedin-template",
    scanned_at: scannedAt,
    role: entry?.title ?? named.role,
  };
}

interface Candidate {
  envelope: Envelope;
  body: string;
  jobId: string | null;
  company: string | null;
  match: SignalMatch;
  /** The matched ledger entry's title, so outcome-lessons can join on the role. */
  role: string | null;
}

function signalId(messageId: string, subject: string): string {
  return createHash("sha1").update(`${messageId}|${subject}`).digest("hex").slice(0, 12);
}

async function readLedger(syncRoot: string): Promise<LedgerEntry[]> {
  try {
    const parsed = JSON.parse(
      await readFile(join(syncRoot, "submission-ledger.json"), "utf8"),
    ) as { entries?: LedgerEntry[] };
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

/**
 * The roles the person recorded as applied to outside the ledger, as entries
 * this scan can match. See hand-sent.ts.
 *
 * Read-only: `status-overrides.json` is the person's own record and nothing
 * here writes it. A file that will not parse is said out loud and leaves only
 * these roles unmatched, because every reply to a ledger entry is still read.
 */
async function readHandSent(syncRoot: string, jobsDir: string, onFile: LedgerEntry[]): Promise<LedgerEntry[]> {
  let overrides: Record<string, StatusOverrideRecord>;
  try {
    const parsed: unknown = JSON.parse(await readFile(join(syncRoot, "status-overrides.json"), "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("it is not an object of statuses");
    }
    overrides = parsed as Record<string, StatusOverrideRecord>;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    console.warn(
      `email-scan: status-overrides.json could not be read, so replies to applications recorded by hand ` +
        `are not matched this run: ${String(err).slice(0, 200)}`,
    );
    return [];
  }
  const roles = new Map<string, RoleFacts>();
  for (const id of sentStatusIds(overrides)) {
    try {
      const job = JSON.parse(await readFile(join(jobsDir, `${id}.json`), "utf8")) as { company?: unknown; job_title?: unknown };
      if (typeof job.company === "string" && typeof job.job_title === "string") {
        roles.set(id, { company: job.company, job_title: job.job_title });
      }
    } catch {
      // Gone or unreadable: no employer to match a reply to, so it is left out.
    }
  }
  return handSentEntries(overrides, roles, onFile);
}

/**
 * Waits before the second and third attempt at listing the mailbox.
 *
 * On 15 October 2026 one refused connection at 07:15 cost the whole scan, and
 * the same listing worked by hand twenty minutes later. Two minutes of waiting
 * is cheap beside a reply that sits unseen until the next scan.
 */
const LISTING_RETRY_DELAYS_MS = [30_000, 90_000];

function arg(name: string, args: string[]): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

async function main(): Promise<void> {
  loadEnv();
  const profile = await loadProfile();
  // Before anything reads mail. Which mailbox holds this person's replies is a
  // property of whose applications these are, not of the machine.
  const resolved = mailAccountFor(profile.slug);
  if (resolved.account === null) {
    // Skipped, said out loud, and exit 0. A profile with no mailbox and a
    // profile with no replies look identical from the dashboard, so the run
    // log is the only place the difference can exist -- and reporting it as a
    // failure would put a red mark against a night that worked, exactly as a
    // missing SEEK session does not fail the intake steps.
    console.log(`[email-scan] skipped: ${resolved.reason}`);
    return;
  }
  mailAccount = resolved.account;
  setUsageContext({ profile: profile.slug, step: "email-scan" });
  console.log(
    `[email-scan] reading mailbox account "${mailAccount}" for ${profile.slug} (${resolved.via})`,
  );
  const args = stripProfileArgs();
  const dryRun = args.includes("--dry-run");
  // `--no-model` is the operator asking for one run without classification.
  // `modelAccess: "claude-code"` is a standing decision that this installation
  // has no provider to call, and it lands on the same branch rather than on a
  // failure at requireEnv: a host with no key configured on purpose is a
  // correctly configured host, and it should say what it saw and stop, not
  // report an error every night.
  const withheld = CONFIG.modelAccess === "claude-code";
  const noModel = args.includes("--no-model") || withheld;
  const syncRoot = dirname(profile.jobsDir);

  // One scan per profile at a time. Step 9 ran from three timers before the
  // mail labeller (step 9d) began starting it too, whenever an interview,
  // assessment or offer lands; two scans writing email-signals.json at once
  // would each overwrite the other's answer. The second is refused at once
  // with exit 4, and the labeller tries again on its next run.
  let lock;
  try {
    await mkdir(syncRoot, { recursive: true });
    lock = await acquireLock(join(syncRoot, ".email-scan.lock"), {
      staleAfterMs: 30 * 60_000,
      holder: `email-scan pid ${process.pid}`,
      onStale: (message) => console.warn(`email-scan: ${message}`),
    });
  } catch (err) {
    if (err instanceof LockHeldError) {
      console.log(`email-scan [${profile.slug}]: another scan holds the lock (${err.holder} since ${err.since}); this one stops.`);
      process.exit(4);
    }
    throw err;
  }
  try {
    await scan(profile, args, { dryRun, withheld, noModel, syncRoot });
  } finally {
    await lock.release();
  }
}

interface ScanOptions {
  dryRun: boolean;
  withheld: boolean;
  noModel: boolean;
  syncRoot: string;
}

async function scan(profile: Profile, args: string[], options: ScanOptions): Promise<void> {
  const { dryRun, withheld, noModel, syncRoot } = options;

  // What Seeker sent, and what the person recorded sending themselves. Matched
  // alike from here on; the ledger file itself is untouched.
  const onFile = await readLedger(syncRoot);
  const handSent = await readHandSent(syncRoot, profile.jobsDir, onFile);
  const ledger = [...onFile, ...handSent];
  if (ledger.length === 0) {
    console.log(
      `email-scan [${profile.slug}]: the submission ledger is empty and no role is recorded as applied to; nothing to match against.`,
    );
    return;
  }

  // The window starts at the earliest application rather than at a fixed number
  // of days, so a reply to something sent two months ago is still found. Capped
  // below so a long ledger does not turn into a scan of the whole mailbox.
  const earliest = ledger
    .map((e) => e.submitted_at)
    .sort()[0]
    ?.slice(0, 10);
  const floor = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  const since = arg("since", args) ?? (earliest !== undefined && earliest > floor ? earliest : floor);

  console.log(
    `email-scan [${profile.slug}]: reading mail since ${since} (${ledger.length} application(s) on file: ` +
      `${onFile.length} in the ledger, ${handSent.length} recorded by hand)`,
  );

  let envelopes: Envelope[];
  try {
    // This was 500 until 1 October 2026. The list comes back newest first, and
    // this mailbox receives about thirty job-alert digests a day, so 500 reached
    // back about three weeks: no message older than that was ever examined,
    // whatever `since` said, and every August reply was invisible. Listing is
    // one IMAP call; reading is what costs, and the pre-filter below still
    // decides that from the envelope alone.
    const attempts = LISTING_RETRY_DELAYS_MS.length + 1;
    envelopes = await withRetries(() => listEnvelopes(since, ENVELOPE_LIMIT), {
      delaysMs: LISTING_RETRY_DELAYS_MS,
      onRetry: (attempt, err, waitMs) =>
        console.warn(
          `email-scan: listing the mailbox failed (attempt ${attempt} of ${attempts}); ` +
            `trying again in ${Math.round(waitMs / 1000)}s. ${describeExecError(err)}`,
        ),
    });
    if (envelopes.length >= ENVELOPE_LIMIT) {
      console.warn(
        `email-scan: the mailbox returned ${ENVELOPE_LIMIT} messages, the most this step lists. ` +
          `Anything older inside the window (since ${since}) was not examined.`,
      );
    }
  } catch (err: unknown) {
    console.error(
      `email-scan: could not read the mailbox after ${LISTING_RETRY_DELAYS_MS.length + 1} attempts: ${describeExecError(err)}`,
    );
    console.error(`  Himalaya is expected at ${HIMALAYA} with account "${mailAccount}".`);
    // Not process.exit: the lock is released on the way out.
    process.exitCode = 1;
    return;
  }

  // ---------------------------------------------------------------------
  // Deterministic pre-filter. No tokens are spent above this line.
  // ---------------------------------------------------------------------
  const tokensByEntry = distinctiveTokens(ledger);
  const unidentifiable = tokensByEntry.filter((t) => t.distinctive.length === 0);
  if (unidentifiable.length > 0) {
    // Said out loud rather than left implicit. These employers can only be
    // reached through a SEEK tracking link, so a rejection from one of them
    // arriving by any other route will be reported unmatched, and somebody
    // reading the list should know that is a property of the name rather than a
    // failure of the scan.
    console.log(
      `email-scan: ${unidentifiable.length} employer(s) have no distinctive name token and ` +
        `can only be matched by a SEEK link: ${unidentifiable.map((t) => t.entry.company).join(", ")}`,
    );
  }
  const candidates: Candidate[] = [];
  const templated: EmailSignal[] = [];
  const scannedAt = new Date().toISOString();
  let dropped = 0;
  let ambiguous = 0;

  // SEEK's confirmations, read once each. A message never changes, so one read
  // on an earlier scan is reused rather than repeated every night for the whole
  // window -- there are about two hundred of them.
  const previous = await readPreviousSignals(syncRoot);
  const seenBefore = new Map((previous?.applications_seen ?? []).map((a) => [a.message_id, a]));
  const applicationsSeen: MailboxApplication[] = [];
  let confirmationsRead = 0;

  // Decided from the envelope alone, then read several at a time. Reading one
  // by one took over fifteen minutes on the first run after the envelope limit
  // was raised, because every SEEK confirmation in the window is read once and
  // each read is a network round trip; six in flight is what the operator's own
  // scripts use against this mailbox without trouble.
  // An employer's own domain lets a message through to be read even when
  // neither the display name nor the subject names them; see attributeByName.
  const domains = domainIndex(ledger);
  const fromEmployerDomain = (envelope: Envelope): boolean => {
    if (envelope.address === undefined || isRelaySender(envelope.address.toLowerCase())) return false;
    const label = senderDomainLabel(envelope.address);
    return label !== null && domains.has(label);
  };
  const toRead = envelopes.filter((envelope) => {
    if (isSeekConfirmation(envelope)) return !seenBefore.has(envelope.id);
    if (isNoise(envelope)) return false;
    const text = `${envelope.from} ${envelope.subject}`.toLowerCase();
    return (
      /seek/i.test(envelope.from) ||
      isLinkedInApplicationNotice(envelope) ||
      tokensByEntry.some((t) => t.distinctive.some((tok) => text.includes(tok))) ||
      fromEmployerDomain(envelope)
    );
  });
  const fetched = await readMessages(toRead.map((e) => e.id), READ_CONCURRENCY);

  // Every confirmation first, so a reply can be matched to an application SEEK
  // confirmed even when it arrived before the confirmation in this list (the
  // list is newest first) and even when no ledger holds it.
  for (const envelope of envelopes) {
    if (!isSeekConfirmation(envelope)) continue;
    const known = seenBefore.get(envelope.id);
    if (known !== undefined) {
      applicationsSeen.push(known);
      continue;
    }
    const raw = fetched.get(envelope.id) ?? "";
    if (raw === "") continue;
    confirmationsRead += 1;
    const template = seekTemplate(envelope.from, envelope.subject, raw);
    if (template?.kind === "submitted") {
      applicationsSeen.push({
        message_id: envelope.id,
        received_at: envelope.date,
        role: template.role,
        company: template.company,
        seek_id: template.seek_id,
      });
    }
  }

  for (const envelope of envelopes) {
    if (isSeekConfirmation(envelope)) continue;
    if (isNoise(envelope)) {
      dropped += 1;
      continue;
    }

    // Envelope first, body second, and the order is the difference between a
    // step that finishes in seconds and one that does not finish.
    //
    // `himalaya message read` is a network round trip per message. Reading every
    // non-noise envelope in a 120-day window meant several hundred of them, and
    // the first version did exactly that before deciding anything — it ran for
    // over two minutes without printing a line. The envelope already carries the
    // sender and the subject, which is enough to tell that a message has nothing
    // to do with any application on file, so almost everything is dropped here
    // for the cost of a string comparison.
    //
    // SEEK is the exception and has to be let through on the sender alone: its
    // confirmation mail is titled "Your application was successfully submitted"
    // and names the employer nowhere in the envelope. The proof is the tracking
    // link, which is in the body.
    // LinkedIn's rejection is a template, read before the envelope test below:
    // its envelope names the employer, but an Easy Apply role is usually on no
    // ledger, and the rejection is kept whether or not one matches. A notice
    // that is not the rejection template goes on through the usual tiers.
    if (isLinkedInApplicationNotice(envelope)) {
      const raw = fetched.get(envelope.id) ?? "";
      const signal = raw === "" ? null : linkedInRejectionSignal(envelope, raw, ledger, scannedAt);
      if (signal !== null) {
        templated.push(signal);
        continue;
      }
    }

    const envelopeText = `${envelope.from} ${envelope.subject}`.toLowerCase();
    const fromSeek = /seek/i.test(envelope.from);
    const envelopeHit =
      tokensByEntry.some((t) => t.distinctive.some((tok) => envelopeText.includes(tok))) || fromEmployerDomain(envelope);
    if (!fromSeek && !envelopeHit) {
      dropped += 1;
      continue;
    }

    const raw = fetched.get(envelope.id) ?? "";
    if (raw === "") {
      dropped += 1;
      continue;
    }
    // The message as a person reads it. Not `decode(raw)`, which began with
    // several kilobytes of headers and left base64 bodies encoded; see the
    // header of mail-text.ts for what that cost.
    const body = messageText(raw);

    // Strongest match first. A SEEK notice names its own ad.
    let jobId: string | null = null;
    let company: string | null = null;
    let role: string | null = null;
    let match: SignalMatch = "unmatched";
    let unledgered = false;
    const take = (entry: LedgerEntry, how: SignalMatch): void => {
      jobId = entry.job_id;
      company = entry.company;
      role = entry.title;
      match = how;
    };

    const seekId = fromSeek ? appliedSeekId(raw) : null;
    if (seekId !== null) {
      const resolved = resolveSeekId(seekId, ledger);
      if (resolved !== null) take(resolved, "seek-tracking-link");
    }

    // SEEK's "unlikely to progress further" notice is a fixed template: read
    // without a model, and kept even when no ledger entry matches it, because a
    // rejection nobody can file is still news and its screening feedback is the
    // most useful thing in this mailbox.
    const template = seekTemplate(envelope.from, envelope.subject, raw);
    if (template !== null && template.kind === "not-progressing") {
      if (jobId === null) {
        const byKeys = ledgerByRole(ledger, template.company, template.role);
        if (byKeys !== null) take(byKeys, "employer-name");
      }
      templated.push({
        id: signalId(envelope.id, envelope.subject),
        message_id: envelope.id,
        received_at: envelope.date,
        from: envelope.from,
        subject: envelope.subject,
        kind: "rejection",
        quote: template.quote,
        job_id: jobId,
        match,
        company: company ?? template.company,
        // No proposal without an application to file it against: the dashboard
        // would draw a confirm button that posts a status for no job.
        proposed_status: jobId === null ? null : proposedStatus("rejection"),
        classified_by: "seek-template",
        scanned_at: scannedAt,
        role: template.role,
        screening_feedback: template.feedback,
      });
      continue;
    }

    // Then the real From header. Not the envelope's `from` column, which
    // Himalaya renders as the display name — "GBCA Recruitment", "Criteria",
    // "Westpac Talent Acquisition Team" — with no address in it at all. The
    // first version extracted a domain from that column, never found one, and
    // silently degraded to matching the display name while still labelling the
    // result `sender-domain`.
    // A SEEK relay names the employer and usually the role in its envelope.
    // Both must match the ledger's own keys; the employer alone counts only when
    // one role there was applied to.
    if (jobId === null && fromSeek) {
      const relay = seekRelay(envelope.from, envelope.subject);
      if (relay !== null) {
        const hit =
          relay.role !== null ? ledgerByRole(ledger, relay.company, relay.role) : ledgerByCompany(ledger, relay.company);
        if (hit !== null) {
          take(hit, "employer-name");
        } else {
          // An application SEEK confirmed that no ledger holds. Kept with no
          // job id -- there is no application on file to propose a status for --
          // so the reply still counts towards outcome-lessons.
          const confirmed = seenByRole(applicationsSeen, relay.company, relay.role);
          if (confirmed !== null) {
            company = confirmed.company;
            role = confirmed.role;
            match = "employer-name";
            unledgered = true;
          }
        }
      }
    }

    if (jobId === null) {
      const named = attributeByName(envelope, raw, body, ledger, tokensByEntry);
      if (named.entry !== null && named.how !== null) take(named.entry, named.how);
      // Something matched, but more than one employer did. Counted so the run
      // reports it rather than looking like a message nobody wrote about.
      else if (named.ambiguous) ambiguous += 1;
    }

    if (jobId === null && !unledgered) {
      dropped += 1;
      continue;
    }
    candidates.push({ envelope, body, jobId, company, match, role });
  }

  console.log(
    `email-scan: ${envelopes.length} message(s) in window, ${dropped} dropped by the ` +
      `pre-filter, ${templated.length} SEEK or LinkedIn rejection notice(s) read without a model, ` +
      `${candidates.length} to classify` +
      (ambiguous > 0 ? ` (${ambiguous} named more than one employer and were not matched)` : ""),
  );
  console.log(
    `email-scan: ${applicationsSeen.length} application(s) confirmed by SEEK in the window ` +
      `(${confirmationsRead} confirmation(s) read this run, the rest from the last scan).`,
  );

  if (noModel) {
    for (const c of candidates) {
      console.log(`  [${c.match}] ${c.envelope.date.slice(0, 10)} ${c.envelope.subject.slice(0, 70)}`);
    }
    console.log(
      withheld
        ? "email-scan: judgement is set to claude-code, so there is no provider to call here. " +
            `The ${candidates.length} message(s) above were not classified and nothing was written; ` +
            "they classify on the next run on a machine with a model. Skipping a night loses " +
            "nothing: the window starts at the earliest application on file rather than at the " +
            "last run, so the same messages are still in range tomorrow."
        : "email-scan: --no-model, nothing was classified and nothing was written.",
    );
    return;
  }

  // ---------------------------------------------------------------------
  // One model call per surviving message.
  // ---------------------------------------------------------------------
  // Empty rather than refused. `classify` decides, because this host may have a
  // local router and reporting "no key" would be wrong about it.
  const apiKey = (process.env.OPENAI_API_KEY ?? "").trim();
  if (apiKey === "" && modelRoute(CLASSIFIER_MODEL) === null) {
    console.error(`[email-scan] ${NO_ROUTE_DETAIL}`);
    process.exitCode = 1;
    return;
  }
  const signals: EmailSignal[] = [...templated];
  let unverified = 0;

  // The mail labeller (step 9d) has usually classified these already, every
  // fifteen minutes since they arrived. Its answer stands in for a second
  // model call when reusableFor says it may: same message, one of this step's
  // six kinds, quote still verbatim. A record that cannot be read only costs
  // money here, never a wrong answer, so it is said and every message is
  // classified as before.
  let labelRecord: MailLabelsFile | null = null;
  try {
    labelRecord = await readLabelRecord(join(syncRoot, "mail-labels.json"), profile.slug);
  } catch (err: unknown) {
    console.warn(`email-scan: the mail label record could not be read, so every message is classified afresh: ${String(err).slice(0, 200)}`);
  }
  let reused = 0;

  for (const c of candidates) {
    const fromLabeller =
      labelRecord === null
        ? null
        : reusableFor(labelRecord, c.envelope.messageId ?? null, c.envelope.id, c.envelope.subject, c.body);
    if (fromLabeller !== null) reused += 1;
    const result =
      fromLabeller !== null
        ? { ...fromLabeller, classified_by: `${fromLabeller.classified_by} (mail-label)` }
        : await classify(apiKey, c.envelope.subject, c.envelope.from, c.body);
    if (result === null) {
      // Out loud. A message the model did not answer for is not a message
      // with nothing in it, and until 29 August 2026 the two were identical here.
      console.warn(
        `  unclassified   ${c.company ?? "-"} - ${c.envelope.subject.slice(0, 50)}  ` +
          "(the model gave no usable answer; it will be tried again next scan)",
      );
      continue;
    }
    // The quote is the evidence, and a quote that is not in the message is an
    // invented one. Until 1 October 2026 nothing checked: the model was shown
    // headers only and returned plausible sentences that appear nowhere in the
    // mail, labelled acknowledgements, beside notices that said the opposite.
    // Dropped rather than kept with a warning, because the dashboard shows the
    // quote as the reason to believe the label.
    // The body, or the subject when the body is empty -- a calendar invitation
    // carries its whole content there. The same rule the mail labeller uses,
    // so an answer it reuses from there passes here too (evidenceText).
    if (!quoteIsVerbatim(result.quote, evidenceText(c.envelope.subject, c.body))) {
      unverified += 1;
      console.warn(
        `  unverified     ${c.company ?? "-"} - ${c.envelope.subject.slice(0, 50)}  ` +
          `(the quote given is not in the message, so the label "${result.kind}" was discarded; ` +
          "it will be tried again next scan)",
      );
      continue;
    }
    signals.push({
      id: signalId(c.envelope.id, c.envelope.subject),
      message_id: c.envelope.id,
      received_at: c.envelope.date,
      from: c.envelope.from,
      subject: c.envelope.subject,
      kind: result.kind,
      quote: result.quote,
      job_id: c.jobId,
      match: c.match,
      company: c.company,
      // No proposal without an application on file to propose it for.
      proposed_status: c.jobId === null ? null : proposedStatus(result.kind),
      classified_by: result.classified_by,
      scanned_at: scannedAt,
      ...(c.role === null ? {} : { role: c.role }),
    });
    const status = proposedStatus(result.kind);
    console.log(
      `  ${result.kind.padEnd(15)} ${c.company ?? "-"} - ${c.envelope.subject.slice(0, 50)}` +
        (status === null ? "" : `  -> proposes ${status}`),
    );
  }
  for (const t of templated) {
    console.log(
      `  rejection       ${t.company ?? "-"} - ${t.role ?? t.subject.slice(0, 50)}  (${t.classified_by === "linkedin-template" ? "LinkedIn" : "SEEK"} notice` +
        (t.job_id === null ? ", no application on file matches it" : "") + ")",
    );
  }
  if (unverified > 0) {
    console.warn(`email-scan: ${unverified} classification(s) discarded because their quote was not in the message.`);
  }
  console.log(
    `email-scan: ${reused} of ${candidates.length} classification(s) taken from the mail labeller's record; ` +
      `${candidates.length - reused} asked of the model.`,
  );

  const file: EmailSignalsFile = {
    slug: profile.slug,
    scanned_at: scannedAt,
    since,
    examined: envelopes.length,
    classified: signals.length,
    signals: signals.sort((a, b) => b.received_at.localeCompare(a.received_at)),
    applications_seen: applicationsSeen.sort((a, b) => b.received_at.localeCompare(a.received_at)),
  };

  if (dryRun) {
    console.log(`email-scan: DRY RUN - ${signals.length} signal(s), nothing written.`);
    return;
  }

  await mkdir(syncRoot, { recursive: true });
  // Atomically: the autopilot now refuses to run on an email-signals.json that
  // will not parse, so a half-written one must never be on disk.
  await writeFileAtomic(join(syncRoot, "email-signals.json"), JSON.stringify(file, null, 2) + "\n");
  const actionable = signals.filter((s) => s.proposed_status !== null).length;
  console.log(
    `email-scan [${profile.slug}]: ${signals.length} signal(s) written, ${actionable} proposing a ` +
      "status change. Nothing was applied - confirm them in the Auto-applied tab.",
  );
}

// Only when run as a CLI, so a test can import attributeByName without
// reading a mailbox.
if (process.argv[1] !== undefined && /email-scan\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("email-scan failed:", err);
    process.exit(1);
  });
}
