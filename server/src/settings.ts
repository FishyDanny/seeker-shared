// The three settings that are not about a role: how aggressively to apply, which
// API key to use, and whether the SEEK session is alive.
//
// ## The policy editor cannot make the policy less safe
//
// `config/auto-apply-policy.json` is the operator's standing instruction, and
// CLAUDE.md's guarantee about it is precise: "every field in it can only ever
// STOP an application — there is no setting that causes one to be sent that
// would not otherwise have been." An editor must not weaken that, so this writes
// only the fields the policy already has, through the same numeric bounds the
// pipeline's loader applies. There is no field it can introduce.
//
// Turning `enabled` on is the exception that is not an exception: it is what the
// file is for. It requires a typed confirmation phrase in the request body, so
// it cannot happen through a stray click or a replayed PUT — the same shape of
// deliberate act as authorising one application, applied to authorising a
// standing rule.
//
// ## The API key is written and never read back
//
// `GET` reports presence and a fingerprint. There is no code path that returns
// the key, and none may be added: a settings page that could display it turns
// every reader of the dashboard into a holder of the credential. Compare
// `apply-accounts.json`, which records that a login exists and has no password
// field at all.
//
// ## The SEEK session is reported, never created
//
// Signing in needs a person at a browser and stays a CLI command. What this adds
// is the one fact a file read can establish and `age_hours` could not: the Auth0
// token's own expiry, which sits in the saved storage state. That is worth
// having because an expired token does not log you out — the cookies still
// render a signed-in page and the apply form loads EMPTY, so a run reports
// success having read nothing.

import { createHash } from "node:crypto";
import { readFile, mkdir, stat } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write.js";
import { dirname, join } from "node:path";
import { ROOT, type ProfileDirs } from "./profiles.js";
import { FAMILY_IDS } from "./role-family.js";
import { decideRoute, fallbackMinutesOf, readHeartbeat, type HeartbeatRead } from "./judgement-route.js";
import { CLAUDE_CLI_STEPS, claudeCliSettingFor, coerceClaudeCli, coerceClaudeCliProfiles, type ClaudeCliStep } from "./config.js";

import {
  APPLY_CONSENT_VERSION,
  applyConsentDigest,
  coerceApplyConsent,
  mayAutoApply,
} from "./apply-consent.js";

export class SettingsRefused extends Error {}

// ---------------------------------------------------------------------------
// Auto-apply policy
// ---------------------------------------------------------------------------

export interface PolicyRange {
  min: number;
  max: number;
}

/** What the settings panel shows about one profile's standing policy. */
export interface PolicyConsentView {
  granted_at: string;
  version: string;
  withdrawn_at?: string;
  /**
   * Whether the wording has moved since they agreed.
   *
   * Reported rather than enforced, following `mayReadMailbox`: a digest check
   * at run time would mean editing a comma silently stops every install's
   * applications, and a system that quietly stopped sending is indistinguishable
   * from a quiet fortnight. Shown here so a person can act on it instead.
   */
  current: boolean;
}

export interface PolicySettings {
  /**
   * What the file says. **Not** whether anything will actually be sent.
   *
   * `applying` below is that, and the two differ exactly when somebody has
   * turned it on and then withdrawn their consent. Reporting only this one
   * would put a green "on" beside a profile that sends nothing.
   */
  enabled: boolean;
  /** What they agreed to, and when. Null when nobody has. */
  consent: PolicyConsentView | null;
  /**
   * The effective answer, and the one that matches what the autopilot will do:
   * `enabled` and consent, together. Mirrors `ProfilePolicy.enabled` in
   * `pipeline/src/apply/policy.ts`, which is computed the same way.
   */
  applying: boolean;
  boards: string[];
  dailyCap: number;
  /**
   * The per-board ceiling the autopilot applies underneath `dailyCap`.
   *
   * Modelled here because it was not, and the omission was the exact failure
   * this file's header promises not to have: the editor could raise `dailyCap`
   * to fifteen while `apply/autopilot.ts` took `min(dailyCap, boardCap)` and
   * went on sending five. A control that reads as raised beside a check
   * elsewhere that quietly refuses.
   */
  perBoardDailyCap: Record<string, number>;
  /**
   * What the autopilot will actually allow today, which is the smaller of
   * `dailyCap` and this profile's SEEK entry in `perBoardDailyCap`.
   *
   * Reported rather than left to the reader to compute, because the reader who
   * does not compute it is the one who concludes the cap was raised.
   */
  effectiveDailyCap: number;
  maxFormReadsPerRun: number;
  minScore: number;
  /**
   * The higher bar for a role that is not graduate, junior or intern level.
   * Null means none. Mirrors the pipeline's field; the autopilot takes
   * `max(minScore, this)`, so it can only raise the floor.
   */
  minScoreOtherLevels: number | null;
  /** Early-career roles are considered first, then recruitment agencies' ads. Ordering only. */
  preferEarlyCareer: boolean;
  /**
   * Hold an ad that sets its own application test (a word to include, a link
   * in the letter field, selection criteria to address) instead of sending it
   * the same form fill as every other ad. Mirrors the pipeline's field, which
   * `applicationInstructions` in screening.ts feeds. Stops applications only;
   * the role stays on the board for a person.
   */
  holdAdsWithInstructions: boolean;
  /**
   * Send only roles in these families (`role-family.ts`), and read them in
   * this order. Empty sends every family. Mirrors the pipeline's field; a
   * stop, and the list's order is the order the autopilot and the reviewer read.
   */
  onlyFamilies: string[];
  /**
   * Skip a role whose title names another discipline whose degree the person
   * lacks (an accountant role for a software graduate). Mirrors the pipeline's
   * field. Stops applications only.
   */
  skipOtherDisciplines: boolean;
  /**
   * Skip roles whose title names sales work (the pipeline's `isSalesTitle`).
   * Mirrors the pipeline's field. Stops applications only.
   */
  skipSalesTitles: boolean;
  duplicateCooldownDays: number;
  /**
   * Days after applying to an employer before another role there may be applied
   * to. 0 turns it off. Mirrors the pipeline's field. Stops applications only.
   */
  employerCooldownDays: number;
  /**
   * Days after an ad was first seen that it may still take a slot, whatever has
   * confirmed it open since. 0 turns it off. Mirrors the pipeline's field. Stops
   * applications only.
   */
  maxDaysSinceFirstSeen: number;
  employerBlocklist: string[];
  maxYearsGateBeyondRecord: number;
  forcedChoice: "skip" | "lowest-with-recorded-explanation";
  betweenApplicationsSeconds: PolicyRange;
}

