// "Waiting for your answer": the form questions holding prepared applications
// back, on the To do page and in the 6 pm email, and the one write that lets
// the person answer a fact the record lacks.
//
// Danny, 29 October 2026: "hold them and email me at end of day then I will
// give you an answer". The design is
// docs/superpowers/specs/2026-10-30-waiting-for-your-answer-design.md. Before
// this, a role refused at the form waited seven days under the honesty memory
// (pipeline/src/apply/honesty-memory.ts) until a Claude session happened to
// read the run log and ask him.
//
// ## Built from the autopilot's own run records, and nothing else
//
// `skipped_honesty` outcomes in `sync/<slug>/apply-runs/autopilot-*.json`,
// whose refusals carry the form's question, and since 9 November 2026 the
// plan field's `answer_key` and `blocked_by`. The newest outcome per role
// decides whether it is still held: a role sent, moved or stopped by another
// gate since is not waiting on a question. Nothing reads a log and no model is
// asked anything: which kind an item is comes from those two fields, the
// answer bank and the policy, never from a reading of the question.
//
// The window is the honesty memory's seven days, dated from the read itself
// (`refused_at`), as the memory dates it. The memory also keys on a digest of
// USER.md, the answers file and the matching rules, which this cannot compute
// (it hashes pipeline source). So the list clears by the record instead: a
// fact item leaves once the bank reads its key as answered, and a motivation
// item once its line is in USER.md. Writing USER.md changes the digest, so the
// next cycle reads every held form again; nothing else is triggered.
//
// ## Kinds
//
// - `fact`: `answer_unanswered`, with a key the bank reads from a USER.md
//   label. Offered for an answer, with no draft: a fact about him he did not
//   state would be an invented one.
// - `motivation`: a family the policy's `onlyFamilies` names with no
//   `Motivation, for <family> roles:` line. Decided from the policy and the
//   profile alone. The roles shown beside it are an approximation (held roles
//   of that family refused on a "why ..." question held for him), because
//   telling the motivation question apart exactly needs the pipeline's
//   `isWhyThisRoleQuestion`, which this does not copy. The count never decides
//   whether the item exists. Drafts are deferred (the design's drafts writer),
//   so `draft` is null.
// - `no_rule`: `no_matching_answer`, no key, a key USER.md has no label for,
//   or a refusal recorded before the fields existed. For whoever maintains the
//   rules; nothing is asked of him.
// - `operator_only`: declarations, consents, criminal history, referees,
//   self-identification. Listed under "only you can answer this, on the form
//   itself", never offered for an answer.
// - `withheld` and `no_option`: two reasons the design did not name. A key
//   USER.md deliberately holds back (a salary band) is typed on the role's
//   application panel, never written into USER.md; a recorded answer none of
//   the form's choices carry needs somebody to pick. Neither is offered here.
//
// The years-gate and level refusals (`years_gate_beyond_record`,
// `role_years_under_one`, `seniority_overstatement`) are targeting, not
// questions, and are left off, as is `empty_plan`.
//
// ## The write
//
// `answerAwaiting` writes only an item the list offers at that moment, as "I
// sent it" marks only a role the hand-over list offers, so the route cannot
// write an arbitrary line. It goes through `setOperatorEntry`, which changes
// only the Operator Profile and refuses the write if any line outside it
// moved. A fact line is
//
//   - <the bank's USER.md label>: **<value>** Supplied by <name> on <date>, answering "<question>".
//
// matching the lines already there, and a motivation line is
// `- Motivation, for <family> roles: <text>`. An existing line is replaced
// only where it holds nothing but a [PLACEHOLDER]; any other existing line is
// his own words and is changed on the Settings page, beside its notes.
// Approval happens on the dashboard and nowhere else: the email lists and
// links, and the route refuses an access token.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { acquireLock } from "./file-lock.js";
import { readEntries, setOperatorEntry, sotPath, type OperatorEntryLines } from "./operator-profile.js";
import type { ProfileDirs } from "./profiles.js";
import { FAMILY_IDS, familyOf, type RoleFamilyId } from "./role-family.js";

