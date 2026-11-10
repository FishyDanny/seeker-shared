// The applications a person has to send themselves, and why the rest are not
// on the list.
//
// Seeker sends SEEK Quick Apply roles through the autopilot. Everything else it
// finds -- an employer's own Greenhouse, Ashby or Workday board, a SEEK ad whose
// Apply button hands off to the employer -- ends in a form with a captcha or an
// account in front of the submit button, and CLAUDE.md records that nothing may
// get past either. So those roles are scored, tailored and then go nowhere,
// unless a person finishes them. This is the list of what is worth finishing.
//
// ## Two ways to finish one
//
// - `prefill`: the form was read into a plan (Greenhouse and Lever publish
//   theirs). The desktop app opens it in a window with the answers already in
//   the boxes; the person checks it, satisfies the employer's check, and sends.
// - `answer-sheet`: the form cannot be read in advance -- Ashby and
//   SmartRecruiters serve theirs from an API their robots.txt closes, and SEEK
//   link-outs land on whatever the employer runs. The person opens the form in
//   their own browser, and the dashboard puts the documents and the answers
//   beside it to copy from.
// - `live-fill` (22 October 2026): an Ashby or Workable role. Still not read in
//   advance; the desktop app opens it in a window at the person's click, waits
//   for the form, and fills it from the answer bank as it stands on screen
//   (`pipeline/src/apply/live-fill.ts`). Nothing is stored, no button is
//   clicked, and the person sends it. Danny asked to send many more of these.
//
// ## What keeps it from causing a second application
//
// The submission ledger records what the driver sent, and nothing records a
// form a person sent by hand. So a role leaves this list when the person moves
// its status past New Match -- "I sent it" on the dashboard is that click,
// through the ordinary status endpoint -- and also when the ledger already
// records the employer and role, or liveness marked the ad closed. Every one of
// those exclusions is counted, so an empty list says why it is empty.
//
// The status check is made by employer and role, not only by id. The same role
// is often on the board twice -- a Jora copy, a SEEK link-out, a second fund's
// board -- and "I sent it" pressed on one must take the others off too, or the
// list invites the second application it exists to prevent.
//
// ## A role with an application pack is his, whatever its board
//
// A SEEK Quick Apply role is normally the autopilot's and left off this list.
// Once he has asked for an application pack for it (make-application, 21
// October 2026), the autopilot never sends it (held.ts), so it is listed here,
// "Made for you on <date>: send it yourself", and "I sent it" accepts it. The
// ledger entry that writes is what stops every later copy of the role. A role
// whose pack is still being made is not listed yet, and is counted as that:
// there is nothing to send. Another listing of a role with a pack (a repost, a
// second evaluation) is listed too, as the autopilot holds it too. A pack that
// will not read lists its role all the same and is named in
// `unreadable_packs`; it never takes the list, and "I sent it", down with it.
//
// ## The order is the order to send them in
//
// Since 16 October 2026 the list reads as the autopilot and the reviewer do:
// the policy's `onlyFamilies` order first, early-career roles next when the
// policy prefers them, then the newest, then the soonest closing date, then
// the score. Two things come before that. A role whose own
// closing date has passed goes last, and a role below the letter threshold
// goes under every role above it: a low tailoring threshold means a
// barely-qualifying role found yesterday must not lead a strong-fit graduate
// intake. Sorted by score alone, strong-fit roles waited here unsent under a
// list of a thousand.
//
// Listing writes nothing. The one write is "I sent it", which the person makes:
// `markSentByHand` appends an `authorised_by: "operator"` entry to the
// submission ledger and then sets the status to Applied. The ledger entry is
// what stops the autopilot sending the same role through a SEEK Quick Apply
// copy -- its duplicate check reads the ledger by employer and role and reads
// no status at all -- so it is written first, and a ledger that cannot be
// written leaves the status untouched and the role on the list.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import { appendLedgerEntries, LedgerUnavailable, type LedgerEntryShape } from "./ledger-routes.js";
import { heldForPersonOnServer, holdOnServer, type HeldApplication } from "./held.js";
import { companyKey, titleKey } from "./ledger-keys.js";
import type { ProfileDirs } from "./profiles.js";
import { familyOf, fieldRank, isEarlyCareer, type RoleFamilyId } from "./role-family.js";
import { readPolicyFileFor } from "./settings.js";
import { getDashboardJob, listDashboardJobs, setStatus, type DashboardJob } from "./store.js";
import { isClosedVerdict, isSeekUrl } from "./liveness-verdict.js";