/** Mirrors DEFAULT_PROFILE in pipeline/src/apply/policy.ts. */
const DEFAULTS: PolicySettings = {
  enabled: false,
  consent: null,
  applying: false,
  // `["seek"]`, not `[]`, and the reasoning is in pipeline/src/apply/policy.ts
  // where the autopilot's own default lives. In short: an empty list is a gate
  // no page could open, and it silently stopped every profile that was not
  // hand-edited. Keep the two in step -- if they disagree, the settings page
  // shows one set of boards and the autopilot enforces another.
  boards: ["seek"],
  dailyCap: 5,
  perBoardDailyCap: {},
  effectiveDailyCap: 5,
  maxFormReadsPerRun: 15,
  minScore: 70,
  minScoreOtherLevels: null,
  preferEarlyCareer: false,
  holdAdsWithInstructions: false,
  onlyFamilies: [],
  skipOtherDisciplines: false,
  skipSalesTitles: false,
  duplicateCooldownDays: 180,
  employerCooldownDays: 14,
  maxDaysSinceFirstSeen: 0,
  employerBlocklist: [],
  maxYearsGateBeyondRecord: 3,
  forcedChoice: "skip",
  betweenApplicationsSeconds: { min: 240, max: 1500 },
};

/**
 * Bounds, matching `num(...)` in the pipeline's loader.
 *
 * Duplicated rather than imported because the server does not import from the
 * pipeline. That duplication is a real risk — two sets of bounds drift — so the
 * mitigation is that these can only be TIGHTER in effect: a value this accepts
 * and the loader rejects falls back to the loader's default, which is a safe
 * number rather than a dangerous one.
 */
const BOUNDS: Record<string, { min: number; max: number }> = {
  dailyCap: { min: 0, max: 100 },
  maxFormReadsPerRun: { min: 1, max: 200 },
  minScore: { min: 0, max: 100 },
  duplicateCooldownDays: { min: 0, max: 3650 },
  employerCooldownDays: { min: 0, max: 3650 },
  maxDaysSinceFirstSeen: { min: 0, max: 3650 },
  maxYearsGateBeyondRecord: { min: 0, max: 50 },
};

const KNOWN_BOARDS = ["seek", "workforce", "employer"];

export function policyPath(): string {
  return join(ROOT, "config", "auto-apply-policy.json");
}

interface PolicyFile {
  version?: number;
  _readme?: unknown;
  profiles?: Record<string, Record<string, unknown>>;
}

async function readPolicyFile(): Promise<PolicyFile> {
  try {
    const parsed = JSON.parse(await readFile(policyPath(), "utf8")) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as PolicyFile;
    }
  } catch {
    // No policy file yet is a normal state: the shipped default is "off".
  }
  return {};
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
}

/** The `perBoardDailyCap` map, keeping only finite numbers against known boards. */
function boardCaps(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [board, cap] of Object.entries(value as Record<string, unknown>)) {
    if (typeof cap === "number" && Number.isFinite(cap)) out[board] = Math.round(cap);
  }
  return out;
}

function toSettings(raw: Record<string, unknown> | undefined): PolicySettings {
  if (raw === undefined) return { ...DEFAULTS };
  const delay = (raw.delay ?? {}) as Record<string, unknown>;
  const between = (delay.betweenApplicationsSeconds ?? {}) as Record<string, unknown>;
  const consent = coerceApplyConsent(raw.consent);
  const enabled = raw.enabled === true;

  return {
    enabled,
    consent:
      consent === null
        ? null
        : {
            granted_at: consent.granted_at,
            version: consent.version,
            ...(consent.withdrawn_at !== undefined
              ? { withdrawn_at: consent.withdrawn_at }
              : {}),
            current: consent.wording_sha === applyConsentDigest(),
          },
    applying: enabled && mayAutoApply(consent),
    boards: (() => {
      const b = strings(raw.boards);
      return b && b.length > 0 ? b : DEFAULTS.boards;
    })(),
    ...(() => {
      const dailyCap = num(raw.dailyCap, DEFAULTS.dailyCap);
      const perBoard = boardCaps(raw.perBoardDailyCap);
      // The autopilot's own arithmetic, copied rather than approximated:
      // `Math.min(policy.dailyCap, policy.perBoardDailyCap.seek ?? policy.dailyCap)`.
      // An absent board entry does not cap; a present one does.
      const seek = perBoard.seek ?? dailyCap;
      return { dailyCap, perBoardDailyCap: perBoard, effectiveDailyCap: Math.min(dailyCap, seek) };
    })(),
    maxFormReadsPerRun: num(raw.maxFormReadsPerRun, DEFAULTS.maxFormReadsPerRun),
    minScore: num(raw.minScore, DEFAULTS.minScore),
    minScoreOtherLevels:
      typeof raw.minScoreOtherLevels === "number" && Number.isFinite(raw.minScoreOtherLevels)
        ? raw.minScoreOtherLevels
        : null,
    preferEarlyCareer: raw.preferEarlyCareer === true,
    // Only `true` holds, exactly as the pipeline's loader reads it, so the page
    // never shows a hold the autopilot is not applying.
    holdAdsWithInstructions: raw.holdAdsWithInstructions === true,
    // As the pipeline's loader reads them: the list as written (trimmed, strings
    // only), `true` and nothing else, and a number outside 0-3650 as the
    // default, so the page never shows a choice the autopilot is not applying.
    onlyFamilies: strings(raw.onlyFamilies) ?? [],
    skipOtherDisciplines: raw.skipOtherDisciplines === true,
    skipSalesTitles: raw.skipSalesTitles === true,
    duplicateCooldownDays: num(raw.duplicateCooldownDays, DEFAULTS.duplicateCooldownDays),
    employerCooldownDays: (() => {
      const days = num(raw.employerCooldownDays, DEFAULTS.employerCooldownDays);
      const { min, max } = BOUNDS.employerCooldownDays;
      return days >= min && days <= max ? days : DEFAULTS.employerCooldownDays;
    })(),
    maxDaysSinceFirstSeen: (() => {
      const days = num(raw.maxDaysSinceFirstSeen, DEFAULTS.maxDaysSinceFirstSeen);
      const { min, max } = BOUNDS.maxDaysSinceFirstSeen;
      return days >= min && days <= max ? days : DEFAULTS.maxDaysSinceFirstSeen;
    })(),
    employerBlocklist: strings(raw.employerBlocklist) ?? [],
    maxYearsGateBeyondRecord: num(
      raw.maxYearsGateBeyondRecord,
      DEFAULTS.maxYearsGateBeyondRecord,
    ),
    forcedChoice:
      raw.forcedChoice === "lowest-with-recorded-explanation"
        ? "lowest-with-recorded-explanation"
        : "skip",
    betweenApplicationsSeconds: {
      min: num(between.min, DEFAULTS.betweenApplicationsSeconds.min),
      max: num(between.max, DEFAULTS.betweenApplicationsSeconds.max),
    },
  };
}

