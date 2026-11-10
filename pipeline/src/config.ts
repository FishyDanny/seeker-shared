// Repository-wide tuning constants, read from config/seeker.json.
//
// These live in a file rather than in code because the server reads them too and
// the two are separate packages with separate rootDirs — a shared TypeScript
// module would not resolve from both. A JSON file at the repository root is the
// one place both can reach, and it keeps the thresholds tunable without a code
// change or a rebuild.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./paths.js";

/** Third-party contact lookups Seeker knows how to call. */
export type ContactProvider = "none" | "hunter";

export const CONTACT_PROVIDERS: ContactProvider[] = ["none", "hunter"];

/**
 * Where judgement comes from.
 *
 * Seeker's model work has always arrived by two different routes, and until now
 * that was implicit in which host you were standing on. Naming it makes the
 * consequence visible, because the two differ in exactly one way: whether a
 * machine with nobody at it can do the work, or whether it waits.
 *
 * - `claude-code` — a person's Claude Code session supplies judgement, running
 *   the `seek-intelligence` skill against this repository. No key, no provider,
 *   no spend. This is already how steps 3 and 3b work and it is the only way
 *   step 3b works: the model fills judgement into a fixed contract, and
 *   `write-evaluations` and `write-cover-letters` refuse a batch that does not
 *   meet it. The code stays in charge of the shape; the model supplies only the
 *   part that is judgement.
 * - `api-key` — the same skill routes still apply, and in addition an
 *   unattended host may call a provider directly for the one step that is
 *   mechanical enough to trust to it: classifying replies in the mailbox.
 * - `local-router` — the same, through an OpenAI-compatible router this install
 *   already runs, so there is no key to obtain. Added 26 August 2026 for the
 *   person who has configured nothing: the alternative for them was not a
 *   better model, it was no model. `modelRoute` already resolves to it when no
 *   key is set, so this value names what such a host was doing anyway.
 *
 * **This setting cannot make anything less careful.** Every guardrail is
 * enforced by code that runs either way, and no mode grants a model permission
 * it did not already have. `api-key` buys unattended email classification and
 * nothing else, which is worth stating plainly because a key sounds like it
 * ought to buy more.
 */
/**
 * Mirrors the list in `server/src/settings.ts`, which is what writes this
 * field. Two copies, because the pipeline does not import the server -- the
 * arrangement `blockIds` has with `parseBlocks`, and `config.drift.test.ts`
 * compares them. Drift here is silent in the worst direction: a value the
 * server writes and this rejects lands back on `api-key`, so a host would go
 * on reporting the mode somebody chose while taking a different route.
 */
export type ModelAccess = "claude-code" | "api-key" | "local-router";

export const MODEL_ACCESS_MODES: ModelAccess[] = ["claude-code", "api-key", "local-router"];

/**
 * Contact discovery settings.
 *
 * No API key lives here. A key is a secret and this file is committed, so the
 * provider reads its key from the environment (HUNTER_API_KEY) exactly as the
 * mail ingestion reads its mailbox credentials from Himalaya's own config.
 */
export interface ContactsConfig {
  provider: ContactProvider;
  /**
   * Probe candidate addresses over SMTP as well as checking MX.
   *
   * Off by default and it should usually stay off. Most residential connections
   * cannot open port 25 at all, and the two providers most Australian employers
   * use accept every recipient, so the probe's usual answer is "accept all" —
   * which is not evidence of anything. Turning it on buys a real signal only for
   * self-hosted mail servers that still reject unknown recipients.
   */
  smtpProbe: boolean;
  /**
   * How many constructed addresses to keep per named person.
   *
   * A cap rather than a completeness target: every one of these is a guess, and
   * twenty guesses in a list do not contain more truth than six, they just make
   * the two real addresses above them harder to see.
   */
  maxPatternCandidates: number;
}