export type HandoverKind = "prefill" | "answer-sheet" | "live-fill";

/**
 * Where the desktop app opens an Ashby or Workable role to fill it, or null for
 * any other host. Ashby's form is the posting's `/application` page; Workable's
 * jobs board shows its form on the posting page once Apply is pressed, so that
 * page is opened as it is.
 */
export function liveFillUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "jobs.ashbyhq.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return `https://jobs.ashbyhq.com/${parts[0]}/${parts[1]}/application`;
  }
  if (host === "jobs.workable.com" || host === "apply.workable.com") return parsed.toString();
  return null;
}

export interface HandoverItem {
  id: string;
  title: string;
  company: string;
  score: number;
  scored_by: string;
  kind: HandoverKind;
  /**
   * Where to go to send it: the read form where there is one, else the form or
   * `mailto:` address the source names, else the ad.
   */
  apply_url: string;
  /** A short description of where the form is, for the person to recognise. */
  where: string;
  /** For `prefill`: questions answered from the profile, and questions left. */
  answered: number | null;
  outstanding: number | null;
  resume_path: string;
  resume_ready: boolean;
  /** A rendered letter PDF exists. */
  cover_letter_ready: boolean;
  /**
   * A letter was written, whether or not it was rendered. On a host whose
   * pipeline cannot run pdflatex most are not, and the text is still the
   * letter -- offered to copy rather than left out.
   */
  letter_written: boolean;
  /** When Seeker first saw the ad, so the freshest can be sent first. */
  found_at: string;
  /** The kind of reader the title names (role-family.ts), or null for none. */
  family: RoleFamilyId | null;
  /**
   * The closing date as yyyy-mm-dd: the one the person entered on the role,
   * else the one the ad states. Null when neither says, never guessed.
   */
  closes_on: string | null;
  /**
   * An application pack was made for this role for the person to send himself
   * (held.ts). The autopilot never sends it, so it is listed whatever its
   * board, SEEK Quick Apply included, and "I sent it" records his send.
   */
  made_for_you: boolean;
  /**
   * The title names an early-career role, or the ad names a graduate programme
   * early on: `classifyRole(...).earlyCareer`, the same test the list's own
   * order uses. Read by the hand-send queue (hand-send-queue.ts).
   */
  early_career: boolean;
}

export interface HandoverView {
  items: HandoverItem[];
  threshold: number;
  /** Roles that cleared the threshold and were left off, by reason. */
  left_out: {
    status_moved: number;
    /** The same employer and role, under another id, already moved on. */
    same_role_moved: number;
    already_in_ledger: number;
    closed: number;
    seek_quick_apply: number;
    seek_unknown: number;
    /**
     * The ad confines the role to a group, or to current students when USER.md
     * records a finished degree (`restricted` on the evaluation). Not a form
     * anybody should be sent to.
     */
    not_open_to_you: number;
    /** A pack is being made for the role right now: nothing to send yet, and the autopilot holds it. */
    being_made_for_you: number;
  };
  /**
   * Roles whose application pack, or mark of one being made, will not read.
   * Each is still held: a pack's role is listed, a mark's counted as being made.
   */
  unreadable_packs: string[];
}

interface PlanShape {
  job_id?: unknown;
  form_url?: unknown;
  source?: unknown;
  fields?: unknown;
  unresolved?: unknown;
}

