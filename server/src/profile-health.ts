// The two questions about a profile that nothing else on the dashboard answers:
// is the Source of Truth complete enough to generate honest documents, and do the
// documents already generated still match it?
//
// Both reports are produced by the pipeline and read here, never recomputed.
// `readiness.ts` parses USER.md and `stale.ts` compares block digests; a second
// implementation of either in the server would eventually disagree with the one
// that actually builds the resume, and the dashboard would then be reassuring
// somebody about a file it was reading differently.
//
// Failure is partial by design. Staleness reads every evaluation on disk, so it
// is the slower of the two and the more likely to time out on a large profile —
// and readiness is the half a person opens this page for. Either half failing
// leaves the other rendered, with the failure stated rather than shown as an
// empty section.

import { readReadiness, readStaleness } from "./pipeline-run.js";

export type ReadinessSeverity = "blocker" | "warning" | "note";

export interface ReadinessFinding {
  severity: ReadinessSeverity;
  code: string;
  title: string;
  detail: string;
  items: string[];
  remedy?: string;
}

export interface ReadinessReport {
  profile: string;
  generated_at: string;
  blocks_total: number;
  blocks_available: number;
  blocks_blocked: Array<{ id: string; placeholders: string[] }>;
  blocks_placeable: number;
  answers_total: number;
  answers_answered: number;
  answers_unanswered: string[];
  findings: ReadinessFinding[];
}

export interface StaleFinding {
  kind: string;
  id: string;
  verdict: "stale" | "unknown" | "current";
  changed: string[];
  removed: string[];
  detail: string;
}

export interface StaleReport {
  profile: string;
  generated_at: string;
  findings: StaleFinding[];
  counts: Record<string, { stale: number; unknown: number; current: number }>;
}

export interface ProfileHealth {
  readiness: ReadinessReport | null;
  /** Why readiness could not be read, when it could not. */
  readiness_error: string | null;
  staleness: StaleReport | null;
  staleness_error: string | null;
}

/**
 * Pull the JSON object out of a child process's combined output.
 *
 * The last line beginning with "{", matching how `apply.ts --answers` is read.
 * Taking the last rather than the first means a warning printed before the
 * payload does not become the payload.
 */
function parseJsonLine<T>(output: string): T {
  const line = output
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith("{"));
  if (!line) throw new Error(`no JSON in output: ${output.slice(0, 300)}`);
  return JSON.parse(line) as T;
}

export async function getProfileHealth(slug: string): Promise<ProfileHealth> {
  const [readinessRun, stalenessRun] = await Promise.all([
    readReadiness(slug),
    readStaleness(slug),
  ]);

  const health: ProfileHealth = {
    readiness: null,
    readiness_error: null,
    staleness: null,
    staleness_error: null,
  };

  if (!readinessRun.ok) {
    health.readiness_error = readinessRun.output.slice(0, 400);
  } else {
    try {
      health.readiness = parseJsonLine<ReadinessReport>(readinessRun.output);
    } catch (err) {
      health.readiness_error = String(err);
    }
  }

  if (!stalenessRun.ok) {
    health.staleness_error = stalenessRun.output.slice(0, 400);
  } else {
    try {
      health.staleness = parseJsonLine<StaleReport>(stalenessRun.output);
    } catch (err) {
      health.staleness_error = String(err);
    }
  }

  return health;
}