export interface SeekerConfig {
  /**
   * Minimum fitness score for a role to earn a bespoke, model-written resume.
   * Below it the operator attaches a pre-written variant instead — tailoring a
   * resume to a role nobody will apply for is the single largest waste in the
   * pipeline.
   */
  tailorThreshold: number;
  /** Minimum fitness score for a role to earn a generated cover letter. */
  coverLetterThreshold: number;
  contacts: ContactsConfig;
  /** See ModelAccess. Absent means `api-key`, which is what every host did before this existed. */
  modelAccess: ModelAccess;
  /**
   * Who supplies judgement for scoring, letters and the document review. Absent
   * means whatever `modelAccess` says, so no host changes behaviour by upgrading.
   * `claude-code` leaves those three to a person's Claude Code session while
   * `modelAccess` stays `api-key` for the mailbox: Danny asked on 21 October
   * 2026 for this session and his subscription to do the judgement instead of
   * the key, and the mail labeller's few cents a day finds interviews within
   * fifteen minutes, which a session that may be closed cannot.
   *
   * It never stops `score:ai --prepare`: the same day Danny decided the key
   * prepares each role's research, resume and letter inside the daily ceiling
   * below. `judgementLeftToSession` is its one read in ai-score.ts; score.ts
   * reads it too, to write estimates rather than delegate.
   */
  judgementBy: ModelAccess;
  /**
   * The most this host may spend on new research and writing in a local day,
   * in US dollars, across every profile on it: one total that any profile may
   * use all of (Danny's decision, 22 October 2026; it was per profile until
   * then). A hard stop (`spend.ts`), not a warning: past it, the next paid
   * research or writing call is not made. Scoring, review and mail are outside
   * it. Mirrors `server/src/config.ts`; `config-drift.test.ts` compares the two
   * readers. Bounds 0 to 100, and 0 is a real ceiling: nothing new is
   * researched or written.
   */
  dailyWritingBudgetUsd: number;
  /**
   * Minutes without a Claude Code sitting after which a `judgementBy:
   * claude-code` host lets the key answer instead (`judgement-route.ts`).
   * Danny asked for thirty on 22 October 2026, so applying continues while he
   * sleeps. Absent or invalid means never: the session stays the only route.
   */
  judgementFallbackMinutes: number | null;
  /**
   * Who answers when that fallback fires: the key, or the router this install
   * runs itself (`SEEKER_FALLBACK_AI_URL`, omniroute on the Pi). Danny asked
   * on 23 October 2026 for the router to answer when his Claude subscription
   * is not, rather than the key. Absent means `api-key`, which is what the
   * fallback did from 22 October, so no host changes by upgrading.
   *
   * It narrows only the fallback. `--prepare` still writes on the key inside
   * `dailyWritingBudgetUsd`, and the review is never run on the router
   * (`reviewWaiting` refuses it), so roles the fallback cannot review stay held
   * for the session rather than being approved by a model that changes per call.
   */
  judgementFallbackTo: JudgementFallbackTo;
  /**
   * The profiles Danny's Claude subscription may answer for, through the CLI
   * (`ai/claude-cli.ts`). The subscription is his alone: a friend's profile on
   * this install must never use it, so a profile not listed never reaches the
   * route, whatever `claudeCli` says. Absent or empty means no profile. The Pi
   * sets `["danny"]` (23 October 2026). Read by `claudeCliRoute` in
   * model-route.ts, which is the one place the route is resolved.
   */
  claudeCliProfiles: string[];
  /**
   * Which steps the CLI answers, each with a model and an effort, or absent. A
   * listed step answers on the CLI before any key or router, for a listed
   * profile; an absent one keeps the route it had, except a rewrite or an
   * answer, which takes write's (`claudeCliSettingFor`). The file writes a
   * step as an alias (`"sonnet"`, no effort, as every host did before 23
   * October 2026) or as `{ "model": "haiku", "effort": "medium" }`. The Pi set
   * score `sonnet`, research `sonnet`, write `opus`, review `opus` on 23
   * October: Danny leans to quality.
   */
  claudeCli: ClaudeCliSettings;
}

/** A Claude model, by the alias the CLI's `--model` takes. */
export type ClaudeCliModel = "sonnet" | "opus" | "haiku";

export const CLAUDE_CLI_MODELS: ClaudeCliModel[] = ["sonnet", "opus", "haiku"];