export async function readPolicySettings(slug: string): Promise<PolicySettings> {
  const file = await readPolicyFile();
  return toSettings(file.profiles?.[slug]);
}

/**
 * This profile's policy entry, in the shape the pipeline's own loader parses.
 *
 * `readPolicySettings` above returns a view built for the settings panel.
 * `loadPolicy` in pipeline/src/apply/policy.ts parses the file, with its own
 * coercion and its own bounds — so a worker elsewhere needs the file, not the
 * view. Rebuilding one from the other would be a second writer of the format,
 * and a field the view does not model would be dropped silently on the way
 * through. For a policy every field of which exists to STOP an application,
 * a dropped field is a limit that quietly stops applying.
 *
 * Scoped to the one profile. The file holds every profile on the install and
 * nobody else's standing instruction is any of this account's business.
 */
export async function readPolicyFileFor(slug: string): Promise<unknown> {
  const file = await readPolicyFile();
  const entry = file.profiles?.[slug];
  if (entry === undefined) return { version: 1, profiles: {} };
  return { version: 1, profiles: { [slug]: entry } };
}

/** The phrase that must be typed to turn unattended applications on. */
export const ENABLE_CONFIRMATION = "send applications without asking me";

export interface PolicyPatch {
  enabled?: boolean;
  boards?: string[];
  dailyCap?: number;
  /**
   * The per-board ceiling, written in the same request as `dailyCap`.
   *
   * Writable because it has to be: the autopilot enforces the smaller of the
   * two, so an editor that could move only one of them could raise the visible
   * cap without raising the real one. Callers that mean "let fifteen through"
   * send both, and `writePolicySettings` refuses a board with no driver for the
   * reason `boards` does -- a ceiling against a board nothing can apply to is a
   * number that reads as configured and can never bind.
   */
  perBoardDailyCap?: Record<string, number>;
  maxFormReadsPerRun?: number;
  minScore?: number;
  /** A number to set the higher bar for other levels; null to remove it. */
  minScoreOtherLevels?: number | null;
  preferEarlyCareer?: boolean;
  holdAdsWithInstructions?: boolean;
  /**
   * The families to send, in the order to read them. Each must be one of
   * `FAMILY_IDS`; a repeat is dropped and the first place kept. An empty list
   * sends every family.
   */
  onlyFamilies?: string[];
  skipOtherDisciplines?: boolean;
  /** Skip roles whose title names sales work. */
  skipSalesTitles?: boolean;
  duplicateCooldownDays?: number;
  /** Days after an application to an employer before another role there may be applied to; 0 turns it off. */
  employerCooldownDays?: number;
  /** Days after an ad was first seen that it may still take a slot; 0 turns it off. */
  maxDaysSinceFirstSeen?: number;
  employerBlocklist?: string[];
  maxYearsGateBeyondRecord?: number;
  betweenApplicationsSeconds?: PolicyRange;
  /** Required, verbatim, when `enabled` goes from false to true. */
  confirm?: string;
  /**
   * Record or revoke the agreement to APPLY_CONSENT_TEXT.
   *
   * Separate from `enabled`, and the separation is the point: `confirm` proves
   * the act was deliberate, this proves they were told what it does. A typed
   * phrase from somebody who read four words is deliberate and uninformed.
   */
  consent?: "grant" | "withdraw";
}

function bounded(field: string, value: number): number {
  const bound = BOUNDS[field];
  if (bound === undefined) return value;
  if (!Number.isFinite(value) || value < bound.min || value > bound.max) {
    throw new SettingsRefused(
      `${field} must be between ${bound.min} and ${bound.max}; got ${String(value)}`,
    );
  }
  return Math.round(value);
}

/**
 * The families a patch asks to send, validated against the names the pipeline
 * knows. An unknown one is refused by name rather than dropped: the autopilot
 * compares a role's family to this list exactly, so a name it never produces
 * would read as configured and match nothing -- a profile that sends no roles,
 * indistinguishable from a quiet fortnight. Order is kept, because it is the
 * reading order; a repeat keeps its first place.
 */