interface Verdict {
  id?: unknown;
  live?: unknown;
  quick_apply?: unknown;
  source?: unknown;
  reason?: unknown;
  url?: unknown;
}

// Closed, by the shared rule; see liveness-verdict.ts. Re-exported so the
// drift test and older callers still find it here. An autopilot entry that
// recorded a hand-off is open, and those are what this list is for.
export { isClosedVerdict };

interface LedgerShape {
  entries?: Array<{ job_id?: unknown; company_key?: unknown; title_key?: unknown }>;
}

/**
 * An estimate earns no hand-over, as it earns no plan or letter.
 *
 * The rule lives in `pipeline/src/scoring/instrument.ts`; it is two lines and
 * restated here rather than imported, because the server does not depend on the
 * pipeline at run time.
 */
function isEstimate(scoredBy: string | undefined): boolean {
  if (scoredBy === undefined || scoredBy.trim() === "") return true;
  return scoredBy.startsWith("deterministic");
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err) {
    // Only an absent file is "nothing recorded". A file that exists and cannot
    // be parsed is thrown, because reading a corrupt ledger as empty is how a
    // role already sent gets offered again.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** The ledger, where a file that will not parse is the ledger's own error. */
async function readLedger(path: string): Promise<LedgerShape | null> {
  try {
    return await readJson<LedgerShape>(path);
  } catch (err) {
    throw new LedgerUnavailable(`the ledger could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}


/**
 * The SEEK job number in a SEEK job page's URL, or null. A search page or any
 * other host is not one.
 *
 * Mirrors `locateSeekJob` in pipeline/src/apply/fields.ts, which is how the
 * autopilot decides a listing is somewhere it can send from;
 * server/test/handover-seek-copies.test.ts compares the two on the same URLs.
 */
export function seekJobId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)seek\.com(\.au)?$/i.test(parsed.hostname)) return null;
  const match = /\/job\/(\d+)/.exec(parsed.pathname);
  return match ? match[1] : null;
}

/**
 * The other listings of each role, keyed by every member of a duplicate group,
 * primary first -- the map the autopilot's `loadDuplicateCopies` builds.
 *
 * An unreadable queue.json is no groups, as it is to the autopilot: then it
 * cannot send a role through another listing either, so nothing here is hidden
 * or doubled by reading it the same way.
 */
async function otherListings(queueFile: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  let parsed: { duplicates?: Array<{ primary?: unknown; copies?: unknown }> };
  try {
    parsed = JSON.parse(await readFile(queueFile, "utf8")) as typeof parsed;
  } catch {
    return out;
  }
  for (const group of parsed.duplicates ?? []) {
    if (typeof group.primary !== "string" || !Array.isArray(group.copies)) continue;
    const members = [group.primary, ...group.copies.filter((c): c is string => typeof c === "string")];
    for (const member of members) out.set(member, members.filter((m) => m !== member));
  }
  return out;
}

/**
 * A raw ad's URL, or "" when it cannot be read, or when the person pasted it:
 * the autopilot never sends through a pasted listing (`resolveSeekSource`,
 * final review C6 = D1), so a pasted SEEK link makes no role the autopilot's.
 * Only a safe id reaches the path.
 */
async function rawUrl(rawDir: string, id: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id)) return "";
  try {
    const ad = JSON.parse(await readFile(join(rawDir, `${id}.json`), "utf8")) as { url?: unknown; source?: unknown };
    return typeof ad.url === "string" && ad.source !== "pasted" ? ad.url : "";
  } catch {
    return "";
  }
}

/**
 * Where the raw ad says the application is made, when its source states one
 * (`apply_url`, set by UNSW Connect). Empty when absent or unsafe.
 *
 * This is scraped text that becomes an `href` on the dashboard, so only an
 * http(s) address or a `mailto:` with one plausible address is accepted.
 * Anything else -- `javascript:`, `data:`, a relative path -- reads as absent
 * and the role keeps its ad page as the link.
 */
export function safeApplyUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (/^mailto:[^\s@:/?#]+@[^\s@:/?#]+\.[a-z]{2,}$/i.test(v)) return v;
  if (!/^https?:\/\//i.test(v)) return "";
  try {
    const parsed = new URL(v);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

interface RawFacts {
  applyUrl: string;
  closesOn: string | null;
  /** The ad names a graduate programme early on: the body half of the early-career test. */
  graduateProgramme: boolean;
  /**
   * The ad was pasted in by the person (`source: "pasted"`), not found by a scraper.
   * Nothing sends a pasted role (it is never an autopilot candidate), so its link
   * says nothing about who sends it.
   */
  pasted: boolean;
}

/**
 * Facts already read, by ad file. A raw ad is written once per id (scrapers
 * skip known ids and write-raw.ts leaves a held one alone), so a read is kept
 * rather than repeated: every row reading its file cost the To do page five
 * seconds a load on a copy of the Pi's thousand-row list.
 */
const factsHeld = new Map<string, RawFacts>();

/** What a hand-over row takes from the raw ad: where to apply, when it closes, how it opens. */
async function rawFacts(rawDir: string, id: string): Promise<RawFacts> {
  const none: RawFacts = { applyUrl: "", closesOn: null, graduateProgramme: false, pasted: false };
  if (!/^[a-z0-9][a-z0-9-]{0,199}$/i.test(id)) return none;
  const file = join(rawDir, `${id}.json`);
  const held = factsHeld.get(file);
  if (held !== undefined) return held;
  try {
    const ad = JSON.parse(await readFile(file, "utf8")) as {
      apply_url?: unknown;
      closes_at?: unknown;
      body?: unknown;
      source?: unknown;
    };
    const facts: RawFacts = {
      applyUrl: safeApplyUrl(ad.apply_url),
      closesOn: closingDate(ad.closes_at),
      graduateProgramme: isEarlyCareer("", typeof ad.body === "string" ? ad.body : ""),
      pasted: ad.source === "pasted",
    };
    factsHeld.set(file, facts);
    return facts;
  } catch {
    // Not held: a file absent now may be written tonight.
    return none;
  }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A closing date as yyyy-mm-dd, or null.
 *
 * `closes_at` is whatever the board displayed: UNSW Connect writes "Closes
 * 2026-11-01", JSON-LD and the ATS adapters an ISO date or timestamp, SEEK
 * "Closes 17 Aug 2026". Those two shapes are read; anything else is null.
 * shortcut: a timestamp keeps its UTC date, a day early for an ad closing
 * before 10am in Sydney; read the offset if that ever orders a list wrongly.
 */
export function closingDate(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const iso = /\b(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso !== null) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /\b(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})\b/i.exec(text);
  const month = dmy === null ? -1 : MONTHS.indexOf((dmy[2] ?? "").toLowerCase());
  if (dmy === null || month < 0) return null;
  return `${dmy[3]}-${String(month + 1).padStart(2, "0")}-${(dmy[1] ?? "").padStart(2, "0")}`;
}

/**
 * The two ordering settings of this profile's policy: `onlyFamilies` in its
 * order (empty when it names none) and `preferEarlyCareer`. Read for order
 * only, as the autopilot's `candidateOrder` reads them.
 */
async function policyOrder(slug: string): Promise<{ families: string[]; preferEarlyCareer: boolean }> {
  const file = (await readPolicyFileFor(slug)) as {
    profiles?: Record<string, { onlyFamilies?: unknown; preferEarlyCareer?: unknown }>;
  };
  const entry = file.profiles?.[slug];
  const list = entry?.onlyFamilies;
  return {
    families: Array.isArray(list) ? list.filter((f): f is string => typeof f === "string") : [],
    preferEarlyCareer: entry?.preferEarlyCareer === true,
  };
}

/**
 * The first `n` roles whose closing date has not passed, in the list's order:
 * what the To do page and the morning digest name. `today` is a UTC date, so
 * a role closing today in Sydney is still named until mid-morning tomorrow.
 */
export function topHandovers(items: readonly HandoverItem[], n: number, now: Date = new Date()): HandoverItem[] {
  const today = now.toISOString().slice(0, 10);
  return items.filter((i) => i.closes_on === null || i.closes_on >= today).slice(0, n);
}

/**
 * The Sydney calendar day a pack was made, as "21 October 2026". The day in
 * UTC is the day before for a pack made in a Sydney morning.
 */
export function packDay(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso.slice(0, 10);
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

async function readPlans(dir: string): Promise<Map<string, PlanShape>> {
  const out = new Map<string, PlanShape>();
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return out;
  }
  for (const file of files) {
    try {
      const plan = JSON.parse(await readFile(join(dir, file), "utf8")) as PlanShape;
      if (typeof plan.job_id === "string") out.set(plan.job_id, plan);
    } catch {
      // An unreadable plan only loses the prefill for that role; it still
      // appears, as an answer sheet.
    }
  }
  return out;
}

/** How many of the newest autopilot reports are read for held roles. */
const HELD_REPORTS = 10;

/**
 * Roles the autopilot held because the ad sets an instruction a form fill
 * cannot follow (a video, a link, its own careers site), by id, with the
 * reason it recorded. Added 16 October 2026: until then a held SEEK Quick
 * Apply role was "the autopilot's" here and held there, so it reached nobody.
 *
 * Read from the newest reports; an unreadable report is skipped, which only
 * leaves a role off this list as it was before.
 */
async function heldByAutopilot(syncRoot: string): Promise<Map<string, string>> {
  const dir = join(syncRoot, "apply-runs");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort().slice(-HELD_REPORTS);
  } catch {
    return new Map();
  }
  const held = new Map<string, string>();
  for (const name of names) {
    let report: { outcomes?: Array<{ job_id?: unknown; outcome?: unknown; reason?: unknown }> };
    try {
      report = JSON.parse(await readFile(join(dir, name), "utf8")) as typeof report;
    } catch {
      continue;
    }
    for (const o of report.outcomes ?? []) {
      if (o.outcome === "skipped_instructions" && typeof o.job_id === "string") {
        held.set(o.job_id, typeof o.reason === "string" ? o.reason : "");
      }
    }
  }
  return held;
}

function hasValue(field: unknown): boolean {
  if (typeof field !== "object" || field === null) return false;
  const value = (field as { value?: unknown }).value;
  return value !== undefined && value !== null && String(value).trim() !== "";
}

export async function listHandovers(dirs: ProfileDirs, now: Date = new Date()): Promise<HandoverView> {
  const threshold = CONFIG.tailorThreshold;
  const [jobs, plans, liveness, applyability, ledger, letterFiles, others, held, order, forPerson] = await Promise.all([
    listDashboardJobs(dirs),
    readPlans(dirs.applyPlansDir),
    readJson<{ verdicts?: Verdict[] }>(join(dirs.syncRoot, "liveness.json")),
    readJson<{ verdicts?: Verdict[] }>(join(dirs.syncRoot, "applyability.json")),
    readLedger(join(dirs.syncRoot, "submission-ledger.json")),
    readdir(dirs.coverLettersDir).catch(() => [] as string[]),
    otherListings(dirs.queueFile),
    heldByAutopilot(dirs.syncRoot),
    policyOrder(dirs.slug),
    // A pack or a mark that will not read holds its role and is named; it
    // never reads as nothing held, and never stops the list (held.ts). The
    // list reads his statuses through the board's own rows (`job.status`).
    heldForPersonOnServer(dirs.syncRoot),
  ]);
  // What holds a role: a finished pack, or one that will not read. A pack
  // still being made has no files, so it holds without being listed.
  const madeFor = (listing: { id: string; company: string; title: string }): HeldApplication | null =>
    holdOnServer(listing, forPerson.filter((h) => h.state === "pack" || h.state === "unreadable"));
  const early = new Set<string>();
  const lettersWritten = new Set(letterFiles.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)));

  // Every employer-and-role the person has already moved on, under any id.
  const movedRoles = new Set<string>();
  for (const job of jobs) {
    if (job.status !== "New Match") movedRoles.add(`${companyKey(job.company)}|${titleKey(job.job_title)}`);
  }

  const closed = new Set<string>();
  for (const v of liveness?.verdicts ?? []) {
    if (typeof v.id === "string" && isClosedVerdict(v)) closed.add(v.id);
  }
  // And what the scheduled check of older roles found (closures.ts), which the
  // board already carries on each row, so both lists agree on what is closed.
  for (const job of jobs) if (job.ad_closed !== undefined) closed.add(job.id);
  const quickApply = new Map<string, boolean | null>();
  for (const v of applyability?.verdicts ?? []) {
    if (typeof v.id !== "string") continue;
    quickApply.set(v.id, v.quick_apply === true ? true : v.quick_apply === false ? false : null);
  }
  const sentIds = new Set<string>();
  const sentKeys = new Set<string>();
  for (const e of ledger?.entries ?? []) {
    if (typeof e.job_id === "string") sentIds.add(e.job_id);
    if (typeof e.company_key === "string" && typeof e.title_key === "string") {
      sentKeys.add(`${e.company_key}|${e.title_key}`);
    }
  }

  const view: HandoverView = {
    items: [],
    threshold,
    left_out: {
      status_moved: 0,
      same_role_moved: 0,
      already_in_ledger: 0,
      closed: 0,
      seek_quick_apply: 0,
      seek_unknown: 0,
      not_open_to_you: 0,
      being_made_for_you: 0,
    },
    unreadable_packs: [...new Set(forPerson.filter((h) => h.state === "unreadable" || h.state === "unreadable-pending").map((h) => h.id))],
  };

  for (const job of jobs) {
    if (isEstimate(job.scored_by)) continue;
    if (typeof job.fitness_score !== "number" || job.fitness_score < threshold) continue;

    if (job.status !== "New Match") {
      view.left_out.status_moved += 1;
      continue;
    }
    const roleKey = `${companyKey(job.company)}|${titleKey(job.job_title)}`;
    if (movedRoles.has(roleKey)) {
      view.left_out.same_role_moved += 1;
      continue;
    }
    if (sentIds.has(job.id) || sentKeys.has(roleKey)) {
      view.left_out.already_in_ledger += 1;
      continue;
    }
    if (closed.has(job.id)) {
      view.left_out.closed += 1;
      continue;
    }
    if (job.restricted) {
      view.left_out.not_open_to_you += 1;
      continue;
    }
    const listing = { id: job.id, company: job.company, title: job.job_title };
    const made = madeFor(listing);
    // Held only by a mark (readable or not): being made, nothing to send yet.
    if (made === null && holdOnServer(listing, forPerson) !== null) {
      view.left_out.being_made_for_you += 1;
      continue;
    }

    const plan = plans.get(job.id);
    const facts = await rawFacts(dirs.rawDir, job.id);
    let kind: HandoverKind = "answer-sheet";
    // A pasted ad with no link is stored under a `pasted:<hash>` address, which
    // is nowhere to go: it has no link, and says so.
    let applyUrl = facts.pasted ? safeApplyUrl(job.url) : job.url;
    let where = facts.pasted && applyUrl === "" ? "pasted by you, with no link" : hostOf(job.url);
    let answered: number | null = null;
    let outstanding: number | null = null;

    // The SEEK listing the autopilot would send this role through: its own, or
    // -- for a role scored under Jora or another board -- the first other
    // listing of the role whose ad is a SEEK job page (resolveSeekSource). A
    // non-SEEK role with one was offered here by its own URL while the
    // autopilot could send it through SEEK.
    //
    // A pasted role has none, whatever its link: the autopilot never sends it
    // (a local gate, pipeline/src/apply/local-gates.ts), so a pasted SEEK link
    // would otherwise be on neither list -- left off here as the autopilot's, and
    // skipped there as his to send himself.
    let seekListing: string | null = !facts.pasted && isSeekUrl(job.url) ? job.id : null;
    if (seekListing === null && !facts.pasted) {
      for (const other of others.get(job.id) ?? []) {
        if (seekJobId(await rawUrl(dirs.rawDir, other)) !== null) {
          seekListing = other;
          break;
        }
      }
    }

    const heldFor = held.get(job.id);
    if (seekListing !== null && made !== null) {
      // Made for him to send himself: the autopilot holds it whatever the
      // board says, so Quick Apply or not it is his, and listed. `where` is
      // set below, for every board.
    } else if (seekListing !== null && heldFor !== undefined) {
      // Held by the autopilot, which will not send it while the ad says what it
      // says; a person can, after doing what it asks. "I sent it" writes the
      // ledger first, and the autopilot's duplicate check reads the ledger.
      where = `SEEK, held by the autopilot: ${heldFor.replace(/^the ad sets an instruction this run cannot follow: /, "").replace(/ Apply to it by hand\.$/, "")}`;
    } else if (seekListing !== null) {
      const qa = quickApply.get(seekListing);
      // Quick Apply is the autopilot's. Unknown is left out too: offering a role
      // the autopilot may send tonight is how one gets sent twice.
      if (qa === true) {
        view.left_out.seek_quick_apply += 1;
        continue;
      }
      if (qa !== false) {
        view.left_out.seek_unknown += 1;
        continue;
      }
      where = "SEEK, then the employer's own form";
    } else if (
      plan !== undefined &&
      (plan.source === "ats-api" || plan.source === "ats-page") &&
      typeof plan.form_url === "string" &&
      plan.form_url !== ""
    ) {
      kind = "prefill";
      applyUrl = plan.form_url;
      where = hostOf(plan.form_url);
      const fields = Array.isArray(plan.fields) ? plan.fields : [];
      answered = fields.filter(hasValue).length;
      outstanding = Array.isArray(plan.unresolved) ? plan.unresolved.length : 0;
    } else {
      // A source that names the employer's own form, or an email address, is
      // linked there rather than to its listing page.
      const target = facts.applyUrl;
      if (target !== "") {
        applyUrl = target;
        where = target.startsWith("mailto:") ? "by email" : hostOf(target);
      }
      const live = liveFillUrl(applyUrl);
      if (live !== null) {
        kind = "live-fill";
        applyUrl = live;
        where = hostOf(live);
      }
    }
    if (made !== null) {
      where =
        made.state === "unreadable"
          ? "Made for you, but its record could not be read: send it yourself"
          : `Made for you on ${packDay(made.made_at)}${made.id === job.id ? "" : `, as ${made.id}`}: send it yourself`;
    }

    view.items.push({
      id: job.id,
      title: job.job_title,
      company: job.company,
      score: job.fitness_score,
      scored_by: job.scored_by ?? "",
      kind,
      apply_url: applyUrl,
      where,
      answered,
      outstanding,
      resume_path: job.resume_path,
      resume_ready: job.resume_ready,
      cover_letter_ready: job.cover_letter_ready,
      letter_written: lettersWritten.has(job.id),
      found_at: job.scraped_at ?? job.date_found ?? "",
      family: familyOf(job.job_title, job.company),
      closes_on: closingDate(job.deadline) ?? facts.closesOn,
      made_for_you: made !== null,
      early_career: isEarlyCareer(job.job_title) || facts.graduateProgramme,
    });
    if (isEarlyCareer(job.job_title) || facts.graduateProgramme) early.add(job.id);
  }

  // See "The order is the order to send them in" above. Early career next to
  // the family, as the autopilot's own order puts it when the policy prefers
  // it. Found by day, not by the second, or the closing date and the score
  // would never get a say.
  const today = now.toISOString().slice(0, 10);
  const passed = (i: HandoverItem): number => Number(i.closes_on !== null && i.closes_on < today);
  const unlettered = (i: HandoverItem): number => Number(i.score < CONFIG.coverLetterThreshold);
  const later = (i: HandoverItem): number => Number(order.preferEarlyCareer && !early.has(i.id));
  // A form the desktop app can fill before one the person copies into, ahead of
  // the family order and behind only the closing date and the letter threshold
  // (22 October 2026). Danny asked to send many more Ashby and Workable roles,
  // and the first fifteen were all answer sheets in insurance and finance; the
  // family order still decides within each kind.
  const copied = (i: HandoverItem): number => Number(i.kind === "answer-sheet");
  view.items.sort(
    (a, b) =>
      passed(a) - passed(b) ||
      unlettered(a) - unlettered(b) ||
      copied(a) - copied(b) ||
      fieldRank(a.family, order.families) - fieldRank(b.family, order.families) ||
      later(a) - later(b) ||
      b.found_at.slice(0, 10).localeCompare(a.found_at.slice(0, 10)) ||
      (a.closes_on ?? "9999").localeCompare(b.closes_on ?? "9999") ||
      b.score - a.score,
  );
  return view;
}

/**
 * Which board a hand-sent application went through, from the URL it was sent
 * at. Recorded for a person reading the ledger; the duplicate check compares
 * employer and role, which do not depend on this.
 */
export function boardOfUrl(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "employer";
  }
  if (/(^|\.)seek\.com(\.au)?$/.test(host)) return "seek";
  for (const vendor of ["greenhouse", "lever", "ashbyhq", "smartrecruiters", "myworkdayjobs", "workable"]) {
    if (host.includes(vendor)) return vendor === "ashbyhq" ? "ashby" : vendor === "myworkdayjobs" ? "workday" : vendor;
  }
  return "employer";
}

/**
 * The ledger entry for an application a person sent themselves.
 *
 * The id is the ledger's own `entryId` formula -- employer, role, board, day --
 * so pressing "I sent it" twice in a day adds one entry, and a host merging
 * copies sees one application. Mirrored from pipeline/src/apply/ledger.ts and
 * compared in server/test/ledger-keys-drift.test.ts.
 */
export function handSentEntry(
  job: Pick<DashboardJob, "id" | "company" | "job_title" | "url">,
  applyUrl: string,
  now: Date,
): LedgerEntryShape {
  const fields = {
    company_key: companyKey(job.company),
    title_key: titleKey(job.job_title),
    company: job.company,
    title: job.job_title,
    board: boardOfUrl(applyUrl || job.url),
    job_id: job.id,
    submitted_at: now.toISOString(),
    authorised_by: "operator",
    imported_from: "sent by hand, recorded with \"I sent it\" on the hand-over list",
  };
  return {
    id: [fields.company_key, fields.title_key, fields.board, fields.submitted_at.slice(0, 10)].join("|"),
    ...fields,
  };
}

export class NotOnHandoverList extends Error {}

/**
 * Record a hand-sent application: the ledger first, then the status.
 *
 * Only a role the list would offer may be marked this way, so the endpoint
 * cannot be used to write arbitrary ledger rows. Returns the job in its new
 * state.
 */
export async function markSentByHand(dirs: ProfileDirs, jobId: string, now: Date = new Date()): Promise<DashboardJob> {
  const view = await listHandovers(dirs);
  const item = view.items.find((i) => i.id === jobId);
  if (item === undefined) throw new NotOnHandoverList(`${jobId} is not on the hand-over list`);
  const job = await getDashboardJob(dirs, jobId);
  if (job === null) throw new NotOnHandoverList(`${jobId} has no evaluation`);

  // Throws LedgerUnavailable, before anything else changes.
  await appendLedgerEntries(dirs, [handSentEntry(job, item.apply_url, now)]);
  const updated = await setStatus(dirs, jobId, "Applied", now.toISOString());
  if (updated === null) throw new NotOnHandoverList(`${jobId} could not be marked Applied`);
  return updated;
}
