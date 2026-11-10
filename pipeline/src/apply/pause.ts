// The operator's stop switch for unattended applications.
//
// ## Why this is a file in sync/ and not a field in the policy
//
// `config/auto-apply-policy.json` is repo config. It is committed, it is copied
// to seeker-host by `deploy-pi.mjs`, and a deploy overwrites it — so a pause set
// there would be silently undone by the next time somebody shipped a change.
// Worse, it would be undone at exactly the moment nobody was thinking about it.
//
// This is the operator's own decision, so it lives where their decisions live:
// `sync/<slug>/`, dashboard-owned, held back by `sync-pi.mjs` like the submission
// ledger and the authorisations. The pipeline reads it and never writes it.
//
// ## Pause is a primary control, not a setting
//
// A system that acts on somebody's behalf while they sleep has to be stoppable
// in one action, from the surface they already have open. Everything else here
// is a filter tuned in advance; this is the one control that exists to be used
// in a hurry, and the reason it is a whole module for what is nearly a boolean.
//
// A paused state must also be *visible* for as long as it lasts. The failure to
// design for is not a pause that fails to stop anything — it is a pause nobody
// remembers setting, quietly costing a fortnight of applications. So the record
// carries who paused it and when, and the dashboard shows it permanently rather
// than as a dismissible notice.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface PauseState {
  paused: boolean;
  /** ISO timestamp of when it was set. Absent when never paused. */
  since?: string;
  /** Free text the operator left, shown wherever the pause is shown. */
  reason?: string;
}

export function pausePath(syncRoot: string): string {
  return join(syncRoot, "autopilot-pause.json");
}

/**
 * Read the switch.
 *
 * An unreadable or malformed file reads as **paused**, not as running. This is
 * the one place in the pipeline where a parse failure should stop work rather
 * than fall through to a default: the cost of wrongly pausing is a quiet day the
 * operator can see and fix, and the cost of wrongly running is applications sent
 * by a system somebody had tried to stop.
 */
export async function readPause(syncRoot: string): Promise<PauseState> {
  let raw: string;
  try {
    raw = await readFile(pausePath(syncRoot), "utf8");
  } catch {
    // No file at all is the normal state and means running. Only a file that
    // exists and cannot be understood is treated as a stop.
    return { paused: false };
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { paused: true, reason: "the pause file could not be understood, so nothing ran" };
    }
    const record = parsed as Record<string, unknown>;
    return {
      paused: record.paused === true,
      since: typeof record.since === "string" ? record.since : undefined,
      reason: typeof record.reason === "string" && record.reason.trim() !== ""
        ? record.reason.trim()
        : undefined,
    };
  } catch {
    return { paused: true, reason: "the pause file is not valid JSON, so nothing ran" };
  }
}