/** Mirrors `HONESTY_MEMORY_DAYS` in pipeline/src/apply/honesty-memory.ts; held there by test. */
export const HONESTY_MEMORY_DAYS = 7;

const ZONE = "Australia/Sydney";

/** The bank's answer to one key, as `apply.ts --answers` reports it. Only what the list reads. */
export interface BankAnswer {
  key: string;
  state: "answered" | "unanswered" | "withheld";
  source: "source-of-truth" | "operator";
  source_label?: string;
}

/** One refusal, as the run record holds it. */
export interface RecordedRefusal {
  code?: unknown;
  question?: unknown;
  options?: unknown;
  answer_key?: unknown;
  blocked_by?: unknown;
}

/** One outcome row of an autopilot run report, as far as this reads it. */
export interface RecordedOutcome {
  job_id?: unknown;
  company?: unknown;
  title?: unknown;
  outcome?: unknown;
  refusals?: unknown;
  refused_at?: unknown;
}

export interface RecordedRun {
  started_at?: unknown;
  outcomes?: unknown;
}

export type AwaitingKind = "fact" | "motivation" | "no_rule" | "operator_only" | "withheld" | "no_option";

export interface HeldRole {
  job_id: string;
  company: string;
  title: string;
  /** When the form was read and refused. */
  refused_at: string;
}

export interface AwaitingItem {
  /** The normalised question, or `motivation:<family>`. What the POST names. */
  question_key: string;
  kind: AwaitingKind;
  /** The form's own words, from the newest refusal. A motivation item names its family instead. */
  question: string;
  /** Roles it holds, newest first. */
  roles: HeldRole[];
  count: number;
  /** Distinct employers among the roles, in the roles' order. */
  employers: string[];
  /** The newest refusal's time; empty for a motivation item no role is recorded against. */
  latest_at: string;
  answer_key: string | null;
  /** The USER.md label an answer is written under: fact and motivation items only. */
  label: string | null;
  /** Whether `POST /api/todo/answers` will write this item now. */
  offered: boolean;
  /** Why an item of an answerable kind is not offered. */
  not_offered_reason?: string;
  /** The form's choices, for a `no_option` item. */
  options?: string[];
  /** A motivation item's family. */
  family?: string;
  /** A drafted line he may approve. Always null: the drafts writer is deferred. */
  draft?: string | null;
}

export interface AwaitingView {
  /** `never`: no run records at all. `unreadable`: the run directory could not be listed. */
  state: "read" | "never" | "unreadable";
  window_days: number;
  /** Whether the answer bank could be read; without it no fact is offered. */
  bank: "read" | "unavailable" | "not_needed";
  /** Fact and motivation items: these ask for an answer. */
  answer: AwaitingItem[];
  /** Only he can answer these, on the form itself. */
  on_the_form: AwaitingItem[];
  /** Withheld keys and unmatched choices: answered somewhere other than here. */
  elsewhere: AwaitingItem[];
  /** No rule covers these yet. Nothing is asked of him. */
  no_rule: AwaitingItem[];
  /** Run reports that would not parse, skipped and counted. */
  unreadable_runs: number;
}