/**
 * How hard the model thinks, by the level the CLI's `--effort` takes. Haiku,
 * Sonnet and Opus 5.5 take all five; thinking cannot be switched off on Haiku.
 */
export type ClaudeCliEffort = "low" | "medium" | "high" | "xhigh" | "max";

export const CLAUDE_CLI_EFFORTS: ClaudeCliEffort[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * The steps the CLI may answer: scoring, researching an employer, writing, a
 * revision the reviewer asked for (`rewrite`), the why-this-role answer
 * (`answer`), and the review. The steps choose a model and an effort only:
 * the usage record's labels and the daily ceiling's accounting are their own.
 */
export type ClaudeCliStep = "score" | "research" | "write" | "rewrite" | "answer" | "review";

export const CLAUDE_CLI_STEPS: ClaudeCliStep[] = ["score", "research", "write", "rewrite", "answer", "review"];

/** The steps that take write's setting when they have none of their own. */
const FOLLOWS_WRITE: readonly ClaudeCliStep[] = ["rewrite", "answer"];

/** One step's model, and its effort, or null for the CLI's default (then no `--effort` is passed). */
export interface ClaudeCliSetting {
  model: ClaudeCliModel;
  effort: ClaudeCliEffort | null;
}

/** Each step's setting, or absent for a step the file does not set. */
export type ClaudeCliSettings = Partial<Record<ClaudeCliStep, ClaudeCliSetting>>;

/** Who answers when the Claude Code session has been quiet past the fallback. */
export type JudgementFallbackTo = "api-key" | "local-router";

export const JUDGEMENT_FALLBACK_TARGETS: JudgementFallbackTo[] = ["api-key", "local-router"];

const DEFAULTS: SeekerConfig = {
  tailorThreshold: 60,
  coverLetterThreshold: 60,
  contacts: {
    provider: "none",
    smtpProbe: false,
    maxPatternCandidates: 6,
  },
  // Deliberately not "the safer-looking one". A host upgrading to a build that
  // understands this field must keep doing what it did last night, and every
  // host that existed before it was scanning mail with a key. Defaulting to
  // `claude-code` would silently stop that on the next deploy, and a mailbox
  // that quietly stops being read looks exactly like a mailbox with no replies
  // in it.
  modelAccess: "api-key",
  judgementBy: "api-key",
  dailyWritingBudgetUsd: 5,
  judgementFallbackMinutes: null,
  judgementFallbackTo: "api-key",
  // Nobody, and nothing: a host that has never heard of the CLI route keeps
  // every route it had.
  claudeCliProfiles: [],
  claudeCli: {},
};

/**
 * The profiles the CLI may answer for. Anything but a list is no profile, and
 * so is a blank entry: an allowlist read loosely is the subscription reaching
 * somebody it was never meant for. Mirrors `server/src/config.ts`.
 */
export function coerceClaudeCliProfiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v !== "");
}

/**
 * One step's setting: an alias, as the file wrote it before efforts existed,
 * or `{ model, effort }`. Only the three aliases are models; a model the CLI
 * does not take (a provider's name, a typo, a different case, an alias with an
 * effort glued on) is no model, so that step keeps the route it had rather than
 * failing every call. An effort outside the five levels is no effort: the step
 * still runs, at the CLI's default. Mirrors `server/src/config.ts`.
 */
export function coerceClaudeCliSetting(value: unknown): ClaudeCliSetting | null {
  if (typeof value === "string") {
    return CLAUDE_CLI_MODELS.includes(value as ClaudeCliModel) ? { model: value as ClaudeCliModel, effort: null } : null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!CLAUDE_CLI_MODELS.includes(record.model as ClaudeCliModel)) return null;
  const effort = CLAUDE_CLI_EFFORTS.includes(record.effort as ClaudeCliEffort) ? (record.effort as ClaudeCliEffort) : null;
  return { model: record.model as ClaudeCliModel, effort };
}

/**
 * Each step's setting, as the file wrote it: only the six steps count, each
 * read by `coerceClaudeCliSetting`. Nothing is filled in here; a rewrite or an
 * answer the file leaves out takes write's where the route is resolved
 * (`claudeCliSettingFor`). Mirrors `server/src/config.ts`.
 */