function chosenFamilies(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new SettingsRefused("onlyFamilies must be a list of role family names");
  }
  const known: readonly string[] = FAMILY_IDS;
  const out: string[] = [];
  for (const id of value as string[]) {
    if (!known.includes(id)) {
      throw new SettingsRefused(`unknown role family: ${id}. Known families: ${FAMILY_IDS.join(", ")}`);
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export async function writePolicySettings(
  slug: string,
  patch: PolicyPatch,
): Promise<PolicySettings> {
  const file = await readPolicyFile();
  const profiles = file.profiles ?? {};
  const existing = profiles[slug] ?? {};
  const current = toSettings(existing);

  const now = new Date().toISOString();
  const heldConsent = coerceApplyConsent(existing.consent);

  // Contradictory in one request. Rather than pick a winner silently -- and the
  // safe winner would be "withdraw", so the caller would get the opposite of the
  // `enabled: true` they also sent -- say so.
  if (patch.consent === "withdraw" && patch.enabled === true) {
    throw new SettingsRefused(
      "withdrawing consent and turning applying on are opposite requests. Send one.",
    );
  }

  // Consent is resolved first, so a single request can agree and turn on in that
  // order. The reverse order would refuse a grant-and-enable that is perfectly
  // coherent, and the panel would need two round trips to do one thing.
  let consentAfter = heldConsent;
  if (patch.consent === "grant") {
    // A fresh record rather than clearing `withdrawn_at` on the old one. They
    // are agreeing now, to the wording as it stands now, and the timestamp
    // should say so -- an old `granted_at` with the withdrawal quietly deleted
    // would misdate the agreement and lose that they ever changed their mind.
    consentAfter = {
      granted_at: now,
      version: APPLY_CONSENT_VERSION,
      wording_sha: applyConsentDigest(),
    };
  } else if (patch.consent === "withdraw") {
    if (heldConsent === null) {
      throw new SettingsRefused("there is nothing to withdraw.");
    }
    consentAfter = { ...heldConsent, withdrawn_at: now };
  }

  // `current.applying`, NOT `current.enabled`. The difference is the whole gate
  // on a profile that carried `enabled: true` from before consent existed.
  //
  // Keyed on the stored flag, this test read "it is already on, so this request
  // changes nothing" and skipped both checks -- and then the normalisation below
  // wrote `enabled: false` anyway. So asking to turn applying on came back 200,
  // having turned nothing on, with no consent asked for and no refusal given.
  // Safe, and silent, which is the failure shape this repository keeps finding.
  //
  // Keyed on the effective state, every transition from not-applying to applying
  // goes through consent and the phrase, whatever the file happened to say.
  if (patch.enabled === true && current.applying === false) {
    // Consent before the phrase. Agreeing to wording you have not been shown is
    // not agreement, so the panel shows the text, records it, and only then
    // offers the box -- and refusing in this order means the message somebody
    // gets is the one about the step they actually have to do next.
    if (!mayAutoApply(consentAfter)) {
      throw new SettingsRefused(
        consentAfter?.withdrawn_at !== undefined
          ? `You withdrew your agreement to automatic applying on ` +
            `${consentAfter.withdrawn_at.slice(0, 10)}. Read it and agree again to turn this on.`
          : `Nobody has agreed to automatic applying for this profile yet. Read what it means ` +
            `and agree to it before turning it on.`,
      );
    }
    if (patch.confirm !== ENABLE_CONFIRMATION) {
      throw new SettingsRefused(
        `Turning this on lets Seeker send applications to real employers under your name while ` +
          `nobody is watching. To confirm, type: ${ENABLE_CONFIRMATION}`,
      );
    }
  }

  const next: Record<string, unknown> = { ...existing };
  if (consentAfter === null) delete next.consent;
  else next.consent = { ...consentAfter };

  if (patch.enabled !== undefined) next.enabled = patch.enabled === true;

  // The invariant: nothing this function writes ever says `enabled: true` with
  // no agreement behind it.
  //
  // Withdrawing turns applying off in the same write, and that is not a
  // convenience -- `enabled: true` beside a withdrawn consent is the exact shape
  // this repository keeps finding: a control that reads as on, a check somewhere
  // else that quietly refuses, and nothing on screen saying which is in force.
  //
  // It is written as a normalisation rather than as a withdrawal rule because the
  // gate above only fires on the transition from off to on. A profile already
  // carrying `enabled: true` from before consent existed would otherwise keep
  // asserting it forever -- sending nothing, correctly, while the file went on
  // claiming the opposite for the next person to read it. Touching any setting
  // now settles it.
  //
  // Nothing is lost by doing this: such a profile was already sending nothing,
  // because `coerceProfile` in the pipeline computes the same conjunction. This
  // makes the file agree with what was already happening.
  if (!mayAutoApply(consentAfter)) next.enabled = false;
  if (patch.boards !== undefined) {
    const unknown = patch.boards.filter((b) => !KNOWN_BOARDS.includes(b));
    if (unknown.length > 0) {
      // A board with no driver is not merely inert — it reads as configured, and
      // the operator would be waiting for applications that can never be sent.
      throw new SettingsRefused(
        `no driver exists for: ${unknown.join(", ")}. Known boards: ${KNOWN_BOARDS.join(", ")}`,
      );
    }
    next.boards = patch.boards;
  }
  if (patch.dailyCap !== undefined) next.dailyCap = bounded("dailyCap", patch.dailyCap);
  if (patch.perBoardDailyCap !== undefined) {
    // Merged onto what is there rather than replacing it, so naming `seek` does
    // not silently drop a ceiling somebody set against another board.
    const caps = { ...boardCaps(existing.perBoardDailyCap) };
    for (const [board, cap] of Object.entries(patch.perBoardDailyCap)) {
      if (!KNOWN_BOARDS.includes(board)) {
        throw new SettingsRefused(
          `no driver exists for: ${board}. Known boards: ${KNOWN_BOARDS.join(", ")}`,
        );
      }
      caps[board] = bounded("dailyCap", cap);
    }
    next.perBoardDailyCap = caps;
  }
  if (patch.maxFormReadsPerRun !== undefined) {
    next.maxFormReadsPerRun = bounded("maxFormReadsPerRun", patch.maxFormReadsPerRun);
  }
  if (patch.minScore !== undefined) next.minScore = bounded("minScore", patch.minScore);
  if (patch.minScoreOtherLevels !== undefined) {
    if (patch.minScoreOtherLevels === null) {
      delete next.minScoreOtherLevels;
    } else {
      const bar = bounded("minScore", patch.minScoreOtherLevels);
      // A bar at or under minScore binds nothing, because the autopilot takes
      // the larger of the two. Accepting one would be a control that reads as
      // set beside a check that ignores it, so it is refused and says why.
      const floor = num(next.minScore, DEFAULTS.minScore);
      if (bar <= floor) {
        throw new SettingsRefused(
          `the bar for other levels must be above the score floor of ${String(floor)} to have any effect; got ${String(bar)}`,
        );
      }
      next.minScoreOtherLevels = bar;
    }
  }
  if (patch.preferEarlyCareer !== undefined) {
    // Refused rather than coerced, as holdAdsWithInstructions is. It read
    // `=== true` until 4 October 2026, so "yes" or 1 saved as false while the
    // caller -- now the settings panel as well as MCP -- believed it was on.
    if (typeof patch.preferEarlyCareer !== "boolean") {
      throw new SettingsRefused("preferEarlyCareer must be true or false");
    }
    next.preferEarlyCareer = patch.preferEarlyCareer;
  }
  if (patch.holdAdsWithInstructions !== undefined) {
    // Refused rather than coerced. This one is a stop, and reading "yes" or 1
    // as false would lift a hold the caller was trying to set, silently.
    if (typeof patch.holdAdsWithInstructions !== "boolean") {
      throw new SettingsRefused("holdAdsWithInstructions must be true or false");
    }
    next.holdAdsWithInstructions = patch.holdAdsWithInstructions;
  }
  if (patch.onlyFamilies !== undefined) next.onlyFamilies = chosenFamilies(patch.onlyFamilies);
  if (patch.skipOtherDisciplines !== undefined) {
    // Refused rather than coerced, for the reason holdAdsWithInstructions is.
    if (typeof patch.skipOtherDisciplines !== "boolean") {
      throw new SettingsRefused("skipOtherDisciplines must be true or false");
    }
    next.skipOtherDisciplines = patch.skipOtherDisciplines;
  }
  if (patch.skipSalesTitles !== undefined) {
    // Refused rather than coerced, for the reason holdAdsWithInstructions is.
    if (typeof patch.skipSalesTitles !== "boolean") {
      throw new SettingsRefused("skipSalesTitles must be true or false");
    }
    next.skipSalesTitles = patch.skipSalesTitles;
  }
  if (patch.duplicateCooldownDays !== undefined) {
    next.duplicateCooldownDays = bounded("duplicateCooldownDays", patch.duplicateCooldownDays);
  }
  if (patch.employerCooldownDays !== undefined) {
    next.employerCooldownDays = bounded("employerCooldownDays", patch.employerCooldownDays);
  }
  if (patch.maxDaysSinceFirstSeen !== undefined) {
    next.maxDaysSinceFirstSeen = bounded("maxDaysSinceFirstSeen", patch.maxDaysSinceFirstSeen);
  }
  if (patch.maxYearsGateBeyondRecord !== undefined) {
    next.maxYearsGateBeyondRecord = bounded(
      "maxYearsGateBeyondRecord",
      patch.maxYearsGateBeyondRecord,
    );
  }
  if (patch.employerBlocklist !== undefined) next.employerBlocklist = patch.employerBlocklist;
  if (patch.betweenApplicationsSeconds !== undefined) {
    const { min, max } = patch.betweenApplicationsSeconds;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > 86_400) {
      throw new SettingsRefused("the pause between applications must be 0-86400 seconds");
    }
    if (min > max) throw new SettingsRefused("the shortest pause cannot exceed the longest");
    // The delay object may carry the two field-level ranges this editor does not
    // expose. Spread the existing one so they survive.
    const delay = (existing.delay ?? {}) as Record<string, unknown>;
    next.delay = {
      ...delay,
      betweenApplicationsSeconds: { min: Math.round(min), max: Math.round(max) },
    };
  }

  profiles[slug] = next;
  const out: PolicyFile = { ...file, version: 1, profiles };

  const path = policyPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, `${JSON.stringify(out, null, 2)}\n`);

  return toSettings(next);
}