export interface AwaitingInput {
  runs: RecordedRun[];
  /** The bank's answers by key, or null when it could not be read. */
  bank: ReadonlyMap<string, BankAnswer> | null;
  /** The policy's `onlyFamilies`, in its order. */
  onlyFamilies: readonly string[];
  /** The Operator Profile's entries. */
  entries: readonly OperatorEntryLines[];
  now: Date;
  unreadableRuns?: number;
  /** False when the run directory does not exist. */
  runsRead?: boolean;
  /** False when no held refusal needed the bank, so none was read and `bank` is an empty stand-in. */
  bankNeeded?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function time(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * The grouping key for a question: case, typographic quotes, white space, a
 * trailing "(required)" and trailing punctuation ignored. A key, not a
 * rewording: the form's own words are what is shown.
 */
export function questionKey(question: string): string {
  let q = question.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  for (let previous = ""; previous !== q; ) {
    previous = q;
    q = q.replace(/\(\s*required\s*\)\s*$/, "").replace(/[\s*:?.!]+$/, "").trim();
  }
  return q;
}

// ---------------------------------------------------------- motivation lines

/**
 * Each family's label, copied from `FAMILIES` in pipeline/src/role-families.ts
 * for one purpose: a motivation label may name a family by a word of it
 * ("actuarial" reaches insurance), as `familyNamed` in letter-facts.ts reads
 * it. server/test/awaiting-answers-drift.test.ts holds both to the pipeline.
 */
export const FAMILY_LABELS: Readonly<Record<RoleFamilyId, string>> = {
  insurance: "Insurance & actuarial",
  finance: "Finance, banking & investment",
  data: "Data, analytics & machine learning",
  software: "Software engineering",
  client: "Sales & client service",
  operations: "Operations, retail & administration",
};

/** Mirrors `familyNamed` in pipeline/src/letter-facts.ts. */
export function familyNamed(key: string): RoleFamilyId | null {
  const k = key.trim().toLowerCase().replace(/[^a-z ]/g, "").trim();
  if (k === "") return null;
  for (const id of FAMILY_IDS) {
    if (id === k || new RegExp(`(?:^|[^a-z])${k}(?:$|[^a-z])`).test(FAMILY_LABELS[id].toLowerCase())) return id;
  }
  return null;
}

const MOTIVATION_LABEL = /^motivation,?\s+for\s+(.+?)\s+roles?$/i;
const PLACEHOLDER = /\[[A-Z0-9_ ]{3,}\]/;
const PROVENANCE = /(?:^|(?<=[.!?])\s+)(?:Supplied|Decided|Added|Recorded|Confirmed|Written|Inferred)\s+(?:by|on|at)\b[\s\S]*$/;

/**
 * The families with a recorded motivation line. Mirrors the keys of
 * `motivationLines` in pipeline/src/letter-facts.ts (an empty or placeholder
 * line records nothing); the drift test runs both over the same files.
 */
export function recordedMotivationFamilies(entries: readonly OperatorEntryLines[]): Set<RoleFamilyId> {
  const out = new Set<RoleFamilyId>();
  for (const entry of entries) {
    const m = MOTIVATION_LABEL.exec(entry.label.trim());
    if (m === null) continue;
    const family = familyNamed(m[1] ?? "");
    const text = [entry.value, ...entry.continuations].join(" ");
    const value = text.replace(PROVENANCE, "").replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    if (family !== null && value !== "" && !PLACEHOLDER.test(value)) out.add(family);
  }
  return out;
}

/** A "why ..." question: the approximation used only to show which held roles a motivation line could reach. */
const WHY_QUESTION = /^(?:why\s+(?:do|are|did|would|have)\s+you|what\s+(?:interests|attracts|draws|motivates|excites)\s+you)\b/;

// ------------------------------------------------------------------- builder

interface Held {
  outcome: RecordedOutcome;
  refusedAt: string;
}

/** The newest outcome per role, kept only where it is a refusal at the form inside the window. */
function heldRoles(runs: readonly RecordedRun[], now: Date): Held[] {
  const since = now.getTime() - HONESTY_MEMORY_DAYS * 86_400_000;
  const newest = new Map<string, { at: number; held: Held | null }>();
  for (const run of runs) {
    const started = str(run.started_at);
    if (!Array.isArray(run.outcomes)) continue;
    for (const raw of run.outcomes) {
      if (!isRecord(raw)) continue;
      const o = raw as RecordedOutcome;
      const id = str(o.job_id);
      if (id === "") continue;
      // A remembered skip carries the original read's time; any other outcome
      // happened when its run started.
      const refusedAt = str(o.refused_at) || started;
      const at = time(o.outcome === "skipped_honesty" ? refusedAt : started);
      const seen = time(started);
      const previous = newest.get(id);
      // Ordered by when the run saw it, so a later run's outcome wins.
      if (previous !== undefined && previous.at > seen) continue;
      newest.set(id, {
        at: seen,
        held: o.outcome === "skipped_honesty" && at >= since ? { outcome: o, refusedAt } : null,
      });
    }
  }
  return [...newest.values()].map((v) => v.held).filter((h): h is Held => h !== null);
}

interface Group {
  key: string;
  kind: AwaitingKind;
  question: string;
  latest: number;
  latestAt: string;
  answerKey: string | null;
  options?: string[];
  roles: Map<string, HeldRole>;
}

function kindOf(refusal: RecordedRefusal, bank: ReadonlyMap<string, BankAnswer> | null): AwaitingKind | "answered" {
  const blocked = str(refusal.blocked_by);
  const key = typeof refusal.answer_key === "string" && refusal.answer_key !== "" ? refusal.answer_key : null;
  if (blocked === "operator_only") return "operator_only";
  if (blocked === "answer_withheld") return "withheld";
  if (blocked === "no_matching_option") return "no_option";
  if (blocked === "answer_unanswered" && key !== null) {
    if (bank === null) return "fact";
    const answer = bank.get(key);
    if (answer === undefined) return "no_rule";
    if (answer.state === "answered") return "answered";
    if (answer.state === "withheld" || answer.source === "operator") return "withheld";
    return answer.source_label === undefined || answer.source_label === "" ? "no_rule" : "fact";
  }
  return "no_rule";
}

function byNewest(a: { latest_at: string }, b: { latest_at: string }): number {
  return time(b.latest_at) - time(a.latest_at);
}

/** The list, from records already read. Pure. */
export function buildAwaitingAnswers(input: AwaitingInput): AwaitingView {
  const held = heldRoles(input.runs, input.now);
  const recorded = recordedMotivationFamilies(input.entries);
  const missing = new Set<string>(input.onlyFamilies.filter((f) => (FAMILY_IDS as readonly string[]).includes(f) && !recorded.has(f as RoleFamilyId)));
  const motivationRoles = new Map<string, Map<string, HeldRole>>();
  const groups = new Map<string, Group>();

  for (const { outcome, refusedAt } of held) {
    const role: HeldRole = {
      job_id: str(outcome.job_id),
      company: str(outcome.company),
      title: str(outcome.title),
      refused_at: refusedAt,
    };
    const family = familyOf(role.title, role.company);
    const refusals = Array.isArray(outcome.refusals) ? outcome.refusals : [];
    for (const raw of refusals) {
      if (!isRecord(raw)) continue;
      const refusal = raw as RecordedRefusal;
      const code = str(refusal.code);
      // Only a question left unanswered. The targeting codes and an empty plan
      // are not questions, and are left off.
      if (code !== "unresolved_field") continue;
      const question = str(refusal.question).trim();
      if (question === "") continue;
      const key = questionKey(question);
      const kind = kindOf(refusal, input.bank);
      if (kind === "answered") continue;
      if (kind === "operator_only" && family !== null && missing.has(family) && WHY_QUESTION.test(key)) {
        const roles = motivationRoles.get(family) ?? new Map<string, HeldRole>();
        roles.set(role.job_id, role);
        motivationRoles.set(family, roles);
        continue;
      }
      const t = time(refusedAt);
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, {
          key,
          kind,
          question,
          latest: t,
          latestAt: refusedAt,
          answerKey: typeof refusal.answer_key === "string" && refusal.answer_key !== "" ? refusal.answer_key : null,
          ...(Array.isArray(refusal.options) ? { options: refusal.options.filter((o): o is string => typeof o === "string") } : {}),
          roles: new Map([[role.job_id, role]]),
        });
        continue;
      }
      group.roles.set(role.job_id, role);
      // The newest refusal decides the group's kind and words, so a record
      // written before the fields existed does not outweigh one written after.
      if (t > group.latest) {
        group.latest = t;
        group.latestAt = refusedAt;
        group.kind = kind;
        group.question = question;
        group.answerKey = typeof refusal.answer_key === "string" && refusal.answer_key !== "" ? refusal.answer_key : null;
        if (Array.isArray(refusal.options)) group.options = refusal.options.filter((o): o is string => typeof o === "string");
      }
    }
  }