export function coerceClaudeCli(value: unknown): ClaudeCliSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const out: ClaudeCliSettings = {};
  for (const step of CLAUDE_CLI_STEPS) {
    const setting = coerceClaudeCliSetting(record[step]);
    if (setting !== null) out[step] = setting;
  }
  return out;
}

/**
 * The setting a step answers with: its own, or for a rewrite or an answer the
 * file leaves out, write's. Any other step with none is not the CLI's. Read by
 * `claudeCliRoute`, and mirrored by the server's coverage (`settings.ts`).
 */
export function claudeCliSettingFor(settings: ClaudeCliSettings, step: ClaudeCliStep): ClaudeCliSetting | undefined {
  return settings[step] ?? (FOLLOWS_WRITE.includes(step) ? settings.write : undefined);
}

export function coerceJudgementFallbackTo(value: unknown): JudgementFallbackTo {
  return JUDGEMENT_FALLBACK_TARGETS.includes(value as JudgementFallbackTo)
    ? (value as JudgementFallbackTo)
    : DEFAULTS.judgementFallbackTo;
}

function coerceThreshold(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < 0 || value > 100) return fallback;
  return value;
}

/**
 * A daily budget in dollars: a finite number from 0 to 100, or the default.
 * A value outside the bounds is the default rather than a clamp -- a typo of
 * 500 for 5 should not become a hundred-dollar day.
 */
export function coerceWritingBudget(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULTS.dailyWritingBudgetUsd;
  if (value < 0 || value > 100) return DEFAULTS.dailyWritingBudgetUsd;
  return value;
}

function coerceContacts(value: unknown): ContactsConfig {
  const fallback = DEFAULTS.contacts;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  const provider = CONTACT_PROVIDERS.includes(record.provider as ContactProvider)
    ? (record.provider as ContactProvider)
    : fallback.provider;
  const max =
    typeof record.maxPatternCandidates === "number" &&
    Number.isFinite(record.maxPatternCandidates) &&
    record.maxPatternCandidates >= 0
      ? Math.floor(record.maxPatternCandidates)
      : fallback.maxPatternCandidates;
  return {
    provider,
    smtpProbe: record.smtpProbe === true,
    maxPatternCandidates: max,
  };
}

export function coerceModelAccess(value: unknown): ModelAccess {
  return MODEL_ACCESS_MODES.includes(value as ModelAccess)
    ? (value as ModelAccess)
    : DEFAULTS.modelAccess;
}

function load(): SeekerConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(ROOT, "config", "seeker.json"), "utf8"));
  } catch {
    // A missing or unreadable config is not fatal — the defaults here are the
    // same values the file ships with.
    return DEFAULTS;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULTS;
  const record = raw as Record<string, unknown>;
  const modelAccess = coerceModelAccess(record.modelAccess);
  return {
    tailorThreshold: coerceThreshold(record.tailorThreshold, DEFAULTS.tailorThreshold),
    coverLetterThreshold: coerceThreshold(
      record.coverLetterThreshold,
      DEFAULTS.coverLetterThreshold,
    ),
    contacts: coerceContacts(record.contacts),
    modelAccess,
    judgementBy: MODEL_ACCESS_MODES.includes(record.judgementBy as ModelAccess)
      ? (record.judgementBy as ModelAccess)
      : modelAccess,
    dailyWritingBudgetUsd: coerceWritingBudget(record.dailyWritingBudgetUsd),
    judgementFallbackMinutes:
      typeof record.judgementFallbackMinutes === "number" &&
      Number.isFinite(record.judgementFallbackMinutes) &&
      record.judgementFallbackMinutes >= 1 &&
      record.judgementFallbackMinutes <= 7 * 24 * 60
        ? record.judgementFallbackMinutes
        : null,
    judgementFallbackTo: coerceJudgementFallbackTo(record.judgementFallbackTo),
    claudeCliProfiles: coerceClaudeCliProfiles(record.claudeCliProfiles),
    claudeCli: coerceClaudeCli(record.claudeCli),
  };
}

export const CONFIG: SeekerConfig = load();