// ---------------------------------------------------------------------------
// API key
// ---------------------------------------------------------------------------

export interface KeyStatus {
  present: boolean;
  /**
   * Enough to tell one key from another, and not enough to use one.
   *
   * The last four characters, plus a short digest of the whole value. Somebody
   * checking "is this the key I pasted?" can answer it; somebody reading the
   * response cannot call an API with it.
   */
  fingerprint: string | null;
  /**
   * Where the value in force came from.
   *
   * `environment` wins over `file` and the difference is not academic: the
   * pipeline container is handed OPENAI_API_KEY as a variable and its env loader
   * lets the real environment win, so a key written to the file while a
   * different one is exported would have no effect and the settings page would
   * be lying about which is in use.
   */
  source: "environment" | "file" | "none";
}

const ENV_KEY = "OPENAI_API_KEY";

export function envPath(): string {
  return join(ROOT, ".env");
}

function fingerprint(key: string): string {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 6);
  return `…${key.slice(-4)} (${digest})`;
}

async function readEnvFile(): Promise<string[]> {
  try {
    return (await readFile(envPath(), "utf8")).split(/\r?\n/);
  } catch {
    return [];
  }
}

function valueFromLines(lines: string[]): string | null {
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() !== ENV_KEY) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return null;
}

export async function readKeyStatus(): Promise<KeyStatus> {
  const fromEnv = process.env[ENV_KEY];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
    return { present: true, fingerprint: fingerprint(fromEnv.trim()), source: "environment" };
  }
  const fromFile = valueFromLines(await readEnvFile());
  if (fromFile !== null && fromFile !== "") {
    return { present: true, fingerprint: fingerprint(fromFile), source: "file" };
  }
  return { present: false, fingerprint: null, source: "none" };
}