  const answer: AwaitingItem[] = [];
  const onTheForm: AwaitingItem[] = [];
  const elsewhere: AwaitingItem[] = [];
  const noRule: AwaitingItem[] = [];

  for (const g of groups.values()) {
    const roles = [...g.roles.values()].sort(byRefusal);
    const item: AwaitingItem = {
      question_key: g.key,
      kind: g.kind,
      question: g.question,
      roles,
      count: roles.length,
      employers: distinctEmployers(roles),
      latest_at: g.latestAt,
      answer_key: g.answerKey,
      label: null,
      offered: false,
      ...(g.kind === "no_option" && g.options !== undefined ? { options: g.options } : {}),
    };
    if (g.kind === "fact") {
      const label = g.answerKey === null ? undefined : input.bank?.get(g.answerKey)?.source_label;
      if (label === undefined || label === "") {
        item.not_offered_reason = "The answer bank could not be read on this host, so the USER.md line this answers is not known.";
      } else {
        item.label = label;
        if (existingLineAllows(input.entries, label)) item.offered = true;
        else {
          item.not_offered_reason = `USER.md already has a "${label}" line in your own words. Change it on the Settings page, where its notes are shown beside it.`;
        }
      }
      answer.push(item);
    } else if (g.kind === "operator_only") onTheForm.push(item);
    else if (g.kind === "withheld" || g.kind === "no_option") elsewhere.push(item);
    else noRule.push(item);
  }

