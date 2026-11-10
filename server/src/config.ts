// Repository-wide tuning constants, read from config/seeker.json.
//
// The same file pipeline/src/config.ts reads. It is duplicated as a loader rather
// than shared as a module because the two are separate packages with separate
// rootDirs; the values themselves are not duplicated, which is the part that
// would drift.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./profiles.js";

/** Third-party contact lookups Seeker knows how to call. */
export type ContactProvider = "none" | "hunter";

export const CONTACT_PROVIDERS: ContactProvider[] = ["none", "hunter"];

/**
 * Contact discovery settings. The server only reports these to the dashboard so
 * the panel can explain what will and will not run; the pipeline does the work.
 */
export interface ContactsConfig {
  provider: ContactProvider;
  smtpProbe: boolean;
  maxPatternCandidates: number;
}

export interface SeekerConfig {
  /** Minimum fitness score for a role to earn a bespoke, model-written resume. */
  tailorThreshold: number;
  /** Minimum fitness score for a role to earn a generated cover letter. */
  coverLetterThreshold: number;
  contacts: ContactsConfig;
  /**
   * The most this host may spend on new research and writing in a local day,
   * in US dollars, across every profile on it (one total since 22 October
   * 2026). The pipeline enforces it (`pipeline/src/spend.ts`); the server only
   * reports it. Mirrors `pipeline/src/config.ts`, and
   * `test/config-drift.test.ts` compares the two readers. Bounds 0 to 100.
   */
  dailyWritingBudgetUsd: number;
}

const DEFAULTS: SeekerConfig = {
  tailorThreshold: 60,
  coverLetterThreshold: 60,
  contacts: {
    provider: "none",
    smtpProbe: false,
    maxPatternCandidates: 6,
  },
  dailyWritingBudgetUsd: 5,
};

/** A Claude model, by the alias the CLI takes. Mirrors `pipeline/src/config.ts`. */
export type ClaudeCliModel = "sonnet" | "opus" | "haiku";

export const CLAUDE_CLI_MODELS: ClaudeCliModel[] = ["sonnet", "opus", "haiku"];

/** How hard the model thinks, by the level the CLI's `--effort` takes. Mirrors `pipeline/src/config.ts`. */
export type ClaudeCliEffort = "low" | "medium" | "high" | "xhigh" | "max";

export const CLAUDE_CLI_EFFORTS: ClaudeCliEffort[] = ["low", "medium", "high", "xhigh", "max"];

/** The steps Danny's Claude subscription may answer. Mirrors `pipeline/src/config.ts`. */
export type ClaudeCliStep = "score" | "research" | "write" | "rewrite" | "answer" | "review";

export const CLAUDE_CLI_STEPS: ClaudeCliStep[] = ["score", "research", "write", "rewrite", "answer", "review"];

/** The steps that take write's setting when they have none of their own. */
const FOLLOWS_WRITE: readonly ClaudeCliStep[] = ["rewrite", "answer"];

/** One step's model, and its effort or null for the CLI's default. Mirrors `pipeline/src/config.ts`. */
export interface ClaudeCliSetting {
  model: ClaudeCliModel;
  effort: ClaudeCliEffort | null;
}

export type ClaudeCliSettings = Partial<Record<ClaudeCliStep, ClaudeCliSetting>>;

/**
 * `claudeCliProfiles`: the profiles the subscription may answer for. Anything
 * but a list is nobody, and so is a blank entry. Mirrors the pipeline's reader,
 * which resolves the route; `test/config-drift.test.ts` compares the two.
 */
export function coerceClaudeCliProfiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v !== "");
}

/**
 * One step: an alias, or `{ model, effort }`. Only the three aliases are
 * models, and only the five levels are efforts; an effort that is not one is
 * no effort. Mirrors the pipeline's reader.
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

/** `claudeCli`: each step's setting, as the file wrote it. Mirrors the pipeline's reader. */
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

/** A step's setting: its own, or for a rewrite or an answer with none, write's. Mirrors the pipeline's. */
export function claudeCliSettingFor(settings: ClaudeCliSettings, step: ClaudeCliStep): ClaudeCliSetting | undefined {
  return settings[step] ?? (FOLLOWS_WRITE.includes(step) ? settings.write : undefined);
}

function coerceThreshold(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < 0 || value > 100) return fallback;
  return value;
}

/**
 * A daily budget in dollars: a finite number from 0 to 100, or the default.
 * A value outside the bounds is the default rather than a clamp.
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

function load(): SeekerConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(ROOT, "config", "seeker.json"), "utf8"));
  } catch {
    return DEFAULTS;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULTS;
  const record = raw as Record<string, unknown>;
  return {
    tailorThreshold: coerceThreshold(record.tailorThreshold, DEFAULTS.tailorThreshold),
    coverLetterThreshold: coerceThreshold(
      record.coverLetterThreshold,
      DEFAULTS.coverLetterThreshold,
    ),
    contacts: coerceContacts(record.contacts),
    dailyWritingBudgetUsd: coerceWritingBudget(record.dailyWritingBudgetUsd),
  };
}

export const CONFIG: SeekerConfig = load();