/**
 * Store the key.
 *
 * Shape-checked rather than verified. Calling the provider to prove a key works
 * would be a better answer and is deliberately not done here: it spends the
 * operator's money on a settings save, and it puts a network call in the path of
 * a write that must not hang. A wrong key surfaces at the next email scan with
 * the provider's own message, which is more useful than anything this could say.
 */
export async function writeKey(raw: string): Promise<KeyStatus> {
  const key = raw.trim();
  if (key === "") throw new SettingsRefused("no key given");
  if (/\s/.test(key)) {
    throw new SettingsRefused("an API key contains no spaces — check for a stray paste");
  }
  if (key.length < 20 || key.length > 400) {
    throw new SettingsRefused("that is not the length of an API key");
  }
  if (!key.startsWith("sk-")) {
    throw new SettingsRefused('an OpenAI key starts with "sk-"');
  }

  const lines = await readEnvFile();
  const rendered = `${ENV_KEY}=${key}`;
  let replaced = false;
  const next = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) return line;
    const eq = trimmed.indexOf("=");
    if (eq <= 0 || trimmed.slice(0, eq).trim() !== ENV_KEY) return line;
    replaced = true;
    return rendered;
  });
  if (!replaced) {
    // Keep a trailing blank line rather than growing one per save.
    while (next.length > 0 && next[next.length - 1].trim() === "") next.pop();
    next.push(rendered, "");
  }

  const path = envPath();
  await writeFileAtomic(path, next.join("\n"), { mode: 0o600 });

  return readKeyStatus();
}

export async function clearKey(): Promise<KeyStatus> {
  const lines = await readEnvFile();
  const next = lines.filter((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) return true;
    const eq = trimmed.indexOf("=");
    return eq <= 0 || trimmed.slice(0, eq).trim() !== ENV_KEY;
  });
  const path = envPath();
  await writeFileAtomic(path, next.join("\n"), { mode: 0o600 });
  return readKeyStatus();
}

// ---------------------------------------------------------------------------
// Where judgement comes from
// ---------------------------------------------------------------------------
//
// The mode lives in `config/seeker.json` beside the thresholds, because the
// pipeline has to read it and that file is the one place both packages reach.
//
// It is read from disk on every request rather than through `CONFIG`, which is a
// module-level const evaluated once at import. A settings page served from a
// cached value would show the old mode until somebody restarted the server, and
// "I changed it and it changed back" is the specific way a settings page loses
// somebody's trust. The pipeline may keep using `CONFIG`: each step is a
// short-lived process, so its read is always fresh by construction.

/**
 * Where judgement comes from.
 *
 * `local-router` was added on 26 August 2026 and is the one somebody who has
 * configured nothing ends up on. It points at an OpenAI-compatible router this
 * install already runs, so there is no key to obtain and no client to install --
 * and the model behind it is smaller than Claude, which the page says out loud
 * rather than letting somebody discover it from worse resumes.
 *
 * Adding a third value does NOT change what an absent field means. `coerceMode`
 * still answers `api-key`, which is what every host did before the field
 * existed; CLAUDE.md records why defaulting to the safer-looking value is how a
 * control switches itself off quietly.
 *
 * No mode grants a model a permission it did not have. Every route lands
 * through `write-evaluations.ts` and `write-cover-letters.ts`, which check the
 * numbers against USER.md, check placement, and refuse a batch whole. The
 * setting decides who is asked, never what is accepted.
 */
export type ModelAccess = "claude-code" | "api-key" | "local-router";

export const MODEL_ACCESS_MODES: ModelAccess[] = ["claude-code", "api-key", "local-router"];

export interface JudgementSettings {
  mode: ModelAccess;
  key: KeyStatus;
  /**
   * The mode expects a provider key and none is stored.
   *
   * Worth its own field rather than being inferred in the dashboard, because the
   * inverse is not a problem and should not look like one: a key sitting unused
   * in `claude-code` mode is somebody who switched modes and kept their key,
   * which is fine.
   */
  needs_key: boolean;
  /** What an unattended run can do in this mode. The only thing the mode changes. */
  unattended_email_classification: boolean;
  /** The built-in router, and whether this host can actually reach one. */
  router: RouterStatus;
  /**
   * Which route judgement takes right now, whatever the tabs look like.
   *
   * Reported rather than left to the dashboard to infer, because a tab strip
   * where three options look equally available on an install where only one
   * works is the same defect as a Register link on an install that refuses
   * signups. `none` is a real answer and has to be shown as one.
   *
   * `claude-cli` is Danny's Claude subscription through the official CLI on
   * this host, for a profile `claudeCliProfiles` lists and a scoring model
   * `claudeCli` names (23 October 2026). It is a profile's answer, never the
   * host's: only a read for one profile (`readJudgement(slug)`) can say it.
   */
  in_force: JudgementInForce;
  /**
   * For a read for one profile: whether Danny's subscription through the CLI
   * is set up to score for it, and whether this server holds a sign-in for it.
   * Null for a read for the host. Set up with no sign-in is not in force, and
   * the page says so and names what answers instead (re-review Minor 2,
   * 23 October 2026).
   */
  claude_cli: ClaudeCliStatus | null;
}

/** What answers judgement right now: a mode, Danny's subscription through the CLI, or nothing. */
export type JudgementInForce = ModelAccess | "claude-cli" | "none";

/** Whether the CLI scores for a profile, and whether the server can sign it in. Never the token. */
export interface ClaudeCliStatus {
  scores: boolean;
  signed_in: boolean;
}

/** Whether this host has a router configured, and what it is. */
export interface RouterStatus {
  configured: boolean;
  /** Shown so somebody can see which machine is answering. Never a credential. */
  url: string | null;
  model: string | null;
}

function seekerConfigPath(): string {
  return join(ROOT, "config", "seeker.json");
}