  // A family the policy sends with no reason recorded, in the policy's order.
  for (const family of input.onlyFamilies) {
    if (!missing.has(family)) continue;
    const roles = [...(motivationRoles.get(family)?.values() ?? [])].sort(byRefusal);
    const label = `Motivation, for ${family} roles`;
    const allowed = existingLineAllows(input.entries, label);
    answer.push({
      question_key: `motivation:${family}`,
      kind: "motivation",
      question: `Why you want ${family} roles`,
      roles,
      count: roles.length,
      employers: distinctEmployers(roles),
      latest_at: roles[0]?.refused_at ?? "",
      answer_key: null,
      label,
      offered: allowed,
      ...(allowed ? {} : { not_offered_reason: `USER.md already has a "${label}" line. Change it on the Settings page.` }),
      family,
      draft: null,
    });
  }

  // Missing motivation lines first, then the facts, each newest first.
  answer.sort((a, b) => (a.kind === b.kind ? byNewest(a, b) : a.kind === "motivation" ? -1 : 1));
  for (const list of [onTheForm, elsewhere, noRule]) list.sort(byNewest);

  return {
    state: input.runsRead === false ? "never" : "read",
    window_days: HONESTY_MEMORY_DAYS,
    bank: input.bank === null ? "unavailable" : input.bankNeeded === false ? "not_needed" : "read",
    answer,
    on_the_form: onTheForm,
    elsewhere,
    no_rule: noRule,
    unreadable_runs: input.unreadableRuns ?? 0,
  };
}

function byRefusal(a: HeldRole, b: HeldRole): number {
  return time(b.refused_at) - time(a.refused_at);
}

function distinctEmployers(roles: readonly HeldRole[]): string[] {
  const out: string[] = [];
  for (const r of roles) if (r.company !== "" && !out.includes(r.company)) out.push(r.company);
  return out;
}

// -------------------------------------------------------------------- loader

/** What the loader needs from outside, replaceable in tests so none spawns the pipeline. */
export interface AwaitingDeps {
  /** The bank's answers. Throws where the pipeline is not installed. */
  readBank: (dirs: ProfileDirs) => Promise<{ answers: BankAnswer[] }>;
  readOnlyFamilies: (slug: string) => Promise<readonly string[]>;
}

