// Who answers a judgement step on this host: the server's copy of the rule in
// pipeline/src/judgement-route.ts.
//
// The role page says before a run whether "Make my application" will score a
// role or leave it to Danny's Claude Code session (`scoring_left_to_session`).
// Until 22 October 2026 it said "left to the session" whenever `judgementBy`
// was `claude-code`, while the pipeline lets the key score once the session has
// been quiet for `judgementFallbackMinutes` (ruling D2). The page then refused
// a run the pipeline would have made. So the server asks the same question
// the same way: the setting, the threshold, and the age of the session's last
// sitting in `claude-session.json`.
//
// It is a mirror, held to its original: `test/application-routes.test.ts` runs
// both over the same settings and heartbeat files and fails if they disagree.
// The pipeline still decides for itself when the run starts; this only lets the
// page say first what the run will do.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The file every sitting writes at its start and end. Mirrors `SESSION_FILE`. */
export const SESSION_FILE = "claude-session.json";

export interface SessionHeartbeat {
  at: string;
  event: "start" | "end";
  by: string;
}

/** A heartbeat file that exists and will not parse is named, never read as absent. */
export type HeartbeatRead = SessionHeartbeat | null | { unreadable: string };

export type JudgementRouteKind = "provider" | "session" | "fallback";

/** Mirrors `readHeartbeat` in pipeline/src/judgement-route.ts. */
export async function readHeartbeat(syncRoot: string): Promise<HeartbeatRead> {
  let raw: string;
  try {
    raw = await readFile(join(syncRoot, SESSION_FILE), "utf8");
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "ENOENT") return null;
    return { unreadable: err instanceof Error ? err.message : String(err) };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SessionHeartbeat>;
    if (typeof parsed.at !== "string" || Number.isNaN(Date.parse(parsed.at))) return { unreadable: "no valid `at` time" };
    return { at: parsed.at, event: parsed.event === "start" ? "start" : "end", by: typeof parsed.by === "string" ? parsed.by : "claude-code" };
  } catch (err: unknown) {
    return { unreadable: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * `judgementFallbackMinutes` as the pipeline reads it (pipeline/src/config.ts):
 * a number from 1 to a week of minutes, else null, which means never.
 */
export function fallbackMinutesOf(config: Record<string, unknown>): number | null {
  const value = config.judgementFallbackMinutes;
  return typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 7 * 24 * 60 ? value : null;
}

/** Mirrors `decideRoute` in pipeline/src/judgement-route.ts: the rule, with nothing read from disk. */
export function decideRoute(judgementBy: string, fallbackMinutes: number | null, heartbeat: HeartbeatRead, now: Date): JudgementRouteKind {
  if (judgementBy !== "claude-code") return "provider";
  if (fallbackMinutes === null) return "session";
  if (heartbeat === null || "unreadable" in heartbeat) return "fallback";
  const minutes = (now.getTime() - Date.parse(heartbeat.at)) / 60_000;
  return minutes <= fallbackMinutes ? "session" : "fallback";
}