async function readSeekerConfig(): Promise<Record<string, unknown>> {
  try {
    const raw: unknown = JSON.parse(await readFile(seekerConfigPath(), "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    return raw as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Absent means `api-key` — see the note on DEFAULTS in pipeline/src/config.ts. */
function coerceMode(value: unknown): ModelAccess {
  return MODEL_ACCESS_MODES.includes(value as ModelAccess) ? (value as ModelAccess) : "api-key";
}

/**
 * Who supplies judgement for scoring, letters and the review: `judgementBy`
 * when it is a mode this install knows, else whatever `modelAccess` says.
 * Mirrors `judgementBy` in pipeline/src/config.ts, which is what the spawned
 * script resolves; `application-routes.test.ts` runs both over the same files.
 */
export function resolveJudgementBy(config: Record<string, unknown>): ModelAccess {
  return MODEL_ACCESS_MODES.includes(config.judgementBy as ModelAccess)
    ? (config.judgementBy as ModelAccess)
    : coerceMode(config.modelAccess);
}

/**
 * Whether a run started now would leave this profile's scoring to the
 * operator's Claude Code session: `judgementBy` (else `modelAccess`) is
 * `claude-code` and the session is on duty, by the rule in
 * pipeline/src/judgement-route.ts. A session quiet past
 * `judgementFallbackMinutes` hands scoring to the key, and then nothing is
 * left to it (ruling D2, 22 October 2026). Mirrors make-application's own
 * check, `judgementLeftToSession({})` and `judgementRoute`, drift-tested in
 * test/application-routes.test.ts. Read from the files on every call, as
 * `readJudgement` is, so a change made while the server runs is seen.
 */
export async function scoringLeftToSession(syncRoot: string, now: Date = new Date()): Promise<boolean> {
  return scoringLeftToSessionFor(await readSeekerConfig(), await readHeartbeat(syncRoot), now);
}

/** `scoringLeftToSession` with nothing read from disk, so the rule can be tested beside the pipeline's. */
export function scoringLeftToSessionFor(config: Record<string, unknown>, heartbeat: HeartbeatRead, now: Date): boolean {
  const by = resolveJudgementBy(config);
  return by === "claude-code" && decideRoute(by, fallbackMinutesOf(config), heartbeat, now) === "session";
}

/** Which steps Danny's Claude subscription answers for one profile. */
export type ClaudeCliCoverage = Record<ClaudeCliStep, boolean>;

/**
 * Which steps the Claude CLI answers for this profile: the profile is on
 * `claudeCliProfiles` and `claudeCli` names a model for the step, as an alias
 * or with an effort (a rewrite or an answer with none of its own takes
 * write's). Mirrors `claudeCliRoute` in pipeline/src/model-route.ts, which is
 * what the spawned script resolves; `test/config-drift.test.ts` compares them
 * step by step. A profile not on the list is covered for nothing, whatever the
 * models say.
 */
export function claudeCliCoverageFor(config: Record<string, unknown>, slug: string): ClaudeCliCoverage {
  const listed = coerceClaudeCliProfiles(config.claudeCliProfiles).includes(slug);
  const settings = coerceClaudeCli(config.claudeCli);
  const out = { score: false, research: false, write: false, rewrite: false, answer: false, review: false };
  for (const step of CLAUDE_CLI_STEPS) out[step] = listed && claudeCliSettingFor(settings, step) !== undefined;
  return out;
}

/** `claudeCliCoverageFor`, read from config/seeker.json now, as `readJudgement` reads it. */
export async function claudeCliCoverage(slug: string): Promise<ClaudeCliCoverage> {
  return claudeCliCoverageFor(await readSeekerConfig(), slug);
}

/**
 * The built-in router, read from the environment.
 *
 * Mirrors `modelRoute` in pipeline/src/model-route.ts, which is what actually
 * dials it. Two readers of one pair of variables, as `blockIds` mirrors
 * `parseBlocks` -- and the failure if they drift is the quiet one: this page
 * would report a route the pipeline cannot take, or hide one it can.
 */
function readRouter(): RouterStatus {
  const url = (process.env.SEEKER_FALLBACK_AI_URL ?? "").trim().replace(/\/+$/, "");
  if (url === "") return { configured: false, url: null, model: null };
  const model = (process.env.SEEKER_FALLBACK_AI_MODEL ?? "").trim();
  return { configured: true, url, model: model === "" ? "auto/best-fast" : model };
}

/**
 * What is actually in force, in the order the pipeline resolves it. A mode
 * selected but unusable is not in force: `api-key` with no key stored reaches
 * no provider, and saying otherwise is the false assurance every check here
 * exists to prevent.
 *
 * `cliScores` is whether Danny's subscription scores for the profile being
 * shown (`claudeCliCoverageFor(...).score`), false when no profile is. Where
 * it does, it answers before the key and the router, as `claudeCliRoute`
 * answers first in ai-score.ts (review M10, 23 October 2026). A person's own
 * Claude, where that is the mode, is still said first: it is the route the
 * host was set to, and the CLI answers only when that session is quiet.
 */
export function judgementInForce(mode: ModelAccess, keyPresent: boolean, routerConfigured: boolean, cliScores: boolean): JudgementInForce {
  if (mode === "claude-code") return "claude-code";
  if (cliScores) return "claude-cli";
  if (mode === "api-key" && keyPresent) return "api-key";
  return routerConfigured ? "local-router" : "none";
}

/**
 * Whether this server holds a sign-in for the Claude CLI: `CLAUDE_CODE_OAUTH_TOKEN`
 * is set and not blank. Compose passes it empty when `.env` has none, so blank
 * is absent. Presence only: the value is never printed, stored, hashed or
 * returned, and nothing else here reads it.
 */
export function claudeCliSignedIn(env: NodeJS.ProcessEnv = process.env): boolean {
  const token = env.CLAUDE_CODE_OAUTH_TOKEN;
  return typeof token === "string" && token.trim().length > 0;
}

/** `ClaudeCliStatus` for one profile, from config/seeker.json as read and the server's environment. */
export function claudeCliStatusFor(config: Record<string, unknown>, slug: string, env: NodeJS.ProcessEnv = process.env): ClaudeCliStatus {
  return { scores: claudeCliCoverageFor(config, slug).score, signed_in: claudeCliSignedIn(env) };
}

/**
 * `judgementInForce` for a read for one profile (`cli`), or for the host
 * (null). The CLI is in force only where it scores for the profile and this
 * server can sign it in: set up and not signed in, every run would end "not
 * signed in", and saying it answers would be the false assurance
 * `judgementInForce` exists to prevent (re-review Minor 2, 23 October 2026).
 */
export function inForceForProfile(mode: ModelAccess, keyPresent: boolean, routerConfigured: boolean, cli: ClaudeCliStatus | null): JudgementInForce {
  return judgementInForce(mode, keyPresent, routerConfigured, cli !== null && cli.scores && cli.signed_in);
}

/**
 * Judgement as the AI page shows it. With `slug`, for that profile: what is in
 * force may then be Danny's subscription through the CLI. Without, for the
 * host, as the administrator's health page and the letter button read it.
 */
export async function readJudgement(slug?: string): Promise<JudgementSettings> {
  const config = await readSeekerConfig();
  const mode = coerceMode(config.modelAccess);
  const key = await readKeyStatus();
  const router = readRouter();
  const cli = slug === undefined ? null : claudeCliStatusFor(config, slug);
  const inForce = inForceForProfile(mode, key.present, router.configured, cli);

  return {
    mode,
    key,
    // No longer a problem when a router can answer instead. It is a worse
    // answer, not a missing one, and the page says which is being used.
    needs_key: mode === "api-key" && !key.present && !router.configured,
    unattended_email_classification:
      (mode === "api-key" && key.present) || (mode !== "claude-code" && router.configured),
    router,
    in_force: inForce,
    claude_cli: cli,
  };
}

/**
 * Switch modes.
 *
 * Switching away from `api-key` deliberately does NOT delete the stored key.
 * Erasing somebody's credential as a side effect of a radio button is a
 * surprise, and an irreversible one — the panel says the key is stored and
 * unused instead, and clearing it stays its own explicit action.
 */
export async function writeModelAccess(raw: unknown): Promise<JudgementSettings> {
  if (typeof raw !== "string" || !MODEL_ACCESS_MODES.includes(raw as ModelAccess)) {
    throw new SettingsRefused(`mode must be one of: ${MODEL_ACCESS_MODES.join(", ")}`);
  }
  const mode = raw as ModelAccess;

  // Read-modify-write of the parsed object, so thresholds and contact settings
  // this editor knows nothing about survive. Rewriting the file from a typed
  // shape would silently drop any field added since this code was written.
  const config = await readSeekerConfig();
  if (Object.keys(config).length === 0) {
    throw new SettingsRefused("config/seeker.json is missing or unreadable; not overwriting it");
  }
  config.modelAccess = mode;

  const path = seekerConfigPath();
  await writeFileAtomic(path, `${JSON.stringify(config, null, 2)}\n`);

  return readJudgement();
}

// ---------------------------------------------------------------------------
// SEEK connection
// ---------------------------------------------------------------------------

export interface SeekConnection {
  /** Whether a saved session file exists at all. */
  exists: boolean;
  /** Hours since it was written. */
  age_hours: number | null;
  /**
   * When the Auth0 access token expires, read from the saved storage state.
   *
   * The whole reason this panel is worth more than "a file exists". An expired
   * token does not sign you out: the cookies still render a signed-in page, so
   * the apply form loads with zero fields and a run reports success having read
   * nothing. Null means no token with a readable expiry was found, which is
   * treated as "cannot tell" and never as "expired".
   */
  token_expires_at: string | null;
  expired: boolean | null;
  /** The command that re-creates it. Needs a person at a browser. */
  login_command: string;
}

const AUTH0_PREFIX = "@@auth0spajs@@";

interface StorageState {
  origins?: Array<{ localStorage?: Array<{ name?: unknown; value?: unknown }> }>;
}

/** The latest `expiresAt` across the saved Auth0 entries, in seconds. */
function latestExpiry(state: StorageState): number | null {
  let latest = 0;
  for (const origin of state.origins ?? []) {
    for (const entry of origin.localStorage ?? []) {
      if (typeof entry.name !== "string" || !entry.name.startsWith(AUTH0_PREFIX)) continue;
      if (typeof entry.value !== "string") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(entry.value);
      } catch {
        continue;
      }
      const at = (parsed as { expiresAt?: unknown }).expiresAt;
      if (typeof at === "number" && at > latest) latest = at;
    }
  }
  return latest > 0 ? latest : null;
}

export async function readSeekConnection(dirs: ProfileDirs): Promise<SeekConnection> {
  const file = join(dirs.syncRoot, "seek-session.json");
  const login = `npm run apply -- --profile ${dirs.slug} --seek-login`;

  let age: number | null = null;
  try {
    const info = await stat(file);
    age = (Date.now() - info.mtimeMs) / 3_600_000;
  } catch {
    return {
      exists: false,
      age_hours: null,
      token_expires_at: null,
      expired: null,
      login_command: login,
    };
  }

  let expiry: number | null = null;
  try {
    expiry = latestExpiry(JSON.parse(await readFile(file, "utf8")) as StorageState);
  } catch {
    // An unreadable session file still exists, and saying so is more useful than
    // reporting it absent — the remedy is the same and the age is still true.
  }

  return {
    exists: true,
    age_hours: age,
    token_expires_at: expiry === null ? null : new Date(expiry * 1000).toISOString(),
    // A token with no readable expiry is "cannot tell", deliberately not
    // "expired": a field rename in SEEK's storage format would otherwise show
    // every working session as dead.
    expired: expiry === null ? null : expiry * 1000 < Date.now(),
    login_command: login,
  };
}