async function defaultDeps(): Promise<AwaitingDeps> {
  const [{ readBank }, { readPolicySettings }] = await Promise.all([import("./apply.js"), import("./settings.js")]);
  return {
    readBank: async (dirs) => {
      const bank = await readBank(dirs);
      return { answers: bank.answers.map((a) => ({ key: a.key, state: a.state, source: a.source, ...(a.source_label === undefined ? {} : { source_label: a.source_label }) })) };
    },
    readOnlyFamilies: async (slug) => (await readPolicySettings(slug)).onlyFamilies,
  };
}

/** The run reports that can hold a refusal inside the window, by their file names, with a day's slack for the zone. */
async function readRuns(dir: string, now: Date): Promise<{ runs: RecordedRun[]; unreadable: number; read: boolean }> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { runs: [], unreadable: 0, read: false };
    throw err;
  }
  const earliest = new Date(now.getTime() - (HONESTY_MEMORY_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const runs: RecordedRun[] = [];
  let unreadable = 0;
  for (const name of names.filter((n) => n.startsWith("autopilot-") && n.endsWith(".json")).sort()) {
    const day = /^autopilot-(\d{4}-\d{2}-\d{2})/.exec(name)?.[1];
    if (day !== undefined && day < earliest) continue;
    try {
      const parsed: unknown = JSON.parse(await readFile(join(dir, name), "utf8"));
      if (isRecord(parsed)) runs.push(parsed as RecordedRun);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { runs, unreadable, read: true };
}

/** Whether any held refusal needs the bank to be classified. */
function needsBank(runs: readonly RecordedRun[], now: Date): boolean {
  return heldRoles(runs, now).some(({ outcome }) =>
    (Array.isArray(outcome.refusals) ? outcome.refusals : []).some(
      (r) => isRecord(r) && r.code === "unresolved_field" && (r.blocked_by === "answer_unanswered" || r.blocked_by === "answer_withheld"),
    ),
  );
}

/** The view when the run records could not be read: said, never drawn as an empty list. */
export function awaitingUnreadable(): AwaitingView {
  return { state: "unreadable", window_days: HONESTY_MEMORY_DAYS, bank: "not_needed", answer: [], on_the_form: [], elsewhere: [], no_rule: [], unreadable_runs: 0 };
}

/** The list for one profile. The bank is read only when a held refusal needs it, so a quiet week spawns nothing. */
export async function loadAwaitingAnswers(dirs: ProfileDirs, now: Date = new Date(), deps?: AwaitingDeps): Promise<AwaitingView> {
  const use = deps ?? (await defaultDeps());
  const { runs, unreadable, read } = await readRuns(join(dirs.syncRoot, "apply-runs"), now);
  let entries: OperatorEntryLines[] = [];
  try {
    entries = readEntries(await readFile(sotPath(dirs.slug), "utf8"));
  } catch {
    entries = [];
  }
  let onlyFamilies: readonly string[] = [];
  try {
    onlyFamilies = await use.readOnlyFamilies(dirs.slug);
  } catch (err) {
    console.error(`[awaiting] the policy for ${dirs.slug} could not be read:`, err);
  }
  const bankNeeded = needsBank(runs, now);
  let bank: Map<string, BankAnswer> | null = new Map();
  if (bankNeeded) {
    try {
      bank = new Map((await use.readBank(dirs)).answers.map((a) => [a.key, a]));
    } catch (err) {
      bank = null;
      console.error(`[awaiting] the answer bank for ${dirs.slug} could not be read:`, err instanceof Error ? err.message : err);
    }
  }
  return buildAwaitingAnswers({ runs, bank, onlyFamilies, entries, now, unreadableRuns: unreadable, runsRead: read, bankNeeded });
}

// --------------------------------------------------------------------- write

/** A request refused on its merits: 400, with the reason. */
export class AwaitingRequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
  }
}

export interface AwaitingAnswerBody {
  question_key: string;
  value: string;
}

/** The request body, checked: two strings, nothing else. */
export function parseAnswerBody(body: unknown): AwaitingAnswerBody {
  if (!isRecord(body)) throw new AwaitingRequestError("Send a question_key and a value.");
  const extra = Object.keys(body).filter((k) => k !== "question_key" && k !== "value");
  if (extra.length > 0) throw new AwaitingRequestError(`Unknown field${extra.length === 1 ? "" : "s"}: ${extra.join(", ")}.`);
  if (typeof body.question_key !== "string" || body.question_key.trim() === "" || body.question_key.length > 400) {
    throw new AwaitingRequestError("question_key must name an item on the list.");
  }
  if (typeof body.value !== "string") throw new AwaitingRequestError("value must be text.");
  return { question_key: body.question_key, value: body.value };
}

/** "9 November 2026", in Sydney. */
function longDate(now: Date): string {
  return now.toLocaleDateString("en-AU", { timeZone: ZONE, day: "numeric", month: "long", year: "numeric" });
}

/** Who supplied it, as the existing lines name him: the preferred name, else the first word of the name. */
function supplier(entries: readonly OperatorEntryLines[]): string {
  const find = (label: string): string => {
    const e = entries.find((x) => x.label.toLowerCase() === label.toLowerCase());
    return e === undefined ? "" : e.value.replace(/\*\*/g, "").replace(/\s*Supplied\b[\s\S]*$/, "").replace(/[.\s]+$/, "").trim();
  };
  const preferred = find("Preferred name");
  if (preferred !== "" && !PLACEHOLDER.test(preferred)) return preferred.split(/\s+/)[0] ?? preferred;
  const name = find("Name");
  if (name !== "" && !PLACEHOLDER.test(name)) return name.split(/\s+/)[0] ?? name;
  return "the operator";
}

/** The form's question as it is quoted in the line: one line, no double quotes or brackets, bounded. */
export function quotedQuestion(question: string): string {
  // The question is the employer's text, and it is written into USER.md. So
  // nothing in it may read as markup there: no bold or code span (a second
  // `**...**` could be read as the answer), no bracketed placeholder, no list
  // or heading marker, no HTML. Only printable characters survive.
  const one = question
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/"/g, "'")
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/[*`_~<>|#\\]/g, "")
    .trim();
  return one.length > 200 ? `${one.slice(0, 199).trimEnd()}…` : one;
}

/** A finished fact line holds exactly one bold span, the answer, or it is not written. */
export function oneBoldSpan(line: string): boolean {
  return (line.match(/\*\*/g) ?? []).length === 2 && /^\*\*[^*]+\*\* /.test(line);
}

/** The value he typed, checked. Never tidied beyond trimming: it is his claim. */
function checkedValue(raw: string, kind: "fact" | "motivation"): string {
  const value = raw.trim();
  if (value === "") throw new AwaitingRequestError("An empty answer would read as an established answer of nothing. Type the answer, or leave the item.");
  if (/[\r\n]/.test(value)) throw new AwaitingRequestError("One answer is one line: take out the line break.");
  if (value.includes("*")) throw new AwaitingRequestError("An answer may not contain an asterisk: USER.md marks the answer with them.");
  if (PLACEHOLDER.test(value)) throw new AwaitingRequestError("That reads as a placeholder, which is how USER.md says a fact is not settled.");
  const limit = kind === "fact" ? 300 : 600;
  if (value.length > limit) throw new AwaitingRequestError(`An answer longer than ${limit} characters is almost certainly a mistake.`);
  return value;
}

/** An existing line may be replaced only where it holds nothing but a placeholder. */
function existingLineAllows(entries: readonly OperatorEntryLines[], label: string): boolean {
  const existing = entries.find((e) => e.label.toLowerCase() === label.toLowerCase());
  if (existing === undefined) return true;
  return /^\[[A-Z0-9_ ]{3,}\]\.?$/.test(existing.value.trim());
}

export interface AnswerWritten {
  question_key: string;
  label: string;
  /** The whole bullet as written. */
  line: string;
  /**
   * Whether the bank now reads the key as answered: null where it could not be
   * read or the item has no key (a motivation line). False means the line
   * landed and the bank still does not read it, which the page says.
   */
  answered: boolean | null;
}

/**
 * Write the answer to one item the list offers now, through `setOperatorEntry`.
 * Under a lock, so two approvals of the same item cannot both write: the
 * second finds the line already there and is refused.
 */
export async function answerAwaiting(
  dirs: ProfileDirs,
  body: unknown,
  now: Date = new Date(),
  deps?: AwaitingDeps,
): Promise<AnswerWritten> {
  const request = parseAnswerBody(body);
  const use = deps ?? (await defaultDeps());
  const lock = await acquireLock(join(dirs.syncRoot, ".todo-answers.lock"), {
    staleAfterMs: 30_000,
    holder: `server:${process.pid}`,
    waitMs: 3_000,
  });
  try {
    const view = await loadAwaitingAnswers(dirs, now, use);
    const item = view.answer.find((i) => i.question_key === request.question_key);
    if (item === undefined) {
      const elsewhere = [...view.on_the_form, ...view.elsewhere, ...view.no_rule].find((i) => i.question_key === request.question_key);
      throw new AwaitingRequestError(
        elsewhere === undefined
          ? "That question is not waiting for an answer now. The list may have changed: reload it."
          : "That question is not answered from here. The list says where it is answered.",
        409,
      );
    }
    if (!item.offered || item.label === null || (item.kind !== "fact" && item.kind !== "motivation")) {
      throw new AwaitingRequestError(item.not_offered_reason ?? "That item cannot be answered from here now.", 409);
    }
    const kind = item.kind;
    const value = checkedValue(request.value, kind);
    // The list was built from this file under the lock, so its offer stands:
    // an existing line in his own words already made the item not offered.
    const entries = readEntries(await readFile(sotPath(dirs.slug), "utf8"));
    const written =
      kind === "fact"
        ? `**${value}** Supplied by ${supplier(entries)} on ${longDate(now)}, answering "${quotedQuestion(item.question)}".`
        : value;
    if (kind === "fact" && !oneBoldSpan(written)) {
      throw new AwaitingRequestError("That answer could not be written as one clear line. Record it on the Settings page instead.");
    }
    await setOperatorEntry(dirs.slug, { label: item.label, value: written });

    let answered: boolean | null = null;
    if (kind === "fact" && item.answer_key !== null) {
      try {
        answered = (await use.readBank(dirs)).answers.find((a) => a.key === item.answer_key)?.state === "answered";
      } catch {
        answered = null;
      }
    }
    return { question_key: item.question_key, label: item.label, line: `- ${item.label}: ${written}`, answered };
  } finally {
    await lock.release();
  }
}

// --------------------------------------------------------------------- email

/**
 * The 6 pm email's section: each question asking for an answer with its count,
 * one line each, then the rest as counts. Quotes are the form's own words;
 * nothing in it is an action, and the email's one link is the dashboard's,
 * given at its foot. Empty when nothing is waiting, so a quiet week adds no
 * heading.
 */
export function awaitingDigestLines(view: AwaitingView): string[] {
  if (view.state === "unreadable") {
    return ["  The record of which form questions are holding applications back could not be read."];
  }
  const lines: string[] = [];
  for (const item of view.answer) {
    const roles = item.count === 0 ? "no held role recorded yet" : `${item.count} role${item.count === 1 ? "" : "s"}${item.employers.length > 0 ? `: ${item.employers.slice(0, 3).join(", ")}${item.employers.length > 3 ? ", ..." : ""}` : ""}`;
    lines.push(
      item.kind === "motivation"
        ? `    No reason recorded for wanting ${item.family ?? ""} roles (${roles})`
        : `    "${item.question}" (${roles})`,
    );
  }
  const counted = (n: number, what: string): void => {
    if (n > 0) lines.push(`    ${n} question${n === 1 ? "" : "s"} ${what}.`);
  };
  counted(view.on_the_form.length, "only you can answer, on the form itself");
  counted(view.elsewhere.length, "answered on the role's application panel, not here");
  counted(view.no_rule.length, "Seeker has no rule for yet; nothing is needed from you");
  if (lines.length === 0) return [];
  return [
    "  Waiting for your answer (applications held at the form; answer them on the To do page)",
    ...lines,
  ];
}
